import React, { useState } from 'react';
import {
  AlertTriangle,
  Ban,
  Banknote,
  Calendar,
  ChevronDown,
  ChevronUp,
  Clock,
  Filter,
  FlaskConical,
  Printer,
  QrCode,
  RotateCcw,
  ShieldCheck,
} from 'lucide-react';
import type {
  EetEnvironmentFilter,
  EetStatusFilter,
  PaymentMethodFilter,
  PrintedFilter,
  ReceiptFilters,
  ReceiptListItem,
  StornoFilter,
} from '../types';

export function formatLocalIsoDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function getLocalTodayIsoDate(): string {
  return formatLocalIsoDate(new Date());
}

function getShiftedLocalIsoDate(daysOffset: number): string {
  const dt = new Date();
  dt.setDate(dt.getDate() + daysOffset);
  return formatLocalIsoDate(dt);
}

function getCurrentMonthStartIsoDate(): string {
  const dt = new Date();
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-01`;
}

function formatCzechShortDate(iso: string): string {
  const [y, m, d] = iso.split('-');
  return d && m && y ? `${d}.${m}.${y}` : iso;
}

export function createDefaultReceiptFilters(): ReceiptFilters {
  const today = getLocalTodayIsoDate();
  return {
    paymentMethod: 'all',
    eetEnvironment: 'all',
    eetStatus: 'all',
    printed: 'all',
    storno: 'all',
    dateFrom: today,
    dateTo: today,
  };
}

export const DEFAULT_RECEIPT_FILTERS: ReceiptFilters = createDefaultReceiptFilters();

export function countActiveReceiptFilters(filters: ReceiptFilters): number {
  let count = 0;
  if (filters.paymentMethod !== 'all') count += 1;
  if (filters.eetEnvironment !== 'all') count += 1;
  if (filters.eetStatus !== 'all') count += 1;
  if (filters.printed !== 'all') count += 1;
  if (filters.storno !== 'all') count += 1;
  if (filters.dateFrom || filters.dateTo) count += 1;
  return count;
}

export function describeActiveReceiptFilters(filters: ReceiptFilters): string[] {
  const parts: string[] = [];
  const today = getLocalTodayIsoDate();

  if (filters.dateFrom && filters.dateTo) {
    if (filters.dateFrom === today && filters.dateTo === today) {
      parts.push(`Dnes (${formatCzechShortDate(today)})`);
    } else if (filters.dateFrom === filters.dateTo) {
      parts.push(formatCzechShortDate(filters.dateFrom));
    } else {
      parts.push(
        `${formatCzechShortDate(filters.dateFrom)} – ${formatCzechShortDate(filters.dateTo)}`
      );
    }
  } else if (filters.dateFrom) {
    parts.push(`Od ${formatCzechShortDate(filters.dateFrom)}`);
  } else if (filters.dateTo) {
    parts.push(`Do ${formatCzechShortDate(filters.dateTo)}`);
  }

  if (filters.paymentMethod === 'cash') parts.push('Hotově');
  else if (filters.paymentMethod === 'qr') parts.push('QR platba');

  if (filters.eetEnvironment === 'playground') parts.push('Testovací EET');
  else if (filters.eetEnvironment === 'production') parts.push('Ostré EET');
  else if (filters.eetEnvironment === 'none') parts.push('Prostředí: Bez EET');

  if (filters.eetStatus === 'sent_immediate') parts.push('EET ihned');
  else if (filters.eetStatus === 'sent_delayed') parts.push('Offline → doposláno');
  else if (filters.eetStatus === 'pending_offline') parts.push('Čeká ve frontě');
  else if (filters.eetStatus === 'expired_offline') parts.push('Vypršela 48h lhůta');
  else if (filters.eetStatus === 'not_registered') parts.push('Bez EET');

  if (filters.printed === 'printed') parts.push('Vytištěno');
  else if (filters.printed === 'unprinted') parts.push('Nevytištěno');

  if (filters.storno === 'active') parts.push('Nestornované');
  else if (filters.storno === 'stornoed') parts.push('Stornované');
  else if (filters.storno === 'storno_doc') parts.push('Storno doklady');

  return parts;
}

export function matchesReceiptListItem(
  item: Pick<
    ReceiptListItem,
    | 'paymentMethod'
    | 'eetRequested'
    | 'eetEnvironment'
    | 'eetStatus'
    | 'printedAt'
    | 'saleDate'
    | 'isStorno'
    | 'stornoedByReceiptNumber'
  >,
  filters: ReceiptFilters
): boolean {
  if (filters.paymentMethod !== 'all' && item.paymentMethod !== filters.paymentMethod) {
    return false;
  }
  if (filters.eetEnvironment !== 'all') {
    const hasEet = Boolean(item.eetRequested) && item.eetStatus !== 'not_registered';
    if (filters.eetEnvironment === 'none') {
      if (hasEet) return false;
    } else {
      if (!hasEet) return false;
      const normalizedEnv = item.eetEnvironment === 'production' ? 'production' : 'playground';
      if (normalizedEnv !== filters.eetEnvironment) {
        return false;
      }
    }
  }
  if (filters.eetStatus !== 'all' && item.eetStatus !== filters.eetStatus) {
    return false;
  }
  if (filters.printed === 'printed' && !item.printedAt) {
    return false;
  }
  if (filters.printed === 'unprinted' && Boolean(item.printedAt)) {
    return false;
  }
  if (filters.storno === 'active' && (item.isStorno || Boolean(item.stornoedByReceiptNumber))) {
    return false;
  }
  if (filters.storno === 'stornoed' && !item.stornoedByReceiptNumber) {
    return false;
  }
  if (filters.storno === 'storno_doc' && !item.isStorno) {
    return false;
  }
  if (filters.dateFrom && item.saleDate < filters.dateFrom) {
    return false;
  }
  if (filters.dateTo && item.saleDate > filters.dateTo) {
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
  const today = getLocalTodayIsoDate();
  const isTodaySelected = filters.dateFrom === today && filters.dateTo === today;
  const weekStart = getShiftedLocalIsoDate(-6);
  const isWeekSelected = filters.dateFrom === weekStart && filters.dateTo === today;
  const monthStart = getCurrentMonthStartIsoDate();
  const isMonthSelected = filters.dateFrom === monthStart && filters.dateTo === today;
  const isAllDatesSelected = !filters.dateFrom && !filters.dateTo;

  const setPayment = (paymentMethod: PaymentMethodFilter) => {
    onChange({ ...filters, paymentMethod });
  };

  const setEnv = (eetEnvironment: EetEnvironmentFilter) => {
    onChange({ ...filters, eetEnvironment });
  };

  const setEetStatus = (eetStatus: EetStatusFilter) => {
    onChange({ ...filters, eetStatus });
  };

  const setPrinted = (printed: PrintedFilter) => {
    onChange({ ...filters, printed });
  };

  const setStorno = (storno: StornoFilter) => {
    onChange({ ...filters, storno });
  };

  const setDateFrom = (nextFrom: string) => {
    const nextTo = nextFrom && filters.dateTo && nextFrom > filters.dateTo ? nextFrom : filters.dateTo;
    onChange({ ...filters, dateFrom: nextFrom, dateTo: nextTo });
  };

  const setDateTo = (nextTo: string) => {
    const nextFrom =
      nextTo && filters.dateFrom && nextTo < filters.dateFrom ? nextTo : filters.dateFrom;
    onChange({ ...filters, dateFrom: nextFrom, dateTo: nextTo });
  };

  const setDateRange = (dateFrom: string, dateTo: string) => {
    onChange({ ...filters, dateFrom, dateTo });
  };

  const resetAll = () => {
    onChange({
      paymentMethod: 'all',
      eetEnvironment: 'all',
      eetStatus: 'all',
      printed: 'all',
      storno: 'all',
      dateFrom: today,
      dateTo: today,
    });
  };

  const hasNonDefaultFilters =
    filters.paymentMethod !== 'all' ||
    filters.eetEnvironment !== 'all' ||
    filters.eetStatus !== 'all' ||
    filters.printed !== 'all' ||
    filters.storno !== 'all' ||
    !isTodaySelected;

  return (
    <div className="border-b border-slate-200 bg-slate-50/70">
      {/* Always-visible Date Range Bar (defaults to Today) */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-slate-200/70 bg-white/80 px-5 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
            <Calendar className="h-3.5 w-3.5 text-teal-700" />
            <span>Období</span>
          </span>

          <div className="flex flex-wrap items-center gap-1.5">
            <label className="inline-flex items-center gap-1.5 text-xs text-slate-600">
              <span className="text-[11px] font-medium text-slate-500">Od</span>
              <input
                type="date"
                aria-label="Datum od"
                value={filters.dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
                className="min-h-[34px] rounded-lg border border-slate-300 bg-white px-2.5 font-mono text-xs font-medium text-slate-900 focus:border-teal-600 focus:outline-none"
              />
            </label>
            <span className="text-slate-400" aria-hidden="true">
              –
            </span>
            <label className="inline-flex items-center gap-1.5 text-xs text-slate-600">
              <span className="text-[11px] font-medium text-slate-500">Do</span>
              <input
                type="date"
                aria-label="Datum do"
                value={filters.dateTo}
                onChange={(e) => setDateTo(e.target.value)}
                className="min-h-[34px] rounded-lg border border-slate-300 bg-white px-2.5 font-mono text-xs font-medium text-slate-900 focus:border-teal-600 focus:outline-none"
              />
            </label>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1 rounded-xl bg-slate-100 p-1">
          <button
            type="button"
            onClick={() => setDateRange(today, today)}
            className={`min-h-[30px] rounded-lg px-2.5 text-[11px] font-semibold transition-colors whitespace-nowrap ${
              isTodaySelected
                ? 'bg-teal-700 text-white shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Dnes
          </button>
          <button
            type="button"
            onClick={() => setDateRange(weekStart, today)}
            className={`min-h-[30px] rounded-lg px-2.5 text-[11px] font-semibold transition-colors whitespace-nowrap ${
              isWeekSelected
                ? 'bg-slate-900 text-white shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            7 dní
          </button>
          <button
            type="button"
            onClick={() => setDateRange(monthStart, today)}
            className={`min-h-[30px] rounded-lg px-2.5 text-[11px] font-semibold transition-colors whitespace-nowrap ${
              isMonthSelected
                ? 'bg-slate-900 text-white shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Tento měsíc
          </button>
          <button
            type="button"
            onClick={() => setDateRange('', '')}
            className={`min-h-[30px] rounded-lg px-2.5 text-[11px] font-semibold transition-colors whitespace-nowrap ${
              isAllDatesSelected
                ? 'bg-slate-900 text-white shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Všechna data
          </button>
        </div>
      </div>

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
            <span>Další filtry účtenek</span>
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

        {hasNonDefaultFilters && (
          <button
            type="button"
            onClick={resetAll}
            className="inline-flex min-h-[32px] items-center gap-1 rounded-lg px-2.5 text-xs font-semibold text-slate-600 hover:bg-slate-200/70 hover:text-slate-900"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>Výchozí (Dnes)</span>
          </button>
        )}
      </div>

      {/* Collapsible Filter Controls */}
      {open && (
        <div className="border-t border-slate-200/80 bg-white px-5 py-4 space-y-4">
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            {/* 1. Payment Method */}
            <div className="lg:col-span-3">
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
            <div className="lg:col-span-5">
              <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                Prostředí EET
              </div>
              <div className="grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1 sm:grid-cols-4">
                {(
                  [
                    { id: 'all', label: 'Vše', icon: null },
                    { id: 'playground', label: 'Testovací', icon: FlaskConical },
                    { id: 'production', label: 'Ostré', icon: ShieldCheck },
                    { id: 'none', label: 'Bez EET', icon: null },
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
            <div className="lg:col-span-4">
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

          {/* 4. EET Delivery Status (including Offline -> Delayed & Expired >48h) */}
          <div>
            <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
              Stav evidence EET (včetně offline doposlání)
            </div>
            <div className="flex flex-wrap gap-1 rounded-xl bg-slate-100 p-1">
              {(
                [
                  { id: 'all', label: 'Vše', icon: null },
                  { id: 'sent_immediate', label: 'Odesláno ihned', icon: ShieldCheck },
                  { id: 'sent_delayed', label: 'Offline → doposláno později', icon: Clock },
                  { id: 'pending_offline', label: 'Čeká ve frontě', icon: AlertTriangle },
                  { id: 'expired_offline', label: 'Vypršela 48h lhůta', icon: AlertTriangle },
                  { id: 'not_registered', label: 'Bez EET', icon: null },
                ] as const
              ).map(({ id, label, icon: Icon }) => {
                const active = filters.eetStatus === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setEetStatus(id)}
                    className={`inline-flex min-h-[36px] items-center justify-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition-colors whitespace-nowrap ${
                      active
                        ? id === 'sent_delayed'
                          ? 'bg-indigo-700 text-white shadow-xs'
                          : id === 'pending_offline'
                            ? 'bg-amber-600 text-white shadow-xs'
                            : id === 'expired_offline'
                              ? 'bg-rose-700 text-white shadow-xs'
                              : id === 'sent_immediate'
                                ? 'bg-teal-700 text-white shadow-xs'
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

          {/* 5. Storno Status Filter (default: all) */}
          <div>
            <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
              Storno účtenky
            </div>
            <div className="flex flex-wrap gap-1 rounded-xl bg-slate-100 p-1">
              {(
                [
                  { id: 'all', label: 'Všechny', icon: null },
                  { id: 'active', label: 'Nestornované', icon: null },
                  { id: 'stornoed', label: 'Stornované', icon: Ban },
                  { id: 'storno_doc', label: 'Storno doklady', icon: RotateCcw },
                ] as const
              ).map(({ id, label, icon: Icon }) => {
                const active = filters.storno === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setStorno(id)}
                    className={`inline-flex min-h-[36px] items-center justify-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition-colors whitespace-nowrap ${
                      active
                        ? id === 'stornoed' || id === 'storno_doc'
                          ? 'bg-rose-700 text-white shadow-xs'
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

          {hint && <p className="text-[11px] text-slate-500">{hint}</p>}
        </div>
      )}
    </div>
  );
};
