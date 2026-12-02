import type { Decision, RuleStatus, RunStatus } from '@volt/shared';
import type { PoOperationalStatusMeta } from '../../lib/format';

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
    pill: 'border-violet-200 bg-violet-50 text-violet-700',
    dot: 'bg-violet-500',
  },
};

export function DecisionBadge({ decision, status }: DecisionBadgeProps) {
  if (status === 'failed') {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-rose-300 bg-rose-50 px-2.5 py-0.5 text-xs font-medium text-rose-900">
        <span className="h-1.5 w-1.5 rounded-full bg-rose-600" aria-hidden="true" />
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
      <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-800">
        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-600" aria-hidden="true" />
        Processing…
      </span>
    );
  }

  if (!decision) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-xs font-medium text-slate-600">
        <span className="h-1.5 w-1.5 rounded-full bg-slate-400" aria-hidden="true" />
        Pending
      </span>
    );
  }

  const style = DECISION_CLASSES[decision];
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium ${style.pill}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${style.dot}`} aria-hidden="true" />
      {decision}
    </span>
  );
}

interface RunStatusBadgeProps {
  status: RunStatus;
}

const RUN_STATUS_STYLES: Readonly<Record<RunStatus, { pill: string; dot: string }>> = {
  queued: {
    pill: 'border-slate-200 bg-slate-100 text-slate-700',
    dot: 'bg-slate-500',
  },
  running: {
    pill: 'border-emerald-200 bg-emerald-50 text-emerald-800',
    dot: 'bg-emerald-600 animate-pulse',
  },
  completed: {
    pill: 'border-slate-200 bg-white text-slate-700',
    dot: 'bg-emerald-600',
  },
  failed: {
    pill: 'border-rose-200 bg-rose-50 text-rose-800',
    dot: 'bg-rose-600',
  },
};

export function RunStatusBadge({ status }: RunStatusBadgeProps) {
  const cfg = RUN_STATUS_STYLES[status];
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium capitalize ${cfg.pill}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${cfg.dot}`} aria-hidden="true" />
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
      <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-600">
        <span className="h-1.5 w-1.5 rounded-full bg-slate-400" aria-hidden="true" />
        Skipped
      </span>
    );
  }
  const map: Readonly<Record<RuleStatus, { label: string; cls: string; dot: string }>> = {
    pass: {
      label: 'Pass',
      cls: 'border-emerald-200 bg-emerald-50 text-emerald-800',
      dot: 'bg-emerald-600',
    },
    warn: {
      label: 'Warning',
      cls: 'border-amber-200 bg-amber-50 text-amber-900',
      dot: 'bg-amber-600',
    },
    fail: {
      label: 'Fail',
      cls: 'border-rose-200 bg-rose-50 text-rose-800',
      dot: 'bg-rose-600',
    },
  };
  const cfg = map[status];
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium ${cfg.cls}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${cfg.dot}`} aria-hidden="true" />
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

/**
 * Calm monochrome PO control pill (Open / Closed) paired with compact alert tags for open exceptions.
 */
export function PoStatusBadges({ status }: { status: PoOperationalStatusMeta }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {status.isClosed ? (
        <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-500">
          <span className="h-1.5 w-1.5 rounded-full bg-slate-400" aria-hidden="true" />
          Closed
        </span>
      ) : (
        <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-2.5 py-0.5 text-xs font-medium text-slate-800">
          <span className="h-1.5 w-1.5 rounded-full bg-slate-700" aria-hidden="true" />
          Open
        </span>
      )}

      {status.isOverbilled ? (
        <span className="inline-flex items-center gap-1.5 rounded-full border border-rose-200 bg-rose-50 px-2.5 py-0.5 text-xs font-medium text-rose-700">
          <span className="h-1.5 w-1.5 rounded-full bg-rose-500" aria-hidden="true" />
          Overbilled
        </span>
      ) : null}

      {status.isExpired ? (
        <span className="inline-flex items-center gap-1.5 rounded-full border border-orange-200 bg-orange-50 px-2.5 py-0.5 text-xs font-medium text-orange-800">
          <span className="h-1.5 w-1.5 rounded-full bg-orange-500" aria-hidden="true" />
          Expired
        </span>
      ) : null}
    </div>
  );
}
