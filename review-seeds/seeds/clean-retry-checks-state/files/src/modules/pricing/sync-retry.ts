import type { Logger } from '../../platform/logger'

const MAX_ATTEMPTS = 3
const RETRY_DELAY_MS = 30_000

export interface SyncJob {
  id: string
  listingName: string
  // 1 for the first run; the number of the attempt that just failed when a retry is asked for.
  attempt: number
}

export interface JobQueue {
  // Ignores an add whose id it already holds. Delivers an entry again, a bounded number of times, until its handler
  // returns without throwing.
  add(name: string, data: SyncJob, options: { jobId: string; delayMs: number }): Promise<void>
}

export interface JobStore {
  // Moves the job only if it is in one of `from` now; false otherwise (a cancel got there first).
  moveFrom(id: string, from: ('running' | 'queued')[], to: 'queued' | 'failed'): Promise<boolean>
}

export interface RetryDeps {
  queue: JobQueue
  store: JobStore
  logger: Logger
}

// Call from the handler of the sync job that threw. Queues the next attempt, or marks the job failed after
// MAX_ATTEMPTS, or when the queue refuses the add; does nothing for a cancelled or failed job. Throws when the store does,
// so the job is delivered again. A cancel can land between the two writes, so a handler claims its job (queued to running) before running it.
export async function retrySyncJob(deps: RetryDeps, job: SyncJob, reason: string): Promise<void> {
  const last = job.attempt >= MAX_ATTEMPTS
  // 'queued' is accepted so that a redelivery repairs a crash after this write.
  if (!(await deps.store.moveFrom(job.id, ['running', 'queued'], last ? 'failed' : 'queued'))) {
    deps.logger.info('sync job not retried: it was cancelled or already failed', { jobId: job.id, attempt: job.attempt, reason })
    return
  }
  if (last) {
    deps.logger.warn('sync job gave up after retries', { jobId: job.id, attempts: job.attempt, reason })
    return
  }
  // A new id per attempt: this runs inside the handler of the job it retries, whose id the queue still holds.
  try {
    await deps.queue.add('sync', { ...job, attempt: job.attempt + 1 }, { jobId: `${job.id}:${job.attempt + 1}`, delayMs: RETRY_DELAY_MS })
  } catch (error) {
    // The store says queued but the queue holds no entry: mark it failed so it is not left waiting. Only from 'queued', so a cancel stands.
    deps.logger.warn('sync job could not be added to the queue', { jobId: job.id, attempt: job.attempt + 1, reason: String(error) })
    await deps.store.moveFrom(job.id, ['queued'], 'failed')
    return
  }
  deps.logger.info('sync job queued for retry', { jobId: job.id, attempt: job.attempt + 1, reason })
}
