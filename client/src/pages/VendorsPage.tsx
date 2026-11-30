import { useState } from 'react';
import type { Vendor } from '@paypilot/shared';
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
  );
  const [addOpen, setAddOpen] = useState(false);
  const [createdVendor, setCreatedVendor] = useState<Vendor | null>(null);

  const addButton = (
    <button
      type="button"
      onClick={() => setAddOpen(true)}
      className="rounded-md bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 focus-visible:ring-offset-2"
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
            setCreatedVendor(vendor);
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
    <div className="space-y-6">
      <PageHeader
        title="Vendors"
        description="Approved and blocked supplier directory"
        actions={addButton}
      />

      {createdVendor ? (
        <div
          role="status"
          className="flex items-center justify-between gap-3 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs text-emerald-900"
        >
          <span>
            Vendor <strong>{createdVendor.name}</strong> ({createdVendor.id}) registered as{' '}
            {createdVendor.status}.
          </span>
          <button
            type="button"
            onClick={() => setCreatedVendor(null)}
            className="font-medium text-emerald-800 underline hover:text-emerald-950"
          >
            Dismiss
          </button>
        </div>
      ) : null}

      <VendorsTableCard vendors={data.items} />

      <AddVendorModal
        open={addOpen}
        onClose={() => setAddOpen(false)}
        onCreated={(vendor) => {
          setCreatedVendor(vendor);
          reload();
        }}
      />
    </div>
  );
}
