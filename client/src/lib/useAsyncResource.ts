import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiClientError } from './api';

export interface AsyncResourceState<T> {
  data: T | null;
  error: { code?: string; message: string } | null;
  reload: () => void;
}

export interface UseAsyncResourceOptions {
  cacheKey?: string | ReadonlyArray<string>;
}

type InvalidationListener = () => void;
const listenersByKey = new Map<string, Set<InvalidationListener>>();
const globalListeners = new Set<InvalidationListener>();

function normalizeCacheKeys(cacheKey?: string | ReadonlyArray<string>): string[] {
  if (!cacheKey) return [];
  if (Array.isArray(cacheKey)) {
    return cacheKey.filter((item): item is string => typeof item === 'string' && item.length > 0);
  }
  return typeof cacheKey === 'string' && cacheKey.length > 0 ? [cacheKey] : [];
}

/**
 * Subscribe a callback to invalidations for one or more resource cache keys.
 * Global invalidations (invalidateResource() with no key) notify all subscribers.
 */
export function subscribeResourceInvalidation(
  cacheKey: string | ReadonlyArray<string> | undefined,
  listener: InvalidationListener,
): () => void {
  const keys = normalizeCacheKeys(cacheKey);
  if (keys.length === 0 || keys.includes('*')) {
    globalListeners.add(listener);
    return () => {
      globalListeners.delete(listener);
    };
  }

  for (const key of keys) {
    let bucket = listenersByKey.get(key);
    if (!bucket) {
      bucket = new Set();
      listenersByKey.set(key, bucket);
    }
    bucket.add(listener);
  }

  return () => {
    for (const key of keys) {
      const bucket = listenersByKey.get(key);
      if (!bucket) continue;
      bucket.delete(listener);
      if (bucket.size === 0) {
        listenersByKey.delete(key);
      }
    }
  };
}

/**
 * Notify active subscribers to refetch. Calling without arguments invalidates every active key.
 */
export function invalidateResource(key?: string): void {
  const targets = new Set<InvalidationListener>();
  if (!key || key === '*') {
    for (const bucket of listenersByKey.values()) {
      for (const listener of bucket) {
        targets.add(listener);
      }
    }
    for (const listener of globalListeners) {
      targets.add(listener);
    }
  } else {
    const bucket = listenersByKey.get(key);
    if (bucket) {
      for (const listener of bucket) {
        targets.add(listener);
      }
    }
    for (const listener of globalListeners) {
      targets.add(listener);
    }
  }

  for (const listener of targets) {
    listener();
  }
}

/**
 * React hook helper to invoke a callback whenever the given cacheKey is invalidated.
 */
export function useResourceInvalidation(
  cacheKey: string | ReadonlyArray<string> | undefined,
  onInvalidate: () => void,
): void {
  const callbackRef = useRef(onInvalidate);
  useEffect(() => {
    callbackRef.current = onInvalidate;
  }, [onInvalidate]);

  const serializedKey = normalizeCacheKeys(cacheKey).join('|');
  useEffect(() => {
    if (!serializedKey) return;
    const keys = serializedKey.split('|');
    return subscribeResourceInvalidation(keys, () => {
      callbackRef.current();
    });
  }, [serializedKey]);
}

/**
 * Fetch an abort-safe resource tied to caller dependencies and reactive cross-view cache invalidations.
 */
export function useAsyncResource<T>(
  loader: (signal: AbortSignal) => Promise<T>,
  fallbackMessage: string,
  resetNonce: number,
  options?: UseAsyncResourceOptions,
): AsyncResourceState<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<{ code?: string; message: string } | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  const reload = useCallback(() => {
    setError(null);
    setReloadNonce((n) => n + 1);
  }, []);

  useResourceInvalidation(options?.cacheKey, reload);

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
