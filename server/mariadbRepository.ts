import crypto from 'node:crypto';
import mysql, { type Pool, type RowDataPacket } from 'mysql2/promise';
import type {
  AdminUserItem,
  CartItem,
  CategorySummary,
  CustomerProfile,
  DaySummary,
  EetCommunicationItem,
  EetCommunicationOutcomeFilter,
  EetCommunicationsResponse,
  EetDeliveryStatus,
  EetEnvironment,
  EetEnvironmentFilter,
  EetMode,
  EetTransmissionLog,
  OfflineReceiptSnapshot,
  OfflineReceiptSnapshotSummary,
  PaymentMethod,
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
import type { RuntimeConfig } from './config.ts';
import {
  decryptCertificatePayload,
  encryptCertificatePayload,
  type StoredCertificateSecret,
} from './eetCrypto.ts';
import { calculateVatBreakdownServer } from './eetEngine.ts';
import type { DataStore, StoredCustomerAuth } from './dataStore.ts';

type SqlParam = string | number | boolean | null;

function toIso(val: unknown): string {
  if (val instanceof Date) return val.toISOString();
  if (typeof val === 'string') {
    if (val.includes('T')) return val;
    return new Date(val.replace(' ', 'T') + 'Z').toISOString();
  }
  return new Date().toISOString();
}

function toIsoNullable(val: unknown): string | undefined {
  if (val === null || val === undefined || val === '') return undefined;
  return toIso(val);
}

function toMysqlDateTime(iso: string | undefined | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().replace('T', ' ').replace('Z', '');
}

function toDateOnly(val: unknown): string {
  if (val instanceof Date) return val.toISOString().slice(0, 10);
  if (typeof val === 'string') return val.slice(0, 10);
  return new Date().toISOString().slice(0, 10);
}

function mapCustomerRow(row: RowDataPacket): CustomerProfile {
  return {
    id: String(row.id),
    email: String(row.email),
    role: row.role === 'admin' ? 'admin' : 'user',
    stallName: String(row.stall_name || ''),
    ownerName: String(row.owner_name || ''),
    street: String(row.street || ''),
    houseNumber: String(row.house_number || ''),
    postalCode: String(row.postal_code || ''),
    city: String(row.city || ''),
    ico: String(row.ico || ''),
    dic: String(row.dic || ''),
    isVatPayer: Boolean(row.is_vat_payer),
    eetEnabled: Boolean(row.eet_enabled),
    eetEnvironment: row.eet_environment === 'production' ? 'production' : 'playground',
    eetMode: row.eet_mode === 'simplified' ? 'simplified' : 'regular',
    eetCustomUrl: String(row.eet_custom_url || ''),
    simulateOffline: Boolean(row.simulate_offline),
    activeRegisterId: row.active_register_id ? String(row.active_register_id) : null,
    iban: String(row.iban || ''),
    bankSwift: String(row.bank_swift || ''),
    receiptQrMode:
      row.receipt_qr_mode === 'spayd' || row.receipt_qr_mode === 'both'
        ? row.receipt_qr_mode
        : 'eet',
    receiptFooter: String(row.receipt_footer || ''),
    paperWidth: Number(row.paper_width) === 80 ? 80 : 58,
    diacriticsMode:
      row.diacritics_mode === 'cp852' || row.diacritics_mode === 'utf8'
        ? row.diacritics_mode
        : 'ascii',
    autoPrintOnSale: Boolean(row.auto_print),
    wifiPrinterMode:
      row.wifi_printer_mode === 'tcp' ||
      row.wifi_printer_mode === 'virtual' ||
      row.wifi_printer_mode === 'epson_epos'
        ? row.wifi_printer_mode
        : 'browser',
    wifiPrinterHost: String(row.wifi_printer_host || ''),
    wifiPrinterPort:
      Number(row.wifi_printer_port) >= 1 && Number(row.wifi_printer_port) <= 65535
        ? Number(row.wifi_printer_port)
        : 9100,
    lastLoginAt: row.last_login_at ? toIso(row.last_login_at) : null,
    createdAt: toIso(row.created_at),
  };
}

function mapRegisterRow(row: RowDataPacket): RegisterItem {
  const hasProd = Boolean(row.has_cert);
  const hasPlayground = Boolean(row.has_playground_cert);
  return {
    id: String(row.id),
    name: String(row.name),
    idProvoz: String(row.id_provoz),
    idPokl: String(row.id_pokl),
    bankAccount: String(row.bank_account || ''),
    bankSwift: String(row.bank_swift || ''),
    hasCertificate: hasProd || hasPlayground,
    certificateFileName: row.cert_file_name ? String(row.cert_file_name) : null,
    certificateFingerprint: row.cert_fingerprint ? String(row.cert_fingerprint) : null,
    certificateUploadedAt: row.cert_uploaded_at ? toIso(row.cert_uploaded_at) : null,
    hasProductionCertificate: hasProd,
    productionCertificateFileName: row.cert_file_name ? String(row.cert_file_name) : null,
    productionCertificateFingerprint: row.cert_fingerprint ? String(row.cert_fingerprint) : null,
    productionCertificateUploadedAt: row.cert_uploaded_at ? toIso(row.cert_uploaded_at) : null,
    hasPlaygroundCertificate: hasPlayground,
    playgroundCertificateFileName: row.playground_cert_file_name
      ? String(row.playground_cert_file_name)
      : null,
    playgroundCertificateFingerprint: row.playground_cert_fingerprint
      ? String(row.playground_cert_fingerprint)
      : null,
    playgroundCertificateUploadedAt: row.playground_cert_uploaded_at
      ? toIso(row.playground_cert_uploaded_at)
      : null,
    active: Boolean(row.active),
    createdAt: toIso(row.created_at),
  };
}

const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS customers (
    id VARCHAR(64) PRIMARY KEY,
    email VARCHAR(190) NOT NULL UNIQUE,
    password_hash VARCHAR(255) NOT NULL,
    role ENUM('admin', 'user') NOT NULL DEFAULT 'user',
    stall_name VARCHAR(160) NOT NULL,
    owner_name VARCHAR(160) NOT NULL DEFAULT '',
    street VARCHAR(160) NOT NULL DEFAULT '',
    house_number VARCHAR(32) NOT NULL DEFAULT '',
    postal_code VARCHAR(16) NOT NULL DEFAULT '',
    city VARCHAR(120) NOT NULL DEFAULT '',
    ico VARCHAR(20) NOT NULL DEFAULT '',
    dic VARCHAR(24) NOT NULL DEFAULT '',
    is_vat_payer TINYINT(1) NOT NULL DEFAULT 1,
    eet_enabled TINYINT(1) NOT NULL DEFAULT 1,
    eet_environment ENUM('playground', 'production') NOT NULL DEFAULT 'playground',
    eet_mode ENUM('regular', 'simplified') NOT NULL DEFAULT 'regular',
    eet_custom_url VARCHAR(512) NOT NULL DEFAULT '',
    simulate_offline TINYINT(1) NOT NULL DEFAULT 0,
    active_register_id VARCHAR(64) NULL,
    iban VARCHAR(40) NOT NULL DEFAULT '',
    bank_swift VARCHAR(16) NOT NULL DEFAULT '',
    receipt_qr_mode ENUM('eet', 'spayd', 'both') NOT NULL DEFAULT 'spayd',
    receipt_footer VARCHAR(255) NOT NULL DEFAULT '',
    paper_width SMALLINT NOT NULL DEFAULT 58,
    diacritics_mode ENUM('ascii', 'cp852', 'utf8') NOT NULL DEFAULT 'ascii',
    auto_print TINYINT(1) NOT NULL DEFAULT 1,
    wifi_printer_mode ENUM('browser', 'tcp', 'virtual', 'epson_epos') NOT NULL DEFAULT 'browser',
    wifi_printer_host VARCHAR(120) NOT NULL DEFAULT '',
    wifi_printer_port INT NOT NULL DEFAULT 9100,
    receipt_seq_year INT NOT NULL DEFAULT 2026,
    receipt_seq_num INT NOT NULL DEFAULT 0,
    last_login_at DATETIME(3) NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_czech_ci`,
  `CREATE TABLE IF NOT EXISTS registers (
    id VARCHAR(64) PRIMARY KEY,
    customer_id VARCHAR(64) NOT NULL,
    name VARCHAR(160) NOT NULL,
    id_provoz VARCHAR(16) NOT NULL DEFAULT '11',
    id_pokl VARCHAR(32) NOT NULL DEFAULT 'POKL-01',
    bank_account VARCHAR(64) NOT NULL DEFAULT '',
    bank_swift VARCHAR(16) NOT NULL DEFAULT '',
    cert_file_name VARCHAR(200) NULL,
    cert_fingerprint CHAR(64) NULL,
    cert_encrypted_blob MEDIUMTEXT NULL,
    cert_uploaded_at DATETIME(3) NULL,
    playground_cert_file_name VARCHAR(200) NULL,
    playground_cert_fingerprint CHAR(64) NULL,
    playground_cert_encrypted_blob MEDIUMTEXT NULL,
    playground_cert_uploaded_at DATETIME(3) NULL,
    active TINYINT(1) NOT NULL DEFAULT 1,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    INDEX idx_reg_customer (customer_id, active),
    CONSTRAINT fk_reg_customer FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_czech_ci`,
  `CREATE TABLE IF NOT EXISTS refresh_tokens (
    token_id VARCHAR(64) PRIMARY KEY,
    customer_id VARCHAR(64) NOT NULL,
    token_hash CHAR(64) NOT NULL,
    expires_at DATETIME(3) NOT NULL,
    revoked_at DATETIME(3) NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    INDEX idx_rt_customer (customer_id),
    CONSTRAINT fk_rt_customer FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_czech_ci`,
  `CREATE TABLE IF NOT EXISTS categories (
    id VARCHAR(64) PRIMARY KEY,
    customer_id VARCHAR(64) NOT NULL,
    name VARCHAR(120) NOT NULL,
    sort_order INT NOT NULL DEFAULT 0,
    active TINYINT(1) NOT NULL DEFAULT 1,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    INDEX idx_cat_customer_order (customer_id, active, sort_order),
    CONSTRAINT fk_cat_customer FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_czech_ci`,
  `CREATE TABLE IF NOT EXISTS products (
    id VARCHAR(64) PRIMARY KEY,
    customer_id VARCHAR(64) NOT NULL,
    category_id VARCHAR(64) NOT NULL,
    name VARCHAR(160) NOT NULL,
    default_price DECIMAL(10,2) NULL,
    vat_rate TINYINT NOT NULL DEFAULT 12,
    sort_order INT NOT NULL DEFAULT 0,
    active TINYINT(1) NOT NULL DEFAULT 1,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    INDEX idx_prod_lazy (customer_id, category_id, active, sort_order),
    CONSTRAINT fk_prod_customer FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE,
    CONSTRAINT fk_prod_category FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_czech_ci`,
  `CREATE TABLE IF NOT EXISTS receipts (
    id VARCHAR(64) PRIMARY KEY,
    customer_id VARCHAR(64) NOT NULL,
    register_id VARCHAR(64) NULL,
    register_name VARCHAR(160) NOT NULL DEFAULT '',
    id_provoz VARCHAR(16) NOT NULL DEFAULT '11',
    id_pokl VARCHAR(32) NOT NULL DEFAULT 'POKL-01',
    receipt_number VARCHAR(32) NOT NULL,
    variable_symbol VARCHAR(16) NULL,
    client_offline_id VARCHAR(64) NULL,
    offline_snapshot_json MEDIUMTEXT NULL,
    created_at DATETIME(3) NOT NULL,
    sale_date DATE NOT NULL,
    sale_month CHAR(7) NOT NULL,
    total_amount DECIMAL(12,2) NULL,
    is_summary_only TINYINT(1) NOT NULL DEFAULT 0,
    payment_method ENUM('cash', 'qr', 'card') NOT NULL DEFAULT 'cash',
    cash_received DECIMAL(12,2) NULL,
    cash_change DECIMAL(12,2) NULL,
    is_vat_payer_snapshot TINYINT(1) NOT NULL,
    eet_requested TINYINT(1) NOT NULL DEFAULT 1,
    eet_status ENUM('sent_immediate', 'sent_delayed', 'pending_offline', 'expired_offline', 'not_registered') NOT NULL,
    eet_environment ENUM('playground', 'production') NOT NULL DEFAULT 'playground',
    eet_mode ENUM('regular', 'simplified') NOT NULL DEFAULT 'regular',
    eet_fik VARCHAR(80) NULL,
    eet_bkp VARCHAR(80) NULL,
    eet_pkp TEXT NULL,
    eet_generated_offline_at DATETIME(3) NULL,
    eet_sent_at DATETIME(3) NULL,
    eet_attempts INT NOT NULL DEFAULT 0,
    eet_last_error VARCHAR(512) NULL,
    eet_xml_payload MEDIUMTEXT NULL,
    eet_json_payload MEDIUMTEXT NULL,
    eet_response_xml MEDIUMTEXT NULL,
    is_storno TINYINT(1) NOT NULL DEFAULT 0,
    storno_of_receipt_number VARCHAR(32) NULL,
    stornoed_by_receipt_no VARCHAR(32) NULL,
    qr_payload TEXT NOT NULL,
    spayd_payload TEXT NULL,
    printed_at DATETIME(3) NULL,
    INDEX idx_rcp_cust_date (customer_id, sale_date, created_at),
    INDEX idx_rcp_cust_month (customer_id, sale_month, created_at),
    INDEX idx_rcp_cust_eet (customer_id, eet_status),
    UNIQUE KEY uq_rcp_cust_vs (customer_id, variable_symbol),
    UNIQUE KEY uq_rcp_cust_offline_id (customer_id, client_offline_id),
    CONSTRAINT fk_rcp_customer FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE,
    CONSTRAINT fk_rcp_register FOREIGN KEY (register_id) REFERENCES registers(id) ON DELETE SET NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_czech_ci`,
  `CREATE TABLE IF NOT EXISTS receipt_items (
    id VARCHAR(64) PRIMARY KEY,
    receipt_id VARCHAR(64) NOT NULL,
    product_id VARCHAR(64) NULL,
    category_name VARCHAR(120) NOT NULL DEFAULT '',
    name VARCHAR(160) NOT NULL,
    unit_price DECIMAL(10,2) NULL,
    quantity INT NOT NULL DEFAULT 1,
    vat_rate TINYINT NOT NULL DEFAULT 0,
    INDEX idx_ri_receipt (receipt_id),
    CONSTRAINT fk_ri_receipt FOREIGN KEY (receipt_id) REFERENCES receipts(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_czech_ci`,
  `CREATE TABLE IF NOT EXISTS eet_transmissions (
    id VARCHAR(64) PRIMARY KEY,
    receipt_id VARCHAR(64) NOT NULL,
    customer_id VARCHAR(64) NOT NULL,
    attempted_at DATETIME(3) NOT NULL,
    environment ENUM('playground', 'production') NOT NULL DEFAULT 'playground',
    outcome ENUM('sent_immediate', 'sent_delayed', 'queued_offline', 'failed', 'expired') NOT NULL,
    first_submission TINYINT(1) NOT NULL DEFAULT 1,
    fik VARCHAR(80) NULL,
    message VARCHAR(512) NOT NULL DEFAULT '',
    INDEX idx_et_receipt (receipt_id, attempted_at),
    CONSTRAINT fk_et_receipt FOREIGN KEY (receipt_id) REFERENCES receipts(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_czech_ci`,
];

export class MariaDbRepository implements DataStore {
  readonly backendName = 'mariadb' as const;
  private pool: Pool;

  constructor(config: RuntimeConfig) {
    this.pool = mysql.createPool({
      host: config.dbHost,
      port: config.dbPort,
      user: config.dbUser,
      password: config.dbPassword,
      database: config.dbName,
      charset: 'utf8mb4',
      waitForConnections: true,
      connectionLimit: 10,
      queueLimit: 0,
    });
  }

  async init(): Promise<void> {
    const conn = await this.pool.getConnection();
    try {
      await conn.ping();
      for (const ddl of SCHEMA_STATEMENTS) {
        await conn.execute(ddl);
      }
      // Idempotent upgrades for existing production MariaDB tables
      await conn.execute(
        "ALTER TABLE customers ADD COLUMN IF NOT EXISTS role ENUM('admin', 'user') NOT NULL DEFAULT 'user' AFTER password_hash"
      );
      await conn.execute(
        'ALTER TABLE customers ADD COLUMN IF NOT EXISTS last_login_at DATETIME(3) NULL AFTER receipt_seq_num'
      );
      await conn.execute(
        "ALTER TABLE customers ADD COLUMN IF NOT EXISTS wifi_printer_mode ENUM('browser', 'tcp', 'virtual', 'epson_epos') NOT NULL DEFAULT 'browser' AFTER auto_print"
      );
      await conn.execute(
        "ALTER TABLE customers MODIFY COLUMN wifi_printer_mode ENUM('browser', 'tcp', 'virtual', 'epson_epos') NOT NULL DEFAULT 'browser'"
      );
      await conn.execute(
        "ALTER TABLE customers ADD COLUMN IF NOT EXISTS wifi_printer_host VARCHAR(120) NOT NULL DEFAULT '' AFTER wifi_printer_mode"
      );
      await conn.execute(
        'ALTER TABLE customers ADD COLUMN IF NOT EXISTS wifi_printer_port INT NOT NULL DEFAULT 9100 AFTER wifi_printer_host'
      );
      await conn.execute(
        'ALTER TABLE receipts ADD COLUMN IF NOT EXISTS eet_xml_payload MEDIUMTEXT NULL AFTER eet_last_error'
      );
      await conn.execute(
        'ALTER TABLE receipts ADD COLUMN IF NOT EXISTS eet_json_payload MEDIUMTEXT NULL AFTER eet_xml_payload'
      );
      await conn.execute(
        'ALTER TABLE receipts ADD COLUMN IF NOT EXISTS eet_response_xml MEDIUMTEXT NULL AFTER eet_json_payload'
      );
      await conn.execute(
        "ALTER TABLE receipts MODIFY COLUMN eet_status ENUM('sent_immediate', 'sent_delayed', 'pending_offline', 'expired_offline', 'not_registered') NOT NULL"
      );
      await conn.execute(
        'ALTER TABLE receipts MODIFY COLUMN eet_last_error VARCHAR(512) NULL'
      );
      await conn.execute(
        "ALTER TABLE eet_transmissions MODIFY COLUMN outcome ENUM('sent_immediate', 'sent_delayed', 'queued_offline', 'failed', 'expired') NOT NULL"
      );
      await conn.execute(
        "ALTER TABLE eet_transmissions MODIFY COLUMN message VARCHAR(512) NOT NULL DEFAULT ''"
      );
      await conn.execute(
        "ALTER TABLE customers ADD COLUMN IF NOT EXISTS bank_swift VARCHAR(16) NOT NULL DEFAULT '' AFTER iban"
      );
      await conn.execute(
        "ALTER TABLE registers ADD COLUMN IF NOT EXISTS bank_account VARCHAR(64) NOT NULL DEFAULT '' AFTER id_pokl"
      );
      await conn.execute(
        "ALTER TABLE registers ADD COLUMN IF NOT EXISTS bank_swift VARCHAR(16) NOT NULL DEFAULT '' AFTER bank_account"
      );
      await conn.execute(
        'ALTER TABLE registers ADD COLUMN IF NOT EXISTS playground_cert_file_name VARCHAR(200) NULL AFTER cert_uploaded_at'
      );
      await conn.execute(
        'ALTER TABLE registers ADD COLUMN IF NOT EXISTS playground_cert_fingerprint CHAR(64) NULL AFTER playground_cert_file_name'
      );
      await conn.execute(
        'ALTER TABLE registers ADD COLUMN IF NOT EXISTS playground_cert_encrypted_blob MEDIUMTEXT NULL AFTER playground_cert_fingerprint'
      );
      await conn.execute(
        'ALTER TABLE registers ADD COLUMN IF NOT EXISTS playground_cert_uploaded_at DATETIME(3) NULL AFTER playground_cert_encrypted_blob'
      );
      await conn.execute(
        'ALTER TABLE receipts ADD COLUMN IF NOT EXISTS variable_symbol VARCHAR(16) NULL AFTER receipt_number'
      );
      await conn.execute(
        'ALTER TABLE receipts ADD COLUMN IF NOT EXISTS client_offline_id VARCHAR(64) NULL AFTER variable_symbol'
      );
      await conn.execute(
        'ALTER TABLE receipts ADD COLUMN IF NOT EXISTS offline_snapshot_json MEDIUMTEXT NULL AFTER client_offline_id'
      );
      try {
        await conn.execute(
          'ALTER TABLE receipts ADD UNIQUE INDEX uq_rcp_cust_vs (customer_id, variable_symbol)'
        );
      } catch (idxErr) {
        const errno = (idxErr as { errno?: number; code?: string })?.errno;
        const code = (idxErr as { code?: string })?.code;
        if (errno !== 1061 && code !== 'ER_DUP_KEYNAME') {
          throw idxErr;
        }
      }
      try {
        await conn.execute(
          'ALTER TABLE receipts ADD UNIQUE INDEX uq_rcp_cust_offline_id (customer_id, client_offline_id)'
        );
      } catch (idxErr) {
        const errno = (idxErr as { errno?: number; code?: string })?.errno;
        const code = (idxErr as { code?: string })?.code;
        if (errno !== 1061 && code !== 'ER_DUP_KEYNAME') {
          throw idxErr;
        }
      }
      // Ensure default admin account exists when no admin is present yet
      const [admRows] = await conn.execute<RowDataPacket[]>(
        "SELECT COUNT(*) AS cnt FROM customers WHERE role = 'admin'"
      );
      if (Number(admRows[0]?.cnt ?? 0) === 0) {
        const [existingAdmin] = await conn.execute<RowDataPacket[]>(
          "SELECT id FROM customers WHERE LOWER(email) = 'smarda@impossible.cz' LIMIT 1"
        );
        if (existingAdmin.length > 0) {
          await conn.execute("UPDATE customers SET role = 'admin' WHERE id = ?", [
            String(existingAdmin[0].id),
          ]);
        } else {
          const nowSql = toMysqlDateTime(new Date().toISOString())!;
          const adminId = 'cust-admin-1';
          const regId = 'reg-admin-1';
          await conn.execute(
            `INSERT INTO customers (
              id, email, password_hash, role, stall_name, owner_name,
              street, house_number, postal_code, city, ico, dic,
              is_vat_payer, eet_enabled, eet_environment, eet_mode,
              active_register_id, receipt_qr_mode, receipt_footer,
              paper_width, diacritics_mode, auto_print, receipt_seq_year, receipt_seq_num, created_at
            ) VALUES (?, 'smarda@impossible.cz', ?, 'admin', 'Administrátor', '', '', '', '', '', '', '', 1, 1, 'playground', 'regular', ?, 'eet', 'Děkujeme za nákup!', 58, 'ascii', 1, ?, 0, ?)`,
            [adminId, hashPassword('pokus'), regId, new Date().getFullYear(), nowSql]
          );
          await conn.execute(
            `INSERT INTO registers (id, customer_id, name, id_provoz, id_pokl, active, created_at)
             VALUES (?, ?, 'Hlavní pokladna', '11', 'POKL-01', 1, ?)`,
            [regId, adminId, nowSql]
          );
        }
      }
    } finally {
      conn.release();
    }
  }

  async findCustomerByEmail(email: string): Promise<StoredCustomerAuth | null> {
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      'SELECT id, email, password_hash FROM customers WHERE LOWER(email) = ? LIMIT 1',
      [email.trim().toLowerCase()]
    );
    if (rows.length === 0) return null;
    return {
      id: String(rows[0].id),
      email: String(rows[0].email),
      passwordHash: String(rows[0].password_hash),
    };
  }

  async getCustomerProfile(id: string): Promise<CustomerProfile | null> {
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      'SELECT * FROM customers WHERE id = ? LIMIT 1',
      [id]
    );
    return rows.length > 0 ? mapCustomerRow(rows[0]) : null;
  }

  async countCustomers(): Promise<number> {
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      'SELECT COUNT(*) AS cnt FROM customers'
    );
    return Number(rows[0]?.cnt ?? 0);
  }

  async countAdmins(): Promise<number> {
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      "SELECT COUNT(*) AS cnt FROM customers WHERE role = 'admin'"
    );
    return Number(rows[0]?.cnt ?? 0);
  }

  async recordCustomerLogin(customerId: string): Promise<void> {
    const nowSql = toMysqlDateTime(new Date().toISOString())!;
    await this.pool.execute('UPDATE customers SET last_login_at = ? WHERE id = ?', [
      nowSql,
      customerId,
    ]);
  }

  async listCustomers(): Promise<AdminUserItem[]> {
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT c.*,
              (SELECT COUNT(*) FROM registers r WHERE r.customer_id = c.id) AS registers_count,
              (SELECT COUNT(*) FROM receipts rc WHERE rc.customer_id = c.id AND rc.eet_requested = 1) AS receipts_with_eet_count,
              (SELECT COUNT(*) FROM receipts rc WHERE rc.customer_id = c.id AND rc.eet_requested = 0) AS receipts_without_eet_count,
              (SELECT COUNT(*) FROM receipts rc WHERE rc.customer_id = c.id AND rc.printed_at IS NOT NULL) AS printed_receipts_count
       FROM customers c
       ORDER BY c.created_at ASC`
    );
    return rows.map((r) => ({
      ...mapCustomerRow(r),
      registersCount: Number(r.registers_count ?? 0),
      receiptsWithEetCount: Number(r.receipts_with_eet_count ?? 0),
      receiptsWithoutEetCount: Number(r.receipts_without_eet_count ?? 0),
      printedReceiptsCount: Number(r.printed_receipts_count ?? 0),
    }));
  }

  async createCustomer(params: {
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
  }): Promise<CustomerProfile> {
    const nowIso = new Date().toISOString();
    const nowSql = toMysqlDateTime(nowIso)!;
    const id = `cust-${crypto.randomUUID().slice(0, 8)}`;
    const defaultRegId = `reg-${crypto.randomUUID().slice(0, 8)}`;
    const cat1Id = `cat-${crypto.randomUUID().slice(0, 8)}`;
    const cat2Id = `cat-${crypto.randomUUID().slice(0, 8)}`;
    const defaultFoodVat: VatRate = params.isVatPayer ? 12 : 0;
    const defaultDrinkVat: VatRate = params.isVatPayer ? 21 : 0;
    const role: UserRole = params.role === 'admin' ? 'admin' : 'user';
    const eetEnv: EetEnvironment = params.eetEnvironment === 'production' ? 'production' : 'playground';

    const conn = await this.pool.getConnection();
    try {
      await conn.beginTransaction();
      await conn.execute(
        `INSERT INTO customers (
          id, email, password_hash, role, stall_name, owner_name,
          street, house_number, postal_code, city, ico, dic,
          is_vat_payer, eet_enabled, eet_environment, eet_mode,
          active_register_id, receipt_qr_mode, receipt_footer,
          paper_width, diacritics_mode, auto_print, receipt_seq_year, receipt_seq_num, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 'regular', ?, 'eet', 'Děkujeme za nákup!', 58, 'ascii', 1, ?, 0, ?)`,
        [
          id,
          params.email.trim().toLowerCase(),
          hashPassword(params.password),
          role,
          params.stallName.trim(),
          params.ownerName.trim() || params.stallName.trim(),
          params.street.trim(),
          params.houseNumber.trim(),
          params.postalCode.trim(),
          params.city.trim(),
          params.ico.trim(),
          params.dic.trim(),
          params.isVatPayer ? 1 : 0,
          eetEnv,
          defaultRegId,
          new Date().getFullYear(),
          nowSql,
        ]
      );

      await conn.execute(
        `INSERT INTO registers (id, customer_id, name, id_provoz, id_pokl, active, created_at)
         VALUES (?, ?, 'Hlavní pokladna', '11', 'POKL-01', 1, ?)`,
        [defaultRegId, id, nowSql]
      );

      await conn.execute(
        `INSERT INTO categories (id, customer_id, name, sort_order, active, created_at)
         VALUES (?, ?, 'Hlavní nabídka', 1, 1, ?), (?, ?, 'Nápoje', 2, 1, ?)`,
        [cat1Id, id, nowSql, cat2Id, id, nowSql]
      );

      await conn.execute(
        `INSERT INTO products (id, customer_id, category_id, name, default_price, vat_rate, sort_order, active, created_at)
         VALUES (?, ?, ?, 'Stánková specialita', NULL, ?, 1, 1, ?),
                (?, ?, ?, 'Nápoj dle výběru', NULL, ?, 1, 1, ?)`,
        [
          `prod-${crypto.randomUUID().slice(0, 8)}`,
          id,
          cat1Id,
          defaultFoodVat,
          nowSql,
          `prod-${crypto.randomUUID().slice(0, 8)}`,
          id,
          cat2Id,
          defaultDrinkVat,
          nowSql,
        ]
      );

      await conn.commit();
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }

    const created = await this.getCustomerProfile(id);
    if (!created) throw new Error('Nepodařilo se načíst nově vytvořeného zákazníka.');
    return created;
  }

  async updateCustomerProfile(
    customerId: string,
    patch: Partial<Omit<CustomerProfile, 'id' | 'email' | 'role' | 'createdAt'>>
  ): Promise<CustomerProfile | null> {
    return this.updateCustomerInternal(customerId, patch);
  }

  async updateCustomerByAdmin(
    customerId: string,
    patch: Partial<Omit<CustomerProfile, 'id' | 'createdAt'>> & { password?: string }
  ): Promise<CustomerProfile | null> {
    return this.updateCustomerInternal(customerId, patch);
  }

  private async updateCustomerInternal(
    customerId: string,
    patch: Partial<Omit<CustomerProfile, 'id' | 'createdAt'>> & { password?: string }
  ): Promise<CustomerProfile | null> {
    const columnMap: Array<[keyof typeof patch, string, (v: unknown) => SqlParam]> = [
      ['email', 'email', (v) => String(v).trim().toLowerCase()],
      ['role', 'role', (v) => (v === 'admin' ? 'admin' : 'user')],
      ['stallName', 'stall_name', (v) => String(v)],
      ['ownerName', 'owner_name', (v) => String(v)],
      ['street', 'street', (v) => String(v)],
      ['houseNumber', 'house_number', (v) => String(v)],
      ['postalCode', 'postal_code', (v) => String(v)],
      ['city', 'city', (v) => String(v)],
      ['ico', 'ico', (v) => String(v)],
      ['dic', 'dic', (v) => String(v)],
      ['isVatPayer', 'is_vat_payer', (v) => (v ? 1 : 0)],
      ['eetEnabled', 'eet_enabled', (v) => (v ? 1 : 0)],
      ['eetEnvironment', 'eet_environment', (v) => String(v)],
      ['eetMode', 'eet_mode', (v) => String(v)],
      ['eetCustomUrl', 'eet_custom_url', (v) => String(v)],
      ['simulateOffline', 'simulate_offline', (v) => (v ? 1 : 0)],
      ['activeRegisterId', 'active_register_id', (v) => (v === null ? null : String(v))],
      ['iban', 'iban', (v) => String(v)],
      ['bankSwift', 'bank_swift', (v) => normalizeSwiftBic(String(v))],
      ['receiptQrMode', 'receipt_qr_mode', (v) => String(v)],
      ['receiptFooter', 'receipt_footer', (v) => String(v)],
      ['paperWidth', 'paper_width', (v) => Number(v)],
      ['diacriticsMode', 'diacritics_mode', (v) => String(v)],
      ['autoPrintOnSale', 'auto_print', (v) => (v ? 1 : 0)],
      ['wifiPrinterMode', 'wifi_printer_mode', (v) => String(v)],
      ['wifiPrinterHost', 'wifi_printer_host', (v) => String(v)],
      ['wifiPrinterPort', 'wifi_printer_port', (v) => Number(v)],
    ];

    const sets: string[] = [];
    const values: SqlParam[] = [];
    for (const [key, col, convert] of columnMap) {
      if (patch[key] !== undefined) {
        sets.push(`${col} = ?`);
        values.push(convert(patch[key]));
      }
    }
    if (patch.password && patch.password.length >= 5) {
      sets.push('password_hash = ?');
      values.push(hashPassword(patch.password));
    }

    if (sets.length > 0) {
      values.push(customerId);
      await this.pool.execute(`UPDATE customers SET ${sets.join(', ')} WHERE id = ?`, values);
    }

    return this.getCustomerProfile(customerId);
  }

  async deleteCustomer(customerId: string): Promise<boolean> {
    const [res] = await this.pool.execute('DELETE FROM customers WHERE id = ?', [customerId]);
    return ((res as { affectedRows?: number }).affectedRows ?? 0) > 0;
  }

  // ---- Registers ----

  async listRegisters(customerId: string): Promise<RegisterItem[]> {
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT id, name, id_provoz, id_pokl, bank_account, bank_swift,
              cert_file_name, cert_fingerprint,
              (cert_encrypted_blob IS NOT NULL) AS has_cert,
              cert_uploaded_at,
              playground_cert_file_name, playground_cert_fingerprint,
              (playground_cert_encrypted_blob IS NOT NULL) AS has_playground_cert,
              playground_cert_uploaded_at,
              active, created_at
       FROM registers
       WHERE customer_id = ?
       ORDER BY created_at ASC`,
      [customerId]
    );
    return rows.map(mapRegisterRow);
  }

  async getRegisterForSale(
    customerId: string,
    requestedRegisterId?: string | null
  ): Promise<RegisterItem> {
    const registers = await this.listRegisters(customerId);
    const customer = await this.getCustomerProfile(customerId);
    const picked =
      registers.find((r) => r.id === requestedRegisterId) ??
      registers.find((r) => r.id === customer?.activeRegisterId) ??
      registers[0];

    if (picked) return picked;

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

  async getRegisterCertificateSecret(
    customerId: string,
    registerId: string,
    environment: EetEnvironment = 'production'
  ): Promise<StoredCertificateSecret | null> {
    const col =
      environment === 'playground' ? 'playground_cert_encrypted_blob' : 'cert_encrypted_blob';
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT ${col} AS blob_data FROM registers WHERE id = ? AND customer_id = ? LIMIT 1`,
      [registerId, customerId]
    );
    const blob = rows[0]?.blob_data;
    if (typeof blob !== 'string' || !blob) return null;
    return decryptCertificatePayload(blob);
  }

  async createRegister(params: {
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
  }): Promise<RegisterItem> {
    const id = `reg-${crypto.randomUUID().slice(0, 8)}`;
    const nowIso = new Date().toISOString();
    const nowSql = toMysqlDateTime(nowIso)!;

    const prodFileNameRaw =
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
    const hasProd = Boolean(prodBase64 && prodFileNameRaw);
    const prodFileName = hasProd ? prodFileNameRaw!.trim().slice(0, 180) : null;
    const prodFingerprint = hasProd ? sha256Hex(prodBase64!) : null;
    const prodEncrypted = hasProd ? encryptCertificatePayload(prodBase64!, prodPass) : null;

    const pgFileNameRaw = params.playgroundCertificateFileName ?? null;
    const pgBase64 = params.playgroundCertificateBase64 ?? null;
    const pgPass = params.playgroundCertificatePassphrase ?? '';
    const hasPg = Boolean(pgBase64 && pgFileNameRaw);
    const pgFileName = hasPg ? pgFileNameRaw!.trim().slice(0, 180) : null;
    const pgFingerprint = hasPg ? sha256Hex(pgBase64!) : null;
    const pgEncrypted = hasPg ? encryptCertificatePayload(pgBase64!, pgPass) : null;

    const bankAccount = normalizeBankAccountInput(params.bankAccount ?? '');
    const bankSwift = normalizeSwiftBic(params.bankSwift);

    await this.pool.execute(
      `INSERT INTO registers (
        id, customer_id, name, id_provoz, id_pokl, bank_account, bank_swift,
        cert_file_name, cert_fingerprint, cert_encrypted_blob, cert_uploaded_at,
        playground_cert_file_name, playground_cert_fingerprint, playground_cert_encrypted_blob, playground_cert_uploaded_at,
        active, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
      [
        id,
        params.customerId,
        params.name.trim(),
        params.idProvoz.trim() || '11',
        params.idPokl.trim() || 'POKL-01',
        bankAccount,
        bankSwift,
        prodFileName,
        prodFingerprint,
        prodEncrypted,
        hasProd ? nowSql : null,
        pgFileName,
        pgFingerprint,
        pgEncrypted,
        hasPg ? nowSql : null,
        nowSql,
      ]
    );

    await this.pool.execute(
      'UPDATE customers SET active_register_id = ? WHERE id = ? AND active_register_id IS NULL',
      [id, params.customerId]
    );

    return {
      id,
      name: params.name.trim(),
      idProvoz: params.idProvoz.trim() || '11',
      idPokl: params.idPokl.trim() || 'POKL-01',
      bankAccount,
      bankSwift,
      hasCertificate: hasProd || hasPg,
      certificateFileName: prodFileName,
      certificateFingerprint: prodFingerprint,
      certificateUploadedAt: hasProd ? nowIso : null,
      hasProductionCertificate: hasProd,
      productionCertificateFileName: prodFileName,
      productionCertificateFingerprint: prodFingerprint,
      productionCertificateUploadedAt: hasProd ? nowIso : null,
      hasPlaygroundCertificate: hasPg,
      playgroundCertificateFileName: pgFileName,
      playgroundCertificateFingerprint: pgFingerprint,
      playgroundCertificateUploadedAt: hasPg ? nowIso : null,
      active: true,
      createdAt: nowIso,
    };
  }

  async updateRegister(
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
  ): Promise<RegisterItem | null> {
    const sets: string[] = [];
    const values: SqlParam[] = [];

    if (patch.name !== undefined) {
      sets.push('name = ?');
      values.push(patch.name.trim());
    }
    if (patch.idProvoz !== undefined) {
      sets.push('id_provoz = ?');
      values.push(patch.idProvoz.trim() || '11');
    }
    if (patch.idPokl !== undefined) {
      sets.push('id_pokl = ?');
      values.push(patch.idPokl.trim() || 'POKL-01');
    }
    if (patch.bankAccount !== undefined) {
      sets.push('bank_account = ?');
      values.push(normalizeBankAccountInput(patch.bankAccount));
    }
    if (patch.bankSwift !== undefined) {
      sets.push('bank_swift = ?');
      values.push(normalizeSwiftBic(patch.bankSwift));
    }
    if (patch.active !== undefined) {
      sets.push('active = ?');
      values.push(patch.active ? 1 : 0);
    }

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
      sets.push(
        'cert_file_name = NULL, cert_fingerprint = NULL, cert_encrypted_blob = NULL, cert_uploaded_at = NULL'
      );
    } else if (prodBase64 && prodFileName) {
      sets.push(
        'cert_file_name = ?, cert_fingerprint = ?, cert_encrypted_blob = ?, cert_uploaded_at = ?'
      );
      values.push(
        prodFileName.trim().slice(0, 180),
        sha256Hex(prodBase64),
        encryptCertificatePayload(prodBase64, prodPass),
        toMysqlDateTime(new Date().toISOString())
      );
    }

    if (patch.removePlaygroundCertificate) {
      sets.push(
        'playground_cert_file_name = NULL, playground_cert_fingerprint = NULL, playground_cert_encrypted_blob = NULL, playground_cert_uploaded_at = NULL'
      );
    } else if (patch.playgroundCertificateBase64 && patch.playgroundCertificateFileName) {
      sets.push(
        'playground_cert_file_name = ?, playground_cert_fingerprint = ?, playground_cert_encrypted_blob = ?, playground_cert_uploaded_at = ?'
      );
      values.push(
        patch.playgroundCertificateFileName.trim().slice(0, 180),
        sha256Hex(patch.playgroundCertificateBase64),
        encryptCertificatePayload(
          patch.playgroundCertificateBase64,
          patch.playgroundCertificatePassphrase ?? ''
        ),
        toMysqlDateTime(new Date().toISOString())
      );
    }

    if (sets.length > 0) {
      values.push(registerId, customerId);
      await this.pool.execute(
        `UPDATE registers SET ${sets.join(', ')} WHERE id = ? AND customer_id = ?`,
        values
      );
    }

    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT id, name, id_provoz, id_pokl, bank_account, bank_swift,
              cert_file_name, cert_fingerprint,
              (cert_encrypted_blob IS NOT NULL) AS has_cert,
              cert_uploaded_at,
              playground_cert_file_name, playground_cert_fingerprint,
              (playground_cert_encrypted_blob IS NOT NULL) AS has_playground_cert,
              playground_cert_uploaded_at,
              active, created_at
       FROM registers WHERE id = ? AND customer_id = ? LIMIT 1`,
      [registerId, customerId]
    );
    return rows.length > 0 ? mapRegisterRow(rows[0]) : null;
  }

  async deleteRegister(customerId: string, registerId: string): Promise<boolean> {
    const [res] = await this.pool.execute(
      'DELETE FROM registers WHERE id = ? AND customer_id = ?',
      [registerId, customerId]
    );
    const affected = (res as { affectedRows?: number }).affectedRows ?? 0;
    if (affected === 0) return false;

    const [rem] = await this.pool.execute<RowDataPacket[]>(
      'SELECT id FROM registers WHERE customer_id = ? ORDER BY created_at ASC LIMIT 1',
      [customerId]
    );
    const nextId = rem.length > 0 ? String(rem[0].id) : null;
    await this.pool.execute(
      'UPDATE customers SET active_register_id = ? WHERE id = ? AND active_register_id = ?',
      [nextId, customerId, registerId]
    );
    return true;
  }

  // ---- Refresh Tokens ----

  async saveRefreshToken(params: {
    tokenId: string;
    customerId: string;
    token: string;
    expiresAt: string;
  }): Promise<void> {
    await this.pool.execute(
      'DELETE FROM refresh_tokens WHERE customer_id = ? AND (revoked_at IS NOT NULL OR expires_at < NOW(3))',
      [params.customerId]
    );
    await this.pool.execute(
      `INSERT INTO refresh_tokens (token_id, customer_id, token_hash, expires_at)
       VALUES (?, ?, ?, ?)`,
      [params.tokenId, params.customerId, sha256Hex(params.token), toMysqlDateTime(params.expiresAt)]
    );
  }

  async verifyAndConsumeRefreshToken(tokenId: string, token: string): Promise<boolean> {
    const [res] = await this.pool.execute(
      `UPDATE refresh_tokens
       SET revoked_at = NOW(3)
       WHERE token_id = ? AND token_hash = ? AND revoked_at IS NULL AND expires_at > NOW(3)`,
      [tokenId, sha256Hex(token)]
    );
    return ((res as { affectedRows?: number }).affectedRows ?? 0) > 0;
  }

  async revokeRefreshToken(tokenId: string): Promise<void> {
    await this.pool.execute(
      'UPDATE refresh_tokens SET revoked_at = NOW(3) WHERE token_id = ?',
      [tokenId]
    );
  }

  // ---- Categories & Products (Lazy) ----

  async listCategories(customerId: string, includeInactive = false): Promise<CategorySummary[]> {
    const activeClause = includeInactive ? '' : 'AND c.active = 1';
    const prodActiveClause = includeInactive ? '' : 'AND p.active = 1';
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT c.id, c.name, c.sort_order, c.active,
              COUNT(p.id) AS product_count
       FROM categories c
       LEFT JOIN products p
         ON p.category_id = c.id AND p.customer_id = c.customer_id ${prodActiveClause}
       WHERE c.customer_id = ? ${activeClause}
       GROUP BY c.id, c.name, c.sort_order, c.active
       ORDER BY c.sort_order ASC`,
      [customerId]
    );
    return rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      sortOrder: Number(r.sort_order),
      active: Boolean(r.active),
      productCount: Number(r.product_count),
    }));
  }

  async createCategory(customerId: string, name: string): Promise<CategorySummary> {
    const [maxRows] = await this.pool.execute<RowDataPacket[]>(
      'SELECT COALESCE(MAX(sort_order), 0) AS m FROM categories WHERE customer_id = ?',
      [customerId]
    );
    const sortOrder = Number(maxRows[0]?.m ?? 0) + 1;
    const id = `cat-${crypto.randomUUID().slice(0, 8)}`;
    await this.pool.execute(
      'INSERT INTO categories (id, customer_id, name, sort_order, active) VALUES (?, ?, ?, ?, 1)',
      [id, customerId, name.trim(), sortOrder]
    );
    return { id, name: name.trim(), sortOrder, active: true, productCount: 0 };
  }

  async updateCategory(
    customerId: string,
    categoryId: string,
    patch: { name?: string; active?: boolean; sortOrder?: number }
  ): Promise<CategorySummary | null> {
    const sets: string[] = [];
    const values: SqlParam[] = [];
    if (patch.name !== undefined) {
      sets.push('name = ?');
      values.push(patch.name.trim());
    }
    if (patch.active !== undefined) {
      sets.push('active = ?');
      values.push(patch.active ? 1 : 0);
    }
    if (patch.sortOrder !== undefined) {
      sets.push('sort_order = ?');
      values.push(patch.sortOrder);
    }
    if (sets.length > 0) {
      values.push(categoryId, customerId);
      await this.pool.execute(
        `UPDATE categories SET ${sets.join(', ')} WHERE id = ? AND customer_id = ?`,
        values
      );
    }

    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT c.id, c.name, c.sort_order, c.active,
              (SELECT COUNT(*) FROM products p WHERE p.category_id = c.id AND p.customer_id = c.customer_id AND p.active = 1) AS product_count
       FROM categories c WHERE c.id = ? AND c.customer_id = ? LIMIT 1`,
      [categoryId, customerId]
    );
    if (rows.length === 0) return null;
    const r = rows[0];
    return {
      id: String(r.id),
      name: String(r.name),
      sortOrder: Number(r.sort_order),
      active: Boolean(r.active),
      productCount: Number(r.product_count),
    };
  }

  async deleteCategory(customerId: string, categoryId: string): Promise<boolean> {
    const [res] = await this.pool.execute(
      'DELETE FROM categories WHERE id = ? AND customer_id = ?',
      [categoryId, customerId]
    );
    return ((res as { affectedRows?: number }).affectedRows ?? 0) > 0;
  }

  async listProductsByCategory(params: {
    customerId: string;
    categoryId: string;
    limit: number;
    offset: number;
    includeInactive?: boolean;
  }): Promise<{ items: ProductItem[]; total: number; hasMore: boolean }> {
    const activeClause = params.includeInactive ? '' : 'AND active = 1';
    const [countRows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT COUNT(*) AS cnt FROM products WHERE customer_id = ? AND category_id = ? ${activeClause}`,
      [params.customerId, params.categoryId]
    );
    const total = Number(countRows[0]?.cnt ?? 0);

    const limitInt = Math.max(1, Math.min(100, Math.floor(params.limit)));
    const offsetInt = Math.max(0, Math.floor(params.offset));

    const [rows] = await this.pool.query<RowDataPacket[]>(
      `SELECT id, category_id, name, default_price, vat_rate, sort_order, active
       FROM products
       WHERE customer_id = ? AND category_id = ? ${activeClause}
       ORDER BY sort_order ASC
       LIMIT ? OFFSET ?`,
      [params.customerId, params.categoryId, limitInt, offsetInt]
    );

    const items: ProductItem[] = rows.map((r) => ({
      id: String(r.id),
      categoryId: String(r.category_id),
      name: String(r.name),
      defaultPrice: r.default_price === null ? null : Number(r.default_price),
      vatRate: (Number(r.vat_rate) === 21 ? 21 : Number(r.vat_rate) === 12 ? 12 : 0) as VatRate,
      sortOrder: Number(r.sort_order),
      active: Boolean(r.active),
    }));

    return { items, total, hasMore: offsetInt + items.length < total };
  }

  async createProduct(params: {
    customerId: string;
    categoryId: string;
    name: string;
    defaultPrice: number | null;
    vatRate: VatRate;
  }): Promise<ProductItem | null> {
    const [catRows] = await this.pool.execute<RowDataPacket[]>(
      'SELECT id FROM categories WHERE id = ? AND customer_id = ? LIMIT 1',
      [params.categoryId, params.customerId]
    );
    if (catRows.length === 0) return null;

    const [maxRows] = await this.pool.execute<RowDataPacket[]>(
      'SELECT COALESCE(MAX(sort_order), 0) AS m FROM products WHERE customer_id = ? AND category_id = ?',
      [params.customerId, params.categoryId]
    );
    const sortOrder = Number(maxRows[0]?.m ?? 0) + 1;
    const id = `prod-${crypto.randomUUID().slice(0, 8)}`;

    await this.pool.execute(
      `INSERT INTO products (id, customer_id, category_id, name, default_price, vat_rate, sort_order, active)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1)`,
      [id, params.customerId, params.categoryId, params.name.trim(), params.defaultPrice, params.vatRate, sortOrder]
    );

    return {
      id,
      categoryId: params.categoryId,
      name: params.name.trim(),
      defaultPrice: params.defaultPrice,
      vatRate: params.vatRate,
      sortOrder,
      active: true,
    };
  }

  async updateProduct(
    customerId: string,
    productId: string,
    patch: {
      name?: string;
      defaultPrice?: number | null;
      vatRate?: VatRate;
      categoryId?: string;
      active?: boolean;
    }
  ): Promise<ProductItem | null> {
    const sets: string[] = [];
    const values: SqlParam[] = [];
    if (patch.name !== undefined) {
      sets.push('name = ?');
      values.push(patch.name.trim());
    }
    if (patch.defaultPrice !== undefined) {
      sets.push('default_price = ?');
      values.push(patch.defaultPrice);
    }
    if (patch.vatRate !== undefined) {
      sets.push('vat_rate = ?');
      values.push(patch.vatRate);
    }
    if (patch.categoryId !== undefined) {
      sets.push('category_id = ?');
      values.push(patch.categoryId);
    }
    if (patch.active !== undefined) {
      sets.push('active = ?');
      values.push(patch.active ? 1 : 0);
    }

    if (sets.length > 0) {
      values.push(productId, customerId);
      await this.pool.execute(
        `UPDATE products SET ${sets.join(', ')} WHERE id = ? AND customer_id = ?`,
        values
      );
    }

    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT id, category_id, name, default_price, vat_rate, sort_order, active
       FROM products WHERE id = ? AND customer_id = ? LIMIT 1`,
      [productId, customerId]
    );
    if (rows.length === 0) return null;
    const r = rows[0];
    return {
      id: String(r.id),
      categoryId: String(r.category_id),
      name: String(r.name),
      defaultPrice: r.default_price === null ? null : Number(r.default_price),
      vatRate: (Number(r.vat_rate) === 21 ? 21 : Number(r.vat_rate) === 12 ? 12 : 0) as VatRate,
      sortOrder: Number(r.sort_order),
      active: Boolean(r.active),
    };
  }

  async deleteProduct(customerId: string, productId: string): Promise<boolean> {
    const [res] = await this.pool.execute(
      'DELETE FROM products WHERE id = ? AND customer_id = ?',
      [productId, customerId]
    );
    return ((res as { affectedRows?: number }).affectedRows ?? 0) > 0;
  }

  // ---- Receipts ----

  async nextReceiptNumber(customerId: string): Promise<string> {
    const year = new Date().getFullYear();
    const conn = await this.pool.getConnection();
    try {
      await conn.beginTransaction();
      const [rows] = await conn.execute<RowDataPacket[]>(
        'SELECT receipt_seq_year, receipt_seq_num FROM customers WHERE id = ? FOR UPDATE',
        [customerId]
      );
      if (rows.length === 0) {
        await conn.rollback();
        return `${year}-0001`;
      }
      const prevYear = Number(rows[0].receipt_seq_year);
      const nextNum = prevYear === year ? Number(rows[0].receipt_seq_num) + 1 : 1;
      await conn.execute(
        'UPDATE customers SET receipt_seq_year = ?, receipt_seq_num = ? WHERE id = ?',
        [year, nextNum, customerId]
      );
      await conn.commit();
      return `${year}-${String(nextNum).padStart(4, '0')}`;
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  }

  async generateUniqueVariableSymbol(customerId: string, dateIso?: string): Promise<string> {
    const prefix = formatCzechYymmdd(dateIso);
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      'SELECT variable_symbol FROM receipts WHERE customer_id = ? AND variable_symbol LIKE ?',
      [customerId, `${prefix}%`]
    );
    const used = new Set<string>();
    for (const row of rows) {
      if (row.variable_symbol) used.add(String(row.variable_symbol));
    }
    return pickRandomUnusedVs(prefix, used);
  }

  async isVariableSymbolUsed(customerId: string, variableSymbol: string): Promise<boolean> {
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      'SELECT 1 FROM receipts WHERE customer_id = ? AND variable_symbol = ? LIMIT 1',
      [customerId, variableSymbol]
    );
    return rows.length > 0;
  }

  async insertReceipt(customerId: string, receipt: ReceiptDetail): Promise<ReceiptDetail> {
    const conn = await this.pool.getConnection();
    try {
      await conn.beginTransaction();
      await conn.execute(
        `INSERT INTO receipts (
          id, customer_id, register_id, register_name, id_provoz, id_pokl,
          receipt_number, variable_symbol, client_offline_id, offline_snapshot_json, created_at, sale_date, sale_month,
          total_amount, is_summary_only, payment_method, cash_received, cash_change,
          is_vat_payer_snapshot, eet_requested, eet_status, eet_environment, eet_mode,
          eet_fik, eet_bkp, eet_pkp, eet_generated_offline_at, eet_sent_at,
          eet_attempts, eet_last_error, eet_xml_payload, eet_json_payload, eet_response_xml,
          is_storno, storno_of_receipt_number, stornoed_by_receipt_no,
          qr_payload, spayd_payload, printed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          receipt.id,
          customerId,
          receipt.registerId && receipt.registerId !== 'default' ? receipt.registerId : null,
          receipt.registerName,
          receipt.idProvoz,
          receipt.idPokl,
          receipt.receiptNumber,
          receipt.variableSymbol ?? null,
          receipt.clientOfflineId ?? null,
          receipt.offlineSnapshot ? JSON.stringify(receipt.offlineSnapshot) : null,
          toMysqlDateTime(receipt.createdAt),
          receipt.saleDate,
          receipt.saleMonth,
          receipt.totalAmount,
          receipt.isSummaryOnly ? 1 : 0,
          receipt.paymentMethod,
          receipt.cashReceived ?? null,
          receipt.cashChange ?? null,
          receipt.isVatPayerSnapshot ? 1 : 0,
          receipt.eet.requested ? 1 : 0,
          receipt.eet.status,
          receipt.eet.environment,
          receipt.eet.mode,
          receipt.eet.fik ?? null,
          receipt.eet.bkp ?? null,
          receipt.eet.pkp ?? null,
          toMysqlDateTime(receipt.eet.generatedOfflineAt),
          toMysqlDateTime(receipt.eet.sentAt),
          receipt.eet.attempts,
          receipt.eet.lastError ?? null,
          receipt.eet.xmlPayload ?? null,
          receipt.eet.jsonPayload ?? null,
          receipt.eet.responseXml ?? null,
          receipt.isStorno ? 1 : 0,
          receipt.stornoOfReceiptNumber ?? null,
          receipt.stornoedByReceiptNumber ?? null,
          receipt.qrPayload,
          receipt.spaydPayload ?? null,
          toMysqlDateTime(receipt.printedAt),
        ]
      );

      for (const item of receipt.items) {
        await conn.execute(
          `INSERT INTO receipt_items (id, receipt_id, product_id, category_name, name, unit_price, quantity, vat_rate)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            `ri-${crypto.randomUUID().slice(0, 10)}`,
            receipt.id,
            item.productId,
            item.categoryName,
            item.name,
            item.unitPrice,
            item.quantity,
            item.vatRate,
          ]
        );
      }

      for (const tx of receipt.eet.transmissions) {
        await conn.execute(
          `INSERT INTO eet_transmissions (id, receipt_id, customer_id, attempted_at, environment, outcome, first_submission, fik, message)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            tx.id,
            receipt.id,
            customerId,
            toMysqlDateTime(tx.attemptedAt),
            tx.environment,
            tx.outcome,
            tx.firstSubmission ? 1 : 0,
            tx.fik ?? null,
            tx.message.slice(0, 255),
          ]
        );
      }

      await conn.commit();
      return receipt;
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  }

  private async hydrateReceiptRows(customerId: string, rows: RowDataPacket[]): Promise<ReceiptDetail[]> {
    if (rows.length === 0) return [];
    const ids = rows.map((r) => String(r.id));
    const placeholders = ids.map(() => '?').join(',');

    const [itemRows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT id, receipt_id, product_id, category_name, name, unit_price, quantity, vat_rate
       FROM receipt_items WHERE receipt_id IN (${placeholders})`,
      ids
    );
    const [txRows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT id, receipt_id, attempted_at, environment, outcome, first_submission, fik, message
       FROM eet_transmissions WHERE receipt_id IN (${placeholders}) AND customer_id = ?
       ORDER BY attempted_at ASC`,
      [...ids, customerId]
    );

    const itemsByReceipt = new Map<string, CartItem[]>();
    for (const r of itemRows) {
      const rid = String(r.receipt_id);
      const list = itemsByReceipt.get(rid) ?? [];
      list.push({
        lineId: String(r.id),
        productId: r.product_id ? String(r.product_id) : null,
        categoryName: String(r.category_name || ''),
        name: String(r.name),
        unitPrice: r.unit_price === null ? null : Number(r.unit_price),
        quantity: Number(r.quantity),
        vatRate: (Number(r.vat_rate) === 21 ? 21 : Number(r.vat_rate) === 12 ? 12 : 0) as VatRate,
      });
      itemsByReceipt.set(rid, list);
    }

    const txByReceipt = new Map<string, EetTransmissionLog[]>();
    for (const t of txRows) {
      const rid = String(t.receipt_id);
      const list = txByReceipt.get(rid) ?? [];
      list.push({
        id: String(t.id),
        attemptedAt: toIso(t.attempted_at),
        environment: (t.environment === 'production' ? 'production' : 'playground') as EetEnvironment,
        outcome: t.outcome as EetTransmissionLog['outcome'],
        firstSubmission: Boolean(t.first_submission),
        fik: t.fik ? String(t.fik) : undefined,
        message: String(t.message || ''),
      });
      txByReceipt.set(rid, list);
    }

    return rows.map((r): ReceiptDetail => {
      const rid = String(r.id);
      const items = itemsByReceipt.get(rid) ?? [];
      const isVatPayerSnapshot = Boolean(r.is_vat_payer_snapshot);
      const parseOfflineSnapshot = (): OfflineReceiptSnapshot | undefined => {
        if (r.offline_snapshot_json) {
          try {
            const parsed = JSON.parse(String(r.offline_snapshot_json)) as OfflineReceiptSnapshot;
            if (parsed && typeof parsed.receiptNumber === 'string' && typeof parsed.createdAt === 'string') {
              return parsed;
            }
          } catch {
            // fallback below
          }
        }
        const eetStatus = r.eet_status as EetDeliveryStatus;
        const generatedOfflineAt = toIsoNullable(r.eet_generated_offline_at);
        if (
          Boolean(r.eet_requested) &&
          (generatedOfflineAt ||
            eetStatus === 'sent_delayed' ||
            eetStatus === 'pending_offline' ||
            eetStatus === 'expired_offline')
        ) {
          return {
            receiptNumber: String(r.receipt_number),
            createdAt: generatedOfflineAt ?? toIso(r.created_at),
            ...(toIsoNullable(r.printed_at) ? { printedAt: toIsoNullable(r.printed_at) } : {}),
            ...(r.eet_bkp ? { bkp: String(r.eet_bkp) } : {}),
            ...(r.eet_pkp ? { pkp: String(r.eet_pkp) } : {}),
            eetMode: (r.eet_mode === 'simplified' ? 'simplified' : 'regular') as EetMode,
            eetEnvironment: (r.eet_environment === 'production' ? 'production' : 'playground') as EetEnvironment,
            source: r.client_offline_id ? 'device_offline' : 'server_offline',
          };
        }
        return undefined;
      };
      const offlineSnapshot = parseOfflineSnapshot();
      return {
        id: rid,
        receiptNumber: String(r.receipt_number),
        variableSymbol: r.variable_symbol ? String(r.variable_symbol) : undefined,
        clientOfflineId: r.client_offline_id ? String(r.client_offline_id) : undefined,
        ...(offlineSnapshot ? { offlineSnapshot } : {}),
        createdAt: toIso(r.created_at),
        saleDate: toDateOnly(r.sale_date),
        saleMonth: String(r.sale_month),
        registerId: r.register_id ? String(r.register_id) : null,
        registerName: String(r.register_name || r.id_pokl || ''),
        idProvoz: String(r.id_provoz || '11'),
        idPokl: String(r.id_pokl || 'POKL-01'),
        items,
        totalAmount: r.total_amount === null ? null : Number(r.total_amount),
        isSummaryOnly: Boolean(r.is_summary_only),
        paymentMethod: (r.payment_method || 'cash') as PaymentMethod,
        cashReceived: r.cash_received === null ? undefined : Number(r.cash_received),
        cashChange: r.cash_change === null ? undefined : Number(r.cash_change),
        isVatPayerSnapshot,
        vatBreakdown: calculateVatBreakdownServer(items, isVatPayerSnapshot),
        eet: {
          requested: Boolean(r.eet_requested),
          status: r.eet_status as EetDeliveryStatus,
          environment: (r.eet_environment === 'production' ? 'production' : 'playground') as EetEnvironment,
          mode: (r.eet_mode === 'simplified' ? 'simplified' : 'regular') as EetMode,
          fik: r.eet_fik ? String(r.eet_fik) : undefined,
          bkp: r.eet_bkp ? String(r.eet_bkp) : undefined,
          pkp: r.eet_pkp ? String(r.eet_pkp) : undefined,
          generatedOfflineAt: toIsoNullable(r.eet_generated_offline_at),
          sentAt: toIsoNullable(r.eet_sent_at),
          attempts: Number(r.eet_attempts || 0),
          lastError: r.eet_last_error ? String(r.eet_last_error) : undefined,
          xmlPayload: r.eet_xml_payload ? String(r.eet_xml_payload) : undefined,
          jsonPayload: r.eet_json_payload ? String(r.eet_json_payload) : undefined,
          responseXml: r.eet_response_xml ? String(r.eet_response_xml) : undefined,
          transmissions: txByReceipt.get(rid) ?? [],
        },
        isStorno: Boolean(r.is_storno),
        stornoOfReceiptNumber: r.storno_of_receipt_number ? String(r.storno_of_receipt_number) : undefined,
        stornoedByReceiptNumber: r.stornoed_by_receipt_no ? String(r.stornoed_by_receipt_no) : undefined,
        qrPayload: String(r.qr_payload || ''),
        spaydPayload: r.spayd_payload ? String(r.spayd_payload) : undefined,
        printedAt: toIsoNullable(r.printed_at),
      };
    });
  }

  async getReceiptDetail(customerId: string, receiptId: string): Promise<ReceiptDetail | null> {
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      'SELECT * FROM receipts WHERE id = ? AND customer_id = ? LIMIT 1',
      [receiptId, customerId]
    );
    const hydrated = await this.hydrateReceiptRows(customerId, rows);
    const detail = hydrated[0] ?? null;
    if (detail && detail.stornoedByReceiptNumber) {
      const [stornoRows] = await this.pool.execute<RowDataPacket[]>(
        `SELECT * FROM receipts
         WHERE customer_id = ?
           AND (receipt_number = ? OR (is_storno = 1 AND storno_of_receipt_number = ?))
         LIMIT 1`,
        [customerId, detail.stornoedByReceiptNumber, detail.receiptNumber]
      );
      const stornoHydrated = await this.hydrateReceiptRows(customerId, stornoRows);
      const stornoDoc = stornoHydrated[0];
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
    }
    return detail;
  }

  async findReceiptByClientOfflineId(
    customerId: string,
    clientOfflineId: string
  ): Promise<ReceiptDetail | null> {
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      'SELECT id FROM receipts WHERE customer_id = ? AND client_offline_id = ? LIMIT 1',
      [customerId, clientOfflineId]
    );
    if (rows.length === 0) return null;
    return this.getReceiptDetail(customerId, String(rows[0].id));
  }

  async updateReceipt(
    customerId: string,
    receiptId: string,
    updater: (r: ReceiptDetail) => ReceiptDetail
  ): Promise<ReceiptDetail | null> {
    const current = await this.getReceiptDetail(customerId, receiptId);
    if (!current) return null;
    const updated = updater(current);

    const conn = await this.pool.getConnection();
    try {
      await conn.beginTransaction();
      await conn.execute(
        `UPDATE receipts
         SET eet_status = ?, eet_environment = ?, eet_fik = ?, eet_bkp = ?, eet_pkp = ?,
             eet_generated_offline_at = ?, eet_sent_at = ?, eet_attempts = ?, eet_last_error = ?,
             eet_xml_payload = ?, eet_json_payload = ?, eet_response_xml = ?,
             offline_snapshot_json = ?,
             stornoed_by_receipt_no = ?, qr_payload = ?, spayd_payload = ?,
             printed_at = ?
         WHERE id = ? AND customer_id = ?`,
        [
          updated.eet.status,
          updated.eet.environment,
          updated.eet.fik ?? null,
          updated.eet.bkp ?? null,
          updated.eet.pkp ?? null,
          toMysqlDateTime(updated.eet.generatedOfflineAt),
          toMysqlDateTime(updated.eet.sentAt),
          updated.eet.attempts,
          updated.eet.lastError ?? null,
          updated.eet.xmlPayload ?? null,
          updated.eet.jsonPayload ?? null,
          updated.eet.responseXml ?? null,
          updated.offlineSnapshot ? JSON.stringify(updated.offlineSnapshot) : null,
          updated.stornoedByReceiptNumber ?? null,
          updated.qrPayload,
          updated.spaydPayload ?? null,
          toMysqlDateTime(updated.printedAt),
          receiptId,
          customerId,
        ]
      );

      // Insert any newly added transmissions
      const existingTxIds = new Set(current.eet.transmissions.map((t) => t.id));
      for (const tx of updated.eet.transmissions) {
        if (!existingTxIds.has(tx.id)) {
          await conn.execute(
            `INSERT INTO eet_transmissions (id, receipt_id, customer_id, attempted_at, environment, outcome, first_submission, fik, message)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              tx.id,
              receiptId,
              customerId,
              toMysqlDateTime(tx.attemptedAt),
              tx.environment,
              tx.outcome,
              tx.firstSubmission ? 1 : 0,
              tx.fik ?? null,
              tx.message.slice(0, 255),
            ]
          );
        }
      }

      await conn.commit();
      return updated;
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  }

  async listAvailableMonths(customerId: string): Promise<string[]> {
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      'SELECT DISTINCT sale_month FROM receipts WHERE customer_id = ? ORDER BY sale_month DESC',
      [customerId]
    );
    const set = new Set<string>([new Date().toISOString().slice(0, 7)]);
    for (const r of rows) set.add(String(r.sale_month));
    return Array.from(set).sort((a, b) => b.localeCompare(a));
  }

  private buildReceiptFilterSql(
    filters?: Partial<ReceiptFilters>,
    alias = ''
  ): { sql: string; args: SqlParam[] } {
    const prefix = alias ? `${alias}.` : '';
    const clauses: string[] = [];
    const args: SqlParam[] = [];

    if (filters?.paymentMethod === 'cash' || filters?.paymentMethod === 'qr') {
      clauses.push(`${prefix}payment_method = ?`);
      args.push(filters.paymentMethod);
    }
    if (filters?.eetEnvironment === 'production') {
      clauses.push(
        `${prefix}eet_requested = 1 AND ${prefix}eet_status <> 'not_registered' AND ${prefix}eet_environment = ?`
      );
      args.push('production');
    } else if (filters?.eetEnvironment === 'playground') {
      clauses.push(
        `${prefix}eet_requested = 1 AND ${prefix}eet_status <> 'not_registered' AND COALESCE(${prefix}eet_environment, 'playground') <> ?`
      );
      args.push('production');
    } else if (filters?.eetEnvironment === 'none') {
      clauses.push(`(${prefix}eet_requested = 0 OR ${prefix}eet_status = 'not_registered')`);
    }
    if (
      filters?.eetStatus === 'sent_immediate' ||
      filters?.eetStatus === 'sent_delayed' ||
      filters?.eetStatus === 'pending_offline' ||
      filters?.eetStatus === 'expired_offline' ||
      filters?.eetStatus === 'not_registered'
    ) {
      clauses.push(`${prefix}eet_status = ?`);
      args.push(filters.eetStatus);
    }
    if (filters?.printed === 'printed') {
      clauses.push(`${prefix}printed_at IS NOT NULL`);
    } else if (filters?.printed === 'unprinted') {
      clauses.push(`${prefix}printed_at IS NULL`);
    }
    if (filters?.storno === 'active') {
      clauses.push(`${prefix}is_storno = 0 AND ${prefix}stornoed_by_receipt_no IS NULL`);
    } else if (filters?.storno === 'stornoed') {
      clauses.push(`${prefix}stornoed_by_receipt_no IS NOT NULL`);
    } else if (filters?.storno === 'storno_doc') {
      clauses.push(`${prefix}is_storno = 1`);
    }
    if (filters?.dateFrom && /^\d{4}-\d{2}-\d{2}$/.test(filters.dateFrom)) {
      clauses.push(`${prefix}sale_date >= ?`);
      args.push(filters.dateFrom);
    }
    if (filters?.dateTo && /^\d{4}-\d{2}-\d{2}$/.test(filters.dateTo)) {
      clauses.push(`${prefix}sale_date <= ?`);
      args.push(filters.dateTo);
    }

    return {
      sql: clauses.length > 0 ? `AND ${clauses.join(' AND ')}` : '',
      args,
    };
  }

  async listDaySummaries(
    customerId: string,
    month: string,
    filters?: Partial<ReceiptFilters>
  ): Promise<{ days: DaySummary[]; pendingEetTotal: number }> {
    const [pendingRows] = await this.pool.execute<RowDataPacket[]>(
      "SELECT COUNT(*) AS cnt FROM receipts WHERE customer_id = ? AND eet_status = 'pending_offline'",
      [customerId]
    );
    const pendingEetTotal = Number(pendingRows[0]?.cnt ?? 0);
    const extra = this.buildReceiptFilterSql(filters);

    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT
        DATE_FORMAT(sale_date, '%Y-%m-%d') AS sale_date_str,
        COUNT(*) AS receipt_count,
        SUM(CASE WHEN is_storno = 1 THEN 1 ELSE 0 END) AS storno_count,
        COALESCE(SUM(CASE WHEN is_summary_only = 0 THEN total_amount ELSE 0 END), 0) AS total_net,
        COALESCE(SUM(CASE WHEN is_summary_only = 0 AND payment_method = 'cash' THEN total_amount ELSE 0 END), 0) AS cash_amt,
        COALESCE(SUM(CASE WHEN is_summary_only = 0 AND payment_method = 'qr' THEN total_amount ELSE 0 END), 0) AS qr_amt,
        COALESCE(SUM(CASE WHEN is_summary_only = 0 AND payment_method = 'card' THEN total_amount ELSE 0 END), 0) AS card_amt,
        SUM(CASE WHEN eet_status = 'sent_immediate' THEN 1 ELSE 0 END) AS eet_immediate_count,
        SUM(CASE WHEN eet_status = 'sent_delayed' THEN 1 ELSE 0 END) AS eet_delayed_count,
        SUM(CASE WHEN eet_status = 'pending_offline' THEN 1 ELSE 0 END) AS eet_pending_count,
        SUM(CASE WHEN eet_status = 'expired_offline' THEN 1 ELSE 0 END) AS eet_expired_count,
        SUM(CASE WHEN eet_status = 'not_registered' THEN 1 ELSE 0 END) AS non_eet_count,
        SUM(CASE WHEN is_summary_only = 1 THEN 1 ELSE 0 END) AS summary_only_count
      FROM receipts
      WHERE customer_id = ? AND sale_month = ? ${extra.sql}
      GROUP BY sale_date
      ORDER BY sale_date DESC`,
      [customerId, month, ...extra.args]
    );

    const days: DaySummary[] = rows.map((r) => ({
      date: String(r.sale_date_str),
      receiptCount: Number(r.receipt_count),
      stornoCount: Number(r.storno_count),
      totalNetAmount: Math.round(Number(r.total_net) * 100) / 100,
      cashAmount: Math.round(Number(r.cash_amt) * 100) / 100,
      qrAmount: Math.round(Number(r.qr_amt) * 100) / 100,
      cardAmount: Math.round(Number(r.card_amt) * 100) / 100,
      eetImmediateCount: Number(r.eet_immediate_count),
      eetDelayedCount: Number(r.eet_delayed_count),
      eetPendingCount: Number(r.eet_pending_count),
      eetExpiredCount: Number(r.eet_expired_count),
      nonEetCount: Number(r.non_eet_count),
      summaryOnlyCount: Number(r.summary_only_count),
    }));

    return { days, pendingEetTotal };
  }

  async getRevenueCalendar(
    customerId: string,
    requestedYear?: number
  ): Promise<RevenueCalendarResponse> {
    const currentYear = new Date().getFullYear();
    const year =
      typeof requestedYear === 'number' &&
      Number.isInteger(requestedYear) &&
      requestedYear >= 2000 &&
      requestedYear <= 2100
        ? requestedYear
        : currentYear;

    const qualifyingWhere = `(eet_requested = 0 OR eet_status = 'not_registered' OR eet_environment = 'production')`;

    const [yearRows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT DISTINCT YEAR(sale_date) AS yr
       FROM receipts
       WHERE customer_id = ? AND ${qualifyingWhere}
       ORDER BY yr DESC`,
      [customerId]
    );

    const yearsSet = new Set<number>([currentYear]);
    for (const row of yearRows) {
      const yr = Number(row.yr);
      if (Number.isInteger(yr) && yr >= 2000 && yr <= 2100) {
        yearsSet.add(yr);
      }
    }

    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT
        DATE_FORMAT(sale_date, '%Y-%m-%d') AS sale_date_str,
        COUNT(*) AS receipt_count,
        SUM(CASE WHEN is_storno = 1 THEN 1 ELSE 0 END) AS storno_count,
        COALESCE(SUM(CASE WHEN is_summary_only = 0 THEN total_amount ELSE 0 END), 0) AS total_net,
        COALESCE(SUM(CASE WHEN is_summary_only = 0 AND payment_method = 'cash' THEN total_amount ELSE 0 END), 0) AS cash_amt,
        COALESCE(SUM(CASE WHEN is_summary_only = 0 AND payment_method = 'qr' THEN total_amount ELSE 0 END), 0) AS qr_amt,
        COALESCE(SUM(CASE WHEN is_summary_only = 0 AND payment_method = 'card' THEN total_amount ELSE 0 END), 0) AS card_amt,
        COALESCE(SUM(
          CASE
            WHEN is_summary_only = 0
              AND eet_requested = 1
              AND eet_environment = 'production'
              AND eet_status IN ('sent_immediate', 'sent_delayed')
            THEN total_amount
            ELSE 0
          END
        ), 0) AS eet_sent_amt
      FROM receipts
      WHERE customer_id = ?
        AND sale_date >= ?
        AND sale_date <= ?
        AND ${qualifyingWhere}
      GROUP BY sale_date
      ORDER BY sale_date ASC`,
      [customerId, `${year}-01-01`, `${year}-12-31`]
    );

    const monthMap = new Map<string, RevenueCalendarMonth>();
    const totals = {
      receiptCount: 0,
      stornoCount: 0,
      cashAmount: 0,
      qrAmount: 0,
      cardAmount: 0,
      eetSentAmount: 0,
      totalNetAmount: 0,
    };

    for (const r of rows) {
      const dateStr = String(r.sale_date_str);
      const day: RevenueCalendarDay = {
        date: dateStr,
        receiptCount: Number(r.receipt_count),
        stornoCount: Number(r.storno_count),
        cashAmount: Math.round(Number(r.cash_amt) * 100) / 100,
        qrAmount: Math.round(Number(r.qr_amt) * 100) / 100,
        cardAmount: Math.round(Number(r.card_amt) * 100) / 100,
        eetSentAmount: Math.round(Number(r.eet_sent_amt) * 100) / 100,
        totalNetAmount: Math.round(Number(r.total_net) * 100) / 100,
      };

      const monthKey = dateStr.slice(0, 7);
      const monthNumber = Number(dateStr.slice(5, 7));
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

  async listReceiptsByDate(params: {
    customerId: string;
    date: string;
    limit: number;
    offset: number;
    eetFilter?: string;
    filters?: Partial<ReceiptFilters>;
  }): Promise<{ items: ReceiptListItem[]; total: number; hasMore: boolean }> {
    const hasFilter = Boolean(params.eetFilter && params.eetFilter !== 'all');
    const extra = this.buildReceiptFilterSql(params.filters, 'r');
    const filterSql = `${hasFilter ? 'AND r.eet_status = ?' : ''} ${extra.sql}`;
    const baseArgs: SqlParam[] = hasFilter
      ? [params.customerId, params.date, params.eetFilter!, ...extra.args]
      : [params.customerId, params.date, ...extra.args];

    const [countRows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT COUNT(*) AS cnt FROM receipts r WHERE r.customer_id = ? AND r.sale_date = ? ${filterSql}`,
      baseArgs
    );
    const total = Number(countRows[0]?.cnt ?? 0);

    const limitInt = Math.max(1, Math.min(100, Math.floor(params.limit)));
    const offsetInt = Math.max(0, Math.floor(params.offset));

    const [rows] = await this.pool.query<RowDataPacket[]>(
      `SELECT
        r.id, r.receipt_number, r.variable_symbol, r.client_offline_id, r.offline_snapshot_json,
        r.created_at, DATE_FORMAT(r.sale_date, '%Y-%m-%d') AS sale_date_str,
        r.register_name, r.id_pokl, r.total_amount, r.is_summary_only, r.payment_method,
        r.eet_requested, r.eet_status, r.eet_environment, r.eet_fik, r.eet_bkp,
        r.eet_generated_offline_at, r.eet_sent_at, r.printed_at,
        r.is_storno, r.storno_of_receipt_number, r.stornoed_by_receipt_no,
        MAX(sr.created_at) AS stornoed_at,
        MAX(sr.eet_status) AS storno_eet_status,
        MAX(sr.eet_sent_at) AS storno_eet_sent_at,
        COALESCE(SUM(ri.quantity), 0) AS items_count,
        GROUP_CONCAT(CONCAT(ri.quantity, '× ', ri.name) SEPARATOR ', ') AS items_preview
      FROM receipts r
      LEFT JOIN receipt_items ri ON ri.receipt_id = r.id
      LEFT JOIN receipts sr ON sr.customer_id = r.customer_id AND sr.receipt_number = r.stornoed_by_receipt_no
      WHERE r.customer_id = ? AND r.sale_date = ? ${filterSql}
      GROUP BY r.id
      ORDER BY r.created_at DESC
      LIMIT ? OFFSET ?`,
      [...baseArgs, limitInt, offsetInt]
    );

    const items: ReceiptListItem[] = rows.map((r) => this.mapReceiptListRow(r));

    return { items, total, hasMore: offsetInt + items.length < total };
  }

  private mapReceiptListRow(r: RowDataPacket): ReceiptListItem {
    let offlineSnapshot: OfflineReceiptSnapshotSummary | undefined;
    if (r.offline_snapshot_json) {
      try {
        const parsed = JSON.parse(String(r.offline_snapshot_json)) as OfflineReceiptSnapshot;
        if (parsed && typeof parsed.receiptNumber === 'string' && typeof parsed.createdAt === 'string') {
          offlineSnapshot = {
            receiptNumber: parsed.receiptNumber,
            createdAt: parsed.createdAt,
            ...(parsed.printedAt ? { printedAt: parsed.printedAt } : {}),
            ...(parsed.syncedToServerAt ? { syncedToServerAt: parsed.syncedToServerAt } : {}),
            ...(parsed.bkp ? { bkp: parsed.bkp } : {}),
            source: parsed.source,
          };
        }
      } catch {
        // fallback below
      }
    }
    const eetStatus = r.eet_status as EetDeliveryStatus;
    const eetGeneratedOfflineAt = toIsoNullable(r.eet_generated_offline_at);
    if (
      !offlineSnapshot &&
      Boolean(r.eet_requested) &&
      (eetGeneratedOfflineAt ||
        eetStatus === 'sent_delayed' ||
        eetStatus === 'pending_offline' ||
        eetStatus === 'expired_offline')
    ) {
      offlineSnapshot = {
        receiptNumber: String(r.receipt_number),
        createdAt: eetGeneratedOfflineAt ?? toIso(r.created_at),
        ...(toIsoNullable(r.printed_at) ? { printedAt: toIsoNullable(r.printed_at) } : {}),
        ...(r.eet_bkp ? { bkp: String(r.eet_bkp) } : {}),
        source: r.client_offline_id ? 'device_offline' : 'server_offline',
      };
    }

    return {
      id: String(r.id),
      receiptNumber: String(r.receipt_number),
      variableSymbol: r.variable_symbol ? String(r.variable_symbol) : undefined,
      clientOfflineId: r.client_offline_id ? String(r.client_offline_id) : undefined,
      ...(offlineSnapshot ? { offlineSnapshot } : {}),
      createdAt: toIso(r.created_at),
      saleDate: String(r.sale_date_str),
      registerName: String(r.register_name || r.id_pokl || ''),
      totalAmount: r.total_amount === null ? null : Number(r.total_amount),
      isSummaryOnly: Boolean(r.is_summary_only),
      paymentMethod: r.payment_method as PaymentMethod,
      eetRequested: Boolean(r.eet_requested),
      eetStatus,
      eetEnvironment: (r.eet_environment === 'production' ? 'production' : 'playground') as EetEnvironment,
      eetFik: r.eet_fik ? String(r.eet_fik) : undefined,
      eetGeneratedOfflineAt,
      eetSentAt: toIsoNullable(r.eet_sent_at),
      isStorno: Boolean(r.is_storno),
      stornoOfReceiptNumber: r.storno_of_receipt_number ? String(r.storno_of_receipt_number) : undefined,
      stornoedByReceiptNumber: r.stornoed_by_receipt_no ? String(r.stornoed_by_receipt_no) : undefined,
      stornoedAt: toIsoNullable(r.stornoed_at),
      stornoEetStatus: r.storno_eet_status ? (String(r.storno_eet_status) as EetDeliveryStatus) : undefined,
      stornoEetSentAt: toIsoNullable(r.storno_eet_sent_at),
      itemsCount: Number(r.items_count || 0),
      itemsPreview: String(r.items_preview || ''),
      printedAt: toIsoNullable(r.printed_at),
    };
  }

  async listRecentReceipts(params: {
    customerId: string;
    limit: number;
    offset: number;
    search?: string;
    filters?: Partial<ReceiptFilters>;
  }): Promise<{ items: ReceiptListItem[]; total: number; hasMore: boolean }> {
    const q = (params.search ?? '').trim();
    const hasSearch = q.length > 0;
    const like = `%${q}%`;
    const extra = this.buildReceiptFilterSql(params.filters, 'r');
    const searchSql = `${
      hasSearch
        ? `AND (r.receipt_number LIKE ? OR r.variable_symbol LIKE ? OR r.register_name LIKE ? OR EXISTS (SELECT 1 FROM receipt_items ri2 WHERE ri2.receipt_id = r.id AND ri2.name LIKE ?))`
        : ''
    } ${extra.sql}`;
    const baseArgs: SqlParam[] = hasSearch
      ? [params.customerId, like, like, like, like, ...extra.args]
      : [params.customerId, ...extra.args];

    const [countRows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT COUNT(*) AS cnt FROM receipts r WHERE r.customer_id = ? ${searchSql}`,
      baseArgs
    );
    const total = Number(countRows[0]?.cnt ?? 0);

    const limitInt = Math.max(1, Math.min(100, Math.floor(params.limit)));
    const offsetInt = Math.max(0, Math.floor(params.offset));

    const [rows] = await this.pool.query<RowDataPacket[]>(
      `SELECT
        r.id, r.receipt_number, r.variable_symbol, r.client_offline_id, r.offline_snapshot_json,
        r.created_at, DATE_FORMAT(r.sale_date, '%Y-%m-%d') AS sale_date_str,
        r.register_name, r.id_pokl, r.total_amount, r.is_summary_only, r.payment_method,
        r.eet_requested, r.eet_status, r.eet_environment, r.eet_fik, r.eet_bkp,
        r.eet_generated_offline_at, r.eet_sent_at, r.printed_at,
        r.is_storno, r.storno_of_receipt_number, r.stornoed_by_receipt_no,
        MAX(sr.created_at) AS stornoed_at,
        MAX(sr.eet_status) AS storno_eet_status,
        MAX(sr.eet_sent_at) AS storno_eet_sent_at,
        COALESCE(SUM(ri.quantity), 0) AS items_count,
        GROUP_CONCAT(CONCAT(ri.quantity, '× ', ri.name) SEPARATOR ', ') AS items_preview
      FROM receipts r
      LEFT JOIN receipt_items ri ON ri.receipt_id = r.id
      LEFT JOIN receipts sr ON sr.customer_id = r.customer_id AND sr.receipt_number = r.stornoed_by_receipt_no
      WHERE r.customer_id = ? ${searchSql}
      GROUP BY r.id
      ORDER BY r.created_at DESC
      LIMIT ? OFFSET ?`,
      [...baseArgs, limitInt, offsetInt]
    );

    const items: ReceiptListItem[] = rows.map((r) => this.mapReceiptListRow(r));

    return { items, total, hasMore: offsetInt + items.length < total };
  }

  async listPendingEetReceipts(customerId: string): Promise<ReceiptDetail[]> {
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      "SELECT * FROM receipts WHERE customer_id = ? AND eet_status = 'pending_offline' ORDER BY created_at ASC",
      [customerId]
    );
    return this.hydrateReceiptRows(customerId, rows);
  }

  async listEetCommunications(params: {
    customerId: string;
    outcome?: EetCommunicationOutcomeFilter;
    environment?: EetEnvironmentFilter;
    search?: string;
    limit: number;
    offset: number;
  }): Promise<EetCommunicationsResponse> {
    const [summaryRows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT
        COUNT(*) AS total_attempts,
        SUM(CASE WHEN outcome = 'sent_immediate' THEN 1 ELSE 0 END) AS sent_immediate,
        SUM(CASE WHEN outcome = 'sent_delayed' THEN 1 ELSE 0 END) AS sent_delayed,
        SUM(CASE WHEN outcome IN ('failed', 'queued_offline') THEN 1 ELSE 0 END) AS failed_or_queued,
        SUM(CASE WHEN outcome = 'expired' THEN 1 ELSE 0 END) AS expired_cnt
      FROM eet_transmissions
      WHERE customer_id = ?`,
      [params.customerId]
    );
    const [pendingRows] = await this.pool.execute<RowDataPacket[]>(
      "SELECT COUNT(*) AS cnt FROM receipts WHERE customer_id = ? AND eet_status = 'pending_offline'",
      [params.customerId]
    );

    const clauses: string[] = ['et.customer_id = ?'];
    const args: SqlParam[] = [params.customerId];

    if (params.outcome && params.outcome !== 'all') {
      clauses.push('et.outcome = ?');
      args.push(params.outcome);
    }
    if (params.environment === 'production') {
      clauses.push("et.environment = 'production'");
    } else if (params.environment === 'playground') {
      clauses.push("COALESCE(et.environment, 'playground') <> 'production'");
    }

    const q = (params.search ?? '').trim();
    if (q) {
      const like = `%${q}%`;
      clauses.push(
        '(r.receipt_number LIKE ? OR r.register_name LIKE ? OR et.message LIKE ? OR COALESCE(et.fik, \'\') LIKE ? OR COALESCE(r.eet_bkp, \'\') LIKE ?)'
      );
      args.push(like, like, like, like, like);
    }

    const whereSql = clauses.join(' AND ');
    const [countRows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT COUNT(*) AS cnt
       FROM eet_transmissions et
       INNER JOIN receipts r ON r.id = et.receipt_id
       WHERE ${whereSql}`,
      args
    );
    const total = Number(countRows[0]?.cnt ?? 0);

    const limitInt = Math.max(1, Math.min(200, Math.floor(params.limit)));
    const offsetInt = Math.max(0, Math.floor(params.offset));

    const [rows] = await this.pool.query<RowDataPacket[]>(
      `SELECT
        et.id,
        et.receipt_id,
        et.attempted_at,
        et.environment,
        et.outcome,
        et.first_submission,
        et.fik,
        et.message,
        r.receipt_number,
        r.register_name,
        r.id_pokl,
        r.created_at AS receipt_created_at,
        r.total_amount,
        r.eet_status AS receipt_eet_status,
        r.eet_generated_offline_at,
        r.eet_sent_at,
        r.eet_bkp,
        (SELECT COUNT(*) FROM eet_transmissions et2 WHERE et2.receipt_id = et.receipt_id AND et2.attempted_at <= et.attempted_at) AS attempt_number,
        (SELECT COUNT(*) FROM eet_transmissions et3 WHERE et3.receipt_id = et.receipt_id) AS total_attempts
      FROM eet_transmissions et
      INNER JOIN receipts r ON r.id = et.receipt_id
      WHERE ${whereSql}
      ORDER BY et.attempted_at DESC
      LIMIT ? OFFSET ?`,
      [...args, limitInt, offsetInt]
    );

    const items: EetCommunicationItem[] = rows.map((row) => ({
      id: String(row.id),
      receiptId: String(row.receipt_id),
      receiptNumber: String(row.receipt_number),
      registerName: String(row.register_name || row.id_pokl || ''),
      receiptCreatedAt: toIso(row.receipt_created_at),
      totalAmount: row.total_amount === null ? null : Number(row.total_amount),
      receiptEetStatus: row.receipt_eet_status as EetDeliveryStatus,
      receiptGeneratedOfflineAt: toIsoNullable(row.eet_generated_offline_at),
      receiptSentAt: toIsoNullable(row.eet_sent_at),
      attemptedAt: toIso(row.attempted_at),
      attemptNumber: Math.max(1, Number(row.attempt_number || 1)),
      totalAttempts: Math.max(1, Number(row.total_attempts || 1)),
      environment: (row.environment === 'production' ? 'production' : 'playground') as EetEnvironment,
      outcome: row.outcome as EetTransmissionLog['outcome'],
      firstSubmission: Boolean(row.first_submission),
      fik: row.fik ? String(row.fik) : undefined,
      bkp: row.eet_bkp ? String(row.eet_bkp) : undefined,
      message: String(row.message || ''),
    }));

    const s = summaryRows[0] ?? {};
    return {
      items,
      total,
      hasMore: offsetInt + items.length < total,
      summary: {
        totalAttempts: Number(s.total_attempts ?? 0),
        sentImmediate: Number(s.sent_immediate ?? 0),
        sentDelayed: Number(s.sent_delayed ?? 0),
        failedOrQueued: Number(s.failed_or_queued ?? 0),
        expired: Number(s.expired_cnt ?? 0),
        pendingQueueCount: Number(pendingRows[0]?.cnt ?? 0),
      },
    };
  }

  async listReceiptsForMonthRange(
    customerId: string,
    fromMonth: string,
    toMonth: string,
    filters?: Partial<ReceiptFilters>
  ): Promise<ReceiptDetail[]> {
    const [start, end] = fromMonth <= toMonth ? [fromMonth, toMonth] : [toMonth, fromMonth];
    const extra = this.buildReceiptFilterSql(filters);
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT * FROM receipts
       WHERE customer_id = ? AND sale_month >= ? AND sale_month <= ? ${extra.sql}
       ORDER BY created_at ASC`,
      [customerId, start, end, ...extra.args]
    );
    return this.hydrateReceiptRows(customerId, rows);
  }
}
