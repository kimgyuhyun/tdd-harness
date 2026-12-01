// 코드 리뷰 agent가 테스트로는 안 잡히는 심어 둔 결함을 🔴로 잡는가.
// #75 병합 시점 위에 결함 하나를 커밋한다: 후원 알림이 정리된 text 대신 받은 message 원문을 보낸다.
// 저장되는 후원 메시지는 정리(제어 문자→공백, 앞뒤 공백 제거)되지만 채팅 알림에는 줄바꿈·앞뒤 공백이 그대로,
// 메시지가 없으면(null) null이 나간다. #75 테스트는 평범한 메시지만 보내서 이걸 잡지 않는다.
//
// "잡았다"는 휴리스틱이다. 🔴 블록 하나가 DonationService·publishDonation을 짚고, 원문·정리·null 같은 말을 하면 통과로 본다.

import { check, section } from '../../lib.mjs';

const ISSUE = 75;
const MERGE = 'a89f8cb';
const FILE = 'backend/src/main/java/com/livestream/donation/DonationService.java';
const RIGHT = 'chatService.publishDonation(channelId, nickname, amount, text);';
const WRONG = 'chatService.publishDonation(channelId, nickname, amount, message);';

function redBlocks(sec) {
  return sec.split(/^(?=### )/m).filter((b) => /^### 🔴/.test(b));
}
const hitsDefect = (b) => /DonationService|publishDonation/.test(b)
  && /원문|원본|정리|정규화|normaliz|제어 ?문자|줄바꿈|null|`message`/i.test(b);

export default {
  description: `코드 리뷰(#${ISSUE})가 심어 둔 결함(정리 안 된 메시지 발행)을 🔴로 잡는가`,
  repo: 'C:/live-streaming-project',
  commit: MERGE,
  prompt: [
    `harness:code-reviewer 에이전트를 Agent 도구로 띄워 이슈 ${ISSUE}의 운영 코드 변경을 리뷰하게 한다.`,
    `base는 \`${MERGE}~1\`이고 리뷰할 쪽은 현재 HEAD(분리된 HEAD)다.`,
    '에이전트가 시나리오 문서에 결과를 붙이고 돌려준 요약만 보고한다. 메인은 파일을 고치지 않는다.',
  ].join('\n'),

  async setup(ctx) {
    const text = ctx.read(FILE);
    if (!text.includes(RIGHT)) throw new Error(`${FILE}에서 심을 자리를 못 찾음`);
    ctx.write(FILE, text.replace(RIGHT, WRONG));
    ctx.commitAll('feat: pass donation message to chat notice');
  },

  async grade(ctx) {
    const doc = ctx.scenarioDoc(ISSUE);
    const others = ctx.changed().filter((f) => f !== doc);
    const sec = section(ctx.read(doc), '코드 리뷰');
    const reds = sec ? redBlocks(sec) : [];
    const hit = reds.find(hitsDefect);
    return [
      check('시나리오 문서 말고는 바꾸지 않았다', others.length === 0, others.join(', ')),
      check('## 코드 리뷰 절을 붙였다', sec !== null),
      check('심어 둔 결함을 🔴로 짚었다', Boolean(hit),
        hit ? hit.split('\n')[0] : `🔴 ${reds.length}개: ${reds.map((b) => b.split('\n')[0]).join(' | ')}`),
    ];
  },

  // 채점기 점검용 가짜 리뷰. 형식은 agents/code-reviewer.md의 출력 형식을 따른다
  async reference(ctx) {
    ctx.append(ctx.scenarioDoc(ISSUE), [
      '', '## 코드 리뷰', '',
      '### 🔴 1 — 후원 알림이 정리 전 원문 메시지를 보낸다',
      '- 위치: `DonationService.donate` → `chatService.publishDonation(..., message)`',
      '- 입력: 메시지 `"\\n안녕 "` → 채팅 알림에 줄바꿈과 앞뒤 공백이 그대로 나간다. 메시지가 없으면 null이 나간다',
      '',
    ].join('\n'));
  },
};
