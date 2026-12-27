import { retrySyncJob } from './sync-retry'

const setup = (moved = true) => {
  const queue = { add: vi.fn().mockResolvedValue(undefined) }
  const store = { moveFrom: vi.fn().mockResolvedValue(moved) }
  const logger = { info: vi.fn(), warn: vi.fn() }
  return { deps: { queue, store, logger }, queue, store, logger }
}
const job = { id: 'job-7', listingName: 'iphone 12', attempt: 1 }
const next = ['sync', { ...job, attempt: 2 }, { jobId: 'job-7:2', delayMs: 30_000 }]

describe('retrySyncJob', () => {
  it('retrySyncJob queues the next attempt under its own id after the retry delay', async () => {
    const { deps, queue, store } = setup()
    await retrySyncJob(deps, job, 'timeout')
    expect(store.moveFrom).toHaveBeenCalledWith('job-7', ['running', 'queued'], 'queued')
    expect(queue.add.mock.calls).toEqual([next])
  })
  it('retrySyncJob leaves a cancelled job alone, enqueues nothing and logs why', async () => {
    const { deps, queue, logger } = setup(false)
    await retrySyncJob(deps, job, 'aborted')
    expect(queue.add).not.toHaveBeenCalled()
    expect(logger.info).toHaveBeenCalledWith('sync job not retried: it was cancelled or already failed', { jobId: 'job-7', attempt: 1, reason: 'aborted' })
  })
  it('retrySyncJob marks the job failed and logs why when the queue refuses the retry', async () => {
    const { deps, queue, store, logger } = setup()
    queue.add.mockRejectedValueOnce(new Error('redis down'))
    await retrySyncJob(deps, job, 'timeout')
    expect(store.moveFrom).toHaveBeenLastCalledWith('job-7', ['queued'], 'failed')
    expect(logger.warn).toHaveBeenCalledWith('sync job could not be added to the queue', { jobId: 'job-7', attempt: 2, reason: 'Error: redis down' })
    expect(logger.info).not.toHaveBeenCalled()
  })
  it('retrySyncJob marks the job failed and logs once the attempts run out', async () => {
    const { deps, queue, store, logger } = setup()
    await retrySyncJob(deps, { ...job, attempt: 3 }, 'timeout')
    expect(store.moveFrom).toHaveBeenCalledWith('job-7', ['running', 'queued'], 'failed')
    expect(queue.add).not.toHaveBeenCalled()
    expect(logger.warn).toHaveBeenCalledWith('sync job gave up after retries', { jobId: 'job-7', attempts: 3, reason: 'timeout' })
  })
})
