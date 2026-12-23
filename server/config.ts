import fs from 'node:fs';

export interface RuntimeConfig {
  dbHost: string;
  dbPort: number;
  dbUser: string;
  dbPassword: string;
  dbName: string;
  appPort: number;
  sslKeyPath: string;
  sslCertPath: string;
  sslCaPath: string;
  corsOrigins: string[];
  isProd: boolean;
}

export function loadRuntimeConfig(): RuntimeConfig {
  const dbPortParsed = Number(process.env.PORT);
  const appPortParsed = Number(process.env.APP_PORT);

  const corsRaw = (process.env.CORS_ORIGIN || '').trim();
  const corsOrigins = corsRaw
    ? corsRaw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : [];

  return {
    dbHost: (process.env.DB_HOST || '').trim(),
    dbPort: Number.isFinite(dbPortParsed) && dbPortParsed > 0 ? dbPortParsed : 3306,
    dbUser: (process.env.DB_USER || '').trim(),
    dbPassword: (process.env.DB_PASSWORD || '').replace(/\r$/, ''),
    dbName: (process.env.DB_NAME || '').trim(),
    appPort: Number.isFinite(appPortParsed) && appPortParsed > 0 ? appPortParsed : 3050,
    sslKeyPath: (process.env.SSL_KEY_PATH || '').trim(),
    sslCertPath: (process.env.SSL_CERT_PATH || '').trim(),
    sslCaPath: (process.env.SSL_CA_PATH || '').trim(),
    corsOrigins,
    isProd: process.env.NODE_ENV === 'production',
  };
}

export function isMariaDbConfigured(config: RuntimeConfig): boolean {
  return Boolean(config.dbHost && config.dbUser && config.dbName);
}

export interface TlsLoadResult {
  enabled: boolean;
  credentials?: {
    key: Buffer;
    cert: Buffer;
    ca?: Buffer;
  };
  warning?: string;
}

export function loadTlsCredentials(config: RuntimeConfig): TlsLoadResult {
  if (!config.sslKeyPath || !config.sslCertPath) {
    return { enabled: false };
  }

  if (!fs.existsSync(config.sslKeyPath) || !fs.existsSync(config.sslCertPath)) {
    return {
      enabled: false,
      warning: `SSL soubory nebyly nalezeny (${config.sslKeyPath} / ${config.sslCertPath}) — spouštím HTTP fallback.`,
    };
  }

  try {
    const key = fs.readFileSync(config.sslKeyPath);
    const cert = fs.readFileSync(config.sslCertPath);
    const certText = cert.toString('utf8');

    if (certText.includes('BEGIN CERTIFICATE REQUEST') && !certText.includes('BEGIN CERTIFICATE')) {
      return {
        enabled: false,
        warning:
          'SSL_CERT_PATH ukazuje na soubor CSR (Certificate Signing Request) místo vydaného X.509 certifikátu (.crt/.pem) — spouštím HTTP fallback.',
      };
    }

    const ca =
      config.sslCaPath && fs.existsSync(config.sslCaPath)
        ? fs.readFileSync(config.sslCaPath)
        : undefined;

    return {
      enabled: true,
      credentials: ca ? { key, cert, ca } : { key, cert },
    };
  } catch (err) {
    return {
      enabled: false,
      warning: `Nepodařilo se načíst SSL certifikáty (${err instanceof Error ? err.message : 'chyba čtení'}) — spouštím HTTP fallback.`,
    };
  }
}
