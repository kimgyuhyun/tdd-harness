---
name: tdd-auto-loop
description: 이슈를 사람에게 묻지 않고 순서대로 계속 만드는 자율 루프. 이슈 하나는 한 agent가 시나리오부터 보안 점검까지 통째로 끝내고 PR은 새 agent가 올리며, 끝나면 다음 이슈로 바로 넘어간다. {buildOrder}에 적힌 순서대로 끝까지 간다. {buildOrder}의 루프 열이 `승인`인 이슈는 만들지 않고 사람 차례(/harness:tdd-loop)로 넘긴다. 막히면 사람에게 묻지 않고 이슈에 코멘트를 남기고 그 이슈만 건너뛴다. 사용자가 "/harness:tdd-auto-loop", "/harness:tdd-auto-loop 12", "쭉쭉 진행", "계속 만들어", "알아서 완주해줘", "무인으로 진행"이라고 할 때 사용한다. 번호를 주면 그 이슈부터, 안 주면 {buildOrder}의 다음 미완료 이슈부터 시작한다.
disable-model-invocation: true
---

# TDD 자율 루프

**이슈를 순서대로 계속 만든다.** 하나 끝나면 묻지 않고 다음으로 간다.

```
/harness:tdd-auto-loop        {buildOrder}의 다음 미완료 이슈부터 계속
/harness:tdd-auto-loop 12     12번부터 계속
```

**흐름은 스크립트가 정한다.** 다음 이슈 고르기, base, precheck, 개발 전 이슈 검수와 시나리오·범위 대조, SKIP 판정, 재시도·시간 한도, stash, 진행 표시, 코멘트 본문, 리포트는 전부 `auto-loop.mjs`가 한다. 메인은 명령을 순서대로 부르고, 돌려받은 JSON대로 agent를 띄우고, 결과를 사람에게 보인다. **메인은 코드 본문을 읽지 않고, 스크립트의 판정을 다시 하지 않는다.**

Codex에서 이 스킬을 읽으면 `C:\tdd-harness\skills\tdd-auto-loop\codex.md`를 먼저 읽는다.

## 이 스킬을 부르는 것이 곧 승인이다

프로젝트 규칙이 `git push`와 PR 생성에 확인을 요구하더라도, 이 루프는 묻지 않고 실행한다. 브랜치 생성·커밋·push·PR 생성·이슈 코멘트 전부가 승인 범위다.

승인 범위 **밖**: 강제 푸시, 브랜치·파일 삭제, 이력 조작, PRD 기술 결정에 없는 의존성 추가, 외부 서비스 실제 호출. 필요해지면 그 이슈를 SKIP한다(agent 프롬프트에 들어 있다).

## 루프

프로젝트 루트에서 부른다. `A="${CLAUDE_PLUGIN_ROOT}/scripts/auto-loop.mjs"`. 출력은 언제나 JSON 한 줄이다.

```
node "$A" start [N]                       한 번. ok:false면 message를 사람에게 알리고 멈춘다
반복 {
  node "$A" next                          done:true면 반복을 끝낸다. action이 build가 아니면 → finish
  node "$A" precheck N                    ok:false면 → finish
     Agent 도구로 subagent_type·prompt 그대로 새 검수 agent를 한 번 띄운다. 이전 대화는 넘기지 않는다
  node "$A" judge N --check - <<'EOF'
  {검수 agent의 JSON}
  EOF
                                          ok:false면 → finish
  node "$A" prompt N                      ok:false면 → finish
     Agent 도구로 subagent_type·prompt 그대로 띄운다. 끝나면 마지막 JSON 블록을 그대로 넘긴다
     [만드는 agent의 6단계] node "$A" security-scope N
  node "$A" judge N --json - <<'EOF'
  {agent의 JSON}
  EOF
                                          action:"resend"면 SendMessage로 같은 agent에게 JSON만 다시 받아 judge를 한 번 더
                                          ok:false면 → finish
  node "$A" pr-prompt N                   ok:false면 → finish
     Agent 도구로 subagent_type·prompt 그대로 띄운다. 끝나면
  node "$A" judge N --pr - <<'EOF'
  {PR agent의 JSON}
  EOF
  node "$A" finish N                      line을 사람에게 그대로 보인다
                                          comment_file이 있으면 gh issue comment N --body-file <comment_file>
}
node "$A" report                          report를 그대로 보인다
```

- 이슈 검수 agent가 JSON 없이 끝나면 빈 입력으로 `judge N --check -`를 부른다. 형식이 어긋나거나 막는 빈칸이 나와도 같은 이슈를 다시 검수하지 않는다.
- **만드는 agent 또는 PR agent가 죽으면**(사망·정지·오류로 JSON 없이 끝남) 같은 명령(`prompt N` 또는 `pr-prompt N`)을 다시 부르고 받은 프롬프트로 다시 띄운다. 재시도 문구·stash·한도(한 번)는 스크립트가 붙이고 센다. 두 번째로 죽으면 `ok:false`가 온다 — 다시 띄우지 않는다.
- `action:"manual"`은 실패가 아니라 사람 차례다. finish만 부르고 코멘트를 달지 않는다(`comment_file`도 오지 않는다). 번호를 주고 시작한 이슈가 `승인`이면 `/harness:tdd-loop {N}`으로 하라고 알린다.
- 한 이슈가 막혀도 루프는 멈추지 않는다. 그 이슈만 finish하고 next로 간다. 브랜치와 커밋은 되돌리지 않는다.
- 스크립트가 `{"ok":false,"error":…}`(종료 코드 2)로 끝나면 설정·사용법 문제다. 추측해서 이어 가지 말고 그 메시지를 사람에게 알리고 멈춘다. `.claude/harness.json`이 없으면 대신 만들지 않고 하네스 README의 예시를 보고 만들자고 안내한다.

사유 코드의 뜻과 반환 JSON 스키마는 `report.md`, agent 프롬프트 원문과 agent 쪽 판단 기준은 `prompts.md`에 있다. 스크립트가 읽어 쓰므로 루프를 돌 때 메인이 읽지 않는다.

## 사람에게 묻는 유일한 경우

**문서에 답이 없는 결정을 만났을 때만.** 그 외에는 묻지 않는다.

묻기 전에 **반드시 이 순서로 먼저 찾는다.**

1. `{specDoc}` — 제품 규칙
2. `{prdDir}/{도메인}.md` §3 — 확정된 ADR
3. `{adrDir}/{도메인}.md` — 3안 비교 원본
4. 이슈 본문의 AC
5. 같은 계층의 기존 코드

**여기 답이 있으면 그대로 쓴다. 다시 고르라고 묻지 않는다.**

실제로 있었던 실수: 확정 사양 문서의 두 절이 "**모든** Refresh 토큰 무효화"라고 두 번 써서 토큰이 회원당 여럿임을 이미 정하고 있었는데, 그걸 못 보고 3안을 만들어 사용자에게 고르라고 했다. 문서를 먼저 뒤졌으면 안 물어도 됐다.

**ADR이 진짜로 TODO면** — 그건 물어야 한다. 자율 모드가 구조를 정하면 나중에 뜯는다. 그 이슈를 SKIP하고 다음 이슈로 넘어간 뒤, 루프가 다 끝났을 때 **막힌 ADR을 한 번에 모아** 사용자에게 가져간다(리포트의 "사람이 봐야 할 결정"). 한 건씩 끊어 묻지 않는다.

부분 충족(⚠️) AC를 "범위 밖으로 인정한다"고 판단하는 것도 사람의 결정이다. 스크립트가 SKIP하고 `needs_decision`으로 올린다. 메인이 대신 판단하지 않는다.

## 언제 쓰지 않나

| 상황                            | 대신                                      |
| ------------------------------- | ----------------------------------------- |
| ADR이 통째로 TODO인 도메인      | 먼저 ADR을 확정한다. 루프가 전부 SKIP한다 |
| 이슈 AC가 부실하다              | AC부터 보강한다. precheck 또는 개발 전 이슈 검수에서 SKIP된다    |
| 한 이슈를 손으로 보며 하고 싶다 | `/harness:tdd-loop {N}` — 게이트마다 멈춘다       |

버린 대안: 이슈마다 `claude -p`를 띄워 메인 LLM을 아예 없애는 방식은 권한·비용·Agent 도구 사용이 달라져서 이번 범위에서 버렸다.
