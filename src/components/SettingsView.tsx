import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  KeyRound,
  LogOut,
  Printer,
  RefreshCw,
  Save,
  ShieldCheck,
  Wifi,
} from 'lucide-react';
import type {
  CustomerProfile,
  DiacriticsMode,
  EetConnectionTestResult,
  EetEnvironment,
  EetMode,
  PaperWidth,
  PrinterConnectionState,
  RegisterItem,
} from '../types';
import { apiClient } from '../lib/apiClient';
import {
  formatCzechBankAccountParts,
  parseCzechBankAccountParts,
  validateCzechBankAccountParts,
  type CzechBankAccountParts,
} from '../lib/spayd';
import { formatDateTimeCs } from '../lib/format';
import {
  fieldControlClass,
  validateIco,
  validateOptionalUrl,
  validateRequired,
  type FieldErrors,
} from '../lib/validation';
import { CzechBankAccountFields } from './CzechBankAccountFields';
import { PWAInstallButton } from './PWAInstallButton';

type SettingsField =
  | 'stallName'
  | 'ico'
  | 'prefix'
  | 'accountNumber'
  | 'bankCode'
  | 'swift'
  | 'eetCustomUrl';

interface SettingsViewProps {
  customer: CustomerProfile;
  registers: RegisterItem[];
  tokenExpiresAt: string | null;
  printerState: PrinterConnectionState;
  onSaveSettings: (
    partial: Partial<Omit<CustomerProfile, 'id' | 'email' | 'role' | 'createdAt'>>
  ) => Promise<void>;
  onRenewJwt: () => Promise<void>;
  onLogout: () => Promise<void>;
  onOpenPrinterModal: () => void;
}

export function SettingsView({
  customer,
  registers,
  tokenExpiresAt,
  printerState,
  onSaveSettings,
  onRenewJwt,
  onLogout,
  onOpenPrinterModal,
}: SettingsViewProps) {
  const [form, setForm] = useState(customer);
  const [bankParts, setBankParts] = useState<CzechBankAccountParts>(() =>
    parseCzechBankAccountParts(customer.iban, customer.bankSwift)
  );
  const [fieldErrors, setFieldErrors] = useState<FieldErrors<SettingsField>>({});
  const [saving, setSaving] = useState(false);
  const [renewing, setRenewing] = useState(false);
  const [testingEet, setTestingEet] = useState(false);
  const [eetTestResult, setEetTestResult] = useState<EetConnectionTestResult | null>(null);

  useEffect(() => {
    setForm(customer);
    setBankParts(parseCzechBankAccountParts(customer.iban, customer.bankSwift));
    setFieldErrors({});
  }, [customer]);

  const clearFieldErr = (field: SettingsField) => {
    setFieldErrors((prev) => {
      if (!prev[field]) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });
  };

  const isPrinterReady =
    printerState.status === 'connected' || printerState.status === 'virtual';

  const activeRegister =
    registers.find((r) => r.id === form.activeRegisterId) ?? registers[0] ?? null;

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const errors: FieldErrors<SettingsField> = {};
    const stallErr = validateRequired(form.stallName, 'Zadejte název společnosti nebo provozovny.');
    if (stallErr) errors.stallName = stallErr;
    const icoErr = validateIco(form.ico, false);
    if (icoErr) errors.ico = icoErr;
    const bankErrs = validateCzechBankAccountParts(bankParts);
    Object.assign(errors, bankErrs);
    const urlErr = validateOptionalUrl(form.eetCustomUrl);
    if (urlErr) errors.eetCustomUrl = urlErr;

    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      return;
    }

    setFieldErrors({});
    setSaving(true);
    try {
      const { id: _id, email: _email, role: _role, createdAt: _ca, ...patch } = form;
      await onSaveSettings({
        ...patch,
        ico: patch.ico.replace(/\s+/g, ''),
        iban: formatCzechBankAccountParts(bankParts),
        bankSwift: bankParts.swift.trim().toUpperCase(),
      });
    } finally {
      setSaving(false);
    }
  };

  const handleRenew = async () => {
    setRenewing(true);
    try {
      await onRenewJwt();
    } finally {
      setRenewing(false);
    }
  };

  return (
    <form
      onSubmit={handleSave}
      noValidate
      className="mx-auto max-w-5xl space-y-6 px-4 py-4 sm:px-6 lg:py-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-xl font-bold text-slate-950">
            Nastavení zákazníka, EET a tiskárny
          </h1>
          <p className="text-xs text-slate-500">
            Nastavení se ukládá na server pod účtem {customer.email}. Pokladny a certifikáty
            spravujete také v záložce Administrace.
          </p>
        </div>

        <button
          type="submit"
          disabled={saving}
          className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-teal-700 px-5 text-xs font-semibold text-white transition-colors hover:bg-teal-800 disabled:opacity-60 whitespace-nowrap"
        >
          <Save className="h-4 w-4" />
          <span>{saving ? 'Ukládám…' : 'Uložit změny'}</span>
        </button>
      </div>

      {/* Customer Account & Renewable 1h JWT / 24h Inactivity Session Card */}
      <section className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-5">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-teal-700" />
            <h2 className="font-display text-base font-bold text-slate-900">
              Přihlášený zákazník a relace
            </h2>
          </div>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-600">
            <span className="font-semibold text-slate-900">{customer.email}</span>
            <span aria-hidden="true">·</span>
            <span
              className={
                customer.role === 'admin' ? 'font-semibold text-teal-700' : 'text-slate-600'
              }
            >
              {customer.role === 'admin' ? 'Administrátor' : 'Uživatel'}
            </span>
            <span aria-hidden="true">·</span>
            <span>{customer.stallName}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">
              Platnost JWT (1 h) do: {formatDateTimeCs(tokenExpiresAt ?? undefined)}
            </span>
            <span aria-hidden="true">·</span>
            <span>Odhlášení po 24 h nečinnosti</span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={renewing}
            onClick={handleRenew}
            className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 text-xs font-semibold text-slate-800 hover:bg-slate-50 whitespace-nowrap"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${renewing ? 'animate-spin' : ''}`} />
            <span>{renewing ? 'Obnovuji…' : 'Obnovit JWT (+1 h)'}</span>
          </button>
          <button
            type="button"
            onClick={onLogout}
            className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-rose-200 bg-white px-3.5 text-xs font-semibold text-rose-700 hover:bg-rose-50 whitespace-nowrap"
          >
            <LogOut className="h-3.5 w-3.5" />
            <span>Přepnout zákazníka</span>
          </button>
        </div>
      </section>

      {/* Mobile PWA Install Card with Cash Register Icon Preview */}
      <PWAInstallButton variant="card" />

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* 1. EET Configuration + Environment Switch + Active Register */}
        <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-teal-700" />
            <h2 className="font-display text-base font-bold text-slate-900">
              Vlastní EET, prostředí a pokladna
            </h2>
          </div>

          <div>
            <span className="block text-xs font-semibold text-slate-700">
              Prostředí EET pro tohoto zákazníka
            </span>
            <div className="mt-1.5 grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1">
              {(
                [
                  { id: 'playground', label: 'Testovací (Playground)' },
                  { id: 'production', label: 'Ostré prostředí' },
                ] as Array<{ id: EetEnvironment; label: string }>
              ).map((env) => (
                <button
                  key={env.id}
                  type="button"
                  onClick={() => setForm({ ...form, eetEnvironment: env.id })}
                  className={`min-h-[42px] rounded-lg px-2 text-xs font-semibold transition-colors ${
                    form.eetEnvironment === env.id
                      ? env.id === 'production'
                        ? 'bg-teal-700 text-white shadow-xs'
                        : 'bg-white text-slate-950 shadow-xs'
                      : 'text-slate-600'
                  }`}
                >
                  {env.label}
                </button>
              ))}
            </div>
            <p className="mt-1.5 text-[11px] leading-relaxed text-slate-500">
              {form.eetEnvironment === 'production'
                ? 'Živé ostré API Finanční správy (trzbyeet.gov.cz / v4) — vyžaduje nahraný certifikát z DIS+.'
                : 'Živé testovací API Finanční správy (pg.trzbyeet.gov.cz / v4) — vyžaduje testovací Playground certifikát z eet.gov.cz.'}
            </p>
          </div>

          <div>
            <label htmlFor="active-register" className="block text-xs font-semibold text-slate-700">
              Výchozí pokladna pro tento telefon
            </label>
            <select
              id="active-register"
              value={form.activeRegisterId ?? ''}
              onChange={(e) =>
                setForm({ ...form, activeRegisterId: e.target.value || null })
              }
              className="mt-1.5 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm font-medium focus:border-teal-700 focus:outline-none"
            >
              {registers.length === 0 && <option value="">Žádná pokladna</option>}
              {registers.map((reg) => {
                const certSummary =
                  reg.hasPlaygroundCertificate && reg.hasProductionCertificate
                    ? ' · Test + Ostrý certifikát OK'
                    : reg.hasProductionCertificate
                      ? ' · Ostrý certifikát OK'
                      : reg.hasPlaygroundCertificate
                        ? ' · Testovací certifikát OK'
                        : ' · Bez certifikátu';
                return (
                  <option key={reg.id} value={reg.id}>
                    {reg.name} ({reg.idProvoz} / {reg.idPokl})
                    {certSummary}
                  </option>
                );
              })}
            </select>
            {activeRegister && (
              <div className="mt-1.5 space-y-1 text-[11px] text-slate-500">
                <p>
                  Účet pokladny pro QR platbu:{' '}
                  {activeRegister.bankAccount ? (
                    <span className="font-mono font-semibold text-slate-800">
                      {activeRegister.bankAccount}
                      {activeRegister.bankSwift ? ` · SWIFT: ${activeRegister.bankSwift}` : ''}
                    </span>
                  ) : (
                    'nenastaven — nastavte jej v Administrace → Pokladny & certifikáty'
                  )}
                </p>
                <p
                  className={
                    form.eetEnvironment === 'playground' ? 'font-medium text-slate-800' : ''
                  }
                >
                  Testovací certifikát (Playground)
                  {form.eetEnvironment === 'playground' ? ' [aktivní]' : ''}:{' '}
                  {activeRegister.hasPlaygroundCertificate ? (
                    <span className="font-semibold text-teal-800">
                      {activeRegister.playgroundCertificateFileName}
                    </span>
                  ) : (
                    <span className="text-amber-800">
                      nenahrán — nahrajte jej v Administrace → Pokladny & certifikáty
                    </span>
                  )}
                </p>
                <p
                  className={
                    form.eetEnvironment === 'production' ? 'font-medium text-slate-800' : ''
                  }
                >
                  Ostrý certifikát (Produkce)
                  {form.eetEnvironment === 'production' ? ' [aktivní]' : ''}:{' '}
                  {activeRegister.hasProductionCertificate ? (
                    <span className="font-semibold text-teal-800">
                      {activeRegister.productionCertificateFileName}
                    </span>
                  ) : (
                    <span className="text-amber-800">
                      nenahrán — nahrajte jej v Administrace → Pokladny & certifikáty
                    </span>
                  )}
                </p>
              </div>
            )}
          </div>

          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-700">
                Ověření spojení s Finanční správou (EET v4.1)
              </span>
              <button
                type="button"
                disabled={testingEet}
                onClick={async () => {
                  setTestingEet(true);
                  setEetTestResult(null);
                  try {
                    const res = await apiClient.testEetConnection(
                      form.activeRegisterId,
                      form.eetEnvironment
                    );
                    setEetTestResult(res);
                  } catch (err) {
                    setEetTestResult({
                      ok: false,
                      endpoint:
                        form.eetEnvironment === 'production'
                          ? 'https://trzbyeet.gov.cz/eet/services/EETServiceSOAP/v4'
                          : 'https://pg.trzbyeet.gov.cz/eet/services/EETServiceSOAP/v4',
                      environment: form.eetEnvironment,
                      message:
                        err instanceof Error ? err.message : 'Test spojení s EET se nezdařil.',
                      warnings: [],
                    });
                  } finally {
                    setTestingEet(false);
                  }
                }}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-teal-700 bg-white px-2.5 text-xs font-semibold text-teal-800 hover:bg-teal-50 disabled:opacity-60"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${testingEet ? 'animate-spin' : ''}`} />
                {testingEet ? 'Ověřuji…' : 'Otestovat spojení'}
              </button>
            </div>
            {eetTestResult && (
              <div
                role="status"
                className={`mt-2 rounded-lg border px-2.5 py-2 text-[11px] leading-relaxed ${
                  eetTestResult.ok
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                    : 'border-rose-200 bg-rose-50 text-rose-900'
                }`}
              >
                <div className="font-semibold">{eetTestResult.message}</div>
                <div className="mt-0.5 font-mono text-[10px] opacity-80">
                  {eetTestResult.endpoint}
                  {eetTestResult.httpStatus ? ` · HTTP ${eetTestResult.httpStatus}` : ''}
                </div>
              </div>
            )}
          </div>

          <div>
            <span className="block text-xs font-semibold text-slate-700">
              Status DPH (mění strukturu EET zprávy)
            </span>
            <div className="mt-1.5 grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1">
              <button
                type="button"
                onClick={() => setForm({ ...form, isVatPayer: true })}
                className={`min-h-[42px] rounded-lg px-2 text-xs font-semibold transition-colors ${
                  form.isVatPayer ? 'bg-white text-slate-950 shadow-xs' : 'text-slate-600'
                }`}
              >
                Plátce DPH
              </button>
              <button
                type="button"
                onClick={() => setForm({ ...form, isVatPayer: false })}
                className={`min-h-[42px] rounded-lg px-2 text-xs font-semibold transition-colors ${
                  !form.isVatPayer ? 'bg-white text-slate-950 shadow-xs' : 'text-slate-600'
                }`}
              >
                Neplátce DPH
              </button>
            </div>
            <p className="mt-1.5 text-[11px] leading-relaxed text-slate-500">
              {form.isVatPayer
                ? 'EET zpráva posílá celk_trzba + rozpis zakl_dan1, dan1 (21 %), zakl_dan2, dan2 (12 %) a zakl_nepodl_dph (0 %).'
                : 'EET zpráva pro neplátce posílá pouze atribut celk_trzba bez rozpisu DPH sazeb.'}
            </p>
          </div>

          <div className="space-y-2.5">
            <label className="flex min-h-[44px] cursor-pointer items-center justify-between gap-3 rounded-xl border border-slate-200 px-3.5 py-2.5">
              <div>
                <div className="text-sm font-medium text-slate-900">Povolit EET pro tento účet</div>
                <div className="text-xs text-slate-500">
                  V pokladně lze u každého prodeje přepnout EET Ano / Ne
                </div>
              </div>
              <input
                type="checkbox"
                checked={form.eetEnabled}
                onChange={(e) => setForm({ ...form, eetEnabled: e.target.checked })}
                className="h-5 w-5 accent-teal-700"
              />
            </label>

            <label className="flex min-h-[44px] cursor-pointer items-center justify-between gap-3 rounded-xl border border-slate-200 px-3.5 py-2.5">
              <div>
                <div className="text-sm font-medium text-slate-900">
                  Simulovat výpadek EET (Offline fronta)
                </div>
                <div className="text-xs text-slate-500">
                  Vygeneruje PKP/BKP bez FIK pro otestování pozdějšího doposlání s časem
                </div>
              </div>
              <input
                type="checkbox"
                checked={form.simulateOffline}
                onChange={(e) => setForm({ ...form, simulateOffline: e.target.checked })}
                className="h-5 w-5 accent-amber-700"
              />
            </label>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <span className="block text-xs font-semibold text-slate-700">Režim EET</span>
              <div className="mt-1.5 grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1">
                {(
                  [
                    { id: 'regular', label: 'Běžný' },
                    { id: 'simplified', label: 'Zjednoduš.' },
                  ] as Array<{ id: EetMode; label: string }>
                ).map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setForm({ ...form, eetMode: m.id })}
                    className={`min-h-[38px] rounded-lg px-1.5 text-xs font-semibold ${
                      form.eetMode === m.id ? 'bg-white text-slate-950 shadow-xs' : 'text-slate-600'
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label htmlFor="custom-eet-url" className="block text-xs font-semibold text-slate-700">
                Vlastní EET proxy URL (volitelné)
              </label>
              <input
                id="custom-eet-url"
                type="url"
                aria-invalid={Boolean(fieldErrors.eetCustomUrl)}
                value={form.eetCustomUrl}
                onChange={(e) => {
                  setForm({ ...form, eetCustomUrl: e.target.value });
                  clearFieldErr('eetCustomUrl');
                }}
                placeholder="https://eet.domena.cz/submit"
                className={fieldControlClass(
                  Boolean(fieldErrors.eetCustomUrl),
                  'mt-1.5 min-h-[44px] w-full rounded-xl border px-3 font-mono text-xs focus:outline-none'
                )}
              />
              {fieldErrors.eetCustomUrl && (
                <p role="alert" className="mt-1 text-xs font-medium text-rose-700">
                  {fieldErrors.eetCustomUrl}
                </p>
              )}
            </div>
          </div>
        </section>

        {/* 2. WiFi Printer & QR Settings */}
        <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Wifi className="h-4 w-4 text-teal-700" />
              <h2 className="font-display text-base font-bold text-slate-900">
                WiFi tiskárna a QR kód
              </h2>
            </div>
            <button
              type="button"
              onClick={onOpenPrinterModal}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-slate-900 px-3.5 text-xs font-semibold text-white hover:bg-slate-800 whitespace-nowrap"
            >
              <Printer className="h-3.5 w-3.5" />
              <span>{isPrinterReady ? 'Nastavit WiFi' : 'Připojit WiFi'}</span>
            </button>
          </div>

          <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-[#f4f5f7] px-4 py-3 text-sm">
            <div>
              <div className="text-xs text-slate-500">Aktivní WiFi tiskárna</div>
              <div className="mt-0.5 font-semibold text-slate-900">
                {printerState.deviceName || 'Nenastaveno'}
              </div>
            </div>
            {isPrinterReady && <CheckCircle2 className="h-5 w-5 text-teal-700" />}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <span className="block text-xs font-semibold text-slate-700">Šířka papíru</span>
              <div className="mt-1.5 grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1">
                {([58, 80] as PaperWidth[]).map((w) => (
                  <button
                    key={w}
                    type="button"
                    onClick={() => setForm({ ...form, paperWidth: w })}
                    className={`min-h-[40px] rounded-lg font-mono text-xs font-semibold tabular-nums ${
                      form.paperWidth === w ? 'bg-white text-slate-950 shadow-xs' : 'text-slate-600'
                    }`}
                  >
                    {w} mm
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label htmlFor="diacritics" className="block text-xs font-semibold text-slate-700">
                Kódování tisku
              </label>
              <select
                id="diacritics"
                value={form.diacriticsMode}
                onChange={(e) =>
                  setForm({ ...form, diacriticsMode: e.target.value as DiacriticsMode })
                }
                className="mt-1.5 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-2.5 text-xs font-medium"
              >
                <option value="ascii">Bez diakritiky</option>
                <option value="cp852">PC852 (Latin 2)</option>
                <option value="utf8">UTF-8</option>
              </select>
            </div>
          </div>

          <label className="flex min-h-[44px] cursor-pointer items-center justify-between gap-3 rounded-xl border border-slate-200 px-3.5 py-2.5">
            <span className="text-sm font-medium text-slate-900">
              Automatický tisk účtenky po prodeji
            </span>
            <input
              type="checkbox"
              checked={form.autoPrintOnSale}
              onChange={(e) => setForm({ ...form, autoPrintOnSale: e.target.checked })}
              className="h-5 w-5 accent-teal-700"
            />
          </label>

          <div className="rounded-xl border border-slate-200 bg-[#f4f5f7] px-3.5 py-2.5 text-xs text-slate-600">
            QR kód se na účtence i displeji zobrazuje výhradně jako{' '}
            <span className="font-semibold text-slate-900">platební QR (SPAYD)</span> a pouze při
            volbě platby QR kódem. Při platbě hotově se žádný QR kód nezobrazuje ani netiskne.
          </div>

          <CzechBankAccountFields
            value={bankParts}
            onChange={(next, changedKey) => {
              setBankParts(next);
              clearFieldErr(changedKey);
              if (changedKey === 'bankCode') clearFieldErr('swift');
            }}
            errors={{
              prefix: fieldErrors.prefix,
              accountNumber: fieldErrors.accountNumber,
              bankCode: fieldErrors.bankCode,
              swift: fieldErrors.swift,
            }}
            label="Výchozí bankovní účet (záloha pro QR platby)"
            helperText="Použije se jen tehdy, pokud aktivní pokladna nemá nastavený vlastní účet v Administrace → Pokladny & certifikáty. Po zadání kódu banky se SWIFT doplní automaticky."
          />
        </section>

        {/* 3. Company Identification & Structured Address */}
        <section className="space-y-3 rounded-2xl border border-slate-200 bg-white p-5 lg:col-span-2">
          <h2 className="font-display text-base font-bold text-slate-900">
            Základní údaje společnosti a strukturovaná adresa
          </h2>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="sm:col-span-2">
              <label htmlFor="s-stall" className="block text-xs font-semibold text-slate-700">
                Název společnosti / provozovny *
              </label>
              <input
                id="s-stall"
                type="text"
                aria-invalid={Boolean(fieldErrors.stallName)}
                value={form.stallName}
                onChange={(e) => {
                  setForm({ ...form, stallName: e.target.value });
                  clearFieldErr('stallName');
                }}
                className={fieldControlClass(
                  Boolean(fieldErrors.stallName),
                  'mt-1 min-h-[44px] w-full rounded-xl border px-3 text-sm focus:outline-none'
                )}
              />
              {fieldErrors.stallName && (
                <p role="alert" className="mt-1 text-xs font-medium text-rose-700">
                  {fieldErrors.stallName}
                </p>
              )}
            </div>
            <div>
              <label htmlFor="s-ico" className="block text-xs font-semibold text-slate-700">
                IČ
              </label>
              <input
                id="s-ico"
                type="text"
                aria-invalid={Boolean(fieldErrors.ico)}
                value={form.ico}
                onChange={(e) => {
                  setForm({ ...form, ico: e.target.value });
                  clearFieldErr('ico');
                }}
                className={fieldControlClass(
                  Boolean(fieldErrors.ico),
                  'mt-1 min-h-[44px] w-full rounded-xl border px-3 font-mono text-sm focus:outline-none'
                )}
              />
              {fieldErrors.ico && (
                <p role="alert" className="mt-1 text-xs font-medium text-rose-700">
                  {fieldErrors.ico}
                </p>
              )}
            </div>
            <div>
              <label htmlFor="s-dic" className="block text-xs font-semibold text-slate-700">
                DIČ (volitelné)
              </label>
              <input
                id="s-dic"
                type="text"
                value={form.dic}
                onChange={(e) => setForm({ ...form, dic: e.target.value })}
                className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 font-mono text-sm focus:border-teal-700 focus:outline-none"
              />
            </div>

            <div className="sm:col-span-2">
              <label htmlFor="s-street" className="block text-xs font-semibold text-slate-700">
                Ulice
              </label>
              <input
                id="s-street"
                type="text"
                value={form.street}
                onChange={(e) => setForm({ ...form, street: e.target.value })}
                className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm focus:border-teal-700 focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="s-pc" className="block text-xs font-semibold text-slate-700">
                Číslo popisné (pč)
              </label>
              <input
                id="s-pc"
                type="text"
                value={form.houseNumber}
                onChange={(e) => setForm({ ...form, houseNumber: e.target.value })}
                className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 font-mono text-sm focus:border-teal-700 focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="s-psc" className="block text-xs font-semibold text-slate-700">
                PSČ
              </label>
              <input
                id="s-psc"
                type="text"
                value={form.postalCode}
                onChange={(e) => setForm({ ...form, postalCode: e.target.value })}
                className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 font-mono text-sm focus:border-teal-700 focus:outline-none"
              />
            </div>

            <div className="sm:col-span-2">
              <label htmlFor="s-city" className="block text-xs font-semibold text-slate-700">
                Město
              </label>
              <input
                id="s-city"
                type="text"
                value={form.city}
                onChange={(e) => setForm({ ...form, city: e.target.value })}
                className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm focus:border-teal-700 focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="s-owner" className="block text-xs font-semibold text-slate-700">
                Kontaktní osoba / Provozovatel
              </label>
              <input
                id="s-owner"
                type="text"
                value={form.ownerName}
                onChange={(e) => setForm({ ...form, ownerName: e.target.value })}
                className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm focus:border-teal-700 focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="s-footer" className="block text-xs font-semibold text-slate-700">
                Patička účtenky
              </label>
              <input
                id="s-footer"
                type="text"
                value={form.receiptFooter}
                onChange={(e) => setForm({ ...form, receiptFooter: e.target.value })}
                className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm focus:border-teal-700 focus:outline-none"
              />
            </div>
          </div>
        </section>
      </div>
    </form>
  );
}
