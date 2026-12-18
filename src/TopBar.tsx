import type { ReactNode } from 'react';
import { Icon } from './icons.tsx';

export type Crumb = string | { label: string; onClick?: () => void };

export interface TopBarProps {
  /** Shows a back button when provided. */
  back?: () => void;
  backLabel?: string;
  /** Parent path shown before the title, e.g. ['Ruang pengujian']. */
  crumbs: Crumb[];
  /** Current page / recording name (bold, truncates). */
  title?: string;
  badge?: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
}

export default function TopBar({ back, backLabel = 'Kembali', crumbs, title, badge, meta, actions }: TopBarProps) {
  return (
    <header className={`app-topbar${title ? '' : ' app-topbar-minimal'}`}>
      {back && (
        <button type="button" className="app-topbar-back" onClick={back} aria-label={backLabel} title={backLabel}>
          <Icon name="back" size={16} />
        </button>
      )}
      {crumbs.length > 0 && (
        <nav aria-label="Jejak halaman">
          <ol className="app-topbar-crumbs">
            {crumbs.map((c, i) => {
              const crumb = typeof c === 'string' ? { label: c } : c;
              return <li key={`${crumb.label}-${i}`}>{crumb.onClick ? <button type="button" onClick={crumb.onClick}>{crumb.label}</button> : <span {...(i === crumbs.length - 1 && !title ? { 'aria-current': 'page' as const } : {})}>{crumb.label}</span>}</li>;
            })}
          </ol>
        </nav>
      )}
      {title && <h1 className="app-topbar-title" title={title}>{title}</h1>}
      {badge}
      {meta && <span className="app-topbar-meta">{meta}</span>}
      <span className="app-topbar-spacer" />
      {actions && <div className="app-topbar-actions">{actions}</div>}
    </header>
  );
}

/** Page title shown at the top of the content area (the page's h1). */
export function PageTitle({ title, subtitle, badge }: { title: string; subtitle?: ReactNode; badge?: ReactNode }) {
  return (
    <div className="page-head">
      <div className="page-head-row">
        <h1 className="page-title">{title}</h1>
        {badge}
      </div>
      {subtitle && <p className="page-sub">{subtitle}</p>}
    </div>
  );
}
