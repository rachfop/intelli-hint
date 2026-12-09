/**
 * Python language module for the annotator: snippet-aware resolution of
 * identifiers against the API index.
 *
 * The parse functions read a whole code snippet and extract binding
 * structure (imports, inferred local types, bound names) so each identifier
 * token can be resolved with real context: `from pathlib import Path`
 * makes bare `Path` mean `pathlib.Path`, and `config = Path("app.toml")`
 * makes `config.name` mean `pathlib.PurePath.name`.
 */

/** Does this language tag mean Python? Doctest (`pycon`) included. */
export function isPythonLanguage(language: string | undefined): boolean {
  return !!language && /^(py3?|python3?|pycon|ipython3?)$/i.test(language);
}

/** Whether the quote at `i` is preceded by an f-string prefix (`f`, `rf`, `fr`). */
function isFStringPrefix(line: string, i: number): boolean {
  if (i === 0) return false;
  const c1 = line.charCodeAt(i - 1) | 32;
  if (c1 === 102 /* 'f' */) {
    if (i === 1) return true;
    const c2 = line.charCodeAt(i - 2) | 32;
    if (c2 === 114 /* 'r' */) return i === 2 || !isAsciiIdent(line.charCodeAt(i - 3));
    return !isAsciiIdent(line.charCodeAt(i - 2));
  }
  if (c1 === 114 /* 'r' */ && i >= 2 && (line.charCodeAt(i - 2) | 32) === 102 /* 'f' */) {
    return i === 2 || !isAsciiIdent(line.charCodeAt(i - 3));
  }
  return false;
}

function isAsciiIdent(code: number): boolean {
  return (
    (code >= 97 && code <= 122) ||
    (code >= 65 && code <= 90) ||
    (code >= 48 && code <= 57) ||
    code === 95
  );
}

/** Index just past the string literal that starts at `start`. */
function skipNestedString(line: string, start: number, quote: string): number {
  if (line.startsWith(quote.repeat(3), start)) {
    const end = line.indexOf(quote.repeat(3), start + 3);
    return end === -1 ? line.length : end + 3;
  }
  let j = start + 1;
  while (j < line.length) {
    if (line[j] === '\\') {
      j += 2;
      continue;
    }
    if (line[j] === quote) return j + 1;
    j++;
  }
  return line.length;
}

/**
 * Push the masked regions of the f-string starting at `start` and return
 * the index just past its closing quote. An interpolation is code, not
 * string: its characters are left unmasked and a quote inside it starts a
 * nested literal rather than ending the f-string (PEP 701). `{{`/`}}`
 * stay literal. A triple-quoted f-string is handled by the caller as one
 * region.
 */
function scanFString(
  line: string,
  start: number,
  quote: string,
  offset: number,
  regions: Array<[number, number]>,
): number {
  let literalStart = start;
  let depth = 0;
  let j = start + 1;
  while (j < line.length) {
    const ch = line[j]!;
    if (depth === 0) {
      if (ch === '\\') {
        j += 2;
        continue;
      }
      if (ch === quote) {
        if (j + 1 > literalStart) regions.push([offset + literalStart, offset + j + 1]);
        return j + 1;
      }
      if (ch === '{') {
        if (line[j + 1] === '{') {
          j += 2;
          continue;
        }
        if (j > literalStart) regions.push([offset + literalStart, offset + j]);
        depth = 1;
        j++;
        continue;
      }
      j++;
      continue;
    }
    if (ch === '{') {
      depth++;
      j++;
      continue;
    }
    if (ch === '}') {
      depth--;
      j++;
      if (depth === 0) literalStart = j;
      continue;
    }
    if (ch === '"' || ch === "'") {
      if (isFStringPrefix(line, j)) {
        j = scanFString(line, j, ch, offset, regions);
        continue;
      }
      // A literal nested in the interpolation is still a string: mask it,
      // or its contents resolve as bare names.
      const end = skipNestedString(line, j, ch);
      if (end > j) regions.push([offset + j, offset + end]);
      j = end;
      continue;
    }
    j++;
  }
  if (line.length > literalStart) regions.push([offset + literalStart, offset + line.length]);
  return line.length;
}

/**
 * Character offsets of comment and string regions in a snippet, as
 * [start, end) pairs. The build-time annotator skips comment and string
 * tokens prism types for it; the DOM annotator has no token types to read
 * (Shiki colors spans inline), so it asks this scanner instead. Line
 * based, like the binding parsers: a comment runs from `#` to end of
 * line, single-quoted strings are matched to their closing quote on the
 * same line, and triple-quoted strings may span lines.
 */
export function pythonSkipRegions(code: string): Array<[number, number]> {
  const regions: Array<[number, number]> = [];
  let offset = 0;
  let triple: string | null = null;
  for (const line of code.split('\n')) {
    let i = 0;
    if (triple) {
      const end = line.indexOf(triple);
      if (end === -1) {
        regions.push([offset, offset + line.length]);
        offset += line.length + 1;
        continue;
      }
      regions.push([offset, offset + end + 3]);
      i = end + 3;
      triple = null;
    }
    while (i < line.length) {
      const ch = line[i]!;
      if (ch === '#') {
        regions.push([offset + i, offset + line.length]);
        break;
      }
      if (ch === '"' || ch === "'") {
        if (line.startsWith(ch.repeat(3), i)) {
          const end = line.indexOf(ch.repeat(3), i + 3);
          if (end === -1) {
            regions.push([offset + i, offset + line.length]);
            triple = ch.repeat(3);
            i = line.length;
            break;
          }
          regions.push([offset + i, offset + end + 3]);
          i = end + 3;
          continue;
        }
        if (isFStringPrefix(line, i)) {
          i = scanFString(line, i, ch, offset, regions);
          continue;
        }
        let j = i + 1;
        while (j < line.length) {
          if (line[j] === '\\') {
            j += 2;
            continue;
          }
          if (line[j] === ch) break;
          j++;
        }
        const end = Math.min(j, line.length - 1);
        regions.push([offset + i, offset + end + 1]);
        i = end + 1;
        continue;
      }
      i++;
    }
    offset += line.length + 1;
  }
  return regions;
}

/**
 * The snippet as logical lines: comment and string regions blanked to
 * spaces (so their contents never parse as bindings), and physical lines
 * joined while brackets are open or a line ends in a backslash. Lets the
 * line-based parsers below see `from m import (\n    A,\n    B,\n)` and
 * a `def` whose parameters span several lines as one statement.
 */
export function logicalLines(code: string): string[] {
  // Doctest prompts (`>>> `, `... `) are blanked so the statements behind
  // them parse like plain source.
  const chars = code.replace(/^(>>>|\.\.\.)( |$)/gm, (m) => ' '.repeat(m.length)).split('');
  for (const [start, end] of pythonSkipRegions(code)) {
    for (let k = start; k < end; k++) if (chars[k] !== '\n') chars[k] = ' ';
  }
  const lines: string[] = [];
  let buffer: string | undefined;
  let depth = 0;
  for (const raw of chars.join('').split('\n')) {
    // A statement at column 0 can't continue an open bracket in real
    // code, so an unclosed bracket (a truncated snippet) closes here and the
    // rest of the block parses on its own.
    if (buffer !== undefined && depth > 0 && /^[^\s)\]}]/.test(raw)) {
      lines.push(buffer);
      buffer = undefined;
      depth = 0;
    }
    const continued = /\\\s*$/.test(raw);
    const line = continued ? raw.replace(/\\\s*$/, '') : raw;
    for (const ch of line) {
      if (ch === '(' || ch === '[' || ch === '{') depth++;
      else if (ch === ')' || ch === ']' || ch === '}') depth = Math.max(0, depth - 1);
    }
    buffer = buffer === undefined ? line : `${buffer} ${line.trim()}`;
    if (depth === 0 && !continued) {
      lines.push(buffer);
      buffer = undefined;
    }
  }
  if (buffer !== undefined) lines.push(buffer);
  return lines;
}

/**
 * The index of the bracket that closes the one at `open`, counting every
 * bracket kind, or -1 when the line never closes it. Strings and comments
 * are already blanked in a logical line, so brackets inside them never
 * count.
 */
export function closingBracket(line: string, open: number): number {
  let depth = 0;
  for (let k = open; k < line.length; k++) {
    const ch = line[k];
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') {
      depth--;
      if (depth === 0) return k;
    }
  }
  return -1;
}

/** Split on the commas outside any brackets: `a=Foo(1, 2), b` is two items. */
export function splitTopLevel(text: string): string[] {
  const items: string[] = [];
  let depth = 0;
  let start = 0;
  for (let k = 0; k < text.length; k++) {
    const ch = text[k];
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') depth = Math.max(0, depth - 1);
    else if (ch === ',' && depth === 0) {
      items.push(text.slice(start, k));
      start = k + 1;
    }
  }
  items.push(text.slice(start));
  return items;
}

/** Whether `key` is the record's own property, not an inherited
 * `Object.prototype` name such as `constructor`. */
export const hasOwn = (record: Record<string, string>, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(record, key);

/**
 * Local-name -> dotted path, built from a snippet's import statements.
 * Names live as own properties only: `constructor` or `toString` is never
 * an alias unless the snippet imports it.
 */
export function parsePythonImports(code: string): Record<string, string> {
  const aliases = new Map<string, string>();
  for (const line of logicalLines(code)) {
    const fromMatch = line.match(/^\s*from\s+([A-Za-z_][\w.]*)\s+import\s+(.+?)\s*(?:#.*)?$/);
    if (fromMatch) {
      const mod = fromMatch[1]!;
      for (const raw of fromMatch[2]!.replace(/[()]/g, ' ').split(',')) {
        const item = raw.trim();
        if (!item) continue;
        const asMatch = item.match(/^([A-Za-z_]\w*)\s+as\s+([A-Za-z_]\w*)$/);
        if (asMatch) {
          aliases.set(asMatch[2]!, `${mod}.${asMatch[1]}`);
        } else if (/^[A-Za-z_]\w*$/.test(item)) {
          aliases.set(item, `${mod}.${item}`);
        }
      }
      continue;
    }
    // `import a.b as c, d as e`: each `as` item is an alias.
    const importMatch = line.match(/^\s*import\s+(.+?)\s*$/);
    if (importMatch) {
      for (const raw of importMatch[1]!.split(',')) {
        const asMatch = raw.trim().match(/^([A-Za-z_][\w.]*)\s+as\s+([A-Za-z_]\w*)$/);
        if (asMatch) aliases.set(asMatch[2]!, asMatch[1]!);
      }
    }
  }
  return Object.fromEntries(aliases);
}

/**
 * Local-name -> documented class id, inferred from constructor-call
 * bindings in the snippet: `device = driver.Accelerator()` and
 * `with Graph() as graph:` both give the local a class type. Only a
 * call that ends the expression counts, so `text = Path("a").read_text()`
 * infers nothing. Names that collide with an import alias or a known
 * symbol are skipped so they keep their API meaning.
 */
export function parsePythonLocals(
  code: string,
  aliases: Record<string, string>,
  resolveCall: (name: string) => string | undefined,
  idSet: Set<string>,
): Record<string, string> {
  const locals = new Map<string, string>();
  for (const line of logicalLines(code)) {
    let varName: string | undefined;
    let call: string | undefined;
    const assign = line.match(/^\s*([A-Za-z_]\w*)\s*(?::[^=]+)?=\s*([A-Za-z_][\w.]*)\s*\(/);
    const withCall = line.match(/^\s*(?:async\s+)?with\s+([A-Za-z_][\w.]*)\s*\(/);
    if (assign) {
      const close = closingBracket(line, assign[0].length - 1);
      if (close !== -1 && /^\s*(?:;|$)/.test(line.slice(close + 1))) {
        varName = assign[1]!;
        call = assign[2]!;
      }
    } else if (withCall) {
      const close = closingBracket(line, withCall[0].length - 1);
      const target =
        close === -1 ? null : line.slice(close + 1).match(/^\s*as\s+([A-Za-z_]\w*)\s*[:,]/);
      if (target) {
        call = withCall[1]!;
        varName = target[1]!;
      }
    }
    if (!varName || !call) continue;
    if (hasOwn(aliases, varName) || idSet.has(varName)) continue;
    const typeId = resolveCall(call);
    if (typeId) locals.set(varName, typeId);
  }
  return Object.fromEntries(locals);
}

/**
 * Names bound anywhere in the snippet: assignment targets, `with`/`except`
 * `as` targets, `for` targets, function parameters, and the names of the
 * snippet's own `def` functions and `class` definitions. These are the
 * snippet's own names, so the bare-name fallback must never annotate
 * them as an API symbol on a short-name match alone (`graph` would
 * otherwise resolve to an unrelated same-named property).
 * Import aliases also appear here (`import x as y`), but the resolver
 * checks aliases first, so they keep their API meaning.
 */
export function parsePythonBinds(code: string): Set<string> {
  const binds = new Set<string>();
  const addNames = (text: string) => {
    for (const m of text.matchAll(/\b([A-Za-z_]\w*)\b/g)) {
      binds.add(m[1]!);
    }
  };
  for (const line of logicalLines(code)) {
    const assign = line.match(/^\s*((?:[A-Za-z_]\w*\s*,\s*)*[A-Za-z_]\w*)\s*(?::[^=]+)?=(?!=)/);
    if (assign) {
      addNames(assign[1]!);
      continue;
    }
    const forTarget = line.match(/^\s*(?:async\s+)?for\s+([^:]+?)\s+in\s/);
    if (forTarget) {
      addNames(forTarget[1]!.replace(/\(|\)|,/g, ' '));
      continue;
    }
    const def = line.match(/^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/);
    if (def) {
      binds.add(def[1]!);
      const open = def[0].length - 1;
      const close = closingBracket(line, open);
      const params = line.slice(open + 1, close === -1 ? undefined : close);
      for (const param of splitTopLevel(params)) {
        const name = param
          .trim()
          .replace(/^\*{1,2}/, '')
          .match(/^([A-Za-z_]\w*)\s*[:=]|^([A-Za-z_]\w*)$/);
        if (name) binds.add(name[1] ?? name[2]!);
      }
      continue;
    }
    const cls = line.match(/^\s*class\s+([A-Za-z_]\w*)/);
    if (cls) {
      binds.add(cls[1]!);
      continue;
    }
    for (const m of line.matchAll(/\bas\s+([A-Za-z_]\w*)/g)) {
      binds.add(m[1]!);
    }
  }
  return binds;
}
