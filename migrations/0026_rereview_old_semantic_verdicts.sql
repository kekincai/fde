-- Re-review candidates that the previous semantic-review prompt never finished, or rejected
-- with a reason that only copied the prompt.
--
-- ORDER MATTERS: deploy the Worker with the two-call review (semanticVerdict, parked-candidate
-- pass in ingestSource) BEFORE applying this migration. The previous Worker would review any of
-- these rows that reappear in a feed with the old prompt and park them again as 'review', and it
-- has no pass that picks up rows no longer in the feed (752 of the 997 below).
--
-- After this runs, each source re-reviews its parked rows from the stored payload with the daily
-- review budget it has left (dailyItemCap), newest first. Expect about one to two weeks to drain.
-- Nothing is published or deleted here.
--
-- Measured 2026-12-16 on 180 hand-labelled production candidates:
--   old prompt: 11% of relevant items published, 89% of all items parked as 'review'
--   new review: 92-94% of relevant items published, 74-80% of irrelevant items rejected, none parked

-- 1. Parked as 'review' by the old prompt (997 rows on 2026-12-16). The current review never
--    answers 'review', so every such row comes from the old prompt.
UPDATE ingest_candidates
SET semantic_decision = 'pending', semantic_confidence = 0, semantic_model = '',
    rejection_reason = '', analyzed_at = NULL
WHERE status = 'pending' AND semantic_decision = 'review';

-- 2. Rejected by the old prompt (294 rows on 2026-12-16). In a labelled sample of 38, 25 were
--    relevant (for example Google Workspace MCP GA, Fastly AI Firewall, Claude Enterprise usage
--    report migration). Rows rejected by the current review carry one of its fixed reasons and
--    are left alone, so this statement is safe to apply after the new Worker has run.
UPDATE ingest_candidates
SET status = 'pending', semantic_decision = 'pending', semantic_confidence = 0, semantic_model = '',
    rejection_reason = '', analyzed_at = NULL
WHERE status = 'rejected' AND semantic_decision = 'reject'
  AND rejection_reason NOT IN (
    '個人・一般消費者向け、またはエンタメの話題',
    '調査会社の評価、市場、買収・提携の話題が中心で導入の中身がない',
    'モデル性能や研究結果だけで企業での使い方に触れていない',
    'FDE が顧客の現場で使える具体的な事実がない'
  )
  AND rejection_reason NOT LIKE '判定の確信度が低い%';
