interface BrandLogoProps {
  className?: string;
}

/**
 * Custom geometric VOLT mark pairing a bold white V ledger stroke with an Electric Sapphire node.
 */
export function BrandLogo({ className = '' }: BrandLogoProps) {
  return (
    <div
      className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-slate-900 shadow-xs ${className}`.trim()}
      aria-hidden="true"
    >
      <svg
        className="h-5 w-5"
        viewBox="0 0 24 24"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
      >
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
      </svg>
    </div>
  );
}
