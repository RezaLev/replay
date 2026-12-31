import React, { useMemo } from 'react';
import './styles/history.css';
import './styles/trends.css';
import { Icon } from './icons.tsx';
import { formatTime, splitTitle } from './utils.tsx';
import { formatDayWib } from './datetime.ts';
import { buildTrends, SLOW_GROUP, SLOW_GROUP_MIN, TREND_WEEKS, type TrendWeek } from '../shared/trends.ts';
import type { Project, RunSummary } from './types';

const PERIOD = `${TREND_WEEKS} minggu terakhir`;
/** Local time zone, like the weeks themselves. */
const dayLabel = (ms: number) => new Date(ms).toLocaleDateString('id-ID', { day: 'numeric', month: 'short' });
const lastDay = (w: TrendWeek) => { const d = new Date(w.end); d.setDate(d.getDate() - 1); return d.getTime(); };
/** Tenths of a second below a minute (a 1 s change must be visible), else m:ss. */
const seconds = (ms: number) => (ms < 59_950
  ? `${(ms / 1000).toLocaleString('id-ID', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} dtk`
  : formatTime(Math.round(ms / 1000)));

function TestName({ title }: { title: string }) {
  const { name, context } = splitTitle(title);
  return (
    <span className="trend-name">
      <span className="lib-title">{name}</span>
      {context.length > 0 && <span className="lib-sub">{context.join(' › ')}</span>}
    </span>
  );
}

function Week({ week }: { week: TrendWeek }) {
  const range = `${dayLabel(week.start)} – ${dayLabel(lastDay(week))}`;
  return (
    <li className={`trend-week${week.current ? ' is-current' : ''}`} data-testid="trend-week">
      <span className="sr-only">{`Minggu ${range}${week.current ? ', belum selesai' : ''}: ${week.rate === null ? 'tidak ada hasil' : `${week.rate}% berhasil, ${week.passed} dari ${week.total} rekaman`}`}</span>
      <span className="trend-date" title={range} aria-hidden="true">{dayLabel(week.start)}</span>
      {week.current && <em className="trend-now" aria-hidden="true">berjalan</em>}
      <span className={`trend-bar${week.rate === null ? ' is-gap' : ''}`} style={{ '--rate': `${week.rate ?? 0}%` } as React.CSSProperties} title={range} aria-hidden="true">
        <strong>{week.rate === null ? '—' : `${week.rate}%`}</strong>
      </span>
      <span className="trend-count" aria-hidden="true">{week.rate !== null && `${week.passed}/${week.total}`}</span>
    </li>
  );
}

/** Folder "Tren" tab. `runs`: the folder's active runs, as in the Rekaman and Batch tabs. */
export default function Trends({ project, onOpen }: { project: Project; onOpen: (project: Project, run: RunSummary) => void }) {
  const runs = useMemo(() => project.runs.filter(r => !r.archivedAt), [project]);
  const t = useMemo(() => buildTrends(runs), [runs]);

  if (!t.total) {
    return (
      <div className="ui-empty lib-state">
        <span className="lib-empty-icon"><Icon name="folder" size={22} /></span>
        <strong>Belum ada tren</strong>
        <p>{runs.length ? `Tidak ada tes yang berhasil atau gagal dalam ${PERIOD}.` : 'Jalankan pengujian, lalu perkembangan hasilnya tampil di sini.'}</p>
      </div>
    );
  }

  return (
    <section className="trends" aria-label="Tren hasil tes">
      <section className="trend-card trend-card-wide" aria-labelledby="trend-rate">
        <h2 id="trend-rate">Tingkat keberhasilan per minggu</h2>
        <p>{`${PERIOD}, mulai hari Senin. Angka kecil: rekaman berhasil/jumlah rekaman. Yang dilewati tidak dihitung.`}</p>
        <ol className="trend-weeks">{t.weeks.map(w => <Week key={w.start} week={w} />)}</ol>
      </section>

      <section className="trend-card" aria-labelledby="trend-failing">
        <h2 id="trend-failing">Paling sering gagal</h2>
        <p>{`Dalam ${PERIOD}. Klik untuk membuka rekaman gagal terbaru.`}</p>
        {t.failing.length ? (
          <ol className="trend-list" aria-labelledby="trend-failing">
            {t.failing.map(f => {
              const run = runs.find(r => r.id === f.lastFailedRunId);
              return (
                <li key={f.title}>
                  <button type="button" className="history-row" onClick={() => run && onOpen(project, run)}>
                    <TestName title={f.title} />
                    <span className="trend-value">
                      <strong>{f.failed} dari {f.attempts} gagal</strong>
                      <span>Terakhir {formatDayWib(f.lastFailedAt)}</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        ) : <p className="trend-none">Tidak ada tes yang gagal.</p>}
      </section>

      <section className="trend-card" aria-labelledby="trend-slower">
        <h2 id="trend-slower">Makin lambat</h2>
        <p>{`Durasi tengah (median) ${SLOW_GROUP} hasil berhasil terbaru dibanding ${SLOW_GROUP} sebelumnya.`}</p>
        {t.slower.length ? (
          <ol className="trend-list" aria-labelledby="trend-slower">
            {t.slower.map(s => (
              <li key={s.title} className="trend-row">
                <TestName title={s.title} />
                <span className="trend-value">
                  <strong>+{Math.round(s.increase * 100)}%</strong>
                  <span><span className="sr-only">dari </span>{seconds(s.before)} <span aria-hidden="true">→</span><span className="sr-only">menjadi</span> {seconds(s.after)}</span>
                </span>
              </li>
            ))}
          </ol>
        ) : <p className="trend-none">{t.comparable ? 'Tidak ada tes yang makin lambat.' : `Data belum cukup. Perlu minimal ${SLOW_GROUP + SLOW_GROUP_MIN} hasil berhasil untuk tes yang sama.`}</p>}
      </section>
    </section>
  );
}
