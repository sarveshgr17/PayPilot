import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { PurchaseOrderWithBalance } from '@volt/shared';
import { fetchPurchaseOrders } from '../lib/api';
import { formatCents, type PoQueueTab } from '../lib/format';
import { useAsyncResource } from '../lib/useAsyncResource';
import { PageHeader } from '../components/common/PageHeader';
import { ErrorBanner, LoadingPanel } from '../components/common/StatusState';
import { AddPurchaseOrderModal } from '../components/reference/AddPurchaseOrderModal';
import { PurchaseOrdersTableCard } from '../components/reference/PurchaseOrdersTableCard';

interface PurchaseOrdersPageProps {
  resetNonce: number;
}

function parseQueueTabFromParams(params: URLSearchParams): PoQueueTab {
  const rawView = params.get('view');
  if (rawView === 'open' || rawView === 'needs_action' || rawView === 'closed') {
    return rawView;
  }
  return 'all';
}

export function PurchaseOrdersPage({ resetNonce }: PurchaseOrdersPageProps) {
  const [searchParams, setSearchParams] = useSearchParams();
  const activeView = parseQueueTabFromParams(searchParams);
  const { data, error, reload } = useAsyncResource(
    fetchPurchaseOrders,
    'Could not load purchase orders',
    resetNonce,
    { cacheKey: 'purchase-orders' },
  );
  const [addOpen, setAddOpen] = useState(false);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);

  const handleViewChange = (nextTab: PoQueueTab) => {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (nextTab === 'all') {
          next.delete('view');
        } else {
          next.set('view', nextTab);
        }
        return next;
      },
      { replace: true },
    );
  };

  const addButton = (
    <button
      type="button"
      onClick={() => setAddOpen(true)}
      className="rounded-md bg-blue-600 px-4 py-2 text-[13px] font-medium text-white shadow-xs hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
    >
      Add purchase order
    </button>
  );

  if (error) {
    return (
      <div className="space-y-6">
        <PageHeader title="Purchase orders" actions={addButton} />
        <ErrorBanner
          title="Could not load purchase orders"
          code={error.code}
          message={error.message}
          onRetry={reload}
        />
        <AddPurchaseOrderModal
          open={addOpen}
          onClose={() => setAddOpen(false)}
          onCreated={(po) => {
            setStatusBanner(
              `Purchase order ${po.id} saved for ${po.vendor_name} (${formatCents(po.total_cents, po.currency)}).`,
            );
            reload();
          }}
        />
      </div>
    );
  }

  if (data === null) {
    return (
      <div className="space-y-6">
        <PageHeader title="Purchase orders" />
        <LoadingPanel message="Loading purchase orders…" />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4 lg:h-full lg:min-h-0">
      <div className="shrink-0 space-y-4">
        <PageHeader
          title="Purchase orders"
          description="Open and closed purchase orders and remaining balances"
          actions={addButton}
        />

        {statusBanner ? (
          <div
            role="status"
            className="flex items-center justify-between gap-3 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs text-emerald-900"
          >
            <span>{statusBanner}</span>
            <button
              type="button"
              onClick={() => setStatusBanner(null)}
              className="font-medium text-emerald-800 underline hover:text-emerald-950"
            >
              Dismiss
            </button>
          </div>
        ) : null}
      </div>

      <PurchaseOrdersTableCard
        fillHeight
        pos={data.items}
        tab={activeView}
        onTabChange={handleViewChange}
        onUpdated={(po: PurchaseOrderWithBalance) => {
          setStatusBanner(`Purchase order ${po.id} marked ${po.status}.`);
          reload();
        }}
      />

      <AddPurchaseOrderModal
        open={addOpen}
        onClose={() => setAddOpen(false)}
        onCreated={(po) => {
          setStatusBanner(
            `Purchase order ${po.id} saved for ${po.vendor_name} (${formatCents(po.total_cents, po.currency)}).`,
          );
          reload();
        }}
      />
    </div>
  );
}
