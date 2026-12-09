/**
 * The hover runtime every adapter shares: hovering (or keyboard-focusing)
 * any element with `data-intelli-hint-id` highlights every element carrying the
 * same id on the page and opens an IDE-style tooltip with the symbol's
 * signature and docstring summary, loaded lazily from the info JSON.
 *
 * Framework-free and driven by document-level event delegation, so it
 * works on prose mentions and code blocks alike whether the ids were
 * stamped at build time (Docusaurus) or in the browser (every other site).
 */
import {
  clearDescribedBy,
  configureInfo,
  destroyTooltip,
  entryFor,
  fetchInfoJson,
  hasTooltip,
  inTooltip,
  placeTooltip,
  renderTooltip,
  tooltipLink,
  type InfoJson,
} from './tooltip';

export interface HoverConfig {
  /** Absolute or page-relative URL of the info JSON. */
  infoUrl: string;
  /** Appended to the info fetch as `?v=` to bust stale caches. */
  version?: string;
}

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

interface PendingShow {
  id: string;
  el: Element;
  x: number;
  y: number;
  timer: ReturnType<typeof setTimeout>;
}

let started = false;
let hoverCapable = false;
let infoCache: InfoJson | undefined;
let pending: PendingShow | null = null;
let shownId: string | null = null;
let shownEl: Element | null = null;
/** The shown tooltip was opened by keyboard focus, not the pointer. */
let shownByFocus = false;
/** The element whose keyboard focus opened the tooltip. */
let focusOrigin: Element | null = null;
let highlightEls: Element[] = [];
let hideTimer: ReturnType<typeof setTimeout> | undefined;
let graceTimer: ReturnType<typeof setTimeout> | undefined;
/** Watches the page while a tooltip is shown, for its anchor's removal. */
let anchorObserver: MutationObserver | undefined;
/** Set while the runtime moves focus itself; onFocusIn then opens nothing. */
let quietFocus = false;

function clearHighlight(): void {
  for (const el of highlightEls) el.classList.remove('intelli-hint-hl');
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
    document.querySelectorAll(`[data-intelli-hint-id="${CSS.escape(id)}"]`),
  ).filter((target) => !inTooltip(target));
  for (const target of highlightEls) target.classList.add('intelli-hint-hl');
  destroyTooltip();
  clearTimeout(graceTimer);
  anchorObserver ??= new MutationObserver(checkAnchor);
  // The root element: client-side navigation may replace <body> itself.
  anchorObserver.observe(document.documentElement, { childList: true, subtree: true });
  if (infoCache) {
    renderTooltip(id, entryFor(infoCache, id), el, focusOrigin, hide);
  } else {
    // If the info arrives within the grace period the tooltip stays
    // unmounted until then, so it appears once, fully formed.
    void fetchInfoJson()
      .then((data) => {
        infoCache = data;
        // Only apply if the user is still on this symbol.
        if (shownId === id) renderTooltip(id, entryFor(data, id), el, focusOrigin, hide);
      })
      .catch(() => {
        if (shownId === id) renderTooltip(id, null, el, focusOrigin, hide);
      });
    graceTimer = setTimeout(() => {
      // Content too slow: show the placeholder rather than nothing.
      if (shownId === id && !hasTooltip()) renderTooltip(id, undefined, el, focusOrigin, hide);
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
  const el = (e.target as Element | null)?.closest?.('[data-intelli-hint-id]') as Element | null;
  if (!el) return;
  const id = el.getAttribute('data-intelli-hint-id');
  if (!id) return;
  // Moving straight from the token/tooltip to another symbol keeps the
  // current tooltip until the new one settles.
  cancelHide();
  if (id === shownId) {
    // Back on the shown token: a pending timer armed for another symbol
    // must die, or its tooltip would pop while the pointer rests here.
    cancelPending();
    // Every mention of a symbol carries the same id, so an equal id on a
    // different element is another mention: re-anchor the card to it.
    if (el !== shownEl) {
      shownEl = el;
      placeTooltip(el);
    }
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
  const fromToken = target?.closest?.('[data-intelli-hint-id]');
  const fromTooltip = inTooltip(target);
  if (!fromToken && !fromTooltip) return;
  const to = e.relatedTarget as Element | null;
  if (to && (to.closest?.('[data-intelli-hint-id]') || inTooltip(to))) {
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
 * `<code data-intelli-hint-id>`, the common shape of a prose cross-reference).
 */
function focusAnchor(target: Element): Element | null {
  // Links and buttons only: a focusable code block (`<pre tabindex="0">`)
  // contains many symbols and stands for none of them.
  return (
    target.closest('[data-intelli-hint-id]') ??
    (target.matches('a, button') ? target.querySelector('[data-intelli-hint-id]') : null)
  );
}

function onFocusIn(e: FocusEvent): void {
  const target = e.target as Element | null;
  if (quietFocus || !target || inTooltip(target)) return;
  // Keyboard focus only: a tap or click also focuses links, and the
  // tooltip should follow the pointer rules there.
  if (!target.matches(':focus-visible')) return;
  const el = focusAnchor(target);
  const id = el?.getAttribute('data-intelli-hint-id');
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
  target.focus();
  quietFocus = false;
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
  const link = tooltipLink();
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
  configureInfo(config.infoUrl, config.version ?? '');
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
