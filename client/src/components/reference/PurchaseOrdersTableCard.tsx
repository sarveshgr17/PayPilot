import { useMemo, useState, type ReactNode } from 'react';
import type { PurchaseOrderWithBalance } from '@volt/shared';
import { ApiClientError, updatePurchaseOrder } from '../../lib/api';
import { getPoOperationalStatus, type PoQueueTab } from '../../lib/format';
import { PoStatusBadges } from '../common/DecisionBadge';
import { MoneyText } from '../common/MoneyText';
import { EmptyState } from '../common/StatusState';
import { TablePaginationFooter } from '../common/TablePaginationFooter';
import { PurchaseOrderDetailModal } from './PurchaseOrderDetailModal';
import {
  PurchaseOrdersFilterBar,
  type PoQueueCounts,
  type PurchaseOrdersFiltersValue,
} from './PurchaseOrdersFilterBar';

interface PurchaseOrdersTableCardProps {
  pos: ReadonlyArray<PurchaseOrderWithBalance>;
  tab?: PoQueueTab;
  initialTab?: PoQueueTab;
  onTabChange?: (tab: PoQueueTab) => void;
  headerAction?: ReactNode;
  fillHeight?: boolean;
  onUpdated?: (po: PurchaseOrderWithBalance) => void;
}

const INITIAL_PO_FILTERS: PurchaseOrdersFiltersValue = {
  search: '',
  billing: 'all',
  validFrom: '',
  validUntil: '',
};

/**
 * Displays purchase orders organized by work-queue tabs, billing filter segments, and modal details.
 */
export function PurchaseOrdersTableCard({
  pos,
  tab,
  initialTab = 'all',
  onTabChange,
  headerAction,
  fillHeight = false,
  onUpdated,
}: PurchaseOrdersTableCardProps) {
  const [localTab, setLocalTab] = useState<PoQueueTab>(initialTab);
  const activeTab = tab ?? localTab;
  const [filters, setFilters] = useState<PurchaseOrdersFiltersValue>(INITIAL_PO_FILTERS);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [detailPo, setDetailPo] = useState<PurchaseOrderWithBalance | null>(null);
  const [updatingPoId, setUpdatingPoId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const posWithStatus = useMemo(
    () => pos.map((po) => ({ po, op: getPoOperationalStatus(po) })),
    [pos],
  );

  const queueCounts = useMemo<PoQueueCounts>(() => {
    let open = 0;
    let needsAction = 0;
    let closed = 0;
    let hasOverbilled = false;

    for (const { op } of posWithStatus) {
      if (op.isClosed) {
        closed += 1;
      } else {
        open += 1;
      }
      if (op.needsAction) {
        needsAction += 1;
      }
      if (op.isOverbilled) {
        hasOverbilled = true;
      }
    }

    return {
      all: posWithStatus.length,
      open,
      needsAction,
      closed,
      hasOverbilled,
    };
  }, [posWithStatus]);

  const filteredPos = useMemo(() => {
    const query = filters.search.trim().toLowerCase();
    return posWithStatus.filter(({ po, op }) => {
      if (activeTab === 'open' && op.isClosed) return false;
      if (activeTab === 'needs_action' && !op.needsAction) return false;
      if (activeTab === 'closed' && !op.isClosed) return false;

      if (filters.billing !== 'all' && op.billingBucket !== filters.billing) {
        return false;
      }

      if (filters.validFrom && po.valid_until < filters.validFrom) return false;
      if (filters.validUntil && po.valid_from > filters.validUntil) return false;

      if (!query) return true;
      if (po.id.toLowerCase().includes(query)) return true;
      if (po.vendor_name.toLowerCase().includes(query)) return true;
      if (po.vendor_id.toLowerCase().includes(query)) return true;
      if (po.status.toLowerCase().includes(query)) return true;
      if (op.isExpired && 'expired'.includes(query)) return true;
      if (op.isOverbilled && 'overbilled'.includes(query)) return true;
      if (op.label.toLowerCase().includes(query)) return true;
      return po.line_items.some((line) => line.description.toLowerCase().includes(query));
    });
  }, [posWithStatus, activeTab, filters]);

  const totalPages = Math.max(1, Math.ceil(filteredPos.length / pageSize));
  const safePage = Math.max(1, Math.min(page, totalPages));
  const paginatedPos = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return filteredPos.slice(start, start + pageSize);
  }, [filteredPos, safePage, pageSize]);

  if (pos.length === 0) {
    return (
      <EmptyState
        title="No purchase orders"
        description="Purchase orders appear here once added or seeded."
        action={headerAction}
      />
    );
  }

  const activeModalPo = detailPo
    ? (pos.find((item) => item.id === detailPo.id) ?? detailPo)
    : null;

  const hasActiveFilters =
    activeTab !== 'all' ||
    filters.search !== '' ||
    filters.billing !== 'all' ||
    filters.validFrom !== '' ||
    filters.validUntil !== '';

  const handleTabChange = (nextTab: PoQueueTab) => {
    if (tab === undefined) {
      setLocalTab(nextTab);
    }
    onTabChange?.(nextTab);
    setPage(1);
  };

  const handleFiltersChange = (next: PurchaseOrdersFiltersValue) => {
    setFilters(next);
    setPage(1);
  };

  const handleResetFilters = () => {
    if (tab === undefined) {
      setLocalTab('all');
    }
    onTabChange?.('all');
    setFilters(INITIAL_PO_FILTERS);
    setPage(1);
  };

  const handlePageSizeChange = (nextSize: number) => {
    setPageSize(nextSize);
    setPage(1);
  };

  const handleToggleStatus = async (po: PurchaseOrderWithBalance) => {
    if (updatingPoId) return;
    setActionError(null);
    setUpdatingPoId(po.id);
    try {
      const nextStatus = po.status === 'open' ? 'closed' : 'open';
      const result = await updatePurchaseOrder(po.id, { status: nextStatus });
      onUpdated?.(result.purchase_order);
    } catch (err: unknown) {
      if (err instanceof ApiClientError) {
        setActionError(err.message);
      } else {
        setActionError(
          err instanceof Error ? err.message : `Could not update purchase order ${po.id}.`,
        );
      }
    } finally {
      setUpdatingPoId(null);
    }
  };

  return (
    <div className={fillHeight ? 'flex min-h-0 flex-1 flex-col gap-4' : 'space-y-4'}>
      <div className="relative z-20 shrink-0 overflow-visible">
        <PurchaseOrdersFilterBar
          activeTab={activeTab}
          onTabChange={handleTabChange}
          counts={queueCounts}
          value={filters}
          onChange={handleFiltersChange}
          onReset={handleResetFilters}
        />
      </div>

      <section
        className={`overflow-hidden rounded-xl border border-slate-200 bg-white shadow-[0_1px_2px_rgba(17,24,39,0.04)] ${
          fillHeight ? 'flex min-h-0 flex-1 flex-col' : ''
        }`}
      >
        {headerAction ? (
          <div className="shrink-0 flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-3.5">
            <h2 className="text-sm font-semibold text-slate-900">Purchase orders</h2>
            <div className="shrink-0">{headerAction}</div>
          </div>
        ) : null}

        {actionError ? (
          <div
            role="alert"
            className="shrink-0 flex items-center justify-between gap-3 border-b border-rose-200 bg-rose-50 px-5 py-2.5 text-xs text-rose-900"
          >
            <span>{actionError}</span>
            <button
              type="button"
              onClick={() => setActionError(null)}
              className="font-medium text-rose-800 underline hover:text-rose-950"
            >
              Dismiss
            </button>
          </div>
        ) : null}

        {filteredPos.length === 0 ? (
          <div className={fillHeight ? 'flex-1 px-5 py-10 text-center' : 'px-5 py-10 text-center'}>
            <p className="text-sm font-medium text-slate-800">No matching purchase orders</p>
            <p className="mt-1 text-xs text-slate-500">
              {hasActiveFilters
                ? 'Try adjusting or resetting your purchase order filters.'
                : 'No purchase orders matched.'}
            </p>
            {hasActiveFilters ? (
              <button
                type="button"
                onClick={handleResetFilters}
                className="mt-3 rounded-md border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
              >
                Reset filters
              </button>
            ) : null}
          </div>
        ) : (
          <div
            className={
              fillHeight ? 'volt-scroll min-h-0 flex-1 overflow-auto' : 'overflow-x-auto'
            }
          >
            <table className="w-full border-collapse text-left text-[13px]">
              <thead className="sticky top-0 z-10 bg-slate-100 shadow-[inset_0_-1px_0_0_#e2e8f0]">
                <tr className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                  <th scope="col" className="px-4 py-3">
                    PO #
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Vendor
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Status
                  </th>
                  <th scope="col" className="px-4 py-3 text-right">
                    PO total
                  </th>
                  <th scope="col" className="px-4 py-3 text-right">
                    Remaining
                  </th>
                  <th scope="col" className="px-4 py-3 text-right">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {paginatedPos.map(({ po, op }) => {
                  const isUpdating = updatingPoId === po.id;
                  const needsClosureHighlight =
                    (op.isSettledOpen || op.isExpired) && !op.isOverbilled;

                  return (
                    <tr
                      key={po.id}
                      onClick={(e) => {
                        if ((e.target as HTMLElement).closest('button,a,input,select')) return;
                        if (window.getSelection()?.toString()) return;
                        setDetailPo(po);
                      }}
                      className={`cursor-pointer transition-colors ${
                        op.isClosed
                          ? 'bg-slate-50/70 text-slate-500 hover:bg-slate-100/70'
                          : 'hover:bg-blue-50/40'
                      }`}
                    >
                      <td className="px-4 py-3.5">
                        <div
                          className={`font-mono font-semibold tabular-nums ${
                            op.isClosed ? 'text-slate-500' : 'text-slate-900'
                          }`}
                        >
                          {po.id}
                        </div>
                        <div className="text-xs text-slate-400">
                          {String(po.line_balances.length)}{' '}
                          {po.line_balances.length === 1 ? 'item' : 'items'}
                        </div>
                      </td>

                      <td
                        className={`px-4 py-3.5 ${
                          op.isClosed ? 'text-slate-500' : 'text-slate-700'
                        }`}
                      >
                        {po.vendor_name}
                      </td>

                      <td className="px-4 py-3.5">
                        <PoStatusBadges status={op} />
                      </td>

                      <td
                        className={`px-4 py-3.5 text-right font-mono font-medium tabular-nums ${
                          op.isClosed ? 'text-slate-500' : 'text-slate-900'
                        }`}
                      >
                        <MoneyText cents={po.total_cents} currency={po.currency} />
                      </td>

                      <td className="px-4 py-3.5 text-right font-mono tabular-nums">
                        <div className="flex flex-col items-end gap-1">
                          <MoneyText
                            cents={po.remaining_balance_cents}
                            currency={po.currency}
                            className={
                              op.isOverbilled
                                ? 'font-semibold text-rose-700'
                                : op.isClosed
                                  ? 'font-medium text-slate-500'
                                  : 'font-medium text-slate-900'
                            }
                          />

                          {!op.isClosed && po.billed_cents > 0 ? (
                            <div className="flex items-center gap-1.5">
                              <div className="h-1.5 w-14 overflow-hidden rounded-full bg-slate-200">
                                <div
                                  className={`h-full rounded-full ${op.barClassName}`}
                                  style={{
                                    width: `${String(Math.min(100, op.percentBilled))}%`,
                                  }}
                                />
                              </div>
                              <span className="font-mono text-[11px] tabular-nums text-slate-500">
                                {String(op.percentBilled)}% billed
                              </span>
                            </div>
                          ) : null}
                        </div>
                      </td>

                      <td className="px-4 py-3.5 text-right">
                        <button
                          type="button"
                          disabled={updatingPoId !== null}
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleToggleStatus(po);
                          }}
                          className={
                            needsClosureHighlight
                              ? 'rounded-md border border-blue-600 bg-blue-600 px-2.5 py-1 text-xs font-medium text-white shadow-xs hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600'
                              : 'rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600'
                          }
                        >
                          {isUpdating
                            ? 'Updating…'
                            : po.status === 'open'
                              ? 'Close PO'
                              : 'Reopen PO'}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        <TablePaginationFooter
          page={safePage}
          pageSize={pageSize}
          totalItems={filteredPos.length}
          itemLabel="purchase orders"
          onPageChange={setPage}
          onPageSizeChange={handlePageSizeChange}
          disabled={updatingPoId !== null}
        />
      </section>

      <PurchaseOrderDetailModal
        po={activeModalPo}
        onClose={() => setDetailPo(null)}
        onUpdated={(updated) => {
          setDetailPo(updated);
          onUpdated?.(updated);
        }}
      />
    </div>
  );
}
