import { registerSW } from 'virtual:pwa-register';

declare const __APP_BUILD_ID__: string | undefined;

export const APP_BUILD_ID: string =
  typeof __APP_BUILD_ID__ === 'string' && __APP_BUILD_ID__ ? __APP_BUILD_ID__ : 'dev';

const RELOADED_BUILD_SESSION_KEY = 'trhkasa_reloaded_build_v1';
const AUTO_CHECK_THROTTLE_MS = 15_000;
const PERIODIC_CHECK_INTERVAL_MS = 2 * 60 * 1000;

let activeRegistration: ServiceWorkerRegistration | null = null;
let initialized = false;
let reloading = false;
let lastAutoCheckAt = 0;

async function fetchServerBuildId(): Promise<string | null> {
  const stamp = Date.now();
  const candidates = [`/api/version?t=${stamp}`, `/version.json?t=${stamp}`];
  for (const url of candidates) {
    try {
      const res = await fetch(url, {
        cache: 'no-store',
        headers: { 'Cache-Control': 'no-cache' },
      });
      if (!res.ok) continue;
      const data = (await res.json()) as { buildId?: unknown };
      if (typeof data.buildId === 'string' && data.buildId.trim()) {
        return data.buildId.trim();
      }
    } catch {
      // try next candidate
    }
  }
  return null;
}

async function getSwRegistration(): Promise<ServiceWorkerRegistration | null> {
  if (activeRegistration) return activeRegistration;
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null;
  try {
    const reg = (await navigator.serviceWorker.getRegistration()) ?? null;
    if (reg) activeRegistration = reg;
    return reg;
  } catch {
    return null;
  }
}

function triggerReloadOnce(targetBuildId?: string): void {
  if (reloading) return;
  reloading = true;
  if (targetBuildId) {
    try {
      window.sessionStorage.setItem(RELOADED_BUILD_SESSION_KEY, targetBuildId);
    } catch {
      // ignore storage restrictions
    }
  }
  window.location.reload();
}

async function applyWaitingOrRefreshCaches(targetBuildId?: string): Promise<void> {
  const reg = await getSwRegistration();
  if (reg) {
    try {
      await reg.update();
    } catch {
      // ignore
    }
    if (reg.waiting) {
      reg.waiting.postMessage({ type: 'SKIP_WAITING' });
      // Give controllerchange a moment to trigger reload; fallback after 1.5s
      window.setTimeout(() => triggerReloadOnce(targetBuildId), 1500);
      return;
    }
  }

  // Fallback when iOS/Android PWA holds stale precache despite new server build
  if (typeof caches !== 'undefined') {
    try {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((k) => !k.includes('google-fonts') && !k.includes('gstatic-fonts'))
          .map((k) => caches.delete(k))
      );
    } catch {
      // ignore
    }
  }

  triggerReloadOnce(targetBuildId);
}

export async function checkForAppUpdate(options?: {
  force?: boolean;
}): Promise<'updated' | 'up_to_date' | 'error'> {
  if (typeof window === 'undefined' || reloading) return 'up_to_date';
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return 'error';

  const force = Boolean(options?.force);
  const now = Date.now();
  if (!force && now - lastAutoCheckAt < AUTO_CHECK_THROTTLE_MS) {
    return 'up_to_date';
  }
  lastAutoCheckAt = now;

  try {
    const reg = await getSwRegistration();
    if (reg) {
      try {
        await reg.update();
      } catch {
        // ignore transient update errors
      }
      if (reg.waiting) {
        reg.waiting.postMessage({ type: 'SKIP_WAITING' });
        window.setTimeout(() => triggerReloadOnce(), 1500);
        return 'updated';
      }
    }

    const serverBuildId = await fetchServerBuildId();
    if (serverBuildId && APP_BUILD_ID !== 'dev' && serverBuildId !== APP_BUILD_ID) {
      let alreadyReloadedFor: string | null = null;
      try {
        alreadyReloadedFor = window.sessionStorage.getItem(RELOADED_BUILD_SESSION_KEY);
      } catch {
        // ignore
      }
      if (force || alreadyReloadedFor !== serverBuildId) {
        await applyWaitingOrRefreshCaches(serverBuildId);
        return 'updated';
      }
    }

    if (force) {
      // Even when build ID matches (e.g. dev preview or fresh SW), allow user-triggered hard refresh
      await applyWaitingOrRefreshCaches(serverBuildId ?? undefined);
      return 'updated';
    }

    return 'up_to_date';
  } catch {
    return 'error';
  }
}

export function initPwaAutoUpdater(): void {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;

  if ('serviceWorker' in navigator) {
    let hadController = Boolean(navigator.serviceWorker.controller);
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController) {
        // First-ever SW claim on initial install: mark active so all future updates reload cleanly
        hadController = true;
        return;
      }
      triggerReloadOnce();
    });
  }

  registerSW({
    immediate: true,
    onRegisteredSW(_swUrl, registration) {
      if (registration) {
        activeRegistration = registration;
        void checkForAppUpdate();
      }
    },
  });

  // Check whenever the installed PWA returns to foreground, regains focus, or reconnects
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      void checkForAppUpdate();
    }
  });

  window.addEventListener('focus', () => {
    void checkForAppUpdate();
  });

  window.addEventListener('online', () => {
    void checkForAppUpdate();
  });

  // Periodic background check while PWA remains open at a market stall
  window.setInterval(() => {
    if (document.visibilityState === 'visible') {
      void checkForAppUpdate();
    }
  }, PERIODIC_CHECK_INTERVAL_MS);
}
