import { useCallback, useEffect, useState } from 'react';
import { apiClient, setApiNetworkStatusListener } from '../lib/apiClient';

export interface OnlineStatusState {
  isOffline: boolean;
  checkingConnection: boolean;
  checkConnectionNow: () => Promise<boolean>;
}

/**
 * Tracks both browser connectivity (navigator.onLine) AND actual server reachability
 * (/api/health + failed /api/* requests) so local Wi-Fi routers without internet
 * are detected accurately as offline and recover automatically when internet returns.
 */
export function useOnlineStatus(options: {
  enabled: boolean;
  hasPendingQueue: boolean;
  onReconnect?: () => void;
}): OnlineStatusState {
  const { enabled, hasPendingQueue, onReconnect } = options;
  const initialOnline = typeof navigator === 'undefined' ? true : navigator.onLine;
  const [browserOnline, setBrowserOnline] = useState<boolean>(initialOnline);
  const [serverReachable, setServerReachable] = useState<boolean>(initialOnline);
  const [checkingConnection, setCheckingConnection] = useState(false);

  const isOffline = !browserOnline || !serverReachable;

  const checkConnectionNow = useCallback(async (): Promise<boolean> => {
    setCheckingConnection(true);
    try {
      const ok = await apiClient.checkServerHealth(4000);
      setServerReachable(ok);
      if (ok) {
        setBrowserOnline(true);
        onReconnect?.();
      }
      return ok;
    } finally {
      setCheckingConnection(false);
    }
  }, [onReconnect]);

  useEffect(() => {
    if (!enabled) return;

    setApiNetworkStatusListener((reachable) => {
      setServerReachable((prev) => {
        if (!prev && reachable) {
          onReconnect?.();
        }
        return reachable;
      });
    });

    return () => {
      setApiNetworkStatusListener(null);
    };
  }, [enabled, onReconnect]);

  useEffect(() => {
    if (!enabled || typeof window === 'undefined') return;

    const handleOffline = () => {
      setBrowserOnline(false);
      setServerReachable(false);
    };

    const handleOnline = () => {
      setBrowserOnline(true);
      void checkConnectionNow();
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        if (navigator.onLine === false) {
          setBrowserOnline(false);
          setServerReachable(false);
        } else if (isOffline || hasPendingQueue) {
          void checkConnectionNow();
        }
      }
    };

    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [enabled, isOffline, hasPendingQueue, checkConnectionNow]);

  // Periodic reachability probe while offline or while local queue is waiting to sync
  useEffect(() => {
    if (!enabled || (!isOffline && !hasPendingQueue)) return;
    const interval = window.setInterval(() => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        setBrowserOnline(false);
        setServerReachable(false);
        return;
      }
      void checkConnectionNow();
    }, 15_000);

    return () => window.clearInterval(interval);
  }, [enabled, isOffline, hasPendingQueue, checkConnectionNow]);

  return {
    isOffline,
    checkingConnection,
    checkConnectionNow,
  };
}
