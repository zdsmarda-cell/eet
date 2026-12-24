import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  BarChart3,
  Loader2,
  LogOut,
  Package,
  Settings,
  Store,
  Wifi,
} from 'lucide-react';
import type {
  AdminUserItem,
  AppTab,
  AuthSession,
  CartItem,
  CustomerProfile,
  DeviceWifiPrinterMode,
  PaymentMethod,
  ReceiptDetail,
  ReceiptFilters,
  RegisterItem,
  WifiPrinterMode,
} from './types';
import { apiClient, SESSION_INACTIVITY_LIMIT_MS } from './lib/apiClient';
import { localizeErrorMessage } from './lib/validation';
import {
  deriveWifiPrinterState,
  printDailyReportOnWifi,
  printReceiptOnWifi,
} from './lib/wifiPrinter';
import { AuthView } from './components/AuthView';
import { PosView } from './components/PosView';
import { AdminView } from './components/AdminView';
import { AdminUsersSection } from './components/AdminUsersSection';
import { CatalogView } from './components/CatalogView';
import { SettingsView } from './components/SettingsView';
import { ThermalReceiptView } from './components/ThermalReceiptView';
import { PrinterModal } from './components/PrinterModal';
import { PWAInstallButton } from './components/PWAInstallButton';
import { createDefaultReceiptFilters } from './components/ReceiptFiltersPanel';

const ACTIVE_TAB_KEY = 'trhkasa_active_tab_v1';

function readInitialTab(): AppTab {
  if (typeof window === 'undefined') return 'pos';
  try {
    const saved = window.sessionStorage.getItem(ACTIVE_TAB_KEY);
    if (saved === 'pos' || saved === 'admin' || saved === 'catalog' || saved === 'settings') {
      return saved;
    }
  } catch {
    // ignore
  }
  return 'pos';
}

export default function App() {
  const [restoringSession, setRestoringSession] = useState(true);
  const [customer, setCustomer] = useState<CustomerProfile | null>(null);
  const [impersonatingAdmin, setImpersonatingAdmin] = useState<CustomerProfile | null>(null);
  const [registers, setRegisters] = useState<RegisterItem[]>([]);
  const [tokenExpiresAt, setTokenExpiresAt] = useState<string | null>(null);
  const [activeTab, setActiveTabState] = useState<AppTab>(readInitialTab);

  const setActiveTab = useCallback((tab: AppTab) => {
    setActiveTabState(tab);
    try {
      window.sessionStorage.setItem(ACTIVE_TAB_KEY, tab);
    } catch {
      // ignore
    }
  }, []);

  const [catalogRevision, setCatalogRevision] = useState(0);
  const [dataRevision, setDataRevision] = useState(0);
  const [receiptFilters, setReceiptFilters] = useState<ReceiptFilters>(() =>
    createDefaultReceiptFilters()
  );
  const [posSubTabRequest, setPosSubTabRequest] = useState<{
    tab: 'sale' | 'receipts';
    nonce: number;
  } | null>(null);

  const [selectedReceipt, setSelectedReceipt] = useState<ReceiptDetail | null>(null);
  const [printerModalOpen, setPrinterModalOpen] = useState(false);
  const [printerLastError, setPrinterLastError] = useState<string | null>(null);
  const [devicePrinterRevision, setDevicePrinterRevision] = useState(0);
  const [toast, setToast] = useState<string | null>(null);

  const printerState = useMemo(
    () => deriveWifiPrinterState(customer, printerLastError),
    [customer, printerLastError, devicePrinterRevision]
  );

  const showToast = useCallback((message: string) => {
    setToast(message);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const id = window.setTimeout(() => setToast(null), 3800);
    return () => window.clearTimeout(id);
  }, [toast]);

  useEffect(() => {
    apiClient.configureCallbacks({
      onSessionChange: (info) => {
        setTokenExpiresAt(info.expiresAt);
        if (info.customer) setCustomer(info.customer);
      },
      onUnauthorized: () => {
        setCustomer(null);
        setImpersonatingAdmin(null);
        setTokenExpiresAt(null);
        setSelectedReceipt(null);
        setReceiptFilters(createDefaultReceiptFilters());
        showToast('Platnost JWT relace vypršela. Přihlaste se prosím znovu.');
      },
    });
  }, [showToast]);

  const loadRegisters = useCallback(async () => {
    try {
      const list = await apiClient.getRegisters();
      setRegisters(list);
    } catch {
      // non-fatal
    }
  }, []);

  // Restore persisted session on page load / refresh (valid until logout or 24h inactivity)
  useEffect(() => {
    let cancelled = false;
    apiClient
      .restoreSession()
      .then(async (result) => {
        if (cancelled) return;
        if (result.status === 'restored') {
          setCustomer(result.session.customer);
          setTokenExpiresAt(result.session.expiresAt);
          setImpersonatingAdmin(result.impersonatingAdmin);
          if (result.session.customer.role !== 'admin' || result.impersonatingAdmin) {
            await loadRegisters();
          }
        } else if (result.status === 'expired_inactivity') {
          showToast('Relace vypršela po 24 hodinách nečinnosti. Přihlaste se prosím znovu.');
        }
      })
      .finally(() => {
        if (!cancelled) setRestoringSession(false);
      });

    return () => {
      cancelled = true;
    };
  }, [loadRegisters, showToast]);

  const handleAuthenticated = useCallback(
    (session: AuthSession) => {
      setImpersonatingAdmin(null);
      setCustomer(session.customer);
      setTokenExpiresAt(session.expiresAt);
      setPrinterLastError(null);
      setActiveTab('pos');
      setReceiptFilters(createDefaultReceiptFilters());
      setCatalogRevision((r) => r + 1);
      setDataRevision((r) => r + 1);
      if (session.customer.role !== 'admin') {
        void loadRegisters();
      }
      showToast(
        session.customer.role === 'admin'
          ? `Přihlášen administrátor (${session.customer.email})`
          : `Přihlášen zákazník: ${session.customer.stallName}`
      );
    },
    [loadRegisters, showToast]
  );

  const handleImpersonateUser = useCallback(
    async (targetUser: AdminUserItem) => {
      if (!customer) return;
      try {
        const adminSnapshot = impersonatingAdmin ?? customer;
        const targetSession = await apiClient.adminImpersonateUser(targetUser.id);
        setImpersonatingAdmin(adminSnapshot);
        setCustomer(targetSession.customer);
        setTokenExpiresAt(targetSession.expiresAt);
        setPrinterLastError(null);
        setActiveTab('admin');
        setSelectedReceipt(null);
        setReceiptFilters(createDefaultReceiptFilters());
        setCatalogRevision((r) => r + 1);
        setDataRevision((r) => r + 1);
        await loadRegisters();
        showToast(
          `Přepnuto do profilu zákazníka: ${targetSession.customer.stallName || targetSession.customer.email}`
        );
      } catch (err) {
        showToast(localizeErrorMessage(err, 'Nepodařilo se přepnout do profilu zákazníka.'));
      }
    },
    [customer, impersonatingAdmin, loadRegisters, showToast]
  );

  const handleExitImpersonation = useCallback(async () => {
    try {
      const restored = await apiClient.exitImpersonation();
      if (restored) {
        setCustomer(restored.customer);
        setTokenExpiresAt(restored.expiresAt);
      }
      setImpersonatingAdmin(null);
      setSelectedReceipt(null);
      setReceiptFilters(createDefaultReceiptFilters());
      setRegisters([]);
      setPrinterLastError(null);
      showToast('Návrat do administrátorského přehledu uživatelů.');
    } catch (err) {
      showToast(localizeErrorMessage(err, 'Nepodařilo se vrátit do administrátorského přehledu.'));
    }
  }, [showToast]);

  const handleLogout = useCallback(
    async (reason?: unknown) => {
      await apiClient.logout();
      setCustomer(null);
      setImpersonatingAdmin(null);
      setRegisters([]);
      setTokenExpiresAt(null);
      setSelectedReceipt(null);
      setReceiptFilters(createDefaultReceiptFilters());
      setPrinterLastError(null);
      showToast(typeof reason === 'string' && reason ? reason : 'Odhlášeno.');
    },
    [showToast]
  );

  // Automatic logout after 24 hours of inactivity (tracked persistently across reloads)
  useEffect(() => {
    if (!customer) return;
    const markActivity = () => {
      apiClient.touchActivity();
    };
    const checkInactivity = () => {
      if (Date.now() - apiClient.getLastActivityAt() >= SESSION_INACTIVITY_LIMIT_MS) {
        void handleLogout('Relace vypršela po 24 hodinách nečinnosti.');
      }
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        checkInactivity();
      }
    };
    const events: Array<keyof WindowEventMap> = [
      'pointerdown',
      'keydown',
      'touchstart',
      'scroll',
    ];
    for (const ev of events) {
      window.addEventListener(ev, markActivity, { passive: true });
    }
    document.addEventListener('visibilitychange', handleVisibility);
    const timer = window.setInterval(checkInactivity, 60_000);
    return () => {
      for (const ev of events) {
        window.removeEventListener(ev, markActivity);
      }
      document.removeEventListener('visibilitychange', handleVisibility);
      window.clearInterval(timer);
    };
  }, [customer, handleLogout]);

  const handleRenewJwt = useCallback(async () => {
    const renewed = await apiClient.renewJwtSession();
    if (renewed) {
      setTokenExpiresAt(renewed.expiresAt);
      setCustomer(renewed.customer);
      showToast('JWT token byl obnoven na další 1 hodinu.');
    } else {
      showToast('Obnovení tokenu se nezdařilo, přihlaste se znovu.');
    }
  }, [showToast]);

  const handleSaveSettings = useCallback(
    async (partial: Partial<Omit<CustomerProfile, 'id' | 'email' | 'role' | 'createdAt'>>) => {
      try {
        const updated = await apiClient.updateSettings(partial);
        setCustomer(updated);
        setPrinterLastError(null);
        showToast('Nastavení bylo uloženo na server.');
      } catch (err) {
        showToast(localizeErrorMessage(err, 'Chyba při ukládání nastavení.'));
      }
    },
    [showToast]
  );

  const handleSavePrinterSettings = useCallback(
    async (patch: {
      wifiPrinterMode: WifiPrinterMode;
      wifiPrinterHost: string;
      wifiPrinterPort: number;
      deviceMode: DeviceWifiPrinterMode;
      bridgeUrl: string;
      paperWidth?: 58 | 80;
    }) => {
      setPrinterLastError(null);
      setDevicePrinterRevision((r) => r + 1);
      await handleSaveSettings({
        wifiPrinterMode: patch.wifiPrinterMode,
        wifiPrinterHost: patch.wifiPrinterHost,
        wifiPrinterPort: patch.wifiPrinterPort,
        ...(patch.paperWidth ? { paperWidth: patch.paperWidth } : {}),
      });
    },
    [handleSaveSettings]
  );

  const handleSelectRegister = useCallback(
    async (registerId: string) => {
      await handleSaveSettings({ activeRegisterId: registerId });
    },
    [handleSaveSettings]
  );

  const handlePrintWifi = useCallback(
    async (receipt: ReceiptDetail) => {
      if (!customer) return;
      const res = await printReceiptOnWifi(receipt, customer);
      if (res.ok) {
        setPrinterLastError(null);
        setSelectedReceipt((curr) =>
          curr && curr.id === receipt.id
            ? { ...curr, printedAt: res.printedAt ?? new Date().toISOString() }
            : curr
        );
        setDataRevision((r) => r + 1);
      } else {
        setPrinterLastError(res.message);
      }
      showToast(res.message);
    },
    [customer, showToast]
  );

  const handleReprintReceiptById = useCallback(
    async (receiptId: string) => {
      if (!customer) return;
      try {
        const detail = await apiClient.getReceiptDetail(receiptId);
        await handlePrintWifi(detail);
      } catch (err) {
        showToast(localizeErrorMessage(err, 'Nepodařilo se načíst účtenku pro tisk.'));
      }
    },
    [customer, handlePrintWifi, showToast]
  );

  const handleSaleCompleted = useCallback(
    async (params: {
      items: CartItem[];
      paymentMethod: PaymentMethod;
      cashReceived?: number;
      eetRequested: boolean;
      registerId?: string | null;
      variableSymbol?: string;
      printReceipt: boolean;
    }): Promise<boolean> => {
      if (!customer) return false;
      try {
        const { printReceipt, ...receiptPayload } = params;
        const receipt = await apiClient.createReceipt(receiptPayload);
        setSelectedReceipt(receipt);
        setDataRevision((r) => r + 1);

        if (printReceipt) {
          const printRes = await printReceiptOnWifi(receipt, customer);
          if (printRes.ok) {
            setPrinterLastError(null);
            setSelectedReceipt((curr) =>
              curr && curr.id === receipt.id
                ? { ...curr, printedAt: printRes.printedAt ?? new Date().toISOString() }
                : curr
            );
            setDataRevision((r) => r + 1);
          } else {
            setPrinterLastError(printRes.message);
          }
          showToast(
            receipt.eet.status === 'sent_immediate'
              ? `Doklad ${receipt.receiptNumber} · EET odesláno · ${printRes.message}`
              : receipt.eet.status === 'pending_offline'
                ? `Doklad ${receipt.receiptNumber} · Offline EET fronta · ${printRes.message}`
                : `Doklad ${receipt.receiptNumber} uložen · ${printRes.message}`
          );
        } else if (receipt.eet.status === 'sent_immediate') {
          showToast(`Doklad ${receipt.receiptNumber} uložen a odeslán do EET (bez tisku).`);
        } else if (receipt.eet.status === 'pending_offline') {
          showToast(`Doklad ${receipt.receiptNumber} uložen offline — čeká na doposlání EET.`);
        } else {
          showToast(`Doklad ${receipt.receiptNumber} uložen bez tisku.`);
        }

        return true;
      } catch (err) {
        showToast(localizeErrorMessage(err, 'Nepodařilo se uložit doklad.'));
        return false;
      }
    },
    [customer, showToast]
  );

  const handleOpenReceiptById = useCallback(
    async (receiptId: string) => {
      try {
        const detail = await apiClient.getReceiptDetail(receiptId);
        setSelectedReceipt(detail);
      } catch (err) {
        showToast(localizeErrorMessage(err, 'Nepodařilo se načíst detail dokladu.'));
      }
    },
    [showToast]
  );

  const handleResendEet = useCallback(
    async (receipt: ReceiptDetail, targetReceiptId?: string) => {
      try {
        const idToResend = targetReceiptId ?? receipt.id;
        const updated = await apiClient.resendEet(idToResend);
        if (targetReceiptId && targetReceiptId !== receipt.id) {
          const refreshedParent = await apiClient.getReceiptDetail(receipt.id);
          setSelectedReceipt(refreshedParent);
        } else {
          setSelectedReceipt(updated);
        }
        setDataRevision((r) => r + 1);
        if (updated.eet.status === 'sent_delayed' || updated.eet.status === 'sent_immediate') {
          showToast(`Doklad ${updated.receiptNumber} úspěšně doposlán do EET.`);
        } else {
          showToast(updated.eet.lastError || 'Nepodařilo se doposlat do EET.');
        }
      } catch (err) {
        showToast(localizeErrorMessage(err, 'Chyba při odesílání EET.'));
      }
    },
    [showToast]
  );

  const handleStorno = useCallback(
    async (receipt: ReceiptDetail) => {
      try {
        const storno = await apiClient.stornoReceipt(receipt.id);
        setSelectedReceipt(storno);
        setDataRevision((r) => r + 1);
        showToast(
          storno.eet.status === 'sent_immediate'
            ? `Vystaven storno doklad ${storno.receiptNumber} a odeslán do EET.`
            : `Vystaven storno doklad ${storno.receiptNumber} (EET zařazeno do offline fronty).`
        );
      } catch (err) {
        showToast(localizeErrorMessage(err, 'Storno se nezdařilo.'));
      }
    },
    [showToast]
  );

  const handleStornoReceiptById = useCallback(
    async (receiptId: string): Promise<boolean> => {
      try {
        const storno = await apiClient.stornoReceipt(receiptId);
        setDataRevision((r) => r + 1);
        showToast(
          storno.eet.status === 'sent_immediate'
            ? `Účtenka stornována dokladem ${storno.receiptNumber} a odeslána do EET.`
            : `Účtenka stornována dokladem ${storno.receiptNumber} (EET storno čeká ve frontě).`
        );
        return true;
      } catch (err) {
        showToast(localizeErrorMessage(err, 'Storno se nezdařilo.'));
        return false;
      }
    },
    [showToast]
  );

  const handlePrintDailySummary = useCallback(
    async (params: {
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
    }) => {
      if (!customer) return;
      const res = await printDailyReportOnWifi({ customer, ...params });
      if (!res.ok) setPrinterLastError(res.message);
      else setPrinterLastError(null);
      showToast(res.message);
    },
    [customer, showToast]
  );

  const handleOpenReceiptsForDate = useCallback(
    (date: string) => {
      setReceiptFilters({
        paymentMethod: 'all',
        eetEnvironment: 'all',
        eetStatus: 'all',
        printed: 'all',
        storno: 'all',
        dateFrom: date,
        dateTo: date,
      });
      try {
        window.sessionStorage.setItem('trhkasa_pos_subtab_v1', 'receipts');
      } catch {
        // ignore
      }
      setPosSubTabRequest({ tab: 'receipts', nonce: Date.now() });
      setActiveTab('pos');
    },
    [setActiveTab]
  );

  const handleReturnToPosSale = useCallback(() => {
    setSelectedReceipt(null);
    try {
      window.sessionStorage.setItem('trhkasa_pos_subtab_v1', 'sale');
    } catch {
      // ignore
    }
    setPosSubTabRequest({ tab: 'sale', nonce: Date.now() });
    setActiveTab('pos');
  }, [setActiveTab]);

  // 0. Session restore spinner on page reload
  if (restoringSession) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#f4f5f7] px-4 text-slate-600">
        <div className="flex items-center gap-2.5 rounded-2xl border border-slate-200 bg-white px-5 py-3.5 text-xs font-medium shadow-xs">
          <Loader2 className="h-4 w-4 animate-spin text-teal-700" />
          <span>Obnovuji přihlášení…</span>
        </div>
      </div>
    );
  }

  // 1. Login screen until authenticated
  if (!customer) {
    return (
      <>
        <AuthView onAuthenticated={handleAuthenticated} />
        {toast && (
          <div
            role="status"
            aria-live="polite"
            className="fixed top-4 left-1/2 z-50 w-[calc(100%-2rem)] max-w-md -translate-x-1/2 rounded-xl bg-slate-950 px-4 py-3 text-center text-xs font-medium text-white shadow-lg"
          >
            {toast}
          </div>
        )}
      </>
    );
  }

  // 2. Admin-only primary view: shows ONLY users list + statistics until admin switches into a profile
  if (customer.role === 'admin' && !impersonatingAdmin) {
    return (
      <div className="min-h-screen bg-[#f4f5f7] pb-10 text-slate-900">
        <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur-md">
          <div className="mx-auto flex h-14 max-w-7xl items-center justify-between gap-4 px-4 sm:px-6">
            <span className="font-display text-lg font-extrabold tracking-tight text-slate-950 whitespace-nowrap shrink-0">
              TrhKasa
            </span>

            <span className="hidden text-xs font-medium text-slate-500 sm:inline">
              Administrátorský přehled · {customer.email}
            </span>

            <div className="flex items-center gap-2 shrink-0">
              <PWAInstallButton variant="compact" />
              <button
                type="button"
                onClick={() => void handleLogout()}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
              >
                <LogOut className="h-3.5 w-3.5 shrink-0" />
                <span>Odhlásit se</span>
              </button>
            </div>
          </div>
        </header>

        <main className="mx-auto max-w-6xl px-4 py-6 sm:px-6">
          <AdminUsersSection
            currentCustomer={customer}
            onSelfUpdated={setCustomer}
            onSelfRegistersChanged={loadRegisters}
            onImpersonateUser={handleImpersonateUser}
            onToast={showToast}
          />
        </main>

        {toast && (
          <div
            role="status"
            aria-live="polite"
            className="fixed top-16 left-1/2 z-50 w-[calc(100%-2rem)] max-w-md -translate-x-1/2 rounded-xl bg-slate-950 px-4 py-3 text-center text-xs font-medium text-white shadow-lg"
          >
            {toast}
          </div>
        )}
      </div>
    );
  }

  // 3. Full Customer Workspace (either regular user OR admin switched into a customer profile)
  const isPrinterReady =
    printerState.status === 'connected' || printerState.status === 'virtual';

  const navItems: Array<{ id: AppTab; label: string; Icon: typeof Store }> = [
    { id: 'pos', label: 'Pokladna', Icon: Store },
    { id: 'admin', label: 'Administrace', Icon: BarChart3 },
    { id: 'catalog', label: 'Sortiment', Icon: Package },
    { id: 'settings', label: 'Nastavení', Icon: Settings },
  ];

  return (
    <div className="min-h-screen bg-[#f4f5f7] pb-22 text-slate-900 lg:pb-8">
      {/* Admin Impersonation Return Banner */}
      {impersonatingAdmin && (
        <div className="border-b border-teal-800 bg-teal-900 text-white">
          <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2 px-4 py-2 sm:px-6">
            <div className="text-xs">
              <span className="font-semibold">Pohled zákazníka:</span>{' '}
              <span>{customer.stallName || customer.email}</span>
              <span className="mx-1.5 opacity-60">·</span>
              <span className="font-mono opacity-90">{customer.email}</span>
            </div>
            <button
              type="button"
              onClick={handleExitImpersonation}
              className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg bg-white px-3 text-xs font-semibold text-teal-950 hover:bg-teal-50 whitespace-nowrap"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>Zpět do přehledu uživatelů (Admin)</span>
            </button>
          </div>
        </div>
      )}

      {/* Top Bar — strict 3-zone contract */}
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur-md">
        <div className="mx-auto flex h-12 max-w-7xl items-center justify-between gap-8 px-4 sm:px-6 md:h-15">
          {/* Zone 1: Single text element wordmark */}
          <button
            type="button"
            onClick={() => setActiveTab('pos')}
            className="font-display text-lg font-extrabold tracking-tight text-slate-950 whitespace-nowrap shrink-0"
          >
            TrhKasa
          </button>

          {/* Zone 2: 4 concise single-line text nav links (Desktop) */}
          <nav
            className="hidden md:flex items-center gap-7 text-sm font-medium"
            aria-label="Hlavní navigace"
          >
            {navItems.map(({ id, label }) => {
              const active = activeTab === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setActiveTab(id)}
                  className={`relative py-1 transition-colors whitespace-nowrap shrink-0 ${
                    active ? 'font-semibold text-teal-800' : 'text-slate-600 hover:text-slate-950'
                  }`}
                >
                  {label}
                  {active && (
                    <span className="absolute right-0 bottom-0 left-0 h-0.5 rounded-full bg-teal-700" />
                  )}
                </button>
              );
            })}
          </nav>

          {/* Zone 3: PWA Install (when eligible) + WiFi printer action */}
          <div className="flex items-center gap-2 shrink-0">
            <PWAInstallButton variant="compact" />
            <button
              type="button"
              onClick={() => setPrinterModalOpen(true)}
              className={`inline-flex min-h-[38px] items-center gap-2 rounded-xl px-3.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                isPrinterReady
                  ? 'bg-teal-700 text-white hover:bg-teal-800'
                  : 'bg-slate-900 text-white hover:bg-slate-800'
              }`}
            >
              <Wifi className="h-3.5 w-3.5 shrink-0" />
              <span>
                {printerState.effectiveMode === 'epson_epos' && printerState.host
                  ? `Epson ${printerState.host}`
                  : printerState.effectiveMode === 'bridge' && printerState.host
                    ? `Můstek ${printerState.host}`
                    : printerState.effectiveMode === 'rawbt'
                      ? 'RawBT (tichý)'
                      : printerState.effectiveMode === 'tcp' && printerState.host
                        ? `WiFi ${printerState.host}`
                        : printerState.status === 'virtual'
                          ? 'Virtuální WiFi'
                          : isPrinterReady
                            ? 'WiFi tiskárna'
                            : 'Nastavit WiFi'}
              </span>
            </button>
          </div>
        </div>
      </header>

      <main>
        {activeTab === 'pos' && (
          <PosView
            customer={customer}
            registers={registers}
            printerState={printerState}
            catalogRevision={catalogRevision}
            dataRevision={dataRevision}
            receiptFilters={receiptFilters}
            requestedSubTab={posSubTabRequest}
            onReceiptFiltersChange={setReceiptFilters}
            onSelectRegister={handleSelectRegister}
            onSaleCompleted={handleSaleCompleted}
            onOpenReceipt={handleOpenReceiptById}
            onReprintReceipt={handleReprintReceiptById}
            onStornoReceipt={handleStornoReceiptById}
            onOpenPrinterModal={() => setPrinterModalOpen(true)}
            onToast={showToast}
          />
        )}

        {activeTab === 'admin' && (
          <AdminView
            customer={customer}
            registers={registers}
            printerState={printerState}
            dataRevision={dataRevision}
            receiptFilters={receiptFilters}
            onReceiptFiltersChange={setReceiptFilters}
            onOpenReceipt={handleOpenReceiptById}
            onReprintReceipt={handleReprintReceiptById}
            onStornoReceipt={handleStornoReceiptById}
            onPrintDailySummary={handlePrintDailySummary}
            onOpenPrinterModal={() => setPrinterModalOpen(true)}
            onSaveCustomer={handleSaveSettings}
            onRegistersChanged={loadRegisters}
            onDataChanged={() => setDataRevision((r) => r + 1)}
            onOpenReceiptsForDate={handleOpenReceiptsForDate}
            onToast={showToast}
          />
        )}

        {activeTab === 'catalog' && (
          <CatalogView
            customer={customer}
            onCatalogChanged={() => setCatalogRevision((r) => r + 1)}
            onToast={showToast}
          />
        )}

        {activeTab === 'settings' && (
          <SettingsView
            customer={customer}
            registers={registers}
            tokenExpiresAt={tokenExpiresAt}
            printerState={printerState}
            onSaveSettings={handleSaveSettings}
            onRenewJwt={handleRenewJwt}
            onLogout={impersonatingAdmin ? handleExitImpersonation : handleLogout}
            onOpenPrinterModal={() => setPrinterModalOpen(true)}
          />
        )}
      </main>

      {/* Mobile Fixed Bottom Tab Bar */}
      <nav
        aria-label="Mobilní navigace"
        className="fixed right-0 bottom-0 left-0 z-40 border-t border-slate-200 bg-white/95 backdrop-blur-md pb-safe md:hidden"
      >
        <div className="grid h-14 grid-cols-4 items-center">
          {navItems.map(({ id, label, Icon }) => {
            const active = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setActiveTab(id)}
                className={`flex h-full flex-col items-center justify-center gap-0.5 transition-colors ${
                  active ? 'text-teal-700' : 'text-slate-500 hover:text-slate-900'
                }`}
              >
                <Icon className="h-5 w-5" strokeWidth={active ? 2.4 : 1.9} />
                <span className="text-[11px] font-medium tracking-tight whitespace-nowrap">
                  {label}
                </span>
              </button>
            );
          })}
        </div>
      </nav>

      {selectedReceipt && (
        <ThermalReceiptView
          receipt={selectedReceipt}
          customer={customer}
          printerState={printerState}
          onClose={() => setSelectedReceipt(null)}
          onReturnToPos={handleReturnToPosSale}
          onPrintWifi={handlePrintWifi}
          onResendEet={handleResendEet}
          onStorno={handleStorno}
          onOpenPrinterModal={() => setPrinterModalOpen(true)}
        />
      )}

      {printerModalOpen && (
        <PrinterModal
          printerState={printerState}
          customer={customer}
          onSavePrinterSettings={handleSavePrinterSettings}
          onClose={() => setPrinterModalOpen(false)}
          onToast={showToast}
        />
      )}

      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed top-16 left-1/2 z-50 w-[calc(100%-2rem)] max-w-md -translate-x-1/2 rounded-xl bg-slate-950 px-4 py-3 text-center text-xs font-medium text-white shadow-lg"
        >
          {toast}
        </div>
      )}
    </div>
  );
}
