# pricing

Features: price storage per product.
Tables owned: `prices`.
Public API: `index.ts` (`savePrice`).
Layers: `store.ts` (all SQL).
Tier 2: may import `catalog` and `discount` through their `index.ts`.
