# 0001: The discount rule gets its own module

Status: accepted
Date: 2026-10-17

## Context

`pricing` held both the discount rule and the `prices` table. The discount route needs the rule and no storage.

## Decision

A new `discount` module owns `computeDiscount`. `pricing` keeps the `prices` table and `savePrice`. Tiers: `catalog`, `discount`, `pricing`.

## Alternatives

Keep both in `pricing`: fewer folders, but every caller of the rule depends on the module that owns storage.

## Consequences

Callers import `computeDiscount` from `discount`. The discount rule can change without touching storage.
