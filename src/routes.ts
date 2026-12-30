/** Which list the Player shows, carried in the URL as ?daftar=… so reloads and moving through the list keep it. */
export type ListKind = 'batch' | 'skema';
export const LIST_PARAM = 'daftar';
export const parseListKind = (search: string): ListKind | undefined => {
  const v = new URLSearchParams(search).get(LIST_PARAM);
  return v === 'batch' || v === 'skema' ? v : undefined;
};

export type LibraryTab = 'recordings' | 'archive' | 'trash';

export type AppRoute =
  | { view: 'library'; tab: LibraryTab; folderId: string | null }
  | { view: 'settings' }
  | { view: 'admin' }
  | { view: 'guide' }
  | { view: 'changelog' }
  /** list: which list the Player shows (opened from the folder's Batch / Skema tab); none otherwise. */
  | { view: 'player'; projectId: string; runId: string; list?: ListKind }
  | { view: 'demo' }
  /** Unknown address: shown as a 404 page, the URL is kept. */
  | { view: 'notfound' };

export function parseRoute(pathname: string, search = ''): AppRoute {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  if (path === '/settings') return { view: 'settings' };
  if (path === '/admin') return { view: 'admin' };
  if (path === '/panduan') return { view: 'guide' };
  if (path === '/changelog') return { view: 'changelog' };
  if (path === '/archive') return { view: 'library', tab: 'archive', folderId: null };
  if (path === '/trash') return { view: 'library', tab: 'trash', folderId: null };
  if (path === '/demo') return { view: 'demo' };
  const folder = path.match(/^\/folders\/([a-f0-9]{16})$/);
  if (folder) return { view: 'library', tab: 'recordings', folderId: folder[1] };
  const rec = path.match(/^\/recordings\/([a-f0-9]{16})\/([a-f0-9]{20})$/);
  if (rec) {
    const list = parseListKind(search);
    return list ? { view: 'player', projectId: rec[1], runId: rec[2], list } : { view: 'player', projectId: rec[1], runId: rec[2] };
  }
  if (path === '/' || path === '/index.html') return { view: 'library', tab: 'recordings', folderId: null };
  return { view: 'notfound' };
}

export function routePath(route: AppRoute): string {
  if (route.view === 'settings') return '/settings';
  if (route.view === 'admin') return '/admin';
  if (route.view === 'guide') return '/panduan';
  if (route.view === 'changelog') return '/changelog';
  if (route.view === 'demo') return '/demo';
  if (route.view === 'notfound') return location.pathname;
  if (route.view === 'player') return `/recordings/${route.projectId}/${route.runId}${route.list ? `?${LIST_PARAM}=${route.list}` : ''}`;
  if (route.folderId) return `/folders/${route.folderId}`;
  if (route.tab === 'archive') return '/archive';
  if (route.tab === 'trash') return '/trash';
  return '/';
}
