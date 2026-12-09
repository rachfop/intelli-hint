/**
 * The resolution index and single-name resolvers: exact ids, import
 * aliases, inherited members on classes, unique global short names, prose
 * mentions, and same-site API links.
 */
import { hasOwn } from './has-own';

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

function indexData(index: SymbolIndex): IndexData {
  return index as unknown as IndexData;
}

/** The documented symbol ids in `index`, for local-type inference. */
export function indexIdSet(index: SymbolIndex): Set<string> {
  return indexData(index).idSet;
}

/** The record's own value for `key`, never an inherited one. */
function own(record: Record<string, string>, key: string): string | undefined {
  return hasOwn(record, key) ? record[key] : undefined;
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
  const { memberMemo, members, bases } = indexData(index);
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
  const built = indexData(index);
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
  const { idSet } = indexData(index);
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
  const { shortMap, preferPrefixes } = indexData(index);
  const hits = shortMap.get(name);
  if (!hits) return undefined;
  if (hits.length === 1) return hits[0];
  const preferred = hits.filter((h) => preferPrefixes.some((p) => h.startsWith(p)));
  return preferred.length === 1 ? preferred[0] : undefined;
}

function proseSuffixes(index: SymbolIndex): Map<string, string | null> {
  const built = indexData(index);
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
  if (indexData(index).idSet.has(name)) return name;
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
  const { idSet } = indexData(index);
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
    if (indexData(index).idSet.has(direct)) return direct;
    return rest.includes('.') ? undefined : resolveMember(index, localType, rest);
  }
  if (binds.has(head)) return undefined;
  return resolveApiName(name, aliases, index, reexports);
}
