/**
 * Rehype plugin that marks inline code mentions of API symbols with
 * `data-doc-intelli-hint-id`, so the hover runtime can highlight all instances of a
 * symbol on a page and show its signature in a tooltip, including prose
 * mentions outside code blocks, like Verso does for Lean docs.
 *
 * Resolution is conservative: a mention is only annotated when it maps to
 * exactly one API symbol (exact dotted name, unique dotted suffix, or a
 * globally-unique bare name).
 *
 * Mentions inside a link to an API page take their id from the href, which
 * is authoritative even when the bare name is ambiguous.
 */
import path from 'path';
import { existsSync, readFileSync, statSync } from 'fs';
import type { Node, Parent } from 'unist';
import { checkCommonOptions } from './lib/options';
import {
  buildIndex,
  isExternalHref,
  resolveHref,
  resolveProseMention,
  type SymbolIndex,
} from './lib/annotate';

/** Options for the rehype pass, passed in the markdown config. */
interface RehypeDocIntelliHintOptions {
  /**
   * Path to the names JSON your index generator writes. A relative path
   * resolves against the site directory (the nearest folder above each
   * page holding a `docusaurus.config.*`), the same base the plugin uses.
   * @default 'static/doc-intelli-hint/names.json'
   */
  dataFile?: string;
  /**
   * Id prefixes that win a short-name collision, e.g. `["mypkg."]` on a
   * site that indexes both its own package and Python stdlib ids.
   * @default []
   */
  preferPrefixes?: string[];
  /**
   * Pages to leave unannotated: a string matches when the page's source
   * path contains it, a RegExp when it matches the path. Use it for
   * reference pages of another language or another version of the API
   * than the index describes, e.g. `['/api/rust/', 'versioned_docs/']`.
   * @default []
   */
  exclude?: Array<string | RegExp>;
}

interface HastElement extends Node {
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: Node[];
}

/**
 * Calls `fn` on every element under `tree`, `tree` included, depth first
 * in document order, with the element's parent.
 */
function visitElements(
  tree: Node,
  fn: (node: HastElement, parent: Parent | undefined) => void,
  parent?: Parent,
): void {
  if (tree.type === 'element') fn(tree as HastElement, parent);
  const children = (tree as Parent).children;
  if (!Array.isArray(children)) return;
  for (const child of children) visitElements(child, fn, tree as Parent);
}

/** The page being transformed, as unified passes it. */
interface PageFile {
  path?: string;
}

const CONFIG_NAMES = ['js', 'ts', 'mjs', 'cjs', 'mts', 'cts'].map(
  (ext) => `docusaurus.config.${ext}`,
);

/** The nearest directory above `file` holding a Docusaurus config. */
function findSiteDir(file: string): string | undefined {
  let dir = path.dirname(file);
  for (;;) {
    if (CONFIG_NAMES.some((name) => existsSync(path.join(dir, name)))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/** Inline mentions of identifiers: <code>, or class="code" <em> spans. */
function isMentionElement(node: HastElement | undefined): boolean {
  if (!node) return false;
  if (node.tagName === 'code') return true;
  if (node.tagName !== 'em') return false;
  const cls = node.properties && node.properties.className;
  return (Array.isArray(cls) ? cls.join(' ') : String(cls || '')).includes('code');
}

function plainText(node: HastElement): string {
  if (!node.children) return '';
  return node.children
    .map((c) =>
      c.type === 'text'
        ? ((c as { value?: string }).value ?? '')
        : c.type === 'element'
          ? plainText(c as HastElement)
          : '',
    )
    .join('');
}

/**
 * The rehype pass. Stamps `data-doc-intelli-hint-id` onto prose mentions of API
 * symbols at build time: inline code, and links to API pages. A mention
 * annotates only when it resolves to one symbol; a link to an API page
 * names its symbol even when the bare name is ambiguous.
 *
 * @param options Rehype pass options.
 * @returns The rehype transformer. It annotates nothing when `dataFile`
 *   is missing or empty, so a build before the index exists still passes.
 * @example
 * ```js
 * const docIntelliHintRehype = require('doc-intelli-hint/rehype');
 * const dataFile = path.resolve(__dirname, 'generated/doc-intelli-hint-names.json');
 *
 * // In the docs plugin or preset options:
 * rehypePlugins: [[docIntelliHintRehype, { dataFile }]],
 * ```
 */
function rehypeDocIntelliHint(
  options: RehypeDocIntelliHintOptions = {},
): (tree: Node, file?: PageFile) => void {
  if (typeof options !== 'object' || options === null) {
    throw new Error('doc-intelli-hint: rehype options must be an object');
  }
  checkCommonOptions(options as Record<string, unknown>, ['dataFile', 'preferPrefixes', 'exclude']);
  if (options.dataFile !== undefined && typeof options.dataFile !== 'string') {
    throw new Error('doc-intelli-hint: rehype "dataFile" must be a path');
  }
  const exclude = options.exclude ?? [];
  if (
    !Array.isArray(exclude) ||
    exclude.some((e) => typeof e !== 'string' && !(e instanceof RegExp))
  ) {
    throw new Error('doc-intelli-hint: rehype "exclude" must be an array of strings or RegExps');
  }
  const dataFile = options.dataFile ?? 'static/doc-intelli-hint/names.json';
  // A `g` or `y` RegExp keeps its position between test() calls, which
  // would skip every other page; the copies match from the start.
  const rules = exclude.map((rule) =>
    typeof rule === 'string' ? rule : new RegExp(rule.source, rule.flags.replace(/[gy]/g, '')),
  );

  // One index per resolved data path, loaded on first use: a relative path
  // can only be resolved once a page reveals where the site lives. An
  // entry is rebuilt when the file's modification time changes, so a dev
  // server picks up a regenerated names JSON.
  const indexes = new Map<string, { mtime: number; index: SymbolIndex | null }>();
  const indexFor = (file: PageFile | undefined): SymbolIndex | null => {
    const base = path.isAbsolute(dataFile)
      ? ''
      : ((file?.path && findSiteDir(path.resolve(file.path))) ?? process.cwd());
    const resolved = path.resolve(base, dataFile);
    let mtime = -1;
    try {
      mtime = statSync(resolved).mtimeMs;
    } catch {
      // Missing: mtime -1 caches the empty index until the file appears.
    }
    const cached = indexes.get(resolved);
    if (cached && cached.mtime === mtime) return cached.index;
    let ids: unknown;
    try {
      ids = JSON.parse(readFileSync(resolved, 'utf-8')).ids;
    } catch {
      // Index not generated yet (e.g. first run before the docs
      // prebuild): annotate nothing; the build must not fail on it.
      console.warn(
        `doc-intelli-hint: rehype dataFile "${resolved}" not readable; ` +
          'prose mentions stay unannotated until the index is generated.',
      );
    }
    const index =
      Array.isArray(ids) && ids.length > 0
        ? buildIndex(ids as string[], {}, options.preferPrefixes ?? [])
        : null;
    indexes.set(resolved, { mtime, index });
    return index;
  };
  const excluded = (file: PageFile | undefined): boolean => {
    const page = file?.path?.split(path.sep).join('/');
    return (
      !!page &&
      rules.some((rule) => (typeof rule === 'string' ? page.includes(rule) : rule.test(page)))
    );
  };

  return (tree: Node, file?: PageFile) => {
    if (excluded(file)) return;
    const index = indexFor(file);
    if (!index) return;
    // A link to a symbol's page names it even when the bare name is
    // ambiguous. A link to another site means the mention is that site's
    // symbol, so its inline code stays plain; inline code in other
    // same-site links resolves by name in pass 2.
    const linked = new WeakSet<HastElement>();
    // Headings are navigation: a section heading names the symbol whose
    // docs begin right below it, so marking it with the hover affordance
    // is noise. Collect everything inside a heading and skip both passes.
    const inHeading = new WeakSet<Node>();
    visitElements(tree, (node) => {
      if (!node.tagName || !/^h[1-6]$/.test(node.tagName)) return;
      visitElements(node, (child) => {
        inHeading.add(child);
      });
    });

    // Pass 1: links.
    visitElements(tree, (node) => {
      if (node.tagName !== 'a' || inHeading.has(node)) return;
      const href = node.properties && node.properties.href;
      const id = typeof href === 'string' ? resolveHref(href, index) : undefined;
      const external = typeof href === 'string' && isExternalHref(href);
      let annotated = false;
      visitElements(node, (child, parent) => {
        if (!isMentionElement(child) || !parent || (parent as HastElement).tagName === 'pre') {
          return;
        }
        if (id || external) linked.add(child);
        if (id && !child.properties?.dataDocIntelliHintId) {
          child.properties = child.properties ?? {};
          child.properties.dataDocIntelliHintId = id;
          annotated = true;
        }
      });
      // Signature lines link the bare dotted name (no <code> inside);
      // member references use the short name as the link text. Annotate
      // the link itself when its text is the symbol id or its final
      // segment.
      if (id && !annotated) {
        const text = plainText(node).trim().replace(/\(\)$/, '');
        if (text === id || text === id.split('.').pop()) {
          node.properties = node.properties ?? {};
          node.properties.dataDocIntelliHintId = id;
        }
      }
    });

    // Pass 2: plain mentions resolved by name.
    visitElements(tree, (node, parent) => {
      if (
        !isMentionElement(node) ||
        !parent ||
        (parent as HastElement).tagName === 'pre' ||
        inHeading.has(node)
      )
        return;
      if (linked.has(node) || node.properties?.dataDocIntelliHintId) return;
      if (!node.children || node.children.length === 0) return;
      const text = plainText(node).trim();
      if (!text) return;
      const id = resolveProseMention(text, index);
      if (id) {
        node.properties = node.properties ?? {};
        node.properties.dataDocIntelliHintId = id;
      }
    });
  };
}

// `export =`: `require('doc-intelli-hint/rehype')` returns the plugin function
// itself, the shape Docusaurus's MDX config checks for.
namespace rehypeDocIntelliHint {
  export type Options = RehypeDocIntelliHintOptions;
}

export = rehypeDocIntelliHint;
