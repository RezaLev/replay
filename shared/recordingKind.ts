/**
 * Recordings of native apps (Android, macOS, Windows) come from Appium, not Playwright: `npx playwright test` cannot
 * re-run them, and they have no network requests. The type is not stored: collect_mobile.py always writes video.mp4,
 * while Playwright (web and Electron) records .webm. Public pages have no extension in the URL, so the server sends `appium`.
 */
export const isAppium = (run: { video?: string | null; appium?: boolean }): boolean => run.appium ?? /\.mp4$/i.test(run.video || '');
