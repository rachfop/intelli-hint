# intelli-hint

[![CI](https://github.com/rachfop/intelli-hint/actions/workflows/ci.yml/badge.svg)](https://github.com/rachfop/intelli-hint/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/intelli-hint)](https://www.npmjs.com/package/intelli-hint)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Docs](https://img.shields.io/badge/docs-site-3E9AE0)](https://rachfop.github.io/intelli-hint/)

intelli-hint adds IDE-style hover tooltips to API documentation. Hover a
mention of a documented symbol, in a code block, in inline code, or in a link,
and a tooltip shows the symbol's kind, full name, signature, docstring summary,
and a link to its reference page. Every other mention of the symbol on the page
highlights, so readers can scan an API without leaving the page. Keyboard focus
opens the same tooltip, and Escape closes it.

An annotated mention carries a dotted underline and a faint wash of the theme's
link color, so you can tell it from a plain link, which navigates.

Resolution reads the snippet's imports and assignments. After `import json`, the
name `json.dumps` resolves to `json.dumps`. After `config = Path("app.toml")`,
the attribute `config.name` resolves to `pathlib.PurePath.name`, because `Path`
does not define `name` and intelli-hint follows its documented base class.

intelli-hint works with Docusaurus, Astro and Blume, Sphinx, MkDocs, and any
other static site generator. The site ships a `names.json`, which lists the
symbols, and an `info.json`, which holds signatures and summaries. The browser
fetches the `info.json` on the first hover. On Sphinx and MkDocs, the
`intelli-hint` CLI writes both files from the built site. The
[docs site](https://rachfop.github.io/intelli-hint/) has a setup page for each
generator and a full explanation of how resolution and the hover cue work.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="media/hover-dark.png">
  <img src="media/hover-light.png" alt="Hovering dumps in a Python code example on intelli-hint's docs site shows a tooltip with the FUNCTION badge, the full name json.dumps, its signature, its doc summary, and a link to its reference page.">
</picture>

The screenshot comes from intelli-hint's own docs site, where the hovers run
through the Astro integration. CI regenerates it on every change, so the README
shows the tool as it currently behaves.

## Install

```bash
npm install intelli-hint
```

## Set up your site

The [docs site](https://rachfop.github.io/intelli-hint/) has a full setup page
for each generator. The short versions:

**Docusaurus 3.8 or later.** Put `names.json` and `info.json` in
`static/intelli-hint/`, then register the plugin for code blocks and the rehype
pass for prose:

```js
const intelliHintRehype = require('intelli-hint/rehype');

module.exports = {
  plugins: [require.resolve('intelli-hint/docusaurus')],
  presets: [
    [
      'classic',
      {
        docs: { rehypePlugins: [intelliHintRehype] },
        pages: { rehypePlugins: [intelliHintRehype] },
      },
    ],
  ],
};
```

**Astro and Blume.** Put `names.json` and `info.json` in
`public/intelli-hint/` and add the integration:

```ts
import intelliHint from 'intelli-hint/astro';

export default defineConfig({ integrations: [intelliHint()] });
```

**Sphinx.** Load the script in `conf.py`, then build the data after each Sphinx
build:

```python
html_js_files = [("intelli-hint/intelli-hint.js", {"defer": "defer"})]
```

```bash
sphinx-build -b html docs docs/_build/html
npx intelli-hint build docs/_build/html
```

**MkDocs with mkdocstrings.** Load the script and mark code block languages in
`mkdocs.yml`, then build the data after each MkDocs build:

```yaml
extra_javascript:
  - path: intelli-hint/intelli-hint.js
    defer: true
markdown_extensions:
  - pymdownx.highlight:
      pygments_lang_class: true
```

```bash
mkdocs build
npx intelli-hint build site
```

**Any other static site generator.** Copy the script next to your data files
with `npx intelli-hint assets <dir>`, and add `<script defer
src="/intelli-hint/intelli-hint.js"></script>` to your template.

## Development

```bash
npm install
npm run build
npm test            # engine, plugin, rehype pass, CLI
npm run test:e2e    # Chromium against real Sphinx and MkDocs output
```

`tests/e2e/sites` holds pages from Sphinx (Furo) and MkDocs (Material with
mkdocstrings) builds of a toy package. The e2e run builds their data with the
CLI, serves them, and drives hover, highlight, keyboard focus, and Escape in
Chromium.

The docs site in `website/` runs intelli-hint through the Astro integration. Its
API reference page and hover data are generated from the JSDoc in `src/` by `npm
run gen:api`, which runs before every site build. Regenerate the README
screenshot with:

```bash
cd website
npm run capture
```

## License

MIT
