import {
  ApiErrorSchema,
  AuthLogoutResponseSchema,
  AuthSessionResponseSchema,
  BatchCreateRunsResponseSchema,
  CreatePurchaseOrderResponseSchema,
  CreateRunResponseSchema,
  CreateVendorResponseSchema,
  DeleteVendorResponseSchema,
  DemoResetResponseSchema,
  ExportRunsQuerySchema,
  ExtractPurchaseOrderResponseSchema,
  HealthResponseSchema,
  ListRunsQuerySchema,
  ListRunsResponseSchema,
  MAX_BATCH_UPLOAD_FILES,
  PoMatchResultSchema,
  PurchaseOrdersListResponseSchema,
  PurchaseOrderWithBalanceSchema,
  RunDetailSchema,
  RunStatsSchema,
  SamplesListResponseSchema,
  SettingsResponseSchema,
  UpdateSettingsRequestSchema,
  VendorMatchResultSchema,
  VendorsListResponseSchema,
  type AuthLogoutResponse,
  type AuthSessionResponse,
  type BatchCreateRunsResponse,
  type CreatePurchaseOrderRequest,
  type CreatePurchaseOrderResponse,
  type CreateRunResponse,
  type CreateVendorRequest,
  type CreateVendorResponse,
  type DeleteVendorResponse,
  type DemoResetResponse,
  type ExportRunsQuery,
  type ExtractPurchaseOrderResponse,
  type HealthResponse,
  type ListRunsQuery,
  type ListRunsResponse,
  type PoMatchResult,
  type PurchaseOrdersListResponse,
  type PurchaseOrderWithBalance,
  type RunDetail,
  type RunRecord,
  type RunStats,
  type SamplesListResponse,
  type SettingsMap,
  type UpdatePurchaseOrderRequest,
  type UpdateSettingsRequest,
  type UpdateVendorRequest,
  type VendorMatchResult,
  type VendorsListResponse,
} from '@volt/shared';
import { invalidateResource } from './useAsyncResource';

const ALLOWED_CLIENT_PDF_MIMES = new Set(['', 'application/pdf', 'application/x-pdf']);

/**
 * Validate a single client-selected PDF before attempting network upload.
 * Returns null when valid, or a human-readable error message.
 */
export function validatePdfUploadFile(file: File): string | null {
  const lowerName = file.name.trim().toLowerCase();
  const mime = file.type.trim().toLowerCase();
  if (!lowerName.endsWith('.pdf') || !ALLOWED_CLIENT_PDF_MIMES.has(mime)) {
    return `Only PDF invoice files (.pdf) are supported ("${file.name}").`;
  }
  return null;
}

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
  for (const name of ['__Host-volt_csrf', 'volt_csrf']) {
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

function appendRunFilterParams(
  params: URLSearchParams,
  query: {
    decision?: string;
    status?: string;
    vendor?: string;
    vendorId?: string;
    poId?: string;
    dateFrom?: string;
    dateTo?: string;
    search?: string;
    q?: string;
    sortBy: string;
    sortDir: string;
  },
): void {
  if (query.decision) params.set('decision', query.decision);
  if (query.status) params.set('status', query.status);
  if (query.vendor) params.set('vendor', query.vendor);
  if (query.vendorId) params.set('vendorId', query.vendorId);
  if (query.poId) params.set('poId', query.poId);
  if (query.dateFrom) params.set('dateFrom', query.dateFrom);
  if (query.dateTo) params.set('dateTo', query.dateTo);
  if (query.search) params.set('search', query.search);
  if (query.q) params.set('q', query.q);
  params.set('sortBy', query.sortBy);
  params.set('sortDir', query.sortDir);
}

export function buildRunsListUrl(query: Partial<ListRunsQuery> = {}): string {
  const validated = ListRunsQuerySchema.parse(query);
  const params = new URLSearchParams();
  appendRunFilterParams(params, validated);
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

export const fetchRuns = fetchRunsList;

export function buildRunsExportUrl(query: Partial<ExportRunsQuery> = {}): string {
  const validated = ExportRunsQuerySchema.parse({
    ...query,
    decision: query.decision ?? 'all',
    status: query.status ?? 'all',
  });
  const params = new URLSearchParams();
  appendRunFilterParams(params, validated);
  return `/api/runs/export?${params.toString()}`;
}

function resolveExportFilename(contentDisposition: string | null): string {
  if (contentDisposition) {
    const match = /filename\*?=(?:UTF-8'')?"?([^";\r\n]+)"?/i.exec(contentDisposition);
    if (match?.[1]) {
      return match[1].trim();
    }
  }
  const dateStamp = new Date().toISOString().slice(0, 10);
  return `volt-runs-export-${dateStamp}.csv`;
}

/**
 * Download filtered runs as an ERP-ready CSV spreadsheet from GET /api/runs/export.
 */
export async function exportRunsCsv(
  query: Partial<ExportRunsQuery> = {},
  signal?: AbortSignal,
): Promise<{ filename: string }> {
  const url = buildRunsExportUrl(query);
  const res = await fetch(url, { signal, credentials: 'same-origin' });
  if (!res.ok) {
    notifyUnauthorizedIfProtected(url, res.status);
    throw parseApiErrorPayload(res.status, await res.text());
  }

  const blob = await res.blob();
  const filename = resolveExportFilename(res.headers.get('Content-Disposition'));
  if (typeof document !== 'undefined' && typeof URL.createObjectURL === 'function') {
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => {
      URL.revokeObjectURL(objectUrl);
    }, 1000);
  }
  return { filename };
}

export async function rerunInvoiceRun(
  runId: string,
  signal?: AbortSignal,
): Promise<RunRecord> {
  const response = await fetchTypedJson(
    `/api/runs/${encodeURIComponent(runId)}/rerun`,
    CreateRunResponseSchema,
    { method: 'POST', signal },
  );
  invalidateResource('runs');
  invalidateResource('dashboard');
  return response.run;
}

export async function fetchSettings(signal?: AbortSignal): Promise<SettingsMap> {
  const response = await fetchTypedJson('/api/settings', SettingsResponseSchema, { signal });
  return response.settings;
}

export async function updateSettings(
  payload: UpdateSettingsRequest,
  signal?: AbortSignal,
): Promise<SettingsMap> {
  const validated = UpdateSettingsRequestSchema.parse(payload);
  const response = await fetchTypedJson('/api/settings', SettingsResponseSchema, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(validated),
    signal,
  });
  invalidateResource('settings');
  return response.settings;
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

export async function submitSampleRun(
  sampleIdOrFilename: string,
  signal?: AbortSignal,
): Promise<CreateRunResponse> {
  const response = await fetchTypedJson('/api/runs', CreateRunResponseSchema, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sample: sampleIdOrFilename }),
    signal,
  });
  invalidateResource('runs');
  invalidateResource('dashboard');
  return response;
}

interface UploadFormDataConfig<T> {
  url: string;
  buildFormData: () => FormData;
  parser: { parse: (val: unknown) => T };
  onProgress?: (percent: number) => void;
  abortCode: string;
  abortMessage: string;
  networkMessage: string;
  invalidResponseMessage: string;
  signal?: AbortSignal;
}

function uploadFormDataWithProgress<T>(
  config: UploadFormDataConfig<T>,
): { promise: Promise<T>; abort: () => void } {
  const xhr = new XMLHttpRequest();

  const cleanupSignal = () => {
    config.signal?.removeEventListener('abort', handleAbortSignal);
  };
  const handleAbortSignal = () => {
    xhr.abort();
  };

  if (config.signal) {
    if (config.signal.aborted) {
      return {
        promise: Promise.reject(new ApiClientError(0, config.abortCode, config.abortMessage)),
        abort: () => undefined,
      };
    }
    config.signal.addEventListener('abort', handleAbortSignal, { once: true });
  }

  const promise = new Promise<T>((resolve, reject) => {
    xhr.open('POST', config.url);
    applyCsrfHeaderToXhr(xhr);

    xhr.upload.onprogress = (event) => {
      if (!config.onProgress) return;
      if (event.lengthComputable && event.total > 0) {
        const pct = Math.min(100, Math.round((event.loaded / event.total) * 100));
        config.onProgress(pct);
      }
    };

    xhr.onload = () => {
      cleanupSignal();
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          const json: unknown = JSON.parse(xhr.responseText);
          resolve(config.parser.parse(json));
        } catch {
          reject(
            new ApiClientError(xhr.status, 'INVALID_RESPONSE', config.invalidResponseMessage),
          );
        }
        return;
      }
      notifyUnauthorizedIfProtected(config.url, xhr.status);
      reject(parseApiErrorPayload(xhr.status, xhr.responseText));
    };

    xhr.onerror = () => {
      cleanupSignal();
      reject(new ApiClientError(0, 'NETWORK_ERROR', config.networkMessage));
    };

    xhr.onabort = () => {
      cleanupSignal();
      reject(new ApiClientError(0, config.abortCode, config.abortMessage));
    };

    xhr.send(config.buildFormData());
  });

  return {
    promise,
    abort: () => xhr.abort(),
  };
}

/**
 * Upload a PDF invoice using XMLHttpRequest so real outgoing byte progress can be reported.
 */
export function uploadPdfInvoice(
  file: File,
  onProgress?: (percent: number) => void,
): { promise: Promise<CreateRunResponse>; abort: () => void } {
  const upload = uploadFormDataWithProgress({
    url: '/api/runs',
    buildFormData: () => {
      const formData = new FormData();
      formData.append('file', file);
      return formData;
    },
    parser: CreateRunResponseSchema,
    onProgress,
    abortCode: 'UPLOAD_ABORTED',
    abortMessage: 'Upload was cancelled',
    networkMessage: 'Network failure while uploading PDF',
    invalidResponseMessage: 'Server returned an unexpected response payload',
  });

  return {
    promise: upload.promise.then((res) => {
      invalidateResource('runs');
      invalidateResource('dashboard');
      return res;
    }),
    abort: upload.abort,
  };
}

/**
 * Validate and upload 1..MAX_BATCH_UPLOAD_FILES PDFs to POST /api/runs/batch.
 */
export function uploadInvoiceBatch(
  files: ReadonlyArray<File>,
  onProgress?: (percent: number) => void,
  signal?: AbortSignal,
): Promise<BatchCreateRunsResponse> {
  if (files.length === 0) {
    return Promise.reject(
      new ApiClientError(400, 'VALIDATION_ERROR', 'Please select at least one PDF invoice file.'),
    );
  }
  if (files.length > MAX_BATCH_UPLOAD_FILES) {
    return Promise.reject(
      new ApiClientError(
        400,
        'BATCH_LIMIT_EXCEEDED',
        `You can upload up to ${String(MAX_BATCH_UPLOAD_FILES)} PDF files in a single batch.`,
      ),
    );
  }
  for (const file of files) {
    const fileError = validatePdfUploadFile(file);
    if (fileError) {
      return Promise.reject(new ApiClientError(400, 'INVALID_FILE_TYPE', fileError));
    }
  }

  return uploadFormDataWithProgress({
    url: '/api/runs/batch',
    buildFormData: () => {
      const formData = new FormData();
      for (const file of files) {
        formData.append('files', file);
      }
      return formData;
    },
    parser: BatchCreateRunsResponseSchema,
    onProgress,
    abortCode: 'UPLOAD_ABORTED',
    abortMessage: 'Batch upload was cancelled',
    networkMessage: 'Network failure while uploading invoice batch',
    invalidResponseMessage: 'Server returned an unexpected batch upload payload',
    signal,
  }).promise.then((res) => {
    invalidateResource('runs');
    invalidateResource('dashboard');
    return res;
  });
}

export async function resetDemoDataRequest(
  bearerToken?: string,
  signal?: AbortSignal,
): Promise<DemoResetResponse> {
  const headers: Record<string, string> = {};
  const trimmedToken = bearerToken?.trim();
  if (trimmedToken) {
    headers.Authorization = `Bearer ${trimmedToken}`;
  }
  const response = await fetchTypedJson('/api/demo/reset', DemoResetResponseSchema, {
    method: 'POST',
    headers,
    signal,
  });
  invalidateResource();
  return response;
}

export function getRunPdfUrl(runId: string): string {
  return `/api/runs/${encodeURIComponent(runId)}/file`;
}

export function getRunEventsUrl(runId: string): string {
  return `/api/runs/${encodeURIComponent(runId)}/events`;
}

export async function createVendor(
  payload: CreateVendorRequest,
  signal?: AbortSignal,
): Promise<CreateVendorResponse> {
  const response = await fetchTypedJson('/api/vendors', CreateVendorResponseSchema, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });
  invalidateResource('vendors');
  return response;
}

export async function updateVendor(
  vendorId: string,
  payload: UpdateVendorRequest,
  signal?: AbortSignal,
): Promise<CreateVendorResponse> {
  const response = await fetchTypedJson(
    `/api/vendors/${encodeURIComponent(vendorId)}`,
    CreateVendorResponseSchema,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal,
    },
  );
  invalidateResource('vendors');
  return response;
}

export async function deleteVendor(
  vendorId: string,
  signal?: AbortSignal,
): Promise<DeleteVendorResponse> {
  const response = await fetchTypedJson(
    `/api/vendors/${encodeURIComponent(vendorId)}`,
    DeleteVendorResponseSchema,
    {
      method: 'DELETE',
      signal,
    },
  );
  invalidateResource('vendors');
  return response;
}

/**
 * Upload a PO PDF to POST /api/purchase-orders/extract with real upload progress and abort support.
 */
export function extractPurchaseOrderPdf(
  file: File,
  onUploadProgress?: (percent: number) => void,
): { promise: Promise<ExtractPurchaseOrderResponse>; abort: () => void } {
  return uploadFormDataWithProgress({
    url: '/api/purchase-orders/extract',
    buildFormData: () => {
      const formData = new FormData();
      formData.append('file', file);
      return formData;
    },
    parser: ExtractPurchaseOrderResponseSchema,
    onProgress: onUploadProgress,
    abortCode: 'EXTRACTION_ABORTED',
    abortMessage: 'Purchase order extraction was cancelled',
    networkMessage: 'Network failure while reading purchase order PDF',
    invalidResponseMessage: 'Server returned an unexpected extraction response',
  });
}

export async function createPurchaseOrder(
  payload: CreatePurchaseOrderRequest,
  signal?: AbortSignal,
): Promise<CreatePurchaseOrderResponse> {
  const response = await fetchTypedJson('/api/purchase-orders', CreatePurchaseOrderResponseSchema, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });
  invalidateResource('purchase-orders');
  invalidateResource('dashboard');
  return response;
}

export async function updatePurchaseOrder(
  poId: string,
  payload: UpdatePurchaseOrderRequest,
  signal?: AbortSignal,
): Promise<CreatePurchaseOrderResponse> {
  const response = await fetchTypedJson(
    `/api/purchase-orders/${encodeURIComponent(poId)}`,
    CreatePurchaseOrderResponseSchema,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal,
    },
  );
  invalidateResource('purchase-orders');
  invalidateResource('dashboard');
  return response;
}
