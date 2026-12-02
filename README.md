# quick-ref

In an editor, hovering a symbol shows its signature and documentation,
which the language server provides through the Language Server Protocol
(LSP). quick-ref brings that hover to your API docs. Any mention of a
documented symbol, in prose, inline code, a code block, or a link, opens a
tooltip with the symbol's kind, full name, signature, docstring summary,
and a link to its reference page, and every other mention of the symbol on
the page lights up. Readers can scan an API without leaving the page
they're on. Keyboard focus opens the same tooltip, and Escape closes it.

A mention that opens a tooltip carries the same cue everywhere: a dotted
underline, a faint wash of the theme's link color behind the token, and a
help cursor. The wash separates a mention from a plain link, which
navigates. Prose and inline code show the cue at rest. Inside a code block
it appears when the pointer enters the block, so the sample reads as the
source you'd paste into an editor until you look closely.

quick-ref works with Docusaurus, Astro and Blume, Sphinx, MkDocs, and any
other static site generator.

Resolution is snippet-aware. After `import json`, the name `json.dumps`
resolves to `json.dumps`. After `config = Path("app.toml")` with
`from pathlib import Path`, the attribute `config.name` resolves to
`pathlib.PurePath.name`: `Path` doesn't define `name` itself, so quick-ref
follows its documented base class, `PurePath`.

Hovers read a names JSON listing the symbols, and an info JSON with
signatures and doc summaries that the browser fetches on first hover. On
Sphinx and MkDocs, `quick-ref build` writes both from the built site.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="media/hover-dark.png">
  <img src="media/hover-light.png" alt="Hovering dumps in a Python code example on quick-ref's docs site shows a tooltip with the FUNCTION badge, the full name json.dumps, its signature, its doc summary, and a link to its reference page.">
</picture>

The screenshot is captured from quick-ref's own docs site, where the hovers
run through the Astro integration. CI regenerates it on every
change, so the README always shows the tool as it currently behaves.

## Install

```bash
npm install quick-ref
```

## Set up your site

The [docs site](https://rachfop.github.io/quick-ref/) has a full setup page
for each generator. The short versions:

**Docusaurus 3.8 or later.** Put `names.json` and `info.json` in
`static/quick-ref/`, then register the plugin for code blocks and the rehype
pass for prose:

```js
const quickRefRehype = require('quick-ref/rehype');

module.exports = {
  plugins: [require.resolve('quick-ref/docusaurus')],
  presets: [
    [
      'classic',
      {
        docs: { rehypePlugins: [quickRefRehype] },
        pages: { rehypePlugins: [quickRefRehype] },
      },
    ],
  ],
};
```

**Astro and Blume.** Put the data files in `public/quick-ref/` and add the
integration:

```ts
import quickRef from 'quick-ref/astro';

export default defineConfig({ integrations: [quickRef()] });
```

**Sphinx.** Load the script in `conf.py`, then build the data after each
Sphinx build:

```python
html_js_files = [("quick-ref/quick-ref.js", {"defer": "defer"})]
```

```bash
sphinx-build -b html docs docs/_build/html
npx quick-ref build docs/_build/html
```

**MkDocs** with mkdocstrings. Load the script and mark code block
languages in `mkdocs.yml`, then build the data after each MkDocs build:

```yaml
extra_javascript:
  - path: quick-ref/quick-ref.js
    defer: true
markdown_extensions:
  - pymdownx.highlight:
      pygments_lang_class: true
```

```bash
mkdocs build
npx quick-ref build site
```

**Any other static site generator.** Copy the script next to your data
files with `npx quick-ref assets <dir>`, and add
`<script defer src="/quick-ref/quick-ref.js"></script>` to your template.

## Development

```bash
npm install
npm run build
npm test            # engine, plugin, rehype pass, CLI
npm run test:e2e    # Chromium against real Sphinx and MkDocs output
```

`tests/e2e/sites` holds pages from Sphinx (Furo) and MkDocs (Material with
mkdocstrings) builds of a toy package. The e2e run builds their data with
the CLI, serves them, and drives hover, highlight, keyboard focus, and
Escape in Chromium.

The docs site in `website/` runs quick-ref through the Astro integration.
Its API reference page and hover data are generated from the JSDoc in
`src/` by `npm run gen:api`, which runs before every site build. The
screenshots above come from the site too. Regenerate them with:

```bash
cd website
npm run capture
```

## License

MIT
