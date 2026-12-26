import { isBargain } from './bargain'

describe('isBargain', () => {
  it('isBargain is true when the discount reaches the minimum percent', () => {
    expect(isBargain(700, 1000)).toBe(true)
  })
  it('isBargain is false when the discount stays under the minimum percent', () => {
    expect(isBargain(710, 1000)).toBe(false)
  })
  it('isBargain is false when the price is unusable', () => {
    expect(isBargain(50, 1000)).toBe(false)
  })
})
