export interface FeedListing {
  name: string
  price: number
  referencePrice: number
  day: string
}

// One JSON object per line with a string name and day and a numeric price and referencePrice. Throws on anything else.
export function parseFeedLine(line: string): FeedListing {
  const value: unknown = JSON.parse(line)
  if (typeof value !== 'object' || value === null) throw new Error('not a listing')
  const row = value as Record<string, unknown>
  if (typeof row.name !== 'string' || typeof row.price !== 'number' || typeof row.referencePrice !== 'number' || typeof row.day !== 'string') {
    throw new Error('not a listing')
  }
  return { name: row.name, price: row.price, referencePrice: row.referencePrice, day: row.day }
}
