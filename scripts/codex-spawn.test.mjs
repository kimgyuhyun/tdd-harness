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

// 샌드박스 밖 실행(require_escalated)은 명령마다 자동 검토 모델 호출이 따로 붙는다
// (이슈 130·131: 70번·60번, 캐시 안 된 입력 토큰의 약 30~37%). 피할 수 있던 경우를 막는 지시가
// 명령을 내는 쪽(메인 두 루프와 작업 agent)이 읽는 문서마다 있는지 본다.
const escalators = [
  'skills/tdd-auto-loop/codex.md',
  'skills/tdd-loop/codex.md',
  'agents/issue-worker.toml',
]

for (const file of escalators) {
  test(`${file} — 피할 수 있는 샌드박스 밖 실행을 막는다`, () => {
    const text = readFileSync(new URL('../' + file, import.meta.url), 'utf8')
    assert.match(text, /`?\$env:TEMP`?가 아니라 작업 폴더 안/, '밖에서 쓴 파일을 TEMP에 두지 않는 지시 없음')
    assert.match(text, /돌고 있는 테스트를 프로세스 명령/, '프로세스 명령으로 들여다보기 금지 지시 없음')
    assert.match(text, /샌드박스 밖 명령을 한꺼번에 보내지 않는다/, '동시 검토 금지 지시 없음')
    assert.match(text, /샌드박스 안에서 돌린다/, '안에서 돌릴 명령 목록 없음')
  })
}

// 검증자·리뷰어가 gh issue view를 다시 부르면 새 검토 대화의 첫 검토(가장 비싼 것)가 하나씩 더 든다
// (이슈 130: 5번, 131: 3번). 띄우는 쪽은 본문을 넣고, 받는 쪽은 본문이 있으면 다시 부르지 않는다.
test('agents/issue-worker.toml — 검증자·리뷰어에게 이슈 본문을 넘긴다', () => {
  const text = readFileSync(new URL('../agents/issue-worker.toml', import.meta.url), 'utf8')
  assert.match(text, /message 에 이슈 본문 전문/, '이슈 본문 전달 지시 없음')
})

for (const name of ['ac-verifier', 'code-reviewer']) {
  test(`agents/${name}.toml — 받은 이슈 본문이 있으면 gh issue view를 다시 부르지 않는다`, () => {
    const text = readFileSync(new URL(`../agents/${name}.toml`, import.meta.url), 'utf8')
    assert.match(text, /message 에 이슈 본문이 있으면 gh issue view 를 다시 부르지 않는다/, '반복 조회 금지 지시 없음')
  })
}
