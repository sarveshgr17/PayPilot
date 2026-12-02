import { useCallback, useEffect, useRef, useState } from 'react';
import type { PurchaseOrderWithBalance, RunRecord } from '@volt/shared';
import {
  ApiClientError,
  fetchPurchaseOrderById,
  fetchRunDetail,
  getRunEventsUrl,
  type ParsedRunDetail,
} from './api';
import {
  applySseEventToRunDetail,
  applySseEventToState,
  createInitialLiveStreamState,
  extractPoIdFromSseEvent,
  mergeStageLogsIntoLiveState,
  parseRawSseEventData,
  type LiveStreamState,
  type StreamConnectionState,
} from './sse';

export interface UseRunStreamResult {
  detail: ParsedRunDetail | null;
  livePoBalance: PurchaseOrderWithBalance | null;
  streamState: LiveStreamState;
  connectionState: StreamConnectionState;
  loading: boolean;
  clearedByReset: boolean;
  error: { code?: string; message: string } | null;
  retryLoad: () => void;
  reconnectStream: () => void;
  restartFromRerun: (rerunRecord: RunRecord) => void;
}

export function useRunStream(runId: string, resetNonce: number): UseRunStreamResult {
  const [detail, setDetail] = useState<ParsedRunDetail | null>(null);
  const [livePoBalance, setLivePoBalance] = useState<PurchaseOrderWithBalance | null>(null);
  const [streamState, setStreamState] = useState<LiveStreamState>(() =>
    createInitialLiveStreamState(),
  );
  const [connectionState, setConnectionState] = useState<StreamConnectionState>('idle');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ code?: string; message: string } | null>(null);
  const [resetClearedRun, setResetClearedRun] = useState<{
    runId: string;
    resetNonce: number;
  } | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [streamAttemptNonce, setStreamAttemptNonce] = useState(0);

  const sourceRef = useRef<EventSource | null>(null);
  const loadedRunIdRef = useRef<string | null>(null);

  // Hydrate full detail whenever runId, resetNonce, or reloadNonce changes
  useEffect(() => {
    let active = true;
    const controller = new AbortController();

    fetchRunDetail(runId, controller.signal)
      .then((parsed) => {
        if (!active) return;
        loadedRunIdRef.current = runId;
        setResetClearedRun(null);
        setDetail(parsed);
        setStreamState((prev) => mergeStageLogsIntoLiveState(prev, parsed.raw.stage_logs));
        setError(null);
        setLoading(false);

        const poId = parsed.poMatch?.po?.id ?? parsed.raw.run.po_id;
        if (poId) {
          fetchPurchaseOrderById(poId, controller.signal)
            .then((po) => {
              if (active) setLivePoBalance(po);
            })
            .catch(() => {
              // Ignore non-fatal PO lookup failure on side ledger
            });
        } else {
          setLivePoBalance(null);
        }

        const st = parsed.raw.run.status;
        if (st === 'completed' || st === 'failed') {
          setConnectionState('closed');
        }
      })
      .catch((err: unknown) => {
        if (!active || (err instanceof Error && err.name === 'AbortError')) return;
        if (
          err instanceof ApiClientError &&
          err.code === 'RUN_NOT_FOUND' &&
          resetNonce > 0 &&
          loadedRunIdRef.current === runId
        ) {
          loadedRunIdRef.current = null;
          setDetail(null);
          setLivePoBalance(null);
          setConnectionState('closed');
          setError(null);
          setResetClearedRun({ runId, resetNonce });
          setLoading(false);
          return;
        }
        if (err instanceof ApiClientError) {
          setError({ code: err.code, message: err.message });
        } else {
          setError({
            message: err instanceof Error ? err.message : 'Unable to load run detail',
          });
        }
        setLoading(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [runId, resetNonce, reloadNonce]);

  const runStatus = detail?.raw.run.status;
  const shouldStream = runStatus === 'queued' || runStatus === 'running';

  // Subscribe to native EventSource only while the run is queued or running
  useEffect(() => {
    if (!shouldStream) {
      return;
    }

    let active = true;
    const controller = new AbortController();
    const source = new EventSource(getRunEventsUrl(runId));
    sourceRef.current = source;

    const refreshDetailSnapshot = () => {
      fetchRunDetail(runId, controller.signal)
        .then((parsed) => {
          if (!active) return;
          setDetail(parsed);
          setStreamState((prev) => mergeStageLogsIntoLiveState(prev, parsed.raw.stage_logs));
          const poId = parsed.poMatch?.po?.id ?? parsed.raw.run.po_id;
          if (poId) {
            fetchPurchaseOrderById(poId, controller.signal)
              .then((po) => {
                if (active) setLivePoBalance(po);
              })
              .catch(() => undefined);
          }
          if (
            parsed.raw.run.status === 'completed' ||
            parsed.raw.run.status === 'failed'
          ) {
            source.close();
            setConnectionState('closed');
          }
        })
        .catch(() => {
          // Non-fatal during intermediate SSE refresh
        });
    };

    const handleSseMessage = (rawData: string) => {
      if (!active) return;
      try {
        const event = parseRawSseEventData(rawData);
        setStreamState((prev) => applySseEventToState(prev, event).nextState);
        setDetail((prev) => (prev ? applySseEventToRunDetail(prev, event) : prev));

        const discoveredPoId = extractPoIdFromSseEvent(event);
        if (discoveredPoId) {
          fetchPurchaseOrderById(discoveredPoId, controller.signal)
            .then((po) => {
              if (active) setLivePoBalance(po);
            })
            .catch(() => undefined);
        }

        if (event.type === 'run_completed' || event.type === 'run_failed') {
          source.close();
          setConnectionState('closed');
          // Perform one authoritative hydration once terminal run state is persisted.
          setReloadNonce((n) => n + 1);
        }
      } catch {
        // Ignore unparseable SSE event frames
      }
    };

    source.onopen = () => {
      if (active) setConnectionState('live');
    };

    source.addEventListener('stage_started', (ev) => {
      handleSseMessage((ev as MessageEvent<string>).data);
    });
    source.addEventListener('stage_completed', (ev) => {
      handleSseMessage((ev as MessageEvent<string>).data);
    });
    source.addEventListener('run_completed', (ev) => {
      handleSseMessage((ev as MessageEvent<string>).data);
    });
    source.addEventListener('run_failed', (ev) => {
      handleSseMessage((ev as MessageEvent<string>).data);
    });

    source.onerror = () => {
      if (!active) return;
      if (source.readyState === EventSource.CONNECTING) {
        // Browser will automatically reconnect using native Last-Event-ID
        setConnectionState('reconnecting');
        refreshDetailSnapshot();
        return;
      }
      source.close();
      setConnectionState('error');
      refreshDetailSnapshot();
    };

    return () => {
      active = false;
      controller.abort();
      source.close();
      sourceRef.current = null;
    };
  }, [runId, shouldStream, streamAttemptNonce]);

  const retryLoad = useCallback(() => {
    setLoading(true);
    setError(null);
    setDetail(null);
    setStreamState(createInitialLiveStreamState());
    setReloadNonce((n) => n + 1);
  }, []);

  const reconnectStream = useCallback(() => {
    sourceRef.current?.close();
    setConnectionState('connecting');
    // Re-hydrate via GET /api/runs/:id so creating a new EventSource pairs cleanly with persisted backend replay
    setReloadNonce((n) => n + 1);
    setStreamAttemptNonce((n) => n + 1);
  }, []);

  const restartFromRerun = useCallback((rerunRecord: RunRecord) => {
    sourceRef.current?.close();
    sourceRef.current = null;
    setError(null);
    setLivePoBalance(null);
    setStreamState(createInitialLiveStreamState());
    setDetail({
      raw: {
        run: rerunRecord,
        stage_logs: [],
        extracted: null,
        normalised: null,
        vendor_match: null,
        po_match: null,
        rules: null,
      },
      vendorMatch: null,
      poMatch: null,
    });
    setConnectionState('connecting');
    setStreamAttemptNonce((n) => n + 1);
  }, []);

  const clearedByReset =
    resetClearedRun !== null &&
    resetClearedRun.runId === runId &&
    resetClearedRun.resetNonce === resetNonce;

  return {
    detail,
    livePoBalance,
    streamState,
    connectionState,
    loading,
    clearedByReset,
    error,
    retryLoad,
    reconnectStream,
    restartFromRerun,
  };
}
