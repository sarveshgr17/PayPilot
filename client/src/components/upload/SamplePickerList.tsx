import { useState } from 'react';
import type { ScenarioManifestEntry } from '@paypilot/shared';
import { formatCents } from '../../lib/format';
import { DecisionBadge } from '../common/DecisionBadge';

interface SamplePickerListProps {
  samples: ReadonlyArray<ScenarioManifestEntry>;
  submittingSampleId: string | null;
  onRunSample: (scenarioId: string) => Promise<void>;
}

const LAYOUT_LABELS: Readonly<Record<ScenarioManifestEntry['layout'], string>> = {
  itemised_tax_separated: 'Itemised · Tax separated',
  bundled_embedded_tax: 'Bundled · Embedded tax',
  modern_two_column_footer_po: 'Two-column · Footer PO',
  scanned_image_only: 'Scanned image-only PDF',
};

export function SamplePickerList({
  samples,
  submittingSampleId,
  onRunSample,
}: SamplePickerListProps) {
  const [expandedId, setExpandedId] = useState<string | null>(null);

  return (
    <section className="rounded-lg border border-slate-200 bg-white">
      <div className="border-b border-slate-200 px-5 py-4">
        <h2 className="text-sm font-semibold text-slate-900">
          Bundled Test Invoice Scenarios
        </h2>
        <p className="mt-1 text-xs text-slate-500">
          Launch any committed test-pack PDF from <span className="font-mono">/api/samples</span>{' '}
          to trace real pipeline extraction, deterministic rules, and SSE events.
        </p>
      </div>

      <ul className="divide-y divide-slate-200">
        {samples.map((sample) => {
          const isBusy = submittingSampleId === sample.scenario_id;
          const isExpanded = expandedId === sample.scenario_id;

          return (
            <li key={sample.scenario_id} className="px-5 py-3.5 hover:bg-slate-50/70">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-slate-700">
                      #{sample.scenario_id}
                    </span>
                    <span className="text-sm font-medium text-slate-900">
                      {sample.title}
                    </span>
                    <DecisionBadge decision={sample.expected_decision} />
                  </div>

                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
                    <span>{sample.vendor_name_printed}</span>
                    <span>·</span>
                    <span className="font-mono">{sample.po_printed ?? 'No PO printed'}</span>
                    <span>·</span>
                    <span className="font-medium tabular-nums text-slate-700">
                      {formatCents(sample.total_cents)}
                    </span>
                    <span>·</span>
                    <span>{LAYOUT_LABELS[sample.layout]}</span>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      setExpandedId((prev) =>
                        prev === sample.scenario_id ? null : sample.scenario_id,
                      )
                    }
                    className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
                  >
                    {isExpanded ? 'Hide notes' : 'Details'}
                  </button>
                  <button
                    type="button"
                    disabled={submittingSampleId !== null}
                    onClick={() => void onRunSample(sample.scenario_id)}
                    className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-100 disabled:opacity-50"
                  >
                    {isBusy ? 'Starting…' : 'Process Sample'}
                  </button>
                </div>
              </div>

              {isExpanded ? (
                <div className="mt-2.5 rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600">
                  <p>{sample.description}</p>
                  <p className="mt-1 font-mono text-[11px] text-slate-500">
                    File: {sample.file_name} · Printed Invoice #:{' '}
                    {sample.invoice_number_printed ?? 'missing'} · Date:{' '}
                    {sample.invoice_date_printed}
                  </p>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
