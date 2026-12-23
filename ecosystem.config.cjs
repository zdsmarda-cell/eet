const fs = require('node:fs');
const path = require('node:path');

const hasBundledBe = fs.existsSync(path.join(__dirname, 'server.mjs'));

module.exports = {
  apps: [
    {
      name: 'trhkasa-be',
      cwd: __dirname,
      script: hasBundledBe ? './server.mjs' : './node_modules/.bin/tsx',
      args: hasBundledBe ? undefined : 'server/standalone.ts',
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
