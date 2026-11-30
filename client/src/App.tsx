import { lazy, Suspense, useCallback, useState } from 'react';
import { Link, Route, Routes } from 'react-router-dom';
import { EmptyState, LoadingPanel } from './components/common/StatusState';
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
  const [resetNonce, setResetNonce] = useState(0);

  const handleDataReset = useCallback(() => {
    setResetNonce((prev) => prev + 1);
  }, []);

  return (
    <AppShell onDataReset={handleDataReset}>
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
                    className="rounded-md bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800"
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
