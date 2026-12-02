/**
 * doc-intelli-hint: IDE-style hover tooltips for API symbols on docs sites.
 *
 * The package root exports the resolution engine, for tools that build
 * their own adapter. Site adapters live under subpaths:
 * `doc-intelli-hint/docusaurus`, `doc-intelli-hint/rehype`, `doc-intelli-hint/astro`, the
 * standalone `doc-intelli-hint/browser` script, and the `doc-intelli-hint` CLI.
 */
export {
  annotateLines,
  buildIndex,
  getSnippetContext,
  isAnnotatedLanguage,
  resolveApiName,
  resolveDotted,
  isExternalHref,
  resolveHref,
  resolveMember,
  resolveProseMention,
  type PrismToken,
  type SnippetContext,
  type SymbolIndex,
} from './lib/annotate';
export { packNames, unpackNames, type NamesJson, type PackedNames } from './lib/names';
