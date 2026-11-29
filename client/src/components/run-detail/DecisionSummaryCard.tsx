import type { RunRecord, StageLogRecord } from '@paypilot/shared';
import { getSecondaryRequestInfoSignals } from '../../lib/format';
import { DecisionBadge } from '../common/DecisionBadge';
import { RiskMeter } from '../common/RiskMeter';

interface DecisionSummaryCardProps {
  run: RunRecord;
  stageLogs: ReadonlyArray<StageLogRecord>;
}

const SEVERITY_BADGES: Readonly<Record<string, string>> = {
  critical: 'border-rose-300 bg-rose-100 text-rose-900',
  high: 'border-rose-200 bg-rose-50 text-rose-800',
  medium: 'border-amber-200 bg-amber-50 text-amber-900',
  low: 'border-slate-200 bg-slate-100 text-slate-700',
};

export function DecisionSummaryCard({ run, stageLogs }: DecisionSummaryCardProps) {
  if (run.status === 'failed') {
    return (
      <section className="rounded-lg border border-rose-300 bg-rose-50/70 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-rose-950">
              System Processing Failure
            </h2>
            <p className="mt-0.5 text-xs text-rose-800">
              This run failed during pipeline intake or extraction and was{' '}
              <strong>not</strong> evaluated as an invoice rejection. No PO budget was consumed.
            </p>
          </div>
          <DecisionBadge decision={null} status="failed" />
        </div>
        {run.error_message ? (
          <div className="mt-3 rounded-md border border-rose-200 bg-white px-3.5 py-2.5 text-xs text-rose-900">
            {run.error_message}
          </div>
        ) : null}
      </section>
    );
  }

  if (run.decision === null) {
    return (
      <section className="rounded-lg border border-slate-200 bg-white p-5">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-900">Deterministic Decision</h2>
          <DecisionBadge decision={null} status={run.status} />
        </div>
        <p className="mt-2 text-xs text-slate-500">
          Waiting for Stages 1–7 to finish extraction, PO reconciliation, and deterministic
          rule evaluation…
        </p>
      </section>
    );
  }

  const explanationLog = stageLogs.find((l) => l.stage === 'explanation');
  const explanationSource =
    explanationLog?.output && typeof explanationLog.output.source === 'string'
      ? explanationLog.output.source
      : null;

  const reasons = run.decision_reasons ?? [];
  const secondaryTier3Alerts = getSecondaryRequestInfoSignals(run.decision, reasons);

  return (
    <section className="rounded-lg border border-slate-200 bg-white p-5">
      <div className="flex flex-col gap-4 border-b border-slate-200 pb-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
            Deterministic Outcome
          </p>
          <div className="mt-1.5 flex items-center gap-2.5">
            <DecisionBadge decision={run.decision} status={run.status} />
            <span className="text-xs text-slate-500">
              Precedence: Reject &gt; Request info &gt; Flag for review &gt; Approve
            </span>
          </div>
        </div>

        <div className="w-full sm:w-52">
          <RiskMeter score={run.risk_score} label="Informational risk score" />
        </div>
      </div>

      {/* Plain-English Clerk Explanation */}
      <div className="mt-4">
        <div className="mb-1.5 flex items-center justify-between">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-600">
            Audit Explanation
          </h3>
          {explanationSource ? (
            <span className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10px] font-medium text-slate-600">
              {explanationSource === 'gemini' ? 'Gemini summary' : 'Deterministic fallback'}
            </span>
          ) : null}
        </div>
        <p className="rounded-md border border-slate-200 bg-slate-50 px-3.5 py-3 text-xs leading-relaxed text-slate-800">
          {run.explanation ?? 'Generating plain-English summary…'}
        </p>
      </div>

      {/* Triggered Decision Signals */}
      <div className="mt-4">
        <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-600">
          Triggered Signals ({String(reasons.length)})
        </h3>
        {secondaryTier3Alerts.length > 0 ? (
          <div className="mb-3 rounded-md border border-rose-300 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-950">
            <p className="font-semibold">
              Additional High-Priority Fraud / Overrun Alerts Accompanying Hold
            </p>
            <p className="mt-0.5 text-[11px] text-rose-800">
              In addition to requesting missing/ambiguous invoice information, this run triggered{' '}
              {String(secondaryTier3Alerts.length)} Tier 3 flag-level signal
              {secondaryTier3Alerts.length === 1 ? '' : 's'} (
              {secondaryTier3Alerts.map((item) => item.signal_id).join(', ')}) requiring manual
              verification before payment.
            </p>
          </div>
        ) : null}
        {reasons.length === 0 ? (
          <p className="rounded-md border border-emerald-200 bg-emerald-50/50 px-3 py-2 text-xs text-emerald-800">
            All deterministic validation checks passed without warnings or failures.
          </p>
        ) : (
          <ul className="space-y-2">
            {reasons.map((reason) => {
              const isSecondaryTier3 = run.decision === 'Request info' && reason.tier === 3;
              return (
                <li
                  key={reason.signal_id}
                  className={`flex flex-col gap-1 rounded-md border px-3 py-2.5 text-xs sm:flex-row sm:items-center sm:justify-between ${
                    isSecondaryTier3
                      ? 'border-rose-300 bg-rose-50/60'
                      : 'border-slate-200 bg-white'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono font-semibold text-slate-900">
                        {reason.signal_id}
                      </span>
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">
                        Tier {String(reason.tier)}
                      </span>
                      {isSecondaryTier3 ? (
                        <span className="rounded border border-rose-200 bg-rose-100 px-1.5 py-0.5 text-[10px] font-semibold text-rose-900">
                          Secondary Escalation Risk
                        </span>
                      ) : null}
                    </div>
                    <p className="mt-0.5 text-slate-600">{reason.summary}</p>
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
        )}
      </div>
    </section>
  );
}
