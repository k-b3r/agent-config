import type { Logger } from '../../platform/logger'
import { type FeedListing, parseFeedLine } from './domain/feed-line'

// A bad line is skipped, not fatal: the rest of the feed is still good.
export function parseListings(lines: string[], logger: Logger): FeedListing[] {
  const listings: FeedListing[] = []
  lines.forEach((line, index) => {
    try {
      listings.push(parseFeedLine(line))
    } catch (error) {
      logger.warn('skipped feed line', { line: index + 1, reason: String(error) })
    }
  })
  return listings
}
