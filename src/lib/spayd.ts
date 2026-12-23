import { stripCzechDiacritics } from './format';

const PREFIX_WEIGHTS = [10, 5, 8, 4, 2, 1];
const ACCOUNT_WEIGHTS = [6, 3, 7, 9, 10, 5, 8, 4, 2, 1];

export interface CzechBankInfo {
  swift: string;
  name: string;
}

/**
 * Official ČNB directory of Czech bank payment codes and their BIC / SWIFT codes.
 */
export const CZECH_BANK_DIRECTORY: Record<string, CzechBankInfo> = {
  '0100': { swift: 'KOMBCZPP', name: 'Komerční banka' },
  '0300': { swift: 'CEKOCZPP', name: 'ČSOB' },
  '0600': { swift: 'AGBACZPP', name: 'MONETA Money Bank' },
  '0710': { swift: 'CNBACZPP', name: 'Česká národní banka' },
  '0800': { swift: 'GIBACZPX', name: 'Česká spořitelna' },
  '2010': { swift: 'FIOBCZPP', name: 'Fio banka' },
  '2020': { swift: 'BOTKCZPP', name: 'MUFG Bank (Europe)' },
  '2060': { swift: 'CITFCZPP', name: 'Citfin, spořitelní družstvo' },
  '2070': { swift: 'MPUBCZPP', name: 'TRINITY BANK' },
  '2100': { swift: 'HYPOCZPP', name: 'ČSOB Hypoteční banka' },
  '2200': { swift: 'PENYCZPP', name: 'Peněžní dům, spořitelní družstvo' },
  '2220': { swift: 'ARTTCZPP', name: 'Artesa, spořitelní družstvo' },
  '2250': { swift: 'CTASCZ22', name: 'Banka CREDITAS' },
  '2260': { swift: 'NEZACZPP', name: 'NEY spořitelní družstvo' },
  '2600': { swift: 'CITICZPX', name: 'Citibank Europe' },
  '2700': { swift: 'BACXCZPP', name: 'UniCredit Bank' },
  '3030': { swift: 'AIRACZPP', name: 'Air Bank' },
  '3050': { swift: 'BPPFCZP1', name: 'BNP Paribas Personal Finance' },
  '3060': { swift: 'BPKOCZPP', name: 'PKO BP' },
  '3500': { swift: 'INGBCZPP', name: 'ING Bank' },
  '4000': { swift: 'EXPNCZPP', name: 'Max banka' },
  '4300': { swift: 'CMZRCZP1', name: 'Národní rozvojová banka' },
  '5500': { swift: 'RZBCCZPP', name: 'Raiffeisenbank' },
  '5800': { swift: 'JTBPCZPP', name: 'J&T BANKA' },
  '6000': { swift: 'PMBPCZPP', name: 'PPF banka' },
  '6100': { swift: 'EQBKCZPP', name: 'Raiffeisenbank (ex Equa)' },
  '6200': { swift: 'COBACZPX', name: 'COMMERZBANK' },
  '6210': { swift: 'BREXCZPP', name: 'mBank' },
  '6300': { swift: 'GEBACZPP', name: 'BNP Paribas' },
  '6363': { swift: 'PTBNCZPP', name: 'Partners Banka' },
  '6700': { swift: 'SUBACZPP', name: 'Všeobecná úverová banka' },
  '6800': { swift: 'VBOECZ2X', name: 'Sberbank CZ' },
  '7910': { swift: 'DEUTCZPX', name: 'Deutsche Bank' },
  '8030': { swift: 'GENOCZ21', name: 'Volksbank Raiffeisenbank Nordoberpfalz' },
  '8040': { swift: 'OBKLCZ2X', name: 'Oberbank' },
  '8060': { swift: 'STSPCZPP', name: 'Stavební spořitelna České spořitelny' },
  '8090': { swift: 'CZEECZPP', name: 'Česká exportní banka' },
  '8150': { swift: 'MIDLCZPP', name: 'HSBC Continental Europe' },
  '8250': { swift: 'BKCHCZPP', name: 'Bank of China (CEE)' },
};

export interface CzechBankAccountParts {
  prefix: string;
  accountNumber: string;
  bankCode: string;
  swift: string;
}

export type CzechBankAccountPartKey = keyof CzechBankAccountParts;

function mod97(digits: string): number {
  let remainder = 0;
  for (let i = 0; i < digits.length; i += 1) {
    remainder = (remainder * 10 + (digits.charCodeAt(i) - 48)) % 97;
  }
  return remainder;
}

export function checkCzechMod11(digits: string, weights: number[]): boolean {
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

export function normalizeSwiftBic(raw: string | null | undefined): string {
  if (!raw) return '';
  return raw.replace(/\s+/g, '').toUpperCase();
}

export function isValidSwiftBic(raw: string | null | undefined): boolean {
  const clean = normalizeSwiftBic(raw);
  if (!clean) return false;
  // ISO 9362 BIC/SWIFT: 4 letters bank + 2 letters country + 2 alnum location + optional 3 alnum branch
  return /^[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}([A-Z0-9]{3})?$/.test(clean);
}

export function lookupCzechBankInfo(bankCode: string | null | undefined): CzechBankInfo | null {
  const clean = (bankCode ?? '').replace(/\D/g, '').slice(0, 4);
  if (clean.length !== 4) return null;
  return CZECH_BANK_DIRECTORY[clean] ?? null;
}

export function lookupCzechBankSwift(bankCode: string | null | undefined): string | null {
  return lookupCzechBankInfo(bankCode)?.swift ?? null;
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
 * Splits a stored Czech domestic account (`19-2000145399/0800`) or Czech IBAN (`CZ6508000000192000145399`)
 * into structured form parts: prefix, accountNumber, bankCode, and SWIFT/BIC.
 */
export function parseCzechBankAccountParts(
  accountRaw?: string | null,
  swiftRaw?: string | null
): CzechBankAccountParts {
  const compact = (accountRaw ?? '').replace(/\s+/g, '').toUpperCase();
  const explicitSwift = normalizeSwiftBic(swiftRaw);

  if (!compact) {
    return { prefix: '', accountNumber: '', bankCode: '', swift: explicitSwift };
  }

  if (/^CZ\d{22}$/.test(compact)) {
    const bankCode = compact.slice(4, 8);
    const prefix = compact.slice(8, 14).replace(/^0+/, '');
    const accountNumber = compact.slice(14, 24).replace(/^0+/, '') || '0';
    return {
      prefix,
      accountNumber,
      bankCode,
      swift: explicitSwift || lookupCzechBankSwift(bankCode) || '',
    };
  }

  const domestic = /^(?:(\d{1,6})-)?(\d{1,10})\/(\d{1,4})$/.exec(compact);
  if (domestic) {
    const prefix = (domestic[1] ?? '').replace(/^0+/, '');
    const accountNumber = domestic[2];
    const bankCode = domestic[3];
    return {
      prefix,
      accountNumber,
      bankCode,
      swift: explicitSwift || lookupCzechBankSwift(bankCode) || '',
    };
  }

  return { prefix: '', accountNumber: compact, bankCode: '', swift: explicitSwift };
}

/**
 * Formats structured Czech account parts into canonical domestic form `[prefix-]accountNumber/bankCode`.
 * Returns `''` when all 3 numeric parts are empty.
 */
export function formatCzechBankAccountParts(
  parts: Pick<CzechBankAccountParts, 'prefix' | 'accountNumber' | 'bankCode'>
): string {
  const prefix = parts.prefix.replace(/\s+/g, '');
  const accountNumber = parts.accountNumber.replace(/\s+/g, '');
  const bankCode = parts.bankCode.replace(/\s+/g, '');
  if (!prefix && !accountNumber && !bankCode) return '';
  return `${prefix ? `${prefix}-` : ''}${accountNumber}/${bankCode}`;
}

/**
 * Validates the 4 structured bank account inputs (Předčíslí, Číslo účtu, Kód banky, SWIFT/BIC)
 * and returns localized Czech inline errors per individual field.
 */
export function validateCzechBankAccountParts(
  parts: CzechBankAccountParts
): Partial<Record<CzechBankAccountPartKey, string>> {
  const prefix = parts.prefix.trim();
  const accountNumber = parts.accountNumber.trim();
  const bankCode = parts.bankCode.trim();
  const swift = normalizeSwiftBic(parts.swift);

  const errors: Partial<Record<CzechBankAccountPartKey, string>> = {};
  const anyAccountField = Boolean(prefix || accountNumber || bankCode);

  if (swift && !isValidSwiftBic(swift)) {
    errors.swift = 'Zadejte platný SWIFT / BIC kód (8 nebo 11 znaků, např. GIBACZPX).';
  }

  if (!anyAccountField) {
    if (swift) {
      errors.accountNumber = 'Pokud vyplňujete SWIFT, zadejte také číslo účtu.';
      errors.bankCode = 'Zadejte 4místný kód banky.';
    }
    return errors;
  }

  if (prefix) {
    if (!/^\d{1,6}$/.test(prefix)) {
      errors.prefix = 'Předčíslí může obsahovat pouze 1 až 6 číslic.';
    } else if (!checkCzechMod11(prefix, PREFIX_WEIGHTS)) {
      errors.prefix = 'Předčíslí neodpovídá kontrolnímu součtu ČNB (modulo 11).';
    }
  }

  if (!accountNumber) {
    errors.accountNumber = 'Zadejte číslo účtu (2 až 10 číslic).';
  } else if (!/^\d{2,10}$/.test(accountNumber) || /^0+$/.test(accountNumber)) {
    errors.accountNumber = 'Číslo účtu musí obsahovat 2 až 10 číslic (nesmí být samé nuly).';
  } else if (!checkCzechMod11(accountNumber, ACCOUNT_WEIGHTS)) {
    errors.accountNumber = 'Číslo účtu neodpovídá kontrolnímu součtu ČNB (modulo 11).';
  }

  if (!bankCode) {
    errors.bankCode = 'Zadejte 4místný kód banky (např. 0800).';
  } else if (!/^\d{4}$/.test(bankCode)) {
    errors.bankCode = 'Kód banky musí mít přesně 4 číslice (např. 0100, 0800, 2010).';
  }

  return errors;
}

/**
 * Generates a Czech Banking Association SPAYD 1.0 (Short Payment Descriptor) string
 * scannable by all Czech and international mobile banking apps (QR Platba).
 * Includes `+BIC` in `ACC:` when a valid SWIFT/BIC is configured.
 */
export function buildSpaydPayload(params: {
  iban: string;
  swift?: string;
  amount: number;
  variableSymbol?: string;
  receiptNumber?: string;
  stallName: string;
}): string | null {
  const canonicalIban = toCzechIban(params.iban);
  if (!canonicalIban) return null;

  const cleanSwift = normalizeSwiftBic(params.swift);
  const accValue = isValidSwiftBic(cleanSwift) ? `${canonicalIban}+${cleanSwift}` : canonicalIban;

  const amount = Math.max(0, Math.abs(params.amount)).toFixed(2);
  const cleanMsg = stripCzechDiacritics(
    `${params.stallName}${params.receiptNumber ? ' ' + params.receiptNumber : ''}`
  )
    .replace(/\*/g, ' ')
    .slice(0, 60);

  const rawVs = (params.variableSymbol ?? '').replace(/\D/g, '').slice(0, 10);

  const parts = [
    'SPD*1.0',
    `ACC:${accValue}`,
    `AM:${amount}`,
    'CC:CZK',
    `MSG:${cleanMsg}`,
  ];

  if (rawVs.length > 0) {
    parts.push(`X-VS:${rawVs}`);
  }

  return parts.join('*');
}
