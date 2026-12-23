import { useCallback, useEffect, useState } from 'react';
import {
  BarChart3,
  Bluetooth,
  Package,
  Settings,
  Store,
} from 'lucide-react';
import type {
  AppTab,
  AuthSession,
  CartItem,
  CustomerProfile,
  PaymentMethod,
  PrinterConnectionState,
  ReceiptDetail,
  RegisterItem,
} from './types';
import { apiClient } from './lib/apiClient';
import { bluetoothPrinter, buildReceiptEscPos } from './lib/bluetoothPrinter';
import { AuthView } from './components/AuthView';
import { PosView } from './components/PosView';
import { AdminView } from './components/AdminView';
import { CatalogView } from './components/CatalogView';
import { SettingsView } from './components/SettingsView';
import { ThermalReceiptView } from './components/ThermalReceiptView';
import { PrinterModal } from './components/PrinterModal';

export default function App() {
  const [customer, setCustomer] = useState<CustomerProfile | null>(null);
  const [registers, setRegisters] = useState<RegisterItem[]>([]);
  const [tokenExpiresAt, setTokenExpiresAt] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<AppTab>('pos');

  const [catalogRevision, setCatalogRevision] = useState(0);
  const [dataRevision, setDataRevision] = useState(0);

  const [selectedReceipt, setSelectedReceipt] = useState<ReceiptDetail | null>(null);
  const [printerModalOpen, setPrinterModalOpen] = useState(false);
  const [printerState, setPrinterState] = useState<PrinterConnectionState>(() =>
    bluetoothPrinter.getState()
  );
  const [toast, setToast] = useState<string | null>(null);

  const showToast = useCallback((message: string) => {
    setToast(message);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const id = window.setTimeout(() => setToast(null), 3800);
    return () => window.clearTimeout(id);
  }, [toast]);

  useEffect(() => {
    return bluetoothPrinter.subscribe(setPrinterState);
  }, []);

  useEffect(() => {
    apiClient.configureCallbacks({
      onSessionChange: (info) => {
        setTokenExpiresAt(info.expiresAt);
        if (info.customer) setCustomer(info.customer);
      },
      onUnauthorized: () => {
        setCustomer(null);
        setTokenExpiresAt(null);
        setSelectedReceipt(null);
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

  const handleAuthenticated = useCallback(
    (session: AuthSession) => {
      setCustomer(session.customer);
      setTokenExpiresAt(session.expiresAt);
      setActiveTab('pos');
      setCatalogRevision((r) => r + 1);
      setDataRevision((r) => r + 1);
      void loadRegisters();
      showToast(`Přihlášen zákazník: ${session.customer.stallName}`);
    },
    [loadRegisters, showToast]
  );

  const handleLogout = useCallback(async () => {
    await apiClient.logout();
    setCustomer(null);
    setRegisters([]);
    setTokenExpiresAt(null);
    setSelectedReceipt(null);
    showToast('Odhlášeno. Můžete zvolit jiného zákazníka.');
  }, [showToast]);

  const handleRenewJwt = useCallback(async () => {
    const renewed = await apiClient.renewJwtSession();
    if (renewed) {
      setTokenExpiresAt(renewed.expiresAt);
      setCustomer(renewed.customer);
      showToast('JWT token byl obnoven na dalších 24 hodin.');
    } else {
      showToast('Obnovení tokenu se nezdařilo, přihlaste se znovu.');
    }
  }, [showToast]);

  const handleSaveSettings = useCallback(
    async (partial: Partial<Omit<CustomerProfile, 'id' | 'email' | 'role' | 'createdAt'>>) => {
      try {
        const updated = await apiClient.updateSettings(partial);
        setCustomer(updated);
        showToast('Nastavení bylo uloženo na server.');
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Chyba při ukládání nastavení.');
      }
    },
    [showToast]
  );

  const handleSelectRegister = useCallback(
    async (registerId: string) => {
      await handleSaveSettings({ activeRegisterId: registerId });
    },
    [handleSaveSettings]
  );

  const handlePrintBluetooth = useCallback(
    async (receipt: ReceiptDetail) => {
      if (!customer) return;
      const bytes = buildReceiptEscPos(receipt, customer);
      const res = await bluetoothPrinter.printRawBytes(bytes);
      showToast(res.message);
      if (res.ok) {
        try {
          await apiClient.markReceiptPrinted(receipt.id);
        } catch {
          // non-fatal
        }
      }
    },
    [customer, showToast]
  );

  const handleSaleCompleted = useCallback(
    async (params: {
      items: CartItem[];
      paymentMethod: PaymentMethod;
      cashReceived?: number;
      eetRequested: boolean;
      registerId?: string | null;
    }): Promise<boolean> => {
      if (!customer) return false;
      try {
        const receipt = await apiClient.createReceipt(params);
        setSelectedReceipt(receipt);
        setDataRevision((r) => r + 1);

        const isPrinterReady =
          printerState.status === 'connected' || printerState.status === 'virtual';

        if (isPrinterReady && customer.autoPrintOnSale) {
          const bytes = buildReceiptEscPos(receipt, customer);
          const printRes = await bluetoothPrinter.printRawBytes(bytes);
          showToast(
            receipt.eet.status === 'sent_immediate'
              ? `Doklad ${receipt.receiptNumber} · EET odesláno ihned · ${printRes.message}`
              : receipt.eet.status === 'pending_offline'
                ? `Doklad ${receipt.receiptNumber} · Offline EET fronta · ${printRes.message}`
                : `Doklad ${receipt.receiptNumber} uložen · ${printRes.message}`
          );
        } else if (receipt.eet.status === 'sent_immediate') {
          showToast(`Doklad ${receipt.receiptNumber} uložen a okamžitě odeslán do EET.`);
        } else if (receipt.eet.status === 'pending_offline') {
          showToast(`Doklad ${receipt.receiptNumber} uložen offline — čeká na doposlání EET.`);
        } else {
          showToast(`Doklad ${receipt.receiptNumber} uložen bez EET.`);
        }

        return true;
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Nepodařilo se uložit doklad.');
        return false;
      }
    },
    [customer, printerState.status, showToast]
  );

  // Lazy-load full receipt detail only when user taps a receipt in Admin
  const handleOpenReceiptById = useCallback(
    async (receiptId: string) => {
      try {
        const detail = await apiClient.getReceiptDetail(receiptId);
        setSelectedReceipt(detail);
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Nepodařilo se načíst detail dokladu.');
      }
    },
    [showToast]
  );

  const handleResendEet = useCallback(
    async (receipt: ReceiptDetail) => {
      try {
        const updated = await apiClient.resendEet(receipt.id);
        setSelectedReceipt(updated);
        setDataRevision((r) => r + 1);
        if (updated.eet.status === 'sent_delayed' || updated.eet.status === 'sent_immediate') {
          showToast(`Doklad ${updated.receiptNumber} úspěšně doposlán do EET.`);
        } else {
          showToast(updated.eet.lastError || 'Nepodařilo se doposlat do EET.');
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Chyba při odesílání EET.');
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
        showToast(`Vystaven storno doklad ${storno.receiptNumber}.`);
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Storno se nezdařilo.');
      }
    },
    [showToast]
  );

  const handlePrintDailySummary = useCallback(
    async (bytes: Uint8Array) => {
      const res = await bluetoothPrinter.printRawBytes(bytes);
      showToast(res.message);
    },
    [showToast]
  );

  // Show Login / Customer Registration screen until authenticated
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

          {/* Zone 3: 1 primary action (Bluetooth printer) */}
          <div className="flex items-center shrink-0">
            <button
              type="button"
              onClick={() => setPrinterModalOpen(true)}
              className={`inline-flex min-h-[38px] items-center gap-2 rounded-xl px-3.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                isPrinterReady
                  ? 'bg-teal-700 text-white hover:bg-teal-800'
                  : 'bg-slate-900 text-white hover:bg-slate-800'
              }`}
            >
              <Bluetooth className="h-3.5 w-3.5 shrink-0" />
              <span>
                {printerState.status === 'connected'
                  ? 'BT připojeno'
                  : printerState.status === 'virtual'
                    ? 'Virtuální BT'
                    : 'BT tiskárna'}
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
            onSelectRegister={handleSelectRegister}
            onSaleCompleted={handleSaleCompleted}
            onToast={showToast}
          />
        )}

        {activeTab === 'admin' && (
          <AdminView
            customer={customer}
            registers={registers}
            printerState={printerState}
            dataRevision={dataRevision}
            onOpenReceipt={handleOpenReceiptById}
            onPrintDailySummary={handlePrintDailySummary}
            onOpenPrinterModal={() => setPrinterModalOpen(true)}
            onSaveCustomer={handleSaveSettings}
            onSelfUpdated={setCustomer}
            onRegistersChanged={loadRegisters}
            onDataChanged={() => setDataRevision((r) => r + 1)}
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
            onLogout={handleLogout}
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
          onPrintBluetooth={handlePrintBluetooth}
          onResendEet={handleResendEet}
          onStorno={handleStorno}
          onOpenPrinterModal={() => setPrinterModalOpen(true)}
        />
      )}

      {printerModalOpen && (
        <PrinterModal
          printerState={printerState}
          customer={customer}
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
