/** Set on a registered office PC once the server confirms it (session.tsx). */
export const OFFICE_PC_KEY = 'divhelp.office_pc';

/**
 * Two offline lists (John, 7 Dec 2026). An office PC keeps every file, so it opens, saves and
 * prints with no internet. Any other browser, such as the Proprietor's phone, keeps only his
 * screens, so it does not download the PC's database engine and the PDF fonts on mobile data.
 * Called at start-up and again when a browser becomes an office PC: registering the other
 * script at the same scope replaces the worker, and the full list downloads before it takes
 * over, so a PC never runs half-updated.
 */
export function registerOfflineWorker(): void {
  // The workers exist only in a build; the dev server has none.
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  const script = localStorage.getItem(OFFICE_PC_KEY) === null ? '/sw-phone.js' : '/sw.js';
  void navigator.serviceWorker.register(script, { scope: '/' }).catch(() => undefined);
}
