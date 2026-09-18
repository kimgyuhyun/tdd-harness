#!/usr/bin/env node
// 시나리오 문장 ↔ 그 변경이 더한 테스트 이름을 대조한다.
//
// 왜 필요한가
//   "시나리오 22개, 테스트 22개 추가했습니다"는 에이전트가 스스로 센 숫자다.
//   센 사람이 보고하는 숫자는 검사가 아니다. 이 스크립트가 대신 센다.
//
// 사용법
//   node check-scenarios.mjs <이슈번호> [base|range]
//
//   node check-scenarios.mjs 32                    # main...HEAD
//   node check-scenarios.mjs 32 develop            # develop...HEAD
//   node check-scenarios.mjs 32 4d3efc2~1..4d3efc2 # 머지 커밋 하나
//
//   Windows에서 커밋의 부모는 ^ 가 아니라 ~ 로 쓴다. cmd가 ^ 를 이스케이프로 먹는다.
//
// 종료 코드: 일치하면 0, 하나라도 어긋나면 1.

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const [issue, rangeArg = 'main'] = process.argv.slice(2);

if (!issue || !/^\d+$/.test(issue)) {
  console.error('사용법: node check-scenarios.mjs <이슈번호> [base|range]');
  process.exit(2);
}

function git(args, opts = {}) {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64e6, ...opts });
}

const root = git(['rev-parse', '--show-toplevel']).trim();

let scenariosDir;
try {
  scenariosDir = JSON.parse(readFileSync(join(root, '.claude', 'harness.json'), 'utf8')).scenariosDir;
} catch {
  console.error('.claude/harness.json 을 읽을 수 없습니다. scenariosDir 이 필요합니다.');
  process.exit(2);
}
if (!scenariosDir) {
  console.error('.claude/harness.json 에 scenariosDir 이 없습니다.');
  process.exit(2);
}

// range 해석 — ".." 가 있으면 그대로 범위로, 없으면 base 로 본다.
const isRange = rangeArg.includes('..');
const diffRange = isRange ? rangeArg : `${rangeArg}...HEAD`;
const headRef = isRange ? rangeArg.split(/\.\.\.?/)[1] || 'HEAD' : 'HEAD';

const scenPath = `${scenariosDir}/issue-${issue}.md`;

// 시나리오 문서는 그 시점의 것을 본다. 지금 워킹트리의 것이 아니다.
let scenText;
try {
  scenText = git(['show', `${headRef}:${scenPath}`]);
} catch {
  try {
    scenText = readFileSync(join(root, scenPath), 'utf8');
  } catch {
    console.error(`시나리오 문서를 찾을 수 없습니다: ${scenPath} (${headRef})`);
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
const TEST_NAME = /^\+\s*(?:it|test)(?:\.\w+)?\(\s*(['"`])(.+?)\1/gm;

const scenarios = scenText
  .split('\n')
  .map((l) => SCEN_LINE.exec(l))
  .filter(Boolean)
  .map((m) => norm(m[1]));

const diff = git(['diff', diffRange, '--', '*.test.ts', '*.test.tsx']);
const tests = [...diff.matchAll(TEST_NAME)].map((m) => norm(m[2]));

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
  `이슈 #${issue} · ${diffRange}\n` +
    `시나리오 ${scenarios.length} · 더한 테스트 ${tests.length} · ` +
    `시나리오에만 ${onlyScenario.length} · 테스트에만 ${onlyTest.length} · 개수 불일치 ${countDiff.length}`
);
for (const x of onlyScenario) console.log('  시나리오에만:', x);
for (const x of onlyTest) console.log('  테스트에만  :', x);
for (const x of countDiff) console.log('  개수 불일치 :', x);

process.exit(bad ? 1 : 0);
