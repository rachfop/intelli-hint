/**
 * Tests for the resolution engine, the rehype pass, the Docusaurus plugin,
 * and the CLI. Plain Node: no build tools, requires the compiled lib/.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  buildIndex,
  resolveApiName,
  annotateLines,
  isAnnotatedLanguage,
  packNames,
  unpackNames,
  resolveHref,
  resolveProseMention,
  pythonSkipRegions,
  regionCursor,
} = require('../lib/index');

let passed = 0;
function check(name, fn) {
  try {
    fn();
    passed++;
    console.log(`PASS ${name}`);
  } catch (err) {
    console.error(`FAIL ${name}`);
    console.error(err && err.stack ? err.stack : err);
    process.exitCode = 1;
  }
}

const IDS = [
  'pathlib.Path',
  'pathlib.Path.cwd',
  'pathlib.PurePath',
  'pathlib.PurePath.name',
  'json.dumps',
  'json.loads',
  'collections.OrderedDict',
  'collections.abc.Sequence',
  'unittest.mock.MagicMock',
  'unittest.mock.patch',
  'unittest.mock.MagicMock.assert_called_once_with',
];
const BASES = { 'pathlib.Path': ['pathlib.PurePath'] };
const PREFER = ['mypkg.'];

function makeIndex() {
  return buildIndex(IDS, BASES, PREFER);
}

// --- resolveApiName -------------------------------------------------------

check('exact id resolves to itself', () => {
  assert.strictEqual(resolveApiName('pathlib.Path', {}, makeIndex()), 'pathlib.Path');
});

check('import alias resolves bare name', () => {
  assert.strictEqual(resolveApiName('dumps', { j: 'json' }, makeIndex()), 'json.dumps');
});

check('alias resolves dotted member chain', () => {
  assert.strictEqual(
    resolveApiName(
      'mock.MagicMock.assert_called_once_with',
      { mock: 'unittest.mock' },
      makeIndex(),
    ),
    'unittest.mock.MagicMock.assert_called_once_with',
  );
});

check('alias resolves a member the class inherits', () => {
  // Path documents no `name`; its base PurePath does.
  assert.strictEqual(
    resolveApiName('Path.name', { Path: 'pathlib.Path' }, makeIndex()),
    'pathlib.PurePath.name',
  );
  // A deeper chain through an unknown intermediate stays cold rather than
  // resolving the trailing segment against the alias's own members.
  assert.strictEqual(
    resolveApiName('Path.unknown.name', { Path: 'pathlib.Path' }, makeIndex()),
    undefined,
  );
});

check('f-string interpolation counts as code, not string', () => {
  const code = 'v = f"{json.dumps(x)}"';
  const at = code.indexOf('json');
  assert.ok(
    !pythonSkipRegions(code).some(([s, e]) => at >= s && at < e),
    'the interpolation was masked as string',
  );
  // A call whose name ends in `f` (`f("{json.dumps(x)}")` or `ef"{...}"`) is
  // not an f-string: its string argument stays masked.
  const callCode = 'v = ef("{json.dumps(x)}")';
  const callAt = callCode.indexOf('json');
  assert.ok(
    pythonSkipRegions(callCode).some(([s, e]) => callAt >= s && callAt < e),
    'a plain string after an identifier ending in f was treated as an f-string',
  );
});

check('a quote nested in an f-string does not end it', () => {
  const code = 'v = f"{d["k"].foo} and {f"{json.dumps(x)}"}"';
  const regions = pythonSkipRegions(code);
  const inner = code.indexOf('"k"') + 1;
  assert.ok(
    regions.some(([s, e]) => inner >= s && inner < e),
    'the nested literal was left unmasked and can resolve as a bare name',
  );
  const nestedInterp = code.indexOf('json');
  assert.ok(
    !regions.some(([s, e]) => nestedInterp >= s && nestedInterp < e),
    'the nested f-string interpolation was masked as string',
  );
  const close = code.length - 1;
  assert.ok(
    regions.some(([s, e]) => close >= s && close < e),
    'the text after the interpolation is no longer string',
  );
});

check('globally unique short name resolves', () => {
  assert.strictEqual(resolveApiName('OrderedDict', {}, makeIndex()), 'collections.OrderedDict');
});

check('ambiguous short name stays cold', () => {
  // "value" is documented on two unrelated classes; the short name
  // alone cannot pick one, so it stays cold.
  const ids = ['pkg.Foo.value', 'other.Bar.value'];
  const index = buildIndex(ids, {}, []);
  assert.strictEqual(resolveApiName('value', {}, index), undefined);
});

check('preferPrefixes breaks short-name collisions', () => {
  const ids = ['queue.Queue', 'multiprocessing.Queue'];
  const index = buildIndex(ids, {}, ['queue.']);
  assert.strictEqual(resolveApiName('Queue', {}, index), 'queue.Queue');
});

check('unresolvable name stays cold', () => {
  assert.strictEqual(resolveApiName('NotASymbol', {}, makeIndex()), undefined);
});

// --- inherited members ------------------------------------------------------

check('inherited member resolves through bases', () => {
  const index = makeIndex();
  assert.strictEqual(
    resolveApiName('Path.name', { Path: 'pathlib.Path' }, index),
    'pathlib.PurePath.name',
  );
});

check('own member wins over inherited', () => {
  const index = buildIndex(
    [
      'unittest.mock.MagicMock.assert_called_once_with',
      'unittest.mock.MagicMock',
      'unittest.mock.NonCallableMock.assert_called_once_with',
      'unittest.mock.NonCallableMock',
    ],
    { 'unittest.mock.MagicMock': ['unittest.mock.NonCallableMock'] },
    [],
  );
  assert.strictEqual(
    resolveApiName(
      'MagicMock.assert_called_once_with',
      { MagicMock: 'unittest.mock.MagicMock' },
      index,
    ),
    'unittest.mock.MagicMock.assert_called_once_with',
  );
});

check('undocumented member stays cold', () => {
  assert.strictEqual(resolveApiName('Path.nope', { Path: 'pathlib.Path' }, makeIndex()), undefined);
});

// --- language gating --------------------------------------------------------

check('python language variants are annotated', () => {
  assert.ok(isAnnotatedLanguage('python'));
  assert.ok(isAnnotatedLanguage('py'));
  assert.ok(isAnnotatedLanguage('python3'));
});

check('non-python languages are skipped', () => {
  assert.strictEqual(isAnnotatedLanguage('rust'), false);
  assert.strictEqual(isAnnotatedLanguage('bash'), false);
  assert.strictEqual(isAnnotatedLanguage(undefined), false);
});

// --- annotateLines ----------------------------------------------------------

const index = makeIndex();

function annotate(code, line) {
  return annotateLines(line, code, 'python', index);
}

function flatLine(text) {
  // One plain token: exercises the identifier-splitting path.
  return [{ types: 'plain', content: text }];
}

function apiIds(tokens) {
  return tokens.filter((t) => t.apiId).map((t) => `${t.content}:${t.apiId}`);
}

check('bare token in plain text gets split and annotated', () => {
  const code = 'import json\n';
  const out = annotate(code, flatLine('dumps'));
  assert.deepStrictEqual(apiIds(out), ['dumps:json.dumps']);
});

check('dotted chain annotates each resolvable segment', () => {
  const code = 'from unittest import mock\n';
  const out = annotate(code, flatLine('mock.MagicMock'));
  // The alias segment itself stays cold (`unittest.mock` is not an indexed
  // symbol); the class segment resolves through the alias.
  assert.deepStrictEqual(apiIds(out), ['MagicMock:unittest.mock.MagicMock']);
});

check('undotted identifier inside operators is annotated', () => {
  const code = 'import json as j\nj.dumps({"ok": True})\n';
  const out = annotate(code, flatLine('j.dumps({"ok": True})'));
  // `j` alone is not an id (modules aren't indexed in this
  // fixture), but dumps resolves through the alias.
  assert.deepStrictEqual(apiIds(out), ['dumps:json.dumps']);
});

check('with-as binds annotate the bound name', () => {
  const code = 'from unittest import mock as mk\n';
  const out = annotate(code, flatLine('mk.MagicMock'));
  assert.deepStrictEqual(apiIds(out), ['MagicMock:unittest.mock.MagicMock']);
});

check('inferred local type annotates attribute access', () => {
  const code = 'from pathlib import Path\nconfig = Path("app.toml")\n';
  const out = annotate(code, flatLine('config.name'));
  // The local variable itself stays cold; the attribute resolves to the
  // member inherited from the documented base class.
  assert.deepStrictEqual(apiIds(out), ['name:pathlib.PurePath.name']);
});

check('non-python lines pass through untouched', () => {
  const line = [{ types: 'plain', content: 'dumps' }];
  assert.strictEqual(annotateLines(line, 'x', 'rust', index), line);
});

check('input line is never mutated', () => {
  const line = flatLine('dumps');
  annotate('import json\n', line);
  assert.strictEqual(line[0].apiId, undefined);
  assert.strictEqual(line.length, 1);
});

/** One prism token per piece, the way Prism splits punctuation. */
function prismLine(parts) {
  return parts.map((content) => ({
    types: content.startsWith('"') ? 'string' : /^\W+$/.test(content) ? 'punctuation' : 'plain',
    content,
  }));
}

check('an attribute after a call, subscript, or string stays cold', () => {
  const chainIndex = buildIndex([...IDS, 'json', 'requests.get'], BASES, PREFER);
  const code = 'import json\nimport requests\n';
  const run = (line) => apiIds(annotateLines(line, code, 'python', chainIndex));
  assert.deepStrictEqual(run(flatLine('requests.get(url).json()')), ['get:requests.get']);
  assert.deepStrictEqual(
    run(prismLine(['requests', '.', 'get', '(', 'url', ')', '.', 'json', '(', ')'])),
    ['get:requests.get'],
  );
  assert.deepStrictEqual(run(flatLine('foo().name.dumps + x[0].name')), []);
  assert.deepStrictEqual(run(prismLine(['"a"', '.', 'name'])), []);
  // An ellipsis is no member access.
  assert.deepStrictEqual(run(flatLine('f(..., OrderedDict)')), [
    'OrderedDict:collections.OrderedDict',
  ]);
  assert.deepStrictEqual(run(prismLine(['f', '(', '.', '.', '.', ',', ' ', 'OrderedDict'])), [
    'OrderedDict:collections.OrderedDict',
  ]);
});

check('number literals and Unicode identifiers split as whole pieces', () => {
  const eIndex = buildIndex(['math.e', 'pkg.größe'], {}, []);
  const run = (text) => apiIds(annotateLines(flatLine(text), '', 'python', eIndex));
  assert.deepStrictEqual(run('x = 2.5e-3 + 1e5 + 0xe + .5e1j'), []);
  assert.deepStrictEqual(run('größe = e'), ['größe:pkg.größe', 'e:math.e']);
  assert.deepStrictEqual(
    apiIds(annotateLines(flatLine('größe'), '', 'python', buildIndex(['math.e'], {}, []))),
    [],
  );
});

check('lines inside a multi-line string in an untyped block stay cold', () => {
  const code = '>>> import json\n>>> s = """\n... dumps here\n... """\n>>> dumps\n';
  const run = (text, lineIndex) =>
    apiIds(
      annotateLines(
        [{ types: 'plain', content: text }],
        code,
        'pycon',
        index,
        undefined,
        lineIndex,
      ),
    );
  assert.deepStrictEqual(run('... dumps here'), []);
  assert.deepStrictEqual(run('... """'), []);
  assert.deepStrictEqual(run('>>> dumps'), ['dumps:json.dumps']);

  // An identical line occurring both inside a multi-line string and as live
  // code resolves on the live line when its 0-based lineIndex is supplied.
  const dup = 'import json\ns = """\ndumps(x)\n"""\ndumps(x)\n';
  const dupLines = dup.trimEnd().split('\n');
  assert.deepStrictEqual(
    dupLines.map((lineText, i) =>
      apiIds(
        annotateLines([{ types: 'plain', content: lineText }], dup, 'pycon', index, undefined, i),
      ),
    ),
    [[], [], [], [], ['dumps:json.dumps']],
  );
});

check('regionCursor matches overlaps for ascending queries', () => {
  const regions = [
    [2, 4],
    [6, 9],
  ];
  const ranges = [
    [0, 1],
    [1, 3],
    [3, 5],
    [4, 6],
    [5, 7],
    [8, 8 + 1],
    [9, 12],
  ];
  const cursor = regionCursor(regions);
  assert.deepStrictEqual(
    ranges.map(([s, e]) => cursor(s, e)),
    ranges.map(([s, e]) => regions.some(([a, b]) => s < b && a < e)),
  );
});

check('the published SymbolIndex type hides the index internals', () => {
  const files = [
    fs.readFileSync(path.join(__dirname, '../lib/lib/index-resolve.d.ts'), 'utf8'),
    fs.readFileSync(path.join(__dirname, '../lib/lib/annotate.d.ts'), 'utf8'),
    fs.readFileSync(path.join(__dirname, '../lib/index.d.ts'), 'utf8'),
  ];
  assert.ok(files.some((text) => /^export type SymbolIndex/m.test(text)));
  for (const text of files) {
    assert.ok(!/memberMemo|suffixes|shortMap/.test(text));
  }
});

// --- python binding parsers -------------------------------------------------

const { parsePythonImports, parsePythonLocals, parsePythonBinds } = require('../lib/lib/python');

const resolvePath = (name) => (name === 'Path' ? 'pathlib.Path' : undefined);

check('parenthesized imports on one line resolve', () => {
  assert.deepStrictEqual(parsePythonImports('from unittest.mock import (MagicMock, patch)'), {
    MagicMock: 'unittest.mock.MagicMock',
    patch: 'unittest.mock.patch',
  });
});

check('parenthesized imports across lines resolve', () => {
  const code = 'from unittest.mock import (\n    MagicMock,  # the double\n    patch as p,\n)';
  assert.deepStrictEqual(parsePythonImports(code), {
    MagicMock: 'unittest.mock.MagicMock',
    p: 'unittest.mock.patch',
  });
});

check('brackets inside strings and comments leave line joining alone', () => {
  const code = 'print("(")  # )(\nfrom pathlib import Path';
  assert.deepStrictEqual(parsePythonImports(code), { Path: 'pathlib.Path' });
});

check('imports inside a docstring are ignored', () => {
  assert.deepStrictEqual(parsePythonImports('"""\nfrom pathlib import Path\n"""'), {});
});

check('typed assignment and multi-line with infer local types', () => {
  const code = 'p: Path = Path("a")\nwith Path(\n    "b",\n) as cfg:\n    pass';
  assert.deepStrictEqual(
    parsePythonLocals(code, { Path: 'pathlib.Path' }, resolvePath, new Set()),
    { p: 'pathlib.Path', cfg: 'pathlib.Path' },
  );
});

check('multi-line and async defs bind their parameters', () => {
  const code = 'async def run(\n    cfg,\n    *args,\n    x: int = 1,\n):\n    pass';
  assert.deepStrictEqual([...parsePythonBinds(code)].sort(), ['args', 'cfg', 'run', 'x']);
});

check('keyword arguments in a multi-line call are not binds', () => {
  assert.deepStrictEqual([...parsePythonBinds('run(\n    graph=1,\n)')], []);
});

check('a call followed by more expression infers no local type', () => {
  const code = 'text = Path("a.toml").read_text()\ncfg = Path("b.toml")  # ok\n';
  assert.deepStrictEqual(parsePythonLocals(code, {}, resolvePath, new Set()), {
    cfg: 'pathlib.Path',
  });
  const withCode = 'with Path("a").open() as f:\n    pass\nwith Path("b") as g:\n    pass';
  assert.deepStrictEqual(parsePythonLocals(withCode, {}, resolvePath, new Set()), {
    g: 'pathlib.Path',
  });
});

check('a method call on a constructed object leaves its target cold', () => {
  const code = 'from pathlib import Path\ntext = Path("a.toml").read_text()\n';
  assert.deepStrictEqual(apiIds(annotate(code, flatLine('text.name'))), []);
});

check('class and def names are the snippet own names', () => {
  assert.deepStrictEqual(
    [...parsePythonBinds('class Path(Base):\n    pass\ndef dumps(obj):\n    pass')].sort(),
    ['Path', 'dumps', 'obj'],
  );
  // The snippet's own `dumps` and `Path` shadow the API's, and a local
  // built from the snippet's own class takes no API type.
  const code = 'class Path:\n    pass\ndef dumps(obj):\n    pass\ncfg = Path()\n';
  assert.deepStrictEqual(apiIds(annotate(code, flatLine('dumps(Path(), cfg.name)'))), []);
});

check('import statements alias every as-item', () => {
  assert.deepStrictEqual(parsePythonImports('import json as j, unittest.mock as m, os'), {
    j: 'json',
    m: 'unittest.mock',
  });
});

check('def parameters after a call default still bind', () => {
  const binds = [...parsePythonBinds('def f(a=Foo(1, 2), b, *, c: Bar = Bar()):\n    pass')];
  assert.deepStrictEqual(binds.sort(), ['a', 'b', 'c', 'f']);
});

check('Object.prototype names are never aliases or locals', () => {
  const index = buildIndex([...IDS, 'pkg.toString'], BASES, PREFER);
  assert.strictEqual(resolveApiName('toString', {}, index), 'pkg.toString');
  const code = 'from pathlib import Path\nconstructor = Path("x")\n';
  assert.deepStrictEqual(apiIds(annotateLines(flatLine('constructor.name'), code, 'py', index)), [
    'name:pathlib.PurePath.name',
  ]);
  assert.deepStrictEqual(parsePythonImports('import a as toString').toString, 'a');
  assert.deepStrictEqual(packNames({ ids: ['constructor.x', '__proto__.y', 'toString'] }).tree, {
    constructor: ['x'],
    ['__proto__']: ['y'],
    '': ['toString'],
  });
});

// --- mojo -------------------------------------------------------------------

const MOJO_IDS = [
  'std.collections.list.List',
  'std.collections.list.List.append',
  'std.builtin.int.Int',
  'std.math.math.sqrt',
  'gpu.host.device_context.DeviceContext',
  'gpu.host.device_context.DeviceContext.enqueue_function',
  'algorithm.functional.vectorize',
  'kernels.layout.width',
];
const mojoIndex = buildIndex(MOJO_IDS, {}, []);
const MOJO = ['python', 'mojo'];

function annotateMojo(code, text) {
  return apiIds(annotateLines(flatLine(text), code, 'mojo', mojoIndex, MOJO));
}

check('mojo code blocks are annotated only when enabled', () => {
  assert.strictEqual(isAnnotatedLanguage('mojo'), false);
  assert.ok(isAnnotatedLanguage('mojo', MOJO));
  assert.ok(isAnnotatedLanguage('🔥', ['mojo']));
  assert.strictEqual(isAnnotatedLanguage('python', ['mojo']), false);
  const line = flatLine('vectorize');
  assert.strictEqual(annotateLines(line, 'vectorize', 'mojo', mojoIndex), line);
});

check('mojo imports name ids through package re-exports', () => {
  const code = 'from std.collections import List\nvar xs = List[Int]()\nxs.append(1)\n';
  assert.deepStrictEqual(annotateMojo(code, 'var xs = List[Int]()'), [
    'List:std.collections.list.List',
    'Int:std.builtin.int.Int',
  ]);
  // The typed local resolves its members through the re-exported type.
  assert.deepStrictEqual(annotateMojo(code, 'xs.append(1)'), [
    'append:std.collections.list.List.append',
  ]);
});

check('a mojo module alias reaches re-exported functions', () => {
  const code = 'import std.math as m\nvar r = m.sqrt(2.0)\n';
  assert.deepStrictEqual(annotateMojo(code, 'm.sqrt(2.0)'), ['sqrt:std.math.math.sqrt']);
});

check('a declared mojo var takes its type', () => {
  const code =
    'from gpu.host import DeviceContext\nvar ctx: DeviceContext\nctx.enqueue_function()\n';
  assert.deepStrictEqual(annotateMojo(code, 'ctx.enqueue_function()'), [
    'enqueue_function:gpu.host.device_context.DeviceContext.enqueue_function',
  ]);
});

check('mojo parameters and declarations stay the snippet own names', () => {
  const code =
    'fn scale[width: Int, //](mut x: Int, out result: Int):\n' +
    '    vectorize(width)\n' +
    'struct Int:\n    pass\n';
  // `width` is a compile-time parameter here, not kernels.layout.width, and
  // the snippet's own `Int` is not the standard library's.
  assert.deepStrictEqual(annotateMojo(code, 'vectorize(width)'), [
    'vectorize:algorithm.functional.vectorize',
  ]);
  assert.deepStrictEqual(annotateMojo(code, 'x: Int'), []);
});

check('mojo binds cover fn, struct, trait, var, comptime, and conventions', () => {
  const { parseMojoBinds } = require('../lib/lib/mojo');
  const binds = parseMojoBinds(
    [
      'fn copy[T: Copyable, //, n: Int = 4](ref [o] src: T, owned dst: T, *rest: Int) -> T:',
      'struct Pair[K: KeyElement, V: Copyable](Copyable):',
      'trait Shape:',
      'var a, b = 1, 2',
      'comptime N = 8',
      'alias Width = 4',
      'for ref item in items:',
      'with open(p) as f:',
    ].join('\n'),
  );
  for (const name of [
    'copy',
    'T',
    'n',
    'src',
    'dst',
    'rest',
    'Pair',
    'K',
    'V',
    'Shape',
    'a',
    'b',
    'N',
    'Width',
    'item',
    'f',
  ]) {
    assert.ok(binds.has(name), name);
  }
  for (const name of ['ref', 'owned', 'o', 'Copyable', 'Int']) {
    assert.ok(!binds.has(name), name);
  }
});

check('python imports never take the mojo re-export rule', () => {
  const code = 'from std.collections import List\n';
  assert.deepStrictEqual(
    apiIds(annotateLines(flatLine('List'), code, 'python', mojoIndex, MOJO)),
    [],
  );
});

check('options accept mojo and still reject unknown languages', () => {
  const docusaurus = require('../lib/docusaurus');
  assert.deepStrictEqual(
    docusaurus.validateOptions({ options: { languages: ['python', 'mojo'] } }).languages,
    ['python', 'mojo'],
  );
  assert.throws(() => docusaurus.validateOptions({ options: { languages: ['go'] } }), /go/);
});

// --- rehype plugin ----------------------------------------------------------

const rehype = require('../lib/rehype');

function tempDataFile(payload) {
  const file = path.join(
    os.tmpdir(),
    `intelli-hint-test-${Date.now()}-${Math.random().toString(36).slice(2)}.json`,
  );
  fs.writeFileSync(file, JSON.stringify(payload));
  return file;
}

function el(tagName, children, properties) {
  return { type: 'element', tagName, properties, children };
}

function text(value) {
  return { type: 'text', value };
}

function collectApiIds(tree) {
  const found = [];
  const walk = (node) => {
    if (node.properties && node.properties.dataIntelliHintId) {
      found.push(`${plainText(node)}=>${node.properties.dataIntelliHintId}`);
    }
    (node.children || []).forEach(walk);
  };
  walk(tree);
  return found;
}

function plainText(node) {
  if (node.type === 'text') return node.value;
  return (node.children || []).map(plainText).join('');
}

check('rehype annotates inline code mentions of indexed symbols', () => {
  const dataFile = tempDataFile({ ids: IDS });
  const transform = rehype({ dataFile, preferPrefixes: PREFER });
  const tree = el('root', [el('p', [el('code', [text('OrderedDict')])])]);
  transform(tree);
  assert.deepStrictEqual(collectApiIds(tree), ['OrderedDict=>collections.OrderedDict']);
});

check('rehype skips code inside pre blocks', () => {
  const dataFile = tempDataFile({ ids: IDS });
  const transform = rehype({ dataFile, preferPrefixes: PREFER });
  const tree = el('root', [el('pre', [el('code', [text('OrderedDict')])])]);
  transform(tree);
  assert.deepStrictEqual(collectApiIds(tree), []);
});

check('rehype link href is authoritative for the id', () => {
  const dataFile = tempDataFile({ ids: IDS });
  const transform = rehype({ dataFile, preferPrefixes: PREFER });
  const tree = el('root', [
    el('p', [
      el('a', [el('code', [text('Path')])], {
        href: '/api/generated/pathlib.Path.md',
      }),
    ]),
  ]);
  transform(tree);
  assert.deepStrictEqual(collectApiIds(tree), ['Path=>pathlib.Path']);
});

check('rehype stays cold on ambiguous prose mention', () => {
  const dataFile = tempDataFile({
    ids: ['queue.Queue', 'multiprocessing.Queue'],
  });
  const transform = rehype({ dataFile });
  const tree = el('root', [el('p', [el('code', [text('Queue')])])]);
  transform(tree);
  assert.deepStrictEqual(collectApiIds(tree), []);
});

check('rehype resolves a unique dotted suffix', () => {
  const dataFile = tempDataFile({ ids: IDS });
  const transform = rehype({ dataFile });
  const tree = el('root', [el('p', [el('code', [text('mock.patch()')])])]);
  transform(tree);
  assert.deepStrictEqual(collectApiIds(tree), ['mock.patch()=>unittest.mock.patch']);
});

check('rehype with missing data file annotates nothing', () => {
  const transform = rehype({ dataFile: '/nonexistent/nope.json' });
  const tree = el('root', [el('p', [el('code', [text('OrderedDict')])])]);
  transform(tree);
  assert.deepStrictEqual(collectApiIds(tree), []);
});

check('rehype rejects non-object options', () => {
  assert.throws(() => rehype('names.json'), /options must be an object/);
});

check('rehype rejects unknown languages', () => {
  assert.throws(() => rehype({ languages: ['rust'] }), /unknown languages/);
});

// --- review fixes -----------------------------------------------------------

check('malformed escapes in hrefs never throw', () => {
  const index = makeIndex();
  assert.strictEqual(resolveHref('#a%zz', index), undefined);
  assert.strictEqual(resolveHref('menu.html#50%', index), undefined);
});

check('links to other hosts never resolve, even when the fragment is an id', () => {
  const index = buildIndex(['int', 'pathlib.Path'], {}, []);
  assert.strictEqual(
    resolveHref('https://docs.python.org/3/library/stdtypes.html#int', index),
    undefined,
  );
  assert.strictEqual(resolveHref('//cdn.example/x#pathlib.Path', index), undefined);
  assert.strictEqual(resolveHref('/api/x#pathlib.Path', index), 'pathlib.Path');
});

check('preferPrefixes beats a bare id that is itself indexed', () => {
  const index = buildIndex(['type', 'mypkg.Config.type', 'bool', 'mypkg.DType.bool'], {}, [
    'mypkg.',
  ]);
  assert.strictEqual(resolveProseMention('bool', index), 'mypkg.DType.bool');
  assert.strictEqual(resolveApiName('type', {}, index), 'mypkg.Config.type');
  // Without a preferred id, the bare one still resolves.
  assert.strictEqual(resolveProseMention('bool', buildIndex(['bool'], {}, ['mypkg.'])), 'bool');
});

check('untyped languages skip names inside strings and comments', () => {
  const code = '>>> import json as j\n>>> j.dumps({})  # j.dumps here\n';
  const line = [{ types: 'plain', content: '>>> j.dumps({})  # dumps and "dumps" here' }];
  const out = annotateLines(line, code, 'pycon', makeIndex(), ['python']);
  assert.deepStrictEqual(apiIds(out), ['dumps:json.dumps']);
});

check('an unclosed bracket ends at the next column-0 statement', () => {
  const code = 'run(\n    a,\nfrom pathlib import Path\ncfg = Path("x")';
  assert.deepStrictEqual(parsePythonImports(code), { Path: 'pathlib.Path' });
});

check('rehype leaves inline code in links to other sites unresolved', () => {
  const dataFile = tempDataFile({ ids: IDS });
  const transform = rehype({ dataFile });
  const tree = el('root', [
    el('p', [
      el('a', [el('code', [text('OrderedDict')])], {
        href: 'https://example.com/py/#ordereddict',
      }),
    ]),
  ]);
  transform(tree);
  assert.deepStrictEqual(collectApiIds(tree), []);
});

check('rehype resolves inline code in same-site links by name', () => {
  const dataFile = tempDataFile({ ids: IDS });
  const transform = rehype({ dataFile });
  // A heading anchor on the reference page names no symbol id.
  const tree = el('root', [
    el('p', [el('a', [el('code', [text('OrderedDict')])], { href: '/api-reference#options' })]),
  ]);
  transform(tree);
  assert.deepStrictEqual(collectApiIds(tree), ['OrderedDict=>collections.OrderedDict']);
});

check('a plain path segment is a page, not a symbol', () => {
  const index = buildIndex(['collections.OrderedDict', 'pathlib.Path'], {}, []);
  assert.strictEqual(resolveHref('/collections/', index), undefined);
  assert.strictEqual(resolveHref('/api/pathlib.Path/', index), 'pathlib.Path');
  assert.strictEqual(resolveHref('pathlib.Path.md', index), 'pathlib.Path');
});

check('rehype skips excluded pages', () => {
  const dataFile = tempDataFile({ ids: IDS });
  const transform = rehype({ dataFile, exclude: ['/api/rust/'] });
  const rust = el('root', [el('p', [el('code', [text('OrderedDict')])])]);
  transform(rust, { path: '/site/docs/api/rust/guide.md' });
  assert.deepStrictEqual(collectApiIds(rust), []);
  const python = el('root', [el('p', [el('code', [text('OrderedDict')])])]);
  transform(python, { path: '/site/docs/develop/guide.md' });
  assert.deepStrictEqual(collectApiIds(python), ['OrderedDict=>collections.OrderedDict']);
});

check('rehype exclude takes RegExps, and a g flag matches every page', () => {
  const dataFile = tempDataFile({ ids: IDS });
  const transform = rehype({ dataFile, exclude: [/\/api\/rust\//g] });
  for (let k = 0; k < 3; k++) {
    const rust = el('root', [el('p', [el('code', [text('OrderedDict')])])]);
    transform(rust, { path: `/site/docs/api/rust/page${k}.md` });
    assert.deepStrictEqual(collectApiIds(rust), [], `page ${k}`);
  }
  assert.throws(() => rehype({ dataFile, exclude: [3] }), /exclude/);
});

check('rehype picks up a regenerated dataFile', () => {
  const dataFile = tempDataFile({ ids: ['pkg.First'] });
  const transform = rehype({ dataFile });
  const first = el('root', [el('p', [el('code', [text('First')])])]);
  transform(first);
  assert.deepStrictEqual(collectApiIds(first), ['First=>pkg.First']);
  fs.writeFileSync(dataFile, JSON.stringify({ ids: ['pkg.Second'] }));
  const later = new Date(Date.now() + 5000);
  fs.utimesSync(dataFile, later, later);
  const second = el('root', [el('p', [el('code', [text('Second')])])]);
  transform(second);
  assert.deepStrictEqual(collectApiIds(second), ['Second=>pkg.Second']);
});

check('options warn on an unknown name and accept Docusaurus id', () => {
  const warnings = [];
  const warn = console.warn;
  console.warn = (msg) => warnings.push(msg);
  try {
    rehype({ dataFile: 'x.json', preferPrefix: ['pkg.'] });
    require('../lib/docusaurus').validateOptions({ options: { id: 'default' } });
  } finally {
    console.warn = warn;
  }
  assert.strictEqual(warnings.length, 1);
  assert.match(warnings[0], /preferPrefix/);
});

check('rehype resolves a relative dataFile against the site directory', () => {
  const siteDir = tempSite();
  fs.writeFileSync(path.join(siteDir, 'docusaurus.config.js'), 'module.exports = {};');
  fs.mkdirSync(path.join(siteDir, 'static', 'intelli-hint'), { recursive: true });
  fs.writeFileSync(
    path.join(siteDir, 'static', 'intelli-hint', 'names.json'),
    JSON.stringify({ ids: IDS }),
  );
  fs.mkdirSync(path.join(siteDir, 'docs'));
  const transform = rehype();
  const tree = el('root', [el('p', [el('code', [text('OrderedDict')])])]);
  // process.cwd() is the repo, not the site.
  transform(tree, { path: path.join(siteDir, 'docs', 'page.md') });
  assert.deepStrictEqual(collectApiIds(tree), ['OrderedDict=>collections.OrderedDict']);
});

// --- docusaurus plugin ------------------------------------------------------

const docusaurus = require('../lib/docusaurus');

function tempSite() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'intelli-hint-site-'));
}

check('validateOptions fills every default', () => {
  assert.deepStrictEqual(docusaurus.validateOptions({ options: undefined }), {
    dataFile: 'static/intelli-hint/names.json',
    infoUrl: '/intelli-hint/info.json',
    preferPrefixes: [],
    languages: ['python'],
    exclude: [],
  });
});

check('validateOptions rejects malformed options', () => {
  assert.throws(() => docusaurus.validateOptions({ options: { infoUrl: 3 } }), /infoUrl/);
  assert.throws(() => docusaurus.validateOptions({ options: { languages: ['go'] } }), /go/);
});

check('plugin packs the index and prefixes baseUrl onto infoUrl', () => {
  const siteDir = tempSite();
  fs.mkdirSync(path.join(siteDir, 'static', 'intelli-hint'), { recursive: true });
  fs.writeFileSync(
    path.join(siteDir, 'static', 'intelli-hint', 'names.json'),
    JSON.stringify({ version: '7', ids: IDS, bases: BASES }),
  );
  const options = docusaurus.validateOptions({ options: {} });
  const instance = docusaurus.default({ siteDir, baseUrl: '/docs/' }, options);
  assert.strictEqual(
    instance.getThemePath(),
    path.join(__dirname, '..', 'lib', 'docusaurus', 'theme'),
  );
  const { alias } = instance.configureWebpack().resolve;
  const packed = JSON.parse(fs.readFileSync(alias['intelli-hint/data$'], 'utf8'));
  assert.deepStrictEqual(unpackNames(packed).ids.sort(), [...IDS].sort());
  assert.strictEqual(packed.version, '7');
  const config = JSON.parse(fs.readFileSync(alias['intelli-hint/config$'], 'utf8'));
  assert.strictEqual(config.infoUrl, '/docs/intelli-hint/info.json');
});

check('plugin with a missing index packs an empty one', () => {
  const siteDir = tempSite();
  const instance = docusaurus.default({ siteDir, baseUrl: '/' }, { dataFile: 'nope.json' });
  const packed = JSON.parse(
    fs.readFileSync(instance.configureWebpack().resolve.alias['intelli-hint/data$'], 'utf8'),
  );
  assert.deepStrictEqual(packed.tree, {});
});

// --- astro integration ------------------------------------------------------

check('astro passes base-prefixed URLs and exclude to the browser config', () => {
  const intelliHint = require('../lib/astro');
  let plugin;
  const scripts = [];
  intelliHint({ exclude: ['/api/rust/'] }).hooks['astro:config:setup']({
    config: { base: '/docs/' },
    injectScript: (stage, content) => scripts.push(`${stage}: ${content}`),
    updateConfig: ({ vite }) => {
      plugin = vite.plugins[0];
    },
  });
  const source = plugin.load(plugin.resolveId('virtual:intelli-hint/config'));
  const config = JSON.parse(source.replace(/^export default /, ''));
  assert.deepStrictEqual(config, {
    namesUrl: '/docs/intelli-hint/names.json',
    infoUrl: '/docs/intelli-hint/info.json',
    preferPrefixes: [],
    languages: ['python'],
    exclude: ['/docs/api/rust/'],
  });
  assert.deepStrictEqual(scripts, ["page: import 'intelli-hint/astro-client';"]);
  assert.throws(() => intelliHint({ exclude: '/api/' }), /exclude/);
});

// --- shared helpers ---------------------------------------------------------

const { withBase } = require('../lib/lib/options');

check('packed names round-trip', () => {
  const names = {
    ids: ['a', 'pkg.mod.A', 'pkg.mod.A.b', 'pkg.B'],
    bases: { 'pkg.B': ['pkg.mod.A'] },
  };
  const round = unpackNames(packNames(names));
  assert.deepStrictEqual(round.ids.sort(), [...names.ids].sort());
  assert.deepStrictEqual(round.bases, names.bases);
});

check('withBase resolves root-relative URLs under the base path', () => {
  assert.strictEqual(withBase('/intelli-hint/info.json', '/docs/'), '/docs/intelli-hint/info.json');
  // A path that merely starts like the base is still inside the site.
  assert.strictEqual(
    withBase('/intelli-hint/names.json', '/intelli-hint'),
    '/intelli-hint/intelli-hint/names.json',
  );
  assert.strictEqual(withBase('/intelli-hint/info.json', '/'), '/intelli-hint/info.json');
  assert.strictEqual(withBase('intelli-hint/info.json', '/docs/'), 'intelli-hint/info.json');
  assert.strictEqual(
    withBase('https://cdn.example/x.json', '/docs/'),
    'https://cdn.example/x.json',
  );
  assert.strictEqual(withBase('//cdn.example/x.json', '/docs/'), '//cdn.example/x.json');
});

check('resolveHref reads Sphinx, mkdocstrings, and doc-path links', () => {
  const index = makeIndex();
  assert.strictEqual(resolveHref('reference/pathlib.html#pathlib.Path', index), 'pathlib.Path');
  assert.strictEqual(
    resolveHref('../reference/mock/#unittest.mock.MagicMock', index),
    'unittest.mock.MagicMock',
  );
  assert.strictEqual(resolveHref('/api/generated/json.dumps.md', index), 'json.dumps');
  assert.strictEqual(resolveHref('collections.OrderedDict.md', index), 'collections.OrderedDict');
  assert.strictEqual(resolveHref('#module-json', index), undefined);
  assert.strictEqual(resolveHref('https://example.com/guide', index), undefined);
});

check('prose dotted suffix resolves when unique and stays cold when shared', () => {
  const index = buildIndex(['a.x.run', 'b.y.run', 'a.x.Graph'], {}, []);
  assert.strictEqual(resolveProseMention('x.Graph', index), 'a.x.Graph');
  assert.strictEqual(resolveProseMention('run', index), undefined);
  assert.strictEqual(resolveProseMention('y.run()', index), 'b.y.run');
});

check('doctest prompts parse like plain source', () => {
  const code = '>>> from pathlib import (\n...     Path,\n... )\n>>> cfg = Path("x")';
  assert.deepStrictEqual(parsePythonImports(code), { Path: 'pathlib.Path' });
  assert.ok(isAnnotatedLanguage('pycon'));
});

// --- CLI: inventory, extraction, build ------------------------------------

const zlib = require('zlib');
const { execFileSync, spawnSync } = require('child_process');
const { readInventory } = require('../lib/cli/inventory');
const { extractPage } = require('../lib/cli/extract');
const CLI = path.join(__dirname, '..', 'lib', 'cli', 'index.js');

function inventory(lines) {
  const header =
    '# Sphinx inventory version 2\n# Project: toy\n# Version: 1\n' +
    '# The remainder of this file is compressed using zlib.\n';
  return Buffer.concat([Buffer.from(header), zlib.deflateSync(Buffer.from(lines.join('\n')))]);
}

const INVENTORY_LINES = [
  'toy.driver py:module 0 driver.html#module-$ -',
  'toy.driver.Device py:class 1 driver.html#$ -',
  'toy.driver.Device.id py:property 1 driver.html#$ -',
  'toy.driver.Accelerator py:class 1 driver.html#$ -',
  // autodoc's canonical-name duplicate and an mkdocstrings inherited alias
  'toy.driver._impl.Device py:class -1 driver.html#toy.driver.Device -',
  'toy.driver.Accelerator.id py:property 2 driver.html#toy.driver.Device.id -',
  'guide std:doc -1 guide.html Guide',
];

check('inventory keeps own-anchor Python entries and drops aliases', () => {
  const entries = readInventory(inventory(INVENTORY_LINES));
  assert.deepStrictEqual(
    entries.map((e) => `${e.name} ${e.role} ${e.uri}`),
    [
      'toy.driver module driver.html#module-toy.driver',
      'toy.driver.Device class driver.html#toy.driver.Device',
      'toy.driver.Device.id property driver.html#toy.driver.Device.id',
      'toy.driver.Accelerator class driver.html#toy.driver.Accelerator',
    ],
  );
});

const SPHINX_PAGE = `<dl class="py class">
<dt class="sig sig-object py" id="toy.driver.Accelerator">
<span class="property"><span class="pre">class</span> </span><span class="sig-prename descclassname"><span class="pre">toy.driver.</span></span><span class="sig-name descname"><span class="pre">Accelerator</span></span><span class="sig-paren">(</span><em class="sig-param"><span class="pre">id</span>: <span class="pre">int</span> = <span class="pre">0</span></em><span class="sig-paren">)</span><a class="reference internal" href="_modules/toy/driver.html#Accelerator"><span class="viewcode-link"><span class="pre">[source]</span></span></a><a class="headerlink" href="#toy.driver.Accelerator" title="Link to this definition">¶</a></dt>
<dd><p>Bases: <a class="reference internal" href="#toy.driver.Device" title="toy.driver.Device"><code class="xref py py-class docutils literal notranslate"><span class="pre">Device</span></code></a></p>
<p>A GPU or other
accelerator device.</p>
<p>Second paragraph.</p>
</dd></dl>`;

const MKDOCS_PAGE = `<div class="doc doc-object doc-attribute">
<h3 id="toy.driver.Device.id" class="doc doc-heading">
  <span class="doc doc-object-name doc-attribute-name">id</span>
</h3>
<div class="doc-signature highlight"><pre><span></span><code><span class="nb">id</span><span class="p">:</span> <span class="nb">int</span>
</code></pre></div>
<div class="doc doc-contents ">
  <p>The integer identifier.</p>
</div></div>
<div class="doc doc-object doc-class">
<h2 id="toy.driver.Accelerator" class="doc doc-heading">
  <span class="doc doc-object-name doc-class-name">Accelerator</span>
</h2>
<div class="doc doc-contents ">
  <p class="doc doc-class-bases">Bases: <code><a class="autorefs autorefs-internal" href="#toy.driver.Device">Device</a></code></p>
  <p>A GPU or other accelerator device.</p>
</div></div>`;

const TOY_IDS = new Set(['toy.driver.Device', 'toy.driver.Device.id', 'toy.driver.Accelerator']);

check('extracts Sphinx autodoc signature, summary, and bases', () => {
  const out = new Map();
  extractPage(SPHINX_PAGE, TOY_IDS, out);
  assert.deepStrictEqual(out.get('toy.driver.Accelerator'), {
    sig: 'class toy.driver.Accelerator(id: int = 0)',
    doc: 'A GPU or other accelerator device.',
    bases: ['toy.driver.Device'],
  });
});

check('extracts mkdocstrings signature, summary, and bases', () => {
  const out = new Map();
  extractPage(MKDOCS_PAGE, TOY_IDS, out);
  assert.deepStrictEqual(out.get('toy.driver.Device.id'), {
    sig: 'id: int',
    doc: 'The integer identifier.',
    bases: [],
  });
  assert.deepStrictEqual(out.get('toy.driver.Accelerator'), {
    sig: 'class Accelerator(Device)',
    doc: 'A GPU or other accelerator device.',
    bases: ['toy.driver.Device'],
  });
});

check('intelli-hint build writes data and script beside each other', () => {
  const site = tempSite();
  fs.mkdirSync(path.join(site, '_static'));
  fs.writeFileSync(path.join(site, 'objects.inv'), inventory(INVENTORY_LINES));
  fs.writeFileSync(path.join(site, 'driver.html'), SPHINX_PAGE);
  execFileSync(
    process.execPath,
    [path.join(__dirname, '..', 'lib', 'cli', 'index.js'), 'build', site],
    {
      stdio: 'pipe',
    },
  );
  const out = path.join(site, '_static', 'intelli-hint');
  const names = JSON.parse(fs.readFileSync(path.join(out, 'names.json'), 'utf8'));
  const info = JSON.parse(fs.readFileSync(path.join(out, 'info.json'), 'utf8'));
  assert.strictEqual(names.ids.length, 4);
  assert.deepStrictEqual(names.bases, { 'toy.driver.Accelerator': ['toy.driver.Device'] });
  assert.match(names.version, /^[0-9a-f]{12}$/);
  // Links are relative to info.json, which sits two levels below the root.
  assert.strictEqual(
    info['toy.driver.Accelerator'].url,
    '../../driver.html#toy.driver.Accelerator',
  );
  assert.strictEqual(info['toy.driver.Accelerator'].kind, 'class');
  assert.ok(fs.existsSync(path.join(out, 'intelli-hint.js')));
});

check('intelli-hint build links from where --out is served', () => {
  const site = tempSite();
  fs.writeFileSync(path.join(site, 'objects.inv'), inventory(INVENTORY_LINES));
  const docsOut = path.join(tempSite(), 'docs', 'intelli-hint');
  execFileSync(process.execPath, [CLI, 'build', site, '--out', docsOut, '--no-assets'], {
    stdio: 'pipe',
  });
  const info = JSON.parse(fs.readFileSync(path.join(docsOut, 'info.json'), 'utf8'));
  // Served at <root>/intelli-hint/, one level below the root.
  assert.strictEqual(info['toy.driver.Device'].url, '../driver.html#toy.driver.Device');
  execFileSync(
    process.execPath,
    [CLI, 'build', site, '--out', docsOut, '--served-at', 'assets/qi', '--no-assets'],
    { stdio: 'pipe' },
  );
  const info2 = JSON.parse(fs.readFileSync(path.join(docsOut, 'info.json'), 'utf8'));
  assert.strictEqual(info2['toy.driver.Device'].url, '../../driver.html#toy.driver.Device');
});

check('intelli-hint build version changes when a docstring does', () => {
  const site = tempSite();
  fs.mkdirSync(path.join(site, '_static'));
  fs.writeFileSync(path.join(site, 'objects.inv'), inventory(INVENTORY_LINES));
  const version = () => {
    execFileSync(process.execPath, [CLI, 'build', site, '--no-assets'], { stdio: 'pipe' });
    return JSON.parse(
      fs.readFileSync(path.join(site, '_static', 'intelli-hint', 'names.json'), 'utf8'),
    ).version;
  };
  fs.writeFileSync(path.join(site, 'driver.html'), SPHINX_PAGE);
  const before = version();
  fs.writeFileSync(path.join(site, 'driver.html'), SPHINX_PAGE.replace('A GPU', 'An accelerator'));
  assert.notStrictEqual(version(), before);
});

check('intelli-hint build survives malformed escapes in links', () => {
  const out = new Map();
  extractPage(SPHINX_PAGE.replace('href="#toy.driver.Device"', 'href="#bad%zz"'), TOY_IDS, out);
  assert.deepStrictEqual(out.get('toy.driver.Accelerator').bases, []);
});

check('intelli-hint build fails clearly without an inventory', () => {
  const site = tempSite();
  assert.throws(
    () =>
      execFileSync(
        process.execPath,
        [path.join(__dirname, '..', 'lib', 'cli', 'index.js'), 'build', site],
        {
          stdio: 'pipe',
        },
      ),
    (err) => /no inventory at/.test(String(err.stderr)),
  );
});

/** Run the CLI and return its exit status and output, without throwing. */
function runCli(args) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8',
  });
  return { status, stdout, stderr };
}

/** Assert a CLI run exits 1 with a `intelli-hint:` message and no stack trace. */
function assertCliError(run, pattern) {
  assert.strictEqual(run.status, 1, run.stderr);
  assert.match(run.stderr, /^intelli-hint: /);
  assert.match(run.stderr, pattern);
  assert.doesNotMatch(run.stderr, /\n\s+at /);
}

check('intelli-hint build fails clearly on a corrupt or foreign inventory', () => {
  const site = tempSite();
  fs.writeFileSync(path.join(site, 'objects.inv'), 'not an inventory\n');
  assertCliError(runCli(['build', site]), /not a Sphinx inventory: the four header lines/);
  fs.writeFileSync(path.join(site, 'objects.inv'), '# Sphinx inventory version 1\na\nb\nc\n');
  assertCliError(runCli(['build', site]), /not a Sphinx inventory version 2/);
  fs.writeFileSync(
    path.join(site, 'objects.inv'),
    '# Sphinx inventory version 2\n# Project: toy\n# Version: 1\n# zlib\nplain text',
  );
  assertCliError(runCli(['build', site]), /objects\.inv: inventory body is not zlib data/);
  assertCliError(runCli(['build', site, '--inventory', site]), /is not a file/);
});

check('intelli-hint build fails clearly when <site-dir> is not a directory', () => {
  const site = tempSite();
  fs.writeFileSync(path.join(site, 'objects.inv'), inventory(INVENTORY_LINES));
  assertCliError(runCli(['build', path.join(site, 'objects.inv')]), /is not a directory/);
  assertCliError(runCli(['build', path.join(site, 'missing')]), /no site directory at/);
});

check('intelli-hint build rejects an option with no value', () => {
  const site = tempSite();
  fs.writeFileSync(path.join(site, 'objects.inv'), inventory(INVENTORY_LINES));
  for (const option of ['--out', '--served-at', '--inventory']) {
    assertCliError(runCli(['build', site, option]), new RegExp(`${option} needs a value\\n`));
    assertCliError(
      runCli(['build', site, option, '--no-assets']),
      new RegExp(`${option} needs a value, got the option --no-assets`),
    );
  }
  assert.ok(!fs.existsSync(path.join(site, 'intelli-hint')));
});

check('intelli-hint prints help and version on any command', () => {
  const { version } = require('../package.json');
  for (const args of [
    ['-h'],
    ['--help'],
    ['build', '--help'],
    ['build', 'site', '-h'],
    ['assets', '--help'],
  ]) {
    const run = runCli(args);
    assert.strictEqual(run.status, 0, `${args.join(' ')}: ${run.stderr}`);
    assert.match(run.stdout, /^Usage:\n {2}intelli-hint build <site-dir>/);
  }
  for (const args of [['-v'], ['--version'], ['build', '--version'], ['assets', '-v']]) {
    const run = runCli(args);
    assert.strictEqual(run.status, 0, `${args.join(' ')}: ${run.stderr}`);
    assert.strictEqual(run.stdout, `${version}\n`);
  }
});

check('intelli-hint build resolves .. in --served-at and rejects paths above the root', () => {
  const site = tempSite();
  fs.writeFileSync(path.join(site, 'objects.inv'), inventory(INVENTORY_LINES));
  const out = path.join(tempSite(), 'intelli-hint');
  const url = (servedAt) => {
    execFileSync(
      process.execPath,
      [CLI, 'build', site, '--out', out, '--served-at', servedAt, '--no-assets'],
      { stdio: 'pipe' },
    );
    return JSON.parse(fs.readFileSync(path.join(out, 'info.json'), 'utf8'))['toy.driver.Device']
      .url;
  };
  assert.strictEqual(url('assets/../qi/.'), '../driver.html#toy.driver.Device');
  assert.strictEqual(url('/assets/qi'), '../../driver.html#toy.driver.Device');
  assert.strictEqual(url('assets/..'), 'driver.html#toy.driver.Device');
  for (const servedAt of ['..', '../x', 'a/../../x', '/../x']) {
    assertCliError(
      runCli(['build', site, '--out', out, '--served-at', servedAt]),
      /points outside the site root/,
    );
  }
});

// jiti (the config loader of Docusaurus, Astro, and Blume) decides ESM vs
// CJS by regex over the raw source; an ESM verdict drops a `module.exports`
// default and the site config fails to load. Loading each entry through
// jiti itself proves the verdict and the exports in one step.
check('compiled entries load through jiti with their exports intact', () => {
  const load = require('jiti')(__filename);
  const root = load(path.join(__dirname, '..', 'lib', 'index.js'));
  assert.strictEqual(typeof root.annotateLines, 'function');
  assert.strictEqual(typeof load(path.join(__dirname, '..', 'lib', 'rehype.js')), 'function');
  const docusaurus = load(path.join(__dirname, '..', 'lib', 'docusaurus', 'index.js'));
  assert.strictEqual(typeof docusaurus.default, 'function');
  assert.strictEqual(typeof docusaurus.validateOptions, 'function');
  assert.strictEqual(
    typeof load(path.join(__dirname, '..', 'lib', 'astro', 'index.js')),
    'function',
  );
});

check('rehype entry returns the plugin function itself', () => {
  assert.strictEqual(typeof require('../lib/rehype'), 'function');
});

// Docusaurus's Babel preset runs only inside a site build, so the format is
// asserted on the source: ESM syntax present, CommonJS constructs absent.
check('docusaurus client modules ship as ES modules', () => {
  for (const file of ['theme/Root.js', 'theme/CodeBlock/Line/index.js', 'runtime.js']) {
    const source = fs.readFileSync(path.join(__dirname, '..', 'lib', 'docusaurus', file), 'utf8');
    assert.match(source, /^(import|export) /m, file);
    assert.doesNotMatch(source, /\brequire\(|\bexports\./, file);
  }
});

console.log(`\n${passed} checks passed${process.exitCode ? '' : ' - all green'}`);
