import type { DataStore } from './dataStore.ts';
import {
  isReceiptEetExpired,
  markReceiptEetExpired,
  processServerEetSubmission,
} from './eetEngine.ts';

export const DEFAULT_EET_QUEUE_INTERVAL_MS = 60_000;
const MIN_EET_QUEUE_INTERVAL_MS = 15_000;
const INITIAL_DELAY_MS = 15_000;
const MAX_RECEIPTS_PER_CUSTOMER_PER_TICK = 25;
const FAST_RETRY_ATTEMPTS = 5;
const SLOW_RETRY_BACKOFF_MS = 10 * 60_000;

export interface EetQueueRunSummary {
  processed: number;
  sent: number;
  failed: number;
  expired: number;
  skippedNoCert: number;
}

export interface EetQueueWorkerHandle {
  intervalMs: number;
  runNow: () => Promise<EetQueueRunSummary>;
  stop: () => void;
}

function resolveIntervalMs(overrideMs?: number): number {
  const envRaw = Number(process.env.EET_QUEUE_INTERVAL_MS);
  const candidate =
    typeof overrideMs === 'number' && Number.isFinite(overrideMs)
      ? overrideMs
      : Number.isFinite(envRaw) && envRaw > 0
        ? envRaw
        : DEFAULT_EET_QUEUE_INTERVAL_MS;
  return Math.max(MIN_EET_QUEUE_INTERVAL_MS, Math.round(candidate));
}

export async function processPendingEetQueue(store: DataStore): Promise<EetQueueRunSummary> {
  const summary: EetQueueRunSummary = {
    processed: 0,
    sent: 0,
    failed: 0,
    expired: 0,
    skippedNoCert: 0,
  };

  const customers = await store.listCustomers();
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  for (const item of customers) {
    const customer = await store.getCustomerProfile(item.id);
    if (!customer) continue;

    const pending = await store.listPendingEetReceipts(customer.id);
    if (pending.length === 0) continue;

    for (const receipt of pending.slice(0, MAX_RECEIPTS_PER_CUSTOMER_PER_TICK)) {
      // Statutory 48-hour (2-day) cutoff: NEVER transmit receipts older than 2 days;
      // retire them from the queue immediately regardless of certificate/offline state.
      if (isReceiptEetExpired(receipt.createdAt, nowMs)) {
        const expiredEet = markReceiptEetExpired(receipt.eet, nowIso);
        await store.updateReceipt(customer.id, receipt.id, (curr) => ({
          ...curr,
          eet: expiredEet,
        }));
        summary.processed += 1;
        summary.expired += 1;
        continue;
      }

      if (!customer.eetEnabled || customer.simulateOffline) {
        continue;
      }

      const register = await store.getRegisterForSale(customer.id, receipt.registerId);
      const targetEnv = receipt.eet.environment;
      const hasEnvCert =
        targetEnv === 'playground'
          ? register.hasPlaygroundCertificate
          : register.hasProductionCertificate;
      const certificateSecret = await store.getRegisterCertificateSecret(
        customer.id,
        register.id,
        targetEnv
      );

      // Do not spam failed attempts when the register still has no certificate uploaded for this environment;
      // as soon as a certificate is uploaded, the next tick will submit automatically.
      if (!hasEnvCert || !certificateSecret) {
        summary.skippedNoCert += 1;
        continue;
      }

      // After several consecutive failed attempts, back off to every 10 minutes
      if (receipt.eet.attempts > FAST_RETRY_ATTEMPTS) {
        const lastTx = receipt.eet.transmissions[receipt.eet.transmissions.length - 1];
        const lastAttemptMs = lastTx ? Date.parse(lastTx.attemptedAt) : 0;
        if (lastAttemptMs > 0 && nowMs - lastAttemptMs < SLOW_RETRY_BACKOFF_MS) {
          continue;
        }
      }

      try {
        const updatedEet = await processServerEetSubmission({
          customer,
          register,
          certificateSecret,
          receiptNumber: receipt.receiptNumber,
          createdAt: receipt.createdAt,
          totalAmount: receipt.totalAmount,
          vatBreakdown: receipt.vatBreakdown,
          eetRequested: true,
          firstSubmission: false,
          existingRecord: receipt.eet,
        });

        // Keep original receipt QR/SPAYD snapshot strictly immutable on EET retry
        await store.updateReceipt(customer.id, receipt.id, (curr) => ({
          ...curr,
          eet: updatedEet,
        }));

        summary.processed += 1;
        if (updatedEet.status === 'sent_delayed' || updatedEet.status === 'sent_immediate') {
          summary.sent += 1;
        } else if (updatedEet.status === 'expired_offline') {
          summary.expired += 1;
        } else {
          summary.failed += 1;
        }
      } catch (err) {
        summary.processed += 1;
        summary.failed += 1;
        console.error(
          `[TrhKasa EET Queue] Chyba při automatickém doposlání dokladu ${receipt.receiptNumber}:`,
          err instanceof Error ? err.message : err
        );
      }
    }
  }

  return summary;
}

export function startEetQueueWorker(
  store: DataStore,
  overrideIntervalMs?: number
): EetQueueWorkerHandle {
  const intervalMs = resolveIntervalMs(overrideIntervalMs);
  let inFlight = false;
  let stopped = false;

  const runNow = async (): Promise<EetQueueRunSummary> => {
    if (inFlight || stopped) {
      return { processed: 0, sent: 0, failed: 0, expired: 0, skippedNoCert: 0 };
    }
    inFlight = true;
    try {
      const result = await processPendingEetQueue(store);
      if (result.processed > 0) {
        console.log(
          `[TrhKasa EET Queue] Zpracováno ${result.processed} dokladů (odesláno: ${result.sent}, zůstává ve frontě: ${result.failed}, vyřazeno >48 h: ${result.expired}).`
        );
      }
      return result;
    } catch (err) {
      console.error(
        '[TrhKasa EET Queue] Neočekávaná chyba běhu fronty:',
        err instanceof Error ? err.message : err
      );
      return { processed: 0, sent: 0, failed: 0, expired: 0, skippedNoCert: 0 };
    } finally {
      inFlight = false;
    }
  };

  const initialTimer = setTimeout(() => {
    void runNow();
  }, INITIAL_DELAY_MS);
  initialTimer.unref?.();

  const intervalTimer = setInterval(() => {
    void runNow();
  }, intervalMs);
  intervalTimer.unref?.();

  console.log(
    `[TrhKasa EET Queue] Automatické doposílání EET (Playground i Ostré) běží každých ${Math.round(intervalMs / 1000)} s.`
  );

  return {
    intervalMs,
    runNow,
    stop: () => {
      stopped = true;
      clearTimeout(initialTimer);
      clearInterval(intervalTimer);
    },
  };
}
