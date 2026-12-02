import { useState } from 'react';
import { isRuleSkipped, type RuleResult } from '@volt/shared';
import { RuleStatusBadge } from '../common/DecisionBadge';

interface RulesChecklistCardProps {
  rules: ReadonlyArray<RuleResult> | null;
}

function getSortBucket(rule: RuleResult): number {
  if (rule.status === 'fail') return 0;
  if (rule.status === 'warn' && !isRuleSkipped(rule)) return 1;
  if (rule.status === 'pass') return 2;
  return 3;
}

function formatEvidenceLabel(key: string): string {
  const clean = key.replace(/_/g, ' ').trim();
  return clean.charAt(0).toUpperCase() + clean.slice(1);
}

function formatEvidenceValue(value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  if (Array.isArray(value)) {
    if (value.length === 0) return 'None';
    if (value.every((v) => typeof v === 'string' || typeof v === 'number')) {
      return value.map((v) => String(v)).join(', ');
    }
    return `${String(value.length)} items`;
  }
  return 'Recorded';
}

export function RulesChecklistCard({ rules }: RulesChecklistCardProps) {
  const [expandedRuleId, setExpandedRuleId] = useState<string | null>(null);
  const [rawJsonRuleId, setRawJsonRuleId] = useState<string | null>(null);

  if (rules === null) {
    return (
      <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-[0_1px_2px_rgba(17,24,39,0.04)]">
        <h2 className="text-sm font-semibold text-slate-900">Validation checks</h2>
        <p className="mt-2 text-[13px] text-slate-500">
          Check results will appear once the invoice is reviewed.
        </p>
      </section>
    );
  }

  const failCount = rules.filter((r) => r.status === 'fail').length;
  const activeWarnCount = rules.filter(
    (r) => r.status === 'warn' && !isRuleSkipped(r),
  ).length;
  const passCount = rules.filter((r) => r.status === 'pass').length;
  const skippedCount = rules.filter((r) => isRuleSkipped(r)).length;

  const sortedRules = [...rules].sort((a, b) => getSortBucket(a) - getSortBucket(b));

  return (
    <section className="rounded-xl border border-slate-200 bg-white shadow-[0_1px_2px_rgba(17,24,39,0.04)]">
      <div className="flex flex-col gap-2 border-b border-slate-200 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
        <h2 className="text-sm font-semibold text-slate-900">
          Validation checks ({String(rules.length)})
        </h2>
        <div className="flex flex-wrap gap-2 text-xs">
          <span className="rounded-full border border-rose-200 bg-rose-50 px-2.5 py-0.5 font-medium text-rose-800">
            {String(failCount)} Failed
          </span>
          <span className="rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 font-medium text-amber-900">
            {String(activeWarnCount)} Warnings
          </span>
          <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 font-medium text-emerald-800">
            {String(passCount)} Passed
          </span>
          {skippedCount > 0 ? (
            <span className="rounded-full border border-slate-200 bg-slate-100 px-2.5 py-0.5 font-medium text-slate-600">
              {String(skippedCount)} Skipped
            </span>
          ) : null}
        </div>
      </div>

      <ul className="divide-y divide-slate-200">
        {sortedRules.map((rule) => {
          const skipped = isRuleSkipped(rule);
          const expanded = expandedRuleId === rule.id;
          const showRaw = rawJsonRuleId === rule.id;
          const evidenceEntries = rule.evidence ? Object.entries(rule.evidence) : [];
          return (
            <li key={rule.id} className="px-5 py-3.5">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <RuleStatusBadge status={rule.status} skipped={skipped} />
                    <span className="text-[13px] font-semibold text-slate-900">{rule.name}</span>
                  </div>
                  <p className="mt-1 text-[13px] text-slate-600">{rule.detail}</p>
                </div>

                {rule.evidence && evidenceEntries.length > 0 ? (
                  <button
                    type="button"
                    onClick={() =>
                      setExpandedRuleId((prev) => (prev === rule.id ? null : rule.id))
                    }
                    className="shrink-0 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                  >
                    {expanded ? 'Hide details' : 'Details'}
                  </button>
                ) : null}
              </div>

              {expanded && rule.evidence ? (
                <div className="mt-3 rounded-lg border border-slate-200 bg-slate-100/80 p-3.5">
                  <dl className="grid gap-x-6 gap-y-2 text-[13px] sm:grid-cols-2">
                    {evidenceEntries.map(([key, value]) => (
                      <div key={key} className="flex items-baseline justify-between gap-3 border-b border-slate-200/70 pb-1 last:border-b-0 sm:block sm:border-b-0 sm:pb-0">
                        <dt className="text-xs text-slate-500">{formatEvidenceLabel(key)}</dt>
                        <dd className="break-words font-mono text-xs text-slate-800">
                          {formatEvidenceValue(value)}
                        </dd>
                      </div>
                    ))}
                  </dl>

                  <div className="mt-2.5 border-t border-slate-200/80 pt-2">
                    <button
                      type="button"
                      onClick={() =>
                        setRawJsonRuleId((prev) => (prev === rule.id ? null : rule.id))
                      }
                      className="rounded text-xs font-medium text-blue-700 hover:text-blue-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                    >
                      {showRaw ? 'Hide technical payload' : 'View technical payload'}
                    </button>

                    {showRaw ? (
                      <pre className="mt-2 overflow-x-auto rounded-md border border-slate-200 bg-slate-900 p-3 font-mono text-xs text-slate-100">
                        {JSON.stringify(rule.evidence, null, 2)}
                      </pre>
                    ) : null}
                  </div>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
