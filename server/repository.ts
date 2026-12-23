import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  CartItem,
  CategorySummary,
  CustomerProfile,
  DaySummary,
  ProductItem,
  ReceiptDetail,
  ReceiptListItem,
  RegisterItem,
  VatRate,
} from '../src/types.ts';
import { CERT_ENCRYPTION_KEY, hashPassword, sha256Hex } from './auth.ts';
import {
  buildEetStructuredMessage,
  buildQrPayloadsServer,
  calculateVatBreakdownServer,
} from './eetEngine.ts';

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
  certificateFileName: string | null;
  certificateFingerprint: string | null;
  certificateEncryptedBlob: string | null;
  certificateUploadedAt: string | null;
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

const SCHEMA_VERSION = 2;
const DATA_DIR = path.resolve(process.cwd(), 'server', 'data');
const STORE_PATH = path.join(DATA_DIR, 'store.json');

// Uses CERT_ENCRYPTION_KEY derived from JWT_SECRET (or ephemeral key in dev)

function encryptCertificatePayload(rawBase64: string, passphrase: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', CERT_ENCRYPTION_KEY, iv);
  const payload = JSON.stringify({ data: rawBase64, hasPass: Boolean(passphrase) });
  const encrypted = Buffer.concat([cipher.update(payload, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

function toDateStr(iso: string): string {
  return iso.slice(0, 10);
}

function toMonthStr(iso: string): string {
  return iso.slice(0, 7);
}

function stripSensitiveCustomer(c: StoredCustomer): CustomerProfile {
  const { passwordHash: _ph, receiptSeqYear: _ry, receiptSeqNum: _rn, ...profile } = c;
  return profile;
}

function toPublicRegister(r: StoredRegister): RegisterItem {
  return {
    id: r.id,
    name: r.name,
    idProvoz: r.idProvoz,
    idPokl: r.idPokl,
    hasCertificate: Boolean(r.certificateEncryptedBlob),
    certificateFileName: r.certificateFileName,
    certificateFingerprint: r.certificateFingerprint,
    certificateUploadedAt: r.certificateUploadedAt,
    active: r.active,
    createdAt: r.createdAt,
  };
}

function createSeedState(): DatabaseState {
  const now = new Date();
  const year = now.getFullYear();
  const isoAtOffset = (daysAgo: number, hour: number, minute: number) => {
    const d = new Date(now);
    d.setDate(d.getDate() - daysAgo);
    d.setHours(hour, minute, Math.floor((minute * 7) % 55), 0);
    return d.toISOString();
  };

  const c1: StoredCustomer = {
    id: 'cust-novak',
    email: 'novak@trhkasa.cz',
    passwordHash: hashPassword('trhkasa2026'),
    stallName: 'Stánek U Tržnice s.r.o.',
    ownerName: 'Jan Novák',
    street: 'Náměstí Míru',
    houseNumber: '14',
    postalCode: '120 00',
    city: 'Praha 2',
    ico: '04829173',
    dic: 'CZ04829173',
    isVatPayer: true,
    eetEnabled: true,
    eetEnvironment: 'playground',
    eetMode: 'regular',
    eetCustomUrl: '',
    simulateOffline: false,
    activeRegisterId: 'reg-novak-1',
    iban: 'CZ6508000000192000145399',
    receiptQrMode: 'eet',
    receiptFooter: 'Děkujeme za návštěvu na trhu!',
    paperWidth: 58,
    diacriticsMode: 'ascii',
    autoPrintOnSale: true,
    receiptSeqYear: year,
    receiptSeqNum: 5,
    createdAt: isoAtOffset(30, 8, 0),
  };

  const c2: StoredCustomer = {
    id: 'cust-kralova',
    email: 'kralova@trhkasa.cz',
    passwordHash: hashPassword('trhkasa2026'),
    stallName: 'Domácí pečivo Králová',
    ownerName: 'Marie Králová',
    street: 'Zelný trh',
    houseNumber: '8',
    postalCode: '602 00',
    city: 'Brno',
    ico: '73910482',
    dic: '',
    isVatPayer: false,
    eetEnabled: true,
    eetEnvironment: 'playground',
    eetMode: 'regular',
    eetCustomUrl: '',
    simulateOffline: false,
    activeRegisterId: 'reg-kralova-1',
    iban: 'CZ3220100000002401234567',
    receiptQrMode: 'both',
    receiptFooter: 'Čerstvě upečeno s láskou.',
    paperWidth: 58,
    diacriticsMode: 'ascii',
    autoPrintOnSale: true,
    receiptSeqYear: year,
    receiptSeqNum: 2,
    createdAt: isoAtOffset(20, 8, 0),
  };

  const registers: StoredRegister[] = [
    {
      id: 'reg-novak-1',
      customerId: c1.id,
      name: 'Pokladna 1 — Hlavní gril',
      idProvoz: '11',
      idPokl: 'STANEK-01',
      certificateFileName: 'EET_CZ04829173_POKL01.p12',
      certificateFingerprint: sha256Hex('demo-cert-novak-1'),
      certificateEncryptedBlob: encryptCertificatePayload('REVNT19DRVJUX05PVkFLXzE=', ''),
      certificateUploadedAt: isoAtOffset(29, 9, 15),
      active: true,
      createdAt: isoAtOffset(30, 8, 10),
    },
    {
      id: 'reg-novak-2',
      customerId: c1.id,
      name: 'Pokladna 2 — Nápojový bar',
      idProvoz: '11',
      idPokl: 'STANEK-02',
      certificateFileName: null,
      certificateFingerprint: null,
      certificateEncryptedBlob: null,
      certificateUploadedAt: null,
      active: true,
      createdAt: isoAtOffset(15, 10, 0),
    },
    {
      id: 'reg-kralova-1',
      customerId: c2.id,
      name: 'Mobilní pokladna Zelný trh',
      idProvoz: '24',
      idPokl: 'BRNO-01',
      certificateFileName: 'EET_KRALOVA_2026.p12',
      certificateFingerprint: sha256Hex('demo-cert-kralova-1'),
      certificateEncryptedBlob: encryptCertificatePayload('REVNT19DRVJUX0tSQUxPVkFfMQ==', ''),
      certificateUploadedAt: isoAtOffset(18, 11, 0),
      active: true,
      createdAt: isoAtOffset(20, 8, 10),
    },
  ];

  const categories: StoredCategory[] = [
    { id: 'cat-1-grill', customerId: c1.id, name: 'Gril & Teplé', sortOrder: 1, active: true },
    { id: 'cat-1-drinks', customerId: c1.id, name: 'Nápoje', sortOrder: 2, active: true },
    { id: 'cat-1-sweet', customerId: c1.id, name: 'Sladké pečivo', sortOrder: 3, active: true },
    { id: 'cat-1-other', customerId: c1.id, name: 'Zálohy & Ostatní', sortOrder: 4, active: true },
    { id: 'cat-2-kolace', customerId: c2.id, name: 'Koláče & Frgály', sortOrder: 1, active: true },
    { id: 'cat-2-coffee', customerId: c2.id, name: 'Káva & Čaj', sortOrder: 2, active: true },
  ];

  const products: StoredProduct[] = [
    { id: 'prod-101', customerId: c1.id, categoryId: 'cat-1-grill', name: 'Grilovaná klobása', defaultPrice: 115, vatRate: 12, sortOrder: 1, active: true },
    { id: 'prod-102', customerId: c1.id, categoryId: 'cat-1-grill', name: 'Langoš česnek a sýr', defaultPrice: 110, vatRate: 12, sortOrder: 2, active: true },
    { id: 'prod-103', customerId: c1.id, categoryId: 'cat-1-grill', name: 'Domácí bramborák', defaultPrice: 85, vatRate: 12, sortOrder: 3, active: true },
    { id: 'prod-104', customerId: c1.id, categoryId: 'cat-1-grill', name: 'Vážené maso / uzenina (cena ručně)', defaultPrice: null, vatRate: 12, sortOrder: 4, active: true },
    { id: 'prod-105', customerId: c1.id, categoryId: 'cat-1-drinks', name: 'Svařené víno 0,2 l', defaultPrice: 75, vatRate: 21, sortOrder: 1, active: true },
    { id: 'prod-106', customerId: c1.id, categoryId: 'cat-1-drinks', name: 'Čepovaný ležák 0,5 l', defaultPrice: 65, vatRate: 21, sortOrder: 2, active: true },
    { id: 'prod-107', customerId: c1.id, categoryId: 'cat-1-drinks', name: 'Malinová limonáda 0,4 l', defaultPrice: 55, vatRate: 21, sortOrder: 3, active: true },
    { id: 'prod-108', customerId: c1.id, categoryId: 'cat-1-drinks', name: 'Espresso / Lungo', defaultPrice: 60, vatRate: 21, sortOrder: 4, active: true },
    { id: 'prod-109', customerId: c1.id, categoryId: 'cat-1-sweet', name: 'Trdelník skořice', defaultPrice: 90, vatRate: 12, sortOrder: 1, active: true },
    { id: 'prod-110', customerId: c1.id, categoryId: 'cat-1-sweet', name: 'Valašský frgál', defaultPrice: 70, vatRate: 12, sortOrder: 2, active: true },
    { id: 'prod-111', customerId: c1.id, categoryId: 'cat-1-other', name: 'Vratný kelímek (záloha)', defaultPrice: 50, vatRate: 0, sortOrder: 1, active: true },
    { id: 'prod-112', customerId: c1.id, categoryId: 'cat-1-other', name: 'Ochutnávka / sumární evidence', defaultPrice: null, vatRate: 0, sortOrder: 2, active: true },
    { id: 'prod-201', customerId: c2.id, categoryId: 'cat-2-kolace', name: 'Makový frgál celý', defaultPrice: 185, vatRate: 0, sortOrder: 1, active: true },
    { id: 'prod-202', customerId: c2.id, categoryId: 'cat-2-kolace', name: 'Tvarohový koláček', defaultPrice: 45, vatRate: 0, sortOrder: 2, active: true },
    { id: 'prod-203', customerId: c2.id, categoryId: 'cat-2-kolace', name: 'Mix pečiva do krabičky (dle váhy)', defaultPrice: null, vatRate: 0, sortOrder: 3, active: true },
    { id: 'prod-204', customerId: c2.id, categoryId: 'cat-2-coffee', name: 'Filtrovaná káva 0,3 l', defaultPrice: 65, vatRate: 0, sortOrder: 1, active: true },
    { id: 'prod-205', customerId: c2.id, categoryId: 'cat-2-coffee', name: 'Bylinkový čaj', defaultPrice: 50, vatRate: 0, sortOrder: 2, active: true },
  ];

  const makeSeedReceipt = (params: {
    customer: StoredCustomer;
    register: StoredRegister;
    seq: number;
    createdAt: string;
    items: CartItem[];
    paymentMethod: 'cash' | 'qr' | 'card';
    kind: 'immediate' | 'delayed' | 'pending' | 'no_eet' | 'summary_only';
    delayedMinutes?: number;
  }): StoredReceipt => {
    const receiptNumber = `${year}-${String(params.seq).padStart(4, '0')}`;
    const isSummaryOnly = params.kind === 'summary_only';
    const totalAmount = isSummaryOnly
      ? null
      : params.items.reduce((s, i) => s + (i.unitPrice ?? 0) * i.quantity, 0);
    const vatBreakdown = calculateVatBreakdownServer(params.items, params.customer.isVatPayer);
    const profile = stripSensitiveCustomer(params.customer);
    const pubReg = toPublicRegister(params.register);

    let eet: ReceiptDetail['eet'];
    if (params.kind === 'no_eet' || params.kind === 'summary_only' || totalAmount === null) {
      eet = {
        requested: false,
        status: 'not_registered',
        environment: profile.eetEnvironment,
        mode: 'regular',
        attempts: 0,
        transmissions: [],
      };
    } else {
      const built = buildEetStructuredMessage({
        customer: profile,
        register: pubReg,
        receiptNumber,
        createdAt: params.createdAt,
        totalAmount,
        vatBreakdown,
        firstSubmission: params.kind !== 'delayed',
      });
      const fikHash = crypto.createHash('sha256').update(`${built.bkp}:${receiptNumber}`).digest('hex');
      const fik = `${fikHash.slice(0, 8)}-${fikHash.slice(8, 12)}-4${fikHash.slice(13, 16)}-b${fikHash.slice(17, 20)}-${fikHash.slice(20, 32)}-ff`;

      if (params.kind === 'immediate') {
        const sentAt = new Date(new Date(params.createdAt).getTime() + 450).toISOString();
        eet = {
          requested: true,
          status: 'sent_immediate',
          environment: 'playground',
          mode: 'regular',
          fik,
          bkp: built.bkp,
          pkp: built.pkp,
          sentAt,
          attempts: 1,
          structuredData: built.structuredData,
          xmlPayload: built.xmlPayload,
          transmissions: [
            {
              id: `tx-seed-${params.seq}-1`,
              attemptedAt: sentAt,
              environment: 'playground',
              outcome: 'sent_immediate',
              firstSubmission: true,
              fik,
              message: 'Evidováno ihned online při prodeji (Playground).',
            },
          ],
        };
      } else if (params.kind === 'delayed') {
        const delayedAt = new Date(
          new Date(params.createdAt).getTime() + (params.delayedMinutes ?? 42) * 60_000
        ).toISOString();
        eet = {
          requested: true,
          status: 'sent_delayed',
          environment: 'playground',
          mode: 'regular',
          fik,
          bkp: built.bkp,
          pkp: built.pkp,
          generatedOfflineAt: params.createdAt,
          sentAt: delayedAt,
          attempts: 2,
          structuredData: built.structuredData,
          xmlPayload: built.xmlPayload,
          transmissions: [
            {
              id: `tx-seed-${params.seq}-1`,
              attemptedAt: params.createdAt,
              environment: 'playground',
              outcome: 'queued_offline',
              firstSubmission: true,
              message: 'Výpadek signálu na trhu — vystaveno offline (PKP/BKP).',
            },
            {
              id: `tx-seed-${params.seq}-2`,
              attemptedAt: delayedAt,
              environment: 'playground',
              outcome: 'sent_delayed',
              firstSubmission: false,
              fik,
              message: 'Doposláno na EET po obnovení připojení (Playground).',
            },
          ],
        };
      } else {
        eet = {
          requested: true,
          status: 'pending_offline',
          environment: 'playground',
          mode: 'regular',
          bkp: built.bkp,
          pkp: built.pkp,
          generatedOfflineAt: params.createdAt,
          attempts: 1,
          lastError: 'Bez signálu na stánku — čeká na doposlání.',
          structuredData: built.structuredData,
          xmlPayload: built.xmlPayload,
          transmissions: [
            {
              id: `tx-seed-${params.seq}-1`,
              attemptedAt: params.createdAt,
              environment: 'playground',
              outcome: 'queued_offline',
              firstSubmission: true,
              message: 'Bez signálu na stánku — čeká na doposlání.',
            },
          ],
        };
      }
    }

    const { qrPayload, spaydPayload } = buildQrPayloadsServer({
      customer: profile,
      idProvoz: params.register.idProvoz,
      idPokl: params.register.idPokl,
      receiptNumber,
      createdAt: params.createdAt,
      totalAmount,
      eet,
    });

    return {
      id: `rcp-seed-${params.customer.id}-${params.seq}`,
      customerId: params.customer.id,
      registerId: params.register.id,
      registerName: params.register.name,
      idProvoz: params.register.idProvoz,
      idPokl: params.register.idPokl,
      receiptNumber,
      createdAt: params.createdAt,
      saleDate: toDateStr(params.createdAt),
      saleMonth: toMonthStr(params.createdAt),
      items: params.items,
      totalAmount,
      isSummaryOnly,
      paymentMethod: params.paymentMethod,
      cashReceived:
        params.paymentMethod === 'cash' && totalAmount !== null
          ? Math.ceil(totalAmount / 100) * 100
          : undefined,
      cashChange:
        params.paymentMethod === 'cash' && totalAmount !== null
          ? Math.ceil(totalAmount / 100) * 100 - totalAmount
          : undefined,
      isVatPayerSnapshot: params.customer.isVatPayer,
      vatBreakdown,
      eet,
      isStorno: false,
      qrPayload,
      spaydPayload,
    };
  };

  const regN1 = registers[0];
  const regK1 = registers[2];

  const receipts: StoredReceipt[] = [
    makeSeedReceipt({
      customer: c1,
      register: regN1,
      seq: 5,
      createdAt: isoAtOffset(0, 11, 24),
      paymentMethod: 'cash',
      kind: 'immediate',
      items: [
        { lineId: 'l1', productId: 'prod-101', categoryName: 'Gril & Teplé', name: 'Grilovaná klobása', unitPrice: 115, quantity: 2, vatRate: 12 },
        { lineId: 'l2', productId: 'prod-105', categoryName: 'Nápoje', name: 'Svařené víno 0,2 l', unitPrice: 75, quantity: 2, vatRate: 21 },
      ],
    }),
    makeSeedReceipt({
      customer: c1,
      register: regN1,
      seq: 4,
      createdAt: isoAtOffset(0, 10, 12),
      paymentMethod: 'qr',
      kind: 'delayed',
      delayedMinutes: 37,
      items: [
        { lineId: 'l3', productId: 'prod-102', categoryName: 'Gril & Teplé', name: 'Langoš česnek a sýr', unitPrice: 110, quantity: 1, vatRate: 12 },
        { lineId: 'l4', productId: 'prod-107', categoryName: 'Nápoje', name: 'Malinová limonáda 0,4 l', unitPrice: 55, quantity: 1, vatRate: 21 },
      ],
    }),
    makeSeedReceipt({
      customer: c1,
      register: regN1,
      seq: 3,
      createdAt: isoAtOffset(0, 9, 45),
      paymentMethod: 'cash',
      kind: 'pending',
      items: [
        { lineId: 'l5', productId: 'prod-109', categoryName: 'Sladké pečivo', name: 'Trdelník skořice', unitPrice: 90, quantity: 2, vatRate: 12 },
      ],
    }),
    makeSeedReceipt({
      customer: c1,
      register: regN1,
      seq: 2,
      createdAt: isoAtOffset(1, 15, 18),
      paymentMethod: 'card',
      kind: 'immediate',
      items: [
        { lineId: 'l6', productId: 'prod-104', categoryName: 'Gril & Teplé', name: 'Vážené maso / uzenina (cena ručně)', unitPrice: 245, quantity: 1, vatRate: 12 },
        { lineId: 'l7', productId: 'prod-106', categoryName: 'Nápoje', name: 'Čepovaný ležák 0,5 l', unitPrice: 65, quantity: 2, vatRate: 21 },
      ],
    }),
    makeSeedReceipt({
      customer: c1,
      register: regN1,
      seq: 1,
      createdAt: isoAtOffset(1, 13, 5),
      paymentMethod: 'cash',
      kind: 'summary_only',
      items: [
        { lineId: 'l8', productId: 'prod-112', categoryName: 'Zálohy & Ostatní', name: 'Ochutnávka / sumární evidence', unitPrice: null, quantity: 3, vatRate: 0 },
      ],
    }),
    makeSeedReceipt({
      customer: c2,
      register: regK1,
      seq: 2,
      createdAt: isoAtOffset(0, 10, 35),
      paymentMethod: 'cash',
      kind: 'immediate',
      items: [
        { lineId: 'l9', productId: 'prod-201', categoryName: 'Koláče & Frgály', name: 'Makový frgál celý', unitPrice: 185, quantity: 1, vatRate: 0 },
        { lineId: 'l10', productId: 'prod-204', categoryName: 'Káva & Čaj', name: 'Filtrovaná káva 0,3 l', unitPrice: 65, quantity: 1, vatRate: 0 },
      ],
    }),
    makeSeedReceipt({
      customer: c2,
      register: regK1,
      seq: 1,
      createdAt: isoAtOffset(1, 14, 20),
      paymentMethod: 'qr',
      kind: 'delayed',
      delayedMinutes: 25,
      items: [
        { lineId: 'l11', productId: 'prod-203', categoryName: 'Koláče & Frgály', name: 'Mix pečiva do krabičky (dle váhy)', unitPrice: 160, quantity: 1, vatRate: 0 },
      ],
    }),
  ];

  return {
    schemaVersion: SCHEMA_VERSION,
    customers: [c1, c2],
    registers,
    categories,
    products,
    receipts,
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

  createCustomer(params: {
    email: string;
    password: string;
    stallName: string;
    ownerName: string;
    street: string;
    houseNumber: string;
    postalCode: string;
    city: string;
    ico: string;
    dic: string;
    isVatPayer: boolean;
  }): CustomerProfile {
    const nowIso = new Date().toISOString();
    const id = `cust-${crypto.randomUUID().slice(0, 8)}`;
    const defaultRegId = `reg-${crypto.randomUUID().slice(0, 8)}`;

    const newCustomer: StoredCustomer = {
      id,
      email: params.email.trim().toLowerCase(),
      passwordHash: hashPassword(params.password),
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
      eetEnvironment: 'playground',
      eetMode: 'regular',
      eetCustomUrl: '',
      simulateOffline: false,
      activeRegisterId: defaultRegId,
      iban: '',
      receiptQrMode: 'eet',
      receiptFooter: 'Děkujeme za nákup!',
      paperWidth: 58,
      diacriticsMode: 'ascii',
      autoPrintOnSale: true,
      receiptSeqYear: new Date().getFullYear(),
      receiptSeqNum: 0,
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
      certificateFileName: null,
      certificateFingerprint: null,
      certificateEncryptedBlob: null,
      certificateUploadedAt: null,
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
    patch: Partial<Omit<CustomerProfile, 'id' | 'email' | 'createdAt'>>
  ): CustomerProfile | null {
    const customer = this.findCustomerById(customerId);
    if (!customer) return null;
    Object.assign(customer, patch);
    this.saveToDisk();
    return stripSensitiveCustomer(customer);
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
      hasCertificate: false,
      certificateFileName: null,
      certificateFingerprint: null,
      certificateUploadedAt: null,
      active: true,
      createdAt: new Date().toISOString(),
    };
  }

  createRegister(params: {
    customerId: string;
    name: string;
    idProvoz: string;
    idPokl: string;
    certificateFileName?: string | null;
    certificateBase64?: string | null;
    certificatePassphrase?: string;
  }): RegisterItem {
    const nowIso = new Date().toISOString();
    const hasCert = Boolean(params.certificateBase64 && params.certificateFileName);
    const reg: StoredRegister = {
      id: `reg-${crypto.randomUUID().slice(0, 8)}`,
      customerId: params.customerId,
      name: params.name.trim(),
      idProvoz: params.idProvoz.trim() || '11',
      idPokl: params.idPokl.trim() || 'POKL-01',
      certificateFileName: hasCert ? params.certificateFileName!.trim().slice(0, 180) : null,
      certificateFingerprint: hasCert ? sha256Hex(params.certificateBase64!) : null,
      certificateEncryptedBlob: hasCert
        ? encryptCertificatePayload(params.certificateBase64!, params.certificatePassphrase ?? '')
        : null,
      certificateUploadedAt: hasCert ? nowIso : null,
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
      active?: boolean;
      certificateFileName?: string | null;
      certificateBase64?: string | null;
      certificatePassphrase?: string;
      removeCertificate?: boolean;
    }
  ): RegisterItem | null {
    const reg = this.state.registers.find(
      (r) => r.id === registerId && r.customerId === customerId
    );
    if (!reg) return null;

    if (patch.name !== undefined) reg.name = patch.name.trim();
    if (patch.idProvoz !== undefined) reg.idProvoz = patch.idProvoz.trim() || '11';
    if (patch.idPokl !== undefined) reg.idPokl = patch.idPokl.trim() || 'POKL-01';
    if (patch.active !== undefined) reg.active = patch.active;

    if (patch.removeCertificate) {
      reg.certificateFileName = null;
      reg.certificateFingerprint = null;
      reg.certificateEncryptedBlob = null;
      reg.certificateUploadedAt = null;
    } else if (patch.certificateBase64 && patch.certificateFileName) {
      reg.certificateFileName = patch.certificateFileName.trim().slice(0, 180);
      reg.certificateFingerprint = sha256Hex(patch.certificateBase64);
      reg.certificateEncryptedBlob = encryptCertificatePayload(
        patch.certificateBase64,
        patch.certificatePassphrase ?? ''
      );
      reg.certificateUploadedAt = new Date().toISOString();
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

  getReceiptDetail(customerId: string, receiptId: string): ReceiptDetail | null {
    const found = this.state.receipts.find(
      (r) => r.id === receiptId && r.customerId === customerId
    );
    if (!found) return null;
    const { customerId: _cid, ...detail } = found;
    return detail;
  }

  listAvailableMonths(customerId: string): string[] {
    const set = new Set<string>();
    set.add(toMonthStr(new Date().toISOString()));
    for (const r of this.state.receipts) {
      if (r.customerId === customerId) set.add(r.saleMonth);
    }
    return Array.from(set).sort((a, b) => b.localeCompare(a));
  }

  listDaySummaries(customerId: string, month: string): { days: DaySummary[]; pendingEetTotal: number } {
    const dayMap = new Map<string, DaySummary>();
    let pendingEetTotal = 0;

    for (const r of this.state.receipts) {
      if (r.customerId !== customerId) continue;
      if (r.eet.status === 'pending_offline') pendingEetTotal += 1;
      if (r.saleMonth !== month) continue;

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
      else summary.nonEetCount += 1;
    }

    const days = Array.from(dayMap.values()).sort((a, b) => b.date.localeCompare(a.date));
    return { days, pendingEetTotal };
  }

  listReceiptsByDate(params: {
    customerId: string;
    date: string;
    limit: number;
    offset: number;
    eetFilter?: string;
  }): { items: ReceiptListItem[]; total: number; hasMore: boolean } {
    const matching = this.state.receipts
      .filter((r) => {
        if (r.customerId !== params.customerId || r.saleDate !== params.date) return false;
        if (params.eetFilter && params.eetFilter !== 'all' && r.eet.status !== params.eetFilter) {
          return false;
        }
        return true;
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    const slice = matching.slice(params.offset, params.offset + params.limit).map(
      (r): ReceiptListItem => ({
        id: r.id,
        receiptNumber: r.receiptNumber,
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
        itemsCount: r.items.reduce((sum, i) => sum + i.quantity, 0),
        itemsPreview: r.items.map((i) => `${i.quantity}× ${i.name}`).join(', '),
      })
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

  listReceiptsForMonthRange(customerId: string, fromMonth: string, toMonth: string): ReceiptDetail[] {
    const [start, end] = fromMonth <= toMonth ? [fromMonth, toMonth] : [toMonth, fromMonth];
    return this.state.receipts
      .filter((r) => r.customerId === customerId && r.saleMonth >= start && r.saleMonth <= end)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map(({ customerId: _cid, ...detail }) => detail);
  }
}

export const repository = new ServerRepository();
