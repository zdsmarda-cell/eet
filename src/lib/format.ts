import type { CustomerProfile, EetDeliveryStatus, PaymentMethod } from '../types';

export function formatCzechAddress(
  c: Pick<CustomerProfile, 'street' | 'houseNumber' | 'postalCode' | 'city'>
): string {
  const line1 = [c.street, c.houseNumber].filter(Boolean).join(' ');
  const line2 = [c.postalCode, c.city].filter(Boolean).join(' ');
  return [line1, line2].filter(Boolean).join(', ');
}

export function formatCzk(amount: number | null): string {
  if (amount === null) return 'Sumární záznam';
  const formatted = new Intl.NumberFormat('cs-CZ', {
    minimumFractionDigits: amount % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(amount);
  return `${formatted} Kč`;
}

export function formatCzkFixed(amount: number | null): string {
  if (amount === null) return 'Bez ceny (sumární)';
  const formatted = new Intl.NumberFormat('cs-CZ', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount);
  return `${formatted} Kč`;
}

export function formatDateTimeCs(iso?: string): string {
  if (!iso) return '—';
  const date = new Date(iso);
  return new Intl.DateTimeFormat('cs-CZ', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).format(date);
}

export function formatTimeOnlyCs(iso?: string): string {
  if (!iso) return '—';
  return new Intl.DateTimeFormat('cs-CZ', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).format(new Date(iso));
}

export function formatDayHeadingCs(dateStr: string): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, (m || 1) - 1, d || 1);
  return new Intl.DateTimeFormat('cs-CZ', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(dt);
}

export function formatMonthLabelCs(monthStr: string): string {
  const [y, m] = monthStr.split('-').map(Number);
  const dt = new Date(y, (m || 1) - 1, 1);
  const raw = new Intl.DateTimeFormat('cs-CZ', {
    month: 'long',
    year: 'numeric',
  }).format(dt);
  return raw.charAt(0).toUpperCase() + raw.slice(1);
}

export function paymentMethodLabel(method: PaymentMethod): string {
  switch (method) {
    case 'cash':
      return 'Hotově';
    case 'qr':
      return 'QR Platba';
    case 'card':
      return 'Karta';
  }
}

export function eetDeliveryStatusLabel(status: EetDeliveryStatus): string {
  switch (status) {
    case 'sent_immediate':
      return 'Odesláno ihned';
    case 'sent_delayed':
      return 'Offline → doposláno';
    case 'pending_offline':
      return 'Čeká ve frontě';
    case 'expired_offline':
      return 'Vypršela 48h lhůta';
    case 'not_registered':
      return 'Bez EET';
  }
}

export function eetOutcomeLabel(
  outcome: 'sent_immediate' | 'sent_delayed' | 'queued_offline' | 'failed' | 'expired'
): string {
  switch (outcome) {
    case 'sent_immediate':
      return 'Odesláno ihned';
    case 'sent_delayed':
      return 'Doposláno z fronty';
    case 'queued_offline':
      return 'Uloženo do fronty';
    case 'failed':
      return 'Chyba odeslání';
    case 'expired':
      return 'Vyřazeno (> 48 h)';
  }
}

const CZECH_ASCII_MAP: Record<string, string> = {
  á: 'a', Á: 'A',
  č: 'c', Č: 'C',
  ď: 'd', Ď: 'D',
  é: 'e', É: 'E',
  ě: 'e', Ě: 'E',
  í: 'i', Í: 'I',
  ň: 'n', Ň: 'N',
  ó: 'o', Ó: 'O',
  ř: 'r', Ř: 'R',
  š: 's', Š: 'S',
  ť: 't', Ť: 'T',
  ú: 'u', Ú: 'U',
  ů: 'u', Ů: 'U',
  ý: 'y', Ý: 'Y',
  ž: 'z', Ž: 'Z',
  '–': '-', '—': '-', '…': '...', '„': '"', '“': '"',
};

export function stripCzechDiacritics(text: string): string {
  return text.replace(/[^\x20-\x7E]/g, (ch) => CZECH_ASCII_MAP[ch] ?? '?');
}
