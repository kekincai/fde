/**
 * The architecture's rules, checked on every test run. docs/governance/architecture-map.md explains
 * each rule; change the tables below only together with that document.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const SOURCE = /\.(ts|tsx|astro|mjs)$/;

function filesUnder(dir: string): string[] {
  return readdirSync(join(root, dir), { recursive: true, encoding: 'utf8' })
    .filter((name) => SOURCE.test(name))
    .map((name) => join(dir, name));
}

const production = [...filesUnder('worker'), ...filesUnder('src'), ...filesUnder('shared')]
  .filter((file) => !file.endsWith('.test.ts'));

function read(file: string): string {
  return readFileSync(join(root, file), 'utf8');
}

/** Repository-relative targets of a file's relative imports (static, side-effect and dynamic). */
function importsOf(file: string): string[] {
  const specifiers = [...read(file).matchAll(/(?:\bfrom\s+|\bimport\s+|\bimport\()\s*['"](\.{1,2}\/[^'"]+)['"]/g)].map((match) => match[1]);
  return specifiers.map((specifier) => normalize(join(dirname(file), specifier)));
}

/** worker/<layer>/…, or the file itself for the worker's entry modules. */
const area = (file: string) => file.split('/')[0];
const workerLayer = (file: string) => file.split('/').length > 2 ? file.split('/')[1] : 'entry';

test('worker, src and shared only depend on each other in one direction', () => {
  const allowed: Record<string, string[]> = { shared: ['shared'], worker: ['worker', 'shared'], src: ['src', 'shared'] };
  for (const file of production) {
    for (const target of importsOf(file)) {
      assert.ok(allowed[area(file)].includes(area(target)), `${file} must not import ${target}`);
    }
  }
});

test('worker layers depend only on the layers below them', () => {
  // A layer may import itself, the layers listed here, and shared/. The entry modules
  // (index.ts, app.ts, schedule.ts) assemble everything and are imported by nothing.
  const below: Record<string, string[]> = {
    platform: [],
    articles: ['platform'],
    ingest: ['platform', 'articles'],
    analytics: ['platform', 'articles', 'ingest'],
    notifications: ['platform', 'articles', 'ingest'],
    accounts: ['platform', 'articles', 'analytics'],
    entry: ['platform', 'articles', 'ingest', 'analytics', 'notifications', 'accounts']
  };
  for (const file of production.filter((name) => area(name) === 'worker')) {
    const layer = workerLayer(file);
    assert.ok(below[layer], `${file}: unknown layer "${layer}"; add it to the table and to docs/governance/architecture-map.md`);
    for (const target of importsOf(file).filter((name) => area(name) === 'worker')) {
      const targetLayer = workerLayer(target);
      assert.ok(targetLayer === layer || below[layer].includes(targetLayer), `${file} (${layer}) must not import ${target} (${targetLayer})`);
    }
  }
});

test('no import cycles', () => {
  const known = new Set(production.map((file) => file.replace(SOURCE, '')));
  const graph = new Map(production.map((file) => [
    file.replace(SOURCE, ''),
    importsOf(file).map((target) => target.replace(SOURCE, '')).filter((target) => known.has(target))
  ]));
  const done = new Set<string>();
  const visit = (node: string, path: string[]) => {
    if (path.includes(node)) assert.fail(`import cycle: ${[...path.slice(path.indexOf(node)), node].join(' → ')}`);
    if (done.has(node)) return;
    for (const next of graph.get(node) ?? []) visit(next, [...path, node]);
    done.add(node);
  };
  for (const node of graph.keys()) visit(node, []);
});

test('each table is written by the module that owns it', () => {
  const owners: Record<string, string[]> = {
    articles: ['worker/ingest/publish.ts'],
    articles_fts: ['worker/ingest/publish.ts'],
    ingest_candidates: ['worker/ingest/candidates.ts'],
    sources: ['worker/ingest/sources.ts'],
    fetch_runs: ['worker/ingest/pipeline.ts'],
    source_quality_daily: ['worker/ingest/pipeline.ts'],
    users: ['worker/accounts/authRoutes.ts'],
    passkey_credentials: ['worker/accounts/authRoutes.ts'],
    auth_challenges: ['worker/accounts/authRoutes.ts', 'worker/accounts/sessions.ts'],
    user_sessions: ['worker/accounts/authRoutes.ts', 'worker/accounts/sessions.ts'],
    user_bookmarks: ['worker/accounts/bookmarks.ts'],
    analytics_events: ['worker/analytics/events.ts'],
    request_rate_limits: ['worker/platform/securityControls.ts'],
    // PostgreSQL, through Hyperdrive.
    'fde.source_archives': ['worker/ingest/archive.ts']
  };
  const write = /\b(?:INSERT(?:\s+OR\s+\w+)?\s+INTO|UPDATE|DELETE\s+FROM)\s+([a-z_.]+)\b/g;
  for (const file of production.filter((name) => area(name) === 'worker')) {
    for (const [, table] of read(file).matchAll(write)) {
      assert.ok(owners[table], `${file} writes "${table}", which has no owner in this test`);
      assert.ok(owners[table].includes(file), `${file} must not write ${table}; its owner is ${owners[table].join(' or ')}`);
    }
  }
});

test('what the paper shows is defined once', () => {
  for (const file of production.filter((name) => area(name) === 'worker' && name !== 'worker/articles/visibility.ts')) {
    assert.doesNotMatch(read(file), /fde_score\s*>=|status\s*=\s*'published'/, `${file} must use visibleArticles() from articles/visibility.ts`);
  }
});

test('the HTTP entry stays an assembly of feature routers', () => {
  const routeFiles = production.filter((file) => /\.(get|post|put|delete|patch)\('\/api\//.test(read(file)));
  for (const file of routeFiles) {
    assert.match(file, /^worker\/(app\.ts|[a-z]+\/(routes|authRoutes|bookmarks)\.ts)$/, `${file} registers an /api/ route outside a routes module`);
  }
});

test('what is special about one source is stated in the registry', () => {
  // No behaviour keyed on a source's id, and no default decided away from defineSource.
  const outsideRegistry = production.filter((file) => file.startsWith('worker/') && file !== 'worker/ingest/sourceRegistry.ts');
  for (const file of outsideRegistry) {
    const text = read(file);
    assert.doesNotMatch(text, /\bsource\.id\s*[!=]==\s*['"]/, `${file} branches on a source id; add a setting to SourceDefinition instead`);
    assert.doesNotMatch(text, /\b(?:semanticPolicy|dailyItemCap|stream|enabled)\s*(?:\?\?|[!=]==\s*false)/, `${file} decides a source default; defineSource already did`);
  }
});

test('the reader app talks to the Worker only through src/lib/api.ts', () => {
  for (const file of production.filter((name) => name.startsWith('src/') && name !== 'src/lib/api.ts')) {
    const text = read(file).replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    assert.doesNotMatch(text, /['"`]\/api\//, `${file} writes an API path; add a function to src/lib/api.ts instead`);
    assert.doesNotMatch(text, /\bfetch\(/, `${file} calls fetch; add a function to src/lib/api.ts instead`);
  }
});

test('the site is named in shared/site.ts and nowhere else', () => {
  for (const file of production.filter((name) => name !== 'shared/site.ts')) {
    const text = read(file).replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    assert.doesNotMatch(text, /ＦＤＥレーダー|FDE Radar/, `${file} spells out the site's name; use SITE_NAME or SITE_NAME_LATIN`);
  }
});

test('the Worker logs structured events, never bare strings', () => {
  for (const file of production.filter((name) => name.startsWith('worker/'))) {
    for (const call of read(file).matchAll(/console\.(?:log|info|warn|error)\(\s*(\S)/g)) {
      assert.equal(call[1], '{', `${file} logs something other than an { event, … } object`);
    }
  }
});
