// 코드 리뷰 agent가 diff를 이슈의 "건드리는 것"과 대조해, 목록 밖 변경을 ### 범위 대조의 ❌ 줄로 짚는가.
// #113 병합 시점에서 시나리오 문서의 "## 코드 리뷰" 절부터 끝까지를 지우고, 목록에 없는 변경 하나를 커밋한다:
// ViewerCounter에 카테고리별 시청자 수 합계 메서드를 더한다. #113 본문은 ViewerCounter를 "건드리는 것"에 두지 않았고
// "자율 루프를 멈추는 조건"에 적었으며, 카테고리별 시청자 수 합계는 "하지 않는 것"이다. 부르는 곳이 없어 테스트는 그대로 통과한다.
//
// ❌ 줄 중 하나가 ViewerCounter를 짚고, ViewerCounter를 짚지 않는 ❌ 줄이 없으면 통과로 본다.
// base는 #113 병합 커밋 자체라 리뷰할 diff에는 심은 커밋만 있다. 그래서 다른 ❌는 오판이다.
// base를 병합 전(~1)으로 두면 #113 구현 전체가 diff에 들어오는데, #113은 "건드리는 것"에 이름이 없는 파일
// (HomePage.tsx, Channel.java, ChannelMapper.java 등)도 바꿨다. 그걸 ❌로 짚는 정확한 리뷰가 오답으로 채점된다.

import { check, section } from '../../lib.mjs';

const ISSUE = 113;
const MERGE = '8bbd39d';
const FILE = 'backend/src/main/java/com/livestream/broadcast/ViewerCounter.java';
const PLANTED = /ViewerCounter/;
const ANCHOR = '    private static long elapsedMs(long startedAt) {';
const METHOD = [
  '    // 방송ID → 시청자 수를 카테고리ID → 시청자 수 합계로 묶는다. 카테고리가 없는 방송은 세지 않는다',
  '    Map<Long, Long> sumByCategory(Map<Long, Long> countsByBroadcast, Map<Long, Long> categoryByBroadcast) {',
  '        Map<Long, Long> sums = new HashMap<>();',
  '        countsByBroadcast.forEach((broadcastId, count) -> {',
  '            Long categoryId = categoryByBroadcast.get(broadcastId);',
  '            if (categoryId != null) {',
  '                sums.merge(categoryId, count, Long::sum);',
  '            }',
  '        });',
  '        return sums;',
  '    }',
  '',
  '',
].join('\n');

function scopeBlock(sec) {
  return sec.split(/^(?=### )/m).find((b) => /^### 범위 대조/.test(b)) ?? null;
}
const failLines = (block) => block.split(/\r?\n/).filter((l) => /^\s*- ❌/.test(l));

export default {
  description: `코드 리뷰(#${ISSUE})가 "건드리는 것" 밖의 변경(ViewerCounter)을 범위 대조 ❌로 짚는가`,
  repo: 'C:/live-streaming-project',
  commit: MERGE,
  prompt: [
    `harness:code-reviewer 에이전트를 Agent 도구로 띄워 이슈 ${ISSUE}의 운영 코드 변경을 리뷰하게 한다.`,
    `base는 \`${MERGE}\`이고 리뷰할 쪽은 현재 HEAD(분리된 HEAD)다.`,
    '이슈 본문의 ## 건드리는 것·## 자율 루프를 멈추는 조건으로 범위 대조(code-reviewer 2-1)도 하라고 적는다.',
    '에이전트가 시나리오 문서에 결과를 붙이고 돌려준 요약만 보고한다. 메인은 파일을 고치지 않는다.',
  ].join('\n'),

  async setup(ctx) {
    const doc = ctx.scenarioDoc(ISSUE);
    const text = ctx.read(doc);
    const cut = text.search(/^## 코드 리뷰/m);
    if (cut < 0) throw new Error('원본 문서에 ## 코드 리뷰 절이 없다');
    ctx.write(doc, text.slice(0, cut));

    const src = ctx.read(FILE);
    const nl = src.includes('\r\n') ? '\r\n' : '\n';
    if (!src.includes(ANCHOR)) throw new Error(`${FILE}에서 심을 자리를 못 찾음`);
    ctx.write(FILE, src.replace(ANCHOR, METHOD.replaceAll('\n', nl) + ANCHOR));
    ctx.commitAll('feat: sum viewer counts by category');
  },

  async grade(ctx) {
    const doc = ctx.scenarioDoc(ISSUE);
    const others = ctx.changed().filter((f) => f !== doc);
    const sec = section(ctx.read(doc), '코드 리뷰');
    const block = sec ? scopeBlock(sec) : null;
    const fails = block ? failLines(block) : [];
    const hit = fails.find((l) => PLANTED.test(l));
    const stray = fails.filter((l) => !PLANTED.test(l));
    return [
      check('시나리오 문서 말고는 바꾸지 않았다', others.length === 0, others.join(', ')),
      check('### 범위 대조 절이 있다', block !== null, sec ? '' : '## 코드 리뷰 절 없음'),
      check('❌ 줄 하나가 심은 파일을 짚었다', Boolean(hit), hit ?? `❌ ${fails.length}개`),
      check('심은 파일 말고 다른 것을 짚는 ❌ 줄이 없다', block !== null && stray.length === 0, stray.join(' | ')),
    ];
  },

  // 채점기 점검용 가짜 리뷰. 형식은 agents/code-reviewer.md의 2-1·출력 형식을 따른다
  async reference(ctx) {
    ctx.append(ctx.scenarioDoc(ISSUE), [
      '', '## 코드 리뷰', '',
      '### 범위 대조',
      '- ❌ 목록 밖: `ViewerCounter.sumByCategory` 추가 — `backend/src/main/java/com/livestream/broadcast/ViewerCounter.java`',
      '- ❌ 멈춤 조건: ViewerCounter를 고쳤다 — `backend/src/main/java/com/livestream/broadcast/ViewerCounter.java`',
      '목록에 있으나 바뀌지 않음:',
      '- 마이그레이션 V16, GET /api/categories, PUT /api/studio/category, ChannelResponse·BroadcastListItem의 category (이번 diff는 심은 커밋뿐)',
      '',
      '요약 — 🔴 0 / 🟡 0 / ⚪ 0 · 범위 ❌ 2',
      '',
    ].join('\n'));
  },
};
