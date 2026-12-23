import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  ExternalLink,
  FlaskConical,
  Loader2,
  RefreshCw,
  Search,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import type {
  EetCommunicationItem,
  EetCommunicationOutcomeFilter,
  EetCommunicationsResponse,
  EetEnvironmentFilter,
} from '../types';
import { apiClient } from '../lib/apiClient';
import {
  eetDeliveryStatusLabel,
  eetOutcomeLabel,
  formatCzk,
  formatDateTimeCs,
} from '../lib/format';

interface EetCommunicationsSectionProps {
  dataRevision: number;
  onOpenReceipt: (receiptId: string) => Promise<void>;
  onDataChanged: () => void;
  onToast: (msg: string) => void;
}

const PAGE_SIZE = 50;

export function EetCommunicationsSection({
  dataRevision,
  onOpenReceipt,
  onDataChanged,
  onToast,
}: EetCommunicationsSectionProps) {
  const [outcome, setOutcome] = useState<EetCommunicationOutcomeFilter>('all');
  const [environment, setEnvironment] = useState<EetEnvironmentFilter>('all');
  const [search, setSearch] = useState('');
  const [items, setItems] = useState<EetCommunicationItem[]>([]);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [summary, setSummary] = useState<EetCommunicationsResponse['summary']>({
    totalAttempts: 0,
    sentImmediate: 0,
    sentDelayed: 0,
    failedOrQueued: 0,
    expired: 0,
    pendingQueueCount: 0,
  });
  const [loading, setLoading] = useState(false);
  const [resendingId, setResendingId] = useState<string | null>(null);
  const [batchResending, setBatchResending] = useState(false);
  const reqIdRef = useRef(0);

  const loadCommunications = useCallback(
    async (
      offset: number,
      append: boolean,
      activeOutcome: EetCommunicationOutcomeFilter,
      activeEnv: EetEnvironmentFilter,
      q: string
    ) => {
      const reqId = ++reqIdRef.current;
      setLoading(true);
      try {
        const res = await apiClient.getEetCommunications({
          outcome: activeOutcome,
          environment: activeEnv,
          q,
          limit: PAGE_SIZE,
          offset,
        });
        if (reqId !== reqIdRef.current) return;
        setItems((prev) => (append ? [...prev, ...res.items] : res.items));
        setTotal(res.total);
        setHasMore(res.hasMore);
        setSummary(res.summary);
      } catch (err) {
        if (reqId !== reqIdRef.current) return;
        onToast(
          err instanceof Error ? err.message : 'Nepodařilo se načíst přehled komunikace s EET.'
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
    if (!search.trim()) {
      void loadCommunications(0, false, outcome, environment, '');
      return;
    }
    const timer = window.setTimeout(() => {
      void loadCommunications(0, false, outcome, environment, search);
    }, 200);
    return () => window.clearTimeout(timer);
  }, [outcome, environment, search, dataRevision, loadCommunications]);

  const handleResendSingle = async (item: EetCommunicationItem) => {
    if (resendingId) return;
    setResendingId(item.receiptId);
    try {
      const updated = await apiClient.resendEet(item.receiptId);
      if (updated.eet.status === 'sent_delayed' || updated.eet.status === 'sent_immediate') {
        onToast(`Doklad ${updated.receiptNumber} byl úspěšně doposlán do EET.`);
      } else {
        onToast(updated.eet.lastError || `Doklad ${updated.receiptNumber} zůstal ve frontě EET.`);
      }
      onDataChanged();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Doposlání do EET se nezdařilo.');
      onDataChanged();
    } finally {
      setResendingId(null);
    }
  };

  const handleBatchResend = async () => {
    if (batchResending) return;
    setBatchResending(true);
    try {
      const res = await apiClient.resendAllPendingEet();
      const parts: string[] = [];
      if (res.sentCount > 0) parts.push(`doposláno ${res.sentCount} z ${res.totalPending}`);
      if (res.expiredCount > 0) parts.push(`vyřazeno po 48 h: ${res.expiredCount}`);
      if (parts.length > 0) {
        onToast(`Fronta EET zpracována (${parts.join(', ')}).`);
      } else {
        onToast(
          'Účtenky zůstaly v offline frontě — zkontrolujte certifikát pokladny nebo spojení s Finanční správou.'
        );
      }
      onDataChanged();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Chyba při hromadném odesílání EET.');
    } finally {
      setBatchResending(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Header + KPI Summary */}
      <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
        <div className="p-5">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <h2 className="font-display text-base font-bold text-slate-950 flex items-center gap-2">
                <Activity className="h-4 w-4 text-teal-700" />
                <span>Komunikace s EET — přehled pokusů a chyb</span>
              </h2>
              <p className="mt-1 text-xs leading-relaxed text-slate-600">
                Při uložení platby pokladna čeká max. <strong>2 sekundy</strong> na okamžitý FIK,
                jinak účtenku vytiskne v offline režimu a zařadí do fronty. Periodická úloha
                doposílá frontu každých <strong>60 sekund</strong>; doklady starší{' '}
                <strong>48 hodin (2 dny)</strong> se již nikdy nedoposílají a automaticky se vyřadí.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {summary.pendingQueueCount > 0 && (
                <button
                  type="button"
                  disabled={batchResending}
                  onClick={handleBatchResend}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-amber-700 px-3.5 text-xs font-semibold text-white hover:bg-amber-800 disabled:opacity-60 whitespace-nowrap"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${batchResending ? 'animate-spin' : ''}`} />
                  <span>
                    {batchResending
                      ? 'Doposílám…'
                      : `Doposlat frontu (${summary.pendingQueueCount})`}
                  </span>
                </button>
              )}
              <button
                type="button"
                disabled={loading}
                onClick={() => void loadCommunications(0, false, outcome, environment, search)}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
                <span>Obnovit</span>
              </button>
            </div>
          </div>

          <div className="mt-4 grid grid-cols-2 gap-4 border-t border-slate-100 pt-4 sm:grid-cols-5">
            <div>
              <div className="text-xs text-slate-500">Celkem pokusů</div>
              <div className="mt-0.5 font-mono text-lg font-bold text-slate-950 tabular-nums">
                {summary.totalAttempts}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500">Odesláno ihned</div>
              <div className="mt-0.5 font-mono text-lg font-bold text-teal-700 tabular-nums">
                {summary.sentImmediate}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500">Offline → doposláno</div>
              <div className="mt-0.5 font-mono text-lg font-bold text-indigo-700 tabular-nums">
                {summary.sentDelayed}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500">Chyby / Fronta</div>
              <div className="mt-0.5 font-mono text-lg font-bold text-amber-700 tabular-nums">
                {summary.failedOrQueued}
              </div>
              <div className="text-[11px] text-slate-500 tabular-nums">
                Aktuálně čeká: {summary.pendingQueueCount}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500">Vyřazeno (&gt; 48 h)</div>
              <div className="mt-0.5 font-mono text-lg font-bold text-rose-700 tabular-nums">
                {summary.expired}
              </div>
            </div>
          </div>
        </div>

        {/* Filter Controls */}
        <div className="border-t border-slate-200 bg-slate-50/70 px-5 py-3.5 space-y-3">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex flex-wrap gap-1 rounded-xl bg-white p-1 border border-slate-200">
              {(
                [
                  { id: 'all', label: 'Vše' },
                  { id: 'failed', label: 'Chyby odeslání' },
                  { id: 'queued_offline', label: 'Uloženo do fronty' },
                  { id: 'sent_delayed', label: 'Offline → doposláno' },
                  { id: 'sent_immediate', label: 'Odesláno ihned' },
                  { id: 'expired', label: 'Vyřazeno (> 48 h)' },
                ] as const
              ).map((tab) => {
                const active = outcome === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setOutcome(tab.id)}
                    className={`min-h-[34px] rounded-lg px-2.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                      active
                        ? tab.id === 'failed' || tab.id === 'expired'
                          ? 'bg-rose-700 text-white'
                          : tab.id === 'sent_delayed'
                            ? 'bg-indigo-700 text-white'
                            : tab.id === 'sent_immediate'
                              ? 'bg-teal-700 text-white'
                              : tab.id === 'queued_offline'
                                ? 'bg-amber-600 text-white'
                                : 'bg-slate-900 text-white'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex rounded-xl border border-slate-200 bg-white p-1">
                {(
                  [
                    { id: 'all', label: 'Vše' },
                    { id: 'playground', label: 'Testovací' },
                    { id: 'production', label: 'Ostré' },
                  ] as const
                ).map((envOpt) => (
                  <button
                    key={envOpt.id}
                    type="button"
                    onClick={() => setEnvironment(envOpt.id)}
                    className={`min-h-[32px] rounded-lg px-2.5 text-xs font-semibold whitespace-nowrap ${
                      environment === envOpt.id
                        ? 'bg-slate-900 text-white'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {envOpt.label}
                  </button>
                ))}
              </div>

              <div className="relative min-w-[230px] flex-1 sm:flex-initial">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Číslo účtenky, chyba, FIK…"
                  className="min-h-[38px] w-full rounded-xl border border-slate-300 bg-white pl-8 pr-3 text-xs text-slate-900 placeholder:text-slate-400 focus:border-teal-600 focus:outline-none"
                />
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Transmission Attempts List */}
      <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
        <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3 text-xs text-slate-500">
          <span>
            Zobrazeno <strong className="text-slate-900 tabular-nums">{items.length}</strong> z{' '}
            <strong className="text-slate-900 tabular-nums">{total}</strong> zaznamenaných pokusů
          </span>
          {loading && (
            <span className="inline-flex items-center gap-1.5 text-teal-700 font-medium">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              Načítám…
            </span>
          )}
        </div>

        {loading && items.length === 0 ? (
          <div className="flex items-center justify-center gap-2 py-12 text-xs text-slate-500">
            <Loader2 className="h-4 w-4 animate-spin text-teal-700" />
            <span>Načítám záznamy komunikace s EET…</span>
          </div>
        ) : items.length === 0 ? (
          <div className="px-5 py-12 text-center">
            <Activity className="mx-auto h-8 w-8 text-slate-300" />
            <p className="mt-2 text-sm font-medium text-slate-700">
              Žádné pokusy komunikace s EET pro zvolený filtr.
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Jakmile pokladna odešle nebo zkusí odeslat účtenku do EET, zobrazí se zde každý pokus
              včetně přesného času a případné chyby.
            </p>
          </div>
        ) : (
          <ul className="divide-y divide-slate-100">
            {items.map((item) => {
              const isSuccess =
                item.outcome === 'sent_immediate' || item.outcome === 'sent_delayed';
              const isExpired = item.outcome === 'expired';
              const isError = item.outcome === 'failed';
              const isResendingThis = resendingId === item.receiptId;

              return (
                <li key={item.id} className="px-5 py-4 hover:bg-slate-50/70">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <button
                          type="button"
                          onClick={() => void onOpenReceipt(item.receiptId)}
                          className="inline-flex items-center gap-1 font-mono text-sm font-bold text-slate-950 hover:text-teal-800 hover:underline tabular-nums"
                        >
                          <span>{item.receiptNumber}</span>
                          <ExternalLink className="h-3 w-3 text-slate-400" />
                        </button>

                        <span
                          className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-semibold ${
                            isSuccess
                              ? item.outcome === 'sent_delayed'
                                ? 'bg-indigo-50 text-indigo-800'
                                : 'bg-teal-50 text-teal-800'
                              : isError || isExpired
                                ? 'bg-rose-50 text-rose-800'
                                : 'bg-amber-50 text-amber-800'
                          }`}
                        >
                          {isSuccess ? (
                            <CheckCircle2 className="h-3 w-3 shrink-0" />
                          ) : isError || isExpired ? (
                            <XCircle className="h-3 w-3 shrink-0" />
                          ) : (
                            <AlertTriangle className="h-3 w-3 shrink-0" />
                          )}
                          <span>{eetOutcomeLabel(item.outcome)}</span>
                        </span>

                        <span
                          className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-semibold ${
                            item.environment === 'production'
                              ? 'bg-teal-50 text-teal-800'
                              : 'bg-amber-50 text-amber-800'
                          }`}
                        >
                          {item.environment === 'production' ? (
                            <ShieldCheck className="h-3 w-3 shrink-0" />
                          ) : (
                            <FlaskConical className="h-3 w-3 shrink-0" />
                          )}
                          <span>{item.environment === 'production' ? 'Ostré' : 'Playground'}</span>
                        </span>

                        <span className="font-mono text-[11px] font-medium text-slate-500 tabular-nums">
                          Pokus #{item.attemptNumber}/{item.totalAttempts} ·{' '}
                          {item.firstSubmission ? '1. zaslání' : 'Doposlání'}
                        </span>

                        <span className="text-slate-300" aria-hidden="true">
                          ·
                        </span>
                        <span className="font-medium text-slate-700">{item.registerName}</span>

                        {item.totalAmount !== null && (
                          <>
                            <span className="text-slate-300" aria-hidden="true">
                              ·
                            </span>
                            <span className="font-mono font-semibold text-slate-900 tabular-nums">
                              {formatCzk(item.totalAmount)}
                            </span>
                          </>
                        )}
                      </div>

                      {/* Timestamps */}
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500 tabular-nums">
                        <span className="inline-flex items-center gap-1 font-medium text-slate-700">
                          <Clock className="h-3 w-3 text-slate-400" />
                          Čas pokusu: {formatDateTimeCs(item.attemptedAt)}
                        </span>
                        <span>Vystaveno: {formatDateTimeCs(item.receiptCreatedAt)}</span>
                        <span>
                          Aktuální stav účtenky:{' '}
                          <strong
                            className={
                              item.receiptEetStatus === 'sent_immediate'
                                ? 'text-teal-700'
                                : item.receiptEetStatus === 'sent_delayed'
                                  ? 'text-indigo-700'
                                  : item.receiptEetStatus === 'pending_offline'
                                    ? 'text-amber-700'
                                    : item.receiptEetStatus === 'expired_offline'
                                      ? 'text-rose-700'
                                      : 'text-slate-600'
                            }
                          >
                            {eetDeliveryStatusLabel(item.receiptEetStatus)}
                          </strong>
                        </span>
                        {item.receiptEetStatus === 'sent_delayed' && item.receiptSentAt && (
                          <span className="font-medium text-indigo-800">
                            Offline {formatDateTimeCs(item.receiptGeneratedOfflineAt ?? item.receiptCreatedAt)}{' '}
                            → Doposláno {formatDateTimeCs(item.receiptSentAt)}
                          </span>
                        )}
                      </div>

                      {/* Exact Error / Response Message */}
                      <div
                        className={`rounded-lg border px-3 py-2 text-xs leading-relaxed ${
                          isSuccess
                            ? 'border-teal-200/70 bg-teal-50/40 text-slate-800'
                            : isError || isExpired
                              ? 'border-rose-200 bg-rose-50/60 text-rose-950'
                              : 'border-amber-200 bg-amber-50/60 text-amber-950'
                        }`}
                      >
                        {item.message}
                        {item.fik && (
                          <div className="mt-1 font-mono text-[11px] font-semibold text-slate-700">
                            FIK: {item.fik}
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => void onOpenReceipt(item.receiptId)}
                        className="inline-flex min-h-[36px] items-center gap-1 rounded-xl border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                      >
                        Detail účtenky
                      </button>
                      {item.receiptEetStatus === 'pending_offline' && (
                        <button
                          type="button"
                          disabled={Boolean(resendingId)}
                          onClick={() => void handleResendSingle(item)}
                          className="inline-flex min-h-[36px] items-center gap-1 rounded-xl bg-amber-700 px-3 text-xs font-semibold text-white hover:bg-amber-800 disabled:opacity-60 whitespace-nowrap"
                        >
                          <RefreshCw
                            className={`h-3.5 w-3.5 ${isResendingThis ? 'animate-spin' : ''}`}
                          />
                          <span>{isResendingThis ? 'Odesílám…' : 'Doposlat'}</span>
                        </button>
                      )}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        {hasMore && (
          <div className="border-t border-slate-100 p-4 text-center">
            <button
              type="button"
              disabled={loading}
              onClick={() =>
                void loadCommunications(items.length, true, outcome, environment, search)
              }
              className="inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
            >
              {loading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>Načíst další pokusy ({total - items.length} zbývá)</span>
            </button>
          </div>
        )}
      </section>
    </div>
  );
}
