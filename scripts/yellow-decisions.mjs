#!/usr/bin/env node
// 프로젝트 저장소에서 node yellow-decisions.mjs <이슈번호>
// 종료 코드: 0 = 일치, 1 = 결정·장부 불일치, 2 = 사용법·입력 오류.

import { execFileSync } from 'node:child_process'
import { readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const REVIEW = '코드 리뷰'
const SECURITY = '보안 점검'
const DECISIONS = '🟡 처리'
const DECISION = /^- ((?:코드 리뷰|보안 점검) 🟡 [1-9]\d*): (고침|장부|버림 — \S.*)$/

function markdownLines(text) {
  let fence = null
  return text.split(/\r?\n/).filter((line) => {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = null
      return false
    }
    if (!marker) return true
    fence = marker[1]
    return false
  })
}

function section(lines, title) {
  const heading = '## ' + title
  const from = lines.findIndex((line) => {
    const trimmed = line.trim()
    return trimmed === heading || (title === SECURITY && trimmed.startsWith(heading + ' ('))
  })
  const to = lines.findIndex((line, index) => index > from && /^#{1,2}\s/.test(line))
  return { from, to, body: from < 0 ? [] : lines.slice(from + 1, to < 0 ? undefined : to) }
}

export function reviewSummary(lines) {
  const { body } = section(lines, REVIEW)
  return body.join('\n').match(/🔴[ \t]*(\d+)[ \t]*\/[ \t]*🟡[ \t]*(\d+)[ \t]*\/[ \t]*⚪[ \t]*(\d+)/)
}

function reviewYellow(lines) {
  const summary = reviewSummary(lines)
  return summary ? Number(summary[2]) : null
}

export { DECISION, markdownLines, tableCells, tableDivider }

export function parseReviewYellow(doc) {
  return reviewYellow(markdownLines(doc))
}

function tableCells(line) {
  const trimmed = line.trim()
  if (!trimmed.startsWith('|') || !trimmed.endsWith('|')) return []
  return trimmed.slice(1, -1).split(/(?<!\\)\|/).map((cell) => cell.trim())
}

function tableDivider(cells) {
  return cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/.test(cell))
}

function emptyFinding(text) {
  return /^(?:[-—–]+|(?:해당 )?없음[.!]?|0\s*건[.!]?)$/.test(text) || /(?:^|\s)0\s*건[.!]?$/.test(text)
}

function securityYellow(lines) {
  const { body } = section(lines, SECURITY)
  let count = 0
  let inYellowGroup = false
  for (const [index, line] of body.entries()) {
    const cells = tableCells(line)
    if (cells.length) {
      if (tableDivider(cells) || tableDivider(tableCells(body[index + 1] ?? ''))) continue
      const [label, finding] = cells
      const yellowRow = /^🟡(?:\s+권장(?: 수정)?)?$/.test(label)
      const classified = /^[🔴🟡⚪]/u.test(label)
      if (yellowRow && finding && !emptyFinding(finding) && !/^\d+\s*건$/.test(finding)) count++
      if (inYellowGroup && !classified && label && !emptyFinding(label)) count++
      continue
    }

    // 🟡 권장 수정은 ### 제목, 굵은 글씨, 일반 줄로 쓰였다.
    const title = line.trim().replace(/^#{3,6}\s+/, '').replace(/^\*\*(.*?)\*\*$/, '$1')
    const category = /^([🔴🟡⚪])(?:\s+(?:권장(?: 수정)?|즉시 수정(?: 필요)?|무시 가능))?(?:\s*\([^)]*\))?$/u.exec(title)
    if (category || /^#{3,6}\s+/.test(line)) inYellowGroup = category?.[1] === '🟡'

    const bullet = /^(?:[-+*]|\d+[.)])\s+(.+)$/.exec(line)?.[1]
    // 새 형식은 항목마다 🟡 번호를 붙인다. 지난 문서의 목록은 권장 수정 제목으로 범위를 정한다.
    const explicit = /^🟡(?:\s+\d+|\s+권장(?: 수정)?)?\s*[:—]\s*(.+)$/.exec(bullet ?? title)?.[1]
    if (explicit ? !emptyFinding(explicit) : inYellowGroup && bullet && !emptyFinding(bullet)) count++
  }
  return count
}

export function parseLedgerRows(text) {
  return markdownLines(text).flatMap((line) => {
    const [issue, source, content, file, date, ...rest] = tableCells(line)
    return /^#\d+$/.test(issue) && source && content && file && /^\d{4}-\d{2}-\d{2}$/.test(date) && !rest.length
      ? [{ issue, source, date }]
      : []
  })
}

export function readYellowLedger(root, path) {
  if (!path) return null
  try {
    return readFileSync(join(root, path), 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

export function checkYellowDecisions(doc, issue, ledger) {
  const lines = markdownLines(doc)
  const review = reviewYellow(lines)
  const security = securityYellow(lines)
  const expected = new Set()
  for (const [source, count] of [[REVIEW, review ?? 0], [SECURITY, security]]) {
    for (let n = 1; n <= count; n++) expected.add(source + ' 🟡 ' + n)
  }

  const errors = []
  if (review === null && section(lines, REVIEW).body.some((line) => /^### 🟡/.test(line))) {
    errors.push('코드 리뷰 🟡 요약 형식이 없습니다')
  }
  const processing = section(lines, DECISIONS)
  if (processing.from >= 0 && processing.to >= 0) errors.push('## 🟡 처리 절은 문서 맨 아래에 둡니다')

  const recorded = new Set()
  const ledgerSources = new Set(ledger === null ? [] : parseLedgerRows(ledger)
    .filter((row) => row.issue === '#' + issue)
    .map((row) => row.source))
  for (const raw of processing.body) {
    const line = raw.trim()
    if (!line) continue
    const match = DECISION.exec(line)
    if (!match) {
      errors.push('결정 형식 오류: ' + line)
      continue
    }
    const [, source, decision] = match
    if (!expected.has(source)) errors.push('대응하는 항목 없음: ' + source)
    if (recorded.has(source)) errors.push('결정 중복: ' + source)
    if (decision === '장부' && !ledgerSources.has(source)) {
      errors.push('장부에 #' + issue + ' ' + source + ' 줄이 없습니다 (yellowLedger 설정과 파일 확인)')
    }
    recorded.add(source)
  }
  const missing = [...expected].filter((source) => !recorded.has(source))
  if (missing.length) errors.push('결정 빠짐(' + missing.length + '): ' + missing.join(', '))
  return { review, security, errors }
}

function main() {
  const [issue, ...rest] = process.argv.slice(2)
  if (!/^\d+$/.test(issue ?? '') || rest.length) throw new Error('사용법: node yellow-decisions.mjs <이슈번호>')
  const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim()
  const { scenariosDir, yellowLedger } = JSON.parse(readFileSync(join(root, '.claude/harness.json'), 'utf8'))
  if (!scenariosDir) throw new Error('.claude/harness.json에 scenariosDir이 없습니다')
  const doc = readFileSync(join(root, scenariosDir, 'issue-' + issue + '.md'), 'utf8')
  const { review, security, errors } = checkYellowDecisions(doc, issue, readYellowLedger(root, yellowLedger))
  console.log('이슈 #' + issue + ' · 코드 리뷰 🟡 ' + (review ?? 0) + ' · 보안 점검 🟡 ' + security)
  for (const error of errors) console.error(error)
  process.exitCode = errors.length ? 1 : 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    main()
  } catch (error) {
    console.error(error.message)
    process.exitCode = 2
  }
}
