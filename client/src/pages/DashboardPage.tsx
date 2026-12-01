import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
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
  resolveRunVendorDisplay,
  summarizeOpenPoExposure,
} from '../lib/format';
import { DecisionBadge } from '../components/common/DecisionBadge';
import { MoneyText } from '../components/common/MoneyText';
import { PageHeader } from '../components/common/PageHeader';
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

interface DashboardDynamicData {
  stats: RunStats;
  recentRuns: RunRecord[];
  purchaseOrders: PurchaseOrderWithBalance[];
}

interface DashboardPageProps {
  resetNonce: number;
}

export function DashboardPage({ resetNonce }: DashboardPageProps) {
  const navigate = useNavigate();
  const [dynamicData, setDynamicData] = useState<DashboardDynamicData | null>(null);
  const [vendorsById, setVendorsById] = useState<Map<string, Vendor>>(() => new Map());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ code?: string; message: string } | null>(null);
  const [manualReloadNonce, setManualReloadNonce] = useState(0);
  const [pollNonce, setPollNonce] = useState(0);

  // Load vendor lookup only on mount, explicit retry, or demo reset (not on 2.5s active-run polls).
  useEffect(() => {
    let active = true;
    const controller = new AbortController();

    fetchVendors(controller.signal)
      .then((vendorsRes) => {
        if (!active) return;
        setVendorsById(buildVendorLookup(vendorsRes.items));
      })
      .catch(() => {
        // Primary connectivity errors are surfaced by the stats/runs/PO requests below.
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [resetNonce, manualReloadNonce]);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();

    Promise.all([
      fetchStats(controller.signal),
      fetchRunsList({ page: 1, pageSize: 8 }, controller.signal),
      fetchPurchaseOrders(controller.signal),
    ])
      .then(([stats, runsRes, posRes]) => {
        if (!active) return;
        setDynamicData({
          stats,
          recentRuns: runsRes.items,
          purchaseOrders: posRes.items,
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
  }, [resetNonce, manualReloadNonce, pollNonce]);

  const data: DashboardData | null = dynamicData
    ? { ...dynamicData, vendorsById }
    : null;

  const hasActiveRuns = Boolean(
    dynamicData &&
      (dynamicData.stats.active_runs > 0 ||
        dynamicData.recentRuns.some((run) => run.status === 'queued' || run.status === 'running')),
  );

  useEffect(() => {
    if (!hasActiveRuns) return;
    const timer = setInterval(() => {
      setPollNonce((n) => n + 1);
    }, 2500);
    return () => {
      clearInterval(timer);
    };
  }, [hasActiveRuns]);

  const handleRetry = () => {
    setLoading(true);
    setError(null);
    setManualReloadNonce((n) => n + 1);
  };

  const stats = data?.stats;
  const recentRuns = data?.recentRuns ?? [];
  const poExposure = data ? summarizeOpenPoExposure(data.purchaseOrders) : null;
  const openPos = poExposure?.openActivePos ?? [];
  const attentionCount = stats
    ? stats.by_decision['Flag for review'] + stats.by_decision['Request info']
    : 0;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Dashboard"
        description="Invoice outcomes and open PO balances"
        actions={
          data ? (
            <>
              <Link
                to="/runs"
                className="rounded-md border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 focus-visible:ring-offset-2"
              >
                View history
              </Link>
              <Link
                to="/upload"
                className="rounded-md bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 focus-visible:ring-offset-2"
              >
                Process invoice
              </Link>
            </>
          ) : undefined
        }
      />

      {loading && !data ? (
        <LoadingPanel message="Loading dashboard…" />
      ) : error && !data ? (
        <ErrorBanner
          title="Unable to load dashboard"
          code={error.code}
          message={error.message}
          onRetry={handleRetry}
        />
      ) : (
        <>

      {error ? (
        <ErrorBanner
          title="Could not refresh"
          code={error.code}
          message={error.message}
          onRetry={handleRetry}
        />
      ) : null}

      {/* KPI summary cards strictly backed by GET /api/stats */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium text-slate-500">Invoices processed</p>
          <p className="mt-2 text-2xl font-semibold tabular-nums text-slate-900">
            {String(stats!.total_runs)}
          </p>
          <p className="mt-1.5 text-[11px] text-slate-500 tabular-nums">
            {stats!.active_runs > 0
              ? `${String(stats!.completed_runs)} completed · ${String(stats!.active_runs)} in progress`
              : `${String(stats!.completed_runs)} completed`}
          </p>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium text-slate-500">Approved</p>
          <p className="mt-2 text-2xl font-semibold tabular-nums text-emerald-700">
            {String(stats!.by_decision.Approve)}
          </p>
          <p className="mt-1.5 text-[11px] text-slate-500 tabular-nums">
            {stats!.completed_runs > 0
              ? `${String(Math.round((stats!.by_decision.Approve / stats!.completed_runs) * 100))}% of completed`
              : 'No completed invoices yet'}
          </p>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium text-slate-500">Needs attention</p>
          <p className="mt-2 text-2xl font-semibold tabular-nums text-amber-700">
            {String(attentionCount)}
          </p>
          <p className="mt-1.5 text-[11px] text-slate-500 tabular-nums">
            {attentionCount > 0
              ? `${String(stats!.by_decision['Flag for review'])} flagged · ${String(stats!.by_decision['Request info'])} awaiting info`
              : 'No pending exceptions'}
          </p>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium text-slate-500">Rejected</p>
          <p className="mt-2 text-2xl font-semibold tabular-nums text-rose-700">
            {String(stats!.by_decision.Reject)}
          </p>
          <p className="mt-1.5 text-[11px] text-slate-500 tabular-nums">
            {stats!.failed_runs > 0
              ? `${String(stats!.failed_runs)} failed to read`
              : 'Blocked or policy violations'}
          </p>
        </div>
      </div>

      {/* Recent invoices + Open PO balances */}
      <div className="grid gap-6 lg:grid-cols-3">
        <section className="rounded-lg border border-slate-200 bg-white lg:col-span-2">
          <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
            <h2 className="text-sm font-semibold text-slate-900">Recent invoices</h2>
            <Link
              to="/runs"
              className="text-xs font-medium text-indigo-700 hover:text-indigo-900"
            >
              View all →
            </Link>
          </div>

          {recentRuns.length === 0 ? (
            <div className="p-5">
              <EmptyState
                title="No invoices processed yet"
                description="Upload an invoice PDF or run a sample to see it processed."
                action={
                  <Link
                    to="/upload"
                    className="rounded-md bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800"
                  >
                    Process your first invoice
                  </Link>
                }
              />
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                    <th scope="col" className="px-4 py-2.5">Invoice</th>
                    <th scope="col" className="px-4 py-2.5">Vendor</th>
                    <th scope="col" className="px-4 py-2.5">PO</th>
                    <th scope="col" className="px-4 py-2.5 text-right">Amount</th>
                    <th scope="col" className="px-4 py-2.5">Outcome</th>
                    <th scope="col" className="px-4 py-2.5 text-right">Date</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {recentRuns.map((run) => (
                    <tr
                      key={run.id}
                      onClick={(e) => {
                        if ((e.target as HTMLElement).closest('a,button')) return;
                        if (window.getSelection()?.toString()) return;
                        void navigate(`/runs/${encodeURIComponent(run.id)}`);
                      }}
                      className="cursor-pointer hover:bg-slate-50/90"
                    >
                      <td className="px-4 py-3">
                        <Link
                          to={`/runs/${encodeURIComponent(run.id)}`}
                          className="font-medium text-slate-900 hover:text-indigo-700"
                        >
                          {run.invoice_number_norm ?? run.file_name}
                        </Link>
                        {run.invoice_number_norm ? (
                          <div className="mt-0.5 max-w-[180px] truncate text-[11px] text-slate-400">
                            {run.file_name}
                          </div>
                        ) : null}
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
                        {formatDateShort(run.invoice_date ?? run.created_at)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="rounded-lg border border-slate-200 bg-white">
          <div className="flex items-start justify-between gap-2 border-b border-slate-200 px-5 py-3.5">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                Open PO balances
              </h2>
              {poExposure!.byCurrency.length > 0 ? (
                <div className="mt-1 space-y-0.5 text-[11px] text-slate-500 tabular-nums">
                  {poExposure!.byCurrency.map((exp) => (
                    <p key={exp.currency}>
                      <MoneyText
                        cents={exp.remainingCents}
                        currency={exp.currency}
                        signedEmphasis
                        className="font-semibold text-slate-800"
                      />{' '}
                      remaining across {String(exp.count)} open
                    </p>
                  ))}
                </div>
              ) : null}
            </div>
            <Link
              to="/purchase-orders"
              className="shrink-0 text-xs font-medium text-indigo-700 hover:text-indigo-900"
            >
              View all →
            </Link>
          </div>

          <div className="divide-y divide-slate-200">
            {openPos.length === 0 ? (
              <div className="p-5">
                <EmptyState
                  title="No open purchase orders"
                  description="All purchase orders are closed or expired."
                />
              </div>
            ) : (
              openPos.slice(0, 6).map((po) => (
                <div key={po.id} className="px-5 py-3 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono font-semibold text-slate-900">{po.id}</span>
                    <MoneyText
                      cents={po.remaining_balance_cents}
                      currency={po.currency}
                      signedEmphasis
                      className="font-semibold text-slate-900"
                    />
                  </div>
                  <div className="mt-1 flex items-center justify-between text-[11px] text-slate-500">
                    <span className="truncate pr-2">{po.vendor_name}</span>
                    <span className="shrink-0 tabular-nums">
                      {formatCents(po.billed_cents, po.currency)} of{' '}
                      {formatCents(po.total_cents, po.currency)} billed
                    </span>
                  </div>
                </div>
              ))
            )}

            {openPos.length > 6 ? (
              <div className="px-5 py-2.5 text-center text-[11px] text-slate-500">
                <Link to="/purchase-orders" className="font-medium text-indigo-700 hover:text-indigo-900">
                  See all {String(openPos.length)} open POs →
                </Link>
              </div>
            ) : null}
          </div>
        </section>
      </div>
        </>
      )}
    </div>
  );
}
