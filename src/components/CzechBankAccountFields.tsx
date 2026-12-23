import React from 'react';
import {
  formatCzechBankAccountParts,
  isValidSwiftBic,
  lookupCzechBankInfo,
  normalizeSwiftBic,
  toCzechIban,
  type CzechBankAccountPartKey,
  type CzechBankAccountParts,
} from '../lib/spayd';
import { fieldControlClass } from '../lib/validation';

interface CzechBankAccountFieldsProps {
  value: CzechBankAccountParts;
  onChange: (next: CzechBankAccountParts, changedKey: CzechBankAccountPartKey) => void;
  errors?: Partial<Record<CzechBankAccountPartKey, string>>;
  label?: string;
  helperText?: string;
  compact?: boolean;
}

export const CzechBankAccountFields: React.FC<CzechBankAccountFieldsProps> = ({
  value,
  onChange,
  errors = {},
  label = 'Bankovní účet pro QR platby',
  helperText,
  compact = false,
}) => {
  const bankInfo = lookupCzechBankInfo(value.bankCode);
  const formattedAccount = formatCzechBankAccountParts(value);
  const derivedIban = formattedAccount ? toCzechIban(formattedAccount) : null;
  const cleanSwift = normalizeSwiftBic(value.swift);
  const validSwift = isValidSwiftBic(cleanSwift);
  const accPreview = derivedIban
    ? validSwift
      ? `${derivedIban}+${cleanSwift}`
      : derivedIban
    : null;

  const inputBase = compact
    ? 'mt-1 w-full rounded-lg border px-2.5 py-2 text-sm font-mono outline-none'
    : 'mt-1 w-full rounded-xl border px-3 py-2 text-sm font-mono outline-none';

  const handlePrefixChange = (raw: string) => {
    const digits = raw.replace(/\D/g, '').slice(0, 6);
    onChange({ ...value, prefix: digits }, 'prefix');
  };

  const handleAccountNumberChange = (raw: string) => {
    const digits = raw.replace(/\D/g, '').slice(0, 10);
    onChange({ ...value, accountNumber: digits }, 'accountNumber');
  };

  const handleBankCodeChange = (raw: string) => {
    const digits = raw.replace(/\D/g, '').slice(0, 4);
    const prevKnown = lookupCzechBankInfo(value.bankCode)?.swift ?? '';
    const nextKnown = lookupCzechBankInfo(digits)?.swift ?? '';
    const currentSwift = normalizeSwiftBic(value.swift);
    // Auto-fill SWIFT from ČNB directory when empty or still matching the previous bank's auto-filled SWIFT
    const nextSwift =
      nextKnown && (!currentSwift || currentSwift === prevKnown)
        ? nextKnown
        : value.swift;
    onChange({ ...value, bankCode: digits, swift: nextSwift }, 'bankCode');
  };

  const handleSwiftChange = (raw: string) => {
    const clean = raw.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 11);
    onChange({ ...value, swift: clean }, 'swift');
  };

  return (
    <div>
      {label && (
        <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-semibold text-slate-700">{label}</span>
          {bankInfo && (
            <span className="text-[11px] font-medium text-teal-700">
              {bankInfo.name} ({bankInfo.swift})
            </span>
          )}
        </div>
      )}

      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-12">
        <div className="sm:col-span-3">
          <label className="block text-[11px] font-medium text-slate-600">
            Předčíslí <span className="font-normal text-slate-400">(vol.)</span>
          </label>
          <input
            type="text"
            inputMode="numeric"
            value={value.prefix}
            aria-invalid={Boolean(errors.prefix)}
            onChange={(e) => handlePrefixChange(e.target.value)}
            placeholder="19"
            className={fieldControlClass(Boolean(errors.prefix), inputBase)}
          />
          {errors.prefix && (
            <p className="mt-1 text-xs font-medium text-rose-600">{errors.prefix}</p>
          )}
        </div>

        <div className="sm:col-span-4">
          <label className="block text-[11px] font-medium text-slate-600">Číslo účtu</label>
          <input
            type="text"
            inputMode="numeric"
            value={value.accountNumber}
            aria-invalid={Boolean(errors.accountNumber)}
            onChange={(e) => handleAccountNumberChange(e.target.value)}
            placeholder="2000145399"
            className={fieldControlClass(Boolean(errors.accountNumber), inputBase)}
          />
          {errors.accountNumber && (
            <p className="mt-1 text-xs font-medium text-rose-600">{errors.accountNumber}</p>
          )}
        </div>

        <div className="sm:col-span-2">
          <label className="block text-[11px] font-medium text-slate-600">Kód banky</label>
          <input
            type="text"
            inputMode="numeric"
            value={value.bankCode}
            aria-invalid={Boolean(errors.bankCode)}
            onChange={(e) => handleBankCodeChange(e.target.value)}
            placeholder="0800"
            className={fieldControlClass(Boolean(errors.bankCode), inputBase)}
          />
          {errors.bankCode && (
            <p className="mt-1 text-xs font-medium text-rose-600">{errors.bankCode}</p>
          )}
        </div>

        <div className="sm:col-span-3">
          <label className="block text-[11px] font-medium text-slate-600">
            SWIFT / BIC <span className="font-normal text-slate-400">(vol.)</span>
          </label>
          <input
            type="text"
            value={value.swift}
            aria-invalid={Boolean(errors.swift)}
            onChange={(e) => handleSwiftChange(e.target.value)}
            placeholder="GIBACZPX"
            className={fieldControlClass(Boolean(errors.swift), `${inputBase} uppercase`)}
          />
          {errors.swift && (
            <p className="mt-1 text-xs font-medium text-rose-600">{errors.swift}</p>
          )}
        </div>
      </div>

      {accPreview ? (
        <p className="mt-1.5 text-[11px] text-emerald-700">
          SPAYD účet: <span className="font-mono font-semibold">ACC:{accPreview}</span>
        </p>
      ) : helperText ? (
        <p className="mt-1.5 text-[11px] text-slate-500">{helperText}</p>
      ) : null}
    </div>
  );
};
