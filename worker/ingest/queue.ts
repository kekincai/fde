/// <reference types="@cloudflare/workers-types" />

/** The queue consumer: runs each message's sources and decides between ack and retry. */
import type { Env, IngestMessage } from '../platform/env';
import { errorMessage } from '../platform/errors';
import { ingestFailureKind, QUEUE_MAX_RETRIES, willRetryInQueue } from './fetchPolicy';
import type { FetchFailure } from './fetchSource';
import { ingestSource } from './pipeline';
import { readSources } from './sources';

export async function consumeIngestBatch(batch: MessageBatch<IngestMessage>, env: Env): Promise<void> {
  for (const message of batch.messages) {
    const mode = message.body.reason ?? 'scheduled';
    // The dispatcher already applies polling and backoff eligibility. Once a
    // source has been queued, force the explicit source lookup so a Queue
    // retry is not silently filtered by the backoff written by its first
    // failed attempt.
    const sources = await readSources(env.DB, message.body.sourceIds, true);
    const retryableFailures: string[] = [];
    const permanentFailures: string[] = [];
    const deferredFailures: string[] = [];
    for (const source of sources) {
      // consecutive_failures only moves once per run, so this is the number of failed runs.
      const runs = (source.consecutiveFailures ?? 0) + 1;
      try {
        await ingestSource(env, source, {
          mode, since: message.body.since, page: message.body.page,
          willRetry: (failure) => willRetryInQueue(ingestFailureKind(source, failure, runs), message.attempts, QUEUE_MAX_RETRIES)
        });
      }
      catch (error) {
        const detail = `${source.id}: ${errorMessage(error)}`;
        const kind = ingestFailureKind(source, error as FetchFailure, runs);
        if (kind === 'permanent') permanentFailures.push(detail);
        else if (kind === 'deferred') deferredFailures.push(detail);
        else retryableFailures.push(detail);
      }
    }
    if (permanentFailures.length) console.error({
      event: 'ingest_source_manual_review', failures: permanentFailures,
      occurredAt: new Date().toISOString()
    });
    if (deferredFailures.length) console.warn({
      event: 'ingest_source_deferred', failures: deferredFailures,
      occurredAt: new Date().toISOString()
    });
    if (retryableFailures.length) {
      console.error({
        event: 'ingest_batch_retry', failures: retryableFailures,
        occurredAt: new Date().toISOString()
      });
      message.retry({ delaySeconds: 60 });
    } else {
      message.ack();
    }
  }
}
