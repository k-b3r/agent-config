import { ReferenceApiError, fetchReferencePrice } from './reference-price'

const setup = (fetchPrice: (name: string) => Promise<number | null>) => {
  const logger = { info: vi.fn(), warn: vi.fn() }
  const delay = vi.fn(async () => {})
  return { deps: { fetchPrice, delay, logger }, logger, delay }
}

describe('fetchReferencePrice', () => {
  it('fetchReferencePrice returns the price after a transient failure', async () => {
    const { deps } = setup(vi.fn().mockRejectedValueOnce(new Error('timeout')).mockResolvedValue(900))
    expect(await fetchReferencePrice(deps, 'iphone 12')).toBe(900)
  })
  it('fetchReferencePrice skips the name and logs the attempts once retries run out', async () => {
    const fetchPrice = vi.fn().mockRejectedValue(new Error('timeout'))
    const { deps, logger, delay } = setup(fetchPrice)
    expect(await fetchReferencePrice(deps, 'iphone 12')).toBeNull()
    expect(fetchPrice).toHaveBeenCalledTimes(4)
    expect(logger.warn).toHaveBeenCalledWith('reference price lookup skipped after retries', { name: 'iphone 12', attempts: 4, reason: 'Error: timeout' })
    expect(delay.mock.calls).toEqual([[1000], [1000], [1000]])
  })
  it('fetchReferencePrice returns null for a name the api does not know without retrying', async () => {
    const fetchPrice = vi.fn().mockResolvedValue(null)
    expect(await fetchReferencePrice(setup(fetchPrice).deps, 'mystery')).toBeNull()
    expect(fetchPrice).toHaveBeenCalledTimes(1)
  })
  it.each([401, 403])('fetchReferencePrice throws at once on an auth failure (%i) without retrying', async (status) => {
    const fetchPrice = vi.fn().mockRejectedValue(new ReferenceApiError(status))
    await expect(fetchReferencePrice(setup(fetchPrice).deps, 'iphone 12')).rejects.toThrow(`answered ${status}`)
    expect(fetchPrice).toHaveBeenCalledTimes(1)
  })
  it('fetchReferencePrice throws at once when the quota is exhausted', async () => {
    const fetchPrice = vi.fn().mockRejectedValue(new ReferenceApiError(429, true))
    await expect(fetchReferencePrice(setup(fetchPrice).deps, 'iphone 12')).rejects.toThrow('answered 429')
    expect(fetchPrice).toHaveBeenCalledTimes(1)
  })
})
