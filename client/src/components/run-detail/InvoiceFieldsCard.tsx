import type {
  ExtractedInvoice,
  NormalisedInvoice,
  RuleResult,
} from '@paypilot/shared';
import {
  formatCents,
  formatConfidence,
  formatDollarsNumber,
  formatUnitPriceE4,
} from '../../lib/format';
import { MoneyText } from '../common/MoneyText';

interface InvoiceFieldsCardProps {
  extracted: ExtractedInvoice | null;
  normalised: NormalisedInvoice | null;
  rules: ReadonlyArray<RuleResult> | null;
  lowConfidenceThreshold: number;
}

interface ExtraChargeEvidenceItem {
  description: string;
  keyword: string;
  amount_cents: number;
}

function readExtraChargesFromRules(
  rules: ReadonlyArray<RuleResult> | null,
): ExtraChargeEvidenceItem[] {
  const lineRule = rules?.find((r) => r.id === 'line_items_vs_po');
  const raw = lineRule?.evidence?.extra_charges;
  if (!Array.isArray(raw)) return [];

  const result: ExtraChargeEvidenceItem[] = [];
  for (const item of raw) {
    if (
      typeof item === 'object' &&
      item !== null &&
      typeof (item as Record<string, unknown>).description === 'string' &&
      typeof (item as Record<string, unknown>).keyword === 'string' &&
      typeof (item as Record<string, unknown>).amount_cents === 'number'
    ) {
      result.push(item as ExtraChargeEvidenceItem);
    }
  }
  return result;
}

function FieldConfidenceTag({
  found,
  confidence,
  threshold,
}: {
  found: boolean;
  confidence: number;
  threshold: number;
}) {
  if (!found) {
    return (
      <span className="rounded bg-rose-50 px-1.5 py-0.5 text-[10px] font-medium text-rose-700">
        Not printed
      </span>
    );
  }
  if (confidence < threshold) {
    return (
      <span className="rounded bg-amber-50 px-1.5 py-0.5 font-mono text-[10px] font-medium text-amber-800">
        {formatConfidence(confidence)} (low conf.)
      </span>
    );
  }
  return (
    <span className="font-mono text-[10px] text-slate-400">
      {formatConfidence(confidence)}
    </span>
  );
}

export function InvoiceFieldsCard({
  extracted,
  normalised,
  rules,
  lowConfidenceThreshold,
}: InvoiceFieldsCardProps) {
  if (!extracted) {
    return (
      <section className="rounded-lg border border-slate-200 bg-white p-5">
        <h2 className="text-sm font-semibold text-slate-900">
          Invoice details
        </h2>
        <p className="mt-2 text-xs text-slate-500">
          Reading the invoice…
        </p>
      </section>
    );
  }

  const extraCharges = readExtraChargesFromRules(rules);
  const currency = normalised?.currency_iso ?? 'USD';

  const rows: Array<{
    label: string;
    rawDisplay: string;
    found: boolean;
    confidence: number;
    validatedDisplay: string;
    validatedNote?: string;
    invalid?: boolean;
  }> = [
    {
      label: 'Vendor name',
      rawDisplay: extracted.vendor_name.value ?? '—',
      found: extracted.vendor_name.found,
      confidence: extracted.vendor_name.confidence,
      validatedDisplay: normalised?.vendor_name_norm ?? '—',
    },
    {
      label: 'Vendor address',
      rawDisplay: extracted.vendor_address.value ?? '—',
      found: extracted.vendor_address.found,
      confidence: extracted.vendor_address.confidence,
      validatedDisplay: normalised?.vendor_address.value ?? 'Not provided',
    },
    {
      label: 'Vendor tax ID',
      rawDisplay: extracted.vendor_tax_id.value ?? '—',
      found: extracted.vendor_tax_id.found,
      confidence: extracted.vendor_tax_id.confidence,
      validatedDisplay: normalised?.vendor_tax_id_norm ?? '—',
    },
    {
      label: 'Invoice number',
      rawDisplay: extracted.invoice_number.value ?? '—',
      found: extracted.invoice_number.found,
      confidence: extracted.invoice_number.confidence,
      validatedDisplay: normalised?.invoice_number_norm ?? '—',
      validatedNote: normalised?.notes.includes('invoice_number matched PO reference')
        ? 'Ignored because it matched the PO number'
        : undefined,
      invalid:
        normalised !== null && normalised.invoice_number_norm === null,
    },
    {
      label: 'Invoice date',
      rawDisplay: extracted.invoice_date.value ?? '—',
      found: extracted.invoice_date.found,
      confidence: extracted.invoice_date.confidence,
      validatedDisplay: normalised?.invoice_date_iso ?? '—',
      validatedNote: normalised?.invoice_date_ambiguous ? 'Ambiguous date format' : undefined,
      invalid: normalised?.invoice_date_ambiguous === true,
    },
    {
      label: 'Due date',
      rawDisplay: extracted.due_date.value ?? '—',
      found: extracted.due_date.found,
      confidence: extracted.due_date.confidence,
      validatedDisplay: normalised?.due_date_iso ?? '—',
      validatedNote: normalised?.due_date_ambiguous ? 'Ambiguous date format' : undefined,
    },
    {
      label: 'Currency',
      rawDisplay: extracted.currency.value ?? '—',
      found: extracted.currency.found,
      confidence: extracted.currency.confidence,
      validatedDisplay: normalised?.currency_iso ?? '—',
      invalid:
        normalised !== null &&
        (normalised.currency_iso === null || normalised.currency_iso !== 'USD'),
    },
    {
      label: 'Subtotal',
      rawDisplay: formatDollarsNumber(extracted.subtotal.value, currency),
      found: extracted.subtotal.found,
      confidence: extracted.subtotal.confidence,
      validatedDisplay: formatCents(normalised?.subtotal_cents, currency),
    },
    {
      label: 'Tax',
      rawDisplay: `${formatDollarsNumber(extracted.tax_amount.value, currency)}${
        extracted.tax_rate.found && extracted.tax_rate.value !== null
          ? ` (${String(extracted.tax_rate.value)}%)`
          : ''
      }`,
      found: extracted.tax_amount.found,
      confidence: extracted.tax_amount.confidence,
      validatedDisplay: formatCents(normalised?.tax_cents, currency),
    },
    {
      label: 'Invoice total',
      rawDisplay: formatDollarsNumber(extracted.total.value, currency),
      found: extracted.total.found,
      confidence: extracted.total.confidence,
      validatedDisplay: formatCents(normalised?.total_cents, currency),
    },
  ];

  const negativeLines = extracted.line_items.filter((li) => li.amount < 0);

  return (
    <section className="rounded-lg border border-slate-200 bg-white">
      <div className="border-b border-slate-200 px-5 py-3.5">
        <h2 className="text-sm font-semibold text-slate-900">
          Invoice details
        </h2>
        <p className="mt-0.5 text-xs text-slate-500">
          Compares what Gemini read from the PDF with the cleaned values checked by deterministic
          rules
        </p>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50/70 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
              <th className="px-4 py-2.5">Field</th>
              <th className="px-4 py-2.5">As printed</th>
              <th className="px-4 py-2.5">Cleaned value</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200">
            {rows.map((row) => (
              <tr key={row.label} className="hover:bg-slate-50/60">
                <td className="px-4 py-2.5 font-medium text-slate-700">{row.label}</td>
                <td className="px-4 py-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-slate-900">{row.rawDisplay}</span>
                    <FieldConfidenceTag
                      found={row.found}
                      confidence={row.confidence}
                      threshold={lowConfidenceThreshold}
                    />
                  </div>
                </td>
                <td className="px-4 py-2.5">
                  <div
                    className={`font-mono ${
                      row.invalid ? 'font-semibold text-rose-700' : 'text-slate-900'
                    }`}
                  >
                    {row.validatedDisplay}
                  </div>
                  {row.validatedNote ? (
                    <div className="mt-0.5 text-[11px] text-amber-800">
                      {row.validatedNote}
                    </div>
                  ) : null}
                </td>
              </tr>
            ))}

            {/* Printed PO references */}
            <tr className="hover:bg-slate-50/60">
              <td className="px-4 py-2.5 font-medium text-slate-700">PO references</td>
              <td className="px-4 py-2.5 font-mono text-slate-900">
                {extracted.po_references.length > 0 ? extracted.po_references.join(', ') : '—'}
              </td>
              <td className="px-4 py-2.5 font-mono text-slate-900">
                {normalised && normalised.po_references_norm.length > 0
                  ? normalised.po_references_norm.join(', ')
                  : '—'}
              </td>
            </tr>

            {/* Rule-identified extra charges & discount disclosure */}
            <tr className="hover:bg-slate-50/60">
              <td className="px-4 py-2.5 font-medium text-slate-700">
                Extra charges &amp; discounts
              </td>
              <td className="px-4 py-2.5 text-slate-500">
                {negativeLines.length > 0
                  ? `${String(negativeLines.length)} discount line(s)`
                  : 'None listed'}
              </td>
              <td className="px-4 py-2.5">
                {extraCharges.length > 0 ? (
                  <ul className="space-y-0.5">
                    {extraCharges.map((ec, idx) => (
                      <li key={`${ec.description}-${String(idx)}`} className="text-slate-800">
                        {ec.description} (<span className="font-mono">{ec.keyword}</span>):{' '}
                        <MoneyText cents={ec.amount_cents} currency={currency} />
                      </li>
                    ))}
                  </ul>
                ) : (
                  <span className="text-slate-500">None found</span>
                )}
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      {/* Consistency Findings */}
      {normalised && normalised.consistency_findings.length > 0 ? (
        <div className="border-t border-slate-200 bg-amber-50/40 px-5 py-3">
          <h3 className="text-xs font-semibold text-slate-800">
            Consistency checks
          </h3>
          <ul className="mt-1.5 space-y-1 text-xs">
            {normalised.consistency_findings.map((finding, idx) => (
              <li
                key={`${finding.type}-${String(idx)}`}
                className={finding.verified ? 'text-rose-800 font-medium' : 'text-amber-900'}
              >
                [{finding.verified ? 'Confirmed mismatch' : 'Possible mismatch'}]{' '}
                {finding.detail}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {/* Extracted & Normalised Line Items Table */}
      <div className="border-t border-slate-200 px-5 py-4">
        <h3 className="mb-2.5 text-xs font-semibold uppercase tracking-wide text-slate-600">
          Line items ({String(extracted.line_items.length)})
        </h3>

        {extracted.line_items.length === 0 ? (
          <p className="rounded border border-dashed border-slate-200 px-3 py-3 text-xs text-slate-500">
            No line items found on this invoice.
          </p>
        ) : (
          <div className="overflow-x-auto rounded border border-slate-200">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-500">
                  <th className="px-3 py-2">Description</th>
                  <th className="px-3 py-2 text-right">Qty</th>
                  <th className="px-3 py-2 text-right">Unit price (as printed)</th>
                  <th className="px-3 py-2 text-right">Unit price (cleaned)</th>
                  <th className="px-3 py-2 text-right">Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {extracted.line_items.map((line, index) => {
                  const normLine = normalised?.line_items[index];
                  return (
                    <tr key={`${line.description}-${String(index)}`}>
                      <td className="px-3 py-2 text-slate-900">
                        <div>{line.description}</div>
                        {normLine ? (
                          <div className="font-mono text-[10px] text-slate-400">
                            cleaned: {normLine.description_norm}
                          </div>
                        ) : null}
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums text-slate-700">
                        {line.quantity !== null ? String(line.quantity) : '—'}
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums text-slate-700">
                        {formatDollarsNumber(line.unit_price, currency)}
                      </td>
                      <td className="px-3 py-2 text-right font-mono text-slate-700">
                        {normLine ? formatUnitPriceE4(normLine.unit_price_e4) : '—'}
                      </td>
                      <td className="px-3 py-2 text-right font-medium text-slate-900">
                        {normLine ? (
                          <MoneyText cents={normLine.amount_cents} currency={currency} />
                        ) : (
                          formatDollarsNumber(line.amount, currency)
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
