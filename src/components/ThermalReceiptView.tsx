import { useState } from 'react';
import {
  AlertTriangle,
  Check,
  Clock,
  Code2,
  Copy,
  Download,
  FileCode2,
  Maximize2,
  Printer,
  QrCode,
  RefreshCw,
  RotateCcw,
  Settings,
  Wifi,
  X,
} from 'lucide-react';
import type { CustomerProfile, PrinterConnectionState, ReceiptDetail } from '../types';
import {
  eetDeliveryStatusLabel,
  eetOutcomeLabel,
  formatCzechAddress,
  formatCzkFixed,
  formatDateTimeCs,
  paymentMethodLabel,
} from '../lib/format';
import { buildReceiptEscPos } from '../lib/wifiPrinter';
import { QrCanvas } from './QrCanvas';
import { getReceiptStornoEligibility } from './StornoConfirmModal';

interface ThermalReceiptViewProps {
  receipt: ReceiptDetail;
  customer: CustomerProfile;
  printerState: PrinterConnectionState;
  onClose: () => void;
  onPrintWifi: (receipt: ReceiptDetail) => Promise<void>;
  onResendEet: (receipt: ReceiptDetail) => Promise<void>;
  onStorno: (receipt: ReceiptDetail) => Promise<void>;
  onOpenPrinterModal: () => void;
}

export function ThermalReceiptView({
  receipt,
  customer,
  printerState,
  onClose,
  onPrintWifi,
  onResendEet,
  onStorno,
  onOpenPrinterModal,
}: ThermalReceiptViewProps) {
  const [printing, setPrinting] = useState(false);
  const [resending, setResending] = useState(false);
  const [stornoing, setStornoing] = useState(false);
  const [confirmStorno, setConfirmStorno] = useState(false);
  const [inspectorTab, setInspectorTab] = useState<'none' | 'eet' | 'escpos'>('none');
  const [eetPayloadTab, setEetPayloadTab] = useState<'xml' | 'json' | 'response' | 'history'>(
    'xml',
  );
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [downloadedKey, setDownloadedKey] = useState<string | null>(null);

  const showPaymentQr = receipt.paymentMethod === 'qr' && Boolean(receipt.spaydPayload);
  const [zoomedQr, setZoomedQr] = useState<{ title: string; payload: string } | null>(null);

  const isPrinterReady =
    printerState.status === 'connected' || printerState.status === 'virtual';

  const handleWifiPrint = async () => {
    if (!isPrinterReady) {
      onOpenPrinterModal();
      return;
    }
    setPrinting(true);
    try {
      await onPrintWifi(receipt);
    } finally {
      setPrinting(false);
    }
  };

  const handleResend = async () => {
    setResending(true);
    try {
      await onResendEet(receipt);
    } finally {
      setResending(false);
    }
  };

  const handleConfirmStorno = async () => {
    setStornoing(true);
    try {
      await onStorno(receipt);
      setConfirmStorno(false);
    } finally {
      setStornoing(false);
    }
  };

  const handleCopyPayload = async (content: string, key: string) => {
    try {
      await navigator.clipboard.writeText(content);
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((current) => (current === key ? null : current));
      }, 2000);
    } catch {
      // Clipboard API may be blocked in restricted iframe contexts
    }
  };

  const handleDownloadPayload = (
    content: string,
    suffix: string,
    ext: 'xml' | 'json',
    key: string
  ) => {
    const safeNumber = receipt.receiptNumber.replace(/[^A-Za-z0-9_-]/g, '_') || receipt.id;
    const filename = `eet-${safeNumber}-${suffix}.${ext}`;
    const blob = new Blob([content], { type: 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.style.display = 'none';
    link.rel = 'noopener';
    document.body.appendChild(link);
    link.click();
    window.setTimeout(() => {
      link.remove();
      URL.revokeObjectURL(url);
    }, 60_000);
    setDownloadedKey(key);
    window.setTimeout(() => {
      setDownloadedKey((current) => (current === key ? null : current));
    }, 2500);
  };

  const sd = receipt.eet.structuredData;
  const displayXmlPayload =
    receipt.eet.xmlPayload ??
    [
      '<?xml version="1.0" encoding="UTF-8"?>',
      `<!-- Rekonstruovaný náhled EET v4.1 pro doklad ${receipt.receiptNumber} -->`,
      '<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:eet="http://fs.gov.cz/eet/schema/v4">',
      '  <soapenv:Body>',
      '    <eet:Trzba>',
      `      <eet:Hlavicka dat_odesl="${sd?.datTrzby ?? receipt.createdAt}" prvni_zaslani="${sd?.prvniZaslani === false ? 'false' : 'true'}" overeni="false"/>`,
      `      <eet:Data eic_popl="${sd?.dicPopl ?? ''}" id_jednotky="${sd?.idProvoz ?? receipt.idProvoz}" id_pokl="${sd?.idPokl ?? receipt.idPokl}" porad_cis="${sd?.poradCis ?? receipt.receiptNumber}" dat_trzby="${sd?.datTrzby ?? receipt.createdAt}" celk_trzba="${sd?.celkTrzba ?? (receipt.totalAmount !== null ? receipt.totalAmount.toFixed(2) : '0.00')}"/>`,
      '    </eet:Trzba>',
      '  </soapenv:Body>',
      '</soapenv:Envelope>',
    ].join('\n');

  const displayJsonPayload =
    receipt.eet.jsonPayload ??
    JSON.stringify(
      {
        receiptNumber: receipt.receiptNumber,
        environment: receipt.eet.environment,
        status: receipt.eet.status,
        fik: receipt.eet.fik,
        bkp: receipt.eet.bkp,
        structuredData: receipt.eet.structuredData,
      },
      null,
      2
    );

  const effectiveEetTab: 'xml' | 'json' | 'response' | 'history' =
    eetPayloadTab === 'response' && !receipt.eet.responseXml ? 'xml' : eetPayloadTab;

  const escPosBytes = inspectorTab === 'escpos' ? buildReceiptEscPos(receipt, customer) : null;
  const escPosHexPreview = escPosBytes
    ? Array.from(escPosBytes.slice(0, 128))
        .map((b) => b.toString(16).padStart(2, '0').toUpperCase())
        .join(' ') + (escPosBytes.length > 128 ? ` … (+${escPosBytes.length - 128} B)` : '')
    : '';

  const stornoEligibility = getReceiptStornoEligibility({
    createdAt: receipt.createdAt,
    eetStatus: receipt.eet.status,
    isStorno: receipt.isStorno,
    stornoedByReceiptNumber: receipt.stornoedByReceiptNumber,
  });
  const canStorno = stornoEligibility.allowed;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/55 p-0 backdrop-blur-xs sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={`Účtenka ${receipt.receiptNumber}`}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[94vh] w-full max-w-lg flex-col overflow-hidden rounded-t-3xl bg-[#f4f5f7] shadow-2xl sm:rounded-2xl">
        <div className="flex items-center justify-between border-b border-slate-200 bg-white px-5 py-3.5">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="font-display text-base font-bold text-slate-900">
                Doklad {receipt.receiptNumber}
              </h2>
              {receipt.printedAt && (
                <span className="inline-flex items-center gap-1 rounded-md bg-teal-50 px-1.5 py-0.5 text-[10px] font-semibold text-teal-800">
                  <Printer className="h-3 w-3" />
                  Vytištěno
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500">
              {formatDateTimeCs(receipt.createdAt)} · {eetDeliveryStatusLabel(receipt.eet.status)}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Zavřít náhled dokladu"
            className="flex h-11 w-11 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 hover:text-slate-900"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-4 py-4 sm:px-6">
          {/* PAYMENT QR CODE DISPLAYED FIRST — ONLY for QR payments (hidden for cash) */}
          {showPaymentQr && receipt.spaydPayload && (
            <div className="mx-auto mb-4 max-w-[380px] rounded-2xl border border-teal-200 bg-white p-4 text-center shadow-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-bold text-teal-900">
                  <QrCode className="h-4 w-4 text-teal-700" />
                  <span>QR Platba (SPAYD)</span>
                </span>
              </div>

              <button
                type="button"
                onClick={() =>
                  setZoomedQr({ title: 'QR Platba (SPAYD)', payload: receipt.spaydPayload! })
                }
                className="group mt-3 flex w-full flex-col items-center rounded-xl border border-slate-100 bg-slate-50/70 p-3 transition-colors hover:border-teal-400 hover:bg-white"
              >
                <QrCanvas value={receipt.spaydPayload} size={172} label="QR Platba (SPAYD)" />
                <div className="mt-2 flex items-center gap-1.5 text-xs font-semibold text-teal-800">
                  <Maximize2 className="h-3.5 w-3.5" />
                  <span>Klepněte na QR kód pro zvětšení na celý displej</span>
                </div>
                {receipt.totalAmount !== null && (
                  <div className="mt-1 font-mono text-base font-extrabold text-slate-950 tabular-nums">
                    {formatCzkFixed(receipt.totalAmount)}
                  </div>
                )}
                {receipt.variableSymbol && (
                  <div className="mt-0.5 font-mono text-xs font-bold text-teal-800 tabular-nums">
                    VS: {receipt.variableSymbol}
                  </div>
                )}
              </button>
            </div>
          )}

          {/* Simulated 58mm / 80mm thermal paper */}
          <div
            id="thermal-receipt-print-area"
            className={`mx-auto bg-white px-5 pt-6 pb-8 font-mono text-[12px] leading-relaxed text-slate-900 shadow-sm ring-1 ring-slate-200/80 ${
              customer.paperWidth === 80 ? 'max-w-[380px]' : 'max-w-[310px]'
            }`}
          >
            <div className="text-center">
              <div className="text-sm font-bold tracking-tight text-slate-950">
                {customer.stallName}
              </div>
              {customer.ownerName && <div>{customer.ownerName}</div>}
              {formatCzechAddress(customer) && (
                <div className="text-[11px]">{formatCzechAddress(customer)}</div>
              )}
              <div className="mt-0.5 text-[11px]">
                IČ: {customer.ico || '—'}
                {customer.dic ? ` · DIČ: ${customer.dic}` : ''}
              </div>
              {!receipt.isVatPayerSnapshot && <div className="text-[11px]">Neplátce DPH</div>}
            </div>

            <div className="my-3 border-t border-dashed border-slate-400" />

            {receipt.isStorno && (
              <div className="mb-2 border border-slate-900 px-2 py-1 text-center font-bold">
                STORNO ÚČTENKY {receipt.stornoOfReceiptNumber}
              </div>
            )}
            {receipt.isSummaryOnly && (
              <div className="mb-2 border border-slate-400 px-2 py-1 text-center text-[11px] font-semibold">
                SUMÁRNÍ ZÁZNAM (BEZ KONCOVÉ CENY)
              </div>
            )}

            <div className="space-y-0.5 text-[11px]">
              <div className="flex justify-between gap-2">
                <span>Doklad:</span>
                <span className="font-semibold tabular-nums">{receipt.receiptNumber}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span>Vystaveno:</span>
                <span className="tabular-nums">{formatDateTimeCs(receipt.createdAt)}</span>
              </div>
              {receipt.registerName && (
                <div className="flex justify-between gap-2">
                  <span>Pokladna:</span>
                  <span className="truncate font-medium">{receipt.registerName}</span>
                </div>
              )}
              <div className="flex justify-between gap-2">
                <span>Provozovna / Pokl.:</span>
                <span className="tabular-nums">
                  {receipt.idProvoz} / {receipt.idPokl}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span>Platba:</span>
                <span>{paymentMethodLabel(receipt.paymentMethod)}</span>
              </div>
              {receipt.variableSymbol && (
                <div className="flex justify-between gap-2">
                  <span>Var. symbol:</span>
                  <span className="font-semibold tabular-nums">{receipt.variableSymbol}</span>
                </div>
              )}
            </div>

            <div className="my-3 border-t border-dashed border-slate-400" />

            <div className="space-y-2">
              {receipt.items.map((item) => (
                <div key={item.lineId}>
                  <div className="font-medium text-slate-950">{item.name}</div>
                  <div className="flex justify-between text-[11px] text-slate-700 tabular-nums">
                    <span>
                      {item.unitPrice === null
                        ? `${item.quantity} ks (sumární · DPH ${item.vatRate}%)`
                        : `${item.quantity} × ${item.unitPrice.toFixed(0)} Kč (DPH ${item.vatRate}%)`}
                    </span>
                    <span className="font-semibold text-slate-950">
                      {item.unitPrice === null
                        ? '—'
                        : formatCzkFixed(item.unitPrice * item.quantity)}
                    </span>
                  </div>
                </div>
              ))}
            </div>

            <div className="my-3 border-t border-dashed border-slate-400" />

            <div className="flex items-baseline justify-between text-base font-bold text-slate-950 tabular-nums">
              <span>CELKEM</span>
              <span>{formatCzkFixed(receipt.totalAmount)}</span>
            </div>

            {receipt.paymentMethod === 'cash' && receipt.cashReceived !== undefined && (
              <div className="mt-1.5 space-y-0.5 text-[11px] text-slate-700 tabular-nums">
                <div className="flex justify-between">
                  <span>Přijato hotově:</span>
                  <span>{formatCzkFixed(receipt.cashReceived)}</span>
                </div>
                <div className="flex justify-between">
                  <span>Vráceno:</span>
                  <span>{formatCzkFixed(receipt.cashChange ?? 0)}</span>
                </div>
              </div>
            )}

            {receipt.isVatPayerSnapshot && receipt.vatBreakdown.length > 0 && (
              <>
                <div className="my-3 border-t border-dashed border-slate-400" />
                <div className="grid grid-cols-3 text-[10px] text-slate-500">
                  <span>Sazba</span>
                  <span className="text-right">Základ</span>
                  <span className="text-right">DPH</span>
                </div>
                {receipt.vatBreakdown.map((row) => (
                  <div
                    key={row.rate}
                    className="grid grid-cols-3 text-[11px] text-slate-800 tabular-nums"
                  >
                    <span>{row.rate} %</span>
                    <span className="text-right">{row.base.toFixed(2)}</span>
                    <span className="text-right">{row.vat.toFixed(2)}</span>
                  </div>
                ))}
              </>
            )}

            {receipt.eet.requested && (
              <>
                <div className="my-3 border-t border-dashed border-slate-400" />
                <div className="text-center text-[11px] font-bold">EET — EVIDENCE TRŽEB</div>
                <div className="mt-1 space-y-1 text-[10px] leading-snug text-slate-800">
                  <div className="flex justify-between">
                    <span>Prostředí / Režim:</span>
                    <span>
                      {receipt.eet.environment === 'production' ? 'Ostré' : 'Playground'} ·{' '}
                      {receipt.eet.mode === 'regular' ? 'Běžný' : 'Zjednodušený'}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span>Status DPH:</span>
                    <span>{receipt.isVatPayerSnapshot ? 'Plátce DPH' : 'Neplátce DPH'}</span>
                  </div>
                  {receipt.eet.fik ? (
                    <div>
                      <div className="text-slate-500">FIK:</div>
                      <div className="break-all font-semibold text-slate-950">
                        {receipt.eet.fik}
                      </div>
                    </div>
                  ) : (
                    <div>
                      <div
                        className={`font-semibold ${
                          receipt.eet.status === 'expired_offline'
                            ? 'text-rose-800'
                            : 'text-amber-800'
                        }`}
                      >
                        {receipt.eet.status === 'expired_offline'
                          ? 'FIK nepřidělen (vypršela 48h lhůta)'
                          : 'FIK nepřidělen (offline fronta)'}
                      </div>
                      {receipt.eet.pkp && (
                        <>
                          <div className="mt-1 text-slate-500">PKP:</div>
                          <div className="break-all text-[9px]">{receipt.eet.pkp}</div>
                        </>
                      )}
                    </div>
                  )}
                  {receipt.eet.generatedOfflineAt && (
                    <div className="flex justify-between">
                      <span className="text-slate-500">Vystaveno offline:</span>
                      <span>{formatDateTimeCs(receipt.eet.generatedOfflineAt)}</span>
                    </div>
                  )}
                  {receipt.eet.sentAt && (
                    <div className="flex justify-between">
                      <span className="text-slate-500">
                        {receipt.eet.status === 'sent_delayed'
                          ? 'Doposláno do EET:'
                          : 'Odesláno do EET:'}
                      </span>
                      <span className="font-semibold text-slate-950">
                        {formatDateTimeCs(receipt.eet.sentAt)}
                      </span>
                    </div>
                  )}
                  {receipt.eet.bkp && (
                    <div>
                      <div className="text-slate-500">BKP:</div>
                      <div className="break-all font-medium">{receipt.eet.bkp}</div>
                    </div>
                  )}
                </div>
              </>
            )}

            {customer.receiptFooter && (
              <div className="mt-4 border-t border-dashed border-slate-400 pt-3 text-center text-[11px] text-slate-700">
                {customer.receiptFooter}
              </div>
            )}
          </div>
          <div
            className={`receipt-serrated mx-auto h-3 ${
              customer.paperWidth === 80 ? 'max-w-[380px]' : 'max-w-[310px]'
            }`}
          />

          {/* Clear explanation when receipt is waiting in the EET queue */}
          {receipt.eet.status === 'pending_offline' && (
            <div className="mx-auto mt-3 max-w-[380px] rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950">
              <div className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                <div className="space-y-1">
                  <div className="font-semibold">
                    Čeká ve frontě EET (
                    {receipt.eet.environment === 'production' ? 'Ostré' : 'Playground'})
                  </div>
                  {receipt.eet.lastError && (
                    <p className="leading-relaxed text-amber-900">{receipt.eet.lastError}</p>
                  )}
                  <p className="text-[11px] text-amber-800">
                    Automatická úloha zkouší frontu doposílat každých 60 sekund po dobu nejvýše 48
                    hodin (2 dny) od vystavení, nebo můžete kliknout na „Doposlat EET“ níže.
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* Clear explanation when receipt exceeded the 48-hour statutory deadline */}
          {receipt.eet.status === 'expired_offline' && (
            <div className="mx-auto mt-3 max-w-[380px] rounded-xl border border-rose-300 bg-rose-50 p-3 text-xs text-rose-950">
              <div className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-700" />
                <div className="space-y-1">
                  <div className="font-semibold">
                    Vyřazeno z fronty EET — vypršela 48hodinová lhůta (2 dny)
                  </div>
                  {receipt.eet.lastError && (
                    <p className="leading-relaxed text-rose-900">{receipt.eet.lastError}</p>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* EET Structured XML, JSON, Response & Audit Timeline Inspector */}
          {inspectorTab === 'eet' && (
            <div className="mx-auto mt-4 max-w-[380px] space-y-3 rounded-xl border border-slate-200 bg-white p-4 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-semibold text-slate-900">
                  EET struktura (
                  {receipt.isVatPayerSnapshot ? 'Plátce DPH' : 'Neplátce DPH'})
                </div>
                <span className="font-mono text-[10px] text-slate-500">
                  {receipt.eet.requested && receipt.eet.status !== 'not_registered'
                    ? receipt.eet.environment === 'production'
                      ? 'Ostré EET'
                      : 'Playground'
                    : 'Bez EET'}
                </span>
              </div>

              <div className="flex flex-wrap gap-1 rounded-lg bg-slate-100 p-1 text-[11px] font-semibold">
                <button
                  type="button"
                  onClick={() => setEetPayloadTab('xml')}
                  className={`flex-1 rounded-md px-2 py-1.5 transition-colors whitespace-nowrap ${
                    effectiveEetTab === 'xml'
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Odeslané XML
                </button>
                <button
                  type="button"
                  onClick={() => setEetPayloadTab('json')}
                  className={`flex-1 rounded-md px-2 py-1.5 transition-colors whitespace-nowrap ${
                    effectiveEetTab === 'json'
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  JSON
                </button>
                {receipt.eet.responseXml && (
                  <button
                    type="button"
                    onClick={() => setEetPayloadTab('response')}
                    className={`flex-1 rounded-md px-2 py-1.5 transition-colors whitespace-nowrap ${
                      effectiveEetTab === 'response'
                        ? 'bg-slate-900 text-white'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Odpověď EET
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setEetPayloadTab('history')}
                  className={`flex-1 rounded-md px-2 py-1.5 transition-colors whitespace-nowrap ${
                    effectiveEetTab === 'history'
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Historie ({receipt.eet.transmissions.length})
                </button>
              </div>

              {effectiveEetTab === 'xml' && (
                <div>
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <span className="text-[11px] text-slate-500">
                      SOAP 1.1 / EET v4.1 XML ({displayXmlPayload.length} znaků)
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleCopyPayload(displayXmlPayload, 'xml')}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
                      >
                        {copiedKey === 'xml' ? (
                          <Check className="h-3 w-3 text-teal-700" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                        <span>{copiedKey === 'xml' ? 'Zkopírováno' : 'Kopírovat'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          handleDownloadPayload(displayXmlPayload, 'request', 'xml', 'xml')
                        }
                        className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
                      >
                        {downloadedKey === 'xml' ? (
                          <Check className="h-3 w-3 text-teal-700" />
                        ) : (
                          <Download className="h-3 w-3" />
                        )}
                        <span>{downloadedKey === 'xml' ? 'Staženo' : '.xml'}</span>
                      </button>
                    </div>
                  </div>
                  <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-slate-950 p-2.5 font-mono text-[10px] leading-relaxed text-slate-200">
                    {displayXmlPayload}
                  </pre>
                </div>
              )}

              {effectiveEetTab === 'json' && (
                <div>
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <span className="text-[11px] text-slate-500">
                      Strukturovaný JSON ({displayJsonPayload.length} znaků)
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleCopyPayload(displayJsonPayload, 'json')}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
                      >
                        {copiedKey === 'json' ? (
                          <Check className="h-3 w-3 text-teal-700" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                        <span>{copiedKey === 'json' ? 'Zkopírováno' : 'Kopírovat'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          handleDownloadPayload(displayJsonPayload, 'payload', 'json', 'json')
                        }
                        className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
                      >
                        {downloadedKey === 'json' ? (
                          <Check className="h-3 w-3 text-teal-700" />
                        ) : (
                          <Download className="h-3 w-3" />
                        )}
                        <span>{downloadedKey === 'json' ? 'Staženo' : '.json'}</span>
                      </button>
                    </div>
                  </div>
                  <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-slate-950 p-2.5 font-mono text-[10px] leading-relaxed text-emerald-200">
                    {displayJsonPayload}
                  </pre>
                </div>
              )}

              {effectiveEetTab === 'response' && receipt.eet.responseXml && (
                <div>
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <span className="text-[11px] text-slate-500">
                      Odpověď Finanční správy ({receipt.eet.responseXml.length} znaků)
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleCopyPayload(receipt.eet.responseXml!, 'response')}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
                      >
                        {copiedKey === 'response' ? (
                          <Check className="h-3 w-3 text-teal-700" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                        <span>{copiedKey === 'response' ? 'Zkopírováno' : 'Kopírovat'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          handleDownloadPayload(
                            receipt.eet.responseXml!,
                            'response',
                            'xml',
                            'response'
                          )
                        }
                        className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
                      >
                        {downloadedKey === 'response' ? (
                          <Check className="h-3 w-3 text-teal-700" />
                        ) : (
                          <Download className="h-3 w-3" />
                        )}
                        <span>{downloadedKey === 'response' ? 'Staženo' : '.xml'}</span>
                      </button>
                    </div>
                  </div>
                  <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-slate-950 p-2.5 font-mono text-[10px] leading-relaxed text-amber-100">
                    {receipt.eet.responseXml}
                  </pre>
                </div>
              )}

              {effectiveEetTab === 'history' && (
                <div>
                  {receipt.eet.transmissions.length === 0 ? (
                    <p className="text-slate-500">Tento doklad nebyl odesílán do EET.</p>
                  ) : (
                    <ul className="space-y-2 border-t border-slate-100 pt-2">
                      {receipt.eet.transmissions.map((tx, idx) => (
                        <li key={tx.id} className="space-y-0.5 rounded-lg bg-slate-50 p-2">
                          <div className="flex flex-wrap items-center justify-between gap-1 font-mono text-[11px]">
                            <span className="inline-flex items-center gap-1 font-semibold text-slate-900">
                              <Clock className="h-3 w-3 text-teal-700" />
                              #{idx + 1} · {formatDateTimeCs(tx.attemptedAt)}
                            </span>
                            <span
                              className={`font-sans text-[10px] font-semibold ${
                                tx.outcome === 'sent_immediate' || tx.outcome === 'sent_delayed'
                                  ? 'text-teal-700'
                                  : tx.outcome === 'expired' || tx.outcome === 'failed'
                                    ? 'text-rose-700'
                                    : 'text-amber-700'
                              }`}
                            >
                              {eetOutcomeLabel(tx.outcome)} ·{' '}
                              {tx.environment === 'production' ? 'Ostré' : 'Playground'} ·{' '}
                              {tx.firstSubmission ? '1. pokus' : 'Doposlání'}
                            </span>
                          </div>
                          <div className="text-slate-700">{tx.message}</div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>
          )}

          {inspectorTab === 'escpos' && escPosBytes && (
            <div className="mx-auto mt-4 max-w-[380px] rounded-xl border border-slate-200 bg-white p-3.5 text-xs">
              <div className="flex items-center justify-between font-medium text-slate-900">
                <span>ESC/POS binární výstup ({escPosBytes.length} B)</span>
                <span className="font-mono text-[11px] text-slate-500">
                  {customer.paperWidth}mm · GS ( k QR
                </span>
              </div>
              <pre className="mt-2 overflow-x-auto whitespace-pre-wrap break-all rounded-lg bg-slate-950 p-2.5 font-mono text-[10px] leading-relaxed text-slate-200">
                {escPosHexPreview}
              </pre>
            </div>
          )}

          {confirmStorno && (
            <div className="mx-auto mt-4 max-w-[380px] rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-950">
              <p className="font-semibold">Stornovat doklad {receipt.receiptNumber}?</p>
              <p className="mt-1 text-xs text-rose-800">
                Vytvoří se záporný storno doklad a uloží se na serveru (včetně EET storna).
              </p>
              <div className="mt-3 flex gap-2">
                <button
                  type="button"
                  disabled={stornoing}
                  onClick={handleConfirmStorno}
                  className="min-h-[44px] flex-1 rounded-xl bg-rose-700 px-4 text-xs font-semibold text-white hover:bg-rose-800 disabled:opacity-60"
                >
                  {stornoing ? 'Stornuji…' : 'Potvrdit storno'}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmStorno(false)}
                  className="min-h-[44px] rounded-xl border border-rose-200 bg-white px-4 text-xs font-medium text-slate-700"
                >
                  Zrušit
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Sticky action bar */}
        <div className="border-t border-slate-200 bg-white px-4 py-3.5 pb-safe">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={printing}
              onClick={handleWifiPrint}
              className="flex min-h-[46px] flex-1 items-center justify-center gap-2 rounded-xl bg-teal-700 px-4 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-60 whitespace-nowrap"
            >
              <Wifi className="h-4 w-4 shrink-0" />
              <span>
                {printing
                  ? 'Odesílám na WiFi tiskárnu…'
                  : isPrinterReady
                    ? 'Vytisknout na WiFi tiskárně'
                    : 'Nastavit WiFi tiskárnu'}
              </span>
            </button>
            <button
              type="button"
              onClick={onOpenPrinterModal}
              title="Nastavení WiFi tiskárny"
              className="flex min-h-[46px] items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 text-sm font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              <Settings className="h-4 w-4 shrink-0" />
              <span>WiFi</span>
            </button>
          </div>

          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-3">
              {receipt.eet.status === 'pending_offline' && (
                <button
                  type="button"
                  disabled={resending}
                  onClick={handleResend}
                  className="inline-flex min-h-[38px] items-center gap-1.5 font-semibold text-amber-700 hover:text-amber-900 whitespace-nowrap"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${resending ? 'animate-spin' : ''}`} />
                  <span>{resending ? 'Odesílám…' : 'Doposlat EET'}</span>
                </button>
              )}
              {(receipt.eet.status === 'sent_immediate' ||
                receipt.eet.status === 'sent_delayed') && (
                <span className="inline-flex items-center gap-1 font-medium text-teal-700">
                  <Check className="h-3.5 w-3.5" />
                  {receipt.eet.status === 'sent_delayed' ? 'Doposláno' : 'Evidováno'}
                </span>
              )}
              {canStorno && !confirmStorno && (
                <button
                  type="button"
                  onClick={() => setConfirmStorno(true)}
                  className="inline-flex min-h-[38px] items-center gap-1 text-rose-700 hover:text-rose-900 whitespace-nowrap"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>Storno</span>
                </button>
              )}
            </div>

            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setInspectorTab((t) => (t === 'eet' ? 'none' : 'eet'))}
                className={`inline-flex min-h-[38px] items-center gap-1 whitespace-nowrap ${
                  inspectorTab === 'eet'
                    ? 'font-semibold text-teal-800'
                    : 'text-slate-600 hover:text-slate-950'
                }`}
              >
                <FileCode2 className="h-3.5 w-3.5" />
                <span>EET XML / JSON</span>
              </button>
              <button
                type="button"
                onClick={() => setInspectorTab((t) => (t === 'escpos' ? 'none' : 'escpos'))}
                className={`inline-flex min-h-[38px] items-center gap-1 whitespace-nowrap ${
                  inspectorTab === 'escpos'
                    ? 'font-semibold text-teal-800'
                    : 'text-slate-600 hover:text-slate-950'
                }`}
              >
                <Code2 className="h-3.5 w-3.5" />
                <span>ESC/POS</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Fullscreen QR Zoom Modal */}
      {zoomedQr && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/85 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-label="Zvětšený QR kód"
          onClick={() => setZoomedQr(null)}
        >
          <div
            className="w-full max-w-sm rounded-3xl bg-white p-6 text-center shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold tracking-wide text-teal-800 uppercase">
                {zoomedQr.title}
              </span>
              <button
                type="button"
                onClick={() => setZoomedQr(null)}
                aria-label="Zavřít zvětšený QR kód"
                className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="mt-3 flex justify-center">
              <QrCanvas value={zoomedQr.payload} size={260} label={zoomedQr.title} />
            </div>
            {receipt.totalAmount !== null && (
              <div className="mt-4 font-mono text-2xl font-extrabold text-slate-950 tabular-nums">
                {formatCzkFixed(receipt.totalAmount)}
              </div>
            )}
            {receipt.variableSymbol && zoomedQr.title.includes('SPAYD') && (
              <div className="mt-1 font-mono text-sm font-bold text-teal-800 tabular-nums">
                VS: {receipt.variableSymbol}
              </div>
            )}
            <p className="mt-1 text-xs text-slate-500">
              Doklad {receipt.receiptNumber} · {customer.stallName}
            </p>
            <button
              type="button"
              onClick={() => setZoomedQr(null)}
              className="mt-5 min-h-[46px] w-full rounded-xl bg-slate-900 px-4 text-sm font-semibold text-white hover:bg-slate-800"
            >
              Zavřít QR kód
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
