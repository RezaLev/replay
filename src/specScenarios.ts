/**
 * Reads the scenarios of Playwright test files (.ts/.js) without running them, for "Import skenario" in the Skema tab.
 * Titles equal the ones of recordings: file › describe › test. Titles built at runtime are resolved when they only
 * use constants and loops over literal lists; the rest is reported in `skipped`, never guessed.
 */
import { parse, type ParserPlugin } from '@babel/parser';

export interface SpecScenario { title: string; file: string; line: number; langkah: string[] }
export interface SpecFile { path: string; source: string }
export interface SpecResult {
  scenarios: SpecScenario[];
  /** Tests whose title is only known when they run ("file:line"). */
  skipped: string[];
  /** Files that could not be parsed. */
  errors: string[];
}

const SEP = ' › ';
const MAX_STEPS = 50; // server limits (shared/report/catalog.ts)
const MAX_STEP = 300;
const MAX_LOOP = 2000;
const TEST_MODIFIERS = new Set(['only', 'skip', 'fixme', 'fail']);
const DESCRIBE_MODIFIERS = new Set(['only', 'skip', 'fixme', 'parallel', 'serial']);
const SPEC_FILE = /\.(?:spec|test)\.[cm]?[jt]sx?$/;

// The walk is generic over the syntax tree, so nodes are read loosely.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Node = any;
type Env = Map<string, unknown>;
const UNKNOWN = Symbol('unknown');

const isNode = (v: unknown): v is Node => Boolean(v) && typeof (v as Node).type === 'string';
const isFunction = (n: Node) => n?.type === 'ArrowFunctionExpression' || n?.type === 'FunctionExpression';
/** `x as const`, `x satisfies T`, `x!` → x */
const unwrap = (n: Node): Node => (/^TS(?:As|Satisfies|NonNull|TypeAssertion)/.test(n?.type ?? '') ? unwrap(n.expression) : n);

/** Value of a constant expression, or UNKNOWN. */
function evaluate(input: Node, env: Env): unknown {
  const n = unwrap(input);
  switch (n?.type) {
    case 'StringLiteral': case 'NumericLiteral': case 'BooleanLiteral': return n.value;
    case 'NullLiteral': return null;
    case 'Identifier': return env.has(n.name) ? env.get(n.name) : UNKNOWN;
    case 'TemplateLiteral': {
      let out = '';
      for (const [i, q] of n.quasis.entries()) {
        out += q.value.cooked;
        if (i === n.expressions.length) break;
        const v = evaluate(n.expressions[i], env);
        if (v === UNKNOWN || (typeof v === 'object' && v !== null)) return UNKNOWN;
        out += String(v);
      }
      return out;
    }
    case 'BinaryExpression': {
      if (n.operator !== '+') return UNKNOWN;
      const a = evaluate(n.left, env), b = evaluate(n.right, env);
      const plain = (v: unknown) => typeof v === 'string' || typeof v === 'number';
      return plain(a) && plain(b) ? (a as string) + (b as string) : UNKNOWN;
    }
    case 'ArrayExpression':
      return n.elements.some((e: Node) => !e || e.type === 'SpreadElement') ? UNKNOWN : n.elements.map((e: Node) => evaluate(e, env));
    case 'ObjectExpression': {
      const out = new Map<string, unknown>();
      for (const p of n.properties) {
        if (p.type === 'SpreadElement') return UNKNOWN;
        if (p.computed) continue;
        out.set(String(p.key.name ?? p.key.value), p.type === 'ObjectProperty' ? evaluate(p.value, env) : UNKNOWN);
      }
      return out;
    }
    case 'MemberExpression': {
      const o = evaluate(n.object, env);
      const key = n.computed ? evaluate(n.property, env) : n.property.name;
      if (o instanceof Map) return o.has(String(key)) ? o.get(String(key)) : UNKNOWN;
      return Array.isArray(o) && typeof key === 'number' && key in o ? o[key] : UNKNOWN;
    }
    default: return UNKNOWN;
  }
}

/** Bind a name or a destructuring pattern; anything not known shadows outer names as UNKNOWN. */
function bind(pattern: Node, value: unknown, env: Env): void {
  switch (pattern?.type) {
    case 'Identifier': env.set(pattern.name, value); break;
    case 'ObjectPattern':
      for (const p of pattern.properties) {
        if (p.type === 'RestElement') { bind(p.argument, UNKNOWN, env); continue; }
        const key = String(p.key.name ?? p.key.value);
        bind(p.value, value instanceof Map && value.has(key) ? value.get(key) : UNKNOWN, env);
      }
      break;
    case 'ArrayPattern':
      pattern.elements.forEach((e: Node, i: number) => { if (e) bind(e, Array.isArray(value) && i in value ? value[i] : UNKNOWN, env); });
      break;
    case 'AssignmentPattern': bind(pattern.left, value, env); break;
    case 'RestElement': bind(pattern.argument, UNKNOWN, env); break;
    case 'TSParameterProperty': bind(pattern.parameter, value, env); break;
  }
}

/** test.describe.only → ['test', 'describe', 'only']; null when the callee is anything else. */
function calleeNames(n: Node): string[] | null {
  if (n?.type === 'Identifier') return [n.name];
  if (n?.type !== 'MemberExpression' || n.computed) return null;
  const left = calleeNames(n.object);
  return left && [...left, n.property.name];
}

/** Names the file uses for Playwright's `test`: imports (also renamed or from a fixtures file) and test.extend()/mergeTests(). */
function testNames(program: Node): Set<string> {
  const names = new Set(['test', 'it']);
  for (const statement of program.body) {
    if (statement.type === 'ImportDeclaration') {
      for (const s of statement.specifiers) {
        const imported = s.imported ? s.imported.name ?? s.imported.value : s.local.name;
        if (/^_?test$|Test$|^it$/.test(imported) || /^test$|Test$/.test(s.local.name)) names.add(s.local.name);
      }
    }
    const declaration = statement.type === 'ExportNamedDeclaration' ? statement.declaration : statement;
    if (declaration?.type !== 'VariableDeclaration') continue;
    for (const d of declaration.declarations) {
      const init = unwrap(d.init);
      const callee = init?.type === 'CallExpression' ? calleeNames(init.callee) : null;
      if (d.id.type === 'Identifier' && callee && (callee.at(-1) === 'extend' || callee.at(-1) === 'mergeTests')) names.add(d.id.name);
    }
  }
  return names;
}

function parseSpec({ path, source }: SpecFile): { tests: { names: string[]; line: number; langkah: string[] }[]; skipped: number[] } {
  const typescript = /\.[cm]?tsx?$/.test(path);
  const plugins: ParserPlugin[] = ['decorators'];
  if (typescript) plugins.push('typescript');
  if (!typescript || path.endsWith('x')) plugins.push('jsx');
  const program = parse(source, { sourceType: 'unambiguous', plugins, errorRecovery: true, allowReturnOutsideFunction: true }).program as Node;
  const roots = testNames(program);
  const tests: { names: string[]; line: number; langkah: string[] }[] = [];
  const skipped = new Set<number>();
  /** groups: enclosing describe titles, null inside a describe whose title is unknown. steps: set inside a test. */
  interface Scope { env: Env; groups: string[] | null; steps: string[] | null }

  const children = (n: Node, scope: Scope) => {
    for (const [key, v] of Object.entries(n)) {
      if (key === 'loc' || key.endsWith('Comments')) continue;
      if (Array.isArray(v)) v.forEach((x) => { if (isNode(x)) walk(x, scope); });
      else if (isNode(v)) walk(v, scope);
    }
  };
  const functionBody = (fn: Node, scope: Scope, args: unknown[] = []) => {
    const env = new Map(scope.env);
    fn.params.forEach((p: Node, i: number) => bind(p, i < args.length ? args[i] : UNKNOWN, env));
    walk(fn.body, { ...scope, env });
  };

  function call(n: Node, scope: Scope): boolean {
    const names = calleeNames(n.callee);
    if (!names) {
      // [ ... ].forEach(...) on a literal list
      return n.callee.type === 'MemberExpression' && forEach(n, scope);
    }
    const [root, ...rest] = names;
    const args: Node[] = n.arguments;
    const last = args.at(-1);
    const describe = root === 'describe' ? rest : roots.has(root) && rest[0] === 'describe' ? rest.slice(1) : null;
    if (describe && describe.every((m) => DESCRIBE_MODIFIERS.has(m)) && isFunction(last)) {
      const title = args.length > 1 ? evaluate(args[0], scope.env) : '';
      const known = typeof title === 'string' && scope.groups;
      functionBody(last, { ...scope, groups: known ? [...known, ...(title ? [title as string] : [])] : null });
      return true;
    }
    if (roots.has(root) && rest[0] === 'step' && scope.steps && args.length > 1) {
      const title = evaluate(args[0], scope.env);
      const text = typeof title === 'string' ? title.replace(/\s+/g, ' ').trim().slice(0, MAX_STEP) : '';
      if (text && scope.steps.length < MAX_STEPS) scope.steps.push(text);
      args.slice(1).forEach((a) => walk(a, scope));
      return true;
    }
    // test.skip(condition, 'reason') is not a test: a test ends with its function (or the name of one).
    const literal = args[0] && ['StringLiteral', 'TemplateLiteral'].includes(args[0].type);
    if (!scope.steps && roots.has(root) && rest.every((m) => TEST_MODIFIERS.has(m)) && args.length > 1 && (isFunction(last) || (literal && last.type === 'Identifier'))) {
      const title = evaluate(args[0], scope.env);
      const line = n.loc.start.line;
      if (typeof title !== 'string' || !title.trim() || !scope.groups) { skipped.add(line); return true; }
      const langkah: string[] = [];
      if (isFunction(last)) functionBody(last, { ...scope, steps: langkah });
      tests.push({ names: [...scope.groups, title], line, langkah });
      return true;
    }
    return names.at(-1) === 'forEach' && forEach(n, scope);
  }

  function forEach(n: Node, scope: Scope): boolean {
    const fn = n.arguments[0];
    if (n.callee.property?.name !== 'forEach' || !isFunction(fn)) return false;
    const list = evaluate(n.callee.object, scope.env);
    if (!Array.isArray(list)) return false;
    list.slice(0, MAX_LOOP).forEach((v, i) => functionBody(fn, scope, [v, i]));
    return true;
  }

  function walk(n: Node, scope: Scope): void {
    if (n.type === 'CallExpression' && call(n, scope)) return;
    if (n.type === 'Program' || n.type === 'BlockStatement') {
      const env = new Map(scope.env);
      for (const s of n.body) {
        const d = s.type === 'ExportNamedDeclaration' ? s.declaration : s;
        if (d?.type !== 'VariableDeclaration') continue;
        for (const v of d.declarations) bind(v.id, d.kind === 'const' && v.init ? evaluate(v.init, env) : UNKNOWN, env);
      }
      return children(n, { ...scope, env });
    }
    if (n.type === 'ForOfStatement' && n.left.type === 'VariableDeclaration') {
      const list = evaluate(n.right, scope.env);
      for (const v of Array.isArray(list) ? list.slice(0, MAX_LOOP) : [UNKNOWN]) {
        const env = new Map(scope.env);
        bind(n.left.declarations[0].id, v, env);
        walk(n.body, { ...scope, env });
      }
      return;
    }
    if (isFunction(n) || n.type === 'FunctionDeclaration') return functionBody(n, scope);
    children(n, scope);
  }

  walk(program, { env: new Map(), groups: [], steps: null });
  return { tests, skipped: [...skipped] };
}

/**
 * The path recordings use for a file. A browser only gives the file name (or the path inside the picked folder), while
 * recordings use the path inside testDir: take the path of an existing scenario when the file has a test in common with it.
 */
function recordedPath(path: string, tests: { names: string[] }[], known: Set<string>): string {
  const own = new Set(tests.map((t) => t.names.join(SEP)));
  const overlap = new Map<string, number>();
  for (const title of known) {
    const at = title.indexOf(SEP);
    const file = title.slice(0, at);
    if (at < 0 || !own.has(title.slice(at + SEP.length))) continue;
    if (file === path || file.endsWith(`/${path}`) || path.endsWith(`/${file}`)) overlap.set(file, (overlap.get(file) ?? 0) + 1);
  }
  if (overlap.has(path) || !overlap.size) return path;
  const ranked = [...overlap].sort((a, b) => b[1] - a[1]);
  return ranked.length > 1 && ranked[0][1] === ranked[1][1] ? path : ranked[0][0];
}

export function readSpecs(files: SpecFile[], knownTitles: string[] = []): SpecResult {
  const known = new Set(knownTitles);
  const result: SpecResult = { scenarios: [], skipped: [], errors: [] };
  const seen = new Set<string>();
  for (const file of files) {
    let parsed: ReturnType<typeof parseSpec>;
    try {
      parsed = parseSpec(file);
    } catch (e) {
      const line = (e as { loc?: { line: number } }).loc?.line;
      result.errors.push(`${file.path}${line ? `:${line}` : ''}`);
      continue;
    }
    const path = recordedPath(file.path, parsed.tests, known);
    result.skipped.push(...parsed.skipped.map((line) => `${path}:${line}`));
    for (const t of parsed.tests) {
      const title = [path, ...t.names].join(SEP);
      if (seen.has(title)) continue;
      seen.add(title);
      result.scenarios.push({ title, file: path, line: t.line, langkah: t.langkah });
    }
  }
  return result;
}

/**
 * Test files of a picked folder, with paths as Playwright writes them (inside testDir). When the folder holds
 * playwright.config, its testDir is used, so picking the repo root works too.
 */
export function specFilesOfFolder<T extends { path: string }>(files: T[], config?: string): T[] {
  const testDir = config?.match(/\btestDir\s*:\s*['"`]([^'"`$]+)['"`]/)?.[1].replace(/^\.\/|\/+$/g, '') ?? '';
  const prefix = testDir && testDir !== '.' ? `${testDir}/` : '';
  return files
    .filter((f) => SPEC_FILE.test(f.path) && f.path.startsWith(prefix) && !/(?:^|\/)(?:node_modules|dist|\.[^/]+)\//.test(f.path))
    .map((f) => ({ ...f, path: f.path.slice(prefix.length) }));
}
