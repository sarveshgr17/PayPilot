import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { RunRecord, ScenarioManifestEntry } from '@volt/shared';
import {
  ApiClientError,
  fetchRunsList,
  fetchSamples,
  submitSampleRun,
} from '../lib/api';
import { DecisionBadge, RunStatusBadge } from '../components/common/DecisionBadge';
import { ErrorBanner, LoadingPanel } from '../components/common/StatusState';
import { PageHeader } from '../components/common/PageHeader';
import { PdfDropzone } from '../components/upload/PdfDropzone';
import { SamplePickerList } from '../components/upload/SamplePickerList';

export function UploadPage() {
  const navigate = useNavigate();

  const [samples, setSamples] = useState<ScenarioManifestEntry[] | null>(null);
  const [samplesError, setSamplesError] = useState<{ code?: string; message: string } | null>(
    null,
  );
  const [submittingSampleId, setSubmittingSampleId] = useState<string | null>(null);
  const [sampleSubmitError, setSampleSubmitError] = useState<{
    code?: string;
    message: string;
  } | null>(null);
  const [batchRuns, setBatchRuns] = useState<RunRecord[]>([]);
  const [reloadNonce, setReloadNonce] = useState(0);

  const handleLoadRetry = () => {
    setSamplesError(null);
    setReloadNonce((n) => n + 1);
  };

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    fetchSamples(controller.signal)
      .then((res) => {
        if (!active) return;
        setSamples(res.items);
        setSamplesError(null);
      })
      .catch((err: unknown) => {
        if (!active || (err instanceof Error && err.name === 'AbortError')) return;
        if (err instanceof ApiClientError) {
          setSamplesError({ code: err.code, message: err.message });
        } else {
          setSamplesError({
            message: err instanceof Error ? err.message : 'Could not load sample invoices',
          });
        }
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [reloadNonce]);

  const handleRunCreated = useCallback(
    (runId: string) => {
      void navigate(`/runs/${encodeURIComponent(runId)}`);
    },
    [navigate],
  );

  const handleBatchCreated = useCallback((runs: RunRecord[]) => {
    setBatchRuns((prev) => {
      const nextIds = new Set(runs.map((r) => r.id));
      return [...runs, ...prev.filter((r) => !nextIds.has(r.id))];
    });
  }, []);

  const hasActiveBatchRuns = batchRuns.some(
    (r) => r.status === 'queued' || r.status === 'running',
  );

  useEffect(() => {
    if (!hasActiveBatchRuns) return;
    let active = true;
    let activeController: AbortController | null = null;

    const poll = () => {
      activeController?.abort();
      const controller = new AbortController();
      activeController = controller;
      fetchRunsList(
        {
          page: 1,
          pageSize: 100,
          sortBy: 'created_at',
          sortDir: 'desc',
        },
        controller.signal,
      )
        .then((res) => {
          if (!active) return;
          const byId = new Map(res.items.map((item) => [item.id, item]));
          setBatchRuns((prev) => prev.map((item) => byId.get(item.id) ?? item));
        })
        .catch(() => {
          // Transient polling errors will retry automatically on the next interval tick.
        });
    };

    const intervalId = setInterval(poll, 1500);
    return () => {
      active = false;
      clearInterval(intervalId);
      activeController?.abort();
    };
  }, [hasActiveBatchRuns]);

  const handleRunSample = async (scenarioId: string) => {
    setSampleSubmitError(null);
    setSubmittingSampleId(scenarioId);
    try {
      const response = await submitSampleRun(scenarioId);
      handleRunCreated(response.run.id);
    } catch (err) {
      setSubmittingSampleId(null);
      if (err instanceof ApiClientError) {
        setSampleSubmitError({ code: err.code, message: err.message });
      } else {
        setSampleSubmitError({
          message: err instanceof Error ? err.message : 'Could not start sample invoice',
        });
      }
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Process invoice"
        description="Upload a vendor invoice PDF to check vendor details, purchase order balances, and line items."
      />

      <PdfDropzone
        onUploadedRun={handleRunCreated}
        onUploadedBatch={handleBatchCreated}
      />

      {batchRuns.length > 0 ? (
        <section
          aria-live="polite"
          className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-[0_1px_2px_rgba(17,24,39,0.04)]"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-100 px-5 py-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                Batch Processing Live Queue
              </h2>
              <p className="mt-0.5 text-xs text-slate-500">
                <span className="font-mono tabular-nums">
                  {String(batchRuns.filter((r) => r.status === 'completed').length)} /{' '}
                  {String(batchRuns.length)}
                </span>{' '}
                completed{hasActiveBatchRuns ? ' · updating live…' : ''}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setBatchRuns([])}
              className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
            >
              Clear queue
            </button>
          </div>

          <ul className="divide-y divide-slate-200">
            {batchRuns.map((run) => (
              <li
                key={run.id}
                className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5"
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13px] font-semibold text-slate-900">
                    {run.file_name}
                  </p>
                  <p className="mt-0.5 font-mono text-xs text-slate-500 tabular-nums">
                    {run.id}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                  <RunStatusBadge status={run.status} />
                  {run.status === 'completed' || run.status === 'failed' ? (
                    <DecisionBadge decision={run.decision} status={run.status} />
                  ) : null}
                  <Link
                    to={`/runs/${encodeURIComponent(run.id)}`}
                    className="rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[13px] font-medium text-blue-700 hover:bg-slate-50 hover:text-blue-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                  >
                    Inspect →
                  </Link>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {sampleSubmitError ? (
        <ErrorBanner
          title="Could not start sample"
          code={sampleSubmitError.code}
          message={sampleSubmitError.message}
        />
      ) : null}

      {samplesError ? (
        <ErrorBanner
          title="Could not load samples"
          code={samplesError.code}
          message={samplesError.message}
          onRetry={handleLoadRetry}
        />
      ) : samples === null ? (
        <LoadingPanel message="Loading sample invoices…" />
      ) : (
        <SamplePickerList
          samples={samples}
          submittingSampleId={submittingSampleId}
          onRunSample={handleRunSample}
        />
      )}
    </div>
  );
}
