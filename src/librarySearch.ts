// Shared handle for the library search input (⌘K target).
// The library page gives its search <input> this id; the sidebar and ⌘K shortcut focus it.
export const LIBRARY_SEARCH_ID = 'library-search';

/** Focus the library search input. Returns false when it is not mounted (not on the library page). */
export function focusLibrarySearch(): boolean {
  const el = document.getElementById(LIBRARY_SEARCH_ID) as HTMLInputElement | null;
  if (!el) return false;
  el.focus();
  el.select?.();
  return true;
}
