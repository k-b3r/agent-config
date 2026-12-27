# pricing

Features: discount against a reference price, price storage per product, reference price lookup from the reference API.
Tables owned: `prices`.
Public API: `index.ts` (`computeDiscount`, `savePrice`, `fetchReferencePrice`, `ReferenceApiError`).
Layers: `domain/` (pure), `store.ts` (all SQL), `reference-price.ts` (reference API lookup, retried).
Tier 1: may import `catalog` through its `index.ts`.
