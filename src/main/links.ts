const ALLOWED_PATHS = /^\/jackf007\/tabello\/((issues|releases)(\/|$)|blob\/main\/docs\/[\w-]+\.md$)/i;

/** The only pages TaBello opens in the browser: its own on GitHub (reports, releases, documentation). */
export function isExternalLink(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === 'https:' &&
      parsed.hostname === 'github.com' &&
      parsed.port === '' &&
      !parsed.username &&
      !parsed.password &&
      ALLOWED_PATHS.test(parsed.pathname)
    );
  } catch {
    return false;
  }
}
