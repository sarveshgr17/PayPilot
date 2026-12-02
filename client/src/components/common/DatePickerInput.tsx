import { useEffect, useRef, useState } from 'react';

interface DatePickerInputProps {
  id: string;
  label?: string;
  value: string;
  onChange: (nextIso: string) => void;
  placeholder?: string;
  disabled?: boolean;
  ariaLabel?: string;
  align?: 'left' | 'right';
}

const MONTH_SHORT_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

const WEEKDAY_HEADERS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'] as const;

interface ParsedIsoDate {
  year: number;
  monthIndex: number;
  day: number;
}

function parseIsoDate(iso: string): ParsedIsoDate | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const monthIndex = Number(match[2]) - 1;
  const day = Number(match[3]);
  const dt = new Date(year, monthIndex, day);
  if (
    dt.getFullYear() !== year ||
    dt.getMonth() !== monthIndex ||
    dt.getDate() !== day
  ) {
    return null;
  }
  return { year, monthIndex, day };
}

function toIsoDate(year: number, monthIndex: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(monthIndex + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function getTodayIsoLocal(): string {
  const now = new Date();
  return toIsoDate(now.getFullYear(), now.getMonth(), now.getDate());
}

function formatDisplayDate(iso: string): string | null {
  const parsed = parseIsoDate(iso);
  if (!parsed) return null;
  const monthLabel = MONTH_SHORT_NAMES[parsed.monthIndex] ?? '';
  return `${monthLabel} ${String(parsed.day)}, ${String(parsed.year)}`;
}

interface CalendarCell {
  iso: string;
  day: number;
  inCurrentMonth: boolean;
}

function buildCalendarCells(viewYear: number, viewMonth: number): CalendarCell[] {
  const firstDayWeekday = new Date(viewYear, viewMonth, 1).getDay();
  const cells: CalendarCell[] = [];
  for (let i = 0; i < 42; i += 1) {
    const dt = new Date(viewYear, viewMonth, 1 - firstDayWeekday + i);
    cells.push({
      iso: toIsoDate(dt.getFullYear(), dt.getMonth(), dt.getDate()),
      day: dt.getDate(),
      inCurrentMonth: dt.getFullYear() === viewYear && dt.getMonth() === viewMonth,
    });
  }
  return cells;
}

/**
 * Accessible custom date input with floating calendar popover for ISO YYYY-MM-DD dates.
 */
export function DatePickerInput({
  id,
  label,
  value,
  onChange,
  placeholder = 'Select date',
  disabled = false,
  ariaLabel,
  align,
}: DatePickerInputProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const initialParsed = parseIsoDate(value);
  const now = new Date();

  const [open, setOpen] = useState(false);
  const [autoAlignRight, setAutoAlignRight] = useState(false);
  const [viewYear, setViewYear] = useState<number>(
    initialParsed?.year ?? now.getFullYear(),
  );
  const [viewMonth, setViewMonth] = useState<number>(
    initialParsed?.monthIndex ?? now.getMonth(),
  );

  useEffect(() => {
    if (!open) return;

    const handleMouseDown = (event: MouseEvent): void => {
      const target = event.target;
      if (containerRef.current && target instanceof Node && !containerRef.current.contains(target)) {
        setOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setOpen(false);
      }
    };

    document.addEventListener('mousedown', handleMouseDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleMouseDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  const handleToggleOpen = () => {
    if (disabled) return;
    if (open) {
      setOpen(false);
      return;
    }

    const parsed = parseIsoDate(value);
    const today = new Date();
    setViewYear(parsed?.year ?? today.getFullYear());
    setViewMonth(parsed?.monthIndex ?? today.getMonth());

    if (!align && containerRef.current) {
      const rect = containerRef.current.getBoundingClientRect();
      setAutoAlignRight(rect.left + 280 > window.innerWidth - 16);
    }
    setOpen(true);
  };

  const handlePrevMonth = () => {
    if (viewMonth === 0) {
      setViewMonth(11);
      setViewYear((y) => y - 1);
    } else {
      setViewMonth((m) => m - 1);
    }
  };

  const handleNextMonth = () => {
    if (viewMonth === 11) {
      setViewMonth(0);
      setViewYear((y) => y + 1);
    } else {
      setViewMonth((m) => m + 1);
    }
  };

  const todayIso = getTodayIsoLocal();
  const displayText = formatDisplayDate(value);
  const cells = buildCalendarCells(viewYear, viewMonth);

  const parsedValueYear = parseIsoDate(value)?.year;
  const minYear = Math.min(2020, viewYear, parsedValueYear ?? 2020);
  const maxYear = Math.max(2032, viewYear, parsedValueYear ?? 2032);
  const yearOptions: number[] = [];
  for (let y = minYear; y <= maxYear; y += 1) {
    yearOptions.push(y);
  }

  const alignRight = align === 'right' || (align !== 'left' && autoAlignRight);

  return (
    <div ref={containerRef} className="relative">
      {label ? (
        <label
          htmlFor={id}
          className="mb-1.5 block text-[13px] font-medium text-slate-700"
        >
          {label}
        </label>
      ) : null}

      <div className="relative flex items-center">
        <button
          id={id}
          type="button"
          disabled={disabled}
          aria-label={ariaLabel}
          aria-expanded={open}
          aria-haspopup="dialog"
          onClick={handleToggleOpen}
          className={`flex h-9 w-full items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-left text-[13px] transition-colors hover:border-slate-400 focus-visible:border-blue-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/20 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:opacity-60 ${
            value ? 'pr-8' : ''
          }`}
        >
          <svg
            className="h-4 w-4 shrink-0 text-slate-400"
            viewBox="0 0 20 20"
            fill="currentColor"
            aria-hidden="true"
          >
            <path
              fillRule="evenodd"
              d="M6 2a1 1 0 00-1 1v1H4a2 2 0 00-2 2v10a2 2 0 002 2h12a2 2 0 002-2V6a2 2 0 00-2-2h-1V3a1 1 0 10-2 0v1H7V3a1 1 0 00-1-1zm0 5a1 1 0 000 2h8a1 1 0 100-2H6z"
              clipRule="evenodd"
            />
          </svg>
          {displayText ? (
            <span className="truncate font-medium tabular-nums text-slate-900">
              {displayText}
            </span>
          ) : (
            <span className="truncate text-slate-400">{placeholder}</span>
          )}
        </button>

        {value && !disabled ? (
          <button
            type="button"
            aria-label={`Clear ${label ?? placeholder}`}
            onClick={(e) => {
              e.stopPropagation();
              onChange('');
              setOpen(false);
            }}
            className="absolute right-2 rounded px-1 text-sm font-medium text-slate-400 hover:text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          >
            ×
          </button>
        ) : null}
      </div>

      {open ? (
        <div
          role="dialog"
          aria-label="Choose date"
          className={`absolute top-full z-40 mt-1.5 w-[280px] rounded-xl border border-slate-200 bg-white p-3.5 shadow-[0_10px_30px_rgba(17,24,39,0.12)] ${
            alignRight ? 'right-0 left-auto' : 'left-0'
          }`}
        >
          {/* Month / Year Navigation */}
          <div className="mb-3 flex items-center justify-between gap-1.5">
            <button
              type="button"
              aria-label="Previous month"
              onClick={handlePrevMonth}
              className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-slate-200 bg-white text-sm text-slate-600 hover:bg-slate-50 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
            >
              ‹
            </button>

            <div className="flex items-center gap-1.5">
              <select
                aria-label="Month"
                value={String(viewMonth)}
                onChange={(e) => setViewMonth(Number(e.target.value))}
                className="rounded-md border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-800 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
              >
                {MONTH_SHORT_NAMES.map((name, idx) => (
                  <option key={name} value={String(idx)}>
                    {name}
                  </option>
                ))}
              </select>

              <select
                aria-label="Year"
                value={String(viewYear)}
                onChange={(e) => setViewYear(Number(e.target.value))}
                className="rounded-md border border-slate-200 bg-white px-2 py-1 font-mono text-xs font-medium tabular-nums text-slate-800 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
              >
                {yearOptions.map((year) => (
                  <option key={year} value={String(year)}>
                    {String(year)}
                  </option>
                ))}
              </select>
            </div>

            <button
              type="button"
              aria-label="Next month"
              onClick={handleNextMonth}
              className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-slate-200 bg-white text-sm text-slate-600 hover:bg-slate-50 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
            >
              ›
            </button>
          </div>

          {/* Weekday Headers */}
          <div className="mb-1 grid grid-cols-7 gap-1 text-center">
            {WEEKDAY_HEADERS.map((wd) => (
              <span
                key={wd}
                className="text-[11px] font-semibold uppercase tracking-wider text-slate-400"
              >
                {wd}
              </span>
            ))}
          </div>

          {/* 6-Week Calendar Grid */}
          <div className="grid grid-cols-7 gap-1">
            {cells.map((cell) => {
              const isSelected = value === cell.iso;
              const isToday = todayIso === cell.iso;
              let toneClass: string;
              if (isSelected) {
                toneClass = 'bg-blue-600 font-semibold text-white hover:bg-blue-700';
              } else if (isToday) {
                toneClass =
                  'border border-blue-300 bg-blue-50/70 font-semibold text-blue-700 hover:bg-blue-100';
              } else if (cell.inCurrentMonth) {
                toneClass = 'text-slate-800 hover:bg-slate-100';
              } else {
                toneClass = 'text-slate-300 hover:bg-slate-50 hover:text-slate-500';
              }

              return (
                <button
                  key={cell.iso}
                  type="button"
                  aria-label={cell.iso}
                  aria-pressed={isSelected}
                  onClick={() => {
                    onChange(cell.iso);
                    setOpen(false);
                  }}
                  className={`flex h-8 w-8 items-center justify-center rounded-lg text-xs tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${toneClass}`}
                >
                  {String(cell.day)}
                </button>
              );
            })}
          </div>

          {/* Footer Strip */}
          <div className="mt-2.5 flex items-center justify-between border-t border-slate-100 pt-2.5">
            <button
              type="button"
              onClick={() => {
                onChange(todayIso);
                setOpen(false);
              }}
              className="rounded px-2 py-1 text-xs font-medium text-blue-700 hover:bg-blue-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
            >
              Today
            </button>
            <button
              type="button"
              onClick={() => {
                onChange('');
                setOpen(false);
              }}
              className="rounded px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
            >
              Clear
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
