-- TrhKasa — MariaDB 10.6+ / 11+ Relational Schema
-- Engine: InnoDB, Charset: utf8mb4 (Czech diacritics support)
-- Every table is tenant-scoped via customer_id and indexed for lazy loading.

CREATE TABLE IF NOT EXISTS customers (
  id                 VARCHAR(64)  PRIMARY KEY,
  email              VARCHAR(190) NOT NULL UNIQUE,
  password_hash      VARCHAR(255) NOT NULL,
  role               ENUM('admin', 'user') NOT NULL DEFAULT 'user',
  stall_name         VARCHAR(160) NOT NULL COMMENT 'Název společnosti / provozovny',
  owner_name         VARCHAR(160) NOT NULL DEFAULT '',
  street             VARCHAR(160) NOT NULL DEFAULT '' COMMENT 'Ulice',
  house_number       VARCHAR(32)  NOT NULL DEFAULT '' COMMENT 'Číslo popisné (č.p. / pč)',
  postal_code        VARCHAR(16)  NOT NULL DEFAULT '' COMMENT 'PSČ',
  city               VARCHAR(120) NOT NULL DEFAULT '' COMMENT 'Město',
  ico                VARCHAR(20)  NOT NULL DEFAULT '' COMMENT 'IČ',
  dic                VARCHAR(24)  NOT NULL DEFAULT '' COMMENT 'DIČ (volitelné)',
  is_vat_payer       TINYINT(1)   NOT NULL DEFAULT 1,
  eet_enabled        TINYINT(1)   NOT NULL DEFAULT 1,
  eet_environment    ENUM('playground', 'production') NOT NULL DEFAULT 'playground',
  eet_mode           ENUM('regular', 'simplified')    NOT NULL DEFAULT 'regular',
  eet_custom_url     VARCHAR(512) NOT NULL DEFAULT '',
  simulate_offline   TINYINT(1)   NOT NULL DEFAULT 0,
  active_register_id VARCHAR(64)  NULL,
  iban               VARCHAR(40)  NOT NULL DEFAULT '',
  bank_swift         VARCHAR(16)  NOT NULL DEFAULT '' COMMENT 'SWIFT / BIC kód banky pro záložní účet',
  receipt_qr_mode    ENUM('eet', 'spayd', 'both') NOT NULL DEFAULT 'eet',
  receipt_footer     VARCHAR(255) NOT NULL DEFAULT '',
  paper_width        SMALLINT     NOT NULL DEFAULT 58,
  diacritics_mode    ENUM('ascii', 'cp852', 'utf8') NOT NULL DEFAULT 'ascii',
  auto_print         TINYINT(1)   NOT NULL DEFAULT 1,
  wifi_printer_mode  ENUM('browser', 'tcp', 'virtual') NOT NULL DEFAULT 'browser',
  wifi_printer_host  VARCHAR(255) NOT NULL DEFAULT '',
  wifi_printer_port  INT          NOT NULL DEFAULT 9100,
  receipt_seq_year   INT          NOT NULL DEFAULT 2026,
  receipt_seq_num    INT          NOT NULL DEFAULT 0,
  last_login_at      DATETIME(3)  NULL,
  created_at         DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at         DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_czech_ci;

CREATE TABLE IF NOT EXISTS registers (
  id                      VARCHAR(64)  PRIMARY KEY,
  customer_id             VARCHAR(64)  NOT NULL,
  name                    VARCHAR(160) NOT NULL COMMENT 'Název pokladny',
  id_provoz               VARCHAR(16)  NOT NULL DEFAULT '11',
  id_pokl                 VARCHAR(32)  NOT NULL DEFAULT 'POKL-01',
  bank_account            VARCHAR(64)  NOT NULL DEFAULT '' COMMENT 'Číslo účtu (český formát nebo IBAN) pro QR platby',
  bank_swift              VARCHAR(16)  NOT NULL DEFAULT '' COMMENT 'SWIFT / BIC kód banky pro QR platby (SPAYD)',
  cert_file_name          VARCHAR(200) NULL COMMENT 'Ostrý (produkční) EET certifikát',
  cert_fingerprint        CHAR(64)     NULL,
  cert_encrypted_blob     MEDIUMTEXT   NULL COMMENT 'AES-256-GCM šifrovaný ostrý EET certifikát (.p12/.pem)',
  cert_uploaded_at        DATETIME(3)  NULL,
  playground_cert_file_name      VARCHAR(200) NULL COMMENT 'Testovací (Playground) EET certifikát',
  playground_cert_fingerprint    CHAR(64)     NULL,
  playground_cert_encrypted_blob MEDIUMTEXT   NULL COMMENT 'AES-256-GCM šifrovaný testovací EET certifikát (.p12/.pem)',
  playground_cert_uploaded_at    DATETIME(3)  NULL,
  active                  TINYINT(1)   NOT NULL DEFAULT 1,
  created_at              DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  INDEX idx_reg_customer (customer_id, active),
  CONSTRAINT fk_reg_customer FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_czech_ci;

CREATE TABLE IF NOT EXISTS refresh_tokens (
  token_id          VARCHAR(64)  PRIMARY KEY,
  customer_id       VARCHAR(64)  NOT NULL,
  token_hash        CHAR(64)     NOT NULL,
  expires_at        DATETIME(3)  NOT NULL,
  revoked_at        DATETIME(3)  NULL,
  created_at        DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  INDEX idx_rt_customer (customer_id),
  CONSTRAINT fk_rt_customer FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_czech_ci;

CREATE TABLE IF NOT EXISTS categories (
  id                VARCHAR(64)  PRIMARY KEY,
  customer_id       VARCHAR(64)  NOT NULL,
  name              VARCHAR(120) NOT NULL,
  sort_order        INT          NOT NULL DEFAULT 0,
  active            TINYINT(1)   NOT NULL DEFAULT 1,
  created_at        DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  INDEX idx_cat_customer_order (customer_id, active, sort_order),
  CONSTRAINT fk_cat_customer FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_czech_ci;

CREATE TABLE IF NOT EXISTS products (
  id                VARCHAR(64)   PRIMARY KEY,
  customer_id       VARCHAR(64)   NOT NULL,
  category_id       VARCHAR(64)   NOT NULL,
  name              VARCHAR(160)  NOT NULL,
  default_price     DECIMAL(10,2) NULL COMMENT 'Optional preset price; can be entered or left empty at checkout',
  vat_rate          TINYINT       NOT NULL DEFAULT 12 COMMENT 'Primary required tax rate: 0, 12, or 21',
  sort_order        INT           NOT NULL DEFAULT 0,
  active            TINYINT(1)    NOT NULL DEFAULT 1,
  created_at        DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  INDEX idx_prod_lazy (customer_id, category_id, active, sort_order),
  CONSTRAINT fk_prod_customer FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE,
  CONSTRAINT fk_prod_category FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_czech_ci;

CREATE TABLE IF NOT EXISTS receipts (
  id                       VARCHAR(64)   PRIMARY KEY,
  customer_id              VARCHAR(64)   NOT NULL,
  register_id              VARCHAR(64)   NULL,
  register_name            VARCHAR(160)  NOT NULL DEFAULT '',
  id_provoz                VARCHAR(16)   NOT NULL DEFAULT '11',
  id_pokl                  VARCHAR(32)   NOT NULL DEFAULT 'POKL-01',
  receipt_number           VARCHAR(32)   NOT NULL,
  variable_symbol          VARCHAR(16)   NULL COMMENT 'Unikátní 10místný variabilní symbol (YYMMDD + 4 náhodné číslice)',
  client_offline_id        VARCHAR(64)   NULL COMMENT 'Idempotentní ID účtenky vytvořené offline v prohlížeči',
  offline_snapshot_json    MEDIUMTEXT    NULL COMMENT 'Neměnný snímek původní offline účtenky před doposláním do EET',
  created_at               DATETIME(3)   NOT NULL,
  sale_date                DATE          NOT NULL,
  sale_month               CHAR(7)       NOT NULL COMMENT 'YYYY-MM for fast monthly Excel exports',
  total_amount             DECIMAL(12,2) NULL COMMENT 'Nullable when recorded as summary-only info without final price',
  is_summary_only          TINYINT(1)    NOT NULL DEFAULT 0,
  payment_method           ENUM('cash', 'qr', 'card') NOT NULL DEFAULT 'cash',
  cash_received            DECIMAL(12,2) NULL,
  cash_change              DECIMAL(12,2) NULL,
  is_vat_payer_snapshot    TINYINT(1)    NOT NULL,
  eet_requested            TINYINT(1)    NOT NULL DEFAULT 1,
  eet_status               ENUM('sent_immediate', 'sent_delayed', 'pending_offline', 'expired_offline', 'not_registered') NOT NULL,
  eet_environment          ENUM('playground', 'production') NOT NULL DEFAULT 'playground',
  eet_mode                 ENUM('regular', 'simplified') NOT NULL DEFAULT 'regular',
  eet_fik                  VARCHAR(80)   NULL,
  eet_bkp                  VARCHAR(80)   NULL,
  eet_pkp                  TEXT          NULL,
  eet_generated_offline_at DATETIME(3)   NULL,
  eet_sent_at              DATETIME(3)   NULL,
  eet_attempts             INT           NOT NULL DEFAULT 0,
  eet_last_error           VARCHAR(512)  NULL,
  eet_xml_payload          MEDIUMTEXT    NULL,
  eet_json_payload         MEDIUMTEXT    NULL,
  eet_response_xml         MEDIUMTEXT    NULL,
  is_storno                TINYINT(1)    NOT NULL DEFAULT 0,
  storno_of_receipt_number VARCHAR(32)   NULL,
  stornoed_by_receipt_no   VARCHAR(32)   NULL,
  qr_payload               TEXT          NOT NULL,
  spayd_payload            TEXT          NULL,
  printed_at               DATETIME(3)   NULL,
  INDEX idx_rcp_cust_date (customer_id, sale_date, created_at),
  INDEX idx_rcp_cust_month (customer_id, sale_month, created_at),
  INDEX idx_rcp_cust_eet (customer_id, eet_status),
  UNIQUE KEY uq_rcp_cust_vs (customer_id, variable_symbol),
  CONSTRAINT fk_rcp_customer FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE,
  CONSTRAINT fk_rcp_register FOREIGN KEY (register_id) REFERENCES registers(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_czech_ci;

CREATE TABLE IF NOT EXISTS receipt_items (
  id                VARCHAR(64)   PRIMARY KEY,
  receipt_id        VARCHAR(64)   NOT NULL,
  product_id        VARCHAR(64)   NULL,
  category_name     VARCHAR(120)  NOT NULL DEFAULT '',
  name              VARCHAR(160)  NOT NULL,
  unit_price        DECIMAL(10,2) NULL,
  quantity          INT           NOT NULL DEFAULT 1,
  vat_rate          TINYINT       NOT NULL DEFAULT 0,
  INDEX idx_ri_receipt (receipt_id),
  CONSTRAINT fk_ri_receipt FOREIGN KEY (receipt_id) REFERENCES receipts(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_czech_ci;

CREATE TABLE IF NOT EXISTS eet_transmissions (
  id                VARCHAR(64)  PRIMARY KEY,
  receipt_id        VARCHAR(64)  NOT NULL,
  customer_id       VARCHAR(64)  NOT NULL,
  attempted_at      DATETIME(3)  NOT NULL,
  environment       ENUM('playground', 'production') NOT NULL DEFAULT 'playground',
  outcome           ENUM('sent_immediate', 'sent_delayed', 'queued_offline', 'failed', 'expired') NOT NULL,
  first_submission  TINYINT(1)   NOT NULL DEFAULT 1,
  fik               VARCHAR(80)  NULL,
  message           VARCHAR(512) NOT NULL DEFAULT '',
  INDEX idx_et_receipt (receipt_id, attempted_at),
  CONSTRAINT fk_et_receipt FOREIGN KEY (receipt_id) REFERENCES receipts(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_czech_ci;
