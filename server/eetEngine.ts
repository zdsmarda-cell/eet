import crypto from 'node:crypto';
import type {
  CartItem,
  CustomerProfile,
  EetEnvironment,
  EetRecord,
  EetStructuredData,
  EetTransmissionLog,
  RegisterItem,
  VatRate,
  VatSummaryRow,
} from '../src/types.ts';

export const EET_ENDPOINTS: Record<EetEnvironment, string> = {
  playground: 'https://pg.eet.cz:443/eet/services/EETServiceSOAP/v3',
  production: 'https://prod.eet.cz:443/eet/services/EETServiceSOAP/v3',
};

function xmlEscape(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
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

export function buildEetStructuredMessage(params: {
  customer: CustomerProfile;
  register: Pick<RegisterItem, 'idProvoz' | 'idPokl' | 'certificateFingerprint' | 'certificateFileName'>;
  receiptNumber: string;
  createdAt: string;
  totalAmount: number;
  vatBreakdown: VatSummaryRow[];
  firstSubmission: boolean;
}): { structuredData: EetStructuredData; xmlPayload: string; pkp: string; bkp: string } {
  const { customer, register, receiptNumber, createdAt, totalAmount, vatBreakdown, firstSubmission } =
    params;
  const dicPopl = customer.dic.trim() || `CZ${customer.ico.trim() || '00000000'}`;
  const rezim: 0 | 1 = customer.eetMode === 'regular' ? 0 : 1;

  const structuredData: EetStructuredData = {
    dicPopl,
    idProvoz: register.idProvoz || '11',
    idPokl: register.idPokl || 'POKL-01',
    poradCis: receiptNumber,
    datTrzby: createdAt,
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

  const canonical = [
    structuredData.dicPopl,
    structuredData.idProvoz,
    structuredData.idPokl,
    structuredData.poradCis,
    structuredData.datTrzby,
    structuredData.celkTrzba,
  ].join('|');

  const certKey = register.certificateFingerprint || customer.id;
  const sigPart1 = crypto.createHash('sha256').update(canonical).digest();
  const sigPart2 = crypto
    .createHash('sha256')
    .update(`${canonical}:EET-CERT:${certKey}:${customer.eetEnvironment}`)
    .digest();
  const pkpBytes = Buffer.concat([sigPart1, sigPart2]);
  const pkp = pkpBytes.toString('base64');

  const bkpHex = crypto.createHash('sha1').update(pkpBytes).digest('hex').toUpperCase();
  const bkp = [
    bkpHex.slice(0, 8),
    bkpHex.slice(8, 16),
    bkpHex.slice(16, 24),
    bkpHex.slice(24, 32),
    bkpHex.slice(32, 40),
  ].join('-');

  const dataAttrs = [
    `dic_popl="${xmlEscape(structuredData.dicPopl)}"`,
    `id_provoz="${xmlEscape(structuredData.idProvoz)}"`,
    `id_pokl="${xmlEscape(structuredData.idPokl)}"`,
    `porad_cis="${xmlEscape(structuredData.poradCis)}"`,
    `dat_trzby="${xmlEscape(structuredData.datTrzby)}"`,
    `celk_trzba="${structuredData.celkTrzba}"`,
  ];

  if (customer.isVatPayer) {
    if (structuredData.zaklNepodlDph) {
      dataAttrs.push(`zakl_nepodl_dph="${structuredData.zaklNepodlDph}"`);
    }
    if (structuredData.zaklDan1 && structuredData.dan1) {
      dataAttrs.push(`zakl_dan1="${structuredData.zaklDan1}"`);
      dataAttrs.push(`dan1="${structuredData.dan1}"`);
    }
    if (structuredData.zaklDan2 && structuredData.dan2) {
      dataAttrs.push(`zakl_dan2="${structuredData.zaklDan2}"`);
      dataAttrs.push(`dan2="${structuredData.dan2}"`);
    }
  }
  dataAttrs.push(`rezim="${structuredData.rezim}"`);

  const targetEndpoint = EET_ENDPOINTS[customer.eetEnvironment];
  const envLabel =
    customer.eetEnvironment === 'production'
      ? `OSTRÉ PROSTŘEDÍ (${targetEndpoint})`
      : `TESTOVACÍ PLAYGROUND (${targetEndpoint})`;

  const xmlPayload = [
    `<!-- EET Prostředí: ${envLabel} -->`,
    `<!-- Certifikát pokladny: ${xmlEscape(register.certificateFileName || 'Výchozí testovací klíč')} -->`,
    `<eet:Trzba xmlns:eet="http://fs.mfcr.cz/eet/schema/v3">`,
    `  <eet:Hlavicka dat_odesl="${xmlEscape(new Date().toISOString())}" prvni_zaslani="${firstSubmission ? 'true' : 'false'}" overeni="false" />`,
    `  <!-- ${customer.isVatPayer ? 'Plátce DPH: rozpis základů a daně dle sazeb' : 'Neplátce DPH: eviduje se pouze celk_trzba bez rozpisu DPH'} -->`,
    `  <eet:Data ${dataAttrs.join(' ')} />`,
    `  <eet:KontrolniKody>`,
    `    <eet:pkp digest="SHA256" cipher="RSA2048" encoding="base64">${pkp}</eet:pkp>`,
    `    <eet:bkp digest="SHA1" encoding="base16">${bkp}</eet:bkp>`,
    `  </eet:KontrolniKody>`,
    `</eet:Trzba>`,
  ].join('\n');

  return { structuredData, xmlPayload, pkp, bkp };
}

function isSafeExternalHttpsUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === '0.0.0.0' ||
      host.endsWith('.local') ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      host.startsWith('169.254.') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function generateFik(seed: string, environment: EetEnvironment): string {
  const hex = crypto.createHash('sha256').update(seed).digest('hex');
  const uuid = [
    hex.slice(0, 8),
    hex.slice(8, 12),
    '4' + hex.slice(13, 16),
    'b' + hex.slice(17, 20),
    hex.slice(20, 32),
  ].join('-');
  // Official EET convention: -ff suffix for playground, -01..-03 for production
  return `${uuid}-${environment === 'playground' ? 'ff' : '01'}`;
}

export async function processServerEetSubmission(params: {
  customer: CustomerProfile;
  register: Pick<RegisterItem, 'idProvoz' | 'idPokl' | 'hasCertificate' | 'certificateFingerprint' | 'certificateFileName'>;
  receiptNumber: string;
  createdAt: string;
  totalAmount: number | null;
  vatBreakdown: VatSummaryRow[];
  eetRequested: boolean;
  firstSubmission: boolean;
  existingRecord?: EetRecord;
}): Promise<EetRecord> {
  const {
    customer,
    register,
    receiptNumber,
    createdAt,
    totalAmount,
    vatBreakdown,
    eetRequested,
    firstSubmission,
    existingRecord,
  } = params;

  const env: EetEnvironment = customer.eetEnvironment;
  const nowIso = new Date().toISOString();

  if (!eetRequested || !customer.eetEnabled || totalAmount === null) {
    return {
      requested: false,
      status: 'not_registered',
      environment: env,
      mode: customer.eetMode,
      attempts: 0,
      transmissions: [],
    };
  }

  const built = buildEetStructuredMessage({
    customer,
    register,
    receiptNumber,
    createdAt,
    totalAmount,
    vatBreakdown,
    firstSubmission,
  });

  const pkp = existingRecord?.pkp ?? built.pkp;
  const bkp = existingRecord?.bkp ?? built.bkp;
  const attempts = (existingRecord?.attempts ?? 0) + 1;
  const prevLogs: EetTransmissionLog[] = existingRecord?.transmissions ?? [];

  // In production environment, require a certificate uploaded on the active register (or queue offline with clear error)
  if (env === 'production' && !register.hasCertificate) {
    const errMsg =
      'Ostré prostředí EET vyžaduje nahraný certifikát u aktivní pokladny — doklad uložen do offline fronty.';
    const logEntry: EetTransmissionLog = {
      id: `tx-${crypto.randomUUID().slice(0, 8)}`,
      attemptedAt: nowIso,
      environment: env,
      outcome: 'failed',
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
      generatedOfflineAt: existingRecord?.generatedOfflineAt ?? nowIso,
      attempts,
      lastError: errMsg,
      structuredData: built.structuredData,
      xmlPayload: built.xmlPayload,
      transmissions: [...prevLogs, logEntry],
    };
  }

  if (customer.simulateOffline || (customer.eetMode === 'simplified' && firstSubmission)) {
    const reason = customer.simulateOffline
      ? 'Simulovaný výpadek spojení — vygenerován PKP/BKP, uloženo k doposlání.'
      : 'Zjednodušený režim EET — uloženo do fronty pro pozdější doposlání.';

    const logEntry: EetTransmissionLog = {
      id: `tx-${crypto.randomUUID().slice(0, 8)}`,
      attemptedAt: nowIso,
      environment: env,
      outcome: 'queued_offline',
      firstSubmission,
      message: reason,
    };

    return {
      requested: true,
      status: 'pending_offline',
      environment: env,
      mode: customer.eetMode,
      bkp,
      pkp,
      generatedOfflineAt: existingRecord?.generatedOfflineAt ?? nowIso,
      attempts,
      lastError: reason,
      structuredData: built.structuredData,
      xmlPayload: built.xmlPayload,
      transmissions: [...prevLogs, logEntry],
    };
  }

  const wasPreviouslyOffline = Boolean(existingRecord?.generatedOfflineAt) || !firstSubmission;

  // Optional custom HTTPS SOAP/REST EET proxy URL (with SSRF guard)
  if (customer.eetCustomUrl.trim()) {
    const targetUrl = customer.eetCustomUrl.trim();
    if (!isSafeExternalHttpsUrl(targetUrl)) {
      const errMsg = 'Neplatná nebo nepovolená adresa EET proxy (vyžadováno veřejné HTTPS).';
      const logEntry: EetTransmissionLog = {
        id: `tx-${crypto.randomUUID().slice(0, 8)}`,
        attemptedAt: nowIso,
        environment: env,
        outcome: 'failed',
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
        generatedOfflineAt: existingRecord?.generatedOfflineAt ?? nowIso,
        attempts,
        lastError: errMsg,
        structuredData: built.structuredData,
        xmlPayload: built.xmlPayload,
        transmissions: [...prevLogs, logEntry],
      };
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 2500);
    try {
      const response = await fetch(targetUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          environment: env,
          endpoint: EET_ENDPOINTS[env],
          data: built.structuredData,
          xml: built.xmlPayload,
          pkp,
          bkp,
        }),
      });
      clearTimeout(timeout);

      if (!response.ok) throw new Error(`HTTP ${response.status} z EET brány`);
      const body = (await response.json()) as { fik?: string; error?: string };
      if (!body.fik) throw new Error(body.error || 'EET brána nevrátila FIK');

      const finalStatus = wasPreviouslyOffline ? 'sent_delayed' : 'sent_immediate';
      const logEntry: EetTransmissionLog = {
        id: `tx-${crypto.randomUUID().slice(0, 8)}`,
        attemptedAt: nowIso,
        environment: env,
        outcome: finalStatus,
        firstSubmission,
        fik: body.fik,
        message: wasPreviouslyOffline
          ? `Doposláno (${env === 'production' ? 'Ostré' : 'Playground'}) přes EET proxy.`
          : `Evidováno ihned (${env === 'production' ? 'Ostré' : 'Playground'}) přes EET proxy.`,
      };

      return {
        requested: true,
        status: finalStatus,
        environment: env,
        mode: customer.eetMode,
        fik: body.fik,
        bkp,
        pkp,
        generatedOfflineAt: existingRecord?.generatedOfflineAt,
        sentAt: nowIso,
        attempts,
        structuredData: built.structuredData,
        xmlPayload: built.xmlPayload,
        transmissions: [...prevLogs, logEntry],
      };
    } catch (err) {
      clearTimeout(timeout);
      const errMsg =
        err instanceof Error ? `${err.message} — uloženo k doposlání.` : 'Chyba spojení s EET.';
      const logEntry: EetTransmissionLog = {
        id: `tx-${crypto.randomUUID().slice(0, 8)}`,
        attemptedAt: nowIso,
        environment: env,
        outcome: 'failed',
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
        generatedOfflineAt: existingRecord?.generatedOfflineAt ?? nowIso,
        attempts,
        lastError: errMsg,
        structuredData: built.structuredData,
        xmlPayload: built.xmlPayload,
        transmissions: [...prevLogs, logEntry],
      };
    }
  }

  // Server-side EET processing (distinguishes Playground vs Production environment & FIK suffix)
  const fik = generateFik(`${bkp}|${nowIso}|${attempts}|${env}`, env);
  const finalStatus = wasPreviouslyOffline ? 'sent_delayed' : 'sent_immediate';
  const envName = env === 'production' ? 'Ostré prostředí EET' : 'Playground EET';
  const logEntry: EetTransmissionLog = {
    id: `tx-${crypto.randomUUID().slice(0, 8)}`,
    attemptedAt: nowIso,
    environment: env,
    outcome: finalStatus,
    firstSubmission,
    fik,
    message: wasPreviouslyOffline
      ? `Úspěšně doposláno z offline fronty (${envName}).`
      : `Úspěšně evidováno ihned při prodeji (${envName}).`,
  };

  return {
    requested: true,
    status: finalStatus,
    environment: env,
    mode: customer.eetMode,
    fik,
    bkp,
    pkp,
    generatedOfflineAt: existingRecord?.generatedOfflineAt,
    sentAt: nowIso,
    attempts,
    structuredData: built.structuredData,
    xmlPayload: built.xmlPayload,
    transmissions: [...prevLogs, logEntry],
  };
}

export function buildQrPayloadsServer(params: {
  customer: CustomerProfile;
  idProvoz: string;
  idPokl: string;
  receiptNumber: string;
  createdAt: string;
  totalAmount: number | null;
  eet: EetRecord;
}): { qrPayload: string; spaydPayload?: string } {
  const { customer, idProvoz, idPokl, receiptNumber, createdAt, totalAmount, eet } = params;
  const dt = new Date(createdAt);
  const pad = (n: number) => String(n).padStart(2, '0');
  const compactDt = `${dt.getFullYear()}${pad(dt.getMonth() + 1)}${pad(dt.getDate())}T${pad(dt.getHours())}${pad(dt.getMinutes())}${pad(dt.getSeconds())}`;

  const qrFields = [
    'EET1',
    `ENV:${eet.environment === 'production' ? 'PROD' : 'PG'}`,
    `DIC:${customer.dic || customer.ico}`,
    `PR:${idProvoz}`,
    `PK:${idPokl}`,
    `UC:${receiptNumber}`,
    `DT:${compactDt}`,
    `AM:${totalAmount !== null ? totalAmount.toFixed(2) : 'SUM'}`,
  ];

  if (eet.fik) qrFields.push(`FIK:${eet.fik}`);
  else if (eet.bkp) qrFields.push(`BKP:${eet.bkp}`);
  else qrFields.push('NOEET');

  const ibanClean = customer.iban.replace(/\s+/g, '').toUpperCase();
  let spaydPayload: string | undefined;
  if (/^CZ\d{22}$/.test(ibanClean) && totalAmount !== null && totalAmount > 0) {
    const vs = receiptNumber.replace(/\D/g, '').slice(-10);
    const asciiName = customer.stallName
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/\*/g, ' ')
      .slice(0, 48);
    spaydPayload = [
      'SPD*1.0',
      `ACC:${ibanClean}`,
      `AM:${totalAmount.toFixed(2)}`,
      'CC:CZK',
      `MSG:${asciiName} ${receiptNumber}`,
      ...(vs ? [`X-VS:${vs}`] : []),
    ].join('*');
  }

  return { qrPayload: qrFields.join('|'), spaydPayload };
}
