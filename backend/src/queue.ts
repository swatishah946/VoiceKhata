import { Queue, Worker, Job } from 'bullmq';
import IORedis from 'ioredis';
import { config } from './config';
import { maskPhone } from './lib/phone';
import { handleIncomingMessage, IncomingMessageJob, defaultDeps, Deps } from './workers/handlers';
import { MSG } from './workers/messages';
import * as inbox from './services/inbox';

/**
 * Durable message pipeline.
 *
 *  1. enqueue() stores the message in Postgres (services/inbox.ts) BEFORE queueing it.
 *     If the database write fails, the webhook returns 500 and Twilio retries.
 *  2. The worker claims the row first. A message that is already done or failed
 *     is never processed again, even if its job is re-added.
 *  3. sweep() re-queues rows that were stored but never reached a worker, and
 *     hands back messages a crashed worker left in 'processing'.
 *
 * Other properties:
 *  - BullMQ limiter (12 jobs/min, Gemini free tier); concurrency 1 keeps arrival order;
 *  - when the last attempt fails, the user gets a WhatsApp message and the row is 'failed';
 *  - everything is injectable so tests can run against a real Redis and Postgres.
 */

export const QUEUE_NAME = 'process_whatsapp_message';
export const JOB_ATTEMPTS = 5;
export const SWEEP_INTERVAL_MS = 60_000;
const QUEUED_GRACE_SECONDS = 60; // stored but not yet picked up for this long → re-add
const STUCK_AFTER_SECONDS = 15 * 60; // 'processing' this long → the worker died; hand it back

export function createRedisConnection(url = config.REDIS_URL): IORedis {
  return url
    ? new IORedis(url, { maxRetriesPerRequest: null })
    : new IORedis({ host: config.REDIS_HOST, port: config.REDIS_PORT, maxRetriesPerRequest: null });
}

export interface MessageQueueOptions {
  connection?: IORedis;
  name?: string;
  deps?: Deps;
  attempts?: number;
  backoffDelayMs?: number;
  limiter?: { max: number; duration: number };
  log?: (msg: string) => void;
}

export function createMessageQueue(opts: MessageQueueOptions = {}) {
  const connection = opts.connection ?? createRedisConnection();
  const name = opts.name ?? QUEUE_NAME;
  const deps = opts.deps ?? defaultDeps;
  const log = opts.log ?? console.log;

  const queue = new Queue(name, {
    connection: connection as any,
    defaultJobOptions: {
      attempts: opts.attempts ?? JOB_ATTEMPTS,
      backoff: { type: 'exponential', delay: opts.backoffDelayMs ?? 5000 },
      removeOnComplete: { age: 24 * 3600, count: 1000 },
      removeOnFail: { age: 7 * 24 * 3600 },
    },
  });

  /** Adds the job to Redis. The jobId makes BullMQ ignore a second add while the first is still queued. */
  async function addJob(job: IncomingMessageJob): Promise<void> {
    await queue.add('incoming_message', job, { jobId: job.messageSid.replace(/:/g, '_') });
  }

  /**
   * Stores the message durably, then schedules it. Throws only if the database
   * write fails (the webhook then answers 500 and Twilio retries). A Redis failure
   * after the message is stored is logged, and the sweeper queues it later.
   */
  async function enqueue(job: IncomingMessageJob): Promise<void> {
    const isNew = await inbox.store(job);
    if (!isNew && (await inbox.statusOf(job.messageSid)) !== 'queued') return; // done, failed or in progress
    try {
      await addJob(job);
    } catch (err) {
      log(`⚠️ could not queue ${job.messageSid} now (${(err as Error).message}); the sweeper will retry`);
    }
  }

  /** Re-queues messages that were stored but never reached a worker. */
  async function sweep(): Promise<{ released: number; requeued: number }> {
    const stuck = await inbox.releaseStuck(STUCK_AFTER_SECONDS);
    const pending = await inbox.staleQueued(QUEUED_GRACE_SECONDS);
    let requeued = 0;
    for (const job of [...stuck, ...pending]) {
      try {
        await addJob(job);
        requeued++;
      } catch (err) {
        log(`⚠️ sweep could not queue ${job.messageSid}: ${(err as Error).message}`);
      }
    }
    if (stuck.length || requeued) log(`🧹 sweep: released ${stuck.length}, re-queued ${requeued}`);
    return { released: stuck.length, requeued };
  }

  function startWorker() {
    const worker = new Worker(
      name,
      async (job: Job<IncomingMessageJob>) => {
        const { messageSid } = job.data;
        if (!(await inbox.claim(messageSid))) return 'already_handled';
        const outcome = await handleIncomingMessage(job.data, deps);
        await inbox.markDone(messageSid);
        return outcome;
      },
      {
        connection: connection as any,
        concurrency: 1,
        limiter: opts.limiter ?? { max: 12, duration: 60_000 },
      }
    );

    worker.on('completed', (job, outcome) => {
      log(`🏁 job ${job.id} → ${outcome} (${maskPhone(job.data.phone)})`);
    });

    worker.on('failed', async (job, err) => {
      if (!job) return;
      const final = job.attemptsMade >= (job.opts.attempts ?? 1) || err.name === 'UnrecoverableError';
      log(`🚨 job ${job.id} attempt ${job.attemptsMade} failed: ${err.message}${final ? ' (giving up)' : ''}`);
      const { messageSid } = job.data;
      if (final) {
        await inbox.markFailed(messageSid, err.message).catch((e) => log(`could not mark failed: ${e.message}`));
        await deps.messenger.sendText(job.data.phone, MSG.failed).catch((e) => {
          log(`could not send failure notice: ${e.message}`);
        });
      } else {
        await inbox.recordError(messageSid, err.message).catch(() => undefined);
      }
    });

    return worker;
  }

  async function close() {
    await queue.close();
    if (!opts.connection) await connection.quit();
  }

  return { queue, enqueue, sweep, startWorker, close };
}
