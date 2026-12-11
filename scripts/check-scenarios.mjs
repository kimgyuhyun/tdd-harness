#!/usr/bin/env node
// 시나리오 문장 ↔ 그 변경이 더한 테스트 이름을 대조한다.
//
// 왜 필요한가
//   "시나리오 22개, 테스트 22개 추가했습니다"는 에이전트가 스스로 센 숫자다.
//   센 사람이 보고하는 숫자는 검사가 아니다. 이 스크립트가 대신 센다.
//
// 사용법
//   node check-scenarios.mjs <이슈번호> [base|range]
//   node check-scenarios.mjs <이슈번호> --collected <러너가 수집한 이슈 테스트 수>
//
//   node check-scenarios.mjs 32                    # baseBranch(없으면 main)와 갈라진 뒤 ~ 워킹트리
//   node check-scenarios.mjs 32 develop            # develop 과 갈라진 뒤 ~ 워킹트리
//   node check-scenarios.mjs 32 4d3efc2~1..4d3efc2 # 머지 커밋 하나 (커밋만)
//
//   base 만 주면 커밋 전 변경과 아직 git add 하지 않은 새 테스트 파일까지 센다.
//   Red 는 커밋 전에 대조하기 때문이다. 범위(..)를 주면 그 범위의 커밋만 센다.
//
//   셀 테스트 파일은 .claude/harness.json 의 testGlobs 다. 없으면 *.test.ts, *.test.tsx.
//   테스트 이름은 it("…")·test("…")와 JUnit 테스트 메서드의 @DisplayName("…")에서 읽는다.
//   시나리오는 문서의 "## 테스트 시나리오" 절에서만 읽는다. 없으면 파일 전체.
//
//   Windows에서 커밋의 부모는 ^ 가 아니라 ~ 로 쓴다. cmd가 ^ 를 이스케이프로 먹는다.
//
// 종료 코드: 일치하면 0, 하나라도 어긋나면 1, 대조를 못 하면 2
//   (설정·문서를 못 읽음, 시나리오 0개, 없는 base 같은 git 오류). 1은 "불일치" 한 가지 뜻으로만 쓴다.

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// 예상 못 한 오류(없는 base, git 실패 등)도 2로 끝낸다. 그냥 두면 node가 1로 죽어 불일치와 구분이 안 된다.
process.on('uncaughtException', (e) => {
  console.error(e.message);
  process.exit(2);
});

const [issue, mode, collectedArg] = process.argv.slice(2);
const collected = mode === '--collected' ? Number(collectedArg) : null;

if (!issue || !/^\d+$/.test(issue) ||
    (collected !== null && (!/^\d+$/.test(collectedArg ?? '') || !Number.isSafeInteger(collected)))) {
  console.error('사용법: node check-scenarios.mjs <이슈번호> [base|range | --collected <수집한 테스트 수>]');
  process.exit(2);
}

function git(args, opts = {}) {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64e6, ...opts });
}

const root = git(['rev-parse', '--show-toplevel']).trim();

let cfg;
try {
  cfg = JSON.parse(readFileSync(join(root, '.claude', 'harness.json'), 'utf8'));
} catch {
  console.error('.claude/harness.json 을 읽을 수 없습니다. scenariosDir 이 필요합니다.');
  process.exit(2);
}
const { scenariosDir } = cfg;
if (!scenariosDir) {
  console.error('.claude/harness.json 에 scenariosDir 이 없습니다.');
  process.exit(2);
}

// range 해석 — ".." 가 있으면 그 범위의 커밋만 본다. 없으면 base 로 보고
// base 와 갈라진 지점부터 워킹트리까지 본다. 인자가 없으면 설정의 baseBranch(없으면 main).
const rangeArg = mode || cfg.baseBranch || 'main';
const isRange = rangeArg.includes('..');
const label = isRange ? rangeArg : `${rangeArg}...워킹트리`;
const headRef = isRange ? rangeArg.split(/\.\.\.?/)[1] || 'HEAD' : null;

const scenPath = `${scenariosDir}/issue-${issue}.md`;

// 시나리오 문서도 테스트와 같은 시점의 것을 본다.
// 범위면 그 끝 커밋의 것(없으면 워킹트리 것), base 면 워킹트리의 것이다.
let scenText = null;
if (isRange) {
  try {
    scenText = git(['show', `${headRef}:${scenPath}`]);
  } catch {}
}
if (scenText === null) {
  try {
    scenText = readFileSync(join(root, scenPath), 'utf8');
  } catch {
    console.error(`시나리오 문서를 찾을 수 없습니다: ${scenPath} (${headRef || '워킹트리'})`);
    process.exit(2);
  }
}

// 백틱·아포스트로피를 지우고 공백을 하나로 모은다.
// 시나리오 문장은 `함수명` 을 백틱으로 감싸는데 테스트 이름에는 그게 없고,
// don't / doesn’t 의 아포스트로피가 문서와 코드에서 서로 다른 글자로 쓰인다.
const norm = (s) =>
  s
    .replace(/[`]/g, '')
    .replace(/['‘’ʼ]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

const SCEN_LINE = /^- \[[ x]\] \[[^\]]+\] `[^`]+` — (.+?)\s*$/;
// [ \t]* 이지 \s* 가 아니다. \s* 는 빈 추가 줄의 줄바꿈을 넘어 다음 문맥 줄(기존 테스트)의 it( 를 잡는다(#73).
// it.skip·it.todo 는 돌지 않는 테스트라 세지 않는다.
const TEST_NAME = /^\+[ \t]*(?:it|test)(?:\.(?!skip\b|todo\b)\w+)?\(\s*(['"`])(.+?)\1/gm;
const DISPLAY_NAME = /^\+.*?@DisplayName\(\s*"((?:[^"\\]|\\.)*)"\s*\)/;

// JUnit — 메서드에 붙은 @DisplayName("…")을 테스트 이름으로 센다.
// 클래스(@Nested 포함)에 붙은 것은 테스트가 아니라 묶음 이름이라 뺀다.
// 어노테이션·빈 줄을 건너뛴 다음 선언 줄에 class·interface·record·enum이 있으면 클래스다.
// 같은 어노테이션 묶음에 @Disabled가 있으면 돌지 않는 테스트라 세지 않는다.
function junitNames(diffText) {
  const ls = diffText.split('\n');
  const names = [];
  for (let i = 0; i < ls.length; i++) {
    const m = DISPLAY_NAME.exec(ls[i]);
    if (!m) continue;
    const rest = ls[i].slice(ls[i].indexOf(m[0]) + m[0].length);
    let disabled = /@Disabled\b/.test(ls[i]);
    for (let j = i - 1; j >= 0 && /^[+ ]\s*@\w/.test(ls[j]); j--) if (/@Disabled\b/.test(ls[j])) disabled = true;
    let decl = /\S/.test(rest.replace(/@\w+(\([^)]*\))?/g, '')) ? rest : null;
    for (let j = i + 1; decl === null && j < ls.length; j++) {
      if (!/^[+ ]\s*(@\w+(\(.*\))?\s*)*$/.test(ls[j])) decl = ls[j];
      else if (/@Disabled\b/.test(ls[j])) disabled = true;
    }
    if (disabled) continue;
    if (decl !== null && /\b(class|interface|record|enum)\b/.test(decl)) continue;
    names.push(m[1].replace(/\\(.)/g, '$1'));
  }
  return names;
}

// 시나리오는 "## 테스트 시나리오" 절 안에서만 읽는다 (그 절이 없으면 파일 전체).
// 아래 "## AC 검증"에 원문 그대로 붙인 검증자의 추가 시나리오 제안도 같은 모양이라,
// 파일 전체를 읽으면 그것까지 시나리오로 센다.
const lines = scenText.split('\n');
const from = lines.findIndex((l) => l.startsWith('## 테스트 시나리오'));
const to = from === -1 ? -1 : lines.findIndex((l, i) => i > from && l.startsWith('## '));
const section = from === -1 ? lines : lines.slice(from + 1, to === -1 ? undefined : to);

const scenarios = section
  .map((l) => SCEN_LINE.exec(l))
  .filter(Boolean)
  .map((m) => norm(m[1]));

// 하나도 못 읽었으면 대조할 것이 없다. 0개 대 0개를 "일치"로 내보내지 않는다.
if (scenarios.length === 0) {
  console.error(
    `시나리오 문장을 하나도 읽지 못했습니다: ${scenPath}${from === -1 ? '' : ' 의 ## 테스트 시나리오 절'}\n` +
      '  이 모양이어야 읽는다: - [ ] [정상] `함수명` — should ... when ...'
  );
  process.exit(2);
}

if (collected !== null) {
  const matches = collected === scenarios.length;
  console.log(`이슈 #${issue} · 시나리오 ${scenarios.length} · 수집한 테스트 ${collected}${matches ? '' : ' · 개수 불일치'}`);
  process.exit(matches ? 0 : 1);
}

const diffArg = isRange ? rangeArg : git(['merge-base', rangeArg, 'HEAD']).trim();

// git pathspec 이라 * 가 폴더를 넘는다 (apps/api/*.spec.ts 는 그 아래 전부). 문자열 하나도 받는다.
const TEST_GLOBS = [].concat(cfg.testGlobs?.length ? cfg.testGlobs : ['*.test.ts', '*.test.tsx']);
let diff = git(['diff', diffArg, '--', ...TEST_GLOBS]);
if (!isRange) {
  // 아직 git add 하지 않은 새 테스트 파일은 diff 에 안 나온다. 파일 전체를 더한 줄로 센다.
  const untracked = git(['ls-files', '-z', '--others', '--exclude-standard', '--', ...TEST_GLOBS]);
  for (const f of untracked.split('\0').filter(Boolean)) {
    diff += '\n' + readFileSync(f, 'utf8').replace(/^/gm, '+');
  }
}
const tests = [...[...diff.matchAll(TEST_NAME)].map((m) => m[2]), ...junitNames(diff)].map(norm);

const count = (arr) => arr.reduce((m, x) => m.set(x, (m.get(x) || 0) + 1), new Map());
const cs = count(scenarios);
const ct = count(tests);

const onlyScenario = [];
const onlyTest = [];
const countDiff = [];

for (const [k, n] of cs) {
  const t = ct.get(k) || 0;
  if (t === 0) onlyScenario.push(`${k} (x${n})`);
  else if (t !== n) countDiff.push(`${k} — 시나리오 x${n} / 테스트 x${t}`);
}
for (const [k, n] of ct) {
  if (!cs.has(k)) onlyTest.push(`${k} (x${n})`);
}

const bad = onlyScenario.length + onlyTest.length + countDiff.length;

console.log(
  `이슈 #${issue} · ${label}\n` +
    `시나리오 ${scenarios.length} · 더한 테스트 ${tests.length} · ` +
    `시나리오에만 ${onlyScenario.length} · 테스트에만 ${onlyTest.length} · 개수 불일치 ${countDiff.length}`
);
for (const x of onlyScenario) console.log('  시나리오에만:', x);
for (const x of onlyTest) console.log('  테스트에만  :', x);
for (const x of countDiff) console.log('  개수 불일치 :', x);

process.exit(bad ? 1 : 0);
