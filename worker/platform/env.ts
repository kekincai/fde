/// <reference types="@cloudflare/workers-types" />

/** One queue message: collect these sources once. */
export type IngestMessage = {
  sourceIds?: string[];
  reason?: 'scheduled' | 'manual' | 'backfill';
  since?: string;
  page?: number;
};

/** The Worker's bindings and secrets, as declared in wrangler.toml. */
export type Env = {
  ASSETS: Fetcher;
  DB: D1Database;
  HYPERDRIVE?: Hyperdrive;
  ARCHIVE?: R2Bucket;
  CACHE: KVNamespace;
  INGEST_QUEUE: Queue<IngestMessage>;
  AI: Ai;
  INGEST_TOKEN?: string;
  EMAIL_TEST_TOKEN?: string;
  RESEND_API_KEY?: string;
  RESEND_TO?: string;
  RESEND_FROM?: string;
  CF_VERSION_METADATA?: WorkerVersionMetadata;
};
