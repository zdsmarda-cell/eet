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
    (customer.ico.replace(/\D/g, '') ? `CZ${customer.ico.replace(/\D/g, '')}` : '');

  const eet: EetRecord = shouldRegisterEet
    ? {
        requested: true,
        status: 'pending_offline',
        environment: customer.eetEnvironment,
        mode: customer.eetMode,
        generatedOfflineAt: createdAt,
        attempts: 0,
        lastError:
          'Vystaveno bez připojení k internetu — účtenka je uložena lokálně a po obnovení spojení se automaticky odešle na server i do EET.',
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
              'Vystaveno v offline režimu na zařízení — čeká na obnovení internetu k přenosu na server a do EET.',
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
