# pricing

Features: discount against a reference price, price storage per product, listing feed parsing.
Tables owned: `prices`.
Public API: `index.ts` (`computeDiscount`, `savePrice`, `parseListings`, type `FeedListing`).
Layers: `domain/` (pure), `store.ts` (all SQL), `feed.ts` (skips and logs bad feed lines).
Tier 1: may import `catalog` through its `index.ts`.
