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
