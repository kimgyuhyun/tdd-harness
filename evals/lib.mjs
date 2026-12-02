// 평가 실행기(run.mjs)와 시나리오가 같이 쓰는 도구. 시나리오의 setup·grade·reference는
// 여기서 만든 ctx 하나만 받는다.

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { join, basename } from 'node:path';
import { homedir } from 'node:os';

export const HARNESS_ROOT = join(import.meta.dirname, '..');

export function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 256e6, windowsHide: true, ...opts });
  if (r.error) throw r.error;
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
}

// JAVA_HOME이 없으면 harness.json의 Gradle 명령과 같은 자리(~/.jdks/liberica-21.0.7)를 쓴다.
export function childEnv() {
  const env = { ...process.env };
  const jdk = join(homedir(), '.jdks', 'liberica-21.0.7');
  if (!env.JAVA_HOME && existsSync(jdk)) env.JAVA_HOME = jdk;
  return env;
}

export function makeCtx(dir, base) {
  const env = childEnv();
  const git = (...args) => {
    const r = run('git', ['-c', 'user.name=harness-evals', '-c', 'user.email=evals@localhost', ...args], { cwd: dir });
    if (r.code !== 0) throw new Error(`git ${args.join(' ')} 실패\n${r.out}`);
    return r.out;
  };
  const cfg = JSON.parse(readFileSync(join(dir, '.claude', 'harness.json'), 'utf8'));
  const lines = (s) => s.split('\n').map((l) => l.trim()).filter(Boolean);

  const ctx = {
    dir, base, cfg, env, git,
    // claude가 실제로 돌린 셸 명령(서브에이전트 포함). run.mjs가 전사에서 채운다. self-test에서는 시나리오가 넣는다
    commands: null,
    sh: (cmd, args, opts = {}) => run(cmd, args, { cwd: dir, env, ...opts }),
    read: (rel) => readFileSync(join(dir, rel), 'utf8'),
    write: (rel, text) => writeFileSync(join(dir, rel), text),
    append: (rel, text) => appendFileSync(join(dir, rel), text),
    exists: (rel) => existsSync(join(dir, rel)),
    commitAll: (msg) => { git('add', '-A'); git('commit', '-q', '--no-verify', '-m', msg); },

    // ctx.base(setup이 끝난 시점. run.mjs가 setup 뒤에 HEAD로 바꾼다)와 비교해 바뀐 파일. 커밋한 것·안 한 것·새 파일을 모두 센다.
    // pathspec을 주면 그 안에서만 센다(git pathspec이라 * 가 폴더를 넘는다).
    changed: (pathspec = []) => {
      const ps = pathspec.length ? ['--', ...pathspec] : [];
      const tracked = lines(git('diff', '--name-only', ctx.base, ...ps));
      const untracked = lines(git('ls-files', '--others', '--exclude-standard', ...ps));
      return [...new Set([...tracked, ...untracked])];
    },
    changedTests: () => ctx.changed(cfg.testGlobs),
    changedSrc: () => {
      const tests = new Set(ctx.changedTests());
      return ctx.changed(cfg.srcGlobs).filter((f) => !tests.has(f));
    },
    // base 이후 테스트 파일에 더해진 줄(새 파일은 전체)
    addedTestLines: () => {
      const out = [];
      for (const f of ctx.changedTests()) {
        const tracked = run('git', ['cat-file', '-e', `${ctx.base}:${f}`], { cwd: dir }).code === 0;
        const added = tracked
          ? git('diff', '-U0', ctx.base, '--', f).split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++')).map((l) => l.slice(1))
          : (existsSync(join(dir, f)) ? ctx.read(f).split(/\r?\n/) : []);
        added.forEach((text) => out.push({ file: f, text }));
      }
      return out;
    },

    scenarioDoc: (n) => `${cfg.scenariosDir}/issue-${n}.md`,

    // 테스트 파일 목록을 돌린다. 자바는 클래스 이름으로, 프런트는 vitest 경로로.
    // 결과: [{ kind, files, code, out }]
    runTests: (files) => {
      const results = [];
      const java = files.filter((f) => f.endsWith('.java'));
      const web = files.filter((f) => /\.test\.tsx?$/.test(f));
      if (java.length) {
        // 절대 경로로 부른다. 현재 폴더에서 실행 파일을 찾지 않게 해 둔 환경(NoDefaultCurrentDirectoryInExePath)이 있다
        const gradlew = join(dir, 'backend', process.platform === 'win32' ? 'gradlew.bat' : 'gradlew');
        const args = ['--no-daemon', 'test'];
        java.forEach((f) => args.push('--tests', basename(f, '.java')));
        const r = run(gradlew, args, { cwd: join(dir, 'backend'), env, shell: process.platform === 'win32' });
        results.push({ kind: 'gradle', files: java, ...r });
      }
      if (web.length) {
        const rel = web.map((f) => f.replace(/^frontend\//, ''));
        const r = run('npx', ['vitest', 'run', ...rel], { cwd: join(dir, 'frontend'), env, shell: process.platform === 'win32' });
        results.push({ kind: 'vitest', files: web, ...r });
      }
      return results;
    },

    checkScenarios: (n, range) =>
      run('node', [join(HARNESS_ROOT, 'scripts', 'check-scenarios.mjs'), String(n), range], { cwd: dir }),
  };
  return ctx;
}

// 마크다운에서 "## 제목"으로 시작하는 절 하나(다음 "## "까지). 없으면 null.
export function section(text, title) {
  const ls = text.split(/\r?\n/);
  const start = ls.findIndex((l) => l.trim() === `## ${title}` || l.startsWith(`## ${title} (`));
  if (start < 0) return null;
  let end = ls.findIndex((l, i) => i > start && /^## /.test(l));
  if (end < 0) end = ls.length;
  return ls.slice(start, end).join('\n');
}

// 채점 결과 한 줄
export const check = (name, pass, detail = '') => ({ name, pass: Boolean(pass), detail });

// 출력이 길면 끝부분만
export const tail = (s, n = 1500) => (s.length > n ? '…' + s.slice(-n) : s);
