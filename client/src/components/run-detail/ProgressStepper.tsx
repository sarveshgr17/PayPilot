import { useState } from 'react';
import type { RunRecord, StageName } from '@volt/shared';
import {
  STAGE_DESCRIPTIONS,
  STAGE_LABELS,
  computeRunDurationMs,
  formatDurationSeconds,
} from '../../lib/format';
import {
  PIPELINE_STAGES,
  type StreamConnectionState,
  type UiStageState,
  type UiStageStatus,
} from '../../lib/sse';

interface ProgressStepperProps {
  run: Pick<RunRecord, 'status' | 'created_at' | 'completed_at'>;
  stages: Record<StageName, UiStageState>;
  connectionState: StreamConnectionState;
  onReconnect: () => void;
}

const STEP_STYLE: Readonly<
  Record<
    UiStageStatus,
    {
      container: string;
      badge: string;
      statusText: string;
      label: string;
      title: string;
    }
  >
> = {
  pending: {
    container: 'border-slate-200 bg-slate-100/80 text-slate-600',
    badge: 'border-slate-300 bg-white text-slate-500',
    statusText: 'Pending',
    label: 'text-slate-600',
    title: 'text-slate-600',
  },
  running: {
    container: 'border-blue-600 bg-blue-50/80 ring-1 ring-blue-600 text-blue-950',
    badge: 'border-blue-600 bg-blue-600 text-white animate-pulse',
    statusText: 'Running',
    label: 'text-blue-700 font-semibold',
    title: 'text-blue-950',
  },
  success: {
    container: 'border-emerald-200 bg-emerald-50/40 text-slate-900',
    badge: 'border-emerald-600 bg-emerald-600 text-white',
    statusText: 'Done',
    label: 'text-emerald-800 font-medium',
    title: 'text-slate-900',
  },
  skipped: {
    container: 'border-slate-200 bg-slate-100/80 text-slate-500',
    badge: 'border-slate-300 bg-slate-200 text-slate-600',
    statusText: 'Skipped',
    label: 'text-slate-500',
    title: 'text-slate-500',
  },
  failed: {
    container: 'border-rose-400 bg-rose-50 text-rose-950',
    badge: 'border-rose-600 bg-rose-600 text-white',
    statusText: 'Failed',
    label: 'text-rose-800 font-semibold',
    title: 'text-rose-950',
  },
};

function renderStepIcon(status: UiStageStatus, stepNumber: number) {
  if (status === 'success') {
    return (
      <svg className="h-3 w-3" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
        <path
          fillRule="evenodd"
          d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z"
          clipRule="evenodd"
        />
      </svg>
    );
  }
  if (status === 'failed') {
    return <span aria-hidden="true">!</span>;
  }
  if (status === 'skipped') {
    return <span aria-hidden="true">–</span>;
  }
  return <span aria-hidden="true">{String(stepNumber)}</span>;
}

export function ProgressStepper({
  run,
  stages,
  connectionState,
  onReconnect,
}: ProgressStepperProps) {
  const [showCompletedSteps, setShowCompletedSteps] = useState(false);
  const failedStage = PIPELINE_STAGES.find((stageName) => stages[stageName].status === 'failed');
  const durationMs = run.status === 'completed' ? computeRunDurationMs(run, stages) : null;
  const isCompleted = run.status === 'completed';
  const stepsVisible = !isCompleted || showCompletedSteps;

  return (
    <section
      className="rounded-xl border border-slate-200 bg-white px-5 py-3.5 shadow-[0_1px_2px_rgba(17,24,39,0.04)]"
      aria-label="Invoice processing progress"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-[13px]">
          {isCompleted ? (
            <span className="inline-flex items-center gap-1.5 font-medium text-slate-700">
              <span className="h-2 w-2 rounded-full bg-emerald-600" aria-hidden="true" />
              All 8 checks finished
              {durationMs !== null ? ` in ${formatDurationSeconds(durationMs)}` : ''}
            </span>
          ) : (
            <h2 className="text-sm font-semibold text-slate-900">Processing progress</h2>
          )}

          {connectionState === 'reconnecting' || connectionState === 'connecting' ? (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-xs font-medium text-amber-900">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-600" aria-hidden="true" />
              Reconnecting…
            </span>
          ) : connectionState === 'error' ? (
            <>
              <span className="inline-flex items-center rounded-full border border-rose-200 bg-rose-50 px-2.5 py-0.5 text-xs font-medium text-rose-800">
                Updates paused
              </span>
              <button
                type="button"
                onClick={onReconnect}
                className="rounded-md border border-slate-300 bg-white px-2.5 py-0.5 text-xs font-medium text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
              >
                Reconnect
              </button>
            </>
          ) : connectionState === 'live' && (run.status === 'queued' || run.status === 'running') ? (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-800">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-600" aria-hidden="true" />
              Live updates
            </span>
          ) : null}

          {run.status === 'failed' ? (
            <span className="inline-flex items-center rounded-full border border-rose-300 bg-rose-50 px-2.5 py-0.5 text-xs font-medium text-rose-900">
              {failedStage ? `Failed at ${STAGE_LABELS[failedStage]}` : 'Processing failed'}
            </span>
          ) : null}
        </div>

        {isCompleted ? (
          <button
            type="button"
            aria-expanded={showCompletedSteps}
            onClick={() => setShowCompletedSteps((prev) => !prev)}
            className="rounded text-[13px] font-medium text-slate-500 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          >
            {showCompletedSteps ? 'Hide steps' : 'Show steps'}
          </button>
        ) : null}
      </div>

      {stepsVisible ? (
        <ol className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-4 lg:grid-cols-8">
          {PIPELINE_STAGES.map((stageName, index) => {
            const stage = stages[stageName];
            const style = STEP_STYLE[stage.status];
            return (
              <li
                key={stageName}
                title={STAGE_DESCRIPTIONS[stageName]}
                aria-current={stage.status === 'running' ? 'step' : undefined}
                className={`rounded-lg border px-2.5 py-2.5 transition-colors ${style.container}`}
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span
                    className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border font-mono text-xs font-semibold ${style.badge}`}
                  >
                    {renderStepIcon(stage.status, index + 1)}
                  </span>
                  <span className={`text-xs ${style.label}`}>{style.statusText}</span>
                </div>
                <p className={`mt-1.5 text-xs font-medium leading-snug ${style.title}`}>
                  {STAGE_LABELS[stageName]}
                </p>
              </li>
            );
          })}
        </ol>
      ) : null}
    </section>
  );
}
