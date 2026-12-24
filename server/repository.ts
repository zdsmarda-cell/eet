import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AdminUserItem,
  CartItem,
  CategorySummary,
  CustomerProfile,
  DaySummary,
  EetCommunicationItem,
  EetCommunicationOutcomeFilter,
  EetCommunicationsResponse,
  EetEnvironment,
  EetEnvironmentFilter,
  OfflineReceiptSnapshot,
  OfflineReceiptSnapshotSummary,
  ProductItem,
  ReceiptDetail,
  ReceiptFilters,
  ReceiptListItem,
  RegisterItem,
  RevenueCalendarDay,
  RevenueCalendarMonth,
  RevenueCalendarResponse,
  UserRole,
  VatRate,
} from '../src/types.ts';
import { hashPassword, sha256Hex } from './auth.ts';
import {
  formatCzechYymmdd,
  normalizeBankAccountInput,
  normalizeSwiftBic,
  pickRandomUnusedVs,
} from './bankAccount.ts';
import {
  decryptCertificatePayload,
  encryptCertificatePayload,
  type StoredCertificateSecret,
} from './eetCrypto.ts';

interface StoredCustomer extends CustomerProfile {
  passwordHash: string;
  receiptSeqYear: number;
  receiptSeqNum: number;
}

interface StoredRegister {
  id: string;
  customerId: string;
  name: string;
  idProvoz: string;
  idPokl: string;
  bankAccount: string;
  bankSwift: string;
  certificateFileName: string | null;
  certificateFingerprint: string | null;
  certificateEncryptedBlob: string | null;
  certificateUploadedAt: string | null;
  playgroundCertificateFileName?: string | null;
  playgroundCertificateFingerprint?: string | null;
  playgroundCertificateEncryptedBlob?: string | null;
  playgroundCertificateUploadedAt?: string | null;
  active: boolean;
  createdAt: string;
}

interface StoredCategory {
  id: string;
  customerId: string;
  name: string;
  sortOrder: number;
  active: boolean;
}

interface StoredProduct extends ProductItem {
  customerId: string;
}

interface StoredReceipt extends ReceiptDetail {
  customerId: string;
}

interface StoredRefreshToken {
  tokenId: string;
  customerId: string;
  tokenHash: string;
  expiresAt: string;
  revokedAt?: string;
}

interface DatabaseState {
  schemaVersion: number;
  customers: StoredCustomer[];
  registers: StoredRegister[];
  categories: StoredCategory[];
  products: StoredProduct[];
  receipts: StoredReceipt[];
  refreshTokens: StoredRefreshToken[];
}

const SCHEMA_VERSION = 4;
const DATA_DIR = path.resolve(process.cwd(), 'server', 'data');
const STORE_PATH = path.join(DATA_DIR, 'store.json');

// Certificate AES-256-GCM encryption/decryption is handled by ./eetCrypto.ts

function toDateStr(iso: string): string {
  return iso.slice(0, 10);
}

function toMonthStr(iso: string): string {
  return iso.slice(0, 7);
}

function stripSensitiveCustomer(c: StoredCustomer): CustomerProfile {
  const { passwordHash: _ph, receiptSeqYear: _ry, receiptSeqNum: _rn, ...profile } = c;
  return {
    ...profile,
    bankSwift: typeof profile.bankSwift === 'string' ? profile.bankSwift : '',
    wifiPrinterMode:
      profile.wifiPrinterMode === 'tcp' ||
      profile.wifiPrinterMode === 'virtual' ||
      profile.wifiPrinterMode === 'epson_epos'
        ? profile.wifiPrinterMode
        : 'browser',
    wifiPrinterHost: typeof profile.wifiPrinterHost === 'string' ? profile.wifiPrinterHost : '',
    wifiPrinterPort:
      typeof profile.wifiPrinterPort === 'number' &&
      profile.wifiPrinterPort >= 1 &&
      profile.wifiPrinterPort <= 65535
        ? profile.wifiPrinterPort
        : 9100,
    lastLoginAt: profile.lastLoginAt ?? null,
  };
}

function toPublicRegister(r: StoredRegister): RegisterItem {
  const hasProd = Boolean(r.certificateEncryptedBlob);
  const hasPlayground = Boolean(r.playgroundCertificateEncryptedBlob);
  return {
    id: r.id,
    name: r.name,
    idProvoz: r.idProvoz,
    idPokl: r.idPokl,
    bankAccount: r.bankAccount ?? '',
    bankSwift: r.bankSwift ?? '',
    hasCertificate: hasProd || hasPlayground,
    certificateFileName: r.certificateFileName ?? null,
    certificateFingerprint: r.certificateFingerprint ?? null,
    certificateUploadedAt: r.certificateUploadedAt ?? null,
    hasProductionCertificate: hasProd,
    productionCertificateFileName: r.certificateFileName ?? null,
    productionCertificateFingerprint: r.certificateFingerprint ?? null,
    productionCertificateUploadedAt: r.certificateUploadedAt ?? null,
    hasPlaygroundCertificate: hasPlayground,
    playgroundCertificateFileName: r.playgroundCertificateFileName ?? null,
    playgroundCertificateFingerprint: r.playgroundCertificateFingerprint ?? null,
    playgroundCertificateUploadedAt: r.playgroundCertificateUploadedAt ?? null,
    active: r.active,
    createdAt: r.createdAt,
  };
}

function createSeedState(): DatabaseState {
  const nowIso = new Date().toISOString();
  const year = new Date().getFullYear();
  const defaultRegId = 'reg-admin-1';

  const adminUser: StoredCustomer = {
    id: 'cust-admin-1',
    email: 'smarda@impossible.cz',
    passwordHash: hashPassword('pokus'),
    role: 'admin',
    stallName: 'Administrátor',
    ownerName: '',
    street: '',
    houseNumber: '',
    postalCode: '',
    city: '',
    ico: '',
    dic: '',
    isVatPayer: true,
    eetEnabled: true,
    eetEnvironment: 'playground',
    eetMode: 'regular',
    eetCustomUrl: '',
    simulateOffline: false,
    activeRegisterId: defaultRegId,
    iban: '',
    bankSwift: '',
    receiptQrMode: 'spayd',
    receiptFooter: 'Děkujeme za nákup!',
    paperWidth: 58,
    diacriticsMode: 'ascii',
    autoPrintOnSale: true,
    wifiPrinterMode: 'browser',
    wifiPrinterHost: '',
    wifiPrinterPort: 9100,
    receiptSeqYear: year,
    receiptSeqNum: 0,
    lastLoginAt: null,
    createdAt: nowIso,
  };

  const defaultRegister: StoredRegister = {
    id: defaultRegId,
    customerId: adminUser.id,
    name: 'Hlavní pokladna',
    idProvoz: '11',
    idPokl: 'POKL-01',
    bankAccount: '',
    bankSwift: '',
    certificateFileName: null,
    certificateFingerprint: null,
    certificateEncryptedBlob: null,
    certificateUploadedAt: null,
    playgroundCertificateFileName: null,
    playgroundCertificateFingerprint: null,
    playgroundCertificateEncryptedBlob: null,
    playgroundCertificateUploadedAt: null,
    active: true,
    createdAt: nowIso,
  };

  return {
    schemaVersion: SCHEMA_VERSION,
    customers: [adminUser],
    registers: [defaultRegister],
    categories: [],
    products: [],
    receipts: [],
    refreshTokens: [],
  };
}

class ServerRepository {
  private state: DatabaseState;

  constructor() {
    this.state = this.loadFromDisk();
  }

  private loadFromDisk(): DatabaseState {
    try {
      if (fs.existsSync(STORE_PATH)) {
        const raw = fs.readFileSync(STORE_PATH, 'utf8');
        const parsed = JSON.parse(raw) as DatabaseState;
        if (
          parsed &&
          parsed.schemaVersion === SCHEMA_VERSION &&
          Array.isArray(parsed.customers) &&
          parsed.customers.length > 0
        ) {
          return parsed;
        }
      }
    } catch {
      // Fallback to fresh seed if corrupted or older schema
    }
    const seeded = createSeedState();
    this.saveToDisk(seeded);
    return seeded;
  }

  private saveToDisk(state: DatabaseState = this.state): void {
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const tmp = `${STORE_PATH}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
      fs.renameSync(tmp, STORE_PATH);
    } catch {
      // Keep running in memory
    }
  }

  // ---- Customers & Auth ----

  findCustomerByEmail(email: string): StoredCustomer | undefined {
    const clean = email.trim().toLowerCase();
    return this.state.customers.find((c) => c.email.toLowerCase() === clean);
  }

  findCustomerById(id: string): StoredCustomer | undefined {
    return this.state.customers.find((c) => c.id === id);
  }

  getCustomerProfile(id: string): CustomerProfile | null {
    const c = this.findCustomerById(id);
    return c ? stripSensitiveCustomer(c) : null;
  }

  countCustomers(): number {
    return this.state.customers.length;
  }

  countAdmins(): number {
    return this.state.customers.filter((c) => c.role === 'admin').length;
  }

  recordCustomerLogin(customerId: string): void {
    const c = this.findCustomerById(customerId);
    if (!c) return;
    c.lastLoginAt = new Date().toISOString();
    this.saveToDisk();
  }

  listCustomers(): AdminUserItem[] {
    return this.state.customers
      .slice()
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((c) => {
        const custReceipts = this.state.receipts.filter((r) => r.customerId === c.id);
        return {
          ...stripSensitiveCustomer(c),
          registersCount: this.state.registers.filter((r) => r.customerId === c.id).length,
          receiptsWithEetCount: custReceipts.filter((r) => r.eet.requested).length,
          receiptsWithoutEetCount: custReceipts.filter((r) => !r.eet.requested).length,
          printedReceiptsCount: custReceipts.filter((r) => Boolean(r.printedAt)).length,
        };
      });
  }

  createCustomer(params: {
    email: string;
    password: string;
    role?: UserRole;
    stallName: string;
    ownerName: string;
    street: string;
    houseNumber: string;
    postalCode: string;
    city: string;
    ico: string;
    dic: string;
    isVatPayer: boolean;
    eetEnvironment?: EetEnvironment;
  }): CustomerProfile {
    const nowIso = new Date().toISOString();
    const id = `cust-${crypto.randomUUID().slice(0, 8)}`;
    const defaultRegId = `reg-${crypto.randomUUID().slice(0, 8)}`;

    const newCustomer: StoredCustomer = {
      id,
      email: params.email.trim().toLowerCase(),
      passwordHash: hashPassword(params.password),
      role: params.role === 'admin' ? 'admin' : 'user',
      stallName: params.stallName.trim(),
      ownerName: params.ownerName.trim() || params.stallName.trim(),
      street: params.street.trim(),
      houseNumber: params.houseNumber.trim(),
      postalCode: params.postalCode.trim(),
      city: params.city.trim(),
      ico: params.ico.trim(),
      dic: params.dic.trim(),
      isVatPayer: params.isVatPayer,
      eetEnabled: true,
      eetEnvironment: params.eetEnvironment === 'production' ? 'production' : 'playground',
      eetMode: 'regular',
      eetCustomUrl: '',
      simulateOffline: false,
      activeRegisterId: defaultRegId,
      iban: '',
      bankSwift: '',
      receiptQrMode: 'spayd',
      receiptFooter: 'Děkujeme za nákup!',
      paperWidth: 58,
      diacriticsMode: 'ascii',
      autoPrintOnSale: true,
      wifiPrinterMode: 'browser',
      wifiPrinterHost: '',
      wifiPrinterPort: 9100,
      receiptSeqYear: new Date().getFullYear(),
      receiptSeqNum: 0,
      lastLoginAt: null,
      createdAt: nowIso,
    };

    this.state.customers.push(newCustomer);

    // Create default first register
    this.state.registers.push({
      id: defaultRegId,
      customerId: id,
      name: 'Hlavní pokladna',
      idProvoz: '11',
      idPokl: 'POKL-01',
      bankAccount: '',
      bankSwift: '',
      certificateFileName: null,
      certificateFingerprint: null,
      certificateEncryptedBlob: null,
      certificateUploadedAt: null,
      playgroundCertificateFileName: null,
      playgroundCertificateFingerprint: null,
      playgroundCertificateEncryptedBlob: null,
      playgroundCertificateUploadedAt: null,
      active: true,
      createdAt: nowIso,
    });

    // Starter categories
    const cat1Id = `cat-${crypto.randomUUID().slice(0, 8)}`;
    const cat2Id = `cat-${crypto.randomUUID().slice(0, 8)}`;
    this.state.categories.push(
      { id: cat1Id, customerId: id, name: 'Hlavní nabídka', sortOrder: 1, active: true },
      { id: cat2Id, customerId: id, name: 'Nápoje', sortOrder: 2, active: true }
    );
    const defaultFoodVat: VatRate = params.isVatPayer ? 12 : 0;
    const defaultDrinkVat: VatRate = params.isVatPayer ? 21 : 0;
    this.state.products.push(
      {
        id: `prod-${crypto.randomUUID().slice(0, 8)}`,
        customerId: id,
        categoryId: cat1Id,
        name: 'Stánková specialita',
        defaultPrice: null,
        vatRate: defaultFoodVat,
        sortOrder: 1,
        active: true,
      },
      {
        id: `prod-${crypto.randomUUID().slice(0, 8)}`,
        customerId: id,
        categoryId: cat2Id,
        name: 'Nápoj dle výběru',
        defaultPrice: null,
        vatRate: defaultDrinkVat,
        sortOrder: 1,
        active: true,
      }
    );

    this.saveToDisk();
    return stripSensitiveCustomer(newCustomer);
  }

  updateCustomerProfile(
    customerId: string,
    patch: Partial<Omit<CustomerProfile, 'id' | 'email' | 'role' | 'createdAt'>>
  ): CustomerProfile | null {
    const customer = this.findCustomerById(customerId);
    if (!customer) return null;
    Object.assign(customer, patch);
    this.saveToDisk();
    return stripSensitiveCustomer(customer);
  }

  updateCustomerByAdmin(
    customerId: string,
    patch: Partial<Omit<CustomerProfile, 'id' | 'createdAt'>> & { password?: string }
  ): CustomerProfile | null {
    const customer = this.findCustomerById(customerId);
    if (!customer) return null;
    const { password, ...rest } = patch;
    Object.assign(customer, rest);
    if (password && password.length >= 5) {
      customer.passwordHash = hashPassword(password);
    }
    this.saveToDisk();
    return stripSensitiveCustomer(customer);
  }

  deleteCustomer(customerId: string): boolean {
    const before = this.state.customers.length;
    this.state.customers = this.state.customers.filter((c) => c.id !== customerId);
    if (this.state.customers.length === before) return false;
    this.state.registers = this.state.registers.filter((r) => r.customerId !== customerId);
    this.state.categories = this.state.categories.filter((c) => c.customerId !== customerId);
    this.state.products = this.state.products.filter((p) => p.customerId !== customerId);
    this.state.receipts = this.state.receipts.filter((r) => r.customerId !== customerId);
    this.state.refreshTokens = this.state.refreshTokens.filter((t) => t.customerId !== customerId);
    this.saveToDisk();
    return true;
  }

  // ---- Registers (Pokladny & EET Certifikáty) ----

  listRegisters(customerId: string): RegisterItem[] {
    return this.state.registers
      .filter((r) => r.customerId === customerId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map(toPublicRegister);
  }

  getRegisterForSale(customerId: string, requestedRegisterId?: string | null): RegisterItem {
    const customer = this.findCustomerById(customerId);
    const all = this.state.registers.filter((r) => r.customerId === customerId);
    const picked =
      all.find((r) => r.id === requestedRegisterId) ??
      all.find((r) => r.id === customer?.activeRegisterId) ??
      all[0];

    if (picked) return toPublicRegister(picked);

    return {
      id: 'default',
      name: 'Výchozí pokladna',
      idProvoz: '11',
      idPokl: 'POKL-01',
      bankAccount: '',
      bankSwift: '',
      hasCertificate: false,
      certificateFileName: null,
      certificateFingerprint: null,
      certificateUploadedAt: null,
      hasProductionCertificate: false,
      productionCertificateFileName: null,
      productionCertificateFingerprint: null,
      productionCertificateUploadedAt: null,
      hasPlaygroundCertificate: false,
      playgroundCertificateFileName: null,
      playgroundCertificateFingerprint: null,
      playgroundCertificateUploadedAt: null,
      active: true,
      createdAt: new Date().toISOString(),
    };
  }

  getRegisterCertificateSecret(
    customerId: string,
    registerId: string,
    environment: EetEnvironment = 'production'
  ): StoredCertificateSecret | null {
    const reg = this.state.registers.find(
      (r) => r.id === registerId && r.customerId === customerId
    );
    if (!reg) return null;
    const blob =
      environment === 'playground'
        ? reg.playgroundCertificateEncryptedBlob
        : reg.certificateEncryptedBlob;
    if (!blob) return null;
    return decryptCertificatePayload(blob);
  }

  createRegister(params: {
    customerId: string;
    name: string;
    idProvoz: string;
    idPokl: string;
    bankAccount?: string;
    bankSwift?: string;
    certificateFileName?: string | null;
    certificateBase64?: string | null;
    certificatePassphrase?: string;
    productionCertificateFileName?: string | null;
    productionCertificateBase64?: string | null;
    productionCertificatePassphrase?: string;
    playgroundCertificateFileName?: string | null;
    playgroundCertificateBase64?: string | null;
    playgroundCertificatePassphrase?: string;
  }): RegisterItem {
    const nowIso = new Date().toISOString();
    const prodFileName =
      params.productionCertificateFileName !== undefined
        ? params.productionCertificateFileName
        : params.certificateFileName;
    const prodBase64 =
      params.productionCertificateBase64 !== undefined
        ? params.productionCertificateBase64
        : params.certificateBase64;
    const prodPass =
      params.productionCertificatePassphrase !== undefined
        ? params.productionCertificatePassphrase
        : (params.certificatePassphrase ?? '');
    const hasProd = Boolean(prodBase64 && prodFileName);

    const pgFileName = params.playgroundCertificateFileName ?? null;
    const pgBase64 = params.playgroundCertificateBase64 ?? null;
    const pgPass = params.playgroundCertificatePassphrase ?? '';
    const hasPg = Boolean(pgBase64 && pgFileName);

    const reg: StoredRegister = {
      id: `reg-${crypto.randomUUID().slice(0, 8)}`,
      customerId: params.customerId,
      name: params.name.trim(),
      idProvoz: params.idProvoz.trim() || '11',
      idPokl: params.idPokl.trim() || 'POKL-01',
      bankAccount: normalizeBankAccountInput(params.bankAccount ?? ''),
      bankSwift: normalizeSwiftBic(params.bankSwift),
      certificateFileName: hasProd ? prodFileName!.trim().slice(0, 180) : null,
      certificateFingerprint: hasProd ? sha256Hex(prodBase64!) : null,
      certificateEncryptedBlob: hasProd ? encryptCertificatePayload(prodBase64!, prodPass) : null,
      certificateUploadedAt: hasProd ? nowIso : null,
      playgroundCertificateFileName: hasPg ? pgFileName!.trim().slice(0, 180) : null,
      playgroundCertificateFingerprint: hasPg ? sha256Hex(pgBase64!) : null,
      playgroundCertificateEncryptedBlob: hasPg
        ? encryptCertificatePayload(pgBase64!, pgPass)
        : null,
      playgroundCertificateUploadedAt: hasPg ? nowIso : null,
      active: true,
      createdAt: nowIso,
    };
    this.state.registers.push(reg);

    // If customer had no activeRegisterId, select this one
    const customer = this.findCustomerById(params.customerId);
    if (customer && !customer.activeRegisterId) {
      customer.activeRegisterId = reg.id;
    }

    this.saveToDisk();
    return toPublicRegister(reg);
  }

  updateRegister(
    customerId: string,
    registerId: string,
    patch: {
      name?: string;
      idProvoz?: string;
      idPokl?: string;
      bankAccount?: string;
      bankSwift?: string;
      active?: boolean;
      certificateFileName?: string | null;
      certificateBase64?: string | null;
      certificatePassphrase?: string;
      removeCertificate?: boolean;
      productionCertificateFileName?: string | null;
      productionCertificateBase64?: string | null;
      productionCertificatePassphrase?: string;
      removeProductionCertificate?: boolean;
      playgroundCertificateFileName?: string | null;
      playgroundCertificateBase64?: string | null;
      playgroundCertificatePassphrase?: string;
      removePlaygroundCertificate?: boolean;
    }
  ): RegisterItem | null {
    const reg = this.state.registers.find(
      (r) => r.id === registerId && r.customerId === customerId
    );
    if (!reg) return null;

    if (patch.name !== undefined) reg.name = patch.name.trim();
    if (patch.idProvoz !== undefined) reg.idProvoz = patch.idProvoz.trim() || '11';
    if (patch.idPokl !== undefined) reg.idPokl = patch.idPokl.trim() || 'POKL-01';
    if (patch.bankAccount !== undefined) reg.bankAccount = normalizeBankAccountInput(patch.bankAccount);
    if (patch.bankSwift !== undefined) reg.bankSwift = normalizeSwiftBic(patch.bankSwift);
    if (patch.active !== undefined) reg.active = patch.active;

    const removeProd = Boolean(patch.removeProductionCertificate ?? patch.removeCertificate);
    const prodFileName =
      patch.productionCertificateFileName !== undefined
        ? patch.productionCertificateFileName
        : patch.certificateFileName;
    const prodBase64 =
      patch.productionCertificateBase64 !== undefined
        ? patch.productionCertificateBase64
        : patch.certificateBase64;
    const prodPass =
      patch.productionCertificatePassphrase !== undefined
        ? patch.productionCertificatePassphrase
        : (patch.certificatePassphrase ?? '');

    if (removeProd) {
      reg.certificateFileName = null;
      reg.certificateFingerprint = null;
      reg.certificateEncryptedBlob = null;
      reg.certificateUploadedAt = null;
    } else if (prodBase64 && prodFileName) {
      reg.certificateFileName = prodFileName.trim().slice(0, 180);
      reg.certificateFingerprint = sha256Hex(prodBase64);
      reg.certificateEncryptedBlob = encryptCertificatePayload(prodBase64, prodPass);
      reg.certificateUploadedAt = new Date().toISOString();
    }

    if (patch.removePlaygroundCertificate) {
      reg.playgroundCertificateFileName = null;
      reg.playgroundCertificateFingerprint = null;
      reg.playgroundCertificateEncryptedBlob = null;
      reg.playgroundCertificateUploadedAt = null;
    } else if (patch.playgroundCertificateBase64 && patch.playgroundCertificateFileName) {
      reg.playgroundCertificateFileName = patch.playgroundCertificateFileName.trim().slice(0, 180);
      reg.playgroundCertificateFingerprint = sha256Hex(patch.playgroundCertificateBase64);
      reg.playgroundCertificateEncryptedBlob = encryptCertificatePayload(
        patch.playgroundCertificateBase64,
        patch.playgroundCertificatePassphrase ?? ''
      );
      reg.playgroundCertificateUploadedAt = new Date().toISOString();
    }

    this.saveToDisk();
    return toPublicRegister(reg);
  }

  deleteRegister(customerId: string, registerId: string): boolean {
    const before = this.state.registers.length;
    this.state.registers = this.state.registers.filter(
      (r) => !(r.id === registerId && r.customerId === customerId)
    );
    if (this.state.registers.length === before) return false;

    const customer = this.findCustomerById(customerId);
    if (customer && customer.activeRegisterId === registerId) {
      const remaining = this.state.registers.find((r) => r.customerId === customerId);
      customer.activeRegisterId = remaining?.id ?? null;
    }

    this.saveToDisk();
    return true;
  }

  // ---- Refresh Tokens ----

  saveRefreshToken(params: {
    tokenId: string;
    customerId: string;
    token: string;
    expiresAt: string;
  }): void {
    const now = Date.now();
    this.state.refreshTokens = this.state.refreshTokens.filter(
      (rt) => !rt.revokedAt && new Date(rt.expiresAt).getTime() > now
    );
    this.state.refreshTokens.push({
      tokenId: params.tokenId,
      customerId: params.customerId,
      tokenHash: sha256Hex(params.token),
      expiresAt: params.expiresAt,
    });
    this.saveToDisk();
  }

  verifyAndConsumeRefreshToken(tokenId: string, token: string): boolean {
    const entry = this.state.refreshTokens.find((rt) => rt.tokenId === tokenId);
    if (!entry || entry.revokedAt) return false;
    if (new Date(entry.expiresAt).getTime() <= Date.now()) return false;
    if (entry.tokenHash !== sha256Hex(token)) return false;
    entry.revokedAt = new Date().toISOString();
    this.saveToDisk();
    return true;
  }

  revokeRefreshToken(tokenId: string): void {
    const entry = this.state.refreshTokens.find((rt) => rt.tokenId === tokenId);
    if (entry) {
      entry.revokedAt = new Date().toISOString();
      this.saveToDisk();
    }
  }

  // ---- Categories & Products (Lazy) ----

  listCategories(customerId: string, includeInactive = false): CategorySummary[] {
    return this.state.categories
      .filter((c) => c.customerId === customerId && (includeInactive || c.active))
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((c) => ({
        id: c.id,
        name: c.name,
        sortOrder: c.sortOrder,
        active: c.active,
        productCount: this.state.products.filter(
          (p) =>
            p.customerId === customerId &&
            p.categoryId === c.id &&
            (includeInactive || p.active)
        ).length,
      }));
  }

  createCategory(customerId: string, name: string): CategorySummary {
    const existing = this.state.categories.filter((c) => c.customerId === customerId);
    const maxOrder = existing.reduce((max, c) => Math.max(max, c.sortOrder), 0);
    const cat: StoredCategory = {
      id: `cat-${crypto.randomUUID().slice(0, 8)}`,
      customerId,
      name: name.trim(),
      sortOrder: maxOrder + 1,
      active: true,
    };
    this.state.categories.push(cat);
    this.saveToDisk();
    return { id: cat.id, name: cat.name, sortOrder: cat.sortOrder, active: cat.active, productCount: 0 };
  }

  updateCategory(
    customerId: string,
    categoryId: string,
    patch: { name?: string; active?: boolean; sortOrder?: number }
  ): CategorySummary | null {
    const cat = this.state.categories.find(
      (c) => c.id === categoryId && c.customerId === customerId
    );
    if (!cat) return null;
    if (patch.name !== undefined) cat.name = patch.name.trim();
    if (patch.active !== undefined) cat.active = patch.active;
    if (patch.sortOrder !== undefined) cat.sortOrder = patch.sortOrder;
    this.saveToDisk();
    return {
      id: cat.id,
      name: cat.name,
      sortOrder: cat.sortOrder,
      active: cat.active,
      productCount: this.state.products.filter(
        (p) => p.customerId === customerId && p.categoryId === cat.id && p.active
      ).length,
    };
  }

  deleteCategory(customerId: string, categoryId: string): boolean {
    const before = this.state.categories.length;
    this.state.categories = this.state.categories.filter(
      (c) => !(c.id === categoryId && c.customerId === customerId)
    );
    if (this.state.categories.length === before) return false;
    this.state.products = this.state.products.filter(
      (p) => !(p.categoryId === categoryId && p.customerId === customerId)
    );
    this.saveToDisk();
    return true;
  }

  listProductsByCategory(params: {
    customerId: string;
    categoryId: string;
    limit: number;
    offset: number;
    includeInactive?: boolean;
  }): { items: ProductItem[]; total: number; hasMore: boolean } {
    const matching = this.state.products
      .filter(
        (p) =>
          p.customerId === params.customerId &&
          p.categoryId === params.categoryId &&
          (params.includeInactive || p.active)
      )
      .sort((a, b) => a.sortOrder - b.sortOrder);

    const slice = matching.slice(params.offset, params.offset + params.limit).map((p) => ({
      id: p.id,
      categoryId: p.categoryId,
      name: p.name,
      defaultPrice: p.defaultPrice,
      vatRate: p.vatRate,
      sortOrder: p.sortOrder,
      active: p.active,
    }));

    return {
      items: slice,
      total: matching.length,
      hasMore: params.offset + slice.length < matching.length,
    };
  }

  createProduct(params: {
    customerId: string;
    categoryId: string;
    name: string;
    defaultPrice: number | null;
    vatRate: VatRate;
  }): ProductItem | null {
    const cat = this.state.categories.find(
      (c) => c.id === params.categoryId && c.customerId === params.customerId
    );
    if (!cat) return null;

    const existing = this.state.products.filter(
      (p) => p.customerId === params.customerId && p.categoryId === params.categoryId
    );
    const maxOrder = existing.reduce((max, p) => Math.max(max, p.sortOrder), 0);
    const prod: StoredProduct = {
      id: `prod-${crypto.randomUUID().slice(0, 8)}`,
      customerId: params.customerId,
      categoryId: params.categoryId,
      name: params.name.trim(),
      defaultPrice: params.defaultPrice,
      vatRate: params.vatRate,
      sortOrder: maxOrder + 1,
      active: true,
    };
    this.state.products.push(prod);
    this.saveToDisk();
    return {
      id: prod.id,
      categoryId: prod.categoryId,
      name: prod.name,
      defaultPrice: prod.defaultPrice,
      vatRate: prod.vatRate,
      sortOrder: prod.sortOrder,
      active: prod.active,
    };
  }

  updateProduct(
    customerId: string,
    productId: string,
    patch: {
      name?: string;
      defaultPrice?: number | null;
      vatRate?: VatRate;
      categoryId?: string;
      active?: boolean;
    }
  ): ProductItem | null {
    const prod = this.state.products.find(
      (p) => p.id === productId && p.customerId === customerId
    );
    if (!prod) return null;
    if (patch.name !== undefined) prod.name = patch.name.trim();
    if (patch.defaultPrice !== undefined) prod.defaultPrice = patch.defaultPrice;
    if (patch.vatRate !== undefined) prod.vatRate = patch.vatRate;
    if (patch.categoryId !== undefined) prod.categoryId = patch.categoryId;
    if (patch.active !== undefined) prod.active = patch.active;
    this.saveToDisk();
    return {
      id: prod.id,
      categoryId: prod.categoryId,
      name: prod.name,
      defaultPrice: prod.defaultPrice,
      vatRate: prod.vatRate,
      sortOrder: prod.sortOrder,
      active: prod.active,
    };
  }

  deleteProduct(customerId: string, productId: string): boolean {
    const before = this.state.products.length;
    this.state.products = this.state.products.filter(
      (p) => !(p.id === productId && p.customerId === customerId)
    );
    if (this.state.products.length === before) return false;
    this.saveToDisk();
    return true;
  }

  // ---- Receipts ----

  nextReceiptNumber(customerId: string): string {
    const customer = this.findCustomerById(customerId);
    const year = new Date().getFullYear();
    if (!customer) return `${year}-0001`;
    if (customer.receiptSeqYear !== year) {
      customer.receiptSeqYear = year;
      customer.receiptSeqNum = 1;
    } else {
      customer.receiptSeqNum += 1;
    }
    this.saveToDisk();
    return `${year}-${String(customer.receiptSeqNum).padStart(4, '0')}`;
  }

  generateUniqueVariableSymbol(customerId: string, dateIso?: string): string {
    const prefix = formatCzechYymmdd(dateIso);
    const used = new Set<string>();
    for (const r of this.state.receipts) {
      if (r.customerId === customerId && r.variableSymbol && r.variableSymbol.startsWith(prefix)) {
        used.add(r.variableSymbol);
      }
    }
    return pickRandomUnusedVs(prefix, used);
  }

  isVariableSymbolUsed(customerId: string, variableSymbol: string): boolean {
    return this.state.receipts.some(
      (r) => r.customerId === customerId && r.variableSymbol === variableSymbol
    );
  }

  insertReceipt(customerId: string, receipt: ReceiptDetail): ReceiptDetail {
    const stored: StoredReceipt = { ...receipt, customerId };
    this.state.receipts.unshift(stored);
    this.saveToDisk();
    return receipt;
  }

  updateReceipt(
    customerId: string,
    receiptId: string,
    updater: (r: ReceiptDetail) => ReceiptDetail
  ): ReceiptDetail | null {
    const idx = this.state.receipts.findIndex(
      (r) => r.id === receiptId && r.customerId === customerId
    );
    if (idx === -1) return null;
    const { customerId: _cid, ...current } = this.state.receipts[idx];
    const updated = updater(current);
    this.state.receipts[idx] = { ...updated, customerId };
    this.saveToDisk();
    return updated;
  }

  private findLinkedStornoReceipt(
    customerId: string,
    receipt: StoredReceipt
  ): StoredReceipt | undefined {
    if (!receipt.stornoedByReceiptNumber) return undefined;
    return this.state.receipts.find(
      (r) =>
        r.customerId === customerId &&
        (r.receiptNumber === receipt.stornoedByReceiptNumber ||
          (r.isStorno && r.stornoOfReceiptNumber === receipt.receiptNumber))
    );
  }

  private resolveOfflineSnapshot(r: StoredReceipt): OfflineReceiptSnapshot | undefined {
    if (r.offlineSnapshot) return r.offlineSnapshot;
    if (
      r.eet.requested &&
      (r.eet.generatedOfflineAt ||
        r.eet.status === 'sent_delayed' ||
        r.eet.status === 'pending_offline' ||
        r.eet.status === 'expired_offline')
    ) {
      return {
        receiptNumber: r.receiptNumber,
        createdAt: r.eet.generatedOfflineAt ?? r.createdAt,
        ...(r.printedAt ? { printedAt: r.printedAt } : {}),
        ...(r.eet.bkp ? { bkp: r.eet.bkp } : {}),
        ...(r.eet.pkp ? { pkp: r.eet.pkp } : {}),
        eetMode: r.eet.mode,
        eetEnvironment: r.eet.environment,
        source: r.clientOfflineId ? 'device_offline' : 'server_offline',
      };
    }
    return undefined;
  }

  private resolveOfflineSnapshotSummary(
    r: StoredReceipt
  ): OfflineReceiptSnapshotSummary | undefined {
    const snap = this.resolveOfflineSnapshot(r);
    if (!snap) return undefined;
    return {
      receiptNumber: snap.receiptNumber,
      createdAt: snap.createdAt,
      ...(snap.printedAt ? { printedAt: snap.printedAt } : {}),
      ...(snap.syncedToServerAt ? { syncedToServerAt: snap.syncedToServerAt } : {}),
      ...(snap.bkp ? { bkp: snap.bkp } : {}),
      source: snap.source,
    };
  }

  getReceiptDetail(customerId: string, receiptId: string): ReceiptDetail | null {
    const found = this.state.receipts.find(
      (r) => r.id === receiptId && r.customerId === customerId
    );
    if (!found) return null;
    const { customerId: _cid, ...rawDetail } = found;
    const offlineSnapshot = this.resolveOfflineSnapshot(found);
    const detail: ReceiptDetail = offlineSnapshot
      ? { ...rawDetail, offlineSnapshot }
      : rawDetail;
    const stornoDoc = this.findLinkedStornoReceipt(customerId, found);
    if (stornoDoc) {
      return {
        ...detail,
        linkedStorno: {
          id: stornoDoc.id,
          receiptNumber: stornoDoc.receiptNumber,
          createdAt: stornoDoc.createdAt,
          totalAmount: stornoDoc.totalAmount,
          idProvoz: stornoDoc.idProvoz,
          idPokl: stornoDoc.idPokl,
          eet: stornoDoc.eet,
        },
      };
    }
    return detail;
  }

  findReceiptByClientOfflineId(
    customerId: string,
    clientOfflineId: string
  ): ReceiptDetail | null {
    const found = this.state.receipts.find(
      (r) => r.customerId === customerId && r.clientOfflineId === clientOfflineId
    );
    if (!found) return null;
    return this.getReceiptDetail(customerId, found.id);
  }

  listAvailableMonths(customerId: string): string[] {
    const set = new Set<string>();
    set.add(toMonthStr(new Date().toISOString()));
    for (const r of this.state.receipts) {
      if (r.customerId === customerId) set.add(r.saleMonth);
    }
    return Array.from(set).sort((a, b) => b.localeCompare(a));
  }

  private matchesReceiptFilters(
    r: StoredReceipt,
    filters?: Partial<ReceiptFilters>
  ): boolean {
    if (!filters) return true;
    if (
      filters.paymentMethod &&
      filters.paymentMethod !== 'all' &&
      r.paymentMethod !== filters.paymentMethod
    ) {
      return false;
    }
    if (filters.eetEnvironment && filters.eetEnvironment !== 'all') {
      const hasEet = Boolean(r.eet?.requested) && r.eet?.status !== 'not_registered';
      if (filters.eetEnvironment === 'none') {
        if (hasEet) return false;
      } else {
        if (!hasEet) return false;
        const normalizedEnv = r.eet?.environment === 'production' ? 'production' : 'playground';
        if (normalizedEnv !== filters.eetEnvironment) {
          return false;
        }
      }
    }
    if (filters.eetStatus && filters.eetStatus !== 'all') {
      if (r.eet?.status !== filters.eetStatus) {
        return false;
      }
    }
    if (filters.printed === 'printed' && !r.printedAt) {
      return false;
    }
    if (filters.printed === 'unprinted' && Boolean(r.printedAt)) {
      return false;
    }
    if (filters.storno === 'active' && (r.isStorno || Boolean(r.stornoedByReceiptNumber))) {
      return false;
    }
    if (filters.storno === 'stornoed' && !r.stornoedByReceiptNumber) {
      return false;
    }
    if (filters.storno === 'storno_doc' && !r.isStorno) {
      return false;
    }
    if (filters.dateFrom && r.saleDate < filters.dateFrom) {
      return false;
    }
    if (filters.dateTo && r.saleDate > filters.dateTo) {
      return false;
    }
    return true;
  }

  listDaySummaries(
    customerId: string,
    month: string,
    filters?: Partial<ReceiptFilters>
  ): { days: DaySummary[]; pendingEetTotal: number } {
    const dayMap = new Map<string, DaySummary>();
    let pendingEetTotal = 0;

    for (const r of this.state.receipts) {
      if (r.customerId !== customerId) continue;
      if (r.eet.status === 'pending_offline') pendingEetTotal += 1;
      if (r.saleMonth !== month) continue;
      if (!this.matchesReceiptFilters(r, filters)) continue;

      let summary = dayMap.get(r.saleDate);
      if (!summary) {
        summary = {
          date: r.saleDate,
          receiptCount: 0,
          stornoCount: 0,
          totalNetAmount: 0,
          cashAmount: 0,
          qrAmount: 0,
          cardAmount: 0,
          eetImmediateCount: 0,
          eetDelayedCount: 0,
          eetPendingCount: 0,
          eetExpiredCount: 0,
          nonEetCount: 0,
          summaryOnlyCount: 0,
        };
        dayMap.set(r.saleDate, summary);
      }

      summary.receiptCount += 1;
      if (r.isStorno) summary.stornoCount += 1;
      if (r.isSummaryOnly || r.totalAmount === null) {
        summary.summaryOnlyCount += 1;
      } else {
        summary.totalNetAmount = Math.round((summary.totalNetAmount + r.totalAmount) * 100) / 100;
        if (r.paymentMethod === 'cash') summary.cashAmount += r.totalAmount;
        if (r.paymentMethod === 'qr') summary.qrAmount += r.totalAmount;
        if (r.paymentMethod === 'card') summary.cardAmount += r.totalAmount;
      }

      if (r.eet.status === 'sent_immediate') summary.eetImmediateCount += 1;
      else if (r.eet.status === 'sent_delayed') summary.eetDelayedCount += 1;
      else if (r.eet.status === 'pending_offline') summary.eetPendingCount += 1;
      else if (r.eet.status === 'expired_offline') summary.eetExpiredCount += 1;
      else summary.nonEetCount += 1;
    }

    const days = Array.from(dayMap.values()).sort((a, b) => b.date.localeCompare(a.date));
    return { days, pendingEetTotal };
  }

  getRevenueCalendar(customerId: string, requestedYear?: number): RevenueCalendarResponse {
    const currentYear = new Date().getFullYear();
    const year =
      typeof requestedYear === 'number' &&
      Number.isInteger(requestedYear) &&
      requestedYear >= 2000 &&
      requestedYear <= 2100
        ? requestedYear
        : currentYear;
    const yearPrefix = `${year}-`;

    const yearsSet = new Set<number>([currentYear]);
    const dayMap = new Map<string, RevenueCalendarDay>();

    for (const r of this.state.receipts) {
      if (r.customerId !== customerId) continue;

      // Include ONLY production EET or non-EET receipts; exclude playground/test EET
      const hasEet = Boolean(r.eet?.requested) && r.eet?.status !== 'not_registered';
      const isTestEet = hasEet && r.eet?.environment !== 'production';
      if (isTestEet) continue;

      const receiptYear = Number(r.saleDate.slice(0, 4));
      if (Number.isInteger(receiptYear) && receiptYear >= 2000 && receiptYear <= 2100) {
        yearsSet.add(receiptYear);
      }

      if (!r.saleDate.startsWith(yearPrefix)) continue;

      let day = dayMap.get(r.saleDate);
      if (!day) {
        day = {
          date: r.saleDate,
          receiptCount: 0,
          stornoCount: 0,
          cashAmount: 0,
          qrAmount: 0,
          cardAmount: 0,
          eetSentAmount: 0,
          totalNetAmount: 0,
        };
        dayMap.set(r.saleDate, day);
      }

      day.receiptCount += 1;
      if (r.isStorno) day.stornoCount += 1;

      if (!r.isSummaryOnly && r.totalAmount !== null) {
        const amt = r.totalAmount;
        day.totalNetAmount = Math.round((day.totalNetAmount + amt) * 100) / 100;
        if (r.paymentMethod === 'cash') {
          day.cashAmount = Math.round((day.cashAmount + amt) * 100) / 100;
        } else if (r.paymentMethod === 'qr') {
          day.qrAmount = Math.round((day.qrAmount + amt) * 100) / 100;
        } else if (r.paymentMethod === 'card') {
          day.cardAmount = Math.round((day.cardAmount + amt) * 100) / 100;
        }

        if (
          hasEet &&
          r.eet.environment === 'production' &&
          (r.eet.status === 'sent_immediate' || r.eet.status === 'sent_delayed')
        ) {
          day.eetSentAmount = Math.round((day.eetSentAmount + amt) * 100) / 100;
        }
      }
    }

    const monthMap = new Map<string, RevenueCalendarMonth>();
    const sortedDays = Array.from(dayMap.values()).sort((a, b) => a.date.localeCompare(b.date));

    const totals = {
      receiptCount: 0,
      stornoCount: 0,
      cashAmount: 0,
      qrAmount: 0,
      cardAmount: 0,
      eetSentAmount: 0,
      totalNetAmount: 0,
    };

    for (const day of sortedDays) {
      const monthKey = day.date.slice(0, 7);
      const monthNumber = Number(day.date.slice(5, 7));
      let monthEntry = monthMap.get(monthKey);
      if (!monthEntry) {
        monthEntry = {
          month: monthKey,
          monthNumber,
          receiptCount: 0,
          stornoCount: 0,
          cashAmount: 0,
          qrAmount: 0,
          cardAmount: 0,
          eetSentAmount: 0,
          totalNetAmount: 0,
          days: [],
        };
        monthMap.set(monthKey, monthEntry);
      }

      monthEntry.days.push(day);
      monthEntry.receiptCount += day.receiptCount;
      monthEntry.stornoCount += day.stornoCount;
      monthEntry.cashAmount = Math.round((monthEntry.cashAmount + day.cashAmount) * 100) / 100;
      monthEntry.qrAmount = Math.round((monthEntry.qrAmount + day.qrAmount) * 100) / 100;
      monthEntry.cardAmount = Math.round((monthEntry.cardAmount + day.cardAmount) * 100) / 100;
      monthEntry.eetSentAmount =
        Math.round((monthEntry.eetSentAmount + day.eetSentAmount) * 100) / 100;
      monthEntry.totalNetAmount =
        Math.round((monthEntry.totalNetAmount + day.totalNetAmount) * 100) / 100;

      totals.receiptCount += day.receiptCount;
      totals.stornoCount += day.stornoCount;
      totals.cashAmount = Math.round((totals.cashAmount + day.cashAmount) * 100) / 100;
      totals.qrAmount = Math.round((totals.qrAmount + day.qrAmount) * 100) / 100;
      totals.cardAmount = Math.round((totals.cardAmount + day.cardAmount) * 100) / 100;
      totals.eetSentAmount = Math.round((totals.eetSentAmount + day.eetSentAmount) * 100) / 100;
      totals.totalNetAmount = Math.round((totals.totalNetAmount + day.totalNetAmount) * 100) / 100;
    }

    const months = Array.from(monthMap.values()).sort((a, b) => a.monthNumber - b.monthNumber);
    const availableYears = Array.from(yearsSet).sort((a, b) => b - a);

    return {
      year,
      availableYears,
      totals,
      months,
    };
  }

  listReceiptsByDate(params: {
    customerId: string;
    date: string;
    limit: number;
    offset: number;
    eetFilter?: string;
    filters?: Partial<ReceiptFilters>;
  }): { items: ReceiptListItem[]; total: number; hasMore: boolean } {
    const matching = this.state.receipts
      .filter((r) => {
        if (r.customerId !== params.customerId || r.saleDate !== params.date) return false;
        if (params.eetFilter && params.eetFilter !== 'all' && r.eet.status !== params.eetFilter) {
          return false;
        }
        if (!this.matchesReceiptFilters(r, params.filters)) return false;
        return true;
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    const slice = matching.slice(params.offset, params.offset + params.limit).map(
      (r): ReceiptListItem => {
        const stornoDoc = this.findLinkedStornoReceipt(params.customerId, r);
        return {
          id: r.id,
          receiptNumber: r.receiptNumber,
          variableSymbol: r.variableSymbol,
          createdAt: r.createdAt,
          saleDate: r.saleDate,
          registerName: r.registerName || r.idPokl,
          totalAmount: r.totalAmount,
          isSummaryOnly: r.isSummaryOnly,
          paymentMethod: r.paymentMethod,
          eetRequested: r.eet.requested,
          eetStatus: r.eet.status,
          eetEnvironment: r.eet.environment,
          eetFik: r.eet.fik,
          eetGeneratedOfflineAt: r.eet.generatedOfflineAt,
          eetSentAt: r.eet.sentAt,
          isStorno: r.isStorno,
          stornoOfReceiptNumber: r.stornoOfReceiptNumber,
          stornoedByReceiptNumber: r.stornoedByReceiptNumber,
          stornoedAt: stornoDoc?.createdAt,
          stornoEetStatus: stornoDoc?.eet.status,
          stornoEetSentAt: stornoDoc?.eet.sentAt,
          itemsCount: r.items.reduce((sum, i) => sum + i.quantity, 0),
          itemsPreview: r.items.map((i) => `${i.quantity}× ${i.name}`).join(', '),
          printedAt: r.printedAt,
          clientOfflineId: r.clientOfflineId,
          offlineSnapshot: this.resolveOfflineSnapshotSummary(r),
        };
      }
    );

    return {
      items: slice,
      total: matching.length,
      hasMore: params.offset + slice.length < matching.length,
    };
  }

  listRecentReceipts(params: {
    customerId: string;
    limit: number;
    offset: number;
    search?: string;
    filters?: Partial<ReceiptFilters>;
  }): { items: ReceiptListItem[]; total: number; hasMore: boolean } {
    const q = (params.search ?? '').trim().toLowerCase();
    const matching = this.state.receipts
      .filter((r) => {
        if (r.customerId !== params.customerId) return false;
        if (!this.matchesReceiptFilters(r, params.filters)) return false;
        if (!q) return true;
        if (r.receiptNumber.toLowerCase().includes(q)) return true;
        if ((r.variableSymbol ?? '').toLowerCase().includes(q)) return true;
        if (r.registerName.toLowerCase().includes(q)) return true;
        return r.items.some((i) => i.name.toLowerCase().includes(q));
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    const slice = matching.slice(params.offset, params.offset + params.limit).map(
      (r): ReceiptListItem => {
        const stornoDoc = this.findLinkedStornoReceipt(params.customerId, r);
        return {
          id: r.id,
          receiptNumber: r.receiptNumber,
          variableSymbol: r.variableSymbol,
          createdAt: r.createdAt,
          saleDate: r.saleDate,
          registerName: r.registerName || r.idPokl,
          totalAmount: r.totalAmount,
          isSummaryOnly: r.isSummaryOnly,
          paymentMethod: r.paymentMethod,
          eetRequested: r.eet.requested,
          eetStatus: r.eet.status,
          eetEnvironment: r.eet.environment,
          eetFik: r.eet.fik,
          eetGeneratedOfflineAt: r.eet.generatedOfflineAt,
          eetSentAt: r.eet.sentAt,
          isStorno: r.isStorno,
          stornoOfReceiptNumber: r.stornoOfReceiptNumber,
          stornoedByReceiptNumber: r.stornoedByReceiptNumber,
          stornoedAt: stornoDoc?.createdAt,
          stornoEetStatus: stornoDoc?.eet.status,
          stornoEetSentAt: stornoDoc?.eet.sentAt,
          itemsCount: r.items.reduce((sum, i) => sum + i.quantity, 0),
          itemsPreview: r.items.map((i) => `${i.quantity}× ${i.name}`).join(', '),
          printedAt: r.printedAt,
          clientOfflineId: r.clientOfflineId,
          offlineSnapshot: this.resolveOfflineSnapshotSummary(r),
        };
      }
    );

    return {
      items: slice,
      total: matching.length,
      hasMore: params.offset + slice.length < matching.length,
    };
  }

  listPendingEetReceipts(customerId: string): ReceiptDetail[] {
    return this.state.receipts
      .filter((r) => r.customerId === customerId && r.eet.status === 'pending_offline')
      .map(({ customerId: _cid, ...detail }) => detail);
  }

  listEetCommunications(params: {
    customerId: string;
    outcome?: EetCommunicationOutcomeFilter;
    environment?: EetEnvironmentFilter;
    search?: string;
    limit: number;
    offset: number;
  }): EetCommunicationsResponse {
    const q = (params.search ?? '').trim().toLowerCase();
    const allLogs: EetCommunicationItem[] = [];
    let pendingQueueCount = 0;

    const summary = {
      totalAttempts: 0,
      sentImmediate: 0,
      sentDelayed: 0,
      failedOrQueued: 0,
      expired: 0,
      pendingQueueCount: 0,
    };

    for (const r of this.state.receipts) {
      if (r.customerId !== params.customerId) continue;
      if (r.eet.status === 'pending_offline') pendingQueueCount += 1;
      const txs = r.eet.transmissions ?? [];
      txs.forEach((tx, idx) => {
        summary.totalAttempts += 1;
        if (tx.outcome === 'sent_immediate') summary.sentImmediate += 1;
        else if (tx.outcome === 'sent_delayed') summary.sentDelayed += 1;
        else if (tx.outcome === 'expired') summary.expired += 1;
        else summary.failedOrQueued += 1;

        allLogs.push({
          id: tx.id,
          receiptId: r.id,
          receiptNumber: r.receiptNumber,
          registerName: r.registerName || r.idPokl,
          receiptCreatedAt: r.createdAt,
          totalAmount: r.totalAmount,
          receiptEetStatus: r.eet.status,
          receiptGeneratedOfflineAt: r.eet.generatedOfflineAt,
          receiptSentAt: r.eet.sentAt,
          attemptedAt: tx.attemptedAt,
          attemptNumber: idx + 1,
          totalAttempts: txs.length,
          environment: tx.environment === 'production' ? 'production' : 'playground',
          outcome: tx.outcome,
          firstSubmission: tx.firstSubmission,
          fik: tx.fik,
          bkp: r.eet.bkp,
          message: tx.message,
        });
      });
    }

    summary.pendingQueueCount = pendingQueueCount;

    const filtered = allLogs
      .filter((item) => {
        if (params.outcome && params.outcome !== 'all' && item.outcome !== params.outcome) {
          return false;
        }
        if (
          params.environment &&
          params.environment !== 'all' &&
          item.environment !== params.environment
        ) {
          return false;
        }
        if (!q) return true;
        return (
          item.receiptNumber.toLowerCase().includes(q) ||
          item.registerName.toLowerCase().includes(q) ||
          item.message.toLowerCase().includes(q) ||
          (item.fik ?? '').toLowerCase().includes(q) ||
          (item.bkp ?? '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => b.attemptedAt.localeCompare(a.attemptedAt));

    const items = filtered.slice(params.offset, params.offset + params.limit);
    return {
      items,
      total: filtered.length,
      hasMore: params.offset + items.length < filtered.length,
      summary,
    };
  }

  listReceiptsForMonthRange(
    customerId: string,
    fromMonth: string,
    toMonth: string,
    filters?: Partial<ReceiptFilters>
  ): ReceiptDetail[] {
    const [start, end] = fromMonth <= toMonth ? [fromMonth, toMonth] : [toMonth, fromMonth];
    return this.state.receipts
      .filter(
        (r) =>
          r.customerId === customerId &&
          r.saleMonth >= start &&
          r.saleMonth <= end &&
          this.matchesReceiptFilters(r, filters)
      )
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map(({ customerId: _cid, ...detail }) => detail);
  }
}

export const repository = new ServerRepository();
