import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type {
  PurchaseOrderWithBalance,
  RunRecord,
  RunStats,
  Vendor,
} from '@volt/shared';
import {
  ApiClientError,
  fetchPurchaseOrders,
  fetchRunsList,
  fetchStats,
  fetchVendors,
} from '../lib/api';
import { useResourceInvalidation } from '../lib/useAsyncResource';
import {
  buildVendorLookup,
  formatCents,
  formatDateShort,
  resolveRunVendorDisplay,
  sortOpenPosForDashboard,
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
  runsTotal: number;
  purchaseOrders: PurchaseOrderWithBalance[];
  vendorsById: Map<string, Vendor>;
}

interface DashboardDynamicData {
  stats: RunStats;
  recentRuns: RunRecord[];
  runsTotal: number;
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

  useResourceInvalidation('vendors', () => {
    setManualReloadNonce((n) => n + 1);
  });
  useResourceInvalidation(['dashboard', 'runs', 'purchase-orders'], () => {
    setPollNonce((n) => n + 1);
  });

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
      fetchRunsList({ page: 1, pageSize: 5 }, controller.signal),
      fetchPurchaseOrders(controller.signal),
    ])
      .then(([stats, runsRes, posRes]) => {
        if (!active) return;
        setDynamicData({
          stats,
          recentRuns: runsRes.items,
          runsTotal: runsRes.total,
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
  const runsTotal = data?.runsTotal ?? recentRuns.length;
  const poExposure = data ? summarizeOpenPoExposure(data.purchaseOrders) : null;
  const openPos = poExposure?.openActivePos ?? [];
  const visibleOpenPos = sortOpenPosForDashboard(openPos).slice(0, 5);
  const attentionCount = stats
    ? stats.by_decision['Flag for review'] + stats.by_decision['Request info']
    : 0;
  const kpiCards = stats
    ? ([
        {
          label: 'Invoices processed',
          to: '/runs',
          value: stats.total_runs,
          valueClass: 'text-slate-900',
          subtitle:
            stats.active_runs > 0
              ? `${String(stats.completed_runs)} completed · ${String(stats.active_runs)} in progress`
              : `${String(stats.completed_runs)} completed`,
        },
        {
          label: 'Approved',
          to: '/runs?decision=Approve',
          value: stats.by_decision.Approve,
          valueClass: 'text-emerald-700',
          subtitle:
            stats.completed_runs > 0
              ? `${String(Math.round((stats.by_decision.Approve / stats.completed_runs) * 100))}% of completed`
              : 'No completed invoices yet',
        },
        {
          label: 'Needs attention',
          to: '/runs?decision=needs_attention',
          value: attentionCount,
          valueClass: 'text-amber-700',
          subtitle:
            attentionCount > 0
              ? `${String(stats.by_decision['Flag for review'])} flagged · ${String(stats.by_decision['Request info'])} awaiting info`
              : 'No pending exceptions',
        },
        {
          label: 'Rejected',
          to: '/runs?decision=Reject',
          value: stats.by_decision.Reject,
          valueClass: 'text-rose-700',
          subtitle:
            stats.failed_runs > 0
              ? `${String(stats.failed_runs)} failed to read`
              : 'Blocked or policy violations',
        },
      ] as const)
    : [];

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
                className="rounded-md border border-slate-300 bg-white px-4 py-2 text-[13px] font-medium text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
              >
                View history
              </Link>
              <Link
                to="/upload"
                className="rounded-md bg-blue-600 px-4 py-2 text-[13px] font-medium text-white shadow-xs hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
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
            {kpiCards.map((card) => (
              <Link
                key={card.label}
                to={card.to}
                className="group block rounded-xl border border-slate-200 bg-white p-5 shadow-[0_1px_2px_rgba(17,24,39,0.04)] transition-all hover:border-blue-300 hover:shadow-[0_2px_8px_rgba(37,99,235,0.08)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
              >
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                    {card.label}
                  </p>
                  <span
                    aria-hidden="true"
                    className="text-xs text-slate-400 transition-transform group-hover:translate-x-0.5 group-hover:text-blue-600"
                  >
                    →
                  </span>
                </div>
                <p className={`mt-2 font-mono text-2xl font-semibold tabular-nums ${card.valueClass}`}>
                  {String(card.value)}
                </p>
                <p className="mt-1.5 text-xs tabular-nums text-slate-500">{card.subtitle}</p>
              </Link>
            ))}
          </div>

          {/* Recent invoices + Open PO balances (5-item snapshot) */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
            <section className="flex flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-[0_1px_2px_rgba(17,24,39,0.04)] lg:col-span-2">
              <div className="border-b border-slate-200 px-5 py-4">
                <h2 className="text-sm font-semibold text-slate-900">Recent invoices</h2>
              </div>

              {recentRuns.length === 0 ? (
                <div className="p-5">
                  <EmptyState
                    title="No invoices processed yet"
                    description="Upload an invoice PDF or run a sample to see it processed."
                    action={
                      <Link
                        to="/upload"
                        className="rounded-md bg-blue-600 px-4 py-2 text-[13px] font-medium text-white shadow-xs hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
                      >
                        Process your first invoice
                      </Link>
                    }
                  />
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-left text-[13px]">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-100 text-xs font-semibold uppercase tracking-wider text-slate-500">
                        <th scope="col" className="px-4 py-3">Invoice</th>
                        <th scope="col" className="px-4 py-3">Vendor</th>
                        <th scope="col" className="px-4 py-3">PO</th>
                        <th scope="col" className="px-4 py-3 text-right">Amount</th>
                        <th scope="col" className="px-4 py-3">Outcome</th>
                        <th scope="col" className="px-4 py-3 text-right">Date</th>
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
                          className="cursor-pointer transition-colors hover:bg-slate-50"
                        >
                          <td className="px-4 py-3.5">
                            <Link
                              to={`/runs/${encodeURIComponent(run.id)}`}
                              className="font-semibold text-slate-900 hover:text-blue-700"
                            >
                              {run.invoice_number_norm ?? run.file_name}
                            </Link>
                            {run.invoice_number_norm ? (
                              <div className="mt-0.5 max-w-[190px] truncate text-xs text-slate-400">
                                {run.file_name}
                              </div>
                            ) : null}
                          </td>
                          <td className="px-4 py-3.5 text-slate-700">
                            {resolveRunVendorDisplay(run, data!.vendorsById)}
                          </td>
                          <td className="px-4 py-3.5 font-mono tabular-nums text-slate-600">
                            {run.po_id ?? '—'}
                          </td>
                          <td className="px-4 py-3.5 text-right font-medium text-slate-900">
                            <MoneyText cents={run.invoice_total_cents} />
                          </td>
                          <td className="px-4 py-3.5">
                            <DecisionBadge decision={run.decision} status={run.status} />
                          </td>
                          <td className="px-4 py-3.5 text-right font-mono tabular-nums text-slate-500">
                            {formatDateShort(run.invoice_date ?? run.created_at)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              <div className="mt-auto flex items-center justify-between border-t border-slate-200 bg-slate-50/60 px-5 py-3 text-xs text-slate-600">
                <span className="tabular-nums">
                  Showing latest{' '}
                  <strong className="font-mono font-semibold text-slate-900">
                    {String(recentRuns.length)}
                  </strong>{' '}
                  of{' '}
                  <strong className="font-mono font-semibold text-slate-900">
                    {String(runsTotal)}
                  </strong>{' '}
                  invoices
                </span>
                <Link
                  to="/runs"
                  className="font-medium text-blue-700 hover:text-blue-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                >
                  See all invoices →
                </Link>
              </div>
            </section>

            <section className="flex flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-[0_1px_2px_rgba(17,24,39,0.04)]">
              <div className="border-b border-slate-200 px-5 py-4">
                <h2 className="text-sm font-semibold text-slate-900">
                  Open PO balances
                </h2>
                {poExposure!.byCurrency.length > 0 ? (
                  <div className="mt-1 space-y-0.5 text-xs tabular-nums text-slate-500">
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

              <div className="divide-y divide-slate-200">
                {visibleOpenPos.length === 0 ? (
                  <div className="p-5">
                    <EmptyState
                      title="No open purchase orders"
                      description="All purchase orders are closed or expired."
                    />
                  </div>
                ) : (
                  visibleOpenPos.map((po) => (
                    <div key={po.id} className="px-5 py-3.5 text-[13px]">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono font-semibold text-slate-900">{po.id}</span>
                        <MoneyText
                          cents={po.remaining_balance_cents}
                          currency={po.currency}
                          signedEmphasis
                          className="font-semibold text-slate-900"
                        />
                      </div>
                      <div className="mt-1 flex items-center justify-between text-xs text-slate-500">
                        <span className="truncate pr-2">{po.vendor_name}</span>
                        <span className="shrink-0 font-mono tabular-nums">
                          {formatCents(po.billed_cents, po.currency)} of{' '}
                          {formatCents(po.total_cents, po.currency)} billed
                        </span>
                      </div>
                    </div>
                  ))
                )}
              </div>

              <div className="mt-auto flex items-center justify-between border-t border-slate-200 bg-slate-50/60 px-5 py-3 text-xs text-slate-600">
                <span className="tabular-nums">
                  Showing{' '}
                  <strong className="font-mono font-semibold text-slate-900">
                    {String(visibleOpenPos.length)}
                  </strong>{' '}
                  of{' '}
                  <strong className="font-mono font-semibold text-slate-900">
                    {String(openPos.length)}
                  </strong>{' '}
                  open POs
                </span>
                <Link
                  to="/purchase-orders?view=open"
                  className="font-medium text-blue-700 hover:text-blue-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                >
                  See all open POs →
                </Link>
              </div>
            </section>
          </div>
        </>
      )}
    </div>
  );
}
