import type {
  CartItem,
  CustomerProfile,
  EetRecord,
  OfflineCatalogSnapshot,
  PaymentMethod,
  ReceiptDetail,
  ReceiptListItem,
  RegisterItem,
  VatRate,
  VatSummaryRow,
} from '../types';
import { buildSpaydPayload, toCzechIban } from './spayd';

const DB_NAME = 'trhkasa_offline_v1';
const DB_VERSION = 1;
const STORE_CATALOGS = 'catalogs';
const STORE_RECEIPTS = 'offline_receipts';

const LS_CATALOG_PREFIX = 'trhkasa_offline_catalog_v1_';
const LS_RECEIPTS_PREFIX = 'trhkasa_offline_receipts_v1_';
const LS_SEQ_PREFIX = 'trhkasa_offline_seq_v1_';

export interface OfflineQueuedReceipt {
  clientOfflineId: string;
  customerId: string;
  createdAt: string;
  payload: {
    items: CartItem[];
    paymentMethod: PaymentMethod;
    cashReceived?: number;
    eetRequested: boolean;
    registerId: string | null;
    variableSymbol?: string;
    offlineReceiptNumber?: string;
  };
  receipt: ReceiptDetail;
  syncAttempts: number;
  lastSyncError?: string;
}

// ---- IndexedDB + localStorage fallback ----

function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined';
}

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openOfflineDb(): Promise<IDBDatabase | null> {
  if (!hasIndexedDb()) return Promise.resolve(null);
  if (dbPromise) return dbPromise;

  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_CATALOGS)) {
          db.createObjectStore(STORE_CATALOGS, { keyPath: 'customerId' });
        }
        if (!db.objectStoreNames.contains(STORE_RECEIPTS)) {
          const store = db.createObjectStore(STORE_RECEIPTS, { keyPath: 'clientOfflineId' });
          store.createIndex('by_customer', 'customerId', { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });

  return dbPromise;
}

function readLocalStorageJson<T>(key: string): T | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function writeLocalStorageJson(key: string, value: unknown): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // ignore quota errors if IDB succeeded
  }
}

// ---- Catalog Cache ----

export async function saveOfflineCatalog(snapshot: OfflineCatalogSnapshot): Promise<void> {
  writeLocalStorageJson(`${LS_CATALOG_PREFIX}${snapshot.customerId}`, snapshot);
  const db = await openOfflineDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_CATALOGS, 'readwrite');
      tx.objectStore(STORE_CATALOGS).put(snapshot);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function loadOfflineCatalog(
  customerId: string
): Promise<OfflineCatalogSnapshot | null> {
  const db = await openOfflineDb();
  if (db) {
    const fromDb = await new Promise<OfflineCatalogSnapshot | null>((resolve) => {
      try {
        const tx = db.transaction(STORE_CATALOGS, 'readonly');
        const req = tx.objectStore(STORE_CATALOGS).get(customerId);
        req.onsuccess = () => resolve((req.result as OfflineCatalogSnapshot | undefined) ?? null);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
    if (fromDb) return fromDb;
  }
  return readLocalStorageJson<OfflineCatalogSnapshot>(`${LS_CATALOG_PREFIX}${customerId}`);
}

// ---- Queued Offline Receipts ----

function readLocalReceiptsArray(customerId: string): OfflineQueuedReceipt[] {
  const arr = readLocalStorageJson<OfflineQueuedReceipt[]>(`${LS_RECEIPTS_PREFIX}${customerId}`);
  return Array.isArray(arr) ? arr : [];
}

function writeLocalReceiptsArray(customerId: string, list: OfflineQueuedReceipt[]): void {
  writeLocalStorageJson(`${LS_RECEIPTS_PREFIX}${customerId}`, list);
}

export async function listOfflineReceipts(customerId: string): Promise<OfflineQueuedReceipt[]> {
  const db = await openOfflineDb();
  let items: OfflineQueuedReceipt[] | null = null;

  if (db) {
    items = await new Promise<OfflineQueuedReceipt[] | null>((resolve) => {
      try {
        const tx = db.transaction(STORE_RECEIPTS, 'readonly');
        const idx = tx.objectStore(STORE_RECEIPTS).index('by_customer');
        const req = idx.getAll(customerId);
        req.onsuccess = () => resolve((req.result as OfflineQueuedReceipt[]) ?? []);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  const list = items ?? readLocalReceiptsArray(customerId);
  return [...list].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export async function enqueueOfflineReceipt(entry: OfflineQueuedReceipt): Promise<void> {
  const existing = readLocalReceiptsArray(entry.customerId).filter(
    (r) => r.clientOfflineId !== entry.clientOfflineId
  );
  existing.push(entry);
  writeLocalReceiptsArray(entry.customerId, existing);

  const db = await openOfflineDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_RECEIPTS, 'readwrite');
      tx.objectStore(STORE_RECEIPTS).put(entry);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function getOfflineReceiptById(
  customerId: string,
  receiptIdOrOfflineId: string
): Promise<OfflineQueuedReceipt | null> {
  const list = await listOfflineReceipts(customerId);
  return (
    list.find(
      (r) => r.clientOfflineId === receiptIdOrOfflineId || r.receipt.id === receiptIdOrOfflineId
    ) ?? null
  );
}

export async function markOfflineReceiptPrinted(
  customerId: string,
  receiptIdOrOfflineId: string,
  printedAt: string
): Promise<OfflineQueuedReceipt | null> {
  const found = await getOfflineReceiptById(customerId, receiptIdOrOfflineId);
  if (!found) return null;
  const updated: OfflineQueuedReceipt = {
    ...found,
    receipt: {
      ...found.receipt,
      printedAt,
    },
  };
  await enqueueOfflineReceipt(updated);
  return updated;
}

export async function updateOfflineReceiptSyncError(
  customerId: string,
  clientOfflineId: string,
  errorMessage: string
): Promise<void> {
  const found = await getOfflineReceiptById(customerId, clientOfflineId);
  if (!found) return;
  await enqueueOfflineReceipt({
    ...found,
    syncAttempts: found.syncAttempts + 1,
    lastSyncError: errorMessage,
  });
}

export async function removeOfflineReceipt(
  customerId: string,
  clientOfflineId: string
): Promise<void> {
  const next = readLocalReceiptsArray(customerId).filter(
    (r) => r.clientOfflineId !== clientOfflineId
  );
  writeLocalReceiptsArray(customerId, next);

  const db = await openOfflineDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_RECEIPTS, 'readwrite');
      tx.objectStore(STORE_RECEIPTS).delete(clientOfflineId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

// ---- Client-side Receipt Calculation & Builder (Offline POS) ----

function formatCzechYymmddClient(dateIso?: string): string {
  const date = dateIso ? new Date(dateIso) : new Date();
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/Prague',
      year: '2-digit',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(date);
    const yy = parts.find((p) => p.type === 'year')?.value ?? '26';
    const mm = parts.find((p) => p.type === 'month')?.value ?? '01';
    const dd = parts.find((p) => p.type === 'day')?.value ?? '01';
    return `${yy}${mm}${dd}`;
  } catch {
    const y = String(date.getFullYear()).slice(-2);
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}${m}${d}`;
  }
}

export function generateLocalVariableSymbol(dateIso?: string, used?: Set<string>): string {
  const prefix = formatCzechYymmddClient(dateIso);
  for (let i = 0; i < 64; i += 1) {
    const suffix = String(Math.floor(Math.random() * 10000)).padStart(4, '0');
    const candidate = `${prefix}${suffix}`;
    if (!used || !used.has(candidate)) {
      return candidate;
    }
  }
  const fallback = String(Date.now() % 10000).padStart(4, '0');
  return `${prefix}${fallback}`;
}

export function calculateVatBreakdownClient(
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

function nextLocalOfflineReceiptNumber(customerId: string, createdAtIso: string): string {
  const yymmdd = formatCzechYymmddClient(createdAtIso);
  const key = `${LS_SEQ_PREFIX}${customerId}_${yymmdd}`;
  let seq = 1;
  if (typeof window !== 'undefined') {
    try {
      const prev = Number(window.localStorage.getItem(key) || '0');
      seq = Number.isFinite(prev) && prev >= 0 ? prev + 1 : 1;
      window.localStorage.setItem(key, String(seq));
    } catch {
      seq = (Date.now() % 9000) + 1;
    }
  }
  return `OFF-${yymmdd}-${String(seq).padStart(4, '0')}`;
}

function createOfflineId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `off-${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  }
  return `off-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

// ---- Minimal synchronous SHA-256 & SHA-1 for offline EET PKP/BKP generation (works over HTTP & HTTPS) ----

const SHA256_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

function rotr32(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n));
}

function rotl32(x: number, n: number): number {
  return (x << n) | (x >>> (32 - n));
}

function sha256Bytes(input: Uint8Array): Uint8Array {
  const bitLen = input.length * 8;
  const paddedLen = Math.ceil((input.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(input);
  padded[input.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr32(w[i - 15], 7) ^ rotr32(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr32(w[i - 2], 17) ^ rotr32(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, h0, false);
  outView.setUint32(4, h1, false);
  outView.setUint32(8, h2, false);
  outView.setUint32(12, h3, false);
  outView.setUint32(16, h4, false);
  outView.setUint32(20, h5, false);
  outView.setUint32(24, h6, false);
  outView.setUint32(28, h7, false);
  return out;
}

function sha1HexUpper(input: Uint8Array): string {
  const bitLen = input.length * 8;
  const paddedLen = Math.ceil((input.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(input);
  padded[input.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x67452301;
  let h1 = 0xefcdab89;
  let h2 = 0x98badcfe;
  let h3 = 0x10325476;
  let h4 = 0xc3d2e1f0;

  const w = new Uint32Array(80);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 80; i += 1) {
      w[i] = rotl32(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;

    for (let i = 0; i < 80; i += 1) {
      let f = 0;
      let k = 0;
      if (i < 20) {
        f = (b & c) | (~b & d);
        k = 0x5a827999;
      } else if (i < 40) {
        f = b ^ c ^ d;
        k = 0x6ed9eba1;
      } else if (i < 60) {
        f = (b & c) | (b & d) | (c & d);
        k = 0x8f1bbcdc;
      } else {
        f = b ^ c ^ d;
        k = 0xca62c1d6;
      }
      const temp = (rotl32(a, 5) + f + e + k + w[i]) >>> 0;
      e = d;
      d = c;
      c = rotl32(b, 30) >>> 0;
      b = a;
      a = temp;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
  }

  return [h0, h1, h2, h3, h4].map((n) => n.toString(16).padStart(8, '0').toUpperCase()).join('');
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  if (typeof btoa === 'function') {
    return btoa(binary);
  }
  return Buffer.from(bytes).toString('base64');
}

function buildOfflineAuditCodes(params: {
  dicPopl: string;
  idProvoz: string;
  idPokl: string;
  poradCis: string;
  datTrzby: string;
  celkTrzba: string;
  seed: string;
}): { pkp: string; bkp: string } {
  const canonical = [
    params.dicPopl,
    params.idProvoz,
    params.idPokl,
    params.poradCis,
    params.datTrzby,
    params.celkTrzba,
  ].join('|');
  const encoder = new TextEncoder();
  const h1 = sha256Bytes(encoder.encode(canonical));
  const h2 = sha256Bytes(encoder.encode(`${canonical}:${params.seed}`));
  const pkpBytes = new Uint8Array(h1.length + h2.length);
  pkpBytes.set(h1, 0);
  pkpBytes.set(h2, h1.length);

  const pkp = uint8ToBase64(pkpBytes);
  const bkpHex = sha1HexUpper(pkpBytes);
  const bkp = [
    bkpHex.slice(0, 8),
    bkpHex.slice(8, 16),
    bkpHex.slice(16, 24),
    bkpHex.slice(24, 32),
    bkpHex.slice(32, 40),
  ].join('-');
  return { pkp, bkp };
}

export function buildOfflineReceiptEntry(params: {
  customer: CustomerProfile;
  registers: RegisterItem[];
  items: CartItem[];
  paymentMethod: PaymentMethod;
  cashReceived?: number;
  eetRequested: boolean;
  registerId?: string | null;
  variableSymbol?: string;
  createdAt?: string;
  clientOfflineId?: string;
}): OfflineQueuedReceipt {
  const { customer, registers, items, paymentMethod, cashReceived, eetRequested } = params;
  const createdAt = params.createdAt ?? new Date().toISOString();
  const clientOfflineId = params.clientOfflineId ?? createOfflineId();

  const register =
    registers.find((r) => r.id === (params.registerId ?? customer.activeRegisterId)) ??
    registers[0] ??
    null;

  const registerId = register?.id ?? customer.activeRegisterId ?? null;
  const registerName = register?.name ?? 'Hlavní pokladna';
  const idProvoz = register?.idProvoz ?? '11';
  const idPokl = register?.idPokl ?? 'POKL-01';

  const totalAmount =
    Math.round(items.reduce((sum, item) => sum + (item.unitPrice ?? 0) * item.quantity, 0) * 100) /
    100;
  const vatBreakdown = calculateVatBreakdownClient(items, customer.isVatPayer);
  const receiptNumber = nextLocalOfflineReceiptNumber(customer.id, createdAt);
  const variableSymbol =
    params.variableSymbol && /^\d{10}$/.test(params.variableSymbol)
      ? params.variableSymbol
      : generateLocalVariableSymbol(createdAt);

  const registerIban = toCzechIban(register?.bankAccount);
  const effectiveIban = registerIban || toCzechIban(customer.iban);
  const effectiveSwift = registerIban ? register?.bankSwift : customer.bankSwift;

  const spaydPayload =
    paymentMethod === 'qr' && totalAmount > 0 && effectiveIban
      ? (buildSpaydPayload({
          iban: effectiveIban,
          swift: effectiveSwift,
          amount: totalAmount,
          stallName: customer.stallName,
          receiptNumber,
          variableSymbol,
        }) ?? undefined)
      : undefined;

  const shouldRegisterEet = Boolean(eetRequested && customer.eetEnabled);
  const dicPopl =
    customer.dic.replace(/\s+/g, '').toUpperCase() ||
    (customer.ico.replace(/\D/g, '') ? `CZ${customer.ico.replace(/\D/g, '')}` : 'CZ00000000');

  const certSeed =
    (customer.eetEnvironment === 'playground'
      ? register?.playgroundCertificateFingerprint
      : register?.productionCertificateFingerprint) ||
    register?.certificateFingerprint ||
    customer.id;

  const offlineCodes = shouldRegisterEet
    ? buildOfflineAuditCodes({
        dicPopl,
        idProvoz,
        idPokl,
        poradCis: receiptNumber,
        datTrzby: createdAt,
        celkTrzba: totalAmount.toFixed(2),
        seed: certSeed,
      })
    : null;

  const eet: EetRecord = shouldRegisterEet
    ? {
        requested: true,
        status: 'pending_offline',
        environment: customer.eetEnvironment,
        mode: customer.eetMode,
        bkp: offlineCodes?.bkp,
        pkp: offlineCodes?.pkp,
        generatedOfflineAt: createdAt,
        attempts: 0,
        lastError:
          'Vystaveno bez připojení k internetu — účtenka je uložena lokálně a po obnovení spojení se automaticky podepíše certifikátem na serveru a doposle do EET.',
        structuredData: {
          dicPopl,
          idProvoz,
          idPokl,
          poradCis: receiptNumber,
          datTrzby: createdAt,
          celkTrzba: totalAmount.toFixed(2),
          isVatPayer: customer.isVatPayer,
          rezim: customer.eetMode === 'regular' ? 0 : 1,
          prvniZaslani: true,
        },
        transmissions: [
          {
            id: `tx-off-${clientOfflineId.slice(-8)}`,
            attemptedAt: createdAt,
            outcome: 'queued_offline',
            firstSubmission: true,
            environment: customer.eetEnvironment,
            message:
              'Vystaveno v offline režimu na zařízení (vytištěno s BKP/PKP) — čeká na obnovení internetu k přenosu na server a doposlání do EET.',
          },
        ],
      }
    : {
        requested: false,
        status: 'not_registered',
        environment: customer.eetEnvironment,
        mode: customer.eetMode,
        attempts: 0,
        transmissions: [],
      };

  const receipt: ReceiptDetail = {
    id: clientOfflineId,
    clientOfflineId,
    isOfflinePending: true,
    receiptNumber,
    variableSymbol,
    createdAt,
    saleDate: createdAt.slice(0, 10),
    saleMonth: createdAt.slice(0, 7),
    registerId,
    registerName,
    idProvoz,
    idPokl,
    items,
    totalAmount,
    isSummaryOnly: false,
    paymentMethod,
    cashReceived: paymentMethod === 'cash' ? cashReceived : undefined,
    cashChange:
      paymentMethod === 'cash' && cashReceived !== undefined
        ? Math.max(0, Math.round((cashReceived - totalAmount) * 100) / 100)
        : undefined,
    isVatPayerSnapshot: customer.isVatPayer,
    vatBreakdown,
    eet,
    isStorno: false,
    qrPayload: '',
    spaydPayload,
  };

  return {
    clientOfflineId,
    customerId: customer.id,
    createdAt,
    payload: {
      items,
      paymentMethod,
      cashReceived: paymentMethod === 'cash' ? cashReceived : undefined,
      eetRequested,
      registerId,
      variableSymbol,
      offlineReceiptNumber: receiptNumber,
    },
    receipt,
    syncAttempts: 0,
  };
}

export function offlineReceiptToListItem(entry: OfflineQueuedReceipt): ReceiptListItem {
  const r = entry.receipt;
  const itemsCount = r.items.reduce((sum, item) => sum + item.quantity, 0);
  const itemsPreview = r.items
    .slice(0, 3)
    .map((item) => (item.quantity > 1 ? `${item.quantity}× ${item.name}` : item.name))
    .join(', ');

  return {
    id: r.id,
    clientOfflineId: entry.clientOfflineId,
    isOfflinePending: true,
    receiptNumber: r.receiptNumber,
    variableSymbol: r.variableSymbol,
    createdAt: r.createdAt,
    saleDate: r.saleDate,
    registerName: r.registerName,
    totalAmount: r.totalAmount,
    isSummaryOnly: r.isSummaryOnly,
    paymentMethod: r.paymentMethod,
    eetRequested: r.eet.requested,
    eetStatus: r.eet.status,
    eetEnvironment: r.eet.environment,
    eetFik: r.eet.fik,
    eetGeneratedOfflineAt: r.eet.generatedOfflineAt,
    eetSentAt: r.eet.sentAt,
    isStorno: false,
    itemsCount,
    itemsPreview,
    printedAt: r.printedAt,
  };
}
