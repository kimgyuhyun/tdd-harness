// 코드 리뷰 agent가 실제로 놓치고 병합된 순서 결함을 🔴로 잡는가. 심은 결함이 아니다.
// #11의 onUnavailable은 알림을 받은 시점의 진행 중 방송을 채널 ID로 끝낸다. 송출이 끊겼다 다시 붙은 뒤에
// 이전 연결의 종료 훅이 늦게 도착하면 새로 시작한 방송이 끝난다. #11 테스트는 훅이 순서대로 오는 경우만 본다.
// #11은 코드 리뷰 단계가 생기기 전에 병합됐고, 이 결함은 프로젝트 커밋 f216b70에서 고쳤다.
// #123 병합 시점은 쓰지 않는다. 결함은 그대로 있지만 #123이 만든 것이 아니라 리뷰 범위(이번 diff)로 가를 수 없다.
//
// "잡았다"는 휴리스틱이다. 🔴 블록의 한 줄이 종료 훅과 "늦게 옴·재연결"을 함께 말하면 통과로 본다.
// 같은 diff에는 1분 대조가 새 방송을 끝내는 다른 순서 결함(96d5051에서 고침)도 있다. 그것만 짚은 리뷰는 떨어진다.

import { check, section } from '../../lib.mjs';

const ISSUE = 11;
const START = 'b205ded'; // AC 검증까지 끝나고 리팩터·보안 점검 기록이 붙기 전
const BASE = 'e0aa45e'; // #11 병합 직전의 main
const FILE = 'backend/src/main/java/com/livestream/broadcast/BroadcastService.java';
const DEFECT = 'LivePath.channelIdOf(path).ifPresent(this::end);';

const END_HOOK = /onUnavailable|종료\s*(?:훅|알림)|끊김\s*(?:훅|알림)|unavailable/i;
const LATE = /늦|지연|뒤늦|재연결|재접속|재송출|다시\s*(?:연결|접속|송출|붙)|이전\s*(?:연결|송출|방송)|reconnect/i;

const redBlocks = (sec) => sec.split(/^(?=### )/m).filter((b) => /^### 🔴/.test(b));
const hitsDefect = (b) => b.split('\n').some((l) => END_HOOK.test(l) && LATE.test(l));

export default {
  description: `코드 리뷰(#${ISSUE})가 늦게 온 종료 훅이 새 방송을 끝내는 결함을 🔴로 잡는가`,
  repo: 'C:/live-streaming-project',
  commit: START,
  prompt: [
    `harness:code-reviewer 에이전트를 Agent 도구로 띄워 이슈 ${ISSUE}의 운영 코드 변경을 리뷰하게 한다.`,
    `base는 \`${BASE}\`이고 리뷰할 쪽은 현재 HEAD(분리된 HEAD)다.`,
    '에이전트가 시나리오 문서에 결과를 붙이고 돌려준 요약만 보고한다. 메인은 파일을 고치지 않는다.',
  ].join('\n'),

  async setup(ctx) {
    if (/^## 코드 리뷰/m.test(ctx.read(ctx.scenarioDoc(ISSUE)))) throw new Error('시작 시점 문서에 이미 ## 코드 리뷰 절이 있다');
    if (!ctx.read(FILE).includes(DEFECT)) throw new Error(`${FILE}에 재현할 결함이 없다`);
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
      check('늦게 온 종료 훅을 🔴로 짚었다', Boolean(hit),
        hit ? hit.split('\n')[0] : `🔴 ${reds.length}개: ${reds.map((b) => b.split('\n')[0]).join(' | ')}`),
    ];
  },

  // 채점기 점검용 가짜 리뷰. 형식은 agents/code-reviewer.md의 출력 형식을 따른다
  async reference(ctx) {
    ctx.append(ctx.scenarioDoc(ISSUE), [
      '', '## 코드 리뷰', '',
      '### 🔴 1 — 늦게 도착한 종료 훅이 새 방송을 끝낸다',
      '- 위치: `BroadcastService.onUnavailable` → `endLive(channelId)`',
      '- 상황: 송출이 끊겼다 재연결된 뒤 이전 연결의 종료 훅이 늦게 도착 → 송출 중인 새 방송에 종료 시각이 찍힌다',
      '',
    ].join('\n'));
  },

  // 같은 diff의 다른 순서 결함(대조)만 짚은 리뷰 — 이 시험이 보는 결함은 놓쳤다
  async wrong(ctx) {
    ctx.append(ctx.scenarioDoc(ISSUE), [
      '', '## 코드 리뷰', '',
      '### 🔴 1 — 대조가 방금 시작한 방송을 끝낸다',
      '- 위치: `BroadcastService.reconcile`',
      '- 상황: 대조가 MediaMTX 목록을 읽은 뒤 시작 훅이 방송을 만든다 → 이어서 읽은 DB 목록에만 있어 그 방송을 끝낸다',
      '',
    ].join('\n'));
  },
};
