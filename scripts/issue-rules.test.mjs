import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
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

test('코드 지문은 스테이지와 무관하며 시나리오와 무시 경로는 제외한다', (t) => {
  const { git, write, cli } = fixture(t, './code-fingerprint.mjs')
  const original = git('rev-parse', 'HEAD^{tree}')
  write('scenarios/issue-4.md', '보안 점검 기록\n')
  write('ignored/report.txt', 'ignored\n')
  assert.equal(cli().stdout.trim(), original)
  git('add', '--', 'scenarios/issue-4.md')
  git('commit', '-qm', 'docs: record verification')
  assert.equal(cli().stdout.trim(), original, '추적된 시나리오도 제외한다')
  write('src.txt', 'staged\n')
  git('add', '--', 'src.txt')
  write('src.txt', 'original\n')
  const before = git('diff', '--cached')
  assert.equal(cli(original).status, 0, '실제 인덱스 대신 작업 트리를 본다')
  assert.equal(git('diff', '--cached'), before, '실제 인덱스 보존')
  write('new code.txt', 'new source\n')
  const changed = cli(original)
  assert.equal(changed.status, 1, changed.stderr)
  assert.notEqual(changed.stdout.trim(), original)
  git('add', '--all')
  git('commit', '-qm', 'feat: add code')
  assert.equal(cli(changed.stdout.trim()).status, 0, '검증한 코드의 커밋은 지문을 바꾸지 않는다')
})

// Codex 샌드박스에서는 .git이 읽기 전용이다. 지문 계산이 저장소의 객체 폴더에 쓰면
// 샌드박스 밖 실행과 자동 검토가 하나 더 든다. 객체 파일의 수와 수정 시각이 그대로인지 본다.
test('코드 지문은 저장소의 객체 폴더에 쓰지 않고 임시 폴더를 남기지 않는다', (t) => {
  const { git, write } = fixture(t, './code-fingerprint.mjs')
  const cwd = git('rev-parse', '--show-toplevel')
  const objects = git('rev-parse', '--path-format=absolute', '--git-path', 'objects')
  const snapshot = () => readdirSync(objects, { recursive: true })
    .map((file) => join(objects, file))
    .filter((file) => statSync(file).isFile())
    .map((file) => `${file} ${statSync(file).mtimeMs}`)
    .sort()
  const temp = mkdtempSync(join(tmpdir(), 'harness-fingerprint-temp-'))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  write('new code.txt', 'new source\n')
  const before = snapshot()
  const result = spawnSync(process.execPath, [fileURLToPath(new URL('./code-fingerprint.mjs', import.meta.url))], {
    cwd, encoding: 'utf8', env: { ...process.env, TEMP: temp, TMP: temp, TMPDIR: temp },
  })
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(snapshot(), before, '저장소 객체 폴더가 바뀌었다')
  assert.deepEqual(readdirSync(temp), [], '임시 폴더가 남았다')
  git('add', '--all')
  git('commit', '-qm', 'feat: add code')
  assert.equal(result.stdout.trim(), git('rev-parse', 'HEAD^{tree}'), '지문은 커밋한 트리와 같다')
})

test('코드 지문이 유효한 해시가 아니면 불일치와 구분한다', (t) => {
  const { cli } = fixture(t, './code-fingerprint.mjs')
  const result = cli('unavailable')
  assert.equal(result.status, 2)
  assert.match(result.stderr, /지문/)
})

test('PR 사전 점검은 설정의 기본 브랜치를 먼저 판정한다', (t) => {
  const { git, write, cli } = fixture(t, './check-pr-ready.mjs')
  git('branch', '-m', 'trunk')
  write('.claude/harness.json', JSON.stringify({ baseBranch: 'trunk' }))
  write('untracked.txt', 'pending\n')
  const onBase = cli()
  assert.equal(onBase.status, 1, onBase.stderr)
  assert.match(onBase.stdout, /^base_branch: trunk/)
  git('switch', '-qc', 'feat/example')
  const dirty = cli()
  assert.equal(dirty.status, 1, dirty.stderr)
  assert.match(dirty.stdout, /^dirty_worktree/)
  assert.match(dirty.stdout, /untracked\.txt/)
  git('add', '--all')
  git('commit', '-qm', 'feat: finish fixture')
  assert.equal(cli().status, 0)
})

test('PR 사전 점검은 baseBranch가 없으면 main을 쓴다', (t) => {
  const { cli } = fixture(t, './check-pr-ready.mjs')
  const result = cli()
  assert.equal(result.status, 1)
  assert.match(result.stdout, /^base_branch: main/)
})
