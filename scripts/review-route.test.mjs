import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { fallbackDecision, pickReviewer, reviewOutcome } from './review-route.mjs'

test('pickReviewer runs DeepSeek for a deepseek-tier PR when the key is set', () => {
  assert.deepEqual(pickReviewer({ tier: 'deepseek', hasDeepseekKey: true }), { primary: 'deepseek', canFallback: false, note: '' })
})

test('pickReviewer runs Claude for a deepseek-tier PR when the key is missing, and says so', () => {
  const route = pickReviewer({ tier: 'deepseek', hasDeepseekKey: false })
  assert.equal(route.primary, 'claude')
  assert.equal(route.canFallback, false)
  assert.match(route.note, /OPENCODE_API_KEY/)
})

test('pickReviewer runs Claude for a claude-tier PR and allows the DeepSeek fallback only with the key', () => {
  assert.deepEqual(pickReviewer({ tier: 'claude', hasDeepseekKey: true }), { primary: 'claude', canFallback: true, note: '' })
  const noKey = pickReviewer({ tier: 'claude', hasDeepseekKey: false })
  assert.deepEqual([noKey.primary, noKey.canFallback], ['claude', false])
  assert.match(noKey.note, /no fallback/)
})

test('pickReviewer reviews every tier on DeepSeek when the caller has no Claude token', () => {
  for (const tier of ['deepseek', 'claude', '']) {
    const route = pickReviewer({ tier, hasDeepseekKey: true, hasClaudeToken: false })
    assert.deepEqual([route.primary, route.canFallback], ['deepseek', false])
    assert.match(route.note, /CLAUDE_CODE_OAUTH_TOKEN/)
  }
  // Neither secret: nothing can review, so it stays on Claude and fails loudly as before.
  assert.equal(pickReviewer({ tier: 'deepseek', hasDeepseekKey: false, hasClaudeToken: false }).primary, 'claude')
})

test('pickReviewer treats an unknown or empty tier as claude, the safe side', () => {
  assert.equal(pickReviewer({ tier: '', hasDeepseekKey: true }).primary, 'claude')
  assert.equal(pickReviewer({ tier: 'weird', hasDeepseekKey: true }).primary, 'claude')
})

const limited = [
  { type: 'assistant', message: { content: [{ type: 'text', text: 'hi' }] } },
  { type: 'result', is_error: true, result: "You've hit your session limit · resets 6:50pm (UTC)" },
]
const startup = [{ type: 'result', is_error: true, num_turns: 1, total_cost_usd: 0, modelUsage: {}, result: 'Invalid authentication credentials' }]
const tool = (name, input) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', name, input }] } })

test('fallbackDecision reruns on DeepSeek after a session limit before any comment was posted', () => {
  assert.deepEqual(fallbackDecision(limited), { run: true, reason: 'Claude session limit' })
})

test('fallbackDecision reruns after a start-up failure: error result, no cost, no tool call', () => {
  assert.deepEqual(fallbackDecision(startup), { run: true, reason: 'Claude failed at start-up' })
})

test('fallbackDecision keeps today\'s failure for any other Claude error', () => {
  const other = [{ type: 'result', is_error: true, num_turns: 12, total_cost_usd: 0.4, modelUsage: { 'claude-sonnet-5-5': {} }, result: 'Execution error' }]
  assert.equal(fallbackDecision(other).run, false)
  assert.equal(fallbackDecision([{ type: 'result', is_error: false, result: 'done' }]).run, false)
})

test('fallbackDecision does not rerun when Claude already posted a comment or edited a label, to avoid duplicates', () => {
  for (const call of [
    tool('mcp__github_inline_comment__create_inline_comment', { body: 'x' }),
    tool('Bash', { command: 'gh pr comment 7 --body hi' }),
    tool('Bash', { command: 'gh pr edit 7 --add-label needs-human' }),
  ]) {
    const decision = fallbackDecision([call, ...limited])
    assert.equal(decision.run, false)
    assert.match(decision.reason, /already/)
  }
  assert.equal(fallbackDecision([tool('Bash', { command: 'gh pr diff 7' }), ...limited]).run, true)
})

test('fallbackDecision does not rerun when there is no transcript to judge', () => {
  assert.equal(fallbackDecision(null).run, false)
  assert.equal(fallbackDecision([]).run, false)
})

test('pickReviewer runs no reviewer for tier none, with or without secrets', () => {
  for (const secrets of [{ hasDeepseekKey: true }, { hasDeepseekKey: false }, { hasDeepseekKey: true, hasClaudeToken: false }]) {
    assert.equal(pickReviewer({ tier: 'none', ...secrets }).primary, 'none')
  }
})

const finished = [{ type: 'result', is_error: false }]
const ran = (outcome, transcript = finished, file = '/tmp/out.json') => ({ outcome, transcript, file })
const idle = ran('skipped', null, '')

test('reviewOutcome counts a review only with a successful step and a transcript that ends without an error', () => {
  assert.equal(reviewOutcome({ tier: 'claude', runs: [ran('success'), idle] }).state, 'done')
  assert.equal(reviewOutcome({ tier: 'claude', runs: [ran('failure', limited), ran('success')] }).state, 'done')
  for (const transcript of [limited, [], null, {}, [{ type: 'result' }]]) {
    assert.equal(reviewOutcome({ tier: 'deepseek', runs: [idle, ran('success', transcript)] }).state, 'failed')
  }
})

test('reviewOutcome calls a successful step without an execution file a skipped review', () => {
  const outcome = reviewOutcome({ tier: 'deepseek', runs: [idle, ran('success', null, '')] })
  assert.equal(outcome.state, 'skipped')
  assert.match(outcome.reason, /workflow file differs/)
})

test('reviewOutcome reports failed and cancelled runs, and fails when nothing ran', () => {
  assert.equal(reviewOutcome({ tier: 'claude', runs: [ran('failure', limited), idle] }).state, 'failed')
  assert.equal(reviewOutcome({ tier: 'claude', runs: [ran('cancelled', null, ''), idle] }).state, 'cancelled')
  assert.equal(reviewOutcome({ tier: '', runs: [idle, idle] }).state, 'failed')
})

test('reviewOutcome needs no run for a reused review or tier none, and names a waived one', () => {
  assert.equal(reviewOutcome({ tier: '', unchanged: true }).state, 'done')
  assert.equal(reviewOutcome({ tier: 'none', runs: [idle, idle] }).state, 'none')
  assert.equal(reviewOutcome({ tier: '', waived: true, runs: [idle, idle] }).state, 'waived')
})

// Confirmed live 2026-12-27 (scratch run 52072891657): in `continue-on-error` of a composite `uses:` step,
// `steps.` names the action's own inner steps, so `steps.route.outputs.can_fallback` was empty, the failed
// Claude step failed the job and the DeepSeek steps (implicit success()) were skipped.
test('pr-review never reads the steps context in continue-on-error of an action step, so a failed Claude review reaches the fallback', () => {
  const workflow = readFileSync(new URL('../.github/workflows/pr-review.yml', import.meta.url), 'utf8')
  const steps = workflow.split(/\n(?= {6}- )/).filter((step) => /^ +(- )?uses: /m.test(step))
  const claude = steps.find((step) => /^ +id: claude$/m.test(step))
  assert.match(claude, /^ {8}continue-on-error: true$/m)
  for (const step of steps) assert.doesNotMatch(step, /^ +continue-on-error:.*steps\./m)
})
