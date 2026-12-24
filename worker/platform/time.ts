/** The JST calendar day, the one unit of "day" used by quotas, quality stats, the digest and the paper. */
export function jstDay(date = new Date()): string {
  return new Date(date.getTime() + 9 * 3_600_000).toISOString().slice(0, 10);
}
