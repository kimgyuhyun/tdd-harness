#!/usr/bin/env node
// 자율 루프(/harness:tdd-auto-loop)의 정해진 흐름. 메인 LLM은 이 하위 명령을 순서대로 부르고,
// 돌려받은 JSON대로 agent만 띄운다. 판단이 필요 없는 일(다음 이슈·base·precheck·판정·진행 표시·리포트)은
// 전부 여기서 한다. 산문으로 두면 메인이 매번 긴 문서를 읽어야 하고, 같은 입력에 같은 답이 나온다는 보장도 없다.
//
// 사용법 (하네스를 쓰는 프로젝트 루트에서. 출력은 언제나 JSON 한 줄)
//   node auto-loop.mjs start [N]             워킹트리 확인 → {baseBranch} 최신화 → 이번 실행 상태를 새로 만든다
//   node auto-loop.mjs next                  다음 이슈와 base. 만들지 않을 이슈면 사유
//   node auto-loop.mjs precheck N            AC·워킹트리·브랜치·도커·gh 확인 → 검수 agent 프롬프트
//   node auto-loop.mjs judge N --check <파일> 검수 agent JSON 판정
//   node auto-loop.mjs prompt N              만드는 agent 프롬프트(1~3단계, 교대 뒤에는 4~6단계). 죽은 뒤 다시 부르면 재시도(두 agent 합쳐 이슈에 한 번까지)
//   node auto-loop.mjs security-scope N [--base B]  이슈의 base..HEAD에서 보안 스캔 대상과 근거를 계산.
//                                            승인 루프에는 진행 상태가 없어 --base로 받는다
//   node auto-loop.mjs judge N --json <파일> 만드는 agent JSON 판정 (1~3단계 agent의 OK는 교대, 4~6단계 agent는 시나리오 대조·범위 대조 포함)
//   node auto-loop.mjs pr-prompt N           PR agent 프롬프트. 다시 부르면 재시도(한 번까지)
//   node auto-loop.mjs judge N --pr <파일>   PR agent JSON으로 판정을 마친다
//   node auto-loop.mjs finish N [--reason 코드] [--note 문장]  남은 변경 stash, 진행 한 줄, 상태 기록, SKIP이면 코멘트 본문 파일
//   (--check·--json·--pr에 -를 주면 표준 입력에서 읽는다)
//   node auto-loop.mjs report                루프 리포트
//
// 사유 코드의 뜻과 만드는 agent의 반환 JSON 스키마는 skills/tdd-auto-loop/report.md 한 곳에만 있다. 이 스크립트는 그 파일을
// 읽어 쓰고, 여기서 내는 사유 코드가 그 표에 없으면 멈춘다(두 곳이 어긋나지 않게).
// 에이전트 프롬프트 원문은 skills/tdd-auto-loop/prompts.md에서 읽어 채운다.
//
// 상태 파일은 `git rev-parse --git-dir` 아래에 둔다. 워크트리에서는 .git이 파일이라 .git/… 에 쓸 수 없다
// (README "프로젝트 훅 — timeout과 경로").
//
// 종료 코드: 0 = JSON을 냈다(SKIP 판정도 0이다), 2 = 사용법·설정·예상 못 한 오류

import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { checkYellowDecisions, parseLedgerRows, readYellowLedger } from './yellow-decisions.mjs'

export { parseReviewYellow } from './yellow-decisions.mjs'

const HARNESS = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SKILL_DIR = join(HARNESS, 'skills', 'tdd-auto-loop')
const CHECK_SCENARIOS = join(HARNESS, 'scripts', 'check-scenarios.mjs')

const SECURITY_PATHS = {
  dependency: /(?:^|\/)(?:(?:build|settings)\.gradle(?:\.kts)?|package\.json|npm-shrinkwrap\.json|[^/]+(?:(?:-lock|\.lock)\.(?:json|ya?ml)|\.lock(?:b|file)?))$/i,
  config: /(?:^|\/)(?:application[^/]*\.(?:ya?ml|properties)|(?:docker-)?compose[^/]*\.ya?ml|Dockerfile(?:\.[^/]+)?|\.env\.example|nginx[^/]*\.conf(?:\.template)?|nginx\/(?:[^/]+\/)*[^/]+\.conf(?:\.template)?)$/i,
  auth: /auth|security|session|token|password|login|permission/i,
}
const SECURITY_LOG_CALL = /\b(?:(?:log|logger)(?:\s*\.\s*[\w$]+)?|console\s*\.\s*[\w$]+)\s*\(/i

// 이슈 하나에 90분을 넘기면 결과와 무관하게 멈춘다. 이 한도가 없어서 이슈 #3 하나에 agent를 네 번 다시 띄웠고,
// 사용자가 자는 동안 밤새 돌았다. agent 안쪽 한도(green_failed)는 메인이 몇 번 다시 띄우는지를 막지 못한다.
export const TIME_BUDGET_MS = 90 * 60 * 1000

// agent를 띄우거나 다시 부르게 하는 출력에 같이 내는 대기 시간. Codex 메인은 wait_agent의 timeout_ms로 쓴다
// (Claude Code의 Agent 도구는 끝날 때까지 기다리므로 쓰지 않는다). 이슈 133에서 메인이 "60초보다 긴 대기를 피하라"는
// Codex 기본 지시를 따라 60000으로 40번 기다렸다. 출력에 값이 있으면 메인이 따로 정하지 않는다
export const WAIT_TIMEOUT_MS = 600000

// 프롬프트에 옮겨 줄 설정 키. 단계 스킬이 {키}로 쓰는 것만 둔다 — 작업 agent가 .claude/harness.json을 다시 읽지 않게 한다
// (이슈 133: agent 여섯이 각자 읽었다). blockedCommands는 훅이 쓰므로 넣지 않는다.
// 승인 루프의 skills/tdd-loop/prompts.md에 같은 목록이 있다(auto-loop.test.mjs가 둘을 대조한다)
export const CONFIG_KEYS = {
  '1~3': ['scenariosDir', 'specDoc', 'prdDir', 'conventions', 'baseBranch', 'testFile', 'testFiles', 'coverage', 'designTokens', 'migrate'],
  '4~6': ['scenariosDir', 'specDoc', 'prdDir', 'conventions', 'baseBranch', 'test', 'testFile', 'testFiles', 'typecheck', 'verify', 'audit',
    'securityExceptions', 'yellowLedger', 'srcGlobs', 'generatedGlobs', 'designTokens'],
  pr: ['scenariosDir', 'baseBranch', 'typecheck', 'verify', 'e2e', 'e2eConfig', 'e2eReport'],
}

// 빈 값도 적는다. 스킬마다 "비어 있으면 건너뛴다" 규칙이 있어서 없는 것과 빈 것을 구분해야 한다
export function configBlock(cfg, keys) {
  const show = (v) => (v == null ? '(없음)' : typeof v === 'string' ? v || '""' : JSON.stringify(v))
  return keys.map((k) => `  ${k}: ${show(cfg[k])}`).join('\n')
}

// precheck가 받은 이슈 본문. 작업 agent가 gh issue view를 다시 부르지 않게 프롬프트 끝에 붙인다
function withIssueBody(prompt, body) {
  return body ? `${prompt}\n\n--- 이슈 본문 ---\n${body}` : prompt
}

// ---------- report.md 읽기 ----------

function section(md, heading) {
  const lines = md.split(/\r?\n/)
  const from = lines.findIndex((l) => l.trim() === heading)
  if (from === -1) return null
  const level = heading.match(/^#+/)[0].length
  // 코드 블록 안의 # 줄은 제목이 아니다(PR agent 프롬프트에 "## 코드 리뷰 아래 …"로 시작하는 줄이 있다)
  let fenced = false
  const to = lines.findIndex((l, i) => {
    if (i <= from) return false
    if (l.startsWith('```')) fenced = !fenced
    return !fenced && new RegExp(`^#{1,${level}}\\s`).test(l)
  })
  return lines.slice(from + 1, to === -1 ? undefined : to).join('\n')
}

function firstFence(text) {
  const m = text?.match(/```[^\n]*\n([\s\S]*?)\n```/)
  return m ? m[1] : null
}

// "## SKIP 사유 목록" 표 → Map(코드 → 뜻)
export function reasonTable(reportMd) {
  const body = section(reportMd, '## SKIP 사유 목록')
  if (!body) throw new Error('report.md에 "## SKIP 사유 목록" 절이 없다')
  const map = new Map()
  for (const l of body.split('\n')) {
    const m = l.match(/^\|\s*`([a-z0-9_]+)`\s*\|\s*(.*?)\s*\|\s*$/)
    if (m) map.set(m[1], m[2])
  }
  return map
}

// "## 반환 JSON"의 첫 JSON 블록 원문
export function schemaBlock(reportMd) {
  const block = firstFence(section(reportMd, '## 반환 JSON'))
  if (!block) throw new Error('report.md "## 반환 JSON"에 JSON 블록이 없다')
  return block
}

export function schemaDiff(json, schemaText) {
  const want = Object.keys(JSON.parse(schemaText))
  const have = Object.keys(json)
  return { missing: want.filter((k) => !have.includes(k)), extra: have.filter((k) => !want.includes(k)) }
}

// ---------- 빌드 순서 ----------

// {buildOrder}의 표들에서 `이슈` 열이 있는 행을 모은다. `순서` 열이 있으면 그 숫자 순, 없으면 문서 순.
// `루프` 열이 없는 표는 전부 `자율`로 본다(루프 열이 생기기 전과 같다).
export function parseBuildOrder(text) {
  const rows = []
  let head = null
  for (const l of text.split(/\r?\n/)) {
    if (!/^\s*\|/.test(l)) { head = null; continue }
    const cells = l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim())
    if (cells.every((c) => /^:?-+:?$/.test(c))) continue
    if (!head) {
      head = cells
      continue
    }
    const col = (name) => head.indexOf(name)
    if (col('이슈') === -1) continue
    const m = cells[col('이슈')]?.match(/^#(\d+)\s*(.*)$/)
    if (!m) continue
    rows.push({
      issue: Number(m[1]),
      title: m[2].trim(),
      order: /^\d+$/.test(cells[col('순서')] ?? '') ? Number(cells[col('순서')]) : null,
      domain: col('도메인') === -1 ? null : cells[col('도메인')] || null,
      loop: col('루프') === -1 ? '자율' : cells[col('루프')] ?? '',
      seq: rows.length,
    })
  }
  return rows.sort((a, b) => (a.order ?? a.seq) - (b.order ?? b.seq) || a.seq - b.seq)
}

// 루프 열 → 메인이 할 일. 빈칸과 표에 없는 이슈는 아직 정하지 않은 것이라 `승인`과 같이 사람 차례로 넘긴다.
// 무인 실행은 명시적으로 `자율`인 이슈만 한다. `승인`은 틀리면 데이터가 어긋나는 규칙을 처음 만드는 이슈처럼 사람이
// 시나리오와 방어 전 수치를 직접 보고 승인해야 하는 이슈다. 자율 루프가 게이트를 대신 통과시키면 그 확인이 사라진다.
// 그렇다고 루프 전체를 세우지 않는다 — 그 이슈에 기대지 않는 `자율` 이슈는 계속 만든다.
export function loopAction(row) {
  if (!row) return { action: 'manual', reason: 'manual_loop', undecided: true }
  if (row.loop === '완료') return { action: 'done' }
  if (row.loop === '자율') return { action: 'build' }
  return { action: 'manual', reason: 'manual_loop', undecided: row.loop !== '승인' }
}

// 이번 실행에서 다음에 볼 행. from이 있으면 그 이슈부터, 이미 본 이슈와 `완료`는 넘긴다
export function nextRow(rows, from, seen) {
  let start = 0
  if (from != null) {
    start = rows.findIndex((r) => r.issue === from)
    if (start === -1) return seen.has(from) ? null : { issue: from, missing: true }
  }
  return rows.slice(start).find((r) => !seen.has(r.issue) && r.loop !== '완료') ?? null
}

// `완료` 표시는 머지 뒤 문서 커밋으로 한꺼번에 들어간다. 그 전에 다시 부르면 이미 닫힌 이슈를 또 만든다.
// 닫힌 이슈는 본 것으로 치고 다음 행으로 넘어간다. 표에 없는 번호는 조회하지 않는다
export function nextOpenRow(rows, from, seen, isClosed) {
  for (;;) {
    const row = nextRow(rows, from, seen)
    if (!row || row.missing || !isClosed(row.issue)) return row
    seen.add(row.issue)
  }
}

// ---------- 선행과 base ----------

// 이슈 본문의 `**선행**` 줄 → 이슈 번호 목록. 줄이 없으면 null(선행이 없는 것인지 안 적은 것인지 모른다),
// `없음`이면 빈 배열이다. 형식은 feature-planner·triage가 정한다.
export function parsePrereq(body, self) {
  const line = body.split(/\r?\n/).find((l) => /^\s*\*\*선행\*\*/.test(l))
  if (line === undefined) return null
  const nums = [...line.matchAll(/#(\d+)/g)].map((m) => Number(m[1])).filter((n) => n !== self)
  return [...new Set(nums)]
}

// 루프는 PR을 만들 뿐 머지하지 않는다. 그래서 이번 실행에서 OK로 끝낸 선행도 열린 채로 남는다.
// "선행이 닫혀 있어야 시작한다"로 두면 선행이 있는 이슈는 한 번의 실행 안에서 전부 막히므로, 열린 선행이 전부
// 이번 실행의 OK이고 한 줄로 쌓여 있으면 맨 위 선행 브랜치에서 딴다. 서로 갈라진 브랜치를 합치는 건 사람 몫이다.
// 쌓은 PR은 선행 PR부터 merge commit(--no-ff)으로 머지한다. 그러면 선행 커밋이 SHA 그대로 main에 들어가 뒤 PR에는
// 자기 변경만 남는다. squash·rebase로 머지하면 뒤 PR에 선행 커밋이 다시 보여 rebase --onto가 필요하다.
//   prereqs: [{ issue, open, run }]  run = 이번 실행의 상태 항목(없으면 undefined)
//   isAncestor(a, b): git merge-base --is-ancestor a b
export function decideBase(prereqs, baseBranch, isAncestor) {
  const open = prereqs.filter((p) => p.open)
  if (!open.length) return { base: baseBranch }
  const by = (f, reason) => {
    const p = open.find(f)
    return p && { reason, blocker: p.issue }
  }
  const blocked =
    by((p) => p.run?.status === 'SKIP', 'blocked_by_skipped') ||
    by((p) => p.run?.status === 'MANUAL', 'blocked_by_manual') ||
    by((p) => p.run?.status !== 'OK', 'blocked_by_open_issue')
  if (blocked) return blocked
  const top = open.find((t) => open.every((o) => o === t || isAncestor(o.run.branch, t.run.branch)))
  if (!top) return { reason: 'blocked_by_open_issue', blocker: open[0].issue, diverged: true }
  return { base: top.run.branch, on: top.issue }
}

export function branchName(pattern, { issue, domain }) {
  if (pattern.includes('{domain}') && !domain) throw new Error(`#${issue}: 브랜치 이름에 넣을 도메인을 모른다(빌드 순서 표의 도메인 열)`)
  return pattern.replace('{domain}', domain ?? '').replace('{N}', String(issue))
}

// ---------- precheck ----------

export const PRECHECK_LINE = 'AC 체크박스 있음 · 워킹트리 깨끗 · 브랜치 없음 · 도커 켜짐 · gh 인증'

export function hasAcCheckbox(body) {
  return /^\s*[-*] \[[ xX]\] /m.test(body)
}

// 순서가 사유 우선순위다. gh 인증이 없으면 본문을 못 읽으므로 맨 앞에 본다
export function precheckReason({ ghAuthed, body, dirty, branchExists, retry, dockerOn }) {
  if (!ghAuthed) return 'gh_unauthenticated'
  if (!hasAcCheckbox(body)) return 'no_ac'
  if (dirty) return 'dirty_worktree'
  if (branchExists && !retry) return 'branch_exists'
  if (!dockerOn) return 'docker_off'
  return null
}

// ---------- 판정 ----------

// 시나리오 문서의 `### 범위 대조` 절. 메인이 직접 본다 — agent의 보고로 판정하지 않는다.
// 줄 형식은 agents/code-reviewer.md "2-1. 범위 대조"가 정한다
// `## 코드 리뷰` 절 안의, 제목이 정확히 `### 범위 대조`인 절만 본다. 검증자 절에도 "### 범위 대조 참고" 같은
// 비슷한 제목이 붙는다(live-streaming-project #122)
export function parseScope(doc) {
  const lines = doc.split(/\r?\n/)
  const start = lines.findIndex((l) => /^## 코드 리뷰/.test(l))
  if (start === -1) return { review: false, present: false }
  const end = lines.findIndex((l, i) => i > start && /^##\s/.test(l))
  const review = lines.slice(start, end === -1 ? undefined : end)
  const from = review.findIndex((l) => l.trim() === '### 범위 대조')
  if (from === -1) return { review: true, present: false }
  const to = review.findIndex((l, i) => i > from && /^#{2,3}\s/.test(l))
  const body = review.slice(from + 1, to === -1 ? undefined : to)
  return {
    review: true,
    present: true,
    outside: body.some((l) => l.startsWith('- ❌ 목록 밖')),
    hot: body.some((l) => l.startsWith('- ❌ 멈춤 조건')),
    testExpectation: body.some((l) => l.startsWith('- ❌ 기존 테스트 기대값')),
    unchecked: body.some((l) => l.includes('목록 대조 안 함')),
  }
}

// 만드는 agent의 JSON 판정표. 위에서부터 걸리는 것을 전부 모으고 첫 것이 사유다.
// agent가 보고한 scenario_count·tests_added로 판정하지 않는다 — 자기가 센 숫자를 자기가 보고하는 것은 검사가 아니다.
// 시나리오 수는 check-scenarios.mjs의 종료 코드로 본다(1 = 불일치, 2 = 대조를 못 함).
// ac_partial > 0도 SKIP이다. 부분 충족을 "범위 밖으로 인정한다"고 판단하는 것은 사람의 결정이다.
export function judgeRows(json, { scenarioExit, scope, reviewYellow, security, yellowErrors }) {
  if (json.status === 'SKIP') return [json.reason || 'schema_violation']
  const hits = []
  if (yellowErrors?.length) hits.push('yellow_undecided')
  if (json.ac_passed === false) hits.push('ac_gap')
  if (json.ac_partial > 0) hits.push('ac_gap')
  if (json.review_defects > 0) hits.push('review_defect')
  if (!['done', 'skipped_no_yellow'].includes(json.refactor) ||
      (json.refactor === 'skipped_no_yellow' && reviewYellow !== 0)) hits.push('schema_violation')
  if (json.red_tests_passed > 0) hits.push('red_has_passing_test')
  if (scenarioExit === 1) hits.push('collect_mismatch')
  if (scenarioExit !== 0 && scenarioExit !== 1) hits.push('scenario_check_error')
  if (json.tests_failed > 0) hits.push('tests_failing')
  if (json.blocking?.length) hits.push('security_blocking')
  if (!['done', 'skipped_out_of_scope'].includes(json.security_scan)) hits.push('schema_violation')
  if (security?.scan && json.security_scan === 'skipped_out_of_scope') hits.push('security_scan_missing')
  if (scope?.outside) hits.push('outside_touch_list')
  if (scope?.hot) hits.push('hot_path_touched')
  if (scope?.testExpectation) hits.push('test_expectation_changed')
  if (scope?.review && !scope.present) hits.push('scope_check_missing')
  return [...new Set(hits)]
}

// PR agent 뒤에 보는 마지막 줄. pr_url이 없으면 PR agent의 reason, 그것도 없으면 push_failed
export function judgePr(pr) {
  if (pr.status === 'OK' && pr.pr_url) return null
  return pr.reason || 'push_failed'
}

// 판정은 PR 앞에 한다. 부분 충족이면 needs_decision에 그 AC를 담아 올린다 — agent가 비워 두었으면 채운다
export function partialDecision(json, issue) {
  if (!(json.ac_partial > 0) || json.needs_decision) return json.needs_decision ?? null
  const gaps = (json.ac_gaps ?? []).map((g) => (typeof g === 'string' ? g : JSON.stringify(g))).join(' / ')
  return {
    id: `AC-PARTIAL-${issue}`,
    question: `${gaps || '부분 충족 AC'}를 범위 밖으로 볼지 테스트를 더할지`,
    why: '검증자가 ⚠️ 부분 충족으로 판정했다',
  }
}

export function parseScenarioOutput(out) {
  const m = out.match(/시나리오 (\d+) · 더한 테스트 (\d+)/)
  return m ? { scenarios: Number(m[1]), tests: Number(m[2]) } : null
}

export function extractJson(text) {
  const a = text.indexOf('{')
  const b = text.lastIndexOf('}')
  if (a === -1 || b < a) throw new Error('JSON 블록을 찾지 못했다')
  return JSON.parse(text.slice(a, b + 1))
}

export function overTime(startedAt, now) {
  return now - startedAt > TIME_BUDGET_MS
}

// ---------- 진행 표시·리포트 ----------

const tag = (n) => {
  const t = `[#${n}]`
  return t.padEnd(Math.max(6, t.length + 1))
}

export function progressLine(e, meanings = new Map()) {
  if (e.status === 'OK') {
    const c = e.counts ?? { scenarios: e.agent?.scenario_count, tests: e.agent?.tests_added }
    const gap = e.agent?.gap_filled?.length ? ` (갭 자동 메우기 +${e.agent.gap_filled.length})` : ''
    const pr = e.agent?.pr_url?.match(/\/pull\/(\d+)/)?.[1]
    return `${tag(e.issue)}OK   시나리오 ${c.scenarios}${gap} · 테스트 +${c.tests} · PR #${pr ?? '?'}`
  }
  if (e.status === 'MANUAL') {
    const why = e.reason === 'blocked_by_manual' ? `선행 #${e.blocker}` : `/harness:tdd-loop ${e.issue}`
    return `${tag(e.issue)}사람 차례 ${e.reason} — ${why}`
  }
  const why = e.note || (e.blocker ? `선행 #${e.blocker}` : meanings.get(e.reason) ?? '')
  return `${tag(e.issue)}SKIP ${e.reason}${why ? ` — ${why}` : ''}`
}

// SKIP 이슈에 남기는 코멘트 본문. 브랜치와 커밋은 되돌리지 않는다 — 사람이 이어서 하거나 버릴지 판단할 몫이다
export function skipComment(e, meanings = new Map(), stashed = false) {
  const out = ['자율 루프(/harness:tdd-auto-loop)가 이 이슈를 건너뛰었다.', '', '```', progressLine(e, meanings), '```', '']
  out.push(`- 사유: \`${e.reason}\` — ${meanings.get(e.reason) ?? '(report.md 사유 표에 없는 코드)'}`)
  if (e.agent?.stopped_at) out.push(`- 멈춘 단계: ${e.agent.stopped_at}`)
  if (e.verdict?.hits?.length > 1) out.push(`- 판정에 함께 걸린 줄: ${e.verdict.hits.map((h) => `\`${h}\``).join(', ')}`)
  if (e.branch && (!e.checkRequested || e.attempts > 0)) out.push(`- 브랜치: \`${e.agent?.branch ?? e.branch}\` (base \`${e.base}\`). 브랜치와 커밋은 그대로 두었다`)
  if (stashed) out.push(`- 커밋하지 않은 변경은 stash \`harness: #${e.issue} 남은 변경\`에 있다 (\`git stash list\`)`)
  const d = e.agent?.needs_decision
  if (d) out.push(`- 사람이 정할 것 (${d.id}): ${d.question} — ${d.why}`)
  if (e.verdict?.check) out.push('', '시나리오 대조 (`check-scenarios.mjs`):', '```', e.verdict.check, '```')
  return out.join('\n') + '\n'
}

// 루프 리포트. ⚠️ 줄은 반드시 낸다 — 자율 실행은 "문제 없었다"가 아니라 "SKIP 조건에 안 걸렸다"는 뜻이다
export function loopReport(entries, closed = []) {
  const ok = entries.filter((e) => e.status === 'OK')
  const skip = entries.filter((e) => e.status === 'SKIP')
  const manual = entries.filter((e) => e.status === 'MANUAL')
  const out = [`이슈 ${entries.length}개 — 완료 ${ok.length} · SKIP ${skip.length} · 사람 차례 ${manual.length}`, '']
  if (ok.length) out.push(`  ✅ ${ok.map((e) => `#${e.issue}`).join(' ')}`)
  if (skip.length) out.push(`  ⏭️  ${skip.map((e) => `#${e.issue} ${e.reason}`).join(' · ')}`)
  if (manual.length) {
    const parts = manual.map((e) =>
      e.reason === 'blocked_by_manual' ? `#${e.issue}은 #${e.blocker} 다음` : `/harness:tdd-loop ${e.issue} (${e.undecided ? '루프 미정' : '승인'})`
    )
    out.push(`  🙋 사람 차례 — ${parts.join(' · ')}`)
  }
  if (closed.length) out.push(`  이미 닫혀 있어 건너뜀: ${closed.map((n) => `#${n}`).join(' ')}`)
  out.push('')
  const decisions = entries.map((e) => e.agent?.needs_decision).filter(Boolean)
  if (decisions.length) {
    out.push(`  ⚠️ 사람이 봐야 할 결정 ${decisions.length}건`)
    for (const d of decisions) out.push(`     ${d.id}  ${d.question}`)
    out.push('')
  }
  const plus = (key) => ok.filter((e) => e.agent?.[key]?.length).map((e) => `#${e.issue}(+${e.agent[key].length})`)
  const gaps = plus('gap_filled')
  if (gaps.length) out.push(`  ⚠️ 갭 자동 메우기 ${gaps.length}건 — ${gaps.join(', ')}. PR 본문의 "자동으로 메운 갭"을 머지 전에 본다`)
  const fixes = plus('review_fixed')
  if (fixes.length) out.push(`  ⚠️ 리뷰 결함 수정 ${fixes.length}건 — ${fixes.join(', ')}. PR 본문의 "리뷰 결함 처리"를 머지 전에 본다`)
  const unchecked = entries.filter((e) => e.scope?.unchecked).map((e) => `#${e.issue}`)
  if (unchecked.length) out.push(`  ⚠️ 범위 대조 없음(이슈에 ## 건드리는 것이 없음) ${unchecked.join(' ')}`)
  const counts = entries.filter((e) => e.countNote).map((e) => `#${e.issue}(${e.countNote})`)
  if (counts.length) out.push(`  ⚠️ agent 보고 숫자가 대조와 다름 — ${counts.join(', ')}`)
  const recommended = entries.reduce((n, e) => n + (e.agent?.recommended?.length ?? 0), 0)
  const e2e = ok.map((e) => e.agent?.e2e)
  const ran = e2e.filter((v) => v === 'passed' || v === 'failed')
  const e2eText = ran.length
    ? `E2E 통과 ${e2e.filter((v) => v === 'passed').length} · 실패 ${e2e.filter((v) => v === 'failed').length} · 미실행 ${e2e.length - ran.length}`
    : 'E2E 전부 미실행'
  out.push(`  ⚠️ security recommended ${recommended}건 · ${e2eText}`)
  return out.join('\n')
}

// ---------- 프롬프트 ----------

export function fillPrompt(template, vars) {
  let s = template
  for (const [k, v] of Object.entries(vars)) if (v != null) s = s.split(k).join(String(v))
  return s
}

function promptParts() {
  return promptBlocks(readFileSync(join(SKILL_DIR, 'prompts.md'), 'utf8'))
}

export function promptBlocks(md) {
  const need = (h) => {
    const b = firstFence(section(md, h))
    if (!b) throw new Error(`prompts.md "${h}"에 프롬프트 블록이 없다`)
    return b
  }
  return { check: need('## 이슈 검수 agent'), make: need('## 만드는 agent'), pr: need('## PR agent'), auto: need('## 자율 모드 지시문'), retry: need('## 재시도 덧붙임') }
}

// ---------- 바깥 세계 (git·gh·docker) ----------

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 64e6, ...opts })
  return { code: r.error ? -1 : r.status, out: r.stdout ?? '', err: (r.stderr ?? '') + (r.error ? r.error.message : '') }
}

function must(cmd, args, opts) {
  const r = run(cmd, args, opts)
  if (r.code !== 0) throw new Error(`${cmd} ${args.join(' ')} 실패: ${r.err.trim()}`)
  return r.out
}

const git = (...args) => must('git', args)

export function ctx() {
  const root = run('git', ['rev-parse', '--show-toplevel'])
  if (root.code !== 0) throw new Error('git 저장소 안에서 부른다')
  const top = root.out.trim()
  const cfgPath = join(top, '.claude', 'harness.json')
  // 설정이 없으면 멈춘다. 값을 추측해서 진행하면 엉뚱한 경로에 문서를 쓰거나 없는 명령을 돌린다
  if (!existsSync(cfgPath)) throw new Error('.claude/harness.json이 없다. 하네스 README의 예시를 보고 먼저 만든다')
  const cfg = JSON.parse(readFileSync(cfgPath, 'utf8'))
  let gitDir = git('rev-parse', '--git-dir').trim()
  if (!isAbsolute(gitDir)) gitDir = join(process.cwd(), gitDir)
  const reportMd = readFileSync(join(SKILL_DIR, 'report.md'), 'utf8')
  return {
    top,
    cfg,
    base: cfg.baseBranch || 'main',
    statePath: join(gitDir, 'harness-auto-loop.json'),
    meanings: reasonTable(reportMd),
    schema: schemaBlock(reportMd),
  }
}

function loadState(c) {
  if (!existsSync(c.statePath)) throw new Error('이번 실행의 상태가 없다. start를 먼저 부른다')
  return JSON.parse(readFileSync(c.statePath, 'utf8'))
}

function saveState(c, s) {
  writeFileSync(c.statePath, JSON.stringify(s, null, 2))
}

function entryOf(s, n) {
  const e = s.issues[n]
  if (!e) throw new Error(`#${n}은 이번 실행에서 next가 고른 이슈가 아니다`)
  return e
}

// 파일 경로, 또는 -면 표준 입력(heredoc으로 agent의 JSON을 그대로 넘길 때)
function readInput(p) {
  return readFileSync(p === '-' ? 0 : p, 'utf8')
}

function ghIssue(n, fields) {
  return JSON.parse(must('gh', ['issue', 'view', String(n), '--json', fields]))
}

const dirty = () => git('status', '--porcelain').trim() !== ''

function branchExists(b) {
  return [`refs/heads/${b}`, `refs/remotes/origin/${b}`].some((r) => run('git', ['rev-parse', '--verify', '--quiet', r]).code === 0)
}

function isAncestor(a, b) {
  const r = run('git', ['merge-base', '--is-ancestor', a, b])
  if (r.code > 1 || r.code < 0) throw new Error(`git merge-base --is-ancestor ${a} ${b} 실패: ${r.err.trim()}`)
  return r.code === 0
}

// ---------- 하위 명령 ----------

// 사유를 상태에 남긴다. 여기서 내는 코드는 report.md 표에 있어야 한다(agent가 보고한 사유는 그대로 둔다)
function verdict(c, e, status, reason, extra = {}, fromAgent = false) {
  if (reason && !fromAgent && !c.meanings.has(reason)) throw new Error(`report.md 사유 표에 없는 코드: ${reason}`)
  e.verdict = { status, reason, ...extra }
}

function timeCheck(c, e) {
  if (!overTime(e.startedAt, Date.now())) return null
  verdict(c, e, 'SKIP', 'over_time_budget')
  return { ok: false, issue: e.issue, reason: 'over_time_budget', next: 'finish' }
}

function cmdStart(c, [from]) {
  // 사람이 하던 작업을 메인이 stash로 치우면 안 된다. 더러우면 시작하지 않는다
  if (dirty()) return { ok: false, stop: 'dirty_worktree', message: '워킹트리에 커밋하지 않은 변경이 있다. 시작하지 않는다' }
  // PR은 GitHub에서 머지되므로 로컬 base는 대개 뒤처져 있다. 루프는 머지하지 않으므로 실행 중 원격 base는 바뀌지 않아 한 번만 맞춘다
  for (const args of [['fetch', 'origin'], ['switch', c.base]]) {
    const r = run('git', args)
    if (r.code !== 0) return { ok: false, stop: 'git_failed', message: `git ${args.join(' ')}: ${r.err.trim()}` }
  }
  const pull = run('git', ['pull', '--ff-only', 'origin', c.base])
  // 로컬 base에 원격에 없는 커밋이 있다는 뜻이다. merge·rebase·reset으로 맞추지 않고 사람에게 알린다
  if (pull.code !== 0) return { ok: false, stop: 'ff_only_failed', message: `git pull --ff-only origin ${c.base} 실패. 사람에게 알린다: ${pull.err.trim()}` }
  const n = from == null ? null : Number(from)
  saveState(c, { startedAt: Date.now(), from: n, order: [], issues: {} })
  return { ok: true, base: c.base, head: git('rev-parse', '--short', 'HEAD').trim(), from: n }
}

function cmdNext(c) {
  const s = loadState(c)
  const open = s.order.find((n) => !s.issues[n].status)
  if (open) return { ok: false, error: `#${open}이 아직 끝나지 않았다. finish ${open}을 먼저 부른다` }
  const rows = parseBuildOrder(readFileSync(join(c.top, c.cfg.buildOrder), 'utf8'))
  const closed = s.closed ?? []
  let issue
  const row = nextOpenRow(rows, s.from, new Set([...s.order, ...closed]), (n) => {
    issue = ghIssue(n, 'title,body,state')
    if (issue.state !== 'CLOSED') return false
    closed.push(n)
    return true
  })
  s.closed = closed
  saveState(c, s)
  if (!row) return { ok: true, done: true }
  const e = { issue: row.issue, title: row.title, domain: row.domain, startedAt: Date.now(), attempts: 0, prAttempts: 0, schemaRetries: 0 }
  s.issues[row.issue] = e
  s.order.push(row.issue)
  const act = loopAction(row.missing ? null : row)
  const out = (extra) => (saveState(c, s), { ok: true, issue: e.issue, title: e.title, ...extra })
  if (act.action === 'manual') {
    e.undecided = act.undecided
    verdict(c, e, 'MANUAL', act.reason)
    return out({ action: 'manual', reason: act.reason, next: 'finish' })
  }
  e.title = issue.title
  const prereqs = parsePrereq(issue.body, row.issue)
  if (prereqs === null) {
    verdict(c, e, 'SKIP', 'no_prereq_field')
    return out({ action: 'skip', reason: 'no_prereq_field', next: 'finish' })
  }
  const withState = prereqs.map((p) => {
    const run = s.issues[p]?.status ? { ...s.issues[p], branch: s.issues[p].agent?.branch ?? s.issues[p].branch } : undefined
    return { issue: p, open: ghIssue(p, 'state').state === 'OPEN', run }
  })
  const d = decideBase(withState, c.base, isAncestor)
  if (d.reason) {
    e.blocker = d.blocker
    verdict(c, e, d.reason === 'blocked_by_manual' ? 'MANUAL' : 'SKIP', d.reason)
    return out({ action: d.reason === 'blocked_by_manual' ? 'manual' : 'skip', reason: d.reason, blocker: d.blocker, next: 'finish' })
  }
  e.base = d.base
  e.branch = branchName(c.cfg.branch || 'feat/{domain}/issue-{N}', row)
  return out({ action: 'build', branch: e.branch, base: e.base, prereqs, next: 'precheck' })
}

function precheck(c, e, retry) {
  const ghAuthed = run('gh', ['auth', 'status']).code === 0
  const body = ghAuthed ? ghIssue(e.issue, 'body').body : ''
  const reason = precheckReason({
    ghAuthed,
    body,
    dirty: dirty(),
    branchExists: branchExists(e.branch),
    retry,
    dockerOn: run('docker', ['info']).code === 0,
  })
  return { reason, body }
}

function cmdPrecheck(c, [n]) {
  const s = loadState(c)
  const e = entryOf(s, n)
  if (!e.branch) return { ok: false, error: `#${n}은 만들 이슈가 아니다` }
  if (e.checkRequested || e.verdict) return { ok: false, error: `#${n}은 이미 precheck를 마쳤다` }
  const { reason, body } = precheck(c, e, false)
  if (reason) {
    verdict(c, e, 'SKIP', reason)
    saveState(c, s)
    return { ok: false, issue: e.issue, reason, next: 'finish' }
  }
  const baseCommit = git('rev-parse', '--verify', `${e.base}^{commit}`).trim()
  const vars = { ...baseVars(c, e), '{baseCommit}': baseCommit, '{프로젝트 루트}': c.top }
  const prompt = fillPrompt(promptParts().check, vars) + '\n\n--- 이슈 본문 ---\n' + body
  e.precheck = PRECHECK_LINE
  e.checkRequested = true
  e.issueBody = body
  saveState(c, s)
  return { ok: true, issue: e.issue, line: PRECHECK_LINE, subagent_type: 'harness:issue-checker', prompt, wait_timeout_ms: WAIT_TIMEOUT_MS, next: 'judge --check' }
}

function stashLeftovers(n) {
  if (!dirty()) return false
  // 지우지 않고 stash로 옮긴다. 사람이 git stash list에서 찾아 이어 쓸 수 있다
  git('stash', 'push', '-u', '-m', `harness: #${n} 남은 변경`)
  return true
}

function baseVars(c, e) {
  const root = HARNESS.replace(/\\/g, '/')
  // 설정 값을 먼저 넣고 이슈 값으로 덮는다. 설정의 branch는 이름 규칙(feat/{domain}/issue-{N})이지 이 이슈의 브랜치가 아니다
  const vars = {}
  for (const [k, v] of Object.entries(c.cfg)) if (typeof v === 'string' && v) vars[`{${k}}`] = v
  return { ...vars, '${CLAUDE_PLUGIN_ROOT}': root, '{하네스 루트}': root, '{N}': e.issue, '{제목}': e.title, '{branch}': e.branch, '{base}': e.base, '{도메인}': e.domain }
}

function cmdPrompt(c, [n]) {
  const s = loadState(c)
  const e = entryOf(s, n)
  if (!e.precheck) return { ok: false, error: `#${n}은 precheck를 통과하지 않았다` }
  if (!e.checkCautions || e.verdict) return { ok: false, error: `#${n}은 개발 전 이슈 검수를 통과하지 않았다` }
  const late = timeCheck(c, e)
  if (late) return saveState(c, s), late
  // agent가 죽으면 이슈 하나에 딱 한 번만 다시 띄운다. 1~3단계 agent와 4~6단계 agent를 합쳐 세고, 두 번째로 죽으면 사람에게 넘긴다.
  // 교대로 4~6단계 agent를 처음 띄우는 것은 재시도가 아니므로 띄운 횟수에서 하나를 뺀다
  const stage = e.stage ?? 1
  const tries = e.attempts - (e.handoffAttempts ?? 0)
  if (e.attempts - (stage === 4 ? 1 : 0) >= 2) {
    verdict(c, e, 'SKIP', 'agent_died_2x')
    saveState(c, s)
    return { ok: false, issue: e.issue, reason: 'agent_died_2x', next: 'finish' }
  }
  const p = promptParts()
  let stashed = false
  if (tries === 1) {
    // 재시도 agent는 stash를 되살리지 않고 마지막 단계 커밋부터 다시 한다 — 반쯤 쓴 변경은 믿을 수 없다
    stashed = stashLeftovers(e.issue)
    const { reason, body } = precheck(c, e, true)
    if (body) e.issueBody = body
    if (reason) {
      verdict(c, e, 'SKIP', reason)
      saveState(c, s)
      return { ok: false, issue: e.issue, reason, stashed, next: 'finish' }
    }
  }
  const vars = baseVars(c, e)
  vars['{자율 모드 블록}'] = fillPrompt(p.auto, vars)
  vars['{시작 단계}'] = stage
  vars[p.make.match(/\{precheck 결과 한 줄[^}]*\}/)?.[0] ?? '{precheck 결과 한 줄}'] = e.precheck
  let prompt = fillPrompt(p.make, vars)
  if (tries === 1) prompt += '\n\n' + fillPrompt(p.retry, vars)
  prompt = prompt.split('{JSON 스키마}').join(c.schema).split('{설정 값}').join(configBlock(c.cfg, CONFIG_KEYS[stage === 4 ? '4~6' : '1~3']))
  // 1~3단계의 값(시나리오·테스트 수, Red 기록)은 앞 agent만 안다. 4~6단계 agent가 JSON을 채울 때 옮겨 쓴다
  if (stage === 4) prompt += '\n\n앞 agent(1~3단계)가 낸 JSON:\n' + JSON.stringify(e.agent)
  if (e.checkCautions.length) {
    prompt += '\n\n개발 전 이슈 검수에서 남긴 주의할 점 (이슈 범위와 AC 안에서 반영한다):\n'
      + e.checkCautions.map((caution) => `- ${caution}`).join('\n')
  }
  prompt = withIssueBody(prompt, e.issueBody)
  e.attempts++
  saveState(c, s)
  return { ok: true, issue: e.issue, subagent_type: 'harness:issue-worker', stage: stage === 4 ? '4~6' : '1~3', attempt: tries + 1, stashed, prompt, wait_timeout_ms: WAIT_TIMEOUT_MS, next: 'judge' }
}

function securityScope(c, e, tip) {
  const range = `${e.base}..${tip}`
  const diff = (...args) => must('git', ['--literal-pathspecs', 'diff', '--find-renames', ...args], { cwd: c.top })
  const entries = diff('--name-status', '-z', range, '--').split('\0')
  const hits = []
  for (let i = 0; entries[i];) {
    const status = entries[i++]
    const paths = [entries[i++]]
    if (status.startsWith('R')) paths.push(entries[i++])
    for (const file of paths) {
      for (const [reason, pattern] of Object.entries(SECURITY_PATHS)) {
        if (pattern.test(file)) hits.push({ reason, file })
      }
    }
    if (status === 'D' || status === 'R100') continue
    // 새 줄의 표식을 바꿔 파일 헤더나 삭제 줄과 구분한다.
    const patch = diff('--unified=0', '--no-color', '--no-ext-diff', '--no-textconv',
      '--output-indicator-new=>', range, '--', ...paths)
    if (patch.split('\n').some((line) => line.startsWith('>') && SECURITY_LOG_CALL.test(line))) {
      hits.push({ reason: 'log', file: paths.at(-1) })
    }
  }
  return { scan: hits.length > 0, hits }
}

function cmdSecurityScope(c, [n], { base } = {}) {
  return securityScope(c, base ? { base } : entryOf(loadState(c), n), 'HEAD')
}

function runScenarioCheck(c, e, branch) {
  const r = run(process.execPath, [CHECK_SCENARIOS, String(e.issue), `${e.base}...${branch}`], { cwd: c.top })
  return { exit: r.code, output: (r.out + r.err).trim() }
}

function parseIssueCheck(text) {
  let json
  try {
    json = extractJson(text)
  } catch {
    return null
  }
  const { verdict, blocking, cautions } = json
  const hasText = (value) => typeof value === 'string' && value.trim() !== ''
  const oneLine = (value) => value.replace(/[\r\n]+/g, ' ')
  if (!Array.isArray(blocking) || verdict !== (blocking.length ? '멈춤' : '통과')) return null
  if (!blocking.every((gap) => hasText(gap?.question) && hasText(gap?.location) && gap.location.includes(':'))) return null
  return {
    verdict,
    blocking: blocking.map(({ question, location }) => ({ question: oneLine(question), location: oneLine(location) })),
    cautions: Array.isArray(cautions) ? cautions.filter(hasText).map(oneLine).slice(0, 5) : [],
  }
}

function judgeIssueCheck(c, s, e, file) {
  if (!e.checkRequested || e.checkCautions || e.verdict) {
    return { ok: false, error: `#${e.issue}은 개발 전 이슈 검수 결과를 받을 차례가 아니다` }
  }
  const late = timeCheck(c, e)
  if (late) return saveState(c, s), late
  const result = parseIssueCheck(readInput(file))
  if (result?.verdict === '통과') {
    e.checkCautions = result.cautions
    saveState(c, s)
    return { ok: true, issue: e.issue, next: 'prompt' }
  }
  const reason = result ? 'issue_gap' : 'schema_violation'
  const note = result ? undefined : '개발 전 이슈 검수 결과가 없거나 형식이 어긋났다'
  e.agent = { stopped_at: '개발 전 이슈 검수' }
  if (result) {
    e.agent.needs_decision = {
      id: `ISSUE-GAP-${e.issue}`,
      question: result.blocking.map(({ question, location }) => `${question} (${location})`).join(' / '),
      why: '구현을 시작하려면 이슈의 결정을 보완해야 한다',
    }
  }
  verdict(c, e, 'SKIP', reason, { note })
  saveState(c, s)
  return { ok: false, issue: e.issue, reason, next: 'finish' }
}

// 1~3단계 agent는 Green 커밋 뒤에 끝난다. 보고를 믿지 않고 브랜치의 feat: 커밋으로 확인한 뒤 4~6단계를 새 agent에게 맡긴다.
// 한 agent가 6단계까지 가면 Green까지 쌓인 대화(#130 19.3만·#131 13.2만 토큰)를 뒤의 호출마다 다시 읽는다
function handoff(c, s, e) {
  const log = run('git', ['log', '--format=%s', `${e.base}..${e.branch}`], { cwd: c.top })
  if (log.code !== 0 || !log.out.split('\n').some((subject) => /^feat(\([^)]*\))?:/.test(subject))) {
    verdict(c, e, 'SKIP', 'handoff_without_green')
    saveState(c, s)
    return { ok: false, issue: e.issue, reason: 'handoff_without_green', next: 'finish' }
  }
  e.stage = 4
  e.handoffAttempts = e.attempts
  e.schemaRetries = 0
  saveState(c, s)
  return { ok: true, issue: e.issue, action: 'handoff', next: 'prompt' }
}

function cmdJudge(c, [n], opts) {
  const s = loadState(c)
  const e = entryOf(s, n)
  if (opts.check) return judgeIssueCheck(c, s, e, opts.check)
  if (opts.pr) return judgePrStep(c, s, e, opts.pr)
  if (!opts.json) return { ok: false, error: 'judge N --check <파일>, --json <파일> 또는 --pr <파일>' }
  const late = timeCheck(c, e)
  if (late) return saveState(c, s), late
  const json = extractJson(readInput(opts.json))
  const diff = schemaDiff(json, c.schema)
  if (diff.missing.length || diff.extra.length) {
    // 작업을 다시 시키지 않는다. 같은 agent에게 JSON만 다시 요청하고, 1회 후에도 어긋나면 SKIP
    if (e.schemaRetries++ === 0) return saveState(c, s), { ok: false, issue: e.issue, action: 'resend', ...diff, wait_timeout_ms: WAIT_TIMEOUT_MS, next: 'judge' }
    verdict(c, e, 'SKIP', 'schema_violation', { note: `빠진 키 ${diff.missing.join(',') || '없음'} · 더한 키 ${diff.extra.join(',') || '없음'}` })
    saveState(c, s)
    return { ok: false, issue: e.issue, reason: 'schema_violation', next: 'finish' }
  }
  e.agent = json
  json.needs_decision = partialDecision(json, e.issue)
  if ((e.stage ?? 1) < 4 && json.status !== 'SKIP') return handoff(c, s, e)
  let check = null
  let scope = null
  let yellow = null
  let security = null
  if (json.status !== 'SKIP') {
    check = runScenarioCheck(c, e, json.branch)
    e.counts = parseScenarioOutput(check.output)
    if (e.counts && (e.counts.scenarios !== json.scenario_count || e.counts.tests !== json.tests_added)) {
      e.countNote = `시나리오 보고 ${json.scenario_count}/대조 ${e.counts.scenarios}, 테스트 보고 ${json.tests_added}/대조 ${e.counts.tests}`
    }
    const doc = run('git', ['show', `${json.branch}:${c.cfg.scenariosDir}/issue-${e.issue}.md`])
    scope = doc.code === 0 ? parseScope(doc.out) : null
    e.scope = scope
    if (doc.code === 0) {
      const ledger = c.cfg.yellowLedger && run('git', ['show', `${json.branch}:${c.cfg.yellowLedger}`], { cwd: c.top })
      yellow = checkYellowDecisions(doc.out, e.issue, ledger?.code === 0 ? ledger.out : null)
    }
    if (check.exit === 0 || check.exit === 1) security = securityScope(c, e, e.branch)
  }
  const hits = judgeRows(json, { scenarioExit: check?.exit, scope, reviewYellow: yellow?.review, security, yellowErrors: yellow?.errors })
  if (hits.length) {
    let note
    if (hits[0] === 'collect_mismatch' || hits[0] === 'scenario_check_error') note = check.output.split('\n')[1] ?? check.output
    if (yellow?.errors.length) note = yellow.errors.join(' · ')
    verdict(c, e, 'SKIP', hits[0], { hits, ...(note ? { note } : {}), ...(check ? { check: check.output } : {}) }, json.status === 'SKIP')
    saveState(c, s)
    return { ok: false, issue: e.issue, reason: hits[0], hits, scenario_check: check?.output, next: 'finish' }
  }
  e.readyForPr = true
  saveState(c, s)
  return { ok: true, issue: e.issue, scenario_check: check.output, next: 'pr-prompt' }
}

function cmdPrPrompt(c, [n]) {
  const s = loadState(c)
  const e = entryOf(s, n)
  if (!e.readyForPr) return { ok: false, error: `#${n}은 PR 앞 판정을 통과하지 않았다` }
  const late = timeCheck(c, e)
  if (late) return saveState(c, s), late
  if (e.prAttempts >= 2) {
    verdict(c, e, 'SKIP', 'agent_died_2x')
    saveState(c, s)
    return { ok: false, issue: e.issue, reason: 'agent_died_2x', next: 'finish' }
  }
  const p = promptParts()
  const vars = baseVars(c, { ...e, branch: e.agent.branch })
  vars['{자율 모드 블록}'] = fillPrompt(p.auto, vars)
  let prompt = fillPrompt(p.pr, vars).split('{설정 값}').join(configBlock(c.cfg, CONFIG_KEYS.pr))
  // PR agent만 다시 띄운다. 1~6단계는 이미 커밋돼 있다. PR이 이미 있으면 새로 만들지 않는다
  if (e.prAttempts === 1) {
    const url = run('gh', ['pr', 'view', e.agent.branch, '--json', 'url', '-q', '.url']).out.trim()
    prompt += `\n\n[재시도] PR agent가 한 번 죽었다. ${url ? `PR이 이미 있다(${url}). 새로 만들지 말고 이 URL을 쓴다.` : `gh pr view ${e.agent.branch}로 PR이 있는지 먼저 보고, 있으면 새로 만들지 말고 그 URL을 쓴다.`}`
  }
  prompt = withIssueBody(prompt, e.issueBody)
  e.prAttempts++
  saveState(c, s)
  return { ok: true, issue: e.issue, subagent_type: 'harness:issue-worker', attempt: e.prAttempts, prompt, wait_timeout_ms: WAIT_TIMEOUT_MS, next: 'judge --pr' }
}

function judgePrStep(c, s, e, file) {
  if (!e.readyForPr) return { ok: false, error: `#${e.issue}은 PR 앞 판정을 통과하지 않았다` }
  const pr = extractJson(readInput(file))
  const reason = judgePr(pr)
  if (reason) {
    verdict(c, e, 'SKIP', reason, {}, true)
    saveState(c, s)
    return { ok: false, issue: e.issue, reason, next: 'finish' }
  }
  Object.assign(e.agent, { pr_url: pr.pr_url, e2e: pr.e2e, commit: pr.commit ?? e.agent.commit })
  verdict(c, e, 'OK', null)
  saveState(c, s)
  return { ok: true, issue: e.issue, pr_url: pr.pr_url, next: 'finish' }
}

function cmdFinish(c, [n], opts) {
  const s = loadState(c)
  const e = entryOf(s, n)
  if (opts.reason) verdict(c, e, ['manual_loop', 'blocked_by_manual'].includes(opts.reason) ? 'MANUAL' : 'SKIP', opts.reason)
  if (!e.verdict) return { ok: false, error: `#${n}의 판정이 없다. judge를 부르거나 --reason을 준다` }
  // 결과와 무관하게 워킹트리를 비운다. 남겨 두면 다음 이슈가 전부 dirty_worktree로 SKIP된다
  const stashed = stashLeftovers(e.issue)
  e.status = e.verdict.status
  e.reason = e.verdict.reason
  e.note = opts.note ?? e.verdict.note
  e.finishedAt = Date.now()
  saveState(c, s)
  const line = progressLine(e, c.meanings)
  const res = { ok: true, issue: e.issue, status: e.status, reason: e.reason, line, stashed }
  // SKIP만 코멘트를 단다. 사람 차례(manual_loop·blocked_by_manual)는 실패가 아니라 리포트에만 모은다
  if (e.status === 'SKIP') {
    res.comment_file = join(dirname(c.statePath), `harness-comment-${e.issue}.md`)
    writeFileSync(res.comment_file, skipComment(e, c.meanings, stashed))
  }
  if (e.status === 'MANUAL' && e.reason === 'manual_loop') res.tell = `/harness:tdd-loop ${e.issue}`
  return res
}

function cmdReport(c) {
  const s = loadState(c)
  const open = s.order.filter((n) => !s.issues[n].status)
  if (open.length) return { ok: false, error: `아직 끝나지 않은 이슈: ${open.map((n) => `#${n}`).join(' ')}` }
  let report = loopReport(s.order.map((n) => s.issues[n]), s.closed)
  const ledger = readYellowLedger(c.top, c.cfg.yellowLedger)
  if (ledger !== null) {
    const dates = parseLedgerRows(ledger).map((row) => row.date).sort()
    report += `\n  🟡 장부 ${dates.length}줄${dates.length ? ` · 가장 오래된 줄 ${dates[0]}` : ''}`
  }
  return { ok: true, report }
}

// ---------- CLI ----------

function parseArgs(argv) {
  const opts = {}
  const rest = []
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) opts[argv[i].slice(2)] = argv[++i]
    else rest.push(argv[i])
  }
  return { opts, rest }
}

export const COMMANDS = { start: cmdStart, next: cmdNext, precheck: cmdPrecheck, prompt: cmdPrompt, 'security-scope': cmdSecurityScope, judge: cmdJudge, 'pr-prompt': cmdPrPrompt, finish: cmdFinish, report: cmdReport }
const NEEDS_ISSUE = new Set(['precheck', 'prompt', 'security-scope', 'judge', 'pr-prompt', 'finish'])

function main() {
  const [cmd, ...argv] = process.argv.slice(2)
  const { opts, rest } = parseArgs(argv)
  try {
    if (!COMMANDS[cmd]) throw new Error(`사용: auto-loop.mjs ${Object.keys(COMMANDS).join('|')} (파일 머리 주석 참고)`)
    if (NEEDS_ISSUE.has(cmd) && !/^\d+$/.test(rest[0] ?? '')) throw new Error(`${cmd}에는 이슈 번호가 필요하다`)
    if (cmd === 'start' && rest[0] != null && !/^\d+$/.test(rest[0])) throw new Error('start의 인자는 이슈 번호다')
    console.log(JSON.stringify(COMMANDS[cmd](ctx(), rest, opts)))
  } catch (e) {
    console.log(JSON.stringify({ ok: false, error: e.message }))
    process.exit(2)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) main()
