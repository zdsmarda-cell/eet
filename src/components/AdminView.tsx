import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Ban,
  Building2,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  FileSpreadsheet,
  KeyRound,
  Loader2,
  MonitorSmartphone,
  Pencil,
  Plus,
  Printer,
  RefreshCw,
  Save,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  CustomerProfile,
  DaySummary,
  EetConnectionTestResult,
  EetEnvironment,
  PrinterConnectionState,
  ReceiptFilters,
  ReceiptListItem,
  RegisterItem,
} from '../types';
import { apiClient } from '../lib/apiClient';
import {
  eetDeliveryStatusLabel,
  formatCzechAddress,
  formatCzk,
  formatDateTimeCs,
  formatDayHeadingCs,
  formatMonthLabelCs,
  formatTimeOnlyCs,
  paymentMethodLabel,
} from '../lib/format';
import {
  formatCzechBankAccountParts,
  parseCzechBankAccountParts,
  toCzechIban,
  validateCzechBankAccountParts,
  type CzechBankAccountParts,
} from '../lib/spayd';
import {
  fieldControlClass,
  localizeErrorMessage,
  validateIco,
  validateOptionalUrl,
  validateRequired,
  type FieldErrors,
} from '../lib/validation';
import { CzechBankAccountFields } from './CzechBankAccountFields';
import { EetCommunicationsSection } from './EetCommunicationsSection';
import { RevenueCalendarSection } from './RevenueCalendarSection';
import {
  countActiveReceiptFilters,
  describeActiveReceiptFilters,
  matchesReceiptListItem,
  ReceiptFiltersPanel,
} from './ReceiptFiltersPanel';
import {
  getReceiptStornoEligibility,
  StornoConfirmModal,
} from './StornoConfirmModal';

const DAY_RECEIPTS_PAGE_SIZE = 100;

interface AdminViewProps {
  customer: CustomerProfile;
  registers: RegisterItem[];
  printerState: PrinterConnectionState;
  dataRevision: number;
  receiptFilters: ReceiptFilters;
  onReceiptFiltersChange: (next: ReceiptFilters) => void;
  onOpenReceipt: (
    receiptId: string,
    preferredView?: 'both' | 'offline' | 'eet'
  ) => Promise<void>;
  onReprintReceipt: (receiptId: string) => Promise<void>;
  onStornoReceipt: (receiptId: string) => Promise<boolean>;
  onPrintDailySummary: (params: {
    dateLabel: string;
    count: number;
    stornoCount: number;
    totalNet: number;
    cashTotal: number;
    qrTotal: number;
    cardTotal: number;
    eetImmediate: number;
    eetDelayed: number;
    pendingEet: number;
  }) => Promise<void>;
  onOpenPrinterModal: () => void;
  onSaveCustomer: (
    partial: Partial<Omit<CustomerProfile, 'id' | 'email' | 'role' | 'createdAt'>>
  ) => Promise<void>;
  onRegistersChanged: () => Promise<void>;
  onDataChanged: () => void;
  onOpenReceiptsForDate: (date: string) => void;
  onToast: (msg: string) => void;
}

type AdminSection = 'sales' | 'revenue_calendar' | 'eet_log' | 'registers' | 'company';
type CompanyField = 'stallName' | 'ico' | 'eetCustomUrl';
type RegisterField =
  | 'name'
  | 'idProvoz'
  | 'idPokl'
  | 'prefix'
  | 'accountNumber'
  | 'bankCode'
  | 'swift'
  | 'playgroundCertificate'
  | 'productionCertificate';

interface DayReceiptsState {
  items: ReceiptListItem[];
  total: number;
  page: number;
  hasMore: boolean;
  loading: boolean;
  filter: string;
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = result.indexOf(',');
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(new Error('Nepodařilo se přečíst soubor certifikátu.'));
    reader.readAsDataURL(file);
  });
}

export function AdminView({
  customer,
  registers,
  printerState,
  dataRevision,
  receiptFilters,
  onReceiptFiltersChange,
  onOpenReceipt,
  onReprintReceipt,
  onStornoReceipt,
  onPrintDailySummary,
  onOpenPrinterModal,
  onSaveCustomer,
  onRegistersChanged,
  onDataChanged,
  onOpenReceiptsForDate,
  onToast,
}: AdminViewProps) {
  const [section, setSectionState] = useState<AdminSection>(() => {
    try {
      const saved = window.sessionStorage.getItem('trhkasa_admin_section_v1');
      if (
        saved === 'sales' ||
        saved === 'revenue_calendar' ||
        saved === 'eet_log' ||
        saved === 'registers' ||
        saved === 'company'
      ) {
        return saved;
      }
    } catch {
      // ignore
    }
    return 'sales';
  });
  const setSection = useCallback((next: AdminSection) => {
    setSectionState(next);
    try {
      window.sessionStorage.setItem('trhkasa_admin_section_v1', next);
    } catch {
      // ignore
    }
  }, []);
  const currentMonth = new Date().toISOString().slice(0, 7);

  // ---- Sales & Excel State ----
  const [months, setMonths] = useState<string[]>([currentMonth]);
  const [selectedMonth, setSelectedMonth] = useState<string>(currentMonth);
  const [exportFromMonth, setExportFromMonth] = useState<string>(currentMonth);
  const [exportToMonth, setExportToMonth] = useState<string>(currentMonth);
  const [downloadingExcel, setDownloadingExcel] = useState(false);

  const [days, setDays] = useState<DaySummary[]>([]);
  const [pendingEetTotal, setPendingEetTotal] = useState(0);
  const [loadingDays, setLoadingDays] = useState(true);

  const [expandedDate, setExpandedDate] = useState<string | null>(null);
  const [dayReceipts, setDayReceipts] = useState<Record<string, DayReceiptsState>>({});
  const [batchResending, setBatchResending] = useState(false);
  const [reprintingId, setReprintingId] = useState<string | null>(null);
  const [stornoModalReceipt, setStornoModalReceipt] = useState<ReceiptListItem | null>(null);
  const [stornoSubmitting, setStornoSubmitting] = useState(false);
  const daysReqIdRef = useRef(0);
  const dayReceiptsReqIdRef = useRef<Record<string, number>>({});

  // ---- Register (Pokladny & EET Certifikáty) Modal State ----
  const [regModal, setRegModal] = useState<{
    mode: 'new' | 'edit';
    id?: string;
    name: string;
    idProvoz: string;
    idPokl: string;
    bankParts: CzechBankAccountParts;
    existingPlaygroundCertName: string | null;
    playgroundCertFileName: string | null;
    playgroundCertBase64: string | null;
    playgroundCertPassphrase: string;
    removePlaygroundCertificate: boolean;
    existingProductionCertName: string | null;
    productionCertFileName: string | null;
    productionCertBase64: string | null;
    productionCertPassphrase: string;
    removeProductionCertificate: boolean;
  } | null>(null);
  const [savingReg, setSavingReg] = useState(false);
  const [regErrors, setRegErrors] = useState<FieldErrors<RegisterField>>({});

  // ---- Company Profile & EET Environment Form ----
  const [companyForm, setCompanyForm] = useState({
    stallName: customer.stallName,
    ownerName: customer.ownerName,
    ico: customer.ico,
    dic: customer.dic,
    street: customer.street,
    houseNumber: customer.houseNumber,
    postalCode: customer.postalCode,
    city: customer.city,
    isVatPayer: customer.isVatPayer,
    eetEnvironment: customer.eetEnvironment as EetEnvironment,
    eetCustomUrl: customer.eetCustomUrl,
  });
  const [companyErrors, setCompanyErrors] = useState<FieldErrors<CompanyField>>({});
  const [savingCompany, setSavingCompany] = useState(false);
  const [testingEet, setTestingEet] = useState(false);
  const [eetTestResult, setEetTestResult] = useState<EetConnectionTestResult | null>(null);

  const clearCompanyErr = (field: CompanyField) => {
    setCompanyErrors((prev) => {
      if (!prev[field]) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });
  };

  const clearRegErr = (field: RegisterField) => {
    setRegErrors((prev) => {
      if (!prev[field]) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });
  };

  useEffect(() => {
    setCompanyForm({
      stallName: customer.stallName,
      ownerName: customer.ownerName,
      ico: customer.ico,
      dic: customer.dic,
      street: customer.street,
      houseNumber: customer.houseNumber,
      postalCode: customer.postalCode,
      city: customer.city,
      isVatPayer: customer.isVatPayer,
      eetEnvironment: customer.eetEnvironment,
      eetCustomUrl: customer.eetCustomUrl,
    });
  }, [customer]);

  // Load available months
  useEffect(() => {
    let cancelled = false;
    apiClient
      .getAvailableMonths()
      .then((list) => {
        if (cancelled) return;
        const safe = list.length > 0 ? list : [currentMonth];
        setMonths(safe);
        if (!safe.includes(selectedMonth)) setSelectedMonth(safe[0]);
        setExportFromMonth(safe[safe.length - 1]);
        setExportToMonth(safe[0]);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [customer.id, dataRevision]);

  const {
    paymentMethod: filterPayment,
    eetEnvironment: filterEetEnv,
    eetStatus: filterEetStatus,
    printed: filterPrinted,
    storno: filterStorno,
    dateFrom: filterDateFrom,
    dateTo: filterDateTo,
  } = receiptFilters;

  const fetchDays = useCallback(async () => {
    const reqId = ++daysReqIdRef.current;
    setLoadingDays(true);
    try {
      const res = await apiClient.getDaySummaries(selectedMonth, {
        paymentMethod: filterPayment,
        eetEnvironment: filterEetEnv,
        eetStatus: filterEetStatus,
        printed: filterPrinted,
        storno: filterStorno,
        dateFrom: filterDateFrom,
        dateTo: filterDateTo,
      });
      if (reqId !== daysReqIdRef.current) return;
      setDays(res.days);
      setPendingEetTotal(res.pendingEetTotal);
      setExpandedDate((prev) => {
        if (prev && res.days.some((d) => d.date === prev)) return prev;
        return res.days.length > 0 ? res.days[0].date : null;
      });
    } catch (err) {
      if (reqId !== daysReqIdRef.current) return;
      onToast(err instanceof Error ? err.message : 'Nepodařilo se načíst přehled dnů.');
    } finally {
      if (reqId === daysReqIdRef.current) {
        setLoadingDays(false);
      }
    }
  }, [
    selectedMonth,
    filterPayment,
    filterEetEnv,
    filterEetStatus,
    filterPrinted,
    filterStorno,
    filterDateFrom,
    filterDateTo,
    onToast,
  ]);

  useEffect(() => {
    // Invalidate any in-flight per-day requests when month or filters change
    for (const key of Object.keys(dayReceiptsReqIdRef.current)) {
      dayReceiptsReqIdRef.current[key] = (dayReceiptsReqIdRef.current[key] ?? 0) + 1;
    }
    setDayReceipts({});
    void fetchDays();
  }, [fetchDays, dataRevision]);

  const loadDayReceipts = useCallback(
    async (date: string, offset: number, append: boolean, eetFilter = 'all') => {
      const reqId = (dayReceiptsReqIdRef.current[date] ?? 0) + 1;
      dayReceiptsReqIdRef.current[date] = reqId;
      const pageNum = Math.floor(offset / DAY_RECEIPTS_PAGE_SIZE) + 1;
      setDayReceipts((prev) => ({
        ...prev,
        [date]: {
          items: append ? prev[date]?.items ?? [] : prev[date]?.items ?? [],
          total: prev[date]?.total ?? 0,
          page: pageNum,
          hasMore: prev[date]?.hasMore ?? false,
          loading: true,
          filter: eetFilter,
        },
      }));
      try {
        const page = await apiClient.getDayReceiptsPage({
          date,
          limit: DAY_RECEIPTS_PAGE_SIZE,
          offset,
          eetFilter,
          filters: {
            paymentMethod: filterPayment,
            eetEnvironment: filterEetEnv,
            eetStatus: filterEetStatus,
            printed: filterPrinted,
            storno: filterStorno,
            dateFrom: filterDateFrom,
            dateTo: filterDateTo,
          },
        });
        if (dayReceiptsReqIdRef.current[date] !== reqId) return;
        setDayReceipts((prev) => ({
          ...prev,
          [date]: {
            items: append ? [...(prev[date]?.items ?? []), ...page.items] : page.items,
            total: page.total,
            page: pageNum,
            hasMore: page.hasMore,
            loading: false,
            filter: eetFilter,
          },
        }));
      } catch (err) {
        if (dayReceiptsReqIdRef.current[date] !== reqId) return;
        onToast(err instanceof Error ? err.message : 'Chyba při načítání dokladů dne.');
        setDayReceipts((prev) => ({
          ...prev,
          [date]: {
            ...(prev[date] ?? { items: [], total: 0, page: 1, hasMore: false, filter: eetFilter }),
            loading: false,
          },
        }));
      }
    },
    [
      filterPayment,
      filterEetEnv,
      filterEetStatus,
      filterPrinted,
      filterStorno,
      filterDateFrom,
      filterDateTo,
      onToast,
    ]
  );

  const handleConfirmStornoModal = async () => {
    if (!stornoModalReceipt || stornoSubmitting) return;
    setStornoSubmitting(true);
    try {
      const ok = await onStornoReceipt(stornoModalReceipt.id);
      if (ok) {
        setStornoModalReceipt(null);
      }
    } finally {
      setStornoSubmitting(false);
    }
  };

  useEffect(() => {
    if (!expandedDate || section !== 'sales') return;
    if (!dayReceipts[expandedDate]) {
      void loadDayReceipts(expandedDate, 0, false, 'all');
    }
  }, [expandedDate, section, dayReceipts, loadDayReceipts]);

  const handleBatchResend = async () => {
    setBatchResending(true);
    try {
      const res = await apiClient.resendAllPendingEet();
      const parts: string[] = [];
      if (res.sentCount > 0) parts.push(`doposláno ${res.sentCount} z ${res.totalPending}`);
      if (res.expiredCount > 0) parts.push(`vyřazeno po 48 h: ${res.expiredCount}`);
      if (parts.length > 0) {
        onToast(`Fronta EET zpracována (${parts.join(', ')}).`);
      } else {
        onToast(
          'Účtenky zůstaly v offline frontě — zkontrolujte offline simulaci nebo certifikát pokladny.'
        );
      }
      onDataChanged();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Chyba při hromadném odesílání EET.');
    } finally {
      setBatchResending(false);
    }
  };

  const handleDownloadExcel = async () => {
    setDownloadingExcel(true);
    try {
      await apiClient.downloadAccountingExcel(exportFromMonth, exportToMonth, receiptFilters);
      onToast(
        countActiveReceiptFilters(receiptFilters) > 0
          ? 'Účetní Excel (.xlsx) podle aktivních filtrů byl vygenerován a stažen.'
          : 'Účetní Excel (.xlsx) byl vygenerován a stažen.'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Chyba při stahování Excelu.');
    } finally {
      setDownloadingExcel(false);
    }
  };

  const handlePrintDayReport = async (day: DaySummary) => {
    const ready = printerState.status === 'connected' || printerState.status === 'virtual';
    if (!ready) {
      onOpenPrinterModal();
      return;
    }
    await onPrintDailySummary({
      dateLabel: formatDayHeadingCs(day.date),
      count: day.receiptCount,
      stornoCount: day.stornoCount,
      totalNet: day.totalNetAmount,
      cashTotal: day.cashAmount,
      qrTotal: day.qrAmount,
      cardTotal: day.cardAmount,
      eetImmediate: day.eetImmediateCount,
      eetDelayed: day.eetDelayedCount,
      pendingEet: day.eetPendingCount,
    });
  };

  const handleQuickReprint = async (receiptId: string) => {
    if (reprintingId) return;
    setReprintingId(receiptId);
    try {
      await onReprintReceipt(receiptId);
    } finally {
      setReprintingId(null);
    }
  };

  // ---- Register Handlers ----

  const handleCertFileChange = async (
    env: EetEnvironment,
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    if (!file || !regModal) return;
    const errField: RegisterField =
      env === 'playground' ? 'playgroundCertificate' : 'productionCertificate';
    clearRegErr(errField);
    if (file.size > 1_000_000) {
      setRegErrors((prev) => ({
        ...prev,
        [errField]: 'Soubor certifikátu nesmí přesáhnout 1 MB.',
      }));
      return;
    }
    try {
      const base64 = await readFileAsBase64(file);
      if (env === 'playground') {
        setRegModal({
          ...regModal,
          playgroundCertFileName: file.name,
          playgroundCertBase64: base64,
          removePlaygroundCertificate: false,
        });
      } else {
        setRegModal({
          ...regModal,
          productionCertFileName: file.name,
          productionCertBase64: base64,
          removeProductionCertificate: false,
        });
      }
    } catch (err) {
      setRegErrors((prev) => ({
        ...prev,
        [errField]: localizeErrorMessage(err, 'Nepodařilo se přečíst soubor certifikátu.'),
      }));
    }
  };

  const handleSaveRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!regModal) return;

    const errors: FieldErrors<RegisterField> = {};
    const nameErr = validateRequired(regModal.name, 'Zadejte název pokladny.');
    if (nameErr) errors.name = nameErr;
    const provErr = validateRequired(regModal.idProvoz, 'Zadejte ID provozovny (např. 11).');
    if (provErr) errors.idProvoz = provErr;
    const poklErr = validateRequired(regModal.idPokl, 'Zadejte ID pokladny (např. POKL-01).');
    if (poklErr) errors.idPokl = poklErr;
    Object.assign(errors, validateCzechBankAccountParts(regModal.bankParts));

    if (Object.keys(errors).length > 0) {
      setRegErrors(errors);
      return;
    }

    const formattedAccount = formatCzechBankAccountParts(regModal.bankParts);
    const formattedSwift = regModal.bankParts.swift.trim().toUpperCase();

    setRegErrors({});
    setSavingReg(true);
    try {
      if (regModal.mode === 'new') {
        await apiClient.createRegister({
          name: regModal.name.trim(),
          idProvoz: regModal.idProvoz.trim(),
          idPokl: regModal.idPokl.trim(),
          bankAccount: formattedAccount,
          bankSwift: formattedSwift,
          playgroundCertificateFileName: regModal.playgroundCertFileName,
          playgroundCertificateBase64: regModal.playgroundCertBase64,
          playgroundCertificatePassphrase: regModal.playgroundCertPassphrase,
          productionCertificateFileName: regModal.productionCertFileName,
          productionCertificateBase64: regModal.productionCertBase64,
          productionCertificatePassphrase: regModal.productionCertPassphrase,
        });
        onToast(`Pokladna „${regModal.name.trim()}“ přidána.`);
      } else if (regModal.id) {
        await apiClient.updateRegister(regModal.id, {
          name: regModal.name.trim(),
          idProvoz: regModal.idProvoz.trim(),
          idPokl: regModal.idPokl.trim(),
          bankAccount: formattedAccount,
          bankSwift: formattedSwift,
          playgroundCertificateFileName: regModal.playgroundCertFileName ?? undefined,
          playgroundCertificateBase64: regModal.playgroundCertBase64 ?? undefined,
          playgroundCertificatePassphrase: regModal.playgroundCertPassphrase,
          removePlaygroundCertificate: regModal.removePlaygroundCertificate,
          productionCertificateFileName: regModal.productionCertFileName ?? undefined,
          productionCertificateBase64: regModal.productionCertBase64 ?? undefined,
          productionCertificatePassphrase: regModal.productionCertPassphrase,
          removeProductionCertificate: regModal.removeProductionCertificate,
        });
        onToast(`Pokladna „${regModal.name.trim()}“ aktualizována.`);
      }
      setRegModal(null);
      await onRegistersChanged();
    } catch (err) {
      const msg = localizeErrorMessage(err, 'Nepodařilo se uložit pokladnu.');
      const lower = msg.toLowerCase();
      if (lower.includes('swift') || lower.includes('bic')) {
        setRegErrors({ swift: msg });
      } else if (lower.includes('účt') || lower.includes('iban')) {
        setRegErrors({ accountNumber: msg });
      } else if (lower.includes('testovací certifikát')) {
        setRegErrors({ playgroundCertificate: msg });
      } else if (lower.includes('ostrý certifikát')) {
        setRegErrors({ productionCertificate: msg });
      } else {
        onToast(msg);
      }
    } finally {
      setSavingReg(false);
    }
  };

  const handleDeleteRegister = async (reg: RegisterItem) => {
    try {
      await apiClient.deleteRegister(reg.id);
      await onRegistersChanged();
      onToast(`Pokladna „${reg.name}“ byla odstraněna.`);
    } catch (err) {
      onToast(localizeErrorMessage(err, 'Nepodařilo se odstranit pokladnu.'));
    }
  };

  const handleSwitchEnvironmentQuick = async (env: EetEnvironment) => {
    if (env === customer.eetEnvironment) return;
    await onSaveCustomer({ eetEnvironment: env });
  };

  const handleSaveCompany = async (e: React.FormEvent) => {
    e.preventDefault();
    const errors: FieldErrors<CompanyField> = {};
    const stallErr = validateRequired(
      companyForm.stallName,
      'Zadejte název společnosti nebo provozovny.'
    );
    if (stallErr) errors.stallName = stallErr;
    const icoErr = validateIco(companyForm.ico, true);
    if (icoErr) errors.ico = icoErr;
    const urlErr = validateOptionalUrl(companyForm.eetCustomUrl);
    if (urlErr) errors.eetCustomUrl = urlErr;

    if (Object.keys(errors).length > 0) {
      setCompanyErrors(errors);
      return;
    }

    setCompanyErrors({});
    setSavingCompany(true);
    try {
      await onSaveCustomer({
        ...companyForm,
        ico: companyForm.ico.replace(/\s+/g, ''),
      });
    } finally {
      setSavingCompany(false);
    }
  };

  const monthTotals = days.reduce(
    (acc, d) => ({
      amount: acc.amount + d.totalNetAmount,
      receipts: acc.receipts + d.receiptCount,
      immediate: acc.immediate + d.eetImmediateCount,
      delayed: acc.delayed + d.eetDelayedCount,
      pending: acc.pending + d.eetPendingCount,
      expired: acc.expired + (d.eetExpiredCount ?? 0),
      noEet: acc.noEet + d.nonEetCount,
    }),
    { amount: 0, receipts: 0, immediate: 0, delayed: 0, pending: 0, expired: 0, noEet: 0 }
  );

  return (
    <div className="mx-auto max-w-6xl space-y-5 px-4 py-4 sm:px-6 lg:py-6">
      {/* Top Admin Header + Quick Playground / Ostré EET Environment Switch */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5">
        <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
          <div>
            <h1 className="font-display text-xl font-bold text-slate-950">
              Administrace — {customer.stallName}
            </h1>
            <p className="mt-0.5 text-xs text-slate-500">
              {customer.role === 'admin' ? 'Administrátor' : 'Uživatel'}
              {' · '}
              IČ: {customer.ico || '—'}
              {customer.dic ? ` · DIČ: ${customer.dic}` : ''}
              {' · '}
              {formatCzechAddress(customer) || 'Adresa nevyplněna'}
              {' · '}
              {customer.isVatPayer ? 'Plátce DPH' : 'Neplátce DPH'}
            </p>
          </div>

          {/* Direct Playground vs Production EET Environment Toggle for this Customer */}
          <div className="flex flex-col gap-1 sm:items-end">
            <span className="text-[11px] font-semibold text-slate-500">
              Prostředí komunikace EET pro tohoto zákazníka
            </span>
            <div className="inline-flex rounded-xl bg-slate-100 p-1">
              <button
                type="button"
                onClick={() => handleSwitchEnvironmentQuick('playground')}
                className={`min-h-[38px] rounded-lg px-3.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                  customer.eetEnvironment === 'playground'
                    ? 'bg-white text-slate-950 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Testovací (Playground)
              </button>
              <button
                type="button"
                onClick={() => handleSwitchEnvironmentQuick('production')}
                className={`min-h-[38px] rounded-lg px-3.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                  customer.eetEnvironment === 'production'
                    ? 'bg-teal-700 text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Ostré prostředí
              </button>
            </div>
          </div>
        </div>

        {/* Admin sub-section navigation tabs */}
        <div className="mt-4 flex flex-wrap items-center gap-1.5 border-t border-slate-100 pt-4">
          {(
            [
              { id: 'sales', label: 'Tržby & Excel', Icon: FileSpreadsheet, badge: 0 },
              {
                id: 'revenue_calendar',
                label: 'Tržby (měsíce / dny)',
                Icon: CalendarDays,
                badge: 0,
              },
              {
                id: 'eet_log',
                label: 'Komunikace s EET',
                Icon: Activity,
                badge: pendingEetTotal,
              },
              {
                id: 'registers',
                label: `Pokladny & certifikáty (${registers.length})`,
                Icon: MonitorSmartphone,
                badge: 0,
              },
              { id: 'company', label: 'Údaje společnosti & EET', Icon: Building2, badge: 0 },
            ] as const
          ).map(({ id, label, Icon, badge }) => {
            const active = section === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setSection(id)}
                className={`inline-flex min-h-[42px] items-center gap-2 rounded-xl px-4 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                  active
                    ? 'bg-slate-900 text-white'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200/70'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span>{label}</span>
                {badge > 0 && (
                  <span
                    className={`rounded-md px-1.5 py-0.5 font-mono text-[10px] font-bold tabular-nums ${
                      active ? 'bg-amber-400 text-slate-950' : 'bg-amber-600 text-white'
                    }`}
                  >
                    {badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </section>

      {/* ==================== SECTION 1A: REVENUE BY MONTHS & DAYS ==================== */}
      {section === 'revenue_calendar' && (
        <RevenueCalendarSection
          dataRevision={dataRevision}
          onOpenReceiptsForDate={onOpenReceiptsForDate}
          onToast={onToast}
        />
      )}

      {/* ==================== SECTION 1B: EET COMMUNICATIONS LOG ==================== */}
      {section === 'eet_log' && (
        <EetCommunicationsSection
          dataRevision={dataRevision}
          onOpenReceipt={onOpenReceipt}
          onDataChanged={onDataChanged}
          onToast={onToast}
        />
      )}

      {/* ==================== SECTION 1: SALES, DAILY LAZY HISTORY & EXCEL ==================== */}
      {section === 'sales' && (
        <>
          <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
            <div className="p-5">
              <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
                <div>
                  <h2 className="font-display text-base font-bold text-slate-950">
                    Měsíční souhrn a účetní export
                  </h2>
                  <p className="text-xs text-slate-500">
                    Excel (.xlsx) obsahuje přehled tržeb, rozpis sazeb DPH, stav tisku a auditní časy EET.
                  </p>
                  {countActiveReceiptFilters(receiptFilters) > 0 && (
                    <p className="mt-1 text-xs font-medium text-teal-800">
                      Export i přehled jsou zúženy podle aktivních filtrů:{' '}
                      {describeActiveReceiptFilters(receiptFilters).join(' · ')}.
                    </p>
                  )}
                </div>

                <div className="flex flex-wrap items-end gap-2">
                  <div>
                    <label htmlFor="excel-from" className="block text-[11px] font-semibold text-slate-600">
                      Od měsíce
                    </label>
                    <select
                      id="excel-from"
                      value={exportFromMonth}
                      onChange={(e) => setExportFromMonth(e.target.value)}
                      className="mt-1 min-h-[42px] rounded-xl border border-slate-300 bg-white px-3 text-xs font-medium text-slate-900"
                    >
                      {months.map((m) => (
                        <option key={m} value={m}>
                          {formatMonthLabelCs(m)}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="excel-to" className="block text-[11px] font-semibold text-slate-600">
                      Do měsíce
                    </label>
                    <select
                      id="excel-to"
                      value={exportToMonth}
                      onChange={(e) => setExportToMonth(e.target.value)}
                      className="mt-1 min-h-[42px] rounded-xl border border-slate-300 bg-white px-3 text-xs font-medium text-slate-900"
                    >
                      {months.map((m) => (
                        <option key={m} value={m}>
                          {formatMonthLabelCs(m)}
                        </option>
                      ))}
                    </select>
                  </div>
                  <button
                    type="button"
                    disabled={downloadingExcel}
                    onClick={handleDownloadExcel}
                    className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-teal-700 px-4 text-xs font-semibold text-white hover:bg-teal-800 disabled:opacity-60 whitespace-nowrap"
                  >
                    <FileSpreadsheet className="h-4 w-4 shrink-0" />
                    <span>{downloadingExcel ? 'Generuji .xlsx…' : 'Stáhnout Excel (.xlsx)'}</span>
                  </button>
                </div>
              </div>

              <div className="mt-5 grid grid-cols-2 gap-4 border-t border-slate-100 pt-4 sm:grid-cols-6">
                <div>
                  <div className="text-xs text-slate-500">Celkem za měsíc</div>
                  <div className="mt-0.5 font-mono text-lg font-bold text-slate-950 tabular-nums">
                    {formatCzk(monthTotals.amount)}
                  </div>
                  <div className="text-[11px] text-slate-500 tabular-nums">
                    {monthTotals.receipts} dokladů
                  </div>
                </div>
                <div>
                  <div className="text-xs text-slate-500">EET ihned online</div>
                  <div className="mt-0.5 font-mono text-lg font-bold text-teal-700 tabular-nums">
                    {monthTotals.immediate}
                  </div>
                </div>
                <div>
                  <div className="text-xs text-slate-500">Offline → doposláno</div>
                  <div className="mt-0.5 font-mono text-lg font-bold text-indigo-700 tabular-nums">
                    {monthTotals.delayed}
                  </div>
                </div>
                <div>
                  <div className="text-xs text-slate-500">Čeká v offline frontě</div>
                  <div className="mt-0.5 font-mono text-lg font-bold text-amber-700 tabular-nums">
                    {monthTotals.pending}
                  </div>
                </div>
                <div>
                  <div className="text-xs text-slate-500">Vypršela 48h lhůta</div>
                  <div className="mt-0.5 font-mono text-lg font-bold text-rose-700 tabular-nums">
                    {monthTotals.expired}
                  </div>
                </div>
                <div>
                  <div className="text-xs text-slate-500">Bez EET / Sumární</div>
                  <div className="mt-0.5 font-mono text-lg font-bold text-slate-600 tabular-nums">
                    {monthTotals.noEet}
                  </div>
                </div>
              </div>
            </div>

            <div className="border-t border-slate-200">
              <ReceiptFiltersPanel
                filters={receiptFilters}
                onChange={onReceiptFiltersChange}
                defaultOpen={countActiveReceiptFilters(receiptFilters) > 0}
                hint="Stejné filtry (včetně Offline → doposláno později) se uplatní v měsíčním souhrnu, seznamu denních účtenek i ve staženém účetním Excelu (.xlsx)."
              />
            </div>
          </section>

          {pendingEetTotal > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-300 bg-amber-50 px-5 py-4">
              <div className="flex items-start gap-3">
                <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-700" />
                <div>
                  <div className="text-sm font-semibold text-amber-950">
                    Čeká na doposlání do EET: {pendingEetTotal}
                  </div>
                  <p className="text-xs text-amber-800">
                    Automatická úloha na pozadí zkouší frontu doposílat každých 60 sekund po dobu
                    nejvýše 48 hodin (2 dny) od vystavení. Starší doklady se vyřadí a neodesílají.
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={batchResending}
                onClick={handleBatchResend}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-amber-700 px-4 text-xs font-semibold text-white hover:bg-amber-800 disabled:opacity-60 whitespace-nowrap"
              >
                <RefreshCw className={`h-4 w-4 ${batchResending ? 'animate-spin' : ''}`} />
                <span>{batchResending ? 'Odesílám…' : 'Doposlat čekající EET'}</span>
              </button>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
              {months.map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => {
                    setSelectedMonth(m);
                    const outOfMonth =
                      (receiptFilters.dateFrom && !receiptFilters.dateFrom.startsWith(m)) ||
                      (receiptFilters.dateTo && !receiptFilters.dateTo.startsWith(m));
                    if (outOfMonth) {
                      onReceiptFiltersChange({
                        ...receiptFilters,
                        dateFrom: '',
                        dateTo: '',
                      });
                    }
                  }}
                  className={`min-h-[40px] rounded-xl px-3.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                    selectedMonth === m
                      ? 'bg-slate-900 text-white'
                      : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  {formatMonthLabelCs(m)}
                </button>
              ))}
            </div>
            <span className="text-xs text-slate-500">
              Doklady dne se načítají postupně až po rozkliknutí
            </span>
          </div>

          {loadingDays ? (
            <div className="flex items-center gap-2 py-8 text-sm text-slate-500">
              <Loader2 className="h-4 w-4 animate-spin text-teal-700" />
              <span>Načítám přehled dnů…</span>
            </div>
          ) : days.length === 0 ? (
            <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center">
              <p className="text-sm font-medium text-slate-700">
                {countActiveReceiptFilters(receiptFilters) > 0 ||
                receiptFilters.dateFrom ||
                receiptFilters.dateTo
                  ? `Za měsíc ${formatMonthLabelCs(selectedMonth)} neodpovídají zvoleným filtrům a časovému rozpětí žádné tržby.`
                  : `Za měsíc ${formatMonthLabelCs(selectedMonth)} nejsou evidovány žádné tržby.`}
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {days.map((day) => {
                const expanded = expandedDate === day.date;
                const recState = dayReceipts[day.date];

                return (
                  <section
                    key={day.date}
                    className="overflow-hidden rounded-2xl border border-slate-200 bg-white"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
                      <button
                        type="button"
                        onClick={() => setExpandedDate(expanded ? null : day.date)}
                        className="flex min-h-[44px] min-w-0 flex-1 items-center gap-3 text-left"
                      >
                        {expanded ? (
                          <ChevronDown className="h-4 w-4 shrink-0 text-teal-700" />
                        ) : (
                          <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" />
                        )}
                        <div className="min-w-0">
                          <div className="font-display text-sm font-bold capitalize text-slate-950 sm:text-base">
                            {formatDayHeadingCs(day.date)}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500 tabular-nums">
                            <span>{day.receiptCount} dokladů</span>
                            <span aria-hidden="true">·</span>
                            <span className="text-teal-700">Ihned: {day.eetImmediateCount}</span>
                            <span aria-hidden="true">·</span>
                            <span>Offline doposláno: {day.eetDelayedCount}</span>
                            {day.eetPendingCount > 0 && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="font-semibold text-amber-700">
                                  Čeká: {day.eetPendingCount}
                                </span>
                              </>
                            )}
                            {day.nonEetCount > 0 && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>Bez EET: {day.nonEetCount}</span>
                              </>
                            )}
                          </div>
                        </div>
                      </button>

                      <div className="flex items-center gap-3 shrink-0">
                        <div className="text-right">
                          <div className="font-mono text-base font-bold text-slate-950 tabular-nums">
                            {formatCzk(day.totalNetAmount)}
                          </div>
                          <div className="text-[11px] text-slate-500 tabular-nums">
                            Hot. {formatCzk(day.cashAmount)} · QR {formatCzk(day.qrAmount)}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => handlePrintDayReport(day)}
                          title="Tisk denní X-uzávěrky na WiFi tiskárně"
                          aria-label={`Tisk X-uzávěrky pro ${day.date}`}
                          className="flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                        >
                          <Printer className="h-4 w-4" />
                        </button>
                      </div>
                    </div>

                    {expanded && (
                      <div className="border-t border-slate-100 bg-[#f9fafb]">
                        <div className="flex items-center gap-1 overflow-x-auto border-b border-slate-100 px-4 py-2">
                          {(
                            [
                              { id: 'all', label: 'Vše' },
                              { id: 'sent_immediate', label: 'Odesláno ihned' },
                              { id: 'sent_delayed', label: 'Offline → doposláno' },
                              { id: 'pending_offline', label: 'Čeká ve frontě' },
                              { id: 'expired_offline', label: 'Vypršela 48h lhůta' },
                              { id: 'not_registered', label: 'Bez EET' },
                            ] as const
                          ).map((f) => {
                            const active = (recState?.filter ?? 'all') === f.id;
                            return (
                              <button
                                key={f.id}
                                type="button"
                                onClick={() => loadDayReceipts(day.date, 0, false, f.id)}
                                className={`min-h-[34px] rounded-lg px-2.5 text-xs font-semibold whitespace-nowrap shrink-0 ${
                                  active
                                    ? 'bg-slate-900 text-white'
                                    : 'bg-white text-slate-600 hover:text-slate-900'
                                }`}
                              >
                                {f.label}
                              </button>
                            );
                          })}
                        </div>

                        {(() => {
                          const visibleDayItems = (recState?.items ?? []).filter((item) =>
                            matchesReceiptListItem(item, receiptFilters)
                          );
                          if (recState?.loading && visibleDayItems.length === 0) {
                            return (
                              <div className="flex items-center gap-2 px-5 py-5 text-xs text-slate-500">
                                <Loader2 className="h-4 w-4 animate-spin text-teal-700" />
                                <span>Načítám doklady dne…</span>
                              </div>
                            );
                          }
                          if (!recState || visibleDayItems.length === 0) {
                            return (
                              <div className="px-5 py-6 text-center text-xs text-slate-500">
                                Žádné doklady pro vybraný filtr.
                              </div>
                            );
                          }
                          return (
                            <>
                              <ul className="divide-y divide-slate-100">
                                {visibleDayItems.map((item) => {
                                  const stornoCheck = getReceiptStornoEligibility(item);
                                  const hasDualOfflineAndEet =
                                    item.eetRequested &&
                                    (item.eetStatus === 'sent_delayed' ||
                                      (Boolean(item.offlineSnapshot) && Boolean(item.eetSentAt)));

                                  if (hasDualOfflineAndEet) {
                                    const offlineNo =
                                      item.offlineSnapshot?.receiptNumber ?? item.receiptNumber;
                                    const offlineCreatedAt =
                                      item.offlineSnapshot?.createdAt ??
                                      item.eetGeneratedOfflineAt ??
                                      item.createdAt;
                                    const offlinePrintedAt = item.offlineSnapshot?.printedAt;
                                    const offlineSyncedAt = item.offlineSnapshot?.syncedToServerAt;
                                    const offlineBkp = item.offlineSnapshot?.bkp;

                                    return (
                                      <li
                                        key={item.id}
                                        className={`px-4 py-3 sm:px-5 ${
                                          item.stornoedByReceiptNumber
                                            ? 'bg-rose-50/30'
                                            : 'bg-indigo-50/20'
                                        }`}
                                      >
                                        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xs">
                                          {/* 1. Původní offline účtenka */}
                                          <button
                                            type="button"
                                            onClick={() => void onOpenReceipt(item.id, 'both')}
                                            className="flex w-full items-start justify-between gap-3 border-l-4 border-amber-400 bg-amber-50/35 px-3.5 py-2.5 text-left transition-colors hover:bg-amber-50/70"
                                          >
                                            <div className="min-w-0 flex-1 space-y-1">
                                              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                                                <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-950">
                                                  1. Původní offline účtenka
                                                </span>
                                                <span className="font-mono font-bold text-slate-900 tabular-nums">
                                                  {offlineNo}
                                                </span>
                                                <span className="text-slate-300" aria-hidden="true">
                                                  ·
                                                </span>
                                                <span className="font-medium text-slate-700">
                                                  {item.registerName}
                                                </span>
                                                <span className="text-slate-300" aria-hidden="true">
                                                  ·
                                                </span>
                                                <span className="text-slate-600">
                                                  {paymentMethodLabel(item.paymentMethod)}
                                                </span>
                                              </div>
                                              <p className="truncate text-xs text-slate-600">
                                                {item.itemsPreview}
                                              </p>
                                              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] tabular-nums">
                                                <span className="inline-flex items-center gap-1 font-semibold text-amber-900">
                                                  <Clock className="h-3 w-3 shrink-0" />
                                                  Vystaveno offline:{' '}
                                                  {formatDateTimeCs(offlineCreatedAt)}
                                                </span>
                                                {offlinePrintedAt && (
                                                  <span className="font-medium text-amber-800">
                                                    · Vytištěno offline:{' '}
                                                    {formatDateTimeCs(offlinePrintedAt)}
                                                  </span>
                                                )}
                                                {offlineBkp && (
                                                  <span className="font-mono text-[10px] text-slate-500">
                                                    · BKP {offlineBkp.slice(0, 8)}…
                                                  </span>
                                                )}
                                              </div>
                                            </div>
                                            <div className="flex items-center gap-2 shrink-0">
                                              <div className="text-right">
                                                <div className="font-mono text-xs font-semibold text-amber-950 tabular-nums">
                                                  {formatCzk(item.totalAmount)}
                                                </div>
                                                <div className="text-[10px] font-medium text-amber-700">
                                                  Bez FIK (offline)
                                                </div>
                                              </div>
                                              <ChevronRight className="h-4 w-4 text-amber-500" />
                                            </div>
                                          </button>

                                          {/* 2. Účtenka po korektním odeslání na EET */}
                                          <div className="flex items-center gap-2 border-t border-slate-100 border-l-4 border-l-teal-600 bg-white px-3.5 py-2.5 hover:bg-slate-50/70">
                                            <button
                                              type="button"
                                              onClick={() => void onOpenReceipt(item.id, 'both')}
                                              className="flex min-w-0 flex-1 items-start justify-between gap-3 text-left"
                                            >
                                              <div className="min-w-0 flex-1 space-y-1">
                                                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                                                  <span className="rounded bg-teal-100 px-1.5 py-0.5 text-[10px] font-bold text-teal-900">
                                                    2. Po odeslání na EET
                                                  </span>
                                                  <span className="font-mono font-bold text-slate-950 tabular-nums">
                                                    {item.receiptNumber}
                                                  </span>
                                                  {item.stornoedByReceiptNumber && (
                                                    <span className="inline-flex items-center gap-1 rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-bold text-rose-800">
                                                      <Ban className="h-2.5 w-2.5" />
                                                      Stornováno ({item.stornoedByReceiptNumber})
                                                    </span>
                                                  )}
                                                  <span
                                                    className={
                                                      item.eetEnvironment === 'production'
                                                        ? 'font-medium text-teal-800'
                                                        : 'font-medium text-amber-700'
                                                    }
                                                  >
                                                    (
                                                    {item.eetEnvironment === 'production'
                                                      ? 'Ostré EET'
                                                      : 'Testovací EET'}
                                                    )
                                                  </span>
                                                  {item.variableSymbol && (
                                                    <>
                                                      <span
                                                        className="text-slate-300"
                                                        aria-hidden="true"
                                                      >
                                                        ·
                                                      </span>
                                                      <span className="font-mono text-teal-800 tabular-nums">
                                                        VS {item.variableSymbol}
                                                      </span>
                                                    </>
                                                  )}
                                                </div>
                                                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] tabular-nums">
                                                  <span className="inline-flex items-center gap-1 font-semibold text-teal-800">
                                                    <CheckCircle2 className="h-3 w-3 shrink-0" />
                                                    Odesláno do EET:{' '}
                                                    {formatDateTimeCs(item.eetSentAt)}
                                                  </span>
                                                  {offlineSyncedAt && (
                                                    <span className="text-slate-500">
                                                      · Na serveru:{' '}
                                                      {formatDateTimeCs(offlineSyncedAt)}
                                                    </span>
                                                  )}
                                                  {item.stornoedByReceiptNumber &&
                                                    (item.stornoEetSentAt || item.stornoedAt) && (
                                                      <span className="font-medium text-rose-800">
                                                        ·{' '}
                                                        {item.stornoEetSentAt
                                                          ? `EET storno ${formatDateTimeCs(item.stornoEetSentAt)}`
                                                          : `Storno ${formatDateTimeCs(item.stornoedAt)}`}
                                                      </span>
                                                    )}
                                                  {item.printedAt && (
                                                    <span className="font-medium text-teal-700">
                                                      · Vytištěno
                                                    </span>
                                                  )}
                                                </div>
                                              </div>
                                              <div className="flex items-center gap-2 shrink-0">
                                                <div className="text-right">
                                                  <div
                                                    className={`font-mono text-sm font-bold tabular-nums ${
                                                      item.stornoedByReceiptNumber
                                                        ? 'text-slate-400 line-through'
                                                        : 'text-slate-950'
                                                    }`}
                                                  >
                                                    {formatCzk(item.totalAmount)}
                                                  </div>
                                                  {item.eetFik && (
                                                    <div className="font-mono text-[10px] text-teal-700">
                                                      FIK {item.eetFik.slice(0, 8)}…
                                                    </div>
                                                  )}
                                                </div>
                                                <ChevronRight className="h-4 w-4 text-slate-400" />
                                              </div>
                                            </button>

                                            {stornoCheck.allowed && (
                                              <button
                                                type="button"
                                                onClick={() => setStornoModalReceipt(item)}
                                                title="Stornovat účtenku a odeslat storno do EET (do 48 h)"
                                                aria-label={`Stornovat doklad ${item.receiptNumber}`}
                                                className="inline-flex h-9 items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 text-xs font-semibold text-rose-700 hover:bg-rose-100 shrink-0"
                                              >
                                                <Ban className="h-3.5 w-3.5" />
                                                <span className="hidden sm:inline">Stornovat</span>
                                              </button>
                                            )}

                                            <button
                                              type="button"
                                              disabled={Boolean(reprintingId)}
                                              onClick={() => void handleQuickReprint(item.id)}
                                              title="Opakovaný tisk účtenky (s FIK) na WiFi tiskárně"
                                              aria-label={`Znovu vytisknout doklad ${item.receiptNumber}`}
                                              className="inline-flex h-9 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-semibold text-teal-800 hover:bg-teal-50 disabled:opacity-50 shrink-0"
                                            >
                                              {reprintingId === item.id ? (
                                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                              ) : (
                                                <Printer className="h-3.5 w-3.5" />
                                              )}
                                              <span className="hidden sm:inline">Tisk</span>
                                            </button>
                                          </div>
                                        </div>
                                      </li>
                                    );
                                  }

                                  return (
                                    <li
                                      key={item.id}
                                      className={`flex items-center gap-2 px-4 py-3 hover:bg-slate-50 sm:px-5 ${
                                        item.stornoedByReceiptNumber ? 'bg-rose-50/30' : 'bg-white'
                                      }`}
                                    >
                                      <button
                                        type="button"
                                        onClick={() => onOpenReceipt(item.id)}
                                        className="flex min-w-0 flex-1 items-start justify-between gap-3 text-left"
                                      >
                                        <div className="min-w-0 flex-1 space-y-1">
                                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                                            <span className="font-mono font-bold text-slate-950 tabular-nums">
                                              {item.receiptNumber}
                                            </span>
                                            {item.stornoedByReceiptNumber && (
                                              <span className="inline-flex items-center gap-1 rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-bold text-rose-800">
                                                <Ban className="h-2.5 w-2.5" />
                                                Stornováno ({item.stornoedByReceiptNumber})
                                              </span>
                                            )}
                                            {item.isStorno && (
                                              <span className="rounded border border-rose-200 bg-rose-50 px-1.5 py-0.5 text-[10px] font-bold text-rose-800">
                                                Storno doklad
                                                {item.stornoOfReceiptNumber
                                                  ? ` (k ${item.stornoOfReceiptNumber})`
                                                  : ''}
                                              </span>
                                            )}
                                            <span className="text-slate-300" aria-hidden="true">
                                              ·
                                            </span>
                                            <span className="font-medium text-slate-700">
                                              {item.registerName}
                                            </span>
                                            <span className="text-slate-300" aria-hidden="true">
                                              ·
                                            </span>
                                            <span className="font-mono text-slate-600 tabular-nums">
                                              {formatTimeOnlyCs(item.createdAt)}
                                            </span>
                                            <span className="text-slate-300" aria-hidden="true">
                                              ·
                                            </span>
                                            <span className="text-slate-600">
                                              {paymentMethodLabel(item.paymentMethod)}
                                            </span>
                                            {item.variableSymbol && (
                                              <>
                                                <span className="text-slate-300" aria-hidden="true">
                                                  ·
                                                </span>
                                                <span className="font-mono text-teal-800 tabular-nums">
                                                  VS {item.variableSymbol}
                                                </span>
                                              </>
                                            )}
                                          </div>

                                          <p className="truncate text-xs text-slate-600">
                                            {item.itemsPreview}
                                          </p>

                                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] tabular-nums">
                                            <Clock className="h-3 w-3 text-slate-400 shrink-0" />
                                            <span
                                              className={
                                                item.eetStatus === 'sent_immediate'
                                                  ? 'font-semibold text-teal-700'
                                                  : item.eetStatus === 'sent_delayed'
                                                    ? 'font-semibold text-indigo-700'
                                                    : item.eetStatus === 'pending_offline'
                                                      ? 'font-semibold text-amber-700'
                                                      : item.eetStatus === 'expired_offline'
                                                        ? 'font-semibold text-rose-700'
                                                        : 'text-slate-500'
                                              }
                                            >
                                              {eetDeliveryStatusLabel(item.eetStatus)}
                                            </span>
                                            {item.eetRequested &&
                                              item.eetStatus !== 'not_registered' && (
                                                <span
                                                  className={
                                                    item.eetEnvironment === 'production'
                                                      ? 'font-medium text-teal-800'
                                                      : 'font-medium text-amber-700'
                                                  }
                                                >
                                                  (
                                                  {item.eetEnvironment === 'production'
                                                    ? 'Ostré EET'
                                                    : 'Testovací EET'}
                                                  )
                                                </span>
                                              )}
                                            {item.eetStatus === 'sent_immediate' && item.eetSentAt && (
                                              <span className="text-slate-500">
                                                v {formatTimeOnlyCs(item.eetSentAt)}
                                              </span>
                                            )}
                                            {item.eetStatus === 'pending_offline' &&
                                              item.eetGeneratedOfflineAt && (
                                                <span className="text-amber-800">
                                                  Vystaveno offline{' '}
                                                  {formatDateTimeCs(item.eetGeneratedOfflineAt)}
                                                  {item.offlineSnapshot?.syncedToServerAt
                                                    ? ` · Na serveru ${formatDateTimeCs(item.offlineSnapshot.syncedToServerAt)}`
                                                    : ''}
                                                </span>
                                              )}
                                            {item.eetStatus === 'expired_offline' && (
                                              <span className="text-rose-800">
                                                Vyřazeno po 48 h (neodesláno)
                                              </span>
                                            )}
                                            {item.stornoedByReceiptNumber &&
                                              (item.stornoEetSentAt || item.stornoedAt) && (
                                                <span className="font-medium text-rose-800">
                                                  ·{' '}
                                                  {item.stornoEetSentAt
                                                    ? `EET storno ${formatDateTimeCs(item.stornoEetSentAt)}`
                                                    : `Storno ${formatDateTimeCs(item.stornoedAt)}`}
                                                  {' (2 EET záznamy)'}
                                                </span>
                                              )}
                                            {item.printedAt ? (
                                              <span className="font-medium text-teal-700">
                                                · Vytištěno
                                              </span>
                                            ) : (
                                              <span className="text-slate-400">· Nevytištěno</span>
                                            )}
                                          </div>
                                        </div>

                                        <div className="flex items-center gap-2 shrink-0">
                                          <div className="text-right">
                                            <div
                                              className={`font-mono text-sm font-bold tabular-nums ${
                                                item.isStorno
                                                  ? 'text-rose-700'
                                                  : item.stornoedByReceiptNumber
                                                    ? 'text-slate-400 line-through'
                                                    : item.isSummaryOnly
                                                      ? 'text-slate-500'
                                                      : 'text-slate-950'
                                              }`}
                                            >
                                              {formatCzk(item.totalAmount)}
                                            </div>
                                            {item.eetFik && (
                                              <div className="font-mono text-[10px] text-slate-400">
                                                FIK {item.eetFik.slice(0, 8)}…
                                              </div>
                                            )}
                                          </div>
                                          <ChevronRight className="h-4 w-4 text-slate-400" />
                                        </div>
                                      </button>

                                      {stornoCheck.allowed && (
                                        <button
                                          type="button"
                                          onClick={() => setStornoModalReceipt(item)}
                                          title="Stornovat účtenku a odeslat storno do EET (do 48 h)"
                                          aria-label={`Stornovat doklad ${item.receiptNumber}`}
                                          className="inline-flex h-9 items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 text-xs font-semibold text-rose-700 hover:bg-rose-100 shrink-0"
                                        >
                                          <Ban className="h-3.5 w-3.5" />
                                          <span className="hidden sm:inline">Stornovat</span>
                                        </button>
                                      )}

                                      <button
                                        type="button"
                                        disabled={Boolean(reprintingId)}
                                        onClick={() => void handleQuickReprint(item.id)}
                                        title="Opakovaný tisk účtenky na WiFi tiskárně"
                                        aria-label={`Znovu vytisknout doklad ${item.receiptNumber}`}
                                        className="inline-flex h-9 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-semibold text-teal-800 hover:bg-teal-50 disabled:opacity-50 shrink-0"
                                      >
                                        {reprintingId === item.id ? (
                                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                        ) : (
                                          <Printer className="h-3.5 w-3.5" />
                                        )}
                                        <span className="hidden sm:inline">Tisk</span>
                                      </button>
                                    </li>
                                  );
                                })}
                              </ul>

                              {recState.total > DAY_RECEIPTS_PAGE_SIZE && (() => {
                                const totalDayPages = Math.max(
                                  1,
                                  Math.ceil(recState.total / DAY_RECEIPTS_PAGE_SIZE)
                                );
                                return (
                                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 bg-slate-50/70 px-4 py-3 text-xs text-slate-600">
                                    <span className="tabular-nums">
                                      Strana <strong>{recState.page}</strong> z{' '}
                                      <strong>{totalDayPages}</strong> (po {DAY_RECEIPTS_PAGE_SIZE}, celkem{' '}
                                      {recState.total} dokladů dne)
                                    </span>
                                    <div className="flex items-center gap-1.5">
                                      <button
                                        type="button"
                                        disabled={recState.loading || recState.page <= 1}
                                        onClick={() =>
                                          void loadDayReceipts(
                                            day.date,
                                            (recState.page - 2) * DAY_RECEIPTS_PAGE_SIZE,
                                            false,
                                            recState.filter
                                          )
                                        }
                                        className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-45"
                                      >
                                        <ChevronLeft className="h-3.5 w-3.5" />
                                        <span>Předchozí</span>
                                      </button>
                                      <button
                                        type="button"
                                        disabled={recState.loading || recState.page >= totalDayPages}
                                        onClick={() =>
                                          void loadDayReceipts(
                                            day.date,
                                            recState.page * DAY_RECEIPTS_PAGE_SIZE,
                                            false,
                                            recState.filter
                                          )
                                        }
                                        className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-45"
                                      >
                                        <span>Další</span>
                                        <ChevronRight className="h-3.5 w-3.5" />
                                      </button>
                                    </div>
                                  </div>
                                );
                              })()}
                            </>
                          );
                        })()}
                      </div>
                    )}
                  </section>
                );
              })}
            </div>
          )}
        </>
      )}

      {/* ==================== SECTION 2: MULTI-REGISTER & EET CERTIFICATES ==================== */}
      {section === 'registers' && (
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-base font-bold text-slate-950">
                Evidence pokladen a EET certifikátů
              </h2>
              <p className="text-xs text-slate-500">
                Každá pokladna má vlastní název, ID provozovny/pokladny, bankovní účet pro QR
                platby a uložený šifrovaný EET certifikát (.p12 / .pfx / .pem).
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setRegErrors({});
                setRegModal({
                  mode: 'new',
                  name: '',
                  idProvoz: '11',
                  idPokl: `POKL-0${registers.length + 1}`,
                  bankParts: { prefix: '', accountNumber: '', bankCode: '', swift: '' },
                  existingPlaygroundCertName: null,
                  playgroundCertFileName: null,
                  playgroundCertBase64: null,
                  playgroundCertPassphrase: '',
                  removePlaygroundCertificate: false,
                  existingProductionCertName: null,
                  productionCertFileName: null,
                  productionCertBase64: null,
                  productionCertPassphrase: '',
                  removeProductionCertificate: false,
                });
              }}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-teal-700 px-4 text-xs font-semibold text-white hover:bg-teal-800 whitespace-nowrap"
            >
              <Plus className="h-4 w-4" />
              <span>Přidat pokladnu</span>
            </button>
          </div>

          {registers.length === 0 ? (
            <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center">
              <p className="text-sm font-medium text-slate-700">
                Zatím nemáte evidovanou žádnou pokladnu.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {registers.map((reg) => {
                const isActive = customer.activeRegisterId === reg.id;
                return (
                  <div
                    key={reg.id}
                    className={`flex flex-col justify-between rounded-2xl border bg-white p-5 ${
                      isActive ? 'border-teal-700 ring-1 ring-teal-700/20' : 'border-slate-200'
                    }`}
                  >
                    <div className="space-y-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <h3 className="truncate font-display text-base font-bold text-slate-950">
                            {reg.name}
                          </h3>
                          <div className="mt-0.5 font-mono text-xs text-slate-500">
                            ID provozovny: {reg.idProvoz} · ID pokladny: {reg.idPokl}
                          </div>
                        </div>
                        {isActive && (
                          <span className="text-xs font-semibold text-teal-700 whitespace-nowrap">
                            Aktivní v pokladně
                          </span>
                        )}
                      </div>

                      {/* Bank account for QR payments */}
                      <div className="rounded-xl border border-slate-200 bg-[#f4f5f7] p-3 text-xs">
                        {reg.bankAccount ? (
                          <div className="space-y-0.5">
                            <div className="text-[11px] font-medium text-slate-500">
                              Účet pro QR platbu
                            </div>
                            <div className="font-mono font-semibold text-slate-900">
                              {reg.bankAccount}
                              {reg.bankSwift ? ` · SWIFT: ${reg.bankSwift}` : ''}
                            </div>
                            {toCzechIban(reg.bankAccount) && (
                              <div className="font-mono text-[10px] text-teal-800">
                                IBAN: {toCzechIban(reg.bankAccount)}
                                {reg.bankSwift ? `+${reg.bankSwift}` : ''}
                              </div>
                            )}
                          </div>
                        ) : (
                          <div className="text-amber-800">
                            Účet pro QR platbu u této pokladny nenastaven (doplňte v „Upravit“).
                          </div>
                        )}
                      </div>

                      {/* Dual EET Certificate Status: Testovací (Playground) + Ostrý (Produkce) */}
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <div
                          className={`rounded-xl border p-3 text-xs ${
                            customer.eetEnvironment === 'playground'
                              ? 'border-amber-300 bg-amber-50/40'
                              : 'border-slate-200 bg-[#f4f5f7]'
                          }`}
                        >
                          <div className="mb-1 flex items-center justify-between gap-1">
                            <span className="text-[11px] font-bold uppercase tracking-wide text-slate-600">
                              Testovací (Playground)
                            </span>
                            {customer.eetEnvironment === 'playground' && (
                              <span className="text-[10px] font-semibold text-amber-800">
                                Aktivní prostředí
                              </span>
                            )}
                          </div>
                          {reg.hasPlaygroundCertificate ? (
                            <div className="space-y-0.5">
                              <div className="flex items-center gap-1.5 font-semibold text-teal-800">
                                <KeyRound className="h-3.5 w-3.5 shrink-0" />
                                <span className="truncate">{reg.playgroundCertificateFileName}</span>
                              </div>
                              <div className="font-mono text-[10px] text-slate-500 truncate">
                                SHA-256: {reg.playgroundCertificateFingerprint?.slice(0, 18)}…
                              </div>
                              <div className="text-[10px] text-slate-500">
                                {formatDateTimeCs(reg.playgroundCertificateUploadedAt ?? undefined)}
                              </div>
                            </div>
                          ) : (
                            <div className="flex items-center gap-1.5 text-amber-800">
                              <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                              <span>Nenahrán</span>
                            </div>
                          )}
                        </div>

                        <div
                          className={`rounded-xl border p-3 text-xs ${
                            customer.eetEnvironment === 'production'
                              ? 'border-teal-300 bg-teal-50/40'
                              : 'border-slate-200 bg-[#f4f5f7]'
                          }`}
                        >
                          <div className="mb-1 flex items-center justify-between gap-1">
                            <span className="text-[11px] font-bold uppercase tracking-wide text-slate-600">
                              Ostrý (Produkce)
                            </span>
                            {customer.eetEnvironment === 'production' && (
                              <span className="text-[10px] font-semibold text-teal-800">
                                Aktivní prostředí
                              </span>
                            )}
                          </div>
                          {reg.hasProductionCertificate ? (
                            <div className="space-y-0.5">
                              <div className="flex items-center gap-1.5 font-semibold text-teal-800">
                                <KeyRound className="h-3.5 w-3.5 shrink-0" />
                                <span className="truncate">{reg.productionCertificateFileName}</span>
                              </div>
                              <div className="font-mono text-[10px] text-slate-500 truncate">
                                SHA-256: {reg.productionCertificateFingerprint?.slice(0, 18)}…
                              </div>
                              <div className="text-[10px] text-slate-500">
                                {formatDateTimeCs(reg.productionCertificateUploadedAt ?? undefined)}
                              </div>
                            </div>
                          ) : (
                            <div className="flex items-center gap-1.5 text-amber-800">
                              <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                              <span>Nenahrán</span>
                            </div>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3">
                      {!isActive ? (
                        <button
                          type="button"
                          onClick={() => onSaveCustomer({ activeRegisterId: reg.id })}
                          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-slate-900 px-3.5 text-xs font-semibold text-white hover:bg-slate-800"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          <span>Používat pro prodej</span>
                        </button>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-xs font-medium text-teal-700">
                          <CheckCircle2 className="h-4 w-4" />
                          Vybrána pro tento telefon
                        </span>
                      )}

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            setRegErrors({});
                            setRegModal({
                              mode: 'edit',
                              id: reg.id,
                              name: reg.name,
                              idProvoz: reg.idProvoz,
                              idPokl: reg.idPokl,
                              bankParts: parseCzechBankAccountParts(reg.bankAccount, reg.bankSwift),
                              existingPlaygroundCertName: reg.playgroundCertificateFileName,
                              playgroundCertFileName: null,
                              playgroundCertBase64: null,
                              playgroundCertPassphrase: '',
                              removePlaygroundCertificate: false,
                              existingProductionCertName: reg.productionCertificateFileName,
                              productionCertFileName: null,
                              productionCertBase64: null,
                              productionCertPassphrase: '',
                              removeProductionCertificate: false,
                            });
                          }}
                          className="inline-flex min-h-[40px] items-center gap-1 rounded-xl border border-slate-200 px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                          <span>Upravit / Certifikáty</span>
                        </button>
                        {registers.length > 1 && (
                          <button
                            type="button"
                            onClick={() => handleDeleteRegister(reg)}
                            aria-label={`Smazat pokladnu ${reg.name}`}
                            className="flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 text-slate-500 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* ==================== SECTION 3: COMPANY PROFILE (ULICE, PČ, PSČ, MĚSTO) & EET ENV ==================== */}
      {section === 'company' && (
        <form
          onSubmit={handleSaveCompany}
          noValidate
          className="space-y-5 rounded-2xl border border-slate-200 bg-white p-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
            <div>
              <h2 className="font-display text-base font-bold text-slate-950">
                Základní údaje společnosti a EET prostředí
              </h2>
              <p className="text-xs text-slate-500">
                Údaje se propisují na každou účtenku, do EET zpráv i do účetních Excelů.
              </p>
            </div>
            <button
              type="submit"
              disabled={savingCompany}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-teal-700 px-5 text-xs font-semibold text-white hover:bg-teal-800 disabled:opacity-60"
            >
              <Save className="h-4 w-4" />
              <span>{savingCompany ? 'Ukládám…' : 'Uložit údaje'}</span>
            </button>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="adm-name" className="block text-xs font-semibold text-slate-700">
                Název společnosti / provozovny *
              </label>
              <input
                id="adm-name"
                type="text"
                aria-invalid={Boolean(companyErrors.stallName)}
                value={companyForm.stallName}
                onChange={(e) => {
                  setCompanyForm({ ...companyForm, stallName: e.target.value });
                  clearCompanyErr('stallName');
                }}
                className={fieldControlClass(
                  Boolean(companyErrors.stallName),
                  'mt-1.5 min-h-[44px] w-full rounded-xl border px-3.5 text-sm focus:outline-none'
                )}
              />
              {companyErrors.stallName && (
                <p role="alert" className="mt-1 text-xs font-medium text-rose-700">
                  {companyErrors.stallName}
                </p>
              )}
            </div>

            <div>
              <label htmlFor="adm-owner" className="block text-xs font-semibold text-slate-700">
                Provozovatel / kontaktní osoba
              </label>
              <input
                id="adm-owner"
                type="text"
                value={companyForm.ownerName}
                onChange={(e) => setCompanyForm({ ...companyForm, ownerName: e.target.value })}
                className="mt-1.5 min-h-[44px] w-full rounded-xl border border-slate-300 px-3.5 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="adm-ico" className="block text-xs font-semibold text-slate-700">
                IČ *
              </label>
              <input
                id="adm-ico"
                type="text"
                aria-invalid={Boolean(companyErrors.ico)}
                value={companyForm.ico}
                onChange={(e) => {
                  setCompanyForm({ ...companyForm, ico: e.target.value });
                  clearCompanyErr('ico');
                }}
                className={fieldControlClass(
                  Boolean(companyErrors.ico),
                  'mt-1.5 min-h-[44px] w-full rounded-xl border px-3.5 font-mono text-sm focus:outline-none'
                )}
              />
              {companyErrors.ico && (
                <p role="alert" className="mt-1 text-xs font-medium text-rose-700">
                  {companyErrors.ico}
                </p>
              )}
            </div>

            <div>
              <label htmlFor="adm-dic" className="block text-xs font-semibold text-slate-700">
                DIČ (případné / volitelné)
              </label>
              <input
                id="adm-dic"
                type="text"
                value={companyForm.dic}
                onChange={(e) => setCompanyForm({ ...companyForm, dic: e.target.value })}
                placeholder="CZ04829173"
                className="mt-1.5 min-h-[44px] w-full rounded-xl border border-slate-300 px-3.5 font-mono text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
              />
            </div>
          </div>

          {/* Structured Address: Ulice, pč, PSČ, Město */}
          <div className="space-y-2 border-t border-slate-100 pt-4">
            <h3 className="text-xs font-semibold text-slate-800">Adresa společnosti</h3>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
              <div className="sm:col-span-5">
                <label htmlFor="adm-street" className="block text-xs font-medium text-slate-600">
                  Ulice
                </label>
                <input
                  id="adm-street"
                  type="text"
                  value={companyForm.street}
                  onChange={(e) => setCompanyForm({ ...companyForm, street: e.target.value })}
                  placeholder="Náměstí Míru"
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3.5 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
                />
              </div>
              <div className="sm:col-span-2">
                <label htmlFor="adm-pc" className="block text-xs font-medium text-slate-600">
                  Pč (č.p.)
                </label>
                <input
                  id="adm-pc"
                  type="text"
                  value={companyForm.houseNumber}
                  onChange={(e) => setCompanyForm({ ...companyForm, houseNumber: e.target.value })}
                  placeholder="14"
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 font-mono text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
                />
              </div>
              <div className="sm:col-span-2">
                <label htmlFor="adm-psc" className="block text-xs font-medium text-slate-600">
                  PSČ
                </label>
                <input
                  id="adm-psc"
                  type="text"
                  value={companyForm.postalCode}
                  onChange={(e) => setCompanyForm({ ...companyForm, postalCode: e.target.value })}
                  placeholder="120 00"
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 font-mono text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
                />
              </div>
              <div className="sm:col-span-3">
                <label htmlFor="adm-city" className="block text-xs font-medium text-slate-600">
                  Město
                </label>
                <input
                  id="adm-city"
                  type="text"
                  value={companyForm.city}
                  onChange={(e) => setCompanyForm({ ...companyForm, city: e.target.value })}
                  placeholder="Praha 2"
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3.5 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
                />
              </div>
            </div>
          </div>

          {/* EET Environment & VAT Payer Settings */}
          <div className="grid grid-cols-1 gap-4 border-t border-slate-100 pt-4 sm:grid-cols-2">
            <div>
              <span className="block text-xs font-semibold text-slate-700">
                Prostředí EET (Testovací vs. Ostré)
              </span>
              <div className="mt-1.5 grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1">
                <button
                  type="button"
                  onClick={() => setCompanyForm({ ...companyForm, eetEnvironment: 'playground' })}
                  className={`min-h-[42px] rounded-lg px-2 text-xs font-semibold ${
                    companyForm.eetEnvironment === 'playground'
                      ? 'bg-white text-slate-950 shadow-xs'
                      : 'text-slate-600'
                  }`}
                >
                  Playground (test)
                </button>
                <button
                  type="button"
                  onClick={() => setCompanyForm({ ...companyForm, eetEnvironment: 'production' })}
                  className={`min-h-[42px] rounded-lg px-2 text-xs font-semibold ${
                    companyForm.eetEnvironment === 'production'
                      ? 'bg-teal-700 text-white shadow-xs'
                      : 'text-slate-600'
                  }`}
                >
                  Ostré prostředí
                </button>
              </div>
              <p className="mt-1.5 text-[11px] leading-relaxed text-slate-500">
                {companyForm.eetEnvironment === 'production'
                  ? 'Živý SOAP v4.1 endpoint: https://trzbyeet.gov.cz/eet/services/EETServiceSOAP/v4 — vyžaduje nahraný ostrý certifikát z DIS+ / MOJE daně.'
                  : 'Živý SOAP v4.1 endpoint: https://pg.trzbyeet.gov.cz/eet/services/EETServiceSOAP/v4 — vyžaduje nahraný testovací certifikát (CAEET Playground, POK končí -ff).'}
              </p>
            </div>

            <div>
              <span className="block text-xs font-semibold text-slate-700">
                Daňový režim zákazníka
              </span>
              <div className="mt-1.5 grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1">
                <button
                  type="button"
                  onClick={() => setCompanyForm({ ...companyForm, isVatPayer: true })}
                  className={`min-h-[42px] rounded-lg px-2 text-xs font-semibold ${
                    companyForm.isVatPayer ? 'bg-white text-slate-950 shadow-xs' : 'text-slate-600'
                  }`}
                >
                  Plátce DPH
                </button>
                <button
                  type="button"
                  onClick={() => setCompanyForm({ ...companyForm, isVatPayer: false })}
                  className={`min-h-[42px] rounded-lg px-2 text-xs font-semibold ${
                    !companyForm.isVatPayer ? 'bg-white text-slate-950 shadow-xs' : 'text-slate-600'
                  }`}
                >
                  Neplátce DPH
                </button>
              </div>
              <p className="mt-1.5 text-[11px] leading-relaxed text-slate-500">
                {companyForm.isVatPayer
                  ? 'Plátce DPH: účtenka zobrazuje rozpis DPH a do EET v4.1 se odesílá celk_trzba + EIČ.'
                  : 'Neplátce DPH: účtenka i EET v4.1 evidují pouze celkovou částku bez DPH.'}
              </p>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-xs font-semibold text-slate-800">
                  Ověření živého spojení s Finanční správou (EET v4.1)
                </div>
                <p className="mt-0.5 text-[11px] text-slate-500">
                  Odešle podepsanou ověřovací zprávu (<code className="font-mono">overeni=&quot;true&quot;</code>) pomocí certifikátu aktivní pokladny — nevytváří skutečnou tržbu.
                </p>
              </div>
              <button
                type="button"
                disabled={testingEet}
                onClick={async () => {
                  setTestingEet(true);
                  setEetTestResult(null);
                  try {
                    const res = await apiClient.testEetConnection(customer.activeRegisterId);
                    setEetTestResult(res);
                  } catch (err) {
                    setEetTestResult({
                      ok: false,
                      endpoint:
                        customer.eetEnvironment === 'production'
                          ? 'https://trzbyeet.gov.cz/eet/services/EETServiceSOAP/v4'
                          : 'https://pg.trzbyeet.gov.cz/eet/services/EETServiceSOAP/v4',
                      environment: customer.eetEnvironment,
                      message:
                        err instanceof Error ? err.message : 'Test spojení s EET se nezdařil.',
                      warnings: [],
                    });
                  } finally {
                    setTestingEet(false);
                  }
                }}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-teal-700 bg-white px-3 text-xs font-semibold text-teal-800 hover:bg-teal-50 disabled:opacity-60"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${testingEet ? 'animate-spin' : ''}`} />
                {testingEet ? 'Ověřuji spojení…' : 'Otestovat spojení s EET'}
              </button>
            </div>

            {eetTestResult && (
              <div
                role="status"
                className={`mt-3 rounded-lg border px-3 py-2.5 text-xs ${
                  eetTestResult.ok
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                    : 'border-rose-200 bg-rose-50 text-rose-900'
                }`}
              >
                <div className="font-semibold">{eetTestResult.message}</div>
                <div className="mt-1 font-mono text-[11px] opacity-80">
                  Endpoint: {eetTestResult.endpoint}
                  {eetTestResult.httpStatus ? ` · HTTP ${eetTestResult.httpStatus}` : ''}
                  {eetTestResult.certificateSubject
                    ? ` · Certifikát: ${eetTestResult.certificateSubject}`
                    : ''}
                </div>
                {eetTestResult.warnings.length > 0 && (
                  <ul className="mt-1 list-disc pl-4 text-[11px]">
                    {eetTestResult.warnings.map((w, idx) => (
                      <li key={idx}>{w}</li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>

          <div>
            <label htmlFor="adm-proxy" className="block text-xs font-semibold text-slate-700">
              Volitelná vlastní HTTPS EET adresa (ponechte prázdné pro přímé volání Finanční správy trzbyeet.gov.cz)
            </label>
            <input
              id="adm-proxy"
              type="url"
              aria-invalid={Boolean(companyErrors.eetCustomUrl)}
              value={companyForm.eetCustomUrl}
              onChange={(e) => {
                setCompanyForm({ ...companyForm, eetCustomUrl: e.target.value });
                clearCompanyErr('eetCustomUrl');
              }}
              placeholder="https://pg.trzbyeet.gov.cz/eet/services/EETServiceSOAP/v4"
              className={fieldControlClass(
                Boolean(companyErrors.eetCustomUrl),
                'mt-1.5 min-h-[44px] w-full rounded-xl border px-3.5 font-mono text-xs focus:outline-none'
              )}
            />
            {companyErrors.eetCustomUrl && (
              <p role="alert" className="mt-1 text-xs font-medium text-rose-700">
                {companyErrors.eetCustomUrl}
              </p>
            )}
          </div>
        </form>
      )}

      {/* ==================== REGISTER & CERTIFICATE MODAL ==================== */}
      {regModal && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/55 p-0 backdrop-blur-xs sm:items-center sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Pokladna a EET certifikát"
          onClick={(e) => {
            if (e.target === e.currentTarget) setRegModal(null);
          }}
        >
          <form
            onSubmit={handleSaveRegister}
            noValidate
            className="w-full max-w-md overflow-hidden rounded-t-3xl bg-white shadow-2xl sm:rounded-2xl pb-safe"
          >
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <h2 className="font-display text-base font-bold text-slate-900">
                {regModal.mode === 'new' ? 'Nová pokladna' : 'Upravit pokladnu a certifikát'}
              </h2>
              <button
                type="button"
                onClick={() => setRegModal(null)}
                className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="space-y-4 p-5">
              <div>
                <label htmlFor="reg-name" className="block text-xs font-semibold text-slate-700">
                  Název pokladny *
                </label>
                <input
                  id="reg-name"
                  type="text"
                  aria-invalid={Boolean(regErrors.name)}
                  value={regModal.name}
                  onChange={(e) => {
                    setRegModal({ ...regModal, name: e.target.value });
                    clearRegErr('name');
                  }}
                  placeholder="např. Stánek 2 — Farmářský trh"
                  className={fieldControlClass(
                    Boolean(regErrors.name),
                    'mt-1.5 min-h-[44px] w-full rounded-xl border px-3.5 text-sm focus:outline-none'
                  )}
                />
                {regErrors.name && (
                  <p role="alert" className="mt-1 text-xs font-medium text-rose-700">
                    {regErrors.name}
                  </p>
                )}
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="reg-provoz" className="block text-xs font-semibold text-slate-700">
                    ID provozovny (EET) *
                  </label>
                  <input
                    id="reg-provoz"
                    type="text"
                    aria-invalid={Boolean(regErrors.idProvoz)}
                    value={regModal.idProvoz}
                    onChange={(e) => {
                      setRegModal({ ...regModal, idProvoz: e.target.value });
                      clearRegErr('idProvoz');
                    }}
                    className={fieldControlClass(
                      Boolean(regErrors.idProvoz),
                      'mt-1.5 min-h-[44px] w-full rounded-xl border px-3 font-mono text-sm focus:outline-none'
                    )}
                  />
                  {regErrors.idProvoz && (
                    <p role="alert" className="mt-1 text-xs font-medium text-rose-700">
                      {regErrors.idProvoz}
                    </p>
                  )}
                </div>
                <div>
                  <label htmlFor="reg-pokl" className="block text-xs font-semibold text-slate-700">
                    ID pokladny (EET) *
                  </label>
                  <input
                    id="reg-pokl"
                    type="text"
                    aria-invalid={Boolean(regErrors.idPokl)}
                    value={regModal.idPokl}
                    onChange={(e) => {
                      setRegModal({ ...regModal, idPokl: e.target.value });
                      clearRegErr('idPokl');
                    }}
                    className={fieldControlClass(
                      Boolean(regErrors.idPokl),
                      'mt-1.5 min-h-[44px] w-full rounded-xl border px-3 font-mono text-sm focus:outline-none'
                    )}
                  />
                  {regErrors.idPokl && (
                    <p role="alert" className="mt-1 text-xs font-medium text-rose-700">
                      {regErrors.idPokl}
                    </p>
                  )}
                </div>
              </div>

              <CzechBankAccountFields
                value={regModal.bankParts}
                onChange={(next, changedKey) => {
                  setRegModal({ ...regModal, bankParts: next });
                  clearRegErr(changedKey);
                  if (changedKey === 'bankCode') clearRegErr('swift');
                }}
                errors={{
                  prefix: regErrors.prefix,
                  accountNumber: regErrors.accountNumber,
                  bankCode: regErrors.bankCode,
                  swift: regErrors.swift,
                }}
                label="Bankovní účet pokladny pro QR platby (SPAYD)"
                helperText="Zadejte předčíslí (volitelné), číslo účtu, kód banky a SWIFT/BIC (doplní se automaticky dle ČNB). Tento účet se vloží do QR platby u každé účtenky z této pokladny."
              />

              {/* Dual Certificate Upload Boxes: Testovací (Playground) & Ostrý (Produkce) */}
              <div className="space-y-3">
                <p className="text-[11px] text-slate-500">
                  Můžete mít nahrané oba certifikáty současně (šifrují se AES-256-GCM na serveru).
                  Při odesílání se automaticky použije certifikát odpovídající zvolenému prostředí EET.
                </p>

                {/* 1. Testovací (Playground) Certificate */}
                <div
                  className={`space-y-2 rounded-xl border bg-[#f9fafb] p-3.5 ${
                    regErrors.playgroundCertificate ? 'border-rose-500' : 'border-slate-200'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 text-xs font-semibold text-slate-800">
                    <div className="flex items-center gap-2">
                      <ShieldCheck className="h-4 w-4 text-amber-600" />
                      <span>Testovací certifikát — EET Playground (.p12 / .pfx / .pem)</span>
                    </div>
                  </div>

                  {regModal.playgroundCertFileName ? (
                    <div className="text-xs font-medium text-teal-800">
                      Vybrán nový soubor: {regModal.playgroundCertFileName}
                    </div>
                  ) : regModal.existingPlaygroundCertName && !regModal.removePlaygroundCertificate ? (
                    <div className="flex items-center justify-between gap-2 text-xs text-slate-700">
                      <span className="truncate">Aktuální: {regModal.existingPlaygroundCertName}</span>
                      <button
                        type="button"
                        onClick={() =>
                          setRegModal({ ...regModal, removePlaygroundCertificate: true })
                        }
                        className="text-rose-700 hover:underline shrink-0"
                      >
                        Odebrat
                      </button>
                    </div>
                  ) : (
                    <div className="text-xs text-slate-500">
                      Testovací certifikát není vybrán (z balíčku CAEET_Playground z eet.gov.cz).
                    </div>
                  )}

                  <label className="flex min-h-[40px] cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50">
                    <Upload className="h-4 w-4 text-amber-600" />
                    <span>Nahrát testovací certifikát (.p12 / .pfx / .pem)</span>
                    <input
                      type="file"
                      accept=".p12,.pfx,.pem,.crt,.cer"
                      onChange={(e) => handleCertFileChange('playground', e)}
                      className="sr-only"
                    />
                  </label>

                  {regErrors.playgroundCertificate && (
                    <p role="alert" className="text-xs font-medium text-rose-700">
                      {regErrors.playgroundCertificate}
                    </p>
                  )}

                  {regModal.playgroundCertBase64 && (
                    <div>
                      <label
                        htmlFor="reg-playground-cert-pass"
                        className="block text-[11px] font-medium text-slate-600"
                      >
                        Heslo k testovacímu certifikátu (volitelné — ukládá se šifrovaně)
                      </label>
                      <input
                        id="reg-playground-cert-pass"
                        type="password"
                        value={regModal.playgroundCertPassphrase}
                        onChange={(e) =>
                          setRegModal({ ...regModal, playgroundCertPassphrase: e.target.value })
                        }
                        placeholder="Heslo k testovacímu .p12 certifikátu (např. eet)"
                        className="mt-1 min-h-[40px] w-full rounded-lg border border-slate-300 bg-white px-3 text-xs focus:border-teal-700 focus:outline-none"
                      />
                    </div>
                  )}
                </div>

                {/* 2. Ostrý (Produkce) Certificate */}
                <div
                  className={`space-y-2 rounded-xl border bg-[#f9fafb] p-3.5 ${
                    regErrors.productionCertificate ? 'border-rose-500' : 'border-slate-200'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 text-xs font-semibold text-slate-800">
                    <div className="flex items-center gap-2">
                      <ShieldCheck className="h-4 w-4 text-teal-700" />
                      <span>Ostrý certifikát — Produkční EET (.p12 / .pfx / .pem)</span>
                    </div>
                  </div>

                  {regModal.productionCertFileName ? (
                    <div className="text-xs font-medium text-teal-800">
                      Vybrán nový soubor: {regModal.productionCertFileName}
                    </div>
                  ) : regModal.existingProductionCertName && !regModal.removeProductionCertificate ? (
                    <div className="flex items-center justify-between gap-2 text-xs text-slate-700">
                      <span className="truncate">Aktuální: {regModal.existingProductionCertName}</span>
                      <button
                        type="button"
                        onClick={() =>
                          setRegModal({ ...regModal, removeProductionCertificate: true })
                        }
                        className="text-rose-700 hover:underline shrink-0"
                      >
                        Odebrat
                      </button>
                    </div>
                  ) : (
                    <div className="text-xs text-slate-500">
                      Ostrý certifikát není vybrán (z portálu MOJE daně / DIS+).
                    </div>
                  )}

                  <label className="flex min-h-[40px] cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50">
                    <Upload className="h-4 w-4 text-teal-700" />
                    <span>Nahrát ostrý certifikát (.p12 / .pfx / .pem)</span>
                    <input
                      type="file"
                      accept=".p12,.pfx,.pem,.crt,.cer"
                      onChange={(e) => handleCertFileChange('production', e)}
                      className="sr-only"
                    />
                  </label>

                  {regErrors.productionCertificate && (
                    <p role="alert" className="text-xs font-medium text-rose-700">
                      {regErrors.productionCertificate}
                    </p>
                  )}

                  {regModal.productionCertBase64 && (
                    <div>
                      <label
                        htmlFor="reg-production-cert-pass"
                        className="block text-[11px] font-medium text-slate-600"
                      >
                        Heslo k ostrému certifikátu (volitelné — ukládá se šifrovaně)
                      </label>
                      <input
                        id="reg-production-cert-pass"
                        type="password"
                        value={regModal.productionCertPassphrase}
                        onChange={(e) =>
                          setRegModal({ ...regModal, productionCertPassphrase: e.target.value })
                        }
                        placeholder="Heslo k ostrému .p12 certifikátu"
                        className="mt-1 min-h-[40px] w-full rounded-lg border border-slate-300 bg-white px-3 text-xs focus:border-teal-700 focus:outline-none"
                      />
                    </div>
                  )}
                </div>
              </div>

              <div className="flex gap-2 pt-1">
                <button
                  type="submit"
                  disabled={savingReg}
                  className="min-h-[48px] flex-1 rounded-xl bg-teal-700 px-4 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-60"
                >
                  {savingReg ? 'Ukládám…' : 'Uložit pokladnu'}
                </button>
                <button
                  type="button"
                  onClick={() => setRegModal(null)}
                  className="min-h-[48px] rounded-xl border border-slate-200 px-4 text-sm font-medium text-slate-700"
                >
                  Zrušit
                </button>
              </div>
            </div>
          </form>
        </div>
      )}
      {stornoModalReceipt && (
        <StornoConfirmModal
          receipt={stornoModalReceipt}
          submitting={stornoSubmitting}
          onConfirm={handleConfirmStornoModal}
          onClose={() => {
            if (!stornoSubmitting) setStornoModalReceipt(null);
          }}
        />
      )}
    </div>
  );
}
