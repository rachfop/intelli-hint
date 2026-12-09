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
  isPythonLanguage,
  parsePythonBinds,
  parsePythonImports,
  parsePythonLocals,
  pythonSkipRegions,
} from './python';
import { isMojoLanguage, parseMojoBinds, parseMojoLocals } from './mojo';
import {
  buildIndex,
  indexIdSet,
  isExternalHref,
  resolveApiName,
  resolveDotted,
  resolveHref,
  resolveMember,
  resolveProseMention,
  safeDecode,
  type SymbolIndex,
} from './index-resolve';

export {
  buildIndex,
  isExternalHref,
  resolveApiName,
  resolveDotted,
  resolveHref,
  resolveMember,
  resolveProseMention,
  safeDecode,
  type SymbolIndex,
};
export { pythonSkipRegions } from './python';

/** One prism token on a rendered code line, as theme-classic passes it. */
export interface PrismToken {
  /** Prism token types; comment and string tokens are never annotated. */
  types: string[] | string;
  /** The token's source text, or its nested child tokens. */
  content: string | PrismToken[];
  /** Set by annotateLines when the token resolves to an API symbol. */
  apiId?: string;
  [key: string]: unknown;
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
    indexIdSet(index),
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
