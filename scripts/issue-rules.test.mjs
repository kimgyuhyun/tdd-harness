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

test('Green에서 테스트 경로에 해당하지 않는 변경은 허용한다', (t) => {
  const { cli, write } = fixture(t, './check-green-tests.mjs')
  write('src.txt', 'changed\n')
  write('ignored/IgnoredTest.java', 'ignored\n')
  write('ExampleTest.java', 'different directory\n')
  const result = cli()
  assert.equal(result.status, 0, result.stderr)
})

test('Green은 스테이징한 수정, 스테이징하지 않은 삭제, 새 테스트를 모두 확인한다', (t) => {
  const { git, write, cli } = fixture(t, './check-green-tests.mjs')
  write('tests/unit/OtherTest.java', 'second test\n')
  git('add', '--all')
  git('commit', '-qm', 'test: add a second fixture')
  write('tests/unit/ExampleTest.java', 'changed\n')
  git('add', '--', 'tests/unit/ExampleTest.java')
  write('tests/unit/ExampleTest.java', 'original\n')
  git('rm', '-q', '--', 'tests/unit/OtherTest.java')
  git('restore', '--staged', '--', 'tests/unit/OtherTest.java')
  write('tests/unit/New Test.java', 'new\n')
  const result = cli()
  assert.equal(result.status, 1, result.stderr)
  assert.match(result.stdout, /tests\/unit\/ExampleTest\.java/)
  assert.match(result.stdout, /tests\/unit\/OtherTest\.java/)
  assert.match(result.stdout, /tests\/unit\/New Test\.java/)
})

test('Green은 설정 오류와 테스트 변경을 구분한다', (t) => {
  const { write, cli } = fixture(t, './check-green-tests.mjs')
  write('.claude/harness.json', 'broken json')
  const result = cli()
  assert.equal(result.status, 2)
  assert.match(result.stderr, /harness\.json/)
})
