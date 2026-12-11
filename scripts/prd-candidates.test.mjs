import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const SCRIPT = fileURLToPath(new URL('./prd-candidates.mjs', import.meta.url))
const PRD = 'docs/prd.md'
const JAVA = 'backend/src/main/java/com/livestream/'
const SQL = 'backend/src/main/resources/db/migration/'

function fixture(t, prd) {
  const cwd = mkdtempSync(join(tmpdir(), 'harness-prd-'))
  t.after(() => rmSync(cwd, { recursive: true }))
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
  const write = (file, contents) => {
    mkdirSync(join(cwd, dirname(file)), { recursive: true })
    writeFileSync(join(cwd, file), contents)
  }
  const commit = () => {
    git('add', '--all')
    git('commit', '-qm', 'test: update fixture')
    return git('rev-parse', 'HEAD')
  }
  const cli = (...args) => {
    const result = spawnSync(process.execPath, [SCRIPT, '120', ...args], { cwd, encoding: 'utf8' })
    assert.ifError(result.error)
    return result
  }
  const candidates = (...args) => {
    const result = cli(...args, '--prd', PRD)
    assert.equal(result.status, 0, result.stderr)
    return JSON.parse(result.stdout)
  }
  git('init', '-q', '-b', 'main')
  git('config', 'user.name', 'Harness Test')
  git('config', 'user.email', 'harness@example.test')
  git('config', 'commit.gpgsign', 'false')
  git('config', 'core.autocrlf', 'false')
  git('config', 'core.hooksPath', join(cwd, 'no-hooks'))
  write(PRD, '## 기술 결정\n' + prd + '\n')
  write(JAVA + 'broadcast/Existing.java', 'package com.livestream.broadcast;\n')
  write('frontend/package.json', '{"name":"frontend","dependencies":{"react":"1"}}\n')
  write('backend/build.gradle.kts', 'dependencies {\n    implementation("old:library:1")\n}\n')
  return { git, write, commit, cli, candidates, base: commit() }
}

test('신규 마이그레이션, 매핑, 패키지, 최상위 폴더와 의존성의 PRD 언급을 찾는다', (t) => {
  const f = fixture(t, 'Room, SeatCount, display_name, IDX_ROOM, /api/rooms/{id}, /api/rooms/currently, @studio/chart, com.livestream.studio')
  const migration = SQL + 'V2__create_room.sql'
  const controller = JAVA + 'studio/RoomController.java'
  f.write(migration, [
    '-- CREATE TABLE ignored (id NUMBER);',
    'CREATE TABLE room (',
    '  seat_count NUMBER(10, 2),',
    "  display_name VARCHAR2(50) DEFAULT 'hello, world',",
    '  CONSTRAINT pk_room PRIMARY KEY (seat_count)',
    ');',
    'ALTER TABLE room ADD (flags NUMBER(10, 2), updated_at TIMESTAMP);',
    'CREATE UNIQUE INDEX idx_room ON room (LOWER(display_name));',
  ].join('\n'))
  f.write(controller, [
    '@RestController',
    '@RequestMapping(path = "/api/rooms")',
    'class RoomController {',
    '  static final String ROOM = "/{roomId}";',
    '  @GetMapping(value = ROOM, produces = "/not-a-route")',
    '  void room() {}',
    '  @GetMapping(path = {"/current", "/latest"})',
    '  void current() {}',
    '}',
  ].join('\n'))
  f.write('backend/src/test/java/com/livestream/test/TestController.java', '@GetMapping("/test")')
  f.write(JAVA + 'broadcast/More.java', 'package com.livestream.broadcast;\n')
  f.write('build/output/generated.java', 'generated')
  f.write('ops/compose.yml', 'services: {}')
  f.write('backend/build.gradle.kts', 'dependencies {\n    implementation("old:library:2")\n    implementation("example:analytics:1")\n}\n')
  f.write('frontend/package.json', '{"name":"frontend","dependencies":{"react":"2","@studio/chart":"1"},"scripts":{"chart":"chart"}}\n')
  f.commit()

  const candidates = f.candidates(f.base)
  const mentions = (kind) => Object.fromEntries(candidates.filter((candidate) => candidate.kind === kind)
    .map(({ name, inPrd }) => [name, inPrd]))
  assert.deepEqual(mentions('route'), {
    '/api/rooms/{roomId}': true,
    '/api/rooms/current': false,
    '/api/rooms/latest': false,
  })
  assert.deepEqual(mentions('dependency'), { 'example:analytics': false, '@studio/chart': true })
  assert.deepEqual(mentions('package'), { 'com.livestream.studio': true })
  assert.deepEqual(mentions('directory'), { ops: false })
  assert.deepEqual(candidates.filter((candidate) => candidate.kind === 'migration'), [{
    kind: 'migration',
    name: 'V2__create_room.sql',
    file: migration,
    tables: ['room'],
    columns: ['room.seat_count', 'room.display_name', 'room.flags', 'room.updated_at'],
    indexes: ['idx_room'],
    inPrd: false,
  }])
})

test('명시한 head와 반복한 PRD 경로로 이름을 대조한다', (t) => {
  const f = fixture(t, '기존 결정')
  const migration = SQL + 'V3__index.sql'
  f.write(migration, 'CREATE INDEX idx_broadcast_start ON broadcast (started_at);')
  f.write(SQL + 'V4__add_column.sql', 'ALTER TABLE broadcast ADD resumed_at TIMESTAMP;')
  f.write('docs/second.md', '색인 IDX_BROADCAST_START과 broadcast.RESUMED_AT 열')
  const head = f.commit()
  f.write('docs/second.md', '변경된 작업 트리')
  const result = f.cli(f.base, head, '--prd', PRD, '--prd', 'docs/second.md')
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout), [{
    kind: 'migration',
    name: 'V3__index.sql',
    file: migration,
    tables: [],
    columns: [],
    indexes: ['idx_broadcast_start'],
    inPrd: true,
  }, {
    kind: 'migration',
    name: 'V4__add_column.sql',
    file: SQL + 'V4__add_column.sql',
    tables: [],
    columns: ['broadcast.resumed_at'],
    indexes: [],
    inPrd: true,
  }])
})

test('이미 있는 매핑은 변수명만 바뀌거나 컨트롤러를 옮겨도 후보에 넣지 않는다', (t) => {
  const f = fixture(t, '기존 결정')
  const oldFile = JAVA + 'broadcast/OldController.java'
  f.write(oldFile, 'class OldController {\n  @GetMapping("/api/broadcasts/{id}")\n  void broadcast() {}\n}\n')
  const base = f.commit()
  f.write(oldFile, 'class OldController {}\n')
  f.write(JAVA + 'broadcast/NewController.java', 'class NewController {\n  @GetMapping("/api/broadcasts/{broadcastId}")\n  void broadcast() {}\n}\n')
  f.commit()
  assert.deepEqual(f.candidates(base), [])
})

test('변경이 없으면 빈 배열을 내고 세 점 diff는 공통 조상에서 비교한다', (t) => {
  const f = fixture(t, '기존 결정')
  assert.deepEqual(f.candidates(f.base), [])
  const file = JAVA + 'broadcast/BaseController.java'
  const contents = 'class BaseController {\n  @GetMapping("/base")\n  void base() {}\n}\n'
  f.git('switch', '-qc', 'base-only')
  f.write(file, contents)
  f.write('docs/base-only.md', 'base-only change')
  const base = f.commit()
  f.git('switch', '-q', 'main')
  f.write(file, contents)
  f.commit()
  assert.deepEqual(f.candidates(base), [{ kind: 'route', name: '/base', file, inPrd: false }])
})

test('head에 PRD 파일이 없으면 종료 코드 2를 낸다', (t) => {
  const f = fixture(t, '기존 결정')
  const result = f.cli(f.base, '--prd', 'docs/missing.md')
  assert.equal(result.status, 2)
  assert.equal(result.stdout, '')
  assert.match(result.stderr, /docs\/missing\.md/)
})
