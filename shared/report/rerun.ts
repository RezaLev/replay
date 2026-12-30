/**
 * "Salin perintah ulang": the Playwright command that re-runs only the given tests.
 * Titles use the run format `file › describe › test`. Arguments are single-quoted (literal in bash, zsh and
 * PowerShell); a `'` inside a name becomes `.` in the regex, so quoting never breaks.
 */
export const RERUN_GREP_MAX = 30;

const SEP = ' › ';
const quote = (s: string) => `'${s}'`;
const regex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/'/g, '.');

export function rerunCommand(titles: string[]): { command: string; count: number; grep: boolean } | null {
  const tests = [...new Set(titles.map((t) => t.trim()).filter(Boolean))];
  if (!tests.length) return null;
  const files = [...new Set(tests.map((t) => t.split(SEP)[0].replace(/\\/g, '/').replace(/'/g, '.')))];
  const names = [...new Set(tests.map((t) => t.split(SEP).pop() as string))];
  // ponytail: past the cap the grep gets unwieldy; run the whole files instead
  const grep = names.length <= RERUN_GREP_MAX;
  const parts = ['npx playwright test', ...files.map(quote)];
  // `$`: Playwright matches the full title, which ends with the test name, so a name never matches a longer one.
  if (grep) parts.push('--grep', quote(names.map(n => `${regex(n)}$`).join('|')));
  return { command: parts.join(' '), count: tests.length, grep };
}
