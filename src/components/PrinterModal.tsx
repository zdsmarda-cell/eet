import { useState, type FormEvent } from 'react';
import { CheckCircle2, Printer, Save, Wifi, X } from 'lucide-react';
import type { CustomerProfile, PrinterConnectionState, WifiPrinterMode } from '../types';
import { testWifiPrinter } from '../lib/wifiPrinter';
import { fieldControlClass, type FieldErrors } from '../lib/validation';

interface PrinterModalProps {
  printerState: PrinterConnectionState;
  customer: CustomerProfile;
  onSavePrinterSettings: (patch: {
    wifiPrinterMode: WifiPrinterMode;
    wifiPrinterHost: string;
    wifiPrinterPort: number;
  }) => Promise<void>;
  onClose: () => void;
  onToast: (msg: string) => void;
}

export function PrinterModal({
  printerState,
  customer,
  onSavePrinterSettings,
  onClose,
  onToast,
}: PrinterModalProps) {
  const [mode, setMode] = useState<WifiPrinterMode>(customer.wifiPrinterMode || 'browser');
  const [host, setHost] = useState(customer.wifiPrinterHost || '');
  const [portStr, setPortStr] = useState(String(customer.wifiPrinterPort || 9100));
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors<'host' | 'port'>>({});
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);

  const validateTcpFields = (): { host: string; port: number } | null => {
    const errors: FieldErrors<'host' | 'port'> = {};
    const cleanHost = host.trim();
    const portNum = Math.round(Number(portStr));

    if (mode === 'tcp') {
      if (!cleanHost) {
        errors.host = 'Zadejte IP adresu nebo síťový název WiFi tiskárny (např. 192.168.1.50).';
      } else if (!/^[a-zA-Z0-9.-]+$/.test(cleanHost)) {
        errors.host = 'Adresa tiskárny obsahuje nepovolené znaky.';
      } else if (
        cleanHost.toLowerCase() === 'localhost' ||
        cleanHost.startsWith('127.') ||
        cleanHost === '0.0.0.0' ||
        cleanHost.startsWith('169.254.')
      ) {
        errors.host = 'Zadejte adresu skutečné WiFi tiskárny v místní síti (ne localhost).';
      }

      if (!portStr.trim() || !Number.isFinite(portNum) || portNum < 1 || portNum > 65535) {
        errors.port = 'Port musí být číslo v rozsahu 1–65535 (obvykle 9100).';
      }
    }

    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) return null;
    return {
      host: cleanHost,
      port: Number.isFinite(portNum) && portNum >= 1 && portNum <= 65535 ? portNum : 9100,
    };
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    setTestResult(null);
    const valid = validateTcpFields();
    if (!valid) return;

    setSaving(true);
    try {
      await onSavePrinterSettings({
        wifiPrinterMode: mode,
        wifiPrinterHost: valid.host,
        wifiPrinterPort: valid.port,
      });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const handleTestPrint = async () => {
    setTestResult(null);
    const valid = validateTcpFields();
    if (!valid) return;

    setTesting(true);
    try {
      const res = await testWifiPrinter(customer, {
        mode,
        host: valid.host,
        port: valid.port,
      });
      setTestResult(res);
      onToast(res.message);
    } finally {
      setTesting(false);
    }
  };

  const isReady = printerState.status === 'connected' || printerState.status === 'virtual';

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/50 p-0 backdrop-blur-xs sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Nastavení WiFi tiskárny"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="max-h-[92vh] w-full max-w-md overflow-y-auto rounded-t-3xl bg-white shadow-2xl sm:rounded-2xl pb-safe">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <Wifi className="h-5 w-5 text-teal-700" />
            <h2 className="font-display text-base font-bold text-slate-900">
              WiFi termotiskárna
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Zavřít dialog tiskárny"
            className="flex h-11 w-11 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 hover:text-slate-900"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSave} noValidate className="space-y-4 p-5">
          {/* Active Status Card */}
          <div className="rounded-xl border border-slate-200 bg-[#f4f5f7] p-3.5">
            <div className="flex items-center justify-between text-xs text-slate-500">
              <span>Aktuální režim</span>
              <span>Papír {customer.paperWidth} mm</span>
            </div>
            <div className="mt-1.5 flex items-center gap-2">
              {isReady ? (
                <CheckCircle2 className="h-5 w-5 shrink-0 text-teal-700" />
              ) : (
                <Wifi className="h-5 w-5 shrink-0 text-slate-400" />
              )}
              <div className="min-w-0">
                <div className="truncate text-sm font-semibold text-slate-900">
                  {printerState.deviceName || 'WiFi tiskárna není nakonfigurována'}
                </div>
                {printerState.lastError && (
                  <p className="mt-0.5 text-xs text-rose-700">{printerState.lastError}</p>
                )}
              </div>
            </div>
          </div>

          {/* Mode Selection */}
          <div className="space-y-2">
            <div className="text-xs font-semibold text-slate-700">Způsob připojení WiFi tiskárny</div>
            {(
              [
                {
                  id: 'browser' as const,
                  title: 'Systémová WiFi tiskárna (AirPrint / Android / PC)',
                  desc: 'Okamžitě tiskne na libovolnou WiFi tiskárnu ve vaší místní síti (doporučeno pro cloudový server).',
                },
                {
                  id: 'tcp' as const,
                  title: 'Přímý síťový ESC/POS tisk (TCP/IP port 9100)',
                  desc: 'Backend odešle ESC/POS + QR data přímo na IP adresu tiskárny (vyžaduje síťovou dostupnost tiskárny ze serveru).',
                },
                {
                  id: 'virtual' as const,
                  title: 'Virtuální WiFi tiskárna (test bez HW)',
                  desc: 'Simuluje tisk účtenek a označí doklady jako vytištěné pro zkoušení pokladny.',
                },
              ] as const
            ).map((opt) => (
              <label
                key={opt.id}
                className={`flex cursor-pointer items-start gap-3 rounded-xl border p-3 transition-colors ${
                  mode === opt.id
                    ? 'border-teal-700 bg-teal-50/50'
                    : 'border-slate-200 bg-white hover:bg-slate-50'
                }`}
              >
                <input
                  type="radio"
                  name="wifiPrinterMode"
                  checked={mode === opt.id}
                  onChange={() => {
                    setMode(opt.id);
                    setFieldErrors({});
                    setTestResult(null);
                  }}
                  className="mt-0.5 h-4 w-4 text-teal-700 focus:ring-teal-700"
                />
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-slate-900">{opt.title}</div>
                  <div className="mt-0.5 text-[11px] leading-relaxed text-slate-500">{opt.desc}</div>
                </div>
              </label>
            ))}
          </div>

          {/* TCP/IP Host & Port inputs */}
          {mode === 'tcp' && (
            <div className="grid grid-cols-1 gap-3 rounded-xl border border-slate-200 bg-[#f9fafb] p-3.5 sm:grid-cols-[1fr_110px]">
              <div>
                <label
                  htmlFor="wifi-printer-host"
                  className="mb-1 block text-xs font-medium text-slate-700"
                >
                  IP adresa / hostname *
                </label>
                <input
                  id="wifi-printer-host"
                  type="text"
                  aria-invalid={Boolean(fieldErrors.host)}
                  placeholder="192.168.1.50"
                  value={host}
                  onChange={(e) => {
                    setHost(e.target.value);
                    if (fieldErrors.host) setFieldErrors((p) => ({ ...p, host: undefined }));
                  }}
                  className={fieldControlClass(
                    Boolean(fieldErrors.host),
                    'w-full rounded-xl border px-3 py-2.5 font-mono text-sm focus:outline-none'
                  )}
                />
                {fieldErrors.host && (
                  <p role="alert" className="mt-1 text-xs font-medium text-rose-700">
                    {fieldErrors.host}
                  </p>
                )}
              </div>

              <div>
                <label
                  htmlFor="wifi-printer-port"
                  className="mb-1 block text-xs font-medium text-slate-700"
                >
                  Port *
                </label>
                <input
                  id="wifi-printer-port"
                  type="text"
                  inputMode="numeric"
                  aria-invalid={Boolean(fieldErrors.port)}
                  placeholder="9100"
                  value={portStr}
                  onChange={(e) => {
                    setPortStr(e.target.value);
                    if (fieldErrors.port) setFieldErrors((p) => ({ ...p, port: undefined }));
                  }}
                  className={fieldControlClass(
                    Boolean(fieldErrors.port),
                    'w-full rounded-xl border px-3 py-2.5 font-mono text-sm focus:outline-none'
                  )}
                />
                {fieldErrors.port && (
                  <p role="alert" className="mt-1 text-xs font-medium text-rose-700">
                    {fieldErrors.port}
                  </p>
                )}
              </div>
            </div>
          )}

          {testResult && (
            <div
              className={`rounded-xl border px-3.5 py-2.5 text-xs font-medium ${
                testResult.ok
                  ? 'border-teal-200 bg-teal-50 text-teal-900'
                  : 'border-rose-200 bg-rose-50 text-rose-900'
              }`}
            >
              {testResult.message}
            </div>
          )}

          <div className="space-y-2.5 pt-1">
            <button
              type="submit"
              disabled={saving}
              className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-teal-700 px-4 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-60"
            >
              <Save className="h-4 w-4 shrink-0" />
              <span>{saving ? 'Ukládám…' : 'Uložit nastavení WiFi tiskárny'}</span>
            </button>

            <button
              type="button"
              disabled={testing}
              onClick={() => void handleTestPrint()}
              className="flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-4 text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-60"
            >
              <Printer className="h-4 w-4 shrink-0" />
              <span>{testing ? 'Odesílám test…' : 'Zkušební tisk na WiFi tiskárnu'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
