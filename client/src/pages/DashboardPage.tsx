import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type {
  PurchaseOrderWithBalance,
  RunRecord,
  RunStats,
  Vendor,
} from '@paypilot/shared';
import {
  ApiClientError,
  fetchPurchaseOrders,
  fetchRunsList,
  fetchStats,
  fetchVendors,
} from '../lib/api';
import {
  buildVendorLookup,
  formatCents,
  formatDateShort,
  formatTimestamp,
  resolveRunVendorDisplay,
  summarizeOpenPoExposure,
} from '../lib/format';
import { DecisionBadge, RunStatusBadge } from '../components/common/DecisionBadge';
import { MoneyText } from '../components/common/MoneyText';
import {
  EmptyState,
  ErrorBanner,
  LoadingPanel,
} from '../components/common/StatusState';

interface DashboardData {
  stats: RunStats;
  recentRuns: RunRecord[];
  purchaseOrders: PurchaseOrderWithBalance[];
  vendorsById: Map<string, Vendor>;
}

interface DashboardPageProps {
  resetNonce: number;
}

export function DashboardPage({ resetNonce }: DashboardPageProps) {
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ code?: string; message: string } | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();

    Promise.all([
      fetchStats(controller.signal),
      fetchRunsList({ page: 1, pageSize: 8 }, controller.signal),
      fetchPurchaseOrders(controller.signal),
      fetchVendors(controller.signal),
    ])
      .then(([stats, runsRes, posRes, vendorsRes]) => {
        if (!active) return;
        setData({
          stats,
          recentRuns: runsRes.items,
          purchaseOrders: posRes.items,
          vendorsById: buildVendorLookup(vendorsRes.items),
        });
        setError(null);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (!active || (err instanceof Error && err.name === 'AbortError')) return;
        if (err instanceof ApiClientError) {
          setError({ code: err.code, message: err.message });
        } else {
          setError({
            message: err instanceof Error ? err.message : 'Unable to load dashboard',
          });
        }
        setLoading(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [resetNonce, reloadNonce]);

  const hasActiveRuns = Boolean(
    data &&
      (data.stats.active_runs > 0 ||
        data.recentRuns.some((run) => run.status === 'queued' || run.status === 'running')),
  );

  useEffect(() => {
    if (!hasActiveRuns) return;
    const timer = setInterval(() => {
      setReloadNonce((n) => n + 1);
    }, 2500);
    return () => {
      clearInterval(timer);
    };
  }, [hasActiveRuns]);

  const handleRetry = () => {
    setLoading(true);
    setError(null);
    setReloadNonce((n) => n + 1);
  };

  if (loading && !data) {
    return (
      <div className="space-y-6">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-slate-900">
              Accounts Payable Dashboard
            </h1>
            <p className="mt-1 text-xs text-slate-500">
              Real-time processing volume and PO balance ledger from SQLite
            </p>
          </div>
        </div>
        <LoadingPanel message="Loading dashboard statistics and recent runs…" />
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="space-y-6">
        <h1 className="text-xl font-semibold tracking-tight text-slate-900">
          Accounts Payable Dashboard
        </h1>
        <ErrorBanner
          title="Unable to load dashboard"
          code={error.code}
          message={error.message}
          onRetry={handleRetry}
        />
      </div>
    );
  }

  const stats = data!.stats;
  const recentRuns = data!.recentRuns;
  const poExposure = summarizeOpenPoExposure(data!.purchaseOrders);
  const openPos = poExposure.openActivePos;
  const attentionCount =
    stats.by_decision['Flag for review'] + stats.by_decision['Request info'];

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-slate-900">
            Accounts Payable Dashboard
          </h1>
          <p className="mt-1 text-xs text-slate-500">
            Deterministic invoice validation metrics, decision distribution, and active PO exposure
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Link
            to="/runs"
            className="rounded-md border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            View History
          </Link>
          <Link
            to="/upload"
            className="rounded-md bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800"
          >
            Process Invoice
          </Link>
        </div>
      </div>

      {error ? (
        <ErrorBanner
          title="Refresh failed"
          code={error.code}
          message={error.message}
          onRetry={handleRetry}
        />
      ) : null}

      {/* KPI summary cards strictly backed by GET /api/stats */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium text-slate-500">Total Invoices Processed</p>
          <p className="mt-2 text-2xl font-semibold tabular-nums text-slate-900">
            {String(stats.total_runs)}
          </p>
          <p className="mt-1.5 text-[11px] text-slate-500 tabular-nums">
            {String(stats.completed_runs)} completed · {String(stats.active_runs)} active ·{' '}
            {String(stats.failed_runs)} failed
          </p>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium text-slate-500">Approved Invoices</p>
          <p className="mt-2 text-2xl font-semibold tabular-nums text-emerald-700">
            {String(stats.by_decision.Approve)}
          </p>
          <p className="mt-1.5 text-[11px] text-slate-500 tabular-nums">
            {stats.completed_runs > 0
              ? `${String(Math.round((stats.by_decision.Approve / stats.completed_runs) * 100))}% of completed runs`
              : 'No completed runs yet'}
          </p>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium text-slate-500">Requires Review / Info</p>
          <p className="mt-2 text-2xl font-semibold tabular-nums text-amber-700">
            {String(attentionCount)}
          </p>
          <p className="mt-1.5 text-[11px] text-slate-500 tabular-nums">
            {String(stats.by_decision['Flag for review'])} Flag for review ·{' '}
            {String(stats.by_decision['Request info'])} Request info
          </p>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium text-slate-500">Rejected Invoices</p>
          <p className="mt-2 text-2xl font-semibold tabular-nums text-rose-700">
            {String(stats.by_decision.Reject)}
          </p>
          <p className="mt-1.5 text-[11px] text-slate-500 tabular-nums">
            {String(stats.failed_runs)} technical intake/extraction failures
          </p>
        </div>
      </div>

      {/* Processing breakdown + Open PO ledger exposure */}
      <div className="grid gap-6 lg:grid-cols-3">
        <section className="rounded-lg border border-slate-200 bg-white lg:col-span-2">
          <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
            <h2 className="text-sm font-semibold text-slate-900">Recent Invoice Activity</h2>
            <Link
              to="/runs"
              className="text-xs font-medium text-indigo-700 hover:text-indigo-900"
            >
              All runs →
            </Link>
          </div>

          {recentRuns.length === 0 ? (
            <div className="p-5">
              <EmptyState
                title="No invoices processed yet"
                description="Upload a vendor PDF invoice or run any of the 10 committed scenarios to watch the deterministic validation pipeline execute live."
                action={
                  <Link
                    to="/upload"
                    className="rounded-md bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800"
                  >
                    Process First Invoice
                  </Link>
                }
              />
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                    <th scope="col" className="px-4 py-2.5">Invoice / File</th>
                    <th scope="col" className="px-4 py-2.5">Vendor</th>
                    <th scope="col" className="px-4 py-2.5">PO</th>
                    <th scope="col" className="px-4 py-2.5 text-right">Amount</th>
                    <th scope="col" className="px-4 py-2.5">Outcome</th>
                    <th scope="col" className="px-4 py-2.5 text-right">Submitted</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {recentRuns.map((run) => (
                    <tr key={run.id} className="hover:bg-slate-50">
                      <td className="px-4 py-3">
                        <Link
                          to={`/runs/${encodeURIComponent(run.id)}`}
                          className="font-medium text-slate-900 hover:text-indigo-700"
                        >
                          {run.invoice_number_norm ?? run.file_name}
                        </Link>
                        <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-slate-500">
                          <span className="truncate max-w-[160px]">{run.file_name}</span>
                          <RunStatusBadge status={run.status} />
                        </div>
                      </td>
                      <td className="px-4 py-3 text-slate-700">
                        {resolveRunVendorDisplay(run, data!.vendorsById)}
                      </td>
                      <td className="px-4 py-3 font-mono text-slate-600">
                        {run.po_id ?? '—'}
                      </td>
                      <td className="px-4 py-3 text-right font-medium text-slate-900">
                        <MoneyText cents={run.invoice_total_cents} />
                      </td>
                      <td className="px-4 py-3">
                        <DecisionBadge decision={run.decision} status={run.status} />
                      </td>
                      <td className="px-4 py-3 text-right text-slate-500">
                        <div>{formatDateShort(run.invoice_date)}</div>
                        <div className="text-[11px] text-slate-400">
                          {formatTimestamp(run.created_at)}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="rounded-lg border border-slate-200 bg-white">
          <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                Active Open PO Exposure
              </h2>
              <p className="text-[11px] text-slate-500">
                Excludes {String(poExposure.closedCount)} closed and{' '}
                {String(poExposure.expiredOpenCount)} expired POs
              </p>
            </div>
            <Link
              to="/reference"
              className="text-xs font-medium text-indigo-700 hover:text-indigo-900"
            >
              Vendors & POs →
            </Link>
          </div>

          {poExposure.byCurrency.length > 0 ? (
            <div className="border-b border-slate-200 bg-slate-50/70 px-5 py-3 space-y-2">
              {poExposure.byCurrency.map((exp) => (
                <div key={exp.currency} className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-medium text-slate-700">
                    {String(exp.count)} active ({exp.currency})
                  </span>
                  <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-600 tabular-nums">
                    <span>Allocated: {formatCents(exp.poTotalCents, exp.currency)}</span>
                    <span>Billed: {formatCents(exp.billedCents, exp.currency)}</span>
                    <span>
                      Rem:{' '}
                      <MoneyText
                        cents={exp.remainingCents}
                        currency={exp.currency}
                        signedEmphasis
                        className="font-semibold text-slate-900"
                      />
                    </span>
                  </div>
                </div>
              ))}
            </div>
          ) : null}

          <div className="divide-y divide-slate-200">
            {openPos.length === 0 ? (
              <div className="p-5">
                <EmptyState
                  title="No active open purchase orders"
                  description="All purchase orders are either closed or past their valid_until date."
                />
              </div>
            ) : (
              openPos.slice(0, 6).map((po) => (
                <div key={po.id} className="px-5 py-3 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-mono font-semibold text-slate-900">{po.id}</span>
                    <span className="tabular-nums text-slate-600">
                      {formatCents(po.billed_cents, po.currency)} /{' '}
                      {formatCents(po.total_cents, po.currency)}
                    </span>
                  </div>
                  <div className="mt-1 flex items-center justify-between text-[11px] text-slate-500">
                    <span className="truncate pr-2">{po.vendor_name}</span>
                    <span className="shrink-0">
                      Remaining:{' '}
                      <MoneyText
                        cents={po.remaining_balance_cents}
                        currency={po.currency}
                        signedEmphasis
                        className="font-medium text-slate-800"
                      />
                    </span>
                  </div>
                </div>
              ))
            )}

            {openPos.length > 6 ? (
              <div className="px-5 py-2.5 text-center text-[11px] text-slate-500">
                Showing 6 of {String(openPos.length)} active open purchase orders
              </div>
            ) : null}
          </div>
        </section>
      </div>
    </div>
  );
}
