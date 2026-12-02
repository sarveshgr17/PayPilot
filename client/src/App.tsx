import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { Link, Route, Routes } from 'react-router-dom';
import type { AuthSessionResponse } from '@volt/shared';
import {
  ApiClientError,
  fetchAuthSession,
  setUnauthorizedHandler,
} from './lib/api';
import { LockScreen } from './components/auth/LockScreen';
import { EmptyState, ErrorBanner, LoadingPanel } from './components/common/StatusState';
import { AppShell } from './components/layout/AppShell';
import { DashboardPage } from './pages/DashboardPage';

const UploadPage = lazy(() =>
  import('./pages/UploadPage').then((module) => ({ default: module.UploadPage })),
);
const HistoryPage = lazy(() =>
  import('./pages/HistoryPage').then((module) => ({ default: module.HistoryPage })),
);
const RunDetailPage = lazy(() =>
  import('./pages/RunDetailPage').then((module) => ({ default: module.RunDetailPage })),
);
const VendorsPage = lazy(() =>
  import('./pages/VendorsPage').then((module) => ({ default: module.VendorsPage })),
);
const PurchaseOrdersPage = lazy(() =>
  import('./pages/PurchaseOrdersPage').then((module) => ({
    default: module.PurchaseOrdersPage,
  })),
);
const ReferenceDataPage = lazy(() =>
  import('./pages/ReferenceDataPage').then((module) => ({ default: module.ReferenceDataPage })),
);

export function App() {
  const [authSession, setAuthSession] = useState<AuthSessionResponse | null>(null);
  const [authError, setAuthError] = useState<{ code?: string; message: string } | null>(null);
  const [authCheckNonce, setAuthCheckNonce] = useState(0);
  const [resetNonce, setResetNonce] = useState(0);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();

    fetchAuthSession(controller.signal)
      .then((session) => {
        if (!active) return;
        setAuthSession(session);
        setAuthError(null);
      })
      .catch((err: unknown) => {
        if (!active || (err instanceof Error && err.name === 'AbortError')) return;
        if (err instanceof ApiClientError) {
          setAuthError({ code: err.code, message: err.message });
        } else {
          setAuthError({
            message: err instanceof Error ? err.message : 'Unable to verify session',
          });
        }
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [authCheckNonce]);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setAuthSession((prev) =>
        prev
          ? {
              ...prev,
              locked: true,
              authenticated: false,
              requires_secret: true,
              csrf_token: null,
              session_expires_at: null,
            }
          : null,
      );
      setAuthCheckNonce((prev) => prev + 1);
    });

    return () => {
      setUnauthorizedHandler(null);
    };
  }, []);

  const handleDataReset = useCallback(() => {
    setResetNonce((prev) => prev + 1);
  }, []);

  const handleLocked = useCallback(() => {
    setAuthSession((prev) =>
      prev
        ? {
            ...prev,
            locked: true,
            authenticated: false,
            csrf_token: null,
            session_expires_at: null,
          }
        : null,
    );
  }, []);

  if (authError && !authSession) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#E9EEF4] px-4 py-12">
        <div className="w-full max-w-md">
          <ErrorBanner
            title="Could not verify workspace access"
            code={authError.code}
            message={authError.message}
            onRetry={() => {
              setAuthError(null);
              setAuthCheckNonce((prev) => prev + 1);
            }}
          />
        </div>
      </div>
    );
  }

  if (!authSession) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#E9EEF4] px-4 py-12">
        <div className="w-full max-w-sm">
          <LoadingPanel message="Checking workspace access…" />
        </div>
      </div>
    );
  }

  if (authSession.locked || !authSession.authenticated) {
    return (
      <LockScreen
        secretConfigured={authSession.secret_configured}
        onUnlocked={(next) => {
          setAuthError(null);
          setAuthSession(next);
        }}
      />
    );
  }

  return (
    <AppShell
      requiresSecret={authSession.requires_secret}
      onLocked={handleLocked}
      onDataReset={handleDataReset}
    >
      <Suspense fallback={<LoadingPanel message="Loading page…" />}>
        <Routes>
          <Route path="/" element={<DashboardPage resetNonce={resetNonce} />} />
          <Route path="/upload" element={<UploadPage />} />
          <Route path="/runs" element={<HistoryPage resetNonce={resetNonce} />} />
          <Route path="/runs/:id" element={<RunDetailPage resetNonce={resetNonce} />} />
          <Route path="/vendors" element={<VendorsPage resetNonce={resetNonce} />} />
          <Route
            path="/purchase-orders"
            element={<PurchaseOrdersPage resetNonce={resetNonce} />}
          />
          <Route path="/reference" element={<ReferenceDataPage resetNonce={resetNonce} />} />
          <Route
            path="*"
            element={
              <EmptyState
                title="Page not found"
                description="This page could not be found."
                action={
                  <Link
                    to="/"
                    className="rounded-md bg-blue-600 px-4 py-2 text-[13px] font-medium text-white shadow-xs hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
                  >
                    Back to dashboard
                  </Link>
                }
              />
            }
          />
        </Routes>
      </Suspense>
    </AppShell>
  );
}
