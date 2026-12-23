import { stripCzechDiacritics } from './format';

export function normalizeIban(raw: string): string {
  return raw.replace(/\s+/g, '').toUpperCase();
}

export function isValidCzechIban(raw: string): boolean {
  const iban = normalizeIban(raw);
  return /^CZ\d{22}$/.test(iban);
}

/**
 * Generates a Czech Banking Association SPAYD (Short Payment Descriptor) string
 * scannable by all Czech mobile banking apps (QR Platba).
 */
export function buildSpaydPayload(params: {
  iban: string;
  amount: number;
  receiptNumber?: string;
  stallName: string;
}): string {
  const iban = normalizeIban(params.iban);
  const amount = Math.max(0, Math.abs(params.amount)).toFixed(2);
  const cleanMsg = stripCzechDiacritics(
    `${params.stallName}${params.receiptNumber ? ' ' + params.receiptNumber : ''}`
  )
    .replace(/\*/g, ' ')
    .slice(0, 60);

  const vsDigits = (params.receiptNumber ?? '').replace(/\D/g, '').slice(-10);

  const parts = [
    'SPD*1.0',
    `ACC:${iban}`,
    `AM:${amount}`,
    'CC:CZK',
    `MSG:${cleanMsg}`,
  ];

  if (vsDigits.length > 0) {
    parts.push(`X-VS:${vsDigits}`);
  }

  return parts.join('*');
}
