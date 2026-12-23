import type {
  AdminUserItem,
  AuthSession,
  CartItem,
  CategorySummary,
  CustomerProfile,
  DaySummary,
  EetConnectionTestResult,
  EetEnvironment,
  PaymentMethod,
  ProductItem,
  ReceiptDetail,
  ReceiptFilters,
  ReceiptListItem,
  RegisterItem,
  UserRole,
  VatRate,
} from '../types';
import { localizeErrorMessage } from './validation';

function isCombinedDevOrPreviewHost(hostname: string, port: string): boolean {
  if (port === '3000') return true;
  if (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1') return true;
  if (hostname.endsWith('.run.app')) return true;
  return false;
}

function resolveApiBaseUrl(): string {
  const env = import.meta.env as Record<string, string | boolean | undefined>;
  const explicit = String(env.VITE_API_BASE_URL || '').trim().replace(/\/+$/, '');
  if (explicit) return explicit;

  if (typeof window === 'undefined' || !window.location.hostname) return '';

  // Local combined dev server (port 3000) and AI Studio preview (*.run.app) serve FE+BE on same origin
  if (isCombinedDevOrPreviewHost(window.location.hostname, window.location.port)) {
    return '';
  }

  const metaPort =
    typeof document !== 'undefined'
      ? document.querySelector('meta[name="trhkasa-app-port"]')?.getAttribute('content')?.trim() || ''
      : '';
  const rawPort = String(env.APP_PORT || metaPort || '3050').trim();
  if (rawPort.toLowerCase() === 'none' || rawPort === '0') return '';

  if (/^\d+$/.test(rawPort)) {
    return `${window.location.protocol}//${window.location.hostname}:${rawPort}`;
  }
  return '';
}

const API_BASE_URL = resolveApiBaseUrl();

function apiUrl(path: string): string {
  return API_BASE_URL ? `${API_BASE_URL}${path}` : path;
}

async function safeFetch(input: string, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(input, init);
  } catch (err) {
    throw new Error(
      localizeErrorMessage(
        err,
        'Nepodařilo se spojit se serverem. Zkontrolujte připojení a zda běží backend.'
      )
    );
  }
}

async function safeJson<T>(res: Response): Promise<T> {
  try {
    return (await res.json()) as T;
  } catch {
    throw new Error('Server vrátil neplatnou odpověď. Zkontrolujte prosím dostupnost backendu.');
  }
}

class ApiClient {
  private accessToken: string | null = null;
  private refreshToken: string | null = null;
  private expiresAt: string | null = null;
  private currentCustomer: CustomerProfile | null = null;
  private adminBackupSession: AuthSession | null = null;
  private onSessionChange:
    | ((session: { expiresAt: string | null; customer?: CustomerProfile }) => void)
    | null = null;
  private onUnauthorized: (() => void) | null = null;
  private refreshingPromise: Promise<boolean> | null = null;

  configureCallbacks(opts: {
    onSessionChange: (session: { expiresAt: string | null; customer?: CustomerProfile }) => void;
    onUnauthorized: () => void;
  }) {
    this.onSessionChange = opts.onSessionChange;
    this.onUnauthorized = opts.onUnauthorized;
  }

  setSession(session: AuthSession | null) {
    if (!session) {
      this.accessToken = null;
      this.refreshToken = null;
      this.expiresAt = null;
      this.currentCustomer = null;
      return;
    }
    this.accessToken = session.accessToken;
    this.refreshToken = session.refreshToken;
    this.expiresAt = session.expiresAt;
    this.currentCustomer = session.customer;
  }

  private isNearExpiry(): boolean {
    if (!this.expiresAt) return false;
    return new Date(this.expiresAt).getTime() - Date.now() < 5 * 60 * 1000;
  }

  async renewJwtSession(): Promise<AuthSession | null> {
    if (!this.refreshToken) return null;
    let res: Response;
    try {
      res = await safeFetch(apiUrl('/api/auth/refresh'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken: this.refreshToken }),
      });
    } catch {
      return null;
    }
    if (!res.ok) {
      this.setSession(null);
      this.onUnauthorized?.();
      return null;
    }
    const session = await safeJson<AuthSession>(res);
    this.setSession(session);
    this.onSessionChange?.({ expiresAt: session.expiresAt, customer: session.customer });
    return session;
  }

  private async ensureFreshToken(): Promise<boolean> {
    if (!this.accessToken) return false;
    if (!this.isNearExpiry()) return true;
    if (!this.refreshingPromise) {
      this.refreshingPromise = this.renewJwtSession()
        .then((s) => Boolean(s))
        .finally(() => {
          this.refreshingPromise = null;
        });
    }
    return this.refreshingPromise;
  }

  private async request<T>(
    url: string,
    options: RequestInit = {},
    allowRetry = true
  ): Promise<T> {
    await this.ensureFreshToken();

    const headers = new Headers(options.headers);
    if (!headers.has('Content-Type') && options.body) {
      headers.set('Content-Type', 'application/json');
    }
    if (this.accessToken) {
      headers.set('Authorization', `Bearer ${this.accessToken}`);
    }

    const res = await safeFetch(apiUrl(url), { ...options, headers });

    if (res.status === 401 && allowRetry && this.refreshToken) {
      const renewed = await this.renewJwtSession();
      if (renewed) return this.request<T>(url, options, false);
    }

    if (!res.ok) {
      let msg = `Chyba serveru (${res.status})`;
      try {
        const errBody = (await res.json()) as { error?: string };
        if (errBody.error) msg = errBody.error;
      } catch {
        // ignore
      }
      if (res.status === 401) this.onUnauthorized?.();
      throw new Error(localizeErrorMessage(msg, `Chyba serveru (${res.status})`));
    }

    return safeJson<T>(res);
  }

  // ---- Auth ----

  async login(email: string, password: string): Promise<AuthSession> {
    const res = await safeFetch(apiUrl('/api/auth/login'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    let data: (AuthSession & { error?: string }) | null = null;
    try {
      data = (await res.json()) as AuthSession & { error?: string };
    } catch {
      if (!res.ok) {
        throw new Error(
          res.status === 404
            ? 'Přihlašovací služba nebyla nalezena (chyba 404). Zkontrolujte adresu backendu.'
            : `Přihlášení se nezdařilo (chyba serveru ${res.status}).`
        );
      }
      throw new Error('Server vrátil neplatnou odpověď při přihlášení.');
    }
    if (!res.ok) {
      throw new Error(localizeErrorMessage(data?.error, 'Neplatný e-mail nebo heslo.'));
    }
    this.setSession(data);
    return data;
  }

  async logout(): Promise<void> {
    const tokensToRevoke = [this.refreshToken, this.adminBackupSession?.refreshToken].filter(
      (t): t is string => Boolean(t)
    );
    for (const token of tokensToRevoke) {
      try {
        await safeFetch(apiUrl('/api/auth/logout'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refreshToken: token }),
        });
      } catch {
        // ignore
      }
    }
    this.adminBackupSession = null;
    this.setSession(null);
  }

  async adminImpersonateUser(userId: string): Promise<AuthSession> {
    const targetSession = await this.request<AuthSession>(`/api/admin/impersonate/${userId}`, {
      method: 'POST',
    });
    if (!this.adminBackupSession && this.accessToken && this.refreshToken && this.expiresAt && this.currentCustomer) {
      this.adminBackupSession = {
        accessToken: this.accessToken,
        refreshToken: this.refreshToken,
        expiresAt: this.expiresAt,
        customer: this.currentCustomer,
      };
    }
    this.setSession(targetSession);
    return targetSession;
  }

  async exitImpersonation(): Promise<AuthSession | null> {
    const backup = this.adminBackupSession;
    if (!backup) return null;
    if (this.refreshToken && this.refreshToken !== backup.refreshToken) {
      try {
        await safeFetch(apiUrl('/api/auth/logout'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refreshToken: this.refreshToken }),
        });
      } catch {
        // ignore
      }
    }
    this.adminBackupSession = null;
    this.setSession(backup);
    return backup;
  }

  async updateSettings(
    partial: Partial<Omit<CustomerProfile, 'id' | 'email' | 'role' | 'createdAt'>>
  ): Promise<CustomerProfile> {
    const res = await this.request<{ customer: CustomerProfile }>('/api/customer/settings', {
      method: 'PATCH',
      body: JSON.stringify(partial),
    });
    return res.customer;
  }

  // ---- Registers (Pokladny & EET certifikáty) ----

  async getRegisters(): Promise<RegisterItem[]> {
    const res = await this.request<{ registers: RegisterItem[] }>('/api/registers');
    return res.registers;
  }

  async createRegister(params: {
    name: string;
    idProvoz: string;
    idPokl: string;
    bankAccount?: string;
    bankSwift?: string;
    certificateFileName?: string | null;
    certificateBase64?: string | null;
    certificatePassphrase?: string;
  }): Promise<RegisterItem> {
    const res = await this.request<{ register: RegisterItem }>('/api/registers', {
      method: 'POST',
      body: JSON.stringify(params),
    });
    return res.register;
  }

  async updateRegister(
    id: string,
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
    }
  ): Promise<RegisterItem> {
    const res = await this.request<{ register: RegisterItem }>(`/api/registers/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
    return res.register;
  }

  async deleteRegister(id: string): Promise<void> {
    await this.request(`/api/registers/${id}`, { method: 'DELETE' });
  }

  // ---- Admin-Only User Management ----

  async adminListUsers(): Promise<AdminUserItem[]> {
    const res = await this.request<{ users: AdminUserItem[] }>('/api/admin/users');
    return res.users;
  }

  async adminCreateUser(params: {
    email: string;
    password: string;
    role: UserRole;
    stallName: string;
    ownerName: string;
    street: string;
    houseNumber: string;
    postalCode: string;
    city: string;
    ico: string;
    dic: string;
    isVatPayer: boolean;
    eetEnvironment: EetEnvironment;
  }): Promise<AdminUserItem> {
    const res = await this.request<{ user: AdminUserItem }>('/api/admin/users', {
      method: 'POST',
      body: JSON.stringify(params),
    });
    return res.user;
  }

  async adminUpdateUser(
    id: string,
    patch: Partial<Omit<CustomerProfile, 'id' | 'createdAt'>> & { password?: string }
  ): Promise<AdminUserItem> {
    const res = await this.request<{ user: AdminUserItem }>(`/api/admin/users/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
    return res.user;
  }

  async adminDeleteUser(id: string): Promise<void> {
    await this.request(`/api/admin/users/${id}`, { method: 'DELETE' });
  }

  async adminListUserRegisters(userId: string): Promise<RegisterItem[]> {
    const res = await this.request<{ registers: RegisterItem[] }>(
      `/api/admin/users/${userId}/registers`
    );
    return res.registers;
  }

  async adminCreateUserRegister(
    userId: string,
    params: {
      name: string;
      idProvoz: string;
      idPokl: string;
      bankAccount?: string;
      bankSwift?: string;
      certificateFileName?: string | null;
      certificateBase64?: string | null;
      certificatePassphrase?: string;
    }
  ): Promise<RegisterItem> {
    const res = await this.request<{ register: RegisterItem }>(
      `/api/admin/users/${userId}/registers`,
      {
        method: 'POST',
        body: JSON.stringify(params),
      }
    );
    return res.register;
  }

  async adminUpdateUserRegister(
    userId: string,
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
    }
  ): Promise<RegisterItem> {
    const res = await this.request<{ register: RegisterItem }>(
      `/api/admin/users/${userId}/registers/${registerId}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      }
    );
    return res.register;
  }

  async adminDeleteUserRegister(userId: string, registerId: string): Promise<void> {
    await this.request(`/api/admin/users/${userId}/registers/${registerId}`, { method: 'DELETE' });
  }

  async testEetConnection(registerId?: string | null): Promise<EetConnectionTestResult> {
    return this.request<EetConnectionTestResult>('/api/eet/test-connection', {
      method: 'POST',
      body: JSON.stringify({ registerId: registerId ?? undefined }),
    });
  }

  // ---- Lazy-Loaded Categories & Products ----

  async getCategories(includeInactive = false): Promise<CategorySummary[]> {
    const res = await this.request<{ categories: CategorySummary[] }>(
      `/api/categories?includeInactive=${includeInactive}`
    );
    return res.categories;
  }

  async createCategory(name: string): Promise<CategorySummary> {
    const res = await this.request<{ category: CategorySummary }>('/api/categories', {
      method: 'POST',
      body: JSON.stringify({ name }),
    });
    return res.category;
  }

  async updateCategory(
    id: string,
    patch: { name?: string; active?: boolean }
  ): Promise<CategorySummary> {
    const res = await this.request<{ category: CategorySummary }>(`/api/categories/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
    return res.category;
  }

  async deleteCategory(id: string): Promise<void> {
    await this.request(`/api/categories/${id}`, { method: 'DELETE' });
  }

  async getProductsPage(params: {
    categoryId: string;
    limit?: number;
    offset?: number;
    includeInactive?: boolean;
  }): Promise<{ items: ProductItem[]; total: number; hasMore: boolean }> {
    const qs = new URLSearchParams({
      limit: String(params.limit ?? 12),
      offset: String(params.offset ?? 0),
      includeInactive: String(Boolean(params.includeInactive)),
    });
    return this.request(`/api/categories/${params.categoryId}/products?${qs}`);
  }

  async createProduct(params: {
    categoryId: string;
    name: string;
    defaultPrice: number | null;
    vatRate: VatRate;
  }): Promise<ProductItem> {
    const res = await this.request<{ product: ProductItem }>('/api/products', {
      method: 'POST',
      body: JSON.stringify(params),
    });
    return res.product;
  }

  async updateProduct(
    id: string,
    patch: {
      name?: string;
      defaultPrice?: number | null;
      vatRate?: VatRate;
      categoryId?: string;
      active?: boolean;
    }
  ): Promise<ProductItem> {
    const res = await this.request<{ product: ProductItem }>(`/api/products/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
    return res.product;
  }

  async deleteProduct(id: string): Promise<void> {
    await this.request(`/api/products/${id}`, { method: 'DELETE' });
  }

  // ---- Receipts & Admin Lazy Loading ----

  async generateVariableSymbol(): Promise<string> {
    const res = await this.request<{ variableSymbol: string }>('/api/receipts/next-vs', {
      method: 'POST',
    });
    return res.variableSymbol;
  }

  async createReceipt(params: {
    items: CartItem[];
    paymentMethod: PaymentMethod;
    cashReceived?: number;
    eetRequested: boolean;
    registerId?: string | null;
    variableSymbol?: string;
  }): Promise<ReceiptDetail> {
    const res = await this.request<{ receipt: ReceiptDetail }>('/api/receipts', {
      method: 'POST',
      body: JSON.stringify(params),
    });
    return res.receipt;
  }

  async getAvailableMonths(): Promise<string[]> {
    const res = await this.request<{ months: string[] }>('/api/admin/months');
    return res.months;
  }

  private appendReceiptFilterParams(
    qs: URLSearchParams,
    filters?: Partial<ReceiptFilters>
  ): void {
    if (!filters) return;
    if (filters.paymentMethod && filters.paymentMethod !== 'all') {
      qs.set('paymentMethod', filters.paymentMethod);
    }
    if (filters.eetEnvironment && filters.eetEnvironment !== 'all') {
      qs.set('eetEnvironment', filters.eetEnvironment);
    }
    if (filters.printed && filters.printed !== 'all') {
      qs.set('printed', filters.printed);
    }
  }

  async getDaySummaries(
    month: string,
    filters?: Partial<ReceiptFilters>
  ): Promise<{
    month: string;
    days: DaySummary[];
    pendingEetTotal: number;
  }> {
    const qs = new URLSearchParams({ month });
    this.appendReceiptFilterParams(qs, filters);
    return this.request(`/api/admin/days?${qs}`);
  }

  async getDayReceiptsPage(params: {
    date: string;
    limit?: number;
    offset?: number;
    eetFilter?: string;
    filters?: Partial<ReceiptFilters>;
  }): Promise<{ date: string; items: ReceiptListItem[]; total: number; hasMore: boolean }> {
    const qs = new URLSearchParams({
      date: params.date,
      limit: String(params.limit ?? 15),
      offset: String(params.offset ?? 0),
      eetFilter: params.eetFilter ?? 'all',
    });
    this.appendReceiptFilterParams(qs, params.filters);
    return this.request(`/api/receipts?${qs}`);
  }

  async getRecentReceipts(params?: {
    limit?: number;
    offset?: number;
    q?: string;
    filters?: Partial<ReceiptFilters>;
  }): Promise<{ items: ReceiptListItem[]; total: number; hasMore: boolean }> {
    const qs = new URLSearchParams({
      limit: String(params?.limit ?? 25),
      offset: String(params?.offset ?? 0),
    });
    if (params?.q && params.q.trim()) {
      qs.set('q', params.q.trim());
    }
    this.appendReceiptFilterParams(qs, params?.filters);
    return this.request(`/api/receipts/recent?${qs}`);
  }

  async getReceiptDetail(id: string): Promise<ReceiptDetail> {
    const res = await this.request<{ receipt: ReceiptDetail }>(`/api/receipts/${id}`);
    return res.receipt;
  }

  async resendEet(id: string): Promise<ReceiptDetail> {
    const res = await this.request<{ receipt: ReceiptDetail }>(
      `/api/receipts/${id}/resend-eet`,
      { method: 'POST' }
    );
    return res.receipt;
  }

  async resendAllPendingEet(): Promise<{ totalPending: number; sentCount: number }> {
    return this.request('/api/receipts/resend-all-eet', { method: 'POST' });
  }

  async stornoReceipt(id: string): Promise<ReceiptDetail> {
    const res = await this.request<{ receipt: ReceiptDetail }>(`/api/receipts/${id}/storno`, {
      method: 'POST',
    });
    return res.receipt;
  }

  async markReceiptPrinted(id: string): Promise<void> {
    await this.request(`/api/receipts/${id}/printed`, { method: 'POST' });
  }

  async printReceiptWifiTcp(
    receiptId: string,
    override?: { host?: string; port?: number }
  ): Promise<{ ok: boolean; printedAt: string; message: string }> {
    return this.request('/api/printer/print', {
      method: 'POST',
      body: JSON.stringify({
        receiptId,
        host: override?.host,
        port: override?.port,
      }),
    });
  }

  async printRawWifiTcp(
    payloadBase64: string,
    override?: { host?: string; port?: number }
  ): Promise<{ ok: boolean; message: string }> {
    return this.request('/api/printer/print-raw', {
      method: 'POST',
      body: JSON.stringify({
        payloadBase64,
        host: override?.host,
        port: override?.port,
      }),
    });
  }

  async testWifiPrinterTcp(override?: {
    host?: string;
    port?: number;
  }): Promise<{ ok: boolean; message: string }> {
    return this.request('/api/printer/test', {
      method: 'POST',
      body: JSON.stringify({
        host: override?.host,
        port: override?.port,
      }),
    });
  }

  async downloadAccountingExcel(
    fromMonth: string,
    toMonth: string,
    filters?: Partial<ReceiptFilters>
  ): Promise<void> {
    await this.ensureFreshToken();
    const qs = new URLSearchParams({ fromMonth, toMonth });
    this.appendReceiptFilterParams(qs, filters);
    const res = await safeFetch(apiUrl(`/api/admin/export-excel?${qs}`), {
      headers: this.accessToken ? { Authorization: `Bearer ${this.accessToken}` } : {},
    });
    if (!res.ok) throw new Error('Stažení Excel souboru se nezdařilo.');
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const filterSuffixParts: string[] = [];
    if (filters?.paymentMethod && filters.paymentMethod !== 'all') {
      filterSuffixParts.push(filters.paymentMethod);
    }
    if (filters?.eetEnvironment && filters.eetEnvironment !== 'all') {
      filterSuffixParts.push(filters.eetEnvironment === 'production' ? 'ostre' : 'test');
    }
    if (filters?.printed && filters.printed !== 'all') {
      filterSuffixParts.push(filters.printed === 'printed' ? 'tisteno' : 'netisteno');
    }
    const filterSuffix = filterSuffixParts.length > 0 ? `-${filterSuffixParts.join('-')}` : '';
    a.download = `trhkasa-ucetnictvi-${fromMonth}${toMonth !== fromMonth ? `_${toMonth}` : ''}${filterSuffix}.xlsx`;
    a.click();
    URL.revokeObjectURL(url);
  }
}

export const apiClient = new ApiClient();
