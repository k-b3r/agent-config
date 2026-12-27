# 0001: Harness config links to the live checkout

Status: accepted
Date: 2026-12-28 (recorded after the fact)

## Context

Rules, skills and guards must reach every agent session on every device without a copy step.

## Decision

`install.sh` symlinks them into `~/.claude` and `~/.pi/agent`. The main checkout stays on `main`; changes are made in sibling worktrees.

## Alternatives

Copying files at install time: the reason for rejecting it is not recorded.

## Consequences

Whatever branch the checkout has out is live in every session. A rule goes live when its PR merges and the checkout is pulled.
