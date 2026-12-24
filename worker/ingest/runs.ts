/** Select list summarizing fetch_runs rows: how many ran, how many succeeded, how many failed. */
export const FETCH_RUN_TOTALS = `COUNT(*) AS runs,
        SUM(CASE WHEN status IN ('success', 'not_modified') THEN 1 ELSE 0 END) AS successful_runs,
        SUM(CASE WHEN status = 'error' THEN 1 ELSE 0 END) AS failed_runs`;

/** Percentage with one decimal; a window without runs counts as healthy. */
export function fetchSuccessRate(runs: number, successfulRuns: number): number {
  return runs ? Math.round(successfulRuns / runs * 1000) / 10 : 100;
}
