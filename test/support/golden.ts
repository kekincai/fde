/**
 * Golden files: the recorded behaviour of the Worker. A contract test compares what the Worker
 * answers now with the recorded answer; `UPDATE_GOLDEN=1 npm test` records a deliberate change.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const DIR = resolve(import.meta.dirname, '../contract/golden');
const UPDATE = process.env.UPDATE_GOLDEN === '1';

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const TIMESTAMP = /\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?/g;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Replaces what differs between runs (random ids, clock times) with placeholders. Each distinct
 * id keeps one alias for the life of the normalizer, so references between rows stay visible.
 */
export function createNormalizer(): (value: unknown) => unknown {
  const aliases = new Map<string, string>();
  const alias = (id: string) => {
    if (!aliases.has(id)) aliases.set(id, `<id-${aliases.size + 1}>`);
    return aliases.get(id)!;
  };
  const text = (value: string) => DAY.test(value) ? '<day>' : value.replace(UUID, alias).replace(TIMESTAMP, '<time>');
  const walk = (value: unknown): unknown => {
    if (typeof value === 'string') return text(value);
    if (Array.isArray(value)) return value.map(walk);
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, entry]) => [key, walk(entry)]));
    }
    return value;
  };
  return walk;
}

export function assertGolden(name: string, actual: unknown): void {
  const file = join(DIR, `${name}.json`);
  const recorded = `${JSON.stringify(actual, null, 2)}\n`;
  if (UPDATE) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, recorded);
    return;
  }
  assert.ok(existsSync(file), `no golden file for "${name}"; record it with UPDATE_GOLDEN=1 npm test`);
  assert.deepEqual(JSON.parse(recorded), JSON.parse(readFileSync(file, 'utf8')), `"${name}" no longer matches test/contract/golden/${name}.json`);
}
