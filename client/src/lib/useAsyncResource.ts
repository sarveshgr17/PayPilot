import { useCallback, useEffect, useState } from 'react';
import { ApiClientError } from './api';

export interface AsyncResourceState<T> {
  data: T | null;
  error: { code?: string; message: string } | null;
  reload: () => void;
}

/**
 * Fetch an abort-safe resource tied to caller dependencies (such as resetNonce).
 */
export function useAsyncResource<T>(
  loader: (signal: AbortSignal) => Promise<T>,
  fallbackMessage: string,
  resetNonce: number,
): AsyncResourceState<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<{ code?: string; message: string } | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  const reload = useCallback(() => {
    setError(null);
    setReloadNonce((n) => n + 1);
  }, []);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();

    loader(controller.signal)
      .then((result) => {
        if (!active) return;
        setData(result);
        setError(null);
      })
      .catch((err: unknown) => {
        if (!active || (err instanceof Error && err.name === 'AbortError')) return;
        if (err instanceof ApiClientError) {
          setError({ code: err.code, message: err.message });
        } else {
          setError({
            message: err instanceof Error ? err.message : fallbackMessage,
          });
        }
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [loader, fallbackMessage, resetNonce, reloadNonce]);

  return { data, error, reload };
}
