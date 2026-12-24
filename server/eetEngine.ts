import crypto from 'node:crypto';
import type {
  CartItem,
  CustomerProfile,
  EetEnvironment,
  EetRecord,
  EetStructuredData,
  EetTransmissionLog,
  PaymentMethod,
  RegisterItem,
  VatRate,
  VatSummaryRow,
} from '../src/types.ts';
import { isValidSwiftBic, normalizeSwiftBic, toCzechIban } from './bankAccount.ts';
import {
  buildSignedEetV4SoapEnvelope,
  formatEetDateTime,
  parseEetV4SoapResponse,
  parseRegisterCertificate,
  type ParsedRegisterCertificate,
  type StoredCertificateSecret,
} from './eetCrypto.ts';

/**
 * Official Czech Financial Administration EET 2.0 (v4.1) SOAP endpoints
 * per EETServiceSOAP.wsdl (http://fs.gov.cz/eet/schema/v4).
 */
export const EET_ENDPOINTS: Record<EetEnvironment, string> = {
  playground: 'https://pg.trzbyeet.gov.cz/eet/services/EETServiceSOAP/v4',
  production: 'https://trzbyeet.gov.cz/eet/services/EETServiceSOAP/v4',
};

export const EET_SOAP_ACTION = 'http://fs.gov.cz/eet/OdeslaniTrzby';
/** Immediate submission on payment save waits max 2 seconds before falling back to offline print. */
export const EET_IMMEDIATE_TIMEOUT_MS = 2000;
/** Background/manual retries and connection diagnostics may wait up to 8 seconds. */
export const EET_RETRY_TIMEOUT_MS = 8000;
/** Czech EET statutory deadline: offline receipts older than 48 hours (2 days) must never be resent. */
export const EET_OFFLINE_MAX_AGE_MS = 48 * 60 * 60 * 1000;

export function isReceiptEetExpired(createdAt: string, nowMs = Date.now()): boolean {
  const createdMs = Date.parse(createdAt);
  if (!Number.isFinite(createdMs)) return false;
  return nowMs - createdMs > EET_OFFLINE_MAX_AGE_MS;
}

export function markReceiptEetExpired(
  existingRecord: EetRecord,
  nowIso = new Date().toISOString()
): EetRecord {
  const reason =
    'Překročena zákonná 48hodinová lhůta (2 dny) pro doposlání do EET — účtenka byla vyřazena z fronty a již se neodesílá.';
  const logEntry: EetTransmissionLog = {
    id: `tx-${crypto.randomUUID().slice(0, 8)}`,
    attemptedAt: nowIso,
    environment: existingRecord.environment,
    outcome: 'expired',
    firstSubmission: false,
    message: reason,
  };
  return {
    ...existingRecord,
    status: 'expired_offline',
    lastError: reason,
    transmissions: [...(existingRecord.transmissions ?? []), logEntry],
  };
}

export interface EetConnectionTestResult {
  ok: boolean;
  endpoint: string;
  environment: EetEnvironment;
  httpStatus?: number;
  eetCode?: number;
  message: string;
  certificateSubject?: string;
  certificateIssuer?: string;
  certificateValidTo?: string;
  warnings: string[];
}

export function calculateVatBreakdownServer(
  items: CartItem[],
  isVatPayer: boolean
): VatSummaryRow[] {
  const pricedItems = items.filter((i) => i.unitPrice !== null);
  if (pricedItems.length === 0) return [];

  if (!isVatPayer) {
    const total = pricedItems.reduce(
      (sum, item) => sum + (item.unitPrice ?? 0) * item.quantity,
      0
    );
    const rounded = Math.round(total * 100) / 100;
    return [{ rate: 0, base: rounded, vat: 0, total: rounded }];
  }

  const totalsByRate = new Map<VatRate, number>();
  for (const item of pricedItems) {
    const lineTotal = (item.unitPrice ?? 0) * item.quantity;
    totalsByRate.set(item.vatRate, (totalsByRate.get(item.vatRate) ?? 0) + lineTotal);
  }

  const rows: VatSummaryRow[] = [];
  for (const rate of [21, 12, 0] as VatRate[]) {
    const total = totalsByRate.get(rate);
    if (total !== undefined && total !== 0) {
      const roundedTotal = Math.round(total * 100) / 100;
      const base =
        rate === 0
          ? roundedTotal
          : Math.round((roundedTotal / (1 + rate / 100)) * 100) / 100;
      const vat = Math.round((roundedTotal - base) * 100) / 100;
      rows.push({ rate, base, vat, total: roundedTotal });
    }
  }

  return rows;
}

function resolveEicPopl(customer: CustomerProfile): { value?: string; error?: string } {
  const rawDic = customer.dic.replace(/\s+/g, '').toUpperCase();
  if (/^CZ\d{8,10}$/.test(rawDic)) {
    return { value: rawDic };
  }
  const icoDigits = customer.ico.replace(/\D/g, '');
  if (/^\d{8,10}$/.test(icoDigits)) {
    return { value: `CZ${icoDigits}` };
  }
  return {
    error:
      'Chybí platné EIČ / DIČ poplatníka pro EET v4 (očekáván formát CZ + 8 až 10 číslic, např. CZ12345678).',
  };
}

function resolveIdJednotky(rawIdProvoz: string): { value?: string; error?: string } {
  const trimmed = rawIdProvoz.trim();
  if (/^[1-9]\d{0,8}$/.test(trimmed)) {
    return { value: trimmed };
  }
  const digits = trimmed.replace(/\D/g, '').replace(/^0+/, '');
  if (/^[1-9]\d{0,8}$/.test(digits)) {
    return { value: digits };
  }
  return {
    error:
      'Neplatné ID evidenční jednotky / provozovny (musí být celé kladné číslo 1 až 999999999).',
  };
}

function sanitizeEetString(value: string, maxLen: number, fallback: string): string {
  const cleaned = value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^0-9a-zA-Z.,:;/#\-_ ]/g, '')
    .trim()
    .slice(0, maxLen);
  return cleaned || fallback;
}

function isSafeExternalHttpsUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === '0.0.0.0' ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      host.startsWith('10.') ||
      host.startsWith('127.') ||
      host.startsWith('192.168.') ||
      host.startsWith('169.254.') ||
      host.startsWith('fc') ||
      host.startsWith('fd') ||
      host.startsWith('fe80') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function formatEetErrorExplanation(code: number | undefined, rawText: string): string {
  const cleanText = rawText.trim();
  const prefix = code !== undefined ? `Finanční správa vrátila chybu EET ${code}` : 'Chyba EET';
  switch (code) {
    case -1:
      return `${prefix}: Dočasná technická chyba na straně Finanční správy (${cleanText}) — zkuste doposlat později.`;
    case 2:
      return `${prefix}: Neplatné kódování XML (${cleanText}).`;
    case 3:
      return `${prefix}: XML zpráva neodpovídá schématu EET v4.1 (${cleanText}).`;
    case 4:
      return `${prefix}: Neplatný podpis SOAP zprávy nebo certifikát neodpovídá zvolenému prostředí (${cleanText}). Ověřte, že máte nahraný platný certifikát pro Playground / Ostré prostředí.`;
    case 5:
      return `${prefix}: Neplatný kontrolní nebo hlavičkový údaj (${cleanText}).`;
    case 6:
      return `${prefix}: Chybná struktura EIČ poplatníka (${cleanText}). Zkontrolujte DIČ / EIČ ve firemním profilu.`;
    case 7:
      return `${prefix}: Neplatná struktura datové zprávy (${cleanText}).`;
    case 8:
      return `${prefix}: Chybný datový typ nebo hodnota (${cleanText}).`;
    default:
      return cleanText ? `${prefix}: ${cleanText}` : `${prefix}.`;
  }
}

function buildAuditCodes(params: {
  dicPopl: string;
  idProvoz: string;
  idPokl: string;
  poradCis: string;
  datTrzby: string;
  celkTrzba: string;
  privateKeyPem?: string;
  fallbackSeed: string;
}): { pkp: string; bkp: string } {
  const canonical = [
    params.dicPopl,
    params.idProvoz,
    params.idPokl,
    params.poradCis,
    params.datTrzby,
    params.celkTrzba,
  ].join('|');

  let pkpBytes: Buffer;
  if (params.privateKeyPem) {
    const sign = crypto.createSign('RSA-SHA256');
    sign.update(canonical, 'utf8');
    pkpBytes = sign.sign(params.privateKeyPem);
  } else {
    const h1 = crypto.createHash('sha256').update(canonical).digest();
    const h2 = crypto.createHash('sha256').update(`${canonical}:${params.fallbackSeed}`).digest();
    pkpBytes = Buffer.concat([h1, h2]);
  }

  const pkp = pkpBytes.toString('base64');
  const bkpHex = crypto.createHash('sha1').update(pkpBytes).digest('hex').toUpperCase();
  const bkp = [
    bkpHex.slice(0, 8),
    bkpHex.slice(8, 16),
    bkpHex.slice(16, 24),
    bkpHex.slice(24, 32),
    bkpHex.slice(32, 40),
  ].join('-');
  return { pkp, bkp };
}

function buildStructuredData(params: {
  customer: CustomerProfile;
  eicPopl: string;
  idJednotky: string;
  idPokl: string;
  poradCis: string;
  datTrzby: string;
  totalAmount: number;
  vatBreakdown: VatSummaryRow[];
  firstSubmission: boolean;
}): EetStructuredData {
  const {
    customer,
    eicPopl,
    idJednotky,
    idPokl,
    poradCis,
    datTrzby,
    totalAmount,
    vatBreakdown,
    firstSubmission,
  } = params;

  const rezim: 0 | 1 = customer.eetMode === 'regular' ? 0 : 1;
  const structuredData: EetStructuredData = {
    dicPopl: eicPopl,
    idProvoz: idJednotky,
    idPokl,
    poradCis,
    datTrzby,
    celkTrzba: totalAmount.toFixed(2),
    isVatPayer: customer.isVatPayer,
    rezim,
    prvniZaslani: firstSubmission,
  };

  if (customer.isVatPayer) {
    const r21 = vatBreakdown.find((r) => r.rate === 21);
    const r12 = vatBreakdown.find((r) => r.rate === 12);
    const r0 = vatBreakdown.find((r) => r.rate === 0);
    if (r21) {
      structuredData.zaklDan1 = r21.base.toFixed(2);
      structuredData.dan1 = r21.vat.toFixed(2);
    }
    if (r12) {
      structuredData.zaklDan2 = r12.base.toFixed(2);
      structuredData.dan2 = r12.vat.toFixed(2);
    }
    if (r0) {
      structuredData.zaklNepodlDph = r0.total.toFixed(2);
    }
  }

  return structuredData;
}

async function postSoapToEet(
  targetUrl: string,
  soapEnvelopeXml: string,
  timeoutMs: number
): Promise<{ httpStatus: number; responseText: string }> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(targetUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'text/xml; charset=utf-8',
        SOAPAction: `"${EET_SOAP_ACTION}"`,
      },
      body: soapEnvelopeXml,
      redirect: 'error',
      signal: controller.signal,
    });
    const responseText = await response.text();
    return { httpStatus: response.status, responseText };
  } finally {
    clearTimeout(timeout);
  }
}

export async function testEetConnection(params: {
  customer: CustomerProfile;
  register: Pick<
    RegisterItem,
    | 'id'
    | 'name'
    | 'idProvoz'
    | 'idPokl'
    | 'hasCertificate'
    | 'certificateFileName'
    | 'hasProductionCertificate'
    | 'productionCertificateFileName'
    | 'hasPlaygroundCertificate'
    | 'playgroundCertificateFileName'
  >;
  certificateSecret: StoredCertificateSecret | null;
  environmentOverride?: EetEnvironment;
}): Promise<EetConnectionTestResult> {
  const { customer, register, certificateSecret, environmentOverride } = params;
  const env: EetEnvironment = environmentOverride ?? customer.eetEnvironment;
  const customUrl = customer.eetCustomUrl.trim();
  const endpoint = customUrl || EET_ENDPOINTS[env];

  if (customUrl && !isSafeExternalHttpsUrl(customUrl)) {
    return {
      ok: false,
      endpoint,
      environment: env,
      message: 'Neplatná nebo nepovolená vlastní adresa EET (vyžadováno veřejné HTTPS).',
      warnings: [],
    };
  }

  const eic = resolveEicPopl(customer);
  if (eic.error || !eic.value) {
    return {
      ok: false,
      endpoint,
      environment: env,
      message: eic.error || 'Chybí platné EIČ/DIČ poplatníka.',
      warnings: [],
    };
  }

  const idJed = resolveIdJednotky(register.idProvoz);
  if (idJed.error || !idJed.value) {
    return {
      ok: false,
      endpoint,
      environment: env,
      message: idJed.error || 'Neplatné ID provozovny / evidenční jednotky.',
      warnings: [],
    };
  }

  const hasEnvCert =
    env === 'playground' ? register.hasPlaygroundCertificate : register.hasProductionCertificate;
  if (!hasEnvCert || !certificateSecret) {
    return {
      ok: false,
      endpoint,
      environment: env,
      message:
        env === 'playground'
          ? 'Aktivní pokladna nemá nahraný testovací certifikát (Playground). Nahrajte .p12/.pfx certifikát z balíčku CAEET_Playground (eet.gov.cz) v Administraci → Pokladny a certifikáty.'
          : 'Aktivní pokladna nemá nahraný ostrý certifikát (Produkce). Nahrajte produkční .p12/.pfx certifikát z portálu MOJE daně / DIS+ v Administraci → Pokladny a certifikáty.',
      warnings: [],
    };
  }

  let parsedCert: ParsedRegisterCertificate;
  try {
    parsedCert = parseRegisterCertificate(certificateSecret.rawBase64, certificateSecret.passphrase);
  } catch (err) {
    return {
      ok: false,
      endpoint,
      environment: env,
      message:
        err instanceof Error
          ? err.message
          : 'Certifikát aktivní pokladny nelze načíst nebo má nesprávné heslo.',
      warnings: [],
    };
  }

  const nowEet = formatEetDateTime(new Date());
  const { soapEnvelopeXml } = buildSignedEetV4SoapEnvelope({
    certificate: parsedCert,
    fields: {
      uuidZpravy: crypto.randomUUID(),
      datOdesl: nowEet,
      prvniZaslani: true,
      overeni: true,
      eicPopl: eic.value,
      idJednotky: idJed.value,
      idPokl: sanitizeEetString(register.idPokl, 20, 'POKL-01'),
      poradCis: `TEST-${Date.now().toString().slice(-8)}`,
      datTrzby: nowEet,
      celkTrzba: '1.00',
    },
  });

  try {
    const { httpStatus, responseText } = await postSoapToEet(
      endpoint,
      soapEnvelopeXml,
      EET_RETRY_TIMEOUT_MS
    );
    const parsed = parseEetV4SoapResponse(responseText);
    const warnings = parsed.warnings.map((w) => `Varování ${w.code}: ${w.message}`);

    if (parsed.errorCode === 0 || parsed.ok) {
      return {
        ok: true,
        endpoint,
        environment: env,
        httpStatus,
        eetCode: parsed.errorCode ?? 0,
        message:
          parsed.errorCode === 0
            ? `Spojení s Finanční správou (${env === 'production' ? 'Ostré EET v4' : 'Playground EET v4'}) je plně funkční — ověřovací zpráva prošla bez chyb (kód 0).`
            : `Spojení s Finanční správou je plně funkční (POK: ${parsed.pok}).`,
        certificateSubject: parsedCert.subjectCn || undefined,
        certificateIssuer: parsedCert.issuerCn || undefined,
        certificateValidTo: parsedCert.validTo,
        warnings,
      };
    }

    return {
      ok: false,
      endpoint,
      environment: env,
      httpStatus,
      eetCode: parsed.errorCode,
      message: formatEetErrorExplanation(parsed.errorCode, parsed.errorMessage || ''),
      certificateSubject: parsedCert.subjectCn || undefined,
      certificateIssuer: parsedCert.issuerCn || undefined,
      certificateValidTo: parsedCert.validTo,
      warnings,
    };
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      ok: false,
      endpoint,
      environment: env,
      message: isAbort
        ? `Časový limit spojení vypršel (${EET_RETRY_TIMEOUT_MS / 1000} s) při volání ${endpoint}.`
        : `Nepodařilo se spojit se serverem Finanční správy (${endpoint}): ${err instanceof Error ? err.message : 'neznámá chyba sítě'}.`,
      certificateSubject: parsedCert.subjectCn || undefined,
      certificateIssuer: parsedCert.issuerCn || undefined,
      certificateValidTo: parsedCert.validTo,
      warnings: [],
    };
  }
}

export async function processServerEetSubmission(params: {
  customer: CustomerProfile;
  register: Pick<
    RegisterItem,
    | 'idProvoz'
    | 'idPokl'
    | 'hasCertificate'
    | 'certificateFingerprint'
    | 'certificateFileName'
    | 'hasProductionCertificate'
    | 'productionCertificateFingerprint'
    | 'productionCertificateFileName'
    | 'hasPlaygroundCertificate'
    | 'playgroundCertificateFingerprint'
    | 'playgroundCertificateFileName'
  >;
  certificateSecret: StoredCertificateSecret | null;
  receiptNumber: string;
  createdAt: string;
  totalAmount: number | null;
  vatBreakdown: VatSummaryRow[];
  eetRequested: boolean;
  firstSubmission: boolean;
  existingRecord?: EetRecord;
  environmentOverride?: EetEnvironment;
  offlineCreatedAt?: string;
}): Promise<EetRecord> {
  const {
    customer,
    register,
    certificateSecret,
    receiptNumber,
    createdAt,
    totalAmount,
    vatBreakdown,
    eetRequested,
    firstSubmission,
    existingRecord,
    environmentOverride,
    offlineCreatedAt,
  } = params;

  const env: EetEnvironment =
    environmentOverride ?? existingRecord?.environment ?? customer.eetEnvironment;
  const hasEnvCert =
    env === 'playground' ? register.hasPlaygroundCertificate : register.hasProductionCertificate;
  const envCertFingerprint =
    env === 'playground'
      ? register.playgroundCertificateFingerprint
      : register.productionCertificateFingerprint;
  const envCertFileName =
    env === 'playground'
      ? register.playgroundCertificateFileName
      : register.productionCertificateFileName;
  const nowIso = new Date().toISOString();
  const customUrl = customer.eetCustomUrl.trim();
  const targetEndpoint = customUrl || EET_ENDPOINTS[env];

  const eicCheck = resolveEicPopl(customer);
  const idJedCheck = resolveIdJednotky(register.idProvoz);
  const eicPopl = eicCheck.value || customer.dic.trim() || `CZ${customer.ico.trim() || '00000000'}`;
  const idJednotky = idJedCheck.value || '1';
  const idPokl = sanitizeEetString(register.idPokl, 20, 'POKL-01');
  const poradCis = sanitizeEetString(receiptNumber, 25, '0001');
  const datTrzby = formatEetDateTime(createdAt);
  const datOdesl = formatEetDateTime(nowIso);
  const uuidZpravy = crypto.randomUUID();

  const structuredData = buildStructuredData({
    customer,
    eicPopl,
    idJednotky,
    idPokl,
    poradCis,
    datTrzby,
    totalAmount: totalAmount ?? 0,
    vatBreakdown,
    firstSubmission,
  });

  const buildEetJsonPayload = (meta: {
    sentToEet: boolean;
    signed: boolean;
    certificateSubject?: string;
    bkp?: string;
    pkp?: string;
    note?: string;
    response?: {
      httpStatus?: number;
      ok: boolean;
      pok?: string;
      datPrij?: string;
      errorCode?: number;
      errorMessage?: string;
      warnings?: Array<{ code: number; message: string }>;
    };
  }): string =>
    JSON.stringify(
      {
        schema: 'http://fs.gov.cz/eet/schema/v4',
        soapAction: EET_SOAP_ACTION,
        endpoint: targetEndpoint,
        environment: env,
        mode: customer.eetMode,
        sentToEet: meta.sentToEet,
        signed: meta.signed,
        ...(meta.certificateSubject ? { certificateSubject: meta.certificateSubject } : {}),
        ...(meta.note ? { note: meta.note } : {}),
        Hlavicka: {
          uuid_zpravy: uuidZpravy,
          dat_odesl: datOdesl,
          prvni_zaslani: firstSubmission,
          overeni: false,
        },
        Data: {
          eic_popl: eicPopl,
          id_jednotky: idJednotky,
          id_pokl: idPokl,
          porad_cis: poradCis,
          dat_trzby: datTrzby,
          celk_trzba: totalAmount !== null ? totalAmount.toFixed(2) : null,
        },
        vatContext: {
          isVatPayer: customer.isVatPayer,
          breakdown: vatBreakdown,
          ...(structuredData.zaklDan1 !== undefined ? { zaklDan1: structuredData.zaklDan1 } : {}),
          ...(structuredData.dan1 !== undefined ? { dan1: structuredData.dan1 } : {}),
          ...(structuredData.zaklDan2 !== undefined ? { zaklDan2: structuredData.zaklDan2 } : {}),
          ...(structuredData.dan2 !== undefined ? { dan2: structuredData.dan2 } : {}),
          ...(structuredData.zaklNepodlDph !== undefined
            ? { zaklNepodlDph: structuredData.zaklNepodlDph }
            : {}),
        },
        ...(meta.bkp ? { bkp: meta.bkp } : {}),
        ...(meta.pkp ? { pkp: meta.pkp } : {}),
        ...(meta.response ? { response: meta.response } : {}),
      },
      null,
      2
    );

  const unsignedPreviewXml = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<!-- EET v4.1 (${env === 'production' ? 'OSTRÉ' : 'PLAYGROUND'}): ${targetEndpoint} -->`,
    `<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:eet="http://fs.gov.cz/eet/schema/v4">`,
    `  <soapenv:Body>`,
    `    <eet:Trzba>`,
    `      <eet:Hlavicka uuid_zpravy="${uuidZpravy}" dat_odesl="${datOdesl}" prvni_zaslani="${firstSubmission ? 'true' : 'false'}" overeni="false"/>`,
    `      <eet:Data eic_popl="${eicPopl}" id_jednotky="${idJednotky}" id_pokl="${idPokl}" porad_cis="${poradCis}" dat_trzby="${datTrzby}" celk_trzba="${totalAmount !== null ? totalAmount.toFixed(2) : '0.00'}"/>`,
    `    </eet:Trzba>`,
    `  </soapenv:Body>`,
    `</soapenv:Envelope>`,
  ].join('\n');

  if (!eetRequested || !customer.eetEnabled || totalAmount === null) {
    const reason =
      totalAmount === null
        ? 'Sumární záznam bez ceny — nebylo odesláno do EET (uložen náhled struktury).'
        : !customer.eetEnabled
          ? 'EET je vypnuto v nastavení — nebylo odesláno do EET (uložen náhled struktury).'
          : 'Doklad uložen bez EET — nebylo odesláno do Finanční správy (uložen náhled struktury).';
    return {
      requested: false,
      status: 'not_registered',
      environment: env,
      mode: customer.eetMode,
      attempts: 0,
      structuredData,
      xmlPayload: `<!-- ${reason} -->\n${unsignedPreviewXml}`,
      jsonPayload: buildEetJsonPayload({
        sentToEet: false,
        signed: false,
        note: reason,
      }),
      transmissions: [],
    };
  }

  if (!firstSubmission && existingRecord && isReceiptEetExpired(createdAt)) {
    return markReceiptEetExpired(existingRecord, nowIso);
  }

  if (offlineCreatedAt && isReceiptEetExpired(offlineCreatedAt)) {
    const expiredBase: EetRecord = {
      requested: true,
      status: 'pending_offline',
      environment: env,
      mode: customer.eetMode,
      generatedOfflineAt: offlineCreatedAt,
      attempts: 0,
      structuredData,
      xmlPayload: unsignedPreviewXml,
      jsonPayload: buildEetJsonPayload({
        sentToEet: false,
        signed: false,
        note: 'Offline účtenka byla synchronizována po uplynutí zákonné 48hodinové lhůty EET.',
      }),
      transmissions: [],
    };
    return markReceiptEetExpired(expiredBase, nowIso);
  }

  const attempts = (existingRecord?.attempts ?? 0) + 1;
  const prevLogs: EetTransmissionLog[] =
    existingRecord?.transmissions && existingRecord.transmissions.length > 0
      ? existingRecord.transmissions
      : offlineCreatedAt
        ? [
            {
              id: `tx-off-${crypto.randomUUID().slice(0, 8)}`,
              attemptedAt: offlineCreatedAt,
              environment: env,
              outcome: 'queued_offline',
              firstSubmission: true,
              message:
                'Původní účtenka vystavena v offline režimu na pokladně — čekala na přenos na server a doposlání do EET.',
            },
          ]
        : [];

  // Try parsing certificate if present so we can compute real RSA PKP/BKP and sign SOAP
  let parsedCert: ParsedRegisterCertificate | null = null;
  let certParseError: string | null = null;
  if (hasEnvCert && certificateSecret) {
    try {
      parsedCert = parseRegisterCertificate(
        certificateSecret.rawBase64,
        certificateSecret.passphrase
      );
    } catch (err) {
      certParseError =
        err instanceof Error ? err.message : 'Certifikát pokladny nelze odemknout.';
    }
  }

  const auditCodes = buildAuditCodes({
    dicPopl: structuredData.dicPopl,
    idProvoz: structuredData.idProvoz,
    idPokl: structuredData.idPokl,
    poradCis: structuredData.poradCis,
    datTrzby: structuredData.datTrzby,
    celkTrzba: structuredData.celkTrzba,
    privateKeyPem: parsedCert?.privateKeyPem,
    fallbackSeed: envCertFingerprint || customer.id,
  });

  const pkp = parsedCert?.privateKeyPem ? auditCodes.pkp : existingRecord?.pkp ?? auditCodes.pkp;
  const bkp = parsedCert?.privateKeyPem ? auditCodes.bkp : existingRecord?.bkp ?? auditCodes.bkp;

  const queueOffline = (
    outcome: 'queued_offline' | 'failed',
    errMsg: string,
    xmlPayload: string,
    jsonPayload: string,
    responseXml?: string
  ): EetRecord => {
    const logEntry: EetTransmissionLog = {
      id: `tx-${crypto.randomUUID().slice(0, 8)}`,
      attemptedAt: nowIso,
      environment: env,
      outcome,
      firstSubmission,
      message: errMsg,
    };
    return {
      requested: true,
      status: 'pending_offline',
      environment: env,
      mode: customer.eetMode,
      bkp,
      pkp,
      generatedOfflineAt: existingRecord?.generatedOfflineAt ?? offlineCreatedAt ?? nowIso,
      attempts,
      lastError: errMsg,
      structuredData,
      xmlPayload,
      jsonPayload,
      responseXml,
      transmissions: [...prevLogs, logEntry],
    };
  };

  // Validate custom URL SSRF safety if overridden
  if (customUrl && !isSafeExternalHttpsUrl(customUrl)) {
    const msg =
      'Neplatná nebo nepovolená vlastní adresa EET (vyžadováno veřejné HTTPS) — uloženo do offline fronty.';
    return queueOffline(
      'failed',
      msg,
      unsignedPreviewXml,
      buildEetJsonPayload({ sentToEet: false, signed: false, bkp, pkp, note: msg })
    );
  }

  // Offline simulation or simplified mode first pass
  if (customer.simulateOffline || (customer.eetMode === 'simplified' && firstSubmission)) {
    const reason = customer.simulateOffline
      ? 'Simulovaný výpadek spojení — uloženo do offline fronty k doposlání do Finanční správy.'
      : 'Zjednodušený režim EET — uloženo do fronty pro pozdější doposlání.';
    return queueOffline(
      'queued_offline',
      reason,
      unsignedPreviewXml,
      buildEetJsonPayload({ sentToEet: false, signed: false, bkp, pkp, note: reason })
    );
  }

  // Validate required EET v4 XSD identifiers before calling live government API
  if (eicCheck.error) {
    const msg = `${eicCheck.error} Účtenka uložena k doposlání.`;
    return queueOffline(
      'failed',
      msg,
      unsignedPreviewXml,
      buildEetJsonPayload({ sentToEet: false, signed: false, bkp, pkp, note: msg })
    );
  }
  if (idJedCheck.error) {
    const msg = `${idJedCheck.error} Účtenka uložena k doposlání.`;
    return queueOffline(
      'failed',
      msg,
      unsignedPreviewXml,
      buildEetJsonPayload({ sentToEet: false, signed: false, bkp, pkp, note: msg })
    );
  }

  // Require a valid uploaded certificate for live Finanční správa SOAP signing (both Playground and Production)
  if (!hasEnvCert || !certificateSecret) {
    const missingCertMsg =
      env === 'playground'
        ? 'Pro živé odeslání do EET Playground (pg.trzbyeet.gov.cz) nahrajte testovací pokladní certifikát (.p12 / .pfx z eet.gov.cz) v Administraci → Pokladny a certifikáty. Účtenka byla uložena do offline fronty.'
        : 'Pro odeslání do ostrého EET (trzbyeet.gov.cz) nahrajte ostrý pokladní certifikát (.p12 / .pfx z DIS+ / MOJE daně) v Administraci → Pokladny a certifikáty. Účtenka byla uložena do offline fronty.';
    return queueOffline(
      'failed',
      missingCertMsg,
      unsignedPreviewXml,
      buildEetJsonPayload({ sentToEet: false, signed: false, bkp, pkp, note: missingCertMsg })
    );
  }

  if (certParseError || !parsedCert) {
    const msg = `${certParseError || 'Nelze odemknout certifikát pokladny.'} Účtenka uložena do offline fronty.`;
    return queueOffline(
      'failed',
      msg,
      unsignedPreviewXml,
      buildEetJsonPayload({ sentToEet: false, signed: false, bkp, pkp, note: msg })
    );
  }

  // Build real WS-Security signed EET v4.1 SOAP 1.1 Envelope (contains only public cert + RSA-SHA256 signature)
  const { soapEnvelopeXml } = buildSignedEetV4SoapEnvelope({
    certificate: parsedCert,
    fields: {
      uuidZpravy,
      datOdesl,
      prvniZaslani: firstSubmission,
      overeni: false,
      eicPopl,
      idJednotky,
      idPokl,
      poradCis,
      datTrzby,
      celkTrzba: structuredData.celkTrzba,
    },
  });

  const certSubject = parsedCert.subjectCn || envCertFileName || 'Pokladní certifikát';
  const wasPreviouslyOffline =
    Boolean(existingRecord?.generatedOfflineAt) || Boolean(offlineCreatedAt) || !firstSubmission;

  const timeoutMs =
    firstSubmission && !offlineCreatedAt ? EET_IMMEDIATE_TIMEOUT_MS : EET_RETRY_TIMEOUT_MS;

  try {
    const { httpStatus, responseText } = await postSoapToEet(
      targetEndpoint,
      soapEnvelopeXml,
      timeoutMs
    );
    const parsed = parseEetV4SoapResponse(responseText);

    const jsonLog = buildEetJsonPayload({
      sentToEet: true,
      signed: true,
      certificateSubject: certSubject,
      bkp,
      pkp,
      response: {
        httpStatus,
        ok: parsed.ok,
        pok: parsed.pok,
        datPrij: parsed.datPrij,
        errorCode: parsed.errorCode,
        errorMessage: parsed.errorMessage,
        warnings: parsed.warnings,
      },
    });

    if (parsed.ok && parsed.pok) {
      const finalStatus = wasPreviouslyOffline ? 'sent_delayed' : 'sent_immediate';
      const envLabel =
        env === 'production'
          ? 'Ostré EET v4 (trzbyeet.gov.cz)'
          : 'Playground EET v4 (pg.trzbyeet.gov.cz)';
      const warnSuffix =
        parsed.warnings.length > 0
          ? ` | Varování: ${parsed.warnings.map((w) => `[${w.code}] ${w.message}`).join('; ')}`
          : '';
      const logEntry: EetTransmissionLog = {
        id: `tx-${crypto.randomUUID().slice(0, 8)}`,
        attemptedAt: nowIso,
        environment: env,
        outcome: finalStatus,
        firstSubmission,
        fik: parsed.pok,
        message: `${
          wasPreviouslyOffline
            ? `Úspěšně doposláno z offline fronty na ${envLabel}`
            : `Úspěšně zaevidováno na ${envLabel}`
        } (POK: ${parsed.pok})${warnSuffix}`,
      };

      return {
        requested: true,
        status: finalStatus,
        environment: env,
        mode: customer.eetMode,
        fik: parsed.pok,
        bkp,
        pkp,
        generatedOfflineAt: existingRecord?.generatedOfflineAt ?? offlineCreatedAt,
        sentAt: parsed.datPrij || nowIso,
        attempts,
        structuredData,
        xmlPayload: soapEnvelopeXml,
        jsonPayload: jsonLog,
        responseXml: responseText,
        transmissions: [...prevLogs, logEntry],
      };
    }

    const errExplanation =
      httpStatus >= 500
        ? `Server Finanční správy vrátil HTTP ${httpStatus} — uloženo do offline fronty k doposlání.`
        : `${formatEetErrorExplanation(parsed.errorCode, parsed.errorMessage || `HTTP ${httpStatus}`)} Účtenka uložena do offline fronty.`;

    return queueOffline('failed', errExplanation, soapEnvelopeXml, jsonLog, responseText);
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    const errMsg = isAbort
      ? firstSubmission
        ? `Odezva Finanční správy (${targetEndpoint}) překročila limit ${timeoutMs / 1000} s — účtenka vystavena v offline režimu a zařazena do fronty k doposlání.`
        : `Spojení s Finanční správou (${targetEndpoint}) vypršelo po ${timeoutMs / 1000} s — zůstává ve frontě k doposlání.`
      : `Chyba spojení s Finanční správou (${targetEndpoint}): ${err instanceof Error ? err.message : 'síťová chyba'} — uloženo do offline fronty.`;
    const jsonLog = buildEetJsonPayload({
      sentToEet: true,
      signed: true,
      certificateSubject: certSubject,
      bkp,
      pkp,
      note: errMsg,
    });
    return queueOffline('failed', errMsg, soapEnvelopeXml, jsonLog);
  }
}

export function buildQrPayloadsServer(params: {
  customer: CustomerProfile;
  paymentMethod: PaymentMethod;
  bankAccount?: string;
  bankSwift?: string;
  variableSymbol?: string;
  idProvoz: string;
  idPokl: string;
  receiptNumber: string;
  createdAt: string;
  totalAmount: number | null;
  eet: EetRecord;
}): { qrPayload: string; spaydPayload?: string } {
  const {
    customer,
    paymentMethod,
    bankAccount,
    bankSwift,
    variableSymbol,
    receiptNumber,
    totalAmount,
  } = params;

  // Verification EET QR is not required by Czech EET law; only emit SPAYD QR when paymentMethod === 'qr'.
  if (paymentMethod !== 'qr' || totalAmount === null || totalAmount <= 0) {
    return { qrPayload: '', spaydPayload: undefined };
  }

  const registerIban = toCzechIban(bankAccount);
  const ibanClean = registerIban || toCzechIban(customer.iban);
  if (!ibanClean) {
    return { qrPayload: '', spaydPayload: undefined };
  }

  const rawSwift = registerIban ? bankSwift : customer.bankSwift;
  const cleanSwift = normalizeSwiftBic(rawSwift);
  const accValue = isValidSwiftBic(cleanSwift) ? `${ibanClean}+${cleanSwift}` : ibanClean;

  const vs = (variableSymbol ?? '').replace(/\D/g, '').slice(0, 10);
  const asciiName = customer.stallName
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\*/g, ' ')
    .slice(0, 48);

  const spaydPayload = [
    'SPD*1.0',
    `ACC:${accValue}`,
    `AM:${totalAmount.toFixed(2)}`,
    'CC:CZK',
    `MSG:${asciiName} ${receiptNumber}`,
    ...(vs ? [`X-VS:${vs}`] : []),
  ].join('*');

  return { qrPayload: '', spaydPayload };
}
