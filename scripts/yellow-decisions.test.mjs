import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const CLI = fileURLToPath(new URL('./yellow-decisions.mjs', import.meta.url))
const REVIEW = '## 코드 리뷰\n🔴 1 / 🟡 1 / ⚪ 0 · 범위 ❌ 0'
const SECURITY = '## 보안 점검\n| 🟡 | 세션 쿠키 `Secure` 없음 | `application.yml` | 배포 작업 때 |'
const DECISIONS = '## 🟡 처리\n- 코드 리뷰 🟡 1: 고침\n- 보안 점검 🟡 1: 버림 — 운영 배포 범위에서 처리한다'
const LEDGER = '| 이슈 | 출처 | 내용 | 파일 | 남긴 날짜 |\n| --- | --- | --- | --- | --- |\n'

function check(t, doc, { yellowLedger = 'ledger.md', ledger = LEDGER } = {}) {
  const cwd = mkdtempSync(join(tmpdir(), 'harness-yellow-'))
  t.after(() => rmSync(cwd, { recursive: true }))
  execFileSync('git', ['init', '-q'], { cwd })
  mkdirSync(join(cwd, '.claude'))
  mkdirSync(join(cwd, 'scenarios'))
  writeFileSync(join(cwd, '.claude/harness.json'), JSON.stringify({ scenariosDir: 'scenarios', yellowLedger: yellowLedger ?? undefined }))
  writeFileSync(join(cwd, 'scenarios/issue-4.md'), doc)
  if (ledger !== null) writeFileSync(join(cwd, 'ledger.md'), ledger)
  const r = spawnSync(process.execPath, [CLI, '4'], { cwd, encoding: 'utf8' })
  return { status: r.status, output: r.stdout + r.stderr }
}

test('🟡 0개면 처리 절 없이 통과한다', (t) => {
  const { status, output } = check(t, '## 코드 리뷰\n**요약** — 🔴 0 / 🟡 0 / ⚪ 1')
  assert.equal(status, 0, output)
})

test('코드 리뷰와 보안 점검의 🟡 두 항목에 결정이 있으면 통과한다', (t) => {
  const { status, output } = check(t, [REVIEW, SECURITY, DECISIONS].join('\r\n'))
  assert.equal(status, 0, output)
})

test('결정 하나가 빠지면 항목과 종료 코드 1을 낸다', (t) => {
  const { status, output } = check(t, [REVIEW, SECURITY, DECISIONS.split('\n').slice(0, 2).join('\n')].join('\n'))
  assert.equal(status, 1, output)
  assert.match(output, /결정 빠짐\(1\).*보안 점검 🟡 1/)
})

test('이유 없는 버림과 형식이 틀린 줄을 거부한다', (t) => {
  for (const decision of ['버림', '버림 —   ', '고침 — 설명', '보류']) {
    const { status, output } = check(t, REVIEW + '\n## 🟡 처리\n- 코드 리뷰 🟡 1: ' + decision)
    assert.equal(status, 1, output)
    assert.match(output, /결정 형식/)
  }
})

test('중복, 잘못된 출처 번호, 처리 절 뒤의 제목을 거부한다', (t) => {
  for (const [lines, message] of [
    ['- 코드 리뷰 🟡 1: 고침\n- 코드 리뷰 🟡 1: 고침', /결정 중복/],
    ['- 코드 리뷰 🟡 2: 고침', /대응하는 항목 없음/],
    ['- 코드 리뷰 🟡 1: 고침\n## 다른 절', /문서 맨 아래/],
    ['- 코드 리뷰 🟡 1: 고침\n## 🟡 처리', /문서 맨 아래/],
  ]) {
    const { status, output } = check(t, REVIEW + '\n## 🟡 처리\n' + lines)
    assert.equal(status, 1, output)
    assert.match(output, message)
  }
})

test('장부는 이슈 번호와 출처가 일치하는 줄이 항목마다 필요하다', (t) => {
  const doc = REVIEW + '\n## 🟡 처리\n- 코드 리뷰 🟡 1: 장부'
  for (const ledger of [null, LEDGER, LEDGER + '| #14 | 코드 리뷰 🟡 1 | 중복 | source.js | 2026-12-01 |\n',
    LEDGER + '| #4 | 보안 점검 🟡 1 | 중복 | source.js | 2026-12-01 |\n']) {
    const { status, output } = check(t, doc, { ledger })
    assert.equal(status, 1, output)
    assert.match(output, /장부/)
  }
  const { status, output } = check(t, doc, { ledger: LEDGER + '| #4 | 코드 리뷰 🟡 1 | 중복 | source.js | 2026-12-01 |\n' })
  assert.equal(status, 0, output)
})

test('yellowLedger 키가 없으면 장부 결정만 거부한다', (t) => {
  const options = { yellowLedger: null }
  const doc = REVIEW + '\n## 🟡 처리\n- 코드 리뷰 🟡 1: '
  const { status, output } = check(t, doc + '장부', options)
  assert.equal(status, 1, output)
  assert.match(output, /yellowLedger/)
  const fixed = check(t, doc + '고침', options)
  assert.equal(fixed.status, 0, fixed.output)
  const dropped = check(t, doc + '버림 — 이번 범위에서 필요 없음', options)
  assert.equal(dropped.status, 0, dropped.output)
})

for (const [issue, section, count] of [
  [4, SECURITY, 1],
  [37, '## 보안 점검\n| 🟡 권장 | **팔로우 토글 반복** | 지금은 IP 제한으로 충분. 남용이 보이면 회원 단위 제한을 다른 이슈로 |', 1],
  [31, '## 보안 점검 (2026-11-24, HEAD 4ce624c)\n### 🟡 권장 (배포 단계에서 함께 다룬다)\n\n- **`infra/nginx/nginx.conf`:17–18 · `compose.yml`(로그 회전 없음) — 막힌 요청마다 error 로그가 한 줄씩 쌓인다.**\n\n### ⚪ 무시 가능 (이유)\n\n- **`/ws` 핸드셰이크는 세지 않는다.**', 1],
  [39, '## 보안 점검\n**🟡 권장 수정**\n\n| 파일·줄 | 무엇 | 왜 이 분류 | 어떻게 |\n| --- | --- | --- | --- |\n| `ViewerSnapshot.write`(`putAll` 다음 `expire`) | 판 해시 쓰기와 만료 걸기가 두 명령이다. | 견고성 | 배포 |\n| 집계 — 쿠키 없는 클라이언트 | 요청마다 세션이 새로 생긴다. | 다음 이슈 | #40 |\n\n**⚪ 무시 가능(판단 근거)**\n\n- **시청자 주소 저장·노출**', 2],
  [41, '## 보안 점검\n🟡 권장 (이번에 고치지 않음)\n- `HomePage`의 목록 요청이 실패하면 아무것도 보이지 않고, 첫 요청의 실패는 처리되지 않은 Promise로 남는다.', 1],
  [73, '## 보안 점검\n### 🟡 권장 수정 (이번 이슈에서 고치지 않음)\n\n| 파일·줄 | 무엇이 문제인가 | 왜 🟡인가 | 어떻게 / 언제 |\n| --- | --- | --- | --- |\n| 같은 엔드포인트 | 횟수 제한이 없다. | 다음 이슈 #76의 범위다 | #76 |\n\n### ⚪ 무시 가능', 1],
  [74, '## 보안 점검\n### 🟡 권장 수정 (이번 이슈에서 고치지 않음)\n\n1. **(PR #89 리뷰 중 고침)** **만료 넘겨받기와 늦게 끝나는 원래 처리가 둘 다 커밋될 수 있다.**\n   - 분류 이유: 정상 경로의 본 처리는 수십 ms다. 그래서 🟡로 둔다.\n   - 고치는 방법:\n     - `markDone`을 수정한다.', 1],
  [97, '## 보안 점검\n### 🟡 권장 수정\n\n없음. 코드 리뷰 🟡 1(슬롯 없는 적립 계정이면 후원 실패)은 보안이 아닌 동작 문제이고, 사용자 결정으로 기록만 한다.', 0],
  [6, '## 보안 점검\n| 🟡 | — | 없음 | |', 0],
  [107, '## 보안 점검\n| 🟡 권장 수정 | 0건 |', 0],
  [116, '## 보안 점검\n| 🟡 권장 수정 | 점검 범위에서 발견된 항목 0건 | 해당 없음 |', 0],
  [123, '## 보안 점검\n- 즉시 수정 🔴 0건, 권장 수정 🟡 0건, 무시 가능 ⚪ 0건.', 0],
  [63, '## 보안 점검 (2026-11-30)\n- 🟡 권장 수정: 없음.\n- ⚪ 무시 가능: 없음.', 0],
]) {
  test('실제 보안 점검 형식 #' + issue + '의 🟡를 ' + count + '개 센다', (t) => {
    const { status, output } = check(t, section)
    assert.equal(status, count ? 1 : 0, output)
    if (count) assert.match(output, new RegExp('결정 빠짐\\(' + count + '\\).*보안 점검 🟡 ' + count))
  })
}

test('새 보안 항목 형식은 중첩 항목과 코드 예시를 빼고 센다', (t) => {
  const doc = [
    '## 보안 점검',
    '- 🟡 1 — 로그 개인정보 제거 필요',
    '  - 분류 이유',
    '- 🟡 2 — 린트 규칙 확인 필요',
    '| 🟡 권장 수정 | 2건 |',
    '```md',
    '- 🟡 3 — 예시',
    '```',
    '## 다른 절',
    '- 🟡 4 — 다음 절 항목',
  ].join('\n')
  const { status, output } = check(t, doc)
  assert.equal(status, 1, output)
  assert.match(output, /결정 빠짐\(2\).*보안 점검 🟡 2/)
})
