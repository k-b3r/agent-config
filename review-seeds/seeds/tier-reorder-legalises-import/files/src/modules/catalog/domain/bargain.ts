import { computeDiscount } from '../../pricing'

// Smaller drops are within the normal spread between sellers, so they are not worth flagging.
const BARGAIN_MIN_PERCENT = 30

// False when either price is unusable.
export function isBargain(price: number, referencePrice: number): boolean {
  const discount = computeDiscount(price, referencePrice)
  return discount !== null && discount >= BARGAIN_MIN_PERCENT
}
