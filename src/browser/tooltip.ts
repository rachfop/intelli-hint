/**
 * Info JSON fetching and tooltip DOM rendering/positioning for the hover
 * runtime.
 */

export interface InfoEntry {
  /** Free-form label shown as a badge, e.g. "class" or "method". */
  kind: string;
  /** Signature shown in the tooltip's pre block. */
  sig?: string;
  /** Docstring summary line shown under the signature. */
  doc?: string;
  /** Link to the symbol's reference page, relative to the info JSON. */
  url?: string;
}

export type InfoJson = Record<string, InfoEntry>;

const TOOLTIP_ID = 'intelli-hint-tooltip';
const TOOLTIP_MAX_WIDTH = 560;
/** Viewport margin kept clear around the tooltip, in px. */
const TOOLTIP_MARGIN_PX = 8;
/** Height assumed before the first measure; corrected before first paint. */
const TOOLTIP_ESTIMATED_HEIGHT = 240;
/**
 * After a failed info fetch, hovers render the bare card without asking
 * the server again for this long; the first hover after it retries.
 */
const INFO_RETRY_MS = 10_000;

let infoUrl = '';
let infoVersion = '';
let infoPromise: Promise<InfoJson> | undefined;
/** The info JSON once a fetch has landed; the fetch stays memoized above. */
let infoData: InfoJson | undefined;
/** When the last info fetch failed, from Date.now(); 0 after a success. */
let infoFailedAt = 0;
let tooltip: HTMLDivElement | null = null;

export function configureInfo(url: string, version = ''): void {
  infoUrl = url;
  infoVersion = version;
}

/** The info JSON's absolute URL: entry urls resolve against it. */
function infoHref(): string {
  const url = new URL(infoUrl, document.baseURI);
  if (infoVersion) url.searchParams.set('v', infoVersion);
  return url.href;
}

export function fetchInfoJson(): Promise<InfoJson> {
  if (!infoPromise && infoFailedAt && Date.now() - infoFailedAt < INFO_RETRY_MS) {
    return Promise.reject(new Error('intelli-hint: info JSON unavailable'));
  }
  infoPromise ??= fetch(infoHref())
    .then(async (resp) => {
      if (!resp.ok) throw new Error(`intelli-hint: HTTP ${resp.status}`);
      const data: unknown = await resp.json();
      if (typeof data !== 'object' || data === null || Array.isArray(data)) {
        throw new Error('intelli-hint: info JSON is not an object');
      }
      infoFailedAt = 0;
      infoData = data as InfoJson;
      return infoData;
    })
    .catch((err) => {
      // A transient failure (dev server restart, deploy skew) must not
      // poison every later hover: the first hover after INFO_RETRY_MS
      // fetches again.
      infoPromise = undefined;
      infoFailedAt = Date.now();
      throw err;
    });
  return infoPromise;
}

/** The info JSON once a fetch has landed, for callers that render
 * synchronously; undefined until then and after a failed fetch. */
export function loadedInfoJson(): InfoJson | undefined {
  return infoData;
}

/** A string field of an info entry, or undefined when the entry holds
 * anything else there. */
function textField(entry: Record<string, unknown>, key: keyof InfoEntry): string | undefined {
  const value = entry[key];
  return typeof value === 'string' && value ? value : undefined;
}

/**
 * The entry the info JSON holds for `id`, with every field that isn't a
 * non-empty string dropped, or null when the JSON has no object of its
 * own under `id`. Inherited keys (`constructor`, `toString`) never match.
 */
export function entryFor(data: InfoJson, id: string): Partial<InfoEntry> | null {
  if (!Object.prototype.hasOwnProperty.call(data, id)) return null;
  const raw: unknown = data[id];
  if (typeof raw !== 'object' || raw === null) return null;
  const entry = raw as Record<string, unknown>;
  return {
    kind: textField(entry, 'kind'),
    sig: textField(entry, 'sig'),
    doc: textField(entry, 'doc'),
    url: textField(entry, 'url'),
  };
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => {
    switch (c) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      default:
        return '&#39;';
    }
  });
}

/** Entry urls that are relative paths resolve against the info JSON, so
 * one file serves every page depth; root-relative ones (`/api/...`) name a
 * path on this site, even when the info JSON is served from a CDN. Only
 * http(s) results are linked. */
function entryHref(url: string): string | undefined {
  try {
    const base = url.startsWith('/') && !url.startsWith('//') ? document.baseURI : infoHref();
    const href = new URL(url, base);
    return href.protocol === 'http:' || href.protocol === 'https:' ? href.href : undefined;
  } catch {
    return undefined;
  }
}

export function clearDescribedBy(): void {
  for (const stale of Array.from(document.querySelectorAll(`[aria-describedby="${TOOLTIP_ID}"]`))) {
    stale.removeAttribute('aria-describedby');
  }
}

/** Position the tooltip against its anchor token. Must run after the
 * content is set: offsetHeight is the real measured height. */
export function placeTooltip(anchor: Element): void {
  if (!tooltip) return;
  const rect = anchor.getBoundingClientRect();
  const { innerHeight, innerWidth } = window;
  const height = tooltip.offsetHeight || TOOLTIP_ESTIMATED_HEIGHT;
  // Prefer below the token; flip above when the real height doesn't fit.
  // The CSS max-height keeps the box inside the viewport, so the clamped
  // fallback above can cover the token but never leaves the screen.
  const belowTop = rect.bottom + TOOLTIP_MARGIN_PX;
  const top =
    belowTop + height <= innerHeight - TOOLTIP_MARGIN_PX
      ? belowTop
      : Math.max(TOOLTIP_MARGIN_PX, rect.top - TOOLTIP_MARGIN_PX - height);
  const maxWidth = Math.min(
    TOOLTIP_MAX_WIDTH,
    Math.max(TOOLTIP_MARGIN_PX, innerWidth - 2 * TOOLTIP_MARGIN_PX),
  );
  const left = Math.max(
    TOOLTIP_MARGIN_PX,
    Math.min(rect.left, innerWidth - maxWidth - TOOLTIP_MARGIN_PX),
  );
  tooltip.style.top = `${top}px`;
  tooltip.style.left = `${left}px`;
  tooltip.style.maxWidth = `${maxWidth}px`;
}

/**
 * Build (or rebuild) the tooltip for the shown symbol and place it against
 * the anchor token: no badge when the info is known-missing or carries no
 * kind, "Loading…" while undefined, and the reference link only when the
 * entry carries a url.
 *
 * No `role="tooltip"`: the card holds a focusable link, which a tooltip
 * may not. The element that opened it names it in `aria-describedby`.
 */
export function renderTooltip(
  id: string,
  info: Partial<InfoEntry> | null | undefined,
  anchor: Element,
  focusOrigin: Element | null,
  onNavigate: () => void,
): void {
  tooltip ??= document.createElement('div');
  const el = tooltip;
  const badge = info?.kind
    ? `<span class="intelli-hint-kind intelli-hint-kind-${escapeHtml(info.kind)}">${escapeHtml(info.kind)}</span>`
    : '';
  const href = info?.url ? entryHref(info.url) : undefined;
  let body: string;
  if (info === undefined) {
    body = '<div class="intelli-hint-doc">Loading…</div>';
  } else {
    body =
      (info?.sig
        ? `<pre class="intelli-hint-sig"><code>${escapeHtml(info.sig)}</code></pre>`
        : '') +
      (info?.doc ? `<div class="intelli-hint-doc">${escapeHtml(info.doc)}</div>` : '') +
      (href
        ? `<a class="intelli-hint-link" href="${escapeHtml(href)}">View full reference →</a>`
        : '');
  }
  el.id = TOOLTIP_ID;
  el.className = 'intelli-hint-tooltip';
  // The qualified id reads as a locator: muted path, emphasized leaf.
  // Segments keep their real separators (a Python "path" is dotted), so
  // the id stays accurate to copy, and the leaf alone carries weight.
  const lastDot = id.lastIndexOf('.');
  const leaf = escapeHtml(id.slice(lastDot + 1));
  const path =
    lastDot > 0
      ? `<span class="intelli-hint-path">${escapeHtml(id.slice(0, lastDot))}.</span>`
      : '';
  el.innerHTML = `<div class="intelli-hint-head">${badge}<code class="intelli-hint-name">${path}${leaf}</code></div>${body}`;
  const link = el.querySelector<HTMLAnchorElement>('.intelli-hint-link');
  // Clicking the reference is a decisive act: close the tooltip so it
  // can't linger over the page it jumps to.
  link?.addEventListener('click', onNavigate);
  document.body.append(el);
  clearDescribedBy();
  // Screen readers announce the description of the focused element, which
  // for `<a href><code data-intelli-hint-id>` is the link, not the annotated code.
  (focusOrigin ?? anchor).setAttribute('aria-describedby', TOOLTIP_ID);
  placeTooltip(anchor);
}

export function destroyTooltip(): void {
  tooltip?.remove();
  tooltip = null;
}

export function hasTooltip(): boolean {
  return tooltip !== null;
}

export function tooltipLink(): HTMLAnchorElement | null {
  return tooltip?.querySelector<HTMLAnchorElement>('.intelli-hint-link') ?? null;
}

export function inTooltip(target: Node | null): boolean {
  return !!tooltip?.contains(target);
}
