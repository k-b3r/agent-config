import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { approvalState, gateDecision, reviewSettled, confidenceTier, gateComment, GATE_MARKER, prDiffUnchanged, mergeDecision, mergeIfReady, protectedGate, reviewCovered, reviewReusable, REVIEW_COVERED_STEP, sameChange, workflowGate } from './pr-automation.mjs'

const SHA = 'abc123'
const greenPr = {
  number: 7,
  state: 'OPEN',
  isDraft: false,
  labels: [{ name: 'automerge' }, { name: 'confidence-high' }],
  headRefName: 'buy-30-lint',
  headRefOid: SHA,
  baseRefName: 'main',
}
const greenChecks = [
  { name: 'ci / static checks', status: 'completed', conclusion: 'success' },
  { name: 'integration / integration tests', status: 'completed', conclusion: 'skipped' },
  { name: 'review / gate', status: 'completed', conclusion: 'success' },
  { name: 'merge / auto-merge evaluate', status: 'in_progress', conclusion: null },
]
const ready = { pr: greenPr, checks: greenChecks, behindBy: 0, sha: SHA }
const failed = (decision) => decision.conditions.filter((c) => !c.ok).map((c) => c.name)

test('mergeDecision merges a labelled, green, up-to-date PR and ignores its own in-progress check', () => {
  const decision = mergeDecision(ready)
  assert.equal(decision.merge, true)
  assert.deepEqual(failed(decision), [])
})

test('mergeDecision ignores the confidence label job, running or cancelled', () => {
  for (const check of [
    { name: 'merge / confidence', status: 'in_progress', conclusion: null },
    { name: 'merge / confidence', status: 'completed', conclusion: 'cancelled' },
  ]) {
    assert.equal(mergeDecision({ ...ready, checks: [...greenChecks, check] }).merge, true)
  }
})

test('mergeDecision holds a PR without the automerge label', () => {
  const decision = mergeDecision({ ...ready, pr: { ...greenPr, labels: [{ name: 'confidence-high' }] } })
  assert.equal(decision.merge, false)
  assert.deepEqual(failed(decision), ['labelled automerge'])
})

test('mergeDecision holds a draft and a PR whose head moved past the evaluated commit', () => {
  assert.deepEqual(failed(mergeDecision({ ...ready, pr: { ...greenPr, isDraft: true } })), ['open and ready'])
  assert.deepEqual(failed(mergeDecision({ ...ready, sha: 'older' })), ['head is the evaluated commit'])
})

test('mergeDecision holds on agent-changes-requested and on needs-human until human-approved', () => {
  assert.deepEqual(failed(mergeDecision(withLabels('automerge', 'confidence-high', 'agent-changes-requested'))), ['no agent-changes-requested'])
  assert.deepEqual(failed(mergeDecision(withLabels('automerge', 'confidence-high', 'needs-human'))), ['no needs-human, or human-approved'])
  assert.equal(mergeDecision(withLabels('automerge', 'confidence-high', 'needs-human', 'human-approved')).merge, true)
})

test('mergeDecision holds while any other check is pending or failed and names it', () => {
  const pending = [...greenChecks, { name: 'e2e / e2e tests', status: 'queued', conclusion: null }]
  const decision = mergeDecision({ ...ready, checks: pending })
  assert.deepEqual(failed(decision), ['all checks finished green'])
  assert.match(decision.conditions.find((c) => !c.ok).detail, /e2e \/ e2e tests: queued/)
  const red = greenChecks.map((c) => (c.name === 'ci / static checks' ? { ...c, conclusion: 'failure' } : c))
  assert.match(mergeDecision({ ...ready, checks: red }).conditions.find((c) => !c.ok).detail, /static checks: failure/)
})

test('mergeDecision judges each check by its newest run that was not skipped', () => {
  const at = (check, startedAt) => ({ ...check, started_at: startedAt })
  const gate = (conclusion, startedAt) => at({ name: 'review / gate', status: 'completed', conclusion }, startedAt)
  const others = greenChecks.filter((c) => !c.name.endsWith('gate'))
  // A label event that can't change the verdict skips the gate; the earlier verdict stands.
  assert.equal(mergeDecision({ ...ready, checks: [...others, gate('success', 't1'), gate('skipped', 't2')] }).merge, true)
  // A failed gate fixed by a later run (e.g. human-approved added) no longer holds the PR.
  assert.equal(mergeDecision({ ...ready, checks: [...others, gate('failure', 't1'), gate('success', 't2')] }).merge, true)
  assert.deepEqual(failed(mergeDecision({ ...ready, checks: [...others, gate('success', 't1'), gate('failure', 't2')] })), [
    'all checks finished green',
    'gate passed',
  ])
  assert.deepEqual(failed(mergeDecision({ ...ready, checks: [...others, gate('skipped', 't1')] })), ['gate passed'])
})

test('mergeDecision requires a passed gate and an up-to-date branch', () => {
  const noGate = greenChecks.filter((c) => !c.name.endsWith('gate'))
  assert.deepEqual(failed(mergeDecision({ ...ready, checks: noGate })), ['gate passed'])
  assert.deepEqual(failed(mergeDecision({ ...ready, behindBy: 2 })), ['up to date with main'])
})

function fakeGh(responses) {
  const calls = []
  const gh = (args) => {
    calls.push(args)
    const key = Object.keys(responses).find((prefix) => args.join(' ').startsWith(prefix))
    if (key === undefined) throw new Error(`unexpected gh call: ${args.join(' ')}`)
    return responses[key]
  }
  return { gh, calls }
}

const apiResponses = (pr) => ({
  [`api repos/o/r/commits/${SHA}/pulls`]: JSON.stringify([{ number: 7, state: 'open' }]),
  'pr view 7': JSON.stringify(pr),
  [`api repos/o/r/commits/${SHA}/check-runs`]: JSON.stringify({ check_runs: greenChecks }),
  [`api repos/o/r/compare/main...${SHA}`]: JSON.stringify({ behind_by: 0 }),
  'api --paginate repos/o/r/issues/7/comments': '',
  'pr merge 7': '',
})

test('mergeIfReady merges with the merge <branch> subject, pinned to the evaluated commit', () => {
  const { gh, calls } = fakeGh(apiResponses(greenPr))
  const lines = []
  const decision = mergeIfReady({ repo: 'o/r', sha: SHA, gh, report: (line) => lines.push(line) })
  assert.equal(decision.merge, true)
  const merge = calls.find((args) => args[1] === 'merge')
  assert.deepEqual(merge, ['pr', 'merge', '7', '--repo', 'o/r', '--merge', '--subject', 'merge buy-30-lint', '--body', '', '--match-head-commit', SHA])
  assert.match(lines.join('\n'), /merged/)
})

test('mergeIfReady reports the failed conditions and does not merge a held PR', () => {
  const { gh, calls } = fakeGh(apiResponses({ ...greenPr, labels: [] }))
  const lines = []
  mergeIfReady({ repo: 'o/r', sha: SHA, gh, report: (line) => lines.push(line) })
  assert.equal(calls.some((args) => args[1] === 'merge'), false)
  assert.match(lines.join('\n'), /\| labelled automerge \| no \|/)
})

test('mergeIfReady does nothing when no open PR has the commit', () => {
  const { gh, calls } = fakeGh({ [`api repos/o/r/commits/${SHA}/pulls`]: JSON.stringify([{ number: 7, state: 'closed' }]) })
  const lines = []
  assert.equal(mergeIfReady({ repo: 'o/r', sha: SHA, gh, report: (line) => lines.push(line) }), null)
  assert.equal(calls.length, 1)
  assert.match(lines.join('\n'), /no open PR/)
})

const prDiff = (indexLine, hunkHeader, context) => `diff --git a/src/a.ts b/src/a.ts
${indexLine}
--- a/src/a.ts
+++ b/src/a.ts
${hunkHeader}
 ${context}
-old line
+new line
`

test('sameChange treats a diff that only moved (new blob ids, shifted line numbers) as the same change', () => {
  const before = prDiff('index 1111111..2222222 100644', '@@ -10,3 +10,3 @@ function f() {', 'kept')
  const after = prDiff('index 3333333..4444444 100644', '@@ -14,3 +14,3 @@ function f() {', 'kept')
  assert.equal(sameChange(before, after), true)
})

test('sameChange sees an edited line or changed context as a different change', () => {
  const before = prDiff('index 1111111..2222222 100644', '@@ -10,3 +10,3 @@', 'kept')
  assert.equal(sameChange(before, before.replace('+new line', '+newer line')), false)
  assert.equal(sameChange(before, prDiff('index 1111111..2222222 100644', '@@ -10,3 +10,3 @@', 'changed by main')), false)
})

const generatedDiff = (path, line) => `diff --git a/${path} b/${path}
index 5555555..6666666 100644
--- a/${path}
+++ b/${path}
@@ -1,1 +1,1 @@
-old ${line}
+new ${line}
`

test('sameChange ignores files under the generated paths it is given', () => {
  const code = prDiff('index 1111111..2222222 100644', '@@ -10,3 +10,3 @@', 'kept')
  const before = generatedDiff('docs-site/index.html', 'v1') + code
  const after = generatedDiff('docs-site/index.html', 'v2') + code + generatedDiff('docs-site/new/page.html', 'v1')
  assert.equal(sameChange(before, after, ['docs-site']), true)
  assert.equal(sameChange(code, after, ['docs-site/']), true)
})

test('sameChange still sees a change outside the generated paths, or in a path that only shares their prefix', () => {
  const code = prDiff('index 1111111..2222222 100644', '@@ -10,3 +10,3 @@', 'kept')
  const before = generatedDiff('docs-site/index.html', 'v1') + code
  assert.equal(sameChange(before, before.replace('+new line', '+newer line'), ['docs-site']), false)
  assert.equal(sameChange(code, code + generatedDiff('docs-site-src/page.md', 'v1'), ['docs-site']), false)
  assert.equal(sameChange(before, code), false)
})

test('prDiffUnchanged ignores a push that only regenerated files under the generated paths', () => {
  const code = prDiff('index 1111111..2222222 100644', '@@ -10,3 +10,3 @@', 'kept')
  const { gh } = fakeGh({
    'api -H Accept: application/vnd.github.diff repos/o/r/compare/main...old': code,
    'api -H Accept: application/vnd.github.diff repos/o/r/compare/main...new': code + generatedDiff('docs-site/a.html', 'v1'),
  })
  assert.equal(prDiffUnchanged({ repo: 'o/r', base: 'main', before: 'old', after: 'new', generatedPaths: ['docs-site'], gh }), true)
  assert.equal(prDiffUnchanged({ repo: 'o/r', base: 'main', before: 'old', after: 'new', gh }), false)
})

test('prDiffUnchanged compares the PR diff against its base before and after the push', () => {
  const diff = prDiff('index 1111111..2222222 100644', '@@ -10,3 +10,3 @@', 'kept')
  const { gh, calls } = fakeGh({
    'api -H Accept: application/vnd.github.diff repos/o/r/compare/main...old': diff,
    'api -H Accept: application/vnd.github.diff repos/o/r/compare/main...new': diff.replace('@@ -10,3 +10,3 @@', '@@ -12,3 +12,3 @@'),
  })
  assert.equal(prDiffUnchanged({ repo: 'o/r', base: 'main', before: 'old', after: 'new', gh }), true)
  assert.equal(calls.length, 2)
})

test('prDiffUnchanged is false when the PR diff changed or cannot be fetched', () => {
  const diff = prDiff('index 1111111..2222222 100644', '@@ -10,3 +10,3 @@', 'kept')
  const changed = fakeGh({
    'api -H Accept: application/vnd.github.diff repos/o/r/compare/main...old': diff,
    'api -H Accept: application/vnd.github.diff repos/o/r/compare/main...new': diff.replace('+new line', '+other line'),
  })
  assert.equal(prDiffUnchanged({ repo: 'o/r', base: 'main', before: 'old', after: 'new', gh: changed.gh }), false)
  const failing = fakeGh({})
  assert.equal(prDiffUnchanged({ repo: 'o/r', base: 'main', before: 'old', after: 'new', gh: failing.gh }), false)
})

const reviewRuns = (jobsByRun) => ({
  'api repos/o/r/actions/runs?head_sha=old&event=pull_request&per_page=100': JSON.stringify({
    workflow_runs: Object.keys(jobsByRun).map((id) => ({ id: Number(id) })),
  }),
  ...Object.fromEntries(
    Object.entries(jobsByRun).map(([id, jobs]) => [`api repos/o/r/actions/runs/${id}/jobs`, JSON.stringify({ jobs })]),
  ),
})
const reviewJob = (conclusion) => ({
  name: 'review / agent-review',
  steps: [{ name: 'Run anthropics/claude-code-action@v1', conclusion: 'success' }, { name: REVIEW_COVERED_STEP, conclusion }],
})

test('reviewCovered is true when an agent-review job on the commit marked its diff as reviewed', () => {
  const { gh } = fakeGh(reviewRuns({ 1: [{ name: 'ci / unit tests', steps: [] }], 2: [reviewJob('success')] }))
  assert.equal(reviewCovered({ repo: 'o/r', sha: 'old', gh }), true)
})

test('reviewCovered is false when the review on the commit failed, was skipped or never ran', () => {
  for (const jobs of [[reviewJob('skipped')], [{ name: 'review / agent-review', steps: [] }], []]) {
    const { gh } = fakeGh(reviewRuns({ 3: jobs }))
    assert.equal(reviewCovered({ repo: 'o/r', sha: 'old', gh }), false)
  }
})

test('reviewCovered is false when the runs cannot be fetched', () => {
  const { gh } = fakeGh({})
  assert.equal(reviewCovered({ repo: 'o/r', sha: 'old', gh }), false)
})

const prLabels = (...names) => ({
  'api repos/o/r/issues/7/labels': JSON.stringify(names.map((name) => ({ name }))),
})

test('reviewReusable reuses a covered passing review when the tree is identical', () => {
  const { gh } = fakeGh({ ...reviewRuns({ 2: [reviewJob('success')] }), ...prLabels('automerge') })
  assert.equal(reviewReusable({ repo: 'o/r', sha: 'old', pr: 7, gh }), true)
})

test('reviewReusable re-reviews an identical-tree rewrite after a blocked review (blocker fixed in the message or history)', () => {
  const { gh } = fakeGh({ ...reviewRuns({ 2: [reviewJob('success')] }), ...prLabels('agent-changes-requested') })
  assert.equal(reviewReusable({ repo: 'o/r', sha: 'old', pr: 7, gh }), false)
})

test('reviewReusable re-reviews when the previous review is not covered or the labels cannot be fetched', () => {
  const uncovered = fakeGh({ ...reviewRuns({ 3: [reviewJob('skipped')] }), ...prLabels() })
  assert.equal(reviewReusable({ repo: 'o/r', sha: 'old', pr: 7, gh: uncovered.gh }), false)
  const noLabels = fakeGh(reviewRuns({ 2: [reviewJob('success')] }))
  assert.equal(reviewReusable({ repo: 'o/r', sha: 'old', pr: 7, gh: noLabels.gh }), false)
})

const WF = '.github/workflows/review.yml'
const gateGh = ({ files, states = [], labels = [] }) =>
  fakeGh({
    'pr diff 7': files.join('\n') + '\n',
    'api --paginate': states.map((s) => `${s}\n`).join(''),
    'api repos/o/r/issues/7/labels': JSON.stringify(labels.map((name) => ({ name }))),
    'pr edit': '',
    'pr comment': '',
  })
const gateRun = (mode, opts) => {
  const { gh, calls } = gateGh(opts)
  const result = workflowGate({ mode, repo: 'o/r', pr: 7, path: WF, gh })
  return { result, edits: calls.filter((a) => a[1] === 'edit'), comments: calls.filter((a) => a[1] === 'comment') }
}

test('workflowGate flag labels a PR that changes the workflow and comments once with the marker', () => {
  const first = gateRun('flag', { files: [WF, 'a.ts'] })
  assert.equal(first.result, 'flagged')
  assert.deepEqual(first.edits[0].slice(-2), ['--add-label', 'needs-human'])
  assert.match(first.comments[0].at(-1), /^<!-- gate:needs-human-workflow-changed:flagged -->/)
  const again = gateRun('flag', { files: [WF], states: ['flagged'] })
  assert.equal(again.comments.length, 0)
})

test('workflowGate flag does nothing when the workflow is not in the diff', () => {
  const run = gateRun('flag', { files: ['a.ts'] })
  assert.deepEqual([run.result, run.edits.length, run.comments.length], ['none', 0, 0])
})

test('workflowGate unflag drops the gate-added label once the workflow left the diff', () => {
  const run = gateRun('unflag', { files: ['a.ts'], states: ['flagged'], labels: ['needs-human'] })
  assert.equal(run.result, 'dropped')
  assert.deepEqual(run.edits[0].slice(-2), ['--remove-label', 'needs-human'])
  assert.match(run.comments[0].at(-1), /^<!-- gate:needs-human-workflow-changed:dropped -->/)
})

test('workflowGate unflag keeps a needs-human the gate did not add (no marker) and one while the workflow is still changed', () => {
  assert.equal(gateRun('unflag', { files: ['a.ts'], labels: ['needs-human'] }).result, 'none')
  assert.equal(gateRun('unflag', { files: [WF], states: ['flagged'], labels: ['needs-human'] }).result, 'none')
})

test('workflowGate unflag acts once: a dropped marker, or an already removed label, changes nothing', () => {
  assert.equal(gateRun('unflag', { files: ['a.ts'], states: ['flagged', 'dropped'], labels: ['needs-human'] }).result, 'none')
  const run = gateRun('unflag', { files: ['a.ts'], states: ['flagged'], labels: [] })
  assert.deepEqual([run.result, run.edits.length], ['none', 0])
})

test('workflowGate flag after a drop flags again with a fresh marker', () => {
  const run = gateRun('flag', { files: [WF], states: ['flagged', 'dropped'] })
  assert.match(run.comments[0].at(-1), /:flagged -->/)
})

const withLabels = (...names) => ({ ...ready, pr: { ...greenPr, labels: names.map((name) => ({ name })) } })

test('mergeDecision merges only at confidence-high', () => {
  assert.equal(mergeDecision(withLabels('automerge', 'confidence-high')).merge, true)
  for (const tier of ['confidence-medium', 'confidence-low', 'confidence-pending']) {
    const decision = mergeDecision(withLabels('automerge', tier))
    assert.equal(decision.merge, false, tier)
    assert.deepEqual(failed(decision), ['confidence-high (or human-approved)'])
  }
  assert.deepEqual(failed(mergeDecision(withLabels('automerge'))), ['confidence-high (or human-approved)'])
})

test('mergeDecision lets pending win over a stale high, and the lowest tier win over the rest', () => {
  assert.equal(confidenceTier(['confidence-high', 'confidence-pending']), 'pending')
  assert.equal(confidenceTier(['confidence-high', 'confidence-medium']), 'medium')
  assert.equal(confidenceTier(['confidence-medium', 'confidence-low']), 'low')
  assert.equal(confidenceTier(['automerge']), 'none')
  assert.equal(mergeDecision(withLabels('automerge', 'confidence-high', 'confidence-pending')).merge, false)
})

test('mergeDecision holds needs-human even at confidence-high, human-approved is the human call', () => {
  assert.equal(mergeDecision(withLabels('automerge', 'confidence-high', 'needs-human')).merge, false)
  assert.equal(mergeDecision(withLabels('automerge', 'confidence-medium', 'needs-human', 'human-approved')).merge, true)
})

test('gateComment names the tier or needs-human, and is null when neither blocks', () => {
  assert.match(gateComment({ conditions: mergeDecision(withLabels('automerge', 'confidence-medium')).conditions }), /confidence-medium/)
  assert.match(gateComment({ conditions: mergeDecision(withLabels('automerge')).conditions }), /no confidence label/)
  assert.match(gateComment({ conditions: mergeDecision(withLabels('automerge', 'confidence-high', 'needs-human')).conditions }), /needs-human/)
  assert.equal(gateComment({ conditions: mergeDecision(ready).conditions }), null)
})

function holdGh({ labels, comments = [] }) {
  const calls = []
  const store = [...comments]
  const gh = (args) => {
    calls.push(args)
    const url = args.find((a) => a.startsWith('repos/')) ?? ''
    if (url.endsWith(`commits/${SHA}/pulls`)) return JSON.stringify([{ number: 7, state: 'open' }])
    if (args[0] === 'pr' && args[1] === 'view') return JSON.stringify({ ...greenPr, labels: labels.map((name) => ({ name })) })
    if (url.includes('check-runs')) return JSON.stringify({ check_runs: greenChecks })
    if (url.includes('/compare/')) return JSON.stringify({ behind_by: 0 })
    if (url.endsWith('/issues/7/comments') && args.includes('--paginate')) return store.map((c) => JSON.stringify(c)).join('\n')
    if (args[0] === 'pr' && args[1] === 'comment') store.push({ id: 1, body: args[args.indexOf('--body') + 1] })
    if (args.includes('PATCH')) store[0].body = args.find((a) => a.startsWith('body=')).slice(5)
    return ''
  }
  return { gh, calls, store }
}
const writes = (calls, what) => calls.filter((a) => (what === 'merge' ? a[1] === 'merge' : a[1] === 'comment' || a.includes('PATCH')))

test('mergeIfReady comments once when held for confidence, then edits it in place, never duplicates', () => {
  const env = holdGh({ labels: ['automerge', 'confidence-medium'] })
  mergeIfReady({ repo: 'o/r', sha: SHA, gh: env.gh, report: () => {} })
  assert.equal(env.store.length, 1)
  assert.ok(env.store[0].body.includes(GATE_MARKER))
  const before = env.calls.length
  mergeIfReady({ repo: 'o/r', sha: SHA, gh: env.gh, report: () => {} })
  assert.equal(writes(env.calls.slice(before), 'comment').length, 0, 'same text: no write')
  assert.equal(writes(env.calls, 'merge').length, 0)
  env.calls.length = 0
  env.store[0].body = `${GATE_MARKER}\nold text`
  mergeIfReady({ repo: 'o/r', sha: SHA, gh: env.gh, report: () => {} })
  assert.equal(env.store.length, 1)
  assert.equal(env.calls.filter((a) => a.includes('PATCH')).length, 1)
})

test('mergeIfReady merges at confidence-high and updates an earlier hold comment', () => {
  const env = holdGh({ labels: ['automerge', 'confidence-high'], comments: [{ id: 5, body: `${GATE_MARKER}\nheld` }] })
  mergeIfReady({ repo: 'o/r', sha: SHA, gh: env.gh, report: () => {} })
  assert.equal(writes(env.calls, 'merge').length, 1)
  assert.equal(env.store.length, 1)
  assert.match(env.store[0].body, /merging/)
})

test('mergeIfReady posts no comment on a PR without automerge', () => {
  const env = holdGh({ labels: ['confidence-medium'] })
  mergeIfReady({ repo: 'o/r', sha: SHA, gh: env.gh, report: () => {} })
  assert.equal(env.store.length, 0)
})

const protectedRun = (mode, opts) => {
  const { gh, calls } = gateGh(opts)
  const result = protectedGate({ mode, repo: 'o/r', pr: 7, gh })
  return { result, edits: calls.filter((a) => a[1] === 'edit'), comments: calls.filter((a) => a[1] === 'comment') }
}

test('protectedGate flags a PR that changes the standards, agent files, PR template or a workflow', () => {
  for (const file of ['CODING_STANDARDS.md', 'AGENTS.md', 'docs/CLAUDE.md', 'REVIEW.md', '.github/pull_request_template.md', '.github/workflows/ci.yml']) {
    const run = protectedRun('flag', { files: ['a.ts', file] })
    assert.equal(run.result, 'flagged', file)
    assert.deepEqual(run.edits[0].slice(-2), ['--add-label', 'needs-human'])
    assert.match(run.comments[0].at(-1), /^<!-- gate:needs-human-protected-paths:flagged -->/)
    assert.match(run.comments[0].at(-1), new RegExp(file.replace(/[.]/g, '\\.')))
  }
})

test('protectedGate leaves other files alone and comments once', () => {
  const none = protectedRun('flag', { files: ['src/a.ts', 'README.md', 'docs/guide.md'] })
  assert.deepEqual([none.result, none.edits.length, none.comments.length], ['none', 0, 0])
  const again = protectedRun('flag', { files: ['REVIEW.md'], states: ['flagged'] })
  assert.deepEqual([again.result, again.edits.length, again.comments.length], ['flagged', 1, 0])
})

test('protectedGate unflag drops only its own label, once the protected files left the diff', () => {
  const dropped = protectedRun('unflag', { files: ['a.ts'], states: ['flagged'], labels: ['needs-human'] })
  assert.equal(dropped.result, 'dropped')
  assert.deepEqual(dropped.edits[0].slice(-2), ['--remove-label', 'needs-human'])
  const foreign = protectedRun('unflag', { files: ['a.ts'], labels: ['needs-human'] })
  assert.deepEqual([foreign.result, foreign.edits.length], ['none', 0])
  const still = protectedRun('unflag', { files: ['AGENTS.md'], states: ['flagged'], labels: ['needs-human'] })
  assert.equal(still.result, 'none')
})

test('mergeDecision holds a PR that needs an agent review until it completed or a human approved', () => {
  const held = mergeDecision(withLabels('automerge', 'confidence-high', 'needs-agent-review'))
  assert.deepEqual(failed(held), ['no needs-agent-review, or human-approved'])
  assert.match(gateComment(held), /agent review that did not complete/)
  assert.equal(mergeDecision(withLabels('automerge', 'needs-agent-review', 'human-approved')).merge, true)
})

// event: a push (or open) runs the review job; a label event skips it and judges from labels and evidence.
const pushed = (review, labels = [], extra = {}) => ({ reviewResult: 'success', review, labels, ...extra })
const labelled = (labels, extra = {}) => ({ reviewResult: 'skipped', labels, evidence: true, ...extra })
const NEEDS = 'needs-agent-review'
const FRESH = { approval: 'fresh' }

test('gateDecision table: review evidence, labels, approval and event', () => {
  const table = [
    ['tier none', pushed('none'), true],
    ['completed review', pushed('done'), true],
    ['review skipped by the action', pushed('skipped', [NEEDS]), false, /workflow file differs/],
    ['review failed', pushed('failed', [NEEDS]), false, /review failed/],
    ['review cancelled', pushed('cancelled', [NEEDS]), false, /cancelled/],
    ['no state reported', pushed(''), false, /needs an agent review/],
    ['waived, approval since removed', pushed('waived', [NEEDS]), false, /approval that is gone/],
    ['job failed', pushed('done', [], { reviewResult: 'failure' }), false, /review failed/],
    ['job cancelled', pushed('', [NEEDS], { reviewResult: 'cancelled' }), false, /cancelled/],
    ['done but label still on', pushed('done', [NEEDS]), false, /needs an agent review/],
    ['failed, fresh approval', pushed('failed', [NEEDS], FRESH), true],
    ['skipped, fresh approval', pushed('skipped', [NEEDS, 'needs-human'], FRESH), true],
    ['blocked, fresh approval', pushed('done', ['agent-changes-requested'], FRESH), false, /requested changes/],
    ['needs-human', pushed('done', ['needs-human']), false, /human decision/],
    ['needs-human on tier none', pushed('none', ['needs-human']), false, /human decision/],
    ['carried approval waives needs-human', pushed('done', ['needs-human'], { approval: 'carried' }), true],
    ['carried approval, failed review', pushed('failed', [NEEDS], { approval: 'carried' }), false, /review failed/],
    ['stale approval, needs-human', pushed('done', ['needs-human'], { approval: 'stale' }), false, /human decision/],
    ['stale approval, failed review', pushed('failed', [], { approval: 'stale' }), false, /review failed/],
    ['label event, review pending', labelled([NEEDS]), false, /has not completed/],
    ['label event, reviewed or tier none', labelled([]), true],
    ['label event, label removed by hand', labelled([], { evidence: false }), false, /no completed review/],
    ['label event, carried approval, no review', labelled([], { evidence: false, approval: 'carried' }), false, /no completed review/],
    ['label event, stale approval, no review', labelled([], { evidence: false, approval: 'stale' }), false, /no completed review/],
    ['label event, fresh approval, no review', labelled([NEEDS], { evidence: false, ...FRESH }), true],
    ['label event, needs-human', labelled(['needs-human']), false, /human decision/],
    ['label event, blocked', labelled(['agent-changes-requested']), false, /requested changes/],
  ]
  for (const [name, input, pass, message] of table) {
    const result = gateDecision(input)
    assert.equal(result.pass, pass, `${name}: ${result.message}`)
    if (message) assert.match(result.message, message, name)
  }
})

test('reviewSettled takes the completed-review step or the step that dropped the label as evidence', () => {
  const job = (name, conclusion) => ({ name: 'review / agent-review', steps: [{ name, conclusion }] })
  const settled = (jobs) => reviewSettled({ repo: 'o/r', sha: 'old', gh: fakeGh(reviewRuns({ 1: jobs })).gh })
  assert.equal(settled([job(REVIEW_COVERED_STEP, 'success')]), true)
  assert.equal(settled([job('Drop needs-agent-review', 'success')]), true)
  assert.equal(settled([job('Drop needs-agent-review', 'skipped')]), false)
  assert.equal(settled([]), false)
  assert.equal(reviewSettled({ repo: 'o/r', sha: 'old', gh: fakeGh({}).gh }), false)
})

// Heads `a` (pushed on day 1) then `b` (day 3, as a draft: the run exists, its jobs are skipped).
const run = (head_sha, day) => ({ head_sha, created_at: `2026-01-0${day}T00:00:00Z` })
const approvalGh = ({ labels = ['human-approved'], added = [2], head = 'b', runs = [run('a', 1), run('b', 3), run('b', 5)], sameDiff = false }) =>
  (args) => {
    const key = args.join(' ')
    if (key.endsWith('issues/7/labels')) return JSON.stringify(labels.map((name) => ({ name })))
    if (key.includes('issues/7/events')) return added.map((day) => `2026-01-0${day}T00:00:00Z\n`).join('')
    if (key.endsWith('pulls/7')) return JSON.stringify({ head: { sha: head, ref: 'feat' }, base: { ref: 'main' } })
    if (key.includes('actions/runs/9')) return '42\n'
    if (key.includes('workflows/42/runs?event=pull_request&branch=feat')) return JSON.stringify({ workflow_runs: runs })
    if (key.includes('compare/main...')) return `+${sameDiff ? 'x' : key.split('...')[1]}\n`
    throw new Error(`unexpected gh ${key}`)
  }
const stateOf = (options) => approvalState({ repo: 'o/r', pr: 7, runId: 9, gh: approvalGh(options) })

test('approvalState is fresh for an approval given after the head was first pushed, whatever run reads it', () => {
  assert.equal(stateOf({ labels: [] }), 'absent')
  assert.equal(stateOf({ added: [4] }), 'fresh')
  assert.equal(stateOf({ added: [1, 3] }), 'fresh')
})

test('approvalState is stale for an approval from before a draft push', () => {
  assert.equal(stateOf({ added: [2] }), 'stale')
})

test('approvalState is carried when the head the human saw has the same diff as this one', () => {
  assert.equal(stateOf({ added: [2], sameDiff: true }), 'carried')
})

test('approvalState judges a head pushed again by its latest push', () => {
  assert.equal(stateOf({ head: 'a', runs: [run('a', 1), run('b', 3), run('a', 5)], added: [4] }), 'stale')
})

test('approvalState is stale when the approval or the push cannot be established', () => {
  assert.equal(stateOf({ added: [] }), 'stale')
  assert.equal(stateOf({ added: [4], runs: [] }), 'stale')
  assert.equal(stateOf({ added: [4], head: 'c' }), 'stale')
  const failing = (args) => (args.join(' ').endsWith('labels') ? '[{"name":"human-approved"}]' : assert.fail('api down'))
  assert.equal(approvalState({ repo: 'o/r', pr: 7, runId: 9, gh: failing }), 'stale')
})

test("pr-review takes its scripts from agent-config's main, never from the PR under review", () => {
  const workflow = readFileSync(new URL('../.github/workflows/pr-review.yml', import.meta.url), 'utf8')
  const checkouts = workflow.match(/repository: k-b3r\/agent-config\n.*/g)
  assert.equal(checkouts.length, 2)
  for (const checkout of checkouts) assert.match(checkout, /ref: main/)
})
