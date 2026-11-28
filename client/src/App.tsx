import { useCallback, useEffect, useState } from 'react';
import { Route, Routes } from 'react-router-dom';
import {
  DecisionSchema,
  HealthResponseSchema,
  SmokeSseEventSchema,
  type HealthResponse,
  type SmokeSseEvent,
} from '@paypilot/shared';

async function requestHealth(): Promise<HealthResponse> {
  const response = await fetch('/api/health');
  if (!response.ok) {
    throw new Error(`Health endpoint returned HTTP ${String(response.status)}`);
  }
  return HealthResponseSchema.parse(await response.json());
}

function StatusShell() {
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);
  const [sseEvents, setSseEvents] = useState<SmokeSseEvent[]>([]);
  const [sseState, setSseState] = useState<'idle' | 'streaming' | 'completed' | 'error'>('idle');

  const handleRefreshHealth = useCallback(async () => {
    setHealthError(null);
    try {
      const parsed = await requestHealth();
      setHealth(parsed);
    } catch (err) {
      setHealthError(err instanceof Error ? err.message : 'Unable to reach /api/health');
    }
  }, []);

  const runSseSmokeTest = useCallback(() => {
    setSseEvents([]);
    setSseState('streaming');

    const source = new EventSource('/api/smoke/sse');
    const appendIdempotent = (raw: string): void => {
      const event = SmokeSseEventSchema.parse(JSON.parse(raw));
      setSseEvents((prev) => (prev.some((item) => item.id === event.id) ? prev : [...prev, event]));
      if (event.type === 'smoke_completed') {
        setSseState('completed');
        source.close();
      }
    };

    source.addEventListener('smoke_started', (ev) => {
      appendIdempotent((ev as MessageEvent<string>).data);
    });
    source.addEventListener('smoke_progress', (ev) => {
      appendIdempotent((ev as MessageEvent<string>).data);
    });
    source.addEventListener('smoke_completed', (ev) => {
      appendIdempotent((ev as MessageEvent<string>).data);
    });
    source.onerror = () => {
      setSseState((current) => (current === 'completed' ? 'completed' : 'error'));
      source.close();
    };
  }, []);

  useEffect(() => {
    let active = true;
    requestHealth()
      .then((parsed) => {
        if (!active) return;
        setHealth(parsed);
        setHealthError(null);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setHealthError(err instanceof Error ? err.message : 'Unable to reach /api/health');
      });
    return () => {
      active = false;
    };
  }, []);

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-6 py-4">
          <div className="flex items-center gap-3">
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-md bg-indigo-600 text-sm font-semibold text-white">
              PP
            </span>
            <div>
              <h1 className="text-base font-semibold text-slate-900">PayPilot</h1>
              <p className="text-xs text-slate-500">Meridian Ops Inc. · Phase 0 Foundation Check</p>
            </div>
          </div>
          <span className="rounded-full bg-slate-100 px-3 py-1 text-xs font-medium text-slate-700">
            Phase 0 Checkpoint
          </span>
        </div>
      </header>

      <main className="mx-auto grid max-w-5xl gap-6 px-6 py-8 md:grid-cols-2">
        <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-xs">
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900">Backend & SQLite Health</h2>
            <button
              type="button"
              onClick={() => void handleRefreshHealth()}
              className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              Refresh
            </button>
          </div>

          {healthError ? (
            <div className="rounded-md border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700">
              {healthError}
            </div>
          ) : health ? (
            <dl className="space-y-2 text-xs">
              <div className="flex justify-between border-b border-slate-100 pb-2">
                <dt className="text-slate-500">Status</dt>
                <dd className="font-medium text-emerald-700">{health.ok ? 'Healthy' : 'Unhealthy'}</dd>
              </div>
              <div className="flex justify-between border-b border-slate-100 pb-2">
                <dt className="text-slate-500">SQLite</dt>
                <dd className="font-mono text-slate-800">
                  {health.db} ({health.wal ? 'WAL' : 'non-WAL'})
                </dd>
              </div>
              <div className="flex justify-between border-b border-slate-100 pb-2">
                <dt className="text-slate-500">Primary Model</dt>
                <dd className="font-mono text-slate-800">{health.models.primary}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">Fallback Model</dt>
                <dd className="font-mono text-slate-800">{health.models.fallback}</dd>
              </div>
            </dl>
          ) : (
            <p className="text-xs text-slate-500">Checking /api/health…</p>
          )}
        </section>

        <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-xs">
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900">SSE Stream Smoke Test</h2>
            <button
              type="button"
              onClick={runSseSmokeTest}
              className="rounded-md bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-700"
            >
              Run SSE Smoke
            </button>
          </div>

          <p className="mb-3 text-xs text-slate-500">
            State: <span className="font-mono font-medium text-slate-800">{sseState}</span>
          </p>

          <ul className="space-y-2 text-xs">
            {sseEvents.length === 0 ? (
              <li className="rounded-md border border-dashed border-slate-200 p-3 text-slate-400">
                Click &ldquo;Run SSE Smoke&rdquo; to verify EventSource streaming.
              </li>
            ) : (
              sseEvents.map((ev) => (
                <li
                  key={ev.id}
                  className="flex items-center justify-between rounded-md border border-slate-100 bg-slate-50 px-3 py-2"
                >
                  <span className="font-medium text-slate-800">{ev.message}</span>
                  <span className="font-mono text-slate-500">#{ev.id}</span>
                </li>
              ))
            )}
          </ul>
        </section>

        <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-xs md:col-span-2">
          <h2 className="mb-3 text-sm font-semibold text-slate-900">
            Shared Decision Contracts (@paypilot/shared)
          </h2>
          <div className="flex flex-wrap gap-2">
            {DecisionSchema.options.map((decision) => (
              <span
                key={decision}
                className="rounded-full border border-slate-200 bg-slate-100 px-3 py-1 text-xs font-medium text-slate-700"
              >
                {decision}
              </span>
            ))}
          </div>
        </section>
      </main>
    </div>
  );
}

export function App() {
  return (
    <Routes>
      <Route path="*" element={<StatusShell />} />
    </Routes>
  );
}
