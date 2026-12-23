import React, { useState } from 'react';
import { Banknote, ChevronDown, ChevronUp, Filter, Printer, QrCode, RotateCcw, ShieldCheck, FlaskConical } from 'lucide-react';
import type {
  EetEnvironmentFilter,
  PaymentMethodFilter,
  PrintedFilter,
  ReceiptFilters,
  ReceiptListItem,
} from '../types';

export const DEFAULT_RECEIPT_FILTERS: ReceiptFilters = {
  paymentMethod: 'all',
  eetEnvironment: 'all',
  printed: 'all',
};

export function countActiveReceiptFilters(filters: ReceiptFilters): number {
  let count = 0;
  if (filters.paymentMethod !== 'all') count += 1;
  if (filters.eetEnvironment !== 'all') count += 1;
  if (filters.printed !== 'all') count += 1;
  return count;
}

export function describeActiveReceiptFilters(filters: ReceiptFilters): string[] {
  const parts: string[] = [];
  if (filters.paymentMethod === 'cash') parts.push('Hotově');
  else if (filters.paymentMethod === 'qr') parts.push('QR platba');

  if (filters.eetEnvironment === 'playground') parts.push('Testovací EET');
  else if (filters.eetEnvironment === 'production') parts.push('Ostré EET');

  if (filters.printed === 'printed') parts.push('Vytištěno');
  else if (filters.printed === 'unprinted') parts.push('Nevytištěno');

  return parts;
}

export function matchesReceiptListItem(
  item: Pick<ReceiptListItem, 'paymentMethod' | 'eetEnvironment' | 'printedAt'>,
  filters: ReceiptFilters
): boolean {
  if (filters.paymentMethod !== 'all' && item.paymentMethod !== filters.paymentMethod) {
    return false;
  }
  if (filters.eetEnvironment !== 'all') {
    const normalizedEnv = item.eetEnvironment === 'production' ? 'production' : 'playground';
    if (normalizedEnv !== filters.eetEnvironment) {
      return false;
    }
  }
  if (filters.printed === 'printed' && !item.printedAt) {
    return false;
  }
  if (filters.printed === 'unprinted' && Boolean(item.printedAt)) {
    return false;
  }
  return true;
}

interface ReceiptFiltersPanelProps {
  filters: ReceiptFilters;
  onChange: (next: ReceiptFilters) => void;
  defaultOpen?: boolean;
  /** Optional subtitle shown inside the expanded filter panel (e.g. Excel export note) */
  hint?: string;
}

export const ReceiptFiltersPanel: React.FC<ReceiptFiltersPanelProps> = ({
  filters,
  onChange,
  defaultOpen = false,
  hint,
}) => {
  const [open, setOpen] = useState(defaultOpen);
  const activeCount = countActiveReceiptFilters(filters);
  const activeLabels = describeActiveReceiptFilters(filters);

  const setPayment = (paymentMethod: PaymentMethodFilter) => {
    onChange({ ...filters, paymentMethod });
  };

  const setEnv = (eetEnvironment: EetEnvironmentFilter) => {
    onChange({ ...filters, eetEnvironment });
  };

  const setPrinted = (printed: PrintedFilter) => {
    onChange({ ...filters, printed });
  };

  const resetAll = () => {
    onChange({ ...DEFAULT_RECEIPT_FILTERS });
  };

  return (
    <div className="border-b border-slate-200 bg-slate-50/70">
      {/* Filter Tab Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
            className={`inline-flex min-h-[36px] items-center gap-2 rounded-xl border px-3 text-xs font-semibold transition-colors ${
              open || activeCount > 0
                ? 'border-teal-700 bg-teal-700 text-white shadow-xs'
                : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
            }`}
          >
            <Filter className="h-3.5 w-3.5 shrink-0" />
            <span>Filtry účtenek</span>
            {activeCount > 0 && (
              <span className="rounded-md bg-white/20 px-1.5 py-0.5 font-mono text-[11px] font-bold leading-none text-white tabular-nums">
                {activeCount}
              </span>
            )}
            {open ? (
              <ChevronUp className="h-3.5 w-3.5 shrink-0" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5 shrink-0" />
            )}
          </button>

          {activeCount > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-700">
              <span className="text-[11px] font-medium text-slate-500">Aktivní:</span>
              {activeLabels.map((label) => (
                <span
                  key={label}
                  className="rounded-lg border border-teal-200 bg-teal-50 px-2 py-0.5 text-[11px] font-semibold text-teal-900"
                >
                  {label}
                </span>
              ))}
            </div>
          )}
        </div>

        {activeCount > 0 && (
          <button
            type="button"
            onClick={resetAll}
            className="inline-flex min-h-[32px] items-center gap-1 rounded-lg px-2.5 text-xs font-semibold text-slate-600 hover:bg-slate-200/70 hover:text-slate-900"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>Zrušit filtry</span>
          </button>
        )}
      </div>

      {/* Collapsible Filter Controls */}
      {open && (
        <div className="border-t border-slate-200/80 bg-white px-5 py-4">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            {/* 1. Payment Method */}
            <div>
              <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                Způsob platby
              </div>
              <div className="grid grid-cols-3 gap-1 rounded-xl bg-slate-100 p-1">
                {(
                  [
                    { id: 'all', label: 'Vše', icon: null },
                    { id: 'cash', label: 'Hotově', icon: Banknote },
                    { id: 'qr', label: 'QR platba', icon: QrCode },
                  ] as const
                ).map(({ id, label, icon: Icon }) => {
                  const active = filters.paymentMethod === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setPayment(id)}
                      className={`inline-flex min-h-[36px] items-center justify-center gap-1 rounded-lg px-2 text-xs font-semibold transition-colors whitespace-nowrap ${
                        active
                          ? 'bg-slate-900 text-white shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {Icon && <Icon className="h-3.5 w-3.5 shrink-0" />}
                      <span>{label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 2. EET Environment */}
            <div>
              <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                Prostředí EET
              </div>
              <div className="grid grid-cols-3 gap-1 rounded-xl bg-slate-100 p-1">
                {(
                  [
                    { id: 'all', label: 'Vše', icon: null },
                    { id: 'playground', label: 'Testovací', icon: FlaskConical },
                    { id: 'production', label: 'Ostré', icon: ShieldCheck },
                  ] as const
                ).map(({ id, label, icon: Icon }) => {
                  const active = filters.eetEnvironment === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setEnv(id)}
                      className={`inline-flex min-h-[36px] items-center justify-center gap-1 rounded-lg px-2 text-xs font-semibold transition-colors whitespace-nowrap ${
                        active
                          ? id === 'production'
                            ? 'bg-teal-700 text-white shadow-xs'
                            : id === 'playground'
                              ? 'bg-amber-600 text-white shadow-xs'
                              : 'bg-slate-900 text-white shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {Icon && <Icon className="h-3.5 w-3.5 shrink-0" />}
                      <span>{label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 3. Print Status */}
            <div>
              <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                Tisk účtenky
              </div>
              <div className="grid grid-cols-3 gap-1 rounded-xl bg-slate-100 p-1">
                {(
                  [
                    { id: 'all', label: 'Vše', icon: null },
                    { id: 'printed', label: 'Vytištěno', icon: Printer },
                    { id: 'unprinted', label: 'Nevytištěno', icon: null },
                  ] as const
                ).map(({ id, label, icon: Icon }) => {
                  const active = filters.printed === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setPrinted(id)}
                      className={`inline-flex min-h-[36px] items-center justify-center gap-1 rounded-lg px-2 text-xs font-semibold transition-colors whitespace-nowrap ${
                        active
                          ? 'bg-slate-900 text-white shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {Icon && <Icon className="h-3.5 w-3.5 shrink-0" />}
                      <span>{label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {hint && <p className="mt-3 text-[11px] text-slate-500">{hint}</p>}
        </div>
      )}
    </div>
  );
};
