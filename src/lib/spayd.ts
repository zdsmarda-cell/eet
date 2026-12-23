import { stripCzechDiacritics } from './format';

const PREFIX_WEIGHTS = [10, 5, 8, 4, 2, 1];
const ACCOUNT_WEIGHTS = [6, 3, 7, 9, 10, 5, 8, 4, 2, 1];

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

export function normalizeIban(raw: string): string {
  return raw.replace(/\s+/g, '').toUpperCase();
}

export function isValidCzechIban(raw: string): boolean {
  const iban = normalizeIban(raw);
  if (!/^CZ\d{22}$/.test(iban)) return false;
  // ISO 13616 check: move "CZ" (12 35) + check digits to end and verify mod 97 === 1
  const rearranged = `${iban.slice(4)}1235${iban.slice(2, 4)}`;
  return mod97(rearranged) === 1;
}

/**
 * Parses either a Czech domestic bank account (`[prefix-]account/bankCode`, e.g. `19-2000145399/0800`
 * or `123456789/0100`) or a Czech IBAN (`CZ6508000000192000145399`) and returns the canonical
 * 24-character Czech IBAN for SPAYD QR codes. Returns `null` if empty or invalid.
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

export function isValidBankAccountOrIban(raw: string | null | undefined): boolean {
  return toCzechIban(raw) !== null;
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
 * Generates a Czech Banking Association SPAYD (Short Payment Descriptor) string
 * scannable by all Czech mobile banking apps (QR Platba).
 */
export function buildSpaydPayload(params: {
  iban: string;
  amount: number;
  variableSymbol?: string;
  receiptNumber?: string;
  stallName: string;
}): string | null {
  const canonicalIban = toCzechIban(params.iban);
  if (!canonicalIban) return null;

  const amount = Math.max(0, Math.abs(params.amount)).toFixed(2);
  const cleanMsg = stripCzechDiacritics(
    `${params.stallName}${params.receiptNumber ? ' ' + params.receiptNumber : ''}`
  )
    .replace(/\*/g, ' ')
    .slice(0, 60);

  const rawVs = (params.variableSymbol ?? '').replace(/\D/g, '').slice(0, 10);

  const parts = [
    'SPD*1.0',
    `ACC:${canonicalIban}`,
    `AM:${amount}`,
    'CC:CZK',
    `MSG:${cleanMsg}`,
  ];

  if (rawVs.length > 0) {
    parts.push(`X-VS:${rawVs}`);
  }

  return parts.join('*');
}
