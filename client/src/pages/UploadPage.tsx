import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { ScenarioManifestEntry } from '@paypilot/shared';
import {
  ApiClientError,
  fetchSamples,
  submitSampleRun,
} from '../lib/api';
import { ErrorBanner, LoadingPanel } from '../components/common/StatusState';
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
            message: err instanceof Error ? err.message : 'Unable to fetch samples',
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
          message: err instanceof Error ? err.message : 'Unable to start sample run',
        });
      }
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-slate-900">
          Process Vendor Invoice
        </h1>
        <p className="mt-1 text-xs text-slate-500">
          Upload an invoice PDF or trigger a bundled test scenario to run Gemini extraction and
          deterministic PO validation.
        </p>
      </div>

      <PdfDropzone onUploadedRun={handleRunCreated} />

      {sampleSubmitError ? (
        <ErrorBanner
          title="Could not enqueue sample scenario"
          code={sampleSubmitError.code}
          message={sampleSubmitError.message}
        />
      ) : null}

      {samplesError ? (
        <ErrorBanner
          title="Unable to load bundled sample scenarios"
          code={samplesError.code}
          message={samplesError.message}
          onRetry={handleLoadRetry}
        />
      ) : samples === null ? (
        <LoadingPanel message="Loading sample invoice scenarios…" />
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
