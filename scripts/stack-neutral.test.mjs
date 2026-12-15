import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const stackNames = [
  'zod', 'pnpm', 'yarn', 'Prisma', 'PostgreSQL', 'Postgres', 'Oracle', 'MySQL',
  'Vitest', 'Jest', 'Playwright', 'Gradle', 'Maven', 'Spring', 'MyBatis', 'Flyway',
  'TypeScript', 'Next.js', 'NestJS', 'Express', 'React', 'npm',
]
const names = stackNames.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')
const stackNamePattern = new RegExp(`(?<![A-Za-z0-9])(?:${names})(?![A-Za-z0-9])`, 'gi')

const allowed = [
  {
    file: 'skills/e2e-write/SKILL.md',
    name: 'Playwright',
    reason: '스킬이 E2E 실행 도구와 API로 Playwright를 전제한다.',
  },
  {
    file: 'skills/security-review/SKILL.md',
    name: 'npm',
    reason: '여러 스택 예시',
  },
  {
    file: 'skills/tdd-auto-loop/codex.md',
    name: 'npm',
    reason: '이슈 135 근거(실제로 샌드박스 안에서 돌린 명령)와 {audit} 예시다.',
  },
  {
    file: 'skills/tdd-loop/codex.md',
    name: 'npm',
    reason: '이슈 135 근거(실제로 샌드박스 안에서 돌린 명령)와 {audit} 예시다.',
  },
  {
    file: 'skills/tdd-red/SKILL.md',
    name: 'Vitest',
    reason: '여러 스택 예시',
  },
  {
    file: 'skills/tdd-red/SKILL.md',
    name: 'Spring',
    reason: '테스트 파일 하나를 따로 실행할 때 걸리는 시간의 스택 전제다.',
  },
  {
    file: 'skills/tdd-red/SKILL.md',
    name: 'Gradle',
    reason: '파일당 70~100초가 걸린 실행의 빌드 도구다.',
  },
  {
    file: 'skills/tdd-red/SKILL.md',
    name: 'Oracle',
    reason: '파일당 실행 시간 대부분을 차지한 컨테이너 기동의 대상이다.',
  },
]

const root = fileURLToPath(new URL('../', import.meta.url))
const files = ['skills', 'agents'].flatMap((dir) =>
  readdirSync(join(root, dir), { recursive: dir === 'skills', withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
    .map((entry) => join(entry.parentPath, entry.name)))

test('스킬·agent 문서의 스택 이름에는 유효한 허용 항목이 필요하다', () => {
  const key = (file, name) => `${file}:${name.toLowerCase()}`
  const allowedKeys = new Set(allowed.map(({ file, name }) => key(file, name)))
  const seen = new Set()
  const problems = []

  for (const path of files.sort()) {
    const file = relative(root, path).split(sep).join('/')
    const lines = readFileSync(path, 'utf8').split(/\r?\n/)

    for (const [index, line] of lines.entries()) {
      for (const [name] of line.matchAll(stackNamePattern)) {
        const entry = key(file, name)
        seen.add(entry)
        if (!allowedKeys.has(entry)) {
          problems.push(`${file}:${index + 1} [${name}] ${line.trim()}`)
        }
      }
    }
  }

  for (const { file, name, reason } of allowed) {
    if (!reason?.trim()) problems.push(`${file} [${name}] 허용 이유가 비어 있음`)
    if (!seen.has(key(file, name))) problems.push(`${file} [${name}] 더 이상 등장하지 않는 허용 항목`)
  }

  assert.equal(problems.length, 0, problems.join('\n'))
})
