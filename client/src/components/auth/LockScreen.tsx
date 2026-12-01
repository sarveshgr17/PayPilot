import { useState, type FormEvent } from 'react';
import type { AuthSessionResponse } from '@paypilot/shared';
import { ApiClientError, fetchAuthSession, loginWithSecret } from '../../lib/api';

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
    <div className="flex min-h-screen items-center justify-center bg-slate-50 px-4 py-12 text-slate-900">
      <div className="w-full max-w-sm rounded-lg border border-slate-200 bg-white p-6 shadow-xs">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-md bg-slate-900 text-xs font-bold tracking-tight text-white">
            PP
          </div>
          <div>
            <h1 className="text-base font-semibold tracking-tight text-slate-900">
              PayPilot
            </h1>
            <p className="text-xs text-slate-500">Meridian Ops Inc. · USD AP</p>
          </div>
        </div>

        <p className="mt-4 text-xs leading-relaxed text-slate-600">
          This workspace is locked. Enter the administrator secret key to access invoices, vendors,
          and purchase orders.
        </p>

        {!secretConfigured ? (
          <div
            role="alert"
            className="mt-4 rounded-md border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs text-amber-900"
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
              htmlFor="paypilot-admin-secret"
              className="block text-xs font-medium text-slate-700"
            >
              Admin secret
            </label>
            <input
              id="paypilot-admin-secret"
              type="password"
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
              disabled={!secretConfigured || submitting}
              autoComplete="current-password"
              autoFocus
              placeholder="Enter access password"
              className="mt-1.5 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 disabled:bg-slate-100 disabled:text-slate-500"
            />
          </div>

          {error ? (
            <div
              role="alert"
              className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800"
            >
              {error}
            </div>
          ) : null}

          <button
            type="submit"
            disabled={!secretConfigured || submitting || secret.trim().length === 0}
            className="w-full rounded-md bg-slate-900 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {submitting ? 'Unlocking…' : 'Unlock workspace'}
          </button>
        </form>
      </div>
    </div>
  );
}
