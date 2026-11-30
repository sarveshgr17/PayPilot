import type { Decision, RuleStatus, RunStatus } from '@paypilot/shared';

interface DecisionBadgeProps {
  decision: Decision | null;
  status?: RunStatus;
}

const DECISION_CLASSES: Readonly<Record<Decision, { pill: string; dot: string }>> = {
  Approve: {
    pill: 'border-emerald-200 bg-emerald-50 text-emerald-800',
    dot: 'bg-emerald-600',
  },
  'Flag for review': {
    pill: 'border-amber-200 bg-amber-50 text-amber-900',
    dot: 'bg-amber-600',
  },
  Reject: {
    pill: 'border-rose-200 bg-rose-50 text-rose-800',
    dot: 'bg-rose-600',
  },
  'Request info': {
    pill: 'border-sky-200 bg-sky-50 text-sky-800',
    dot: 'bg-sky-600',
  },
};

export function DecisionBadge({ decision, status }: DecisionBadgeProps) {
  if (status === 'failed') {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-rose-300 bg-rose-100 px-2.5 py-0.5 text-xs font-semibold text-rose-900">
        <span className="h-1.5 w-1.5 rounded-full bg-rose-700" aria-hidden="true" />
        System error
      </span>
    );
  }

  if (status === 'queued') {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-700">
        <span className="h-1.5 w-1.5 rounded-full bg-slate-500" aria-hidden="true" />
        Queued
      </span>
    );
  }

  if (status === 'running' && decision === null) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-indigo-200 bg-indigo-50 px-2.5 py-0.5 text-xs font-medium text-indigo-800">
        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-indigo-600" aria-hidden="true" />
        Processing…
      </span>
    );
  }

  if (!decision) {
    return (
      <span className="inline-flex items-center rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-xs font-medium text-slate-600">
        Pending
      </span>
    );
  }

  const style = DECISION_CLASSES[decision];
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold ${style.pill}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${style.dot}`} aria-hidden="true" />
      {decision}
    </span>
  );
}

interface RunStatusBadgeProps {
  status: RunStatus;
}

const RUN_STATUS_STYLES: Readonly<Record<RunStatus, string>> = {
  queued: 'border-slate-200 bg-slate-100 text-slate-700',
  running: 'border-indigo-200 bg-indigo-50 text-indigo-800',
  completed: 'border-slate-200 bg-white text-slate-700',
  failed: 'border-rose-200 bg-rose-50 text-rose-800',
};

export function RunStatusBadge({ status }: RunStatusBadgeProps) {
  return (
    <span
      className={`inline-flex items-center rounded border px-2 py-0.5 text-[11px] font-medium capitalize ${RUN_STATUS_STYLES[status]}`}
    >
      {status}
    </span>
  );
}

interface RuleStatusBadgeProps {
  status: RuleStatus;
  skipped?: boolean;
}

export function RuleStatusBadge({ status, skipped = false }: RuleStatusBadgeProps) {
  if (skipped) {
    return (
      <span className="inline-flex items-center rounded border border-slate-200 bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">
        Skipped
      </span>
    );
  }
  const map: Readonly<Record<RuleStatus, { label: string; cls: string }>> = {
    pass: { label: 'Pass', cls: 'border-emerald-200 bg-emerald-50 text-emerald-800' },
    warn: { label: 'Warning', cls: 'border-amber-200 bg-amber-50 text-amber-900' },
    fail: { label: 'Fail', cls: 'border-rose-200 bg-rose-50 text-rose-800' },
  };
  const cfg = map[status];
  return (
    <span
      className={`inline-flex items-center rounded border px-2 py-0.5 text-[11px] font-semibold ${cfg.cls}`}
    >
      {cfg.label}
    </span>
  );
}

type ReferenceStatus = 'approved' | 'blocked' | 'open' | 'closed';

const REFERENCE_STATUS_STYLES: Readonly<
  Record<ReferenceStatus, { label: string; pill: string; dot: string }>
> = {
  approved: {
    label: 'Approved',
    pill: 'border-emerald-200 bg-emerald-50 text-emerald-800',
    dot: 'bg-emerald-600',
  },
  open: {
    label: 'Open',
    pill: 'border-emerald-200 bg-emerald-50 text-emerald-800',
    dot: 'bg-emerald-600',
  },
  blocked: {
    label: 'Blocked',
    pill: 'border-rose-200 bg-rose-50 text-rose-800',
    dot: 'bg-rose-600',
  },
  closed: {
    label: 'Closed',
    pill: 'border-slate-200 bg-slate-100 text-slate-700',
    dot: 'bg-slate-400',
  },
};

export function ReferenceStatusBadge({ status }: { status: ReferenceStatus }) {
  const cfg = REFERENCE_STATUS_STYLES[status];
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium ${cfg.pill}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${cfg.dot}`} aria-hidden="true" />
      {cfg.label}
    </span>
  );
}
