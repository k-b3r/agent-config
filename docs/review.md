# Agent review

Which PRs get a review and from whom, and how the review prompt is tested. The workflow that runs it: [ci.md](ci.md#agent-review-and-gate).

## Review tier

None or one of two reviewers, picked by the diff, not by either model. `repo-checks review-tier <base>` prints `claude` when the PR does anything a mistake would make hard to undo: it deletes a file, touches a migration path, adds a `DELETE FROM` / `UPDATE ... SET` / `ALTER TABLE` / `DROP ...` / `TRUNCATE`, changes a file under `agentConfig.claudeReviewPaths` (default `src/modules/*/domain/**` and `src/modules/*/store.ts`, the decisions and the writes), ticks a risk box in the PR body, or carries the label `review-opus`. `none` when every changed file is low-risk (below), `deepseek` for the rest. The reasons go to the run log and step summary. The PR body and labels can escalate but never downgrade. `claudeReviewPaths`, `migrationPaths` and `reviewPaths` count from both the base ref's `package.json` and the PR's, so a PR cannot loosen its own review, and a `claudeReviewPaths` glob list that matches no tracked file warns, so a flat repo cannot send its logic to the cheap reviewer by accident. Labels and body reach the classifier as `REVIEW_PR_LABELS` and `REVIEW_PR_BODY`.

`pr-review.yml` runs it first (the `agent-config` checkout's copy, from the caller's cwd and `package.json`; if it fails the PR goes to Claude) and `review-route pick` turns the tier into a model:

### Low-risk (`none`)

Every changed file must be one of these, and none may match `agentConfig.reviewPaths` (globs that always need a review):

- Prose: `*.md`, images, and `.txt` / `.svg` under `docs/`. Not prose: `CODING_STANDARDS.md`, `AGENTS.md`, `CLAUDE.md`, `REVIEW.md`, a `CONTEXT.md` whose `## Architecture` section changes, `TOOLS.md`, `SKILL.md`, the PR template, a new module README, and anything under `adr/`, `skills/`, `standards/`, `languages/`, `prompts/`, `.github/`, `.claude/`, `.pi/`, `.agents/`, `.cursor/`, `.codex/`.
- Styling: `*.css`, `*.scss`.
- Tests (`*.test.*`, `*.spec.*`), added or modified, any length: not a contract test, no `skip` / `only`, and every test or assertion line removed (`it`, `test`, `describe`, `expect`, `assert`, `.toX(`) comes back unchanged. No added bare `return` statement, `process.exit(`, or block comment left open (JSDoc included), unless the same line was removed (moved). Not seen: `return null` or `return false` in a test callback, a changed expected value on a line of its own inside a multi-line literal.
- Small code changes: new or modified JS/TS files, at most 60 changed lines over all of them (a judgment, not measured; test lines do not count), and only when the base's `claudeReviewPaths` matches a tracked file. Never a test helper, config, hook, script or file CI runs, public entry, route, API or contract, schema, storage (`store`, `db`), auth, server actions, or a line that changes SQL. An added line that imports a package (a specifier not starting with `.` or `/`, from `import`, `export ... from`, `require` or dynamic `import`; path aliases count as packages) needs a review, unless the same line was removed (moved or re-indented). Not seen: a call through a package the file already imports, or an import split so that the specifier is on another line or behind a comment.

Still a review: a deleted file (Claude), a new directory under `modules/`, any other file type, symlinks and mode changes, an added line that looks like network, process, `eval`, env or secret access, an added package import in small code, a test line that may stop its assertions running, a `## Decisions` naming an ADR, the label `agent-changes-requested`, an empty file list.

### Which reviewer

| tier | `OPENCODE_API_KEY` | reviewer | if it fails |
|---|---|---|---|
| none | any | no reviewer | (gate green unless a label holds it) |
| deepseek | set | DeepSeek (`deepseek-model`, via opencode-go) | job fails, gate blocked |
| deepseek | missing | Claude (note in the step summary) | job fails |
| claude | set | Claude | session limit or start-up error before any tool call or post: rerun on DeepSeek, no PR comment (step summary line), marker `reviewer: deepseek-fallback sha=<head>`; any other error fails the job |
| claude | missing | Claude | job fails (rate-limit comment as before) |
| any | set, and no `CLAUDE_CODE_OAUTH_TOKEN` | DeepSeek (note in the step summary; a repo with no Claude subscription, e.g. agent-config itself) | job fails, gate blocked |

DeepSeek runs through the same `claude-code-action`, prompt and tools, pointed at opencode-go's Anthropic-compatible endpoint (`ANTHROPIC_BASE_URL=https://opencode.ai/inference/go/anthropic`, key in `OPENCODE_API_KEY`). The fallback is decided by `review-route fallback` from the failed transcript (`fallbackDecision`); it never reruns once Claude has commented or edited a label, so a review is not posted twice. A claude-tier PR that the fallback reviewed is capped at `confidence-medium` (`pr-confidence`, factor `reviewer`), so a human decides; a push that leaves the diff unchanged carries the marker with the proof verdict. If DeepSeek also fails, the job fails and the gate stays blocked; a rate-limit comment is posted as before.

## Review seeds

`review-seeds` (bin) is the regression suite for the agent review prompt. Each seed under `review-seeds/seeds/` is a small change to the clean project in `review-seeds/base/` that breaks one standard (or, for a control, none); the script builds them into a throwaway git repo, replays each through `pr-review.yml`'s prompt with `claude -p`, and checks the verdict. Format and how to write a seed: `review-seeds/README.md`. Run it before and after any prompt or standards change (`--workflow` tests an unmerged edit, `--repeat` measures run-to-run variance, `--validate` checks the seeds without a model call; usage: header of `scripts/review-seeds.mjs`). `review-seed-gaps` (bin) lists the judgment rules of `CODING_STANDARDS.md` that no seed covers; `review-seeds/uncovered.json` excuses the ones not worth a seed, with a reason. A new `review` rule gets a seed in the same PR.

## Proof check

The review prompt checks every claim in the PR body (Intent, Changed, each `## Agreed decisions` item) for evidence a reader can check: a test that fails without a behavior change, a reproducing test for a bug fix, pasted output or a screenshot for the rest, a short "docs only" statement for docs or config PRs. Its verdict is the closing `proof:` line of the summary comment (format and who reads it: [ci.md](ci.md#confidence-label)). Unproven claims cap confidence at medium, so a human reviews; an Agreed-decisions item the diff contradicts blocks. Seeds: `proof-claim-without-evidence`, `agreed-decision-contradicted`, `clean-proven-behavior-change`.

## This repo's own PRs

agent-config's own PRs are reviewed too: `self-review.yml` calls `pr-review.yml` by local path, and its `agentConfig.claudeReviewPaths` names the hooks, configs, gating scripts, pi extensions and `install.sh`. A PR that changes `pr-review.yml` cannot be reviewed by it (the action skips itself): it shows red with `needs-agent-review` until the owner approves. The review prompt is regression-tested by `review-seeds`.
