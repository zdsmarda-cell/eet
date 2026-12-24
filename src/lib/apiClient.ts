import type {
  AdminUserItem,
  AuthSession,
  CartItem,
  CategorySummary,
  CustomerProfile,
  DaySummary,
  EetCommunicationOutcomeFilter,
  EetCommunicationsResponse,
  EetConnectionTestResult,
  EetEnvironment,
  EetEnvironmentFilter,
  OfflineCatalogSnapshot,
  OfflineReceiptSnapshot,
  PaymentMethod,
  ProductItem,
  ReceiptDetail,
  ReceiptFilters,
  ReceiptListItem,
  RegisterItem,
  RevenueCalendarResponse,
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
  const env = (import.meta.env ?? {}) as Record<string, string | boolean | undefined>;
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

export class NetworkUnavailableError extends Error {
  readonly isNetworkError = true;
  constructor(message: string) {
    super(message);
    this.name = 'NetworkUnavailableError';
  }
}

export function isNetworkError(err: unknown): boolean {
  if (err instanceof NetworkUnavailableError) return true;
  if (typeof err === 'object' && err !== null && 'isNetworkError' in err) {
    return Boolean((err as { isNetworkError?: unknown }).isNetworkError);
  }
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return (
    /Failed to fetch|NetworkError|Load failed|ERR_INTERNET_DISCONNECTED|ERR_NETWORK|Nepodařilo se spojit se serverem|spojení se serverem/i.test(
      msg
    ) || (typeof navigator !== 'undefined' && navigator.onLine === false)
  );
}

let networkStatusListener: ((reachable: boolean) => void) | null = null;

export function setApiNetworkStatusListener(listener: ((reachable: boolean) => void) | null): void {
  networkStatusListener = listener;
}

async function safeFetch(input: string, init?: RequestInit): Promise<Response> {
  try {
    const response = await fetch(input, { cache: 'no-store', ...init });
    if (response.status >= 502 && response.status <= 504) {
      networkStatusListener?.(false);
    } else {
      networkStatusListener?.(true);
    }
    return response;
  } catch (err) {
    networkStatusListener?.(false);
    throw new NetworkUnavailableError(
      localizeErrorMessage(
        err,
        'Nepodařilo se spojit se serverem. Zkontrolujte připojení k internetu.'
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

export const SESSION_INACTIVITY_LIMIT_MS = 24 * 60 * 60 * 1000;
const SESSION_STORAGE_KEY = 'trhkasa_auth_session_v1';

interface PersistedAuthState {
  session: AuthSession;
  adminBackupSession: AuthSession | null;
  lastActivityAt: number;
}

export type RestoreSessionResult =
  | { status: 'restored'; session: AuthSession; impersonatingAdmin: CustomerProfile | null }
  | { status: 'expired_inactivity' }
  | { status: 'none' };

function readPersistedAuthState(): PersistedAuthState | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedAuthState>;
    if (
      !parsed ||
      !parsed.session ||
      typeof parsed.session.accessToken !== 'string' ||
      typeof parsed.session.refreshToken !== 'string' ||
      !parsed.session.customer
    ) {
      return null;
    }
    return {
      session: parsed.session,
      adminBackupSession: parsed.adminBackupSession ?? null,
      lastActivityAt:
        typeof parsed.lastActivityAt === 'number' && Number.isFinite(parsed.lastActivityAt)
          ? parsed.lastActivityAt
          : Date.now(),
    };
  } catch {
    return null;
  }
}

function writePersistedAuthState(state: PersistedAuthState | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (!state) {
      window.localStorage.removeItem(SESSION_STORAGE_KEY);
    } else {
      window.localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(state));
    }
  } catch {
    // ignore storage quota / private mode restrictions
  }
}

class ApiClient {
  private accessToken: string | null = null;
  private refreshToken: string | null = null;
  private expiresAt: string | null = null;
  private currentCustomer: CustomerProfile | null = null;
  private adminBackupSession: AuthSession | null = null;
  private lastActivityAt: number = Date.now();
  private lastActivitySavedAt = 0;
  private onSessionChange:
    | ((session: { expiresAt: string | null; customer?: CustomerProfile }) => void)
    | null = null;
  private onUnauthorized: (() => void) | null = null;
  private refreshingPromise: Promise<boolean> | null = null;
  private restorePromise: Promise<RestoreSessionResult> | null = null;

  configureCallbacks(opts: {
    onSessionChange: (session: { expiresAt: string | null; customer?: CustomerProfile }) => void;
    onUnauthorized: () => void;
  }) {
    this.onSessionChange = opts.onSessionChange;
    this.onUnauthorized = opts.onUnauthorized;
  }

  private persistCurrentState(): void {
    if (!this.accessToken || !this.refreshToken || !this.expiresAt || !this.currentCustomer) {
      writePersistedAuthState(null);
      return;
    }
    writePersistedAuthState({
      session: {
        accessToken: this.accessToken,
        refreshToken: this.refreshToken,
        expiresAt: this.expiresAt,
        customer: this.currentCustomer,
      },
      adminBackupSession: this.adminBackupSession,
      lastActivityAt: this.lastActivityAt,
    });
    this.lastActivitySavedAt = Date.now();
  }

  touchActivity(forcePersist = false): void {
    const now = Date.now();
    this.lastActivityAt = now;
    if (!this.accessToken) return;
    if (forcePersist || now - this.lastActivitySavedAt >= 15_000) {
      this.persistCurrentState();
    }
  }

  getLastActivityAt(): number {
    const persisted = readPersistedAuthState();
    if (persisted && persisted.lastActivityAt > this.lastActivityAt) {
      this.lastActivityAt = persisted.lastActivityAt;
    }
    return this.lastActivityAt;
  }

  setSession(session: AuthSession | null, opts?: { preserveActivity?: boolean }) {
    if (!session) {
      this.accessToken = null;
      this.refreshToken = null;
      this.expiresAt = null;
      this.currentCustomer = null;
      writePersistedAuthState(null);
      return;
    }
    this.accessToken = session.accessToken;
    this.refreshToken = session.refreshToken;
    this.expiresAt = session.expiresAt;
    this.currentCustomer = session.customer;
    if (!opts?.preserveActivity) {
      this.lastActivityAt = Date.now();
    }
    this.persistCurrentState();
  }

  updateCachedCustomerLocal(
    partial: Partial<Omit<CustomerProfile, 'id' | 'email' | 'role' | 'createdAt'>>
  ): CustomerProfile | null {
    if (!this.currentCustomer) return null;
    this.currentCustomer = { ...this.currentCustomer, ...partial };
    this.persistCurrentState();
    return this.currentCustomer;
  }

  private isNearExpiry(): boolean {
    if (!this.expiresAt) return false;
    return new Date(this.expiresAt).getTime() - Date.now() < 5 * 60 * 1000;
  }

  async restoreSession(): Promise<RestoreSessionResult> {
    if (this.accessToken && this.refreshToken && this.expiresAt && this.currentCustomer) {
      if (Date.now() - this.getLastActivityAt() >= SESSION_INACTIVITY_LIMIT_MS) {
        await this.logout();
        return { status: 'expired_inactivity' };
      }
      return {
        status: 'restored',
        session: {
          accessToken: this.accessToken,
          refreshToken: this.refreshToken,
          expiresAt: this.expiresAt,
          customer: this.currentCustomer,
        },
        impersonatingAdmin: this.adminBackupSession?.customer ?? null,
      };
    }

    if (this.restorePromise) return this.restorePromise;

    this.restorePromise = (async (): Promise<RestoreSessionResult> => {
      const persisted = readPersistedAuthState();
      if (!persisted) return { status: 'none' };

      if (Date.now() - persisted.lastActivityAt >= SESSION_INACTIVITY_LIMIT_MS) {
        const tokensToRevoke = [
          persisted.session.refreshToken,
          persisted.adminBackupSession?.refreshToken,
        ].filter((t): t is string => Boolean(t));
        writePersistedAuthState(null);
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
        return { status: 'expired_inactivity' };
      }

      // Hydrate into memory
      this.adminBackupSession = persisted.adminBackupSession;
      this.lastActivityAt = persisted.lastActivityAt;
      this.accessToken = persisted.session.accessToken;
      this.refreshToken = persisted.session.refreshToken;
      this.expiresAt = persisted.session.expiresAt;
      this.currentCustomer = persisted.session.customer;

      try {
        // Refresh access token first if expired or within 5 min of expiry
        if (this.isNearExpiry()) {
          const renewed = await this.renewJwtSession(true);
          if (!renewed) {
            this.adminBackupSession = null;
            this.setSession(null);
            return { status: 'none' };
          }
          this.touchActivity(true);
          return {
            status: 'restored',
            session: renewed,
            impersonatingAdmin: this.adminBackupSession?.customer ?? null,
          };
        }

        // Verify access token & pull latest customer profile from /api/auth/me
        const headers = new Headers();
        headers.set('Authorization', `Bearer ${this.accessToken}`);
        const res = await safeFetch(apiUrl('/api/auth/me'), { headers });

        if (res.status === 401) {
          const renewed = await this.renewJwtSession(true);
          if (!renewed) {
            this.adminBackupSession = null;
            this.setSession(null);
            return { status: 'none' };
          }
          this.touchActivity(true);
          return {
            status: 'restored',
            session: renewed,
            impersonatingAdmin: this.adminBackupSession?.customer ?? null,
          };
        }

        if (!res.ok) {
          this.adminBackupSession = null;
          this.setSession(null);
          return { status: 'none' };
        }

        const data = await safeJson<{ customer: CustomerProfile; expiresAt: string | null }>(res);
        const restoredSession: AuthSession = {
          accessToken: this.accessToken!,
          refreshToken: this.refreshToken!,
          expiresAt: data.expiresAt || this.expiresAt!,
          customer: data.customer,
        };
        this.setSession(restoredSession);
        return {
          status: 'restored',
          session: restoredSession,
          impersonatingAdmin: this.adminBackupSession?.customer ?? null,
        };
      } catch {
        // Network temporarily unreachable while token is still within 24h inactivity window:
        // keep cached session hydrated so user isn't forcibly logged out by a transient network blip
        if (this.currentCustomer && this.accessToken && this.refreshToken && this.expiresAt) {
          return {
            status: 'restored',
            session: {
              accessToken: this.accessToken,
              refreshToken: this.refreshToken,
              expiresAt: this.expiresAt,
              customer: this.currentCustomer,
            },
            impersonatingAdmin: this.adminBackupSession?.customer ?? null,
          };
        }
        return { status: 'none' };
      }
    })().finally(() => {
      this.restorePromise = null;
    });

    return this.restorePromise;
  }

  async renewJwtSession(silent = false): Promise<AuthSession | null> {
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
      this.adminBackupSession = null;
      this.setSession(null);
      if (!silent) this.onUnauthorized?.();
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
    this.touchActivity();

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
      if (res.status === 401) {
        this.adminBackupSession = null;
        this.setSession(null);
        this.onUnauthorized?.();
      }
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
    this.adminBackupSession = null;
    this.setSession(data);
    return data;
  }

  async logout(): Promise<void> {
    const tokensToRevoke = [this.refreshToken, this.adminBackupSession?.refreshToken].filter(
      (t): t is string => Boolean(t)
    );
    this.adminBackupSession = null;
    this.setSession(null);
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
    this.currentCustomer = res.customer;
    this.persistCurrentState();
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
    productionCertificateFileName?: string | null;
    productionCertificateBase64?: string | null;
    productionCertificatePassphrase?: string;
    playgroundCertificateFileName?: string | null;
    playgroundCertificateBase64?: string | null;
    playgroundCertificatePassphrase?: string;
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
      productionCertificateFileName?: string | null;
      productionCertificateBase64?: string | null;
      productionCertificatePassphrase?: string;
      removeProductionCertificate?: boolean;
      playgroundCertificateFileName?: string | null;
      playgroundCertificateBase64?: string | null;
      playgroundCertificatePassphrase?: string;
      removePlaygroundCertificate?: boolean;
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
      productionCertificateFileName?: string | null;
      productionCertificateBase64?: string | null;
      productionCertificatePassphrase?: string;
      playgroundCertificateFileName?: string | null;
      playgroundCertificateBase64?: string | null;
      playgroundCertificatePassphrase?: string;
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
      productionCertificateFileName?: string | null;
      productionCertificateBase64?: string | null;
      productionCertificatePassphrase?: string;
      removeProductionCertificate?: boolean;
      playgroundCertificateFileName?: string | null;
      playgroundCertificateBase64?: string | null;
      playgroundCertificatePassphrase?: string;
      removePlaygroundCertificate?: boolean;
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

  async testEetConnection(
    registerId?: string | null,
    environment?: EetEnvironment
  ): Promise<EetConnectionTestResult> {
    return this.request<EetConnectionTestResult>('/api/eet/test-connection', {
      method: 'POST',
      body: JSON.stringify({
        registerId: registerId ?? undefined,
        environment,
      }),
    });
  }

  async checkServerHealth(timeoutMs = 4000): Promise<boolean> {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      networkStatusListener?.(false);
      return false;
    }
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      const res = await fetch(apiUrl('/api/health'), {
        method: 'GET',
        cache: 'no-store',
        signal: controller?.signal,
      });
      const reachable = res.ok;
      networkStatusListener?.(reachable);
      return reachable;
    } catch {
      networkStatusListener?.(false);
      return false;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async getOfflineCatalog(): Promise<OfflineCatalogSnapshot> {
    return this.request<OfflineCatalogSnapshot>('/api/offline/catalog');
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
    clientOfflineId?: string;
    offlineCreatedAt?: string;
    offlineReceiptNumber?: string;
    printedAt?: string;
    offlineSnapshot?: Omit<OfflineReceiptSnapshot, 'syncedToServerAt'>;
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
    if (filters.eetStatus && filters.eetStatus !== 'all') {
      qs.set('eetStatus', filters.eetStatus);
    }
    if (filters.printed && filters.printed !== 'all') {
      qs.set('printed', filters.printed);
    }
    if (filters.storno && filters.storno !== 'all') {
      qs.set('storno', filters.storno);
    }
    if (filters.dateFrom) {
      qs.set('dateFrom', filters.dateFrom);
    }
    if (filters.dateTo) {
      qs.set('dateTo', filters.dateTo);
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

  async getRevenueCalendar(year?: number): Promise<RevenueCalendarResponse> {
    const qs = new URLSearchParams();
    if (year !== undefined) qs.set('year', String(year));
    const query = qs.toString();
    return this.request<RevenueCalendarResponse>(
      `/api/admin/revenue-calendar${query ? `?${query}` : ''}`
    );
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

  async resendAllPendingEet(): Promise<{
    totalPending: number;
    sentCount: number;
    expiredCount: number;
  }> {
    return this.request('/api/receipts/resend-all-eet', { method: 'POST' });
  }

  async getEetCommunications(params?: {
    outcome?: EetCommunicationOutcomeFilter;
    environment?: EetEnvironmentFilter;
    q?: string;
    limit?: number;
    offset?: number;
  }): Promise<EetCommunicationsResponse> {
    const qs = new URLSearchParams({
      limit: String(params?.limit ?? 50),
      offset: String(params?.offset ?? 0),
    });
    if (params?.outcome && params.outcome !== 'all') {
      qs.set('outcome', params.outcome);
    }
    if (params?.environment && params.environment !== 'all') {
      qs.set('environment', params.environment);
    }
    if (params?.q && params.q.trim()) {
      qs.set('q', params.q.trim());
    }
    return this.request(`/api/eet/communications?${qs}`);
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
      filterSuffixParts.push(
        filters.eetEnvironment === 'production'
          ? 'ostre'
          : filters.eetEnvironment === 'none'
            ? 'bez-eet'
            : 'test'
      );
    }
    if (filters?.eetStatus && filters.eetStatus !== 'all') {
      filterSuffixParts.push(filters.eetStatus);
    }
    if (filters?.printed && filters.printed !== 'all') {
      filterSuffixParts.push(filters.printed === 'printed' ? 'tisteno' : 'netisteno');
    }
    if (filters?.storno && filters.storno !== 'all') {
      filterSuffixParts.push(
        filters.storno === 'stornoed'
          ? 'stornovane'
          : filters.storno === 'storno_doc'
            ? 'storno-doklady'
            : 'nestornovane'
      );
    }
    const periodPart =
      filters?.dateFrom && filters?.dateTo
        ? filters.dateFrom === filters.dateTo
          ? filters.dateFrom
          : `${filters.dateFrom}_${filters.dateTo}`
        : `${fromMonth}${toMonth !== fromMonth ? `_${toMonth}` : ''}`;
    const filterSuffix = filterSuffixParts.length > 0 ? `-${filterSuffixParts.join('-')}` : '';
    a.download = `trhkasa-ucetnictvi-${periodPart}${filterSuffix}.xlsx`;
    a.style.display = 'none';
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    window.setTimeout(() => {
      a.remove();
      URL.revokeObjectURL(url);
    }, 60_000);
  }
}

export const apiClient = new ApiClient();
