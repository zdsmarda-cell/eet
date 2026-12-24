import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import type {
  CartItem,
  CustomerProfile,
  EetCommunicationOutcomeFilter,
  EetEnvironment,
  EetEnvironmentFilter,
  EetStatusFilter,
  OfflineReceiptSnapshot,
  PaymentMethod,
  ProductItem,
  ReceiptDetail,
  ReceiptFilters,
  VatRate,
} from '../src/types.ts';
import {
  ACCESS_TOKEN_TTL_SECONDS,
  REFRESH_TOKEN_TTL_SECONDS,
  requireAuth,
  signJwt,
  verifyJwt,
  verifyPassword,
  type AuthenticatedRequest,
} from './auth.ts';
import {
  isValidSwiftBic,
  isValidVariableSymbolForDate,
  normalizeBankAccountInput,
  normalizeSwiftBic,
  toCzechIban,
} from './bankAccount.ts';
import type { RuntimeConfig } from './config.ts';
import type { DataStore } from './dataStore.ts';
import { parseRegisterCertificate } from './eetCrypto.ts';
import {
  buildQrPayloadsServer,
  calculateVatBreakdownServer,
  isReceiptEetExpired,
  markReceiptEetExpired,
  processServerEetSubmission,
  testEetConnection,
} from './eetEngine.ts';
import { generateAccountingExcelBuffer } from './excelExport.ts';
import {
  buildServerReceiptEscPos,
  buildServerTestSlipEscPos,
  sendEscPosToWifiPrinter,
  validateWifiPrinterTarget,
} from './wifiPrinter.ts';

function parseVatRate(val: unknown): VatRate | null {
  const n = Number(val);
  if (n === 0 || n === 12 || n === 21) return n;
  return null;
}

function parsePaymentMethod(val: unknown): PaymentMethod {
  if (val === 'qr' || val === 'card' || val === 'cash') return val;
  return 'cash';
}

function isValidMonth(val: string): boolean {
  return /^\d{4}-\d{2}$/.test(val);
}

function isValidDate(val: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(val);
}

const VALID_EET_STATUS_FILTERS: ReadonlySet<EetStatusFilter> = new Set([
  'all',
  'sent_immediate',
  'sent_delayed',
  'pending_offline',
  'expired_offline',
  'not_registered',
]);

function parseReceiptFiltersQuery(query: Request['query']): ReceiptFilters {
  const rawPayment = typeof query.paymentMethod === 'string' ? query.paymentMethod : 'all';
  const rawEnv = typeof query.eetEnvironment === 'string' ? query.eetEnvironment : 'all';
  const rawStatus = typeof query.eetStatus === 'string' ? query.eetStatus : 'all';
  const rawPrinted = typeof query.printed === 'string' ? query.printed : 'all';
  const rawStorno = typeof query.storno === 'string' ? query.storno : 'all';
  const rawDateFrom =
    typeof query.dateFrom === 'string' && isValidDate(query.dateFrom) ? query.dateFrom : '';
  const rawDateTo =
    typeof query.dateTo === 'string' && isValidDate(query.dateTo) ? query.dateTo : '';

  let dateFrom = rawDateFrom;
  let dateTo = rawDateTo;
  if (dateFrom && dateTo && dateFrom > dateTo) {
    [dateFrom, dateTo] = [dateTo, dateFrom];
  }

  return {
    paymentMethod: rawPayment === 'cash' || rawPayment === 'qr' ? rawPayment : 'all',
    eetEnvironment:
      rawEnv === 'playground' || rawEnv === 'production' || rawEnv === 'none' ? rawEnv : 'all',
    eetStatus: VALID_EET_STATUS_FILTERS.has(rawStatus as EetStatusFilter)
      ? (rawStatus as EetStatusFilter)
      : 'all',
    printed: rawPrinted === 'printed' || rawPrinted === 'unprinted' ? rawPrinted : 'all',
    storno:
      rawStorno === 'active' || rawStorno === 'stornoed' || rawStorno === 'storno_doc'
        ? rawStorno
        : 'all',
    dateFrom,
    dateTo,
  };
}

function validateOptionalBankAccountServer(raw: unknown): { value?: string; error?: string } {
  if (raw === undefined) return {};
  if (typeof raw !== 'string') {
    return { error: 'Neplatný formát čísla účtu.' };
  }
  const normalized = normalizeBankAccountInput(raw).slice(0, 64);
  if (!normalized) return { value: '' };
  if (!toCzechIban(normalized)) {
    return {
      error:
        'Zadejte platné české číslo účtu (např. 19-2000145399/0800) nebo platný český IBAN (CZ + 22 číslic).',
    };
  }
  return { value: normalized };
}

function validateOptionalSwiftServer(raw: unknown): { value?: string; error?: string } {
  if (raw === undefined) return {};
  if (typeof raw !== 'string') {
    return { error: 'Neplatný formát SWIFT / BIC kódu.' };
  }
  const normalized = normalizeSwiftBic(raw).slice(0, 16);
  if (!normalized) return { value: '' };
  if (!isValidSwiftBic(normalized)) {
    return {
      error: 'Zadejte platný SWIFT / BIC kód banky (8 nebo 11 znaků, např. GIBACZPX).',
    };
  }
  return { value: normalized };
}

interface ParsedDualCertificatesInput {
  error?: string;
  productionCertificateFileName?: string;
  productionCertificateBase64?: string;
  productionCertificatePassphrase?: string;
  removeProductionCertificate: boolean;
  playgroundCertificateFileName?: string;
  playgroundCertificateBase64?: string;
  playgroundCertificatePassphrase?: string;
  removePlaygroundCertificate: boolean;
}

function parseDualRegisterCertificatesBody(body: Record<string, unknown>): ParsedDualCertificatesInput {
  const productionCertificateFileName =
    typeof body.productionCertificateFileName === 'string'
      ? body.productionCertificateFileName
      : typeof body.certificateFileName === 'string'
        ? body.certificateFileName
        : undefined;
  const productionCertificateBase64 =
    typeof body.productionCertificateBase64 === 'string'
      ? body.productionCertificateBase64
      : typeof body.certificateBase64 === 'string'
        ? body.certificateBase64
        : undefined;
  const productionCertificatePassphrase =
    typeof body.productionCertificatePassphrase === 'string'
      ? body.productionCertificatePassphrase
      : typeof body.certificatePassphrase === 'string'
        ? body.certificatePassphrase
        : undefined;
  const removeProductionCertificate = Boolean(
    body.removeProductionCertificate ?? body.removeCertificate
  );

  const playgroundCertificateFileName =
    typeof body.playgroundCertificateFileName === 'string'
      ? body.playgroundCertificateFileName
      : undefined;
  const playgroundCertificateBase64 =
    typeof body.playgroundCertificateBase64 === 'string'
      ? body.playgroundCertificateBase64
      : undefined;
  const playgroundCertificatePassphrase =
    typeof body.playgroundCertificatePassphrase === 'string'
      ? body.playgroundCertificatePassphrase
      : undefined;
  const removePlaygroundCertificate = Boolean(body.removePlaygroundCertificate);

  if (productionCertificateBase64 && productionCertificateBase64.length > 1_500_000) {
    return {
      error: 'Ostrý certifikát je příliš velký (max 1 MB).',
      removeProductionCertificate: false,
      removePlaygroundCertificate: false,
    };
  }
  if (productionCertificateBase64 && productionCertificateBase64.length > 0) {
    try {
      parseRegisterCertificate(productionCertificateBase64, productionCertificatePassphrase ?? '');
    } catch (err) {
      return {
        error: `Ostrý certifikát: ${
          err instanceof Error
            ? err.message
            : 'Neplatný certifikát nebo nesprávné heslo k certifikátu.'
        }`,
        removeProductionCertificate: false,
        removePlaygroundCertificate: false,
      };
    }
  }

  if (playgroundCertificateBase64 && playgroundCertificateBase64.length > 1_500_000) {
    return {
      error: 'Testovací certifikát je příliš velký (max 1 MB).',
      removeProductionCertificate: false,
      removePlaygroundCertificate: false,
    };
  }
  if (playgroundCertificateBase64 && playgroundCertificateBase64.length > 0) {
    try {
      parseRegisterCertificate(playgroundCertificateBase64, playgroundCertificatePassphrase ?? '');
    } catch (err) {
      return {
        error: `Testovací certifikát: ${
          err instanceof Error
            ? err.message
            : 'Neplatný certifikát nebo nesprávné heslo k certifikátu.'
        }`,
        removeProductionCertificate: false,
        removePlaygroundCertificate: false,
      };
    }
  }

  return {
    productionCertificateFileName,
    productionCertificateBase64,
    productionCertificatePassphrase,
    removeProductionCertificate,
    playgroundCertificateFileName,
    playgroundCertificateBase64,
    playgroundCertificatePassphrase,
    removePlaygroundCertificate,
  };
}

function isDuplicateKeyError(err: unknown): boolean {
  const e = err as { code?: string; errno?: number } | null;
  return e?.code === 'ER_DUP_ENTRY' || e?.errno === 1062;
}

type AsyncHandler = (req: AuthenticatedRequest, res: Response, next: NextFunction) => Promise<void>;

function asyncRoute(fn: AsyncHandler) {
  return (req: Request, res: Response, next: NextFunction) => {
    void fn(req as AuthenticatedRequest, res, next).catch(next);
  };
}

export function createApiApp(store: DataStore, config: RuntimeConfig): Express {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(express.json({ limit: '4mb' }));

  // CORS for split FE / BE production deployment
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin) {
      const allowed =
        config.corsOrigins.length === 0 ||
        config.corsOrigins.includes('*') ||
        config.corsOrigins.includes(origin);
      if (allowed) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,DELETE,OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Authorization,Content-Type');
        res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition');
      }
    }
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  async function issueSessionTokens(customer: CustomerProfile) {
    const access = signJwt({
      sub: customer.id,
      email: customer.email,
      role: customer.role,
      type: 'access',
      ttlSeconds: ACCESS_TOKEN_TTL_SECONDS,
    });

    const refresh = signJwt({
      sub: customer.id,
      email: customer.email,
      role: customer.role,
      type: 'refresh',
      ttlSeconds: REFRESH_TOKEN_TTL_SECONDS,
    });

    await store.saveRefreshToken({
      tokenId: refresh.payload.jti,
      customerId: customer.id,
      token: refresh.token,
      expiresAt: new Date(refresh.payload.exp * 1000).toISOString(),
    });

    return {
      accessToken: access.token,
      refreshToken: refresh.token,
      expiresAt: new Date(access.payload.exp * 1000).toISOString(),
      customer,
    };
  }

  const requireAdmin = asyncRoute(async (req, res, next) => {
    const actor = await store.getCustomerProfile(req.customerId!);
    if (!actor || actor.role !== 'admin') {
      res.status(403).json({ error: 'Tato akce vyžaduje oprávnění administrátora (role admin).' });
      return;
    }
    req.customerRole = 'admin';
    next();
  });

  function extractCustomerSettingsPatch(
    body: Record<string, unknown>
  ): Partial<Omit<CustomerProfile, 'id' | 'email' | 'role' | 'createdAt'>> {
    const patch: Partial<Omit<CustomerProfile, 'id' | 'email' | 'role' | 'createdAt'>> = {};
    if (typeof body.stallName === 'string') patch.stallName = body.stallName.trim().slice(0, 160);
    if (typeof body.ownerName === 'string') patch.ownerName = body.ownerName.trim().slice(0, 160);
    if (typeof body.street === 'string') patch.street = body.street.trim().slice(0, 160);
    if (typeof body.houseNumber === 'string')
      patch.houseNumber = body.houseNumber.trim().slice(0, 32);
    if (typeof body.postalCode === 'string')
      patch.postalCode = body.postalCode.trim().slice(0, 16);
    if (typeof body.city === 'string') patch.city = body.city.trim().slice(0, 120);
    if (typeof body.ico === 'string') patch.ico = body.ico.trim().slice(0, 20);
    if (typeof body.dic === 'string') patch.dic = body.dic.trim().slice(0, 24);
    if (typeof body.isVatPayer === 'boolean') patch.isVatPayer = body.isVatPayer;
    if (typeof body.eetEnabled === 'boolean') patch.eetEnabled = body.eetEnabled;
    if (body.eetEnvironment === 'playground' || body.eetEnvironment === 'production') {
      patch.eetEnvironment = body.eetEnvironment;
    }
    if (body.eetMode === 'regular' || body.eetMode === 'simplified') patch.eetMode = body.eetMode;
    if (typeof body.eetCustomUrl === 'string')
      patch.eetCustomUrl = body.eetCustomUrl.trim().slice(0, 512);
    if (typeof body.simulateOffline === 'boolean') patch.simulateOffline = body.simulateOffline;
    if (typeof body.activeRegisterId === 'string' || body.activeRegisterId === null) {
      patch.activeRegisterId = body.activeRegisterId;
    }
    if (typeof body.iban === 'string') {
      patch.iban = normalizeBankAccountInput(body.iban).slice(0, 40);
    }
    if (typeof body.bankSwift === 'string') {
      patch.bankSwift = normalizeSwiftBic(body.bankSwift).slice(0, 16);
    }
    if (
      body.receiptQrMode === 'eet' ||
      body.receiptQrMode === 'spayd' ||
      body.receiptQrMode === 'both'
    ) {
      patch.receiptQrMode = body.receiptQrMode;
    }
    if (typeof body.receiptFooter === 'string')
      patch.receiptFooter = body.receiptFooter.slice(0, 255);
    if (body.paperWidth === 58 || body.paperWidth === 80) patch.paperWidth = body.paperWidth;
    if (
      body.diacriticsMode === 'ascii' ||
      body.diacriticsMode === 'cp852' ||
      body.diacriticsMode === 'utf8'
    ) {
      patch.diacriticsMode = body.diacriticsMode;
    }
    if (typeof body.autoPrintOnSale === 'boolean') patch.autoPrintOnSale = body.autoPrintOnSale;
    if (
      body.wifiPrinterMode === 'browser' ||
      body.wifiPrinterMode === 'tcp' ||
      body.wifiPrinterMode === 'virtual' ||
      body.wifiPrinterMode === 'epson_epos'
    ) {
      patch.wifiPrinterMode = body.wifiPrinterMode;
    }
    if (typeof body.wifiPrinterHost === 'string') {
      patch.wifiPrinterHost = body.wifiPrinterHost.trim().slice(0, 120);
    }
    if (body.wifiPrinterPort !== undefined && body.wifiPrinterPort !== '') {
      const portNum = Math.round(Number(body.wifiPrinterPort));
      if (Number.isFinite(portNum) && portNum >= 1 && portNum <= 65535) {
        patch.wifiPrinterPort = portNum;
      }
    }
    return patch;
  }

  // ---- Health Check & App Version ----

  const serverBootBuildId = new Date().toISOString();

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      storage: store.backendName,
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/api/version', (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    let buildId = serverBootBuildId;
    try {
      const versionPath = path.resolve(process.cwd(), 'dist', 'version.json');
      if (fs.existsSync(versionPath)) {
        const parsed = JSON.parse(fs.readFileSync(versionPath, 'utf8')) as { buildId?: string };
        if (parsed.buildId && typeof parsed.buildId === 'string') {
          buildId = parsed.buildId;
        }
      }
    } catch {
      // fallback to serverBootBuildId
    }
    res.json({ buildId });
  });

  // ---- Public Auth Routes ----

  app.post(
    '/api/auth/login',
    asyncRoute(async (req, res) => {
      const email = typeof req.body?.email === 'string' ? req.body.email.trim() : '';
      const password = typeof req.body?.password === 'string' ? req.body.password : '';

      if (!email || !password) {
        res.status(400).json({ error: 'Zadejte e-mail i heslo.' });
        return;
      }

      const stored = await store.findCustomerByEmail(email);
      if (!stored || !verifyPassword(password, stored.passwordHash)) {
        res.status(401).json({ error: 'Neplatný e-mail nebo heslo.' });
        return;
      }

      await store.recordCustomerLogin(stored.id);
      const profile = await store.getCustomerProfile(stored.id);
      if (!profile) {
        res.status(401).json({ error: 'Zákaznický účet nebyl nalezen.' });
        return;
      }
      res.json(await issueSessionTokens(profile));
    })
  );

  app.post('/api/auth/register', (_req, res) => {
    res.status(403).json({
      error: 'Veřejná registrace je vypnuta. Nové uživatele může vytvářet pouze administrátor.',
    });
  });

  app.post(
    '/api/auth/refresh',
    asyncRoute(async (req, res) => {
      const refreshToken =
        typeof req.body?.refreshToken === 'string' ? req.body.refreshToken.trim() : '';
      if (!refreshToken) {
        res.status(400).json({ error: 'Chybí obnovovací token.' });
        return;
      }

      const payload = verifyJwt(refreshToken, 'refresh');
      if (!payload) {
        res.status(401).json({ error: 'Obnovovací token je neplatný nebo vypršel.' });
        return;
      }

      const consumed = await store.verifyAndConsumeRefreshToken(payload.jti, refreshToken);
      if (!consumed) {
        res.status(401).json({ error: 'Obnovovací token byl již použit nebo odvolán.' });
        return;
      }

      const profile = await store.getCustomerProfile(payload.sub);
      if (!profile) {
        res.status(401).json({ error: 'Zákaznický účet nebyl nalezen.' });
        return;
      }

      res.json(await issueSessionTokens(profile));
    })
  );

  app.post(
    '/api/auth/logout',
    asyncRoute(async (req, res) => {
      const refreshToken =
        typeof req.body?.refreshToken === 'string' ? req.body.refreshToken.trim() : '';
      if (refreshToken) {
        const payload = verifyJwt(refreshToken, 'refresh');
        if (payload) await store.revokeRefreshToken(payload.jti);
      }
      res.json({ ok: true });
    })
  );

  // ---- Protected Customer & Settings Routes ----

  app.get(
    '/api/auth/me',
    requireAuth,
    asyncRoute(async (req, res) => {
      const profile = await store.getCustomerProfile(req.customerId!);
      if (!profile) {
        res.status(404).json({ error: 'Zákazník nenalezen.' });
        return;
      }
      res.json({
        customer: profile,
        expiresAt: req.tokenExp ? new Date(req.tokenExp * 1000).toISOString() : null,
      });
    })
  );

  app.patch(
    '/api/customer/settings',
    requireAuth,
    asyncRoute(async (req, res) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const ibanCheck = validateOptionalBankAccountServer(body.iban);
      if (ibanCheck.error) {
        res.status(400).json({ error: ibanCheck.error });
        return;
      }
      const swiftCheck = validateOptionalSwiftServer(body.bankSwift);
      if (swiftCheck.error) {
        res.status(400).json({ error: swiftCheck.error });
        return;
      }
      const patch = extractCustomerSettingsPatch(body);
      const updated = await store.updateCustomerProfile(req.customerId!, patch);
      if (!updated) {
        res.status(404).json({ error: 'Zákazník nenalezen.' });
        return;
      }
      res.json({ customer: updated });
    })
  );

  // ---- Admin-Only User Management (RBAC: role === 'admin') ----

  app.get(
    '/api/admin/users',
    requireAuth,
    requireAdmin,
    asyncRoute(async (_req, res) => {
      const users = await store.listCustomers();
      res.json({ users });
    })
  );

  app.post(
    '/api/admin/users',
    requireAuth,
    requireAdmin,
    asyncRoute(async (req, res) => {
      const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      const role = req.body?.role === 'admin' ? 'admin' : 'user';
      const stallName = typeof req.body?.stallName === 'string' ? req.body.stallName.trim() : '';
      const ownerName = typeof req.body?.ownerName === 'string' ? req.body.ownerName.trim() : '';
      const street = typeof req.body?.street === 'string' ? req.body.street.trim() : '';
      const houseNumber =
        typeof req.body?.houseNumber === 'string' ? req.body.houseNumber.trim() : '';
      const postalCode =
        typeof req.body?.postalCode === 'string' ? req.body.postalCode.trim() : '';
      const city = typeof req.body?.city === 'string' ? req.body.city.trim() : '';
      const ico = typeof req.body?.ico === 'string' ? req.body.ico.trim() : '';
      const dic = typeof req.body?.dic === 'string' ? req.body.dic.trim() : '';
      const isVatPayer = Boolean(req.body?.isVatPayer);
      const eetEnvironment =
        req.body?.eetEnvironment === 'production' ? 'production' : 'playground';

      if (!email || !email.includes('@') || email.length > 180) {
        res.status(400).json({ error: 'Zadejte platný e-mail uživatele.' });
        return;
      }
      if (password.length < 5) {
        res.status(400).json({ error: 'Heslo musí mít alespoň 5 znaků.' });
        return;
      }
      if (!stallName) {
        res.status(400).json({ error: 'Zadejte název společnosti / provozovny.' });
        return;
      }
      if (!ico) {
        res.status(400).json({ error: 'Zadejte IČ společnosti.' });
        return;
      }
      if (await store.findCustomerByEmail(email)) {
        res.status(409).json({ error: 'Uživatel s tímto e-mailem již existuje.' });
        return;
      }

      const user = await store.createCustomer({
        email,
        password,
        role,
        stallName,
        ownerName,
        street,
        houseNumber,
        postalCode,
        city,
        ico,
        dic,
        isVatPayer,
        eetEnvironment,
      });
      res.status(201).json({
        user: {
          ...user,
          registersCount: 1,
          receiptsWithEetCount: 0,
          receiptsWithoutEetCount: 0,
          printedReceiptsCount: 0,
        },
      });
    })
  );

  app.patch(
    '/api/admin/users/:id',
    requireAuth,
    requireAdmin,
    asyncRoute(async (req, res) => {
      const targetId = String(req.params.id);
      const existing = await store.getCustomerProfile(targetId);
      if (!existing) {
        res.status(404).json({ error: 'Uživatel nebyl nalezen.' });
        return;
      }

      const body = (req.body ?? {}) as Record<string, unknown>;
      const ibanCheck = validateOptionalBankAccountServer(body.iban);
      if (ibanCheck.error) {
        res.status(400).json({ error: ibanCheck.error });
        return;
      }
      const swiftCheck = validateOptionalSwiftServer(body.bankSwift);
      if (swiftCheck.error) {
        res.status(400).json({ error: swiftCheck.error });
        return;
      }
      const patch: Partial<Omit<CustomerProfile, 'id' | 'createdAt'>> & { password?: string } =
        extractCustomerSettingsPatch(body);

      if (typeof body.email === 'string' && body.email.trim()) {
        const cleanEmail = body.email.trim().toLowerCase();
        if (!cleanEmail.includes('@') || cleanEmail.length > 180) {
          res.status(400).json({ error: 'Zadejte platný e-mail.' });
          return;
        }
        const byEmail = await store.findCustomerByEmail(cleanEmail);
        if (byEmail && byEmail.id !== targetId) {
          res.status(409).json({ error: 'Tento e-mail již používá jiný účet.' });
          return;
        }
        patch.email = cleanEmail;
      }

      if (body.role === 'admin' || body.role === 'user') {
        if (existing.role === 'admin' && body.role === 'user') {
          const adminsCount = await store.countAdmins();
          if (adminsCount <= 1) {
            res.status(400).json({ error: 'Nelze odebrat roli poslednímu administrátorovi.' });
            return;
          }
        }
        patch.role = body.role;
      }

      if (typeof body.password === 'string' && body.password.length > 0) {
        if (body.password.length < 5) {
          res.status(400).json({ error: 'Nové heslo musí mít alespoň 5 znaků.' });
          return;
        }
        patch.password = body.password;
      }

      const updated = await store.updateCustomerByAdmin(targetId, patch);
      if (!updated) {
        res.status(404).json({ error: 'Uživatel nebyl nalezen.' });
        return;
      }
      const allUsers = await store.listCustomers();
      const enriched = allUsers.find((u) => u.id === targetId);
      res.json({
        user: enriched ?? {
          ...updated,
          registersCount: (await store.listRegisters(targetId)).length,
          receiptsWithEetCount: 0,
          receiptsWithoutEetCount: 0,
          printedReceiptsCount: 0,
        },
      });
    })
  );

  // Admin-only profile switch (impersonation): allows admin to enter a customer's full workspace
  app.post(
    '/api/admin/impersonate/:id',
    requireAuth,
    requireAdmin,
    asyncRoute(async (req, res) => {
      const targetId = String(req.params.id);
      const targetProfile = await store.getCustomerProfile(targetId);
      if (!targetProfile) {
        res.status(404).json({ error: 'Zákazník nebyl nalezen.' });
        return;
      }
      res.json(await issueSessionTokens(targetProfile));
    })
  );

  app.delete(
    '/api/admin/users/:id',
    requireAuth,
    requireAdmin,
    asyncRoute(async (req, res) => {
      const targetId = String(req.params.id);
      if (targetId === req.customerId) {
        res.status(400).json({ error: 'Nelze smazat vlastní přihlášený účet.' });
        return;
      }
      const existing = await store.getCustomerProfile(targetId);
      if (!existing) {
        res.status(404).json({ error: 'Uživatel nebyl nalezen.' });
        return;
      }
      if (existing.role === 'admin' && (await store.countAdmins()) <= 1) {
        res.status(400).json({ error: 'Nelze smazat posledního administrátora.' });
        return;
      }
      await store.deleteCustomer(targetId);
      res.json({ ok: true });
    })
  );

  app.get(
    '/api/admin/users/:id/registers',
    requireAuth,
    requireAdmin,
    asyncRoute(async (req, res) => {
      const targetId = String(req.params.id);
      const existing = await store.getCustomerProfile(targetId);
      if (!existing) {
        res.status(404).json({ error: 'Uživatel nebyl nalezen.' });
        return;
      }
      res.json({ registers: await store.listRegisters(targetId) });
    })
  );

  app.post(
    '/api/admin/users/:id/registers',
    requireAuth,
    requireAdmin,
    asyncRoute(async (req, res) => {
      const targetId = String(req.params.id);
      if (!(await store.getCustomerProfile(targetId))) {
        res.status(404).json({ error: 'Uživatel nebyl nalezen.' });
        return;
      }
      const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
      const idProvoz = typeof req.body?.idProvoz === 'string' ? req.body.idProvoz.trim() : '11';
      const idPokl = typeof req.body?.idPokl === 'string' ? req.body.idPokl.trim() : 'POKL-01';
      const bankCheck = validateOptionalBankAccountServer(req.body?.bankAccount);
      const swiftCheck = validateOptionalSwiftServer(req.body?.bankSwift);
      const certsCheck = parseDualRegisterCertificatesBody(req.body ?? {});

      if (!name || name.length > 160) {
        res.status(400).json({ error: 'Zadejte název pokladny.' });
        return;
      }
      if (bankCheck.error) {
        res.status(400).json({ error: bankCheck.error });
        return;
      }
      if (swiftCheck.error) {
        res.status(400).json({ error: swiftCheck.error });
        return;
      }
      if (certsCheck.error) {
        res.status(400).json({ error: certsCheck.error });
        return;
      }

      const register = await store.createRegister({
        customerId: targetId,
        name,
        idProvoz,
        idPokl,
        bankAccount: bankCheck.value ?? '',
        bankSwift: swiftCheck.value ?? '',
        productionCertificateFileName: certsCheck.productionCertificateFileName ?? null,
        productionCertificateBase64: certsCheck.productionCertificateBase64 ?? null,
        productionCertificatePassphrase: certsCheck.productionCertificatePassphrase ?? '',
        playgroundCertificateFileName: certsCheck.playgroundCertificateFileName ?? null,
        playgroundCertificateBase64: certsCheck.playgroundCertificateBase64 ?? null,
        playgroundCertificatePassphrase: certsCheck.playgroundCertificatePassphrase ?? '',
      });
      res.status(201).json({ register });
    })
  );

  app.patch(
    '/api/admin/users/:id/registers/:registerId',
    requireAuth,
    requireAdmin,
    asyncRoute(async (req, res) => {
      const targetId = String(req.params.id);
      const registerId = String(req.params.registerId);
      const body = req.body ?? {};
      const bankCheck = validateOptionalBankAccountServer(body.bankAccount);
      if (bankCheck.error) {
        res.status(400).json({ error: bankCheck.error });
        return;
      }
      const swiftCheck = validateOptionalSwiftServer(body.bankSwift);
      if (swiftCheck.error) {
        res.status(400).json({ error: swiftCheck.error });
        return;
      }
      const certsCheck = parseDualRegisterCertificatesBody(body);
      if (certsCheck.error) {
        res.status(400).json({ error: certsCheck.error });
        return;
      }

      const updated = await store.updateRegister(targetId, registerId, {
        name: typeof body.name === 'string' ? body.name : undefined,
        idProvoz: typeof body.idProvoz === 'string' ? body.idProvoz : undefined,
        idPokl: typeof body.idPokl === 'string' ? body.idPokl : undefined,
        bankAccount: bankCheck.value,
        bankSwift: swiftCheck.value,
        active: typeof body.active === 'boolean' ? body.active : undefined,
        productionCertificateFileName: certsCheck.productionCertificateFileName,
        productionCertificateBase64: certsCheck.productionCertificateBase64,
        productionCertificatePassphrase: certsCheck.productionCertificatePassphrase,
        removeProductionCertificate: certsCheck.removeProductionCertificate,
        playgroundCertificateFileName: certsCheck.playgroundCertificateFileName,
        playgroundCertificateBase64: certsCheck.playgroundCertificateBase64,
        playgroundCertificatePassphrase: certsCheck.playgroundCertificatePassphrase,
        removePlaygroundCertificate: certsCheck.removePlaygroundCertificate,
      });

      if (!updated) {
        res.status(404).json({ error: 'Pokladna nebyla nalezena.' });
        return;
      }
      res.json({ register: updated });
    })
  );

  app.delete(
    '/api/admin/users/:id/registers/:registerId',
    requireAuth,
    requireAdmin,
    asyncRoute(async (req, res) => {
      const ok = await store.deleteRegister(String(req.params.id), String(req.params.registerId));
      if (!ok) {
        res.status(404).json({ error: 'Pokladna nebyla nalezena.' });
        return;
      }
      res.json({ ok: true });
    })
  );

  // ---- Multi-Register Management & EET Certificates ----

  app.get(
    '/api/registers',
    requireAuth,
    asyncRoute(async (req, res) => {
      const registers = await store.listRegisters(req.customerId!);
      res.json({ registers });
    })
  );

  app.post(
    '/api/registers',
    requireAuth,
    asyncRoute(async (req, res) => {
      const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
      const idProvoz = typeof req.body?.idProvoz === 'string' ? req.body.idProvoz.trim() : '11';
      const idPokl = typeof req.body?.idPokl === 'string' ? req.body.idPokl.trim() : 'POKL-01';
      const bankCheck = validateOptionalBankAccountServer(req.body?.bankAccount);
      const swiftCheck = validateOptionalSwiftServer(req.body?.bankSwift);
      const certsCheck = parseDualRegisterCertificatesBody(req.body ?? {});

      if (!name || name.length > 160) {
        res.status(400).json({ error: 'Zadejte název pokladny.' });
        return;
      }
      if (bankCheck.error) {
        res.status(400).json({ error: bankCheck.error });
        return;
      }
      if (swiftCheck.error) {
        res.status(400).json({ error: swiftCheck.error });
        return;
      }
      if (certsCheck.error) {
        res.status(400).json({ error: certsCheck.error });
        return;
      }

      const register = await store.createRegister({
        customerId: req.customerId!,
        name,
        idProvoz,
        idPokl,
        bankAccount: bankCheck.value ?? '',
        bankSwift: swiftCheck.value ?? '',
        productionCertificateFileName: certsCheck.productionCertificateFileName ?? null,
        productionCertificateBase64: certsCheck.productionCertificateBase64 ?? null,
        productionCertificatePassphrase: certsCheck.productionCertificatePassphrase ?? '',
        playgroundCertificateFileName: certsCheck.playgroundCertificateFileName ?? null,
        playgroundCertificateBase64: certsCheck.playgroundCertificateBase64 ?? null,
        playgroundCertificatePassphrase: certsCheck.playgroundCertificatePassphrase ?? '',
      });
      res.status(201).json({ register });
    })
  );

  app.patch(
    '/api/registers/:id',
    requireAuth,
    asyncRoute(async (req, res) => {
      const body = req.body ?? {};
      const bankCheck = validateOptionalBankAccountServer(body.bankAccount);
      if (bankCheck.error) {
        res.status(400).json({ error: bankCheck.error });
        return;
      }
      const swiftCheck = validateOptionalSwiftServer(body.bankSwift);
      if (swiftCheck.error) {
        res.status(400).json({ error: swiftCheck.error });
        return;
      }
      const certsCheck = parseDualRegisterCertificatesBody(body);
      if (certsCheck.error) {
        res.status(400).json({ error: certsCheck.error });
        return;
      }

      const updated = await store.updateRegister(req.customerId!, String(req.params.id), {
        name: typeof body.name === 'string' ? body.name : undefined,
        idProvoz: typeof body.idProvoz === 'string' ? body.idProvoz : undefined,
        idPokl: typeof body.idPokl === 'string' ? body.idPokl : undefined,
        bankAccount: bankCheck.value,
        bankSwift: swiftCheck.value,
        active: typeof body.active === 'boolean' ? body.active : undefined,
        productionCertificateFileName: certsCheck.productionCertificateFileName,
        productionCertificateBase64: certsCheck.productionCertificateBase64,
        productionCertificatePassphrase: certsCheck.productionCertificatePassphrase,
        removeProductionCertificate: certsCheck.removeProductionCertificate,
        playgroundCertificateFileName: certsCheck.playgroundCertificateFileName,
        playgroundCertificateBase64: certsCheck.playgroundCertificateBase64,
        playgroundCertificatePassphrase: certsCheck.playgroundCertificatePassphrase,
        removePlaygroundCertificate: certsCheck.removePlaygroundCertificate,
      });

      if (!updated) {
        res.status(404).json({ error: 'Pokladna nebyla nalezena.' });
        return;
      }
      res.json({ register: updated });
    })
  );

  app.delete(
    '/api/registers/:id',
    requireAuth,
    asyncRoute(async (req, res) => {
      const ok = await store.deleteRegister(req.customerId!, String(req.params.id));
      if (!ok) {
        res.status(404).json({ error: 'Pokladna nebyla nalezena.' });
        return;
      }
      res.json({ ok: true });
    })
  );

  // Live EET 2.0 (v4.1) connection verification test (overeni="true")
  app.post(
    '/api/eet/test-connection',
    requireAuth,
    asyncRoute(async (req, res) => {
      const customer = await store.getCustomerProfile(req.customerId!);
      if (!customer) {
        res.status(404).json({ error: 'Zákazník nenalezen.' });
        return;
      }
      const requestedRegisterId =
        typeof req.body?.registerId === 'string' ? req.body.registerId : customer.activeRegisterId;
      const targetEnv: EetEnvironment =
        req.body?.environment === 'production' || req.body?.environment === 'playground'
          ? req.body.environment
          : customer.eetEnvironment;
      const register = await store.getRegisterForSale(customer.id, requestedRegisterId);
      const certificateSecret = await store.getRegisterCertificateSecret(
        customer.id,
        register.id,
        targetEnv
      );
      const result = await testEetConnection({
        customer,
        register,
        certificateSecret,
        environmentOverride: targetEnv,
      });
      res.json(result);
    })
  );

  // ---- Lazy-Loaded Categories & Products ----

  app.get(
    '/api/categories',
    requireAuth,
    asyncRoute(async (req, res) => {
      const includeInactive = req.query.includeInactive === 'true';
      res.json({ categories: await store.listCategories(req.customerId!, includeInactive) });
    })
  );

  app.post(
    '/api/categories',
    requireAuth,
    asyncRoute(async (req, res) => {
      const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
      if (!name || name.length > 120) {
        res.status(400).json({ error: 'Zadejte název kategorie (1–120 znaků).' });
        return;
      }
      res.status(201).json({ category: await store.createCategory(req.customerId!, name) });
    })
  );

  app.patch(
    '/api/categories/:id',
    requireAuth,
    asyncRoute(async (req, res) => {
      const patch: { name?: string; active?: boolean; sortOrder?: number } = {};
      if (typeof req.body?.name === 'string' && req.body.name.trim()) {
        patch.name = req.body.name.trim().slice(0, 120);
      }
      if (typeof req.body?.active === 'boolean') patch.active = req.body.active;
      if (typeof req.body?.sortOrder === 'number') patch.sortOrder = req.body.sortOrder;

      const updated = await store.updateCategory(req.customerId!, String(req.params.id), patch);
      if (!updated) {
        res.status(404).json({ error: 'Kategorie nebyla nalezena.' });
        return;
      }
      res.json({ category: updated });
    })
  );

  app.delete(
    '/api/categories/:id',
    requireAuth,
    asyncRoute(async (req, res) => {
      const ok = await store.deleteCategory(req.customerId!, String(req.params.id));
      if (!ok) {
        res.status(404).json({ error: 'Kategorie nebyla nalezena.' });
        return;
      }
      res.json({ ok: true });
    })
  );

  app.get(
    '/api/categories/:id/products',
    requireAuth,
    asyncRoute(async (req, res) => {
      const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 12));
      const offset = Math.max(0, Number(req.query.offset) || 0);
      const includeInactive = req.query.includeInactive === 'true';

      res.json(
        await store.listProductsByCategory({
          customerId: req.customerId!,
          categoryId: String(req.params.id),
          limit,
          offset,
          includeInactive,
        })
      );
    })
  );

  app.post(
    '/api/products',
    requireAuth,
    asyncRoute(async (req, res) => {
      const categoryId = typeof req.body?.categoryId === 'string' ? req.body.categoryId : '';
      const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
      const vatRate = parseVatRate(req.body?.vatRate);

      if (!categoryId || !name || name.length > 160) {
        res.status(400).json({ error: 'Zadejte kategorii a název položky.' });
        return;
      }
      if (vatRate === null) {
        res.status(400).json({ error: 'Zvolte platnou daňovou sazbu (0 %, 12 % nebo 21 %).' });
        return;
      }

      let defaultPrice: number | null = null;
      if (
        req.body?.defaultPrice !== null &&
        req.body?.defaultPrice !== undefined &&
        req.body?.defaultPrice !== ''
      ) {
        const n = Number(req.body.defaultPrice);
        if (!Number.isFinite(n) || n < 0) {
          res.status(400).json({ error: 'Výchozí cena musí být nezáporné číslo nebo prázdná.' });
          return;
        }
        defaultPrice = Math.round(n * 100) / 100;
      }

      const product = await store.createProduct({
        customerId: req.customerId!,
        categoryId,
        name,
        defaultPrice,
        vatRate,
      });
      if (!product) {
        res.status(404).json({ error: 'Vybraná kategorie neexistuje.' });
        return;
      }
      res.status(201).json({ product });
    })
  );

  app.patch(
    '/api/products/:id',
    requireAuth,
    asyncRoute(async (req, res) => {
      const patch: {
        name?: string;
        defaultPrice?: number | null;
        vatRate?: VatRate;
        categoryId?: string;
        active?: boolean;
      } = {};

      if (typeof req.body?.name === 'string' && req.body.name.trim()) {
        patch.name = req.body.name.trim().slice(0, 160);
      }
      if (req.body?.defaultPrice === null || req.body?.defaultPrice === '') {
        patch.defaultPrice = null;
      } else if (req.body?.defaultPrice !== undefined) {
        const n = Number(req.body.defaultPrice);
        if (!Number.isFinite(n) || n < 0) {
          res.status(400).json({ error: 'Neplatná cena.' });
          return;
        }
        patch.defaultPrice = Math.round(n * 100) / 100;
      }
      if (req.body?.vatRate !== undefined) {
        const vr = parseVatRate(req.body.vatRate);
        if (vr === null) {
          res.status(400).json({ error: 'Neplatná sazba DPH.' });
          return;
        }
        patch.vatRate = vr;
      }
      if (typeof req.body?.categoryId === 'string') patch.categoryId = req.body.categoryId;
      if (typeof req.body?.active === 'boolean') patch.active = req.body.active;

      const updated = await store.updateProduct(req.customerId!, String(req.params.id), patch);
      if (!updated) {
        res.status(404).json({ error: 'Položka nebyla nalezena.' });
        return;
      }
      res.json({ product: updated });
    })
  );

  app.delete(
    '/api/products/:id',
    requireAuth,
    asyncRoute(async (req, res) => {
      const ok = await store.deleteProduct(req.customerId!, String(req.params.id));
      if (!ok) {
        res.status(404).json({ error: 'Položka nebyla nalezena.' });
        return;
      }
      res.json({ ok: true });
    })
  );

  // ---- Server-Side Checkout, EET & History ----

  app.post(
    '/api/receipts/next-vs',
    requireAuth,
    asyncRoute(async (req, res) => {
      try {
        const variableSymbol = await store.generateUniqueVariableSymbol(
          req.customerId!,
          new Date().toISOString()
        );
        res.json({ variableSymbol });
      } catch (err) {
        res.status(409).json({
          error:
            err instanceof Error
              ? err.message
              : 'Nepodařilo se vygenerovat unikátní variabilní symbol.',
        });
      }
    })
  );

  app.get(
    '/api/offline/catalog',
    requireAuth,
    asyncRoute(async (req, res) => {
      const customerId = req.customerId!;
      const [categories, registers] = await Promise.all([
        store.listCategories(customerId, false),
        store.listRegisters(customerId),
      ]);

      const productsByCategory: Record<string, ProductItem[]> = {};
      for (const cat of categories) {
        const allItems: ProductItem[] = [];
        let offset = 0;
        const pageSize = 200;
        while (offset < 2000) {
          const page = await store.listProductsByCategory({
            customerId,
            categoryId: cat.id,
            limit: pageSize,
            offset,
            includeInactive: false,
          });
          allItems.push(...page.items);
          if (!page.hasMore || page.items.length === 0) break;
          offset += page.items.length;
        }
        productsByCategory[cat.id] = allItems;
      }

      res.json({
        customerId,
        cachedAt: new Date().toISOString(),
        categories,
        productsByCategory,
        registers,
      });
    })
  );

  app.post(
    '/api/receipts',
    requireAuth,
    asyncRoute(async (req, res) => {
      const customer = await store.getCustomerProfile(req.customerId!);
      if (!customer) {
        res.status(404).json({ error: 'Zákazník nenalezen.' });
        return;
      }

      const rawOfflineId =
        typeof req.body?.clientOfflineId === 'string' ? req.body.clientOfflineId.trim() : '';
      const clientOfflineId =
        rawOfflineId && /^[A-Za-z0-9_-]{4,64}$/.test(rawOfflineId) ? rawOfflineId : undefined;

      if (clientOfflineId) {
        const existingByOfflineId = await store.findReceiptByClientOfflineId(
          customer.id,
          clientOfflineId
        );
        if (existingByOfflineId) {
          res.status(200).json({ receipt: existingByOfflineId, deduplicated: true });
          return;
        }
      }

      const rawItems = Array.isArray(req.body?.items) ? req.body.items : [];
      if (rawItems.length === 0) {
        res.status(400).json({ error: 'Účtenka musí obsahovat alespoň jednu položku.' });
        return;
      }

      const items: CartItem[] = [];
      for (const raw of rawItems) {
        const name = typeof raw?.name === 'string' ? raw.name.trim() : '';
        const vatRate = parseVatRate(raw?.vatRate);
        const quantity = Math.max(1, Math.min(999, Math.round(Number(raw?.quantity) || 1)));
        if (!name || vatRate === null) {
          res.status(400).json({ error: 'Každá položka musí mít název a platnou sazbu DPH.' });
          return;
        }
        if (raw?.unitPrice === null || raw?.unitPrice === undefined || raw?.unitPrice === '') {
          res
            .status(400)
            .json({ error: 'Nelze uložit účtenku bez hodnoty — každá položka musí mít alespoň 1 Kč.' });
          return;
        }
        const p = Number(raw.unitPrice);
        if (!Number.isFinite(p) || p < 1) {
          res
            .status(400)
            .json({ error: 'Každá položka na účtence musí mít cenu alespoň 1 Kč.' });
          return;
        }
        const unitPrice = Math.round(p * 100) / 100;

        items.push({
          lineId:
            typeof raw?.lineId === 'string' ? raw.lineId : `ln-${crypto.randomUUID().slice(0, 8)}`,
          productId: typeof raw?.productId === 'string' ? raw.productId : null,
          categoryName:
            typeof raw?.categoryName === 'string' ? raw.categoryName.slice(0, 120) : '',
          name: name.slice(0, 160),
          unitPrice,
          quantity,
          vatRate,
        });
      }

      const isSummaryOnly = false;
      const totalAmount =
        Math.round(
          items.reduce((sum, i) => sum + (i.unitPrice ?? 0) * i.quantity, 0) * 100
        ) / 100;

      if (!Number.isFinite(totalAmount) || totalAmount < 1) {
        res
          .status(400)
          .json({ error: 'Celková hodnota účtenky musí být alespoň 1 Kč.' });
        return;
      }

      const paymentMethod = parsePaymentMethod(req.body?.paymentMethod);
      const eetRequested = Boolean(req.body?.eetRequested);
      const requestedRegId =
        typeof req.body?.registerId === 'string' ? req.body.registerId : customer.activeRegisterId;
      const register = await store.getRegisterForSale(customer.id, requestedRegId);

      const cashReceived =
        paymentMethod === 'cash' &&
        totalAmount !== null &&
        typeof req.body?.cashReceived === 'number' &&
        Number.isFinite(req.body.cashReceived)
          ? req.body.cashReceived
          : undefined;

      const nowMs = Date.now();
      let offlineCreatedAt: string | undefined;
      if (typeof req.body?.offlineCreatedAt === 'string' && req.body.offlineCreatedAt.trim()) {
        const parsedMs = Date.parse(req.body.offlineCreatedAt.trim());
        const maxPastMs = 90 * 24 * 60 * 60 * 1000;
        const maxFutureMs = 5 * 60 * 1000;
        if (
          Number.isFinite(parsedMs) &&
          parsedMs <= nowMs + maxFutureMs &&
          parsedMs >= nowMs - maxPastMs
        ) {
          offlineCreatedAt = new Date(parsedMs).toISOString();
        }
      }

      let printedAt: string | undefined;
      if (typeof req.body?.printedAt === 'string' && req.body.printedAt.trim()) {
        const parsedPrintMs = Date.parse(req.body.printedAt.trim());
        if (Number.isFinite(parsedPrintMs) && parsedPrintMs <= nowMs + 5 * 60 * 1000) {
          printedAt = new Date(parsedPrintMs).toISOString();
        }
      }

      const rawOfflineReceiptNo =
        typeof req.body?.offlineReceiptNumber === 'string'
          ? req.body.offlineReceiptNumber.trim()
          : '';
      const validOfflineReceiptNo =
        offlineCreatedAt && /^OFF-\d{6}-\d{4}$/.test(rawOfflineReceiptNo)
          ? rawOfflineReceiptNo
          : null;

      const receiptNumber = validOfflineReceiptNo ?? (await store.nextReceiptNumber(customer.id));
      const createdAt = offlineCreatedAt ?? new Date().toISOString();
      const vatBreakdown = calculateVatBreakdownServer(items, customer.isVatPayer);

      const requestedVs =
        typeof req.body?.variableSymbol === 'string' ? req.body.variableSymbol.trim() : '';
      let variableSymbol: string;
      try {
        if (
          requestedVs &&
          isValidVariableSymbolForDate(requestedVs, createdAt) &&
          !(await store.isVariableSymbolUsed(customer.id, requestedVs))
        ) {
          variableSymbol = requestedVs;
        } else {
          variableSymbol = await store.generateUniqueVariableSymbol(customer.id, createdAt);
        }
      } catch (err) {
        res.status(409).json({
          error:
            err instanceof Error
              ? err.message
              : 'Nepodařilo se vygenerovat unikátní variabilní symbol.',
        });
        return;
      }

      const certificateSecret = await store.getRegisterCertificateSecret(
        customer.id,
        register.id,
        customer.eetEnvironment
      );

      const eet = await processServerEetSubmission({
        customer,
        register,
        certificateSecret,
        receiptNumber,
        createdAt,
        totalAmount,
        vatBreakdown,
        eetRequested,
        firstSubmission: true,
        offlineCreatedAt,
      });

      const syncedAtIso = new Date(nowMs).toISOString();
      let offlineSnapshot: OfflineReceiptSnapshot | undefined;
      if (offlineCreatedAt) {
        const rawSnap =
          req.body?.offlineSnapshot && typeof req.body.offlineSnapshot === 'object'
            ? (req.body.offlineSnapshot as Record<string, unknown>)
            : null;
        const snapReceiptNo =
          typeof rawSnap?.receiptNumber === 'string' &&
          /^[A-Za-z0-9_-]{3,32}$/.test(rawSnap.receiptNumber.trim())
            ? rawSnap.receiptNumber.trim()
            : receiptNumber;
        const snapBkp =
          typeof rawSnap?.bkp === 'string' && rawSnap.bkp.trim()
            ? rawSnap.bkp.trim().slice(0, 80)
            : eet.bkp;
        const snapPkp =
          typeof rawSnap?.pkp === 'string' && rawSnap.pkp.trim()
            ? rawSnap.pkp.trim().slice(0, 1024)
            : eet.pkp;
        let snapPrintedAt = printedAt;
        if (!snapPrintedAt && typeof rawSnap?.printedAt === 'string' && rawSnap.printedAt.trim()) {
          const parsedSnapPrint = Date.parse(rawSnap.printedAt.trim());
          if (Number.isFinite(parsedSnapPrint) && parsedSnapPrint <= nowMs + 5 * 60 * 1000) {
            snapPrintedAt = new Date(parsedSnapPrint).toISOString();
          }
        }
        offlineSnapshot = {
          receiptNumber: snapReceiptNo,
          createdAt: offlineCreatedAt,
          ...(snapPrintedAt ? { printedAt: snapPrintedAt } : {}),
          syncedToServerAt: syncedAtIso,
          ...(snapBkp ? { bkp: snapBkp } : {}),
          ...(snapPkp ? { pkp: snapPkp } : {}),
          eetMode: rawSnap?.eetMode === 'simplified' ? 'simplified' : eet.mode,
          eetEnvironment: rawSnap?.eetEnvironment === 'production' ? 'production' : eet.environment,
          source: 'device_offline',
        };
      } else if (eet.requested && eet.status === 'pending_offline') {
        offlineSnapshot = {
          receiptNumber,
          createdAt,
          ...(printedAt ? { printedAt } : {}),
          ...(eet.bkp ? { bkp: eet.bkp } : {}),
          ...(eet.pkp ? { pkp: eet.pkp } : {}),
          eetMode: eet.mode,
          eetEnvironment: eet.environment,
          source: 'server_offline',
        };
      }

      let savedReceipt: ReceiptDetail | null = null;
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const { qrPayload, spaydPayload } = buildQrPayloadsServer({
          customer,
          paymentMethod,
          bankAccount: register.bankAccount,
          bankSwift: register.bankSwift,
          variableSymbol,
          idProvoz: register.idProvoz,
          idPokl: register.idPokl,
          receiptNumber,
          createdAt,
          totalAmount,
          eet,
        });

        const receipt: ReceiptDetail = {
          id: `rcp-${crypto.randomUUID().slice(0, 10)}`,
          receiptNumber,
          variableSymbol,
          ...(clientOfflineId ? { clientOfflineId } : {}),
          ...(offlineSnapshot ? { offlineSnapshot } : {}),
          createdAt,
          saleDate: createdAt.slice(0, 10),
          saleMonth: createdAt.slice(0, 7),
          registerId: register.id,
          registerName: register.name,
          idProvoz: register.idProvoz,
          idPokl: register.idPokl,
          items,
          totalAmount,
          isSummaryOnly,
          paymentMethod,
          cashReceived,
          cashChange:
            cashReceived !== undefined && totalAmount !== null
              ? Math.max(0, Math.round((cashReceived - totalAmount) * 100) / 100)
              : undefined,
          isVatPayerSnapshot: customer.isVatPayer,
          vatBreakdown,
          eet,
          isStorno: false,
          qrPayload,
          spaydPayload,
          ...(printedAt ? { printedAt } : {}),
        };

        try {
          await store.insertReceipt(customer.id, receipt);
          savedReceipt = receipt;
          break;
        } catch (err) {
          if (isDuplicateKeyError(err)) {
            if (clientOfflineId) {
              const dup = await store.findReceiptByClientOfflineId(customer.id, clientOfflineId);
              if (dup) {
                res.status(200).json({ receipt: dup, deduplicated: true });
                return;
              }
            }
            if (attempt < 4) {
              variableSymbol = await store.generateUniqueVariableSymbol(customer.id, createdAt);
              continue;
            }
          }
          throw err;
        }
      }

      res.status(201).json({ receipt: savedReceipt });
    })
  );

  app.get(
    '/api/admin/months',
    requireAuth,
    asyncRoute(async (req, res) => {
      res.json({ months: await store.listAvailableMonths(req.customerId!) });
    })
  );

  app.get(
    '/api/admin/days',
    requireAuth,
    asyncRoute(async (req, res) => {
      const month =
        typeof req.query.month === 'string' && isValidMonth(req.query.month)
          ? req.query.month
          : new Date().toISOString().slice(0, 7);
      const filters = parseReceiptFiltersQuery(req.query);

      res.json({ month, ...(await store.listDaySummaries(req.customerId!, month, filters)) });
    })
  );

  app.get(
    '/api/admin/revenue-calendar',
    requireAuth,
    asyncRoute(async (req, res) => {
      const rawYear = typeof req.query.year === 'string' ? Number(req.query.year) : undefined;
      const year =
        rawYear !== undefined && Number.isInteger(rawYear) && rawYear >= 2000 && rawYear <= 2100
          ? rawYear
          : undefined;
      res.json(await store.getRevenueCalendar(req.customerId!, year));
    })
  );

  app.get(
    '/api/receipts',
    requireAuth,
    asyncRoute(async (req, res) => {
      const date =
        typeof req.query.date === 'string' && isValidDate(req.query.date)
          ? req.query.date
          : new Date().toISOString().slice(0, 10);
      const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 100));
      const offset = Math.max(0, Number(req.query.offset) || 0);
      const eetFilter = typeof req.query.eetFilter === 'string' ? req.query.eetFilter : 'all';
      const filters = parseReceiptFiltersQuery(req.query);

      res.json({
        date,
        ...(await store.listReceiptsByDate({
          customerId: req.customerId!,
          date,
          limit,
          offset,
          eetFilter,
          filters,
        })),
      });
    })
  );

  app.get(
    '/api/receipts/recent',
    requireAuth,
    asyncRoute(async (req, res) => {
      const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 100));
      const offset = Math.max(0, Number(req.query.offset) || 0);
      const search = typeof req.query.q === 'string' ? req.query.q.slice(0, 120) : '';
      const filters = parseReceiptFiltersQuery(req.query);

      res.json(
        await store.listRecentReceipts({
          customerId: req.customerId!,
          limit,
          offset,
          search,
          filters,
        })
      );
    })
  );

  app.get(
    '/api/receipts/:id',
    requireAuth,
    asyncRoute(async (req, res) => {
      const receipt = await store.getReceiptDetail(req.customerId!, String(req.params.id));
      if (!receipt) {
        res.status(404).json({ error: 'Účtenka nebyla nalezena.' });
        return;
      }
      res.json({ receipt });
    })
  );

  app.get(
    '/api/receipts/:id/eet-payload',
    requireAuth,
    asyncRoute(async (req, res) => {
      const receipt = await store.getReceiptDetail(req.customerId!, String(req.params.id));
      if (!receipt) {
        res.status(404).json({ error: 'Účtenka nebyla nalezena.' });
        return;
      }

      const rawType = typeof req.query.type === 'string' ? req.query.type.toLowerCase() : 'xml';
      const type: 'xml' | 'json' | 'response' =
        rawType === 'json' ? 'json' : rawType === 'response' ? 'response' : 'xml';
      const wantStornoRecord = req.query.record === 'storno';
      if (wantStornoRecord && !receipt.linkedStorno) {
        res.status(404).json({ error: 'Pro tuto účtenku není evidován žádný EET záznam storna.' });
        return;
      }

      const targetEet = wantStornoRecord ? receipt.linkedStorno!.eet : receipt.eet;
      const targetNumber = wantStornoRecord
        ? receipt.linkedStorno!.receiptNumber
        : receipt.receiptNumber;
      const targetCreatedAt = wantStornoRecord
        ? receipt.linkedStorno!.createdAt
        : receipt.createdAt;
      const targetTotalAmount = wantStornoRecord
        ? receipt.linkedStorno!.totalAmount
        : receipt.totalAmount;
      const targetIdProvoz = wantStornoRecord ? receipt.linkedStorno!.idProvoz : receipt.idProvoz;
      const targetIdPokl = wantStornoRecord ? receipt.linkedStorno!.idPokl : receipt.idPokl;

      const safeNumber = receipt.receiptNumber.replace(/[^A-Za-z0-9_-]/g, '_') || receipt.id;
      const safeStornoNumber = wantStornoRecord
        ? `-storno-${receipt.linkedStorno!.receiptNumber.replace(/[^A-Za-z0-9_-]/g, '_')}`
        : '';

      if (type === 'json') {
        const body =
          targetEet.jsonPayload ??
          JSON.stringify(
            {
              receiptNumber: targetNumber,
              environment: targetEet.environment,
              status: targetEet.status,
              fik: targetEet.fik,
              bkp: targetEet.bkp,
              structuredData: targetEet.structuredData,
            },
            null,
            2
          );
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="eet-${safeNumber}${safeStornoNumber}-payload.json"`
        );
        res.send(body);
        return;
      }

      if (type === 'response') {
        if (!targetEet.responseXml) {
          res.status(404).json({ error: 'Pro tento EET záznam není uložena XML odpověď EET.' });
          return;
        }
        res.setHeader('Content-Type', 'application/xml; charset=utf-8');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="eet-${safeNumber}${safeStornoNumber}-response.xml"`
        );
        res.send(targetEet.responseXml);
        return;
      }

      const sd = targetEet.structuredData;
      const xmlBody =
        targetEet.xmlPayload ??
        [
          '<?xml version="1.0" encoding="UTF-8"?>',
          `<!-- Rekonstruovaný náhled EET v4.1 pro doklad ${targetNumber} -->`,
          '<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:eet="http://fs.gov.cz/eet/schema/v4">',
          '  <soapenv:Body>',
          '    <eet:Trzba>',
          `      <eet:Hlavicka dat_odesl="${sd?.datTrzby ?? targetCreatedAt}" prvni_zaslani="${sd?.prvniZaslani === false ? 'false' : 'true'}" overeni="false"/>`,
          `      <eet:Data eic_popl="${sd?.dicPopl ?? ''}" id_jednotky="${sd?.idProvoz ?? targetIdProvoz}" id_pokl="${sd?.idPokl ?? targetIdPokl}" porad_cis="${sd?.poradCis ?? targetNumber}" dat_trzby="${sd?.datTrzby ?? targetCreatedAt}" celk_trzba="${sd?.celkTrzba ?? (targetTotalAmount !== null ? targetTotalAmount.toFixed(2) : '0.00')}"/>`,
          '    </eet:Trzba>',
          '  </soapenv:Body>',
          '</soapenv:Envelope>',
        ].join('\n');
      res.setHeader('Content-Type', 'application/xml; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="eet-${safeNumber}${safeStornoNumber}-request.xml"`
      );
      res.send(xmlBody);
    })
  );

  app.get(
    '/api/eet/communications',
    requireAuth,
    asyncRoute(async (req, res) => {
      const rawOutcome = typeof req.query.outcome === 'string' ? req.query.outcome : 'all';
      const validOutcomes: ReadonlySet<EetCommunicationOutcomeFilter> = new Set([
        'all',
        'sent_immediate',
        'sent_delayed',
        'queued_offline',
        'failed',
        'expired',
      ]);
      const outcome: EetCommunicationOutcomeFilter = validOutcomes.has(
        rawOutcome as EetCommunicationOutcomeFilter
      )
        ? (rawOutcome as EetCommunicationOutcomeFilter)
        : 'all';

      const rawEnv = typeof req.query.environment === 'string' ? req.query.environment : 'all';
      const environment: EetEnvironmentFilter =
        rawEnv === 'playground' || rawEnv === 'production' ? rawEnv : 'all';

      const search = typeof req.query.q === 'string' ? req.query.q.slice(0, 120) : '';
      const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
      const offset = Math.max(0, Number(req.query.offset) || 0);

      res.json(
        await store.listEetCommunications({
          customerId: req.customerId!,
          outcome,
          environment,
          search,
          limit,
          offset,
        })
      );
    })
  );

  app.post(
    '/api/receipts/:id/resend-eet',
    requireAuth,
    asyncRoute(async (req, res) => {
      const customer = await store.getCustomerProfile(req.customerId!);
      const existing = await store.getReceiptDetail(req.customerId!, String(req.params.id));
      if (!customer || !existing) {
        res.status(404).json({ error: 'Účtenka nebyla nalezena.' });
        return;
      }

      if (existing.eet.status === 'expired_offline' || isReceiptEetExpired(existing.createdAt)) {
        if (existing.eet.status === 'pending_offline') {
          const expiredEet = markReceiptEetExpired(existing.eet);
          await store.updateReceipt(customer.id, existing.id, (curr) => ({
            ...curr,
            eet: expiredEet,
          }));
        }
        res.status(400).json({
          error:
            'Účtenka je starší než 48 hodin (2 dny) — zákonná lhůta pro doposlání do EET vypršela a doklad byl vyřazen z fronty.',
        });
        return;
      }

      const register = await store.getRegisterForSale(customer.id, existing.registerId);
      const certificateSecret = await store.getRegisterCertificateSecret(
        customer.id,
        register.id,
        existing.eet.environment
      );
      const updatedEet = await processServerEetSubmission({
        customer,
        register,
        certificateSecret,
        receiptNumber: existing.receiptNumber,
        createdAt: existing.createdAt,
        totalAmount: existing.totalAmount,
        vatBreakdown: existing.vatBreakdown,
        eetRequested: true,
        firstSubmission: false,
        existingRecord: existing.eet,
      });

      // Preserve the immutable QR/SPAYD snapshot generated when the receipt was originally created
      const saved = await store.updateReceipt(customer.id, existing.id, (curr) => ({
        ...curr,
        eet: updatedEet,
      }));

      res.json({ receipt: saved });
    })
  );

  app.post(
    '/api/receipts/resend-all-eet',
    requireAuth,
    asyncRoute(async (req, res) => {
      const customer = await store.getCustomerProfile(req.customerId!);
      if (!customer) {
        res.status(404).json({ error: 'Zákazník nenalezen.' });
        return;
      }

      const pending = await store.listPendingEetReceipts(customer.id);
      let sentCount = 0;
      let expiredCount = 0;
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();

      for (const r of pending) {
        if (isReceiptEetExpired(r.createdAt, nowMs)) {
          const expiredEet = markReceiptEetExpired(r.eet, nowIso);
          await store.updateReceipt(customer.id, r.id, (curr) => ({
            ...curr,
            eet: expiredEet,
          }));
          expiredCount += 1;
          continue;
        }

        const register = await store.getRegisterForSale(customer.id, r.registerId);
        const certificateSecret = await store.getRegisterCertificateSecret(
          customer.id,
          register.id,
          r.eet.environment
        );
        const updatedEet = await processServerEetSubmission({
          customer,
          register,
          certificateSecret,
          receiptNumber: r.receiptNumber,
          createdAt: r.createdAt,
          totalAmount: r.totalAmount,
          vatBreakdown: r.vatBreakdown,
          eetRequested: true,
          firstSubmission: false,
          existingRecord: r.eet,
        });

        if (updatedEet.status === 'sent_delayed' || updatedEet.status === 'sent_immediate') {
          sentCount += 1;
        } else if (updatedEet.status === 'expired_offline') {
          expiredCount += 1;
        }

        // Preserve the immutable QR/SPAYD snapshot generated when the receipt was originally created
        await store.updateReceipt(customer.id, r.id, (curr) => ({
          ...curr,
          eet: updatedEet,
        }));
      }

      res.json({ totalPending: pending.length, sentCount, expiredCount });
    })
  );

  app.post(
    '/api/receipts/:id/storno',
    requireAuth,
    asyncRoute(async (req, res) => {
      const customer = await store.getCustomerProfile(req.customerId!);
      const original = await store.getReceiptDetail(req.customerId!, String(req.params.id));
      if (!customer || !original) {
        res.status(404).json({ error: 'Účtenka nebyla nalezena.' });
        return;
      }
      if (original.isStorno || original.stornoedByReceiptNumber) {
        res.status(400).json({ error: 'Tuto účtenku již nelze stornovat.' });
        return;
      }
      if (
        original.eet.status !== 'sent_immediate' &&
        original.eet.status !== 'sent_delayed'
      ) {
        res.status(400).json({
          error:
            'Storno lze provést pouze u účtenky, která již byla úspěšně odeslána do EET.',
        });
        return;
      }
      if (isReceiptEetExpired(original.createdAt)) {
        res.status(400).json({
          error: 'Storno účtenky lze provést nejpozději do 48 hodin (2 dny) od vystavení.',
        });
        return;
      }

      const register = await store.getRegisterForSale(customer.id, original.registerId);
      const receiptNumber = await store.nextReceiptNumber(customer.id);
      const createdAt = new Date().toISOString();
      const negItems: CartItem[] = original.items.map((item) => ({
        ...item,
        unitPrice: item.unitPrice === null ? null : -Math.abs(item.unitPrice),
      }));
      const negTotal = original.totalAmount === null ? null : -Math.abs(original.totalAmount);
      const vatBreakdown = calculateVatBreakdownServer(negItems, customer.isVatPayer);

      const certificateSecret = await store.getRegisterCertificateSecret(
        customer.id,
        register.id,
        original.eet.environment
      );

      const eet = await processServerEetSubmission({
        customer,
        register,
        certificateSecret,
        receiptNumber,
        createdAt,
        totalAmount: negTotal,
        vatBreakdown,
        eetRequested: true,
        firstSubmission: true,
        environmentOverride: original.eet.environment,
      });

      let variableSymbol = await store.generateUniqueVariableSymbol(customer.id, createdAt);
      const { qrPayload } = buildQrPayloadsServer({
        customer,
        paymentMethod: original.paymentMethod,
        bankAccount: register.bankAccount,
        bankSwift: register.bankSwift,
        variableSymbol,
        idProvoz: register.idProvoz,
        idPokl: register.idPokl,
        receiptNumber,
        createdAt,
        totalAmount: negTotal,
        eet,
      });

      let stornoReceipt: ReceiptDetail | null = null;
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const candidate: ReceiptDetail = {
          id: `rcp-storno-${crypto.randomUUID().slice(0, 8)}`,
          receiptNumber,
          variableSymbol,
          createdAt,
          saleDate: createdAt.slice(0, 10),
          saleMonth: createdAt.slice(0, 7),
          registerId: register.id,
          registerName: register.name,
          idProvoz: register.idProvoz,
          idPokl: register.idPokl,
          items: negItems,
          totalAmount: negTotal,
          isSummaryOnly: original.isSummaryOnly,
          paymentMethod: original.paymentMethod,
          isVatPayerSnapshot: customer.isVatPayer,
          vatBreakdown,
          eet,
          isStorno: true,
          stornoOfReceiptNumber: original.receiptNumber,
          qrPayload,
        };
        try {
          await store.insertReceipt(customer.id, candidate);
          stornoReceipt = candidate;
          break;
        } catch (err) {
          if (isDuplicateKeyError(err) && attempt < 4) {
            variableSymbol = await store.generateUniqueVariableSymbol(customer.id, createdAt);
            continue;
          }
          throw err;
        }
      }

      const originalReceipt = await store.updateReceipt(customer.id, original.id, (curr) => ({
        ...curr,
        stornoedByReceiptNumber: receiptNumber,
      }));

      res.status(201).json({ receipt: stornoReceipt, originalReceipt });
    })
  );

  app.post(
    '/api/receipts/:id/printed',
    requireAuth,
    asyncRoute(async (req, res) => {
      const printedAt = new Date().toISOString();
      const updated = await store.updateReceipt(req.customerId!, String(req.params.id), (curr) => ({
        ...curr,
        printedAt,
        ...(curr.offlineSnapshot &&
        !curr.offlineSnapshot.printedAt &&
        curr.eet.status === 'pending_offline'
          ? { offlineSnapshot: { ...curr.offlineSnapshot, printedAt } }
          : {}),
      }));
      if (!updated) {
        res.status(404).json({ error: 'Účtenka nebyla nalezena.' });
        return;
      }
      res.json({ printedAt: updated.printedAt });
    })
  );

  // ---- WiFi Printer (RAW TCP/IP ESC/POS port 9100) ----

  app.post(
    '/api/printer/print',
    requireAuth,
    asyncRoute(async (req, res) => {
      const customer = await store.getCustomerProfile(req.customerId!);
      if (!customer) {
        res.status(404).json({ error: 'Zákazník nenalezen.' });
        return;
      }
      const receiptId = typeof req.body?.receiptId === 'string' ? req.body.receiptId.trim() : '';
      if (!receiptId) {
        res.status(400).json({ error: 'Chybí ID účtenky pro tisk.' });
        return;
      }
      const receipt = await store.getReceiptDetail(customer.id, receiptId);
      if (!receipt) {
        res.status(404).json({ error: 'Účtenka nebyla nalezena.' });
        return;
      }

      const host =
        typeof req.body?.host === 'string' && req.body.host.trim()
          ? req.body.host.trim()
          : customer.wifiPrinterHost;
      const port =
        req.body?.port !== undefined && req.body.port !== ''
          ? Number(req.body.port)
          : customer.wifiPrinterPort;

      const targetCheck = validateWifiPrinterTarget(host, port);
      if (targetCheck.error || !targetCheck.host || !targetCheck.port) {
        res.status(400).json({ error: targetCheck.error || 'Neplatná adresa WiFi tiskárny.' });
        return;
      }

      const payload = buildServerReceiptEscPos(receipt, customer);
      const sendRes = await sendEscPosToWifiPrinter({
        host: targetCheck.host,
        port: targetCheck.port,
        payload,
      });
      if (!sendRes.ok) {
        res.status(502).json({ error: sendRes.message });
        return;
      }

      const printedAt = new Date().toISOString();
      await store.updateReceipt(customer.id, receipt.id, (curr) => ({
        ...curr,
        printedAt,
        ...(curr.offlineSnapshot &&
        !curr.offlineSnapshot.printedAt &&
        curr.eet.status === 'pending_offline'
          ? { offlineSnapshot: { ...curr.offlineSnapshot, printedAt } }
          : {}),
      }));
      res.json({ ok: true, printedAt, message: sendRes.message });
    })
  );

  app.post(
    '/api/printer/print-raw',
    requireAuth,
    asyncRoute(async (req, res) => {
      const customer = await store.getCustomerProfile(req.customerId!);
      if (!customer) {
        res.status(404).json({ error: 'Zákazník nenalezen.' });
        return;
      }
      const payloadBase64 =
        typeof req.body?.payloadBase64 === 'string' ? req.body.payloadBase64.trim() : '';
      if (!payloadBase64 || payloadBase64.length > 90_000) {
        res.status(400).json({ error: 'Chybí nebo je příliš velký tiskový obsah (max 64 KB).' });
        return;
      }

      const host =
        typeof req.body?.host === 'string' && req.body.host.trim()
          ? req.body.host.trim()
          : customer.wifiPrinterHost;
      const port =
        req.body?.port !== undefined && req.body.port !== ''
          ? Number(req.body.port)
          : customer.wifiPrinterPort;

      const targetCheck = validateWifiPrinterTarget(host, port);
      if (targetCheck.error || !targetCheck.host || !targetCheck.port) {
        res.status(400).json({ error: targetCheck.error || 'Neplatná adresa WiFi tiskárny.' });
        return;
      }

      const payload = Buffer.from(payloadBase64, 'base64');
      if (payload.length === 0 || payload.length > 65_536) {
        res.status(400).json({ error: 'Neplatná velikost tiskových dat.' });
        return;
      }

      const sendRes = await sendEscPosToWifiPrinter({
        host: targetCheck.host,
        port: targetCheck.port,
        payload,
      });
      if (!sendRes.ok) {
        res.status(502).json({ error: sendRes.message });
        return;
      }
      res.json({ ok: true, message: sendRes.message });
    })
  );

  app.post(
    '/api/printer/test',
    requireAuth,
    asyncRoute(async (req, res) => {
      const customer = await store.getCustomerProfile(req.customerId!);
      if (!customer) {
        res.status(404).json({ error: 'Zákazník nenalezen.' });
        return;
      }
      const host =
        typeof req.body?.host === 'string' && req.body.host.trim()
          ? req.body.host.trim()
          : customer.wifiPrinterHost;
      const port =
        req.body?.port !== undefined && req.body.port !== ''
          ? Number(req.body.port)
          : customer.wifiPrinterPort;

      const targetCheck = validateWifiPrinterTarget(host, port);
      if (targetCheck.error || !targetCheck.host || !targetCheck.port) {
        res.status(400).json({ error: targetCheck.error || 'Neplatná adresa WiFi tiskárny.' });
        return;
      }

      const slip = buildServerTestSlipEscPos(customer);
      const sendRes = await sendEscPosToWifiPrinter({
        host: targetCheck.host,
        port: targetCheck.port,
        payload: slip,
      });
      if (!sendRes.ok) {
        res.status(502).json({ error: sendRes.message });
        return;
      }
      res.json({ ok: true, message: sendRes.message });
    })
  );

  app.get(
    '/api/admin/export-excel',
    requireAuth,
    asyncRoute(async (req, res) => {
      const customer = await store.getCustomerProfile(req.customerId!);
      if (!customer) {
        res.status(404).json({ error: 'Zákazník nenalezen.' });
        return;
      }

      const defaultMonth = new Date().toISOString().slice(0, 7);
      let fromMonth =
        typeof req.query.fromMonth === 'string' && isValidMonth(req.query.fromMonth)
          ? req.query.fromMonth
          : defaultMonth;
      let toMonth =
        typeof req.query.toMonth === 'string' && isValidMonth(req.query.toMonth)
          ? req.query.toMonth
          : fromMonth;

      const filters = parseReceiptFiltersQuery(req.query);
      if (filters.dateFrom && filters.dateTo) {
        fromMonth = filters.dateFrom.slice(0, 7);
        toMonth = filters.dateTo.slice(0, 7);
      } else if (filters.dateFrom && filters.dateFrom.slice(0, 7) < fromMonth) {
        fromMonth = filters.dateFrom.slice(0, 7);
      } else if (filters.dateTo && filters.dateTo.slice(0, 7) > toMonth) {
        toMonth = filters.dateTo.slice(0, 7);
      }

      const receipts = await store.listReceiptsForMonthRange(
        customer.id,
        fromMonth,
        toMonth,
        filters
      );
      const buffer = await generateAccountingExcelBuffer({
        customer,
        receipts,
        fromMonth,
        toMonth,
        filters,
      });

      const filterSuffixParts: string[] = [];
      if (filters.paymentMethod !== 'all') filterSuffixParts.push(filters.paymentMethod);
      if (filters.eetEnvironment !== 'all') {
        filterSuffixParts.push(
          filters.eetEnvironment === 'production'
            ? 'ostre'
            : filters.eetEnvironment === 'none'
              ? 'bez-eet'
              : 'test'
        );
      }
      if (filters.eetStatus !== 'all') {
        filterSuffixParts.push(filters.eetStatus);
      }
      if (filters.printed !== 'all') {
        filterSuffixParts.push(filters.printed === 'printed' ? 'tisteno' : 'netisteno');
      }
      if (filters.storno !== 'all') {
        filterSuffixParts.push(
          filters.storno === 'stornoed'
            ? 'stornovane'
            : filters.storno === 'storno_doc'
              ? 'storno-doklady'
              : 'nestornovane'
        );
      }
      const periodPart =
        filters.dateFrom && filters.dateTo
          ? filters.dateFrom === filters.dateTo
            ? filters.dateFrom
            : `${filters.dateFrom}_${filters.dateTo}`
          : `${fromMonth}${toMonth !== fromMonth ? `_${toMonth}` : ''}`;
      const filterSuffix = filterSuffixParts.length > 0 ? `-${filterSuffixParts.join('-')}` : '';
      const fileName = `trhkasa-ucetnictvi-${periodPart}${filterSuffix}.xlsx`;
      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      );
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
      res.send(buffer);
    })
  );

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint nenalezen.' });
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error('[TrhKasa API Error]', err instanceof Error ? err.message : err);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Interní chyba serveru.' });
    }
  });

  return app;
}
