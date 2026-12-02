/**
 * Option checks and URL defaults shared by the Docusaurus plugin and the
 * Astro integration. The checks are plain code: Docusaurus mixes a
 * plugin's joi schema into its own joi instance, and a second joi copy
 * fails with "Cannot mix different versions of joi schemas".
 */

/** Where the names JSON is served unless an option says otherwise. */
export const DEFAULT_NAMES_URL = '/doc-intelli-hint/names.json';
/** Where the info JSON is served unless an option says otherwise. */
export const DEFAULT_INFO_URL = '/doc-intelli-hint/info.json';

const LANGUAGES = ['python'];

/**
 * Throws on a malformed shared option: string URLs, string-array lists,
 * and only built-in languages. Warns on an option name outside `known`,
 * which is a typo the integration would otherwise ignore. Each caller
 * checks `exclude` itself: the rehype pass also takes RegExps there.
 */
export function checkCommonOptions(raw: Record<string, unknown>, known: readonly string[]): void {
  const unknownKeys = Object.keys(raw).filter((key) => !known.includes(key));
  if (unknownKeys.length > 0) {
    console.warn(
      `doc-intelli-hint: ignoring unknown options ${JSON.stringify(unknownKeys)}; ` +
        `known: ${JSON.stringify(known)}`,
    );
  }
  for (const key of ['namesUrl', 'infoUrl']) {
    if (raw[key] !== undefined && typeof raw[key] !== 'string') {
      throw new Error(`doc-intelli-hint: "${key}" must be a string`);
    }
  }
  checkStringList('preferPrefixes', raw.preferPrefixes);
  checkStringList('languages', raw.languages);
  const unknown = ((raw.languages as string[] | undefined) ?? []).filter(
    (lang) => !LANGUAGES.includes(lang),
  );
  if (unknown.length > 0) {
    throw new Error(
      `doc-intelli-hint: unknown languages ${JSON.stringify(unknown)}; built in: ${JSON.stringify(LANGUAGES)}`,
    );
  }
}

/**
 * Resolve a root-relative URL under a site's base path, so
 * `/doc-intelli-hint/info.json` works on a site served under `/docs/`: like a
 * static asset path, a root-relative option URL names a path inside the
 * site. Relative and absolute URLs pass through.
 */
export function withBase(url: string, base: string | undefined): string {
  const prefix = (base ?? '/').replace(/\/+$/, '');
  if (!prefix || !url.startsWith('/') || url.startsWith('//')) return url;
  return `${prefix}${url}`;
}

/** Throws unless `value` is undefined or an array of strings. */
export function checkStringList(key: string, value: unknown): void {
  if (
    value !== undefined &&
    (!Array.isArray(value) || value.some((item) => typeof item !== 'string'))
  ) {
    throw new Error(`doc-intelli-hint: "${key}" must be an array of strings`);
  }
}
