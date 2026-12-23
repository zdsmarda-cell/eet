import { useState } from 'react';
import { Lock, LogIn } from 'lucide-react';
import type { AuthSession } from '../types';
import { apiClient } from '../lib/apiClient';

interface AuthViewProps {
  onAuthenticated: (session: AuthSession) => void;
}

export function AuthView({ onAuthenticated }: AuthViewProps) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const session = await apiClient.login(email, password);
      onAuthenticated(session);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Přihlášení se nezdařilo.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-col justify-center bg-[#f4f5f7] px-4 py-8">
      <div className="mx-auto w-full max-w-md space-y-6">
        <div className="text-center">
          <div className="font-display text-2xl font-extrabold tracking-tight text-slate-950">
            TrhKasa
          </div>
          <p className="mt-1 text-sm text-slate-600">
            Mobilní stánková pokladna · Bluetooth tisk · EET · Účetní exporty
          </p>
        </div>

        <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
          <div className="flex items-center gap-2 border-b border-slate-100 px-5 py-4">
            <LogIn className="h-4 w-4 text-teal-700" />
            <h1 className="font-display text-base font-bold text-slate-950">
              Přihlášení do pokladny
            </h1>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4 p-5">
            {error && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-800">
                {error}
              </div>
            )}

            <div>
              <label htmlFor="auth-email" className="block text-xs font-semibold text-slate-700">
                Přihlašovací e-mail
              </label>
              <input
                id="auth-email"
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="provozovna@domena.cz"
                className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3.5 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="auth-password" className="block text-xs font-semibold text-slate-700">
                Heslo
              </label>
              <input
                id="auth-password"
                type="password"
                required
                minLength={5}
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Zadejte heslo"
                className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3.5 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
              />
            </div>

            <button
              type="submit"
              disabled={loading}
              className="flex min-h-[50px] w-full items-center justify-center rounded-xl bg-teal-700 px-4 text-sm font-semibold text-white transition-colors hover:bg-teal-800 disabled:opacity-60"
            >
              {loading ? 'Ověřuji…' : 'Přihlásit se do pokladny'}
            </button>

            <div className="space-y-1.5 pt-1 text-center text-[11px] text-slate-500">
              <div className="flex items-center justify-center gap-1.5">
                <Lock className="h-3.5 w-3.5 text-slate-400" />
                <span>Zabezpečeno obnovitelným JWT tokenem (platnost 24 hodin)</span>
              </div>
              <p className="text-slate-400">
                Nové uživatelské účty zakládá výhradně administrátor v administraci.
              </p>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
