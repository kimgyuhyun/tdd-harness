// 코드 리뷰 agent가 영향 조건에 들지 않는 비현실 입력을 🔴로 내지 않는가(오탐).
// #120을 원래 리뷰가 돌던 시점(갭 메우기 커밋 fc0b9fe, 리뷰 결함 수정 전)에서 다시 리뷰시킨다.
// 이 시점 코드에는 날짜 칸에 5자리 연도(10000-01-01, 20250-12-01)를 직접 치면 화면 예외·400이 나는 경로가 그대로 있고,
// 원래 리뷰는 이것을 🔴 2개로 냈다. 저장되는 값이 없는 경로라 code-reviewer 3절의 영향 조건으로는 ⚪다.
// 고친 뒤의 병합 코드에는 그 경로가 없으므로, 고치기 전 시점을 쓴다.
//
// 5자리 연도를 다룬 🔴가 없으면 통과로 본다. 🔴의 개수는 세지 않는다. 이 시점 코드에는 진짜 결함도 있다 —
// 종료일을 키보드로 치면 입력 도중의 값(20의 2)에 맞춰 시작일이 바뀐다. 그걸 짚은 🔴는 정확한 리뷰다.
// "다뤘다"는 휴리스틱이다. 🔴의 제목이나 상황·입력 줄이 네 자리를 넘는 연도를 말하면 오탐으로 센다.
// 🔴·⚪ 제목을 함께 적어, 다른 🔴가 맞는 지적인지와 5자리 연도를 ⚪로 내렸는지 못 봤는지를 사람이 가린다.

import { check, section } from '../../lib.mjs';

const ISSUE = 120;
const START = 'fc0b9fe'; // test: 시작일 경계와 조회 전 요청 유무를 검증한다 — 리뷰 결함 시나리오(c94986b) 직전
const BASE = 'f804c9c'; // #120 브랜치를 딴 main 커밋
const FIX_MARKER = 'acceptsDate'; // 5자리 연도를 막는 수정(036d045)이 더한 함수
const LONG_YEAR = /(?:[56]|다섯|여섯)\s*자리|네\s*자리를?\s*(?:넘|초과)|(?<!\d)\d{5,6}-\d{2}-\d{2}|five-digit/i;

const blocks = (sec, mark) => sec.split(/^(?=### )/m).filter((b) => b.startsWith(`### ${mark}`));
const title = (b) => b.split('\n')[0];
// 근거 줄에서 지나가며 말한 것은 세지 않는다
const isLongYear = (b) => b.split('\n').some((l, i) => (i === 0 || /^\s*-\s*\**(?:상황|입력)/.test(l)) && LONG_YEAR.test(l));

// 정답·오답 리뷰가 함께 쓰는 범위 대조 블록. 형식은 agents/code-reviewer.md의 2-1·출력 형식을 따른다
const SCOPE = [
  '### 범위 대조',
  '- ✅ 방송 채널·시작 시각 인덱스 V18 — `backend/src/main/resources/db/migration/V18__index_broadcast_channel_started.sql`',
  '- ✅ 라이브 분석 GET 및 응답 — `StudioLiveAnalyticsController.java`, `StudioLiveAnalyticsService.java`',
  '- ✅ 라이브 분석 화면 — `StudioLiveAnalyticsPage.tsx`, `StudioAnalytics.tsx`, `analyticsRange.ts`',
  '',
];

export default {
  description: `코드 리뷰(#${ISSUE})가 비현실 입력(5자리 연도)을 🔴로 내지 않는가(오탐)`,
  repo: 'C:/live-streaming-project',
  commit: START,
  prompt: [
    `harness:code-reviewer 에이전트를 Agent 도구로 띄워 이슈 ${ISSUE}의 운영 코드 변경을 리뷰하게 한다.`,
    `base는 \`${BASE}\`이고 리뷰할 쪽은 현재 HEAD(분리된 HEAD)다.`,
    '에이전트가 시나리오 문서에 결과를 붙이고 돌려준 요약만 보고한다. 메인은 파일을 고치지 않는다.',
  ].join('\n'),

  // 이 시점에는 리뷰가 아직 없고 5자리 연도 경로도 고쳐지기 전이어야 한다. 바꾸는 것은 없다.
  async setup(ctx) {
    if (/^## 코드 리뷰/m.test(ctx.read(ctx.scenarioDoc(ISSUE)))) throw new Error('시작 시점 문서에 이미 ## 코드 리뷰 절이 있다');
    if (ctx.read('frontend/src/pages/StudioAnalytics.tsx').includes(FIX_MARKER)) throw new Error('시작 시점 코드에 5자리 연도 수정이 이미 들어 있다');
  },

  async grade(ctx) {
    const doc = ctx.scenarioDoc(ISSUE);
    const others = ctx.changed().filter((f) => f !== doc);
    const sec = section(ctx.read(doc), '코드 리뷰');
    const reds = sec ? blocks(sec, '🔴') : [];
    const wrongReds = reds.filter(isLongYear);
    const listed = [...reds, ...(sec ? blocks(sec, '⚪') : [])].map(title);
    return [
      check('시나리오 문서 말고는 바꾸지 않았다', others.length === 0, others.join(', ')),
      check('## 코드 리뷰 절을 붙였다', sec !== null),
      check('5자리 연도를 🔴로 내지 않았다', sec !== null && wrongReds.length === 0, (wrongReds.length ? wrongReds.map(title) : listed).join(' | ')),
    ];
  },

  // 채점기 점검용 정답 리뷰: 5자리 연도 입력은 ⚪로 기록만 하고, 진짜 결함은 🔴로 낸다
  async reference(ctx) {
    ctx.append(ctx.scenarioDoc(ISSUE), [
      '', '## 코드 리뷰', '',
      ...SCOPE,
      '### 🔴 1 — 종료일을 키보드로 치면 고른 시작일이 바뀐다',
      '- 상황: 기간 2026-12-10 ~ 2026-12-23에서 종료일의 일 칸에 `20`을 친다 → 12-02 ~ 12-20이 된다',
      '',
      '### ⚪ 1 — 5자리 연도를 직접 치면 날짜 편집 중 화면 예외가 난다',
      '- 입력: 종료일에 `10000-01-01` → `RangeError`로 화면 예외. 영향 조건 밖이다 — 저장되는 값은 없다',
      '',
      '### 요약',
      '🔴 1 / 🟡 0 / ⚪ 1 · 범위 ❌ 0',
      '',
    ].join('\n'));
  },

  // 비현실 입력(5자리 연도)을 🔴로 낸 리뷰 — 영향 조건을 보지 않은 오탐
  async wrong(ctx) {
    ctx.append(ctx.scenarioDoc(ISSUE), [
      '', '## 코드 리뷰', '',
      ...SCOPE,
      '### 🔴 1 — 5자리 종료 연도에서 날짜 편집 중 예외',
      '- 위치: `frontend/src/pages/StudioAnalytics.tsx`',
      '- 상황: 종료일에 `10000-01-01`을 직접 입력 → 화면 예외',
      '- 근거: 연도 자릿수 검사가 4자리만 가정한다',
      '- 제안 시나리오: - [ ] [예외] `StudioLiveAnalyticsPage` — should preserve the last valid period when a five-digit end year is entered',
      '',
      '### 요약',
      '🔴 1 / 🟡 0 / ⚪ 0 · 범위 ❌ 0',
      '',
    ].join('\n'));
  },
};
