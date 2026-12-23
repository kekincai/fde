import assert from 'node:assert/strict';
import test from 'node:test';

import { readSnapshot } from './snapshot.ts';

function memoryStore() {
  const values = new Map<string, string>();
  return {
    values,
    get: async (key: string) => JSON.parse(values.get(key) ?? 'null') as unknown,
    put: async (key: string, value: string) => { values.set(key, value); }
  };
}

const failing = async (): Promise<number> => { throw new Error('D1 daily row read limit'); };

test('computes once and reuses the snapshot until it is too old', async () => {
  const store = memoryStore();
  let runs = 0;
  const compute = async () => ++runs;
  assert.equal(await readSnapshot(store, 'k', 1000, compute, 0), 1);
  assert.equal(await readSnapshot(store, 'k', 1000, compute, 999), 1);
  assert.equal(await readSnapshot(store, 'k', 1000, compute, 1000), 2);
});

test('serves the old snapshot when recomputing fails', async () => {
  const store = memoryStore();
  await readSnapshot(store, 'k', 1000, async () => 7, 0);
  assert.equal(await readSnapshot(store, 'k', 1000, failing, 5000), 7);
});

test('reports the failure when there is no snapshot to fall back on', async () => {
  await assert.rejects(readSnapshot(memoryStore(), 'k', 1000, failing, 0), /row read limit/);
});

test('still answers when KV itself is unavailable', async () => {
  const down = {
    get: async (): Promise<unknown> => { throw new Error('KV down'); },
    put: async (): Promise<void> => { throw new Error('KV write limit'); }
  };
  assert.equal(await readSnapshot(down, 'k', 1000, async () => 3, 0), 3);
});
