import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  addedLines,
  adrFileProblems,
  adrHistoryProblems,
  auditWiring,
  changedContractTests,
  protectionWarning,
  checkCommitMessage,
  countEscapeHatches,
  decisionProblems,
  diffSize,
  entriesWithoutScript,
  escapeHatchGrowth,
  gitEnvProblems,
  setupFilesOf,
  globToRegExp,
  misplacedTests,
  mutationTargets,
  movedLinesByFile,
  newlyUntested,
  parseNumstat,
  reviewTier,
  architectureOf,
  skippedTestLines,
  sourcePaths,
  testDbEnvLeaks,
  tickedRiskBoxes,
  writeAllWorkflows,
  untestedModules,
} from './repo-checks.mjs'

test('checkCommitMessage accepts an imperative lowercase subject and the merge <branch> style', () => {
  assert.deepEqual(checkCommitMessage('add real estate page'), [])
  assert.deepEqual(checkCommitMessage('merge standards-and-test-setup'), [])
})

test('checkCommitMessage flags capitalized, trailing-period and overlong subjects', () => {
  assert.ok(checkCommitMessage('Add page').includes('subject must start lowercase'))
  assert.ok(checkCommitMessage('add page.').includes('subject must not end with a period'))
  assert.ok(checkCommitMessage('add ' + 'x'.repeat(70)).includes('subject must be at most 72 characters'))
})

test('checkCommitMessage flags AI attribution, including the emoji-prefixed footer', () => {
  const problem = 'no AI attribution (Co-Authored-By / Generated with)'
  assert.ok(checkCommitMessage('add page\n\nCo-Authored-By: Claude <noreply@anthropic.com>').includes(problem))
  assert.ok(checkCommitMessage('add page\n\n🤖 Generated with [Claude Code](https://claude.com)').includes(problem))
  assert.deepEqual(checkCommitMessage('regenerate docs\n\nFiles generated with gen-arch-doc'), [])
})

test('countEscapeHatches counts each kind and escapeHatchGrowth reports only kinds that grew', () => {
  const counts = countEscapeHatches(['const a = b as any\n// eslint-disable-next-line x -- y', '// @ts-expect-error -- z'])
  assert.deepEqual(counts, { 'eslint-disable': 1, 'as any': 1, '@ts-expect-error': 1 })
  assert.deepEqual(escapeHatchGrowth(counts, { ...counts, 'as any': 2 }), ['as any: 1 -> 2'])
})

test('sourcePaths keeps non-ASCII TS paths from NUL-separated ls-tree output and drops exempt prefixes', () => {
  const listing = ['src/café.ts', 'src/a.tsx', 'README.md', 'tests/lint-fixtures/any.ts', ''].join('\0')
  assert.deepEqual(sourcePaths(listing, ['tests/lint-fixtures/']), ['src/café.ts', 'src/a.tsx'])
})

test('globToRegExp supports *, ** and {a,b}', () => {
  assert.ok(globToRegExp('src/workers/*/index.ts').test('src/workers/collect/index.ts'))
  assert.ok(!globToRegExp('src/workers/*/index.ts').test('src/workers/a/b/index.ts'))
  assert.ok(globToRegExp('scripts/**/*.{ts,mjs}').test('scripts/deep/x.mjs'))
  assert.ok(globToRegExp('scripts/**/*.{ts,mjs}').test('scripts/x.ts'))
})

test('untestedModules lists source files without a sibling test, skipping barrels, types and exempt globs', () => {
  const paths = [
    'src/a.ts',
    'src/a.test.ts',
    'src/b.ts',
    'src/index.ts',
    'src/types.d.ts',
    'src/gen/schema.ts',
    'server/c.tsx',
    'dashboard/page.tsx',
  ]
  assert.deepEqual(untestedModules(paths, { sourceDirs: ['src', 'server'], untestedExempt: ['src/gen/**'] }), [
    'src/b.ts',
    'server/c.tsx',
  ])
})

test('untestedModules skips a types.ts with no sibling test, since a module keeps shared types there', () => {
  const paths = ['src/modules/catalog/types.ts', 'src/types.ts']
  assert.deepEqual(untestedModules(paths, { sourceDirs: ['src'], untestedExempt: [] }), [])
})

test('untestedModules still reports a normal module file with no sibling test', () => {
  const paths = ['src/modules/catalog/price.ts', 'src/modules/catalog/price.test.ts', 'src/modules/catalog/store.ts']
  assert.deepEqual(untestedModules(paths, { sourceDirs: ['src'], untestedExempt: [] }), ['src/modules/catalog/store.ts'])
})

test("untestedModules adds a repo's untestedExempt globs to the types.ts default instead of replacing them", () => {
  const paths = ['src/modules/catalog/types.ts', 'src/gen/schema.ts', 'src/modules/catalog/store.ts']
  assert.deepEqual(untestedModules(paths, { sourceDirs: ['src'], untestedExempt: ['src/gen/**'] }), [
    'src/modules/catalog/store.ts',
  ])
})

test('newlyUntested reports untested modules that were not untested at base', () => {
  assert.deepEqual(newlyUntested(['src/old.ts'], ['src/old.ts', 'src/new.ts']), ['src/new.ts'])
})

test('misplacedTests flags orphan unit tests and integration/e2e tests outside tests/', () => {
  const paths = [
    'src/a.ts',
    'src/a.test.ts',
    'src/gone.test.ts',
    'src/db.int.test.ts',
    'tests/integration/db.int.test.ts',
    'tests/e2e/login.spec.ts',
    'src/login.spec.ts',
    'tests/lint-config.test.ts',
  ]
  assert.deepEqual(misplacedTests(paths), [
    'src/gone.test.ts: unit test has no sibling module (expected src/gone.ts)',
    'src/db.int.test.ts: integration tests live in tests/integration/',
    'src/login.spec.ts: e2e tests live in tests/e2e/',
  ])
})

test('entriesWithoutScript lists entry files no package.json script mentions', () => {
  const paths = ['src/workers/collect/index.ts', 'src/workers/price/index.ts', 'src/workers/price/run.ts']
  const scripts = { collect: 'tsx src/workers/collect/index.ts' }
  assert.deepEqual(entriesWithoutScript(paths, scripts, ['src/workers/*/index.ts']), ['src/workers/price/index.ts'])
})

test('entriesWithoutScript accepts a script that names the entry folder', () => {
  const scripts = { collect: 'tsx src/workers/collect' }
  assert.deepEqual(entriesWithoutScript(['src/workers/collect/index.ts'], scripts, ['src/workers/*/index.ts']), [])
})

test('testDbEnvLeaks flags integration and e2e code that reads the app database env var', () => {
  const files = [
    { path: 'tests/integration/setup.ts', text: 'const url = process.env.TEST_DATABASE_URL' },
    { path: 'tests/e2e/env.ts', text: 'const url = process.env.DATABASE_URL' },
    { path: 'src/storage.ts', text: 'process.env.DATABASE_URL' },
  ]
  assert.deepEqual(testDbEnvLeaks(files, 'DATABASE_URL'), ['tests/e2e/env.ts'])
})

const wiredRepo = {
  'CODING_STANDARDS.md': '# Coding Standards',
  'CLAUDE.md': '@CODING_STANDARDS.md',
  'CONTEXT.md': '## Architecture\n\nDecision: modular monolith',
  '.env.example': 'DATABASE_URL=',
  '.gitignore': 'node_modules\n.env*\n!.env.example',
  'lefthook.yml':
    'pre-commit:\n  jobs:\n    - run: gitleaks git --pre-commit --staged\npre-push:\n  jobs:\n    - run: pnpm check\ncommit-msg:\n  jobs:\n    - run: pnpm exec repo-checks commit-msg {1}',
  'eslint.config.js': "import { baseConfig } from '@k-b3r/agent-config/eslint'",
  '.dependency-cruiser.cjs': "require('@k-b3r/agent-config/dependency-cruiser')",
  'knip.json': '{}',
  '.github/pull_request_template.md': '## Intent',
  '.github/workflows/ci.yml': 'uses: k-b3r/agent-config/.github/workflows/ci-typescript.yml@main',
  '.github/workflows/pr-review.yml':
    'on:\n  issue_comment:\njobs:\n  review:\n    uses: k-b3r/agent-config/.github/workflows/pr-review.yml@main',
  'docs/adr/README.md': '# Decisions\n\n| # | Decision | Status |\n| --- | --- | --- |\n| [0001](0001-fit.md) | Fit | accepted |\n',
  'docs/adr/0001-fit.md': '# 0001: Fit\n\nStatus: accepted\nDate: 2026-01-01\n\n## Context\nC.\n\n## Decision\nD.\n\n## Alternatives\nA.\n\n## Consequences\nN.\n',
  'package.json': JSON.stringify({
    scripts: { check: '', lint: '', typecheck: '', test: '', 'format:check': '', depcruise: '', knip: '' },
    devDependencies: { '@k-b3r/agent-config': 'github:k-b3r/agent-config' },
    agentConfig: { appDbEnv: 'DATABASE_URL', entries: ['src/workers/*/index.ts'] },
  }),
}

test('testDbEnvLeaks ignores the app env var named only in comments', () => {
  const files = [
    { path: 'tests/integration/setup.ts', text: '// Deliberately not DATABASE_URL: it points at prod\nconst u = 1' },
    { path: 'tests/e2e/env.ts', text: '/* not DATABASE_URL\n   either */ export {}' },
  ]
  assert.deepEqual(testDbEnvLeaks(files, 'DATABASE_URL'), [])
})

test('auditWiring passes a fully wired repo', () => {
  assert.deepEqual(auditWiring(wiredRepo), [])
})

test('auditWiring names each missing piece and the rule it enforces', () => {
  const { 'lefthook.yml': _, 'CONTEXT.md': __, ...repo } = wiredRepo
  repo['.env'] = 'SECRET=1'
  assert.deepEqual(auditWiring(repo), [
    'Security: no .env file is tracked (found .env)',
    'Workflow: lefthook.yml runs pnpm check on pre-push',
    'Security: lefthook.yml scans staged changes with gitleaks on pre-commit',
    'Version Control: lefthook.yml runs repo-checks commit-msg on commit-msg',
  ])
})

test('auditWiring accepts AGENTS.md pointing to the standards when there is no CLAUDE.md', () => {
  const { 'CLAUDE.md': _, ...repo } = wiredRepo
  assert.deepEqual(auditWiring({ ...repo, 'AGENTS.md': 'The standards are in CODING_STANDARDS.md.' }), [])
})

test('auditWiring flags a repo where neither AGENTS.md nor CLAUDE.md mentions the standards', () => {
  const { 'CLAUDE.md': _, ...repo } = wiredRepo
  assert.deepEqual(auditWiring({ ...repo, 'AGENTS.md': 'Project notes.' }), [
    'Workflow: AGENTS.md or CLAUDE.md points to CODING_STANDARDS.md',
  ])
})

test('auditWiring asks no CI review of a repo that opts out with agentConfig.ciReview false, unless it is public', () => {
  const { '.github/workflows/pr-review.yml': _, ...repo } = wiredRepo
  const pkg = JSON.parse(repo['package.json'])
  repo['package.json'] = JSON.stringify({ ...pkg, agentConfig: { ...pkg.agentConfig, ciReview: false } })
  assert.deepEqual(auditWiring(repo, 'private'), [])
  assert.deepEqual(auditWiring(repo, null), [])
  assert.deepEqual(auditWiring(repo, 'public'), ['Workflow: a workflow calls k-b3r/agent-config pr-review.yml'])
})

// End to end: `repo-checks audit` reads only some tracked files, so a map built by hand cannot show a file it never reads.
function committedRepo(files) {
  const repo = mkdtempSync(join(tmpdir(), 'audit-'))
  const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { stdio: 'ignore' })
  git('init', '-q', '-b', 'main')
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(repo, path, '..'), { recursive: true })
    writeFileSync(join(repo, path), text)
  }
  git('add', '-A')
  git('commit', '-qm', 'wire')
  return repo
}

test('repo-checks audit passes a repo whose only standards pointer is in AGENTS.md', () => {
  const { 'CLAUDE.md': _, ...files } = wiredRepo
  const { code, out } = repoChecksIn(committedRepo({ ...files, 'AGENTS.md': 'Standards: CODING_STANDARDS.md' }), 'audit')
  assert.equal(code, 0, out)
  assert.match(out, /every shared check is wired/)
})

test('repo-checks audit in CI reads REPO_VISIBILITY, so a public repo cannot opt out of the review without a gh token', () => {
  const { '.github/workflows/pr-review.yml': _, ...files } = wiredRepo
  const pkg = JSON.parse(files['package.json'])
  files['package.json'] = JSON.stringify({ ...pkg, agentConfig: { ...pkg.agentConfig, ciReview: false } })
  process.env.REPO_VISIBILITY = 'public'
  try {
    const { code, out } = repoChecksIn(committedRepo(files), 'audit')
    assert.equal(code, 1, out)
    assert.match(out, /pr-review\.yml/)
  } finally {
    delete process.env.REPO_VISIBILITY
  }
})

test('repo-checks audit flags a repo whose AGENTS.md does not mention the standards and has no CLAUDE.md', () => {
  const { 'CLAUDE.md': _, ...files } = wiredRepo
  const { code, out } = repoChecksIn(committedRepo({ ...files, 'AGENTS.md': 'Project notes.' }), 'audit')
  assert.equal(code, 1, out)
  assert.match(out, /AGENTS\.md or CLAUDE\.md points to CODING_STANDARDS\.md/)
})

test('auditWiring requires an ADR and its README unless agentConfig.adr is false, naming the opt out', () => {
  const { 'docs/adr/README.md': _, 'docs/adr/0001-fit.md': __, ...repo } = wiredRepo
  const missingBoth = auditWiring(repo)
  assert.equal(missingBoth.length, 1)
  assert.match(missingBoth[0], /^Architecture:/)
  assert.match(missingBoth[0], /agentConfig\.adr/)
  assert.match(auditWiring({ ...repo, 'docs/adr/README.md': '' })[0], /agentConfig\.adr/)
  assert.match(auditWiring({ ...repo, 'docs/adr/0001-fit.md': '' })[0], /agentConfig\.adr/)
})

test('auditWiring accepts a work repo with agentConfig.adr false and a CONTEXT.md ## Architecture section', () => {
  const { 'docs/adr/README.md': _, 'docs/adr/0001-fit.md': __, ...rest } = wiredRepo
  const pkg = JSON.parse(rest['package.json'])
  pkg.agentConfig.adr = false
  assert.deepEqual(auditWiring({ ...rest, 'package.json': JSON.stringify(pkg) }), [])
})

test('auditWiring flags agentConfig.adr false without a CONTEXT.md ## Architecture section', () => {
  const { 'docs/adr/README.md': _, 'docs/adr/0001-fit.md': __, 'CONTEXT.md': ___, ...rest } = wiredRepo
  const pkg = JSON.parse(rest['package.json'])
  pkg.agentConfig.adr = false
  assert.deepEqual(auditWiring({ ...rest, 'package.json': JSON.stringify(pkg) }), [
    'Architecture: CONTEXT.md needs an "## Architecture" section when agentConfig.adr is false',
  ])
})

test('auditWiring flags a repo without a pull request template', () => {
  const { '.github/pull_request_template.md': _, ...repo } = wiredRepo
  assert.deepEqual(auditWiring(repo), ['Workflow: .github/pull_request_template.md gives PR bodies their sections'])
})

test('auditWiring accepts the template in docs/ or the repo root', () => {
  const { '.github/pull_request_template.md': _, ...repo } = wiredRepo
  assert.deepEqual(auditWiring({ ...repo, 'docs/pull_request_template.md': '' }), [])
})

test('auditWiring accepts env templates like .env.local.example', () => {
  assert.deepEqual(auditWiring({ ...wiredRepo, 'dashboard/.env.local.example': 'API_URL=' }), [])
})

test('auditWiring flags a review caller that cannot take /approve comments', () => {
  const repo = { ...wiredRepo, '.github/workflows/pr-review.yml': 'uses: k-b3r/agent-config/.github/workflows/pr-review.yml@main' }
  assert.deepEqual(auditWiring(repo), ['Workflow: pr-review caller triggers on issue_comment (for /approve)'])
})

test('writeAllWorkflows flags a workflow that grants write-all and ignores commented or scoped permissions', () => {
  const files = [
    { path: '.github/workflows/ci.yml', text: 'name: ci\npermissions: write-all\njobs: {}\n' },
    { path: '.github/workflows/ok.yml', text: 'permissions:\n  contents: read\n' },
    { path: '.github/workflows/note.yml', text: '# permissions: write-all was too broad\npermissions:\n  contents: read\n' },
    { path: 'docs/ci.yml', text: 'permissions: write-all\n' },
  ]
  assert.deepEqual(writeAllWorkflows(files), ['.github/workflows/ci.yml'])
})

const numstat = (...rows) => rows.join('\0') + '\0'

test('parseNumstat reads added and deleted counts, takes the new path of a rename, and counts binary files as 0', () => {
  const output = numstat('10\t2\tsrc/a.ts', '-\t-\tlogo.png', '0\t0\t', 'src/old.ts', 'src/new.ts')
  assert.deepEqual(parseNumstat(output), [
    { path: 'src/a.ts', changed: 12 },
    { path: 'logo.png', changed: 0 },
    { path: 'src/new.ts', changed: 0 },
  ])
})

test('diffSize sums added and deleted lines, skipping lockfiles and generated paths', () => {
  const entries = [
    { path: 'src/a.ts', changed: 120 },
    { path: 'src/a.test.ts', changed: 80 },
    { path: 'pnpm-lock.yaml', changed: 900 },
    { path: 'drizzle/0001_init.sql', changed: 300 },
  ]
  const size = diffSize(entries, { generatedPaths: ['drizzle/**'], maxDiffLines: 500 })
  assert.equal(size.lines, 200)
  assert.deepEqual(size.largest, ['src/a.ts (120)', 'src/a.test.ts (80)'])
})

test('diffSize names the three largest files so the split is easy to plan', () => {
  const entries = ['a', 'b', 'c', 'd'].map((name, i) => ({ path: `src/${name}.ts`, changed: (i + 1) * 10 }))
  assert.deepEqual(diffSize(entries, { generatedPaths: [], maxDiffLines: 5 }).largest, [
    'src/d.ts (40)',
    'src/c.ts (30)',
    'src/b.ts (20)',
  ])
})

const ESC = String.fromCharCode(27)
const colored = (code, text) => `${ESC}[${code}m${text}${ESC}[m`

test('movedLinesByFile counts lines git colored as moved, per file, and ignores plain and header lines', () => {
  const patch = [
    colored('1', 'diff --git src/a.ts src/a.ts'),
    colored('1', '--- src/a.ts'),
    colored('1', '+++ src/a.ts'),
    colored('36', '@@ -1,3 +0,0 @@'),
    colored('1;35', '-moved one'),
    colored('1;35', '-moved two'),
    colored('31', '-really gone'),
    colored('1', 'diff --git src/b.ts src/b.ts'),
    colored('1', '--- /dev/null'),
    colored('1', '+++ src/b.ts'),
    colored('1;36', '+moved one'),
    colored('1;36', '+moved two'),
    colored('32', '+brand new'),
  ].join('\n')
  assert.deepEqual([...movedLinesByFile(patch)], [['src/a.ts', 2], ['src/b.ts', 2]])
})

test('movedLinesByFile credits a deleted file, and keeps names with spaces', () => {
  const patch = [
    colored('1', '--- docs/old notes.md\t'),
    colored('1', '+++ /dev/null'),
    colored('1;35', '-moved'),
  ].join('\n')
  assert.deepEqual([...movedLinesByFile(patch)], [['docs/old notes.md', 1]])
})

test('diffSize leaves moved lines out of a file and out of the largest-file list', () => {
  const entries = [
    { path: 'src/store.ts', changed: 300 },
    { path: 'src/old.ts', changed: 280 },
  ]
  const moved = new Map([['src/store.ts', 250], ['src/old.ts', 260]])
  const size = diffSize(entries, { generatedPaths: [] }, moved)
  assert.equal(size.lines, 70)
  assert.deepEqual(size.largest, ['src/store.ts (50)', 'src/old.ts (20)'])
})

// Runs the CLI with the given args in a repo and returns its exit code and output.
function repoChecksIn(repo, ...args) {
  const script = fileURLToPath(new URL('./repo-checks.mjs', import.meta.url))
  try {
    return { code: 0, out: execFileSync('node', [script, ...args], { cwd: repo, encoding: 'utf8' }) }
  } catch (error) {
    return { code: error.status, out: `${error.stdout}${error.stderr}` }
  }
}

// End to end through git: a block moved between files must not count, new code must.
function repoWithMove(extraNewLines) {
  const repo = mkdtempSync(join(tmpdir(), 'diff-size-'))
  const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { stdio: 'ignore' })
  const block = Array.from({ length: 60 }, (_, i) => `export const value${i} = computeSomething(${i}, 'label-${i}')`)
  mkdirSync(join(repo, 'src'))
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ agentConfig: { maxDiffLines: 50 } }))
  writeFileSync(join(repo, 'src/a.ts'), `${block.join('\n')}\n`)
  git('init', '-q', '-b', 'main')
  git('add', '-A')
  git('commit', '-qm', 'base')
  git('checkout', '-qb', 'feature')
  writeFileSync(join(repo, 'src/a.ts'), 'export {}\n')
  const added = Array.from({ length: extraNewLines }, (_, i) => `export const extra${i} = brandNewBehavior(${i})`)
  writeFileSync(join(repo, 'src/b.ts'), `${[...block, ...added].join('\n')}\n`)
  git('add', '-A')
  git('commit', '-qm', 'move block')
  return repo
}

test('repo-checks diff-size passes a PR that only moves a block between files, however big the move', () => {
  const { code, out } = repoChecksIn(repoWithMove(0), 'diff-size', 'main')
  assert.equal(code, 0, out)
  assert.match(out, /moved/)
})

test('repo-checks diff-size still fails once new lines beyond the limit ride along with the move', () => {
  const { code, out } = repoChecksIn(repoWithMove(60), 'diff-size', 'main')
  assert.equal(code, 1, out)
  assert.match(out, /limit 50/)
})

// A feature branch with one commit carrying the given subject, as a PR would.
function repoWithCommitSubject(subject) {
  const repo = mkdtempSync(join(tmpdir(), 'commits-'))
  const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { stdio: 'ignore' })
  writeFileSync(join(repo, 'package.json'), '{}')
  git('init', '-q', '-b', 'main')
  git('add', '-A')
  git('commit', '-qm', 'base')
  git('checkout', '-qb', 'feature')
  git('commit', '-q', '--allow-empty', '-m', subject)
  return repo
}

test('repo-checks commits tells the author to reword or squash a web-editor commit with a capitalized subject', () => {
  const { code, out } = repoChecksIn(repoWithCommitSubject('Update README.md'), 'commits', 'main')
  assert.equal(code, 1, out)
  assert.match(out, /Update README\.md: subject must start lowercase/)
  assert.match(out, /reword the commit/)
  assert.match(out, /squash the PR/)
})

test('repo-checks commits prints no hint when every commit subject passes', () => {
  const { code, out } = repoChecksIn(repoWithCommitSubject('update README.md'), 'commits', 'main')
  assert.equal(code, 0, out)
  assert.doesNotMatch(out, /hint/)
})

const nameStatus = (...tokens) => tokens.join('\0') + '\0'

test('changedContractTests flags modified, deleted and renamed contract tests but lets new ones through', () => {
  const output = nameStatus(
    'A', 'src/a/a.contract.test.ts',
    'M', 'src/b/b.contract.test.ts',
    'D', 'src/c/c.contract.test.ts',
    'R100', 'src/d/d.contract.test.ts', 'src/d/e.contract.test.ts',
    'M', 'src/f/f.test.ts',
    'M', 'src/g/g.ts',
  )
  assert.deepEqual(changedContractTests(output), [
    'M src/b/b.contract.test.ts',
    'D src/c/c.contract.test.ts',
    'R src/d/d.contract.test.ts',
  ])
})

test('changedContractTests ignores a diff with no contract tests', () => {
  assert.deepEqual(changedContractTests(nameStatus('M', 'src/a.ts', 'A', 'src/a.test.ts')), [])
})

test('mutationTargets lists added, modified and renamed source files under the mutation globs, never tests', () => {
  const output = nameStatus(
    'M', 'src/modules/pricing/domain/clean-median.ts',
    'A', 'src/modules/pricing/domain/clean-median.contract.test.ts',
    'A', 'src/modules/catalog/domain/merge.ts',
    'R100', 'src/modules/catalog/domain/old.ts', 'src/modules/catalog/domain/new.ts',
    'D', 'src/modules/catalog/domain/gone.ts',
    'M', 'src/modules/catalog/store/products.ts',
  )
  assert.deepEqual(mutationTargets(output, ['src/modules/*/domain/**']), [
    'src/modules/pricing/domain/clean-median.ts',
    'src/modules/catalog/domain/merge.ts',
    'src/modules/catalog/domain/new.ts',
  ])
})

test('misplacedTests accepts a contract test beside its module and flags one without a module', () => {
  assert.deepEqual(misplacedTests(['src/a.ts', 'src/a.contract.test.ts']), [])
  assert.deepEqual(misplacedTests(['src/a.contract.test.ts']), [
    'src/a.contract.test.ts: unit test has no sibling module (expected src/a.ts)',
  ])
})

test('untestedModules counts a contract test as the module test', () => {
  const paths = ['src/a.ts', 'src/a.contract.test.ts', 'src/b.ts']
  assert.deepEqual(untestedModules(paths, { sourceDirs: ['src'], untestedExempt: [] }), ['src/b.ts'])
})

const SKIP_PATTERNS = ['\\.skip\\(', '\\.only\\(', '\\bxit\\(', '\\bxdescribe\\(']

const patchOf = (path, ...lines) => `+++ ${path}\n@@ -1,0 +1,${lines.length} @@\n${lines.map((line) => `+${line}`).join('\n')}\n`

test('skippedTestLines flags added skip and only calls in test files, with path and line', () => {
  const patch = [
    patchOf('src/a.test.ts', "it.skip('x', () => {})", "describe.only('y', () => {})", "xit('z', () => {})", 'xdescribe("w", () => {})'),
    patchOf('src/b.spec.tsx', "test.skip('x', () => {})"),
    patchOf('src/c.contract.test.ts', "it.only('x', () => {})"),
  ].join('')
  assert.deepEqual(
    skippedTestLines(patch, SKIP_PATTERNS).map((found) => found.slice(0, found.indexOf(' '))),
    ['src/a.test.ts:1:', 'src/a.test.ts:2:', 'src/a.test.ts:3:', 'src/a.test.ts:4:', 'src/b.spec.tsx:1:', 'src/c.contract.test.ts:1:'],
  )
})

test('skippedTestLines lets todo tests, non-test files and removed lines through', () => {
  const patch = [
    patchOf('src/a.test.ts', "it.todo('x')", "test.todo('y')"),
    patchOf('src/helper.ts', "it.skip('x', () => {})"),
    '+++ src/d.test.ts\n@@ -1,1 +0,0 @@\n-it.skip(\'x\', () => {})\n',
  ].join('')
  assert.deepEqual(skippedTestLines(patch, SKIP_PATTERNS), [])
})

test('skippedTestLines ignores a skip line the diff also removes, as when it moves or is re-indented', () => {
  const patch = '+++ src/a.test.ts\n@@ -1,1 +0,0 @@\n-it.skip(\'x\', () => {})\n+++ src/b.test.ts\n@@ -0,0 +1,1 @@\n+  it.skip(\'x\', () => {})\n'
  assert.deepEqual(skippedTestLines(patch, SKIP_PATTERNS), [])
})

// A feature branch where one commit adds the given test-file lines to a base that already skips one test.
function repoWithTestLines(...added) {
  const repo = mkdtempSync(join(tmpdir(), 'skip-only-'))
  const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { stdio: 'ignore' })
  writeFileSync(join(repo, 'package.json'), '{}')
  writeFileSync(join(repo, 'a.test.ts'), "it.skip('old', () => {})\n")
  git('init', '-q', '-b', 'main')
  git('add', '-A')
  git('commit', '-qm', 'base')
  git('checkout', '-qb', 'feature')
  writeFileSync(join(repo, 'a.test.ts'), `it.skip('old', () => {})\n${added.join('\n')}\n`)
  git('add', '-A')
  git('commit', '-qm', 'add tests')
  return repo
}

test('repo-checks skip-only fails a PR that adds an it.skip and names the line', () => {
  const { code, out } = repoChecksIn(repoWithTestLines("it.skip('new', () => {})"), 'skip-only', 'main')
  assert.equal(code, 1, out)
  assert.match(out, /a\.test\.ts:2:/)
})

test('repo-checks skip-only passes a PR that adds an it.todo and leaves an old skip alone', () => {
  const { code, out } = repoChecksIn(repoWithTestLines("it.todo('new')"), 'skip-only', 'main')
  assert.equal(code, 0, out)
})

test('repo-checks skip-only reads agentConfig.skipPatterns and runs inside all', () => {
  const repo = repoWithTestLines("it.skip('new', () => {})")
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ agentConfig: { skipPatterns: ['\\.only\\('] } }))
  assert.equal(repoChecksIn(repo, 'skip-only', 'main').code, 0)
  writeFileSync(join(repo, 'package.json'), '{}')
  assert.match(repoChecksIn(repo, 'all', 'main').out, /skip-only:/)
})

const GIT_VARS = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_PREFIX', 'GIT_NAMESPACE']
const CLEARING_SETUP = `${GIT_VARS.map((name) => `delete process.env.${name}`).join('\n')}\n`
const GIT_TEST = "import { execFileSync } from 'node:child_process'\nexecFileSync('git', ['-C', dir, 'init'])\n"

test('setupFilesOf reads setupFiles given as a list or a single string', () => {
  assert.deepEqual(setupFilesOf("test: { setupFiles: ['./tests/setup/a.ts', \"b.ts\"] }"), ['./tests/setup/a.ts', 'b.ts'])
  assert.deepEqual(setupFilesOf("test: { setupFiles: './a.ts' }"), ['./a.ts'])
  assert.deepEqual(setupFilesOf('test: { globals: true }'), [])
})

test('gitEnvProblems flags a test that runs git when no vitest config wires a git-variable clearing setup file', () => {
  const tests = [{ path: 'src/repo.test.ts', text: GIT_TEST }]
  assert.match(gitEnvProblems(tests, [])[0], /src\/repo\.test\.ts/)
  const unwired = [{ path: 'vitest.config.ts', text: 'export default {}', setups: [] }]
  const problems = gitEnvProblems(tests, unwired)
  assert.equal(problems.length, 1)
  assert.match(problems[0], /vitest\.config\.ts/)
})

test('gitEnvProblems names the config that lacks the setup file when another one has it', () => {
  const tests = [{ path: 'src/repo.test.ts', text: GIT_TEST }]
  const configs = [
    { path: 'vitest.config.ts', text: '', setups: [{ path: 'tests/setup/clear-git-env.ts', text: CLEARING_SETUP }] },
    { path: 'vitest.integration.config.ts', text: '', setups: [] },
  ]
  const problems = gitEnvProblems(tests, configs)
  assert.equal(problems.length, 1)
  assert.match(problems[0], /vitest\.integration\.config\.ts/)
})

test('gitEnvProblems passes a repo whose every vitest config wires a setup file that clears all the variables', () => {
  const tests = [
    { path: 'src/repo.test.ts', text: GIT_TEST },
    { path: 'tests/integration/helpers.ts', text: "spawnSync('git', ['status'])" },
  ]
  const setups = [{ path: 'tests/setup/clear-git-env.ts', text: CLEARING_SETUP }]
  const configs = [{ path: 'vitest.config.ts', text: '', setups }, { path: 'vitest.integration.config.ts', text: '', setups }]
  assert.deepEqual(gitEnvProblems(tests, configs), [])
})

test('gitEnvProblems rejects a setup file that clears only some variables, and ignores git named in comments', () => {
  const tests = [{ path: 'src/repo.test.ts', text: GIT_TEST }]
  const partial = [{ path: 'vitest.config.ts', text: '', setups: [{ path: 's.ts', text: 'delete process.env.GIT_DIR\n// GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES GIT_PREFIX GIT_NAMESPACE' }] }]
  assert.match(gitEnvProblems(tests, partial)[0], /GIT_WORK_TREE/)
  assert.deepEqual(gitEnvProblems([{ path: 'src/a.test.ts', text: "// execFileSync('git', [])\nit('x', () => {})" }], []), [])
})

test('gitEnvProblems does not look at tests that never call git', () => {
  assert.deepEqual(gitEnvProblems([{ path: 'src/a.test.ts', text: "execFileSync('node', ['x'])" }], []), [])
})

// A repo whose tests call git, with the given vitest config and setup file contents.
function repoWithGitTest({ setup } = {}) {
  const repo = mkdtempSync(join(tmpdir(), 'git-test-env-'))
  const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { stdio: 'ignore' })
  mkdirSync(join(repo, 'src'))
  mkdirSync(join(repo, 'tests/setup'), { recursive: true })
  writeFileSync(join(repo, 'package.json'), '{}')
  writeFileSync(join(repo, 'src/repo.test.ts'), GIT_TEST)
  writeFileSync(join(repo, 'vitest.config.ts'), `export default { test: { ${setup ? "setupFiles: ['./tests/setup/clear-git-env.ts']" : ''} } }\n`)
  if (setup) writeFileSync(join(repo, 'tests/setup/clear-git-env.ts'), setup)
  git('init', '-q', '-b', 'main')
  git('add', '-A')
  git('commit', '-qm', 'base')
  return repo
}

test('repo-checks git-test-env fails a repo whose tests call git without the setup file', () => {
  const { code, out } = repoChecksIn(repoWithGitTest(), 'git-test-env')
  assert.equal(code, 1, out)
  assert.match(out, /src\/repo\.test\.ts/)
})

test('repo-checks git-test-env passes a repo with the setup file wired, and runs inside all', () => {
  const repo = repoWithGitTest({ setup: CLEARING_SETUP })
  assert.equal(repoChecksIn(repo, 'git-test-env').code, 0)
  assert.match(repoChecksIn(repo, 'all', 'main').out, /git-test-env:/)
})

const file = (status, ...paths) => ({ status, paths })
const TIER_DEFAULTS = { claudeReviewPaths: ['src/modules/*/domain/**', 'src/modules/*/store.ts'], migrationPaths: ['**/migrations/**', '**/*.sql'] }

test('addedLines reads the added lines of a -U0 patch with their paths and skips deletions', () => {
  const patch = [
    '--- src/a.ts', '+++ src/a.ts', '@@ -1,1 +1,2 @@', '-old line', '+new line', '+another',
    '--- src/gone.ts', '+++ /dev/null', '@@ -1,1 +0,0 @@', '-deleted',
  ].join('\n')
  assert.deepEqual(addedLines(patch), [{ path: 'src/a.ts', text: 'new line' }, { path: 'src/a.ts', text: 'another' }])
})

test('tickedRiskBoxes returns the risk boxes a PR body ticked and ignores unticked ones', () => {
  const body = ['## Risks', '- [x] Touches money or payments', '- [ ] Touches auth or permissions', '- [x] Touches infra, CI or secrets', '- [x] Something else'].join('\n')
  assert.deepEqual(tickedRiskBoxes(body), ['Touches money or payments', 'Touches infra, CI or secrets'])
})

test('tickedRiskBoxes reads a body with CRLF line ends, as GitHub sends it', () => {
  assert.deepEqual(tickedRiskBoxes('## Risks\r\n- [x] Touches money or payments\r\n'), ['Touches money or payments'])
})

test('reviewTier sends a docs and test change to the cheap reviewer', () => {
  const files = [file('M', 'docs/guide.md'), file('A', 'src/modules/pricing/index.test.ts'), file('M', 'src/server/routes/pricing.ts')]
  assert.equal(reviewTier({ files, config: TIER_DEFAULTS }).tier, 'deepseek')
})

const BASE_FILES = ['package.json', 'docs/guide.md', 'src/modules/pricing/domain/discount.ts', 'src/modules/pricing/app/run.ts', 'src/modules/pricing/index.ts', 'src/web/card.tsx', 'src/web/list.tsx', 'src/web/theme.css', 'src/jobs/report.ts', 'src/modules/pricing/prompts/system.md']
// One changed file as review-tier reads it from git: status, path(s), modes and changed lines.
const changedFile = (status, path, extra = {}) => ({ status, paths: [path], oldMode: status === 'A' ? '000000' : '100644', newMode: '100644', changed: 4, ...extra })
const tierOf = (files, extra = {}) => reviewTier({ files, config: TIER_DEFAULTS, baseConfig: TIER_DEFAULTS, baseFiles: BASE_FILES, ...extra })
const needsNoReview = (files, extra) => assert.equal(tierOf(files, extra).tier, 'none', JSON.stringify(tierOf(files, extra).reasons))
const needsReview = (files, why, extra) => {
  const { tier, reasons } = tierOf(files, extra)
  assert.equal(tier, 'deepseek', JSON.stringify(reasons))
  assert.match(reasons.join('\n'), why)
}

test('reviewTier asks no review for prose docs, images and styling, new or changed', () => {
  for (const path of ['docs/guide.md', 'README.md', 'src/modules/pricing/README.md', 'docs/pic.png', 'docs/notes.txt', 'docs/flow.svg', 'public/logo.webp', 'src/web/theme.css', 'src/web/main.scss']) {
    needsNoReview([changedFile('M', path)])
  }
  needsNoReview([changedFile('A', 'docs/new.md'), changedFile('A', 'src/web/new.css')])
  needsNoReview([changedFile('R', 'docs/new-name.md', { paths: ['docs/old.md', 'docs/new-name.md'] })])
})

test('reviewTier reviews markdown that steers agents or records decisions, and a new module README', () => {
  for (const path of ['CODING_STANDARDS.md', 'AGENTS.md', 'sub/CLAUDE.md', 'REVIEW.md', 'CONTEXT.md', 'TOOLS.md', 'docs/adr/0001-x.md', '.github/pull_request_template.md', 'docs/pull_request_template.md', 'skills/a/SKILL.md', 'standards/design.md', 'languages/go.md', '.claude/commands/x.md', '.pi/a.md', '.agents/a.md', 'src/modules/pricing/prompts/system.md']) {
    needsReview([changedFile('M', path)], /steers agents/)
  }
  needsReview([changedFile('A', 'src/modules/pricing/README.md')], /new module README/)
  needsReview([changedFile('A', 'src/modules/fees/notes.md')], /new directory/)
})

test('reviewTier asks no review for a small change to code outside the core list, up to the line cap', () => {
  needsNoReview([changedFile('M', 'src/web/card.tsx', { changed: 30 }), changedFile('M', 'src/web/list.tsx', { changed: 30 })])
  needsReview([changedFile('M', 'src/web/card.tsx', { changed: 31 }), changedFile('M', 'src/web/list.tsx', { changed: 30 })], /61 changed code lines/)
  needsReview([changedFile('M', 'src/web/card.tsx', { changed: 0 })], /no countable lines/)
  needsReview([changedFile('M', 'src/web/card.tsx', { changed: undefined })], /no countable lines/)
})

test('reviewTier reviews a small code change when the core list matches no file at the base', () => {
  const files = [changedFile('M', 'src/web/card.tsx')]
  needsReview(files, /matches no file/, { baseFiles: ['src/web/card.tsx'] })
  // Naming a core list in the PR itself does not open the small-change class.
  needsReview(files, /matches no file/, { baseFiles: ['src/web/card.tsx', 'src/web/list.tsx'], config: { claudeReviewPaths: ['src/web/list.tsx'] } })
})

test('reviewTier asks no review for a new code file within the small-change limit', () => {
  needsNoReview([changedFile('A', 'src/web/new.ts', { changed: 60 })])
  needsReview([changedFile('A', 'src/web/new.ts', { changed: 40 }), changedFile('M', 'src/web/card.tsx', { changed: 21 })], /61 changed/)
  needsReview([changedFile('A', 'src/web/store.ts')], /config, entry/)
  needsReview([changedFile('A', 'src/modules/fees/run.ts')], /new directory/)
  needsReview([changedFile('A', 'src/web/new.ts')], /matches no file/, { baseFiles: ['src/web/card.tsx'] })
})

test('reviewTier reviews a small code change that adds a package import', () => {
  const path = 'src/web/card.tsx'
  const lines = (...texts) => texts.map((text) => ({ path, text }))
  const added = (text) => ({ addedLines: lines(text) })
  for (const text of [
    "import x from 'pkg'",
    'import "pkg"',
    "import 'pkg'",
    "import type { T } from 'pkg'",
    "export { x } from 'pkg'",
    "} from 'pkg'",
    "const x = require('pkg')",
    "const x = await import('pkg')",
    "const x = require(`pkg`)",
    "const x = await import(`pkg`)",
    "const x = await import(`@/lib/x`)",
    'const x = require(`lodash/${name}`)',
    'const x = await import(`@scope/plugin-${name}`)',
    "const [a, b] = await Promise.all([import('./local'), import('pkg')])",
    "const [a, b] = require('./a'), require('pkg')",
    "import fs from 'node:fs'",
    "import { a } from '@/lib/x'",
  ]) {
    needsReview([changedFile('M', path)], /adds a package import/, added(text))
  }
  for (const text of ["import x from './x'", 'import "../shared"', 'import "/abs/mod"', 'const x = require(`./x`)', 'const x = await import(`../shared`)']) {
    needsNoReview([changedFile('M', path)], added(text))
  }
  needsNoReview([changedFile('M', path)], { removedLines: lines("  import x from 'pkg'"), addedLines: lines("    import x from 'pkg'") })
  const testPath = 'src/web/new.test.ts'
  const testLines = ["import { describe, it, expect } from 'vitest'", "import { make } from './make'"].map((text) => ({ path: testPath, text }))
  needsNoReview([changedFile('A', testPath, { changed: 20 })], { addedLines: testLines })
})

test('reviewTier asks no review for a test that only proves more, however long', () => {
  const path = 'src/server/routes/a.test.ts'
  const lines = (...texts) => texts.map((text) => ({ path, text }))
  needsNoReview([changedFile('A', path, { changed: 400 })])
  needsNoReview([changedFile('M', path, { changed: 400 }), changedFile('M', 'src/web/card.tsx', { changed: 60 })])
  // Moved or re-indented assertions come back equal; other removed lines are not assertions.
  needsNoReview([changedFile('M', path)], { removedLines: lines("  expect(a).toBe(1)", 'const dir = tmp()'), addedLines: lines("    expect(a).toBe(1)") })
  for (const gone of ["expect(a).toBe(1)", "it('saves', async () => {", "assert.equal(a, 1)", 'test.each(rows)(', "describe('x', () => {", '    .toEqual(rows)']) {
    needsReview([changedFile('M', path)], /removes or changes/, { removedLines: lines(gone), addedLines: lines('expect(a).toBe(2)') })
  }
  needsReview([changedFile('M', path)], /removes or changes/, { removedLines: lines('expect(a).toBe(1)', 'expect(a).toBe(1)'), addedLines: lines('expect(a).toBe(1)') })
  for (const text of ["it.skip('x', f)", "describe.only('x', f)", "xit('x', f)", "test.skipIf(ci)('x', f)"]) {
    needsReview([changedFile('M', path)], /skips or isolates/, { addedLines: lines(text) })
  }
  needsReview([changedFile('A', 'src/web/a.contract.test.ts')], /contract test/)
  assert.equal(tierOf([changedFile('D', path)]).tier, 'claude')
})

test('reviewTier reviews an added test line that may stop its assertions running', () => {
  const path = 'src/server/routes/a.test.ts'
  const lines = (...texts) => texts.map((text) => ({ path, text }))
  for (const text of [
    'return',
    '  return;',
    'if (!db) return',
    '  if (x) return;',
    'else return',
    '  { return }',
    'return // why',
    'return /* why */',
    'return undefined',
    '  if (!db) return undefined;',
    'return void 0',
    'process.exit(0)',
    '  process.exit(1)',
    '/* disabled below',
    '/**',
    '  /* start',
  ]) {
    needsReview([changedFile('M', path)], /may stop a test from running its assertions/, { addedLines: lines(text) })
  }
  for (const text of ['  return makeRow(x)', 'returnValue = 1', 'const v = obj.return', 'const v = obj?.return']) {
    needsNoReview([changedFile('M', path)], { addedLines: lines(text) })
  }
  needsNoReview([changedFile('M', path)], { removedLines: lines('  return;'), addedLines: lines('return;') })
  needsNoReview([changedFile('M', path)], { addedLines: lines('/* note */ expect(a).toBe(1)', 'const glob = \'src/**\'', 'const s = "/* not a comment"', '// return early when ...') })
})

test('reviewTier takes CONTEXT.md for prose while its Architecture section stays as it was', () => {
  needsNoReview([changedFile('M', 'CONTEXT.md')], { keptArchitecture: ['CONTEXT.md'] })
  needsReview([changedFile('M', 'CONTEXT.md')], /steers agents/)
  const doc = (arch, rest) => `# X\n\n## Architecture\n\n${arch}\n\n### Tiers\nlow\n\n## Terms\n${rest}\n`
  assert.equal(architectureOf(doc('monolith', 'a')), architectureOf(doc('monolith', 'b')))
  assert.notEqual(architectureOf(doc('monolith', 'a')), architectureOf(doc('services', 'a')))
  assert.equal(architectureOf('## Terms\nx\n'), architectureOf(''))
})

test('reviewTier reviews renamed, copied, config, entry, contract, storage, CI and test support code', () => {
  const cases = [
    [changedFile('R', 'src/web/b.ts', { paths: ['src/web/a.ts', 'src/web/b.ts'] }), /renamed or copied/],
    [changedFile('C', 'src/web/b.ts', { paths: ['src/web/a.ts', 'src/web/b.ts'] }), /renamed or copied/],
    [changedFile('M', 'tests/integration/a.ts'), /test support/],
  ]
  for (const path of ['eslint.config.js', '.dependency-cruiser.cjs', 'hooks/guard.mjs', 'scripts/deploy.mjs', 'src/modules/pricing/index.ts', 'server/routes/a.ts', 'src/app/api/x/route.ts', 'src/db/client.ts', 'src/modules/x/store/q.ts', 'src/schema.ts', 'src/web/actions.ts', 'src/types.d.ts']) {
    cases.push([changedFile('M', path), /config, entry, contract, storage or CI|new directory/])
  }
  for (const [file, why] of cases) needsReview([file], why)
  needsReview([changedFile('M', 'src/jobs/report.ts')], /run by CI/, { ciText: '"report": "tsx src/jobs/report.ts"' })
})

test('reviewTier reviews any file type it cannot classify, and anything that is not a plain file', () => {
  for (const path of ['package.json', 'pnpm-lock.yaml', 'requirements.txt', '.github/workflows/ci.yml', 'lefthook.yml', 'install.sh', 'db/schema.prisma', 'docs/data.json', 'docs/tool.mjs.tmpl', 'Dockerfile', 'public/a.svg', 'docs/a.mdx']) {
    needsReview([changedFile('M', path)], /low-risk file type|config, entry|steers/)
  }
  needsReview([changedFile('M', 'docs/a.md', { oldMode: '100644', newMode: '120000' })], /regular file|mode/)
  needsReview([changedFile('M', 'src/web/card.tsx', { newMode: '100755' })], /mode/)
  needsReview([changedFile('A', 'vendor/lib', { newMode: '160000' })], /regular file/)
})

test('reviewTier reviews an added line that reaches the network, a process, the environment or a secret', () => {
  for (const text of ["await fetch(url)", "execSync('ls')", "import cp from 'node:child_process'", 'eval(code)', 'process.env.KEY', 'const apiKey = x', 'el.innerHTML = x', "@import url('https://x')"]) {
    needsReview([changedFile('M', 'src/web/card.tsx')], /network, process/, { addedLines: [{ path: 'src/web/card.tsx', text }] })
  }
  needsNoReview([changedFile('M', 'docs/guide.md')], { addedLines: [{ path: 'docs/guide.md', text: 'run `fetch()` with a token' }] })
  needsReview([changedFile('M', 'src/web/card.tsx')], /changes SQL/, { removedLines: [{ path: 'src/web/card.tsx', text: '  WHERE owner_id = $1' }] })
})

test('reviewTier gives a mixed PR the strictest answer among its files', () => {
  const doc = changedFile('M', 'docs/guide.md')
  assert.equal(tierOf([doc, changedFile('M', 'src/modules/pricing/domain/discount.ts')]).tier, 'claude')
  needsReview([doc, changedFile('A', 'src/web/new.sh')], /src\/web\/new\.sh/)
  needsReview([], /no changed files/)
})

test('reviewTier escalates on a PR body naming an ADR, a ticked box and labels, with CRLF line ends', () => {
  const files = [changedFile('M', 'docs/guide.md')]
  const crlf = (...lines) => lines.join('\r\n')
  needsReview(files, /names an ADR/, { body: crlf('## Decisions', '', 'ADR 0002: split, because', '', '## Verified', 'docs') })
  needsNoReview(files, { body: crlf('## Decisions', '<!-- `ADR 0011: ...` -->', 'none', '', '## Verified', 'no ADR here') })
  assert.equal(tierOf(files, { body: crlf('## Risks', '- [x] Touches money or payments', '') }).tier, 'claude')
  assert.equal(tierOf(files, { labels: ['review-opus'] }).tier, 'claude')
  needsReview(files, /agent-changes-requested/, { labels: ['agent-changes-requested'] })
})

test('reviewTier reads tier settings from the base too, so a PR cannot loosen its own review', () => {
  const baseConfig = { claudeReviewPaths: ['src/web/card.tsx'], reviewPaths: ['docs/**'], migrationPaths: ['db/**'] }
  const loosened = { claudeReviewPaths: [], reviewPaths: [], migrationPaths: [] }
  const run = (path, config = loosened) => reviewTier({ files: [changedFile('M', path)], config, baseConfig, baseFiles: BASE_FILES }).tier
  assert.equal(run('src/web/card.tsx'), 'claude')
  assert.equal(run('db/x.md'), 'claude')
  assert.equal(run('docs/guide.md'), 'deepseek')
  // The PR may add to what needs review.
  assert.equal(tierOf([changedFile('M', 'README.md')], { config: { ...TIER_DEFAULTS, reviewPaths: ['README.md'] } }).tier, 'deepseek')
})

test('reviewTier sends a deleted file, a migration and the business-logic paths to Claude with reasons', () => {
  const files = [file('D', 'src/legacy/old.ts'), file('A', 'db/migrations/0007_add_fee.sql'), file('M', 'src/modules/pricing/store.ts')]
  const { tier, reasons } = reviewTier({ files, config: TIER_DEFAULTS })
  assert.equal(tier, 'claude')
  assert.deepEqual(reasons, ['deletes src/legacy/old.ts', 'migration db/migrations/0007_add_fee.sql', 'business logic src/modules/pricing/store.ts'])
})

test('reviewTier sends an added destructive SQL statement to Claude, but not one quoted in a test or a doc', () => {
  const config = TIER_DEFAULTS
  const sql = [
    { path: 'src/modules/pricing/store.ts', text: "  await db.query('DELETE FROM prices WHERE day < $1', [cutoff])" },
    { path: 'src/modules/pricing/store.ts', text: "  await db.query('UPDATE prices SET amount = $1 WHERE id = $2', [amount, id])" },
    { path: 'src/modules/pricing/store.ts', text: "  await db.query('DROP TABLE prices')" },
    { path: 'src/modules/pricing/store.ts', text: '  // update the docs when this changes' },
  ]
  const files = [file('M', 'src/modules/pricing/store.ts')]
  const reasons = reviewTier({ files, addedLines: sql, config }).reasons
  assert.deepEqual(reasons, ['business logic src/modules/pricing/store.ts', 'irreversible write in src/modules/pricing/store.ts'])
  // Route the SQL outside the business-logic paths to see the SQL rule on its own.
  const elsewhere = [file('M', 'src/workers/sync/run.ts')]
  const workerSql = sql.map(({ text }) => ({ path: 'src/workers/sync/run.ts', text }))
  const onlySql = reviewTier({ files: elsewhere, addedLines: workerSql, config }).reasons
  assert.deepEqual(onlySql, ['irreversible write in src/workers/sync/run.ts'])
  const quoted = [{ path: 'src/workers/sync/run.test.ts', text: "  expect(sql).toBe('DELETE FROM prices')" }]
  assert.equal(reviewTier({ files: [file('M', 'src/workers/sync/run.test.ts')], addedLines: quoted, config }).tier, 'none')
})

test('reviewTier lets the PR body and the review-opus label escalate, never downgrade', () => {
  const files = [file('M', 'src/server/routes/pricing.ts')]
  const ticked = reviewTier({ files, body: '- [x] Touches money or payments', config: TIER_DEFAULTS })
  assert.equal(ticked.tier, 'claude')
  assert.deepEqual(ticked.reasons, ['PR body box: Touches money or payments'])
  assert.equal(reviewTier({ files, body: '- [ ] Touches money or payments', config: TIER_DEFAULTS }).tier, 'deepseek')
  assert.deepEqual(reviewTier({ files, labels: ['review-opus'], config: TIER_DEFAULTS }).reasons, ['label review-opus'])
  // No flag, no label, no path: a plain change stays cheap even when the body mentions risk.
  assert.equal(reviewTier({ files, body: 'this PR touches money', config: TIER_DEFAULTS }).tier, 'deepseek')
})

test('reviewTier reads the repo\'s own claudeReviewPaths and migrationPaths', () => {
  const files = [file('M', 'lib/billing.ts')]
  assert.equal(reviewTier({ files, config: { claudeReviewPaths: ['lib/billing.ts'] } }).tier, 'claude')
  assert.equal(reviewTier({ files, config: { claudeReviewPaths: ['src/**'] } }).tier, 'deepseek')
})

test('repo-checks review-tier prints deepseek for a plain PR and claude for a business-logic one, with reasons on stderr', () => {
  const repo = mkdtempSync(join(tmpdir(), 'review-tier-'))
  const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { stdio: 'ignore' })
  mkdirSync(join(repo, 'src/modules/pricing'), { recursive: true })
  mkdirSync(join(repo, 'docs'), { recursive: true })
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ agentConfig: { claudeReviewPaths: ['src/modules/*/domain/**'] } }))
  writeFileSync(join(repo, 'docs/a.md'), 'a\n')
  git('init', '-q', '-b', 'main')
  git('add', '-A')
  git('commit', '-qm', 'base')
  git('checkout', '-qb', 'feature')
  writeFileSync(join(repo, 'docs/a.md'), 'b\n')
  git('commit', '-qam', 'edit docs')
  const run = (base, env = {}) =>
    spawnSync('node', [fileURLToPath(new URL('./repo-checks.mjs', import.meta.url)), 'review-tier', base], { cwd: repo, encoding: 'utf8', env: { ...process.env, ...env } })
  const plain = run('main')
  assert.equal(plain.status, 0, plain.stderr)
  assert.equal(plain.stdout, 'none\n')
  assert.match(plain.stderr, /low-risk only: 1 prose/)
  assert.match(plain.stderr, /matches no tracked file/) // no domain file yet in this repo
  mkdirSync(join(repo, 'src/modules/pricing/domain'), { recursive: true })
  writeFileSync(join(repo, 'src/modules/pricing/domain/discount.ts'), 'export const x = 1\n')
  git('add', '-A')
  git('commit', '-qm', 'add discount')
  const risky = run('main')
  assert.equal(risky.status, 0, risky.stderr)
  assert.equal(risky.stdout, 'claude\n')
  assert.match(risky.stderr, /business logic src\/modules\/pricing\/domain\/discount\.ts/)
  // REVIEW_PR_LABELS is how the workflow passes the PR's labels to the classifier.
  writeFileSync(join(repo, 'docs/a.md'), 'c\n')
  git('commit', '-qam', 'edit docs again')
  const escalated = run('HEAD~1', { REVIEW_PR_LABELS: 'bug,review-opus' })
  assert.equal(escalated.stdout, 'claude\n')
  assert.match(escalated.stderr, /label review-opus/)
  // A glob list that matches nothing warns: a flat repo cannot silently send its logic to the cheap tier.
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ agentConfig: { claudeReviewPaths: ['lib/**'] } }))
  git('commit', '-qam', 'point the tier at a folder that does not exist')
  assert.match(run('HEAD~1').stderr, /matches no tracked file/)
})

test('checkCommitMessage flags attribution to any AI tool and the Assisted-by trailer', () => {
  const problem = 'no AI attribution (Co-Authored-By / Generated with)'
  for (const message of [
    'add x\n\nCo-Authored-By: GitHub Copilot <copilot@github.com>',
    'add x\n\nCo-authored-by: ChatGPT <noreply@openai.com>',
    'add x\n\nAssisted-by: DeepSeek',
    'add x\n\nGenerated by Gemini',
    'add x\n\n🤖 Generated with [Cursor](https://cursor.com)',
  ]) assert.deepEqual(checkCommitMessage(message), [problem], message)
  assert.deepEqual(checkCommitMessage('add x\n\nCo-authored-by: Jane Doe <jane@example.com>'), [])
  assert.deepEqual(checkCommitMessage('add the claude usage extension'), [])
})

test('protectionWarning warns only for a public repo known to be unprotected', () => {
  assert.match(protectionWarning('public', false), /branch protection/)
  assert.equal(protectionWarning('public', true), null)
  assert.equal(protectionWarning('public', null), null)
  assert.equal(protectionWarning('private', false), null)
  assert.equal(protectionWarning(null, null), null)
})

const validAdr = (title = 'Fit') => `# 0001: ${title}\n\nStatus: accepted\nDate: 2026-01-01\n\n## Context\nC.\n\n## Decision\nD.\n\n## Alternatives\nA.\n\n## Consequences\nN.\n`
const ADR_README = '# Decisions\n\n| # | Decision | Status |\n| --- | --- | --- |\n| [0001](0001-fit.md) | Fit | accepted |\n'

test('adrFileProblems passes well-formed ADRs linked from the README', () => {
  assert.deepEqual(adrFileProblems([{ path: 'docs/adr/0001-fit.md', text: validAdr() }], ADR_README), [])
})

test('adrFileProblems passes a repo with no docs/adr at all', () => {
  assert.deepEqual(adrFileProblems([], null), [])
})

test('adrFileProblems flags bad ADR names and duplicate numbers', () => {
  const files = [
    { path: 'docs/adr/1-bad.md', text: validAdr() },
    { path: 'docs/adr/0002-Bad_Name.md', text: validAdr() },
    { path: 'docs/adr/0001-fit.md', text: validAdr() },
    { path: 'docs/adr/0001-other.md', text: validAdr() },
  ]
  const problems = adrFileProblems(files, ADR_README)
  assert.ok(problems.some((p) => p.includes('docs/adr/1-bad.md') && p.includes('NNNN-title.md')))
  assert.ok(problems.some((p) => p.includes('docs/adr/0002-Bad_Name.md') && p.includes('NNNN-title.md')))
  assert.match(problems.join('\n'), /duplicate ADR number 0001/)
})

test('adrFileProblems flags a missing header Status or Date and a body Status line does not count', () => {
  const missingStatus = '# 0001: Fit\n\nDate: 2026-01-01\n\n## Context\nStatus: accepted\n\n## Decision\nD.\n\n## Alternatives\nA.\n\n## Consequences\nN.\n'
  const problems = adrFileProblems([{ path: 'docs/adr/0001-fit.md', text: missingStatus }], ADR_README)
  assert.match(problems.join('\n'), /0001-fit\.md: header needs a non-empty Status: line/)
  const missingDate = validAdr().replace('Date: 2026-01-01\n', 'Date:   \n')
  assert.match(adrFileProblems([{ path: 'docs/adr/0001-fit.md', text: missingDate }], ADR_README).join('\n'), /header needs a non-empty Date: line/)
})

test('adrFileProblems flags a missing or empty required section', () => {
  const emptyDecision = validAdr().replace('## Decision\nD.\n', '## Decision\n\n')
  const missingAlternatives = validAdr().replace('## Alternatives\nA.\n\n', '')
  assert.match(adrFileProblems([{ path: 'docs/adr/0001-fit.md', text: emptyDecision }], ADR_README).join('\n'), /missing a non-empty "## Decision" section/)
  assert.match(adrFileProblems([{ path: 'docs/adr/0001-fit.md', text: missingAlternatives }], ADR_README).join('\n'), /missing a non-empty "## Alternatives" section/)
})

test('adrFileProblems requires docs/adr/README.md and a link to every ADR', () => {
  const adrs = [{ path: 'docs/adr/0001-fit.md', text: validAdr() }]
  assert.deepEqual(adrFileProblems(adrs, null), ['docs/adr/README.md: missing ADR index (link every ADR file)'])
  assert.deepEqual(adrFileProblems(adrs, '# Decisions\n'), ['docs/adr/README.md: does not link 0001-fit.md'])
  assert.deepEqual(adrFileProblems(adrs, '# Decisions\n\n- [Fit](docs/adr/0001-fit.md)\n'), [])
})

test('adrHistoryProblems allows a header Status line change but not any other edit', () => {
  const base = [{ path: 'docs/adr/0001-fit.md', text: validAdr() }]
  const statusChange = [{ path: 'docs/adr/0001-fit.md', text: validAdr().replace('Status: accepted', 'Status: superseded') }]
  assert.deepEqual(adrHistoryProblems(base, statusChange), [])
  const bodyEdit = [{ path: 'docs/adr/0001-fit.md', text: validAdr().replace('D.', 'Different decision.') }]
  assert.match(adrHistoryProblems(base, bodyEdit).join('\n'), /0001-fit\.md: existing ADR changed beyond its header Status: line/)
  const bodyStatus = validAdr().replace('N.', 'Status: draft')
  const bodyStatusChange = bodyStatus.replace('Status: draft', 'Status: final')
  assert.match(
    adrHistoryProblems(
      [{ path: 'docs/adr/0001-fit.md', text: bodyStatus }],
      [{ path: 'docs/adr/0001-fit.md', text: bodyStatusChange }],
    ).join('\n'),
    /changed beyond its header Status: line/,
  )
})

test('adrHistoryProblems flags deleted and renamed ADRs and lets new ADRs be edited freely', () => {
  const base = [{ path: 'docs/adr/0001-fit.md', text: validAdr() }]
  assert.match(adrHistoryProblems(base, []).join('\n'), /0001-fit\.md: existing ADR is deleted or renamed/)
  assert.match(adrHistoryProblems(base, [{ path: 'docs/adr/0002-fit.md', text: validAdr() }]).join('\n'), /deleted or renamed/)
  assert.deepEqual(adrHistoryProblems([], base), [])
})

test('decisionProblems requires exact ## Decisions as none or ADR numbers that exist', () => {
  assert.match(decisionProblems('## Intent\nx', ['0001']).join('\n'), /missing "## Decisions" section/)
  assert.match(decisionProblems('## Agreed decisions\n\nADR 0001: x\n', ['0001']).join('\n'), /missing "## Decisions" section/)
  assert.deepEqual(decisionProblems('## Decisions\n\nnone\n', ['0001']), [])
  assert.deepEqual(decisionProblems('## Decisions\r\n\r\n- None.\r\n', ['0001']), [])
  assert.deepEqual(decisionProblems('## Decisions\n\nADR 0001: flat, because small\n', ['0001']), [])
  assert.match(decisionProblems('## Decisions\n\nADR 0009: x\n', ['0001']).join('\n'), /ADR 0009 is not in docs\/adr/)
  assert.match(decisionProblems('## Decisions\n\nADR 0001, 0009: x\n', ['0001']).join('\n'), /ADR 0009 is not in docs\/adr/)
  assert.match(decisionProblems('## Decisions\n\nADRs 0001 and 0009: x\n', ['0001']).join('\n'), /ADR 0009 is not in docs\/adr/)
  assert.match(decisionProblems('## Decisions\n\n<!-- guidance -->\n', ['0001']).join('\n'), /empty/)
  assert.match(decisionProblems('## Decisions\n\nSomething else\n', ['0001']).join('\n'), /must be "none" or name at least one "ADR NNNN"/)
})

// A repo with a base commit, then a feature branch to make PR commits on.
function adrTestRepo(files) {
  const repo = mkdtempSync(join(tmpdir(), 'adr-'))
  const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { stdio: 'ignore' })
  const write = (path, text) => {
    mkdirSync(join(repo, path, '..'), { recursive: true })
    writeFileSync(join(repo, path), text)
  }
  for (const [path, text] of Object.entries(files)) write(path, text)
  git('init', '-q', '-b', 'main')
  git('add', '-A')
  git('commit', '-qm', 'base')
  git('checkout', '-qb', 'feature')
  return { repo, git, write }
}

const ADR_BASE_FILES = {
  'package.json': '{}',
  'docs/adr/README.md': ADR_README,
  'docs/adr/0001-fit.md': validAdr(),
}

function repoChecksWithEnv(repo, env, ...args) {
  const script = fileURLToPath(new URL('./repo-checks.mjs', import.meta.url))
  return spawnSync('node', [script, ...args], { cwd: repo, encoding: 'utf8', env: { ...process.env, ...env } })
}

test('repo-checks adr passes a repo of well-formed ADRs and runs inside all', () => {
  const { repo } = adrTestRepo(ADR_BASE_FILES)
  const result = repoChecksIn(repo, 'adr', 'main')
  assert.equal(result.code, 0, result.out)
  assert.match(repoChecksIn(repo, 'all', 'main').out, /adr:/)
})

test('repo-checks adr lets new ADRs be edited freely and allows a header Status change on an old one', () => {
  const { repo, git, write } = adrTestRepo(ADR_BASE_FILES)
  const newAdr = validAdr('New').replace('# 0001:', '# 0002:')
  write('docs/adr/0002-new.md', newAdr)
  write('docs/adr/README.md', `${ADR_README}| [0002](0002-new.md) | New | accepted |\n`)
  git('add', '-A')
  git('commit', '-qm', 'add adr 0002')
  write('docs/adr/0002-new.md', newAdr.replace('D.', 'Edited freely.'))
  write('docs/adr/0001-fit.md', validAdr().replace('Status: accepted', 'Status: superseded'))
  git('commit', '-qam', 'edit new adr and supersede old status')
  const result = repoChecksIn(repo, 'adr', 'main')
  assert.equal(result.code, 0, result.out)
})

test('repo-checks adr fails an edited old ADR and only ALLOW_ADR_CHANGES waives that rule', () => {
  const { repo, git, write } = adrTestRepo(ADR_BASE_FILES)
  write('docs/adr/0001-fit.md', validAdr().replace('D.', 'Rewritten.'))
  git('commit', '-qam', 'edit old adr')
  const failed = repoChecksIn(repo, 'adr', 'main')
  assert.equal(failed.code, 1, failed.out)
  assert.match(failed.out, /0001-fit\.md: existing ADR changed beyond its header Status: line/)
  const waived = repoChecksWithEnv(repo, { ALLOW_ADR_CHANGES: 'true' }, 'adr', 'main')
  assert.equal(waived.status, 0, waived.stderr)
  const stillChecked = repoChecksWithEnv(
    repo,
    { ALLOW_ADR_CHANGES: 'true', CHECK_DECISIONS: 'true', PR_BODY: '## Intent\nx' },
    'adr',
    'main',
  )
  assert.equal(stillChecked.status, 1, stillChecked.stdout)
  assert.match(stillChecked.stderr, /edit the PR body, then push or close and reopen the PR/)
})

test('repo-checks adr fails a deleted ADR', () => {
  const { repo, git } = adrTestRepo(ADR_BASE_FILES)
  execFileSync('git', ['-C', repo, 'rm', '-q', 'docs/adr/0001-fit.md'])
  git('commit', '-qm', 'delete adr')
  const result = repoChecksIn(repo, 'adr', 'main')
  assert.equal(result.code, 1, result.out)
  assert.match(result.out, /0001-fit\.md: existing ADR is deleted or renamed/)
})

test('repo-checks adr checks the PR body only with CHECK_DECISIONS=true and explains the event body is stale', () => {
  const { repo } = adrTestRepo(ADR_BASE_FILES)
  const unset = repoChecksWithEnv(repo, { CHECK_DECISIONS: 'false', PR_BODY: '' }, 'adr', 'main')
  assert.equal(unset.status, 0, unset.stderr)
  const missing = repoChecksWithEnv(repo, { CHECK_DECISIONS: 'true', PR_BODY: '## Intent\nx' }, 'adr', 'main')
  assert.equal(missing.status, 1, missing.stdout)
  assert.match(missing.stderr, /missing "## Decisions" section/)
  assert.match(missing.stderr, /edit the PR body, then push or close and reopen the PR \(a re-run sees the old body\)/)
  const unfilled = repoChecksWithEnv(
    repo,
    { CHECK_DECISIONS: 'true', PR_BODY: '## Decisions\r\n\r\n<!-- Write `none` or `ADR 0011: ...` -->\r\n' },
    'adr',
    'main',
  )
  assert.equal(unfilled.status, 1, unfilled.stdout)
  assert.match(unfilled.stderr, /empty/)
  const good = repoChecksWithEnv(repo, { CHECK_DECISIONS: 'true', PR_BODY: '## Decisions\r\n\r\nnone\r\n' }, 'adr', 'main')
  assert.equal(good.status, 0, good.stderr)
  const named = repoChecksWithEnv(repo, { CHECK_DECISIONS: 'true', PR_BODY: '## Decisions\n\nADR 0001: fit, because small\n' }, 'adr', 'main')
  assert.equal(named.status, 0, named.stderr)
})

test('repo-checks adr skips the whole command when agentConfig.adr is false', () => {
  const { repo } = adrTestRepo({
    'package.json': JSON.stringify({ agentConfig: { adr: false } }),
    'docs/adr/bad.md': 'not an adr\n',
  })
  const result = repoChecksWithEnv(repo, { CHECK_DECISIONS: 'true', PR_BODY: '' }, 'adr', 'main')
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /adr: skipped \(agentConfig\.adr is false\)/)
})

test('repo-checks contracts-unmodified catches a contract test edited in a later commit of the same PR', () => {
  const repo = mkdtempSync(join(tmpdir(), 'contracts-'))
  const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { stdio: 'pipe' })
  mkdirSync(join(repo, 'src'))
  writeFileSync(join(repo, 'package.json'), '{}')
  git('init', '-q', '-b', 'main'); git('add', '-A'); git('commit', '-qm', 'base'); git('checkout', '-qb', 'feature')
  writeFileSync(join(repo, 'src/a.contract.test.ts'), 'one\n')
  git('add', '-A'); git('commit', '-qm', 'add contract test')
  assert.equal(repoChecksIn(repo, 'contracts-unmodified', 'main').code, 0)
  writeFileSync(join(repo, 'src/a.contract.test.ts'), 'two\n')
  git('commit', '-qam', 'weaken the contract test')
  const { code, out } = repoChecksIn(repo, 'contracts-unmodified', 'main')
  assert.equal(code, 1, out)
  assert.match(out, /M src\/a\.contract\.test\.ts/)
})
