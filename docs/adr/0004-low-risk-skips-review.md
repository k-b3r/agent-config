# 0004: Low-risk PRs get no agent review

Status: accepted
Date: 2026-12-28 (recorded after the fact)

## Context

Reviews of docs, styling and test tidy-ups spend quota and find little.

## Decision

A script returns tier `none` only when every changed file is clearly low-risk. Anything it cannot classify is reviewed. Settings are read from the base branch too, so a PR cannot loosen its own review.

## Alternatives

Review every PR: rejected. Let the author or agent declare a PR low-risk: rejected, it could skip review at will.

## Consequences

Nothing reads skipped PRs beyond CI. The rules are pattern matching and will miss unusual lines.
