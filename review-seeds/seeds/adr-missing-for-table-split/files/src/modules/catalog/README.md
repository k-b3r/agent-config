# catalog

Features: product normalization, product lookup by name.
Tables owned: `products`, `product_names` (1:1, the name a product is looked up by).
Public API: `index.ts` (`normalizeName`, `findProductId`).
Layers: `domain/` (pure), `store.ts` (all SQL).
Tier 0: imports no other module.
