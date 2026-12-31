import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { Icon } from './icons.tsx';
import { focusPressed, useFloating } from './useFloating.ts';

const DAY = 86_400_000;
const MIN = '2000-01-01';
const MAX = '2099-12-31';
const WEEKDAYS = [['Sen', 'Senin'], ['Sel', 'Selasa'], ['Rab', 'Rabu'], ['Kam', 'Kamis'], ['Jum', 'Jumat'], ['Sab', 'Sabtu'], ['Min', 'Minggu']];

// Days are "YYYY-MM-DD" and counted in UTC, so no time zone or clock change can shift them.
const ms = (day: string) => Date.parse(`${day}T00:00:00Z`);
const iso = (time: number) => new Date(time).toISOString().slice(0, 10);
const addDays = (day: string, n: number) => iso(ms(day) + n * DAY);
const clamp = (day: string) => (day < MIN ? MIN : day > MAX ? MAX : day);
/** Same day of another month, or its last day when that month is shorter. */
function addMonths(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number);
  const length = new Date(Date.UTC(y, m + n, 0)).getUTCDate();
  return iso(Date.UTC(y, m - 1 + n, Math.min(d, length)));
}
/** 0 = Monday. */
const weekday = (day: string) => (new Date(ms(day)).getUTCDay() + 6) % 7;
const format = (options: Intl.DateTimeFormatOptions) => {
  const f = new Intl.DateTimeFormat('id-ID', { timeZone: 'UTC', ...options });
  return (day: string) => f.format(ms(day));
};
const short = format({ day: 'numeric', month: 'short', year: 'numeric' });
const full = format({ weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const month = format({ month: 'long', year: 'numeric' });
/** Today on the user's own clock. */
function today(): string {
  const now = new Date();
  return iso(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
}

interface UiDatePickerProps {
  label: string;
  /** "YYYY-MM-DD", or empty for none. */
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}

/** Date field with our own calendar. Arrow keys move by day and week, Page Up/Down by month. */
export default function UiDatePicker({ label, value, onChange, disabled }: UiDatePickerProps) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  /** The day the keyboard is on; its month is the one shown. */
  const [cursor, setCursor] = useState(value || today);
  const moveFocus = useRef(false);
  useFloating(open, button, popup, () => setOpen(false), 420);

  useEffect(() => {
    if (!open || !moveFocus.current) return;
    moveFocus.current = false;
    popup.current?.querySelector<HTMLElement>(`[data-day="${cursor}"]`)?.focus({ preventScroll: true });
  }, [open, cursor]);

  function show() {
    moveFocus.current = true;
    setCursor(value || today());
    setOpen(true);
  }

  function close() {
    setOpen(false);
    button.current?.focus({ preventScroll: true });
  }

  function pick(day: string) {
    close();
    if (day !== value) onChange(day);
  }

  function onDayKey(e: KeyboardEvent) {
    const step: Record<string, () => string> = {
      ArrowLeft: () => addDays(cursor, -1),
      ArrowRight: () => addDays(cursor, 1),
      ArrowUp: () => addDays(cursor, -7),
      ArrowDown: () => addDays(cursor, 7),
      Home: () => addDays(cursor, -weekday(cursor)),
      End: () => addDays(cursor, 6 - weekday(cursor)),
      PageUp: () => addMonths(cursor, -1),
      PageDown: () => addMonths(cursor, 1),
    };
    if (!Object.hasOwn(step, e.key)) return;
    e.preventDefault();
    moveFocus.current = true;
    setCursor(clamp(step[e.key]()));
  }

  const now = today();
  const first = `${cursor.slice(0, 8)}01`;
  const start = addDays(first, -weekday(first));
  const weeks = Array.from({ length: 6 }, (_, w) => Array.from({ length: 7 }, (_, d) => addDays(start, w * 7 + d)))
    .filter((week) => week.some((day) => day.slice(0, 7) === first.slice(0, 7)));

  return (
    <div className="ui-field">
      <span id={`${id}-label`} onClick={() => button.current?.focus()}>{label}</span>
      <button ref={button} id={`${id}-button`} type="button" className={`ui-input ui-select${value ? '' : ' is-empty'}`} aria-haspopup="dialog" aria-expanded={open} aria-labelledby={`${id}-label ${id}-button`} disabled={disabled} onMouseDown={focusPressed} onClick={() => (open ? close() : show())}>
        <span>{value ? short(value) : 'Pilih tanggal'}</span>
        <Icon name="calendar" size={15} />
      </button>
      {open && (
        <div
          ref={popup}
          popover="manual"
          role="dialog"
          aria-label="Pilih tanggal"
          className="ui-pop ui-calendar"
          onMouseDown={focusPressed}
          onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); close(); } }}
          onBlur={(e) => { if (e.relatedTarget && e.relatedTarget !== button.current && !e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}
        >
          <div className="ui-calendar-head">
            <button type="button" className="ui-btn ui-btn-ghost ui-btn-icon is-prev" aria-label="Bulan sebelumnya" disabled={first <= MIN} onClick={() => setCursor(clamp(addMonths(cursor, -1)))}><Icon name="chevron" size={16} /></button>
            <strong aria-live="polite">{month(cursor)}</strong>
            <button type="button" className="ui-btn ui-btn-ghost ui-btn-icon is-next" aria-label="Bulan berikutnya" disabled={first.slice(0, 7) >= MAX.slice(0, 7)} onClick={() => setCursor(clamp(addMonths(cursor, 1)))}><Icon name="chevron" size={16} /></button>
          </div>
          <table>
            <thead><tr>{WEEKDAYS.map(([s, l]) => <th key={s} scope="col" abbr={l}>{s}</th>)}</tr></thead>
            <tbody onKeyDown={onDayKey}>
              {weeks.map((week) => (
                <tr key={week[0]}>
                  {week.map((day) => (
                    <td key={day}>
                      <button
                        type="button"
                        data-day={day}
                        tabIndex={day === cursor ? 0 : -1}
                        className={day.slice(0, 7) === first.slice(0, 7) ? undefined : 'is-other'}
                        aria-label={full(day)}
                        aria-pressed={day === value}
                        aria-current={day === now ? 'date' : undefined}
                        disabled={day < MIN || day > MAX}
                        onClick={() => pick(day)}
                      >{Number(day.slice(8))}</button>
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          <div className="ui-calendar-foot">
            <button type="button" className="ui-btn ui-btn-ghost" onClick={() => pick(now)}>Hari ini</button>
            <button type="button" className="ui-btn ui-btn-ghost" onClick={() => pick(addDays(now, 1))}>Besok</button>
            {value && <button type="button" className="ui-btn ui-btn-ghost" onClick={() => pick('')}>Hapus</button>}
          </div>
        </div>
      )}
    </div>
  );
}
