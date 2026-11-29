interface RiskMeterProps {
  score: number | null | undefined;
  label?: string;
}

export function RiskMeter({ score, label = 'Risk score' }: RiskMeterProps) {
  if (score === null || score === undefined) {
    return (
      <div className="space-y-1">
        <div className="flex items-center justify-between text-xs">
          <span className="text-slate-500">{label}</span>
          <span className="font-mono text-slate-400">—</span>
        </div>
        <progress className="paypilot-progress paypilot-progress-low" value={0} max={100} />
      </div>
    );
  }

  const clamped = Math.max(0, Math.min(100, Math.round(score)));
  const variant =
    clamped >= 70
      ? 'paypilot-progress-high'
      : clamped >= 30
        ? 'paypilot-progress-medium'
        : 'paypilot-progress-low';
  const textTone =
    clamped >= 70
      ? 'text-rose-700'
      : clamped >= 30
        ? 'text-amber-800'
        : 'text-emerald-700';

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between text-xs">
        <span className="font-medium text-slate-600">{label}</span>
        <span className={`font-mono font-semibold tabular-nums ${textTone}`}>
          {clamped} / 100
        </span>
      </div>
      <progress
        className={`paypilot-progress ${variant}`}
        value={clamped}
        max={100}
        aria-label={`${label}: ${String(clamped)} out of 100`}
      />
    </div>
  );
}
