/**
 * Mojo language module for the annotator. Mojo shares Python's comment
 * and string syntax and its `import` / `from ... import` statements, so
 * the snippet scanner and import parser are Python's. What differs is how
 * Mojo binds names: `fn` and `struct` and `trait` declarations, `var`,
 * `ref`, `comptime`, and `alias` bindings, compile-time parameter lists in
 * square brackets, and argument conventions (`out`, `mut`, `owned`, ...).
 */
import { hasOwn } from './has-own';
import { closingBracket, logicalLines, splitTopLevel } from './python';

/** Does this language tag mean Mojo? */
export function isMojoLanguage(language: string | undefined): boolean {
  return !!language && /^(mojo|🔥)$/iu.test(language);
}

const NAME = '[A-Za-z_]\\w*';

/** Argument conventions written before a parameter name, `ref [o]` included. */
const CONVENTION_RE = /^(?:out|mut|owned|read|inout|borrowed|var|deinit|ref(?:\s*\[[^\]]*\])?)\s+/;

/** The names a parameter list binds: `(out self, mut x: Int, *args)` or a
 * compile-time `[T: AnyType, n: Int = 4]`. Markers (`*`, `/`, `//`) bind
 * nothing. */
function paramNames(list: string): string[] {
  const names: string[] = [];
  for (const item of splitTopLevel(list)) {
    const name = item
      .trim()
      .replace(CONVENTION_RE, '')
      .replace(/^\*{1,2}/, '')
      .match(new RegExp(`^(${NAME})\\s*(?:[:=]|$)`));
    if (name) names.push(name[1]!);
  }
  return names;
}

/**
 * The text inside the bracket at `open` (a `[` or `(`), and the index
 * just past its closing bracket; an unclosed bracket runs to the end of
 * the line.
 */
function bracketed(line: string, open: number): { inner: string; next: number } {
  const close = closingBracket(line, open);
  const end = close === -1 ? line.length : close;
  return { inner: line.slice(open + 1, end), next: end + 1 };
}

/** The index of the first non-space character at or after `from`. */
function skipSpaces(line: string, from: number): number {
  let k = from;
  while (k < line.length && /\s/.test(line[k]!)) k++;
  return k;
}

/**
 * Names bound anywhere in a Mojo snippet: `var`, `ref`, `comptime`, and
 * `alias` bindings and plain assignments, `for` and `with ... as`
 * targets, function, struct, and trait names, and every runtime and
 * compile-time parameter. These are the snippet's own names, so the
 * bare-name fallback never annotates them as API symbols.
 */
export function parseMojoBinds(code: string): Set<string> {
  const binds = new Set<string>();
  const addNames = (text: string) => {
    for (const m of text.matchAll(new RegExp(`\\b(${NAME})\\b`, 'g'))) binds.add(m[1]!);
  };
  for (const line of logicalLines(code)) {
    const declared = line.match(
      new RegExp(`^\\s*(?:var|ref|comptime|alias)\\s+((?:${NAME}\\s*,\\s*)*${NAME})`),
    );
    if (declared) {
      addNames(declared[1]!);
      continue;
    }
    const assign = line.match(
      new RegExp(`^\\s*((?:${NAME}\\s*,\\s*)*${NAME})\\s*(?::[^=]+)?=(?!=)`),
    );
    if (assign) {
      addNames(assign[1]!);
      continue;
    }
    const forTarget = line.match(/^\s*for\s+(?:(?:ref|var)\s+)?([^:]+?)\s+in\s/);
    if (forTarget) {
      addNames(forTarget[1]!.replace(/[(),]/g, ' '));
      continue;
    }
    const fn = line.match(new RegExp(`^\\s*(?:async\\s+)?(?:fn|def)\\s+(${NAME})\\s*`));
    if (fn) {
      binds.add(fn[1]!);
      let k = fn[0].length;
      if (line[k] === '[') {
        const params = bracketed(line, k);
        for (const name of paramNames(params.inner)) binds.add(name);
        k = skipSpaces(line, params.next);
      }
      if (line[k] === '(') {
        for (const name of paramNames(bracketed(line, k).inner)) binds.add(name);
      }
      continue;
    }
    const type = line.match(new RegExp(`^\\s*(?:struct|trait)\\s+(${NAME})\\s*`));
    if (type) {
      binds.add(type[1]!);
      const k = type[0].length;
      if (line[k] === '[') {
        for (const name of paramNames(bracketed(line, k).inner)) binds.add(name);
      }
      continue;
    }
    for (const m of line.matchAll(new RegExp(`\\bas\\s+(${NAME})`, 'g'))) binds.add(m[1]!);
  }
  return binds;
}

/**
 * The type a statement binds `varName` to: the callee of a constructor
 * call that ends the statement (`var xs = List[Int]()`,
 * `ctx = DeviceContext()`), or the declared type of an uninitialized
 * `var x: T`.
 */
function boundType(line: string): { varName: string; call: string } | undefined {
  const declared = line.match(
    new RegExp(`^\\s*var\\s+(${NAME})\\s*:\\s*(${NAME}(?:\\.${NAME})*)\\s*(\\[|$)`),
  );
  if (declared) {
    const rest = declared[3] === '[' ? bracketed(line, declared[0].length - 1).next : line.length;
    if (!line.slice(rest).trim()) return { varName: declared[1]!, call: declared[2]! };
  }
  const assign = line.match(
    new RegExp(
      `^\\s*(?:(?:var|ref)\\s+)?(${NAME})\\s*(?::[^=]+)?=\\s*(${NAME}(?:\\.${NAME})*)\\s*`,
    ),
  );
  if (!assign) return undefined;
  let k = assign[0].length;
  if (line[k] === '[') k = skipSpaces(line, bracketed(line, k).next);
  if (line[k] !== '(') return undefined;
  const close = closingBracket(line, k);
  if (close === -1 || !/^\s*(?:;|$)/.test(line.slice(close + 1))) return undefined;
  return { varName: assign[1]!, call: assign[2]! };
}

/**
 * Local-name -> documented type id in a Mojo snippet, from constructor
 * calls that end their statement (`var xs = List[Int]()`), uninitialized
 * declarations (`var ctx: DeviceContext`), and `with T(...) as x:`. Names
 * that collide with an import alias or a known symbol are skipped so they
 * keep their API meaning.
 */
export function parseMojoLocals(
  code: string,
  aliases: Record<string, string>,
  resolveCall: (name: string) => string | undefined,
  idSet: Set<string>,
): Record<string, string> {
  const locals = new Map<string, string>();
  for (const line of logicalLines(code)) {
    let found = boundType(line);
    if (!found) {
      const withCall = line.match(new RegExp(`^\\s*with\\s+(${NAME}(?:\\.${NAME})*)\\s*`));
      if (withCall) {
        let k = withCall[0].length;
        if (line[k] === '[') k = skipSpaces(line, bracketed(line, k).next);
        const close = line[k] === '(' ? closingBracket(line, k) : -1;
        const target =
          close === -1
            ? null
            : line.slice(close + 1).match(new RegExp(`^\\s*as\\s+(${NAME})\\s*[:,]`));
        if (target) found = { varName: target[1]!, call: withCall[1]! };
      }
    }
    if (!found || hasOwn(aliases, found.varName) || idSet.has(found.varName)) continue;
    const typeId = resolveCall(found.call);
    if (typeId) locals.set(found.varName, typeId);
  }
  return Object.fromEntries(locals);
}
