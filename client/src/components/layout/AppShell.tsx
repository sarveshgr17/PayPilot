import { useCallback, useEffect, useState, type ReactNode } from 'react';
import type { DemoResetResponse, HealthResponse } from '@paypilot/shared';
import {
  ApiClientError,
  fetchHealth,
  logoutSession,
  resetDemoDataRequest,
} from '../../lib/api';
import { ModalDialog } from '../common/ModalDialog';
import { NavSidebar } from './NavSidebar';

interface AppShellProps {
  requiresSecret?: boolean;
  onLocked?: () => void;
  onDataReset: () => void;
  children: ReactNode;
}

export function AppShell({
  requiresSecret = false,
  onLocked,
  onDataReset,
  children,
}: AppShellProps) {
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);
  const [locking, setLocking] = useState(false);

  const [resetOpen, setResetOpen] = useState(false);
  const [resetBusy, setResetBusy] = useState(false);
  const [needsSecretInput, setNeedsSecretInput] = useState(false);
  const [adminSecret, setAdminSecret] = useState('');
  const [resetError, setResetError] = useState<string | null>(null);
  const [resetSuccess, setResetSuccess] = useState<DemoResetResponse | null>(null);

  const handleRefreshHealth = useCallback(async () => {
    setHealthError(null);
    try {
      const data = await fetchHealth();
      setHealth(data);
    } catch (err) {
      setHealthError(err instanceof Error ? err.message : 'Could not reach the server');
    }
  }, []);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    fetchHealth(controller.signal)
      .then((data) => {
        if (!active) return;
        setHealth(data);
        setHealthError(null);
      })
      .catch((err: unknown) => {
        if (!active || (err instanceof Error && err.name === 'AbortError')) return;
        setHealthError(err instanceof Error ? err.message : 'Could not reach the server');
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, []);

  const handleOpenReset = () => {
    setResetError(null);
    setResetSuccess(null);
    setNeedsSecretInput(false);
    setAdminSecret('');
    setResetOpen(true);
  };

  const handleCloseReset = () => {
    if (resetBusy) return;
    setResetOpen(false);
    setAdminSecret('');
  };

  const handleConfirmReset = async () => {
    setResetBusy(true);
    setResetError(null);
    try {
      const result = await resetDemoDataRequest(
        needsSecretInput ? adminSecret : undefined,
      );
      setResetSuccess(result);
      setResetOpen(false);
      setAdminSecret('');
      onDataReset();
    } catch (err) {
      if (err instanceof ApiClientError) {
        if (err.status === 401) {
          setNeedsSecretInput(true);
          setResetError(
            'Reset is protected on this deployment. Enter the reset password to continue.',
          );
        } else {
          setResetError(`${err.code}: ${err.message}`);
        }
      } else {
        setResetError(
          err instanceof Error ? err.message : 'Could not reset demo data',
        );
      }
    } finally {
      setResetBusy(false);
    }
  };

  const handleLock = async () => {
    if (locking) return;
    setLocking(true);
    try {
      await logoutSession();
    } catch {
      // Clear local session view even if logout request encounters a transient failure.
    } finally {
      setLocking(false);
      onLocked?.();
      window.location.replace('/');
    }
  };

  return (
    <div className="flex min-h-screen flex-col bg-slate-50 text-slate-900 lg:flex-row">
      <NavSidebar
        health={health}
        healthError={healthError}
        requiresSecret={requiresSecret}
        locking={locking}
        onRefreshHealth={() => void handleRefreshHealth()}
        onOpenReset={handleOpenReset}
        onLock={() => void handleLock()}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        {resetSuccess ? (
          <div className="flex items-center justify-between border-b border-emerald-200 bg-emerald-50 px-6 py-2.5 text-xs text-emerald-900">
            <span>
              Demo data reset complete ({String(resetSuccess.uploaded_files_deleted)} uploaded PDFs removed,{' '}
              {String(resetSuccess.history_inserted)} sample runs restored).
            </span>
            <button
              type="button"
              onClick={() => setResetSuccess(null)}
              className="font-medium text-emerald-800 underline hover:text-emerald-950"
            >
              Dismiss
            </button>
          </div>
        ) : null}

        <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 sm:px-6 lg:px-8">
          {children}
        </main>
      </div>

      <ModalDialog
        open={resetOpen}
        title="Reset demo data"
        onClose={handleCloseReset}
      >
        <div className="space-y-4">
          <p className="text-xs leading-relaxed text-slate-600">
            This clears processed invoices, removes uploaded PDFs and added vendors or purchase
            orders, and restores default settings and sample data.
          </p>

          {needsSecretInput ? (
            <div>
              <label
                htmlFor="admin-reset-secret-input"
                className="block text-xs font-medium text-slate-700"
              >
                Reset password
              </label>
              <input
                id="admin-reset-secret-input"
                type="password"
                value={adminSecret}
                onChange={(e) => setAdminSecret(e.target.value)}
                placeholder="Enter reset password"
                className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
                autoComplete="off"
              />
            </div>
          ) : null}

          {resetError ? (
            <div className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
              {resetError}
            </div>
          ) : null}

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              disabled={resetBusy}
              onClick={handleCloseReset}
              className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={resetBusy || (needsSecretInput && adminSecret.trim().length === 0)}
              onClick={() => void handleConfirmReset()}
              className="rounded-md bg-rose-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-rose-700 disabled:opacity-50"
            >
              {resetBusy ? 'Resetting…' : 'Confirm reset'}
            </button>
          </div>
        </div>
      </ModalDialog>
    </div>
  );
}
