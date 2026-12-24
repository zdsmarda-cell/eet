import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  CheckCircle2,
  Download,
  ExternalLink,
  Monitor,
  Printer,
  RefreshCw,
  Save,
  Smartphone,
  Wifi,
  X,
} from 'lucide-react';
import type {
  CustomerProfile,
  DeviceWifiPrinterMode,
  EpsonEposProtocol,
  PaperWidth,
  PrinterConnectionState,
  WifiPrinterMode,
} from '../types';
import {
  checkLocalPrintBridgeHealth,
  DEFAULT_EPSON_EPOS_DEVICE_ID,
  DEFAULT_LOCAL_BRIDGE_URL,
  detectClientPlatform,
  getDevicePrinterConfig,
  getLocalPrintBridgeScriptContent,
  normalizeBridgeUrl,
  normalizeEposDeviceId,
  resolveEffectivePrinterMode,
  resolveEpsonEposEndpoint,
  saveDevicePrinterConfig,
  testWifiPrinter,
  toAccountPrinterMode,
} from '../lib/wifiPrinter';
import { fieldControlClass, type FieldErrors } from '../lib/validation';

interface PrinterModalProps {
  printerState: PrinterConnectionState;
  customer: CustomerProfile;
  isOffline?: boolean;
  onSavePrinterSettings: (patch: {
    wifiPrinterMode: WifiPrinterMode;
    wifiPrinterHost: string;
    wifiPrinterPort: number;
    deviceMode: DeviceWifiPrinterMode;
    bridgeUrl: string;
    paperWidth?: PaperWidth;
  }) => Promise<void>;
  onClose: () => void;
  onToast: (msg: string) => void;
}

export function PrinterModal({
  printerState,
  customer,
  isOffline = false,
  onSavePrinterSettings,
  onClose,
  onToast,
}: PrinterModalProps) {
  const platformInfo = useMemo(() => detectClientPlatform(), []);
  const initialDeviceCfg = useMemo(() => getDevicePrinterConfig(), []);

  const [deviceMode, setDeviceMode] = useState<DeviceWifiPrinterMode>(
    initialDeviceCfg.configured ? initialDeviceCfg.mode : customer.wifiPrinterMode || 'epson_epos'
  );
  const [host, setHost] = useState(customer.wifiPrinterHost || '');
  const [portStr, setPortStr] = useState(String(customer.wifiPrinterPort || 9100));
  const [bridgeUrl, setBridgeUrl] = useState(
    initialDeviceCfg.bridgeUrl || DEFAULT_LOCAL_BRIDGE_URL
  );
  const [eposProtocol, setEposProtocol] = useState<EpsonEposProtocol>(
    initialDeviceCfg.eposProtocol || 'auto'
  );
  const [eposDeviceId, setEposDeviceId] = useState(
    initialDeviceCfg.eposDeviceId || DEFAULT_EPSON_EPOS_DEVICE_ID
  );
  const [setPaper58ForEpson, setSetPaper58ForEpson] = useState(customer.paperWidth !== 58);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [checkingBridge, setCheckingBridge] = useState(false);
  const [bridgeHealth, setBridgeHealth] = useState<{ ok: boolean; message: string } | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors<'host' | 'port' | 'bridgeUrl'>>({});
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);

  const previewEffectiveMode = resolveEffectivePrinterMode({
    deviceMode,
    configuredOnDevice: true,
    platform: platformInfo.platform,
    host,
    bridgeUrl,
    accountMode: customer.wifiPrinterMode || 'browser',
  });

  const isEpsonEpos = deviceMode === 'epson_epos' || previewEffectiveMode === 'epson_epos';
  const needsTcpPortField =
    !isEpsonEpos &&
    (deviceMode === 'tcp' ||
      deviceMode === 'bridge' ||
      (deviceMode === 'auto' && platformInfo.platform !== 'android'));
  const needsIpFields = isEpsonEpos || needsTcpPortField;
  const needsBridgeFields = deviceMode === 'bridge' || previewEffectiveMode === 'bridge';
  const showRawBtInfo = deviceMode === 'rawbt' || previewEffectiveMode === 'rawbt';

  const eposPreviewEndpoint = useMemo(() => {
    const cleanHost = host.trim();
    if (!cleanHost) return null;
    return resolveEpsonEposEndpoint({
      host: cleanHost,
      port: Number(portStr) || 9100,
      protocol: eposProtocol,
      deviceId: eposDeviceId,
    });
  }, [host, portStr, eposProtocol, eposDeviceId]);

  useEffect(() => {
    if (!needsBridgeFields) {
      setBridgeHealth(null);
      return;
    }
    let cancelled = false;
    setCheckingBridge(true);
    void checkLocalPrintBridgeHealth(bridgeUrl).then((res) => {
      if (!cancelled) {
        setBridgeHealth(res);
        setCheckingBridge(false);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [needsBridgeFields, bridgeUrl]);

  const validateFields = (): {
    host: string;
    port: number;
    bridgeUrl: string;
    eposProtocol: EpsonEposProtocol;
    eposDeviceId: string;
  } | null => {
    const errors: FieldErrors<'host' | 'port' | 'bridgeUrl'> = {};
    const cleanHost = host
      .trim()
      .replace(/^https?:\/\//i, '')
      .replace(/\/.*$/, '');
    const portNum = Math.round(Number(portStr));
    const cleanBridge = normalizeBridgeUrl(bridgeUrl);
    const cleanDeviceId = normalizeEposDeviceId(eposDeviceId);

    const requireHost =
      isEpsonEpos ||
      deviceMode === 'tcp' ||
      deviceMode === 'bridge' ||
      previewEffectiveMode === 'bridge';

    if (requireHost) {
      if (!cleanHost) {
        errors.host = isEpsonEpos
          ? 'Zadejte IP adresu tiskárny Epson TM-P20II v místní Wi-Fi síti (např. 192.168.1.50).'
          : 'Zadejte IP adresu nebo síťový název WiFi tiskárny (např. 192.168.1.50).';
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

      if (
        needsTcpPortField &&
        (!portStr.trim() || !Number.isFinite(portNum) || portNum < 1 || portNum > 65535)
      ) {
        errors.port = 'Port musí být číslo v rozsahu 1–65535 (obvykle 9100).';
      }
    }

    if (needsBridgeFields) {
      if (!/^https?:\/\/[a-zA-Z0-9.-]+(:\d{1,5})?$/.test(cleanBridge)) {
        errors.bridgeUrl = 'Zadejte platnou adresu můstku (např. http://127.0.0.1:19100).';
      }
    }

    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) return null;
    return {
      host: cleanHost,
      port:
        !isEpsonEpos && Number.isFinite(portNum) && portNum >= 1 && portNum <= 65535
          ? portNum
          : customer.wifiPrinterPort || 9100,
      bridgeUrl: cleanBridge,
      eposProtocol,
      eposDeviceId: cleanDeviceId,
    };
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    setTestResult(null);
    const valid = validateFields();
    if (!valid) return;

    setSaving(true);
    try {
      saveDevicePrinterConfig({
        mode: deviceMode,
        bridgeUrl: valid.bridgeUrl,
        eposProtocol: valid.eposProtocol,
        eposDeviceId: valid.eposDeviceId,
      });
      await onSavePrinterSettings({
        wifiPrinterMode: toAccountPrinterMode(deviceMode),
        wifiPrinterHost: valid.host,
        wifiPrinterPort: valid.port,
        deviceMode,
        bridgeUrl: valid.bridgeUrl,
        paperWidth:
          isEpsonEpos && customer.paperWidth !== 58 && setPaper58ForEpson ? 58 : undefined,
      });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const handleTestPrint = async () => {
    setTestResult(null);
    const valid = validateFields();
    if (!valid) return;

    setTesting(true);
    try {
      const res = await testWifiPrinter(customer, {
        deviceMode,
        host: valid.host,
        port: valid.port,
        bridgeUrl: valid.bridgeUrl,
        eposProtocol: valid.eposProtocol,
        eposDeviceId: valid.eposDeviceId,
        paperWidth:
          isEpsonEpos && customer.paperWidth !== 58 && setPaper58ForEpson ? 58 : undefined,
      });
      setTestResult(res);
      onToast(res.message);
    } finally {
      setTesting(false);
    }
  };

  const handleDownloadBridgeScript = () => {
    const script = getLocalPrintBridgeScriptContent();
    const blob = new Blob([script], { type: 'text/javascript;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'trhkasa-print-bridge.mjs';
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    onToast('Soubor trhkasa-print-bridge.mjs stažen. Spusťte: node trhkasa-print-bridge.mjs');
  };

  const isReady = printerState.status === 'connected' || printerState.status === 'virtual';

  const modeOptions: Array<{
    id: DeviceWifiPrinterMode;
    title: string;
    badge?: string;
    desc: string;
  }> = [
    {
      id: 'epson_epos',
      title: 'Epson ePOS-Print Wi-Fi (TM-P20II — PC, iOS, Android)',
      badge: 'Přímý tisk (všechna OS)',
      desc: 'Tiskne tiše na pozadí přímo z prohlížeče na IP adresu tiskárny Epson bez můstku, bez RawBT a bez potvrzovacího okna na všech systémech.',
    },
    {
      id: 'auto',
      title: `Automaticky podle zařízení (${platformInfo.shortLabel})`,
      desc: platformInfo.autoHint,
    },
    {
      id: 'bridge',
      title: 'Lokální tiskový můstek (PC / LAN → IP:9100)',
      desc: 'Pro obecné ESC/POS tiskárny bez ePOS-Print. Malý skript na PC přeposílá tisk po lokální Wi-Fi na port 9100.',
    },
    {
      id: 'rawbt',
      title: 'Android RawBT (tichý tisk na pozadí)',
      desc: 'Odešle ESC/POS data přímo do aplikace RawBT v telefonu, která je bez potvrzovacího okna vytiskne po lokální Wi-Fi.',
    },
    {
      id: 'browser',
      title: 'Systémová WiFi tiskárna (AirPrint / Android / PC)',
      desc: 'Standardní tisk přes dialog operačního systému (bez instalace doplňků).',
    },
    {
      id: 'tcp',
      title: 'Přímý síťový ESC/POS ze serveru (TCP/IP port 9100)',
      desc: 'Tisk odesílá přímo backend server — funguje jen pokud server běží ve stejné lokální síti jako tiskárna nebo přes VPN.',
    },
    {
      id: 'virtual',
      title: 'Virtuální WiFi tiskárna (test bez HW)',
      desc: 'Simuluje tisk účtenek a označí doklady jako vytištěné pro zkoušení pokladny.',
    },
  ];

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
      <div className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-t-3xl bg-white shadow-2xl sm:rounded-2xl pb-safe">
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
          {isOffline && (
            <div className="rounded-xl border border-teal-200 bg-teal-50 px-3.5 py-2.5 text-xs text-teal-950">
              <div className="font-semibold">
                Lokální Wi-Fi tiskárna funguje i bez internetu
              </div>
              <p className="mt-0.5 text-[11px] text-teal-900">
                Přímý tisk (Epson ePOS, Můstek, RawBT, AirPrint) i tlačítko „Test tisku“ komunikují
                přímo přes vaši lokální Wi-Fi síť. Změny se uloží lokálně v zařízení.
              </p>
            </div>
          )}

          {/* Detected Device & Active Status Card */}
          <div className="rounded-xl border border-slate-200 bg-[#f4f5f7] p-3.5 space-y-2">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="inline-flex items-center gap-1.5 font-semibold text-slate-800">
                {platformInfo.platform === 'desktop' ? (
                  <Monitor className="h-3.5 w-3.5 text-teal-700" />
                ) : (
                  <Smartphone className="h-3.5 w-3.5 text-teal-700" />
                )}
                <span>Zařízení: {platformInfo.label}</span>
              </span>
              <span className="text-slate-500">Papír {customer.paperWidth} mm</span>
            </div>
            <div className="flex items-center gap-2 border-t border-slate-200/80 pt-2">
              {isReady ? (
                <CheckCircle2 className="h-4 w-4 shrink-0 text-teal-700" />
              ) : (
                <Wifi className="h-4 w-4 shrink-0 text-slate-400" />
              )}
              <div className="min-w-0">
                <div className="truncate text-xs font-semibold text-slate-900">
                  {printerState.deviceName || 'WiFi tiskárna není nakonfigurována'}
                </div>
                <p className="text-[11px] text-slate-500">
                  U režimu Epson ePOS-Print se nastavení sdílí automaticky na PC, iOS i Android.
                </p>
                {printerState.lastError && (
                  <p className="mt-0.5 text-xs text-rose-700">{printerState.lastError}</p>
                )}
              </div>
            </div>
          </div>

          {/* Mode Selection */}
          <div className="space-y-2">
            <div className="text-xs font-semibold text-slate-700">
              Způsob komunikace s Wi-Fi tiskárnou
            </div>
            {modeOptions.map((opt) => (
              <label
                key={opt.id}
                className={`flex cursor-pointer items-start gap-3 rounded-xl border p-3 transition-colors ${
                  deviceMode === opt.id
                    ? 'border-teal-700 bg-teal-50/50'
                    : 'border-slate-200 bg-white hover:bg-slate-50'
                }`}
              >
                <input
                  type="radio"
                  name="wifiPrinterMode"
                  checked={deviceMode === opt.id}
                  onChange={() => {
                    setDeviceMode(opt.id);
                    setFieldErrors({});
                    setTestResult(null);
                  }}
                  className="mt-0.5 h-4 w-4 text-teal-700 focus:ring-teal-700"
                />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-semibold text-slate-900">{opt.title}</span>
                    {opt.badge && (
                      <span className="rounded bg-teal-100 px-1.5 py-0.5 text-[10px] font-semibold text-teal-800">
                        {opt.badge}
                      </span>
                    )}
                  </div>
                  <div className="mt-0.5 text-[11px] leading-relaxed text-slate-500">{opt.desc}</div>
                </div>
              </label>
            ))}
          </div>

          {/* Printer IP & optional Port inputs */}
          {needsIpFields && (
            <div
              className={`grid grid-cols-1 gap-3 rounded-xl border border-slate-200 bg-[#f9fafb] p-3.5 ${
                needsTcpPortField ? 'sm:grid-cols-[1fr_110px]' : ''
              }`}
            >
              <div>
                <label
                  htmlFor="wifi-printer-host"
                  className="mb-1 block text-xs font-medium text-slate-700"
                >
                  {isEpsonEpos
                    ? 'IP adresa tiskárny Epson TM-P20II v Wi-Fi síti *'
                    : `IP adresa WiFi tiskárny v síti ${deviceMode !== 'auto' ? '*' : ''}`}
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

              {needsTcpPortField && (
                <div>
                  <label
                    htmlFor="wifi-printer-port"
                    className="mb-1 block text-xs font-medium text-slate-700"
                  >
                    Port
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
              )}
            </div>
          )}

          {/* Epson TM-P20II (111) ePOS-Print Configuration & 1-Time Setup Guide */}
          {isEpsonEpos && (
            <div className="space-y-3 rounded-xl border border-teal-200 bg-teal-50/40 p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-900">
                  Epson TM-P20II (111) — přímý ePOS-Print přes Wi-Fi
                </span>
                <span className="rounded bg-white px-2 py-0.5 text-[10px] font-semibold text-teal-800 border border-teal-200">
                  58 mm · ruční odtrh
                </span>
              </div>

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="epos-protocol"
                    className="mb-1 block text-[11px] font-medium text-slate-700"
                  >
                    Protokol spojení
                  </label>
                  <select
                    id="epos-protocol"
                    value={eposProtocol}
                    onChange={(e) => setEposProtocol(e.target.value as EpsonEposProtocol)}
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-900 focus:border-teal-700 focus:outline-none"
                  >
                    <option value="auto">Automaticky (HTTPS v cloudu)</option>
                    <option value="https">HTTPS (port 443 — doporučeno)</option>
                    <option value="http">HTTP (port 80 — jen lokální HTTP)</option>
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="epos-device-id"
                    className="mb-1 block text-[11px] font-medium text-slate-700"
                  >
                    ID zařízení (Device ID)
                  </label>
                  <input
                    id="epos-device-id"
                    type="text"
                    value={eposDeviceId}
                    onChange={(e) => setEposDeviceId(e.target.value)}
                    placeholder={DEFAULT_EPSON_EPOS_DEVICE_ID}
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 font-mono text-xs text-slate-900 focus:border-teal-700 focus:outline-none"
                  />
                </div>
              </div>

              {customer.paperWidth !== 58 && (
                <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-teal-200 bg-white px-3 py-2 text-xs text-slate-800">
                  <input
                    type="checkbox"
                    checked={setPaper58ForEpson}
                    onChange={(e) => setSetPaper58ForEpson(e.target.checked)}
                    className="h-4 w-4 rounded text-teal-700 focus:ring-teal-700"
                  />
                  <span>
                    Automaticky přepnout šířku papíru z 80 mm na <strong>58 mm</strong> (rozměr role TM-P20II)
                  </span>
                </label>
              )}

              <div className="space-y-2 border-t border-teal-200/70 pt-2.5 text-[11px] leading-relaxed text-slate-700">
                <div className="font-semibold text-slate-900">
                  Jednorázové nastavení tiskárny Epson TM-P20II:
                </div>
                <p>
                  1. V Epson WebConfig (přihlášení <code className="rounded bg-white px-1 font-mono text-slate-900">admin</code> / heslo je sériové číslo S/N na štítku tiskárny) zapněte <strong>ePOS-Print</strong> a nastavte <strong>CORS</strong> na <code className="rounded bg-white px-1 font-mono text-slate-900">*</code>, poté tiskárnu restartujte.
                  <br />
                  2. Na každém zařízení (PC, iPhone/iPad, Android) jednou otevřete adresu tiskárny níže a potvrďte její SSL certifikát (<em>Rozšířené → Pokračovat</em>).
                  <br />
                  3. Poté klikněte na <strong>Zkušební tisk</strong> – účtenky odcházejí přímo na Wi-Fi bez potvrzování a papír se posune za odtrhovací lištu.
                </p>

                {eposPreviewEndpoint && (
                  <a
                    href={`${eposPreviewEndpoint.baseUrl}/`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-teal-700 bg-white px-3 text-xs font-semibold text-teal-800 hover:bg-teal-50"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    <span>Otevřít WebConfig / povolit SSL ({eposPreviewEndpoint.baseUrl})</span>
                  </a>
                )}
              </div>
            </div>
          )}

          {/* Local Print Bridge Configuration & 1-Click Script Download */}
          {needsBridgeFields && (
            <div className="space-y-3 rounded-xl border border-teal-200 bg-teal-50/40 p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-900">
                  Lokální tiskový můstek (tichý tisk na IP:9100)
                </span>
                <button
                  type="button"
                  disabled={checkingBridge}
                  onClick={async () => {
                    setCheckingBridge(true);
                    const res = await checkLocalPrintBridgeHealth(bridgeUrl);
                    setBridgeHealth(res);
                    setCheckingBridge(false);
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                >
                  <RefreshCw className={`h-3 w-3 ${checkingBridge ? 'animate-spin' : ''}`} />
                  <span>Ověřit stav</span>
                </button>
              </div>

              <div>
                <label
                  htmlFor="wifi-bridge-url"
                  className="mb-1 block text-[11px] font-medium text-slate-700"
                >
                  Adresa můstku (na tomto PC ponechte http://127.0.0.1:19100)
                </label>
                <input
                  id="wifi-bridge-url"
                  type="text"
                  aria-invalid={Boolean(fieldErrors.bridgeUrl)}
                  value={bridgeUrl}
                  onChange={(e) => {
                    setBridgeUrl(e.target.value);
                    if (fieldErrors.bridgeUrl) {
                      setFieldErrors((p) => ({ ...p, bridgeUrl: undefined }));
                    }
                  }}
                  placeholder={DEFAULT_LOCAL_BRIDGE_URL}
                  className={fieldControlClass(
                    Boolean(fieldErrors.bridgeUrl),
                    'w-full rounded-xl border bg-white px-3 py-2 font-mono text-xs focus:outline-none'
                  )}
                />
                {fieldErrors.bridgeUrl && (
                  <p role="alert" className="mt-1 text-xs font-medium text-rose-700">
                    {fieldErrors.bridgeUrl}
                  </p>
                )}
              </div>

              {bridgeHealth && (
                <div
                  className={`rounded-lg px-2.5 py-2 text-[11px] font-medium ${
                    bridgeHealth.ok
                      ? 'bg-teal-100/80 text-teal-900'
                      : 'bg-amber-100/80 text-amber-950'
                  }`}
                >
                  {bridgeHealth.message}
                </div>
              )}

              <div className="space-y-2 border-t border-teal-200/70 pt-2.5 text-[11px] text-slate-600">
                <p>
                  1. Stáhněte malý skript můstku na PC ve stejné Wi-Fi síti jako tiskárna.
                  <br />
                  2. Spusťte v terminálu:{' '}
                  <code className="rounded bg-white px-1.5 py-0.5 font-mono text-[11px] text-slate-900">
                    node trhkasa-print-bridge.mjs
                  </code>
                </p>
                <button
                  type="button"
                  onClick={handleDownloadBridgeScript}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-teal-700 bg-white px-3 text-xs font-semibold text-teal-800 hover:bg-teal-50"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>Stáhnout trhkasa-print-bridge.mjs</span>
                </button>
              </div>
            </div>
          )}

          {/* Android RawBT setup helper */}
          {showRawBtInfo && (
            <div className="space-y-1.5 rounded-xl border border-amber-200 bg-amber-50/50 p-3.5 text-[11px] leading-relaxed text-slate-700">
              <div className="font-semibold text-slate-900">Nastavení Android RawBT (jednorázově):</div>
              <p>
                1. Nainstalujte aplikaci <strong>RawBT Print Service</strong> z Google Play.
                <br />
                2. V RawBT nastavte připojení <strong>Ethernet / WiFi</strong>, zadejte IP vaší tiskárny
                a port <strong>9100</strong> a zapněte tisk bez náhledu.
                <br />
                3. Poté bude každý tisk z této aplikace na Androidu odcházet na pozadí bez potvrzování.
              </p>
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
