import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type FormEvent,
} from 'react';
import type {
  PoPrintedDiscrepancy,
  PurchaseOrderExtractionDraft,
  PurchaseOrderWithBalance,
  Vendor,
} from '@paypilot/shared';
import {
  ApiClientError,
  createPurchaseOrder,
  extractPurchaseOrderPdf,
  fetchVendors,
} from '../../lib/api';
import { formatBytes, formatCents } from '../../lib/format';
import {
  buildCreatePoPayload,
  createPoReviewFormState,
  isIsoDateInPast,
  parseDiscrepancyDetails,
  type PoReviewFormState,
} from '../../lib/reference-forms';
import { ModalDialog } from '../common/ModalDialog';
import { AddVendorModal } from './AddVendorModal';

interface AddPurchaseOrderModalProps {
  open: boolean;
  onClose: () => void;
  onCreated: (po: PurchaseOrderWithBalance) => void;
  onVendorCreated?: (vendor: Vendor) => void;
}

const ALLOWED_CLIENT_MIMES = new Set(['', 'application/pdf', 'application/x-pdf']);

export function AddPurchaseOrderModal({
  open,
  onClose,
  onCreated,
  onVendorCreated,
}: AddPurchaseOrderModalProps) {
  if (!open) return null;
  return (
    <AddPurchaseOrderModalContent
      onClose={onClose}
      onCreated={onCreated}
      onVendorCreated={onVendorCreated}
    />
  );
}

function AddPurchaseOrderModalContent({
  onClose,
  onCreated,
  onVendorCreated,
}: Omit<AddPurchaseOrderModalProps, 'open'>) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<(() => void) | null>(null);

  const [dragActive, setDragActive] = useState(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [extracting, setExtracting] = useState(false);
  const [uploadPct, setUploadPct] = useState(0);
  const [extractError, setExtractError] = useState<{ code?: string; message: string } | null>(
    null,
  );

  const [draft, setDraft] = useState<PurchaseOrderExtractionDraft | null>(null);
  const [form, setForm] = useState<PoReviewFormState | null>(null);
  const [vendors, setVendors] = useState<Vendor[]>([]);
  const [vendorsError, setVendorsError] = useState<string | null>(null);
  const [vendorModalOpen, setVendorModalOpen] = useState(false);
  const [editingPrinted, setEditingPrinted] = useState(false);

  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [discrepancies, setDiscrepancies] = useState<PoPrintedDiscrepancy[]>([]);

  useEffect(() => {
    const controller = new AbortController();
    fetchVendors(controller.signal)
      .then((res) => {
        setVendors(res.items);
      })
      .catch((err: unknown) => {
        if (err instanceof Error && err.name === 'AbortError') return;
        setVendorsError(
          err instanceof Error ? err.message : 'Could not load registered vendors.',
        );
      });

    return () => {
      controller.abort();
      abortRef.current?.();
      abortRef.current = null;
    };
  }, []);

  const startExtraction = async (file: File) => {
    setExtractError(null);
    setSaveError(null);
    setDiscrepancies([]);
    setSelectedFile(file);

    const lowerName = file.name.trim().toLowerCase();
    const mime = file.type.trim().toLowerCase();
    if (!lowerName.endsWith('.pdf') || !ALLOWED_CLIENT_MIMES.has(mime)) {
      setExtractError({
        code: 'INVALID_FILE_TYPE',
        message: 'Only PDF files (.pdf) are supported.',
      });
      return;
    }

    setExtracting(true);
    setUploadPct(0);
    const { promise, abort } = extractPurchaseOrderPdf(file, (pct) => setUploadPct(pct));
    abortRef.current = abort;

    try {
      const response = await promise;
      abortRef.current = null;
      setExtracting(false);
      setUploadPct(100);
      setDraft(response.draft);
      setForm(createPoReviewFormState(response.draft));
    } catch (err) {
      abortRef.current = null;
      setExtracting(false);
      setUploadPct(0);
      if (err instanceof ApiClientError) {
        if (err.code === 'EXTRACTION_ABORTED') {
          setExtractError(null);
          return;
        }
        setExtractError({ code: err.code, message: err.message });
      } else {
        setExtractError({
          message: err instanceof Error ? err.message : 'Could not extract purchase order.',
        });
      }
    }
  };

  const handleCancelExtraction = () => {
    abortRef.current?.();
    abortRef.current = null;
    setExtracting(false);
    setUploadPct(0);
  };

  const handleResetToUpload = () => {
    setDraft(null);
    setForm(null);
    setSaveError(null);
    setDiscrepancies([]);
    setEditingPrinted(false);
    setExtractError(null);
    setSelectedFile(null);
    setUploadPct(0);
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) {
      void startExtraction(file);
    }
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
    if (extracting) return;
    const file = e.dataTransfer.files[0];
    if (file) {
      void startExtraction(file);
    }
  };

  const handleSubmitReview = async (e: FormEvent) => {
    e.preventDefault();
    if (!form || saving) return;

    setSaveError(null);
    setDiscrepancies([]);

    const built = buildCreatePoPayload(form);
    if (!built.ok) {
      setSaveError(built.error);
      return;
    }

    setSaving(true);
    try {
      const result = await createPurchaseOrder(built.payload);
      onCreated(result.purchase_order);
      onClose();
    } catch (err) {
      const parsedDiscrepancies = parseDiscrepancyDetails(err);
      if (parsedDiscrepancies.length > 0) {
        setDiscrepancies(parsedDiscrepancies);
      }
      if (err instanceof ApiClientError) {
        setSaveError(err.message);
      } else {
        setSaveError(
          err instanceof Error ? err.message : 'Could not save purchase order.',
        );
      }
    } finally {
      setSaving(false);
    }
  };

  const expiredWarning = form && isIsoDateInPast(form.validUntil);
  const topVendorSuggestion = draft?.suggestions.suggested_vendors[0] ?? null;

  return (
    <>
      <ModalDialog
        open
        title={draft ? 'Review purchase order' : 'Add purchase order'}
        onClose={onClose}
        size={draft ? 'xl' : 'md'}
        preventClose={extracting || saving || vendorModalOpen}
      >
      {!draft || !form ? (
        <div className="space-y-4">
          <p className="text-xs text-slate-600">
            Upload a purchase order PDF to extract its fields into an editable review form.
            Nothing is saved until you select a vendor and confirm.
          </p>

          <div
            onDragOver={(e) => {
              e.preventDefault();
              if (!extracting) setDragActive(true);
            }}
            onDragLeave={(e) => {
              e.preventDefault();
              setDragActive(false);
            }}
            onDrop={handleDrop}
            className={`flex flex-col items-center justify-center rounded-lg border-2 border-dashed px-5 py-8 text-center transition-colors ${
              dragActive
                ? 'border-indigo-500 bg-indigo-50/50'
                : 'border-slate-300 bg-slate-50/70 hover:border-slate-400'
            }`}
          >
            <p className="text-sm font-medium text-slate-800">
              {extracting
                ? 'Reading the purchase order…'
                : 'Drop a purchase order PDF here'}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              or choose a PDF file from your computer
            </p>

            <input
              ref={inputRef}
              type="file"
              accept=".pdf,application/pdf"
              onChange={handleFileChange}
              disabled={extracting}
              className="sr-only"
              aria-label="Choose purchase order PDF file"
            />

            <div className="mt-4 flex items-center gap-2">
              <button
                type="button"
                disabled={extracting}
                onClick={() => inputRef.current?.click()}
                className="rounded-md bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600"
              >
                {extracting ? 'Reading the purchase order…' : 'Choose PDF file'}
              </button>

              {extracting ? (
                <button
                  type="button"
                  onClick={handleCancelExtraction}
                  className="rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600"
                >
                  Cancel
                </button>
              ) : null}
            </div>
          </div>

          {extracting && selectedFile ? (
            <div
              role="status"
              aria-live="polite"
              className="rounded-md border border-slate-200 bg-slate-50 p-3"
            >
              <div className="mb-1.5 flex items-center justify-between text-xs">
                <span className="truncate font-medium text-slate-700">
                  {selectedFile.name} ({formatBytes(selectedFile.size)})
                </span>
                <span className="font-mono text-indigo-700">
                  {uploadPct < 100 ? `${String(uploadPct)}%` : 'Extracting…'}
                </span>
              </div>
              <progress
                className="paypilot-progress paypilot-progress-brand"
                value={uploadPct}
                max={100}
                aria-label="Purchase order upload and extraction progress"
              />
            </div>
          ) : null}

          {extractError ? (
            <div
              role="alert"
              className="rounded-md border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-900"
            >
              <div className="flex items-center gap-2 font-semibold">
                <span>Could not read PDF</span>
                {extractError.code ? (
                  <span className="rounded bg-rose-100 px-1.5 py-0.5 font-mono text-[11px] text-rose-800">
                    {extractError.code}
                  </span>
                ) : null}
              </div>
              <p className="mt-0.5 text-rose-800">{extractError.message}</p>
            </div>
          ) : null}

          <div className="flex justify-end border-t border-slate-200 pt-3">
            <button
              type="button"
              disabled={extracting}
              onClick={onClose}
              className="rounded-md border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              Close
            </button>
          </div>
        </div>
      ) : (
        <form onSubmit={(e) => void handleSubmitReview(e)} className="space-y-5" noValidate>
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs text-slate-600">
            <span>
              Extracted from <strong className="text-slate-900">{draft.file_name}</strong> (
              {String(draft.page_count)} {draft.page_count === 1 ? 'page' : 'pages'})
            </span>
            <button
              type="button"
              disabled={saving}
              onClick={handleResetToUpload}
              className="font-medium text-indigo-700 hover:text-indigo-900 disabled:opacity-50"
            >
              Upload another PDF
            </button>
          </div>

          {draft.warnings.length > 0 ? (
            <div
              role="alert"
              className="rounded-md border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-950"
            >
              {draft.warnings.map((w) => (
                <p key={w}>{w}</p>
              ))}
            </div>
          ) : null}

          {vendorsError ? (
            <div
              role="alert"
              className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800"
            >
              {vendorsError}
            </div>
          ) : null}

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <div>
              <label
                htmlFor="po-ref-input"
                className="block text-xs font-medium text-slate-700"
              >
                PO reference <span className="text-rose-600">*</span>
              </label>
              <input
                id="po-ref-input"
                type="text"
                value={form.poReference}
                disabled={saving}
                onChange={(e) =>
                  setForm((prev) => (prev ? { ...prev, poReference: e.target.value } : prev))
                }
                placeholder="e.g. PO-2026-3501"
                className="mt-1 w-full rounded-md border border-slate-300 px-3 py-1.5 font-mono text-xs text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500"
              />
              <p className="mt-1 text-[11px] text-slate-500">
                Printed: {draft.extracted.po_reference.value ?? 'Not printed'}
              </p>
            </div>

            <div className="sm:col-span-2 lg:col-span-2">
              <label
                htmlFor="po-vendor-select"
                className="block text-xs font-medium text-slate-700"
              >
                Registered vendor <span className="text-rose-600">*</span>
              </label>
              <select
                id="po-vendor-select"
                value={form.vendorId}
                disabled={saving}
                onChange={(e) =>
                  setForm((prev) => (prev ? { ...prev, vendorId: e.target.value } : prev))
                }
                className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500"
              >
                <option value="">Select a registered vendor…</option>
                {vendors.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name} ({v.id} · {v.status})
                  </option>
                ))}
              </select>
              <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                <span>
                  Printed supplier: {draft.extracted.supplier_name.value ?? 'Not printed'}
                  {topVendorSuggestion
                    ? ` · Suggested match: ${topVendorSuggestion.vendor_name} (${String(Math.round(topVendorSuggestion.score * 100))}%)`
                    : ''}
                </span>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => setVendorModalOpen(true)}
                  className="font-medium text-indigo-700 hover:text-indigo-900 disabled:opacity-50"
                >
                  Supplier missing? Add vendor →
                </button>
              </div>
            </div>

            <div>
              <label
                htmlFor="po-currency-select"
                className="block text-xs font-medium text-slate-700"
              >
                Currency <span className="text-rose-600">*</span>
              </label>
              <select
                id="po-currency-select"
                value={form.currency}
                disabled={saving}
                onChange={(e) =>
                  setForm((prev) => (prev ? { ...prev, currency: e.target.value } : prev))
                }
                className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500"
              >
                <option value="">Confirm currency…</option>
                <option value="USD">USD ($)</option>
              </select>
              <p className="mt-1 text-[11px] text-slate-500">
                Printed: {draft.extracted.currency.value ?? 'Not printed'}
              </p>
            </div>

            <div>
              <label
                htmlFor="po-valid-from-input"
                className="block text-xs font-medium text-slate-700"
              >
                Valid from <span className="text-rose-600">*</span>
              </label>
              <input
                id="po-valid-from-input"
                type="date"
                value={form.validFrom}
                disabled={saving}
                onChange={(e) =>
                  setForm((prev) => (prev ? { ...prev, validFrom: e.target.value } : prev))
                }
                className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500"
              />
              <p
                className={`mt-1 text-[11px] ${
                  draft.suggestions.valid_from_ambiguous
                    ? 'font-medium text-amber-800'
                    : 'text-slate-500'
                }`}
              >
                Printed: {draft.extracted.valid_from.value ?? 'Not printed'}
                {draft.suggestions.valid_from_ambiguous
                  ? ' (ambiguous format — select YYYY-MM-DD)'
                  : ''}
              </p>
            </div>

            <div>
              <label
                htmlFor="po-valid-until-input"
                className="block text-xs font-medium text-slate-700"
              >
                Valid until <span className="text-rose-600">*</span>
              </label>
              <input
                id="po-valid-until-input"
                type="date"
                value={form.validUntil}
                disabled={saving}
                onChange={(e) =>
                  setForm((prev) => (prev ? { ...prev, validUntil: e.target.value } : prev))
                }
                className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500"
              />
              <p
                className={`mt-1 text-[11px] ${
                  draft.suggestions.valid_until_ambiguous
                    ? 'font-medium text-amber-800'
                    : 'text-slate-500'
                }`}
              >
                Printed: {draft.extracted.valid_until.value ?? 'Not printed'}
                {draft.suggestions.valid_until_ambiguous
                  ? ' (ambiguous format — select YYYY-MM-DD)'
                  : ''}
              </p>
              {expiredWarning ? (
                <p className="mt-0.5 text-[11px] font-medium text-amber-800">
                  Date is in the past; PO will be treated as expired.
                </p>
              ) : null}
            </div>

            <div>
              <label
                htmlFor="po-status-select"
                className="block text-xs font-medium text-slate-700"
              >
                Status
              </label>
              <select
                id="po-status-select"
                value={form.status}
                disabled={saving}
                onChange={(e) =>
                  setForm((prev) =>
                    prev
                      ? { ...prev, status: e.target.value === 'closed' ? 'closed' : 'open' }
                      : prev,
                  )
                }
                className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500"
              >
                <option value="open">Open</option>
                <option value="closed">Closed</option>
              </select>
            </div>
          </div>

          {/* Line items */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold text-slate-900">
                Line items ({String(form.lineItems.length)})
              </h3>
              <button
                type="button"
                disabled={saving || form.lineItems.length >= 100}
                onClick={() =>
                  setForm((prev) =>
                    prev
                      ? {
                          ...prev,
                          lineItems: [
                            ...prev.lineItems,
                            {
                              key: `line-new-${String(prev.lineItems.length + 1)}-${String(Date.now())}`,
                              description: '',
                              quantity: '',
                              unitPrice: '',
                              printedAmount: null,
                            },
                          ],
                        }
                      : prev,
                  )
                }
                className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40"
              >
                + Add line
              </button>
            </div>

            <div className="overflow-x-auto rounded-md border border-slate-200">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-500">
                    <th className="px-2.5 py-2">#</th>
                    <th className="px-2.5 py-2">Description</th>
                    <th className="px-2.5 py-2 w-28">Quantity</th>
                    <th className="px-2.5 py-2 w-32">Unit price ($)</th>
                    <th className="px-2.5 py-2 w-28 text-right">Printed amount</th>
                    <th className="px-2.5 py-2 w-16 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {form.lineItems.map((line, index) => {
                    const rawPrinted = line.rawPrinted;
                    return (
                      <tr key={line.key} className="align-top">
                        <td className="px-2.5 py-2 font-mono text-slate-500">
                          {String(index + 1)}
                        </td>
                        <td className="px-2.5 py-2">
                          <input
                            type="text"
                            aria-label={`Line ${String(index + 1)} description`}
                            value={line.description}
                            disabled={saving}
                            onChange={(e) =>
                              setForm((prev) => {
                                if (!prev) return prev;
                                const next = [...prev.lineItems];
                                const cur = next[index];
                                if (cur) next[index] = { ...cur, description: e.target.value };
                                return { ...prev, lineItems: next };
                              })
                            }
                            maxLength={500}
                            className="w-full rounded border border-slate-300 px-2 py-1 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
                          />
                        </td>
                        <td className="px-2.5 py-2">
                          <input
                            type="text"
                            aria-label={`Line ${String(index + 1)} quantity`}
                            value={line.quantity}
                            disabled={saving}
                            onChange={(e) =>
                              setForm((prev) => {
                                if (!prev) return prev;
                                const next = [...prev.lineItems];
                                const cur = next[index];
                                if (cur) next[index] = { ...cur, quantity: e.target.value };
                                return { ...prev, lineItems: next };
                              })
                            }
                            placeholder="e.g. 10"
                            className="w-full rounded border border-slate-300 px-2 py-1 font-mono text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
                          />
                          {rawPrinted?.quantity ? (
                            <p className="mt-0.5 text-[10px] text-slate-400">
                              Printed: {rawPrinted.quantity}
                            </p>
                          ) : null}
                        </td>
                        <td className="px-2.5 py-2">
                          <input
                            type="text"
                            aria-label={`Line ${String(index + 1)} unit price`}
                            value={line.unitPrice}
                            disabled={saving}
                            onChange={(e) =>
                              setForm((prev) => {
                                if (!prev) return prev;
                                const next = [...prev.lineItems];
                                const cur = next[index];
                                if (cur) next[index] = { ...cur, unitPrice: e.target.value };
                                return { ...prev, lineItems: next };
                              })
                            }
                            placeholder="e.g. 120.00"
                            className="w-full rounded border border-slate-300 px-2 py-1 font-mono text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
                          />
                          {rawPrinted?.unitPrice ? (
                            <p className="mt-0.5 text-[10px] text-slate-400">
                              Printed: {rawPrinted.unitPrice}
                            </p>
                          ) : null}
                        </td>
                        <td className="px-2.5 py-2 text-right font-mono text-slate-600">
                          {editingPrinted ? (
                            <input
                              type="text"
                              aria-label={`Line ${String(index + 1)} printed amount`}
                              value={line.printedAmount ?? ''}
                              disabled={saving}
                              onChange={(e) =>
                                setForm((prev) => {
                                  if (!prev) return prev;
                                  const next = [...prev.lineItems];
                                  const cur = next[index];
                                  if (cur) {
                                    next[index] = { ...cur, printedAmount: e.target.value };
                                  }
                                  return { ...prev, lineItems: next };
                                })
                              }
                              placeholder="Optional"
                              className="w-full rounded border border-slate-300 px-2 py-1 text-right font-mono text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
                            />
                          ) : (
                            rawPrinted?.amount ?? line.printedAmount ?? '—'
                          )}
                        </td>
                        <td className="px-2.5 py-2 text-right">
                          <button
                            type="button"
                            disabled={saving || form.lineItems.length <= 1}
                            onClick={() =>
                              setForm((prev) =>
                                prev
                                  ? {
                                      ...prev,
                                      lineItems: prev.lineItems.filter((_, i) => i !== index),
                                    }
                                  : prev,
                              )
                            }
                            className="rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-40"
                          >
                            Remove
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Tax & Printed Totals Reference */}
          <div className="grid gap-4 rounded-md border border-slate-200 bg-slate-50/70 p-4 sm:grid-cols-2">
            <div>
              <label
                htmlFor="po-tax-input"
                className="block text-xs font-medium text-slate-700"
              >
                Tax amount ($) <span className="text-rose-600">*</span>
              </label>
              <input
                id="po-tax-input"
                type="text"
                value={form.taxAmount}
                disabled={saving}
                onChange={(e) =>
                  setForm((prev) => (prev ? { ...prev, taxAmount: e.target.value } : prev))
                }
                placeholder="Enter tax (e.g. 0.00)"
                className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500"
              />
              <p className="mt-1 text-[11px] text-slate-500">
                Printed: {draft.extracted.tax_amount.value ?? 'Not printed'}
              </p>

              <label className="mt-3 flex items-start gap-2 text-xs text-slate-800">
                <input
                  type="checkbox"
                  checked={form.confirmTax}
                  disabled={saving}
                  onChange={(e) =>
                    setForm((prev) =>
                      prev ? { ...prev, confirmTax: e.target.checked } : prev,
                    )
                  }
                  className="mt-0.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                />
                <span>
                  I confirm this tax amount (required, including $0.00 when no tax applies).
                </span>
              </label>
            </div>

            <div className="space-y-2 text-xs">
              <div className="flex items-center justify-between gap-2">
                <p className="font-semibold text-slate-800">Printed document totals</p>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => setEditingPrinted((prev) => !prev)}
                  className="text-[11px] font-medium text-indigo-700 hover:text-indigo-900 disabled:opacity-50"
                >
                  {editingPrinted ? 'Done verifying printed' : 'Correct AI-read totals'}
                </button>
              </div>
              {editingPrinted ? (
                <div className="space-y-1.5 rounded border border-amber-200 bg-amber-50/70 p-2.5">
                  <p className="text-[11px] text-amber-900">
                    Edit only if AI misread what is printed on the PDF (clear blank to omit).
                  </p>
                  <div className="flex items-center justify-between gap-2">
                    <label htmlFor="po-printed-subtotal" className="text-slate-700">
                      Printed subtotal
                    </label>
                    <input
                      id="po-printed-subtotal"
                      type="text"
                      value={form.printedSubtotal ?? ''}
                      disabled={saving}
                      onChange={(e) =>
                        setForm((prev) =>
                          prev ? { ...prev, printedSubtotal: e.target.value } : prev,
                        )
                      }
                      placeholder="Optional"
                      className="w-28 rounded border border-slate-300 bg-white px-2 py-1 text-right font-mono text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
                    />
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <label htmlFor="po-printed-tax" className="text-slate-700">
                      Printed tax
                    </label>
                    <input
                      id="po-printed-tax"
                      type="text"
                      value={form.printedTax ?? ''}
                      disabled={saving}
                      onChange={(e) =>
                        setForm((prev) =>
                          prev ? { ...prev, printedTax: e.target.value } : prev,
                        )
                      }
                      placeholder="Optional"
                      className="w-28 rounded border border-slate-300 bg-white px-2 py-1 text-right font-mono text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
                    />
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <label htmlFor="po-printed-total" className="font-semibold text-slate-900">
                      Printed total
                    </label>
                    <input
                      id="po-printed-total"
                      type="text"
                      value={form.printedTotal ?? ''}
                      disabled={saving}
                      onChange={(e) =>
                        setForm((prev) =>
                          prev ? { ...prev, printedTotal: e.target.value } : prev,
                        )
                      }
                      placeholder="Optional"
                      className="w-28 rounded border border-slate-300 bg-white px-2 py-1 text-right font-mono text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
                    />
                  </div>
                </div>
              ) : (
                <div className="space-y-1.5">
                  <div className="flex justify-between text-slate-600">
                    <span>Printed subtotal</span>
                    <span className="font-mono">
                      {form.printedSubtotal ?? draft.extracted.subtotal.value ?? 'Not printed'}
                    </span>
                  </div>
                  <div className="flex justify-between text-slate-600">
                    <span>Printed tax</span>
                    <span className="font-mono">
                      {form.printedTax ?? draft.extracted.tax_amount.value ?? 'Not printed'}
                    </span>
                  </div>
                  <div className="flex justify-between border-t border-slate-200 pt-1.5 font-semibold text-slate-900">
                    <span>Printed total</span>
                    <span className="font-mono">
                      {form.printedTotal ?? draft.extracted.total.value ?? 'Not printed'}
                    </span>
                  </div>
                </div>
              )}
              <p className="pt-1 text-[11px] text-slate-500">
                Final subtotal and total are calculated on the server upon saving.
              </p>
            </div>
          </div>

          {discrepancies.length > 0 ? (
            <div
              role="alert"
              className="rounded-md border border-rose-300 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-950"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-semibold">Printed-value discrepancy detected</p>
                {!editingPrinted ? (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => setEditingPrinted(true)}
                    className="font-medium text-rose-900 underline hover:text-rose-950"
                  >
                    Edit misread printed totals
                  </button>
                ) : null}
              </div>
              <ul className="mt-1 list-disc space-y-0.5 pl-4 text-rose-900">
                {discrepancies.map((d, idx) => (
                  <li key={`${d.field}-${String(idx)}`}>
                    {d.label}: printed {formatCents(d.printed_cents)} vs calculated{' '}
                    {formatCents(d.calculated_cents)} (difference{' '}
                    {formatCents(d.difference_cents)} exceeds tolerance{' '}
                    {formatCents(d.tolerance_cents)})
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {saveError ? (
            <div
              role="alert"
              className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800"
            >
              {saveError}
            </div>
          ) : null}

          <div className="flex justify-end gap-2 border-t border-slate-200 pt-3">
            <button
              type="button"
              disabled={saving}
              onClick={onClose}
              className="rounded-md border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-md bg-slate-900 px-4 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600"
            >
              {saving ? 'Saving…' : 'Confirm & save PO'}
            </button>
          </div>
        </form>
      )}
      </ModalDialog>

      <AddVendorModal
        open={vendorModalOpen}
        onClose={() => setVendorModalOpen(false)}
        onCreated={(newVendor) => {
          setVendors((prev) => {
            const exists = prev.some((v) => v.id === newVendor.id);
            const next = exists ? prev : [...prev, newVendor];
            return [...next].sort((a, b) => a.id.localeCompare(b.id));
          });
          setVendorsError(null);
          setForm((prev) => (prev ? { ...prev, vendorId: newVendor.id } : prev));
          onVendorCreated?.(newVendor);
        }}
      />
    </>
  );
}
