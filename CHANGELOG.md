# Changelog

## 0.1.3 (2026-12-09)

### Fixed

- Removed the explicit `"type": "commonjs"` from `package.json`. It made bundlers parse the Docusaurus client modules (which ship as ES modules by design) as strict CommonJS, so a webpack-based Docusaurus build failed with `'import' and 'export' cannot be used outside of module code`. Node behavior is unchanged: without the field, `.js` files are CommonJS by default.
- Regenerated `website/public/intelli-hint/names.json`, which still carried the 0.1.1 version string after the 0.1.2 release bump.

## 0.1.2 (2026-12-09)

### Added

- Mojo code block annotation (`languages: ['python', 'mojo']`): `fn`, `struct`, `trait`, `var`, `ref`, `comptime`, and `alias` bindings, compile-time parameter lists, argument conventions, local type inference from constructor calls and `var` declarations, and package re-export resolution.
- f-string interpolation scanning in Python and Mojo code blocks: expressions inside `{...}` are annotated as code while string literals nested inside interpolations remain masked.

### Changed

- The npm tarball no longer ships the TypeScript sources under `src/`; nothing consumed them and they were half the unpacked size.
- `prepublishOnly` now runs lint and format checks before build and test, matching CI.
- The docs workflow's screenshot commit-back commits as `github-actions[bot]` instead of the owner's identity.
- The package root now exports the piece-walking API a custom adapter needs (`splitCode`, `resolveCodePieces`, `regionCursor`, `pythonSkipRegions`) and no longer exports the internal resolvers `resolveDotted` and `resolveMember`.
- `PrismToken.content` is typed `string | PrismToken[]`, matching the nested tokens Prism emits.

### Fixed

- Removed the orphaned `site-data.d.ts` and `standalone.d.ts` from the build output, which let a type checker resolve types for modules that do not exist.
- Re-anchor the hover tooltip when moving the pointer from one mention of a symbol to another mention of the same symbol without leaving the symbol's id.
- Advance line character offsets by rendered token text when a Prism token contains nested token arrays.
- Stamp a link's resolved symbol id onto a descendant `<code>` element only when the link holds a single `<code>` or the `<code>` text matches the symbol id or its final segment.
- Resolve inherited class members accessed through an import alias (such as `from pathlib import Path; Path.name` resolving to `pathlib.PurePath.name`).
- Index untyped code-block skip masks by 0-based line number so identical lines inside and outside a multi-line string literal are masked independently.

## 0.1.1

- Renamed the package, CLI, entry points, data directories, HTML attribute (`data-intelli-hint-id`), and CSS classes/variables to `intelli-hint`.
- Added the unified hover cue (dotted underline, faint link-color wash, and help cursor), kept quiet inside code blocks until pointer entry.
- Preserved a host syntax token's own text decoration inside code blocks until the pointer enters the block.
- Added the `intelli-hint` CLI (`build` and `assets`) for Sphinx (`objects.inv` + autodoc) and MkDocs (`objects.inv` + mkdocstrings) sites.
- Added the Astro integration (`intelli-hint/astro`) and standalone browser bundle (`intelli-hint/browser`).

## 0.1.0

- Initial release: Docusaurus plugin, rehype prose pass, Prism code-block annotator with Python binding analysis (imports, constructor-inferred locals, and inherited base-class members), and hover runtime with viewport-aware tooltip placement and same-symbol page highlighting.
