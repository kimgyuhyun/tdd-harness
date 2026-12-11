import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { AC_LIMIT, collectReport, formatReport } from './harness-health.mjs'
import { skipComment } from './auto-loop.mjs'

const CLI = fileURLToPath(new URL('./harness-health.mjs', import.meta.url))
const REVIEW = '## 코드 리뷰\n**요약** — 🔴 1 / 🟡 0 / ⚪ 0\n'

function fixture(t, config = { scenariosDir: 'scenarios', yellowLedger: 'ledger.md' }) {
  const cwd = mkdtempSync(join(tmpdir(), 'harness-health-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
  function write(path, data) {
    const file = join(cwd, path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, data)
  }
  const scenario = (issue, body) => write(`scenarios/issue-${issue}.md`, body)
  function commit(subject) {
    git('add', '.')
    git('-c', 'user.name=fixture', '-c', 'user.email=fixture@localhost', 'commit', '-qm', subject)
  }
  function merge(issue, subject, target = 'main') {
    git('switch', '-q', target)
    git('-c', 'user.name=fixture', '-c', 'user.email=fixture@localhost',
      'merge', '-q', '--no-ff', '-m', subject, `feat/domain/issue-${issue}`)
  }
  function report(options) {
    return collectReport({
      cwd,
      run: (command, args, opts) => command === 'gh' ? { status: 1 } : spawnSync(command, args, opts),
      ...options,
    })
  }
  git('init', '-q', '-b', 'main')
  git('config', 'core.autocrlf', 'false')
  write('scenarios/.gitkeep', '')
  if (config) write('.claude/harness.json', JSON.stringify(config))
  commit('chore: set up fixture')
  return { cwd, git, write, scenario, commit, merge, report }
}

test('재검증을 검증 차수별로 세고 main의 문서와 설정을 읽는다', (t) => {
  const f = fixture(t)
  f.scenario(122, [
    '## AC 검증', '검증 원문', '## 이슈 #122 AC 검증 결과 (브랜치 feat/domain/issue-122)',
    '### AC 1', '⚠️ 부분 충족', '### AC 2', '❌ 미충족',
    '## AC 검증 (재검증 2026-12-08)', '### AC 1', '✅ 충족', '### AC 2', '⚠️ 부분 충족',
    '요약 — ⚠️ 1 / ❌ 0',
    '## AC 검증 (재검증 2026-12-09)', '### AC 2', '✅ 충족',
    '~~~md', '## AC 검증 (재검증 2026-12-10)', '❌ 미충족', '~~~',
  ].join('\n'))
  f.scenario(123, '## AC 검증\n✅ 충족\n')
  f.commit('docs: record two issues')
  f.git('switch', '-qc', 'other')
  f.scenario(122, '## 리뷰')
  f.write('.claude/harness.json', '{}')
  f.commit('docs: change the checked out branch')
  const { ac } = f.report()
  assert.equal(ac.zero, 1)
  assert.equal(ac.missing, 0)
  assert.deepEqual(ac.issues.rows[0], {
    issue: 122, rechecks: 2, initial: { warning: 1, fail: 1 },
    rounds: [
      { heading: 'AC 검증 (재검증 2026-12-08)', warning: 1, fail: 0 },
      { heading: 'AC 검증 (재검증 2026-12-09)', warning: 0, fail: 0 },
    ],
  })
})

test('처리 기록 없음에 문서 밖 커밋의 전후 근거를 붙이고 머지 전 리뷰는 빼 둔다', (t) => {
  const f = fixture(t)
  for (const issue of [120, 121]) {
    f.git('switch', '-qc', `feat/domain/issue-${issue}`)
    f.write(`src/file-${issue}.js`, 'before\n')
    f.commit('feat: add code before the review')
    f.scenario(issue, REVIEW)
    f.commit('docs: record review')
    f.scenario(issue, REVIEW + '\n문서 수정\n')
    if (issue === 120) f.write('src/file-120.js', 'after\n')
    f.commit('fix: follow up review')
    f.merge(issue, issue === 120 ? 'Merge pull request #180 from owner/feat/domain/issue-120'
      : "Merge branch 'feat/domain/issue-121'")
  }
  f.scenario(122, REVIEW)
  f.commit('docs: record a review without an issue merge')
  const { review } = f.report()
  assert.equal(review.beforeMerge, 1)
  assert.deepEqual(review.withFix.rows, [])
  assert.deepEqual(review.withoutFix.rows, [])
  assert.equal(review.unknown.count, 2)
  assert.deepEqual(review.unknown.rows.map(({ issue, findings, history }) => [
    issue, findings.map(({ number }) => number), Boolean(history.before), Boolean(history.after),
  ]), [[120, [1], true, true], [121, [1], true, false]])
})

test('리뷰 절을 커밋하기 전에 수정했어도 처리 기록이 있으면 4번에 넣는다', (t) => {
  const f = fixture(t)
  f.git('switch', '-qc', 'feat/domain/issue-120')
  f.write('src/file.js', 'fix\n')
  f.commit('fix: fix the reported defect')
  f.scenario(120, REVIEW + '### 결함 처리\n- 1번 고침. 날짜를 검사한다.\n')
  f.commit('docs: record review and fix')
  f.merge(120, "Merge branch 'feat/domain/issue-120'")
  const report = f.report()
  assert.deepEqual(report.review.withFix.rows, [{ issue: 120, findings: [{ number: 1, source: 'scenario' }] }])
  assert.equal(report.review.unknown.count, 0)
  assert.match(formatReport(report), /4\. 리뷰 🔴를 고침[^\n]*\n  #120.*1번/)
})

test('같은 이슈의 번호별로 명시적 고침, 자유 문장, 고치지 않음과 기록 없음을 구분한다', (t) => {
  const f = fixture(t)
  f.git('switch', '-qc', 'feat/domain/issue-107')
  f.scenario(107, REVIEW.replace('🔴 1 /', '🔴 7 /') + [
    '### 🔴 7 — 수정이 필요하다',
    '### 결함 처리',
    '- 🔴 1 — 고침: 테스트를 확인했다.',
    '2. 고침 — 입력 검사를 보강했다.',
    '- 🔴 3 — 실제 Redis에서 재현하고 수정했다.',
    '- 🔴 4 — 고치지 않음: 오탐으로 판단했다.',
    '- 🔴 5 — 수정 전에는 1회 노출됐다. 수정 후에는 기대 결과를 확인할 예정이다.',
    '- 🔴 6 — 재현 못함: 수정하지 않았다.',
    '### 실행한 명령 목록',
    '5. 수정 필요 여부를 확인했다.',
    '',
  ].join('\n'))
  f.commit('docs: record numbered outcomes')
  f.merge(107, "Merge branch 'feat/domain/issue-107'")
  const report = f.report()
  const numbers = (section) => section.rows.flatMap(({ findings }) => findings.map(({ number }) => number))
  assert.deepEqual(numbers(report.review.withFix), [1, 2, 3])
  assert.deepEqual(numbers(report.review.withoutFix), [4, 6])
  assert.deepEqual(numbers(report.review.unknown), [5, 7])
  assert.match(formatReport(report), /처리 기록 없음 2개.*추정/)
})

test('다른 머지를 통해 main에 들어온 이슈의 인접 처리 절과 수정 전후 표도 읽는다', (t) => {
  const f = fixture(t)
  f.git('branch', 'integrated-main')
  f.git('switch', '-qc', 'feat/domain/issue-111')
  f.scenario(111, REVIEW.replace('🔴 1 /', '🔴 4 /') + [
    '## 결함 처리',
    '| 결함 | 수정 전 | 수정 후 |',
    '| --- | --- | --- |',
    '| 🔴 1. 회차 혼합 | 7명 | 3명으로 같은 판을 반환한다. |',
    '| 🔴 3. 결과 누락 | 실패 |  |',
    '- 🔴 2 — 신규 테스트에서 수정 전 한 번 노출됐고, 수정 후에는 노출되지 않았다.',
    '- 🔴 4 — 검증에서 재현 후 수정.',
    '',
  ].join('\n'))
  f.commit('docs: record tabular and narrative outcomes')
  f.merge(111, 'Merge pull request #99 from owner/feat/domain/issue-111', 'integrated-main')
  f.git('switch', '-q', 'main')
  f.git('-c', 'user.name=fixture', '-c', 'user.email=fixture@localhost', 'merge',
    '-q', '--no-ff', '-m', "Merge remote-tracking branch 'origin/main'", 'integrated-main')
  const { review } = f.report()
  assert.deepEqual(review.withFix.rows[0].findings.map(({ number }) => number), [1, 2, 4])
  assert.deepEqual(review.unknown.rows[0].findings, [{ number: 3 }])
  assert.deepEqual(review.withoutFix.rows, [])
})

test('머지된 PR 본문은 시나리오에 처리 기록이 없는 번호만 보완한다', (t) => {
  const f = fixture(t)
  f.git('switch', '-qc', 'feat/domain/issue-113')
  f.scenario(113, REVIEW.replace('🔴 1 /', '🔴 3 /') + '### 결함 처리\n- 🔴 1 — 고치지 않음: 오탐.\n')
  f.commit('docs: record one outcome')
  f.merge(113, 'Merge pull request #180 from owner/feat/domain/issue-113')
  const report = f.report({
    run(command, args, options) {
      if (command !== 'gh') return spawnSync(command, args, options)
      if (args.includes('--paginate')) return commentsRun([[]])(command, args, options)
      assert.deepEqual(args, ['api', 'repos/{owner}/{repo}/pulls/180', '--jq', '.body // ""'])
      return { status: 0, stdout: [
        '## 요약', '- 🔴 3 고침. 이 줄은 리뷰 처리 기록이 아니다.',
        '## 리뷰어가 봐줬으면 하는 것', '### 리뷰 결함 처리',
        '1. 고침 — 시나리오와 달라도 시나리오 기록을 우선한다.',
        '2. 고침 — 검사를 보강했다.',
      ].join('\n') }
    },
  })
  assert.deepEqual(report.review.withoutFix.rows[0].findings, [{ number: 1, source: 'scenario' }])
  assert.deepEqual(report.review.withFix.rows[0].findings, [{ number: 2, source: 'pr', pr: 180 }])
  assert.deepEqual(report.review.unknown.rows[0].findings, [{ number: 3 }])
  assert.match(formatReport(report), /#113.*2번.*PR #180/)
})

test('🟡 처리 절이 없는 문서와 빈 절을 구분하고 장부를 오래된 순으로 읽는다', (t) => {
  const f = fixture(t)
  f.scenario(1, '## 코드 리뷰\n🔴 0 / 🟡 0 / ⚪ 0\n')
  f.scenario(2, '## 🟡 처리\n')
  f.scenario(3, [
    '## 🟡 처리', '- 코드 리뷰 🟡 1: 고침', '- 코드 리뷰 🟡 2: 버림 — 이유',
    '- 보안 점검 🟡 1: 장부', '',
  ].join('\n'))
  f.write('ledger.md', '| #3 | 보안 점검 🟡 1 | 검토 | a.js | 2026-12-09 |\n| #4 | 코드 리뷰 🟡 1 | 검토 | b.js | 2026-12-01 |\n')
  f.commit('docs: record decisions and ledger')
  const { yellow } = f.report()
  assert.equal(yellow.missing, 1)
  assert.equal(yellow.recorded, 2)
  assert.deepEqual(yellow.decisions, { 고침: 1, 버림: 1, 장부: 1 })
  assert.deepEqual(yellow.ledger.rows.map(({ issue }) => issue), ['#4', '#3'])
})

test('리팩터 표준 제목과 네 가지 변형을 문서별로 세고 기본 출력은 다섯 줄로 제한한다', (t) => {
  const f = fixture(t)
  const headings = ['리팩터', '리팩토링', '리팩터링', 'Refactor', '리팩토링 점검', 'Refactor 기록']
  headings.forEach((heading, i) => f.scenario(i + 1, `## ${heading}\n점검\n\n## ${heading}\n`))
  f.commit('docs: record refactor headings')
  const standard = f.report().sections.리팩터
  assert.equal(standard.documents, 6)
  assert.equal(standard.variants.total, 6)
  assert.equal(standard.variants.rows.length, 5)
  const all = f.report({ all: true }).sections.리팩터
  assert.deepEqual(new Set(all.variants.rows.map(({ heading }) => heading)), new Set(headings))
  for (const row of all.variants.rows) assert.equal(row.documents, 1)
})

test('현재 SKIP 형식은 앞에 메모가 있어도 세고 미등록 코드는 따로 알린다', (t) => {
  const f = fixture(t)
  const report = f.report({
    run: commentsRun([
      [issueComment(4, skipComment({ issue: 4, reason: 'no_ac' })),
        issueComment(8, '사람이 쓴 메모\n' + skipComment({ issue: 8, reason: 'no_ac' }))],
      [issueComment(8, skipComment({ issue: 8, reason: 'new_code' }))],
    ]),
  })
  assert.equal(report.skip.total, 2)
  assert.equal(report.skip.issueCount, 2)
  assert.deepEqual(report.skip.codes.rows, [{ code: 'no_ac', count: 2, issues: [4, 8], issueCount: 2, resolvedIssues: [] }])
  assert.deepEqual(report.skip.unreadable, { count: 1, total: 1, rows: [{ issue: 8, count: 1, codes: ['new_code'] }] })
  assert.match(formatReport(report), /코드 못 읽음 1개[\s\S]*#8.*표에 없는 코드.*new_code/)
})

function issueComment(issue, body) {
  return { issue_url: 'https://api.github.com/repos/owner/repo/issues/' + issue, body }
}

function commentsRun(pages) {
  return (command, args, options) => {
    if (command !== 'gh') return spawnSync(command, args, options)
    assert.deepEqual(args, ['api', '--paginate', '--slurp', 'repos/{owner}/{repo}/issues/comments?per_page=100'])
    return { status: 0, stdout: JSON.stringify(pages) }
  }
}

test('실제 SKIP 코멘트 네 형식으로 네 이슈의 실행 다섯 번을 센다', (t) => {
  const f = fixture(t)
  const report = f.report({
    run: commentsRun([[
      issueComment(38, '## 자율 루프 결과: SKIP `red_has_passing_test`'),
      issueComment(38, '## SKIP 해소: `red_has_passing_test`'),
      issueComment(64, '- 결과: **SKIP**\n- 사유: `tests_failing`\nSKIP `tests_failing`'),
      issueComment(64, '- 결과: **SKIP**\n- 사유: `ac_gap`'),
      issueComment(65, '## TDD auto-loop 결과: SKIP\n- 사유: `red_has_passing_test` — 초기 Red'),
      issueComment(65, '## #65 SKIP 판정 정정\n`red_has_passing_test`에 따라 SKIP 판정을 유지합니다.'),
      issueComment(120, '`SKIP (tests_failing)`로 #120 실행을 종료했습니다.'),
    ]]),
  })
  assert.equal(report.skip.total, 5)
  assert.equal(report.skip.issueCount, 4)
  assert.deepEqual(report.skip.codes.rows, [
    { code: 'red_has_passing_test', count: 2, issues: [38, 65], issueCount: 2, resolvedIssues: [38] },
    { code: 'tests_failing', count: 2, issues: [64, 120], issueCount: 2, resolvedIssues: [] },
    { code: 'ac_gap', count: 1, issues: [64], issueCount: 1, resolvedIssues: [] },
  ])
  assert.equal(report.skip.unreadable.count, 0)
  assert.match(formatReport(report), /#38 \(해소됨\) #65/)
})

test('SKIP인데 읽을 수 있는 코드가 없으면 댓글 수와 이슈를 표시한다', (t) => {
  const f = fixture(t)
  const report = f.report({
    run: commentsRun([[
      issueComment(63, '## 결과: SKIP\n사유를 적지 않았다.'),
      issueComment(63, 'SKIP 두 번째 실행.'),
      issueComment(31, '이번에는 SKIPPING으로 표기했다.'),
      { ...issueComment(32, 'SKIP tests_failing'), html_url: 'https://github.com/owner/repo/pull/32#issuecomment-1' },
    ]]),
  })
  assert.equal(report.skip.total, 0)
  assert.deepEqual(report.skip.unreadable, { count: 2, total: 1, rows: [{ issue: 63, count: 2, codes: [] }] })
  assert.match(formatReport(report), /코드 못 읽음 2개[\s\S]*#63.*2회/)
})

test('gh 실패는 SKIP만 건너뛰고 장부 설정이 없는 CLI도 0으로 끝난다', (t) => {
  const f = fixture(t, { scenariosDir: 'scenarios' })
  f.scenario(1, '## AC 검증\n✅ 충족\n')
  f.commit('docs: record verification')
  const report = f.report()
  assert.equal(report.skip.message, 'gh 없음 — 건너뜀')
  assert.equal(report.ac.zero, 1)
  assert.equal(report.yellow.ledger.message, '장부 설정 없음')
  // GH가 설치되어 있어도 원격 저장소가 없는 픽스처는 코멘트를 읽을 수 없다.
  const child = spawnSync(process.execPath, [CLI, '--json', '--all'], {
    cwd: f.cwd, encoding: 'utf8', env: { ...process.env, GH_REPO: '' },
  })
  assert.equal(child.status, 0, child.stderr)
  const json = JSON.parse(child.stdout)
  assert.equal(json.skip.message, 'gh 없음 — 건너뜀')
  assert.equal(json.ac.zero, 1)
})

test('main에 harness.json이 없으면 종료 코드 2를 낸다', (t) => {
  const f = fixture(t, null)
  const child = spawnSync(process.execPath, [CLI], { cwd: f.cwd, encoding: 'utf8' })
  assert.equal(child.status, 2, child.stderr)
  assert.match(child.stderr, /harness\.json/)
})

test('기존 구현 비율, AC 표 행 수, 크기를 보고한다', (t) => {
  const f = fixture(t)
  const rows = (count) => Array.from({ length: count }, (_, i) => `| ${i + 1} | 테스트 |`).join('\n')
  const document = [
    '## 테스트 시나리오', '- [x] 첫째', '- [x] 둘째', '- [ ] 셋째',
    '## 기존 구현으로 이미 동작하는 시나리오', '| 시나리오 | 위치 |', '| --- | --- |', '| 첫째 | 코드 |',
    '## AC 대조', '| AC | 확인 |', '| --- | --- |', rows(11), '',
  ].join('\n')
  f.scenario(1, document)
  f.scenario(2, '## AC 대조표\n| AC | 확인 |\n| --- | --- |\n' + rows(10))
  f.commit('docs: record scenario and acceptance criteria')
  const report = f.report()
  assert.deepEqual(report.existing.issues.rows[0], { issue: 1, existing: 1, total: 3, percent: 33.3 })
  assert.equal(report.existing.missing, 1)
  assert.deepEqual(report.size.issues.rows, [
    { issue: 1, ac: 11, kb: Number((Buffer.byteLength(document) / 1024).toFixed(1)) },
  ])
})

test('AC 크기 상수가 feature-planner의 이슈 크기 기준과 일치한다', () => {
  const planner = readFileSync(new URL('../skills/feature-planner/SKILL.md', import.meta.url), 'utf8')
  const section = /^### 이슈 크기\r?\n([\s\S]*?)(?=^### |(?![\s\S]))/m.exec(planner)?.[1]
  const threshold = /AC가 \*\*(\d+)개를 넘으면\*\*/.exec(section ?? '')?.[1]
  assert.ok(threshold, '이슈 크기 절의 AC 기준 숫자를 읽어야 한다')
  assert.equal(AC_LIMIT, Number(threshold))
})
