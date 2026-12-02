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
} from '@volt/shared';
import {
  ApiClientError,
  createPurchaseOrder,
  extractPurchaseOrderPdf,
  fetchVendors,
  validatePdfUploadFile,
} from '../../lib/api';
import { formatBytes } from '../../lib/format';
import {
  buildCreatePoPayload,
  createPoReviewFormState,
  parseDiscrepancyDetails,
  type PoReviewFormState,
} from '../../lib/reference-forms';
import { useResourceInvalidation } from '../../lib/useAsyncResource';
import { ModalDialog } from '../common/ModalDialog';
import { AddVendorModal } from './AddVendorModal';
import { PoPdfPreviewPane } from './PoPdfPreviewPane';
import { PoReviewFormPane } from './PoReviewFormPane';

interface AddPurchaseOrderModalProps {
  open: boolean;
  onClose: () => void;
  onCreated: (po: PurchaseOrderWithBalance) => void;
  onVendorCreated?: (vendor: Vendor) => void;
}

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
  const [vendorsReloadNonce, setVendorsReloadNonce] = useState(0);
  const [vendorModalOpen, setVendorModalOpen] = useState(false);
  const [editingPrinted, setEditingPrinted] = useState(false);

  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [discrepancies, setDiscrepancies] = useState<PoPrintedDiscrepancy[]>([]);

  useResourceInvalidation('vendors', () => {
    setVendorsReloadNonce((n) => n + 1);
  });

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
    };
  }, [vendorsReloadNonce]);

  useEffect(() => {
    return () => {
      abortRef.current?.();
      abortRef.current = null;
    };
  }, []);

  const startExtraction = async (file: File) => {
    setExtractError(null);
    setSaveError(null);
    setDiscrepancies([]);
    setSelectedFile(file);

    const fileError = validatePdfUploadFile(file);
    if (fileError) {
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

  return (
    <>
      <ModalDialog
        open
        title={draft ? 'Review purchase order' : 'Add purchase order'}
        onClose={onClose}
        size={draft ? 'full' : 'md'}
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
                  ? 'border-blue-600 bg-blue-50/75'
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
                  className="rounded-md bg-blue-600 px-4 py-2 text-[13px] font-medium text-white shadow-xs hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 disabled:opacity-50"
                >
                  {extracting ? 'Reading the purchase order…' : 'Choose PDF file'}
                </button>

                {extracting ? (
                  <button
                    type="button"
                    onClick={handleCancelExtraction}
                    className="rounded-md border border-slate-300 bg-white px-3.5 py-2 text-[13px] font-medium text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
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
                className="rounded-lg border border-slate-200 bg-slate-100/80 p-3.5"
              >
                <div className="mb-2 flex items-center justify-between text-[13px]">
                  <span className="truncate font-medium text-slate-700">
                    {selectedFile.name} ({formatBytes(selectedFile.size)})
                  </span>
                  <span className="font-mono tabular-nums text-blue-700">
                    {uploadPct < 100 ? `${String(uploadPct)}%` : 'Extracting…'}
                  </span>
                </div>
                <div
                  role="progressbar"
                  aria-valuenow={Math.max(0, Math.min(100, Math.round(uploadPct)))}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-label="Purchase order upload and extraction progress"
                  className="h-2 w-full overflow-hidden rounded-full bg-slate-200"
                >
                  <div
                    className="h-full rounded-full bg-blue-600 transition-all duration-300 ease-out"
                    style={{
                      width: `${String(Math.max(0, Math.min(100, Math.round(uploadPct))))}%`,
                    }}
                  />
                </div>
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
                    <span className="rounded bg-rose-100 px-1.5 py-0.5 font-mono text-xs text-rose-800">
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
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            <div className="lg:col-span-5 lg:sticky lg:top-0 lg:self-start">
              <PoPdfPreviewPane
                file={selectedFile}
                fileName={draft.file_name}
                pageCount={draft.page_count}
              />
            </div>

            <div className="lg:col-span-7">
              <PoReviewFormPane
                draft={draft}
                form={form}
                setForm={setForm}
                vendors={vendors}
                vendorsError={vendorsError}
                editingPrinted={editingPrinted}
                setEditingPrinted={setEditingPrinted}
                saving={saving}
                saveError={saveError}
                discrepancies={discrepancies}
                onOpenAddVendor={() => setVendorModalOpen(true)}
                onResetToUpload={handleResetToUpload}
                onSubmit={(e) => {
                  void handleSubmitReview(e);
                }}
                onCancel={onClose}
              />
            </div>
          </div>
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
