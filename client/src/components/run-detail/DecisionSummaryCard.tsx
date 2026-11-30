import type {
  PoMatchResult,
  RuleResult,
  RunRecord,
  StageLogRecord,
  VendorMatchResult,
} from '@paypilot/shared';
import {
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

const SEVERITY_BADGES: Readonly<Record<string, string>> = {
  critical: 'border-rose-300 bg-rose-100 text-rose-900',
  high: 'border-rose-200 bg-rose-50 text-rose-800',
  medium: 'border-amber-200 bg-amber-50 text-amber-900',
  low: 'border-slate-200 bg-slate-100 text-slate-700',
};

const MAX_VISIBLE_REASONS = 3;

export function DecisionSummaryCard({
  run,
  stageLogs,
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
      <section className="rounded-lg border border-rose-300 bg-rose-50/70 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-rose-950">Processing error</h2>
            <p className="mt-0.5 text-xs text-rose-800">
              This file could not be read or processed. It was <strong>not</strong> marked as a
              rejected invoice, and no purchase order balance was used.
            </p>
          </div>
          <DecisionBadge decision={null} status="failed" />
        </div>

        {run.error_message ? (
          <div className="rounded-md border border-rose-200 bg-white px-3.5 py-2.5 text-xs text-rose-900">
            {run.error_message}
          </div>
        ) : null}

        <div className="rounded-md border border-rose-200 bg-white px-3.5 py-2.5">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-600">
            Recommended next step
          </h3>
          <p className="mt-1 text-xs leading-relaxed text-slate-800">{nextStep}</p>
        </div>
      </section>
    );
  }

  if (run.decision === null) {
    return (
      <section className="rounded-lg border border-slate-200 bg-white p-5">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-900">Decision</h2>
          <DecisionBadge decision={null} status={run.status} />
        </div>
        <p className="mt-2 text-xs text-slate-500">
          Checking the invoice and matching it to your purchase order…
        </p>
      </section>
    );
  }

  const explanationLog = stageLogs.find((l) => l.stage === 'explanation');
  const explanationSource =
    explanationLog?.output && typeof explanationLog.output.source === 'string'
      ? explanationLog.output.source
      : null;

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
    <section className="rounded-lg border border-slate-200 bg-white p-5">
      <div className="flex flex-col gap-4 border-b border-slate-200 pb-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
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

      {/* Plain-English Summary */}
      <div className="mt-4">
        <div className="mb-1.5 flex items-center justify-between">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-600">Summary</h3>
          {explanationSource ? (
            <span className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10px] font-medium text-slate-600">
              {explanationSource === 'gemini' ? 'AI summary' : 'Standard summary'}
            </span>
          ) : null}
        </div>
        <p className="rounded-md border border-slate-200 bg-slate-50 px-3.5 py-3 text-xs leading-relaxed text-slate-800">
          {run.explanation ?? 'Writing the summary…'}
        </p>
      </div>

      {/* Top Reasons by Severity */}
      <div className="mt-4">
        <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-600">
          {reasons.length === 0 ? 'Issues found (0)' : `Key reasons (${String(reasons.length)})`}
        </h3>

        {secondaryTier3Alerts.length > 0 ? (
          <div className="mb-3 rounded-md border border-rose-300 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-950">
            <p className="font-semibold">Other issues found</p>
            <p className="mt-0.5 text-[11px] text-rose-800">
              Along with missing or unclear invoice details, this invoice triggered{' '}
              {String(secondaryTier3Alerts.length)} high-priority alert
              {secondaryTier3Alerts.length === 1 ? '' : 's'} that need manual review before
              payment.
            </p>
          </div>
        ) : null}

        {topReasons.length === 0 ? (
          <p className="rounded-md border border-emerald-200 bg-emerald-50/50 px-3 py-2 text-xs text-emerald-800">
            All checks passed.
          </p>
        ) : (
          <div className="space-y-2">
            <ul className="space-y-2">
              {topReasons.map((reason) => {
                const isSecondaryTier3 = run.decision === 'Request info' && reason.tier === 3;
                return (
                  <li
                    key={reason.signal_id}
                    className={`flex flex-col gap-1.5 rounded-md border px-3 py-2.5 text-xs sm:flex-row sm:items-start sm:justify-between ${
                      isSecondaryTier3
                        ? 'border-rose-300 bg-rose-50/60'
                        : 'border-slate-200 bg-white'
                    }`}
                  >
                    <div className="min-w-0">
                      <p className="font-medium text-slate-900">{reason.summary}</p>
                      <div className="mt-1 flex flex-wrap items-center gap-2 text-[10px]">
                        <span className="font-mono text-slate-500">{reason.signal_id}</span>
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 font-medium text-slate-600">
                          Tier {String(reason.tier)}
                        </span>
                        {isSecondaryTier3 ? (
                          <span className="rounded border border-rose-200 bg-rose-100 px-1.5 py-0.5 font-semibold text-rose-900">
                            Other risk signals
                          </span>
                        ) : null}
                      </div>
                    </div>

                    <span
                      className={`shrink-0 self-start rounded border px-2 py-0.5 text-[10px] font-semibold uppercase ${
                        SEVERITY_BADGES[reason.severity] ?? SEVERITY_BADGES.low
                      }`}
                    >
                      {reason.severity}
                    </span>
                  </li>
                );
              })}
            </ul>

            {remainingReasonCount > 0 ? (
              <button
                type="button"
                onClick={onOpenChecks}
                className="inline-flex items-center rounded text-xs font-medium text-indigo-700 underline underline-offset-2 hover:text-indigo-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 focus-visible:ring-offset-2"
              >
                {String(remainingReasonCount)} more{' '}
                {remainingReasonCount === 1 ? 'check needs' : 'checks need'} attention
              </button>
            ) : null}
          </div>
        )}
      </div>

      {/* Recommended Next Step */}
      <div className="mt-4 rounded-md border border-indigo-200 bg-indigo-50/60 px-3.5 py-3">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-indigo-950">
          Recommended next step
        </h3>
        <p className="mt-1 text-xs leading-relaxed text-indigo-950">{nextStep}</p>
      </div>
    </section>
  );
}
