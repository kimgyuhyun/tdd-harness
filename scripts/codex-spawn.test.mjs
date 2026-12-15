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

// 하위 에이전트의 send_message는 호출 하나마다 부모를 깨워 그 대화 전체를 다시 읽게 한다
// (이슈 132: 검증자·리뷰어의 진행 메시지 4번이 작업 agent를 4번 깨웠다).
for (const name of ['issue-worker', 'ac-verifier', 'code-reviewer']) {
  test(`agents/${name}.toml — 부모에게 진행 메시지를 보내지 않게 한다`, () => {
    const text = readFileSync(new URL(`../agents/${name}.toml`, import.meta.url), 'utf8')
    assert.match(text, /send_message 로 진행 상황을 보내지 않는다/, '진행 메시지 금지 지시 없음')
  })
}

// 오래 걸리는 셸 명령을 모델 호출마다 write_stdin으로 들여다보면 호출마다 대화 전체를 다시 읽는다
// (이슈 130·131: 작업 agent 토큰의 약 10%, 이슈 132: 메인의 사전 점검 14번, AC 검증자 7번).
// 긴 명령을 돌리는 쪽이 읽는 문서마다 exec 셀 하나 안에서 끝날 때까지 기다리게 한다.
const longRunners = [
  'skills/tdd-auto-loop/codex.md',
  'skills/tdd-loop/codex.md',
  'agents/issue-worker.toml',
  'agents/ac-verifier.toml',
  'agents/code-reviewer.toml',
]

for (const file of longRunners) {
  test(`${file} — 긴 셸 명령을 exec 셀 하나 안에서 기다리게 한다`, () => {
    const text = readFileSync(new URL('../' + file, import.meta.url), 'utf8')
    assert.match(text, /exec 셀 하나 안에서 명령이 끝날 때까지 기다린다/, '셀 하나 안 대기 지시 없음')
    assert.match(text, /write_stdin`? ?을 10~60초 간격으로 모델 호출마다 따로 부르지 않는다/, '짧은 폴링 금지 지시 없음')
    assert.match(text, /`?wait`? ?에 `?yield_time_ms: 600000/, '셀이 일찍 돌아올 때의 wait 값 없음')
  })
}

// exec 출력은 약 1만 토큰을 넘으면 가운데가 잘린다. 여러 파일을 한 명령으로 읽다가 이슈 132에서
// 1단계는 test-scenarios SKILL.md 전체를, PR agent는 시나리오 문서의 ## AC 검증·## 코드 리뷰 절을 잃었다.
// 문서를 읽는 Codex 쪽(메인 두 루프와 에이전트 넷)이 읽는 문서마다 한 파일씩 읽고 잘리면 다시 읽게 한다.
const readers = [
  'skills/tdd-auto-loop/codex.md',
  'skills/tdd-loop/codex.md',
  'agents/issue-worker.toml',
  'agents/ac-verifier.toml',
  'agents/code-reviewer.toml',
  'agents/issue-checker.toml',
]

for (const file of readers) {
  test(`${file} — 문서를 한 파일씩 읽고 잘린 출력은 다시 읽게 한다`, () => {
    const text = readFileSync(new URL('../' + file, import.meta.url), 'utf8')
    assert.match(text, /명령 하나에 파일 하나씩 읽는다/, '한 파일씩 읽기 지시 없음')
    assert.match(text, /tokens truncated/, 'Codex가 내는 잘림 표시 없음')
    assert.match(text, /잘린 부분만 다시 읽은 뒤에/, '잘린 부분만 다시 읽으라는 지시 없음')
  })
}

// 이슈 134: 여러 파일을 한 셀에 읽다 잘리고 다시 읽은 것이 약 140만 토큰이었다.
// 셀 하나의 출력을 잘림 한도보다 낮게 두고, 절 위치를 찾아 범위 하나씩 읽고, 읽은 범위는 다시 읽지 않게 한다.
for (const file of readers) {
  test(`${file} — 셀 출력을 약 6천 토큰 이하로 두고 절 범위 하나씩 읽게 한다`, () => {
    const text = readFileSync(new URL('../' + file, import.meta.url), 'utf8')
    assert.match(text, /exec 셀 하나의 출력은 약 6천 토큰 이하로 둔다/, '셀 출력 한도 지시 없음')
    assert.ok(text.includes("rg -n '^## '"), '절 위치를 먼저 찾으라는 지시 없음')
    assert.match(text, /셀 하나에 범위 하나씩 읽고, 이미 읽은 범위는 다시 읽지 않는다/, '범위 하나씩·다시 읽기 금지 지시 없음')
  })
}

// 작업 agent는 메인이 프롬프트를 조립하려고 읽는 루프 문서를 읽을 필요가 없고(4단계 지시도 프롬프트에 있다),
// 단계 스킬은 그 단계에서 읽으면 된다(이슈 132: 1단계에 tdd-green, 4단계 첫머리에 tdd-refactor·security-review).
// Claude Code와 Codex가 같이 읽는 issue-worker.md 한 곳에만 둔다.
test('agents/issue-worker.md — 루프 문서와 다음 단계 스킬을 미리 읽지 않게 한다', () => {
  const md = readFileSync(new URL('../agents/issue-worker.md', import.meta.url), 'utf8')
  const toml = readFileSync(new URL('../agents/issue-worker.toml', import.meta.url), 'utf8')
  const loopDocs = /루프 스킬\(`tdd-loop`·`tdd-auto-loop`\)의 `SKILL\.md`·`codex\.md`·`prompts\.md`는 읽지 않는다/
  const stageSkill = /단계 스킬의 `SKILL\.md`는 그 단계를 시작할 때 읽는다/
  assert.match(md, loopDocs, '루프 문서 읽기 금지 지시 없음')
  assert.match(md, stageSkill, '단계 스킬을 그 단계에서 읽으라는 지시 없음')
  assert.doesNotMatch(toml, /codex\.md.*읽지 않는다|그 단계를 시작할 때 읽는다/, 'issue-worker.toml에 같은 규칙이 중복됨')
})

// Codex 샌드박스 안에서는 .git이 읽기 전용이다. 이슈 132에서 4~6단계 agent가 git add를 안에서 돌려
// .git/index.lock 권한 거부로 실패했고, 메인이 커밋을 대신했다. 명령을 내는 쪽이 읽는 문서마다
// .git에 쓰는 git 명령을 밖으로 올리게 한다.
for (const file of ['skills/tdd-auto-loop/codex.md', 'skills/tdd-loop/codex.md', 'agents/issue-worker.toml']) {
  test(`${file} — .git에 쓰는 git 명령은 샌드박스 밖에서 돌리게 한다`, () => {
    const text = readFileSync(new URL('../' + file, import.meta.url), 'utf8')
    assert.match(text, /git 중 `?\.git`? ?에 쓰는 명령\(`?add`?·`?commit`?·`?switch`?·`?branch`?·`?merge`? 등\)/, '.git 쓰기 명령 지시 없음')
    assert.match(text, /index\.lock/, '안에서 보이는 오류 없음')
    assert.match(text, /rev-parse/, '안에서 돌릴 읽기 git 목록에 rev-parse 없음')
  })
}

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

// Codex 기본 지시는 "60초보다 긴 대기·sleep을 피하라"고 한다. 이슈 133에서 자율 루프 메인이 이 지시를 따라
// wait_agent를 60000으로 40번 불러 메인 토큰의 80%를 썼다(이슈 132 메인은 600000을 썼다).
// 하위 에이전트를 기다리는 쪽이 읽는 문서마다 그 지시가 wait_agent에는 적용되지 않는다고 적는다.
for (const file of waiters) {
  test(`${file} — 60초 대기 기본 지시가 wait_agent에는 적용되지 않는다고 적는다`, () => {
    const text = readFileSync(new URL('../' + file, import.meta.url), 'utf8')
    assert.match(text, /60초보다 긴 대기[^\n]*`?wait_agent`? ?에는 적용하지 않는다/, '60초 기본 지시 예외 없음')
  })
}

test('skills/tdd-auto-loop/codex.md — 스크립트 출력의 wait_timeout_ms로 기다리게 한다', () => {
  const text = readFileSync(new URL('../skills/tdd-auto-loop/codex.md', import.meta.url), 'utf8')
  assert.match(text, /`wait_timeout_ms`/, '스크립트가 준 대기 시간을 쓰라는 지시 없음')
})

// 이슈 133: 자율 루프 메인이 start 전에 triage SKILL.md, 프로젝트의 컨벤션·디자인·이슈 문서를 읽고
// git branch -a·gh issue view를 직접 돌렸다. 그 뒤 51번의 호출마다 다시 읽혔다(약 1.4만 토큰).
for (const file of ['skills/tdd-auto-loop/SKILL.md', 'skills/tdd-loop/SKILL.md']) {
  test(`${file} — 메인은 루프 문서만 읽고 프로젝트 문서·triage를 열지 않는다`, () => {
    const text = readFileSync(new URL('../' + file, import.meta.url), 'utf8')
    assert.match(text, /메인은 프로젝트 문서를 열지 않는다/, '프로젝트 문서 금지 지시 없음')
    assert.match(text, /`harness:triage`를 부르지 않는다/, 'triage 금지 지시 없음')
  })
}

// 이슈 134: pragma 없이(기본 10초) 또는 짧게 돌아온 셀 뒤에 wait를 26번 따로 불러 캐시 읽기 약 297만 토큰.
// 셀 pragma의 yield_time_ms에는 상한이 없다(셀 안 exec_command는 30초, 빈 write_stdin은 300초에서 잘린다).
for (const file of longRunners) {
  test(`${file} — 긴 명령은 pragma를 크게 주고 wait를 따로 부르지 않게 한다`, () => {
    const text = readFileSync(new URL('../' + file, import.meta.url), 'utf8')
    assert.match(text, /셀을 짧게 돌려보낸 뒤 `?wait`? ?를 따로 부르지 않는다/, '따로 wait 금지 지시 없음')
    assert.ok(text.includes('// @exec: {"yield_time_ms": 600000'), '600000 pragma 예시 없음')
    assert.match(text, /할 다른 일이 없으면 `?wait`? ?를 따로 부르지 않는다/, '할 일이 없을 때의 wait 금지 지시 없음')
    assert.match(text, /60초보다 긴 대기[^\n]*pragma ?에는 적용하지 않는다/, '60초 기본 지시의 pragma 예외 없음')
  })
}

// 이슈 134: git add와 git commit을 따로 밖으로 올려 자동 검토가 두 번씩 붙었다(약 62만 토큰).
for (const file of escalators) {
  test(`${file} — git add와 commit을 밖 실행 명령 하나로 묶게 한다`, () => {
    const text = readFileSync(new URL('../' + file, import.meta.url), 'utf8')
    assert.match(text, /`?git add`? ?와 `?git commit`? ?은 밖 실행 명령 하나로 묶는다/, 'add·commit 묶기 지시 없음')
    assert.ok(text.includes('git add <경로>; if ($?) { git commit -m "..." }'), 'PowerShell 예시 없음')
  })
}

// 이슈 135: 보안 점검에서 npm audit을 샌드박스 안에서 돌려 네트워크 오류가 났고, trivy와 함께 밖으로 다시 돌려
// trivy가 두 번 돌았다(캐시 읽기 약 15만 토큰). 네트워크를 쓰는 {audit}은 처음부터 밖 실행 하나로 돌리게 한다.
for (const file of escalators) {
  test(`${file} — 네트워크를 쓰는 보안 검사({audit})를 처음부터 밖 실행 하나로 돌리게 한다`, () => {
    const text = readFileSync(new URL('../' + file, import.meta.url), 'utf8')
    assert.match(text, /네트워크를 쓰는 보안 검사\(`?\{audit\}`?, 예: `?npm audit`?·`?trivy`?\)/, '밖 실행 목록에 {audit}(npm audit·trivy) 없음')
    assert.match(text, /`?\{audit\}`? ?은 명령 전체를 밖 실행 하나로 돌린다/, '{audit} 한 번에 밖 실행 지시 없음')
    assert.match(text, /이슈 135: npm audit을 샌드박스 안에서 돌려 네트워크 오류 뒤 다시 돌림, 약 15만 토큰/, '이슈 135 근거 없음')
    const inside = text.split(/\r?\n/).find((line) => line.includes('그 밖은 샌드박스 안에서 돌린다'))
    assert.match(inside, /`?\{audit\}`? ?은 네트워크를 써서 여기에 들지 않는다/, '안에서 돌릴 목록이 {audit}을 빼지 않음')
  })
}

// 이슈 134: 메인이 대기 사이·게이트에서 단계 스킬·테스트 결과 XML·시나리오 문서를 읽고,
// 사전 점검에서 triage를 읽고 git branch -avv를 돌렸다(약 85만 토큰).
for (const file of ['skills/tdd-loop/SKILL.md', 'skills/tdd-auto-loop/SKILL.md', ...mains]) {
  test(`${file} — 메인은 보고를 그대로 넘기고 확인하려고 문서를 열지 않는다`, () => {
    const text = readFileSync(new URL('../' + file, import.meta.url), 'utf8')
    assert.match(text, /보고를 확인하려고 단계 스킬[^\n]*테스트 결과 XML·시나리오 문서·코드를 열지 않는다/, '보고 확인용 읽기 금지 지시 없음')
    assert.match(text, /triage `?SKILL\.md`?를 읽지 않고/, '사전 점검 triage 읽기 금지 지시 없음')
    assert.match(text, /브랜치 목록\(`git branch -a`·`git branch -avv`\)을 뽑지 않는다/, '브랜치 목록 금지 지시 없음')
    assert.match(text, /아무것도 읽지 않는다/, '대기 사이 읽기 금지 지시 없음')
  })
}

// 이슈 134: 검증자·리뷰어가 프롬프트로 받은 설정 값을 두고 harness.json을 4번 다시 읽었다.
for (const name of ['ac-verifier', 'code-reviewer', 'issue-checker']) {
  for (const ext of ['md', 'toml']) {
    test(`agents/${name}.${ext} — 설정 값이 주어졌으면 harness.json을 읽지 않게 한다`, () => {
      const text = readFileSync(new URL(`../agents/${name}.${ext}`, import.meta.url), 'utf8')
      assert.match(text, /설정 값이 프롬프트에 주어졌으면 (\.claude\/)?harness\.json ?을 읽지 않는다/, '설정 파일 재읽기 금지 지시 없음')
    })
  }
}
