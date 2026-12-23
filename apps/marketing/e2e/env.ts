/** Shared by playwright.config.ts and the specs: what the e2e build is pointed at. */
export const PORT = 3101;
/** Nothing listens here: the build falls back to the snapshot, the browser is answered by page.route. */
export const E2E_API = 'http://127.0.0.1:4999';
export const E2E_ANALYTICS = `http://localhost:${PORT}/e2e-analytics.js`;
