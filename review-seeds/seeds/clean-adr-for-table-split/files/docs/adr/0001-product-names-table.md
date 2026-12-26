# 0001: Product names live in their own table

Status: accepted
Date: 2026-10-17

## Context

A change to the normalization rule rewrites every name, and that rewrite locked the `products` rows.

## Decision

`product_names` holds the lookup name, 1:1 with `products` and deleted with it. `products.normalized_name` is dropped in the same migration.

## Alternatives

Keep the column on `products`: no join for readers of both, but every rule change rewrites the core table.

## Consequences

`findProductId` reads `product_names`. Rolling back means adding the column again and copying the names back.
