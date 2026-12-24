import 'dotenv/config';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import express from 'express';
import { createServer as createViteServer } from 'vite';
import { loadRuntimeConfig, loadTlsCredentials } from './server/config.ts';
import { createApiApp } from './server/createApp.ts';
import { createDataStore } from './server/dataStore.ts';
import { startEetQueueWorker } from './server/eetQueueWorker.ts';

async function startServer() {
  const config = loadRuntimeConfig();
  const store = await createDataStore(config);
  const app = createApiApp(store, config);
  startEetQueueWorker(store);

  if (!config.isProd) {
    const httpServer = http.createServer(app);
    const disableHmr = process.env.DISABLE_HMR === 'true' || Boolean(process.env.K_SERVICE);
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        ws: disableHmr ? false : { server: httpServer },
        hmr: !disableHmr,
      },
      appType: 'spa',
    });
    app.use((req, res, next) => {
      if (disableHmr && req.path === '/@vite/client') {
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        res.end(`
const sheetsMap = new Map();
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    style.textContent = content;
    document.head.appendChild(style);
    sheetsMap.set(id, style);
  } else {
    style.textContent = content;
  }
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    style.remove();
    sheetsMap.delete(id);
  }
}
export function createHotContext() {
  const noop = () => {};
  return {
    data: {},
    accept: noop,
    acceptExports: noop,
    dispose: noop,
    prune: noop,
    invalidate: noop,
    on: noop,
    off: noop,
    send: noop,
  };
}
export function injectQuery(url, queryToInject) {
  if (!url || (url[0] !== '.' && url[0] !== '/')) return url;
  const pathname = url.replace(/[?#].*$/, '');
  const { search, hash } = new URL(url, 'http://vite.dev');
  return \`\${pathname}?\${queryToInject}\${search ? '&' + search.slice(1) : ''}\${hash || ''}\`;
}
export class ErrorOverlay extends HTMLElement {}
`);
        return;
      }
      if (
        req.path === '/sw.js' ||
        req.path === '/dev-sw.js' ||
        req.path === '/registerSW.js' ||
        req.path === '/manifest.webmanifest' ||
        req.path === '/version.json'
      ) {
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      }
      next();
    });
    app.use(vite.middlewares);

    // AI Studio dev preview always runs on port 3000 (PORT in .env is reserved for MariaDB 3306)
    httpServer.listen(3000, '0.0.0.0', () => {
      console.log(`TrhKasa dev server listening on http://0.0.0.0:3000 (${store.backendName})`);
    });
    return;
  }

  // Production combined fallback (if FE dist/ exists next to server.ts)
  const distDir = path.resolve(process.cwd(), 'dist');
  if (fs.existsSync(path.join(distDir, 'index.html'))) {
    app.use(
      express.static(distDir, {
        setHeaders(res, filePath) {
          if (
            filePath.endsWith('sw.js') ||
            filePath.endsWith('registerSW.js') ||
            filePath.endsWith('manifest.webmanifest') ||
            filePath.endsWith('version.json') ||
            filePath.endsWith('index.html')
          ) {
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
          }
        },
      })
    );
    app.get('*', (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const tls = loadTlsCredentials(config);
  if (tls.warning) {
    console.warn(`[TrhKasa SSL] ${tls.warning}`);
  }

  if (tls.enabled && tls.credentials) {
    https.createServer(tls.credentials, app).listen(config.appPort, '0.0.0.0', () => {
      console.log(`TrhKasa server listening on https://0.0.0.0:${config.appPort}`);
    });
  } else {
    http.createServer(app).listen(config.appPort, '0.0.0.0', () => {
      console.log(`TrhKasa server listening on http://0.0.0.0:${config.appPort}`);
    });
  }
}

startServer().catch((err) => {
  console.error('Failed to start TrhKasa server:', err);
  process.exit(1);
});
