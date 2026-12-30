import changelog from '../CHANGELOG.md?raw';
import { version as APP_VERSION } from '../package.json';
import { formatDay } from './datetime.ts';
import { inlineParts, parseChangelog } from './releases.ts';
import { PageTitle } from './TopBar.tsx';

const RELEASES = parseChangelog(changelog);

function Inline({ text }: { text: string }) {
  return inlineParts(text).map((p, i) => p.kind === 'code' ? <code key={i} className="doc-wrap">{p.text}</code> : p.kind === 'bold' ? <strong key={i}>{p.text}</strong> : p.text);
}

export default function Changelog() {
  return <main className="adm-page doc-page doc-page-single">
    <div className="adm-doc">
      <PageTitle title="Changelog" subtitle="Yang berubah di tiap versi Replay, terbaru di atas." />
      <div className="adm-doc-body">
        {RELEASES.map(r => (
          <section key={r.version} aria-labelledby={`v${r.version}`}>
            <div className="log-meta">
              <span className="log-version">v{r.version}</span>
              {r.version === APP_VERSION && <span className="log-current">Versi ini</span>}
              <time dateTime={r.date}>{formatDay(r.date)}</time>
              {r.kit && <span>Kit <code>{r.kit}</code></span>}
            </div>
            <h2 id={`v${r.version}`}><Inline text={r.title} /></h2>
            {r.blocks.map((b, i) => b.type === 'list'
              ? <ul key={i} className="doc-list">{b.items.map((item, j) => <li key={j}><Inline text={item} /></li>)}</ul>
              : <p key={i}><Inline text={b.text} /></p>)}
          </section>
        ))}
      </div>
    </div>
  </main>;
}
