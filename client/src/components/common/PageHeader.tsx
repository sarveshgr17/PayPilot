import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';

export interface BreadcrumbItem {
  label: string;
  to?: string;
}

interface PageHeaderProps {
  title: string;
  description?: string;
  eyebrow?: string;
  breadcrumbs?: ReadonlyArray<BreadcrumbItem>;
  actions?: ReactNode;
}

export function PageHeader({
  title,
  description,
  eyebrow,
  breadcrumbs,
  actions,
}: PageHeaderProps) {
  return (
    <header className="border-b border-[#D9DDD3] pb-4">
      {breadcrumbs && breadcrumbs.length > 0 ? (
        <nav aria-label="Breadcrumb" className="mb-1.5 flex flex-wrap items-center gap-1.5 text-xs text-[#68736B]">
          {breadcrumbs.map((crumb, index) => (
            <span key={crumb.label} className="inline-flex items-center gap-1.5">
              {index > 0 ? <span aria-hidden="true">/</span> : null}
              {crumb.to ? (
                <Link
                  to={crumb.to}
                  className="pp-focus-ring rounded hover:text-[#202923] hover:underline"
                >
                  {crumb.label}
                </Link>
              ) : (
                <span className="font-mono text-[#4C5750]">{crumb.label}</span>
              )}
            </span>
          ))}
        </nav>
      ) : eyebrow ? (
        <p className="pp-section-label mb-1">{eyebrow}</p>
      ) : null}

      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <h1 className="pp-heading-display text-2xl font-normal tracking-tight text-[#202923] sm:text-[1.65rem]">
            {title}
          </h1>
          {description ? (
            <p className="mt-1 text-[13px] leading-snug text-[#68736B]">{description}</p>
          ) : null}
        </div>

        {actions ? (
          <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>
        ) : null}
      </div>
    </header>
  );
}
