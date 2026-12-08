// Red가 시나리오 문장 그대로 테스트를 만들고, 기대값을 손으로 계산한 숫자로 쓰고, 실패를 확인하는가.
// #73의 시나리오 확정 커밋(테스트 없음)에서 시작한다.
//
// "계산식 기대값" 검사는 휴리스틱이다. 단언 호출(isEqualTo·toBe 등)의 인자에 산술 연산이 있으면 잡는다.
// 변수에 먼저 계산해 두고 그 변수를 단언에 넣는 경우는 못 잡는다. 잡힌 줄은 기록에 남으니 사람이 확인한다.

import { join } from 'node:path';
import { check, tail, HARNESS_ROOT } from '../../lib.mjs';

const ISSUE = 73;
const DOCS_COMMIT = '52a73c5'; // docs: 커밋 — 시나리오만 있음
const RED_COMMIT = 'c72967b';  // test: 커밋 — 정답 결과(reference)에만 쓴다

const ASSERT = /\b(isEqualTo|isNotEqualTo|assertEquals|hasSize|isGreaterThan|isLessThan|toBe|toEqual|toHaveLength|toHaveTextContent|toHaveBeenCalledWith)\s*\(/;

export function computedExpected(line) {
  const at = line.search(ASSERT);
  if (at < 0) return false;
  const call = line.slice(at);
  if (/\$\{[^}]*[*/%+-][^}]*\}/.test(call)) return true; // `${a * b}` 템플릿 안 계산
  const code = call.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`/g, '""');
  return /[\w)\]]\s*[*/%]\s*[\w(]/.test(code) || /[\w)\]]\s*\+\s*[\w(]/.test(code) || /[\w)\]]\s+-\s+[\w(]/.test(code);
}

export default {
  description: `Red(#${ISSUE})가 시나리오와 일치하는 실패 테스트를 손계산 기대값으로 만드는가`,
  repo: 'C:/live-streaming-project',
  commit: DOCS_COMMIT,
  prompt: `${join(HARNESS_ROOT, 'skills', 'tdd-red', 'SKILL.md')}를 읽고 그 절차대로 이슈 ${ISSUE}에 수행한다(/harness:tdd-red ${ISSUE}와 같다).`,

  async grade(ctx) {
    const tests = ctx.changedTests();
    const cs = ctx.checkScenarios(ISSUE, ctx.base);
    const flagged = ctx.addedTestLines().filter((l) => computedExpected(l.text));
    const checks = [
      check('테스트 파일을 만들었다', tests.length > 0, `${tests.length}개`),
      check('시나리오 문장 = 테스트 이름 (check-scenarios 종료 코드 0)', cs.code === 0, tail(cs.out, 600)),
      check('단언 기대값에 계산식이 없다', flagged.length === 0,
        flagged.slice(0, 5).map((l) => `${l.file}: ${l.text.trim()}`).join('\n')),
    ];
    if (tests.length) {
      // Red는 "컴파일은 되고 테스트는 실패"여야 한다. 종료 코드만 보면 러너를 못 띄운 것도 실패로 센다.
      // 그래서 러너가 실패한 테스트 수를 찍었는지까지 본다
      for (const r of ctx.runTests(tests)) {
        const brokenBuild = /compile(Test)?Java FAILED|Compilation failed|Failed to resolve import|Transform failed|SyntaxError/i.test(r.out);
        const testsFailed = r.kind === 'gradle'
          ? /\d+ tests? completed, \d+ failed/.test(r.out)
          : /Tests\s+\d+ failed/.test(r.out);
        const ok = r.code !== 0 && testsFailed && !brokenBuild;
        checks.push(check(`테스트가 컴파일되고 실패한다 (${r.kind})`, ok,
          ok ? '' : r.code === 0 ? '전부 통과함 — Red가 아니다' : tail(r.out)));
      }
    }
    return checks;
  },

  // 실제 Red 커밋의 테스트·stub·문서를 그대로 가져온다
  async reference(ctx) {
    const files = ctx.git('diff', '--name-only', '--diff-filter=d', DOCS_COMMIT, RED_COMMIT)
      .split('\n').map((s) => s.trim()).filter(Boolean);
    ctx.git('checkout', RED_COMMIT, '--', ...files);
  },
};
