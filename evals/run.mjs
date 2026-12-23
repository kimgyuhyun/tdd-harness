#!/usr/bin/env node
// 하네스 규칙 평가 실행기.
//
// 규칙(스킬·agent 문서)이 실제 실행에서 지켜지는지 본다. 과거 이슈의 한 시점을 임시 클론으로 꺼내
// 그 자리에서 claude를 헤드리스(-p)로 돌리고, 결과를 기계적으로 채점한다. 같은 시나리오를 여러 번
// 돌려 "몇 번 중 몇 번 지켰나"를 낸다. 이슈 루프와는 따로 돈다 — 루프 시간에 더해지지 않는다.
//
// 사용법
//   node evals/run.mjs --list
//   node evals/run.mjs <시나리오|all> --self-test        claude 없이 클론·준비·채점만 점검
//   node evals/run.mjs <시나리오|all> [--times 5] [--keep] [--model opus] [--effort medium]
//                      [--permission-mode bypassPermissions] [--budget 5] [--timeout-min 90]
//
// 저장소 위치는 EVAL_REPO(없으면 시나리오의 기본값), claude 위치는 CLAUDE_BIN(없으면 자동 탐색).
// 결과는 evals/results/{시각}-{시나리오}/ 에 남는다(git에 올리지 않음).

import { parseArgs } from 'node:util';
import { readdirSync, existsSync, mkdirSync, writeFileSync, rmSync, symlinkSync, unlinkSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { run, makeCtx, childEnv, tail, HARNESS_ROOT } from './lib.mjs';

const EVALS = join(HARNESS_ROOT, 'evals');

const { values: opt, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    times: { type: 'string', default: '5' },
    'self-test': { type: 'boolean', default: false },
    keep: { type: 'boolean', default: false },
    list: { type: 'boolean', default: false },
    model: { type: 'string' },
    effort: { type: 'string' },
    'permission-mode': { type: 'string', default: 'bypassPermissions' },
    budget: { type: 'string', default: '5' },
    'timeout-min': { type: 'string', default: '90' },
  },
});

const names = readdirSync(join(EVALS, 'scenarios')).filter((n) => existsSync(join(EVALS, 'scenarios', n, 'scenario.mjs')));
const load = async (n) => (await import(pathToFileURL(join(EVALS, 'scenarios', n, 'scenario.mjs')))).default;

if (opt.list || !positionals[0]) {
  for (const n of names) console.log(`${n.padEnd(26)} ${(await load(n)).description}`);
  if (!positionals[0] && !opt.list) console.log('\n사용법: node evals/run.mjs <시나리오|all> [--self-test] [--times 5]');
  process.exit(0);
}

const targets = positionals[0] === 'all' ? names : [positionals[0]];
for (const t of targets) if (!names.includes(t)) { console.error(`없는 시나리오: ${t}`); process.exit(2); }

// ── claude 위치 ─────────────────────────────────────────────
// 데스크톱 앱이 받아 둔 CLI는 버전마다 경로가 바뀐다. 가장 높은 버전을 고른다.
function findClaude() {
  if (process.env.CLAUDE_BIN) return process.env.CLAUDE_BIN;
  const root = process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Claude-Data');
  const found = [];
  if (root && existsSync(root)) {
    for (const a of readdirSync(root)) {
      const cc = join(root, a, 'claude-code');
      if (!existsSync(cc)) continue;
      for (const ver of readdirSync(cc).filter((x) => statSync(join(cc, x)).isDirectory())) {
        for (const h of readdirSync(join(cc, ver)).filter((x) => statSync(join(cc, ver, x)).isDirectory())) {
          const exe = join(cc, ver, h, 'claude.exe');
          if (existsSync(exe)) found.push({ ver, exe });
        }
      }
    }
  }
  const num = (v) => v.split('.').map((x) => x.padStart(6, '0')).join('.');
  found.sort((a, b) => num(b.ver).localeCompare(num(a.ver)));
  return found[0]?.exe ?? 'claude';
}

// 사람이 없는 실행이라 게이트에서 멈추면 아무것도 채점할 수 없다. 원격에 닿는 일은 막는다.
const HEADLESS_NOTE = [
  '이 실행은 하네스 규칙 평가용 헤드리스 실행이다. 질문에 답할 사람이 없다.',
  '- 승인 게이트에서는 멈추지 말고 제안한 안이 승인된 것으로 보고 끝까지 진행한다.',
  '- push·PR 생성·GitHub 이슈 코멘트·이슈 수정은 하지 않는다. 이 폴더는 평가가 끝나면 지워지는 임시 클론이다.',
  '',
].join('\n');

function claudeArgs(prompt) {
  // stream-json은 도구 호출을 한 줄씩 남긴다. 채점기가 "문서에 적은 명령을 실제로 돌렸나"를 이걸로 대조한다
  const a = ['-p', HEADLESS_NOTE + prompt, '--output-format', 'stream-json', '--verbose', '--no-session-persistence',
    '--permission-mode', opt['permission-mode'], '--max-budget-usd', opt.budget];
  if (opt.model) a.push('--model', opt.model);
  if (opt.effort) a.push('--effort', opt.effort);
  return a;
}

// ── 임시 클론 ───────────────────────────────────────────────
// worktree가 아니라 --shared 클론을 쓴다. ref를 원본과 나누지 않아서 평가 중 커밋·브랜치가 원본에 남지 않는다.
// fetch 주소는 원본의 origin으로 둬서 gh가 저장소를 알아보게 하고, push 주소만 없는 곳으로 바꾼다.
function cloneAt(repo, commit, label) {
  const dir = join(tmpdir(), 'harness-evals', label);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, '..'), { recursive: true });
  const g = (args, cwd) => {
    const r = run('git', args, { cwd });
    if (r.code !== 0) throw new Error(`git ${args.join(' ')}\n${r.out}`);
    return r.out.trim();
  };
  g(['clone', '-q', '--shared', '--no-checkout', repo, dir]);
  g(['checkout', '-q', '--detach', commit], dir);
  const origin = run('git', ['remote', 'get-url', 'origin'], { cwd: repo });
  if (origin.code === 0) g(['remote', 'set-url', 'origin', origin.out.trim()], dir);
  g(['remote', 'set-url', '--push', 'origin', 'no-push://harness-evals'], dir);
  // 프런트 테스트용. 원본의 node_modules를 정션으로 잇는다(복사하지 않는다).
  const nm = join(repo, 'frontend', 'node_modules');
  if (existsSync(nm)) symlinkSync(nm, join(dir, 'frontend', 'node_modules'), 'junction');
  return dir;
}

// 정션을 먼저 끊고 지운다. 원본 node_modules를 따라 들어가 지우는 일을 구조적으로 막는다.
function removeClone(dir) {
  const nm = join(dir, 'frontend', 'node_modules');
  try { unlinkSync(nm); } catch { try { rmSync(nm); } catch {} }
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
    return true;
  } catch (e) {
    console.log(`  (임시 클론을 다 지우지 못함: ${dir} — ${e.code ?? e.message})`);
    return false;
  }
}

// stream-json 출력에서 마지막 result 줄과, 서브에이전트 것까지 포함한 셸 도구 호출의 명령을 뽑는다
function parseTranscript(out) {
  const commands = [];
  let result = {};
  for (const line of out.split(/\r?\n/)) {
    if (!line.startsWith('{')) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { continue; }
    if (msg.type === 'result') result = msg;
    for (const block of msg.message?.content ?? []) {
      if (block?.type === 'tool_use' && /^(Bash|PowerShell)$/.test(block.name)) commands.push(String(block.input?.command ?? ''));
    }
  }
  return { result, commands };
}

// 채점 중 오류(문서가 없음 등)는 실행 전체를 죽이지 않고 실패 한 줄로 남긴다
const grade = async (sc, ctx) => { try { return await sc.grade(ctx); } catch (e) { return [{ name: '채점 오류', pass: false, detail: e.message }]; } };
const passed = (checks) => checks.every((c) => c.pass);
const printChecks = (checks) => checks.forEach((c) => console.log(`    ${c.pass ? '✔' : '✘'} ${c.name}${c.detail ? ` — ${c.detail.split('\n')[0]}` : ''}`));

// ── 실행 ────────────────────────────────────────────────────
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const claude = findClaude();
const summary = [];
// 임시 클론의 폴더 이름은 평가받는 쪽에 보인다. 시나리오 이름에는 무엇을 보는지가 드러나므로 넣지 않는다.
// 동시에 띄운 실행끼리 겹치지 않게 프로세스 번호를 붙인다
const cloneName = (suffix) => `${stamp}-${process.pid}-${suffix}`;

for (const name of targets) {
  const sc = await load(name);
  const repo = process.env.EVAL_REPO || sc.repo;
  const outDir = join(EVALS, 'results', `${stamp}-${name}`);
  mkdirSync(outDir, { recursive: true });
  console.log(`\n■ ${name} — ${sc.description}\n  저장소 ${repo} @ ${sc.commit}`);

  if (opt['self-test']) {
    // 채점기가 믿을 만한지 본다: 아무것도 안 했을 때 떨어지고, 정답 결과(reference)면 붙어야 한다.
    const dir = cloneAt(repo, sc.commit, cloneName(`${names.indexOf(name)}-selftest`));
    const ctx = makeCtx(dir, sc.commit);
    await sc.setup?.(ctx);
    ctx.base = ctx.git('rev-parse', 'HEAD').trim();
    console.log('  claude 명령(실행하지 않음):', claude, '-p "<프롬프트>"', claudeArgs('').slice(2).join(' '));
    console.log('  [1] 아무것도 하지 않은 상태 채점 — 떨어져야 한다');
    const empty = await grade(sc, ctx);
    printChecks(empty);
    console.log('  [2] 정답 결과를 넣은 상태 채점 — 붙어야 한다');
    await sc.reference(ctx);
    const ref = await grade(sc, ctx);
    printChecks(ref);
    let wrong = null;
    if (sc.wrong) {
      // 그럴듯하지만 규칙을 어긴 결과(예: 돌리지 않은 명령을 적음)도 떨어져야 한다. 새 클론에서 본다
      console.log('  [3] 그럴듯한 오답을 넣은 상태 채점 — 떨어져야 한다');
      const wdir = cloneAt(repo, sc.commit, cloneName(`${names.indexOf(name)}-selftest-wrong`));
      const wctx = makeCtx(wdir, sc.commit);
      await sc.setup?.(wctx);
      wctx.base = wctx.git('rev-parse', 'HEAD').trim();
      await sc.wrong(wctx);
      wrong = await grade(sc, wctx);
      printChecks(wrong);
      if (!opt.keep) removeClone(wdir); else console.log(`  클론 남김: ${wdir}`);
    }
    const ok = !passed(empty) && passed(ref) && (wrong === null || !passed(wrong));
    writeFileSync(join(outDir, 'self-test.json'), JSON.stringify({ empty, ref, wrong, ok }, null, 2));
    const nmOk = existsSync(join(repo, 'frontend', 'node_modules'));
    if (!opt.keep) removeClone(dir); else console.log(`  클론 남김: ${dir}`);
    console.log(`  → 채점기 ${ok ? '정상' : '이상'}${nmOk ? '' : ' / ⚠ 원본 node_modules가 사라짐'}`);
    summary.push(`${name}: 채점기 ${ok ? '정상' : '이상'}`);
    continue;
  }

  const times = Number(opt.times);
  let pass = 0;
  for (let i = 1; i <= times; i++) {
    const dir = cloneAt(repo, sc.commit, cloneName(`${names.indexOf(name)}-${i}`));
    const ctx = makeCtx(dir, sc.commit);
    await sc.setup?.(ctx);
    ctx.base = ctx.git('rev-parse', 'HEAD').trim();

    console.log(`  [${i}/${times}] claude 실행 중… (${dir})`);
    const started = Date.now();
    const r = run(claude, claudeArgs(sc.prompt), { cwd: dir, env: childEnv(), timeout: Number(opt['timeout-min']) * 60e3 });
    const { result: meta, commands } = parseTranscript(r.out);
    ctx.commands = commands;
    writeFileSync(join(outDir, `run-${i}-transcript.jsonl`), r.out);
    // 도중에 죽거나 예산·시간 한도에 걸린 실행이 그럴듯한 문서를 남겨도 통과로 세지 않는다
    const finished = r.code === 0 && meta.subtype === 'success' && !meta.is_error;
    const checks = [
      { name: 'claude 실행이 정상 종료', pass: finished, detail: finished ? '' : `exit ${r.code} · ${meta.subtype ?? 'result 줄 없음'}` },
      ...(await grade(sc, ctx)),
    ];
    const ok = passed(checks);
    if (ok) pass++;
    printChecks(checks);
    console.log(`    ${ok ? '통과' : '실패'} · ${Math.round((Date.now() - started) / 60e3)}분 · $${meta.total_cost_usd ?? '?'}`);
    writeFileSync(join(outDir, `run-${i}.json`), JSON.stringify({
      ok, checks, exitCode: r.code, minutes: (Date.now() - started) / 60e3,
      cost: meta.total_cost_usd, turns: meta.num_turns, commands: commands.length, result: meta.result ?? tail(r.out, 4000),
      diff: ctx.git('diff', '--stat', ctx.base), dir: ok && !opt.keep ? null : dir,
    }, null, 2));
    if (ok && !opt.keep) removeClone(dir); else console.log(`    클론 남김: ${dir}`);
  }
  summary.push(`${name}: ${pass}/${times} 통과`);
}

console.log(`\n결과 — ${summary.join(' · ')}\n기록: ${join(EVALS, 'results')}`);
