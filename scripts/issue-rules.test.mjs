import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'

function fixture(t, script) {
  const cwd = mkdtempSync(join(tmpdir(), 'harness-rule-'))
  t.after(() => rmSync(cwd, { recursive: true }))
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
  const write = (file, contents) => {
    mkdirSync(join(cwd, dirname(file)), { recursive: true })
    writeFileSync(join(cwd, file), contents)
  }
  git('init', '-q', '-b', 'main')
  git('config', 'user.name', 'Harness Test')
  git('config', 'user.email', 'harness@example.test')
  git('config', 'commit.gpgsign', 'false')
  git('config', 'core.autocrlf', 'false')
  write('.claude/harness.json', JSON.stringify({ scenariosDir: 'scenarios', testGlobs: ['tests/*Test.java'] }))
  write('.gitignore', 'ignored/\n')
  write('src.txt', 'original\n')
  write('tests/unit/ExampleTest.java', 'original\n')
  git('add', '--all')
  git('commit', '-qm', 'test: add fixture')

  const cli = (...args) => {
    const cliPath = fileURLToPath(new URL(script, import.meta.url))
    const result = spawnSync(process.execPath, [cliPath, ...args], { cwd, encoding: 'utf8' })
    assert.ifError(result.error)
    return result
  }
  return { git, write, cli }
}

function scenarios(t) {
  const { write, cli } = fixture(t, './check-scenarios.mjs')
  write('scenarios/issue-4.md', [
    '## 테스트 시나리오',
    '- [ ] [정상] `f` — should work',
    '- [x] [경계] `f` — should reject an empty value',
    '## AC 검증',
    '- [ ] [예외] `f` — suggested test only',
  ].join('\n'))
  write('tests/unit/ExampleTest.java', [
    '@Test @DisplayName("should work") void works() {}',
    '@Test @DisplayName("should reject an empty value") void rejects() {}',
  ].join('\n'))
  return cli
}

test('수집 수 대조는 시나리오 절만 세고 러너가 놓친 테스트를 검출한다', (t) => {
  const cli = scenarios(t)
  assert.equal(cli('4', 'main').status, 0, 'Git diff에는 두 테스트 이름이 모두 있다')
  const passed = cli('4', '--collected', '2')
  assert.equal(passed.status, 0, passed.stderr)
  assert.match(passed.stdout, /시나리오 2.*수집한 테스트 2/)
  for (const count of ['0', '1', '3']) {
    const mismatch = cli('4', '--collected', count)
    assert.equal(mismatch.status, 1, mismatch.stderr)
    assert.match(mismatch.stdout, /시나리오 2.*개수 불일치/)
  }
})

test('수집 수가 없거나 정수가 아니면 대조 오류를 낸다', (t) => {
  const cli = scenarios(t)
  for (const args of [[], ['1.5'], ['-1'], ['1e2']]) {
    const error = cli('4', '--collected', ...args)
    assert.equal(error.status, 2)
    assert.match(error.stderr, /사용법:.*--collected/)
  }
})
