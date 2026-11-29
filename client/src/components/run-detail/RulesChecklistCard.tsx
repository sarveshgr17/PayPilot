import { useState } from 'react';
import type { RuleResult } from '@paypilot/shared';
import { RuleStatusBadge } from '../common/DecisionBadge';

interface RulesChecklistCardProps {
  rules: ReadonlyArray<RuleResult> | null;
}

function isRuleSkipped(rule: RuleResult): boolean {
  return rule.evidence?.skipped === true;
}

function getSortBucket(rule: RuleResult): number {
  if (rule.status === 'fail') return 0;
  if (rule.status === 'warn' && !isRuleSkipped(rule)) return 1;
  if (rule.status === 'pass') return 2;
  return 3;
}

export function RulesChecklistCard({ rules }: RulesChecklistCardProps) {
  const [expandedRuleId, setExpandedRuleId] = useState<string | null>(null);

  if (rules === null) {
    return (
      <section className="rounded-lg border border-slate-200 bg-white p-5">
        <h2 className="text-sm font-semibold text-slate-900">Deterministic Validation Rules</h2>
        <p className="mt-2 text-xs text-slate-500">
          Rule evaluation outputs will appear once Stage 6 completes.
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
    <section className="rounded-lg border border-slate-200 bg-white">
      <div className="flex flex-col gap-2 border-b border-slate-200 px-5 py-3.5 sm:flex-row sm:items-center sm:justify-between">
        <h2 className="text-sm font-semibold text-slate-900">
          Deterministic Validation Rules ({String(rules.length)})
        </h2>
        <div className="flex flex-wrap gap-2 text-[11px]">
          <span className="rounded bg-rose-50 px-2 py-0.5 font-medium text-rose-800">
            {String(failCount)} Failed
          </span>
          <span className="rounded bg-amber-50 px-2 py-0.5 font-medium text-amber-900">
            {String(activeWarnCount)} Warnings
          </span>
          <span className="rounded bg-emerald-50 px-2 py-0.5 font-medium text-emerald-800">
            {String(passCount)} Passed
          </span>
          {skippedCount > 0 ? (
            <span className="rounded bg-slate-100 px-2 py-0.5 font-medium text-slate-600">
              {String(skippedCount)} Skipped
            </span>
          ) : null}
        </div>
      </div>

      <ul className="divide-y divide-slate-200">
        {sortedRules.map((rule) => {
          const skipped = isRuleSkipped(rule);
          const expanded = expandedRuleId === rule.id;
          return (
            <li key={rule.id} className="px-5 py-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <RuleStatusBadge status={rule.status} skipped={skipped} />
                    <span className="text-xs font-semibold text-slate-900">{rule.name}</span>
                    <span className="font-mono text-[11px] text-slate-400">{rule.id}</span>
                  </div>
                  <p className="mt-1 text-xs text-slate-600">{rule.detail}</p>
                </div>

                {rule.evidence ? (
                  <button
                    type="button"
                    onClick={() =>
                      setExpandedRuleId((prev) => (prev === rule.id ? null : rule.id))
                    }
                    className="shrink-0 rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-50"
                  >
                    {expanded ? 'Hide evidence' : 'Evidence'}
                  </button>
                ) : null}
              </div>

              {expanded && rule.evidence ? (
                <pre className="mt-2.5 overflow-x-auto rounded border border-slate-200 bg-slate-50 p-3 font-mono text-[11px] text-slate-700">
                  {JSON.stringify(rule.evidence, null, 2)}
                </pre>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
