import type {
  AdminUserItem,
  CategorySummary,
  CustomerProfile,
  DaySummary,
  EetCommunicationOutcomeFilter,
  EetCommunicationsResponse,
  EetEnvironment,
  EetEnvironmentFilter,
  ProductItem,
  ReceiptDetail,
  ReceiptFilters,
  ReceiptListItem,
  RegisterItem,
  RevenueCalendarResponse,
  UserRole,
  VatRate,
} from '../src/types.ts';
import { isMariaDbConfigured, type RuntimeConfig } from './config.ts';
import type { StoredCertificateSecret } from './eetCrypto.ts';
import { MariaDbRepository } from './mariadbRepository.ts';
import { repository as localRepo } from './repository.ts';

export interface StoredCustomerAuth {
  id: string;
  email: string;
  passwordHash: string;
}

export interface DataStore {
  readonly backendName: 'mariadb' | 'local-json';
  findCustomerByEmail(email: string): Promise<StoredCustomerAuth | null>;
  getCustomerProfile(id: string): Promise<CustomerProfile | null>;
  countCustomers(): Promise<number>;
  countAdmins(): Promise<number>;
  listCustomers(): Promise<AdminUserItem[]>;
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
  }): Promise<CustomerProfile>;
  updateCustomerProfile(
    customerId: string,
    patch: Partial<Omit<CustomerProfile, 'id' | 'email' | 'role' | 'createdAt'>>
  ): Promise<CustomerProfile | null>;
  updateCustomerByAdmin(
    customerId: string,
    patch: Partial<Omit<CustomerProfile, 'id' | 'createdAt'>> & { password?: string }
  ): Promise<CustomerProfile | null>;
  deleteCustomer(customerId: string): Promise<boolean>;
  recordCustomerLogin(customerId: string): Promise<void>;

  listRegisters(customerId: string): Promise<RegisterItem[]>;
  getRegisterForSale(customerId: string, requestedRegisterId?: string | null): Promise<RegisterItem>;
  getRegisterCertificateSecret(
    customerId: string,
    registerId: string,
    environment?: EetEnvironment
  ): Promise<StoredCertificateSecret | null>;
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
  }): Promise<RegisterItem>;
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
  ): Promise<RegisterItem | null>;
  deleteRegister(customerId: string, registerId: string): Promise<boolean>;

  saveRefreshToken(params: {
    tokenId: string;
    customerId: string;
    token: string;
    expiresAt: string;
  }): Promise<void>;
  verifyAndConsumeRefreshToken(tokenId: string, token: string): Promise<boolean>;
  revokeRefreshToken(tokenId: string): Promise<void>;

  listCategories(customerId: string, includeInactive?: boolean): Promise<CategorySummary[]>;
  createCategory(customerId: string, name: string): Promise<CategorySummary>;
  updateCategory(
    customerId: string,
    categoryId: string,
    patch: { name?: string; active?: boolean; sortOrder?: number }
  ): Promise<CategorySummary | null>;
  deleteCategory(customerId: string, categoryId: string): Promise<boolean>;

  listProductsByCategory(params: {
    customerId: string;
    categoryId: string;
    limit: number;
    offset: number;
    includeInactive?: boolean;
  }): Promise<{ items: ProductItem[]; total: number; hasMore: boolean }>;
  createProduct(params: {
    customerId: string;
    categoryId: string;
    name: string;
    defaultPrice: number | null;
    vatRate: VatRate;
  }): Promise<ProductItem | null>;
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
  ): Promise<ProductItem | null>;
  deleteProduct(customerId: string, productId: string): Promise<boolean>;

  nextReceiptNumber(customerId: string): Promise<string>;
  generateUniqueVariableSymbol(customerId: string, dateIso?: string): Promise<string>;
  isVariableSymbolUsed(customerId: string, variableSymbol: string): Promise<boolean>;
  insertReceipt(customerId: string, receipt: ReceiptDetail): Promise<ReceiptDetail>;
  updateReceipt(
    customerId: string,
    receiptId: string,
    updater: (r: ReceiptDetail) => ReceiptDetail
  ): Promise<ReceiptDetail | null>;
  getReceiptDetail(customerId: string, receiptId: string): Promise<ReceiptDetail | null>;
  findReceiptByClientOfflineId(
    customerId: string,
    clientOfflineId: string
  ): Promise<ReceiptDetail | null>;
  listAvailableMonths(customerId: string): Promise<string[]>;
  listDaySummaries(
    customerId: string,
    month: string,
    filters?: Partial<ReceiptFilters>
  ): Promise<{ days: DaySummary[]; pendingEetTotal: number }>;
  getRevenueCalendar(customerId: string, year?: number): Promise<RevenueCalendarResponse>;
  listReceiptsByDate(params: {
    customerId: string;
    date: string;
    limit: number;
    offset: number;
    eetFilter?: string;
    filters?: Partial<ReceiptFilters>;
  }): Promise<{ items: ReceiptListItem[]; total: number; hasMore: boolean }>;
  listRecentReceipts(params: {
    customerId: string;
    limit: number;
    offset: number;
    search?: string;
    filters?: Partial<ReceiptFilters>;
  }): Promise<{ items: ReceiptListItem[]; total: number; hasMore: boolean }>;
  listPendingEetReceipts(customerId: string): Promise<ReceiptDetail[]>;
  listEetCommunications(params: {
    customerId: string;
    outcome?: EetCommunicationOutcomeFilter;
    environment?: EetEnvironmentFilter;
    search?: string;
    limit: number;
    offset: number;
  }): Promise<EetCommunicationsResponse>;
  listReceiptsForMonthRange(
    customerId: string,
    fromMonth: string,
    toMonth: string,
    filters?: Partial<ReceiptFilters>
  ): Promise<ReceiptDetail[]>;
}

const localJsonStore: DataStore = {
  backendName: 'local-json',
  findCustomerByEmail: async (email) => {
    const c = localRepo.findCustomerByEmail(email);
    return c ? { id: c.id, email: c.email, passwordHash: c.passwordHash } : null;
  },
  getCustomerProfile: async (id) => localRepo.getCustomerProfile(id),
  countCustomers: async () => localRepo.countCustomers(),
  countAdmins: async () => localRepo.countAdmins(),
  listCustomers: async () => localRepo.listCustomers(),
  createCustomer: async (params) => localRepo.createCustomer(params),
  updateCustomerProfile: async (customerId, patch) =>
    localRepo.updateCustomerProfile(customerId, patch),
  updateCustomerByAdmin: async (customerId, patch) =>
    localRepo.updateCustomerByAdmin(customerId, patch),
  deleteCustomer: async (customerId) => localRepo.deleteCustomer(customerId),
  recordCustomerLogin: async (customerId) => localRepo.recordCustomerLogin(customerId),

  listRegisters: async (customerId) => localRepo.listRegisters(customerId),
  getRegisterForSale: async (customerId, requestedRegisterId) =>
    localRepo.getRegisterForSale(customerId, requestedRegisterId),
  getRegisterCertificateSecret: async (customerId, registerId, environment) =>
    localRepo.getRegisterCertificateSecret(customerId, registerId, environment),
  createRegister: async (params) => localRepo.createRegister(params),
  updateRegister: async (customerId, registerId, patch) =>
    localRepo.updateRegister(customerId, registerId, patch),
  deleteRegister: async (customerId, registerId) =>
    localRepo.deleteRegister(customerId, registerId),

  saveRefreshToken: async (params) => localRepo.saveRefreshToken(params),
  verifyAndConsumeRefreshToken: async (tokenId, token) =>
    localRepo.verifyAndConsumeRefreshToken(tokenId, token),
  revokeRefreshToken: async (tokenId) => localRepo.revokeRefreshToken(tokenId),

  listCategories: async (customerId, includeInactive) =>
    localRepo.listCategories(customerId, includeInactive),
  createCategory: async (customerId, name) => localRepo.createCategory(customerId, name),
  updateCategory: async (customerId, categoryId, patch) =>
    localRepo.updateCategory(customerId, categoryId, patch),
  deleteCategory: async (customerId, categoryId) => localRepo.deleteCategory(customerId, categoryId),

  listProductsByCategory: async (params) => localRepo.listProductsByCategory(params),
  createProduct: async (params) => localRepo.createProduct(params),
  updateProduct: async (customerId, productId, patch) =>
    localRepo.updateProduct(customerId, productId, patch),
  deleteProduct: async (customerId, productId) => localRepo.deleteProduct(customerId, productId),

  nextReceiptNumber: async (customerId) => localRepo.nextReceiptNumber(customerId),
  generateUniqueVariableSymbol: async (customerId, dateIso) =>
    localRepo.generateUniqueVariableSymbol(customerId, dateIso),
  isVariableSymbolUsed: async (customerId, variableSymbol) =>
    localRepo.isVariableSymbolUsed(customerId, variableSymbol),
  insertReceipt: async (customerId, receipt) => localRepo.insertReceipt(customerId, receipt),
  updateReceipt: async (customerId, receiptId, updater) =>
    localRepo.updateReceipt(customerId, receiptId, updater),
  getReceiptDetail: async (customerId, receiptId) =>
    localRepo.getReceiptDetail(customerId, receiptId),
  findReceiptByClientOfflineId: async (customerId, clientOfflineId) =>
    localRepo.findReceiptByClientOfflineId(customerId, clientOfflineId),
  listAvailableMonths: async (customerId) => localRepo.listAvailableMonths(customerId),
  listDaySummaries: async (customerId, month, filters) =>
    localRepo.listDaySummaries(customerId, month, filters),
  getRevenueCalendar: async (customerId, year) => localRepo.getRevenueCalendar(customerId, year),
  listReceiptsByDate: async (params) => localRepo.listReceiptsByDate(params),
  listRecentReceipts: async (params) => localRepo.listRecentReceipts(params),
  listPendingEetReceipts: async (customerId) => localRepo.listPendingEetReceipts(customerId),
  listEetCommunications: async (params) => localRepo.listEetCommunications(params),
  listReceiptsForMonthRange: async (customerId, fromMonth, toMonth, filters) =>
    localRepo.listReceiptsForMonthRange(customerId, fromMonth, toMonth, filters),
};

export async function createDataStore(config: RuntimeConfig): Promise<DataStore> {
  if (!isMariaDbConfigured(config)) {
    console.log(
      '[TrhKasa DB] DB_USER nebo DB_NAME není vyplněno — používám lokální úložiště (server/data/store.json).'
    );
    return localJsonStore;
  }

  try {
    const maria = new MariaDbRepository(config);
    await maria.init();
    console.log(
      `[TrhKasa DB] Připojeno k MariaDB (${config.dbHost}:${config.dbPort}/${config.dbName}).`
    );
    return maria;
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    const errCode = (err as { code?: string })?.code;
    const hint =
      errCode === 'ER_DBACCESS_DENIED_ERROR'
        ? ` — Zkontrolujte v MariaDB oprávnění účtu '${config.dbUser}' na databázi '${config.dbName}' (SHOW GRANTS FOR '${config.dbUser}'@'%'; / GRANT ALL PRIVILEGES ON \`${config.dbName}\`.* TO '${config.dbUser}'@'%'; FLUSH PRIVILEGES;).`
        : '';
    if (config.isProd) {
      throw new Error(
        `Nepodařilo se připojit k MariaDB (${config.dbHost}:${config.dbPort}/${config.dbName}): ${errMsg}${hint}`
      );
    }
    console.warn(
      `[TrhKasa DB] MariaDB není dostupná (${errMsg}), v dev režimu přepínám na lokální úložiště.`
    );
    return localJsonStore;
  }
}
