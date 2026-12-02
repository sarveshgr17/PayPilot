import { useState } from 'react';
import type { ScenarioManifestEntry } from '@volt/shared';
import { formatCents } from '../../lib/format';
import { DecisionBadge } from '../common/DecisionBadge';

interface SamplePickerListProps {
  samples: ReadonlyArray<ScenarioManifestEntry>;
  submittingSampleId: string | null;
  onRunSample: (scenarioId: string) => Promise<void>;
}

const LAYOUT_LABELS: Readonly<Record<ScenarioManifestEntry['layout'], string>> = {
  itemised_tax_separated: 'Itemised · tax listed separately',
  bundled_embedded_tax: 'Bundled · tax included',
  modern_two_column_footer_po: 'Two-column · PO in footer',
  scanned_image_only: 'Scanned PDF',
};

export function SamplePickerList({
  samples,
  submittingSampleId,
  onRunSample,
}: SamplePickerListProps) {
  const [expandedId, setExpandedId] = useState<string | null>(null);

  return (
    <details className="group rounded-xl border border-slate-200 bg-white shadow-[0_1px_2px_rgba(17,24,39,0.04)]">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-4 rounded-xl px-5 py-4 text-left transition-colors hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 [&::-webkit-details-marker]:hidden">
        <div>
          <h2 className="text-sm font-semibold text-slate-900">
            Try a sample invoice
          </h2>
          <p className="mt-0.5 text-[13px] text-slate-500">
            Test VOLT with bundled example scenarios ({String(samples.length)} available)
          </p>
        </div>
        <svg
          className="h-4 w-4 shrink-0 text-slate-400 transition-transform group-open:rotate-180"
          viewBox="0 0 20 20"
          fill="currentColor"
          aria-hidden="true"
        >
          <path
            fillRule="evenodd"
            d="M5.23 7.21a.75.75 0 011.06.02L10 11.168l3.71-3.938a.75.75 0 111.08 1.04l-4.25 4.5a.75.75 0 01-1.08 0l-4.25-4.5a.75.75 0 01.02-1.06z"
            clipRule="evenodd"
          />
        </svg>
      </summary>

      <ul className="divide-y divide-slate-200 border-t border-slate-200">
        {samples.map((sample) => {
          const isBusy = submittingSampleId === sample.scenario_id;
          const isExpanded = expandedId === sample.scenario_id;

          return (
            <li key={sample.scenario_id} className="px-5 py-3.5 hover:bg-slate-50/70">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium text-slate-900">
                      {sample.title}
                    </span>
                    <span className="font-mono text-xs text-slate-400">
                      #{sample.scenario_id}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-slate-500">
                    <span>{sample.vendor_name_printed}</span>
                    <span>·</span>
                    <span className="font-mono">{sample.po_printed ?? 'No PO printed'}</span>
                    <span>·</span>
                    <span className="font-mono font-medium tabular-nums text-slate-700">
                      {formatCents(sample.total_cents)}
                    </span>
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
                    className="rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                  >
                    {isExpanded ? 'Hide notes' : 'Details'}
                  </button>
                  <button
                    type="button"
                    disabled={submittingSampleId !== null}
                    onClick={() => void onRunSample(sample.scenario_id)}
                    className="rounded-md border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:opacity-50"
                  >
                    {isBusy ? 'Starting…' : 'Process sample'}
                  </button>
                </div>
              </div>

              {isExpanded ? (
                <div className="mt-3 space-y-2 rounded-lg border border-slate-200 bg-slate-100/80 px-3.5 py-3 text-[13px] text-slate-600">
                  <p>{sample.description}</p>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                    <span>Expected outcome:</span>
                    <DecisionBadge decision={sample.expected_decision} />
                    <span>·</span>
                    <span>{LAYOUT_LABELS[sample.layout]}</span>
                    <span>·</span>
                    <span className="font-mono">{sample.file_name}</span>
                  </div>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    </details>
  );
}
