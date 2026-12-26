# pricing

Features: discount against a reference price, price storage per product.
Tables owned: `prices`.
Public API: `index.ts` (`computeDiscount`, `savePrice`).
Layers: `domain/` (pure), `store.ts` (all SQL).
Tier 0: imports no other module.
