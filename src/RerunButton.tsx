import { Icon } from './icons.tsx';
import { rerunCommand } from '../shared/report/rerun.ts';

type Notify = (text: string, tone?: 'ok' | 'error') => void;

/** Copies the Playwright command that runs exactly these scenarios (any status), e.g. for an AI agent. */
export async function copyRunCommand(titles: string[], onNotify?: Notify, what = 'skenario ini') {
  const cmd = rerunCommand(titles);
  if (!cmd) return;
  try {
    await navigator.clipboard.writeText(cmd.command);
    onNotify?.(cmd.grep
      ? `Perintah untuk menjalankan ${titles.length > 1 ? `${cmd.count} ${what}` : what} disalin.`
      : `Perintah disalin. Lebih dari ${cmd.count - 1} tes: seluruh file dijalankan ulang.`);
  } catch {
    onNotify?.('Gagal menyalin ke clipboard.', 'error');
  }
}

/** "Jalankan ulang yang gagal": copies the command that re-runs only the given failed tests. */
export default function RerunButton({ titles, label = 'Salin perintah: ulang yang gagal', compact = false, onNotify }: { titles: string[]; label?: string; /** Icon + count only (tight table rows); the label stays in the tooltip. */ compact?: boolean; onNotify?: Notify }) {
  const cmd = rerunCommand(titles);
  if (!cmd) return null;
  const tip = `${label}. Menyalin perintah Playwright yang hanya menjalankan ulang ${cmd.count} tes gagal. Tempel di terminal proyek atau berikan ke AI agent.\n\n${cmd.command}`;
  return (
    <button type="button" className="ui-btn report-rerun" onClick={() => copyRunCommand(titles, onNotify, 'tes gagal')} title={tip} aria-label={`${label} (${cmd.count} tes gagal)`}>
      <Icon name="terminal" size={15} />{!compact && <span className="report-btn-label">{label}</span>}<span className="report-rerun-count">{cmd.count}</span>
    </button>
  );
}
