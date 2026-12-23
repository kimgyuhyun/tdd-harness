#!/usr/bin/env node

import { spawnSync } from 'node:child_process'
import { readFileSync, realpathSync } from 'node:fs'
import { posix } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { reasonTable } from './auto-loop.mjs'
import { DECISION, markdownLines, parseLedgerRows, reviewSummary, tableCells, tableDivider } from './yellow-decisions.mjs'

export const AC_LIMIT = 10

const REVIEW = '코드 리뷰'
const EXISTING = '기존 구현으로 이미 동작하는 시나리오'
const AC = 'AC 검증'
const RECHECK = 'AC 재검증'
const AC_TABLE = 'AC 대조'
const SECTION_NAMES = [
  ['Red 기록', /^Red 기록(?: \(.+\))?$/],
  ['Green 기록', /^Green (?:기록(?: \(.+\))?|검증)$/],
  [RECHECK, /^AC 검증 \(재검증 .+\)$|^AC 재검증$|^이슈 #\d+ AC .+ 재검증(?: \(.+\))?$/],
  [AC, /^AC 검증$|^이슈 #\d+ .*AC 검증(?: 결과)?(?: \(.+\)| — .+)?$/],
  [AC_TABLE, /^(?:AC 대조표?|Acceptance Criteria 대조|인수 조건 대조)$/],
  ['리팩터', /^(?:(?:리팩터(?:링)?|리팩토링|Refactor)(?: (?:점검|검토|기록|\(.+\)))?|구조 점검)$/],
  ['보안 점검', /^보안 점검(?: \(.+\))?$/],
]

function splitSections(lines) {
  const sections = []
  let current
  for (const line of lines) {
    const title = /^ {0,3}##[ \t]+(.+?)\s*$/.exec(line)?.[1]
    if (title) {
      const standard = SECTION_NAMES.find(([, pattern]) => pattern.test(title))?.[0] ?? title
      current = { title, standard, lines: [] }
      sections.push(current)
    } else if (/^ {0,3}#[ \t]/.test(line)) {
      current = undefined
    } else {
      current?.lines.push(line)
    }
  }
  return sections
}

function tableRows(lines) {
  const cells = lines.map(tableCells)
  let inTable = false
  return cells.filter((row, i) => {
    if (!row.length) inTable = false
    if (tableDivider(row)) {
      inTable = true
      return false
    }
    return inTable && !tableDivider(cells[i + 1] ?? [])
  })
}

const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.+)\s*$/
const EMPTY_ITEM = /^(?:없음|해당 없음|0개|[-—–]+)[.!]?$/
const VERDICT = /^(?:\*{1,2})?(?:판정\s*[:：]\s*(?:\*{1,2}\s*)?)?([⚠❌✅])(?:\uFE0F)?\s*(?:\*{1,2})?(?=$|[\s.:(]|충족|부분|미충족)/u

function countVerdicts(lines) {
  const counts = { warning: 0, fail: 0 }
  for (const line of lines) {
    const cells = tableCells(line)
    const verdict = (cells.length ? cells : [LIST_ITEM.exec(line)?.[1] ?? line.trim()])
      .map((cell) => VERDICT.exec(cell)?.[1]).find(Boolean)
    if (verdict === '⚠') counts.warning++
    if (verdict === '❌') counts.fail++
  }
  return counts
}

function parseScenario(text, path, issue) {
  const lines = markdownLines(text)
  const sections = splitSections(lines)
  const find = (name) => sections.find(({ standard }) => standard === name)?.lines
  const initial = sections.filter(({ standard }) => standard === AC)
  const rounds = sections.filter(({ standard }) => standard === RECHECK)
    .map(({ title, lines }) => ({ heading: title, ...countVerdicts(lines) }))
  const existing = find(EXISTING)
  const scenarios = find('테스트 시나리오')
  const acTable = find(AC_TABLE)
  const decisions = find('🟡 처리')
  const summary = reviewSummary(lines)
  const existingCount = existing && tableRows(existing).filter(([name]) => !EMPTY_ITEM.test(name)).length
    + existing.filter((line) => {
      const item = LIST_ITEM.exec(line)?.[1].trim()
      return item && !EMPTY_ITEM.test(item)
    }).length
  return {
    issue, path, sections,
    ac: initial.length || rounds.length ? {
      issue, rechecks: rounds.length,
      initial: initial.length ? countVerdicts(initial.flatMap(({ lines }) => lines)) : null,
      rounds,
    } : null,
    red: Number(summary?.[1] ?? 0),
    hasReviewSummary: summary !== null,
    existing: existingCount ?? null,
    scenarios: scenarios?.filter((line) => /^\s*[-*+]\s+\[[ xX]\]\s+\S/.test(line)).length ?? null,
    decisions: decisions?.map((line) => DECISION.exec(line.trim())?.[2].split(' — ')[0]).filter(Boolean) ?? null,
    acCount: acTable ? tableRows(acTable).length : null,
    kb: Number((Buffer.byteLength(text) / 1024).toFixed(1)),
  }
}

function groupSkipComments(comments, reasons, list, take) {
  const groups = new Map()
  const resolved = new Map()
  const unreadable = new Map()
  const issuesWithSkip = new Set()
  let total = 0
  for (const { body, issue_url, html_url } of comments) {
    const issue = Number(/\/issues\/(\d+)$/.exec(issue_url)?.[1])
    if (!issue || html_url?.includes('/pull/') || typeof body !== 'string' || !/\bSKIP\b/.test(body)) continue
    const first = body.trimStart().split(/\r?\n/, 1)[0]
    // 정정 댓글은 앞선 실행의 판정을 설명한다.
    if (/\bSKIP\s+판정\s+정정/u.test(first)) continue

    const explicit = /^-\s*사유:\s*`([^`]+)`/m.exec(body)?.[1]
    const code = reasons.has(explicit) ? explicit : body.match(/\b[a-z][a-z0-9_]*\b/g)?.find((word) => reasons.has(word))
    if (/\bSKIP\s+해소(?:[\s:：—-]|$)/u.test(first)) {
      if (code) {
        if (!resolved.has(code)) resolved.set(code, new Set())
        resolved.get(code).add(issue)
      }
      continue
    }
    if (!code) {
      if (!unreadable.has(issue)) unreadable.set(issue, { issue, count: 0, codes: new Set() })
      const entry = unreadable.get(issue)
      entry.count++
      if (explicit) entry.codes.add(explicit)
      continue
    }
    if (!groups.has(code)) groups.set(code, { code, count: 0, issues: new Set() })
    const group = groups.get(code)
    group.count++
    group.issues.add(issue)
    issuesWithSkip.add(issue)
    total++
  }
  const sorted = [...groups.values()].map(({ code, count, issues }) => {
    const shown = take([...issues].sort((a, b) => a - b))
    return { code, count, issues: shown, issueCount: issues.size, resolvedIssues: shown.filter((issue) => resolved.get(code)?.has(issue)) }
  }).sort((a, b) => b.count - a.count || a.code.localeCompare(b.code))
  const unreadableRows = [...unreadable.values()].map((row) => ({ ...row, codes: [...row.codes].sort() }))
    .sort((a, b) => b.count - a.count || a.issue - b.issue)
  return {
    status: 'ok', total, issueCount: issuesWithSkip.size, codes: list(sorted),
    unreadable: { count: unreadableRows.reduce((sum, row) => sum + row.count, 0), ...list(unreadableRows) },
  }
}

const ACTION_HEADING = /^(?:(?:코드 )?리뷰 )?결함 처리(?:$|[\s(:：])|^구현자 이견(?:$|\s)/
const UNFIXED = /^(?:고치지 않|수정하지 않|수정 안|미수정|오탐|버림|남김|결함 아님|바로 통과[,，]\s*결함 아님|범위 밖|재현 못함|제안 줄 없음)/
const FIXED = /^(?:고침|수정)(?:$|[.：:—–-])|^고침\s+(?!필요|예정|권장)/
const PAST_FIX = /고쳤(?:다|고|으며|음)|수정(?:했(?:다|고|으며|음)|하였(?:다|고)|함)(?!\s*(?:이 필요|예정))|재현(?:한)?\s+후\s+수정(?:$|[.：:—–-])/
const PAST_UNFIXED = /(?:고치지|수정하지)\s*않았(?:다|고|음)|오탐으로\s*판단했/

function reviewActions(lines) {
  const actions = new Map()
  let inTreatment = false
  let beforeAfterTable = false
  for (const [index, raw] of lines.entries()) {
    const line = raw.trim().replace(/\*\*/g, '')
    const heading = /^#{3,6}\s+(.+)$/.exec(line)?.[1]
    if (heading || ACTION_HEADING.test(line)) {
      inTreatment = ACTION_HEADING.test(heading ?? line)
      beforeAfterTable = false
      continue
    }
    const cells = tableCells(line)
    if (!cells.length) beforeAfterTable = false
    if (inTreatment && cells[0] === '결함' && cells[1] === '수정 전' && cells[2] === '수정 후'
      && tableDivider(tableCells(lines[index + 1] ?? ''))) {
      beforeAfterTable = true
      continue
    }
    const finding = /^(?:[-*+]\s+)?(🔴\s*)?([1-9]\d*)(?:번|[.)])?(?=[\s:：—–-])\s*(?:[:：—–-]\s*)?(.+)$/
      .exec(beforeAfterTable ? cells[0] : line)
    if (!finding || (!inTreatment && !finding[1])) continue
    const number = Number(finding[2])
    const text = beforeAfterTable ? cells[2]?.trim() : finding[3]
    if (!text) continue
    let result
    if (UNFIXED.test(text)) result = 'withoutFix'
    else if (FIXED.test(text)) result = 'withFix'
    else if (inTreatment) {
      const modified = PAST_FIX.test(text) || /수정 전(?:에는|에)?\s+\S.*수정 후(?:에는|에)?\s+(?!\s|예정|예상|기대)\S/.test(text)
        || (beforeAfterTable && text !== cells[1] && !EMPTY_ITEM.test(text))
      const unmodified = PAST_UNFIXED.test(text)
      if (modified !== unmodified) result = modified ? 'withFix' : 'withoutFix'
    }
    if (result) actions.set(number, actions.has(number) && actions.get(number) !== result ? null : result)
  }
  return actions
}

function scenarioReviewActions(sections, reviewIndex) {
  const review = sections[reviewIndex]
  const next = sections[reviewIndex + 1]
  // 옛 문서는 리뷰 바로 뒤에 같은 수준의 결함 처리 절을 붙였다.
  return reviewActions(next?.title === '결함 처리'
    ? [...review.lines, '### 결함 처리', ...next.lines]
    : review.lines)
}

function prReviewActions(body) {
  const lines = splitSections(markdownLines(body)).flatMap(({ title, lines }) => {
    if (ACTION_HEADING.test(title)) return ['### ' + title, ...lines]
    return title === '리뷰어가 봐줬으면 하는 것' ? ['### ' + title, ...lines] : []
  })
  return reviewActions(lines)
}

function mergeCommits(git) {
  const merges = new Map()
  for (const line of git(['log', '--topo-order', '--merges', '--format=%H %s', 'main']).split('\n')) {
    const match = /^(\S+) Merge (?:pull request #(\d+) from \S+\/issue-(\d+)|branch '(?:[^']*\/)?issue-(\d+)')\s*$/.exec(line)
    if (!match) continue
    const issue = Number(match[3] ?? match[4])
    if (!merges.has(issue)) merges.set(issue, { sha: match[1], pr: match[2] ? Number(match[2]) : null })
  }
  return merges
}

function reviewHistory(git, readBlob, merge, path) {
  const range = `${merge}^1..${merge}^2`
  const candidates = git(['log', '--reverse', '--topo-order', '--format=%H',
    '-G', '^[[:space:]]*##[[:space:]]+코드 리뷰[[:space:]]*$', range, '--', ':(literal)' + path])
    .trim().split('\n')
  const hasReview = (rev) => {
    const doc = readBlob(rev, path, true)
    return doc !== null && splitSections(markdownLines(doc)).some(({ title }) => title === REVIEW)
  }
  const anchor = candidates.find((sha) => sha && hasReview(sha) && !hasReview(sha + '^1'))
  if (!anchor) return null

  const codeCommit = (revision, ancestry = []) => git(['log', '--no-merges', '--max-count=1', '--format=%h',
    '--extended-regexp', '--grep=^(fix|test|feat):', ...ancestry, revision,
    '--', '.', ':(exclude,literal)' + path]).trim() || null
  return { anchor: anchor.slice(0, 7), before: codeCommit(`${merge}^1..${anchor}^1`),
    after: codeCommit(`${anchor}..${merge}^2`, ['--ancestry-path']) }
}

function collectReviews(docs, git, readBlob, readPrBody, list) {
  const merges = mergeCommits(git)
  const withFix = []
  const withoutFix = []
  const unknown = []
  let beforeMerge = 0
  for (const { issue, path, red, sections } of docs.filter(({ red }) => red > 0)) {
    const merge = merges.get(issue)
    if (!merge) {
      beforeMerge++
      continue
    }
    const reviewIndex = sections.findIndex(({ title }) => title === REVIEW)
    const local = scenarioReviewActions(sections, reviewIndex)
    const body = merge.pr ? readPrBody(merge.pr) : null
    const remote = body ? prReviewActions(body) : new Map()
    const findings = { withFix: [], withoutFix: [], unknown: [] }
    for (let number = 1; number <= red; number++) {
      const result = local.has(number) ? local.get(number) : remote.get(number)
      if (!result) findings.unknown.push({ number })
      else findings[result].push(local.has(number) ? { number, source: 'scenario' } : { number, source: 'pr', pr: merge.pr })
    }
    if (findings.withFix.length) withFix.push({ issue, findings: findings.withFix })
    if (findings.withoutFix.length) withoutFix.push({ issue, findings: findings.withoutFix })
    if (findings.unknown.length) unknown.push({
      issue, findings: findings.unknown, history: reviewHistory(git, readBlob, merge.sha, path),
    })
  }
  const summarize = (rows) => ({
    count: rows.reduce((sum, row) => sum + row.findings.length, 0),
    ...list(rows.sort((a, b) => b.findings.length - a.findings.length || a.issue - b.issue)),
  })
  return {
    beforeMerge, missing: docs.filter(({ hasReviewSummary }) => !hasReviewSummary).length,
    withFix: summarize(withFix), withoutFix: summarize(withoutFix), unknown: summarize(unknown),
  }
}

function repoPath(path, key) {
  if (typeof path !== 'string' || !path.trim()) throw new Error('.claude/harness.json의 ' + key + ' 경로가 필요합니다')
  const normalized = posix.normalize(path.replaceAll('\\', '/')).replace(/\/$/, '')
  if (normalized === '.' || /^(\.\.(?:\/|$)|\/|[A-Za-z]:)/.test(normalized)) {
    throw new Error(key + '에 저장소 상대 경로가 필요합니다')
  }
  return normalized
}

export function collectReport({ cwd = process.cwd(), all = false, run = spawnSync } = {}) {
  const take = (rows) => all ? rows : rows.slice(0, 5)
  const list = (rows) => ({ total: rows.length, rows: take(rows) })
  const exec = (command, args) => run(command, args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true })
  function git(args, optional = false) {
    const result = exec('git', args)
    if (result.status === 0) return result.stdout
    if (optional && !result.error) return null
    throw new Error(result.error?.message ?? result.stderr.trim())
  }
  function readBlob(ref, path, optional = false) {
    return git(['show', ref + ':' + path], optional)
  }

  const config = JSON.parse(readBlob('main', '.claude/harness.json').replace(/^\uFEFF/, ''))
  const directory = repoPath(config?.scenariosDir, 'scenariosDir')
  const paths = git(['ls-tree', '-r', '-z', '--name-only', 'main', '--', ':(literal)' + directory])
    .split('\0').filter(Boolean)
  if (!paths.some((path) => path.startsWith(directory + '/'))) {
    throw new Error('main에서 시나리오 디렉터리를 읽을 수 없습니다 — ' + directory)
  }
  const docs = paths.flatMap((path) => {
    const issue = /^issue-(\d+)\.md$/.exec(posix.basename(path))?.[1]
    return issue ? [parseScenario(readBlob('main', path), path, Number(issue))] : []
  }).sort((a, b) => a.issue - b.issue)

  const reasons = reasonTable(readFileSync(new URL('../skills/tdd-auto-loop/report.md', import.meta.url), 'utf8'))
  const gh = exec('gh', ['api', '--paginate', '--slurp', 'repos/{owner}/{repo}/issues/comments?per_page=100'])
  let skip = { status: 'skipped', message: 'gh 없음 — 건너뜀' }
  if (gh.status === 0) {
    const pages = JSON.parse(gh.stdout)
    skip = groupSkipComments(pages.flat(), reasons, list, take)
  }

  const readPrBody = (pr) => {
    if (gh.status !== 0) return null
    const result = exec('gh', ['api', `repos/{owner}/{repo}/pulls/${pr}`, '--jq', '.body // ""'])
    return result.status === 0 ? result.stdout : null
  }

  const ac = docs.flatMap((doc) => doc.ac ? [doc.ac] : [])
  const existing = docs.flatMap((doc) => doc.existing === null ? [] : [{
    issue: doc.issue, existing: doc.existing, total: doc.scenarios,
    percent: doc.scenarios ? Number((doc.existing / doc.scenarios * 100).toFixed(1)) : null,
  }]).sort((a, b) => (b.percent ?? -1) - (a.percent ?? -1) || b.existing - a.existing || a.issue - b.issue)
  const ledgerText = config.yellowLedger == null || config.yellowLedger === '' ? null
    : readBlob('main', repoPath(config.yellowLedger, 'yellowLedger'), true)
  const ledgerRows = ledgerText === null ? null : markdownLines(ledgerText).flatMap((line) => {
    const [, , content, file] = tableCells(line)
    return parseLedgerRows(line).map((row) => ({ ...row, content, file }))
  }).sort((a, b) => a.date.localeCompare(b.date) || a.issue.localeCompare(b.issue, 'en', { numeric: true }))

  const decisions = { 고침: 0, 버림: 0, 장부: 0 }
  const recorded = docs.filter((doc) => doc.decisions !== null)
  for (const doc of recorded) for (const decision of doc.decisions) decisions[decision]++
  const large = docs.filter(({ acCount }) => acCount > AC_LIMIT)
    .sort((a, b) => b.acCount - a.acCount || b.kb - a.kb || a.issue - b.issue)
    .map(({ issue, acCount, kb }) => ({ issue, ac: acCount, kb }))

  const sections = {}
  for (const [standard] of SECTION_NAMES) {
    const counts = new Map()
    let documents = 0
    for (const doc of docs) {
      const variants = new Set(doc.sections.filter((s) => s.standard === standard).map((s) => s.title))
      if (variants.size) documents++
      for (const title of variants) counts.set(title, (counts.get(title) ?? 0) + 1)
    }
    if (documents) {
      const rows = [...counts].map(([heading, documents]) => ({ heading, documents }))
        .sort((a, b) => b.documents - a.documents || a.heading.localeCompare(b.heading, 'ko'))
      sections[standard] = { documents, variants: list(rows) }
    }
  }

  return {
    base: 'main', documents: docs.length, skip,
    ac: {
      missing: docs.length - ac.length, zero: ac.filter((doc) => doc.rechecks === 0).length,
      issues: list(ac.filter((doc) => doc.rechecks > 0).sort((a, b) => b.rechecks - a.rechecks || a.issue - b.issue)),
    },
    review: collectReviews(docs, git, readBlob, readPrBody, list),
    existing: { missing: docs.length - existing.length, issues: list(existing) },
    yellow: {
      missing: docs.length - recorded.length, recorded: recorded.length, decisions,
      ledger: ledgerRows ? { status: 'ok', ...list(ledgerRows) } : { status: 'missing', message: '장부 설정 없음' },
    },
    size: { threshold: AC_LIMIT, missing: docs.filter((doc) => doc.acCount === null).length, issues: list(large) },
    sections,
  }
}

export function formatReport({ base, documents, skip, ac, review, existing, yellow, size, sections }) {
  const lines = [`하네스 점검 · ${base} · 시나리오 문서 ${documents}개`]
  function rows(group, render, indent = '  ') {
    for (const row of group.rows) lines.push(indent + render(row))
    if (group.total > group.rows.length) lines.push(indent + '… 외 ' + (group.total - group.rows.length) + '개')
  }
  function skipRow({ code, count, issues, issueCount, resolvedIssues }) {
    const rest = issueCount - issues.length
    const labeled = issues.map((issue) => '#' + issue + (resolvedIssues.includes(issue) ? ' (해소됨)' : ''))
    return `${code} ${count}회 · ${labeled.join(' ')}${rest ? ' 외 ' + rest + '개' : ''}`
  }
  lines.push('\n1. SKIP 사유')
  if (skip.status !== 'ok') lines.push('  ' + skip.message)
  else {
    lines.push(`  총 ${skip.total}회 (${skip.issueCount}개 이슈)`)
    rows(skip.codes, skipRow)
    lines.push(`  코드 못 읽음 ${skip.unreadable.count}개`)
    rows(skip.unreadable, ({ issue, count, codes }) =>
      `#${issue} ${count}회${codes.length ? ' · 표에 없는 코드 ' + codes.join(' ') : ''}`, '    ')
  }

  lines.push(`\n2. AC 재검증 · 재검증 있는 이슈 ${ac.issues.total}개 · 재검증 0회 ${ac.zero}개 · 기록 없음 ${ac.missing}개`)
  const verdicts = (result) => result ? `⚠️ ${result.warning} / ❌ ${result.fail}` : '기록 없음'
  rows(ac.issues, ({ issue, rechecks, initial, rounds }) => {
    const outcomes = rounds.map((round) => `${round.heading} ${verdicts(round)}`).join(' · ')
    return `#${issue} 재검증 ${rechecks}회 · 최초 ${verdicts(initial)} · ${outcomes}`
  })

  function reviewRow({ issue, findings }) {
    const items = findings.map(({ number, pr }) => `${number}번${pr ? ' (PR #' + pr + ')' : ''}`)
    return `#${issue} 🔴 ${items.join(' · ')}`
  }
  lines.push(`\n3. 리뷰 🔴를 고치지 않음 (오탐 의심) · ${review.withoutFix.count}개 (${review.withoutFix.total}개 이슈)`)
  rows(review.withoutFix, reviewRow)
  lines.push(`\n4. 리뷰 🔴를 고침 (Green·Refactor에서 놓친 결함) · ${review.withFix.count}개 (${review.withFix.total}개 이슈)`)
  rows(review.withFix, reviewRow)
  lines.push(`  처리 기록 없음 ${review.unknown.count}개 · 커밋 보조 근거 (추정)`)
  rows(review.unknown, (row) => {
    const { history } = row
    if (!history) return reviewRow(row) + ' · 리뷰 절 추가 커밋 없음'
    const evidence = (commit) => commit ? '있음 (' + commit + ')' : '없음'
    return reviewRow(row) + ` · 리뷰 절 전 코드 커밋 ${evidence(history.before)} · 이후 코드 커밋 ${evidence(history.after)}`
  }, '    ')
  lines.push(`  🔴 기준 머지 전 ${review.beforeMerge}개 · 리뷰 요약 기록 없음 ${review.missing}개`)

  lines.push(`\n5. ${EXISTING} · 기록 없음 ${existing.missing}개`)
  rows(existing.issues, ({ issue, existing, total, percent }) =>
    `#${issue} ${existing}/${total ?? "기록 없음"} · ${percent === null ? "비율 없음" : percent + "%"}`)

  const { ledger, decisions } = yellow
  lines.push(`\n6. 🟡 결정 · 기록 있음 ${yellow.recorded}개 · 기록 없음 ${yellow.missing}개`)
  lines.push(`  고침 ${decisions.고침} · 버림 ${decisions.버림} · 장부 ${decisions.장부}`)
  if (ledger.status === 'ok') {
    lines.push(`  장부 ${ledger.total}줄`)
    rows(ledger, ({ issue, source, date, content, file }) => `${date} ${issue} ${source} · ${content} · ${file}`, '    ')
  } else lines.push('  ' + ledger.message)

  lines.push(`\n7. 큰 이슈 · AC ${size.threshold}개 초과 ${size.issues.total}개 · AC 대조 기록 없음 ${size.missing}개`)
  rows(size.issues, ({ issue, ac, kb }) => `#${issue} AC ${ac}개 · ${kb.toFixed(1)} KB`)

  lines.push('\n절 이름 변형')
  for (const [standard, { documents, variants }] of Object.entries(sections)) {
    lines.push(`  ${standard} · 문서 ${documents}개 · 이름 ${variants.total}개`)
    rows(variants, ({ heading, documents }) => `## ${heading} · ${documents}개`, '    ')
  }
  return lines.join('\n')
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    const { values } = parseArgs({ options: { json: { type: 'boolean' }, all: { type: 'boolean' } } })
    const report = collectReport({ all: values.all })
    console.log(values.json ? JSON.stringify(report, null, 2) : formatReport(report))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 2
  }
}
