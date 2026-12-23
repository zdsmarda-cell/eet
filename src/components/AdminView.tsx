import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  ChevronDown,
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
  Users,
  X,
} from 'lucide-react';
import type {
  CustomerProfile,
  DaySummary,
  EetEnvironment,
  PrinterConnectionState,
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
import { buildDailyReportEscPos } from '../lib/bluetoothPrinter';
import { AdminUsersSection } from './AdminUsersSection';

interface AdminViewProps {
  customer: CustomerProfile;
  registers: RegisterItem[];
  printerState: PrinterConnectionState;
  dataRevision: number;
  onOpenReceipt: (receiptId: string) => Promise<void>;
  onPrintDailySummary: (bytes: Uint8Array) => Promise<void>;
  onOpenPrinterModal: () => void;
  onSaveCustomer: (
    partial: Partial<Omit<CustomerProfile, 'id' | 'email' | 'role' | 'createdAt'>>
  ) => Promise<void>;
  onSelfUpdated: (updated: CustomerProfile) => void;
  onRegistersChanged: () => Promise<void>;
  onDataChanged: () => void;
  onToast: (msg: string) => void;
}

type AdminSection = 'sales' | 'registers' | 'company' | 'users';

interface DayReceiptsState {
  items: ReceiptListItem[];
  total: number;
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
  onOpenReceipt,
  onPrintDailySummary,
  onOpenPrinterModal,
  onSaveCustomer,
  onSelfUpdated,
  onRegistersChanged,
  onDataChanged,
  onToast,
}: AdminViewProps) {
  const [section, setSection] = useState<AdminSection>('sales');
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

  // ---- Register (Pokladny & EET Certifikáty) Modal State ----
  const [regModal, setRegModal] = useState<{
    mode: 'new' | 'edit';
    id?: string;
    name: string;
    idProvoz: string;
    idPokl: string;
    existingCertName: string | null;
    certFileName: string | null;
    certBase64: string | null;
    certPassphrase: string;
    removeCertificate: boolean;
  } | null>(null);
  const [savingReg, setSavingReg] = useState(false);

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
  const [savingCompany, setSavingCompany] = useState(false);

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

  const fetchDays = useCallback(async () => {
    setLoadingDays(true);
    try {
      const res = await apiClient.getDaySummaries(selectedMonth);
      setDays(res.days);
      setPendingEetTotal(res.pendingEetTotal);
      setExpandedDate((prev) => {
        if (prev && res.days.some((d) => d.date === prev)) return prev;
        return res.days.length > 0 ? res.days[0].date : null;
      });
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Nepodařilo se načíst přehled dnů.');
    } finally {
      setLoadingDays(false);
    }
  }, [selectedMonth, onToast]);

  useEffect(() => {
    setDayReceipts({});
    fetchDays();
  }, [fetchDays, dataRevision]);

  const loadDayReceipts = useCallback(
    async (date: string, offset: number, append: boolean, eetFilter = 'all') => {
      setDayReceipts((prev) => ({
        ...prev,
        [date]: {
          items: append ? prev[date]?.items ?? [] : [],
          total: prev[date]?.total ?? 0,
          hasMore: prev[date]?.hasMore ?? false,
          loading: true,
          filter: eetFilter,
        },
      }));
      try {
        const page = await apiClient.getDayReceiptsPage({
          date,
          limit: 15,
          offset,
          eetFilter,
        });
        setDayReceipts((prev) => ({
          ...prev,
          [date]: {
            items: append ? [...(prev[date]?.items ?? []), ...page.items] : page.items,
            total: page.total,
            hasMore: page.hasMore,
            loading: false,
            filter: eetFilter,
          },
        }));
      } catch (err) {
        onToast(err instanceof Error ? err.message : 'Chyba při načítání dokladů dne.');
        setDayReceipts((prev) => ({
          ...prev,
          [date]: {
            ...(prev[date] ?? { items: [], total: 0, hasMore: false, filter: eetFilter }),
            loading: false,
          },
        }));
      }
    },
    [onToast]
  );

  useEffect(() => {
    if (!expandedDate || section !== 'sales') return;
    if (!dayReceipts[expandedDate]) {
      loadDayReceipts(expandedDate, 0, false, 'all');
    }
  }, [expandedDate, section, dayReceipts, loadDayReceipts]);

  const handleBatchResend = async () => {
    setBatchResending(true);
    try {
      const res = await apiClient.resendAllPendingEet();
      if (res.sentCount > 0) {
        onToast(`Doposláno ${res.sentCount} z ${res.totalPending} offline účtenek do EET.`);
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
      await apiClient.downloadAccountingExcel(exportFromMonth, exportToMonth);
      onToast('Účetní Excel (.xlsx) byl vygenerován a stažen.');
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
    const bytes = buildDailyReportEscPos({
      customer,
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
    await onPrintDailySummary(bytes);
  };

  // ---- Register Handlers ----

  const handleCertFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !regModal) return;
    if (file.size > 1_000_000) {
      onToast('Soubor certifikátu nesmí přesáhnout 1 MB.');
      return;
    }
    try {
      const base64 = await readFileAsBase64(file);
      setRegModal({
        ...regModal,
        certFileName: file.name,
        certBase64: base64,
        removeCertificate: false,
      });
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Chyba čtení souboru.');
    }
  };

  const handleSaveRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!regModal || !regModal.name.trim()) return;
    setSavingReg(true);
    try {
      if (regModal.mode === 'new') {
        await apiClient.createRegister({
          name: regModal.name.trim(),
          idProvoz: regModal.idProvoz.trim() || '11',
          idPokl: regModal.idPokl.trim() || 'POKL-01',
          certificateFileName: regModal.certFileName,
          certificateBase64: regModal.certBase64,
          certificatePassphrase: regModal.certPassphrase,
        });
        onToast(`Pokladna „${regModal.name.trim()}“ přidána.`);
      } else if (regModal.id) {
        await apiClient.updateRegister(regModal.id, {
          name: regModal.name.trim(),
          idProvoz: regModal.idProvoz.trim() || '11',
          idPokl: regModal.idPokl.trim() || 'POKL-01',
          certificateFileName: regModal.certFileName ?? undefined,
          certificateBase64: regModal.certBase64 ?? undefined,
          certificatePassphrase: regModal.certPassphrase,
          removeCertificate: regModal.removeCertificate,
        });
        onToast(`Pokladna „${regModal.name.trim()}“ aktualizována.`);
      }
      setRegModal(null);
      await onRegistersChanged();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Nepodařilo se uložit pokladnu.');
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
      onToast(err instanceof Error ? err.message : 'Nepodařilo se odstranit pokladnu.');
    }
  };

  const handleSwitchEnvironmentQuick = async (env: EetEnvironment) => {
    if (env === customer.eetEnvironment) return;
    await onSaveCustomer({ eetEnvironment: env });
  };

  const handleSaveCompany = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingCompany(true);
    try {
      await onSaveCustomer(companyForm);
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
      noEet: acc.noEet + d.nonEetCount,
    }),
    { amount: 0, receipts: 0, immediate: 0, delayed: 0, pending: 0, noEet: 0 }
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
        <div className="mt-4 flex items-center gap-1 overflow-x-auto border-t border-slate-100 pt-4">
          {(
            [
              { id: 'sales', label: 'Tržby & Excel', Icon: FileSpreadsheet },
              {
                id: 'registers',
                label: `Pokladny & certifikáty (${registers.length})`,
                Icon: MonitorSmartphone,
              },
              { id: 'company', label: 'Údaje společnosti & EET', Icon: Building2 },
              ...(customer.role === 'admin'
                ? [{ id: 'users' as const, label: 'Uživatelé', Icon: Users }]
                : []),
            ] as const
          ).map(({ id, label, Icon }) => {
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
              </button>
            );
          })}
        </div>
      </section>

      {/* ==================== SECTION 1: SALES, DAILY LAZY HISTORY & EXCEL ==================== */}
      {section === 'sales' && (
        <>
          <section className="rounded-2xl border border-slate-200 bg-white p-5">
            <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
              <div>
                <h2 className="font-display text-base font-bold text-slate-950">
                  Měsíční souhrn a účetní export
                </h2>
                <p className="text-xs text-slate-500">
                  Excel (.xlsx) obsahuje přehled tržeb, rozpis sazeb DPH a auditní časy EET.
                </p>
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

            <div className="mt-5 grid grid-cols-2 gap-4 border-t border-slate-100 pt-4 sm:grid-cols-5">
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
                <div className="mt-0.5 font-mono text-lg font-bold text-slate-900 tabular-nums">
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
                <div className="text-xs text-slate-500">Bez EET / Sumární</div>
                <div className="mt-0.5 font-mono text-lg font-bold text-slate-600 tabular-nums">
                  {monthTotals.noEet}
                </div>
              </div>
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
                    Po doposlání se zaznamená přesný čas doručení a přiřazený FIK.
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
                  onClick={() => setSelectedMonth(m)}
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
                Za měsíc {formatMonthLabelCs(selectedMonth)} nejsou evidovány žádné tržby.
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
                          title="Tisk denní X-uzávěrky na BT tiskárně"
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
                              { id: 'pending_offline', label: 'Čeká offline' },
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

                        {recState?.loading && recState.items.length === 0 ? (
                          <div className="flex items-center gap-2 px-5 py-5 text-xs text-slate-500">
                            <Loader2 className="h-4 w-4 animate-spin text-teal-700" />
                            <span>Načítám doklady dne…</span>
                          </div>
                        ) : !recState || recState.items.length === 0 ? (
                          <div className="px-5 py-6 text-center text-xs text-slate-500">
                            Žádné doklady pro vybraný filtr.
                          </div>
                        ) : (
                          <>
                            <ul className="divide-y divide-slate-100">
                              {recState.items.map((item) => (
                                <li key={item.id}>
                                  <button
                                    type="button"
                                    onClick={() => onOpenReceipt(item.id)}
                                    className="flex w-full items-start justify-between gap-3 bg-white px-4 py-3.5 text-left hover:bg-slate-50 sm:px-5"
                                  >
                                    <div className="min-w-0 flex-1 space-y-1">
                                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                                        <span className="font-mono font-bold text-slate-950 tabular-nums">
                                          {item.receiptNumber}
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
                                        <span className="font-mono text-slate-600 tabular-nums">
                                          {formatTimeOnlyCs(item.createdAt)}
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

                                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] tabular-nums">
                                        <Clock className="h-3 w-3 text-slate-400 shrink-0" />
                                        <span
                                          className={
                                            item.eetStatus === 'sent_immediate'
                                              ? 'font-semibold text-teal-700'
                                              : item.eetStatus === 'sent_delayed'
                                                ? 'font-semibold text-slate-800'
                                                : item.eetStatus === 'pending_offline'
                                                  ? 'font-semibold text-amber-700'
                                                  : 'text-slate-500'
                                          }
                                        >
                                          {eetDeliveryStatusLabel(item.eetStatus)}
                                        </span>
                                        {item.eetRequested && (
                                          <span className="text-slate-400">
                                            ({item.eetEnvironment === 'production' ? 'Ostré' : 'PG'})
                                          </span>
                                        )}
                                        {item.eetStatus === 'sent_immediate' && item.eetSentAt && (
                                          <span className="text-slate-500">
                                            v {formatTimeOnlyCs(item.eetSentAt)}
                                          </span>
                                        )}
                                        {item.eetStatus === 'sent_delayed' && (
                                          <span className="text-slate-500">
                                            Offline {formatTimeOnlyCs(item.eetGeneratedOfflineAt)} →
                                            Doposláno {formatTimeOnlyCs(item.eetSentAt)}
                                          </span>
                                        )}
                                        {item.eetStatus === 'pending_offline' &&
                                          item.eetGeneratedOfflineAt && (
                                            <span className="text-amber-800">
                                              Offline od {formatTimeOnlyCs(item.eetGeneratedOfflineAt)}
                                            </span>
                                          )}
                                      </div>
                                    </div>

                                    <div className="flex items-center gap-2 shrink-0">
                                      <div className="text-right">
                                        <div
                                          className={`font-mono text-sm font-bold tabular-nums ${
                                            item.isStorno
                                              ? 'text-rose-700'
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
                                </li>
                              ))}
                            </ul>

                            {recState.hasMore && (
                              <div className="p-3 text-center">
                                <button
                                  type="button"
                                  disabled={recState.loading}
                                  onClick={() =>
                                    loadDayReceipts(
                                      day.date,
                                      recState.items.length,
                                      true,
                                      recState.filter
                                    )
                                  }
                                  className="min-h-[40px] rounded-xl border border-slate-200 bg-white px-4 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                                >
                                  {recState.loading
                                    ? 'Načítám…'
                                    : `Načíst další (${recState.total - recState.items.length} zbývá)`}
                                </button>
                              </div>
                            )}
                          </>
                        )}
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
                Každá pokladna má vlastní název, ID provozovny/pokladny a uložený šifrovaný EET
                certifikát (.p12 / .pfx / .pem).
              </p>
            </div>
            <button
              type="button"
              onClick={() =>
                setRegModal({
                  mode: 'new',
                  name: '',
                  idProvoz: '11',
                  idPokl: `POKL-0${registers.length + 1}`,
                  existingCertName: null,
                  certFileName: null,
                  certBase64: null,
                  certPassphrase: '',
                  removeCertificate: false,
                })
              }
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

                      {/* Certificate status */}
                      <div className="rounded-xl border border-slate-200 bg-[#f4f5f7] p-3 text-xs">
                        {reg.hasCertificate ? (
                          <div className="space-y-1">
                            <div className="flex items-center gap-1.5 font-semibold text-teal-800">
                              <KeyRound className="h-3.5 w-3.5 shrink-0" />
                              <span className="truncate">{reg.certificateFileName}</span>
                            </div>
                            <div className="font-mono text-[10px] text-slate-500 truncate">
                              SHA-256: {reg.certificateFingerprint?.slice(0, 24)}…
                            </div>
                            <div className="text-[11px] text-slate-500">
                              Uloženo šifrovaně {formatDateTimeCs(reg.certificateUploadedAt ?? undefined)}
                            </div>
                          </div>
                        ) : (
                          <div className="flex items-center gap-2 text-amber-800">
                            <ShieldAlert className="h-4 w-4 shrink-0" />
                            <span>
                              Certifikát EET není nahrán (nutné pro Ostré prostředí EET).
                            </span>
                          </div>
                        )}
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
                          onClick={() =>
                            setRegModal({
                              mode: 'edit',
                              id: reg.id,
                              name: reg.name,
                              idProvoz: reg.idProvoz,
                              idPokl: reg.idPokl,
                              existingCertName: reg.certificateFileName,
                              certFileName: null,
                              certBase64: null,
                              certPassphrase: '',
                              removeCertificate: false,
                            })
                          }
                          className="inline-flex min-h-[40px] items-center gap-1 rounded-xl border border-slate-200 px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                          <span>Upravit / Certifikát</span>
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
                Název společnosti / provozovny
              </label>
              <input
                id="adm-name"
                type="text"
                required
                value={companyForm.stallName}
                onChange={(e) => setCompanyForm({ ...companyForm, stallName: e.target.value })}
                className="mt-1.5 min-h-[44px] w-full rounded-xl border border-slate-300 px-3.5 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
              />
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
                IČ
              </label>
              <input
                id="adm-ico"
                type="text"
                required
                value={companyForm.ico}
                onChange={(e) => setCompanyForm({ ...companyForm, ico: e.target.value })}
                className="mt-1.5 min-h-[44px] w-full rounded-xl border border-slate-300 px-3.5 font-mono text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
              />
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
                  ? 'Cíl: prod.eet.cz — vyžaduje nahraný EET certifikát u aktivní pokladny.'
                  : 'Cíl: pg.eet.cz — testovací Playground prostředí pro ověření účtenek (FIK končí -ff).'}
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
                  ? 'Struktura EET obsahuje celk_trzba + rozpis základů a DPH (zakl_dan1/dan1, zakl_dan2/dan2).'
                  : 'Struktura EET posílá pouze celk_trzba bez rozpisu DPH.'}
              </p>
            </div>
          </div>

          <div>
            <label htmlFor="adm-proxy" className="block text-xs font-semibold text-slate-700">
              Volitelná vlastní HTTPS EET proxy brána (pokud prázdné, použije se vestavěný server)
            </label>
            <input
              id="adm-proxy"
              type="url"
              value={companyForm.eetCustomUrl}
              onChange={(e) => setCompanyForm({ ...companyForm, eetCustomUrl: e.target.value })}
              placeholder="https://eet-gateway.vasedomena.cz/api/submit"
              className="mt-1.5 min-h-[44px] w-full rounded-xl border border-slate-300 px-3.5 font-mono text-xs text-slate-900 focus:border-teal-700 focus:outline-none"
            />
          </div>
        </form>
      )}

      {/* ==================== SECTION 4: ADMIN-ONLY USER MANAGEMENT ==================== */}
      {section === 'users' && customer.role === 'admin' && (
        <AdminUsersSection
          currentCustomer={customer}
          onSelfUpdated={onSelfUpdated}
          onSelfRegistersChanged={onRegistersChanged}
          onToast={onToast}
        />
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
                  Název pokladny
                </label>
                <input
                  id="reg-name"
                  type="text"
                  required
                  value={regModal.name}
                  onChange={(e) => setRegModal({ ...regModal, name: e.target.value })}
                  placeholder="např. Stánek 2 — Farmářský trh"
                  className="mt-1.5 min-h-[44px] w-full rounded-xl border border-slate-300 px-3.5 text-sm focus:border-teal-700 focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="reg-provoz" className="block text-xs font-semibold text-slate-700">
                    ID provozovny (EET)
                  </label>
                  <input
                    id="reg-provoz"
                    type="text"
                    required
                    value={regModal.idProvoz}
                    onChange={(e) => setRegModal({ ...regModal, idProvoz: e.target.value })}
                    className="mt-1.5 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 font-mono text-sm focus:border-teal-700 focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="reg-pokl" className="block text-xs font-semibold text-slate-700">
                    ID pokladny (EET)
                  </label>
                  <input
                    id="reg-pokl"
                    type="text"
                    required
                    value={regModal.idPokl}
                    onChange={(e) => setRegModal({ ...regModal, idPokl: e.target.value })}
                    className="mt-1.5 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 font-mono text-sm focus:border-teal-700 focus:outline-none"
                  />
                </div>
              </div>

              {/* Certificate Upload Box */}
              <div className="space-y-2.5 rounded-xl border border-slate-200 bg-[#f9fafb] p-3.5">
                <div className="flex items-center gap-2 text-xs font-semibold text-slate-800">
                  <ShieldCheck className="h-4 w-4 text-teal-700" />
                  <span>Certifikát pro komunikaci s EET (.p12 / .pfx / .pem)</span>
                </div>

                {regModal.certFileName ? (
                  <div className="text-xs font-medium text-teal-800">
                    Vybrán nový soubor: {regModal.certFileName}
                  </div>
                ) : regModal.existingCertName && !regModal.removeCertificate ? (
                  <div className="flex items-center justify-between gap-2 text-xs text-slate-700">
                    <span className="truncate">Aktuální: {regModal.existingCertName}</span>
                    <button
                      type="button"
                      onClick={() => setRegModal({ ...regModal, removeCertificate: true })}
                      className="text-rose-700 hover:underline shrink-0"
                    >
                      Odebrat
                    </button>
                  </div>
                ) : (
                  <div className="text-xs text-slate-500">
                    Žádný certifikát není vybrán (šifruje se AES-256-GCM na serveru).
                  </div>
                )}

                <label className="flex min-h-[42px] cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50">
                  <Upload className="h-4 w-4 text-teal-700" />
                  <span>Nahrát soubor certifikátu (.p12 / .pfx / .pem)</span>
                  <input
                    type="file"
                    accept=".p12,.pfx,.pem,.crt,.cer"
                    onChange={handleCertFileChange}
                    className="sr-only"
                  />
                </label>

                {regModal.certBase64 && (
                  <div>
                    <label
                      htmlFor="reg-cert-pass"
                      className="block text-[11px] font-medium text-slate-600"
                    >
                      Heslo k certifikátu (volitelné — ukládá se šifrovaně)
                    </label>
                    <input
                      id="reg-cert-pass"
                      type="password"
                      value={regModal.certPassphrase}
                      onChange={(e) =>
                        setRegModal({ ...regModal, certPassphrase: e.target.value })
                      }
                      placeholder="Heslo k .p12 certifikátu"
                      className="mt-1 min-h-[40px] w-full rounded-lg border border-slate-300 bg-white px-3 text-xs focus:border-teal-700 focus:outline-none"
                    />
                  </div>
                )}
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
    </div>
  );
}
