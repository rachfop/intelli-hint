---
title: Symbol resolution
description: The matching rules that map identifiers in code and prose to indexed symbols.
---

intelli-hint resolves each identifier in a Python or Mojo snippet against
the index, using the snippet's own imports and bindings. The examples on
this page use real symbols from the Python standard library, so every rule
is live: hover a name that carries the cue.

## Exact dotted ids

A full dotted name resolves when it's in the index, in prose and in code:
`pathlib.Path` names the class directly.

```python
import pathlib

config = pathlib.Path("app.toml")
```

## Import aliases

An import binds a local name to a module or symbol, and names built on it
resolve through the import:

```python
from json import dumps
from pathlib import Path

text = dumps({"ok": True})
here = Path.cwd()
```

`dumps` resolves to `json.dumps`, and `Path.cwd` to `pathlib.Path.cwd`.

## Unique short names

A bare name resolves when one indexed id ends with it and no other does:
`OrderedDict` names `collections.OrderedDict`. A name that matches more than
one symbol stays plain: `Queue` alone could be `queue.Queue` or
`multiprocessing.Queue`, so it gets no hover until an import or a dotted
name decides it.

## Inferred local types

A local assigned from a constructor call, or bound by `with ... as`, takes
the class as its type. Attributes on it resolve through the class, and
through its documented base classes when the class doesn't define them:

```python
from pathlib import Path
import zipfile

config = Path("app.toml")
print(config.name)

with zipfile.ZipFile("bundle.zip") as archive:
    print(archive.namelist())
```

`config.name` resolves to `pathlib.PurePath.name`: `Path` inherits `name`
from `PurePath`. `archive.namelist` resolves on `ZipFile`.

## Names the snippet binds

A name the snippet assigns, takes as a parameter, or binds with `as` or
`for` is the snippet's own variable. It stays plain even when it matches a
unique short name:

```python
name = "app.toml"
print(name)
```

Here `name` is a string. In prose, `name` still names the `PurePath`
property.

## Preferred prefixes

When the index mixes ids from more than one source, such as your package
and the Python standard library, the `preferPrefixes` option breaks
short-name collisions: the id carrying a listed prefix wins. With
`preferPrefixes: ['queue.']`, a bare `Queue` names `queue.Queue` even
when the index also holds `multiprocessing.Queue`.

## Mojo code blocks

Mojo code blocks get the same rules once you add `'mojo'` to the
`languages` option, as in `languages: ['python', 'mojo']`. Blocks tagged
`mojo` then resolve against the snippet's imports and bindings:

```mojo
from std.collections import List

var xs = List[Int]()
xs.append(1)
```

Mojo packages re-export the symbols their module files define, so an
import path can name a symbol one module level up from its id. When
`std.collections.List` isn't in the index, the import resolves to the one
id that adds a module segment before the name, `std.collections.list.List`.
A path that matches more than one such id stays plain.

Mojo binds names in more ways than Python, and each one makes the name
the snippet's own: `fn` and `def` parameters, including compile-time
parameters in square brackets and arguments marked `out`, `mut`, `owned`,
or `ref`; `struct` and `trait` declarations; and `var`, `ref`,
`comptime`, and `alias` bindings. An uninitialized `var ctx: DeviceContext`
takes `DeviceContext` as its type, like a constructor call does.

This site indexes the Python standard library only, so the Mojo example
above has no hovers.
