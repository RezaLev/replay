/** Date/time labels in WIB (Asia/Jakarta), independent of the viewer's local time zone. Pure, so tests/ can import it. */
const TZ = 'Asia/Jakarta';
const valid = (value?: string | null): value is string => !!value && Number.isFinite(Date.parse(value));
const dayFmt = new Intl.DateTimeFormat('id-ID', { timeZone: TZ, day: 'numeric', month: 'short', year: 'numeric' });
const ymdFmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
const hm = (d: Date, seconds: boolean) =>
  new Intl.DateTimeFormat('id-ID', { timeZone: TZ, hour: '2-digit', minute: '2-digit', ...(seconds ? { second: '2-digit' } : {}), hour12: false })
    .format(d)
    .replaceAll('.', ':');
/** Calendar day number in WIB (days since epoch). */
const wibDay = (d: Date) => Date.parse(`${ymdFmt.format(d)}T00:00:00Z`) / 86400000;

/** Calendar day (YYYY-MM-DD), e.g. "23 Des 2026". */
export const formatDay = (ymd: string): string => dayFmt.format(new Date(`${ymd}T00:00:00+07:00`));

/** Day in WIB of a timestamp, e.g. "23 Des 2026". "—" when unknown. */
export const formatDayWib = (value?: string | null): string => (valid(value) ? dayFmt.format(new Date(value)) : '—');

/** Day and month in WIB, e.g. "12 Jan", for dates less than a year away. */
export const formatDayMonthWib = (value: string): string =>
  new Intl.DateTimeFormat('id-ID', { timeZone: TZ, day: 'numeric', month: 'short' }).format(new Date(value));

/** Start date + time in WIB, e.g. "23 Des 2026 · 08:12:03 WIB". */
export const formatDateTimeWib = (value?: string | null): string => {
  if (!valid(value)) return 'Waktu tidak tersedia';
  const d = new Date(value);
  return `${dayFmt.format(d)} · ${hm(d, true)} WIB`;
};

/** Compact start label in WIB: "Hari ini · 08:12", "Kemarin · 08:12", "3 hari lalu · 08:12", else "20 Des 2026 · 08:12". "—" when unknown. */
export const formatRelDayTimeWib = (value?: string | null, now: Date = new Date()): string => {
  if (!valid(value)) return '—';
  const d = new Date(value);
  const days = wibDay(now) - wibDay(d);
  const day = days === 0 ? 'Hari ini' : days === 1 ? 'Kemarin' : days > 1 && days < 7 ? `${days} hari lalu` : dayFmt.format(d);
  return `${day} · ${hm(d, false)}`;
};
