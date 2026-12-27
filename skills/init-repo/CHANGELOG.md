# init-repo template changelog

One entry per change to `templates/typescript/`, newest first, listing what changed, the file to edit in a repo, and the commit in agent-config.
A repo wired by an earlier `/init-repo` never sees a later template change: the skill copies only files the repo lacks and merges the missing pieces into existing ones (step 4). Read this file when retrofitting a repo that is already wired.
Shared configs come in through the lockfile, so run `pnpm update @k-b3r/agent-config` to pick them up.
The PR that changes a template adds its entry here.

## 2026-12-27 minimal CI on private repos (agent-config #166)

- Private free-plan repos: in `ci.yml` set `jobs: static unit` and `paths-ignore` for docs; delete the `pr-review`, `auto-merge`, `pr-upkeep`, `integration` and `e2e` workflows; set `package.json` `agentConfig.ciReview: false`.

## 2026-12-27 PR title format (agent-config #166)

- `.github/pull_request_template.md`: update the title comment to `<area>: <what it does> (<TICKET>)`.

## 2026-12-26 low-risk PRs skip the review, unreviewed PRs are flagged

- No caller file, permission, secret or input change. The reusable `pr-review.yml` creates the label `needs-agent-review` itself (optional: create it now, command in `SKILL.md` step 7).
- Low-risk PRs (prose docs, styling, tests that remove no assertion, small changes outside `claudeReviewPaths`) get no agent review; a PR that needs one and did not get it is red until `/approve`. Rules: agent-config `docs/review.md`.
- Optional `package.json` `agentConfig.reviewPaths`: globs that always need a review.
- Set `claudeReviewPaths` if it matches no file: without a matching core list, every code change is reviewed.
- Open PRs reviewed before this change can turn red on a label event (no review step on record under the new name): push or `/approve`.
- A `human-approved` older than the head's push no longer waives a missing review; after an upkeep merge of an approved but unreviewed PR, `/approve` again.
- Open PRs: a failed run from before this change re-runs with the old workflow, so `/approve` does not clear it. Push, or close and reopen.

## 2026-12-26 ADR check and PR Decisions section

- `.github/pull_request_template.md`: add the `## Decisions` section after `## Agreed decisions` (copy both from `templates/typescript/.github/pull_request_template.md`). `repo-checks adr` fails an unfilled section or one that does not name ADR numbers or `none`.
- Add `docs/adr/README.md` from the template (empty index table) and write ADR 0001 for the fit-check answer in a personal repo; work repos set `agentConfig.adr: false` in `package.json`.
- `repo-checks adr` (part of `all`, so CI): checks ADR filenames, header Status and Date, required sections, README links, existing ADRs changing only their header Status line (label `adr-change-approved` waives it), and human-authored PR bodies' `## Decisions` section. Run `pnpm update @k-b3r/agent-config`; `repo-checks audit` now requires a `docs/adr/NNNN-*.md` and `docs/adr/README.md` unless `agentConfig.adr` is `false`.

## 2026-12-17 PR template: title hint

- `.github/pull_request_template.md`: add the comment line at the top that gives the PR title format, `<area>: <what it adds>` (lowercase, imperative, no period). Copy the line in, or copy the new file over the old one if you have not edited it. Nothing checks titles; it is a hint only.

## 2026-12-07 audit accepts AGENTS.md for the standards pointer

- No template file changed. `repo-checks audit` now passes when `AGENTS.md` or `CLAUDE.md` mentions `CODING_STANDARDS.md` (it used to require `CLAUDE.md`). A repo that works in pi can keep the pointer in `AGENTS.md` and drop `CLAUDE.md`. A repo that still has `CLAUDE.md` with `@CODING_STANDARDS.md` is unchanged.

## 2026-11-18 PR template: sixth risk box and How to revert

- `.github/pull_request_template.md`: add the risk box "Removes, skips or weakens a test, check or threshold", a `## How to revert` section (per ticked box), a "Risks: say none" line, and a closing "what these checks would miss" prompt under Verified. Copy the new file over the old one if you have not edited it, else merge the pieces in.
- `pr-confidence` takes 10 points off a PR that ticks a risk box and leaves `## How to revert` empty; `repo-checks review-tier` treats a ticked box with "weakens" in it as a reason for the Claude reviewer.

## 2026-11-17 DeepSeek reviewer and Claude fallback

- Add the repo secret `OPENCODE_API_KEY` (the opencode-go key: `gh secret set OPENCODE_API_KEY`). The `pr-review.yml` caller needs no change when it uses `secrets: inherit`; one that lists secrets must pass `OPENCODE_API_KEY` too. Without the secret every PR is still reviewed by Claude. With it, PRs that `repo-checks review-tier` does not send to Claude get DeepSeek, and a Claude failure on the session limit or at start-up reruns on DeepSeek (that PR is capped at `confidence-medium`). Keep `agentConfig.claudeReviewPaths` right for the repo: it picks the PRs Claude reviews.

## 2026-11-16 proof earns confidence-high

- `.github/pull_request_template.md`: replace the `## Verified` section with the new one and add the optional `## Agreed decisions` section before it (copy both from `templates/typescript/.github/pull_request_template.md`). The agent review now judges proof per claim and `confidence-high` needs a `proof: sufficient` verdict for the head commit; an empty `## Verified` costs 20 points.

## 2026-11-16 confidence label gates auto-merge

- No consumer change: the reusable `auto-merge.yml` now merges an `automerge` PR only at `confidence-high` (no `needs-human`, unless `human-approved`) and leaves one comment otherwise. Keep calling it as before; the `pr-review` caller must stay in the `workflow_run` list so the label is set.

## 2026-11-13 (db6876e) CI skips draft PRs

- `.github/workflows/ci.yml` and `integration.yml`: change the trigger to `pull_request: types: [opened, synchronize, reopened, ready_for_review]` (keep `paths` in `integration.yml`). The reusable jobs skip drafts, so without `ready_for_review` CI waits for the next push after a PR leaves draft.

## 2026-11-13 (e91ff75) local secret scan on pre-commit

- `lefthook.yml`: add the `pre-commit` job running `gitleaks git --pre-commit --staged --redact --no-banner` (the template guards a missing binary); `repo-checks audit` fails without it. Install gitleaks on the machine (`brew install gitleaks`).

## 2026-10-28 (db91311) dependabot for pinned actions

- Add `.github/dependabot.yml` from the template (`github-actions`, weekly). It matters once the repo's own workflows use third-party actions: pin each to a full commit SHA with the release in a comment (`uses: owner/repo@<40-hex> # v1.2.3`) and Dependabot opens the bump PRs (whether it also rewrites the version comment is not verified). Leave the `k-b3r/agent-config/...@main` calls unpinned. Not verified: how a Dependabot PR fares against the agent review (the review refuses bot-triggered runs unless the bot is in `allowed-bots`, and Dependabot runs get no Actions secrets).

## 2026-10-28 (4f8c564) flat-shape examples, generatedPaths, swap files

- `.gitignore`: add `*.swp` and `*.swo` (an editor swap file of an ignored secret file holds its contents; `.env.swp` was ignored only by `.env.*`, which a repo with its own ignore file often lacks). `node ~/.claude/skills/init-repo/scripts/merge-missing-lines.mjs <template .gitignore> .gitignore` appends just the missing lines.
- `package.json`: add `"generatedPaths": []` to `agentConfig`; fill it with the globs of generated output (ORM migrations, API clients) so they do not count toward the 800-line diff limit. Same globs go in `pr-upkeep.yml` `regenerate-paths` and `pr-review.yml` `generated-paths`.
- `eslint.config.js`, `.dependency-cruiser.cjs`: comment-only; a flat-shape example (`pureCorePaths` as a file list; `inner` / `entryPoints` folders). A flat repo also sets `stryker.config.json` `mutate` to the same files.

## 2026-10-28 (72e2553, f6cb7da) optional Redis service for the integration job

- `.github/workflows/integration.yml`: optional. For tests that need Redis add `redis-image: 'redis:7'` under `with:` (template has it commented). The job then starts Redis and exports `TEST_REDIS_URL=redis://localhost:6379`; the default (no input) is unchanged and leaves `TEST_REDIS_URL` unset. `pnpm update @k-b3r/agent-config` is not needed: the input lives in the reusable workflow, which callers use at `@main`.

## 2026-10-28 (f8e46dd) integration tests refuse a database not named test

- `CODING_STANDARDS.md` > Testing: the `TEST_DATABASE_URL` line also says a test that resets the database takes the URL from `testDatabaseUrl()`.
- In integration tests that drop schemas, truncate or migrate: `import { testDatabaseUrl } from '@k-b3r/agent-config/test-db'` and build the pool from `testDatabaseUrl()` (reads `TEST_DATABASE_URL`, throws unless the database name contains `test`). A repo's own equivalent guard keeps working; `assertTestDatabase(url)` checks a URL from another variable. Run `pnpm update @k-b3r/agent-config` first.

## 2026-10-28 (fa63541) tests that run git ignore the git variables of a hook

- Add `tests/setup/clear-git-env.ts` from the template: it deletes `GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE`, `GIT_COMMON_DIR`, `GIT_OBJECT_DIRECTORY`, `GIT_ALTERNATE_OBJECT_DIRECTORIES`, `GIT_PREFIX` and `GIT_NAMESPACE` from `process.env`.
- `vitest.config.ts` and `vitest.integration.config.ts`: add `setupFiles: ['./tests/setup/clear-git-env.ts']` to `test`.
- Why: from a linked worktree git runs the pre-push hook with `GIT_DIR` set, so a test running `git -C <temp repo> ...` changed the real repository. `repo-checks git-test-env` (part of `all`, so CI) fails a repo whose tests call git without this setup file, after `pnpm update @k-b3r/agent-config`.

## 2026-10-28 (35628d4) a fresh repo passes `pnpm check` and the integration job

- `vitest.config.ts` and `vitest.integration.config.ts`: add `passWithNoTests: true` to `test`. Without it the first `pnpm test` exits 1 ("No test files found"), and so does the integration job of a PR in a repo with no integration test yet.
- `package.json`: remove the `tsx` devDependency if nothing uses it; `knip` fails on it ("Unused devDependencies").
- `stryker.config.json`: reformat with `pnpm exec prettier --write stryker.config.json`; the old copy failed `prettier --check .` on day one.
- `knip.json`: `entry` becomes `["src/workers/*/index.ts", "tests/**/*.int.test.ts"]` (the vitest plugin already adds `src/**/*.test.ts`). `project` is unchanged. In a repo with no files yet knip still prints "no matches" hints; they are expected and go away once files exist.

## 2026-10-28 (c30a6da) which reviewer a PR gets

- `package.json` `agentConfig`: set `claudeReviewPaths` to the files the dear reviewer gets (decisions and writes), e.g. `["src/modules/*/domain/**", "src/modules/*/store.ts"]`, and `migrationPaths` if migrations live somewhere other than `**/migrations/**` or `**/*.sql`. Optional: those are the defaults. `pnpm exec repo-checks review-tier origin/main` prints `claude` or `deepseek` for the current branch and says why; a glob list that matches no tracked file warns. Run `pnpm update @k-b3r/agent-config` for the command. Nothing calls it yet: `pr-review.yml` wires it in the follow-up.
## 2026-10-21 (f66572d) local-only files stay out of the format check

- `.prettierignore`: add `SESSION_RESUME.md`, `TODOS.md` and `TRACKER_OUTBOX.md`; they live in `.git/info/exclude`, which prettier does not read, so `prettier --check .` failed the pre-push hook in a repo that had one.

## 2026-10-15 (aa24aa7) report mutation coverage on changed pure code

- `package.json`: add the `test:mutation` script (`stryker run`), the `@stryker-mutator/core` and `@stryker-mutator/vitest-runner` devDependencies, and `agentConfig.mutationPaths` (the same globs as ESLint `pureCorePaths`, e.g. `["src/modules/*/domain/**"]`).
- Add `stryker.config.json` from the template.
- `.gitignore` and `.prettierignore`: add `.stryker-tmp/` and `reports/`.
- `vitest.config.ts`: add `.stryker-tmp/**` to `test.exclude`.
- `.github/workflows/ci.yml`: add `mutation` to `with.jobs`.

## 2026-10-15 (855e889) pull request template

- Add `.github/pull_request_template.md` from the template; `repo-checks audit` fails without one.

## 2026-10-15 (5854a38) pureCorePaths bans clock, randomness, fetch and process

- `eslint.config.js`: uncomment `pureCorePaths` once the fit check has modules, pointed at the pure code (`['src/modules/*/domain/**']` is the default layout; a repo laid out differently lists its files and records that in its `CODING_STANDARDS.md`).

## 2026-10-06 (b5db872) generated paths keep approval on upkeep regen pushes

- `.github/workflows/pr-review.yml`: add `with: generated-paths: '<same paths as pr-upkeep.yml regenerate-paths>'` (empty for a repo with no generated files).

## 2026-10-05 (7bd3142) commit-msg hook

- `lefthook.yml`: add the `commit-msg` job running `pnpm exec repo-checks commit-msg {1}`; `repo-checks audit` fails without it.

Comment-only edits, nothing for a repo to change: b89780c and 6ef39ef (eslint.config.js wording), 342a42a (`.dependency-cruiser.cjs`: add the commented `moduleTiers` once the repo has two or more modules).
