#!/usr/bin/env node
/**
 * The quick-ref CLI.
 *
 *   quick-ref build <site-dir> [--out <dir>] [--served-at <path>] [--inventory <file>] [--no-assets]
 *   quick-ref assets <dir>
 *   quick-ref --help | --version
 *
 * `build` turns a built Sphinx or MkDocs (mkdocstrings) site into hover
 * data: ids, kinds, and reference links from the site's `objects.inv`;
 * signatures, docstring summaries, and base classes from its API pages.
 * It writes names.json, info.json, and the standalone script into one
 * directory, so the script finds its data with no configuration.
 *
 * `assets` copies only the standalone script, for sites that write their
 * own names and info JSON.
 */
import { createHash } from 'crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'fs';
import path from 'path';
import { extractPage, type ExtractedSymbol } from './extract';
import { kindForRole, readInventory } from './inventory';

const USAGE = `Usage:
  quick-ref build <site-dir> [--out <dir>] [--served-at <path>] [--inventory <file>] [--no-assets]
  quick-ref assets <dir>
  quick-ref --help | --version

build   Write names.json, info.json, and quick-ref.js for a built Sphinx or
        MkDocs (mkdocstrings) site, from its objects.inv and API pages.
        --out        Output directory. Default: <site-dir>/_static/quick-ref
                     when _static exists (Sphinx), else <site-dir>/quick-ref.
        --served-at  Where the output is served, relative to the site root.
                     Default: --out's path inside <site-dir>, or its folder
                     name when --out is outside the site (a docs folder the
                     generator copies to the root, like docs/quick-ref).
        --inventory  The objects.inv to read. Default: <site-dir>/objects.inv.
        --no-assets  Skip copying quick-ref.js.
assets  Copy quick-ref.js into <dir>.

-h, --help     Print this help. Works after a command too.
-v, --version  Print the quick-ref version.`;

/** Paths from lib/cli/, where the compiled CLI runs. */
const SCRIPT = path.join(__dirname, '..', 'browser', 'quick-ref.js');
const PACKAGE_JSON = path.join(__dirname, '..', '..', 'package.json');

/**
 * Print `quick-ref: <message>` and exit 1. Usage errors append the usage
 * text; errors about a file or directory pass `usage: false`.
 */
function fail(message: string, { usage = true } = {}): never {
  console.error(`quick-ref: ${message}${usage ? `\n\n${USAGE}` : ''}`);
  process.exit(1);
}

function printVersion(): void {
  console.log(JSON.parse(readFileSync(PACKAGE_JSON, 'utf8')).version);
}

/** Exit 0 after `-h`/`--help` or `-v`/`--version`; ignore any other argument. */
function handleInfoFlag(arg: string): void {
  if (arg === '-h' || arg === '--help') {
    console.log(USAGE);
    process.exit(0);
  }
  if (arg === '-v' || arg === '--version') {
    printVersion();
    process.exit(0);
  }
}

/**
 * The path a site-root-relative `--served-at` value names, as segments.
 * Leading slashes are dropped and `.` and `..` segments resolved; a value
 * that resolves above the site root fails.
 */
function servedSegments(servedAt: string): string[] {
  const normalized = path.posix.normalize(servedAt.replace(/\\/g, '/').replace(/^\/+/, ''));
  if (normalized === '..' || normalized.startsWith('../')) {
    fail(`--served-at ${servedAt} points outside the site root`);
  }
  return normalized.split('/').filter((segment) => segment && segment !== '.');
}

/** Top-level output folders with no API pages: Sphinx's highlighted
 * sources, copied sources, and static files; MkDocs' assets and search. */
const SKIPPED_ROOT_DIRS = ['_modules', '_sources', '_static', 'assets', 'search'];

function* htmlFiles(dir: string, root = true): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!(root && SKIPPED_ROOT_DIRS.includes(entry.name))) yield* htmlFiles(full, false);
    } else if (entry.name.endsWith('.html')) {
      yield full;
    }
  }
}

function copyScript(outDir: string): void {
  if (!existsSync(SCRIPT)) fail(`standalone script missing at ${SCRIPT}; reinstall quick-ref`);
  mkdirSync(outDir, { recursive: true });
  copyFileSync(SCRIPT, path.join(outDir, 'quick-ref.js'));
}

function build(args: string[]): void {
  let siteDir: string | undefined;
  let outDir: string | undefined;
  let inventoryPath: string | undefined;
  let servedAt: string | undefined;
  let assets = true;
  // The argument after a valued option is its value; a missing value or
  // another option in its place fails instead of falling back to a default.
  const valueOf = (option: string, k: number): string => {
    const value = args[k];
    if (value === undefined) fail(`${option} needs a value`);
    if (value.startsWith('-')) fail(`${option} needs a value, got the option ${value}`);
    return value;
  };
  for (let k = 0; k < args.length; k++) {
    const arg = args[k]!;
    handleInfoFlag(arg);
    if (arg === '--out') outDir = valueOf(arg, ++k);
    else if (arg === '--inventory') inventoryPath = valueOf(arg, ++k);
    else if (arg === '--served-at') servedAt = valueOf(arg, ++k);
    else if (arg === '--no-assets') assets = false;
    else if (arg.startsWith('-')) fail(`unknown option ${arg}`);
    else if (!siteDir) siteDir = arg;
    else fail(`unexpected argument ${arg}`);
  }
  if (!siteDir) fail('build needs the built site directory');
  siteDir = path.resolve(siteDir);
  if (!existsSync(siteDir)) fail(`no site directory at ${siteDir}`, { usage: false });
  if (!statSync(siteDir).isDirectory()) {
    fail(`${siteDir} is not a directory; build needs the built site directory`, { usage: false });
  }
  outDir = path.resolve(
    outDir ??
      (existsSync(path.join(siteDir, '_static'))
        ? path.join(siteDir, '_static', 'quick-ref')
        : path.join(siteDir, 'quick-ref')),
  );
  inventoryPath = path.resolve(inventoryPath ?? path.join(siteDir, 'objects.inv'));
  if (!existsSync(inventoryPath)) {
    fail(
      `no inventory at ${inventoryPath}. Sphinx writes objects.inv on every HTML build; ` +
        'MkDocs writes it through mkdocstrings.',
    );
  }
  if (!statSync(inventoryPath).isFile()) fail(`${inventoryPath} is not a file`, { usage: false });

  // Reference links are stored relative to where info.json is served; the
  // runtime resolves them against the info JSON's own URL, so they work at
  // any page depth and under any deploy path.
  const inside = path.relative(siteDir, outDir);
  const served =
    servedAt !== undefined
      ? servedSegments(servedAt)
      : (inside && !inside.startsWith('..') && !path.isAbsolute(inside)
          ? inside
          : path.basename(outDir)
        )
          .split(/[\\/]+/)
          .filter((segment) => segment && segment !== '.');
  const toRoot = served.map(() => '..').join('/');

  let entries;
  try {
    entries = readInventory(readFileSync(inventoryPath));
  } catch (err) {
    fail(`${inventoryPath}: ${(err as Error).message}`, { usage: false });
  }
  if (entries.length === 0) fail(`${inventoryPath} lists no Python objects`, { usage: false });
  const ids = new Set(entries.map((e) => e.name));

  const extracted = new Map<string, ExtractedSymbol>();
  for (const file of htmlFiles(siteDir)) extractPage(readFileSync(file, 'utf8'), ids, extracted);

  const info: Record<string, { kind: string; sig?: string; doc?: string; url: string }> = {};
  const bases: Record<string, string[]> = {};
  for (const entry of entries) {
    const found = extracted.get(entry.name);
    info[entry.name] = {
      kind: kindForRole(entry.role),
      ...(found?.sig ? { sig: found.sig } : {}),
      ...(found?.doc ? { doc: found.doc } : {}),
      url: toRoot ? `${toRoot}/${entry.uri}` : entry.uri,
    };
    if (found?.bases.length) bases[entry.name] = found.bases;
  }
  // The version busts cached info JSON, so it hashes what the tooltips
  // show: a docstring edit changes it even when objects.inv doesn't.
  const infoJson = JSON.stringify(info);
  const version = createHash('sha256')
    .update(infoJson)
    .update(JSON.stringify(bases))
    .digest('hex')
    .slice(0, 12);

  mkdirSync(outDir, { recursive: true });
  writeFileSync(path.join(outDir, 'names.json'), JSON.stringify({ version, ids: [...ids], bases }));
  writeFileSync(path.join(outDir, 'info.json'), infoJson);
  if (assets) copyScript(outDir);
  const shown = path.relative(process.cwd(), outDir);
  console.log(
    `quick-ref: ${ids.size} symbols (${extracted.size} with signatures) -> ${shown && !shown.startsWith('..') ? shown : outDir}`,
  );
}

function assetsCommand(args: string[]): void {
  let dir: string | undefined;
  for (const arg of args) {
    handleInfoFlag(arg);
    if (arg.startsWith('-')) fail(`unknown option ${arg}`);
    else if (!dir) dir = arg;
    else fail(`unexpected argument ${arg}`);
  }
  if (!dir) fail('assets needs a directory');
  copyScript(path.resolve(dir));
  console.log(`quick-ref: wrote ${path.join(dir, 'quick-ref.js')}`);
}

function main(argv: string[]): void {
  const [command, ...rest] = argv;
  if (command === 'build') build(rest);
  else if (command === 'assets') assetsCommand(rest);
  else if (command === undefined) console.log(USAGE);
  else {
    handleInfoFlag(command);
    fail(`unknown command ${command}`);
  }
}

try {
  main(process.argv.slice(2));
} catch (err) {
  // Node's file system errors (ENOENT, EACCES, ENOTDIR, ...) carry a
  // string `code` and a message naming the path; anything else is a bug
  // and keeps its stack trace.
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  if (typeof code !== 'string') throw err;
  fail((err as Error).message, { usage: false });
}
