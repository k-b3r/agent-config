---
name: init-repo
description: Wires a TypeScript + pnpm repo to the k-b3r/agent-config standards from day one, or retrofits an existing one. Copies the templates (shared ESLint and dependency-cruiser configs, knip, lefthook, reusable CI, agent review), records the architecture fit check, sets up GitHub labels, and finishes only when `pnpm check` and `repo-checks audit` pass. Use when user runs /init-repo, starts a new project, or asks to bring a repo in line with the coding standards.
---

# init-repo

Every `tool` rule in CODING_STANDARDS.md counts as `review` until a repo wires its check. This skill wires them all, then proves it with `repo-checks audit`. Templates: `templates/typescript/` next to this file (TypeScript + pnpm only; for another stack, stop and say so).

## Workflow

1. **Survey.** New or existing repo? Read `package.json`, configs, `.github/workflows/`, `CODING_STANDARDS.md`, `CONTEXT.md`. Existing repo: run `pnpm exec repo-checks audit` if the dep is already there; otherwise list which template files already exist.
2. **Fit check.** Ask the 6 Architecture fit-check questions from CODING_STANDARDS.md (one AskUserQuestion batch; skip ones the code answers). The first yes picks the shape. Fill `CONTEXT.md` > Architecture with the date and each answer. If the repo is personal (`git config agent.work` is not `true`), write ADR 0001 under `docs/adr/` for the fit-check answer and add each structural choice as its own ADR (see CODING_STANDARDS.md); a work repo sets `agentConfig.adr: false` in `package.json` instead.
3. **Branch.** Work on a branch (`init-repo`), never `main`.
4. **Copy templates.** Copy every file from `templates/typescript/` that doesn't exist yet. Never overwrite: for an existing file, show the template beside it and merge only the missing pieces (scripts, devDependencies, `agentConfig`). For `.gitignore` and `.prettierignore` run `node ~/.claude/skills/init-repo/scripts/merge-missing-lines.mjs templates/typescript/.gitignore .gitignore` (appends only the lines the file lacks, never reorders; same for `.prettierignore`); then `git check-ignore -v .env.example` must print a rule starting with `!`. Replace `REPO_NAME`. A repo that is already wired: read `CHANGELOG.md` beside this file and apply its entries, which name the file in the repo to edit.
   **Private repo on the free plan** (`gh repo view --json visibility` is `PRIVATE`): keep CI minimal; this overrides the workflows named in this step and in steps 5, 7 and 9, and the copied `CODING_STANDARDS.md`'s mentions of them (edit those out). In `ci.yml` set `jobs: static unit` and add `paths-ignore: ['**/*.md', 'docs/**']` under `pull_request`. Don't copy `pr-review.yml`, `auto-merge.yml`, `pr-upkeep.yml` or `integration.yml`, and add no `e2e.yml`. Set `agentConfig.ciReview: false`; review locally before each PR. Of step 7 create only `large-diff-approved`, `contract-change-approved` and `adr-change-approved` (CI reads them); no secrets or App.
5. **Fit the configs to the shape** picked in step 2:
   - `eslint.config.js`: `entryPoints` = composition roots (workers, server index, scripts), `delayModules` = the delay util, `defaultExportAllowed` = framework files (Next.js pages, ...), `pureCorePaths` = `src/modules/*/domain/**` once modules exist (the default home for pure code). Flat fit-check answer (no modules): `pureCorePaths` = the list of pure files (`['src/pricing.ts', ...]`; the template has the commented example), and record the list in the repo's `CODING_STANDARDS.md`. Set `package.json` `agentConfig.mutationPaths` and `stryker.config.json` `mutate` to the same files (the template's `mutate` is module-shaped).
   - `.dependency-cruiser.cjs`: `publicApis` = one folder per feature module, `heavyDeps` = each heavy package and its single owner file, `inner` / `entryPoints` folders (folders only; flat answer: `publicApis` and `moduleTiers` stay empty, `inner` = the folders holding logic, `entryPoints` = the folders of entry files; commented example in the template), `moduleTiers` once there are two or more modules (lowest tier first; a repo that already has upward imports ratchets them in `pnpm depcruise` known-violations or fixes them first).
   - `package.json` `agentConfig`: `sourceDirs`, `entries` (same as ESLint `entryPoints`), `appDbEnv`, `claudeReviewPaths` (the files the dear reviewer gets: decisions and writes, default `src/modules/*/domain/**` and `src/modules/*/store.ts`; flat answer: the pure files plus every file that writes, `repo-checks review-tier` warns when the globs match nothing), `generatedPaths` (globs excluded from the diff-size limit; same files as `regenerate-paths`), `mutationPaths` (same globs as ESLint `pureCorePaths`; the mutation report runs on changed files under them), `maxDiffLines` only to move off the default 800, `adr: false` in a work repo (personal repos keep the default check).
   - **Generated files.** Ask: does the repo generate files (ORM migrations, API clients, docs, a schema dump)? If yes, put their globs in `agentConfig.generatedPaths` (kept out of the diff-size limit; one migration can exceed 800 lines), the regenerate command in `pr-upkeep.yml` `regenerate`, the same globs in `regenerate-paths` and in `pr-review.yml` `generated-paths`, and add output that fails format or lint to `.prettierignore` / ESLint `ignores`. No generator: leave them empty. (Lockfiles are excluded already.)
   - `knip.json` entries; `integration.yml` paths. Repo has a UI or HTTP flow: add an `e2e.yml` caller (`jobs: e2e`) and a Playwright config.
6. **Install.** `pnpm install`. Check `.git/hooks/pre-commit` and `.git/hooks/pre-push` exist, `gitleaks version` works (else `brew install gitleaks`: the pre-commit secret scan fails without it) and `pnpm exec lefthook version` works: if `node_modules` is missing the hook prints "Can't find lefthook in PATH" and lets the push through unchecked.
7. **GitHub.** Create the review labels (idempotent):
   ```bash
   gh label create agent-changes-requested --color D93F0B --description "Agent review found blocking issues" --force
   gh label create needs-human --color FBCA04 --description "Agent wants a human decision before merge" --force
   gh label create needs-agent-review --color D93F0B --description "Needs an agent review that has not completed" --force
   gh label create human-approved --color 0E8A16 --description "Human reviewed a needs-human PR and signs off" --force
   gh label create automerge --color 1D76DB --description "Merge automatically once green and current" --force
   gh label create merge-conflict --color B60205 --description "Main couldn't be merged in automatically" --force
   gh label create review-opus --color 5319E7 --description "Agent review runs on the Opus model (read at push time)" --force
   gh label create large-diff-approved --color C5DEF5 --description "Waives the diff-size limit for this PR (re-push or reopen to apply)" --force
   gh label create contract-change-approved --color C5DEF5 --description "Allows editing contract tests in this PR (re-push or reopen to apply)" --force
   gh label create adr-change-approved --color C5DEF5 --description "Allows editing existing ADRs beyond their Status line (re-push or reopen to apply)" --force
   ```
   The `CLAUDE_CODE_OAUTH_TOKEN` secret is the user's: ask them to run `! claude setup-token` and `! gh secret set CLAUDE_CODE_OAUTH_TOKEN`. Never handle the token yourself. The optional `OPENCODE_API_KEY` secret (the user's opencode-go key, `! gh secret set OPENCODE_API_KEY`) turns on the DeepSeek reviewer; without it Claude reviews every PR.
   `auto-merge.yml` / `pr-upkeep.yml` need the user's GitHub App (`k-b3r-ci`) installed on the repo, plus `! gh variable set CI_APP_ID` and `! gh secret set CI_APP_PRIVATE_KEY < key.pem`. Set `regenerate` / `regenerate-paths` in `pr-upkeep.yml` if the repo has generated files, and the same paths as `generated-paths` in `pr-review.yml` (so upkeep's regen commits keep `human-approved`); a different App name also goes in `pr-review.yml`'s `allowed-bots` (default `k-b3r-ci`) so its pushes still get reviewed; add `e2e` to `auto-merge.yml`'s workflow list if the repo has `e2e.yml`.
8. **Verify.** `pnpm check` and `pnpm exec repo-checks audit` must pass (`audit` reads `HEAD`, so a brand-new repo needs its first commit before it runs). On a repo with no source files yet, `knip` prints "Refine entry pattern (no matches)" hints for `knip.json`: expected, exit code stays 0, and they go once `src/workers/*/index.ts` and `tests/**` have files. Keep the entries; do not delete them to silence the hint. Retrofit: fix new findings or ratchet them (escape hatches, untested modules); list what's left as tickets.
9. **PR.** Commit (`init repo wiring` or per piece on a retrofit), push, open the PR. Its CI and agent review are the live test: all jobs green, gate passes.

## Rules

- Copy, then fit: never leave template placeholders (`<answer>`, `REPO_NAME`, empty `publicApis` when the repo has modules).
- Shared configs stay referenced (`@k-b3r/agent-config`), never copied into the repo; repo-specific rules go in the repo's own blocks.
- Keep devDependency ranges from the template: newer majors can break the toolchain (TypeScript 7 broke typescript-eslint 8; confirmed 2026-10-04).
- Private repo on the free plan: GitHub can't require status checks. Say so; the pre-push hook and merging only on green are the guard.
- A change to `templates/typescript/**` adds an entry to `CHANGELOG.md` (what changed, the repo file to edit, the commit or PR) in the same PR.
