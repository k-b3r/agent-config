# 0003: The diff picks the reviewer, not a model

Status: accepted
Date: 2026-12-28 (recorded after the fact)

## Context

Claude reviews draw on a limited subscription; most PRs do not need it.

## Decision

`repo-checks review-tier` sends changes that are hard to undo to Claude and the rest to DeepSeek. PR text and labels can only escalate. A Claude start-up or session-limit failure reruns on DeepSeek.

## Alternatives

One reviewer for every PR, or letting a model judge the risk: rejected, cost and a choice the author could influence.

## Consequences

Each repo must keep `claudeReviewPaths` right. A PR reviewed by the fallback is capped at `confidence-medium`.
