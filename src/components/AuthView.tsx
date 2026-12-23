import { useState } from 'react';
import { LogIn } from 'lucide-react';
import type { AuthSession } from '../types';
import { apiClient } from '../lib/apiClient';
import {
  fieldControlClass,
  localizeErrorMessage,
  validateEmail,
  validatePassword,
  type FieldErrors,
} from '../lib/validation';
import { PWAInstallButton } from './PWAInstallButton';

interface AuthViewProps {
  onAuthenticated: (session: AuthSession) => void;
}

type LoginField = 'email' | 'password';

export function AuthView({ onAuthenticated }: AuthViewProps) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState<FieldErrors<LoginField>>({});
  const [loading, setLoading] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const clearFieldError = (field: LoginField) => {
    setFieldErrors((prev) => {
      if (!prev[field]) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });
    if (formError) setFormError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const errors: FieldErrors<LoginField> = {};
    const emailErr = validateEmail(email);
    if (emailErr) errors.email = emailErr;
    const passErr = validatePassword(password, { required: true, minLength: 5 });
    if (passErr) errors.password = passErr;

    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      return;
    }

    setFieldErrors({});
    setLoading(true);
    try {
      const session = await apiClient.login(email.trim(), password);
      onAuthenticated(session);
    } catch (err) {
      const msg = localizeErrorMessage(err, 'Přihlášení se nezdařilo. Zkuste to prosím znovu.');
      if (msg.toLowerCase().includes('neplatný e-mail nebo heslo')) {
        setFieldErrors({
          email: 'Zkontrolujte přihlašovací e-mail.',
          password: 'Neplatný e-mail nebo heslo.',
        });
      } else {
        setFormError(msg);
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-col justify-center bg-[#f4f5f7] px-4 py-8">
      <div className="mx-auto w-full max-w-md space-y-6">
        <div className="flex flex-col items-center text-center">
          <img
            src="/pwa-192x192.png"
            alt="Ikona pokladny TrhKasa"
            referrerPolicy="no-referrer"
            className="mb-3 h-14 w-14 rounded-2xl shadow-sm"
          />
          <div className="font-display text-2xl font-extrabold tracking-tight text-slate-950">
            TrhKasa
          </div>
          <p className="mt-1 text-sm text-slate-600">
            Mobilní stánková pokladna · WiFi tisk · EET · Účetní exporty
          </p>
        </div>

        <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
          <div className="flex items-center gap-2 border-b border-slate-100 px-5 py-4">
            <LogIn className="h-4 w-4 text-teal-700" />
            <h1 className="font-display text-base font-bold text-slate-950">
              Přihlášení do pokladny
            </h1>
          </div>

          <form onSubmit={handleSubmit} noValidate className="space-y-4 p-5">
            {formError && (
              <div
                role="alert"
                className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-800"
              >
                {formError}
              </div>
            )}

            <div>
              <label htmlFor="auth-email" className="block text-xs font-semibold text-slate-700">
                Přihlašovací e-mail
              </label>
              <input
                id="auth-email"
                type="email"
                autoComplete="email"
                aria-invalid={Boolean(fieldErrors.email)}
                aria-describedby={fieldErrors.email ? 'auth-email-err' : undefined}
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  clearFieldError('email');
                }}
                placeholder="provozovna@domena.cz"
                className={fieldControlClass(
                  Boolean(fieldErrors.email),
                  'mt-1 min-h-[44px] w-full rounded-xl border px-3.5 text-sm focus:outline-none'
                )}
              />
              {fieldErrors.email && (
                <p id="auth-email-err" role="alert" className="mt-1 text-xs font-medium text-rose-700">
                  {fieldErrors.email}
                </p>
              )}
            </div>

            <div>
              <label htmlFor="auth-password" className="block text-xs font-semibold text-slate-700">
                Heslo
              </label>
              <input
                id="auth-password"
                type="password"
                autoComplete="current-password"
                aria-invalid={Boolean(fieldErrors.password)}
                aria-describedby={fieldErrors.password ? 'auth-password-err' : undefined}
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  clearFieldError('password');
                }}
                placeholder="Zadejte heslo"
                className={fieldControlClass(
                  Boolean(fieldErrors.password),
                  'mt-1 min-h-[44px] w-full rounded-xl border px-3.5 text-sm focus:outline-none'
                )}
              />
              {fieldErrors.password && (
                <p
                  id="auth-password-err"
                  role="alert"
                  className="mt-1 text-xs font-medium text-rose-700"
                >
                  {fieldErrors.password}
                </p>
              )}
            </div>

            <button
              type="submit"
              disabled={loading}
              className="flex min-h-[50px] w-full items-center justify-center rounded-xl bg-teal-700 px-4 text-sm font-semibold text-white transition-colors hover:bg-teal-800 disabled:opacity-60"
            >
              {loading ? 'Ověřuji…' : 'Přihlásit se do pokladny'}
            </button>
          </form>
        </div>

        <div className="flex justify-center">
          <PWAInstallButton variant="compact" />
        </div>
      </div>
    </div>
  );
}
