import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  Banknote,
  CalendarDays,
  Loader2,
  QrCode,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import type { RevenueCalendarMonth, RevenueCalendarResponse } from '../types';
import { apiClient } from '../lib/apiClient';
import { formatCzk } from '../lib/format';

interface RevenueCalendarSectionProps {
  dataRevision: number;
  onOpenReceiptsForDate: (date: string) => void;
  onToast: (msg: string) => void;
}

const CZECH_MONTHS = [
  'Leden',
  'Únor',
  'Březen',
  'Duben',
  'Květen',
  'Červen',
  'Červenec',
  'Srpen',
  'Září',
  'Říjen',
  'Listopad',
  'Prosinec',
] as const;

const CZECH_WEEKDAYS_SHORT = ['Ne', 'Po', 'Út', 'St', 'Čt', 'Pá', 'So'] as const;

function formatShortDayLabel(dateStr: string): string {
  const parts = dateStr.split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return dateStr;
  const dt = new Date(parts[0], parts[1] - 1, parts[2]);
  const weekday = CZECH_WEEKDAYS_SHORT[dt.getDay()] ?? '';
  return `${weekday} ${parts[2]}. ${parts[1]}.`;
}

function getLocalTodayStr(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function RevenueCalendarSection({
  dataRevision,
  onOpenReceiptsForDate,
  onToast,
}: RevenueCalendarSectionProps) {
  const currentYear = useMemo(() => new Date().getFullYear(), []);
  const todayStr = useMemo(() => getLocalTodayStr(), []);
  const [selectedYear, setSelectedYear] = useState<number>(currentYear);
  const [showEmptyMonths, setShowEmptyMonths] = useState(false);
  const [data, setData] = useState<RevenueCalendarResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const reqIdRef = useRef(0);

  const loadData = useCallback(
    async (year: number) => {
      const reqId = ++reqIdRef.current;
      setLoading(true);
      try {
        const res = await apiClient.getRevenueCalendar(year);
        if (reqId !== reqIdRef.current) return;
        setData(res);
      } catch (err) {
        if (reqId !== reqIdRef.current) return;
        onToast(
          err instanceof Error ? err.message : 'Nepodařilo se načíst přehled tržeb podle měsíců.'
        );
      } finally {
        if (reqId === reqIdRef.current) {
          setLoading(false);
        }
      }
    },
    [onToast]
  );

  useEffect(() => {
    void loadData(selectedYear);
  }, [selectedYear, dataRevision, loadData]);

  const availableYears = useMemo(() => {
    if (!data || data.availableYears.length === 0) return [currentYear];
    return data.availableYears;
  }, [data, currentYear]);

  const visibleMonths: RevenueCalendarMonth[] = useMemo(() => {
    const activeByNumber = new Map<number, RevenueCalendarMonth>();
    for (const m of data?.months ?? []) {
      activeByNumber.set(m.monthNumber, m);
    }

    if (!showEmptyMonths) {
      return data?.months ?? [];
    }

    const all: RevenueCalendarMonth[] = [];
    for (let monthNumber = 1; monthNumber <= 12; monthNumber += 1) {
      const existing = activeByNumber.get(monthNumber);
      if (existing) {
        all.push(existing);
      } else {
        all.push({
          month: `${selectedYear}-${String(monthNumber).padStart(2, '0')}`,
          monthNumber,
          receiptCount: 0,
          stornoCount: 0,
          cashAmount: 0,
          qrAmount: 0,
          cardAmount: 0,
          eetSentAmount: 0,
          totalNetAmount: 0,
          days: [],
        });
      }
    }
    return all;
  }, [data, showEmptyMonths, selectedYear]);

  const totals = data?.totals ?? {
    receiptCount: 0,
    stornoCount: 0,
    cashAmount: 0,
    qrAmount: 0,
    cardAmount: 0,
    eetSentAmount: 0,
    totalNetAmount: 0,
  };

  return (
    <div className="space-y-4">
      {/* Top Year Filter & Controls */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <div className="flex items-center gap-2">
              <CalendarDays className="h-4 w-4 text-teal-700 shrink-0" />
              <h2 className="font-display text-base font-bold text-slate-950">
                Tržby přes měsíce a dny
              </h2>
            </div>
            <p className="mt-0.5 text-xs text-slate-500">
              Počítají se pouze účtenky s <strong>ostrým EET</strong> nebo <strong>bez EET</strong>{' '}
              (testovací EET se nezapočítává). Storna jsou odečtena. Kliknutím na konkrétní den
              přejdete přímo do seznamu účtenek daného dne.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Year filter pills (only years with movement + current year default) */}
            <div
              className="inline-flex flex-wrap items-center gap-1 rounded-xl bg-slate-100 p-1"
              role="group"
              aria-label="Filtr podle roku"
            >
              {availableYears.map((yr) => {
                const active = yr === selectedYear;
                return (
                  <button
                    key={yr}
                    type="button"
                    onClick={() => setSelectedYear(yr)}
                    className={`min-h-[36px] rounded-lg px-3.5 font-mono text-xs font-semibold tabular-nums transition-colors ${
                      active
                        ? 'bg-slate-900 text-white shadow-xs'
                        : 'text-slate-600 hover:bg-white/70 hover:text-slate-900'
                    }`}
                  >
                    {yr}
                  </button>
                );
              })}
            </div>

            <label className="inline-flex min-h-[38px] cursor-pointer items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-50">
              <input
                type="checkbox"
                checked={showEmptyMonths}
                onChange={(e) => setShowEmptyMonths(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-slate-300 text-teal-700 focus:ring-teal-700"
              />
              <span className="whitespace-nowrap">Všech 12 měsíců</span>
            </label>

            <button
              type="button"
              onClick={() => void loadData(selectedYear)}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Obnovit</span>
            </button>
          </div>
        </div>

        {/* Annual Totals Summary Strip */}
        <div className="mt-4 grid grid-cols-2 gap-3 border-t border-slate-100 pt-4 sm:grid-cols-4">
          <div className="rounded-xl border border-slate-200 bg-[#f9fafb] px-3.5 py-2.5">
            <div className="flex items-center gap-1.5 text-[11px] font-medium text-slate-500">
              <Banknote className="h-3.5 w-3.5 text-slate-500 shrink-0" />
              <span>Hotově ({selectedYear})</span>
            </div>
            <div className="mt-1 font-mono text-base font-bold text-slate-950 tabular-nums">
              {formatCzk(totals.cashAmount)}
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-[#f9fafb] px-3.5 py-2.5">
            <div className="flex items-center gap-1.5 text-[11px] font-medium text-slate-500">
              <QrCode className="h-3.5 w-3.5 text-teal-700 shrink-0" />
              <span>Přes QR ({selectedYear})</span>
            </div>
            <div className="mt-1 font-mono text-base font-bold text-slate-950 tabular-nums">
              {formatCzk(totals.qrAmount)}
            </div>
          </div>

          <div className="rounded-xl border border-teal-200/80 bg-teal-50/40 px-3.5 py-2.5">
            <div className="flex items-center gap-1.5 text-[11px] font-medium text-teal-900">
              <ShieldCheck className="h-3.5 w-3.5 text-teal-700 shrink-0" />
              <span>Odesláno do EET ({selectedYear})</span>
            </div>
            <div className="mt-1 font-mono text-base font-bold text-teal-950 tabular-nums">
              {formatCzk(totals.eetSentAmount)}
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white px-3.5 py-2.5">
            <div className="text-[11px] font-medium text-slate-500">
              Celkem za rok {selectedYear}
            </div>
            <div className="mt-1 font-mono text-base font-bold text-slate-950 tabular-nums">
              {formatCzk(totals.totalNetAmount)}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500 tabular-nums">
              {totals.receiptCount} dokladů
              {totals.stornoCount > 0 ? ` · z toho ${totals.stornoCount} storno` : ''}
            </div>
          </div>
        </div>
      </section>

      {/* Month Columns Board */}
      {loading && !data ? (
        <div className="flex items-center justify-center gap-2 rounded-2xl border border-slate-200 bg-white py-14 text-xs text-slate-500">
          <Loader2 className="h-4 w-4 animate-spin text-teal-700" />
          <span>Načítám přehled tržeb za rok {selectedYear}…</span>
        </div>
      ) : visibleMonths.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white px-6 py-12 text-center">
          <CalendarDays className="mx-auto h-8 w-8 text-slate-300" />
          <p className="mt-2.5 text-sm font-semibold text-slate-800">
            V roce {selectedYear} není žádný ostrý ani neevidovaný pohyb
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Testovací EET účtenky se do tohoto přehledu nezapočítávají. Zvolte jiný rok výše nebo
            zaškrtněte „Všech 12 měsíců“.
          </p>
        </div>
      ) : (
        <div className="overflow-x-auto pb-2">
          <div className="flex items-start gap-4">
            {visibleMonths.map((month) => {
              const monthName = CZECH_MONTHS[month.monthNumber - 1] ?? month.month;
              const hasDays = month.days.length > 0;
              return (
                <section
                  key={month.month}
                  className="flex w-[285px] shrink-0 flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs sm:w-[300px]"
                >
                  {/* Month Column Header */}
                  <div className="border-b border-slate-200 bg-slate-900 px-4 py-3.5 text-white">
                    <div className="flex items-baseline justify-between gap-2">
                      <h3 className="font-display text-sm font-bold tracking-tight">
                        {monthName} {selectedYear}
                      </h3>
                      <span className="font-mono text-[11px] text-slate-300 tabular-nums">
                        {month.days.length}{' '}
                        {month.days.length === 1
                          ? 'den'
                          : month.days.length >= 2 && month.days.length <= 4
                            ? 'dny'
                            : 'dnů'}
                      </span>
                    </div>

                    <div className="mt-2.5 space-y-1 border-t border-white/10 pt-2.5 text-[11px]">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-slate-300">Hotově</span>
                        <span className="font-mono font-semibold tabular-nums">
                          {formatCzk(month.cashAmount)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-slate-300">Přes QR</span>
                        <span className="font-mono font-semibold tabular-nums">
                          {formatCzk(month.qrAmount)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-teal-300">Odesláno do EET</span>
                        <span className="font-mono font-semibold text-teal-200 tabular-nums">
                          {formatCzk(month.eetSentAmount)}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Individual Days Underneath the Month Column */}
                  <div className="divide-y divide-slate-100 bg-[#f9fafb]/50">
                    {!hasDays ? (
                      <div className="px-4 py-8 text-center text-xs text-slate-400">
                        Bez pohybu
                      </div>
                    ) : (
                      month.days.map((day) => {
                        const isToday = day.date === todayStr;
                        return (
                          <button
                            key={day.date}
                            type="button"
                            onClick={() => onOpenReceiptsForDate(day.date)}
                            className="group block w-full bg-white px-4 py-3 text-left transition-colors hover:bg-teal-50/50 focus:bg-teal-50/60 focus:outline-none"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex items-center gap-1.5">
                                <span className="font-display text-xs font-bold text-slate-950">
                                  {formatShortDayLabel(day.date)}
                                </span>
                                {isToday && (
                                  <span className="rounded bg-teal-700 px-1.5 py-0.5 text-[10px] font-semibold text-white">
                                    Dnes
                                  </span>
                                )}
                              </div>
                              <div className="flex items-center gap-1 text-[11px] font-medium text-teal-700 opacity-80 transition-opacity group-hover:opacity-100">
                                <span className="font-mono text-slate-500 tabular-nums">
                                  {day.receiptCount} dokl.
                                  {day.stornoCount > 0 ? ` (${day.stornoCount} st.)` : ''}
                                </span>
                                <ArrowRight className="h-3.5 w-3.5 shrink-0 transition-transform group-hover:translate-x-0.5" />
                              </div>
                            </div>

                            <div className="mt-2 space-y-1 text-xs">
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-slate-500">Hotově</span>
                                <span className="font-mono font-semibold text-slate-900 tabular-nums">
                                  {formatCzk(day.cashAmount)}
                                </span>
                              </div>
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-slate-500">Přes QR</span>
                                <span className="font-mono font-semibold text-slate-900 tabular-nums">
                                  {formatCzk(day.qrAmount)}
                                </span>
                              </div>
                              <div className="flex items-center justify-between gap-2 border-t border-slate-100 pt-1">
                                <span className="font-medium text-teal-800">Odesláno do EET</span>
                                <span className="font-mono font-bold text-teal-800 tabular-nums">
                                  {formatCzk(day.eetSentAmount)}
                                </span>
                              </div>
                            </div>
                          </button>
                        );
                      })
                    )}
                  </div>
                </section>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
