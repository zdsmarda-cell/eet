import 'dotenv/config';
import http from 'node:http';
import https from 'node:https';
import { loadRuntimeConfig, loadTlsCredentials } from './config.ts';
import { createApiApp } from './createApp.ts';
import { createDataStore } from './dataStore.ts';
import { startEetQueueWorker } from './eetQueueWorker.ts';

async function startStandaloneBackend() {
  const config = loadRuntimeConfig();
  const store = await createDataStore(config);
  const app = createApiApp(store, config);
  startEetQueueWorker(store);

  const tls = loadTlsCredentials(config);
  if (tls.warning) {
    console.warn(`[TrhKasa SSL] ${tls.warning}`);
  }

  if (tls.enabled && tls.credentials) {
    https.createServer(tls.credentials, app).listen(config.appPort, '0.0.0.0', () => {
      console.log(
        `[TrhKasa BE] HTTPS API běží na https://0.0.0.0:${config.appPort} (úložiště: ${store.backendName})`
      );
    });
  } else {
    http.createServer(app).listen(config.appPort, '0.0.0.0', () => {
      console.log(
        `[TrhKasa BE] HTTP API běží na http://0.0.0.0:${config.appPort} (úložiště: ${store.backendName})`
      );
    });
  }
}

startStandaloneBackend().catch((err) => {
  console.error('[TrhKasa BE] Nepodařilo se spustit backend:', err);
  process.exit(1);
});
