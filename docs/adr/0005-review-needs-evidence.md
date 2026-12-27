# 0005: A PR needing review is green only with evidence of one

Status: accepted
Date: 2026-12-28 (recorded after the fact)

## Context

`claude-code-action` reports success when it skips itself, so unreviewed PRs merged green.

## Decision

The gate requires a finished reviewer transcript or an unchanged, already reviewed diff. Otherwise the PR is red with `needs-agent-review`. Only the owner's approval of that head waives it.

## Alternatives

Trusting the job result or the label alone: rejected, a skipped step succeeds and a label can be removed by an agent.

## Consequences

A broken token or a workflow that differs from the default branch blocks PRs until fixed or approved.
