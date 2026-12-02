/**
 * quick-ref: IDE-style hover tooltips for API symbols on docs sites.
 *
 * The package root exports the resolution engine, for tools that build
 * their own adapter. Site adapters live under subpaths:
 * `quick-ref/docusaurus`, `quick-ref/rehype`, `quick-ref/astro`, the
 * standalone `quick-ref/browser` script, and the `quick-ref` CLI.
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
