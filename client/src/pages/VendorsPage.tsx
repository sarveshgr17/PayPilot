import { useState } from 'react';
import { fetchVendors } from '../lib/api';
import { useAsyncResource } from '../lib/useAsyncResource';
import { PageHeader } from '../components/common/PageHeader';
import { ErrorBanner, LoadingPanel } from '../components/common/StatusState';
import { AddVendorModal } from '../components/reference/AddVendorModal';
import { VendorsTableCard } from '../components/reference/VendorsTableCard';

interface VendorsPageProps {
  resetNonce: number;
}

export function VendorsPage({ resetNonce }: VendorsPageProps) {
  const { data, error, reload } = useAsyncResource(
    fetchVendors,
    'Could not load vendors',
    resetNonce,
    { cacheKey: 'vendors' },
  );
  const [addOpen, setAddOpen] = useState(false);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);

  const addButton = (
    <button
      type="button"
      onClick={() => setAddOpen(true)}
      className="rounded-md bg-blue-600 px-4 py-2 text-[13px] font-medium text-white shadow-xs hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
    >
      Add vendor
    </button>
  );

  if (error) {
    return (
      <div className="space-y-6">
        <PageHeader title="Vendors" actions={addButton} />
        <ErrorBanner
          title="Could not load vendors"
          code={error.code}
          message={error.message}
          onRetry={reload}
        />
        <AddVendorModal
          open={addOpen}
          onClose={() => setAddOpen(false)}
          onCreated={(vendor) => {
            setStatusBanner(
              `Vendor ${vendor.name} (${vendor.id}) registered as ${vendor.status}.`,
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
        <PageHeader title="Vendors" />
        <LoadingPanel message="Loading vendors…" />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4 lg:h-full lg:min-h-0">
      <div className="shrink-0 space-y-4">
        <PageHeader
          title="Vendors"
          description="Approved and blocked supplier directory"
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

      <VendorsTableCard
        fillHeight
        vendors={data.items}
        onUpdated={(vendor) => {
          setStatusBanner(`Vendor ${vendor.name} (${vendor.id}) updated (${vendor.status}).`);
          reload();
        }}
        onDeleted={(vendor) => {
          setStatusBanner(`Vendor ${vendor.name} (${vendor.id}) removed from directory.`);
          reload();
        }}
        onBatchAction={(message) => {
          setStatusBanner(message);
          reload();
        }}
      />

      <AddVendorModal
        open={addOpen}
        onClose={() => setAddOpen(false)}
        onCreated={(vendor) => {
          setStatusBanner(
            `Vendor ${vendor.name} (${vendor.id}) registered as ${vendor.status}.`,
          );
          reload();
        }}
      />
    </div>
  );
}
