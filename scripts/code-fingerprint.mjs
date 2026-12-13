#!/usr/bin/env node
// security-review 8단계: node code-fingerprint.mjs
// create-pr 3단계: node code-fingerprint.mjs <기록한 해시>
// 현재 해시를 출력한다. 종료 코드: 계산 또는 일치 0, 불일치 1, 계산 오류 2.

import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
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
  // 객체도 임시 폴더에만 쓴다. Codex 샌드박스에서는 .git이 읽기 전용이고, 저장소 객체 폴더를
  // 대체 경로(GIT_ALTERNATE_OBJECT_DIRECTORIES)로 붙이면 git이 이미 있는 객체의 수정 시각을 갱신한다.
  const objects = join(tempDir, 'objects')
  mkdirSync(objects)
  try {
    const git = (...args) => execFileSync('git', args, {
      cwd: root, encoding: 'utf8', env: { ...process.env, GIT_INDEX_FILE: index, GIT_OBJECT_DIRECTORY: objects },
    }).trim()

    git('add', '-A', '--', '.', `:(top,exclude,literal)${scenariosDir}`)
    const actual = git('write-tree')
    console.log(actual)
    if (expected !== undefined && actual !== expected) process.exitCode = 1
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }
} catch (error) {
  console.error(`코드 지문 확인 실패: ${error.message}`)
  process.exitCode = 2
}
