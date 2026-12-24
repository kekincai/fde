/// <reference types="@cloudflare/workers-types" />

/** D1 binds at most 100 parameters per statement. */
const D1_CHUNK = 90;

export function chunks<T>(values: T[], size = D1_CHUNK): T[][] {
  const result: T[][] = [];
  for (let index = 0; index < values.length; index += size) result.push(values.slice(index, index + size));
  return result;
}

export async function runInBatches(db: D1Database, statements: D1PreparedStatement[], size = 50): Promise<void> {
  for (const part of chunks(statements, size)) await db.batch(part);
}
