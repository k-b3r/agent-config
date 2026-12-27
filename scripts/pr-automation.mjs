#!/usr/bin/env node
// PR automation for the reusable auto-merge workflow. Run from any directory:
//   pr-automation merge-if-ready <owner/repo> <sha>
//   pr-automation diff-unchanged <owner/repo> <base> <before-sha> <after-sha> [generated-path...]
//   pr-automation review-covered <owner/repo> <sha>
//   pr-automation review-reusable <owner/repo> <sha> <pr-number>
//   pr-automation workflow-gate <flag|unflag> <owner/repo> <pr-number> <workflow-path>
//   pr-automation approval <owner/repo> <pr-number> <run-id> [generated-path...]
//                            prints absent|fresh|carried|stale for `human-approved` (see approvalState)
//   pr-automation gate <owner/repo> <pr-number>   env REVIEW_RESULT, REVIEW_STATE, RUN_ID, GENERATED_PATHS; exits 1 when red
// Merges the open PR whose head is <sha> once it is opted in, green, current
// with its base and labelled confidence-high (see mergeDecision); otherwise reports which condition holds it. Writes a markdown
// table to stdout (the run log, readable with `gh run view --log`) and to
// $GITHUB_STEP_SUMMARY when set (web UI only). Needs `gh` authenticated
// with a token whose merge triggers push workflows (a GitHub App token, not
// GITHUB_TOKEN).
// diff-unchanged exits 0 when a push left the PR's own change as it was
// (e.g. pr-upkeep merged the base in cleanly, or only regenerated files under
// the generated paths), so pr-review keeps `human-approved` and skips
// re-reviewing; any other outcome, errors included, exits 1.
// review-covered exits 0 when an agent review covered <sha>'s diff, 1 otherwise;
// pr-review skips a diff-unchanged push only when it does.
// review-reusable exits 0 when that review's verdict may carry over to an
// identical-diff push: covered, and not a blocking one (see reviewReusable).
// workflow-gate flag labels a PR that changes the workflow running the review
// (the review action skips itself then); unflag drops that label once the file
// is out of the diff, but only a label the gate itself added (see workflowGate).
import { execFileSync } from 'node:child_process'
import { appendFileSync, realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const OPT_IN_LABEL = 'automerge'
export const NEEDS_REVIEW_LABEL = 'needs-agent-review'
const OK_CONCLUSIONS = new Set(['success', 'skipped', 'neutral'])
const GATE_CHECK = /(^|\/ )gate$/
// The evaluating job's own check run is still in progress while it decides; so can be the
// confidence label job (pr-confidence), whose result is not about the change. Its verdict
// gates the merge through the confidence-* label instead (see confidenceTier).
const SELF_CHECK = /auto-merge|(^|\/ )confidence$/

// Checks re-run on the same commit (label events skip the gate, a human
// re-runs a failed job): judge each name by its newest run that actually ran,
// falling back to the newest skipped one when it never ran.
export function currentRuns(checks) {
  const byName = new Map()
  const rank = (check) => [check.conclusion !== 'skipped', check.started_at ?? '']
  for (const check of checks) {
    const held = byName.get(check.name)
    if (!held) {
      byName.set(check.name, check)
      continue
    }
    const [ranA, atA] = rank(check)
    const [ranB, atB] = rank(held)
    if (ranA > ranB || (ranA === ranB && atA > atB)) byName.set(check.name, check)
  }
  return [...byName.values()]
}

// The tier label on the PR, most cautious first: a stale `high` left beside a fresh
// `pending` (a push landed, re-scoring) must never count as high.
const TIER_ORDER = ['pending', 'low', 'medium', 'high']
export function confidenceTier(labelNames) {
  return TIER_ORDER.find((tier) => labelNames.includes(`confidence-${tier}`)) ?? 'none'
}

export function mergeDecision({ pr, checks, behindBy, sha }) {
  const labels = new Set(pr.labels.map((label) => label.name))
  const others = currentRuns(checks.filter((check) => !SELF_CHECK.test(check.name)))
  const notGreen = others
    .filter((check) => check.status !== 'completed' || !OK_CONCLUSIONS.has(check.conclusion))
    .map((check) => `${check.name}: ${check.status === 'completed' ? check.conclusion : check.status}`)
  const tier = confidenceTier([...labels])
  const gate = others.find((check) => GATE_CHECK.test(check.name))
  const conditions = [
    { name: 'open and ready', ok: pr.state === 'OPEN' && !pr.isDraft },
    { name: 'head is the evaluated commit', ok: pr.headRefOid === sha, detail: pr.headRefOid },
    { name: `labelled ${OPT_IN_LABEL}`, ok: labels.has(OPT_IN_LABEL) },
    { name: 'no agent-changes-requested', ok: !labels.has('agent-changes-requested') },
    { name: 'no needs-human, or human-approved', ok: !labels.has('needs-human') || labels.has('human-approved') },
    { name: `no ${NEEDS_REVIEW_LABEL}, or human-approved`, ok: !labels.has(NEEDS_REVIEW_LABEL) || labels.has('human-approved') },
    {
      name: 'confidence-high (or human-approved)',
      ok: tier === 'high' || labels.has('human-approved'),
      detail: tier === 'none' ? 'no confidence label' : `confidence-${tier}`,
    },
    { name: 'all checks finished green', ok: notGreen.length === 0, detail: notGreen.join(', ') },
    { name: 'gate passed', ok: gate?.conclusion === 'success' },
    { name: `up to date with ${pr.baseRefName}`, ok: behindBy === 0, detail: `${behindBy} behind` },
  ]
  return { merge: conditions.every((condition) => condition.ok), conditions }
}

// The one comment on a held automerge PR. Names the label or needs-human that blocks; null when
// neither does (some other condition holds it and says so in the run summary).
export const GATE_MARKER = '<!-- gate:automerge-confidence -->'
export function gateComment({ conditions }) {
  const unmet = (name) => conditions.find((c) => c.name.startsWith(name) && !c.ok)
  const reasons = []
  const human = unmet('no needs-human')
  if (human) reasons.push('the PR carries `needs-human`: a human decides, then `/approve`')
  if (unmet(`no ${NEEDS_REVIEW_LABEL}`)) reasons.push('it needs an agent review that did not complete: see the gate, or `/approve`')
  const tier = unmet('confidence-high')
  if (tier) {
    reasons.push(
      tier.detail === 'no confidence label'
        ? 'it has no confidence label yet (scoring runs after the PR workflows finish)'
        : `its confidence is \`${tier.detail}\`, auto-merge needs \`confidence-high\``,
    )
  }
  if (!reasons.length) return null
  return `${GATE_MARKER}\nNot auto-merging: ${reasons.join('; and ')}. This comment updates in place; a PR that reaches \`confidence-high\` is evaluated again by itself. See the confidence comment for the factors.`
}

const json = (text) => JSON.parse(text)

// Idempotent: a rerun finds the marker comment and writes only when the text changed.
function upsertGateComment({ repo, number, body, gh, onlyIfExists = false }) {
  const found = gh([
    'api', '--paginate', `repos/${repo}/issues/${number}/comments`,
    '--jq', `.[] | select(.body | contains("${GATE_MARKER}")) | {id, body} | tojson`,
  ]).split('\n').filter(Boolean).map((line) => JSON.parse(line))
  const existing = found.at(-1)
  if (!existing) {
    if (!onlyIfExists) gh(['pr', 'comment', String(number), '--repo', repo, '--body', body])
    return
  }
  if (existing.body === body) return
  gh(['api', '-X', 'PATCH', `repos/${repo}/issues/comments/${existing.id}`, '-f', `body=${body}`])
}

export function mergeIfReady({ repo, sha, gh, report }) {
  const open = json(gh(['api', `repos/${repo}/commits/${sha}/pulls`])).filter((pr) => pr.state === 'open')
  if (open.length === 0) {
    report(`auto-merge: no open PR has ${sha} as a commit, nothing to do`)
    return null
  }
  const number = String(open[0].number)
  const pr = json(
    gh(['pr', 'view', number, '--repo', repo, '--json', 'number,state,isDraft,labels,headRefName,headRefOid,baseRefName']),
  )
  const checks = json(gh(['api', `repos/${repo}/commits/${sha}/check-runs?filter=all&per_page=100`])).check_runs
  const behindBy = json(gh(['api', `repos/${repo}/compare/${pr.baseRefName}...${sha}`])).behind_by
  const decision = mergeDecision({ pr, checks, behindBy, sha })

  report(`### auto-merge: PR #${number} (${pr.headRefName})\n`)
  report('| condition | met | detail |\n|---|---|---|')
  for (const { name, ok, detail } of decision.conditions) report(`| ${name} | ${ok ? 'yes' : 'no'} | ${detail ?? ''} |`)
  const labelled = pr.labels.some((label) => label.name === OPT_IN_LABEL)
  const upsert = (body, options) => upsertGateComment({ repo, number, body, gh, ...options })
  if (!decision.merge) {
    report('\nHeld: waiting on the conditions marked no.')
    const body = labelled ? gateComment(decision) : null
    if (body) upsert(body)
    return decision
  }
  upsert(`${GATE_MARKER}\nConfidence is \`confidence-high\` and nothing holds this PR: merging.`, { onlyIfExists: true })
  gh(['pr', 'merge', number, '--repo', repo, '--merge', '--subject', `merge ${pr.headRefName}`, '--body', '', '--match-head-commit', sha])
  report(`\nmerged as \`merge ${pr.headRefName}\``)
  return decision
}

// What a human approved is the PR's diff against its base. Blob ids and hunk
// line numbers shift when the base moves under an unchanged change; anything
// else (an edited line, context the base changed) counts as a new change.
// Files under generatedPaths (what pr-upkeep regenerates) are left out: they
// follow from the source a human saw, so regenerating them changes nothing.
function normalizeDiff(diff, generatedPaths) {
  const prefixes = generatedPaths.map((path) => path.replace(/\/*$/, '/'))
  const generated = (file) => prefixes.some((prefix) => file.startsWith(prefix))
  let skipping = false
  const kept = []
  for (const line of diff.split('\n')) {
    const header = line.match(/^diff --git a\/(.*) b\/(.*)$/)
    if (header) skipping = generated(header[1]) && generated(header[2])
    // Empty lines are only the text's trailing newline (blank context is ' ').
    if (skipping || line === '' || line.startsWith('index ')) continue
    kept.push(line.replace(/^@@ -\d+(,\d+)? \+\d+(,\d+)? @@/, '@@'))
  }
  return kept.join('\n')
}

export function sameChange(diffBefore, diffAfter, generatedPaths = []) {
  return normalizeDiff(diffBefore, generatedPaths) === normalizeDiff(diffAfter, generatedPaths)
}

export function prDiffUnchanged({ repo, base, before, after, generatedPaths = [], gh }) {
  const diff = (sha) => gh(['api', '-H', 'Accept: application/vnd.github.diff', `repos/${repo}/compare/${base}...${sha}`])
  try {
    return sameChange(diff(before), diff(after), generatedPaths)
  } catch {
    return false
  }
}

// pr-review's agent-review step, run only on evidence that a review completed
// (review-route outcome): a reviewer finished it, or a diff-unchanged push
// inherited a covered commit. Renamed from "Mark the diff as reviewed", which
// also marked heads the action had skipped: those must not count. A green job alone proves nothing: skips succeed too, and before
// this check a skip after a failed review let PRs merge unreviewed
// (k-b3r/buy-and-sell-ai#36..#42, 2026-10-06).
export const REVIEW_COVERED_STEP = 'Record a completed review'

// The step that takes `needs-agent-review` off: a review completed, or none is needed.
export const REVIEW_CLEARED_STEP = 'Drop needs-agent-review'

export const reviewCovered = ({ repo, sha, gh }) => stepSucceeded({ repo, sha, gh, steps: [REVIEW_COVERED_STEP] })

// Evidence that this head needs nothing more from the review, for when no label says it lacks one:
// a label can be removed by hand, or by an agent holding the owner's credentials.
export const reviewSettled = ({ repo, sha, gh }) => stepSucceeded({ repo, sha, gh, steps: [REVIEW_COVERED_STEP, REVIEW_CLEARED_STEP] })

function stepSucceeded({ repo, sha, steps, gh }) {
  try {
    const runs = JSON.parse(gh(['api', `repos/${repo}/actions/runs?head_sha=${sha}&event=pull_request&per_page=100`]))
    return runs.workflow_runs.some((run) =>
      JSON.parse(gh(['api', `repos/${repo}/actions/runs/${run.id}/jobs`])).jobs.some(
        (job) =>
          job.name.endsWith('agent-review') &&
          job.steps.some((step) => steps.includes(step.name) && step.conclusion === 'success'),
      ),
    )
  } catch {
    return false
  }
}

// Decision rule for a diff-unchanged push (same diff vs base, new head SHA).
// Passing review: reuse it, the reviewer saw this exact change. Blocking review
// (`agent-changes-requested` still set): do not reuse. The blocker may have been
// fixed by something the diff cannot show (commit message, rewritten history),
// and reusing would keep failing the gate on a stale verdict. Re-run the review,
// which sets or removes the label afresh. Unknown labels: re-review.
export function reviewReusable({ repo, sha, pr, gh }) {
  if (!reviewCovered({ repo, sha, gh })) return false
  try {
    const labels = JSON.parse(gh(['api', `repos/${repo}/issues/${pr}/labels`]))
    return !labels.some((label) => label.name === 'agent-changes-requested')
  } catch {
    return false
  }
}

// The review action skips itself on a PR that changes the workflow running it,
// so the gate adds `needs-human` and leaves a comment carrying a hidden marker.
// The newest marker comment says whether the gate's label is standing
// (`flagged`) or was dropped. `unflag` removes `needs-human` only when the
// newest marker is `flagged`, the label is set and the file left the diff; a
// label with no such marker (the review's, or a human's) is never touched.
// Run `unflag` before the review step: the review may then add its own label.
export const WORKFLOW_MARKER = 'gate:needs-human-workflow-changed'

export function workflowGate({ mode, repo, pr, path, gh }) {
  return pathGate({
    mode, repo, pr, gh, marker: WORKFLOW_MARKER,
    hits: (files) => files.filter((file) => file === path),
    flagText: () => `Agent review skipped: this PR changes \`${path}\`, and the review action only runs a workflow identical to the default branch's. A human reviews this one.`,
    dropText: () => `This PR no longer changes \`${path}\`: removed the \`needs-human\` the gate added for it. The review runs again.`,
  })
}

// A PR that changes the rules it is judged by needs a human (CODING_STANDARDS.md, Workflow). The review
// reads those files from the base branch, so a PR cannot loosen its own judge; the gate makes sure a
// person looks at the change itself. Same label bookkeeping as workflowGate, own marker.
export const PROTECTED_MARKER = 'gate:needs-human-protected-paths'
export const PROTECTED_PATH = /(^|\/)(CODING_STANDARDS|AGENTS|CLAUDE|REVIEW)\.md$|^\.github\/pull_request_template\.md$|^\.github\/workflows\//

export function protectedGate({ mode, repo, pr, gh }) {
  const list = (hits) => hits.slice(0, 5).map((file) => `\`${file}\``).join(', ') + (hits.length > 5 ? `, and ${hits.length - 5} more` : '')
  return pathGate({
    mode, repo, pr, gh, marker: PROTECTED_MARKER,
    hits: (files) => files.filter((file) => PROTECTED_PATH.test(file)),
    flagText: (hits) => `This PR changes the rules it is judged by (${list(hits)}). The review reads them from the base branch, and a human decides this change.`,
    dropText: () => 'This PR no longer changes the rules it is judged by: removed the `needs-human` the gate added for it.',
  })
}

function pathGate({ mode, repo, pr, gh, marker, hits, flagText, dropText }) {
  const hit = hits(gh(['pr', 'diff', String(pr), '--repo', repo, '--name-only']).split('\n').filter(Boolean))
  const inDiff = hit.length > 0
  const states = gh([
    'api', '--paginate', `repos/${repo}/issues/${pr}/comments`,
    '--jq', `.[] | .body | capture("<!-- ${marker}:(?<s>[a-z]+) -->")? | .s`,
  ]).split('\n').filter(Boolean)
  const flagged = states.at(-1) === 'flagged'
  const comment = (state, text) =>
    gh(['pr', 'comment', String(pr), '--repo', repo, '--body', `<!-- ${marker}:${state} -->\n${text}`])
  if (mode === 'flag' && inDiff) {
    gh(['pr', 'edit', String(pr), '--repo', repo, '--add-label', 'needs-human'])
    if (!flagged) comment('flagged', flagText(hit))
    return 'flagged'
  }
  if (mode === 'unflag' && !inDiff && flagged) {
    const labels = JSON.parse(gh(['api', `repos/${repo}/issues/${pr}/labels`]))
    if (!labels.some((label) => label.name === 'needs-human')) return 'none'
    gh(['pr', 'edit', String(pr), '--repo', repo, '--remove-label', 'needs-human'])
    comment('dropped', dropText())
    return 'dropped'
  }
  return 'none'
}

// What `human-approved` says about the PR's current head:
//   fresh    given after that head was pushed: the human saw this commit
//   carried  given to an earlier head whose PR diff is the same (a clean merge of the base, generated files)
//   stale    anything else, or nothing can be established
// A push's time is the creation of its first run of this workflow, which exists for draft pushes too
// (their jobs are skipped) and which a rerun or a label event does not move (#147, #157).
export function approvalState({ repo, pr, runId, generatedPaths = [], gh }) {
  const labels = JSON.parse(gh(['api', `repos/${repo}/issues/${pr}/labels`]))
  if (!labels.some((label) => label.name === 'human-approved')) return 'absent'
  try {
    const added = gh([
      'api', '--paginate', `repos/${repo}/issues/${pr}/events`,
      '--jq', '.[] | select(.event == "labeled" and .label.name == "human-approved") | .created_at',
    ]).split('\n').filter(Boolean).sort().at(-1)
    const { head, base } = JSON.parse(gh(['api', `repos/${repo}/pulls/${pr}`]))
    const workflow = gh(['api', `repos/${repo}/actions/runs/${runId}`, '--jq', '.workflow_id']).trim()
    const runs = JSON.parse(
      gh(['api', `repos/${repo}/actions/workflows/${workflow}/runs?event=pull_request&branch=${encodeURIComponent(head.ref)}&per_page=100`]),
    ).workflow_runs.toSorted((a, b) => a.created_at.localeCompare(b.created_at))
    // The newest unbroken stretch of runs on the head, so a commit pushed a second time counts from then.
    const pushed = runs[runs.findLastIndex((run) => run.head_sha !== head.sha) + 1]?.created_at
    if (!added || !pushed) return 'stale'
    if (added >= pushed) return 'fresh'
    const seen = runs.findLast((run) => run.created_at <= added)?.head_sha
    return seen && prDiffUnchanged({ repo, base: base.ref, before: seen, after: head.sha, generatedPaths, gh }) ? 'carried' : 'stale'
  } catch {
    return 'stale'
  }
}

const WHY_NOT_REVIEWED = {
  skipped: 'skipped, the workflow file differs from the default branch: bring the PR\'s base and branch workflows in line with the default branch, or `/approve`',
  failed: 'failed: fix the cause (see the agent-review job) and re-run it, or `/approve`',
  cancelled: 'was cancelled: re-run the agent-review job, or `/approve`',
  waived: 'was waived by an approval that is gone: re-run all jobs, or `/approve`',
}

// The gate. reviewResult is the agent-review job's result ('skipped' on a label event); review is its
// `review` output (review-route outcome); evidence: reviewSettled for the head, read on label events only.
// A fresh approval waives everything but `agent-changes-requested`; a carried one only `needs-human`.
export function gateDecision({ labels, reviewResult, review = '', approval = 'absent', evidence = false }) {
  const red = (message) => ({ pass: false, message })
  const pass = { pass: true, message: 'gate passed' }
  if (labels.includes('agent-changes-requested')) return red('agent requested changes, see the review comments')
  if (approval === 'fresh') return pass
  if (labels.includes('needs-human') && approval !== 'carried') return red('needs a human decision, see the review summary; `/approve` once reviewed')
  const flagged = labels.includes(NEEDS_REVIEW_LABEL)
  if (reviewResult === 'skipped') {
    if (flagged) return red(`\`${NEEDS_REVIEW_LABEL}\`: this PR needs an agent review that has not completed; wait for it, re-run it, or \`/approve\``)
    return evidence ? pass : red('no completed review of this commit is on record, label or not: push, re-run the agent-review job, or `/approve`')
  }
  if (reviewResult === 'success' && (review === 'done' || review === 'none') && !flagged) return pass
  const state = reviewResult === 'success' ? review : reviewResult === 'cancelled' ? 'cancelled' : 'failed'
  return red(`this PR needs an agent review and the review ${WHY_NOT_REVIEWED[state] ?? WHY_NOT_REVIEWED.failed}`)
}

const USAGE = [
  'usage: pr-automation merge-if-ready <owner/repo> <sha>',
  '       pr-automation diff-unchanged <owner/repo> <base> <before-sha> <after-sha> [generated-path...]',
  '       pr-automation review-covered <owner/repo> <sha>',
  '       pr-automation review-reusable <owner/repo> <sha> <pr-number>',
  '       pr-automation workflow-gate <flag|unflag> <owner/repo> <pr-number> <workflow-path>',
  '       pr-automation protected-gate <flag|unflag> <owner/repo> <pr-number>',
  '       pr-automation approval <owner/repo> <pr-number> <run-id> [generated-path...]',
  '       pr-automation gate <owner/repo> <pr-number>',
].join('\n')

function main([command, repo, ...rest]) {
  const gh = (args) => execFileSync('gh', args, { encoding: 'utf8' })
  if (command === 'workflow-gate' && rest.length === 3 && ['flag', 'unflag'].includes(repo)) {
    const [target, pr, path] = rest
    console.log(workflowGate({ mode: repo, repo: target, pr, path, gh }))
    return 0
  }
  if (command === 'protected-gate' && rest.length === 2 && ['flag', 'unflag'].includes(repo)) {
    console.log(protectedGate({ mode: repo, repo: rest[0], pr: rest[1], gh }))
    return 0
  }
  if (command === 'approval' && repo && rest.length >= 2) {
    const [pr, runId, ...generatedPaths] = rest
    console.log(approvalState({ repo, pr, runId, generatedPaths, gh }))
    return 0
  }
  if (command === 'gate' && repo && rest.length === 1) {
    const { REVIEW_RESULT: reviewResult = '', REVIEW_STATE: review, RUN_ID: runId, GENERATED_PATHS = '' } = process.env
    const labels = JSON.parse(gh(['api', `repos/${repo}/issues/${rest[0]}/labels`])).map((label) => label.name)
    const approval = approvalState({ repo, pr: rest[0], runId, generatedPaths: GENERATED_PATHS.split(' ').filter(Boolean), gh })
    const sha = () => JSON.parse(gh(['api', `repos/${repo}/pulls/${rest[0]}`])).head.sha
    const evidence = reviewResult === 'skipped' && reviewSettled({ repo, sha: sha(), gh })
    const result = gateDecision({ labels, reviewResult, review, approval, evidence })
    console.log(result.pass ? result.message : `::error::${result.message}`)
    return result.pass ? 0 : 1
  }
  if (command === 'diff-unchanged' && repo && rest.length >= 3) {
    const [base, before, after, ...generatedPaths] = rest
    return prDiffUnchanged({ repo, base, before, after, generatedPaths, gh }) ? 0 : 1
  }
  if (command === 'review-covered' && repo && rest.length === 1) {
    return reviewCovered({ repo, sha: rest[0], gh }) ? 0 : 1
  }
  if (command === 'review-reusable' && repo && rest.length === 2) {
    return reviewReusable({ repo, sha: rest[0], pr: rest[1], gh }) ? 0 : 1
  }
  const [sha] = rest
  if (command !== 'merge-if-ready' || !repo || !sha) {
    console.error(USAGE)
    return 2
  }
  const summaryFile = process.env.GITHUB_STEP_SUMMARY
  const report = (line) => {
    console.log(line)
    if (summaryFile) appendFileSync(summaryFile, `${line}\n`)
  }
  mergeIfReady({ repo, sha, gh, report })
  return 0
}

// realpath: package managers expose the bin through a symlink.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)))
}
