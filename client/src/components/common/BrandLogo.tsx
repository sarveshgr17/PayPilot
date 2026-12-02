interface BrandLogoProps {
  className?: string;
  showSubtitle?: boolean;
  asHeading?: boolean;
}

const BRAND_SUBTITLE = 'Vendor Operations and Ledger Tracker';

/**
 * Custom geometric VOLT emblem rendering the full VOLT wordmark inside a dark slate badge,
 * matching the stroke weight, rounded geometry, and white/sky-400 accent of the V ledger mark,
 * with an optional single-line subtitle underneath.
 */
export function BrandLogo({
  className = '',
  showSubtitle = false,
  asHeading = false,
}: BrandLogoProps) {
  const emblem = (
    <div className="inline-flex h-9 shrink-0 items-center justify-center rounded-lg bg-slate-900 px-2.5 shadow-xs">
      <svg
        className="h-5 w-auto"
        viewBox="0 0 67.5 24"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
      >
        {/* V — original two-tone ledger stroke + sky-400 node */}
        <path
          d="M5.5 6.5L11.8 18L15.2 11.4"
          stroke="#FFFFFF"
          strokeWidth="2.3"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M15.2 11.4L18.5 6.5"
          stroke="#38BDF8"
          strokeWidth="2.3"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <circle cx="18.5" cy="6.5" r="1.4" fill="#38BDF8" />

        {/* O */}
        <ellipse
          cx="28.4"
          cy="12.25"
          rx="5.4"
          ry="5.75"
          stroke="#FFFFFF"
          strokeWidth="2.3"
        />

        {/* L */}
        <path
          d="M39.2 6.5V18H47.4"
          stroke="#FFFFFF"
          strokeWidth="2.3"
          strokeLinecap="round"
          strokeLinejoin="round"
        />

        {/* T */}
        <path
          d="M50.6 6.5H61.8M56.2 6.5V18"
          stroke="#FFFFFF"
          strokeWidth="2.3"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      <span className="sr-only">VOLT</span>
    </div>
  );

  if (!showSubtitle && !asHeading) {
    return <div className={`inline-flex items-center ${className}`.trim()}>{emblem}</div>;
  }

  return (
    <div className={`flex flex-col items-start ${className}`.trim()}>
      {asHeading ? <h1 className="inline-flex">{emblem}</h1> : emblem}
      {showSubtitle ? (
        <p className="mt-2 whitespace-nowrap text-[11px] font-medium leading-none tracking-[-0.01em] text-slate-500">
          {BRAND_SUBTITLE}
        </p>
      ) : null}
    </div>
  );
}
