/**
 * doctip: IDE-style hover tooltips for API symbols on docs sites.
 *
 * The package root exports the resolution engine, for tools that build
 * their own adapter. Site adapters live under subpaths:
 * `doctip/docusaurus`, `doctip/rehype`, `doctip/astro`, the
 * standalone `doctip/browser` script, and the `doctip` CLI.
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
