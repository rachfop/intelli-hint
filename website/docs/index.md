---
title: Introduction
description: Editor-style API hovers for Docusaurus, Astro, Sphinx, MkDocs, and any other static site generator.
---

In an editor, hovering a symbol shows its signature and documentation,
which the language server provides through the Language Server Protocol
(LSP). doc-intelli-hint brings that hover to your API docs. Any mention of a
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

doc-intelli-hint works with Docusaurus, Astro and Blume, Sphinx, MkDocs, and any
other static site generator.

![Hovering dumps in a Python code example shows a tooltip with the FUNCTION badge, the full name json.dumps, its signature, its doc summary, and a link to its reference page.](/hover-light.png)

Resolution is snippet-aware. Hover the names in this example, which uses
real data from the Python standard library:

```python
import json
from pathlib import Path

config = Path("config.json")
print(config.name)
config.write_text(json.dumps({"name": "demo"}))
```

`dumps` in `json.dumps(...)` resolves to `json.dumps` through the import.
`config.name` resolves to `pathlib.PurePath.name`: `config` holds a `Path`,
which inherits `name` from its documented base class, `PurePath`.

## Set up your site

[Get started](/get-started) has one prompt that sets doc-intelli-hint up through
your LLM coding assistant. To set it up by hand, follow the integration page
for your site generator:

- [Docusaurus](/docusaurus): a plugin annotates code blocks and prose at
  build time.
- [Astro](/astro) and [Blume](/blume): an integration annotates in the
  browser. The hovers on this site run that way.
- [Sphinx](/sphinx) and [MkDocs](/mkdocs): the `doc-intelli-hint build` command
  turns a built site's `objects.inv` and API pages into hover data, and one
  script tag does the rest.
- [Any other static site generator](/script-tag): the same script tag,
  with symbol data you generate.

Every setup reads the names JSON and info JSON. [Index files](/index-files)
defines their schemas, and [symbol resolution](/resolution) covers the
matching rules. The [API reference](/api-reference) documents every export
and option.
