/// <reference types="@cloudflare/workers-types" />

/**
 * The ingest_candidates table: one row per (source, URL, content) ever seen, with the gate's and
 * the review's verdict. Only this module and migrations write it.
 */
import { chunks } from '../platform/d1';
import type { DiscoveredItem } from './parsers';
import { SEMANTIC_MODEL, type GateDecision, type SemanticDecision } from './review';
import type { SourceRecord } from './sourceRegistry';

export type PreparedItem = { item: DiscoveredItem; canonicalUrl: string; contentHash: string; candidateId: string };
type KnownCandidate = { id: string; status: string; semantic_decision: string; published_article_id: string | null };

export type CandidateStatus = 'pending' | 'published' | 'rejected';

export function candidateStatement(
  db: D1Database,
  source: SourceRecord,
  candidate: PreparedItem,
  gate: GateDecision,
  semantic: SemanticDecision | undefined,
  status: CandidateStatus,
  articleId?: string
): D1PreparedStatement {
  return db.prepare(
    `INSERT INTO ingest_candidates
      (id, source_id, canonical_url, content_hash, payload, hard_gate_decision, hard_gate_score,
       hard_gate_reasons, semantic_decision, semantic_confidence, semantic_model, rejection_reason,
       status, first_seen_at, last_seen_at, analyzed_at, published_article_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, ?, ?)
     ON CONFLICT(source_id, canonical_url, content_hash) DO UPDATE SET
       payload = excluded.payload, hard_gate_decision = excluded.hard_gate_decision,
       hard_gate_score = excluded.hard_gate_score, hard_gate_reasons = excluded.hard_gate_reasons,
       semantic_decision = excluded.semantic_decision, semantic_confidence = excluded.semantic_confidence,
       semantic_model = excluded.semantic_model, rejection_reason = excluded.rejection_reason,
       status = excluded.status, last_seen_at = CURRENT_TIMESTAMP,
       analyzed_at = excluded.analyzed_at, published_article_id = excluded.published_article_id`
  ).bind(
    candidate.candidateId, source.id, candidate.canonicalUrl, candidate.contentHash, JSON.stringify(candidate.item),
    gate.decision, gate.score, JSON.stringify(gate.reasons),
    semantic?.decision ?? (status === 'rejected' ? 'skipped' : 'pending'), semantic?.confidence ?? 0,
    semantic ? SEMANTIC_MODEL : '', semantic?.rejectionReason ?? '', status,
    semantic ? new Date().toISOString() : null, articleId ?? null
  );
}

export async function recordCandidate(
  db: D1Database,
  source: SourceRecord,
  candidate: PreparedItem,
  gate: GateDecision,
  semantic: SemanticDecision | undefined,
  status: CandidateStatus,
  articleId?: string
): Promise<void> {
  await candidateStatement(db, source, candidate, gate, semantic, status, articleId).run();
}

export async function readKnownCandidates(db: D1Database, ids: string[]): Promise<Map<string, KnownCandidate>> {
  const known = new Map<string, KnownCandidate>();
  for (const part of chunks(ids)) {
    const rows = await db.prepare(
      `SELECT id, status, semantic_decision, published_article_id FROM ingest_candidates
       WHERE id IN (${part.map(() => '?').join(', ')})`
    ).bind(...part).all<KnownCandidate>();
    for (const row of rows.results) known.set(row.id, row);
  }
  return known;
}

/** Candidates parked for review (no budget left, a Workers AI error, or reset by a requeue migration), most recently seen first. */
export async function readParkedCandidates(db: D1Database, sourceId: string, limit: number): Promise<PreparedItem[]> {
  const parked = await db.prepare(
    `SELECT id, canonical_url, content_hash, payload FROM ingest_candidates
     WHERE source_id = ? AND status = 'pending' AND semantic_decision = 'pending'
     ORDER BY last_seen_at DESC LIMIT ?`
  ).bind(sourceId, limit).all<{ id: string; canonical_url: string; content_hash: string; payload: string }>();
  return parked.results.flatMap((row) => {
    try {
      return [{ item: JSON.parse(row.payload) as DiscoveredItem, canonicalUrl: row.canonical_url, contentHash: row.content_hash, candidateId: row.id }];
    } catch { return []; }
  });
}

export async function touchCandidates(db: D1Database, ids: string[]): Promise<void> {
  for (const part of chunks(ids)) {
    await db.prepare(
      `UPDATE ingest_candidates SET last_seen_at = CURRENT_TIMESTAMP WHERE id IN (${part.map(() => '?').join(', ')})`
    ).bind(...part).run();
  }
}
