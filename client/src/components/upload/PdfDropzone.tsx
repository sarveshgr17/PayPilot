import { useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import { MAX_BATCH_UPLOAD_FILES, type RunRecord } from '@volt/shared';
import {
  ApiClientError,
  uploadInvoiceBatch,
  uploadPdfInvoice,
  validatePdfUploadFile,
} from '../../lib/api';
import { formatBytes } from '../../lib/format';

interface PdfDropzoneProps {
  onUploadedRun: (runId: string) => void;
  onUploadedBatch?: (runs: RunRecord[]) => void;
}

export function PdfDropzone({ onUploadedRun, onUploadedBatch }: PdfDropzoneProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<(() => void) | null>(null);

  const [dragActive, setDragActive] = useState(false);
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [uploading, setUploading] = useState(false);
  const [progressPct, setProgressPct] = useState(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);

  const validateAndBeginUpload = async (files: File[]) => {
    if (files.length === 0) return;

    setErrorMsg(null);
    setErrorCode(null);
    setSelectedFiles(files);

    if (files.length > MAX_BATCH_UPLOAD_FILES) {
      setErrorCode('BATCH_LIMIT_EXCEEDED');
      setErrorMsg(
        `You can upload up to ${String(MAX_BATCH_UPLOAD_FILES)} PDF files in a single batch.`,
      );
      return;
    }

    for (const file of files) {
      const validationError = validatePdfUploadFile(file);
      if (validationError) {
        setErrorCode('INVALID_FILE_TYPE');
        setErrorMsg(validationError);
        return;
      }
    }

    setUploading(true);
    setProgressPct(0);

    try {
      if (files.length === 1) {
        const { promise, abort } = uploadPdfInvoice(files[0], (pct) => {
          setProgressPct(pct);
        });
        abortRef.current = abort;
        const response = await promise;
        abortRef.current = null;
        setProgressPct(100);
        setUploading(false);
        onUploadedRun(response.run.id);
        return;
      }

      const controller = new AbortController();
      abortRef.current = () => controller.abort();
      const batchResponse = await uploadInvoiceBatch(
        files,
        (pct) => {
          setProgressPct(pct);
        },
        controller.signal,
      );
      abortRef.current = null;
      setProgressPct(100);
      setUploading(false);
      if (onUploadedBatch) {
        onUploadedBatch(batchResponse.runs);
      } else if (batchResponse.runs[0]) {
        onUploadedRun(batchResponse.runs[0].id);
      }
    } catch (err) {
      abortRef.current = null;
      setUploading(false);
      if (err instanceof ApiClientError) {
        setErrorCode(err.code);
        setErrorMsg(err.message);
      } else {
        setErrorCode('UPLOAD_ERROR');
        setErrorMsg(err instanceof Error ? err.message : 'Upload failed');
      }
    }
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = '';
    if (files.length > 0) {
      void validateAndBeginUpload(files);
    }
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
    if (uploading) return;
    const files = Array.from(e.dataTransfer.files);
    if (files.length > 0) {
      void validateAndBeginUpload(files);
    }
  };

  const handleCancelUpload = () => {
    abortRef.current?.();
    abortRef.current = null;
    setUploading(false);
    setProgressPct(0);
  };

  const totalBytes = selectedFiles.reduce((sum, f) => sum + f.size, 0);

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-[0_1px_2px_rgba(17,24,39,0.04)]">
      <div className="mb-4">
        <h2 className="text-sm font-semibold text-slate-900">Upload invoice PDFs</h2>
        <p className="mt-1 text-[13px] text-slate-500">
          Drop 1 to {String(MAX_BATCH_UPLOAD_FILES)} PDF invoices here or choose files (up to 10 MB and 10 pages each) to start checking them.
        </p>
      </div>

      <div
        onDragOver={(e) => {
          e.preventDefault();
          if (!uploading) setDragActive(true);
        }}
        onDragLeave={(e) => {
          e.preventDefault();
          setDragActive(false);
        }}
        onDrop={handleDrop}
        className={`flex flex-col items-center justify-center rounded-xl border-2 border-dashed px-6 py-10 text-center transition-colors ${
          dragActive
            ? 'border-blue-600 bg-blue-50/75'
            : 'border-slate-300 bg-slate-100/75 hover:border-slate-400'
        }`}
      >
        <svg
          className="h-9 w-9 text-slate-400"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          aria-hidden="true"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M19.5 14.25v-2.625a3.375 3.375 0 00-3.375-3.375h-1.5A1.125 1.125 0 0113.5 7.125v-1.5a3.375 3.375 0 00-3.375-3.375H8.25m6.75 12l-3-3m0 0l-3 3m3-3v6m-1.5-15H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 00-9-9z"
          />
        </svg>

        <p className="mt-3 text-sm font-medium text-slate-800">
          {uploading
            ? selectedFiles.length === 1
              ? `Uploading ${selectedFiles[0]?.name ?? 'invoice.pdf'}…`
              : `Uploading ${String(selectedFiles.length)} PDF invoices…`
            : 'Drag and drop invoice PDFs here'}
        </p>
        <p className="mt-1 text-[13px] text-slate-500">
          or browse from your computer (.pdf only · up to {String(MAX_BATCH_UPLOAD_FILES)} files per batch)
        </p>

        <input
          ref={inputRef}
          type="file"
          accept=".pdf,application/pdf"
          multiple
          onChange={handleFileChange}
          disabled={uploading}
          className="sr-only"
          aria-label="Choose PDF invoice files"
        />

        <div className="mt-4 flex items-center gap-3">
          <button
            type="button"
            disabled={uploading}
            onClick={() => inputRef.current?.click()}
            className="rounded-md bg-blue-600 px-4 py-2 text-[13px] font-medium text-white shadow-xs hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 disabled:opacity-50"
          >
            {uploading ? 'Uploading…' : 'Choose PDF files'}
          </button>

          {uploading ? (
            <button
              type="button"
              onClick={handleCancelUpload}
              className="rounded-md border border-slate-300 bg-white px-3.5 py-2 text-[13px] font-medium text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
            >
              Cancel
            </button>
          ) : null}
        </div>
      </div>

      {uploading && selectedFiles.length > 0 ? (
        <div className="mt-4 rounded-lg border border-slate-200 bg-slate-100/80 p-3.5">
          <div className="mb-2 flex items-center justify-between text-[13px]">
            <span className="truncate font-medium text-slate-700">
              {selectedFiles.length === 1
                ? selectedFiles[0].name
                : `${String(selectedFiles.length)} PDF files`}{' '}
              ({formatBytes(totalBytes)})
            </span>
            <span className="font-mono font-medium tabular-nums text-blue-700">
              {String(progressPct)}%
            </span>
          </div>
          <div
            role="progressbar"
            aria-valuenow={Math.max(0, Math.min(100, Math.round(progressPct)))}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="Upload progress"
            className="h-2 w-full overflow-hidden rounded-full bg-slate-200"
          >
            <div
              className="h-full rounded-full bg-blue-600 transition-all duration-300 ease-out"
              style={{ width: `${String(Math.max(0, Math.min(100, Math.round(progressPct))))}%` }}
            />
          </div>
        </div>
      ) : null}

      {errorMsg ? (
        <div
          className="mt-4 rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-3 text-[13px] text-rose-900"
          role="alert"
        >
          <div className="flex items-center gap-2 font-semibold">
            <span>Upload rejected</span>
            {errorCode ? (
              <span className="rounded border border-rose-200 bg-rose-100 px-1.5 py-0.5 font-mono text-xs text-rose-800">
                {errorCode}
              </span>
            ) : null}
          </div>
          <p className="mt-0.5 text-rose-800">{errorMsg}</p>
        </div>
      ) : null}
    </section>
  );
}
