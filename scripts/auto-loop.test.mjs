// auto-loop.mjs 순수 함수 확인. 실행: node --test C:/tdd-harness/scripts/auto-loop.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  parseBuildOrder, loopAction, nextRow, parsePrereq, decideBase, branchName, precheckReason, parseScope, parseReviewYellow,
  judgeRows, judgePr, partialDecision, reasonTable, schemaBlock, schemaDiff, progressLine, loopReport,
  parseScenarioOutput, extractJson, overTime, fillPrompt, skipComment, promptBlocks, TIME_BUDGET_MS, COMMANDS,
} from './auto-loop.mjs'
import * as autoLoop from './auto-loop.mjs'

const CLI = join(dirname(fileURLToPath(import.meta.url)), 'auto-loop.mjs')
const REPORT_MD = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'skills', 'tdd-auto-loop', 'report.md'), 'utf8')
const CODES = reasonTable(REPORT_MD)
const SCHEMA = schemaBlock(REPORT_MD)
const emitted = new Set()
const seen = (codes) => (codes.forEach((c) => c && emitted.add(c)), codes)

const ORDER = [
  '# 빌드 순서', '', '## 계정',
  '| 순서 | 이슈 | 선행 | 도메인 | 루프 |', '| --- | --- | --- | --- | --- |',
  '| 1 | #1 가입한다 | 없음 | member | 완료 |',
  '| 47 | #113 카테고리를 고른다 | #13 | channel | 자율 |',
  '| 49 | #116 썸네일 | #11 | channel | 승인 |',
  '', '설명 문단 | 표가 아니다', '',
  '## 시청자',
  '| 순서 | 이슈 | 선행 | 도메인 | 루프 |', '| --- | --- | --- | --- | --- |',
  '| 19 | #37 팔로우한다 | #12 | viewer | 자율 |',
  '| 48 | #115 태그 | #113 | channel |  |',
].join('\n')

test('parseBuildOrder: 여러 표를 모아 순서 열의 숫자 순으로 늘어놓고, 루프·도메인 열을 읽는다', () => {
  const rows = parseBuildOrder(ORDER)
  assert.deepEqual(rows.map((r) => r.issue), [1, 37, 113, 115, 116])
  assert.deepEqual(rows.find((r) => r.issue === 113), { issue: 113, title: '카테고리를 고른다', order: 47, domain: 'channel', loop: '자율', seq: 1 })
  assert.equal(rows.find((r) => r.issue === 115).loop, '', '빈 루프 칸은 빈 문자열')
})

test('parseBuildOrder: 순서 열이 없으면 문서 순, 루프 열이 없으면 전부 자율', () => {
  const rows = parseBuildOrder('| 이슈 | 선행 |\n| --- | --- |\n| #9 나중 | 없음 |\n| #3 먼저 | 없음 |')
  assert.deepEqual(rows.map((r) => [r.issue, r.loop, r.order]), [[9, '자율', null], [3, '자율', null]])
})

test('loopAction: 자율은 만들고, 승인·빈칸·표에 없음은 manual_loop(빈칸·없음은 루프 미정), 완료는 넘긴다', () => {
  assert.deepEqual(loopAction({ loop: '자율' }), { action: 'build' })
  assert.deepEqual(loopAction({ loop: '완료' }), { action: 'done' })
  assert.deepEqual(seen([loopAction({ loop: '승인' }).reason]), ['manual_loop'])
  assert.deepEqual(loopAction({ loop: '승인' }), { action: 'manual', reason: 'manual_loop', undecided: false })
  assert.equal(loopAction({ loop: '' }).undecided, true)
  assert.equal(loopAction(null).undecided, true)
})

test('nextRow: 번호를 주면 그 이슈부터, 이미 본 이슈와 완료는 넘기고, 표에 없는 번호는 missing으로 한 번 낸다', () => {
  const rows = parseBuildOrder(ORDER)
  assert.equal(nextRow(rows, null, new Set()).issue, 37)
  assert.equal(nextRow(rows, null, new Set([37])).issue, 113)
  assert.equal(nextRow(rows, 113, new Set()).issue, 113)
  assert.equal(nextRow(rows, 113, new Set([113, 115, 116])), null, '시작 번호 앞(#37)으로 돌아가지 않는다')
  assert.deepEqual(nextRow(rows, 999, new Set()), { issue: 999, missing: true })
  assert.equal(nextRow(rows, 999, new Set([999])), null)
  assert.equal(nextRow(rows, 1, new Set()).issue, 37, '시작 번호가 완료면 그다음부터')
})

test('nextOpenRow: GitHub에서 닫힌 자율 행은 완료 표시가 없어도 건너뛴다', () => {
  const rows = parseBuildOrder(ORDER)
  assert.equal(autoLoop.nextOpenRow(rows, null, new Set(), (n) => n === 37).issue, 113)
  assert.equal(autoLoop.nextOpenRow(rows, null, new Set(), () => false).issue, 37, '열린 행은 그대로 고른다')
})

test('nextOpenRow: 닫힌 승인 행도 사람 차례로 넘기지 않고 건너뛴다', () => {
  const rows = [...parseBuildOrder(ORDER), { issue: 120, loop: '자율' }]
  assert.equal(autoLoop.nextOpenRow(rows, 116, new Set(), (n) => n === 116).issue, 120)
})

test('nextOpenRow: 남은 행이 모두 닫혔으면 null이고, 표에 없는 번호는 조회하지 않는다', () => {
  const rows = parseBuildOrder(ORDER)
  const asked = []
  const closed = (n) => (asked.push(n), true)
  assert.equal(autoLoop.nextOpenRow(rows, null, new Set([37]), closed), null)
  assert.deepEqual(asked, [113, 115, 116], '완료 행과 이미 본 행은 조회하지 않는다')
  assert.deepEqual(autoLoop.nextOpenRow(rows, 999, new Set(), closed), { issue: 999, missing: true })
  assert.equal(asked.length, 3)
})

test('parsePrereq: **선행** 줄의 #번호를 모으고, 없음은 빈 배열, 줄이 없으면 null', () => {
  assert.deepEqual(parsePrereq('본문\n\n**선행**: #11, #28\n', 30), [11, 28])
  assert.deepEqual(parsePrereq('**선행**: 없음', 5), [])
  assert.equal(parsePrereq('## AC\n- [ ] 된다', 5), null)
  assert.deepEqual(
    parsePrereq('**선행**: #111(방송 지표, 머지됨), #120(아직 머지 전). #120이 머지되기 전이면 `feat/channel/issue-120`에서 딴다', 123),
    [111, 120], '설명 속 같은 번호는 한 번, 브랜치 이름의 숫자는 세지 않는다'
  )
  assert.equal(parsePrereq('선행: #3 (굵게가 아님)', 5), null)
})

test('decideBase: SKILL의 base 표 한 줄씩', () => {
  const ok = (issue, branch) => ({ issue, open: true, run: { status: 'OK', branch } })
  const anc = (pairs) => (a, b) => pairs.some(([x, y]) => x === a && y === b)
  assert.deepEqual(decideBase([], 'main', anc([])), { base: 'main' }, '선행 없음')
  assert.deepEqual(decideBase([{ issue: 3, open: false }], 'main', anc([])), { base: 'main' }, '전부 닫힘')
  assert.deepEqual(decideBase([ok(3, 'b3')], 'main', anc([])), { base: 'b3', on: 3 })
  assert.deepEqual(decideBase([ok(3, 'b3'), ok(4, 'b4')], 'main', anc([['b3', 'b4']])), { base: 'b4', on: 4 }, '한 줄로 쌓임 → 맨 위')
  const cases = [
    [[ok(3, 'b3'), ok(4, 'b4')], anc([]), 'blocked_by_open_issue', '갈라진 브랜치'],
    [[ok(3, 'b3'), { issue: 4, open: true, run: { status: 'SKIP' } }], anc([]), 'blocked_by_skipped', '이번 실행 SKIP'],
    [[{ issue: 4, open: true, run: { status: 'MANUAL' } }], anc([]), 'blocked_by_manual', '사람 차례'],
    [[{ issue: 4, open: true }], anc([]), 'blocked_by_open_issue', '이번 실행에 없는 열린 선행'],
    [[{ issue: 4, open: true, run: { status: 'MANUAL' } }, { issue: 5, open: true, run: { status: 'SKIP' } }], anc([]), 'blocked_by_skipped', 'SKIP이 사람 차례보다 먼저'],
  ]
  for (const [pre, isAnc, reason, why] of cases) assert.equal(seen([decideBase(pre, 'main', isAnc).reason])[0], reason, why)
})

test('branchName: 설정의 이름 규칙에 도메인과 번호를 채우고, 도메인이 필요한데 없으면 멈춘다', () => {
  assert.equal(branchName('feat/{domain}/issue-{N}', { issue: 113, domain: 'channel' }), 'feat/channel/issue-113')
  assert.equal(branchName('issue-{N}', { issue: 7, domain: null }), 'issue-7')
  assert.throws(() => branchName('feat/{domain}/issue-{N}', { issue: 7, domain: null }))
})

test('precheckReason: 표의 사유 하나씩, 재시도면 branch_exists를 보지 않는다', () => {
  const good = { ghAuthed: true, body: '## AC\n- [ ] 된다', dirty: false, branchExists: false, retry: false, dockerOn: true }
  assert.equal(precheckReason(good), null)
  const cases = [
    [{ ghAuthed: false }, 'gh_unauthenticated'],
    [{ body: '## AC\n된다' }, 'no_ac'],
    [{ dirty: true }, 'dirty_worktree'],
    [{ branchExists: true }, 'branch_exists'],
    [{ dockerOn: false }, 'docker_off'],
  ]
  for (const [over, reason] of cases) assert.equal(seen([precheckReason({ ...good, ...over })])[0], reason)
  assert.equal(precheckReason({ ...good, branchExists: true, retry: true }), null)
  assert.equal(precheckReason({ ...good, body: '- [x] 됐다' }), null)
})

const DOC = (scope) => ['## 테스트 시나리오', '- [ ] [정상] `f` — should x', '', '## 코드 리뷰', scope, '### 🔴 1 — 무엇', '- ❌ 목록 밖: 이건 범위 절 밖이라 세지 않는다'].join('\n')

test('parseScope: ### 범위 대조 절의 ❌ 줄만 읽고, 목록 대조 안 함을 표시한다', () => {
  assert.deepEqual(parseScope(DOC('### 범위 대조\n- ✅ V21 — a.sql\n목록에 있으나 바뀌지 않음:\n- B')),
    { review: true, present: true, outside: false, hot: false, testExpectation: false, unchecked: false })
  const bad = parseScope(DOC('### 범위 대조\n- ❌ 목록 밖: 새 키 — A.java\n- ❌ 멈춤 조건: nginx — n.conf\n- ❌ 기존 테스트 기대값: ATest.java:3'))
  assert.deepEqual([bad.outside, bad.hot, bad.testExpectation], [true, true, true])
  assert.equal(parseScope(DOC('### 범위 대조\n목록 대조 안 함 — 이슈에 ## 건드리는 것이 없다')).unchecked, true)
  assert.deepEqual(parseScope(DOC('')), { review: true, present: false })
  assert.deepEqual(parseScope('## 테스트 시나리오\n'), { review: false, present: false })
  const lookalike = ['## AC 검증', '### 범위 대조 참고', '- ✅ 검증자의 참고', '', '## 코드 리뷰', '### 범위 대조', '- ❌ 목록 밖: 새 키 — A.java'].join('\n')
  assert.equal(parseScope(lookalike).outside, true, '검증자 절의 "### 범위 대조 참고"가 아니라 코드 리뷰 절의 것을 읽는다')
  assert.deepEqual(parseScope('### 범위 대조\n- ❌ 목록 밖: x\n\n## 코드 리뷰\n### 범위와 중단 조건\n'), { review: true, present: false }, '코드 리뷰 절 밖의 범위 대조는 세지 않는다')
})

for (const [issue, summary, yellow] of [
  [120, '🔴 2 / 🟡 0 / ⚪ 0 · 범위 ❌ 0. 일반 날짜에서는 브라우저와 서버가 같은 기간 상한을 적용한다. SELECT가 인증된 회원의 채널을 한 번에 읽고 ISO 시각·수치만 CSV에 기록하는 흐름을 확인했다. 이전 조회 응답은 다음 조회 효과의 정리에서 취소되고, 콜백도 취소 상태를 검사한다.', 0],
  [121, '🔴 1 / 🟡 0 / ⚪ 1 · 범위 ❌ 0.', 0],
  [122, '- **요약** — 🔴 1 / 🟡 0 / ⚪ 0 · 범위 ❌ 0', 0],
  [123, '🔴 1 / 🟡 1 / ⚪ 0 · 범위 ❌ 0', 1],
]) {
  test(`parseReviewYellow: #${issue} 리뷰 요약의 🟡를 읽는다`, () => {
    assert.equal(parseReviewYellow(DOC(summary)), yellow)
  })
}

test('parseReviewYellow: 요약 없이 결함 블록 제목만 있으면 null이다', () => {
  assert.equal(parseReviewYellow('## 코드 리뷰\n### 🔴 1 — 결함'), null)
})

test('parseReviewYellow: 뒤의 보안 점검 절은 읽지 않는다', () => {
  const doc = '## 코드 리뷰\n### 🔴 1 — 결함\n## 보안 점검\n즉시 수정 🔴 0건, 권장 수정 🟡 0건'
  assert.equal(parseReviewYellow(doc), null)
  assert.equal(parseReviewYellow(doc + '\n🔴 0 / 🟡 0 / ⚪ 0'), null)
})

const AGENT = JSON.parse(SCHEMA)
const CLEAN = { scenarioExit: 0, scope: { review: true, present: true } }

test('judgeRows: 판정표 — 사유 코드마다 한 줄', () => {
  assert.deepEqual(judgeRows(AGENT, CLEAN), [], 'report.md 예시 JSON은 통과한다')
  const cases = [
    [{ status: 'SKIP', reason: 'adr_todo' }, CLEAN, 'adr_todo'],
    [{ ac_passed: false }, CLEAN, 'ac_gap'],
    [{ ac_partial: 1 }, CLEAN, 'ac_gap'],
    [{ review_defects: 1 }, CLEAN, 'review_defect'],
    [{ red_tests_passed: 2 }, CLEAN, 'red_has_passing_test'],
    [{}, { ...CLEAN, scenarioExit: 1 }, 'collect_mismatch'],
    [{}, { ...CLEAN, scenarioExit: 2 }, 'scenario_check_error'],
    [{}, { ...CLEAN, yellowErrors: ['결정 빠짐(1)'] }, 'yellow_undecided'],
    [{ tests_failed: 1 }, CLEAN, 'tests_failing'],
    [{ blocking: ['토큰이 로그에 남는다'] }, CLEAN, 'security_blocking'],
    [{}, { ...CLEAN, scope: { review: true, present: true, outside: true } }, 'outside_touch_list'],
    [{}, { ...CLEAN, scope: { review: true, present: true, hot: true } }, 'hot_path_touched'],
    [{}, { ...CLEAN, scope: { review: true, present: true, testExpectation: true } }, 'test_expectation_changed'],
    [{}, { ...CLEAN, scope: { review: true, present: false } }, 'scope_check_missing'],
  ]
  for (const [over, ctx, reason] of cases) assert.deepEqual(seen(judgeRows({ ...AGENT, ...over }, ctx)), [reason], reason)
})

test('judgeRows: 여러 줄에 걸리면 표 순서대로 모으고 첫 것이 사유, 코드 리뷰 절이 없으면 범위 대조를 요구하지 않는다', () => {
  assert.deepEqual(judgeRows({ ...AGENT, ac_partial: 1, tests_failed: 2 }, { ...CLEAN, scenarioExit: 1 }), ['ac_gap', 'collect_mismatch', 'tests_failing'])
  assert.deepEqual(judgeRows({ ...AGENT, ac_passed: false, ac_partial: 1 }, CLEAN), ['ac_gap'])
  assert.deepEqual(judgeRows({ ...AGENT, refactor: 'skipped_no_yellow' }, { ...CLEAN, reviewYellow: 1, yellowErrors: ['결정 빠짐(1)'] }), ['yellow_undecided', 'schema_violation'])
  assert.deepEqual(judgeRows(AGENT, { scenarioExit: 0, scope: { review: false, present: false } }), [])
  assert.deepEqual(judgeRows(AGENT, { scenarioExit: 0, scope: null }), [], '시나리오 문서를 못 읽으면 범위 줄은 건너뛴다(대조 스크립트가 2를 낸다)')
})

function loopFixture(t, baseFiles = {}, entry = {}) {
  const cwd = mkdtempSync(join(tmpdir(), 'harness-auto-loop-'))
  t.after(() => rmSync(cwd, { recursive: true }))
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
  const write = (file, contents) => {
    mkdirSync(join(cwd, dirname(file)), { recursive: true })
    writeFileSync(join(cwd, file), contents)
  }
  const commit = () => {
    git('add', '--all')
    git('commit', '-qm', 'test: add fixture')
  }
  const cli = (args, input) => JSON.parse(execFileSync(process.execPath, [CLI, ...args], { cwd, input, encoding: 'utf8' }))

  git('init', '-q', '-b', 'main')
  git('config', 'user.name', 'Harness Test')
  git('config', 'user.email', 'harness@example.test')
  git('config', 'commit.gpgsign', 'false')
  git('config', 'core.autocrlf', 'false')
  write('.claude/harness.json', JSON.stringify({ scenariosDir: 'scenarios' }))
  for (const [file, contents] of Object.entries(baseFiles)) write(file, contents)
  commit()
  git('switch', '-qc', AGENT.branch)
  write('.git/harness-auto-loop.json', JSON.stringify({
    order: [],
    issues: { [AGENT.issue]: { issue: AGENT.issue, base: 'main', branch: AGENT.branch, startedAt: Date.now(), schemaRetries: 0, ...entry } },
  }))
  return { git, write, commit, cli }
}

// judge의 판정표는 4~6단계 agent의 JSON에 적용된다(1~3단계 agent의 OK는 교대로 넘어간다)
function judgeFixture(t, { yellow = 0, summary, decisions = [], baseFiles } = {}) {
  const fixture = loopFixture(t, baseFiles, { stage: 4 })
  fixture.write('scenarios/issue-4.md', [
    '## 테스트 시나리오',
    '- [ ] [정상] `f` — should work',
    '## AC 검증',
    '- **요약** — `🔴 0 / 🟡 7 / ⚪ 0`',
    '## 코드 리뷰',
    '### 범위 대조',
    '- ✅ 목록 일치',
    summary ?? '- **요약** — `🔴 0 / 🟡 ' + yellow + ' / ⚪ 0 · 범위 ❌ 0`',
    '## 보안 점검',
    '스캔 생략 — security-scope: 해당 파일 없음',
    ...decisions,
  ].join('\n'))
  fixture.write('feature.test.ts', "test('should work', () => {})\n")
  const judge = (report) => {
    fixture.commit()
    fixture.git('switch', '-q', 'main')
    return fixture.cli(['judge', String(AGENT.issue), '--json', '-'], JSON.stringify({
      ...AGENT, scenario_count: 1, tests_added: 1, ...report,
    }))
  }
  return { ...fixture, judge }
}

test('judge: 리뷰 🟡가 0이면 Refactor 생략을 통과시킨다', (t) => {
  const { judge } = judgeFixture(t)
  const result = judge({ refactor: 'skipped_no_yellow' })
  assert.equal(result.ok, true)
  assert.equal(result.next, 'pr-prompt')
})

test('judge: 접두어 없는 리뷰 요약에서 🟡가 0이면 Refactor 생략을 통과시킨다', (t) => {
  const { judge } = judgeFixture(t, { summary: '🔴 0 / 🟡 0 / ⚪ 1 · 범위 ❌ 0' })
  const result = judge({ refactor: 'skipped_no_yellow' })
  assert.equal(result.ok, true, result.reason)
  assert.equal(result.next, 'pr-prompt')
})

test('judge: 리뷰 🟡가 남았는데 Refactor를 생략하면 schema_violation', (t) => {
  const { judge } = judgeFixture(t, { yellow: 2, decisions: [
    '## 🟡 처리', '- 코드 리뷰 🟡 1: 고침', '- 코드 리뷰 🟡 2: 버림 — 기존 동작을 유지한다',
  ] })
  const result = judge({ refactor: 'skipped_no_yellow' })
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'schema_violation')
})

test('judge: 보안 스캔을 생략해도 미결정 🟡가 있으면 PR을 막는다', (t) => {
  const { judge, cli } = judgeFixture(t, { yellow: 1 })
  const result = judge({ refactor: 'done', security_scan: 'skipped_out_of_scope' })
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'yellow_undecided')
  assert.equal(result.next, 'finish')
  assert.equal(cli(['pr-prompt', String(AGENT.issue)]).ok, false)
})

const LEDGER_PATH = 'docs/yellow-ledger.md'
const LEDGER_CONFIG = JSON.stringify({ scenariosDir: 'scenarios', yellowLedger: LEDGER_PATH })
const LEDGER_HEADER = '| 이슈 | 출처 | 내용 | 파일 | 남긴 날짜 |\n| --- | --- | --- | --- | --- |\n'
const LEDGER_ROWS = [
  '| #4 | 코드 리뷰 🟡 1 | 중복 | source.js | 2026-12-11 |',
  '| #3 | 보안 점검 🟡 1 | 설정 | settings.yml | 2026-11-30 |',
]

test('judge: 이슈 브랜치에 커밋된 장부 행을 확인한다', (t) => {
  const { judge, write } = judgeFixture(t, {
    yellow: 1,
    decisions: ['## 🟡 처리', '- 코드 리뷰 🟡 1: 장부'],
    baseFiles: { '.claude/harness.json': LEDGER_CONFIG, [LEDGER_PATH]: LEDGER_HEADER },
  })
  write(LEDGER_PATH, LEDGER_HEADER + LEDGER_ROWS[0] + '\n')
  const result = judge({ refactor: 'done' })
  assert.equal(result.ok, true, result.reason)
  assert.equal(result.next, 'pr-prompt')
})

test('report: 장부의 데이터 행 수와 가장 오래된 날짜를 표시한다', (t) => {
  const { cli, write } = loopFixture(t, { '.claude/harness.json': LEDGER_CONFIG })
  write(LEDGER_PATH, LEDGER_HEADER + LEDGER_ROWS.join('\n'))
  assert.match(cli(['report']).report, /🟡 장부 2줄 · 가장 오래된 줄 2026-11-30/)
  write(LEDGER_PATH, LEDGER_HEADER)
  assert.match(cli(['report']).report, /🟡 장부 0줄$/)
})

test('report: 장부 키나 파일이 없으면 장부 줄을 생략한다', (t) => {
  const { cli, write } = loopFixture(t, { '.claude/harness.json': LEDGER_CONFIG })
  assert.doesNotMatch(cli(['report']).report, /🟡 장부/)
  write('.claude/harness.json', JSON.stringify({ scenariosDir: 'scenarios' }))
  write(LEDGER_PATH, LEDGER_HEADER + LEDGER_ROWS[0])
  assert.doesNotMatch(cli(['report']).report, /🟡 장부/)
})

test('security-scope: 의존성·설정·인증 경로·추가 로그를 이유와 파일로 낸다', (t) => {
  const { git, write, commit, cli } = loopFixture(t, { 'backend/settings.gradle': "rootProject.name = 'fixture'\n" })
  git('rm', '--quiet', 'backend/settings.gradle')
  const paths = {
    dependency: ['backend/build.gradle.kts', 'frontend/package.json', 'frontend/pnpm-lock.yaml', 'yarn.lock'],
    config: ['.env.example', 'compose.test.yml', 'docker-compose.yaml', 'backend/Dockerfile',
      'src/application-prod.properties', 'src/application.yml', 'infra/nginx/conf.d/default.conf'],
    auth: ['src/SessionService.ts', 'src/security/Policy.ts', 'src/auth/User.ts', 'src/Token.java',
      'src/Password.java', 'src/Login.ts', 'src/Permission.ts'],
  }
  for (const files of Object.values(paths)) for (const file of files) write(file, 'changed\n')
  write('src/Log Examples.ts', "console.warn('a')\nlog.info('b')\nlogger.debug('c')\n")
  write('src/UsesLogger.ts', "logger.info('example')\n")
  write('src/UsesLog.ts', "log.info('example')\n")
  commit()
  paths.dependency.push('backend/settings.gradle')
  paths.log = ['src/Log Examples.ts', 'src/UsesLogger.ts', 'src/UsesLog.ts']
  const expected = Object.entries(paths).flatMap(([reason, files]) => files.map((file) => ({ reason, file })))
  const result = cli(['security-scope', String(AGENT.issue)])
  assert.equal(result.scan, true)
  assert.deepEqual(result.hits.sort((a, b) => a.file.localeCompare(b.file)), expected.sort((a, b) => a.file.localeCompare(b.file)))
})

test('security-scope: --base를 주면 루프 상태 없이 판정한다(승인 루프)', (t) => {
  const { git, write, commit, cli } = loopFixture(t)
  rmSync(join(git('rev-parse', '--show-toplevel'), '.git', 'harness-auto-loop.json'))
  write('src/plain.ts', 'export const count = 1\n')
  commit()
  assert.deepEqual(cli(['security-scope', '7', '--base', 'main']), { scan: false, hits: [] })
  write('src/security/Policy.ts', 'changed\n')
  commit()
  assert.deepEqual(cli(['security-scope', '7', '--base', 'main']),
    { scan: true, hits: [{ reason: 'auth', file: 'src/security/Policy.ts' }] })
})

test('security-scope: 로그 삭제·순수 경로 이동·커밋 전 변경은 추가 로그가 아니다', (t) => {
  const { git, write, commit, cli } = loopFixture(t, {
    'src/old.ts': "logger.info('moved')\n",
    'src/changed.ts': "log.info('removed')\nconsole.log('kept')\n",
  })
  git('mv', 'src/old.ts', 'src/renamed.ts')
  write('src/changed.ts', "console.log('kept')\nexport const count = 1\n")
  commit()
  write('.env.example', 'UNCOMMITTED=1\n')
  git('add', '.env.example')
  assert.deepEqual(cli(['security-scope', String(AGENT.issue)]), { scan: false, hits: [] })
})

test('judge: 다른 브랜치에 있어도 이슈 브랜치를 검사해 필요한 스캔을 생략했으면 SKIP한다', (t) => {
  const { judge, write } = judgeFixture(t)
  write('src/Permission.ts', 'export const visible = true\n')
  const result = judge({ security_scan: 'skipped_out_of_scope' })
  assert.equal(result.ok, false)
  assert.equal(seen([result.reason])[0], 'security_scan_missing')
  assert.equal(result.next, 'finish')
})

test('judge: 스캔 대상이 없으면 보안 스캔 생략을 통과시킨다', (t) => {
  const { judge } = judgeFixture(t)
  const result = judge({ security_scan: 'skipped_out_of_scope' })
  assert.equal(result.ok, true)
  assert.equal(result.next, 'pr-prompt')
})

test('judgePr: pr_url이 있으면 통과, 없으면 PR agent의 reason, 그것도 없으면 push_failed', () => {
  assert.equal(judgePr({ status: 'OK', pr_url: 'https://github.com/o/r/pull/9' }), null)
  assert.equal(seen([judgePr({ status: 'SKIP', reason: 'commitlint_failed', pr_url: null })])[0], 'commitlint_failed')
  assert.equal(seen([judgePr({ status: 'SKIP', reason: 'e2e_failed' })])[0], 'e2e_failed')
  assert.equal(seen([judgePr({ status: 'OK', pr_url: null })])[0], 'push_failed')
})

test('partialDecision: 부분 충족인데 needs_decision이 비어 있으면 채우고, 있으면 그대로 둔다', () => {
  assert.equal(partialDecision(AGENT, 4), null)
  const d = partialDecision({ ...AGENT, ac_partial: 1, ac_gaps: ['AC 1 경계값'] }, 32)
  assert.equal(d.id, 'AC-PARTIAL-32')
  assert.match(d.question, /AC 1 경계값/)
  const given = { id: 'X', question: 'q', why: 'w' }
  assert.equal(partialDecision({ ...AGENT, ac_partial: 1, needs_decision: given }, 32), given)
})

test('schemaDiff: report.md 스키마와 키를 비교한다', () => {
  assert.deepEqual(schemaDiff(AGENT, SCHEMA), { missing: [], extra: [] })
  const { coverage_pct, ...rest } = AGENT
  assert.deepEqual(schemaDiff({ ...rest, notes: 'x' }, SCHEMA), { missing: ['coverage_pct'], extra: ['notes'] })
})

test('extractJson: 앞뒤 설명과 코드 울타리를 걷어 낸다', () => {
  assert.deepEqual(extractJson('끝났다\n```json\n{"issue": 4, "x": {"y": 1}}\n```\n'), { issue: 4, x: { y: 1 } })
  assert.throws(() => extractJson('JSON 없음'))
})

test('parseScenarioOutput: check-scenarios 첫 요약 줄의 숫자를 읽는다', () => {
  assert.deepEqual(parseScenarioOutput('이슈 #4 · main...b\n시나리오 25 · 더한 테스트 24 · 시나리오에만 1 · 테스트에만 0 · 개수 불일치 0'), { scenarios: 25, tests: 24 })
  assert.equal(parseScenarioOutput('시나리오 문서를 찾을 수 없습니다'), null)
})

test('overTime: 90분을 넘겨야 걸린다', () => {
  assert.equal(overTime(0, TIME_BUDGET_MS), false)
  assert.equal(overTime(0, TIME_BUDGET_MS + 1), true)
})

test('progressLine: SKILL의 진행 표시 모양', () => {
  const ok = { issue: 3, status: 'OK', counts: { scenarios: 22, tests: 22 }, agent: { gap_filled: [], pr_url: 'https://github.com/o/r/pull/41' } }
  assert.equal(progressLine(ok), '[#3]  OK   시나리오 22 · 테스트 +22 · PR #41')
  assert.equal(progressLine({ ...ok, issue: 7, counts: { scenarios: 21, tests: 21 }, agent: { gap_filled: ['a', 'b'], pr_url: '.../pull/44' } }),
    '[#7]  OK   시나리오 21 (갭 자동 메우기 +2) · 테스트 +21 · PR #44')
  assert.equal(progressLine({ issue: 5, status: 'SKIP', reason: 'ac_gap', note: '자동 메우기 뒤에도 AC 3이 ⚠️ 부분 충족' }),
    '[#5]  SKIP ac_gap — 자동 메우기 뒤에도 AC 3이 ⚠️ 부분 충족')
  assert.equal(progressLine({ issue: 8, status: 'MANUAL', reason: 'manual_loop' }), '[#8]  사람 차례 manual_loop — /harness:tdd-loop 8')
  assert.equal(progressLine({ issue: 9, status: 'MANUAL', reason: 'blocked_by_manual', blocker: 8 }), '[#9]  사람 차례 blocked_by_manual — 선행 #8')
  assert.equal(progressLine({ issue: 16, status: 'SKIP', reason: 'docker_off' }, CODES), `[#16] SKIP docker_off — ${CODES.get('docker_off')}`)
  assert.equal(progressLine({ issue: 123, status: 'SKIP', reason: 'blocked_by_skipped', blocker: 120 }), '[#123] SKIP blocked_by_skipped — 선행 #120')
})

test('loopReport: report.md 루프 리포트 모양, ⚠️ 줄은 늘 낸다', () => {
  const a = (o) => ({ ...AGENT, gap_filled: [], review_fixed: [], recommended: [], e2e: 'skipped_not_configured', ...o })
  const entries = [
    { issue: 3, status: 'OK', agent: a({ recommended: ['x', 'y'] }) },
    { issue: 7, status: 'OK', agent: a({ gap_filled: ['g1', 'g2'] }), scope: { unchecked: true } },
    { issue: 9, status: 'OK', agent: a({ review_fixed: ['r1'] }) },
    { issue: 14, status: 'SKIP', reason: 'ac_gap', agent: a({ needs_decision: { id: 'AC-PARTIAL-14', question: '경계값을 볼지', why: 'w' } }) },
    { issue: 16, status: 'SKIP', reason: 'blocked_by_skipped', blocker: 14 },
    { issue: 17, status: 'MANUAL', reason: 'manual_loop', undecided: false },
    { issue: 18, status: 'MANUAL', reason: 'blocked_by_manual', blocker: 17 },
    { issue: 19, status: 'MANUAL', reason: 'manual_loop', undecided: true },
  ]
  assert.equal(loopReport(entries), [
    '이슈 8개 — 완료 3 · SKIP 2 · 사람 차례 3',
    '',
    '  ✅ #3 #7 #9',
    '  ⏭️  #14 ac_gap · #16 blocked_by_skipped',
    '  🙋 사람 차례 — /harness:tdd-loop 17 (승인) · #18은 #17 다음 · /harness:tdd-loop 19 (루프 미정)',
    '',
    '  ⚠️ 사람이 봐야 할 결정 1건',
    '     AC-PARTIAL-14  경계값을 볼지',
    '',
    '  ⚠️ 갭 자동 메우기 1건 — #7(+2). PR 본문의 "자동으로 메운 갭"을 머지 전에 본다',
    '  ⚠️ 리뷰 결함 수정 1건 — #9(+1). PR 본문의 "리뷰 결함 처리"를 머지 전에 본다',
    '  ⚠️ 범위 대조 없음(이슈에 ## 건드리는 것이 없음) #7',
    '  ⚠️ security recommended 2건 · E2E 전부 미실행',
  ].join('\n'))
  assert.match(loopReport([]), /⚠️ security recommended 0건 · E2E 전부 미실행/)
  assert.match(loopReport([], [37, 41]), /이미 닫혀 있어 건너뜀: #37 #41/)
  assert.doesNotMatch(loopReport([]), /건너뜀/)
})

test('skipComment: 진행 한 줄·사유 뜻·브랜치·stash·사람이 정할 것·시나리오 대조를 담는다', () => {
  const e = {
    issue: 5, status: 'SKIP', reason: 'collect_mismatch', branch: 'feat/a/issue-5', base: 'main', note: '시나리오에만 1',
    agent: { ...AGENT, branch: 'feat/a/issue-5', stopped_at: null, needs_decision: { id: 'D-1', question: '물음', why: '이유' } },
    verdict: { hits: ['collect_mismatch', 'tests_failing'], check: '이슈 #5 · main...b\n시나리오 3 · 더한 테스트 2' },
  }
  const body = skipComment(e, CODES, true)
  assert.match(body, /\[#5\]  SKIP collect_mismatch — 시나리오에만 1/)
  assert.ok(body.includes(`\`collect_mismatch\` — ${CODES.get('collect_mismatch')}`))
  assert.match(body, /`tests_failing`/)
  assert.match(body, /stash `harness: #5 남은 변경`/)
  assert.match(body, /D-1\): 물음 — 이유/)
  assert.match(body, /시나리오 3 · 더한 테스트 2/)
  assert.doesNotMatch(skipComment({ issue: 6, status: 'SKIP', reason: 'no_prereq_field' }, CODES), /브랜치|stash|시나리오 대조/)
})


function issueCheckRun(t, entry = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'harness-issue-check-'))
  t.after(() => rmSync(dir, { recursive: true }))
  const c = { statePath: join(dir, 'state.json'), cfg: {}, meanings: CODES, schema: SCHEMA }
  const e = { issue: 64, base: 'main', branch: 'feat/chat/issue-64', startedAt: Date.now(), precheck: 'precheck OK', attempts: 0, ...entry }
  writeFileSync(c.statePath, JSON.stringify({ order: [64], issues: { 64: e } }))
  const state = () => JSON.parse(readFileSync(c.statePath, 'utf8')).issues[64]
  const judge = (result) => {
    const path = join(dir, 'check.json')
    writeFileSync(path, typeof result === 'string' ? result : JSON.stringify(result))
    return COMMANDS.judge(c, [64], { check: path })
  }
  return { c, state, judge }
}

test('개발 전 이슈 검수: 판정 전에는 worker를 띄울 수 없고, 통과하면 주의할 점을 프롬프트에 붙인다', (t) => {
  const { c, state, judge } = issueCheckRun(t)
  assert.equal(COMMANDS.prompt(c, [64]).ok, false)
  assert.equal(judge({ verdict: '통과', blocking: [], cautions: [] }).ok, false)
  writeFileSync(c.statePath, JSON.stringify({ order: [64], issues: { 64: { ...state(), checkRequested: true } } }))
  assert.equal(COMMANDS.prompt(c, [64]).ok, false)
  const caution = 'AC 6은 메시지 목록을 직접 단언한다 ({branch} 치환 금지)'
  assert.deepEqual(judge({ verdict: '통과', blocking: [], cautions: [caution] }), { ok: true, issue: 64, next: 'prompt' })
  assert.equal(judge({ verdict: '멈춤', blocking: [{ question: '다시 검사할까?', location: '이슈 #64:AC' }], cautions: [] }).ok, false)
  const p = COMMANDS.prompt(c, [64])
  assert.equal(p.subagent_type, 'harness:issue-worker')
  assert.ok(p.prompt.includes(caution))
  assert.equal(p.attempt, 1)
})

test('개발 전 이슈 검수: 멈추면 질문과 위치를 모두 needs_decision에 남겨 SKIP 코멘트에 싣는다', (t) => {
  const { c, state, judge } = issueCheckRun(t, { checkRequested: true })
  const blocking = [
    { question: '종료 안내를 누가 보는가?', location: '이슈 #64:AC 6' },
    { question: '누가 방송 키를 지우는가?', location: 'docs/chat.md:기술 결정' },
  ]
  const result = judge({ verdict: '멈춤', blocking, cautions: [] })
  assert.deepEqual(result, { ok: false, issue: 64, reason: 'issue_gap', next: 'finish' })
  assert.equal(COMMANDS.prompt(c, [64]).ok, false)
  assert.equal(state().attempts, 0)
  const comment = skipComment({ ...state(), ...state().verdict }, CODES)
  for (const { question, location } of blocking) {
    assert.ok(comment.includes(question))
    assert.ok(comment.includes(location))
  }
  assert.match(comment, /멈춘 단계: 개발 전 이슈 검수/)
  assert.doesNotMatch(comment, /브랜치:/)
})

test('개발 전 이슈 검수: 결과 누락, 판정과 빈칸 불일치, 막는 빈칸 형식 위반은 재검수 없이 SKIP한다', (t) => {
  const gap = { question: '종료 안내를 누가 보는가?', location: '이슈 #64:AC 6' }
  for (const input of [
    '',
    { verdict: '통과', blocking: [gap], cautions: [] },
    { verdict: '멈춤', blocking: [], cautions: [] },
    { verdict: '보류', blocking: [], cautions: [] },
    { verdict: '통과', blocking: null, cautions: [] },
    { verdict: '멈춤', blocking: [{ ...gap, question: '' }], cautions: [] },
    { verdict: '멈춤', blocking: [{ ...gap, location: '' }], cautions: [] },
    { verdict: '멈춤', blocking: [{ ...gap, location: '이슈 #64 AC 6' }], cautions: [] },
  ]) {
    const { c, judge } = issueCheckRun(t, { checkRequested: true })
    assert.deepEqual(judge(input), { ok: false, issue: 64, reason: 'schema_violation', next: 'finish' })
    assert.equal(judge({ verdict: '통과', blocking: [], cautions: [] }).ok, false)
    assert.equal(COMMANDS.prompt(c, [64]).ok, false)
  }
})

test('개발 전 이슈 검수: 추가 키가 있어도 통과하고 주의할 점 앞의 5개만 worker에게 넘긴다', (t) => {
  const { c, judge } = issueCheckRun(t, { checkRequested: true })
  const cautions = Array.from({ length: 7 }, (_, i) => `검수 주의 ${i + 1}`)
  const result = judge({ verdict: '통과', blocking: [], cautions, notes: '무시할 메모' })
  assert.deepEqual(result, { ok: true, issue: 64, next: 'prompt' })
  const p = COMMANDS.prompt(c, [64])
  assert.equal(p.subagent_type, 'harness:issue-worker')
  assert.deepEqual(p.prompt.split('\n').filter((line) => line.startsWith('- 검수 주의 ')),
    cautions.slice(0, 5).map((caution) => `- ${caution}`))
  assert.doesNotMatch(p.prompt, /무시할 메모/)
})

test('개발 전 이슈 검수: 주의할 점의 줄바꿈을 공백으로 바꾸고 비어 있거나 문자열이 아닌 항목을 버린다', (t) => {
  const { state, judge } = issueCheckRun(t, { checkRequested: true })
  const cautions = ['오류 안내를 확인한다.\r\n화면에서 직접 단언한다.', '', 64, ' \t ', '연결을 유지한다.']
  assert.deepEqual(judge({ verdict: '통과', blocking: [], cautions }), { ok: true, issue: 64, next: 'prompt' })
  assert.deepEqual(state().checkCautions, ['오류 안내를 확인한다. 화면에서 직접 단언한다.', '연결을 유지한다.'])
})

test('개발 전 이슈 검수: 주의할 점이 없거나 배열이 아니면 빈 목록으로 통과한다', (t) => {
  for (const cautions of [undefined, '주의', null]) {
    const { state, judge } = issueCheckRun(t, { checkRequested: true })
    assert.deepEqual(judge({ verdict: '통과', blocking: [], cautions }), { ok: true, issue: 64, next: 'prompt' })
    assert.deepEqual(state().checkCautions, [])
  }
})

test('개발 전 이슈 검수: 합계가 10개를 넘어도 막는 빈칸 6개의 질문과 위치를 모두 남긴다', (t) => {
  const { state, judge } = issueCheckRun(t, { checkRequested: true })
  const blocking = Array.from({ length: 6 }, (_, i) => ({
    question: `검수 질문 ${i + 1}\n확인이 필요한가?`,
    location: `docs/chat.md:\r\nAC ${i + 1}`,
  }))
  const result = judge({ verdict: '멈춤', blocking, cautions: Array(5).fill('주의') })
  assert.deepEqual(result, { ok: false, issue: 64, reason: 'issue_gap', next: 'finish' })
  const questions = blocking.map((_, i) => `검수 질문 ${i + 1} 확인이 필요한가? (docs/chat.md: AC ${i + 1})`)
  assert.deepEqual(state().agent.needs_decision.question.split(' / '), questions)
})

function handoffFixture(t) {
  const fixture = loopFixture(t, {}, { precheck: 'precheck OK', checkCautions: [], attempts: 0, prAttempts: 0 })
  const finishStage3 = (subject) => {
    fixture.write('feature.ts', 'export const done = true\n')
    fixture.git('add', '--all')
    fixture.git('commit', '-qm', subject)
    fixture.git('switch', '-q', 'main')
  }
  const judge = (report) => fixture.cli(['judge', String(AGENT.issue), '--json', '-'], JSON.stringify({ ...AGENT, ...report }))
  return { ...fixture, finishStage3, judge }
}

const STAGE3_REPORT = { status: 'OK', ac_total: null, ac_passed: null, refactor: null, security_scan: null, tests_total: null }

test('교대: 1~3단계 agent가 OK로 끝나면 feat: 커밋을 확인하고 4~6단계를 새 agent에게 맡긴다', (t) => {
  const { cli, finishStage3, judge } = handoffFixture(t)
  const first = cli(['prompt', String(AGENT.issue)])
  assert.equal(first.ok, true)
  assert.equal(first.attempt, 1)
  assert.match(first.prompt, /^시작 단계: 1단계$/m)
  finishStage3('feat: 기능을 만든다')
  assert.deepEqual(judge(STAGE3_REPORT), { ok: true, issue: AGENT.issue, action: 'handoff', next: 'prompt' })
  const second = cli(['prompt', String(AGENT.issue)])
  assert.equal(second.ok, true)
  assert.equal(second.subagent_type, 'harness:issue-worker')
  assert.equal(second.attempt, 1, '교대는 재시도가 아니다')
  assert.match(second.prompt, /^시작 단계: 4단계$/m)
  assert.doesNotMatch(second.prompt, /\[재시도\]/)
  assert.ok(second.prompt.includes('"security_scan":null'), '앞 agent의 JSON을 붙인다')
})

test('교대: 브랜치에 feat: 커밋이 없으면 4~6단계로 넘기지 않고 SKIP한다', (t) => {
  const { cli, finishStage3, judge } = handoffFixture(t)
  cli(['prompt', String(AGENT.issue)])
  finishStage3('test: 실패 테스트를 추가한다')
  const result = judge(STAGE3_REPORT)
  assert.equal(result.ok, false)
  assert.equal(seen([result.reason])[0], 'handoff_without_green')
  assert.equal(result.next, 'finish')
})

test('교대: 1~3단계 agent의 SKIP은 교대하지 않고 그 사유로 끝난다', (t) => {
  const { cli, finishStage3, judge } = handoffFixture(t)
  cli(['prompt', String(AGENT.issue)])
  finishStage3('test: 실패 테스트를 추가한다')
  const result = judge({ ...STAGE3_REPORT, status: 'SKIP', reason: 'green_failed', stopped_at: '3' })
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'green_failed')
})

test('교대: 1~3단계 agent가 재시도를 썼어도 교대로 처음 띄우는 4~6단계 agent는 재시도가 아니다', (t) => {
  const handoff = { stage: 4, handoffAttempts: 2, agent: { ...AGENT, ...STAGE3_REPORT } }
  const { c } = issueCheckRun(t, { checkCautions: [], ...handoff, attempts: 2 })
  const p = COMMANDS.prompt(c, [64])
  assert.equal(p.ok, true)
  assert.equal(p.attempt, 1, '앞 agent가 한 번 죽었어도 4~6단계 agent는 처음 띄우는 것이다')
  assert.match(p.prompt, /^시작 단계: 4단계$/m)
  const { c: dead } = issueCheckRun(t, { checkCautions: [], ...handoff, attempts: 4 })
  assert.deepEqual(COMMANDS.prompt(dead, [64]), { ok: false, issue: 64, reason: 'agent_died_2x', next: 'finish' })
})

// 임시 저장소에서 CLI로 돈다. 재시도 경로는 작업 디렉터리를 stash하므로 이 저장소에서 COMMANDS.prompt로 돌리지 않는다
test('교대: 1~3단계 agent가 재시도를 썼으면 4~6단계 agent가 죽어도 다시 띄우지 않고 SKIP한다', (t) => {
  const entry = { precheck: 'precheck OK', checkCautions: [], prAttempts: 0, stage: 4, handoffAttempts: 2, attempts: 3, agent: { ...AGENT, ...STAGE3_REPORT } }
  const { cli } = loopFixture(t, {}, entry)
  assert.deepEqual(cli(['prompt', String(AGENT.issue)]), { ok: false, issue: AGENT.issue, reason: 'agent_died_2x', next: 'finish' })
})

test('promptBlocks: prompts.md의 다섯 블록을 끝까지 읽는다(블록 안의 ## 줄에서 끊지 않는다)', () => {
  const p = promptBlocks(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'skills', 'tdd-auto-loop', 'prompts.md'), 'utf8'))
  assert.match(p.check, /기준 커밋: \{baseCommit\}/)
  assert.match(p.make, /^너는 이슈 \{N\}/)
  assert.match(p.make, /\{JSON 스키마\}$/)
  assert.match(p.make, /\{precheck 결과 한 줄[^}]*\}/)
  assert.match(p.make, /^시작 단계: \{시작 단계\}단계$/m)
  assert.match(p.pr, /## Red 기록 에/)
  assert.match(p.pr, /"e2e": "<passed\|failed\|skipped_not_configured>"\}$/)
  assert.match(p.auto, /^\[자율 모드\]/)
  assert.match(p.retry, /^\[재시도\]/)
})

test('fillPrompt: 같은 자리표시자를 전부 바꾸고 모르는 것은 남긴다', () => {
  assert.equal(fillPrompt('{N}·{N} {base} {specDoc}', { '{N}': 4, '{base}': 'main' }), '4·4 main {specDoc}')
})

test('스크립트가 내는 사유 코드는 전부 report.md 사유 표에 있다', () => {
  for (const c of emitted) assert.ok(CODES.has(c), `판정 테스트가 낸 코드가 report.md에 없다: ${c}`)
  // CLI 쪽에서만 내는 코드(over_time_budget·agent_died_2x 등)까지 보려고 소스의 snake_case 문자열을 전부 본다.
  // 사유 코드가 아닌 것은 반환 JSON의 키·열거값과 start가 멈출 때의 stop 값이다
  const notCodes = new Set([...Object.keys(AGENT), 'skipped_no_yellow', 'skipped_out_of_scope', 'git_failed', 'ff_only_failed'])
  const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'auto-loop.mjs'), 'utf8')
  const literals = new Set([...src.matchAll(/'([a-z0-9]+(?:_[a-z0-9]+)+)'/g)].map((m) => m[1]))
  for (const c of literals) if (!notCodes.has(c)) assert.ok(CODES.has(c), `auto-loop.mjs의 '${c}'가 report.md 사유 표에 없다`)
  assert.ok(literals.has('over_time_budget') && literals.has('agent_died_2x'), '소스 검사가 실제로 코드를 읽는다')
})

// Codex 메인이 기본 지시("60초보다 긴 대기를 피하라")를 따라 wait_agent를 60000으로 줄였다
// (이슈 133: 60초 대기 40번이 메인 토큰의 80%). agent를 띄우거나 다시 부르게 하는 출력마다 기다릴 시간을 같이 준다.
test('agent를 띄우는 출력은 wait_timeout_ms 600000을 함께 준다', (t) => {
  assert.equal(autoLoop.WAIT_TIMEOUT_MS, 600000)
  const { c, judge } = issueCheckRun(t, { checkRequested: true })
  judge({ verdict: '통과', blocking: [], cautions: [] })
  assert.equal(COMMANDS.prompt(c, [64]).wait_timeout_ms, 600000, 'prompt')
  const { c: pr } = issueCheckRun(t, { checkCautions: [], readyForPr: true, prAttempts: 0, agent: { ...AGENT, branch: 'feat/chat/issue-64' } })
  assert.equal(COMMANDS['pr-prompt'](pr, [64]).wait_timeout_ms, 600000, 'pr-prompt')
  // precheck는 gh·docker가 있어야 돌아서 소스로 본다: subagent_type을 내는 줄마다 대기 시간이 같이 있다
  const spawns = readFileSync(CLI, 'utf8').split(/\r?\n/).filter((line) => /subagent_type:/.test(line))
  assert.equal(spawns.length, 3, 'precheck·prompt·pr-prompt')
  for (const line of spawns) assert.match(line, /wait_timeout_ms: WAIT_TIMEOUT_MS/)
})

test('JSON만 다시 받게 하는 resend도 wait_timeout_ms를 준다', (t) => {
  const { cli, judge } = handoffFixture(t)
  cli(['prompt', String(AGENT.issue)])
  const result = judge({ notes: '스키마 밖 키' })
  assert.equal(result.action, 'resend')
  assert.equal(result.wait_timeout_ms, 600000)
})

// 이슈 133: 작업 agent 여섯이 .claude/harness.json을 각자 읽었고, gh issue view를 메인·1~3·4~6·PR이 따로 불렀다.
// 스크립트가 이미 가진 값(설정·precheck에서 받은 본문)을 프롬프트에 넣는다.
const PROMPT_CFG = {
  scenariosDir: 'docs/s', specDoc: 'docs/spec.md', prdDir: 'docs/prd', adrDir: 'docs/adr', conventions: 'docs/conv.md',
  baseBranch: 'main', branch: 'feat/{domain}/issue-{N}', test: 'run-all', testFile: 'run-one {file}', testFiles: 'run-some {files}',
  typecheck: 'tc', verify: 'verify-all', coverage: '', designTokens: '', migrate: '', audit: 'audit-deps', securityExceptions: '',
  yellowLedger: 'docs/y.md', srcGlobs: ['src'], generatedGlobs: ['**/build/**'], e2e: 'e2e-run', e2eConfig: 'e2e.config', e2eReport: 'e2e-report',
  blockedCommands: [{ pattern: 'BLOCKED_PATTERN', reason: '훅이 막는다' }],
}
const ISSUE_BODY = '**선행**: 없음\n\n## 건드리는 것\n- API: 없음\n\n## Acceptance Criteria\n- [ ] Given 본문 표식, When 읽으면, Then 보인다'

function promptRun(t, entry) {
  const run = issueCheckRun(t, { checkCautions: [], issueBody: ISSUE_BODY, ...entry })
  run.c.cfg = PROMPT_CFG
  return run
}

function assertConfig(prompt, stage) {
  const show = (v) => (typeof v === 'string' ? v || '""' : JSON.stringify(v))
  for (const key of autoLoop.CONFIG_KEYS[stage]) assert.ok(prompt.includes(`\n  ${key}: ${show(PROMPT_CFG[key])}`), `${stage} ${key}`)
  for (const key of Object.keys(PROMPT_CFG).filter((k) => !autoLoop.CONFIG_KEYS[stage].includes(k))) {
    assert.ok(!prompt.includes(`\n  ${key}: `), `${stage}에 필요 없는 ${key}`)
  }
  assert.doesNotMatch(prompt, /BLOCKED_PATTERN/)
  assert.doesNotMatch(prompt, /harness\.json 을 읽어라/)
  assert.ok(prompt.endsWith(`--- 이슈 본문 ---\n${ISSUE_BODY}`), `${stage} 끝에 이슈 본문`)
}

test('만드는 agent 프롬프트에 단계 범위의 설정 값과 이슈 본문을 넣는다', (t) => {
  assert.deepEqual(autoLoop.CONFIG_KEYS['1~3'].filter((k) => ['verify', 'audit'].includes(k)), [], '1~3단계는 전체 검증·감사를 돌리지 않는다')
  assert.ok(autoLoop.CONFIG_KEYS['4~6'].includes('verify') && autoLoop.CONFIG_KEYS.pr.includes('e2e'))
  const first = promptRun(t, {})
  assertConfig(COMMANDS.prompt(first.c, [64]).prompt, '1~3')
  const second = promptRun(t, { stage: 4, handoffAttempts: 1, attempts: 1, agent: { ...AGENT, ...STAGE3_REPORT } })
  const p = COMMANDS.prompt(second.c, [64]).prompt
  assertConfig(p, '4~6')
  assert.match(p, /report\.md의 「## 반환 JSON」 절/, '4~6단계는 report.md 전체가 아니라 반환 JSON 절만 읽는다')
})

test('PR agent 프롬프트에 PR 범위의 설정 값과 이슈 본문을 넣는다', (t) => {
  const { c } = promptRun(t, { readyForPr: true, prAttempts: 0, agent: { ...AGENT, branch: 'feat/chat/issue-64' } })
  assertConfig(COMMANDS['pr-prompt'](c, [64]).prompt, 'pr')
})

test('이슈 본문을 받지 못한 상태(이전 실행)면 본문 절을 붙이지 않는다', (t) => {
  const { c } = promptRun(t, { issueBody: undefined })
  assert.doesNotMatch(COMMANDS.prompt(c, [64]).prompt, /--- 이슈 본문 ---/)
})

// 승인 루프는 메인(LLM)이 같은 값을 채운다. 키 목록이 두 곳에서 갈라지지 않게 한다
test('승인 루프 prompts.md의 설정 값 키 목록이 자율 루프와 같다', () => {
  const md = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'skills', 'tdd-loop', 'prompts.md'), 'utf8')
  for (const [stage, label] of [['1~3', '시작 단계 1~3'], ['4~6', '시작 단계 4~6'], ['pr', '7단계 PR agent']]) {
    const line = md.split(/\r?\n/).find((l) => l.startsWith(`- ${label}: `))
    assert.ok(line, `${label} 줄 없음`)
    assert.deepEqual([...line.matchAll(/`([A-Za-z0-9]+)`/g)].map((m) => m[1]), autoLoop.CONFIG_KEYS[stage], label)
  }
  assert.match(md, /^\{설정 값\}$/m)
  assert.match(md, /^--- 이슈 본문 ---\r?\n\{이슈 본문\}$/m)
  assert.doesNotMatch(md, /harness\.json 을 읽어라/)
})
