import { useState } from 'react';
import {
  Bluetooth,
  Check,
  Clock,
  Code2,
  FileCode2,
  Printer,
  RefreshCw,
  RotateCcw,
  X,
} from 'lucide-react';
import type { CustomerProfile, PrinterConnectionState, ReceiptDetail } from '../types';
import {
  eetDeliveryStatusLabel,
  formatCzechAddress,
  formatCzkFixed,
  formatDateTimeCs,
  paymentMethodLabel,
} from '../lib/format';
import { buildReceiptEscPos } from '../lib/bluetoothPrinter';
import { QrCanvas } from './QrCanvas';

interface ThermalReceiptViewProps {
  receipt: ReceiptDetail;
  customer: CustomerProfile;
  printerState: PrinterConnectionState;
  onClose: () => void;
  onPrintBluetooth: (receipt: ReceiptDetail) => Promise<void>;
  onResendEet: (receipt: ReceiptDetail) => Promise<void>;
  onStorno: (receipt: ReceiptDetail) => Promise<void>;
  onOpenPrinterModal: () => void;
}

export function ThermalReceiptView({
  receipt,
  customer,
  printerState,
  onClose,
  onPrintBluetooth,
  onResendEet,
  onStorno,
  onOpenPrinterModal,
}: ThermalReceiptViewProps) {
  const [printing, setPrinting] = useState(false);
  const [resending, setResending] = useState(false);
  const [stornoing, setStornoing] = useState(false);
  const [confirmStorno, setConfirmStorno] = useState(false);
  const [inspectorTab, setInspectorTab] = useState<'none' | 'eet' | 'escpos'>('none');

  const isPrinterReady =
    printerState.status === 'connected' || printerState.status === 'virtual';

  const handleBtPrint = async () => {
    if (!isPrinterReady) {
      onOpenPrinterModal();
      return;
    }
    setPrinting(true);
    try {
      await onPrintBluetooth(receipt);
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

  const escPosBytes = inspectorTab === 'escpos' ? buildReceiptEscPos(receipt, customer) : null;
  const escPosHexPreview = escPosBytes
    ? Array.from(escPosBytes.slice(0, 128))
        .map((b) => b.toString(16).padStart(2, '0').toUpperCase())
        .join(' ') + (escPosBytes.length > 128 ? ` … (+${escPosBytes.length - 128} B)` : '')
    : '';

  const showSpaydQr =
    (customer.receiptQrMode === 'spayd' || customer.receiptQrMode === 'both') &&
    Boolean(receipt.spaydPayload);
  const showEetQr =
    customer.receiptQrMode === 'eet' || customer.receiptQrMode === 'both' || !showSpaydQr;

  const canStorno = !receipt.isStorno && !receipt.stornoedByReceiptNumber;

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
      <div className="flex max-h-[92vh] w-full max-w-lg flex-col overflow-hidden rounded-t-3xl bg-[#f4f5f7] shadow-2xl sm:rounded-2xl">
        <div className="flex items-center justify-between border-b border-slate-200 bg-white px-5 py-3.5">
          <div>
            <h2 className="font-display text-base font-bold text-slate-900">
              Doklad {receipt.receiptNumber}
            </h2>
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

        <div className="flex-1 overflow-y-auto px-4 py-5 sm:px-6">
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
                      <div className="font-semibold text-amber-800">
                        FIK nepřidělen (offline fronta)
                      </div>
                      {receipt.eet.pkp && (
                        <>
                          <div className="mt-1 text-slate-500">PKP:</div>
                          <div className="break-all text-[9px]">{receipt.eet.pkp}</div>
                        </>
                      )}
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

            <div className="my-3 border-t border-dashed border-slate-400" />
            <div className="space-y-4 py-1 text-center">
              {showEetQr && (
                <div>
                  <div className="mb-1.5 text-[10px] font-semibold text-slate-600">
                    Ověřovací QR kód dokladu
                  </div>
                  <QrCanvas value={receipt.qrPayload} size={130} label="Ověřovací QR kód" />
                </div>
              )}
              {showSpaydQr && receipt.spaydPayload && (
                <div>
                  <div className="mb-1.5 text-[10px] font-semibold text-slate-600">
                    QR Platba (SPAYD)
                  </div>
                  <QrCanvas value={receipt.spaydPayload} size={130} label="QR Platba SPAYD" />
                </div>
              )}
            </div>

            {customer.receiptFooter && (
              <div className="mt-3 text-center text-[11px] text-slate-700">
                {customer.receiptFooter}
              </div>
            )}
          </div>
          <div
            className={`receipt-serrated mx-auto h-3 ${
              customer.paperWidth === 80 ? 'max-w-[380px]' : 'max-w-[310px]'
            }`}
          />

          {/* EET Audit Timeline & Structured XML Inspector */}
          {inspectorTab === 'eet' && (
            <div className="mx-auto mt-4 max-w-[380px] space-y-3 rounded-xl border border-slate-200 bg-white p-4 text-xs">
              <div className="font-semibold text-slate-900">
                Historie odesílání EET ({receipt.eet.transmissions.length})
              </div>
              {receipt.eet.transmissions.length === 0 ? (
                <p className="text-slate-500">Tento doklad nebyl určen k evidenci EET.</p>
              ) : (
                <ul className="space-y-2 border-t border-slate-100 pt-2">
                  {receipt.eet.transmissions.map((tx) => (
                    <li key={tx.id} className="space-y-0.5">
                      <div className="flex items-center justify-between font-mono text-[11px]">
                        <span className="inline-flex items-center gap-1 font-semibold text-slate-900">
                          <Clock className="h-3 w-3 text-teal-700" />
                          {formatDateTimeCs(tx.attemptedAt)}
                        </span>
                        <span className="text-slate-500">
                          {tx.environment === 'production' ? 'Ostré' : 'Playground'} ·{' '}
                          {tx.firstSubmission ? '1. pokus' : 'Doposlání'}
                        </span>
                      </div>
                      <div className="text-slate-600">{tx.message}</div>
                    </li>
                  ))}
                </ul>
              )}

              {receipt.eet.xmlPayload && (
                <div>
                  <div className="mb-1 font-semibold text-slate-900">
                    Strukturovaná EET XML zpráva (
                    {receipt.isVatPayerSnapshot ? 'Plátce DPH' : 'Neplátce DPH'})
                  </div>
                  <pre className="overflow-x-auto whitespace-pre-wrap break-all rounded-lg bg-slate-950 p-2.5 font-mono text-[10px] leading-relaxed text-slate-200">
                    {receipt.eet.xmlPayload}
                  </pre>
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
              onClick={handleBtPrint}
              className="flex min-h-[46px] flex-1 items-center justify-center gap-2 rounded-xl bg-teal-700 px-4 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-60 whitespace-nowrap"
            >
              <Bluetooth className="h-4 w-4 shrink-0" />
              <span>
                {printing
                  ? 'Tisknu…'
                  : isPrinterReady
                    ? 'Tisknout na BT tiskárně'
                    : 'Připojit BT tiskárnu'}
              </span>
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="flex min-h-[46px] items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 text-sm font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              <Printer className="h-4 w-4 shrink-0" />
              <span>Tisk OS</span>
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
                className="inline-flex min-h-[38px] items-center gap-1 text-slate-600 hover:text-slate-950 whitespace-nowrap"
              >
                <FileCode2 className="h-3.5 w-3.5" />
                <span>EET XML & časy</span>
              </button>
              <button
                type="button"
                onClick={() => setInspectorTab((t) => (t === 'escpos' ? 'none' : 'escpos'))}
                className="inline-flex min-h-[38px] items-center gap-1 text-slate-600 hover:text-slate-950 whitespace-nowrap"
              >
                <Code2 className="h-3.5 w-3.5" />
                <span>ESC/POS</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
