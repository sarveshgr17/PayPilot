import { useState } from 'react';
import type { PurchaseOrderWithBalance, Vendor } from '@volt/shared';
import { fetchPurchaseOrders, fetchVendors } from '../lib/api';
import { formatCents } from '../lib/format';
import { useAsyncResource } from '../lib/useAsyncResource';
import { PageHeader } from '../components/common/PageHeader';
import { ErrorBanner, LoadingPanel } from '../components/common/StatusState';
import { AddPurchaseOrderModal } from '../components/reference/AddPurchaseOrderModal';
import { AddVendorModal } from '../components/reference/AddVendorModal';
import { PurchaseOrdersTableCard } from '../components/reference/PurchaseOrdersTableCard';
import { VendorsTableCard } from '../components/reference/VendorsTableCard';

interface ReferenceDataPageProps {
  resetNonce: number;
}

async function loadReferenceData(signal: AbortSignal) {
  const [vendorsRes, posRes] = await Promise.all([
    fetchVendors(signal),
    fetchPurchaseOrders(signal),
  ]);
  return { vendors: vendorsRes.items, pos: posRes.items };
}

export function ReferenceDataPage({ resetNonce }: ReferenceDataPageProps) {
  const { data, error, reload } = useAsyncResource(
    loadReferenceData,
    'Could not load vendors and purchase orders',
    resetNonce,
    { cacheKey: ['vendors', 'purchase-orders'] },
  );
  const [addVendorOpen, setAddVendorOpen] = useState(false);
  const [addPoOpen, setAddPoOpen] = useState(false);
  const [bannerMsg, setBannerMsg] = useState<string | null>(null);

  if (error) {
    return (
      <div className="space-y-6">
        <PageHeader title="Vendors & purchase orders" />
        <ErrorBanner
          title="Could not load vendors and purchase orders"
          code={error.code}
          message={error.message}
          onRetry={reload}
        />
      </div>
    );
  }

  if (data === null) {
    return (
      <div className="space-y-6">
        <PageHeader title="Vendors & purchase orders" />
        <LoadingPanel message="Loading vendors and purchase orders…" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Vendors & purchase orders"
        description="Approved suppliers and remaining purchase order balances"
      />

      {bannerMsg ? (
        <div
          role="status"
          className="flex items-center justify-between gap-3 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs text-emerald-900"
        >
          <span>{bannerMsg}</span>
          <button
            type="button"
            onClick={() => setBannerMsg(null)}
            className="font-medium text-emerald-800 underline hover:text-emerald-950"
          >
            Dismiss
          </button>
        </div>
      ) : null}

      <PurchaseOrdersTableCard
        pos={data.pos}
        onUpdated={(po: PurchaseOrderWithBalance) => {
          setBannerMsg(`Purchase order ${po.id} marked ${po.status}.`);
          reload();
        }}
        headerAction={
          <button
            type="button"
            onClick={() => setAddPoOpen(true)}
            className="rounded-md bg-blue-600 px-3.5 py-2 text-[13px] font-medium text-white shadow-xs hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
          >
            Add purchase order
          </button>
        }
      />

      <VendorsTableCard
        vendors={data.vendors}
        onUpdated={(vendor: Vendor) => {
          setBannerMsg(`Vendor ${vendor.name} (${vendor.id}) updated (${vendor.status}).`);
          reload();
        }}
        onDeleted={(vendor: Vendor) => {
          setBannerMsg(`Vendor ${vendor.name} (${vendor.id}) removed from directory.`);
          reload();
        }}
        onBatchAction={(message: string) => {
          setBannerMsg(message);
          reload();
        }}
        headerAction={
          <button
            type="button"
            onClick={() => setAddVendorOpen(true)}
            className="rounded-md bg-blue-600 px-3.5 py-2 text-[13px] font-medium text-white shadow-xs hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
          >
            Add vendor
          </button>
        }
      />

      <AddVendorModal
        open={addVendorOpen}
        onClose={() => setAddVendorOpen(false)}
        onCreated={(vendor: Vendor) => {
          setBannerMsg(
            `Vendor ${vendor.name} (${vendor.id}) registered as ${vendor.status}.`,
          );
          reload();
        }}
      />

      <AddPurchaseOrderModal
        open={addPoOpen}
        onClose={() => setAddPoOpen(false)}
        onVendorCreated={() => {
          reload();
        }}
        onCreated={(po: PurchaseOrderWithBalance) => {
          setBannerMsg(
            `Purchase order ${po.id} saved for ${po.vendor_name} (${formatCents(po.total_cents, po.currency)}).`,
          );
          reload();
        }}
      />
    </div>
  );
}
