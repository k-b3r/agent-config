#!/usr/bin/env node
// Repo checks for the `tool` rules of CODING_STANDARDS.md that no off-the-shelf
// linter fits. Run from the repo root: `repo-checks <command> [base-ref]`.
//   commits <base>           commit subjects in <base>..HEAD follow Version Control
//   commit-msg <file>        the message being committed follows it (lefthook commit-msg; not in `all`)
//   escape-hatches <base>    eslint-disable / `as any` / @ts-expect-error count never grows (ratchet)
//   untested-modules <base>  no new source module without a sibling test (ratchet; a file
//                            named types.ts holds types only, so it is exempt by default)
//   test-placement           unit tests sit next to their module; integration/e2e under tests/
//   entry-scripts            every entry file has a package.json script
//   test-db-env              integration/e2e code never reads the app's database env var
//   git-test-env             a repo whose tests call git has a vitest setupFiles entry (in every vitest config)
//                            that deletes the GIT_* variables git exports to hooks

//   review-tier <base>       which review the PR needs (not in `all`): `claude` when it touches an irreversible
//                            write, a migration, a deleted file or the business-logic paths
//                            (`agentConfig.claudeReviewPaths`); `none` when every changed file is low-risk (see
//                            lowRisk); `deepseek` otherwise. Prints why on stderr. Settings that decide the tier
//                            are read from <base>'s package.json too, so a PR cannot loosen its own review
//   workflow-permissions     no workflow grants `permissions: write-all` (least-privilege tokens)
//   diff-size <base>         the PR changes at most maxDiffLines lines outside lockfiles, generatedPaths and
//                            moved blocks (override: env ALLOW_LARGE_DIFF=true, CI sets it from label
//                            large-diff-approved)
//   contracts-unmodified <base>  contract tests (*.contract.test.*) are only added, never changed or deleted
//                            (override: env ALLOW_CONTRACT_CHANGES=true, CI sets it from label contract-change-approved)
//   skip-only <base>         no added line in a test file skips or isolates a test (.skip(, .only(, xit(, xdescribe(;
//                            it.todo passes); patterns: agentConfig.skipPatterns
//   adr <base>               ADRs in docs/adr/ match the shape, README links them, existing ADRs change only
//                            their header Status: line (override: env ALLOW_ADR_CHANGES=true, CI sets it from
//                            label adr-change-approved), and with env CHECK_DECISIONS=true the PR body (env
//                            PR_BODY) has a ## Decisions section naming ADR numbers or none; agentConfig.adr
//                            false skips the command (work repos have no ADRs)
//   mutation-targets <base>  prints the changed source files under agentConfig.mutationPaths (not in `all`;
//                            input for the mutation report job)
//   audit                    the repo wires every shared check (fails on what's missing; warns on an unprotected public default branch)
//   all <base>               everything above
// Per-repo settings live in package.json "agentConfig" (see DEFAULTS).
// commitlint was skipped: its parser expects a `type:` prefix these repos don't use.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { basename, dirname, join, normalize } from 'node:path'
import { fileURLToPath } from 'node:url'

const MAX_SUBJECT = 72
// Measured 2026-10-14 on k-b3r/buy-and-sell (40 merged PRs, median 266 lines): 15 PRs
// passed 500 and 10 passed 800. With moved blocks not counted, 15 became 10 and 10
// became 6 (4 features, 2 layout refactors), all large enough to want slicing.
const MAX_DIFF_LINES = 800
const DIFF_LARGEST_SHOWN = 3
// A module keeps its shared types in `types.ts`, a file with no runtime code, so no
// sibling test is expected (CODING_STANDARDS.md, Testing). A repo cannot switch the
// exemption off; `untestedExempt` only adds globs to it.
const TYPES_ONLY_EXEMPT = ['**/types.ts']
// The reviewers' split (docs/review.md, "Review tier"): a cheap model reviews most PRs, Claude reviews what a
// mistake would make hard to undo. These are the paths it gets; a repo overrides them in `agentConfig`.
const CLAUDE_TIER = 'claude'
const DEEPSEEK_TIER = 'deepseek'
const NONE_TIER = 'none'
const DEFAULT_CLAUDE_REVIEW_PATHS = ['src/modules/*/domain/**', 'src/modules/*/store.ts']
const DEFAULT_MIGRATION_PATHS = ['**/migrations/**', '**/migration/**', 'drizzle/**', 'prisma/**', '**/*.sql']
// SQL that destroys or rewrites stored data, in the forms a line of code uses. Qualified on purpose:
// a bare /update/ would match "update the docs" and send every PR to the dear reviewer. A test or doc
// that quotes these words is not an irreversible write, so those paths are skipped in `reviewTier`.
const DESTRUCTIVE_SQL =
  /\bdelete\s+from\b|\bupdate\s+[\w.]+\s+set\b|\balter\s+table\b|\bdrop\s+(?:table|schema|index|view|column|database|type|constraint)\b|\btruncate\s+(?:table\s+)?[\w.]+/i
const RISK_BOX = /\b(?:money|payment|pricing|billing|auth|permission|credentials?|secrets?|user data|personal data|migration|deletes? data|infra|deployment|weakens?)\b/i

// What needs no AI review (docs/review.md, "Review tier"). Anything these do not name needs one.
// Changed lines, added plus deleted, over all small code modifications of a PR. A judgment, not measured.
const MAX_SMALL_CHANGE_LINES = 60
// Markdown that steers an agent or records a decision is not prose.
const STEERING_DOC = /(^|\/)(CODING_STANDARDS|AGENTS|CLAUDE|REVIEW|CONTEXT|TOOLS|SKILL|GEMINI)(\.[\w-]+)?\.md$|pull_request_template|(^|\/)(skills|standards|languages|prompts|adr|\.claude|\.pi|\.agents|\.cursor|\.codex|\.github)\//i
const PROSE_FILE = /\.md$|\.(png|jpe?g|gif|webp|avif|ico)$|^docs\/.*\.(txt|svg)$/i
const STYLE_FILE = /\.s?css$/i
const CODE_FILE = /\.[cm]?[jt]sx?$/i
const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/i
// Lines that state what a test proves. One that goes away, or changes, weakens the proof.
const ASSERTION_LINE = /\b(it|test|describe|expect|assert)\b\s*[.(<`]|\.to[A-Z]\w*\(/
const SKIPS_TEST = /\.(skip|only|skipIf|runIf|fails)\b|\bx(it|describe|test)\b/
// An added test line that can stop assertions from running: a value-less return (bare, guarded,
// with a comment, or in a block), a process exit, or a block comment left open (JSDoc included).
// A `return expr` in a helper stays low-risk.
const STOPS_TEST = [/(?<![\w.$])return\b(?:\s*(?:undefined|void\s+0))?\s*(?:;|\}|$|\/\/|\/\*)/, /\bprocess\.exit\s*\(/]
const withoutQuoted = (text) => text.replace(/'[^']*'|"[^"]*"|`[^`]*`/g, '')
const opensBlockComment = (text) => {
  const code = withoutQuoted(text)
  return (code.match(/\/\*/g)?.length ?? 0) > (code.match(/\*\//g)?.length ?? 0)
}
const ANY_TEST = /\.(test|spec)\.[cm]?[jt]sx?$|(^|\/)(tests?|__tests__|__mocks__|e2e|fixtures)\//i
// Code a few changed lines can break badly, whatever the repo's core list says: config, entries and
// contracts, storage, auth, CI and hooks, server mutations.
const SENSITIVE_CODE = [
  /(^|\/)(config|configs|hooks|\.[\w-]+|scripts|bin|ci|migrations?|drizzle|prisma|routes?|api|contracts?|store|db|auth)\//i,
  /(^|\/)[^/]*\.(config|setup)\.[cm]?[jt]s$|(^|\/)\.[^/]+$|\.d\.[cm]?ts$/i,
  /(^|\/)(index|route|actions|middleware|proxy|store|db|auth|schema|contracts?)\.[cm]?[jt]sx?$|schema[^/]*$/i,
]
// An added line that reaches outside the file: network, processes, eval, env, secrets, raw HTML.
const REACHES_OUT = /\bfetch\s*\(|\bexec(File)?(Sync)?\s*\(|\bspawn(Sync)?\s*\(|child_process|\beval\s*\(|\bnew Function\b|\bprocess\.env\b|\bimport\.meta\.env\b|secret|password|credential|\btoken|api[_-]?key|XMLHttpRequest|innerHTML|<script|url\(\s*['"]?https?:|@import\s+url/i
// A line that imports a package. A specifier that does not start with `.` or `/` cannot be told
// from a package or a path alias, so a small code change that adds one gets a review. A call
// through a package the file already imports is not seen.
const IMPORT_SOURCES = [
  /\bfrom\s*['"]([^'"]+)['"]/,
  /\bimport\s+['"]([^'"]+)['"]/,
  /\brequire\s*\(\s*['"`]([^'"`]+)['"`]/,
  /\bimport\s*\(\s*['"`]([^'"`]+)['"`]/,
]
const isRelativeImport = (specifier) => specifier.startsWith('.') || specifier.startsWith('/')
const importsPackage = (text) =>
  IMPORT_SOURCES.some((pattern) =>
    [...text.matchAll(new RegExp(pattern, 'g'))].some(([, specifier]) => !isRelativeImport(specifier)),
  )
// SQL in a line a small change adds or removes: a dropped WHERE is as bad as a new one.
const TOUCHES_SQL = /\bselect\b.*\bfrom\b|\b(insert\s+into|delete\s+from|(left|inner)\s+join|on\s+conflict|order\s+by|group\s+by)\b|\bwhere\s+[\w."]+\s*([=<>]|in\b|is\b)/i

const DEFAULTS = {
  sourceDirs: ['src', 'server'],
  untestedExempt: TYPES_ONLY_EXEMPT,
  escapeHatchExempt: ['tests/lint-fixtures/'],
  entries: [],
  appDbEnv: null,
  maxDiffLines: MAX_DIFF_LINES,
  generatedPaths: [],
  mutationPaths: [],
  claudeReviewPaths: DEFAULT_CLAUDE_REVIEW_PATHS,
  // Extends what needs a review: these paths are never low-risk.
  reviewPaths: [],
  migrationPaths: DEFAULT_MIGRATION_PATHS,
  skipPatterns: ['\\.skip\\(', '\\.only\\(', '\\bxit\\(', '\\bxdescribe\\('],
  adr: true,
}

// Unanchored: Claude Code's footer starts with an emoji, and hooks see the
// trailer inline in a `git commit -m` command. Shared with hooks/guard.mjs.
const AI_TOOLS = 'claude|anthropic|openai|chatgpt|gpt-?\\d*|copilot|gemini|codex|cursor|deepseek|aider|devin|windsurf|opencode|pi-coding-agent'
const ATTRIBUTION = new RegExp(
  `co-authored-by:[^\\n]*\\b(${AI_TOOLS})\\b|assisted-by:|generated (?:with|by) \\[?(${AI_TOOLS})\\b|🤖 generated`,
  'i',
)

export const hasAiAttribution = (text) => ATTRIBUTION.test(text)

export function checkCommitMessage(message) {
  const subject = message.split('\n')[0]
  const problems = []
  if (!/^[a-z0-9]/.test(subject)) problems.push('subject must start lowercase')
  if (subject.endsWith('.')) problems.push('subject must not end with a period')
  if (subject.length > MAX_SUBJECT) problems.push(`subject must be at most ${MAX_SUBJECT} characters`)
  if (hasAiAttribution(message)) problems.push('no AI attribution (Co-Authored-By / Generated with)')
  return problems
}

// Only `commits` prints this: commit-msg runs before the commit exists, so there is nothing to reword yet.
const REWORD_HINT =
  'hint: reword the commit (git commit --amend or interactive rebase, then push --force-with-lease) or squash the PR; web-editor commits default to capitalized subjects'

const HATCHES = {
  'eslint-disable': /eslint-disable/g,
  'as any': /\bas any\b/g,
  '@ts-expect-error': /@ts-expect-error/g,
}

export function countEscapeHatches(fileContents) {
  const counts = Object.fromEntries(Object.keys(HATCHES).map((kind) => [kind, 0]))
  for (const text of fileContents) {
    for (const [kind, pattern] of Object.entries(HATCHES)) counts[kind] += text.match(pattern)?.length ?? 0
  }
  return counts
}

export function escapeHatchGrowth(base, head) {
  return Object.keys(base)
    .filter((kind) => head[kind] > base[kind])
    .map((kind) => `${kind}: ${base[kind]} -> ${head[kind]}`)
}

const isSource = (path) => /\.[cm]?tsx?$/.test(path) && !path.endsWith('.d.ts')
const isTest = (path) => /\.(test|spec)\.[cm]?tsx?$/.test(path)
// Written blind from the stubs and contract before the implementation (see /spike-and-rebuild).
const isContractTest = (path) => /\.contract\.test\.[cm]?tsx?$/.test(path)
const testTarget = (path) => path.replace(/(\.contract)?\.(test|spec)(\.[cm]?tsx?)$/, '')

// -z: without it git C-quotes non-ASCII paths, which then fail the extension filter and go uncounted.
export function sourcePaths(lsTreeZ, exemptPrefixes) {
  return lsTreeZ
    .split('\0')
    .filter((path) => isSource(path) && !exemptPrefixes.some((prefix) => path.startsWith(prefix)))
}

export function globToRegExp(glob) {
  let pattern = ''
  for (let i = 0; i < glob.length; i++) {
    const char = glob[i]
    if (glob.startsWith('**/', i)) {
      pattern += '(?:.*/)?'
      i += 2
    } else if (glob.startsWith('**', i)) {
      pattern += '.*'
      i += 1
    } else if (char === '*') pattern += '[^/]*'
    else if (char === '{') pattern += '(?:'
    else if (char === '}') pattern += ')'
    else if (char === ',') pattern += '|'
    else pattern += char.replace(/[.+?^$()|[\]\\]/g, '\\$&')
  }
  return new RegExp(`^${pattern}$`)
}

const matchesAny = (path, globs) => globs.some((glob) => globToRegExp(glob).test(path))
const withoutExtension = (path) => path.replace(/\.[cm]?tsx?$/, '')

export function untestedModules(paths, { sourceDirs, untestedExempt }) {
  const exempt = [...TYPES_ONLY_EXEMPT, ...(untestedExempt ?? [])]
  const tested = new Set(paths.filter(isTest).map(testTarget))
  return paths.filter(
    (path) =>
      sourceDirs.some((dir) => path.startsWith(`${dir}/`)) &&
      isSource(path) &&
      !isTest(path) &&
      !/(^|\/)index\.[cm]?tsx?$/.test(path) &&
      !matchesAny(path, exempt) &&
      !tested.has(withoutExtension(path)),
  )
}

export function newlyUntested(baseUntested, headUntested) {
  const before = new Set(baseUntested)
  return headUntested.filter((path) => !before.has(path))
}

export function misplacedTests(paths) {
  const modules = new Set(paths.filter((path) => isSource(path) && !isTest(path)).map(withoutExtension))
  const problems = []
  for (const path of paths.filter(isTest)) {
    if (/\.int\.test\.[cm]?tsx?$/.test(path)) {
      if (!path.startsWith('tests/integration/')) problems.push(`${path}: integration tests live in tests/integration/`)
    } else if (/\.spec\.[cm]?tsx?$/.test(path)) {
      if (!path.startsWith('tests/e2e/')) problems.push(`${path}: e2e tests live in tests/e2e/`)
    } else if (!path.startsWith('tests/')) {
      const module = path.replace(/(\.contract)?\.test(\.[cm]?tsx?)$/, '')
      if (!modules.has(module)) {
        const ext = path.match(/\.test(\.[cm]?tsx?)$/)[1]
        problems.push(`${path}: unit test has no sibling module (expected ${module}${ext})`)
      }
    }
  }
  return problems
}

export function entriesWithoutScript(paths, scripts, entryGlobs) {
  const commands = Object.values(scripts).join('\n')
  return paths
    .filter((path) => matchesAny(path, entryGlobs))
    .filter((path) => !commands.includes(path) && !commands.includes(path.replace(/\/index\.[cm]?tsx?$/, '')))
}

// Rough strip (ignores comment markers inside strings): good enough to let
// tests explain why they avoid the app's env var.
const withoutComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')

export function testDbEnvLeaks(files, appDbEnv) {
  // \b keeps TEST_DATABASE_URL from matching DATABASE_URL: `_` is a word character.
  const reads = new RegExp(`\\b${appDbEnv}\\b`)
  return files
    .filter(({ path }) => path.startsWith('tests/integration/') || path.startsWith('tests/e2e/'))
    .filter(({ text }) => reads.test(withoutComments(text)))
    .map(({ path }) => path)
}

// Git exports these to its hooks, so a test running `git -C <temp repo>` from the pre-push
// hook acts on the repository being pushed. The setup file of the template deletes them.
const GIT_HOOK_ENV = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_PREFIX', 'GIT_NAMESPACE']
const CALLS_GIT = /\b(?:execFile|execFileSync|exec|execSync|spawn|spawnSync)\s*\(\s*['"`]git\b/
const isVitestConfig = (path) => /(^|\/)vitest(\.[\w-]+)?\.(config|workspace)\.[cm]?[jt]s$/.test(path)

// The files a vitest config names in `setupFiles` (a list of strings or one string).
export function setupFilesOf(configText) {
  const value = withoutComments(configText).match(/setupFiles\s*:\s*(\[[^\]]*\]|['"`][^'"`]+['"`])/)?.[1] ?? ''
  return [...value.matchAll(/['"`]([^'"`]+)['"`]/g)].map((match) => match[1])
}

const clearsGitEnv = (text) => {
  const code = withoutComments(text)
  return /\bdelete\b/.test(code) && GIT_HOOK_ENV.every((name) => new RegExp(`\\b${name}\\b`).test(code))
}

// tests: { path, text } of test files and files under tests/. configs: { path, text, setups: [{ path, text }] }
// per vitest config, setups being the files its `setupFiles` names. Returns the problems found.
export function gitEnvProblems(tests, configs) {
  const callers = tests.filter(({ text }) => CALLS_GIT.test(withoutComments(text))).map(({ path }) => path)
  if (!callers.length) return []
  const fix = `wire a setupFiles entry in every vitest config that deletes ${GIT_HOOK_ENV.join(', ')} (template: tests/setup/clear-git-env.ts)`
  if (!configs.length) return [`${callers.join(', ')}: tests call git but there is no vitest config; ${fix}`]
  return configs
    .filter(({ setups }) => !setups.some(({ text }) => clearsGitEnv(text)))
    .map(({ path }) => `${path}: ${callers.length} test file(s) call git (${callers.slice(0, 3).join(', ')}) but no setupFiles entry clears the GIT_* variables; ${fix}`)
}

// The added (or, with '-', removed) lines of a `git diff -U0 --no-prefix` patch, as { path, text }.
function patchLines(patch, sign) {
  const lines = []
  const header = sign === '+' ? '+++ ' : '--- '
  const other = sign === '+' ? '--- ' : '+++ '
  let path = null
  for (const row of patch.split('\n')) {
    if (row.startsWith(header)) path = row.slice(4).replace(/\t$/, '')
    else if (row.startsWith(other)) continue
    else if (row.startsWith(sign) && path && path !== '/dev/null') lines.push({ path, text: row.slice(1) })
  }
  return lines
}

export const addedLines = (patch) => patchLines(patch, '+')
export const removedLines = (patch) => patchLines(patch, '-')

// The risk boxes a PR body ticked (`- [x] Touches money`), which can only escalate a PR to the dear reviewer.
export function tickedRiskBoxes(body) {
  return body
    .split(/\r?\n/)
    .map((line) => line.match(/^\s*[-*]\s+\[x\]\s+(.*)$/i)?.[1]?.trim())
    .filter((text) => text && RISK_BOX.test(text))
}

// A `## Decisions` section that names an ADR: a structural choice gets a second reader.
function namesAdr(body) {
  return body
    .replace(/\r\n?/g, '\n')
    .replace(/<!--[\s\S]*?(?:-->|$)/g, '')
    .split(/^## /m)
    .some((part) => /^Decisions[ \t]*\n/.test(part) && /\bADRs?\b|docs\/adr\//i.test(part))
}

const directoriesOf = (paths) => new Set(paths.flatMap((path) => path.split('/').slice(0, -1).map((_, i, parts) => parts.slice(0, i + 1).join('/'))))

// Added lines that are not a removed line coming back moved or re-indented, compared trimmed.
function newLines(added, removed) {
  const gone = removed.map(({ text }) => text.trim())
  return added.filter(({ text }) => {
    const at = gone.indexOf(text.trim())
    if (at === -1) return true
    gone.splice(at, 1)
    return false
  })
}

// An added or modified test is low-risk while it only proves more: every assertion line it removes
// comes back as it was (moved or re-indented), and it skips nothing.
function testChange(path, added, removed) {
  if (isContractTest(path)) return { why: 'contract test' }
  const kept = added.map(({ text }) => text.trim())
  for (const { text } of removed.filter((line) => ASSERTION_LINE.test(line.text))) {
    const at = kept.indexOf(text.trim())
    if (at === -1) return { why: 'removes or changes a test or assertion line' }
    kept.splice(at, 1)
  }
  if (added.some(({ text }) => SKIPS_TEST.test(text))) return { why: 'skips or isolates a test' }
  if (newLines(added, removed).some(({ text }) => STOPS_TEST.some((pattern) => pattern.test(text.trim())) || opensBlockComment(text))) {
    return { why: 'may stop a test from running its assertions' }
  }
  return { kind: 'test' }
}

// The `## Architecture` section of a CONTEXT.md records the shape of the repo.
export const architectureOf = (text) => [...sectionsOf(text)].filter(([name]) => name.startsWith('Architecture')).join('\n')

// Why one changed file needs a review, or the low-risk class it is in: { why } or { kind }.
function lowRisk({ status, paths, oldMode, newMode, changed }, { added, removed, newDirs, reviewPaths, coreListed, ciText, keptArchitecture }) {
  const path = paths.at(-1)
  if (paths.some((p) => matchesAny(p, reviewPaths))) return { why: 'in agentConfig.reviewPaths' }
  // Symlinks, submodules and mode changes are not what their name says.
  if (newMode && (newMode !== '100644' && newMode !== '100755')) return { why: 'not a regular file' }
  if (oldMode && oldMode !== '000000' && oldMode !== newMode) return { why: 'file mode or type changed' }
  if (newDirs.has(path)) return { why: 'new directory under a modules folder' }
  const lines = added.filter((line) => line.path === path)
  const isContext = status !== 'R' && basename(path) === 'CONTEXT.md' && keptArchitecture.includes(path)
  const isProse = isContext || paths.every((p) => PROSE_FILE.test(p) && !STEERING_DOC.test(p))
  if (isProse) {
    if (status === 'A' && /(^|\/)modules\/.*README\.md$/i.test(path)) return { why: 'new module README' }
    return { kind: 'prose' }
  }
  if (paths.every((p) => PROSE_FILE.test(p))) return { why: 'steers agents or records a decision' }
  if (lines.some(({ text }) => REACHES_OUT.test(text))) return { why: 'adds a network, process, eval, env or secret access' }
  if (paths.every((p) => STYLE_FILE.test(p))) return { kind: 'styling' }
  if (!paths.every((p) => CODE_FILE.test(p))) return { why: 'not a low-risk file type' }
  if (status !== 'M' && status !== 'A') return { why: 'renamed or copied code file' }
  if (TEST_FILE.test(path)) return testChange(path, lines, removed.filter((line) => line.path === path))
  if (ANY_TEST.test(path)) return { why: 'test support change' }
  if (SENSITIVE_CODE.some((pattern) => pattern.test(path))) return { why: 'config, entry, contract, storage or CI code' }
  if (ciText.includes(path)) return { why: 'run by CI or a package.json script' }
  if (!coreListed) return { why: 'code, and claudeReviewPaths matches no file at the base' }
  if (!changed) return { why: 'no countable lines' }
  if ([...lines, ...removed.filter((line) => line.path === path)].some(({ text }) => TOUCHES_SQL.test(text))) return { why: 'changes SQL' }
  if (newLines(lines, removed.filter((line) => line.path === path)).some(({ text }) => importsPackage(text))) return { why: 'adds a package import' }
  return { kind: 'small', changed }
}

// Which review a PR needs. Deterministic on purpose: a cheap model never decides whether a PR is risky
// enough for the dear one, and a PR body or label can escalate but never downgrade (the author's text).
// files: parseRawDiff output plus `changed` lines; addedLines/removedLines: addedLines(patch)/removedLines(patch).
// config: the PR's agentConfig; baseConfig: the base ref's. Both count for escalation, so a PR cannot
// loosen its own review. baseFiles: tracked paths at the base; ciText: base workflows and scripts;
// keptArchitecture: the CONTEXT.md files whose Architecture section the PR leaves as it was.
export function reviewTier({ files, addedLines: added = [], removedLines: removed = [], labels = [], body = '', config = {}, baseConfig, baseFiles = [], ciText = '', keptArchitecture = [] }) {
  const configs = baseConfig ? [config, baseConfig] : [config]
  const both = (key, fallback) => [...new Set(configs.flatMap((c) => c[key] ?? fallback))]
  const claudePaths = both('claudeReviewPaths', DEFAULT_CLAUDE_REVIEW_PATHS)
  const migrationPaths = both('migrationPaths', DEFAULT_MIGRATION_PATHS)
  const reasons = new Set()
  for (const { status, paths } of files) {
    const [oldPath, newPath] = paths
    if (status === 'D') {
      reasons.add(`deletes ${oldPath}`)
      continue
    }
    for (const path of paths) {
      if (matchesAny(path, migrationPaths)) reasons.add(`migration ${path}`)
      if (matchesAny(path, claudePaths)) reasons.add(`business logic ${path}`)
    }
    if (status === 'R' && matchesAny(newPath, claudePaths)) reasons.add(`business logic ${newPath}`)
  }
  for (const { path, text } of added) {
    if (isTest(path) || /\.(?:md|json|snap)$/.test(path)) continue
    if (DESTRUCTIVE_SQL.test(text)) reasons.add(`irreversible write in ${path}`)
  }
  for (const box of tickedRiskBoxes(body)) reasons.add(`PR body box: ${box}`)
  if (labels.includes('review-opus')) reasons.add('label review-opus')
  if (reasons.size) return { tier: CLAUDE_TIER, reasons: [...reasons] }

  const coreList = (baseConfig ?? config).claudeReviewPaths ?? DEFAULT_CLAUDE_REVIEW_PATHS
  const baseDirs = directoriesOf(baseFiles)
  const context = {
    added,
    removed,
    ciText,
    keptArchitecture,
    reviewPaths: both('reviewPaths', []),
    coreListed: baseFiles.some((path) => matchesAny(path, coreList)),
    newDirs: new Set(files.map(({ paths }) => paths.at(-1)).filter((path) => /(^|\/)modules\//.test(path) && !baseDirs.has(dirname(path)))),
  }
  const judged = files.map((file) => ({ path: file.paths.at(-1), ...lowRisk(file, context) }))
  const why = judged.filter((file) => file.why).map((file) => `${file.path}: ${file.why}`)
  if (!files.length) why.push('no changed files listed')
  // Only a reviewer clears its own verdict, so a blocked PR is reviewed again whatever it now holds.
  if (labels.includes('agent-changes-requested')) why.push('label agent-changes-requested')
  if (namesAdr(body)) why.push('PR body names an ADR')
  const small = judged.filter((file) => file.kind === 'small')
  const smallLines = small.reduce((sum, file) => sum + file.changed, 0)
  if (smallLines > MAX_SMALL_CHANGE_LINES) why.push(`${smallLines} changed code lines, more than ${MAX_SMALL_CHANGE_LINES}`)
  if (why.length) return { tier: DEEPSEEK_TIER, reasons: why }
  const count = (kind) => judged.filter((file) => file.kind === kind).length
  return { tier: NONE_TIER, reasons: [`low-risk only: ${count('prose')} prose, ${count('styling')} styling, ${count('test')} test, ${small.length} small code file(s) with ${smallLines} changed lines`] }
}

// files: { path, text } of tracked workflow files. `write-all` hands every token
// scope to code that runs on pull requests; name the scopes a job needs instead.
export function writeAllWorkflows(files) {
  return files
    .filter(({ path }) => /^\.github\/workflows\/.+\.ya?ml$/.test(path))
    .filter(({ text }) => /^\s*permissions:\s*write-all\b/m.test(withoutHashComments(text)))
    .map(({ path }) => path)
}

const withoutHashComments = (text) => text.replace(/#.*$/gm, '')

const LOCKFILES = new Set(['pnpm-lock.yaml', 'package-lock.json', 'yarn.lock', 'bun.lockb', 'Cargo.lock', 'poetry.lock', 'uv.lock', 'go.sum'])

// `git diff --numstat -z`: "added\tdeleted\tpath\0", or for a rename
// "added\tdeleted\t\0old\0new\0". Binary files report "-" and count as 0.
export function parseNumstat(numstatZ) {
  const tokens = numstatZ.split('\0')
  const entries = []
  for (let i = 0; i < tokens.length; i++) {
    const row = tokens[i].match(/^(\d+|-)\t(\d+|-)\t(.*)$/)
    if (!row) continue
    const [, added, deleted, path] = row
    if (path === '') i += 2
    entries.push({ path: path === '' ? tokens[i] : path, changed: (Number(added) || 0) + (Number(deleted) || 0) })
  }
  return entries
}

const ESC = String.fromCharCode(27)
const ANSI_LINE = new RegExp(`^${ESC}\\[([0-9;]*)m(.*)$`)
const ANSI_CODE = new RegExp(`${ESC}\\[[0-9;]*m`, 'g')
// Colors the patch is requested with (see GIT_DIFF_COLORS): plain added/removed lines
// are 32/31 and file headers are exactly 1; any other +/- line is part of a moved block.
const COLOR_ADDED = '32'
const COLOR_REMOVED = '31'
const COLOR_HEADER = '1'

// Lines per file that `git diff --color-moved` shows as moved: they were removed in one
// place and added in another, so a reviewer reads them once, not twice.
export function movedLinesByFile(coloredPatch) {
  const moved = new Map()
  let current = null
  for (const raw of coloredPatch.split('\n')) {
    const match = raw.match(ANSI_LINE)
    if (!match) continue
    const [, code, rest] = match
    const text = rest.replace(ANSI_CODE, '')
    if (code === COLOR_HEADER) {
      // A deleted file's `+++` is /dev/null, so its path comes from the `---` line.
      // Git appends a tab to names with spaces.
      const path = text.replace(/^(---|\+\+\+) /, '').replace(/\t$/, '')
      if (/^(---|\+\+\+) /.test(text) && path !== '/dev/null') current = path
      continue
    }
    if (code === COLOR_ADDED || code === COLOR_REMOVED || !/^[+-]/.test(text) || current === null) continue
    moved.set(current, (moved.get(current) ?? 0) + 1)
  }
  return moved
}

export function diffSize(entries, { generatedPaths }, moved = new Map()) {
  const counted = entries
    .filter(({ path }) => !LOCKFILES.has(basename(path)) && !matchesAny(path, generatedPaths))
    .map(({ path, changed }) => ({ path, changed: Math.max(0, changed - (moved.get(path) ?? 0)) }))
  const largest = counted
    .filter(({ changed }) => changed > 0)
    .sort((a, b) => b.changed - a.changed)
    .slice(0, DIFF_LARGEST_SHOWN)
    .map(({ path, changed }) => `${path} (${changed})`)
  const movedOut = entries.reduce((sum, { path, changed }) => sum + Math.min(changed, moved.get(path) ?? 0), 0)
  return { lines: counted.reduce((sum, { changed }) => sum + changed, 0), largest, moved: movedOut }
}

// Fixed colors so the patch parses the same whatever the user's git config sets.
const GIT_DIFF_COLORS = [
  '-c', 'core.quotepath=off',
  '-c', 'color.diff.meta=bold',
  '-c', 'color.diff.old=red',
  '-c', 'color.diff.new=green',
  ...['oldMoved', 'newMoved', 'oldMovedAlternative', 'newMovedAlternative'].flatMap((name) => ['-c', `color.diff.${name}=magenta`]),
]
const GIT_DIFF_MOVED = ['--color=always', '--color-moved=zebra', '--color-moved-ws=allow-indentation-change', '--no-prefix', '-U0']

// `git diff --name-status -z -M`: "S\0path\0", or for renames/copies "R100\0old\0new\0".
function parseNameStatus(nameStatusZ) {
  const tokens = nameStatusZ.split('\0')
  const entries = []
  for (let i = 0; i + 1 < tokens.length; ) {
    const status = tokens[i][0]
    if (!status) break
    const paths = status === 'R' || status === 'C' ? [tokens[i + 1], tokens[i + 2]] : [tokens[i + 1]]
    entries.push({ status, paths })
    i += 1 + paths.length
  }
  return entries
}

// `git diff --raw -z -M`: ":oldmode newmode oldsha newsha S\0path\0", two paths for a rename or copy.
function parseRawDiff(rawZ) {
  const tokens = rawZ.split('\0')
  const entries = []
  for (let i = 0; i + 1 < tokens.length; ) {
    const head = tokens[i].match(/^:(\d{6}) (\d{6}) \S+ \S+ ([A-Z])/)
    if (!head) break
    const [, oldMode, newMode, status] = head
    const paths = status === 'R' || status === 'C' ? [tokens[i + 1], tokens[i + 2]] : [tokens[i + 1]]
    entries.push({ status, paths, oldMode, newMode })
    i += 1 + paths.length
  }
  return entries
}

// The base ref's settings. No package.json there is an empty config; one that cannot be read throws,
// and the workflow then reviews with Claude.
function configAt(ref) {
  if (!git('ls-tree', '--name-only', ref, '--', 'package.json').trim()) return {}
  return JSON.parse(showAt(ref, 'package.json')).agentConfig ?? {}
}

// reviewTier's answer for `base...head`, run from the repo root.
export function reviewTierFor({ base, head = 'HEAD', labels, body, config }) {
  const range = `${base}...${head}`
  const changed = new Map(parseNumstat(git('diff', '--numstat', '-z', '-M', range)).map((entry) => [entry.path, entry.changed]))
  const files = parseRawDiff(git('diff', '--raw', '-z', '-M', range)).map((file) => ({ ...file, changed: changed.get(file.paths.at(-1)) }))
  const patch = git('-c', 'core.quotepath=off', 'diff', '-U0', '--no-prefix', '--no-ext-diff', range)
  const baseFiles = trackedAt(base)
  const ciText = baseFiles
    .filter((path) => path === 'package.json' || /^\.github\/workflows\//.test(path))
    .map((path) => showAt(base, path))
    .join('\n')
  // A CONTEXT.md added here has no base text: an Architecture section in it counts as touched.
  const keptArchitecture = files
    .filter(({ status, paths }) => (status === 'M' || status === 'A') && basename(paths[0]) === 'CONTEXT.md')
    .filter(({ status, paths: [path] }) => architectureOf(status === 'A' ? '' : showAt(git('merge-base', base, head).trim(), path)) === architectureOf(showAt(head, path)))
    .map(({ paths }) => paths[0])
  return reviewTier({ files, addedLines: addedLines(patch), removedLines: removedLines(patch), labels, body, config, baseConfig: configAt(base), baseFiles, ciText, keptArchitecture })
}

// A contract test pins the interface as the plan stated it. The implementer adds tests of
// their own and never edits these; a wrong one goes back to its author with the reason.
export function changedContractTests(nameStatusZ) {
  return parseNameStatus(nameStatusZ)
    .filter(({ status, paths }) => status !== 'A' && status !== 'C' && isContractTest(paths[0]))
    .map(({ status, paths }) => `${status} ${paths[0]}`)
}

const ADR_PATH = /^docs\/adr\/([^/]+)\.md$/
const ADR_NAME = /^(\d{4})-[a-z0-9]+(?:-[a-z0-9]+)*\.md$/
const ADR_SECTIONS = ['Context', 'Decision', 'Alternatives', 'Consequences']
const isAdrPath = (path) => ADR_PATH.test(path) && basename(path) !== 'README.md'

function sectionsOf(text) {
  const sections = new Map()
  let current = null
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    const heading = line.match(/^##[ \t]+(.+?)[ \t]*$/)
    if (heading) {
      current = heading[1]
      if (!sections.has(current)) sections.set(current, [])
    } else if (current !== null) {
      sections.get(current).push(line)
    }
  }
  return new Map([...sections].map(([name, lines]) => [name, lines.join('\n').trim()]))
}

const headerOf = (text) => text.replace(/\r\n?/g, '\n').split(/^## /m)[0]
const hasHeaderLine = (text, name) => new RegExp(`^${name}:[ \\t]*\\S`, 'm').test(headerOf(text))

// Replace the header Status: line with a fixed marker, so a Status edit is allowed and any other edit shows.
function withoutHeaderStatus(text) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const end = lines.findIndex((line) => /^## /.test(line))
  for (let i = 0; i < (end === -1 ? lines.length : end); i++) {
    if (/^Status:/.test(lines[i])) {
      lines[i] = 'Status:'
      break
    }
  }
  return lines.join('\n')
}

const linkedInReadme = (readme, name) =>
  [...readme.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)].some((match) => {
    const target = match[1].trim()
    return target === name || target.endsWith(`/${name}`)
  })

// adrs: [{ path, text }] of .md files directly in docs/adr/ except README.md.
// readme: docs/adr/README.md text, or null when absent. No docs/adr at all passes (audit covers it).
export function adrFileProblems(adrs, readme) {
  if (!adrs.length && readme === null) return []
  const problems = []
  const numbers = new Map()
  for (const { path, text } of adrs) {
    const name = basename(path)
    const match = name.match(ADR_NAME)
    if (!match) problems.push(`${path}: ADR name must be NNNN-title.md (4 digits, kebab-case)`)
    else {
      const number = match[1]
      if (numbers.has(number)) problems.push(`${path}: duplicate ADR number ${number} (also ${numbers.get(number)})`)
      else numbers.set(number, path)
    }
    if (!hasHeaderLine(text, 'Status')) problems.push(`${path}: header needs a non-empty Status: line`)
    if (!hasHeaderLine(text, 'Date')) problems.push(`${path}: header needs a non-empty Date: line`)
    const sections = sectionsOf(text)
    for (const section of ADR_SECTIONS) {
      if (!sections.get(section)) problems.push(`${path}: missing a non-empty "## ${section}" section`)
    }
  }
  if (readme === null) problems.push('docs/adr/README.md: missing ADR index (link every ADR file)')
  else {
    for (const { path } of adrs) {
      const name = basename(path)
      if (!linkedInReadme(readme, name)) problems.push(`docs/adr/README.md: does not link ${name}`)
    }
  }
  return problems
}

// Existing ADRs are never rewritten: a changed decision adds a new ADR that supersedes the old one,
// and only the old header Status: line may change. A Status: line further down is body text.
export function adrHistoryProblems(baseAdrs, headAdrs) {
  const headByPath = new Map(headAdrs.map(({ path, text }) => [path, text]))
  const problems = []
  for (const { path, text } of baseAdrs) {
    if (!headByPath.has(path)) {
      problems.push(`${path}: existing ADR is deleted or renamed (write a new ADR that supersedes it)`)
    } else if (withoutHeaderStatus(text) !== withoutHeaderStatus(headByPath.get(path))) {
      problems.push(`${path}: existing ADR changed beyond its header Status: line (write a new ADR that supersedes it)`)
    }
  }
  return problems
}

// The PR body's ## Decisions section: none, or ADR NNNN names that exist in docs/adr. GitHub sends CRLF.
export function decisionProblems(body, adrNumbers) {
  const lines = body.replace(/\r\n?/g, '\n').split('\n')
  const start = lines.findIndex((line) => /^## Decisions[ \t]*$/.test(line))
  if (start === -1) {
    return ['PR body: missing "## Decisions" section (write "none" or name at least one "ADR NNNN")']
  }
  const end = lines.findIndex((line, i) => i > start && /^## /.test(line))
  const raw = lines.slice(start + 1, end === -1 ? lines.length : end).join('\n')
  const content = raw.replace(/<!--[\s\S]*?(?:-->|$)/g, '').trim()
  if (!content) return ['PR body: "## Decisions" section is empty (write "none" or name at least one "ADR NNNN")']
  if (/^(?:-\s+)?none\.?$/i.test(content)) return []
  // One `ADR` may lead a list (`ADR 0001, 0009`): every number in it counts.
  const named = [...content.matchAll(/\bADRs?\s+(\d{4}\b(?:(?:\s*,\s*|\s+and\s+|\s*,\s*and\s+)\d{4}\b)*)/gi)].flatMap((match) => match[1].match(/\d{4}/g))
  if (!named.length) return ['PR body: "## Decisions" must be "none" or name at least one "ADR NNNN"']
  const existing = new Set(adrNumbers)
  return [...new Set(named)]
    .filter((number) => !existing.has(number))
    .map((number) => `PR body: ADR ${number} is not in docs/adr`)
}

// Public repos can have branch protection for free; a private free-plan repo cannot, so only a public
// one is warned. protectedBranch: true, false, or null when it could not be read (no warning then).
export function protectionWarning(visibility, protectedBranch) {
  if (visibility !== 'public' || protectedBranch !== false) return null
  return 'the default branch has no branch protection: enable it on this public repo (required status checks, no direct push)'
}

export function mutationTargets(nameStatusZ, globs) {
  return parseNameStatus(nameStatusZ)
    .filter(({ status }) => status !== 'D')
    .map(({ paths }) => paths[paths.length - 1])
    .filter((path) => isSource(path) && !isTest(path) && matchesAny(path, globs))
}

const isSkipCheckedFile = (path) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(path)

// A skipped or `.only` test turns a failing run green or hides the rest of the suite.
// patch: `git diff -U0 --no-prefix`. Only added lines in test files count. A line the
// diff also removes (moved, re-indented) is not new, so it passes. Returns "path:line: text".
export function skippedTestLines(patch, patterns) {
  const regexes = patterns.map((pattern) => new RegExp(pattern))
  const removed = new Set()
  const added = []
  let path = null
  let line = 0
  for (const row of patch.split('\n')) {
    if (row.startsWith('+++ ')) path = row.slice(4).replace(/\t$/, '')
    else if (row.startsWith('--- ')) continue
    else if (row.startsWith('@@')) line = Number(row.match(/\+(\d+)/)[1])
    else if (row.startsWith('-')) removed.add(row.slice(1).trim())
    else if (row.startsWith('+')) {
      added.push({ path, line, text: row.slice(1) })
      line++
    }
  }
  return added
    .filter(({ path: file, text }) => file && isSkipCheckedFile(file) && !removed.has(text.trim()) && regexes.some((re) => re.test(text)))
    .map(({ path: file, line: at, text }) => `${file}:${at}: ${text.trim()}`)
}

const REQUIRED_SCRIPTS = ['check', 'lint', 'typecheck', 'test', 'format:check', 'depcruise', 'knip']

// repo: tracked path -> text ('' when the content isn't needed). Each finding names
// the CODING_STANDARDS.md section whose `tool` rule the missing piece enforces.
// visibility: 'public', 'private' or null when unknown. A public repo cannot opt out of the CI review.
export function auditWiring(repo, visibility = null) {
  const paths = Object.keys(repo)
  const text = (path) => repo[path] ?? ''
  const has = (path) => path in repo
  const workflows = paths.filter((path) => path.startsWith('.github/workflows/')).map(text)
  const reviewCaller = workflows.find((wf) => wf.includes('k-b3r/agent-config/.github/workflows/pr-review.yml'))
  let pkg = {}
  try {
    pkg = JSON.parse(text('package.json') || '{}')
  } catch {
    // An unparseable package.json shows up as every script missing.
  }
  const scripts = pkg.scripts ?? {}
  const agentConfig = pkg.agentConfig ?? {}
  const trackedEnv = paths.filter((path) => /(^|\/)\.env(\.[^/]+)?$/.test(path) && !path.endsWith('.example'))
  const adrEnabled = agentConfig.adr !== false
  const ciReviewWanted = agentConfig.ciReview !== false || visibility === 'public'
  const hasAdr = paths.some((path) => /^docs\/adr\/\d{4}-[^/]+\.md$/.test(path)) && has('docs/adr/README.md')
  const adrFinding = adrEnabled
    ? 'Architecture: add an ADR (docs/adr/NNNN-*.md) and docs/adr/README.md, or set package.json agentConfig.adr to false in a work repo'
    : 'Architecture: CONTEXT.md needs an "## Architecture" section when agentConfig.adr is false'

  const checks = [
    [has('CODING_STANDARDS.md'), 'Workflow: CODING_STANDARDS.md holds the project layer of the standards'],
    [
      // pi reads AGENTS.md and ignores CLAUDE.md when both exist; Claude Code reads CLAUDE.md. Either file may carry the pointer.
      text('AGENTS.md').includes('CODING_STANDARDS.md') || text('CLAUDE.md').includes('CODING_STANDARDS.md'),
      'Workflow: AGENTS.md or CLAUDE.md points to CODING_STANDARDS.md',
    ],
    [
      adrEnabled ? hasAdr : /^## Architecture/m.test(text('CONTEXT.md')),
      adrFinding,
    ],
    [paths.some((path) => /(^|\/)\.env(\.[^/]+)?\.example$/.test(path)), 'Security: an .env.example is committed'],
    [/^\/?\.env/m.test(text('.gitignore')), 'Security: .gitignore ignores .env files'],
    [!trackedEnv.length, `Security: no .env file is tracked (found ${trackedEnv.join(', ')})`],
    [
      REQUIRED_SCRIPTS.every((name) => name in scripts),
      `Workflow: package.json has scripts ${REQUIRED_SCRIPTS.filter((name) => !(name in scripts)).join(', ')}`,
    ],
    [/pre-push:[\s\S]*pnpm check/.test(text('lefthook.yml')), 'Workflow: lefthook.yml runs pnpm check on pre-push'],
    [/pre-commit:[\s\S]*gitleaks/.test(text('lefthook.yml')), 'Security: lefthook.yml scans staged changes with gitleaks on pre-commit'],
    [
      /commit-msg:[\s\S]*repo-checks commit-msg/.test(text('lefthook.yml')),
      'Version Control: lefthook.yml runs repo-checks commit-msg on commit-msg',
    ],
    [
      paths.some((path) => /^eslint\.config\.[cm]?[jt]s$/.test(path) && text(path).includes('@k-b3r/agent-config/eslint')),
      'Design: eslint config extends @k-b3r/agent-config/eslint',
    ],
    [
      text('.dependency-cruiser.cjs').includes('@k-b3r/agent-config/dependency-cruiser'),
      'Design: .dependency-cruiser.cjs extends @k-b3r/agent-config/dependency-cruiser',
    ],
    [paths.some((path) => /^knip\.(json|jsonc|ts|js)$/.test(path)), 'Refactoring: knip config finds dead code'],
    // The three places GitHub reads a default template from.
    [
      paths.some((path) => /^(\.github\/|docs\/)?pull_request_template\.md$/i.test(path)),
      'Workflow: .github/pull_request_template.md gives PR bodies their sections',
    ],
    [
      workflows.some((wf) => wf.includes('k-b3r/agent-config/.github/workflows/ci-typescript.yml')),
      'Workflow: a CI workflow calls k-b3r/agent-config ci-typescript.yml',
    ],
    [Boolean(reviewCaller) || !ciReviewWanted, 'Workflow: a workflow calls k-b3r/agent-config pr-review.yml'],
    [
      !reviewCaller || reviewCaller.includes('issue_comment'),
      'Workflow: pr-review caller triggers on issue_comment (for /approve)',
    ],
    [Boolean(agentConfig.appDbEnv), 'Testing: package.json agentConfig.appDbEnv names the app database env var'],
    [Boolean(agentConfig.entries?.length), 'Structure: package.json agentConfig.entries lists entry-file globs'],
  ]
  return checks.filter(([ok]) => !ok).map(([, finding]) => finding)
}

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
}

// [visibility, protected?] from the GitHub CLI; [null, null] when gh is missing, offline or not logged in.
function readProtection() {
  const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  try {
    const { visibility, nameWithOwner, defaultBranchRef } = JSON.parse(gh('repo', 'view', '--json', 'visibility,nameWithOwner,defaultBranchRef'))
    if (visibility !== 'PUBLIC') return [visibility.toLowerCase(), null]
    try {
      gh('api', `repos/${nameWithOwner}/branches/${defaultBranchRef.name}/protection`)
      return ['public', true]
    } catch (error) {
      return ['public', /Branch not protected|404/.test(String(error.stderr)) ? false : null]
    }
  } catch {
    return [null, null]
  }
}

const trackedAt = (ref) => git('ls-tree', '-r', '-z', '--name-only', ref).split('\0').filter(Boolean)
const showAt = (ref, path) => git('show', `${ref}:${path}`)

function loadConfig() {
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
  return { ...DEFAULTS, ...pkg.agentConfig, scripts: pkg.scripts ?? {} }
}

function report(name, problems, okMessage, hints = []) {
  if (problems.length) console.error(`${name}:\n  ${[...problems, ...hints].join('\n  ')}`)
  else console.log(`${name}: ${okMessage}`)
  return problems.length ? 1 : 0
}

const COMMANDS = {
  commits(base) {
    const shas = git('rev-list', '--no-merges', `${base}..HEAD`).split('\n').filter(Boolean)
    const problems = shas.flatMap((sha) => {
      const found = checkCommitMessage(git('log', '-1', '--format=%B', sha))
      return found.length ? [`${sha.slice(0, 7)} ${git('log', '-1', '--format=%s', sha).trim()}: ${found.join('; ')}`] : []
    })
    return report('commits', problems, `${shas.length} ok`, [REWORD_HINT])
  },
  // Same rule as `commits`, before the commit exists. Merge commits are
  // skipped there (--no-merges), so here too: `git pull` and `git merge`
  // keep their default messages.
  'commit-msg'(file) {
    if (existsSync(git('rev-parse', '--git-path', 'MERGE_HEAD').trim())) return report('commit-msg', [], 'merge, skipped')
    const message = readFileSync(file, 'utf8')
      .split('\n')
      .filter((line) => !line.startsWith('#'))
      .join('\n')
    return report('commit-msg', checkCommitMessage(message.trimStart()), 'ok')
  },
  'escape-hatches'(base, config) {
    const count = (ref) =>
      countEscapeHatches(sourcePaths(trackedAt(ref).join('\0'), config.escapeHatchExempt).map((p) => showAt(ref, p)))
    return report('escape-hatches', escapeHatchGrowth(count(base), count('HEAD')), `did not grow versus ${base}`)
  },
  'untested-modules'(base, config) {
    const added = newlyUntested(untestedModules(trackedAt(base), config), untestedModules(trackedAt('HEAD'), config))
    return report('untested-modules', added.map((p) => `${p}: add a sibling test`), `none added versus ${base}`)
  },
  'test-placement'() {
    return report('test-placement', misplacedTests(trackedAt('HEAD')), 'ok')
  },
  'entry-scripts'(_base, config) {
    const missing = entriesWithoutScript(trackedAt('HEAD'), config.scripts, config.entries)
    return report('entry-scripts', missing.map((p) => `${p}: add a package.json script`), 'ok')
  },
  'test-db-env'(_base, config) {
    if (!config.appDbEnv) return report('test-db-env', [], 'skipped (no agentConfig.appDbEnv)')
    const files = trackedAt('HEAD')
      .filter((path) => isSource(path) && path.startsWith('tests/'))
      .map((path) => ({ path, text: showAt('HEAD', path) }))
    const leaks = testDbEnvLeaks(files, config.appDbEnv)
    return report('test-db-env', leaks.map((p) => `${p}: use the test-only database env var`), 'ok')
  },
  'git-test-env'() {
    const paths = trackedAt('HEAD')
    const exists = new Set(paths)
    const read = (path) => ({ path, text: showAt('HEAD', path) })
    const tests = paths.filter((path) => isSource(path) && (isTest(path) || path.startsWith('tests/'))).map(read)
    const configs = paths.filter(isVitestConfig).map((path) => {
      const { text } = read(path)
      const dir = dirname(path)
      const setups = setupFilesOf(text).map((file) => normalize(join(dir, file))).filter((file) => exists.has(file)).map(read)
      return { path, text, setups }
    })
    return report('git-test-env', gitEnvProblems(tests, configs), 'ok')
  },

  // Prints the tier on stdout (for `$GITHUB_OUTPUT`) and why on stderr. Labels and body come from the
  // workflow: REVIEW_PR_LABELS (comma-separated) and REVIEW_PR_BODY (the PR body, which can only escalate).
  'review-tier'(base, config) {
    const labels = (process.env.REVIEW_PR_LABELS ?? '').split(',').map((label) => label.trim()).filter(Boolean)
    const { tier, reasons } = reviewTierFor({ base, labels, body: process.env.REVIEW_PR_BODY ?? '', config })
    console.log(tier)
    for (const reason of reasons) console.error(`  ${reason}`)
    // A glob list that matches nothing (a flat repo left on the module default) would quietly send every
    // PR, business logic included, to the cheap reviewer.
    const claudePaths = config.claudeReviewPaths ?? DEFAULTS.claudeReviewPaths
    if (!trackedAt('HEAD').some((path) => matchesAny(path, claudePaths))) {
      console.error(`warning: agentConfig.claudeReviewPaths (${claudePaths.join(', ')}) matches no tracked file, so no PR reaches the ${CLAUDE_TIER} reviewer on business-logic paths`)
    }
    return 0
  },
  'workflow-permissions'() {
    const files = trackedAt('HEAD')
      .filter((path) => /^\.github\/workflows\/.+\.ya?ml$/.test(path))
      .map((path) => ({ path, text: readFileSync(path, 'utf8') }))
    return report('workflow-permissions', writeAllWorkflows(files).map((p) => `${p}: replace write-all with the scopes the job needs`), 'ok')
  },
  'diff-size'(base, config) {
    if (process.env.ALLOW_LARGE_DIFF === 'true') return report('diff-size', [], 'skipped (label large-diff-approved)')
    const entries = parseNumstat(git('diff', '--numstat', '-z', `${base}...HEAD`))
    const moved = movedLinesByFile(git(...GIT_DIFF_COLORS, 'diff', ...GIT_DIFF_MOVED, `${base}...HEAD`))
    const { lines, largest, moved: movedTotal } = diffSize(entries, config, moved)
    const problems =
      lines > config.maxDiffLines
        ? [`${lines} changed lines, limit ${config.maxDiffLines}: split into stacked PRs (largest: ${largest.join(', ')}) or label large-diff-approved`]
        : []
    const movedNote = movedTotal ? `, ${movedTotal} moved lines not counted` : ''
    return report('diff-size', problems, `${lines} changed lines versus ${base}${movedNote}, limit ${config.maxDiffLines}`)
  },
  // Per commit, not over the whole PR: a contract test added in one commit and edited in a later one
  // shows as a plain add in the cumulative diff. Merge commits are skipped (they bring other PRs' files).
  'contracts-unmodified'(base) {
    if (process.env.ALLOW_CONTRACT_CHANGES === 'true') {
      return report('contracts-unmodified', [], 'skipped (label contract-change-approved)')
    }
    const shas = git('rev-list', '--no-merges', '--reverse', `${base}..HEAD`).split('\n').filter(Boolean)
    const problems = shas.flatMap((sha) =>
      changedContractTests(git('diff-tree', '--no-commit-id', '--name-status', '-r', '-z', '-M', '--root', sha)).map(
        (entry) => `${sha.slice(0, 7)} ${entry}: contract tests are never edited; fix the contract comment and have its author update the test, or label contract-change-approved`,
      ),
    )
    return report('contracts-unmodified', problems, `no contract test changed in any commit versus ${base}`)
  },
  'skip-only'(base, config) {
    const patch = git('-c', 'core.quotepath=off', 'diff', '-U0', '--no-prefix', `${base}...HEAD`)
    const problems = skippedTestLines(patch, config.skipPatterns).map(
      (found) => `${found}: fix or delete the test instead of skipping it`,
    )
    return report('skip-only', problems, `no test skipped or isolated versus ${base}`)
  },
  adr(base, config) {
    if (config.adr === false) return report('adr', [], 'skipped (agentConfig.adr is false)')
    const headPaths = trackedAt('HEAD')
    const headAdrs = headPaths.filter(isAdrPath).map((path) => ({ path, text: showAt('HEAD', path) }))
    const readme = headPaths.includes('docs/adr/README.md') ? showAt('HEAD', 'docs/adr/README.md') : null
    const problems = adrFileProblems(headAdrs, readme)
    if (process.env.ALLOW_ADR_CHANGES !== 'true') {
      const mergeBase = git('merge-base', base, 'HEAD').trim()
      const baseAdrs = trackedAt(mergeBase)
        .filter(isAdrPath)
        .map((path) => ({ path, text: showAt(mergeBase, path) }))
      problems.push(...adrHistoryProblems(baseAdrs, headAdrs))
    }
    if (process.env.CHECK_DECISIONS === 'true') {
      const numbers = headAdrs.map(({ path }) => basename(path).match(/^(\d{4})-/)?.[1]).filter(Boolean)
      problems.push(
        ...decisionProblems(process.env.PR_BODY ?? '', numbers).map(
          (problem) => `${problem}: edit the PR body, then push or close and reopen the PR (a re-run sees the old body)`,
        ),
      )
    }
    const waived =
      process.env.ALLOW_ADR_CHANGES === 'true' ? ', existing ADR changes waived (label adr-change-approved)' : ''
    return report('adr', problems, `ok${waived}`)
  },
  'mutation-targets'(base, config) {
    const targets = mutationTargets(git('diff', '--name-status', '-z', '-M', `${base}...HEAD`), config.mutationPaths)
    for (const target of targets) console.log(target)
    return 0
  },
  audit() {
    const WANTED = /(^|\/)(AGENTS|CLAUDE|CONTEXT)\.md$|^\.gitignore$|^lefthook\.yml$|^eslint\.config\.|^\.dependency-cruiser\.cjs$|^package\.json$|^\.github\/workflows\//
    const repo = Object.fromEntries(
      trackedAt('HEAD').map((path) => [path, WANTED.test(path) ? readFileSync(path, 'utf8') : '']),
    )
    const protection = readProtection()
    const code = report('audit', auditWiring(repo, process.env.REPO_VISIBILITY || protection[0]), 'every shared check is wired')
    const warning = protectionWarning(...protection)
    if (warning) console.error(`warning: ${warning}`)
    return code
  },
}

const NEEDS_BASE = new Set(['commits', 'escape-hatches', 'untested-modules', 'diff-size', 'contracts-unmodified', 'skip-only', 'adr', 'mutation-targets', 'review-tier', 'all'])
const NOT_IN_ALL = new Set(['commit-msg', 'mutation-targets', 'review-tier'])

function main([command, base]) {
  if (!(command in COMMANDS) && command !== 'all') {
    console.error(`usage: repo-checks <${[...Object.keys(COMMANDS), 'all'].join('|')}> [base-ref]`)
    return 2
  }
  if (command === 'commit-msg' && !base) {
    console.error('repo-checks commit-msg needs the message file, e.g. .git/COMMIT_EDITMSG')
    return 2
  }
  if (NEEDS_BASE.has(command) && !base) {
    console.error(`repo-checks ${command} needs a base ref, e.g. origin/main`)
    return 2
  }
  const config = loadConfig()
  const run = command === 'all' ? Object.keys(COMMANDS).filter((name) => !NOT_IN_ALL.has(name)) : [command]
  // Run every check even after a failure, so one run reports them all.
  return run.map((name) => COMMANDS[name](base, config)).some(Boolean) ? 1 : 0
}

// realpath: package managers expose the bin through a symlink.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)))
}
