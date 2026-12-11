#!/usr/bin/env node
// create-pr 시작 전 점검. 종료 코드: 진행 가능 0, 중단 조건 1, 대조 오류 2.

import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

try {
  const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim()
  const git = (...args) => execFileSync('git', args, {
    cwd: root, encoding: 'utf8', maxBuffer: 64e6,
  })
  const cfg = JSON.parse(readFileSync(join(root, '.claude', 'harness.json'), 'utf8'))
  const base = cfg.baseBranch || 'main'
  if (git('branch', '--show-current').trim() === base) {
    console.log(`base_branch: ${base}`)
    process.exit(1)
  }

  const status = git('status', '--porcelain').trimEnd()
  if (status) {
    console.log(`dirty_worktree\n${status}`)
    process.exitCode = 1
  }
} catch (error) {
  console.error(`PR 사전 점검 실패: ${error.message}`)
  process.exitCode = 2
}
