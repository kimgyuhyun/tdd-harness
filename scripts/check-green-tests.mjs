#!/usr/bin/env node
// Green 7단계: 프로젝트 루트의 HEAD(커밋한 Red)와 현재 테스트 파일을 비교한다.
// 종료 코드: 변경 없음 0, 테스트 파일 변경 1, 대조 오류 2.

import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

try {
  const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim()
  const { testGlobs } = JSON.parse(readFileSync(join(root, '.claude', 'harness.json'), 'utf8'))
  const paths = [].concat(testGlobs?.length ? testGlobs : ['*.test.ts', '*.test.tsx'])
  const gitFiles = (...args) => execFileSync('git', [...args, '-z', '--', ...paths], {
    cwd: root, encoding: 'utf8', maxBuffer: 64e6,
  }).split('\0').filter(Boolean)

  const changed = new Set([
    ...gitFiles('diff', '--name-only', '--no-renames', 'HEAD'),
    ...gitFiles('diff', '--name-only', '--no-renames', '--cached', 'HEAD'),
    ...gitFiles('ls-files', '--others', '--exclude-standard'),
  ])
  if (changed.size) {
    console.log('Green에서 바뀐 테스트 파일:')
    for (const path of changed) console.log(path)
    process.exitCode = 1
  }
} catch (error) {
  console.error(`Green 테스트 대조 실패 (git 또는 .claude/harness.json): ${error.message}`)
  process.exitCode = 2
}
