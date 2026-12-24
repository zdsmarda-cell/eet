import { useState } from 'react';
import { CheckCircle2, Download, RefreshCw, Share, Smartphone, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';
import { checkForAppUpdate } from '../lib/pwaUpdater';

interface PWAInstallButtonProps {
  variant?: 'compact' | 'card';
}

export function PWAInstallButton({ variant = 'compact' }: PWAInstallButtonProps) {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [updating, setUpdating] = useState(false);

  const handleForceUpdate = async () => {
    if (updating) return;
    setUpdating(true);
    try {
      await checkForAppUpdate({ force: true });
    } finally {
      window.setTimeout(() => setUpdating(false), 1500);
    }
  };

  const handleInstall = async () => {
    if (installing) return;
    setInstalling(true);
    try {
      await install();
    } finally {
      setInstalling(false);
    }
  };

  const iosModal = showIOSGuide ? (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label="Instalace aplikace na iPhone nebo iPad"
      onClick={() => setShowIOSGuide(false)}
    >
      <div
        className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <img
              src="/pwa-192x192.png"
              alt="Ikona aplikace TrhKasa"
              referrerPolicy="no-referrer"
              className="h-12 w-12 rounded-xl border border-slate-200 shadow-xs"
            />
            <div>
              <h3 className="font-display text-base font-bold text-slate-950">
                Přidat TrhKasa na plochu
              </h3>
              <p className="text-xs text-slate-500">Postup pro iPhone / iPad (Safari)</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setShowIOSGuide(false)}
            aria-label="Zavřít návod"
            className="flex h-9 w-9 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <ol className="mt-4 space-y-2.5 text-xs leading-relaxed text-slate-700">
          <li className="flex items-start gap-2.5 rounded-xl bg-slate-50 p-3">
            <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-teal-700 font-mono text-[11px] font-bold text-white">
              1
            </span>
            <span>
              Klepněte na tlačítko <strong>Sdílet</strong>{' '}
              <Share className="inline h-3.5 w-3.5 text-teal-700" /> ve spodní liště prohlížeče
              Safari.
            </span>
          </li>
          <li className="flex items-start gap-2.5 rounded-xl bg-slate-50 p-3">
            <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-teal-700 font-mono text-[11px] font-bold text-white">
              2
            </span>
            <span>
              V nabídce sjeďte níže a zvolte <strong>Přidat na plochu</strong>.
            </span>
          </li>
          <li className="flex items-start gap-2.5 rounded-xl bg-slate-50 p-3">
            <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-teal-700 font-mono text-[11px] font-bold text-white">
              3
            </span>
            <span>
              Potvrďte klepnutím na <strong>Přidat</strong> — na ploše telefonu se vytvoří ikona
              kasy TrhKasa.
            </span>
          </li>
        </ol>

        <button
          type="button"
          onClick={() => setShowIOSGuide(false)}
          className="mt-4 min-h-[42px] w-full rounded-xl bg-slate-900 px-4 text-xs font-semibold text-white hover:bg-slate-800"
        >
          Rozumím
        </button>
      </div>
    </div>
  ) : null;

  if (variant === 'card') {
    return (
      <>
        <section className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-5">
          <div className="flex items-center gap-3.5">
            <img
              src="/pwa-192x192.png"
              alt="Ikona kasy TrhKasa"
              referrerPolicy="no-referrer"
              className="h-12 w-12 shrink-0 rounded-xl border border-slate-200 shadow-xs"
            />
            <div className="space-y-0.5">
              <div className="flex items-center gap-1.5">
                <Smartphone className="h-4 w-4 text-teal-700" />
                <h2 className="font-display text-base font-bold text-slate-900">
                  Aplikace do mobilu (PWA)
                </h2>
              </div>
              <p className="text-xs text-slate-600">
                {isInstalled
                  ? 'TrhKasa je nainstalovaná jako aplikace s ikonou kasy na ploše zařízení.'
                  : isInstallable
                    ? 'Přidejte si TrhKasa na plochu telefonu s vlastní ikonou kasy pro rychlé spouštění na celou obrazovku.'
                    : isIOS
                      ? 'V Safari přidejte aplikaci na plochu — zobrazí se s vlastní ikonou kasy TrhKasa.'
                      : 'V nabídce prohlížeče zvolte „Instalovat aplikaci“ nebo „Přidat na plochu“ (zobrazí se s ikonou kasy).'}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {isInstalled ? (
              <span className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 text-xs font-semibold text-emerald-800">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                <span>Nainstalováno</span>
              </span>
            ) : isInstallable ? (
              <button
                type="button"
                disabled={installing}
                onClick={() => void handleInstall()}
                className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-teal-700 px-4 text-xs font-semibold text-white transition-colors hover:bg-teal-800 disabled:opacity-60 whitespace-nowrap"
              >
                <Download className="h-4 w-4 shrink-0" />
                <span>{installing ? 'Instaluji…' : 'Nainstalovat aplikaci'}</span>
              </button>
            ) : isIOS ? (
              <button
                type="button"
                onClick={() => setShowIOSGuide(true)}
                className="inline-flex min-h-[42px] items-center gap-2 rounded-xl border border-teal-200 bg-teal-50 px-4 text-xs font-semibold text-teal-900 hover:bg-teal-100 whitespace-nowrap"
              >
                <Share className="h-4 w-4 shrink-0" />
                <span>Jak přidat na iPhone</span>
              </button>
            ) : null}

            <button
              type="button"
              disabled={updating}
              onClick={() => void handleForceUpdate()}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-60 whitespace-nowrap"
            >
              <RefreshCw className={`h-3.5 w-3.5 shrink-0 ${updating ? 'animate-spin' : ''}`} />
              <span>{updating ? 'Aktualizuji…' : 'Aktualizovat verzi'}</span>
            </button>
          </div>
        </section>
        {iosModal}
      </>
    );
  }

  // Compact variant: suppress completely if already installed
  if (isInstalled) {
    return null;
  }

  if (isInstallable) {
    return (
      <button
        type="button"
        disabled={installing}
        onClick={() => void handleInstall()}
        className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-teal-200 bg-teal-50 px-3 text-xs font-semibold text-teal-900 transition-colors hover:bg-teal-100 disabled:opacity-60 whitespace-nowrap shrink-0"
      >
        <Download className="h-3.5 w-3.5 shrink-0" />
        <span>{installing ? 'Instaluji…' : 'Instalovat'}</span>
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0"
        >
          <Smartphone className="h-3.5 w-3.5 shrink-0 text-teal-700" />
          <span>Na plochu</span>
        </button>
        {iosModal}
      </>
    );
  }

  return null;
}
