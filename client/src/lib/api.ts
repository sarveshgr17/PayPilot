import {
  ApiErrorSchema,
  AuthLogoutResponseSchema,
  AuthSessionResponseSchema,
  CreatePurchaseOrderResponseSchema,
  CreateRunResponseSchema,
  CreateVendorResponseSchema,
  DemoResetResponseSchema,
  ExtractPurchaseOrderResponseSchema,
  HealthResponseSchema,
  ListRunsQuerySchema,
  ListRunsResponseSchema,
  PoMatchResultSchema,
  PurchaseOrdersListResponseSchema,
  PurchaseOrderWithBalanceSchema,
  RunDetailSchema,
  RunStatsSchema,
  SamplesListResponseSchema,
  VendorMatchResultSchema,
  VendorsListResponseSchema,
  type AuthLogoutResponse,
  type AuthSessionResponse,
  type CreatePurchaseOrderRequest,
  type CreatePurchaseOrderResponse,
  type CreateRunResponse,
  type CreateVendorRequest,
  type CreateVendorResponse,
  type DemoResetResponse,
  type ExtractPurchaseOrderResponse,
  type HealthResponse,
  type ListRunsQuery,
  type ListRunsResponse,
  type PoMatchResult,
  type PurchaseOrdersListResponse,
  type PurchaseOrderWithBalance,
  type RunDetail,
  type RunStats,
  type SamplesListResponse,
  type VendorMatchResult,
  type VendorsListResponse,
} from '@paypilot/shared';

let inMemoryCsrfToken: string | null = null;
let unauthorizedHandler: (() => void) | null = null;

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

export function getActiveCsrfToken(): string | null {
  return inMemoryCsrfToken;
}

export function setActiveCsrfToken(token: string | null): void {
  inMemoryCsrfToken = token;
}

function readCsrfCookieFallback(): string | null {
  if (typeof document === 'undefined' || !document.cookie) {
    return null;
  }
  const pairs = document.cookie.split(';');
  for (const name of ['__Host-paypilot_csrf', 'paypilot_csrf']) {
    for (const pair of pairs) {
      const eq = pair.indexOf('=');
      if (eq <= 0) continue;
      if (pair.slice(0, eq).trim() === name) {
        try {
          const decoded = decodeURIComponent(pair.slice(eq + 1).trim());
          if (decoded) return decoded;
        } catch {
          // Ignore malformed cookie segment
        }
      }
    }
  }
  return null;
}

function resolveCsrfTokenForMutation(): string | null {
  return inMemoryCsrfToken ?? readCsrfCookieFallback();
}

function applyCsrfHeaderToXhr(xhr: XMLHttpRequest): void {
  const token = resolveCsrfTokenForMutation();
  if (token) {
    xhr.setRequestHeader('X-CSRF-Token', token);
  }
}

function notifyUnauthorizedIfProtected(url: string, status: number): void {
  // Never tear down the active UI session when POST /api/demo/reset returns 401:
  // AppShell handles protected resets inline by prompting for the administrator reset secret.
  if (status === 401 && !url.startsWith('/api/auth/') && url !== '/api/demo/reset') {
    inMemoryCsrfToken = null;
    unauthorizedHandler?.();
  }
}

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export interface ParsedRunDetail {
  raw: RunDetail;
  vendorMatch: VendorMatchResult | null;
  poMatch: PoMatchResult | null;
}

export function parseApiErrorPayload(status: number, rawBody: string): ApiClientError {
  if (rawBody.trim().length > 0) {
    try {
      const json: unknown = JSON.parse(rawBody);
      const parsed = ApiErrorSchema.safeParse(json);
      if (parsed.success) {
        return new ApiClientError(
          status,
          parsed.data.error.code,
          parsed.data.error.message,
          parsed.data.error.details,
        );
      }
    } catch {
      // Fall back to generic message when error body is not JSON
    }
  }
  return new ApiClientError(
    status,
    `HTTP_${String(status)}`,
    `Request failed with HTTP ${String(status)}`,
  );
}

export function parseRunDetailPayload(rawJson: unknown): ParsedRunDetail {
  const detail = RunDetailSchema.parse(rawJson);
  const vendorParsed =
    detail.vendor_match !== null
      ? VendorMatchResultSchema.safeParse(detail.vendor_match)
      : null;
  const poParsed =
    detail.po_match !== null
      ? PoMatchResultSchema.safeParse(detail.po_match)
      : null;

  return {
    raw: detail,
    vendorMatch: vendorParsed?.success ? vendorParsed.data : null,
    poMatch: poParsed?.success ? poParsed.data : null,
  };
}

async function fetchTypedJson<T>(
  url: string,
  parser: { parse: (val: unknown) => T },
  init: RequestInit = {},
): Promise<T> {
  const method = (init.method ?? 'GET').toUpperCase();
  const headers = new Headers(init.headers);
  if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
    const csrfToken = resolveCsrfTokenForMutation();
    if (csrfToken && !headers.has('X-CSRF-Token')) {
      headers.set('X-CSRF-Token', csrfToken);
    }
  }

  const res = await fetch(url, {
    ...init,
    credentials: 'same-origin',
    headers,
  });
  const text = await res.text();
  if (!res.ok) {
    notifyUnauthorizedIfProtected(url, res.status);
    throw parseApiErrorPayload(res.status, text);
  }
  const json: unknown = text.length > 0 ? JSON.parse(text) : {};
  return parser.parse(json);
}

export async function fetchAuthSession(signal?: AbortSignal): Promise<AuthSessionResponse> {
  const session = await fetchTypedJson('/api/auth/session', AuthSessionResponseSchema, { signal });
  setActiveCsrfToken(session.csrf_token);
  return session;
}

export async function loginWithSecret(
  secret: string,
  signal?: AbortSignal,
): Promise<AuthSessionResponse> {
  const session = await fetchTypedJson('/api/auth/login', AuthSessionResponseSchema, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ secret }),
    signal,
  });
  setActiveCsrfToken(session.csrf_token);
  return session;
}

export async function logoutSession(signal?: AbortSignal): Promise<AuthLogoutResponse> {
  const result = await fetchTypedJson('/api/auth/logout', AuthLogoutResponseSchema, {
    method: 'POST',
    signal,
  });
  setActiveCsrfToken(null);
  return result;
}

export function fetchHealth(signal?: AbortSignal): Promise<HealthResponse> {
  return fetchTypedJson('/api/health', HealthResponseSchema, { signal });
}

export function fetchStats(signal?: AbortSignal): Promise<RunStats> {
  return fetchTypedJson('/api/stats', RunStatsSchema, { signal });
}

export function fetchVendors(signal?: AbortSignal): Promise<VendorsListResponse> {
  return fetchTypedJson('/api/vendors', VendorsListResponseSchema, { signal });
}

export function fetchPurchaseOrders(
  signal?: AbortSignal,
): Promise<PurchaseOrdersListResponse> {
  return fetchTypedJson('/api/purchase-orders', PurchaseOrdersListResponseSchema, {
    signal,
  });
}

export function fetchPurchaseOrderById(
  poId: string,
  signal?: AbortSignal,
): Promise<PurchaseOrderWithBalance> {
  return fetchTypedJson(
    `/api/purchase-orders/${encodeURIComponent(poId)}`,
    PurchaseOrderWithBalanceSchema,
    { signal },
  );
}

export function fetchSamples(signal?: AbortSignal): Promise<SamplesListResponse> {
  return fetchTypedJson('/api/samples', SamplesListResponseSchema, { signal });
}

export function buildRunsListUrl(query: Partial<ListRunsQuery> = {}): string {
  const validated = ListRunsQuerySchema.parse(query);
  const params = new URLSearchParams();
  if (validated.decision) params.set('decision', validated.decision);
  if (validated.status) params.set('status', validated.status);
  if (validated.vendor) params.set('vendor', validated.vendor);
  if (validated.dateFrom) params.set('dateFrom', validated.dateFrom);
  if (validated.dateTo) params.set('dateTo', validated.dateTo);
  if (validated.search) params.set('search', validated.search);
  params.set('page', String(validated.page));
  params.set('pageSize', String(validated.pageSize));
  return `/api/runs?${params.toString()}`;
}

export function fetchRunsList(
  query: Partial<ListRunsQuery> = {},
  signal?: AbortSignal,
): Promise<ListRunsResponse> {
  return fetchTypedJson(buildRunsListUrl(query), ListRunsResponseSchema, { signal });
}

export async function fetchRunDetail(
  runId: string,
  signal?: AbortSignal,
): Promise<ParsedRunDetail> {
  const url = `/api/runs/${encodeURIComponent(runId)}`;
  const res = await fetch(url, { signal, credentials: 'same-origin' });
  const text = await res.text();
  if (!res.ok) {
    notifyUnauthorizedIfProtected(url, res.status);
    throw parseApiErrorPayload(res.status, text);
  }
  const json: unknown = JSON.parse(text);
  return parseRunDetailPayload(json);
}

export function submitSampleRun(
  sampleIdOrFilename: string,
  signal?: AbortSignal,
): Promise<CreateRunResponse> {
  return fetchTypedJson('/api/runs', CreateRunResponseSchema, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sample: sampleIdOrFilename }),
    signal,
  });
}

/**
 * Upload a PDF invoice using XMLHttpRequest so real outgoing byte progress can be reported.
 */
export function uploadPdfInvoice(
  file: File,
  onProgress?: (percent: number) => void,
): { promise: Promise<CreateRunResponse>; abort: () => void } {
  const xhr = new XMLHttpRequest();
  const url = '/api/runs';
  const promise = new Promise<CreateRunResponse>((resolve, reject) => {
    xhr.open('POST', url);
    applyCsrfHeaderToXhr(xhr);

    xhr.upload.onprogress = (event) => {
      if (!onProgress) return;
      if (event.lengthComputable && event.total > 0) {
        const pct = Math.min(100, Math.round((event.loaded / event.total) * 100));
        onProgress(pct);
      }
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          const json: unknown = JSON.parse(xhr.responseText);
          resolve(CreateRunResponseSchema.parse(json));
        } catch {
          reject(
            new ApiClientError(
              xhr.status,
              'INVALID_RESPONSE',
              'Server returned an unexpected response payload',
            ),
          );
        }
        return;
      }
      notifyUnauthorizedIfProtected(url, xhr.status);
      reject(parseApiErrorPayload(xhr.status, xhr.responseText));
    };

    xhr.onerror = () => {
      reject(
        new ApiClientError(0, 'NETWORK_ERROR', 'Network failure while uploading PDF'),
      );
    };

    xhr.onabort = () => {
      reject(new ApiClientError(0, 'UPLOAD_ABORTED', 'Upload was cancelled'));
    };

    const formData = new FormData();
    formData.append('file', file);
    xhr.send(formData);
  });

  return {
    promise,
    abort: () => xhr.abort(),
  };
}

export function resetDemoDataRequest(
  bearerToken?: string,
  signal?: AbortSignal,
): Promise<DemoResetResponse> {
  const headers: Record<string, string> = {};
  const trimmedToken = bearerToken?.trim();
  if (trimmedToken) {
    headers.Authorization = `Bearer ${trimmedToken}`;
  }
  return fetchTypedJson('/api/demo/reset', DemoResetResponseSchema, {
    method: 'POST',
    headers,
    signal,
  });
}

export function getRunPdfUrl(runId: string): string {
  return `/api/runs/${encodeURIComponent(runId)}/file`;
}

export function getRunEventsUrl(runId: string): string {
  return `/api/runs/${encodeURIComponent(runId)}/events`;
}

export function createVendor(
  payload: CreateVendorRequest,
  signal?: AbortSignal,
): Promise<CreateVendorResponse> {
  return fetchTypedJson('/api/vendors', CreateVendorResponseSchema, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });
}

/**
 * Upload a PO PDF to POST /api/purchase-orders/extract with real upload progress and abort support.
 */
export function extractPurchaseOrderPdf(
  file: File,
  onUploadProgress?: (percent: number) => void,
): { promise: Promise<ExtractPurchaseOrderResponse>; abort: () => void } {
  const xhr = new XMLHttpRequest();
  const url = '/api/purchase-orders/extract';
  const promise = new Promise<ExtractPurchaseOrderResponse>((resolve, reject) => {
    xhr.open('POST', url);
    applyCsrfHeaderToXhr(xhr);

    xhr.upload.onprogress = (event) => {
      if (!onUploadProgress) return;
      if (event.lengthComputable && event.total > 0) {
        const pct = Math.min(100, Math.round((event.loaded / event.total) * 100));
        onUploadProgress(pct);
      }
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          const json: unknown = JSON.parse(xhr.responseText);
          resolve(ExtractPurchaseOrderResponseSchema.parse(json));
        } catch {
          reject(
            new ApiClientError(
              xhr.status,
              'INVALID_RESPONSE',
              'Server returned an unexpected extraction response',
            ),
          );
        }
        return;
      }
      notifyUnauthorizedIfProtected(url, xhr.status);
      reject(parseApiErrorPayload(xhr.status, xhr.responseText));
    };

    xhr.onerror = () => {
      reject(
        new ApiClientError(0, 'NETWORK_ERROR', 'Network failure while reading purchase order PDF'),
      );
    };

    xhr.onabort = () => {
      reject(new ApiClientError(0, 'EXTRACTION_ABORTED', 'Purchase order extraction was cancelled'));
    };

    const formData = new FormData();
    formData.append('file', file);
    xhr.send(formData);
  });

  return {
    promise,
    abort: () => xhr.abort(),
  };
}

export function createPurchaseOrder(
  payload: CreatePurchaseOrderRequest,
  signal?: AbortSignal,
): Promise<CreatePurchaseOrderResponse> {
  return fetchTypedJson('/api/purchase-orders', CreatePurchaseOrderResponseSchema, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });
}
