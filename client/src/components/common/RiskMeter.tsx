interface RiskMeterProps {
  score: number | null | undefined;
  label?: string;
}

export function RiskMeter({ score, label = 'Risk score' }: RiskMeterProps) {
  if (score === null || score === undefined) {
    return (
      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-[13px]">
          <span className="font-medium text-slate-500">{label}</span>
          <span className="font-mono tabular-nums text-slate-400">—</span>
        </div>
        <div
          role="progressbar"
          aria-valuenow={0}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label={`${label}: pending`}
          className="h-2 w-full overflow-hidden rounded-full bg-slate-200"
        >
          <div className="h-full w-0 rounded-full bg-emerald-600 transition-all duration-300 ease-out" />
        </div>
      </div>
    );
  }

  const clamped = Math.max(0, Math.min(100, Math.round(score)));
  const barTone =
    clamped >= 70
      ? 'bg-rose-600'
      : clamped >= 30
        ? 'bg-amber-500'
        : 'bg-emerald-600';
  const textTone =
    clamped >= 70
      ? 'text-rose-700'
      : clamped >= 30
        ? 'text-amber-700'
        : 'text-emerald-700';

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between text-[13px]">
        <span className="font-medium text-slate-600">{label}</span>
        <span className={`font-mono font-semibold tabular-nums ${textTone}`}>
          {String(clamped)} / 100
        </span>
      </div>
      <div
        role="progressbar"
        aria-valuenow={clamped}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label={`${label}: ${String(clamped)} out of 100`}
        className="h-2 w-full overflow-hidden rounded-full bg-slate-200"
      >
        <div
          className={`h-full rounded-full transition-all duration-300 ease-out ${barTone}`}
          style={{ width: `${String(clamped)}%` }}
        />
      </div>
    </div>
  );
}
