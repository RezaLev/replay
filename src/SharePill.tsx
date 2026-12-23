import type { Project } from './types';

export type ShareState = 'public' | 'shared' | 'private';

/** Current sharing status of a folder the user owns: Publik / Dibagikan / Tidak dibagikan. */
export function shareState(p: Project): ShareState {
  if (p.publicVisibility === 'public') return 'public';
  return (p.sharedWithCount || 0) > 0 ? 'shared' : 'private';
}

export const SHARE_LABEL: Record<ShareState, string> = { public: 'Publik', shared: 'Dibagikan', private: 'Tidak dibagikan' };

export default function SharePill({ project }: { project: Project }) {
  if (project.access && project.access !== 'owner') return null;
  const s = shareState(project);
  const title = s === 'public'
    ? `Siapa saja dengan tautan dapat melihat${project.publicExpiresAt ? ` · berlaku hingga ${new Date(project.publicExpiresAt).toLocaleDateString('id-ID')}` : ''}`
    : s === 'shared' ? `Dibagikan ke ${project.sharedWithCount} pengguna` : 'Hanya Anda yang dapat membuka folder ini';
  return <span className={`ui-badge share-pill ${s === 'public' ? 'ui-badge-ok' : 'ui-badge-muted'}`} title={title}>{SHARE_LABEL[s]}</span>;
}
