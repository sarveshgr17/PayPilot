import { formatCents, formatUnitPriceE4 } from '../../lib/format';

interface MoneyTextProps {
  cents: number | null | undefined;
  currency?: string;
  className?: string;
  signedEmphasis?: boolean;
}

export function MoneyText({
  cents,
  currency = 'USD',
  className = '',
  signedEmphasis = false,
}: MoneyTextProps) {
  const formatted = formatCents(cents, currency);
  const negativeTone =
    signedEmphasis && typeof cents === 'number' && cents < 0 ? 'text-rose-700 font-semibold' : '';
  return (
    <span className={`font-mono tabular-nums ${negativeTone} ${className}`}>
      {formatted}
    </span>
  );
}

interface UnitPriceE4TextProps {
  valueE4: number | null | undefined;
  className?: string;
}

export function UnitPriceE4Text({ valueE4, className = '' }: UnitPriceE4TextProps) {
  return (
    <span className={`font-mono tabular-nums ${className}`}>
      {formatUnitPriceE4(valueE4)}
    </span>
  );
}
