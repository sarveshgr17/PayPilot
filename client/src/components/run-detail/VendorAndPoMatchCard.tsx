import type {
  BilledLine,
  PoMatchResult,
  PurchaseOrderWithBalance,
  RuleResult,
  VendorMatchResult,
} from '@volt/shared';
import {
  formatConfidence,
  formatDateShort,
  formatPoMatchOutcome,
  formatUnitPriceE4,
  formatVendorMatchOutcome,
} from '../../lib/format';
import { ReferenceStatusBadge } from '../common/DecisionBadge';
import { MoneyText } from '../common/MoneyText';

interface VendorAndPoMatchCardProps {
  vendorMatch: VendorMatchResult | null;
  poMatch: PoMatchResult | null;
  rules: ReadonlyArray<RuleResult> | null;
  billedLines: ReadonlyArray<BilledLine> | null;
  livePoBalance: PurchaseOrderWithBalance | null;
}

interface CumulativeEvidence {
  po_total_cents?: number;
  po_cap_cents?: number;
  prior_billed_cents?: number;
  current_invoice_cents?: number;
  projected_billed_cents?: number;
  remaining_balance_cents?: number;
  prior_ledger?: Array<{
    run_id: string;
    invoice_number_norm: string | null;
    amount_cents: number;
    decision: string;
  }>;
}

interface LineMatchEvidence {
  description?: string;
  matched_po_line?: number | null;
  method?: string;
  score?: number;
  unit_price_e4?: number | null;
  po_unit_price_e4?: number;
  unit_price_cap_e4?: number;
  quantity?: number | null;
  quantity_note?: string | null;
  error?: string | null;
}

interface QuantityCheckEvidence {
  po_line_number: number;
  po_quantity: number;
  prior_billed_quantity: number;
  remaining_quantity: number;
  invoice_aggregated_quantity: number;
}

export function VendorAndPoMatchCard({
  vendorMatch,
  poMatch,
  rules,
  billedLines,
  livePoBalance,
}: VendorAndPoMatchCardProps) {
  const cumRule = rules?.find((r) => r.id === 'cumulative_billing');
  const cumEv = (cumRule?.evidence ?? null) as CumulativeEvidence | null;
  const lineVsPoRule = rules?.find((r) => r.id === 'line_items_vs_po');
  const lineMatches = Array.isArray(lineVsPoRule?.evidence?.line_matches)
    ? (lineVsPoRule.evidence.line_matches as LineMatchEvidence[])
    : [];
  const quantityChecks = Array.isArray(lineVsPoRule?.evidence?.quantity_checks)
    ? (lineVsPoRule.evidence.quantity_checks as QuantityCheckEvidence[])
    : [];

  return (
    <section className="space-y-6">
      {/* Vendor Match Section */}
      <div className="rounded-lg border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-900">Vendor check</h2>
          {vendorMatch ? (
            <span className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-xs font-medium text-slate-700">
              {formatVendorMatchOutcome(vendorMatch.outcome)}
            </span>
          ) : null}
        </div>

        {!vendorMatch ? (
          <p className="mt-2 text-xs text-slate-500">
            Checking the vendor…
          </p>
        ) : (
          <div className="mt-3 space-y-3 text-xs">
            {vendorMatch.matched_vendor ? (
              <div className="grid gap-3 rounded-md border border-slate-200 bg-slate-50 p-3 sm:grid-cols-3">
                <div>
                  <span className="text-slate-500">Matched vendor</span>
                  <p className="mt-0.5 font-semibold text-slate-900">
                    {vendorMatch.matched_vendor.name}
                  </p>
                </div>
                <div>
                  <span className="text-slate-500">Status</span>
                  <div className="mt-0.5 flex items-center gap-2">
                    <ReferenceStatusBadge status={vendorMatch.matched_vendor.status} />
                    <span className="font-mono text-xs text-slate-400">
                      {vendorMatch.matched_vendor.id}
                    </span>
                  </div>
                </div>
                <div>
                  <span className="text-slate-500">Tax ID on file</span>
                  <p className="mt-0.5 font-mono text-slate-800">
                    {vendorMatch.matched_vendor.tax_id ?? 'None'}
                    {vendorMatch.score !== null
                      ? ` · ${formatConfidence(vendorMatch.score)} name match`
                      : ''}
                  </p>
                </div>
              </div>
            ) : null}

            {vendorMatch.notes.length > 0 ? (
              <ul className="space-y-1 text-slate-700">
                {vendorMatch.notes.map((note, idx) => (
                  <li key={`${note}-${String(idx)}`}>{note}</li>
                ))}
              </ul>
            ) : null}

            {vendorMatch.candidates.length > 0 ? (
              <div>
                <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">
                  Closest registered vendors
                </p>
                <div className="overflow-x-auto rounded-lg border border-slate-200">
                  <table className="w-full border-collapse text-left text-[13px]">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-100 text-xs font-semibold uppercase tracking-wider text-slate-500">
                        <th className="px-3.5 py-2.5">Vendor</th>
                        <th className="px-3.5 py-2.5">Matched via</th>
                        <th className="px-3.5 py-2.5">Status</th>
                        <th className="px-3.5 py-2.5 text-right">Similarity</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {vendorMatch.candidates.map((cand) => (
                        <tr key={cand.vendor_id}>
                          <td className="px-3 py-1.5 text-slate-900">{cand.vendor_name}</td>
                          <td className="px-3 py-1.5 capitalize text-slate-600">
                            {cand.matched_via}
                          </td>
                          <td className="px-3 py-1.5">
                            <ReferenceStatusBadge status={cand.status} />
                          </td>
                          <td className="px-3 py-1.5 text-right font-mono font-medium text-slate-900">
                            {formatConfidence(cand.score)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : null}
          </div>
        )}
      </div>

      {/* PO Match & Ledger Section */}
      <div className="rounded-lg border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-900">
            PO match and balance
          </h2>
          {poMatch ? (
            <span className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-xs font-medium text-slate-700">
              {formatPoMatchOutcome(poMatch.outcome)}
            </span>
          ) : null}
        </div>

        {!poMatch ? (
          <p className="mt-2 text-xs text-slate-500">Matching the purchase order…</p>
        ) : poMatch.po === null ? (
          <div className="mt-3 rounded-md border border-dashed border-slate-300 bg-slate-50 px-4 py-3 text-xs text-slate-700">
            <p className="font-medium text-slate-900">No matching PO found</p>
            <p className="mt-1">
              {poMatch.notes[0] ?? 'Printed PO reference could not be resolved.'}
            </p>
            {poMatch.references.length > 0 ? (
              <p className="mt-1 font-mono text-xs text-slate-500">
                PO references on invoice: {poMatch.references.join(', ')}
              </p>
            ) : null}
          </div>
        ) : (
          <div className="mt-4 space-y-4 text-xs">
            {/* PO Metadata */}
            <div className="grid gap-3 rounded-md border border-slate-200 bg-slate-50 p-3 sm:grid-cols-4">
              <div>
                <span className="text-slate-500">PO number</span>
                <p className="mt-0.5 font-mono font-semibold text-slate-900">{poMatch.po.id}</p>
              </div>
              <div>
                <span className="text-slate-500">PO status</span>
                <p className="mt-0.5 font-medium capitalize text-slate-900">
                  {poMatch.po.status}
                </p>
              </div>
              <div>
                <span className="text-slate-500">Valid dates</span>
                <p className="mt-0.5 font-mono text-slate-800">
                  {formatDateShort(poMatch.po.valid_from)} →{' '}
                  {formatDateShort(poMatch.po.valid_until)}
                </p>
              </div>
              <div>
                <span className="text-slate-500">PO total</span>
                <p className="mt-0.5 font-semibold text-slate-900">
                  <MoneyText cents={poMatch.po.total_cents} currency={poMatch.po.currency} />
                </p>
              </div>
            </div>

            {poMatch.notes.length > 0 ? (
              <ul className="space-y-1 text-amber-800">
                {poMatch.notes.map((n, i) => (
                  <li key={`${n}-${String(i)}`}>{n}</li>
                ))}
              </ul>
            ) : null}

            {/* Snapshot Cumulative Ledger vs Current Live PO Balance */}
            {cumEv && typeof cumEv.po_total_cents === 'number' ? (
              <div className="space-y-3">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-600">
                  PO balance
                </h3>
                <div className="grid gap-3 sm:grid-cols-4">
                  <div className="rounded border border-slate-200 p-3">
                    <span className="text-xs text-slate-500">PO total</span>
                    <p className="mt-1 text-sm font-semibold text-slate-900">
                      <MoneyText cents={cumEv.po_total_cents} currency={poMatch.po.currency} />
                    </p>
                    <p className="mt-0.5 text-xs text-slate-500">
                      Max allowed: <MoneyText cents={cumEv.po_cap_cents} currency={poMatch.po.currency} />
                    </p>
                  </div>

                  <div className="rounded border border-slate-200 p-3">
                    <span className="text-xs text-slate-500">Previously billed</span>
                    <p className="mt-1 text-sm font-semibold text-slate-900">
                      <MoneyText cents={cumEv.prior_billed_cents} currency={poMatch.po.currency} />
                    </p>
                    <p className="mt-0.5 text-xs text-slate-500">
                      {String(cumEv.prior_ledger?.length ?? 0)} prior qualifying invoices
                    </p>
                  </div>

                  <div className="rounded border border-slate-200 p-3">
                    <span className="text-xs text-slate-500">This invoice</span>
                    <p className="mt-1 text-sm font-semibold text-slate-900">
                      <MoneyText
                        cents={cumEv.current_invoice_cents}
                        currency={poMatch.po.currency}
                      />
                    </p>
                    <p className="mt-0.5 text-xs text-slate-500">
                      Projected:{' '}
                      <MoneyText
                        cents={cumEv.projected_billed_cents}
                        currency={poMatch.po.currency}
                      />
                    </p>
                  </div>

                  <div className="rounded border border-slate-200 p-3">
                    <span className="text-xs text-slate-500">Remaining after this invoice</span>
                    <p className="mt-1 text-sm font-semibold">
                      <MoneyText
                        cents={cumEv.remaining_balance_cents}
                        currency={poMatch.po.currency}
                        signedEmphasis
                      />
                    </p>
                    {livePoBalance ? (
                      <p className="mt-0.5 text-xs text-slate-500">
                        Current PO balance:{' '}
                        <MoneyText
                          cents={livePoBalance.remaining_balance_cents}
                          currency={livePoBalance.currency}
                          signedEmphasis
                        />
                      </p>
                    ) : null}
                  </div>
                </div>

                {cumEv.prior_ledger && cumEv.prior_ledger.length > 0 ? (
                  <div className="rounded border border-slate-200 bg-slate-50 px-3 py-2">
                    <span className="text-xs font-medium text-slate-600">
                      Prior invoices counted:{' '}
                    </span>
                    <span className="font-mono text-xs text-slate-800">
                      {cumEv.prior_ledger
                        .map(
                          (entry) =>
                            `${entry.invoice_number_norm ?? entry.run_id} (${entry.decision})`,
                        )
                        .join(' · ')}
                    </span>
                  </div>
                ) : null}
              </div>
            ) : null}

            {/* Ordered vs Invoiced PO Line Matching Table */}
            <div>
              <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-600">
                PO line items
              </h3>
              <div className="overflow-x-auto rounded-lg border border-slate-200">
                <table className="w-full border-collapse text-left text-[13px]">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-100 text-xs font-semibold uppercase tracking-wider text-slate-500">
                      <th scope="col" className="px-3.5 py-2.5">#</th>
                      <th scope="col" className="px-3.5 py-2.5">Description</th>
                      <th scope="col" className="px-3.5 py-2.5 text-right">PO unit price</th>
                      <th scope="col" className="px-3.5 py-2.5 text-right">Ordered qty</th>
                      <th scope="col" className="px-3.5 py-2.5 text-right">Previously billed qty</th>
                      <th scope="col" className="px-3.5 py-2.5 text-right">This invoice qty</th>
                      <th scope="col" className="px-3.5 py-2.5 text-right">This invoice</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {poMatch.po.line_items.map((poLine) => {
                      const qCheck = quantityChecks.find(
                        (q) => q.po_line_number === poLine.line_number,
                      );
                      const billedForLine = (billedLines ?? []).filter(
                        (b) => b.po_line_number === poLine.line_number,
                      );
                      const billedAmountCents = billedForLine.reduce(
                        (sum, b) => sum + b.amount_cents,
                        0,
                      );
                      const qtyDisplay =
                        qCheck !== undefined
                          ? String(qCheck.invoice_aggregated_quantity)
                          : billedForLine.length > 0
                            ? billedForLine.map((b) => (b.quantity === null ? 'null' : String(b.quantity))).join(' + ')
                            : '0';
                      const exceededQty =
                        qCheck !== undefined &&
                        qCheck.invoice_aggregated_quantity > qCheck.remaining_quantity;

                      return (
                        <tr key={poLine.line_number}>
                          <td className="px-3 py-2 font-mono text-slate-500">
                            {String(poLine.line_number)}
                          </td>
                          <td className="px-3 py-2 text-slate-900">{poLine.description}</td>
                          <td className="px-3 py-2 text-right font-mono text-slate-700">
                            {formatUnitPriceE4(poLine.unit_price_e4)}
                          </td>
                          <td className="px-3 py-2 text-right tabular-nums text-slate-700">
                            {String(poLine.quantity)}
                          </td>
                          <td className="px-3 py-2 text-right tabular-nums text-slate-700">
                            {qCheck ? String(qCheck.prior_billed_quantity) : '0'}
                          </td>
                          <td
                            className={`px-3 py-2 text-right tabular-nums font-medium ${
                              exceededQty ? 'text-rose-700' : 'text-slate-900'
                            }`}
                          >
                            {qtyDisplay}
                          </td>
                          <td className="px-3 py-2 text-right font-medium text-slate-900">
                            {billedForLine.length > 0 ? (
                              <MoneyText
                                cents={billedAmountCents}
                                currency={poMatch.po?.currency}
                              />
                            ) : (
                              '—'
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {lineMatches.length > 0 ? (
                <div className="mt-2.5 space-y-1.5 text-xs text-slate-600">
                  {lineMatches.map((lm, idx) => {
                    const priceExceedsCap =
                      typeof lm.unit_price_e4 === 'number' &&
                      typeof lm.unit_price_cap_e4 === 'number' &&
                      lm.unit_price_e4 > lm.unit_price_cap_e4;
                    return (
                      <div
                        key={`${lm.description ?? 'line'}-${String(idx)}`}
                        className="rounded border border-slate-100 bg-slate-50 px-2.5 py-2"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-medium text-slate-800">{lm.description}</span>
                          <span className="text-slate-600">
                            {lm.matched_po_line
                              ? `Matched to PO line #${String(lm.matched_po_line)}`
                              : `Unmatched: ${lm.error ?? 'Not found on PO'}`}
                          </span>
                        </div>
                        {lm.matched_po_line || lm.quantity_note ? (
                          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
                            {typeof lm.po_unit_price_e4 === 'number' &&
                            typeof lm.unit_price_cap_e4 === 'number' ? (
                              <span
                                className={
                                  priceExceedsCap ? 'font-semibold text-rose-700' : ''
                                }
                              >
                                Invoice unit: {formatUnitPriceE4(lm.unit_price_e4)} · PO unit:{' '}
                                {formatUnitPriceE4(lm.po_unit_price_e4)} · Allowed max:{' '}
                                {formatUnitPriceE4(lm.unit_price_cap_e4)}
                              </span>
                            ) : null}
                            {lm.quantity_note ? (
                              <span className="rounded bg-amber-50 px-1.5 py-0.5 text-amber-800">
                                {lm.quantity_note}
                              </span>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              ) : null}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
