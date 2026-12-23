import { useState } from 'react';
import { Bluetooth, CheckCircle2, Printer, Unplug, X } from 'lucide-react';
import type { CustomerProfile, PrinterConnectionState } from '../types';
import { bluetoothPrinter, buildTestPrintEscPos } from '../lib/bluetoothPrinter';

interface PrinterModalProps {
  printerState: PrinterConnectionState;
  customer: CustomerProfile;
  onClose: () => void;
  onToast: (msg: string) => void;
}

export function PrinterModal({
  printerState,
  customer,
  onClose,
  onToast,
}: PrinterModalProps) {
  const [testing, setTesting] = useState(false);

  const handleConnect = async () => {
    const ok = await bluetoothPrinter.connect();
    if (ok) {
      onToast('Bluetooth tiskárna připojena.');
    }
  };

  const handleEnableVirtual = () => {
    bluetoothPrinter.enableVirtualPrinter();
    onToast('Virtuální 58mm BT tiskárna aktivována pro testování.');
  };

  const handleDisconnect = () => {
    bluetoothPrinter.disconnect();
    onToast('Tiskárna odpojena.');
  };

  const handleTestPrint = async () => {
    setTesting(true);
    try {
      const bytes = buildTestPrintEscPos(customer);
      const res = await bluetoothPrinter.printRawBytes(bytes);
      onToast(res.message);
    } finally {
      setTesting(false);
    }
  };

  const isConnected =
    printerState.status === 'connected' || printerState.status === 'virtual';

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/50 p-0 backdrop-blur-xs sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Bluetooth tiskárna"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-md overflow-hidden rounded-t-3xl bg-white shadow-2xl sm:rounded-2xl pb-safe">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <Bluetooth className="h-5 w-5 text-teal-700" />
            <h2 className="font-display text-base font-bold text-slate-900">
              Bluetooth termotiskárna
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

        <div className="space-y-4 p-5">
          <div className="rounded-xl border border-slate-200 bg-[#f4f5f7] p-4">
            <div className="flex items-center justify-between text-xs text-slate-500">
              <span>Stav připojení</span>
              <span>Papír {customer.paperWidth} mm</span>
            </div>
            <div className="mt-1.5 flex items-center gap-2">
              {isConnected ? (
                <CheckCircle2 className="h-5 w-5 shrink-0 text-teal-700" />
              ) : (
                <Bluetooth className="h-5 w-5 shrink-0 text-slate-400" />
              )}
              <div className="min-w-0">
                <div className="truncate font-semibold text-slate-900">
                  {printerState.status === 'connected' && printerState.deviceName}
                  {printerState.status === 'virtual' && 'Virtuální 58mm BT tiskárna'}
                  {printerState.status === 'connecting' && 'Hledám tiskárnu…'}
                  {(printerState.status === 'disconnected' ||
                    printerState.status === 'error') &&
                    'Nepřipojeno'}
                </div>
                {printerState.characteristicUuid && (
                  <div className="truncate font-mono text-[11px] text-slate-500">
                    GATT: {printerState.characteristicUuid}
                  </div>
                )}
              </div>
            </div>
            {printerState.lastError && (
              <p className="mt-2.5 text-xs leading-relaxed text-rose-700">
                {printerState.lastError}
              </p>
            )}
          </div>

          <p className="text-xs leading-relaxed text-slate-600">
            Podporuje mobilní 58mm a 80mm BLE ESC/POS tiskárny včetně nativního tisku QR kódů. Pro
            reálné párování použijte Chrome na Androidu přes HTTPS.
          </p>

          <div className="space-y-2.5">
            <button
              type="button"
              disabled={printerState.status === 'connecting'}
              onClick={handleConnect}
              className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 py-3 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-60"
            >
              <Bluetooth className="h-4 w-4 shrink-0" />
              <span>
                {printerState.status === 'connecting'
                  ? 'Párování…'
                  : 'Vyhledat a připojit BT tiskárnu'}
              </span>
            </button>

            {isConnected ? (
              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  disabled={testing}
                  onClick={handleTestPrint}
                  className="flex min-h-[46px] items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-4 text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-60"
                >
                  <Printer className="h-4 w-4 shrink-0" />
                  <span>{testing ? 'Tisknu…' : 'Zkušební tisk'}</span>
                </button>
                <button
                  type="button"
                  onClick={handleDisconnect}
                  className="flex min-h-[46px] items-center justify-center gap-2 rounded-xl border border-rose-200 bg-white px-4 text-sm font-medium text-rose-700 hover:bg-rose-50"
                >
                  <Unplug className="h-4 w-4 shrink-0" />
                  <span>Odpojit</span>
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={handleEnableVirtual}
                className="flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-4 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                <Printer className="h-4 w-4 shrink-0" />
                <span>Zapnout virtuální BT tiskárnu (test bez HW)</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
