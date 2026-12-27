import { parseListings } from './feed'

const good = JSON.stringify({ name: 'iphone 12', price: 500, referencePrice: 900, day: '2026-10-17' })

describe('parseListings', () => {
  it('parseListings skips a bad line, logs its line number and reason and keeps the rest', () => {
    const logger = { info: vi.fn(), warn: vi.fn() }
    expect(parseListings([good, good.replace('500', '"cheap"'), good], logger)).toHaveLength(2)
    expect(logger.warn.mock.calls).toEqual([['skipped feed line', { line: 2, reason: 'Error: not a listing' }]])
  })
})
