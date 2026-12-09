/**
 * The resolution engine: resolve identifier occurrences in code and prose
 * against an API symbol index. Pure functions over a `SymbolIndex`; every
 * adapter shares them (Docusaurus theme components and rehype pass at
 * build time, the browser annotator on every other site).
 *
 * Mirrors Verso's approach for Lean docs: every known API identifier
 * rendered in a code block gets a stable id, which the hover runtime uses
 * to highlight all instances on the page and show an IDE-style
 * signature/docstring tooltip.
 *
 * Language-agnostic: the per-language binding structure (imports, inferred
 * locals, bound names) comes from pluggable language modules (see
 * python.ts). Python is built in.
 */
import {
  hasOwn,
  isPythonLanguage,
  parsePythonBinds,
  parsePythonImports,
  parsePythonLocals,
  pythonSkipRegions,
} from './python';
import { isMojoLanguage, parseMojoBinds, parseMojoLocals } from './mojo';

declare const indexBrand: unique symbol;

/** The brand that keeps a `SymbolIndex` opaque to callers. */
interface IndexBrand {
  readonly [indexBrand]: true;
}

/**
 * The resolution index built from the names JSON. Every resolver takes
 * one; build it with `buildIndex`. Its contents are private to the engine.
 */
export type SymbolIndex = IndexBrand;

/** What a `SymbolIndex` holds. */
interface IndexData {
  /** All ids, in index order; the prose resolver scans them for suffixes. */
  ids: string[];
  /** Full dotted ids, e.g. "pathlib.Path". */
  idSet: Set<string>;
  /** Final segment -> ids ending with it. */
  shortMap: Map<string, string[]>;
  /**
   * Dotted suffix (two or more segments) -> the one id ending with it, or
   * `null` when several ids share the suffix. Built on the first prose
   * lookup: code annotation never needs it.
   */
  suffixes?: Map<string, string | null>;
  /**
   * Re-export path -> the one id it names, or `null` when several ids
   * share it: `std.collections.List` for `std.collections.list.List`, the
   * id with its second-to-last segment (the module file) dropped. Built
   * on the first lookup from a language whose packages re-export.
   */
  reexports?: Map<string, string | null>;
  /** Parent id -> (member name -> defining id), for documented parents only. */
  members: Map<string, Map<string, string>>;
  /** Class id -> direct documented base class ids. */
  bases: Map<string, string[]>;
  /** Memo for inherited-member lookups. */
  memberMemo: Map<string, string | undefined>;
  /**
   * Id prefixes that win a short-name collision (e.g. "mypkg." for a site
   * that indexes its own package and Python stdlib ids), so extra id
   * sources can never change an existing annotation.
   */
  preferPrefixes: string[];
}

function data(index: SymbolIndex): IndexData {
  return index as unknown as IndexData;
}

/** The record's own value for `key`, never an inherited one. */
function own(record: Record<string, string>, key: string): string | undefined {
  return hasOwn(record, key) ? record[key] : undefined;
}

/** One prism token on a rendered code line, as theme-classic passes it. */
export interface PrismToken {
  /** Prism token types; comment and string tokens are never annotated. */
  types: string[] | string;
  /** The token's source text. */
  content: string;
  /** Set by annotateLines when the token resolves to an API symbol. */
  apiId?: string;
  [key: string]: unknown;
}

/**
 * Builds the resolution index from the names JSON's fields.
 *
 * @param ids Every documented symbol id, as full dotted names.
 * @param basesRecord Class id to its direct documented base class ids,
 *   for inherited-member lookups.
 * @param preferPrefixes Id prefixes that win a short-name collision.
 * @returns The index every resolver takes.
 */
export function buildIndex(
  ids: string[],
  basesRecord: Record<string, string[]> = {},
  preferPrefixes: string[] = [],
): SymbolIndex {
  const idSet = new Set(ids);
  const shortMap = new Map<string, string[]>();
  const members = new Map<string, Map<string, string>>();
  for (const id of ids) {
    const last = id.split('.').pop()!;
    const bucket = shortMap.get(last);
    if (bucket) bucket.push(id);
    else shortMap.set(last, [id]);

    // Own member: "pathlib.PurePath.name" under parent "pathlib.PurePath",
    // only when the parent is itself documented.
    const dot = id.lastIndexOf('.');
    if (dot > 0) {
      const parent = id.slice(0, dot);
      if (idSet.has(parent)) {
        let byName = members.get(parent);
        if (!byName) {
          byName = new Map();
          members.set(parent, byName);
        }
        byName.set(id.slice(dot + 1), id);
      }
    }
  }
  const bases = new Map(Object.entries(basesRecord));
  const built: IndexData = {
    ids,
    idSet,
    shortMap,
    members,
    bases,
    memberMemo: new Map(),
    preferPrefixes,
  };
  return built as unknown as SymbolIndex;
}

/**
 * Find a member's defining id on a class, walking the documented base
 * classes when the class doesn't define the member itself: `name` accessed
 * on a `Path` resolves to `pathlib.PurePath.name`. Memoized with a
 * pre-set undefined result as the cycle guard.
 *
 * @param index The resolution index.
 * @param classId The class the member is accessed on.
 * @param member The member's bare name.
 * @returns The defining id, or `undefined` when no class in the chain
 *   documents the member.
 */
export function resolveMember(
  index: SymbolIndex,
  classId: string,
  member: string,
): string | undefined {
  const { memberMemo, members, bases } = data(index);
  const memoKey = `${classId}.${member}`;
  if (memberMemo.has(memoKey)) return memberMemo.get(memoKey);
  memberMemo.set(memoKey, undefined);
  let found: string | undefined = members.get(classId)?.get(member);
  if (!found) {
    for (const base of bases.get(classId) ?? []) {
      found = resolveMember(index, base, member);
      if (found) break;
    }
  }
  memberMemo.set(memoKey, found);
  return found;
}

/**
 * The id a package-level path names through a re-export: the unique id
 * that adds one module segment before the last, so `std.collections.List`
 * finds `std.collections.list.List`.
 */
function reexported(path: string, index: SymbolIndex): string | undefined {
  const built = data(index);
  if (!built.reexports) {
    const reexports = new Map<string, string | null>();
    for (const id of built.ids) {
      const segments = id.split('.');
      if (segments.length < 3) continue;
      const key = [...segments.slice(0, -2), segments[segments.length - 1]].join('.');
      reexports.set(key, reexports.has(key) ? null : id);
    }
    built.reexports = reexports;
  }
  return built.reexports.get(path) ?? undefined;
}

/**
 * Resolve a dotted name against the index using import aliases first,
 * then a unique global short name. Ambiguous names resolve to undefined
 * and stay cold: the mention renders without an id.
 *
 * @param name The dotted name as written, e.g. `driver.CPU`.
 * @param aliases Local name to dotted path, from the snippet's imports.
 * @param index The resolution index.
 * @param reexports Whether an import path that names no id may name one
 *   through a package re-export (`from std.collections import List` for
 *   `std.collections.list.List`), as Mojo packages do.
 * @returns The symbol id, or `undefined` when the name is unknown or
 *   ambiguous.
 */
export function resolveApiName(
  name: string,
  aliases: Record<string, string>,
  index: SymbolIndex,
  reexports = false,
): string | undefined {
  const { idSet } = data(index);
  if (!name || name.length > 120 || !/^[\p{ID_Start}_]/u.test(name)) return undefined;
  if (name.includes('.') && idSet.has(name)) return name;
  const parts = name.split('.');
  const head = parts[0]!;
  let aliasTarget = own(aliases, head);
  if (aliasTarget) {
    if (reexports && !idSet.has(aliasTarget)) {
      aliasTarget = reexported(aliasTarget, index) ?? aliasTarget;
    }
    const candidate =
      parts.length === 1 ? aliasTarget : `${aliasTarget}.${parts.slice(1).join('.')}`;
    if (idSet.has(candidate)) return candidate;
    if (reexports) {
      const viaReexport = reexported(candidate, index);
      if (viaReexport) return viaReexport;
    }
    // The alias names a class and the tail names a member it inherits:
    // `Path.name` is documented on `PurePath`, so the member is not in the
    // id set under `pathlib.Path`. Walk the base chain for a direct member
    // read, as a member read through an inferred local already does.
    if (parts.length === 2) {
      return resolveMember(index, aliasTarget, parts[1]!);
    }
    return undefined;
  }
  // No import alias: only annotate when the bare name is unambiguous, and
  // try to extend it with the remaining segments (e.g. `TensorValue.reshape`).
  // Ids from secondary sources can collide with first-party ids (`Buffer`
  // matching both a MAX class and collections.abc.Buffer); the preferred
  // prefix wins so secondary sources never change an existing annotation.
  // First-party collisions stay cold.
  const base = pickShortName(head, index);
  if (!base) return undefined;
  const candidate = parts.length === 1 ? base : `${base}.${parts.slice(1).join('.')}`;
  return idSet.has(candidate) ? candidate : undefined;
}

/**
 * The one id a bare name stands for: the only id ending in it, or else the
 * only one carrying a preferred prefix. A bare id that is itself in the
 * index (a stdlib `type` or `bool`) competes like any other, so a
 * preferred-prefix id still wins over it.
 */
function pickShortName(name: string, index: SymbolIndex): string | undefined {
  const { shortMap, preferPrefixes } = data(index);
  const hits = shortMap.get(name);
  if (!hits) return undefined;
  if (hits.length === 1) return hits[0];
  const preferred = hits.filter((h) => preferPrefixes.some((p) => h.startsWith(p)));
  return preferred.length === 1 ? preferred[0] : undefined;
}

function proseSuffixes(index: SymbolIndex): Map<string, string | null> {
  const built = data(index);
  if (!built.suffixes) {
    const suffixes = new Map<string, string | null>();
    for (const id of built.ids) {
      const segments = id.split('.');
      for (let k = 1; k < segments.length - 1; k++) {
        const suffix = segments.slice(k).join('.');
        suffixes.set(suffix, suffixes.has(suffix) ? null : id);
      }
    }
    built.suffixes = suffixes;
  }
  return built.suffixes;
}

/**
 * Resolve a prose mention of a symbol against the index: an exact dotted
 * name, a unique dotted suffix, or a globally-unique bare name (with the
 * preferred prefix breaking ties). Anything else stays cold. Shared by
 * the rehype pass (build time, Docusaurus) and the DOM annotator (browser
 * time, Astro/Blume), which must resolve mentions identically.
 *
 * @param text The mention's text; a trailing `()` is ignored.
 * @param index The resolution index.
 * @returns The symbol id, or `undefined` when the mention is unknown or
 *   ambiguous.
 */
export function resolveProseMention(text: string, index: SymbolIndex): string | undefined {
  const name = text.trim().replace(/\(\)$/, '');
  if (!name || name.length > 80 || /\s/.test(name)) return undefined;
  if (!name.includes('.')) return pickShortName(name, index);
  if (data(index).idSet.has(name)) return name;
  return proseSuffixes(index).get(name) ?? undefined;
}

/** decodeURIComponent that returns the input for a malformed escape. */
export function safeDecode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/**
 * Extract a symbol id from a link to an API page on the same site. A
 * fragment naming a symbol wins (`pathlib.html#pathlib.Path`, the shape
 * Sphinx and mkdocstrings emit); otherwise the page path's last segment
 * names it when it reads as a symbol page: a dotted id (`pathlib.Path/`)
 * or a Markdown file (`Path.md`). A plain path segment (`/intelli-hint/`, a
 * site's own base path) is a page, not a symbol. Links with a scheme or
 * host (`https://docs.python.org/...#int`) point at another site's symbols
 * and never resolve, and only ids in the index count.
 *
 * @param href The link's `href` as written.
 * @param index The resolution index.
 * @returns The symbol id, or `undefined` for any other link.
 */
export function resolveHref(href: string, index: SymbolIndex): string | undefined {
  if (!href || /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(href)) return undefined;
  const { idSet } = data(index);
  const hash = safeDecode((href.split('#')[1] || '').split('?')[0]!);
  if (hash && idSet.has(hash)) return hash;
  if (href.startsWith('#')) return undefined;
  const pathPart = href.split(/[?#]/)[0]!.replace(/\/$/, '');
  const segment = pathPart.split('/').pop() || '';
  const last = segment.match(/^([\w.]+?)(\.mdx?)?$/);
  if (!last || (!last[2] && !last[1]!.includes('.'))) return undefined;
  return idSet.has(last[1]!) ? last[1] : undefined;
}

/** Whether a link leaves the site: it has a scheme or a host. */
export function isExternalHref(href: string): boolean {
  return /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(href);
}

/**
 * Resolve a dotted occurrence for annotation. Import aliases resolve as in
 * resolveApiName; inferred local variables resolve member access through
 * the inheritance chain, so `config.name` annotates as
 * `pathlib.PurePath.name` once `config = Path("app.toml")` is seen. Any
 * other name bound in the snippet stays cold: it's the user's variable,
 * not an API mention, even when it matches a unique short name.
 *
 * @param name The dotted occurrence as written, e.g. `config.name`.
 * @param aliases Local name to dotted path, from the snippet's imports.
 * @param locals Local name to class id, inferred from constructor calls.
 * @param binds Every name the snippet binds.
 * @param index The resolution index.
 * @param reexports Whether import paths may name ids through package
 *   re-exports, as in `resolveApiName`.
 * @returns The symbol id, or `undefined` when the occurrence stays cold.
 */
export function resolveDotted(
  name: string,
  aliases: Record<string, string>,
  locals: Record<string, string>,
  binds: Set<string>,
  index: SymbolIndex,
  reexports = false,
): string | undefined {
  const parts = name.split('.');
  const head = parts[0]!;
  // Aliases keep their API meaning even if the name is also bound in the
  // snippet (`import json as j` then `j.dumps()`).
  if (own(aliases, head)) return resolveApiName(name, aliases, index, reexports);
  const localType = own(locals, head);
  if (localType) {
    if (parts.length === 1) return undefined;
    const rest = parts.slice(1).join('.');
    const direct = `${localType}.${rest}`;
    if (data(index).idSet.has(direct)) return direct;
    return rest.includes('.') ? undefined : resolveMember(index, localType, rest);
  }
  if (binds.has(head)) return undefined;
  return resolveApiName(name, aliases, index, reexports);
}

/**
 * Splits code text into identifiers, number literals, and the runs
 * between them; dots become standalone pieces so that dotted chains are
 * always assembled by the chain walk below, whether prism emits `driver`,
 * `.`, `CPU` or one `driver.CPU` token. A number literal is one piece, so
 * the exponent in `2.5e-3` or the `x` in `0x1f` never reads as an
 * identifier, and identifiers take Python's Unicode identifier characters,
 * so `größe` is one piece.
 */
const CODE_SPLIT_RE = /(\.?\d(?:[eE][+-]\d|[\p{ID_Continue}.])*|[\p{ID_Start}_]\p{ID_Continue}*)/u;
const PIECE_IDENT_RE = /^[\p{ID_Start}_]\p{ID_Continue}*$/u;
const PIECE_NUMBER_RE = /^\.?\d/;
const SKIP_TYPE_RE = /comment|string/;

/**
 * Splits code text into the pieces `resolveCodePieces` takes.
 *
 * @param text Code text: one token's content or one text node's value.
 * @returns The pieces in order, empty strings dropped.
 */
export function splitCode(text: string): string[] {
  return text.split(CODE_SPLIT_RE).filter(Boolean);
}

/** One piece of code text, in source order. */
export interface CodePiece {
  /** The piece's text, from `splitCode`. */
  text: string;
  /** Comment/string pieces never resolve and break dotted chains. */
  skip: boolean;
}

/**
 * Whether the identifier at `i` follows a member-access dot: the nearest
 * earlier piece that is not skipped or whitespace ends in a single `.`
 * (`).`, `].`, or a `.` after a string). Its object is a call result, a
 * subscript, or a literal, so the identifier is an attribute of an unknown
 * type.
 */
function followsDot(pieces: readonly CodePiece[], i: number): boolean {
  let j = i - 1;
  while (j >= 0 && (pieces[j]!.skip || !pieces[j]!.text.trim())) j--;
  if (j < 0) return false;
  const text = pieces[j]!.text.trimEnd();
  if (!text.endsWith('.') || PIECE_IDENT_RE.test(text) || PIECE_NUMBER_RE.test(text)) {
    return false;
  }
  // An ellipsis (`...`), whether one piece or three `.` tokens, is no
  // member access.
  if (text.length > 1) return text[text.length - 2] !== '.';
  const before = pieces[j - 1];
  return !before || before.skip || !before.text.endsWith('.');
}

/**
 * Resolve the identifier pieces of a code run, joining `ident (. ident)*`
 * chains and annotating each identifier with the longest prefix ending at
 * it that resolves to a symbol. A chain that follows a member-access dot
 * (`json` in `requests.get(url).json()`) stays cold: it names an
 * attribute of an object the snippet never types.
 *
 * @param pieces The run's pieces in source order.
 * @param ctx The snippet's binding context.
 * @param index The resolution index.
 * @returns One entry per piece: the symbol id of a resolved identifier,
 *   otherwise `undefined`.
 */
export function resolveCodePieces(
  pieces: readonly CodePiece[],
  ctx: SnippetContext,
  index: SymbolIndex,
): Array<string | undefined> {
  const ids = Array.from<string | undefined>({ length: pieces.length });
  const isIdent = (k: number) => !pieces[k]!.skip && PIECE_IDENT_RE.test(pieces[k]!.text);
  let i = 0;
  while (i < pieces.length) {
    if (!isIdent(i)) {
      i++;
      continue;
    }
    // Collect ident (. ident)* as far as the pieces allow.
    const identIdx: number[] = [i];
    let j = i + 1;
    while (j + 1 < pieces.length && !pieces[j]!.skip && pieces[j]!.text === '.' && isIdent(j + 1)) {
      identIdx.push(j + 1);
      j += 2;
    }
    if (!followsDot(pieces, i)) {
      let name = '';
      for (const idx of identIdx) {
        name = name ? `${name}.${pieces[idx]!.text}` : pieces[idx]!.text;
        ids[idx] = resolveDotted(name, ctx.aliases, ctx.locals, ctx.binds, index, ctx.reexports);
      }
    }
    i = j;
  }
  return ids;
}

/**
 * An overlap test against sorted, disjoint [start, end) regions, for
 * ranges queried in ascending start order: a cursor advances through the
 * regions in step with the queries, so a whole block costs one pass.
 *
 * @param regions The regions, sorted by start.
 * @returns Whether a range overlaps any region.
 */
export function regionCursor(
  regions: ReadonlyArray<[number, number]>,
): (start: number, end: number) => boolean {
  let r = 0;
  return (start, end) => {
    while (r < regions.length && regions[r]![1] <= start) r++;
    return r < regions.length && regions[r]![0] < end;
  };
}

/** A Python snippet's binding structure, parsed once per snippet. */
export interface SnippetContext {
  /** Local name to dotted path, from import statements. */
  aliases: Record<string, string>;
  /** Local name to class id, inferred from constructor-call bindings. */
  locals: Record<string, string>;
  /** Every name the snippet binds: assignments, parameters, `as` targets. */
  binds: Set<string>;
  /** Whether import paths may name ids through package re-exports (Mojo). */
  reexports?: boolean;
}

/** A language with a built-in module. */
export type LanguageModule = 'python' | 'mojo';

/**
 * The built-in language module a code block's language tag selects:
 * `py`, `python`, `pycon`, and their variants select Python, and `mojo`
 * selects Mojo.
 *
 * @param language The code block's language tag.
 * @returns The module, or `undefined` for a language with none.
 */
export function languageModule(language: string | undefined): LanguageModule | undefined {
  if (isPythonLanguage(language)) return 'python';
  if (isMojoLanguage(language)) return 'mojo';
  return undefined;
}

/** Per-snippet parse memo: each code block's bindings are parsed once, no
 * matter how many lines its Line components annotate. */
const snippetMemo = new WeakMap<SymbolIndex, Map<string, SnippetContext>>();

function snippetContext(
  code: string,
  index: SymbolIndex,
  module: LanguageModule = 'python',
): SnippetContext {
  let memo = snippetMemo.get(index);
  if (!memo) {
    memo = new Map();
    snippetMemo.set(index, memo);
  }
  const key = `${module}\0${code}`;
  let ctx = memo.get(key);
  if (ctx) return ctx;
  // Mojo shares Python's import syntax; its packages re-export the
  // symbols their module files define.
  const mojo = module === 'mojo';
  const aliases = parsePythonImports(code);
  const binds = mojo ? parseMojoBinds(code) : parsePythonBinds(code);
  // A constructor call resolves like any other occurrence, so a class the
  // snippet defines itself never types a local as the API's same-named
  // class.
  const locals = (mojo ? parseMojoLocals : parsePythonLocals)(
    code,
    aliases,
    (call) => resolveDotted(call, aliases, {}, binds, index, mojo),
    data(index).idSet,
  );
  ctx = { aliases, locals, binds, ...(mojo ? { reexports: true } : {}) };
  // Bounded: a long docs page can hold many distinct snippets, and the
  // parse is cheap to redo for one that falls out of the memo.
  if (memo.size > 64) memo.clear();
  memo.set(key, ctx);
  return ctx;
}

/**
 * Whether code blocks in a prism language get annotated: the language
 * has a built-in module and is enabled in the `languages` option.
 *
 * @param language The code block's language tag, e.g. `py`.
 * @param languages The enabled language modules.
 */
export function isAnnotatedLanguage(
  language: string | undefined,
  languages: string[] = ['python'],
): boolean {
  const module = languageModule(language);
  return !!module && languages.includes(module);
}

interface LineSkipMasks {
  byIndex: Uint8Array[];
  byText: Map<string, Uint8Array>;
}

/** Per-snippet memo of `lineSkipMasks`, bounded like `snippetMemo`. */
const lineMaskMemo = new Map<string, LineSkipMasks>();

/**
 * Comment/string masks for each line of a snippet, both by 0-based line
 * index and by line text: 1 marks a character inside a comment or string.
 * Scanned over the whole snippet, so a line inside a multi-line `"""`
 * string is masked whole. Callers that know the line index read the exact
 * line's mask; callers without a line index fall back to the union of masks
 * for that line text.
 */
function lineSkipMasks(code: string): LineSkipMasks {
  let cached = lineMaskMemo.get(code);
  if (cached) return cached;
  const byIndex: Uint8Array[] = [];
  const byText = new Map<string, Uint8Array>();
  const inRegion = regionCursor(pythonSkipRegions(code));
  let offset = 0;
  for (const raw of code.split('\n')) {
    const line = raw.replace(/\r$/, '');
    const lineMask = new Uint8Array(line.length);
    let textMask = byText.get(line);
    if (!textMask) {
      textMask = new Uint8Array(line.length);
      byText.set(line, textMask);
    }
    for (let k = 0; k < line.length; k++) {
      if (inRegion(offset + k, offset + k + 1)) {
        lineMask[k] = 1;
        textMask[k] = 1;
      }
    }
    byIndex.push(lineMask);
    offset += raw.length + 1;
  }
  cached = { byIndex, byText };
  if (lineMaskMemo.size > 64) lineMaskMemo.clear();
  lineMaskMemo.set(code, cached);
  return cached;
}

/** The rendered text of a token, whose content may be nested tokens. */
function tokenText(token: PrismToken): string {
  const content: unknown = token.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content))
    return content.map((child) => tokenText(child as PrismToken)).join('');
  return '';
}

function annotateLineTokens(
  line: PrismToken[],
  code: string,
  ctx: SnippetContext,
  index: SymbolIndex,
  untyped = false,
  lineIndex?: number,
): PrismToken[] {
  // A language Prism doesn't tokenize (pycon, ipython) arrives as plain
  // tokens with no comment/string types; find those regions by scanning
  // the snippet text instead.
  let inRegion = (_start: number, _end: number) => false;
  if (untyped) {
    const text = line.map((t) => tokenText(t)).join('');
    const key = text.replace(/\r?\n$/, '');
    const masks = lineSkipMasks(code);
    const indexed = lineIndex !== undefined ? masks.byIndex[lineIndex] : undefined;
    const mask = indexed && indexed.length === key.length ? indexed : masks.byText.get(key);
    if (mask) {
      inRegion = (start, end) => mask.subarray(start, end).includes(1);
    } else {
      inRegion = regionCursor(pythonSkipRegions(text));
    }
  }
  let offset = 0;

  // 1. Split each renderable token into pieces (identifiers isolated).
  //    A whole comment/string token becomes one empty skip piece.
  const pieces: Array<CodePiece & { token: PrismToken }> = [];
  for (const token of line) {
    const tokenStart = offset;
    offset += tokenText(token).length;
    if (
      typeof token.content !== 'string' ||
      token.content.length === 0 ||
      (Array.isArray(token.types) ? token.types : [token.types]).some((t) => SKIP_TYPE_RE.test(t))
    ) {
      pieces.push({ text: '', token, skip: true });
      continue;
    }
    let pos = tokenStart;
    for (const part of splitCode(token.content)) {
      pieces.push({ text: part, token, skip: inRegion(pos, pos + part.length) });
      pos += part.length;
    }
  }

  // 2. Resolve the identifier pieces and rebuild the tokens.
  const ids = resolveCodePieces(pieces, ctx, index);
  return pieces.map((piece, k) => {
    if (!piece.text) return piece.token;
    const id = ids[k];
    return { ...piece.token, content: piece.text, ...(id ? { apiId: id } : {}) };
  });
}

/**
 * Annotate one prism-rendered line of tokens: each identifier piece gets
 * `apiId` when it resolves against the index, so `dumps` in `json.dumps()`
 * resolves to `json.dumps` once `import json` is seen, and `name` in
 * `config.name` resolves to the inherited `pathlib.PurePath.name` once
 * `config = Path("app.toml")` is. Returns a new array; never
 * mutates the input.
 *
 * @param line The line's prism tokens.
 * @param code The whole code block, for import and binding context.
 * @param language The code block's prism language tag.
 * @param index The resolution index.
 * @param languages The enabled language modules.
 * @param lineIndex Optional 0-based line index in `code`, disambiguating identical lines in untyped blocks.
 * @returns The line's tokens with `apiId` set on resolved identifiers.
 */
export function annotateLines(
  line: PrismToken[],
  code: string,
  language: string | undefined,
  index: SymbolIndex,
  languages: string[] = ['python'],
  lineIndex?: number,
): PrismToken[] {
  if (!isAnnotatedLanguage(language, languages)) return line;
  const ctx = snippetContext(code, index, languageModule(language));
  return annotateLineTokens(
    line,
    code,
    ctx,
    index,
    !/^(py|python)$/i.test(language ?? ''),
    lineIndex,
  );
}

/**
 * The binding context (imports, inferred locals, bound names) for a
 * snippet, parsed once and memoized no matter how many times the
 * snippet's pieces are resolved. The DOM annotator consumes this on
 * Astro/Blume sites, where there is no prism token stream to carry it.
 *
 * @param code The whole code block.
 * @param index The resolution index; constructor calls resolve against it.
 * @param module The language module that parses the snippet.
 */
export function getSnippetContext(
  code: string,
  index: SymbolIndex,
  module: LanguageModule = 'python',
): SnippetContext {
  return snippetContext(code, index, module);
}
