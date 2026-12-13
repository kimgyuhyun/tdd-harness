import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// Codex의 spawn_agent는 fork_turns를 빼면 부모 대화를 통째로 넘긴다("all"이 기본값).
// 하위 에이전트를 띄우는 쪽이 읽는 문서마다 "none"을 적어 두었는지 본다.
const spawners = [
  'skills/tdd-auto-loop/codex.md',
  'skills/tdd-loop/codex.md',
  'skills/feature-planner/builder-check.md',
  'agents/issue-worker.toml',
]

for (const file of spawners) {
  test(`${file} — 부모 대화를 넘기지 않고 프롬프트 전문을 넣게 한다`, () => {
    const text = readFileSync(new URL('../' + file, import.meta.url), 'utf8')
    assert.match(text, /`?fork_turns: "none"`?/, 'fork_turns: "none" 지시 없음')
    assert.match(text, /요약하거나 앞 대화를 가리키지 않는다/, '프롬프트 전문을 넣으라는 지시 없음')
  })
}

// wait_agent는 timeout_ms를 빼면 30초마다 깨어나 대화 전체를 다시 읽는다.
// 하위 에이전트를 기다리는 쪽이 읽는 문서마다 최대값을 적어 두었는지 본다.
const waiters = [
  'skills/tdd-auto-loop/codex.md',
  'skills/tdd-loop/codex.md',
  'agents/issue-worker.toml',
]

for (const file of waiters) {
  test(`${file} — 하위 에이전트를 최대 대기 시간으로 기다리게 한다`, () => {
    const text = readFileSync(new URL('../' + file, import.meta.url), 'utf8')
    assert.match(text, /`?wait_agent`?에 `?timeout_ms: 3600000`?/, 'wait_agent 대기 시간 지시 없음')
  })
}

// 하위 에이전트의 send_message는 호출 하나마다 그 대화 전체를 다시 읽는다.
test('agents/issue-worker.toml — 부모에게 진행 메시지를 보내지 않게 한다', () => {
  const text = readFileSync(new URL('../agents/issue-worker.toml', import.meta.url), 'utf8')
  assert.match(text, /send_message 로 진행 상황을 보내지 않는다/, '진행 메시지 금지 지시 없음')
})
