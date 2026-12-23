import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { build } from 'esbuild';

const root = process.cwd();
const deployRoot = path.join(root, 'deploy');
const feDir = path.join(deployRoot, 'fe');
const beDir = path.join(deployRoot, 'be');

fs.rmSync(deployRoot, { recursive: true, force: true });
fs.mkdirSync(feDir, { recursive: true });
fs.mkdirSync(beDir, { recursive: true });

// 1. Build static FE bundle via Vite and copy into deploy/fe
execSync('npx vite build', {
  stdio: 'inherit',
  cwd: root,
  env: { ...process.env, NODE_ENV: 'production' },
});
fs.cpSync(path.join(root, 'dist'), feDir, { recursive: true });

fs.writeFileSync(
  path.join(feDir, '.env.example'),
  `# Port samostatného BE serveru (připojí se k aktuální doméně, např. https://eet.impossible.cz:3050)\nAPP_PORT=3050\n\n# Volitelné: úplná adresa BE, pokud běží na jiné doméně\nVITE_API_BASE_URL=\n`,
  'utf8'
);

fs.writeFileSync(
  path.join(feDir, '.htaccess'),
  `RewriteEngine On
RewriteBase /
RewriteRule ^index\\.html$ - [L]
RewriteCond %{REQUEST_FILENAME} !-f
RewriteCond %{REQUEST_FILENAME} !-d
RewriteRule . /index.html [L]
`,
  'utf8'
);

// 2. Bundle standalone BE into deploy/be/server.mjs (without Vite dev dependencies)
await build({
  entryPoints: [path.join(root, 'server/standalone.ts')],
  outfile: path.join(beDir, 'server.mjs'),
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'esm',
  packages: 'external',
});

const rootPkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const bePkg = {
  name: 'trhkasa-backend',
  version: '1.0.0',
  private: true,
  type: 'module',
  scripts: {
    start: 'NODE_ENV=production node server.mjs',
  },
  dependencies: {
    dotenv: rootPkg.dependencies.dotenv,
    exceljs: rootPkg.dependencies.exceljs,
    express: rootPkg.dependencies.express,
    mysql2: rootPkg.dependencies.mysql2,
    'node-forge': rootPkg.dependencies['node-forge'],
  },
};

fs.writeFileSync(path.join(beDir, 'package.json'), JSON.stringify(bePkg, null, 2) + '\n', 'utf8');

fs.copyFileSync(
  path.join(root, 'server/mariadb-schema.sql'),
  path.join(beDir, 'mariadb-schema.sql')
);

fs.writeFileSync(
  path.join(beDir, '.env.example'),
  `DB_HOST=db.mobilgroup.cz
DB_USER=
DB_PASSWORD=
DB_NAME=
PORT=3306

APP_PORT=3050

SSL_KEY_PATH=/etc/apache2/ssl/impossible_cz.key
SSL_CERT_PATH=/etc/apache2/ssl/impossible_cz.csr

# Volitelné: řetězec certifikační autority (CA bundle)
SSL_CA_PATH=

# Tajný klíč pro podepisování 1h JWT / 24h relací a šifrování EET certifikátů (min. 32 znaků)
JWT_SECRET=

# Povolená doména FE (např. https://impossible.cz), prázdné = povolí origin volajícího
CORS_ORIGIN=
`,
  'utf8'
);

fs.writeFileSync(
  path.join(beDir, 'ecosystem.config.cjs'),
  `const path = require('node:path');

module.exports = {
  apps: [
    {
      name: 'trhkasa-be',
      cwd: __dirname,
      script: './server.mjs',
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      watch: false,
      max_memory_restart: '512M',
      env: {
        NODE_ENV: 'production',
      },
      out_file: path.join(__dirname, 'logs', 'trhkasa-out.log'),
      error_file: path.join(__dirname, 'logs', 'trhkasa-error.log'),
      merge_logs: true,
      time: true,
    },
  ],
};
`,
  'utf8'
);

console.log('Hotovo! Produkční build rozdělen do 2 adresářů:');
console.log(`  FE: ${feDir}`);
console.log(`  BE: ${beDir}`);
