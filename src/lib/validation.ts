import { isValidBankAccountOrIban, isValidSwiftBic } from './spayd';

export type FieldErrors<T extends string = string> = Partial<Record<T, string>>;

/**
 * Returns consistent Tailwind border/background classes for form inputs,
 * highlighting invalid fields in red.
 */
export function fieldControlClass(hasError: boolean, baseClasses: string): string {
  const stateClasses = hasError
    ? 'border-rose-500 bg-rose-50/40 text-slate-900 focus:border-rose-600 focus:ring-2 focus:ring-rose-500/15'
    : 'border-slate-300 bg-white text-slate-900 focus:border-teal-700';
  return `${baseClasses} ${stateClasses}`;
}

export function validateEmail(value: string): string | null {
  const clean = value.trim();
  if (!clean) return 'Zadejte přihlašovací e-mail.';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean) || clean.length > 180) {
    return 'Zadejte platnou e-mailovou adresu (např. jmeno@firma.cz).';
  }
  return null;
}

export function validatePassword(
  value: string,
  opts: { required?: boolean; minLength?: number } = {}
): string | null {
  const { required = true, minLength = 5 } = opts;
  if (!value) {
    return required ? 'Zadejte heslo.' : null;
  }
  if (value.length < minLength) {
    return `Heslo musí mít alespoň ${minLength} znaků.`;
  }
  return null;
}

export function validateRequired(value: string, errorMessage: string): string | null {
  return value.trim() ? null : errorMessage;
}

export function validateIco(value: string, required = true): string | null {
  const clean = value.replace(/\s+/g, '');
  if (!clean) {
    return required ? 'Zadejte IČ společnosti.' : null;
  }
  if (!/^\d{6,10}$/.test(clean)) {
    return 'IČ musí obsahovat pouze číslice (standardně 8 číslic, např. 12345678).';
  }
  return null;
}

export function validateOptionalUrl(value: string): string | null {
  const clean = value.trim();
  if (!clean) return null;
  try {
    const parsed = new URL(clean);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return 'URL musí začínat https:// nebo http://.';
    }
    return null;
  } catch {
    return 'Zadejte platnou URL adresu (např. https://eet.domena.cz/submit).';
  }
}

export function validateOptionalBankAccount(value: string): string | null {
  const clean = value.trim();
  if (!clean) return null;
  if (!isValidBankAccountOrIban(clean)) {
    return 'Zadejte platné české číslo účtu (např. 19-2000145399/0800) nebo český IBAN (24 znaků začínajících CZ).';
  }
  return null;
}

export function validateOptionalIban(value: string): string | null {
  return validateOptionalBankAccount(value);
}

export function validateOptionalSwift(value: string): string | null {
  const clean = value.trim();
  if (!clean) return null;
  if (!isValidSwiftBic(clean)) {
    return 'Zadejte platný SWIFT / BIC kód banky (8 nebo 11 znaků, např. GIBACZPX).';
  }
  return null;
}

export function validateOptionalPrice(value: string): string | null {
  const clean = value.trim();
  if (!clean) return null;
  const parsed = Number(clean.replace(',', '.'));
  if (!Number.isFinite(parsed) || parsed < 0) {
    return 'Zadejte platnou nezápornou cenu v Kč (např. 89 nebo 89,50).';
  }
  return null;
}

/**
 * Translates raw English browser/network/JSON/WebBluetooth exceptions into
 * clear Czech messages while preserving already-localized Czech backend messages.
 */
export function localizeErrorMessage(
  err: unknown,
  fallback = 'Operace se nezdařila. Zkuste to prosím znovu.'
): string {
  const raw =
    err instanceof Error ? err.message.trim() : typeof err === 'string' ? err.trim() : '';

  if (!raw) return fallback;

  const lower = raw.toLowerCase();

  if (
    lower.includes('failed to fetch') ||
    lower.includes('load failed') ||
    lower.includes('networkerror') ||
    lower.includes('network request failed') ||
    lower.includes('fetch failed') ||
    lower.includes('err_connection') ||
    lower.includes('err_name_not_resolved') ||
    lower.includes('err_cert') ||
    lower.includes('err_ssl')
  ) {
    return 'Nepodařilo se spojit se serverem. Zkontrolujte připojení a zda běží backend.';
  }

  if (
    lower.includes('aborterror') ||
    lower.includes('the operation was aborted') ||
    lower.includes('timed out') ||
    lower.includes('timeout')
  ) {
    return 'Server neodpověděl včas. Zkuste to prosím znovu.';
  }

  if (
    lower.includes('unexpected token') ||
    lower.includes('unexpected end of json') ||
    lower.includes('json.parse') ||
    lower.includes('is not valid json')
  ) {
    return 'Server vrátil neplatnou odpověď. Zkontrolujte prosím dostupnost backendu.';
  }

  if (lower.includes('user cancelled') || lower.includes('requestdevice')) {
    return 'Výběr Bluetooth zařízení byl zrušen.';
  }

  if (lower.includes('gatt') && !/[áčďéěíňóřšťúůýž]/i.test(raw)) {
    return 'Spojení s Bluetooth tiskárnou bylo přerušeno. Zkuste tiskárnu znovu připojit.';
  }

  if (lower.includes('invalid url') && !/[áčďéěíňóřšťúůýž]/i.test(raw)) {
    return 'Zadejte platnou URL adresu.';
  }

  // Catch any remaining unhandled standard English JS error strings
  if (
    /^(typeerror|syntaxerror|referenceerror|rangeerror|urierror|domexception|error):/i.test(raw) &&
    !/[áčďéěíňóřšťúůýž]/i.test(raw)
  ) {
    return fallback;
  }

  return raw;
}
