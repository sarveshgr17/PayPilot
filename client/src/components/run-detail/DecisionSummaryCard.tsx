import type {
  PoMatchResult,
  RuleResult,
  RunRecord,
  StageLogRecord,
  VendorMatchResult,
} from '@volt/shared';
import {
  formatSeverityLabel,
  getRecommendedNextStep,
  getSecondaryRequestInfoSignals,
  sortDecisionReasonsBySeverity,
} from '../../lib/format';
import { DecisionBadge } from '../common/DecisionBadge';
import { RiskMeter } from '../common/RiskMeter';

interface DecisionSummaryCardProps {
  run: RunRecord;
  stageLogs: ReadonlyArray<StageLogRecord>;
  rules: ReadonlyArray<RuleResult> | null;
  vendorMatch: VendorMatchResult | null;
  poMatch: PoMatchResult | null;
  onOpenChecks: () => void;
}

const SEVERITY_STYLES: Readonly<Record<string, { badge: string; dot: string }>> = {
  critical: {
    badge: 'border-rose-200 bg-rose-50 text-rose-800',
    dot: 'bg-rose-600',
  },
  high: {
    badge: 'border-rose-200 bg-rose-50 text-rose-800',
    dot: 'bg-rose-500',
  },
  medium: {
    badge: 'border-amber-200 bg-amber-50 text-amber-800',
    dot: 'bg-amber-500',
  },
  low: {
    badge: 'border-slate-200 bg-slate-50 text-slate-600',
    dot: 'bg-slate-400',
  },
};

const MAX_VISIBLE_REASONS = 3;

export function DecisionSummaryCard({
  run,
  rules,
  vendorMatch,
  poMatch,
  onOpenChecks,
}: DecisionSummaryCardProps) {
  if (run.status === 'failed') {
    const nextStep = getRecommendedNextStep({
      status: run.status,
      decision: null,
      reasons: [],
      rules,
      vendorMatch,
      poMatch,
    });
    return (
      <section className="space-y-4 rounded-xl border border-rose-300 bg-rose-50/70 p-5 shadow-[0_1px_2px_rgba(17,24,39,0.04)]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-rose-950">Processing error</h2>
            <p className="mt-0.5 text-[13px] text-rose-800">
              This file could not be read or processed. It was <strong>not</strong> marked as a
              rejected invoice, and no purchase order balance was used.
            </p>
          </div>
          <DecisionBadge decision={null} status="failed" />
        </div>

        {run.error_message ? (
          <div className="rounded-lg border border-rose-200 bg-white px-3.5 py-2.5 text-[13px] text-rose-900">
            {run.error_message}
          </div>
        ) : null}

        <div className="rounded-lg border border-rose-200 bg-white px-3.5 py-2.5">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-600">
            Recommended next step
          </h3>
          <p className="mt-1 text-[13px] leading-relaxed text-slate-800">{nextStep}</p>
        </div>
      </section>
    );
  }

  if (run.decision === null) {
    return (
      <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-[0_1px_2px_rgba(17,24,39,0.04)]">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-900">Decision</h2>
          <DecisionBadge decision={null} status={run.status} />
        </div>
        <p className="mt-2 text-[13px] text-slate-500">
          Checking the invoice and matching it to your purchase order…
        </p>
      </section>
    );
  }

  const reasons = sortDecisionReasonsBySeverity(run.decision_reasons ?? []);
  const topReasons = reasons.slice(0, MAX_VISIBLE_REASONS);
  const remainingReasonCount = Math.max(0, reasons.length - MAX_VISIBLE_REASONS);
  const secondaryTier3Alerts = getSecondaryRequestInfoSignals(run.decision, reasons);
  const nextStep = getRecommendedNextStep({
    status: run.status,
    decision: run.decision,
    reasons,
    rules,
    vendorMatch,
    poMatch,
  });

  return (
    <section className="divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white shadow-[0_1px_2px_rgba(17,24,39,0.04)]">
      <div className="flex flex-col gap-4 p-5 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
            Decision
          </h2>
          <div className="mt-1.5 flex items-center gap-2.5">
            <DecisionBadge decision={run.decision} status={run.status} />
          </div>
        </div>

        <div className="w-full sm:w-52">
          <RiskMeter score={run.risk_score} label="Risk score" />
        </div>
      </div>

      {/* Recommended Next Step + Summary */}
      <div className="space-y-3.5 p-5">
        <div className="rounded-r-md border-l-2 border-blue-600 bg-blue-50/75 px-3.5 py-2.5">
          <p className="text-xs font-semibold text-blue-950">Next step</p>
          <p className="mt-0.5 text-[13px] leading-relaxed text-blue-950">{nextStep}</p>
        </div>

        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500">Summary</h3>
          <p className="mt-1.5 whitespace-pre-line text-[13px] leading-relaxed text-slate-700">
            {run.explanation ?? 'Writing summary…'}
          </p>
        </div>
      </div>

      {/* Key Reasons */}
      <div className="p-5">
        <h3 className="mb-2.5 text-xs font-semibold uppercase tracking-wider text-slate-500">
          {reasons.length === 0 ? 'Issues found (0)' : `Key reasons (${String(reasons.length)})`}
        </h3>

        {secondaryTier3Alerts.length > 0 ? (
          <div className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-[13px] text-rose-950">
            <p className="font-semibold">Other issues require review</p>
            <p className="mt-0.5 text-xs text-rose-800">
              Along with missing or unclear invoice details, this invoice triggered{' '}
              {String(secondaryTier3Alerts.length)} high-priority alert
              {secondaryTier3Alerts.length === 1 ? '' : 's'} that need manual review before
              payment.
            </p>
          </div>
        ) : null}

        {topReasons.length === 0 ? (
          <p className="text-[13px] text-emerald-700">
            All validation checks passed without warnings.
          </p>
        ) : (
          <div className="space-y-2.5">
            <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200">
              {topReasons.map((reason) => {
                const isSecondaryTier3 = run.decision === 'Request info' && reason.tier === 3;
                const sevStyle = SEVERITY_STYLES[reason.severity] ?? SEVERITY_STYLES.low;
                return (
                  <li
                    key={reason.signal_id}
                    className={`flex flex-col gap-2 px-3.5 py-3 text-[13px] sm:flex-row sm:items-center sm:justify-between ${
                      isSecondaryTier3 ? 'bg-rose-50/50' : 'bg-white'
                    }`}
                  >
                    <p className="font-medium text-slate-800">{reason.summary}</p>
                    <span
                      className={`inline-flex shrink-0 items-center gap-1.5 self-start rounded-full border px-2.5 py-0.5 text-xs font-medium sm:self-center ${sevStyle.badge}`}
                    >
                      <span className={`h-1.5 w-1.5 rounded-full ${sevStyle.dot}`} aria-hidden="true" />
                      {formatSeverityLabel(reason.severity)}
                    </span>
                  </li>
                );
              })}
            </ul>

            {remainingReasonCount > 0 ? (
              <button
                type="button"
                onClick={onOpenChecks}
                className="inline-flex items-center rounded text-[13px] font-medium text-blue-700 hover:text-blue-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
              >
                View {String(remainingReasonCount)} more{' '}
                {remainingReasonCount === 1 ? 'issue' : 'issues'} in Checks performed →
              </button>
            ) : null}
          </div>
        )}
      </div>
    </section>
  );
}
