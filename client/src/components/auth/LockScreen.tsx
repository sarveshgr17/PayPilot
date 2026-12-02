import { useState, type FormEvent } from 'react';
import type { AuthSessionResponse } from '@volt/shared';
import { ApiClientError, fetchAuthSession, loginWithSecret } from '../../lib/api';
import { BrandLogo } from '../common/BrandLogo';

interface LockScreenProps {
  secretConfigured: boolean;
  onUnlocked: (session: AuthSessionResponse) => void;
}

/**
 * Full-screen password lock rendered whenever ADMIN_SECRET site protection is active
 * and the current browser session is not yet authenticated.
 */
export function LockScreen({ secretConfigured, onUnlocked }: LockScreenProps) {
  const [secret, setSecret] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!secretConfigured || secret.trim().length === 0 || submitting) {
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const nextSession = await loginWithSecret(secret);
      setSecret('');
      onUnlocked(nextSession);
    } catch (err: unknown) {
      if (err instanceof ApiClientError) {
        if (err.code === 'CSRF_TOKEN_INVALID') {
          try {
            await fetchAuthSession();
          } catch {
            // Best-effort CSRF refresh before telling user to retry
          }
        }
        setError(err.message);
      } else {
        setError(err instanceof Error ? err.message : 'Could not unlock workspace');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#E9EEF4] px-4 py-12 text-slate-900">
      <div className="w-full max-w-sm rounded-xl border border-slate-200 bg-white p-6 shadow-[0_1px_2px_rgba(17,24,39,0.04)]">
        <div className="flex items-center gap-3">
          <BrandLogo />
          <div>
            <h1 className="text-base font-semibold tracking-tight text-slate-900">
              VOLT
            </h1>
            <p className="text-xs text-slate-500">Vendor Operations &amp; Ledger Tracker</p>
          </div>
        </div>

        <p className="mt-4 text-[13px] leading-relaxed text-slate-600">
          This workspace is locked. Enter the administrator secret key to access invoices, vendors,
          and purchase orders.
        </p>

        {!secretConfigured ? (
          <div
            role="alert"
            className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-[13px] text-amber-900"
          >
            <p className="font-semibold">Access secret not configured</p>
            <p className="mt-1 leading-relaxed text-amber-800">
              Set <code className="font-mono font-semibold">ADMIN_SECRET</code> in your deployment
              environment variables to enable sign-in.
            </p>
          </div>
        ) : null}

        <form onSubmit={(e) => void handleSubmit(e)} className="mt-5 space-y-4">
          <div>
            <label
              htmlFor="volt-admin-secret"
              className="block text-[13px] font-medium text-slate-700"
            >
              Admin secret
            </label>
            <input
              id="volt-admin-secret"
              type="password"
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
              disabled={!secretConfigured || submitting}
              autoComplete="current-password"
              autoFocus
              placeholder="Enter access password"
              className="mt-1.5 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20 disabled:bg-slate-100 disabled:text-slate-500"
            />
          </div>

          {error ? (
            <div
              role="alert"
              className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-[13px] text-rose-800"
            >
              {error}
            </div>
          ) : null}

          <button
            type="submit"
            disabled={!secretConfigured || submitting || secret.trim().length === 0}
            className="w-full rounded-md bg-blue-600 px-4 py-2 text-[13px] font-semibold text-white transition-colors hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {submitting ? 'Unlocking…' : 'Unlock workspace'}
          </button>
        </form>
      </div>
    </div>
  );
}
