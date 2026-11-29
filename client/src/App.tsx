import { useCallback, useState } from 'react';
import { Link, Route, Routes } from 'react-router-dom';
import { EmptyState } from './components/common/StatusState';
import { AppShell } from './components/layout/AppShell';
import { DashboardPage } from './pages/DashboardPage';
import { HistoryPage } from './pages/HistoryPage';
import { ReferenceDataPage } from './pages/ReferenceDataPage';
import { RunDetailPage } from './pages/RunDetailPage';
import { UploadPage } from './pages/UploadPage';

export function App() {
  const [resetNonce, setResetNonce] = useState(0);

  const handleDataReset = useCallback(() => {
    setResetNonce((prev) => prev + 1);
  }, []);

  return (
    <AppShell onDataReset={handleDataReset}>
      <Routes>
        <Route path="/" element={<DashboardPage resetNonce={resetNonce} />} />
        <Route path="/upload" element={<UploadPage />} />
        <Route path="/runs" element={<HistoryPage resetNonce={resetNonce} />} />
        <Route path="/runs/:id" element={<RunDetailPage resetNonce={resetNonce} />} />
        <Route path="/reference" element={<ReferenceDataPage resetNonce={resetNonce} />} />
        <Route
          path="*"
          element={
            <EmptyState
              title="Page not found"
              description="The requested route does not match any PayPilot view."
              action={
                <Link
                  to="/"
                  className="rounded-md bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800"
                >
                  Return to Dashboard
                </Link>
              }
            />
          }
        />
      </Routes>
    </AppShell>
  );
}
