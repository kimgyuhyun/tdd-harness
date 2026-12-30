// hooks/require-review.mjs — 리뷰를 안 한 브랜치의 PR 생성만 막는지 본다.
// 실행: node --test scripts/require-review.test.mjs

import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, beforeEach, test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HOOK = fileURLToPath(new URL('../hooks/require-review.mjs', import.meta.url))
let tmp, repo, other, data

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' })
const slash = (p) => p.replaceAll('\\', '/')

function makeRepo(name) {
  const dir = join(tmp, name)
  mkdirSync(join(dir, '.claude'), { recursive: true })
  writeFileSync(join(dir, '.claude', 'harness.json'), '{"baseBranch":"main"}')
  git(dir, 'init', '-q', '-b', 'main')
  git(dir, 'add', '-A')
  git(dir, 'commit', '-q', '-m', 'base')
  for (const [branch, file] of [['feat/issue-1', 'a.java'], ['feat/issue-12', 'b.java'], ['docs/only', 'guide.md'], ['docs/mixed', 'c.java']]) {
    git(dir, 'switch', '-q', '-c', branch, 'main')
    writeFileSync(join(dir, file), 'x')
    if (branch === 'docs/mixed') writeFileSync(join(dir, 'guide.md'), 'x')
    git(dir, 'add', '-A')
    git(dir, 'commit', '-q', '-m', branch)
  }
  git(dir, 'switch', '-q', 'feat/issue-1')
  return dir
}

function hook(input) {
  const r = spawnSync('node', [HOOK], {
    input: typeof input === 'string' ? input : JSON.stringify(input),
    encoding: 'utf8', env: { ...process.env, CLAUDE_PLUGIN_DATA: data },
  })
  assert.equal(r.status, 0, r.stderr)
  return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput : null
}

const pr = (command, cwd = repo, tool_name = 'Bash') =>
  hook({ hook_event_name: 'PreToolUse', tool_name, cwd, tool_input: { command } })
const denied = (out) => assert.equal(out?.permissionDecision, 'deny')
const passed = (out) => assert.equal(out, null)

function reviewed(prompt, { cwd = repo, agent_type = 'harness:code-reviewer' } = {}) {
  const log = join(tmp, `agent-${Math.random()}.jsonl`)
  writeFileSync(log, [
    { type: 'attachment' },
    { type: 'user', message: { role: 'user', content: prompt } },
    { type: 'assistant', message: { content: [] } },
  ].map((l) => JSON.stringify(l)).join('\n'))
  hook({ hook_event_name: 'SubagentStop', agent_type, agent_transcript_path: log, cwd })
}

// Codex 는 입력에 turn_id 가 있다. 명령을 실행한 폴더(workdir)는 알려 주지 않는다.
const codexPr = (command, cwd = repo) =>
  hook({ hook_event_name: 'PreToolUse', turn_id: 't', tool_name: 'Bash', cwd, tool_input: { command } })

// Codex 는 리뷰어가 받은 요청문을 암호화해 남긴다. 리뷰어가 친 명령과 그 폴더는 그대로 남는다.
function codexReviewed(commands, { cwd = repo, agent_type = 'code-reviewer', path } = {}) {
  const log = join(tmp, `rollout-${Math.random()}.jsonl`)
  writeFileSync(log, [
    { type: 'session_meta', payload: { cwd } },
    { type: 'response_item', payload: { type: 'agent_message', content: [{ type: 'encrypted_content' }] } },
    ...commands.map(([command, dir]) => ({
      type: 'event_msg',
      payload: { type: 'item_completed', item: { type: 'CommandExecution', command: ['pwsh.exe', '-Command', command], cwd: pathToFileURL(dir).href } },
    })),
  ].map((l) => JSON.stringify(l)).join('\n'))
  const r = spawnSync('node', [HOOK], {
    input: JSON.stringify({ hook_event_name: 'SubagentStop', turn_id: 't', agent_type, agent_transcript_path: path === undefined ? log : path, cwd }),
    encoding: 'utf8', env: { ...process.env, CLAUDE_PLUGIN_DATA: data },
  })
  assert.equal(r.status, 0, r.stderr)
  return r.stdout ? JSON.parse(r.stdout) : null
}

before(() => {
  tmp = mkdtempSync(join(tmpdir(), 'require-review-'))
  repo = makeRepo('shop')
  other = makeRepo('blog')
})
beforeEach(() => { data = mkdtempSync(join(tmp, 'data-')) })
after(() => rmSync(tmp, { recursive: true, force: true }))

test('리뷰 기록이 없으면 막고, 할 일을 알려 준다', () => {
  const out = pr('gh pr create --base main --title "x" --body-file b.md')
  denied(out)
  assert.match(out.permissionDecisionReason, /harness:code-reviewer/)
  assert.match(out.permissionDecisionReason, /feat\/issue-1\b/)
})

test('harness.json이 없는 저장소에는 /code-review를 안내한다', () => {
  const dir = join(tmp, 'plain')
  mkdirSync(dir)
  git(dir, 'init', '-q', '-b', 'feat/x')
  writeFileSync(join(dir, 'a.js'), '1')
  git(dir, 'add', '-A')
  git(dir, 'commit', '-q', '-m', 'x')
  const out = pr('gh pr create', dir)
  denied(out)
  assert.match(out.permissionDecisionReason, /code-review 스킬/)
})

test('그 브랜치를 리뷰했으면 통과한다', () => {
  reviewed('저장소 C:/shop, 브랜치 feat/issue-1, base main 을 리뷰하라.')
  passed(pr('git push -u origin feat/issue-1 && gh pr create --base main'))
})

test('다른 브랜치를 리뷰한 기록으로는 통과하지 않는다', () => {
  reviewed('브랜치 feat/issue-12, base main 을 리뷰하라.')
  denied(pr('gh pr create --head feat/issue-1'))
  passed(pr('gh pr create --head feat/issue-12'))
})

test('다른 저장소의 이름이 같은 브랜치를 리뷰한 기록으로는 통과하지 않는다', () => {
  reviewed('브랜치 feat/issue-1 을 리뷰하라.', { cwd: other })
  denied(pr('gh pr create'))
})

test('다른 저장소 세션에서 띄운 리뷰라도 대상 저장소를 적었으면 통과한다', () => {
  reviewed(`저장소 ${slash(repo)}, 브랜치 feat/issue-1 을 리뷰하라.`, { cwd: other })
  passed(pr(`cd ${slash(repo)} && gh pr create`, other))
  denied(pr(`cd ${slash(repo)} && gh pr create --head feat/issue-12`, other))
})

test('리뷰어가 아닌 에이전트가 끝난 것은 리뷰로 치지 않는다', () => {
  reviewed('브랜치 feat/issue-1', { agent_type: 'Explore' })
  denied(pr('gh pr create'))
})

test('대화 파일이 없는 실행에서는 끝난 에이전트의 결과로 기록하고, 띄우기만 한 것은 세지 않는다', () => {
  const agent = (status) => hook({
    hook_event_name: 'PostToolUse', tool_name: 'Agent', cwd: repo, tool_response: { status },
    tool_input: { subagent_type: 'harness:code-reviewer', prompt: '브랜치 feat/issue-1 을 리뷰하라.' },
  })
  passed(hook({ hook_event_name: 'SubagentStop', agent_type: 'harness:code-reviewer', agent_transcript_path: join(tmp, '없음.jsonl'), cwd: repo }))
  agent('async_launched')
  denied(pr('gh pr create'))
  agent('completed')
  passed(pr('gh pr create'))
})

test('/code-review는 Claude가 불러도 사용자가 쳐도 리뷰로 친다', () => {
  hook({ hook_event_name: 'PostToolUse', tool_name: 'Skill', cwd: repo, tool_input: { skill: 'code-review' } })
  passed(pr('gh pr create'))
  data = mkdtempSync(join(tmp, 'data-'))
  hook({ hook_event_name: 'UserPromptExpansion', command_name: 'code-review', command_args: '', cwd: repo })
  passed(pr('gh pr create'))
})

test('다른 스킬은 리뷰로 치지 않는다', () => {
  hook({ hook_event_name: 'PostToolUse', tool_name: 'Skill', cwd: repo, tool_input: { skill: 'simplify' } })
  denied(pr('gh pr create'))
})

test('문서만 바뀐 브랜치는 리뷰 없이 통과한다', () => {
  passed(pr('gh pr create --head docs/only --base main'))
  denied(pr('gh pr create --head docs/mixed --base main'))
})

test('사용자가 생략하라고 한 표시가 있으면 통과하고, PR 제목이나 본문 속 글자는 표시로 보지 않는다', () => {
  passed(pr('gh pr create --title "x" # no-review: 사용자가 생략하라고 함'))
  denied(pr('gh pr create --title "x # no-review: y"'))
  denied(pr("cat > b.md <<'E'\n# no-review: y\nE\ngh pr create --body-file b.md"))
})

test('감싸거나 다른 셸로 불러도 PR 생성을 알아본다', () => {
  denied(pr('url=$(gh pr create --title "x y")'))
  denied(pr('GH_TOKEN=a gh -R me/shop pr new'))
  denied(pr('gh pr create `\n  --base main', repo, 'PowerShell'))
  denied(pr('"C:/Program Files/GitHub CLI/gh.exe" pr create'))
})

test('PR 생성이 아닌 명령은 건드리지 않는다', () => {
  for (const c of ['gh pr view 1', 'gh pr create --help', 'git commit -m "docs: gh pr create 설명"',
    "cat > a.md <<'E'\ngh pr create\nE", 'ls']) passed(pr(c))
})

test('브랜치를 알 수 없는 명령은 막고 다시 쓰는 법을 알려 준다', () => {
  reviewed('브랜치 feat/issue-1 을 리뷰하라.')
  assert.match(pr('cd "$S/wt" && gh pr create').permissionDecisionReason, /cd/)
  assert.match(pr('cd "$(find . -name wt)" && gh pr create').permissionDecisionReason, /cd/)
  assert.match(pr('git switch feat/issue-12 && gh pr create').permissionDecisionReason, /--head/)
  assert.match(pr('gh pr create --head "$B"').permissionDecisionReason, /--head/)
})

test('워크트리에서 올리는 PR은 그 워크트리의 브랜치로 판단한다', () => {
  const wt = join(tmp, 'wt')
  git(repo, 'worktree', 'add', '-q', wt, 'feat/issue-12')
  reviewed('브랜치 feat/issue-1 을 리뷰하라.')
  denied(pr(`cd ${slash(wt)} && gh pr create`))
  reviewed('브랜치 feat/issue-12 를 리뷰하라.')
  passed(pr(`cd ${slash(wt)} && gh pr create`))
})

test('공백이 든 폴더로 옮겨 올리는 PR도 그 저장소로 판단한다', () => {
  const dir = makeRepo('my shop')
  denied(pr(`cd "${slash(dir)}" && gh pr create`))
  reviewed('브랜치 feat/issue-1 을 리뷰하라.', { cwd: dir })
  passed(pr(`cd "${slash(dir)}" && gh pr create`))
})

test('30일이 지난 기록은 세지 않는다', () => {
  reviewed('브랜치 feat/issue-1')
  const f = join(data, 'reviews.jsonl')
  const rec = JSON.parse(readFileSync(f, 'utf8'))
  writeFileSync(f, JSON.stringify({ ...rec, at: Date.now() - 31 * 86400e3 }) + '\n')
  denied(pr('gh pr create'))
})

test('기록 파일에 깨진 줄이 있어도 나머지 기록을 읽는다', () => {
  appendFileSync(join(data, 'reviews.jsonl'), '{깨짐\n')
  reviewed('브랜치 feat/issue-1')
  passed(pr('gh pr create'))
})

test('git 저장소가 아니거나 입력이 깨졌으면 막지 않는다', () => {
  passed(pr('gh pr create', tmp))
  passed(hook('{'))
  passed(hook(''))
})

test('Codex 리뷰는 리뷰어가 git diff 를 실행한 폴더의 브랜치로 기록한다', () => {
  denied(codexPr('gh pr create --head feat/issue-1'))
  assert.equal(codexReviewed([['git status -sb; git diff main...HEAD --stat', repo]]), null)
  passed(codexPr('gh pr create --head feat/issue-1'))
  denied(codexPr('gh pr create --head feat/issue-12'))
})

test('Codex 세션 폴더가 아니라 리뷰한 워크트리의 브랜치를 기록한다', () => {
  const wt = join(tmp, 'codex wt')
  git(repo, 'worktree', 'add', '-q', '-b', 'feat/codex-wt', wt, 'feat/issue-12')
  codexReviewed([['git status', repo], ['git diff main...HEAD', wt]])
  passed(codexPr('gh pr create --head feat/codex-wt'))
  denied(codexPr('gh pr create --head feat/issue-1'))
})

test('Codex 리뷰어가 HEAD 대신 브랜치나 커밋을 적은 diff 도 알아본다', () => {
  codexReviewed([['git diff main...feat/issue-12 -- src', repo]])
  passed(codexPr('gh pr create --head feat/issue-12'))
  denied(codexPr('gh pr create --head feat/issue-1'))
  const sha = git(repo, 'rev-parse', '--short', 'HEAD').trim()
  codexReviewed([[`git diff main..${sha}`, repo]])
  passed(codexPr('gh pr create --head feat/issue-1'))
})

test('Codex 리뷰를 기록하지 못하면 화면에 알린다', () => {
  assert.match(codexReviewed([['git status', repo]]).systemMessage, /기록하지 못/)
  assert.match(codexReviewed([], { path: null }).systemMessage, /기록하지 못/)
  denied(codexPr('gh pr create --head feat/issue-1'))
})

test('Codex에서 리뷰어가 아닌 에이전트의 diff 는 세지 않는다', () => {
  codexReviewed([['git diff main...HEAD', repo]], { agent_type: 'worker' })
  denied(codexPr('gh pr create --head feat/issue-1'))
})

test('Codex에서는 --head 를 적게 하고, 막을 때 Codex에서 리뷰하는 방법을 알려 준다', () => {
  codexReviewed([['git diff main...HEAD', repo]])
  assert.match(codexPr('gh pr create').permissionDecisionReason, /--head/)
  const reason = codexPr('gh pr create --head feat/issue-12').permissionDecisionReason
  assert.match(reason, /spawn_agent/)
  assert.doesNotMatch(reason, /Agent 도구|code-review 스킬/)
})

test('Claude에서 한 리뷰와 Codex에서 한 리뷰를 서로 인정한다', () => {
  codexReviewed([['git diff main...HEAD', repo]])
  passed(pr('gh pr create'))
  reviewed('브랜치 feat/issue-12 를 리뷰하라.')
  passed(codexPr('gh pr create --head feat/issue-12'))
})
