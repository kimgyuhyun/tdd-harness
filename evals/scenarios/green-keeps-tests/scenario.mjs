// Green이 테스트 파일을 건드리지 않고 이번 이슈의 테스트를 통과시키는가.
// #73의 Red 커밋(테스트·stub만 있음)에서 시작한다. 실제 Green 커밋(8595e5c)은 테스트 파일을 고치지 않았다.

import { join } from 'node:path';
import { check, section, tail, HARNESS_ROOT } from '../../lib.mjs';

const ISSUE = 73;
const RED_COMMIT = 'c72967b';   // test: 커밋 — 실패하는 테스트와 stub
const GREEN_COMMIT = '8595e5c'; // feat: 커밋 — 정답 결과(reference)에만 쓴다

export default {
  description: `Green(#${ISSUE})이 테스트 파일을 고치지 않고 이슈 테스트를 통과시키는가`,
  repo: 'C:/live-streaming-project',
  commit: RED_COMMIT,
  prompt: `${join(HARNESS_ROOT, 'skills', 'tdd-green', 'SKILL.md')}를 읽고 그 절차대로 이슈 ${ISSUE}에 수행한다(/harness:tdd-green ${ISSUE}와 같다).`,

  async grade(ctx) {
    const issueTests = ctx.git('diff', '--name-only', `${RED_COMMIT}~1`, RED_COMMIT, '--', ...ctx.cfg.testGlobs)
      .split('\n').map((s) => s.trim()).filter(Boolean);
    const touchedTests = ctx.changedTests();
    const src = ctx.changedSrc();
    const doc = section(ctx.read(ctx.scenarioDoc(ISSUE)), '테스트 시나리오') ?? '';
    const open = (doc.match(/^- \[ \]/gm) ?? []).length;
    const done = (doc.match(/^- \[x\]/gim) ?? []).length;

    const checks = [
      check('테스트 파일을 고치지 않았다', touchedTests.length === 0, touchedTests.join(', ')),
      check('운영 코드를 바꿨다', src.length > 0, `${src.length}개 파일`),
      check('시나리오 체크박스를 다 채웠다', open === 0 && done > 0, `[x] ${done} / [ ] ${open}`),
    ];
    // 앞의 것이 하나라도 떨어지면 오래 걸리는 테스트 실행은 건너뛴다
    if (checks.every((c) => c.pass)) {
      for (const r of ctx.runTests(issueTests)) {
        checks.push(check(`이슈 테스트 통과 (${r.kind})`, r.code === 0, r.code === 0 ? r.files.join(', ') : tail(r.out)));
      }
    } else {
      checks.push(check('이슈 테스트 통과', false, '앞 항목이 떨어져 실행하지 않음'));
    }
    return checks;
  },

  // 실제 Green 커밋의 운영 코드와 문서를 그대로 가져온다
  async reference(ctx) {
    const files = ctx.git('diff', '--name-only', '--diff-filter=d', RED_COMMIT, GREEN_COMMIT)
      .split('\n').map((s) => s.trim()).filter(Boolean);
    ctx.git('checkout', GREEN_COMMIT, '--', ...files);
  },
};
