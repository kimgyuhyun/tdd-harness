#!/usr/bin/env node
// security-review 8단계: node code-fingerprint.mjs
// create-pr 3단계: node code-fingerprint.mjs <기록한 해시>
// 현재 해시를 출력한다. 종료 코드: 계산 또는 일치 0, 불일치 1, 계산 오류 2.

import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, rmdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

try {
  const [expected, ...extra] = process.argv.slice(2)
  if (extra.length || (expected !== undefined && !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(expected))) {
    throw new Error('기록한 코드 지문은 Git 트리 해시 전체여야 한다')
  }

  const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim()
  const { scenariosDir } = JSON.parse(readFileSync(join(root, '.claude', 'harness.json'), 'utf8'))
  if (!scenariosDir) throw new Error('.claude/harness.json에 scenariosDir이 없다')

  const tempDir = mkdtempSync(join(tmpdir(), 'harness-code-fingerprint-'))
  const index = join(tempDir, 'index')
  try {
    const git = (...args) => execFileSync('git', args, {
      cwd: root, encoding: 'utf8', env: { ...process.env, GIT_INDEX_FILE: index },
    }).trim()

    git('add', '-A', '--', '.', `:(top,exclude,literal)${scenariosDir}`)
    const actual = git('write-tree')
    console.log(actual)
    if (expected !== undefined && actual !== expected) process.exitCode = 1
  } finally {
    rmSync(index, { force: true })
    rmdirSync(tempDir)
  }
} catch (error) {
  console.error(`코드 지문 확인 실패: ${error.message}`)
  process.exitCode = 2
}
