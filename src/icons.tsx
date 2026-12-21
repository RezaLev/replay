import React from 'react';

export type IconName =
  | 'library'
  | 'folder'
  | 'search'
  | 'upload'
  | 'chevron'
  | 'back'
  | 'play'
  | 'settings'
  | 'archive'
  | 'trash'
  | 'share'
  | 'edit'
  | 'restore'
  | 'logout'
  | 'plus'
  | 'menu'
  | 'close'
  | 'copy'
  | 'check'
  | 'guide'
  | 'download'
  | 'users'
  | 'more'
  | 'grid'
  | 'list'
  | 'folder-plus'
  | 'eye'
  | 'eye-off'
  | 'panel-left'
  | 'external'
  | 'play-fill';

/**
 * Icons live in public/icons/<name>.svg (single source). Rendered as a CSS mask so they
 * inherit `color` like inline SVG did; see .icon in styles/ui.css.
 */
export function Icon({ name, size = 20 }: { name: IconName; size?: number }) {
  return <span className="icon" style={{ '--icon': `url(/icons/${name}.svg)`, '--s': `${size}px` } as React.CSSProperties} aria-hidden="true" />;
}
