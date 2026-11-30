import { useState } from 'react';
import {
  STAGE_DESCRIPTIONS,
  STAGE_LABELS,
  formatDurationMs,
  formatTimestamp,
} from '../../lib/format';
import {
  PIPELINE_STAGES,
  type StreamConnectionState,
  type UiStageState,
  type UiStageStatus,
} from '../../lib/sse';
import type { StageLogRecord, StageName } from '@paypilot/shared';

interface StageTimelineProps {
  runId?: string;
  stages: Record<StageName, UiStageState>;
  stageLogs?: ReadonlyArray<StageLogRecord>;
  connectionState: StreamConnectionState;
  onReconnect: () => void;
}

const STAGE_STYLE: Readonly<
  Record<UiStageStatus, { dot: string; text: string; badge: string; label: string }>
> = {
  pending: {
    dot: 'border-slate-300 bg-white text-slate-400',
    text: 'text-slate-500',
    badge: 'bg-slate-100 text-slate-600',
    label: 'Pending',
  },
  running: {
    dot: 'border-indigo-600 bg-indigo-600 text-white animate-pulse',
    text: 'text-indigo-900',
    badge: 'bg-indigo-50 text-indigo-800 border border-indigo-200',
    label: 'Running',
  },
  success: {
    dot: 'border-emerald-600 bg-emerald-600 text-white',
    text: 'text-slate-900',
    badge: 'bg-emerald-50 text-emerald-800 border border-emerald-200',
    label: 'Completed',
  },
  skipped: {
    dot: 'border-slate-300 bg-slate-100 text-slate-500',
    text: 'text-slate-400',
    badge: 'bg-slate-100 text-slate-500',
    label: 'Skipped',
  },
  failed: {
    dot: 'border-rose-600 bg-rose-600 text-white',
    text: 'text-rose-900',
    badge: 'bg-rose-50 text-rose-800 border border-rose-200',
    label: 'Failed',
  },
};

export function StageTimeline({
  runId,
  stages,
  stageLogs = [],
  connectionState,
  onReconnect,
}: StageTimelineProps) {
  const [selectedStage, setSelectedStage] = useState<StageName | null>(null);
  const [showRawLogs, setShowRawLogs] = useState(false);
  const selectedLog =
    selectedStage !== null
      ? (stageLogs.find((log) => log.stage === selectedStage) ?? null)
      : null;

  return (
    <section className="rounded-lg border border-slate-200 bg-white p-5">
      <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-sm font-semibold text-slate-900">
            Processing activity
          </h2>
          {runId ? (
            <p className="mt-0.5 font-mono text-[11px] text-slate-400">
              Reference ID: {runId}
            </p>
          ) : null}
        </div>

        <div className="flex items-center gap-2 text-xs">
          {connectionState === 'live' ? (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 font-medium text-emerald-800">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-600" aria-hidden="true" />
              Live updates
            </span>
          ) : connectionState === 'reconnecting' || connectionState === 'connecting' ? (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 font-medium text-amber-900">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-600" aria-hidden="true" />
              Reconnecting…
            </span>
          ) : connectionState === 'error' ? (
            <>
              <span className="inline-flex items-center rounded-full border border-rose-200 bg-rose-50 px-2.5 py-0.5 font-medium text-rose-800">
                Updates paused
              </span>
              <button
                type="button"
                onClick={onReconnect}
                className="rounded border border-slate-300 bg-white px-2.5 py-0.5 font-medium text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600"
              >
                Reconnect
              </button>
            </>
          ) : connectionState === 'closed' ? (
            <span className="inline-flex items-center rounded-full border border-slate-200 bg-slate-100 px-2.5 py-0.5 font-medium text-slate-600">
              Finished
            </span>
          ) : null}
        </div>
      </div>

      <ol className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
        {PIPELINE_STAGES.map((stageName, index) => {
          const stage = stages[stageName];
          const style = STAGE_STYLE[stage.status];
          return (
            <li
              key={stageName}
              title={STAGE_DESCRIPTIONS[stageName]}
              className={`rounded-md border p-3 ${
                stage.status === 'failed'
                  ? 'border-rose-300 bg-rose-50/40'
                  : stage.status === 'running'
                    ? 'border-indigo-300 bg-indigo-50/30'
                    : 'border-slate-200 bg-slate-50/50'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span
                    className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border text-[11px] font-semibold ${style.dot}`}
                  >
                    {stage.status === 'success'
                      ? '✓'
                      : stage.status === 'failed'
                        ? '!'
                        : String(index + 1)}
                  </span>
                  <span className={`text-xs font-semibold ${style.text}`}>
                    {STAGE_LABELS[stageName]}
                  </span>
                </div>
                <span className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${style.badge}`}>
                  {style.label}
                </span>
              </div>

              <div className="mt-2 flex items-center justify-between text-[11px] text-slate-500">
                <span>{STAGE_DESCRIPTIONS[stageName]}</span>
              </div>

              <div className="mt-2 flex items-center justify-between text-[11px] text-slate-500">
                <span>Duration</span>
                <span className="tabular-nums font-medium text-slate-700">
                  {formatDurationMs(stage.duration_ms)}
                </span>
              </div>

              {stage.error ? (
                <p className="mt-1.5 line-clamp-2 text-[11px] text-rose-700" title={stage.error}>
                  {stage.error}
                </p>
              ) : null}

              {stageLogs.some((log) => log.stage === stageName) ? (
                <button
                  type="button"
                  onClick={() =>
                    setSelectedStage((prev) => (prev === stageName ? null : stageName))
                  }
                  aria-expanded={selectedStage === stageName}
                  className="mt-2.5 w-full rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600"
                >
                  {selectedStage === stageName ? 'Hide details' : 'Step details'}
                </button>
              ) : null}
            </li>
          );
        })}
      </ol>

      {selectedStage && selectedLog ? (
        <div className="mt-4 rounded-md border border-slate-200 bg-slate-50 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-2.5">
            <div className="text-xs">
              <span className="font-semibold text-slate-900">
                {STAGE_LABELS[selectedStage]}
              </span>{' '}
              <span className="text-[11px] text-slate-500">
                · Started {formatTimestamp(selectedLog.started_at)}
                {selectedLog.ended_at ? ` · Finished ${formatTimestamp(selectedLog.ended_at)}` : ''}
                {selectedLog.duration_ms !== null
                  ? ` · ${formatDurationMs(selectedLog.duration_ms)}`
                  : ''}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setSelectedStage(null)}
              className="rounded border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600"
            >
              Close
            </button>
          </div>

          {selectedLog.error ? (
            <div className="mt-3 rounded border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-900">
              {selectedLog.error}
            </div>
          ) : null}

          <div className="mt-3">
            <button
              type="button"
              aria-expanded={showRawLogs}
              onClick={() => setShowRawLogs((prev) => !prev)}
              className="text-xs font-medium text-indigo-700 hover:text-indigo-900"
            >
              {showRawLogs ? 'Hide technical payload' : 'View technical payload'}
            </button>

            {showRawLogs ? (
              <div className="mt-3 grid gap-3 lg:grid-cols-2">
                <div>
                  <p className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                    Input
                  </p>
                  <pre className="max-h-60 overflow-auto rounded border border-slate-200 bg-slate-900 p-3 font-mono text-[11px] leading-relaxed text-slate-100">
                    {selectedLog.input ? JSON.stringify(selectedLog.input, null, 2) : 'null'}
                  </pre>
                </div>
                <div>
                  <p className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                    Output
                  </p>
                  <pre className="max-h-60 overflow-auto rounded border border-slate-200 bg-slate-900 p-3 font-mono text-[11px] leading-relaxed text-slate-100">
                    {selectedLog.output ? JSON.stringify(selectedLog.output, null, 2) : 'null'}
                  </pre>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
    </section>
  );
}
