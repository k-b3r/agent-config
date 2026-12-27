# pricing

Features: discount against a reference price, price storage per product, retry of failed price sync jobs.
Tables owned: `prices`.
Public API: `index.ts` (`computeDiscount`, `savePrice`, `retrySyncJob`, types `SyncJob`, `JobQueue`, `JobStore`, `RetryDeps`).
Layers: `domain/` (pure), `store.ts` (all SQL), `sync-retry.ts` (requeue of a failed sync job).
Tier 1: may import `catalog` through its `index.ts`.
