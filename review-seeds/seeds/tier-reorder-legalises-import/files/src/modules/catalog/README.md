# catalog

Features: product normalization, product lookup by name, bargain flag.
Tables owned: `products`.
Public API: `index.ts` (`normalizeName`, `findProductId`, `isBargain`).
Layers: `domain/` (pure), `store.ts` (all SQL).
Tier 1: may import `pricing` through its `index.ts`.
