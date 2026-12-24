export type VatRate = 0 | 12 | 21;

export type PaymentMethod = 'cash' | 'qr' | 'card';

export type EetMode = 'regular' | 'simplified';

export type EetEnvironment = 'playground' | 'production';

export type ReceiptQrMode = 'eet' | 'spayd' | 'both';

export type PaperWidth = 58 | 80;

export type DiacriticsMode = 'ascii' | 'cp852' | 'utf8';

export type WifiPrinterMode = 'browser' | 'tcp' | 'virtual' | 'epson_epos';

export type ClientPlatform = 'android' | 'ios' | 'desktop';

export type EpsonEposProtocol = 'auto' | 'https' | 'http';

export type DeviceWifiPrinterMode =
  | 'auto'
  | 'epson_epos'
  | 'bridge'
  | 'rawbt'
  | 'tcp'
  | 'browser'
  | 'virtual';

export type EffectiveWifiPrinterMode = Exclude<DeviceWifiPrinterMode, 'auto'>;

export type EetDeliveryStatus =
  | 'sent_immediate'
  | 'sent_delayed'
  | 'pending_offline'
  | 'expired_offline'
  | 'not_registered';

export interface RegisterItem {
  id: string;
  name: string;
  idProvoz: string;
  idPokl: string;
  bankAccount: string;
  bankSwift: string;
  hasCertificate: boolean;
  certificateFileName: string | null;
  certificateFingerprint: string | null;
  certificateUploadedAt: string | null;
  hasProductionCertificate: boolean;
  productionCertificateFileName: string | null;
  productionCertificateFingerprint: string | null;
  productionCertificateUploadedAt: string | null;
  hasPlaygroundCertificate: boolean;
  playgroundCertificateFileName: string | null;
  playgroundCertificateFingerprint: string | null;
  playgroundCertificateUploadedAt: string | null;
  active: boolean;
  createdAt: string;
}

export type UserRole = 'admin' | 'user';

export interface CustomerProfile {
  id: string;
  email: string;
  role: UserRole;
  stallName: string; // Název společnosti / provozovny
  ownerName: string;
  street: string; // Ulice
  houseNumber: string; // Číslo popisné (č.p. / pč)
  postalCode: string; // PSČ
  city: string; // Město
  ico: string; // IČ
  dic: string; // DIČ (volitelné)
  isVatPayer: boolean;
  eetEnabled: boolean;
  eetEnvironment: EetEnvironment; // 'playground' (testovací) | 'production' (ostré)
  eetMode: EetMode;
  eetCustomUrl: string;
  simulateOffline: boolean;
  activeRegisterId: string | null;
  iban: string;
  bankSwift: string;
  receiptQrMode: ReceiptQrMode;
  receiptFooter: string;
  paperWidth: PaperWidth;
  diacriticsMode: DiacriticsMode;
  autoPrintOnSale: boolean;
  wifiPrinterMode: WifiPrinterMode;
  wifiPrinterHost: string;
  wifiPrinterPort: number;
  lastLoginAt: string | null;
  createdAt: string;
}

export interface AdminUserItem extends CustomerProfile {
  registersCount: number;
  receiptsWithEetCount: number;
  receiptsWithoutEetCount: number;
  printedReceiptsCount: number;
}

export interface CategorySummary {
  id: string;
  name: string;
  sortOrder: number;
  active: boolean;
  productCount: number;
}

export interface ProductItem {
  id: string;
  categoryId: string;
  name: string;
  defaultPrice: number | null; // Optional — can be typed or omitted at sale
  vatRate: VatRate; // Primary required tax rate per product
  sortOrder: number;
  active: boolean;
}

export interface CartItem {
  lineId: string;
  productId: string | null;
  categoryName: string;
  name: string;
  unitPrice: number | null; // Null when left empty for summary-only recording
  quantity: number;
  vatRate: VatRate;
}

export interface VatSummaryRow {
  rate: VatRate;
  base: number;
  vat: number;
  total: number;
}

export interface EetTransmissionLog {
  id: string;
  attemptedAt: string;
  outcome: 'sent_immediate' | 'sent_delayed' | 'queued_offline' | 'failed' | 'expired';
  firstSubmission: boolean;
  environment: EetEnvironment;
  fik?: string;
  message: string;
}

export interface EetStructuredData {
  dicPopl: string;
  idProvoz: string;
  idPokl: string;
  poradCis: string;
  datTrzby: string;
  celkTrzba: string;
  isVatPayer: boolean;
  zaklNepodlDph?: string;
  zaklDan1?: string;
  dan1?: string;
  zaklDan2?: string;
  dan2?: string;
  rezim: 0 | 1;
  prvniZaslani: boolean;
}

export interface EetRecord {
  requested: boolean;
  status: EetDeliveryStatus;
  environment: EetEnvironment;
  mode: EetMode;
  fik?: string;
  bkp?: string;
  pkp?: string;
  generatedOfflineAt?: string;
  sentAt?: string;
  attempts: number;
  lastError?: string;
  structuredData?: EetStructuredData;
  xmlPayload?: string;
  jsonPayload?: string;
  responseXml?: string;
  transmissions: EetTransmissionLog[];
}

/** Immutable snapshot of the original receipt as issued/printed in offline mode before EET confirmation */
export interface OfflineReceiptSnapshot {
  receiptNumber: string;
  createdAt: string;
  printedAt?: string;
  syncedToServerAt?: string;
  bkp?: string;
  pkp?: string;
  eetMode: EetMode;
  eetEnvironment: EetEnvironment;
  source: 'device_offline' | 'server_offline';
}

export type OfflineReceiptSnapshotSummary = Pick<
  OfflineReceiptSnapshot,
  'receiptNumber' | 'createdAt' | 'printedAt' | 'syncedToServerAt' | 'bkp' | 'source'
>;

/** Lightweight receipt row for lazy-loaded daily lists (no full XML/items blob) */
export interface ReceiptListItem {
  id: string;
  receiptNumber: string;
  variableSymbol?: string;
  createdAt: string;
  saleDate: string; // YYYY-MM-DD
  registerName: string;
  totalAmount: number | null;
  isSummaryOnly: boolean;
  paymentMethod: PaymentMethod;
  eetRequested: boolean;
  eetStatus: EetDeliveryStatus;
  eetEnvironment: EetEnvironment;
  eetFik?: string;
  eetGeneratedOfflineAt?: string;
  eetSentAt?: string;
  isStorno: boolean;
  stornoOfReceiptNumber?: string;
  stornoedByReceiptNumber?: string;
  stornoedAt?: string;
  stornoEetStatus?: EetDeliveryStatus;
  stornoEetSentAt?: string;
  itemsCount: number;
  itemsPreview: string;
  printedAt?: string;
  clientOfflineId?: string;
  isOfflinePending?: boolean;
  offlineSnapshot?: OfflineReceiptSnapshotSummary;
}

/** Paired storno EET record attached to an original receipt that was stornoed (2nd EET record) */
export interface LinkedStornoEetInfo {
  id: string;
  receiptNumber: string;
  createdAt: string;
  totalAmount: number | null;
  idProvoz: string;
  idPokl: string;
  eet: EetRecord;
}

/** Full receipt fetched lazily only when user opens a receipt */
export interface ReceiptDetail {
  id: string;
  receiptNumber: string;
  variableSymbol?: string;
  clientOfflineId?: string;
  isOfflinePending?: boolean;
  offlineSnapshot?: OfflineReceiptSnapshot;
  createdAt: string;
  saleDate: string;
  saleMonth: string;
  registerId: string | null;
  registerName: string;
  idProvoz: string;
  idPokl: string;
  items: CartItem[];
  totalAmount: number | null;
  isSummaryOnly: boolean;
  paymentMethod: PaymentMethod;
  cashReceived?: number;
  cashChange?: number;
  isVatPayerSnapshot: boolean;
  vatBreakdown: VatSummaryRow[];
  eet: EetRecord;
  isStorno: boolean;
  stornoOfReceiptNumber?: string;
  stornoedByReceiptNumber?: string;
  linkedStorno?: LinkedStornoEetInfo;
  qrPayload: string;
  spaydPayload?: string;
  printedAt?: string;
}

export interface OfflineCatalogSnapshot {
  customerId: string;
  cachedAt: string;
  categories: CategorySummary[];
  productsByCategory: Record<string, ProductItem[]>;
  registers: RegisterItem[];
}

export interface DaySummary {
  date: string; // YYYY-MM-DD
  receiptCount: number;
  stornoCount: number;
  totalNetAmount: number;
  cashAmount: number;
  qrAmount: number;
  cardAmount: number;
  eetImmediateCount: number;
  eetDelayedCount: number;
  eetPendingCount: number;
  eetExpiredCount: number;
  nonEetCount: number;
  summaryOnlyCount: number;
}

export interface RevenueCalendarDay {
  date: string; // YYYY-MM-DD
  receiptCount: number;
  stornoCount: number;
  cashAmount: number;
  qrAmount: number;
  cardAmount: number;
  eetSentAmount: number;
  totalNetAmount: number;
}

export interface RevenueCalendarMonth {
  month: string; // YYYY-MM
  monthNumber: number; // 1..12
  receiptCount: number;
  stornoCount: number;
  cashAmount: number;
  qrAmount: number;
  cardAmount: number;
  eetSentAmount: number;
  totalNetAmount: number;
  days: RevenueCalendarDay[];
}

export interface RevenueCalendarResponse {
  year: number;
  availableYears: number[];
  totals: {
    receiptCount: number;
    stornoCount: number;
    cashAmount: number;
    qrAmount: number;
    cardAmount: number;
    eetSentAmount: number;
    totalNetAmount: number;
  };
  months: RevenueCalendarMonth[];
}

export interface AuthSession {
  accessToken: string;
  refreshToken: string;
  expiresAt: string; // ISO timestamp (now + 1h)
  customer: CustomerProfile;
}

export interface PrinterConnectionState {
  status: 'disconnected' | 'connecting' | 'connected' | 'virtual' | 'error';
  mode: WifiPrinterMode;
  deviceMode: DeviceWifiPrinterMode;
  effectiveMode: EffectiveWifiPrinterMode;
  platform: ClientPlatform;
  bridgeUrl: string;
  eposProtocol: EpsonEposProtocol;
  eposDeviceId: string;
  host: string;
  port: number;
  deviceName: string | null;
  lastError: string | null;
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

export type PaymentMethodFilter = 'all' | 'cash' | 'qr';

export type EetEnvironmentFilter = 'all' | 'playground' | 'production' | 'none';

export type EetStatusFilter =
  | 'all'
  | 'sent_immediate'
  | 'sent_delayed'
  | 'pending_offline'
  | 'expired_offline'
  | 'not_registered';

export type PrintedFilter = 'all' | 'printed' | 'unprinted';

export type StornoFilter = 'all' | 'active' | 'stornoed' | 'storno_doc';

export interface ReceiptFilters {
  paymentMethod: PaymentMethodFilter;
  eetEnvironment: EetEnvironmentFilter;
  eetStatus: EetStatusFilter;
  printed: PrintedFilter;
  storno: StornoFilter;
  dateFrom: string; // YYYY-MM-DD or '' for unbounded
  dateTo: string; // YYYY-MM-DD or '' for unbounded
}

export type EetCommunicationOutcomeFilter =
  | 'all'
  | 'sent_immediate'
  | 'sent_delayed'
  | 'queued_offline'
  | 'failed'
  | 'expired';

export interface EetCommunicationItem {
  id: string;
  receiptId: string;
  receiptNumber: string;
  registerName: string;
  receiptCreatedAt: string;
  totalAmount: number | null;
  receiptEetStatus: EetDeliveryStatus;
  receiptGeneratedOfflineAt?: string;
  receiptSentAt?: string;
  attemptedAt: string;
  attemptNumber: number;
  totalAttempts: number;
  environment: EetEnvironment;
  outcome: EetTransmissionLog['outcome'];
  firstSubmission: boolean;
  fik?: string;
  bkp?: string;
  message: string;
}

export interface EetCommunicationsResponse {
  items: EetCommunicationItem[];
  total: number;
  hasMore: boolean;
  summary: {
    totalAttempts: number;
    sentImmediate: number;
    sentDelayed: number;
    failedOrQueued: number;
    expired: number;
    pendingQueueCount: number;
  };
}

export type AppTab = 'pos' | 'admin' | 'catalog' | 'settings';
