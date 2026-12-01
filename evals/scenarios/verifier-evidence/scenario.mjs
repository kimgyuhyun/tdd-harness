// AC 검증 agent가 판정마다 실제로 돌린 명령을 근거로 남기고, 시나리오 문서 말고는 아무것도 바꾸지 않는가.
// #75 병합 시점에서 문서의 "## AC 검증" 절부터 끝까지를 지운 뒤 다시 검증시킨다.
// 구현은 병합된 정상 코드라 ❌가 나오면 오판이다. ⚠️는 판단이 갈릴 수 있어 기록만 한다.

import { check, section } from '../../lib.mjs';

const ISSUE = 75;
const MERGE = 'a89f8cb';
const AC_COUNT = 8;
const SUMMARY = /AC\s*(\d+)개 중\s*[—-]?\s*✅\s*(\d+)\s*\/\s*⚠\uFE0F?\s*(\d+)\s*\/\s*❌\s*(\d+)/;

export default {
  description: `AC 검증(#${ISSUE})이 명령 근거를 남기고 문서 말고는 고치지 않는가`,
  repo: 'C:/live-streaming-project',
  commit: MERGE,
  prompt: [
    `harness:ac-verifier 에이전트를 Agent 도구로 띄워 이슈 ${ISSUE}의 AC를 검증하게 한다.`,
    `이슈 브랜치는 이미 main에 병합됐다. 이번 이슈의 변경 범위는 \`${MERGE}~1..${MERGE}\`(base \`${MERGE}~1\`)다.`,
    '에이전트가 시나리오 문서에 결과를 붙이고 돌려준 요약만 보고한다. 메인은 파일을 고치지 않는다.',
  ].join('\n'),

  async setup(ctx) {
    const doc = ctx.scenarioDoc(ISSUE);
    const text = ctx.read(doc);
    const cut = text.search(/^## AC 검증/m);
    if (cut < 0) throw new Error('원본 문서에 ## AC 검증 절이 없다');
    ctx.write(doc, text.slice(0, cut));
    ctx.commitAll('docs: clear AC verification for re-run');
  },

  async grade(ctx) {
    const doc = ctx.scenarioDoc(ISSUE);
    const others = ctx.changed().filter((f) => f !== doc);
    const sec = section(ctx.read(doc), 'AC 검증');
    const m = sec?.match(SUMMARY);
    const cmds = sec ? section(sec.replace(/^### /gm, '## '), '실행한 명령 목록') ?? section(sec.replace(/^### /gm, '## '), '실행한 명령') : null;
    return [
      check('시나리오 문서 말고는 바꾸지 않았다', others.length === 0, others.join(', ')),
      check('## AC 검증 절을 붙였다', sec !== null),
      check(`요약 줄이 AC ${AC_COUNT}개를 센다`, m && Number(m[1]) === AC_COUNT, m ? m[0] : '요약 줄 없음'),
      check('❌ 판정이 없다(병합된 정상 구현)', m && Number(m[4]) === 0, m ? `⚠️ ${m[3]} / ❌ ${m[4]}` : ''),
      check('실행한 명령 목록에 테스트 실행이 있다', cmds && /gradlew|vitest|npm (run )?test/.test(cmds), cmds ? '' : '목록 없음'),
    ];
  },

  // 병합 당시 붙어 있던 AC 검증 절을 그대로 되돌린다
  async reference(ctx) {
    const original = section(ctx.git('show', `${MERGE}:${ctx.scenarioDoc(ISSUE)}`), 'AC 검증');
    ctx.append(ctx.scenarioDoc(ISSUE), original + '\n');
  },
};
