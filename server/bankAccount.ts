import crypto from 'node:crypto';

const PREFIX_WEIGHTS = [10, 5, 8, 4, 2, 1];
const ACCOUNT_WEIGHTS = [6, 3, 7, 9, 10, 5, 8, 4, 2, 1];

export const CZECH_BANK_SWIFTS: Record<string, string> = {
  '0100': 'KOMBCZPP',
  '0300': 'CEKOCZPP',
  '0600': 'AGBACZPP',
  '0710': 'CNBACZPP',
  '0800': 'GIBACZPX',
  '2010': 'FIOBCZPP',
  '2020': 'BOTKCZPP',
  '2060': 'CITFCZPP',
  '2070': 'MPUBCZPP',
  '2100': 'HYPOCZPP',
  '2200': 'PENYCZPP',
  '2220': 'ARTTCZPP',
  '2250': 'CTASCZ22',
  '2260': 'NEZACZPP',
  '2600': 'CITICZPX',
  '2700': 'BACXCZPP',
  '3030': 'AIRACZPP',
  '3050': 'BPPFCZP1',
  '3060': 'BPKOCZPP',
  '3500': 'INGBCZPP',
  '4000': 'EXPNCZPP',
  '4300': 'CMZRCZP1',
  '5500': 'RZBCCZPP',
  '5800': 'JTBPCZPP',
  '6000': 'PMBPCZPP',
  '6100': 'EQBKCZPP',
  '6200': 'COBACZPX',
  '6210': 'BREXCZPP',
  '6300': 'GEBACZPP',
  '6363': 'PTBNCZPP',
  '6700': 'SUBACZPP',
  '6800': 'VBOECZ2X',
  '7910': 'DEUTCZPX',
  '8030': 'GENOCZ21',
  '8040': 'OBKLCZ2X',
  '8060': 'STSPCZPP',
  '8090': 'CZEECZPP',
  '8150': 'MIDLCZPP',
  '8250': 'BKCHCZPP',
};

function mod97(digits: string): number {
  let remainder = 0;
  for (let i = 0; i < digits.length; i += 1) {
    remainder = (remainder * 10 + (digits.charCodeAt(i) - 48)) % 97;
  }
  return remainder;
}

function checkCzechMod11(digits: string, weights: number[]): boolean {
  const padded = digits.padStart(weights.length, '0');
  let sum = 0;
  for (let i = 0; i < weights.length; i += 1) {
    sum += Number(padded[i]) * weights[i];
  }
  return sum % 11 === 0;
}

export function normalizeSwiftBic(raw: string | null | undefined): string {
  if (!raw) return '';
  return raw.replace(/\s+/g, '').toUpperCase();
}

export function isValidSwiftBic(raw: string | null | undefined): boolean {
  const clean = normalizeSwiftBic(raw);
  if (!clean) return false;
  return /^[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}([A-Z0-9]{3})?$/.test(clean);
}

export function lookupCzechBankSwift(bankCode: string | null | undefined): string | null {
  const clean = (bankCode ?? '').replace(/\D/g, '').slice(0, 4);
  if (clean.length !== 4) return null;
  return CZECH_BANK_SWIFTS[clean] ?? null;
}

export function isValidCzechIban(raw: string): boolean {
  const iban = raw.replace(/\s+/g, '').toUpperCase();
  if (!/^CZ\d{22}$/.test(iban)) return false;
  const rearranged = `${iban.slice(4)}1235${iban.slice(2, 4)}`;
  return mod97(rearranged) === 1;
}

/**
 * Converts either a Czech domestic bank account (`[prefix-]account/bankCode`, e.g. `19-2000145399/0800`)
 * or a Czech IBAN (`CZ6508000000192000145399`) to a canonical 24-character Czech IBAN.
 * Returns `null` if empty or invalid.
 */
export function toCzechIban(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const compact = raw.replace(/\s+/g, '').toUpperCase();
  if (!compact) return null;

  if (compact.startsWith('CZ')) {
    return isValidCzechIban(compact) ? compact : null;
  }

  const match = /^(?:(\d{1,6})-)?(\d{2,10})\/(\d{4})$/.exec(compact);
  if (!match) return null;

  const prefix = match[1] ?? '';
  const account = match[2];
  const bankCode = match[3];

  if (/^0+$/.test(account)) return null;
  if (prefix && !checkCzechMod11(prefix, PREFIX_WEIGHTS)) return null;
  if (!checkCzechMod11(account, ACCOUNT_WEIGHTS)) return null;

  const bban = `${bankCode}${prefix.padStart(6, '0')}${account.padStart(10, '0')}`;
  const check = 98 - mod97(`${bban}123500`);
  const checkDigits = String(check).padStart(2, '0');
  return `CZ${checkDigits}${bban}`;
}

export function normalizeBankAccountInput(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/^cz/i.test(trimmed)) {
    return trimmed.replace(/\s+/g, '').toUpperCase();
  }
  return trimmed.replace(/\s+/g, '');
}

/**
 * Formats an ISO date string (or now) into a 6-digit YYMMDD prefix in Czech local time (Europe/Prague).
 */
export function formatCzechYymmdd(dateIso?: string): string {
  const date = dateIso ? new Date(dateIso) : new Date();
  const validDate = Number.isNaN(date.getTime()) ? new Date() : date;
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Prague',
    year: '2-digit',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(validDate);
  const yy = parts.find((p) => p.type === 'year')?.value ?? '00';
  const mm = parts.find((p) => p.type === 'month')?.value ?? '01';
  const dd = parts.find((p) => p.type === 'day')?.value ?? '01';
  return `${yy}${mm}${dd}`;
}

/**
 * Picks a unique random 10-digit Variable Symbol (`YYMMDD` + 4 random non-incremental digits `0001`..`9999`).
 * Supports up to 9,999 unique symbols per day per customer.
 */
export function pickRandomUnusedVs(prefixYymmdd: string, usedSymbols: Set<string>): string {
  const maxPerDay = 9999;
  if (usedSymbols.size >= maxPerDay) {
    throw new Error('Byl vyčerpán denní limit 9 999 unikátních variabilních symbolů pro dnešní den.');
  }

  if (usedSymbols.size < 5000) {
    for (let attempt = 0; attempt < 256; attempt += 1) {
      const suffix = crypto.randomInt(1, 10000);
      const candidate = `${prefixYymmdd}${String(suffix).padStart(4, '0')}`;
      if (!usedSymbols.has(candidate)) {
        return candidate;
      }
    }
  }

  const remaining: string[] = [];
  for (let n = 1; n <= maxPerDay; n += 1) {
    const candidate = `${prefixYymmdd}${String(n).padStart(4, '0')}`;
    if (!usedSymbols.has(candidate)) {
      remaining.push(candidate);
    }
  }
  if (remaining.length === 0) {
    throw new Error('Byl vyčerpán denní limit 9 999 unikátních variabilních symbolů pro dnešní den.');
  }
  return remaining[crypto.randomInt(0, remaining.length)];
}

export function isValidVariableSymbolForDate(vs: string, dateIso?: string): boolean {
  if (!/^\d{10}$/.test(vs)) return false;
  const expectedPrefix = formatCzechYymmdd(dateIso);
  if (!vs.startsWith(expectedPrefix)) return false;
  return vs.slice(6) !== '0000';
}
