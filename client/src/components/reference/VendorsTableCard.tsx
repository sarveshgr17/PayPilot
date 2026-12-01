import type { ReactNode } from 'react';
import type { Vendor } from '@paypilot/shared';
import { ReferenceStatusBadge } from '../common/DecisionBadge';
import { EmptyState } from '../common/StatusState';

interface VendorsTableCardProps {
  vendors: ReadonlyArray<Vendor>;
  headerAction?: ReactNode;
}

/**
 * Displays the registered supplier directory table.
 */
export function VendorsTableCard({ vendors, headerAction }: VendorsTableCardProps) {
  if (vendors.length === 0) {
    return (
      <EmptyState
        title="No vendors registered"
        description="Registered vendors appear here once added or seeded."
        action={headerAction}
      />
    );
  }

  return (
    <section className="rounded-lg border border-slate-200 bg-white">
      <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-5 py-3.5">
        <h2 className="text-sm font-semibold text-slate-900">
          Registered vendors ({String(vendors.length)})
        </h2>
        {headerAction ? <div>{headerAction}</div> : null}
      </div>

      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50/70 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
              <th scope="col" className="px-4 py-2.5">Vendor ID</th>
              <th scope="col" className="px-4 py-2.5">Legal name</th>
              <th scope="col" className="px-4 py-2.5">Aliases</th>
              <th scope="col" className="px-4 py-2.5">Tax ID</th>
              <th scope="col" className="px-4 py-2.5">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200">
            {vendors.map((vendor) => (
              <tr key={vendor.id} className="hover:bg-slate-50/80">
                <td className="px-4 py-2.5 font-mono font-semibold text-slate-900">
                  {vendor.id}
                </td>
                <td className="px-4 py-2.5 text-slate-800">{vendor.name}</td>
                <td className="px-4 py-2.5 text-slate-500">
                  {vendor.aliases.length > 0 ? vendor.aliases.join(', ') : '—'}
                </td>
                <td className="px-4 py-2.5 font-mono text-slate-700">
                  {vendor.tax_id ?? <span className="italic text-slate-400">None</span>}
                </td>
                <td className="px-4 py-2.5">
                  <ReferenceStatusBadge status={vendor.status} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
