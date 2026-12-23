import type { ReactNode } from 'react';
import { Icon } from './icons.tsx';
import { splitTitle } from './utils.tsx';

export interface PageTitleProps {
  title: string;
  subtitle?: ReactNode;
  badge?: ReactNode;
  /** Right-aligned on the title row; wraps under the title on narrow screens. */
  actions?: ReactNode;
  /** Shows a small ghost back button before the title. */
  back?: () => void;
  backLabel?: string;
  /** Smaller title for pages that need vertical room (player). */
  compact?: boolean;
  /** Compact only: short text after the description that never truncates (e.g. the run's start time). */
  meta?: ReactNode;
}

/** Page header at the top of the content area: big title (the page's h1) with a description underneath. */
export function PageTitle({ title, subtitle, badge, actions, back, backLabel = 'Kembali', compact = false, meta }: PageTitleProps) {
  if (compact) {
    const { name, context } = splitTitle(title);
    const desc = [...context, typeof subtitle === 'string' ? subtitle : ''].filter(Boolean).join(' · ');
    return (
      <div className="page-head page-head-compact">
        {back && (
          <button type="button" className="page-back" onClick={back} aria-label={backLabel} title={backLabel}>
            <Icon name="back" size={16} />
          </button>
        )}
        <div className="page-head-main">
          <h1 className="page-title" title={title}>{name}</h1>
          {(badge || desc || meta || (subtitle && typeof subtitle !== 'string')) && (
            <p className="page-sub">
              {badge}
              {desc && <span className="page-sub-text" title={desc}>{desc}</span>}
              {typeof subtitle !== 'string' && subtitle}
              {meta && <span className="page-sub-meta">{meta}</span>}
            </p>
          )}
        </div>
        {actions && <div className="page-actions">{actions}</div>}
      </div>
    );
  }
  return (
    <div className={`page-head${compact ? ' page-head-compact' : ''}`}>
      {back && (
        <button type="button" className="page-back" onClick={back} aria-label={backLabel} title={backLabel}>
          <Icon name="back" size={16} />
        </button>
      )}
      <div className="page-head-main">
        <div className="page-head-row">
          <h1 className="page-title" title={title}>{title}</h1>
          {badge}
        </div>
        {subtitle && <p className="page-sub">{subtitle}</p>}
      </div>
      {actions && <div className="page-actions">{actions}</div>}
    </div>
  );
}

export default PageTitle;
