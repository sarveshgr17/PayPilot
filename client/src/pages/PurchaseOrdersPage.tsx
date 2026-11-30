import { useState } from 'react';
import type { PurchaseOrderWithBalance } from '@paypilot/shared';
import { fetchPurchaseOrders } from '../lib/api';
import { formatCents } from '../lib/format';
import { useAsyncResource } from '../lib/useAsyncResource';
import { PageHeader } from '../components/common/PageHeader';
import { ErrorBanner, LoadingPanel } from '../components/common/StatusState';
import { AddPurchaseOrderModal } from '../components/reference/AddPurchaseOrderModal';
import { PurchaseOrdersTableCard } from '../components/reference/PurchaseOrdersTableCard';

interface PurchaseOrdersPageProps {
  resetNonce: number;
}

export function PurchaseOrdersPage({ resetNonce }: PurchaseOrdersPageProps) {
  const { data, error, reload } = useAsyncResource(
    fetchPurchaseOrders,
    'Could not load purchase orders',
    resetNonce,
  );
  const [addOpen, setAddOpen] = useState(false);
  const [createdPo, setCreatedPo] = useState<PurchaseOrderWithBalance | null>(null);

  const addButton = (
    <button
      type="button"
      onClick={() => setAddOpen(true)}
      className="rounded-md bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 focus-visible:ring-offset-2"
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
            setCreatedPo(po);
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
    <div className="space-y-6">
      <PageHeader
        title="Purchase orders"
        description="Open and closed purchase orders and remaining balances"
        actions={addButton}
      />

      {createdPo ? (
        <div
          role="status"
          className="flex items-center justify-between gap-3 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs text-emerald-900"
        >
          <span>
            Purchase order <strong>{createdPo.id}</strong> saved for {createdPo.vendor_name} (
            {formatCents(createdPo.total_cents, createdPo.currency)}).
          </span>
          <button
            type="button"
            onClick={() => setCreatedPo(null)}
            className="font-medium text-emerald-800 underline hover:text-emerald-950"
          >
            Dismiss
          </button>
        </div>
      ) : null}

      <PurchaseOrdersTableCard pos={data.items} />

      <AddPurchaseOrderModal
        open={addOpen}
        onClose={() => setAddOpen(false)}
        onCreated={(po) => {
          setCreatedPo(po);
          reload();
        }}
      />
    </div>
  );
}
