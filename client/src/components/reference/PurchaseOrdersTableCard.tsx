import { useState, type ReactNode } from 'react';
import type { PurchaseOrderWithBalance } from '@paypilot/shared';
import { formatDateShort, formatQuantity, formatUnitPriceE4 } from '../../lib/format';
import { ReferenceStatusBadge } from '../common/DecisionBadge';
import { MoneyText } from '../common/MoneyText';
import { EmptyState } from '../common/StatusState';

interface PurchaseOrdersTableCardProps {
  pos: ReadonlyArray<PurchaseOrderWithBalance>;
  headerAction?: ReactNode;
}

/**
 * Displays purchase orders with live remaining balances and expandable line items.
 */
export function PurchaseOrdersTableCard({ pos, headerAction }: PurchaseOrdersTableCardProps) {
  const [expandedPoId, setExpandedPoId] = useState<string | null>(null);

  if (pos.length === 0) {
    return (
      <EmptyState
        title="No purchase orders"
        description="Purchase orders appear here once added or seeded."
        action={headerAction}
      />
    );
  }

  const expandedPo = expandedPoId ? (pos.find((p) => p.id === expandedPoId) ?? null) : null;

  return (
    <section className="rounded-lg border border-slate-200 bg-white">
      <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-5 py-3.5">
        <h2 className="text-sm font-semibold text-slate-900">
          Purchase orders ({String(pos.length)})
        </h2>
        {headerAction ? <div>{headerAction}</div> : null}
      </div>

      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50/70 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
              <th scope="col" className="px-4 py-2.5">PO #</th>
              <th scope="col" className="px-4 py-2.5">Vendor</th>
              <th scope="col" className="px-4 py-2.5">Status</th>
              <th scope="col" className="px-4 py-2.5">Valid dates</th>
              <th scope="col" className="px-4 py-2.5 text-right">PO total</th>
              <th scope="col" className="px-4 py-2.5 text-right">Billed</th>
              <th scope="col" className="px-4 py-2.5 text-right">Remaining</th>
              <th scope="col" className="px-4 py-2.5 text-right">Lines</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200">
            {pos.map((po) => {
              const isExpanded = expandedPoId === po.id;
              return (
                <tr key={po.id} className="hover:bg-slate-50/80">
                  <td className="px-4 py-3 font-mono font-semibold text-slate-900">
                    {po.id}
                  </td>
                  <td className="px-4 py-3 text-slate-700">{po.vendor_name}</td>
                  <td className="px-4 py-3">
                    <ReferenceStatusBadge status={po.status} />
                  </td>
                  <td className="px-4 py-3 font-mono text-[11px] text-slate-600">
                    {formatDateShort(po.valid_from)} → {formatDateShort(po.valid_until)}
                  </td>
                  <td className="px-4 py-3 text-right font-medium text-slate-900">
                    <MoneyText cents={po.total_cents} currency={po.currency} />
                  </td>
                  <td className="px-4 py-3 text-right text-slate-700">
                    <MoneyText cents={po.billed_cents} currency={po.currency} />
                  </td>
                  <td className="px-4 py-3 text-right font-medium">
                    <MoneyText
                      cents={po.remaining_balance_cents}
                      currency={po.currency}
                      signedEmphasis
                    />
                  </td>
                  <td className="px-4 py-3 text-right">
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedPoId((prev) => (prev === po.id ? null : po.id))
                      }
                      className="rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
                    >
                      {isExpanded
                        ? 'Hide'
                        : `${String(po.line_balances.length)} ${po.line_balances.length === 1 ? 'line' : 'lines'}`}
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {expandedPo ? (
        <div className="border-t border-slate-200 bg-slate-50 px-5 py-4">
          <h3 className="mb-2 text-xs font-semibold text-slate-800">
            Line items for {expandedPo.id}
          </h3>
          <div className="overflow-x-auto rounded border border-slate-200 bg-white">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-[11px] text-slate-500">
                  <th scope="col" className="px-3 py-2">#</th>
                  <th scope="col" className="px-3 py-2">Description</th>
                  <th scope="col" className="px-3 py-2 text-right">Unit price</th>
                  <th scope="col" className="px-3 py-2 text-right">Ordered qty</th>
                  <th scope="col" className="px-3 py-2 text-right">Billed qty</th>
                  <th scope="col" className="px-3 py-2 text-right">Remaining qty</th>
                  <th scope="col" className="px-3 py-2 text-right">Line amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {expandedPo.line_balances.map((line) => (
                  <tr key={line.line_number}>
                    <td className="px-3 py-2 font-mono text-slate-500">
                      {String(line.line_number)}
                    </td>
                    <td className="px-3 py-2 text-slate-800">{line.description}</td>
                    <td className="px-3 py-2 text-right font-mono text-slate-700">
                      {formatUnitPriceE4(line.unit_price_e4)}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums text-slate-700">
                      {formatQuantity(line.quantity)}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums text-slate-700">
                      {formatQuantity(line.billed_quantity)}
                    </td>
                    <td
                      className={`px-3 py-2 text-right tabular-nums font-medium ${
                        line.remaining_quantity < 0 ? 'text-rose-700' : 'text-slate-900'
                      }`}
                    >
                      {formatQuantity(line.remaining_quantity)}
                    </td>
                    <td className="px-3 py-2 text-right font-medium text-slate-900">
                      <MoneyText cents={line.amount_cents} currency={expandedPo.currency} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}
    </section>
  );
}
