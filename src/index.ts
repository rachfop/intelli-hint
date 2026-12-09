/**
 * intelli-hint: IDE-style hover tooltips for API symbols on docs sites.
 *
 * The package root exports the resolution engine, for tools that build
 * their own adapter. Site adapters live under subpaths:
 * `intelli-hint/docusaurus`, `intelli-hint/rehype`, `intelli-hint/astro`, the
 * standalone `intelli-hint/browser` script, and the `intelli-hint` CLI.
 */
export {
  annotateLines,
  buildIndex,
  getSnippetContext,
  isAnnotatedLanguage,
  isExternalHref,
  languageModule,
  pythonSkipRegions,
  regionCursor,
  resolveApiName,
  resolveCodePieces,
  resolveHref,
  resolveProseMention,
  splitCode,
  type CodePiece,
  type LanguageModule,
  type PrismToken,
  type SnippetContext,
  type SymbolIndex,
} from './lib/annotate';
export { packNames, unpackNames, type NamesJson, type PackedNames } from './lib/names';
