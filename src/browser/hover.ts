/**
 * The hover runtime every adapter shares: hovering (or keyboard-focusing)
 * any element with `data-quick-ref-id` highlights every element carrying the
 * same id on the page and opens an IDE-style tooltip with the symbol's
 * signature and docstring summary, loaded lazily from the info JSON.
 *
 * Framework-free and driven by document-level event delegation, so it
 * works on prose mentions and code blocks alike whether the ids were
 * stamped at build time (Docusaurus) or in the browser (every other site).
 */

export interface HoverConfig {
  /** Absolute or page-relative URL of the info JSON. */
  infoUrl: string;
  /** Appended to the info fetch as `?v=` to bust stale caches. */
  version?: string;
}

interface InfoEntry {
  /** Free-form label shown as a badge, e.g. "class" or "method". */
  kind: string;
  /** Signature shown in the tooltip's pre block. */
  sig?: string;
  /** Docstring summary line shown under the signature. */
  doc?: string;
  /** Link to the symbol's reference page, relative to the info JSON. */
  url?: string;
}

type InfoJson = Record<string, InfoEntry>;

const TOOLTIP_ID = 'quick-ref-tooltip';
const TOOLTIP_MAX_WIDTH = 560;
/** Viewport margin kept clear around the tooltip, in px. */
const TOOLTIP_MARGIN_PX = 8;
/** Height assumed before the first measure; corrected before first paint. */
const TOOLTIP_ESTIMATED_HEIGHT = 240;
/** Tooltip delay: show after the pointer rests this long on a symbol. */
const HOVER_DELAY_MS = 150;
/** Pointer movement beyond this resets the delay (cursor "passing through"). */
const HOVER_MOVE_TOLERANCE_PX = 6;
/**
 * Grace period after the pointer leaves the token or tooltip before the
 * tooltip hides, so the pointer can cross the gap and reach its link.
 */
const HIDE_GRACE_MS = 300;
/**
 * How long a shown tooltip may wait for the info JSON before falling back
 * to a visible "Loading…" placeholder. The fetch starts at hover intent,
 * during the settle delay, so the placeholder appears only when the fetch
 * outruns the grace period.
 */
const INFO_GRACE_MS = 600;
/**
 * After a failed info fetch, hovers render the bare card without asking
 * the server again for this long; the first hover after it retries.
 */
const INFO_RETRY_MS = 10_000;

let infoUrl = '';
let infoVersion = '';
let infoPromise: Promise<InfoJson> | undefined;
let infoCache: InfoJson | undefined;
/** When the last info fetch failed, from Date.now(); 0 after a success. */
let infoFailedAt = 0;

/** The info JSON's absolute URL: entry urls resolve against it. */
function infoHref(): string {
  const url = new URL(infoUrl, document.baseURI);
  if (infoVersion) url.searchParams.set('v', infoVersion);
  return url.href;
}

function fetchInfoJson(): Promise<InfoJson> {
  if (!infoPromise && infoFailedAt && Date.now() - infoFailedAt < INFO_RETRY_MS) {
    return Promise.reject(new Error('quick-ref: info JSON unavailable'));
  }
  infoPromise ??= fetch(infoHref())
    .then(async (resp) => {
      if (!resp.ok) throw new Error(`quick-ref: HTTP ${resp.status}`);
      const data: unknown = await resp.json();
      if (typeof data !== 'object' || data === null || Array.isArray(data)) {
        throw new Error('quick-ref: info JSON is not an object');
      }
      infoFailedAt = 0;
      return data as InfoJson;
    })
    .catch((err) => {
      // A transient failure (dev server restart, deploy skew) must not
      // poison every later hover: drop the cached rejection so the first
      // hover after INFO_RETRY_MS retries the fetch. Until then, hovers
      // reuse the failure instead of refetching on every settle.
      infoPromise = undefined;
      infoFailedAt = Date.now();
      throw err;
    });
  return infoPromise;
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
function entryFor(data: InfoJson, id: string): Partial<InfoEntry> | null {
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

interface PendingShow {
  id: string;
  el: Element;
  x: number;
  y: number;
  timer: ReturnType<typeof setTimeout>;
}

let started = false;
let hoverCapable = false;
let pending: PendingShow | null = null;
let shownId: string | null = null;
let shownEl: Element | null = null;
/** The shown tooltip was opened by keyboard focus, not the pointer. */
let shownByFocus = false;
/** The element whose keyboard focus opened the tooltip. */
let focusOrigin: Element | null = null;
let highlightEls: Element[] = [];
let tooltip: HTMLDivElement | null = null;
let hideTimer: ReturnType<typeof setTimeout> | undefined;
let graceTimer: ReturnType<typeof setTimeout> | undefined;
/** Watches the page while a tooltip is shown, for its anchor's removal. */
let anchorObserver: MutationObserver | undefined;
/** Set while the runtime moves focus itself; onFocusIn then opens nothing. */
let quietFocus = false;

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

/**
 * Build (or rebuild) the tooltip for the shown symbol and place it against
 * the anchor token: no badge when the info is known-missing or carries no
 * kind, "Loading…" while undefined, and the reference link only when the
 * entry carries a url.
 *
 * The card carries no `role="tooltip"`: a tooltip may not contain
 * focusable content, and the card's reference link takes focus. The card
 * stays a plain container, and the element that opened it (the focused
 * link when keyboard focus opened it) names it in `aria-describedby`, so
 * screen readers announce the card's text as that element's description.
 */
function renderTooltip(
  id: string,
  info: Partial<InfoEntry> | null | undefined,
  anchor: Element,
): void {
  tooltip ??= document.createElement('div');
  const el = tooltip;
  const badge = info?.kind
    ? `<span class="quick-ref-kind quick-ref-kind-${escapeHtml(info.kind)}">${escapeHtml(info.kind)}</span>`
    : '';
  const href = info?.url ? entryHref(info.url) : undefined;
  let body: string;
  if (info === undefined) {
    body = '<div class="quick-ref-doc">Loading…</div>';
  } else {
    body =
      (info?.sig ? `<pre class="quick-ref-sig"><code>${escapeHtml(info.sig)}</code></pre>` : '') +
      (info?.doc ? `<div class="quick-ref-doc">${escapeHtml(info.doc)}</div>` : '') +
      (href
        ? `<a class="quick-ref-link" href="${escapeHtml(href)}">View full reference →</a>`
        : '');
  }
  el.id = TOOLTIP_ID;
  el.className = 'quick-ref-tooltip';
  // The qualified id reads as a locator: muted path, emphasized leaf.
  // Segments keep their real separators (a Python "path" is dotted), so
  // the id stays accurate to copy, and the leaf alone carries weight.
  const lastDot = id.lastIndexOf('.');
  const leaf = escapeHtml(id.slice(lastDot + 1));
  const path =
    lastDot > 0 ? `<span class="quick-ref-path">${escapeHtml(id.slice(0, lastDot))}.</span>` : '';
  el.innerHTML = `<div class="quick-ref-head">${badge}<code class="quick-ref-name">${path}${leaf}</code></div>${body}`;
  const link = el.querySelector<HTMLAnchorElement>('.quick-ref-link');
  // Clicking the reference is a decisive act: close the tooltip so it
  // can't linger over the page it jumps to.
  link?.addEventListener('click', () => hide());
  document.body.append(el);
  clearDescribedBy();
  // Screen readers announce the description of the focused element, which
  // for `<a href><code data-quick-ref-id>` is the link, not the annotated code.
  (focusOrigin ?? anchor).setAttribute('aria-describedby', TOOLTIP_ID);
  placeTooltip(anchor);
}

function clearDescribedBy(): void {
  for (const stale of Array.from(document.querySelectorAll(`[aria-describedby="${TOOLTIP_ID}"]`))) {
    stale.removeAttribute('aria-describedby');
  }
}

/** Position the tooltip against its anchor token. Must run after the
 * content is set: offsetHeight is the real measured height. */
function placeTooltip(anchor: Element): void {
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

function destroyTooltip(): void {
  tooltip?.remove();
  tooltip = null;
}

function clearHighlight(): void {
  for (const el of highlightEls) el.classList.remove('quick-ref-hl');
  highlightEls = [];
  clearDescribedBy();
}

/**
 * Hide the tooltip once its anchor (or the element whose focus opened it)
 * leaves the document. Client-side navigation (React Router, Astro view
 * transitions, Material's instant loading) removes the anchor without a
 * mouseout or focusout, so the shown tooltip watches for it.
 */
function checkAnchor(): void {
  if (!shownId) return;
  if (!shownEl?.isConnected || (focusOrigin && !focusOrigin.isConnected)) {
    hide();
    return;
  }
  highlightEls = highlightEls.filter((el) => el.isConnected);
}

/**
 * Open the tooltip for `id` against `el`.
 *
 * @param origin The element whose keyboard focus opened the tooltip, or
 *   null when the pointer opened it.
 */
function show(el: Element, id: string, origin: Element | null = null): void {
  clearHighlight();
  shownId = id;
  shownEl = el;
  shownByFocus = origin !== null;
  focusOrigin = origin;
  highlightEls = Array.from(
    document.querySelectorAll(`[data-quick-ref-id="${CSS.escape(id)}"]`),
  ).filter((target) => !inTooltip(target));
  for (const target of highlightEls) target.classList.add('quick-ref-hl');
  destroyTooltip();
  clearTimeout(graceTimer);
  anchorObserver ??= new MutationObserver(checkAnchor);
  // The root element: client-side navigation may replace <body> itself.
  anchorObserver.observe(document.documentElement, { childList: true, subtree: true });
  if (infoCache) {
    renderTooltip(id, entryFor(infoCache, id), el);
  } else {
    // If the info arrives within the grace period the tooltip stays
    // unmounted until then, so it appears once, fully formed.
    void fetchInfoJson()
      .then((data) => {
        infoCache = data;
        // Only apply if the user is still on this symbol.
        if (shownId === id) renderTooltip(id, entryFor(data, id), el);
      })
      .catch(() => {
        if (shownId === id) renderTooltip(id, null, el);
      });
    graceTimer = setTimeout(() => {
      // Content too slow: show the placeholder rather than nothing.
      if (shownId === id && !tooltip) renderTooltip(id, undefined, el);
    }, INFO_GRACE_MS);
  }
}

function hide(): void {
  cancelPending();
  cancelHide();
  clearTimeout(graceTimer);
  clearHighlight();
  shownId = null;
  shownEl = null;
  shownByFocus = false;
  focusOrigin = null;
  anchorObserver?.disconnect();
  destroyTooltip();
}

function cancelPending(): void {
  if (pending) {
    clearTimeout(pending.timer);
    pending = null;
  }
}

function cancelHide(): void {
  clearTimeout(hideTimer);
}

/** Leaving the token (or the tooltip's own edge) schedules the hide with
 * a grace period, so the pointer can travel to the reference link. */
function scheduleHide(): void {
  cancelHide();
  hideTimer = setTimeout(hide, HIDE_GRACE_MS);
}

function inTooltip(target: Node | null): boolean {
  return !!tooltip?.contains(target);
}

function onMouseOver(e: MouseEvent): void {
  // Touch screens synthesize mouseover on tap; the cue is hidden there,
  // so the tooltip should not appear either.
  if (!hoverCapable) return;
  // The pointer entered the tooltip: it's being interacted with, not
  // abandoned. Never treat tooltip contents as a fresh symbol hover.
  if (inTooltip(e.target as Node)) {
    cancelHide();
    return;
  }
  const el = (e.target as Element | null)?.closest?.('[data-quick-ref-id]') as Element | null;
  if (!el) return;
  const id = el.getAttribute('data-quick-ref-id');
  if (!id) return;
  // Moving straight from the token/tooltip to another symbol keeps the
  // current tooltip until the new one settles.
  cancelHide();
  if (id === shownId) {
    // Back on the shown token: a pending timer armed for another symbol
    // must die, or its tooltip would pop while the pointer rests here.
    cancelPending();
    return;
  }
  // Fresh target: restart the settle timer. If the pointer is really
  // resting, this fires; if it keeps moving, onMouseMove keeps pushing
  // the timer out so a pass-through never pops the tooltip.
  cancelPending();
  // Start loading the info now, during the settle delay, so the tooltip
  // can appear fully formed when the timer fires.
  if (!infoCache) void fetchInfoJson().catch(() => {});
  pending = {
    id,
    el,
    x: e.clientX,
    y: e.clientY,
    timer: setTimeout(() => {
      pending = null;
      // A page swap (client-side navigation, a re-render) can remove the
      // token during the settle delay; the token is gone, so is the hover.
      if (el.isConnected) show(el, id);
    }, HOVER_DELAY_MS),
  };
}

function onMouseMove(e: MouseEvent): void {
  if (inTooltip(e.target as Node)) cancelHide();
  const p = pending;
  if (!p) return;
  const moved = Math.abs(e.clientX - p.x) + Math.abs(e.clientY - p.y);
  if (moved > HOVER_MOVE_TOLERANCE_PX) {
    // Still in motion: delay until the pointer settles.
    clearTimeout(p.timer);
    p.x = e.clientX;
    p.y = e.clientY;
    p.timer = setTimeout(() => {
      pending = null;
      if (p.el.isConnected) show(p.el, p.id);
    }, HOVER_DELAY_MS);
  }
}

function onMouseOut(e: MouseEvent): void {
  const target = e.target as Element | null;
  const fromToken = target?.closest?.('[data-quick-ref-id]');
  const fromTooltip = inTooltip(target);
  if (!fromToken && !fromTooltip) return;
  const to = e.relatedTarget as Element | null;
  if (to && (to.closest?.('[data-quick-ref-id]') || inTooltip(to))) {
    // Still connected (token -> tooltip or tooltip -> token).
    cancelHide();
    return;
  }
  // Off the token entirely: the pending settle timer dies with it, or
  // the tooltip would pop under a pointer resting on plain text. A
  // tooltip opened by keyboard focus stays until focus moves.
  cancelPending();
  if (!shownByFocus) scheduleHide();
}

/**
 * The annotated element a focus target stands for: the target itself, an
 * annotated ancestor, or an annotated descendant (a link wrapping
 * `<code data-quick-ref-id>`, the common shape of a prose cross-reference).
 */
function focusAnchor(target: Element): Element | null {
  // Links and buttons only: a focusable code block (`<pre tabindex="0">`)
  // contains many symbols and stands for none of them.
  return (
    target.closest('[data-quick-ref-id]') ??
    (target.matches('a, button') ? target.querySelector('[data-quick-ref-id]') : null)
  );
}

function onFocusIn(e: FocusEvent): void {
  const target = e.target as Element | null;
  if (quietFocus || !target || inTooltip(target)) return;
  // Keyboard focus only: a tap or click also focuses links, and the
  // tooltip should follow the pointer rules there.
  if (!target.matches(':focus-visible')) return;
  const el = focusAnchor(target);
  const id = el?.getAttribute('data-quick-ref-id');
  if (!el || !id) return;
  cancelPending();
  cancelHide();
  // No settle delay: focus is a deliberate act.
  show(el, id, target);
}

function onFocusOut(e: FocusEvent): void {
  if (!shownByFocus) return;
  // Tabbing into the tooltip's own link keeps it open.
  if (inTooltip(e.relatedTarget as Node | null)) return;
  hide();
}

function onScroll(): void {
  // Follow the anchor token while the page scrolls. A pending (not yet
  // shown) hover is left alone: if scrolling moves the token out from
  // under the pointer, mouseout cancels it.
  checkAnchor();
  if (shownEl) placeTooltip(shownEl);
}

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Whether Tab can land on `el`: rendered, not `visibility: hidden`, and
 * outside any `inert` subtree. */
function isTabbable(el: HTMLElement): boolean {
  if (el.closest('[inert]')) return false;
  if (typeof el.checkVisibility === 'function') {
    return el.checkVisibility({ visibilityProperty: true, checkVisibilityCSS: true });
  }
  // Browsers without checkVisibility (Safari before 17.4): an element
  // under `display: none` has no layout boxes.
  return el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
}

/** The first element Tab can land on after `from` in document order,
 * outside the tooltip. `from` itself need not be in the tab order. */
function nextFocusable(from: Element): HTMLElement | undefined {
  for (const el of Array.from(document.querySelectorAll<HTMLElement>(FOCUSABLE))) {
    if (el === from || inTooltip(el)) continue;
    if (!(from.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
    if (isTabbable(el)) return el;
  }
  return undefined;
}

/** Move focus without the focus opening a tooltip. */
function focusQuietly(target: HTMLElement): void {
  quietFocus = true;
  try {
    target.focus();
  } finally {
    quietFocus = false;
  }
}

/**
 * Escape dismisses the tooltip without moving the pointer (WCAG 1.4.13);
 * when focus is on the tooltip's link, it returns to the mention that
 * opened the tooltip. Tab from that mention moves into the tooltip's
 * reference link, and Tab from there continues after the mention: the
 * tooltip sits at the end of <body>, out of the page's tab order. With
 * nothing tabbable after the mention, focus returns to the mention.
 */
function onKeyDown(e: KeyboardEvent): void {
  if (e.key === 'Escape' && (shownId || pending)) {
    const origin = focusOrigin ?? shownEl;
    // Hiding removes the focused link, which would drop focus to <body>.
    if (inTooltip(document.activeElement) && origin instanceof HTMLElement) {
      focusQuietly(origin);
    }
    hide();
    return;
  }
  if (e.key !== 'Tab' || !shownByFocus || !(focusOrigin instanceof HTMLElement)) return;
  const link = tooltip?.querySelector<HTMLAnchorElement>('.quick-ref-link');
  const active = document.activeElement;
  if (!e.shiftKey && link && active === focusOrigin) {
    e.preventDefault();
    link.focus();
  } else if (link && active === link) {
    e.preventDefault();
    const origin = focusOrigin;
    if (e.shiftKey) {
      // Back to the mention, which reopens its tooltip.
      hide();
      origin.focus();
      return;
    }
    const next = nextFocusable(origin);
    // Focus moves before the hide, so removing the link never strands
    // focus on <body>. Focusing `next` fires focusout on the link, which
    // hides this tooltip, and may open the tooltip `next` stands for.
    next?.focus();
    if (!next || document.activeElement !== next) {
      focusQuietly(origin);
      hide();
    }
  }
}

/**
 * Attach the hover runtime to the document. Idempotent: later calls (a
 * second adapter, dev-server module reuse) keep the first configuration.
 *
 * @param config Where the info JSON lives.
 */
export function startHover(config: HoverConfig): void {
  if (started) return;
  started = true;
  infoUrl = config.infoUrl;
  infoVersion = config.version ?? '';
  // Hover capability changes at runtime: a tablet's keyboard cover or
  // mouse attaches, a convertible folds into tablet mode.
  const hoverQuery = window.matchMedia('(hover: hover)');
  hoverCapable = hoverQuery.matches;
  const onHoverChange = (e: MediaQueryListEvent) => {
    hoverCapable = e.matches;
    if (!hoverCapable && !shownByFocus) hide();
  };
  if (typeof hoverQuery.addEventListener === 'function') {
    hoverQuery.addEventListener('change', onHoverChange);
  } else {
    // Safari before 14 has only the deprecated listener API.
    hoverQuery.addListener(onHoverChange);
  }
  document.addEventListener('keydown', onKeyDown);
  document.addEventListener('mouseover', onMouseOver);
  document.addEventListener('mousemove', onMouseMove);
  document.addEventListener('mouseout', onMouseOut);
  document.addEventListener('focusin', onFocusIn);
  document.addEventListener('focusout', onFocusOut);
  window.addEventListener('scroll', onScroll, { capture: true, passive: true });
  // Viewport size changed: re-anchor to the token and re-measure the
  // tooltip (its max-height is viewport-relative, so the box may resize).
  window.addEventListener('resize', onScroll, { passive: true });
  // A history step (Back, Forward) or an Astro view transition moves the
  // reader to another page or another place on this one: the tooltip
  // closes even when its anchor survives the swap. Removed anchors close
  // the tooltip through checkAnchor's MutationObserver.
  window.addEventListener('popstate', () => hide());
  document.addEventListener('astro:page-load', () => hide());
  // The info JSON decides whether the first hover renders a card or a
  // "Loading…" placeholder; fetch it while the reader is still scanning,
  // so the first pointer rest is as instant as the rest. The fetch shares
  // the memoized promise fetchInfoJson caches; a failure is caught here
  // and the memoized rejection dropped so a hover retries.
  const warm = () => void fetchInfoJson().catch(() => undefined);
  if ('requestIdleCallback' in window) {
    window.requestIdleCallback(warm, { timeout: 2000 });
  } else {
    setTimeout(warm, 300);
  }
}

/** Whether a node belongs to the tooltip; the DOM annotator ignores it. */
export function isTooltipNode(node: Node): boolean {
  return inTooltip(node);
}
