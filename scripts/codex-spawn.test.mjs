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
// 하위 에이전트를 기다리는 쪽이 읽는 문서마다 10분 대기를 적어 두었는지 본다.
const waiters = [
  'skills/tdd-auto-loop/codex.md',
  'skills/tdd-loop/codex.md',
  'agents/issue-worker.toml',
]

for (const file of waiters) {
  test(`${file} — 하위 에이전트를 10분 단위로 기다리게 한다`, () => {
    const text = readFileSync(new URL('../' + file, import.meta.url), 'utf8')
    assert.match(text, /`?wait_agent`?에 `?timeout_ms: 600000`?/, 'wait_agent 대기 시간 지시 없음')
  })
}

// 메인이 대기 사이에 상태를 확인하면 호출마다 대화 전체를 다시 읽는다(이슈 131: 메인 토큰의 87%).
const mains = [
  'skills/tdd-auto-loop/codex.md',
  'skills/tdd-loop/codex.md',
]

for (const file of mains) {
  test(`${file} — 대기 사이에 아무것도 확인하지 않게 한다`, () => {
    const text = readFileSync(new URL('../' + file, import.meta.url), 'utf8')
    assert.match(text, /대기와 대기 사이에는 아무것도 하지 않는다/, '대기 사이 확인 금지 지시 없음')
    assert.match(text, /\| 이런 생각이 들면 \| 대신 \|/, '핑계 표 없음')
  })
}

test('agents/issue-worker.toml — 대기 사이에 검증자·리뷰어를 들여다보지 않게 한다', () => {
  const text = readFileSync(new URL('../agents/issue-worker.toml', import.meta.url), 'utf8')
  assert.match(text, /대기 사이에 검증자·리뷰어의 상태를 확인하지 않는다/, '대기 사이 확인 금지 지시 없음')
})

// 하위 에이전트의 send_message는 호출 하나마다 그 대화 전체를 다시 읽는다.
test('agents/issue-worker.toml — 부모에게 진행 메시지를 보내지 않게 한다', () => {
  const text = readFileSync(new URL('../agents/issue-worker.toml', import.meta.url), 'utf8')
  assert.match(text, /send_message 로 진행 상황을 보내지 않는다/, '진행 메시지 금지 지시 없음')
})

// 오래 걸리는 셸 명령을 모델 호출마다 write_stdin으로 들여다보면 호출마다 대화 전체를 다시 읽는다
// (이슈 130·131: 작업 agent 토큰의 약 10%). exec 셀 하나 안에서 끝날 때까지 기다리게 한다.
test('agents/issue-worker.toml — 긴 셸 명령을 exec 셀 하나 안에서 기다리게 한다', () => {
  const text = readFileSync(new URL('../agents/issue-worker.toml', import.meta.url), 'utf8')
  assert.match(text, /exec 셀 하나 안에서 명령이 끝날 때까지 기다린다/, '셀 하나 안 대기 지시 없음')
  assert.match(text, /write_stdin 을 10~60초 간격으로 모델 호출마다 따로 부르지 않는다/, '짧은 폴링 금지 지시 없음')
  assert.match(text, /wait 에 yield_time_ms: 600000/, '셀이 일찍 돌아올 때의 wait 값 없음')
})

// Windows PowerShell 5.1의 Get-Content는 인코딩을 빼면 BOM 없는 UTF-8 한글을 깨뜨린다.
// 깨진 문서를 다시 읽느라 호출이 하나 더 든다(연습 실행에서 issue-worker.md 첫 읽기가 깨짐).
test('agents/issue-worker.toml — 문서를 UTF-8로 읽게 한다', () => {
  const text = readFileSync(new URL('../agents/issue-worker.toml', import.meta.url), 'utf8')
  assert.match(text, /Get-Content -Raw -Encoding UTF8 C:\\tdd-harness\\agents\\issue-worker\.md/, '첫 문서 UTF-8 읽기 지시 없음')
  assert.match(text, /파일은 Get-Content -Encoding UTF8 로 읽는다/, 'UTF-8 읽기 규칙 없음')
})

// 검증자·리뷰어·검수자도 첫 줄에서 자기 지시문을 읽으므로 같은 규칙을 둔다.
for (const name of ['ac-verifier', 'code-reviewer', 'issue-checker']) {
  test(`agents/${name}.toml — 문서를 UTF-8로 읽게 한다`, () => {
    const text = readFileSync(new URL(`../agents/${name}.toml`, import.meta.url), 'utf8')
    assert.ok(text.includes(`Get-Content -Raw -Encoding UTF8 C:\\tdd-harness\\agents\\${name}.md`), '첫 문서 UTF-8 읽기 지시 없음')
    assert.match(text, /파일은 Get-Content -Encoding UTF8 로 읽는다/, 'UTF-8 읽기 규칙 없음')
  })
}
