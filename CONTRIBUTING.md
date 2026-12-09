# Contributing

## Setup

Requires Node.js 18 or later.

```bash
npm install
npm run build
```

## Layout

- `src/lib/` — Language-agnostic resolution index (`index-resolve.ts`), code and line token annotator (`annotate.ts`), packed index format (`names.ts`), option validation (`options.ts`), and language binding scanners (`python.ts`, `mojo.ts`).
- `src/browser/` — Browser hover runtime (`hover.ts`), tooltip fetching and positioning (`tooltip.ts`), client DOM annotator (`annotate-dom.ts`), and standalone script entry (`standalone.ts`).
- `src/docusaurus/` — Docusaurus plugin and swizzled `@theme/Root`, `@theme/CodeBlock/Line`, and `@theme/CodeBlock/Line/Token` components.
- `src/astro/` — Astro integration and client lifecycle module.
- `src/rehype.ts` — Build-time rehype pass for prose `<code>` mentions and same-site API links.
- `src/cli/` — `intelli-hint` CLI (`build` and `assets`) for Sphinx and MkDocs sites, plus `objects.inv` and HTML page extractors.
- `website/` — Documentation site (Astro + Blume), with `website/scripts/gen-api.mjs` generating the API reference page and hover data from the JSDoc in `src/`.

## Checks

Run the full check suite before opening a pull request:

```bash
npm run build
npm run lint
npm run format:check
npm test
node website/scripts/gen-api.mjs --check
```

- `npm run format` formats the repository with `oxfmt`.
- `npm run lint` runs `oxlint --deny-warnings` (zero warnings allowed).
- `npm test` runs the unit test suite (`tests/test-annotate.js`).
- `npm run test:e2e` runs the Playwright Chromium suite against the Sphinx and MkDocs fixtures in `tests/e2e/sites/` (run `npx playwright install chromium` once first).
- When a change updates public signatures, types, options, or JSDoc in `src/`, regenerate the docs site's API reference and hover index with `node website/scripts/gen-api.mjs`.
