// 하네스를 링크 경로(예: ~/.claude/skills/harness)로 불러도 CLI가 실제로 실행되는지 확인한다.
// 직접 실행인지 판별하는 줄이 틀리면 스크립트는 아무 일도 하지 않고 종료 코드 0으로 끝나, 부른 쪽이 통과로 읽는다.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../', import.meta.url))
const GUARDED = ['scripts', 'skills']
  .flatMap((dir) => readdirSync(join(ROOT, dir), { recursive: true }).map((file) => join(dir, file)))
  .filter((file) => file.endsWith('.mjs') && !file.endsWith('.test.mjs'))
  .filter((file) => /if \(.*import\.meta\.url ===/.test(readFileSync(join(ROOT, file), 'utf8')))

function run(root, file) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [join(root, file), '--no-such-option'], { cwd: ROOT, encoding: 'utf8' })
  return { status, output: stdout + stderr }
}

test('직접 실행을 판별하는 스크립트를 찾는다', () => {
  assert.ok(GUARDED.length > 0)
})

for (const file of GUARDED) {
  test(`${file}은 링크 경로로 불러도 실제 경로와 똑같이 실행된다`, (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-link-'))
    const link = join(dir, 'harness')
    symlinkSync(ROOT, link, 'junction')
    t.after(() => {
      unlinkSync(link)
      rmSync(dir, { recursive: true })
    })
    const direct = run(ROOT, file)
    assert.notEqual(direct.output, '')
    assert.deepEqual(run(link, file), direct)
  })
}
