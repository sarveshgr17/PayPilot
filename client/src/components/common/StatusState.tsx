import type { ReactNode } from 'react';

export function LoadingPanel({ message = 'Loading data…' }: { message?: string }) {
  return (
    <div
      className="rounded-xl border border-slate-200 bg-white p-6 shadow-[0_1px_2px_rgba(17,24,39,0.04)]"
      role="status"
      aria-live="polite"
    >
      <div className="animate-pulse space-y-3">
        <div className="h-4 w-40 rounded bg-slate-200" />
        <div className="h-3 w-full rounded bg-slate-100" />
        <div className="h-3 w-5/6 rounded bg-slate-100" />
      </div>
      <p className="mt-4 text-[13px] text-slate-500">{message}</p>
    </div>
  );
}

interface ErrorBannerProps {
  title?: string;
  message: string;
  code?: string;
  onRetry?: () => void;
}

export function ErrorBanner({
  title = 'Request failed',
  message,
  code,
  onRetry,
}: ErrorBannerProps) {
  return (
    <div
      className="flex flex-col gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3.5 text-sm text-rose-900 sm:flex-row sm:items-center sm:justify-between"
      role="alert"
    >
      <div>
        <div className="flex items-center gap-2 font-semibold">
          <span>{title}</span>
          {code ? (
            <span className="rounded border border-rose-200 bg-rose-100 px-1.5 py-0.5 font-mono text-xs font-medium text-rose-800">
              {code}
            </span>
          ) : null}
        </div>
        <p className="mt-0.5 text-[13px] text-rose-800">{message}</p>
      </div>
      {onRetry ? (
        <button
          type="button"
          onClick={onRetry}
          className="shrink-0 rounded-md border border-rose-300 bg-white px-3.5 py-1.5 text-[13px] font-medium text-rose-800 hover:bg-rose-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-600 focus-visible:ring-offset-2"
        >
          Retry
        </button>
      ) : null}
    </div>
  );
}

interface EmptyStateProps {
  title: string;
  description: string;
  action?: ReactNode;
}

export function EmptyState({ title, description, action }: EmptyStateProps) {
  return (
    <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-300 bg-white px-6 py-10 text-center shadow-[0_1px_2px_rgba(17,24,39,0.04)]">
      <h3 className="text-sm font-semibold text-slate-900">{title}</h3>
      <p className="mt-1 max-w-md text-[13px] text-slate-500">{description}</p>
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  );
}
