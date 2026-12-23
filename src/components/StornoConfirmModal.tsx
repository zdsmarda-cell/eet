import React from 'react';
import { AlertTriangle, Ban, Clock, Loader2, ShieldCheck, X } from 'lucide-react';
import type { EetDeliveryStatus } from '../types';
import { formatCzkFixed, formatDateTimeCs } from '../lib/format';

export const STORNO_MAX_AGE_MS = 48 * 60 * 60 * 1000;

export interface StornoCandidate {
  id: string;
  receiptNumber: string;
  createdAt: string;
  totalAmount: number | null;
  isSummaryOnly: boolean;
  eetStatus: EetDeliveryStatus;
  eetEnvironment?: 'playground' | 'production';
  eetFik?: string;
  isStorno: boolean;
  stornoedByReceiptNumber?: string;
}

export interface StornoEligibility {
  allowed: boolean;
  reason?: string;
  remainingHours?: number;
}

/**
 * Receipt can be stornoed ONLY if:
 * 1) it is not itself a storno doc and has not already been stornoed,
 * 2) it was already successfully sent to EET (sent_immediate or sent_delayed),
 * 3) it is at most 48 hours (2 days) old from issuance.
 */
export function getReceiptStornoEligibility(
  receipt: Pick<
    StornoCandidate,
    'createdAt' | 'eetStatus' | 'isStorno' | 'stornoedByReceiptNumber'
  >,
  nowMs = Date.now()
): StornoEligibility {
  if (receipt.isStorno) {
    return { allowed: false, reason: 'Storno doklad nelze znovu stornovat.' };
  }
  if (receipt.stornoedByReceiptNumber) {
    return {
      allowed: false,
      reason: `Účtenka již byla stornována dokladem ${receipt.stornoedByReceiptNumber}.`,
    };
  }
  if (receipt.eetStatus !== 'sent_immediate' && receipt.eetStatus !== 'sent_delayed') {
    return {
      allowed: false,
      reason: 'Storno lze provést pouze u účtenky, která již byla odeslána do EET.',
    };
  }
  const createdMs = Date.parse(receipt.createdAt);
  if (!Number.isFinite(createdMs)) {
    return { allowed: false, reason: 'Neplatný čas vystavení účtenky.' };
  }
  const ageMs = nowMs - createdMs;
  if (ageMs > STORNO_MAX_AGE_MS) {
    return {
      allowed: false,
      reason: 'Vypršela 48hodinová lhůta (2 dny) pro storno účtenky.',
    };
  }
  const remainingMs = Math.max(0, STORNO_MAX_AGE_MS - ageMs);
  return {
    allowed: true,
    remainingHours: Math.max(1, Math.ceil(remainingMs / (60 * 60 * 1000))),
  };
}

interface StornoConfirmModalProps {
  receipt: StornoCandidate;
  submitting: boolean;
  onConfirm: () => Promise<void> | void;
  onClose: () => void;
}

export const StornoConfirmModal: React.FC<StornoConfirmModalProps> = ({
  receipt,
  submitting,
  onConfirm,
  onClose,
}) => {
  const eligibility = getReceiptStornoEligibility(receipt);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="storno-modal-title"
    >
      <div className="w-full max-w-md overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-rose-100 bg-rose-50/80 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-rose-100 text-rose-700">
              <Ban className="h-5 w-5" />
            </div>
            <div>
              <h3 id="storno-modal-title" className="font-display text-base font-bold text-rose-950">
                Stornovat účtenku {receipt.receiptNumber}?
              </h3>
              <p className="text-xs text-rose-800">Odeslání storna do EET</p>
            </div>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            aria-label="Zavřít"
            className="flex h-9 w-9 items-center justify-center rounded-xl text-slate-500 hover:bg-white/70 hover:text-slate-900 disabled:opacity-50"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 px-5 py-4 text-xs text-slate-700">
          <div className="space-y-1.5 rounded-xl border border-slate-200 bg-slate-50 p-3.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-500">Číslo účtenky:</span>
              <span className="font-mono font-bold text-slate-950">{receipt.receiptNumber}</span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-500">Vystaveno:</span>
              <span className="font-mono text-slate-800 tabular-nums">
                {formatDateTimeCs(receipt.createdAt)}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-500">Částka ke stornu:</span>
              <span className="font-mono text-sm font-bold text-rose-700 tabular-nums">
                {receipt.isSummaryOnly || receipt.totalAmount === null
                  ? 'Sumární'
                  : formatCzkFixed(-Math.abs(receipt.totalAmount))}
              </span>
            </div>
            {receipt.eetFik && (
              <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-200/80">
                <span className="text-slate-500">Původní FIK:</span>
                <span className="truncate font-mono text-[11px] text-slate-700">
                  {receipt.eetFik}
                </span>
              </div>
            )}
          </div>

          {eligibility.allowed ? (
            <div className="space-y-2 rounded-xl border border-amber-200 bg-amber-50/80 p-3.5 text-amber-950">
              <div className="flex items-start gap-2">
                <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                <p className="leading-relaxed">
                  Po potvrzení se vystaví záporný storno doklad, <strong>odešle se storno do EET</strong>{' '}
                  ({receipt.eetEnvironment === 'production' ? 'Ostré prostředí' : 'Testovací Playground'})
                  a původní účtenka bude označena jako <strong>Stornováno</strong>.
                </p>
              </div>
              {eligibility.remainingHours !== undefined && (
                <div className="flex items-center gap-1.5 text-[11px] font-medium text-amber-800">
                  <Clock className="h-3.5 w-3.5 shrink-0" />
                  <span>
                    Do konce 48hodinové lhůty pro storno zbývá přibližně {eligibility.remainingHours} h.
                  </span>
                </div>
              )}
            </div>
          ) : (
            <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3.5 text-rose-900">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-700" />
              <p className="font-medium">{eligibility.reason}</p>
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3.5">
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="min-h-[42px] rounded-xl border border-slate-200 bg-white px-4 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50"
          >
            Zrušit
          </button>
          <button
            type="button"
            disabled={submitting || !eligibility.allowed}
            onClick={() => void onConfirm()}
            className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-rose-700 px-4 text-xs font-semibold text-white hover:bg-rose-800 disabled:opacity-50"
          >
            {submitting ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>Odesílám storno do EET…</span>
              </>
            ) : (
              <>
                <Ban className="h-4 w-4" />
                <span>Potvrdit storno</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
};
