import { useEffect, useState } from 'react';
import type { PurchaseOrderWithBalance, Vendor } from '@paypilot/shared';
import {
  ApiClientError,
  fetchPurchaseOrders,
  fetchVendors,
} from '../lib/api';
import { formatDateShort, formatUnitPriceE4 } from '../lib/format';
import { MoneyText } from '../components/common/MoneyText';
import { ErrorBanner, LoadingPanel } from '../components/common/StatusState';

interface ReferenceDataPageProps {
  resetNonce: number;
}

export function ReferenceDataPage({ resetNonce }: ReferenceDataPageProps) {
  const [vendors, setVendors] = useState<Vendor[] | null>(null);
  const [pos, setPos] = useState<PurchaseOrderWithBalance[] | null>(null);
  const [expandedPoId, setExpandedPoId] = useState<string | null>(null);
  const [error, setError] = useState<{ code?: string; message: string } | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();

    Promise.all([
      fetchVendors(controller.signal),
      fetchPurchaseOrders(controller.signal),
    ])
      .then(([vendorRes, poRes]) => {
        if (!active) return;
        setVendors(vendorRes.items);
        setPos(poRes.items);
        setError(null);
      })
      .catch((err: unknown) => {
        if (!active || (err instanceof Error && err.name === 'AbortError')) return;
        if (err instanceof ApiClientError) {
          setError({ code: err.code, message: err.message });
        } else {
          setError({
            message: err instanceof Error ? err.message : 'Unable to load reference data',
          });
        }
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [resetNonce, reloadNonce]);

  if (error) {
    return (
      <div className="space-y-6">
        <h1 className="text-xl font-semibold tracking-tight text-slate-900">
          Vendors &amp; Purchase Orders
        </h1>
        <ErrorBanner
          title="Unable to load reference data"
          code={error.code}
          message={error.message}
          onRetry={() => {
            setError(null);
            setReloadNonce((n) => n + 1);
          }}
        />
      </div>
    );
  }

  if (vendors === null || pos === null) {
    return (
      <div className="space-y-6">
        <h1 className="text-xl font-semibold tracking-tight text-slate-900">
          Vendors &amp; Purchase Orders
        </h1>
        <LoadingPanel message="Loading seeded vendors and purchase orders…" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-slate-900">
          Vendors &amp; Purchase Orders
        </h1>
        <p className="mt-1 text-xs text-slate-500">
          Authoritative registered supplier directory and purchase order balances computed from
          qualifying runs.
        </p>
      </div>

      {/* Purchase Orders Table */}
      <section className="rounded-lg border border-slate-200 bg-white">
        <div className="border-b border-slate-200 px-5 py-3.5">
          <h2 className="text-sm font-semibold text-slate-900">
            Purchase Orders ({String(pos.length)})
          </h2>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                <th scope="col" className="px-4 py-2.5">PO ID</th>
                <th scope="col" className="px-4 py-2.5">Vendor</th>
                <th scope="col" className="px-4 py-2.5">Status</th>
                <th scope="col" className="px-4 py-2.5">Validity Window</th>
                <th scope="col" className="px-4 py-2.5 text-right">PO Total</th>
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
                    <td className="px-4 py-3 text-slate-700">
                      <div>{po.vendor_name}</div>
                      <div className="font-mono text-[11px] text-slate-400">
                        {po.vendor_id}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`inline-flex rounded border px-2 py-0.5 text-[11px] font-medium capitalize ${
                          po.status === 'open'
                            ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                            : 'border-slate-300 bg-slate-100 text-slate-700'
                        }`}
                      >
                        {po.status}
                      </span>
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
                          : `${String(po.line_balances.length)} line(s)`}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {expandedPoId ? (() => {
          const po = pos.find((p) => p.id === expandedPoId);
          if (!po) return null;
          return (
            <div className="border-t border-slate-200 bg-slate-50 px-5 py-4">
              <h3 className="mb-2 text-xs font-semibold text-slate-800">
                Line-Level Balances for {po.id}
              </h3>
              <div className="overflow-x-auto rounded border border-slate-200 bg-white">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-[11px] text-slate-500">
                      <th scope="col" className="px-3 py-2">#</th>
                      <th scope="col" className="px-3 py-2">Description</th>
                      <th scope="col" className="px-3 py-2 text-right">Unit Price</th>
                      <th scope="col" className="px-3 py-2 text-right">Ordered Qty</th>
                      <th scope="col" className="px-3 py-2 text-right">Billed Qty</th>
                      <th scope="col" className="px-3 py-2 text-right">Remaining Qty</th>
                      <th scope="col" className="px-3 py-2 text-right">Line Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {po.line_balances.map((line) => (
                      <tr key={line.line_number}>
                        <td className="px-3 py-2 font-mono text-slate-500">
                          {String(line.line_number)}
                        </td>
                        <td className="px-3 py-2 text-slate-800">{line.description}</td>
                        <td className="px-3 py-2 text-right font-mono text-slate-700">
                          {formatUnitPriceE4(line.unit_price_e4)}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums text-slate-700">
                          {String(line.quantity)}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums text-slate-700">
                          {String(line.billed_quantity)}
                        </td>
                        <td
                          className={`px-3 py-2 text-right tabular-nums font-medium ${
                            line.remaining_quantity < 0 ? 'text-rose-700' : 'text-slate-900'
                          }`}
                        >
                          {String(line.remaining_quantity)}
                        </td>
                        <td className="px-3 py-2 text-right font-medium text-slate-900">
                          <MoneyText cents={line.amount_cents} currency={po.currency} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          );
        })() : null}
      </section>

      {/* Vendors Table */}
      <section className="rounded-lg border border-slate-200 bg-white">
        <div className="border-b border-slate-200 px-5 py-3.5">
          <h2 className="text-sm font-semibold text-slate-900">
            Registered Vendors ({String(vendors.length)})
          </h2>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                <th scope="col" className="px-4 py-2.5">Vendor ID</th>
                <th scope="col" className="px-4 py-2.5">Legal Name</th>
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
                    {vendor.tax_id ?? <span className="italic text-slate-400">None stored</span>}
                  </td>
                  <td className="px-4 py-2.5">
                    <span
                      className={`inline-flex rounded border px-2 py-0.5 text-[11px] font-semibold capitalize ${
                        vendor.status === 'approved'
                          ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                          : 'border-rose-200 bg-rose-50 text-rose-800'
                      }`}
                    >
                      {vendor.status}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
