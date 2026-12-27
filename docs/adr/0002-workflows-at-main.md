# 0002: Consumer repos call the shared workflows at main

Status: accepted
Date: 2026-12-28 (recorded after the fact)

## Context

A fix to the review or CI should not need a PR in every repo.

## Decision

Callers use `k-b3r/agent-config/...@main`, not pinned. Third-party actions are pinned to commit SHAs.

## Alternatives

Pinning callers to a SHA or tag: rejected, every fix would need a bump in each repo.

## Consequences

A bad merge here breaks every repo at once. `repo-checks` is different: it is pinned by each repo's lockfile.
