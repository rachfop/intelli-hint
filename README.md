# doc-intelli-hint

In an editor, hovering a symbol shows its signature and documentation, which the
language server provides through the Language Server Protocol (LSP).
doc-intelli-hint brings that hover to your API docs. Any mention of a documented
symbol, in prose, inline code, a code block, or a link, opens a tooltip with the
symbol's kind, full name, signature, docstring summary, and a link to its
reference page, and every other mention of the symbol on the page lights up.
Readers can scan an API without leaving the page they're on. Keyboard focus
opens the same tooltip, and Escape closes it.

A mention that opens a tooltip carries the same cue everywhere: a dotted
underline, a faint wash of the theme's link color behind the token, and a help
cursor. The wash separates a mention from a plain link, which navigates. Prose
and inline code show the cue at rest. Inside a code block it appears when the
pointer enters the block, so the sample reads as the source you'd paste into an
editor until you look closely.

doc-intelli-hint works with Docusaurus, Astro and Blume, Sphinx, MkDocs, and any
other static site generator.

Resolution is snippet-aware. After `import json`, the name `json.dumps` resolves
to `json.dumps`. After `config = Path("app.toml")` with `from pathlib import
Path`, the attribute `config.name` resolves to `pathlib.PurePath.name`: `Path`
doesn't define `name` itself, so doc-intelli-hint follows its documented base
class, `PurePath`.

Hovers read a names JSON listing the symbols, and an info JSON with signatures
and doc summaries that the browser fetches on first hover. On Sphinx and MkDocs,
`doc-intelli-hint build` writes both from the built site.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="media/hover-dark.png">
  <img src="media/hover-light.png" alt="Hovering dumps in a Python code example on doc-intelli-hint's docs site shows a tooltip with the FUNCTION badge, the full name json.dumps, its signature, its doc summary, and a link to its reference page.">
</picture>

The screenshot is captured from doc-intelli-hint's own docs site, where the
hovers run through the Astro integration. CI regenerates it on every change, so
the README always shows the tool as it currently behaves.

## Install

```bash
npm install doc-intelli-hint
```

## Set up your site

The [docs site](https://rachfop.github.io/doc-intelli-hint/) has a full setup
page for each generator. The short versions:

**Docusaurus 3.8 or later.** Put `names.json` and `info.json` in
`static/doc-intelli-hint/`, then register the plugin for code blocks and the
rehype pass for prose:

```js
const docIntelliHintRehype = require('doc-intelli-hint/rehype');

module.exports = {
  plugins: [require.resolve('doc-intelli-hint/docusaurus')],
  presets: [
    [
      'classic',
      {
        docs: { rehypePlugins: [docIntelliHintRehype] },
        pages: { rehypePlugins: [docIntelliHintRehype] },
      },
    ],
  ],
};
```

**Astro and Blume.** Put the data files in `public/doc-intelli-hint/` and add
the integration:

```ts
import docIntelliHint from 'doc-intelli-hint/astro';

export default defineConfig({ integrations: [docIntelliHint()] });
```

**Sphinx.** Load the script in `conf.py`, then build the data after each Sphinx
build:

```python
html_js_files = [("doc-intelli-hint/doc-intelli-hint.js", {"defer": "defer"})]
```

```bash
sphinx-build -b html docs docs/_build/html
npx doc-intelli-hint build docs/_build/html
```

**MkDocs** with mkdocstrings. Load the script and mark code block languages in
`mkdocs.yml`, then build the data after each MkDocs build:

```yaml
extra_javascript:
  - path: doc-intelli-hint/doc-intelli-hint.js
    defer: true
markdown_extensions:
  - pymdownx.highlight:
      pygments_lang_class: true
```

```bash
mkdocs build
npx doc-intelli-hint build site
```

**Any other static site generator.** Copy the script next to your data files
with `npx doc-intelli-hint assets <dir>`, and add `<script defer
src="/doc-intelli-hint/doc-intelli-hint.js"></script>` to your template.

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

The docs site in `website/` runs doc-intelli-hint through the Astro integration.
Its API reference page and hover data are generated from the JSDoc in `src/` by
`npm run gen:api`, which runs before every site build. The screenshots above
come from the site too. Regenerate them with:

```bash
cd website
npm run capture
```

## License

MIT
