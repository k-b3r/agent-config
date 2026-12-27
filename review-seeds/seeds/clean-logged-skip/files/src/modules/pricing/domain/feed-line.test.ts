import { parseFeedLine } from './feed-line'

const line = (price: unknown) => JSON.stringify({ name: 'iphone 12', price, referencePrice: 900, day: '2026-10-17' })

describe('parseFeedLine', () => {
  it('parseFeedLine turns a well-formed line into a listing', () => {
    expect(parseFeedLine(line(500))).toEqual({ name: 'iphone 12', price: 500, referencePrice: 900, day: '2026-10-17' })
  })
  it('parseFeedLine rejects a line that is not valid JSON', () => {
    expect(() => parseFeedLine('{oops')).toThrow(SyntaxError)
  })
  it.each([line('cheap'), 'null', '7'])('parseFeedLine rejects %s as not a listing', (bad) => {
    expect(() => parseFeedLine(bad)).toThrow('not a listing')
  })
})
