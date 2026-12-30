#!/usr/bin/env node
// 코드 리뷰를 안 한 브랜치의 PR 생성(gh pr create)을 막는다. 리뷰 결과가 아니라 리뷰를 했는지만 본다.
//
// 기록 — 아래가 일어나면 reviews.jsonl 에 한 줄 남긴다.
//   SubagentStop         code-reviewer 에이전트가 끝났다. 어느 브랜치인지는 에이전트가 받은 프롬프트에서 찾는다
//                        (세션이 있는 브랜치와 리뷰한 브랜치가 다를 수 있다).
//   PostToolUse(Agent)   위와 같다. 대화를 저장하지 않는 실행(--no-session-persistence)에는 에이전트의 대화
//                        파일이 없어, 끝난 결과와 함께 오는 프롬프트를 쓴다
//   PostToolUse(Skill)   Claude 가 /code-review 를 불렀다
//   UserPromptExpansion  사용자가 /code-review 를 쳤다
// 스킬은 끝나는 때를 알 수 없어 부른 것을 리뷰로 친다.
//
// Codex — 같은 파일을 ~/.codex/hooks.json 에 건다. 입력에 turn_id 가 있으면 Codex 다. 기록은 Claude 와 같이 쓴다.
//   에이전트가 받은 프롬프트가 암호화되어 남으므로, 리뷰어가 git diff A...B 를 실행한 폴더와 B 로 브랜치를 안다.
//   PR 명령을 실행하는 폴더는 훅에 오지 않으므로 --head 를 적게 한다.
//   대화 기록의 형식은 Codex 가 바꿀 수 있다. 브랜치를 못 찾으면 화면에 알린다.
//
// 판정 — PreToolUse(Bash|PowerShell) 에서 PR 생성 명령을 찾고, 그 브랜치의 기록이 있으면 통과시킨다.
//   문서만 바뀐 PR 과 "# no-review: 이유" 주석이 붙은 명령도 통과한다.
//   브랜치를 명령에서 알아낼 수 없으면 막고, 알 수 있게 다시 쓰라고 한다.
//   훅 자체가 실패하면(git 없음 등) 막지 않고 화면에 알린다.

import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decompose } from './shell-segments.mjs';

const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000; // 같은 브랜치 이름을 한참 뒤에 다시 쓴 경우를 거른다
const REVIEWER = /(?:^|:)code-reviewer$/;
const REVIEW_SKILL = /(?:^|:)code-review$/;
const CREATE_PR = /(?:^|[\s\\/(])gh(?:\.exe)?(?:\s+(?:-R|--repo)[\s=]\S+)*\s+pr\s+(?:create|new)(?=[\s)]|$)/i;
const SKIP = /\s#\s*no-review:\s*\S/;
const DOC = /^docs\/|\.(?:md|txt|rst|adoc)$/i;

const git = (cwd, ...args) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();

function tryGit(cwd, ...args) {
  try {
    return git(cwd, ...args);
  } catch {
    return null;
  }
}

function repoOf(cwd) {
  const common = tryGit(cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir');
  if (!common) return null;
  return { id: common.toLowerCase(), root: git(cwd, 'rev-parse', '--show-toplevel'), main: dirname(common), branch: git(cwd, 'branch', '--show-current') };
}

/** 이름이 통째로 나오는지 본다. feat/issue-1 을 feat/issue-12 에서 찾지 않는다. */
function mentions(text, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![\\w.-])${escaped}(?![\\w-]|[./]\\w)`, 'i').test(text);
}

// ===== 기록 =====

// Claude Code 는 이 폴더를 환경 변수로 준다. Codex 에는 없어서 같은 폴더를 직접 적는다.
const STORE_DIR = process.env.CLAUDE_PLUGIN_DATA || join(homedir(), '.claude', 'plugins', 'data', 'harness-skills-dir');
const STORE = join(STORE_DIR, 'reviews.jsonl');

function save(rec) {
  mkdirSync(STORE_DIR, { recursive: true });
  appendFileSync(STORE, `${JSON.stringify({ at: Date.now(), ...rec })}\n`);
}

function promptOf(transcript) {
  for (const line of readFileSync(transcript, 'utf8').split('\n')) {
    if (!line) continue;
    const entry = JSON.parse(line);
    if (entry.type !== 'user') continue;
    const { content } = entry.message;
    return typeof content === 'string' ? content : content.map((c) => c.text || '').join('\n');
  }
  return '';
}

function record(cwd, text, { onCurrentBranch }) {
  const repo = repoOf(cwd);
  save({ repo: repo?.id, branch: onCurrentBranch ? repo?.branch : undefined, text: text.slice(0, 4000) });
}

const DIFF_RANGE = /\bgit\b[^\n;|&]*?\sdiff\s[^\n;|&]*?\.{2,3}([\w./-]+)/g;

function recordCodex(transcript) {
  const found = new Map();
  for (const line of transcript ? readFileSync(transcript, 'utf8').split('\n') : []) {
    if (!line.includes('"CommandExecution"')) continue;
    const { item } = JSON.parse(line).payload;
    for (const [, to] of [item.command].flat().join(' ').matchAll(DIFF_RANGE)) {
      const repo = repoOf(fileURLToPath(item.cwd));
      if (!repo) continue;
      const named = to !== 'HEAD' && tryGit(repo.root, 'rev-parse', '--verify', '--quiet', `refs/heads/${to}`);
      const branch = named ? to : repo.branch; // HEAD 나 커밋이면 그 폴더에 있는 브랜치다
      if (branch) found.set(`${repo.id} ${branch}`, { repo: repo.id, branch, text: '' });
    }
  }
  for (const rec of found.values()) save(rec);
  if (!found.size) warn('Codex 리뷰가 끝났지만 어느 브랜치인지 찾지 못해 기록하지 못했습니다. 리뷰어가 git diff A...B 를 실행했는지 확인하세요.');
}

function readRecords() {
  if (!existsSync(STORE)) return [];
  return readFileSync(STORE, 'utf8').split('\n').flatMap((line) => {
    try {
      const rec = JSON.parse(line);
      return Date.now() - rec.at < MAX_AGE_MS ? [rec] : [];
    } catch {
      return []; // 빈 줄이거나 쓰다 만 줄
    }
  });
}

function isReviewed(repo, branch) {
  return readRecords().some((rec) => {
    const named = mentions(rec.text, branch);
    if (rec.repo === repo.id) return named || (rec.branch !== undefined && rec.branch === branch);
    return named && [repo.main, repo.root].some((dir) => mentions(rec.text, basename(dir)));
  });
}

// ===== 판정 =====

const warn = (message) => process.stdout.write(JSON.stringify({ systemMessage: message }));

function deny(reason) {
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason },
  }));
}

// decompose 는 공백이 든 따옴표 인자를 지운다. cd 경로는 남도록 공백을 다른 글자로 바꿔 두고 toPath 에서 되돌린다.
const SPACE = '\u0001';
const keepCdSpaces = (command) =>
  command.replace(/(?<![\w-])(?:cd|pushd|Set-Location)\s+(["'])[^"'\n]*\1/gi, (m) => m.replace(/(["']).*/, (q) => q.replaceAll(' ', SPACE)));

/** Git Bash 의 /c/… 와 ~ 를 Node 가 여는 경로로 바꾼다. */
const toPath = (p) => p.replaceAll(SPACE, ' ').replace(/^\/([a-z])(?=\/|$)/i, '$1:').replace(/^~(?=[\\/]|$)/, () => homedir());

/** PR 생성 앞의 cd 를 따라간 폴더. 변수가 있거나 없는 폴더면 null 이다. */
function targetDir(cwd, before) {
  let dir = cwd;
  for (const seg of before) {
    const cd = /^(?:cd|pushd|Set-Location)(?:\s+(?:-(?:Literal)?Path\s+)?(\S+))?\s*$/i.exec(seg);
    if (!cd) continue;
    if (!cd[1] || /[$`]/.test(cd[1])) return null;
    dir = resolve(dir, toPath(cd[1]));
    if (!existsSync(dir)) return null;
  }
  return dir;
}

function onlyDocs(repo, base, branch) {
  const ref = (name) => [`origin/${name}`, name].find((r) => tryGit(repo.root, 'rev-parse', '--verify', '--quiet', `${r}^{commit}`));
  const from = ref(base);
  const to = tryGit(repo.root, 'rev-parse', '--verify', '--quiet', `${branch}^{commit}`) ?? ref(branch);
  if (!from || !to) return false;
  const files = git(repo.root, 'diff', '--name-only', '--no-renames', '-z', `${from}...${to}`).split('\0').filter(Boolean);
  return files.length > 0 && files.every((f) => DOC.test(f));
}

function baseOf(repo, segment, hasHarness) {
  const flag = /\s(?:--base|-B)[\s=]+([^\s)]+)/.exec(segment);
  if (flag) return flag[1];
  const configured = hasHarness && JSON.parse(readFileSync(join(repo.root, '.claude', 'harness.json'), 'utf8').replace(/^\uFEFF/, '')).baseBranch;
  return configured || tryGit(repo.root, 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD')?.replace(/^origin\//, '') || 'main';
}

function checkPr(input) {
  const inCodex = 'turn_id' in input;
  const segments = decompose(keepCdSpaces(input.tool_input?.command || ''));
  const at = segments.findIndex((s) => CREATE_PR.test(s) && !/\s--help\b/.test(s));
  if (at < 0) return;
  const segment = segments[at];
  if (SKIP.test(segment)) return;

  const before = segments.slice(0, at);
  const dir = targetDir(input.cwd || process.cwd(), before);
  if (!dir) {
    deny('PR을 올릴 폴더를 알 수 없어 리뷰했는지 확인하지 못했습니다. cd 경로를 변수나 $(…) 없이 실제 경로로 적어 다시 실행하세요.');
    return;
  }
  const repo = repoOf(dir);
  if (!repo) return;

  const head = /\s(?:--head|-H)(?:[\s=]+([^\s)]*))?/.exec(segment);
  const switched = before.some((s) => /^git\s(?:.*\s)?(?:switch|checkout)\s/.test(s));
  const branch = head ? head[1]?.replace(/^[^:]*:/, '') : switched || inCodex ? '' : repo.branch;
  if (!branch || /[$`]/.test(branch)) {
    deny('PR을 올릴 브랜치를 알 수 없어 리뷰했는지 확인하지 못했습니다. --head 에 브랜치 이름을 변수 없이 적어 다시 실행하세요.');
    return;
  }

  const hasHarness = existsSync(join(repo.root, '.claude', 'harness.json'));
  if (isReviewed(repo, branch)) return;
  const base = baseOf(repo, segment, hasHarness);
  if (onlyDocs(repo, base, branch)) return;

  const brief = `"이슈 없음"(이슈가 있으면 번호), 저장소 ${repo.root}, 브랜치 ${branch}, base ${base} 와 이번 변경의 의도`;
  const how = inCodex
    ? `spawn_agent 로 code-reviewer 를 띄운다(fork_turns "none"). message 에 ${brief}를 적는다.${hasHarness ? '' : ' harness.json 이 없으니 설정 값 srcGlobs(운영 코드 폴더)와 conventions(규칙 문서)도 적는다.'}`
    : hasHarness
      ? `Agent 도구로 harness:code-reviewer 를 띄운다. 프롬프트에 ${brief}를 적는다.`
      : `${repo.root} 에서 code-review 스킬을 부른다. 인자에 브랜치 이름 ${branch} 를 적는다.`;
  deny(`브랜치 ${branch} 를 리뷰한 기록이 없어 PR 생성을 막았습니다.

1. ${how}
   이번 변경이 새로 넣은 @Lazy 가 있으면 순환 참조를 숨긴 것인지도 보게 한다.
2. 재현되는 버그는 고치고 테스트한 뒤 커밋한다. 구조 지적은 고치지 말고 PR 본문에 적어 사용자가 판단하게 한다.
3. 같은 명령을 다시 실행한다. 지적이 남아 있어도 통과한다. 리뷰 뒤에 새 기능을 더했을 때만 다시 리뷰한다.

사용자가 리뷰를 생략하라고 말했을 때만 명령 끝에 "# no-review: 이유"를 붙인다.`);
}

function main() {
  let input;
  try {
    input = JSON.parse(readFileSync(0, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return;
  }
  const cwd = input.cwd || process.cwd();
  switch (input.hook_event_name) {
    case 'SubagentStop':
      if (!REVIEWER.test(input.agent_type || '')) break;
      if ('turn_id' in input) recordCodex(input.agent_transcript_path);
      else if (existsSync(input.agent_transcript_path)) record(cwd, promptOf(input.agent_transcript_path), { onCurrentBranch: false });
      break;
    case 'PostToolUse':
      // 백그라운드로 띄운 에이전트는 이때 아직 끝나지 않았다(async_launched)
      if (REVIEWER.test(input.tool_input?.subagent_type || '') && input.tool_response?.status === 'completed') record(cwd, input.tool_input.prompt, { onCurrentBranch: false });
      if (REVIEW_SKILL.test(input.tool_input?.skill || '')) record(cwd, input.tool_input.args || '', { onCurrentBranch: true });
      break;
    case 'UserPromptExpansion':
      if (REVIEW_SKILL.test(input.command_name || '')) record(cwd, input.command_args || '', { onCurrentBranch: true });
      break;
    case 'PreToolUse':
      checkPr(input);
      break;
  }
}

try {
  main();
} catch (e) {
  warn(`PR 리뷰 확인 훅이 실패해 확인하지 못했습니다: ${e.message}`);
}
