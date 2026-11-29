import pool from '../db';
import type { IncomingMessageJob } from '../workers/handlers';

/**
 * The inbox is the source of truth for WhatsApp messages.
 *
 *   queued      stored, waiting for a worker (or re-queued by the sweeper)
 *   processing  a worker has picked it up
 *   done        handled; never processed again, even if the job is re-added
 *   failed      gave up after the last attempt; the user was told
 *
 * Redis (BullMQ) only schedules work. Losing a Redis job no longer loses the
 * message: the sweeper finds 'queued' rows and re-adds them.
 */

export type InboxStatus = 'queued' | 'processing' | 'done' | 'failed';

/** Stores the message if it is new. Returns true when this call created the row. */
export async function store(job: IncomingMessageJob): Promise<boolean> {
  const res = await pool.query(
    `INSERT INTO inbound_messages
       (message_sid, organization_id, from_phone, kind, body, media_url, media_type)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (message_sid) DO NOTHING
     RETURNING message_sid`,
    [job.messageSid, job.organizationId, job.phone, job.kind, job.text ?? null, job.mediaUrl ?? null, job.mediaType ?? null]
  );
  return (res.rowCount ?? 0) > 0;
}

export async function statusOf(messageSid: string): Promise<InboxStatus | null> {
  const res = await pool.query('SELECT status FROM inbound_messages WHERE message_sid = $1', [messageSid]);
  return (res.rows[0]?.status as InboxStatus) ?? null;
}

/**
 * Marks the message as being processed. Returns false if it is already done or
 * failed, so a re-added job never runs the same message twice.
 */
export async function claim(messageSid: string): Promise<boolean> {
  const res = await pool.query(
    `UPDATE inbound_messages
        SET status = 'processing', attempts = attempts + 1, updated_at = CURRENT_TIMESTAMP
      WHERE message_sid = $1 AND status IN ('queued', 'processing')
      RETURNING message_sid`,
    [messageSid]
  );
  return (res.rowCount ?? 0) > 0;
}

export async function markDone(messageSid: string): Promise<void> {
  await pool.query(
    `UPDATE inbound_messages SET status = 'done', updated_at = CURRENT_TIMESTAMP WHERE message_sid = $1`,
    [messageSid]
  );
}

export async function markFailed(messageSid: string, error: string): Promise<void> {
  await pool.query(
    `UPDATE inbound_messages SET status = 'failed', last_error = $2, updated_at = CURRENT_TIMESTAMP WHERE message_sid = $1`,
    [messageSid, error.slice(0, 500)]
  );
}

/** Keeps the last error for a message that will be retried. */
export async function recordError(messageSid: string, error: string): Promise<void> {
  await pool.query(
    `UPDATE inbound_messages SET last_error = $2, updated_at = CURRENT_TIMESTAMP WHERE message_sid = $1`,
    [messageSid, error.slice(0, 500)]
  );
}

/** Rows that were stored but never reached a worker (lost job, Redis restart, crash). */
export async function staleQueued(olderThanSeconds: number, limit = 100): Promise<IncomingMessageJob[]> {
  const res = await pool.query(
    `SELECT message_sid, organization_id, from_phone, kind, body, media_url, media_type
       FROM inbound_messages
      WHERE status = 'queued' AND updated_at < CURRENT_TIMESTAMP - make_interval(secs => $1)
      ORDER BY received_at
      LIMIT $2`,
    [olderThanSeconds, limit]
  );
  return res.rows.map(toJob);
}

/** A worker that died mid-message leaves 'processing' behind; hand it back and return it for re-queueing. */
export async function releaseStuck(olderThanSeconds: number): Promise<IncomingMessageJob[]> {
  const res = await pool.query(
    `UPDATE inbound_messages
        SET status = 'queued', updated_at = CURRENT_TIMESTAMP
      WHERE status = 'processing' AND updated_at < CURRENT_TIMESTAMP - make_interval(secs => $1)
      RETURNING message_sid, organization_id, from_phone, kind, body, media_url, media_type`,
    [olderThanSeconds]
  );
  return res.rows.map(toJob);
}

function toJob(row: any): IncomingMessageJob {
  const kind = row.kind as IncomingMessageJob['kind'];
  return {
    messageSid: row.message_sid,
    organizationId: row.organization_id,
    phone: row.from_phone,
    kind,
    text: kind === 'text' ? row.body ?? undefined : undefined,
    mediaUrl: row.media_url ?? undefined,
    mediaType: row.media_type ?? undefined,
  };
}
