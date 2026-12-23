import { useState } from 'react';
import { Lock, LogIn, UserPlus } from 'lucide-react';
import type { AuthSession } from '../types';
import { apiClient } from '../lib/apiClient';

interface AuthViewProps {
  onAuthenticated: (session: AuthSession) => void;
}

export function AuthView({ onAuthenticated }: AuthViewProps) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('novak@trhkasa.cz');
  const [password, setPassword] = useState('trhkasa2026');

  // Registration fields: company name, IČ, optional DIČ, structured address (ulice, pč, PSČ, město)
  const [stallName, setStallName] = useState('');
  const [ownerName, setOwnerName] = useState('');
  const [ico, setIco] = useState('');
  const [dic, setDic] = useState('');
  const [street, setStreet] = useState('');
  const [houseNumber, setHouseNumber] = useState('');
  const [postalCode, setPostalCode] = useState('');
  const [city, setCity] = useState('');
  const [isVatPayer, setIsVatPayer] = useState(true);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      if (mode === 'login') {
        const session = await apiClient.login(email, password);
        onAuthenticated(session);
      } else {
        const session = await apiClient.register({
          email,
          password,
          stallName,
          ownerName,
          street,
          houseNumber,
          postalCode,
          city,
          ico,
          dic,
          isVatPayer,
        });
        onAuthenticated(session);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Operace se nezdařila.');
    } finally {
      setLoading(false);
    }
  };

  const quickFill = (demoEmail: string) => {
    setMode('login');
    setEmail(demoEmail);
    setPassword('trhkasa2026');
    setError(null);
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
          <div className="border-b border-slate-100 p-3">
            <div className="grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1">
              <button
                type="button"
                onClick={() => {
                  setMode('login');
                  setError(null);
                }}
                className={`flex min-h-[42px] items-center justify-center gap-1.5 rounded-lg text-sm font-semibold transition-colors ${
                  mode === 'login'
                    ? 'bg-white text-slate-950 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <LogIn className="h-4 w-4" />
                <span>Přihlášení</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('register');
                  setEmail('');
                  setPassword('');
                  setError(null);
                }}
                className={`flex min-h-[42px] items-center justify-center gap-1.5 rounded-lg text-sm font-semibold transition-colors ${
                  mode === 'register'
                    ? 'bg-white text-slate-950 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <UserPlus className="h-4 w-4" />
                <span>Nový zákazník</span>
              </button>
            </div>
          </div>

          <form onSubmit={handleSubmit} className="space-y-3.5 p-5">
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
                minLength={6}
                autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Minimálně 6 znaků"
                className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3.5 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
              />
            </div>

            {mode === 'register' && (
              <>
                <div>
                  <label htmlFor="reg-stall" className="block text-xs font-semibold text-slate-700">
                    Název společnosti / provozovny
                  </label>
                  <input
                    id="reg-stall"
                    type="text"
                    required
                    value={stallName}
                    onChange={(e) => setStallName(e.target.value)}
                    placeholder="např. Farmářský stánek s.r.o."
                    className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3.5 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
                  />
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label htmlFor="reg-ico" className="block text-xs font-semibold text-slate-700">
                      IČ
                    </label>
                    <input
                      id="reg-ico"
                      type="text"
                      required
                      value={ico}
                      onChange={(e) => setIco(e.target.value)}
                      placeholder="04829173"
                      className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 font-mono text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label htmlFor="reg-dic" className="block text-xs font-semibold text-slate-700">
                      DIČ (volitelné)
                    </label>
                    <input
                      id="reg-dic"
                      type="text"
                      value={dic}
                      onChange={(e) => setDic(e.target.value)}
                      placeholder="CZ04829173"
                      className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 font-mono text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
                    />
                  </div>
                </div>

                {/* Structured company address: Ulice, č.p. (pč), PSČ, Město */}
                <div className="grid grid-cols-[1fr_104px] gap-2.5">
                  <div>
                    <label htmlFor="reg-street" className="block text-xs font-semibold text-slate-700">
                      Ulice
                    </label>
                    <input
                      id="reg-street"
                      type="text"
                      required
                      value={street}
                      onChange={(e) => setStreet(e.target.value)}
                      placeholder="Náměstí Míru"
                      className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label htmlFor="reg-pc" className="block text-xs font-semibold text-slate-700">
                      Č.p. (pč)
                    </label>
                    <input
                      id="reg-pc"
                      type="text"
                      required
                      value={houseNumber}
                      onChange={(e) => setHouseNumber(e.target.value)}
                      placeholder="14"
                      className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 font-mono text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-[112px_1fr] gap-2.5">
                  <div>
                    <label htmlFor="reg-psc" className="block text-xs font-semibold text-slate-700">
                      PSČ
                    </label>
                    <input
                      id="reg-psc"
                      type="text"
                      required
                      value={postalCode}
                      onChange={(e) => setPostalCode(e.target.value)}
                      placeholder="120 00"
                      className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 font-mono text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label htmlFor="reg-city" className="block text-xs font-semibold text-slate-700">
                      Město
                    </label>
                    <input
                      id="reg-city"
                      type="text"
                      required
                      value={city}
                      onChange={(e) => setCity(e.target.value)}
                      placeholder="Praha 2"
                      className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label htmlFor="reg-owner" className="block text-xs font-semibold text-slate-700">
                    Kontaktní osoba / jednatel (volitelné)
                  </label>
                  <input
                    id="reg-owner"
                    type="text"
                    value={ownerName}
                    onChange={(e) => setOwnerName(e.target.value)}
                    placeholder="Jan Novák"
                    className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3.5 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
                  />
                </div>

                <div>
                  <span className="block text-xs font-semibold text-slate-700">
                    Daňový režim (ovlivňuje strukturu EET zprávy)
                  </span>
                  <div className="mt-1.5 grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1">
                    <button
                      type="button"
                      onClick={() => setIsVatPayer(true)}
                      className={`min-h-[40px] rounded-lg text-xs font-semibold transition-colors ${
                        isVatPayer
                          ? 'bg-white text-slate-950 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      Plátce DPH
                    </button>
                    <button
                      type="button"
                      onClick={() => setIsVatPayer(false)}
                      className={`min-h-[40px] rounded-lg text-xs font-semibold transition-colors ${
                        !isVatPayer
                          ? 'bg-white text-slate-950 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      Neplátce DPH
                    </button>
                  </div>
                </div>
              </>
            )}

            <button
              type="submit"
              disabled={loading}
              className="flex min-h-[50px] w-full items-center justify-center rounded-xl bg-teal-700 px-4 text-sm font-semibold text-white transition-colors hover:bg-teal-800 disabled:opacity-60"
            >
              {loading
                ? 'Ověřuji…'
                : mode === 'login'
                  ? 'Přihlásit se do pokladny'
                  : 'Vytvořit účet zákazníka'}
            </button>

            <div className="flex items-center justify-center gap-1.5 pt-1 text-[11px] text-slate-500">
              <Lock className="h-3.5 w-3.5 text-slate-400" />
              <span>Zabezpečeno obnovitelným JWT tokenem (platnost 24 hodin)</span>
            </div>
          </form>
        </div>

        {mode === 'login' && (
          <div className="rounded-2xl border border-slate-200 bg-white p-4">
            <div className="text-xs font-semibold text-slate-700">
              Ukázkové profily zákazníků (heslo: trhkasa2026)
            </div>
            <div className="mt-2.5 grid grid-cols-1 gap-2 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => quickFill('novak@trhkasa.cz')}
                className={`rounded-xl border p-3 text-left transition-colors ${
                  email === 'novak@trhkasa.cz'
                    ? 'border-teal-700 bg-teal-50/40'
                    : 'border-slate-200 hover:bg-slate-50'
                }`}
              >
                <div className="text-sm font-semibold text-slate-900">Stánek U Tržnice</div>
                <div className="mt-0.5 text-xs text-slate-500">
                  Plátce DPH · 2 pokladny
                </div>
              </button>
              <button
                type="button"
                onClick={() => quickFill('kralova@trhkasa.cz')}
                className={`rounded-xl border p-3 text-left transition-colors ${
                  email === 'kralova@trhkasa.cz'
                    ? 'border-teal-700 bg-teal-50/40'
                    : 'border-slate-200 hover:bg-slate-50'
                }`}
              >
                <div className="text-sm font-semibold text-slate-900">Pečivo Králová</div>
                <div className="mt-0.5 text-xs text-slate-500">
                  Neplátce DPH · Brno
                </div>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
