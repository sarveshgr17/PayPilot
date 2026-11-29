import { useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import { ApiClientError, uploadPdfInvoice } from '../../lib/api';
import { formatBytes } from '../../lib/format';

interface PdfDropzoneProps {
  onUploadedRun: (runId: string) => void;
}

const ALLOWED_CLIENT_MIMES = new Set(['', 'application/pdf', 'application/x-pdf']);

export function PdfDropzone({ onUploadedRun }: PdfDropzoneProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<(() => void) | null>(null);

  const [dragActive, setDragActive] = useState(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [progressPct, setProgressPct] = useState(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);

  const validateAndBeginUpload = async (file: File) => {
    setErrorMsg(null);
    setErrorCode(null);
    setSelectedFile(file);

    const lowerName = file.name.trim().toLowerCase();
    const mime = file.type.trim().toLowerCase();

    if (!lowerName.endsWith('.pdf') || !ALLOWED_CLIENT_MIMES.has(mime)) {
      setErrorCode('INVALID_FILE_TYPE');
      setErrorMsg('Only PDF files (.pdf) are supported.');
      return;
    }

    setUploading(true);
    setProgressPct(0);

    const { promise, abort } = uploadPdfInvoice(file, (pct) => {
      setProgressPct(pct);
    });
    abortRef.current = abort;

    try {
      const response = await promise;
      abortRef.current = null;
      setProgressPct(100);
      setUploading(false);
      onUploadedRun(response.run.id);
    } catch (err) {
      abortRef.current = null;
      setUploading(false);
      if (err instanceof ApiClientError) {
        setErrorCode(err.code);
        setErrorMsg(err.message);
      } else {
        setErrorCode('UPLOAD_ERROR');
        setErrorMsg(err instanceof Error ? err.message : 'PDF upload failed');
      }
    }
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) {
      void validateAndBeginUpload(file);
    }
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
    if (uploading) return;
    const file = e.dataTransfer.files[0];
    if (file) {
      void validateAndBeginUpload(file);
    }
  };

  const handleCancelUpload = () => {
    abortRef.current?.();
    abortRef.current = null;
    setUploading(false);
    setProgressPct(0);
  };

  return (
    <section className="rounded-lg border border-slate-200 bg-white p-5">
      <div className="mb-4">
        <h2 className="text-sm font-semibold text-slate-900">Upload Vendor Invoice PDF</h2>
        <p className="mt-1 text-xs text-slate-500">
          Select or drop a digital or scanned PDF invoice (default limit: 10 MB, 10 pages max) to
          enqueue an 8-stage validation run.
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
        className={`flex flex-col items-center justify-center rounded-lg border-2 border-dashed px-6 py-10 text-center transition-colors ${
          dragActive
            ? 'border-indigo-500 bg-indigo-50/50'
            : 'border-slate-300 bg-slate-50/70 hover:border-slate-400'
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
            ? `Uploading ${selectedFile?.name ?? 'invoice.pdf'}…`
            : 'Drag and drop a PDF invoice here'}
        </p>
        <p className="mt-1 text-xs text-slate-500">
          or browse from your computer (.pdf only)
        </p>

        <input
          ref={inputRef}
          type="file"
          accept=".pdf,application/pdf"
          onChange={handleFileChange}
          disabled={uploading}
          className="sr-only"
          aria-label="Choose PDF invoice file"
        />

        <div className="mt-4 flex items-center gap-3">
          <button
            type="button"
            disabled={uploading}
            onClick={() => inputRef.current?.click()}
            className="rounded-md bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {uploading ? 'Uploading…' : 'Choose PDF File'}
          </button>

          {uploading ? (
            <button
              type="button"
              onClick={handleCancelUpload}
              className="rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
          ) : null}
        </div>
      </div>

      {uploading && selectedFile ? (
        <div className="mt-4 rounded-md border border-slate-200 bg-slate-50 p-3">
          <div className="mb-1.5 flex items-center justify-between text-xs">
            <span className="truncate font-medium text-slate-700">
              {selectedFile.name} ({formatBytes(selectedFile.size)})
            </span>
            <span className="font-mono font-medium tabular-nums text-indigo-700">
              {String(progressPct)}%
            </span>
          </div>
          <progress
            className="paypilot-progress paypilot-progress-brand"
            value={progressPct}
            max={100}
            aria-label="Upload progress"
          />
        </div>
      ) : null}

      {errorMsg ? (
        <div
          className="mt-4 rounded-md border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-900"
          role="alert"
        >
          <div className="flex items-center gap-2 font-semibold">
            <span>Upload rejected</span>
            {errorCode ? (
              <span className="rounded bg-rose-100 px-1.5 py-0.5 font-mono text-[11px] text-rose-800">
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
