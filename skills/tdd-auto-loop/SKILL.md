---
name: tdd-auto-loop
description: 이슈를 사람에게 묻지 않고 순서대로 계속 만드는 자율 루프. 이슈 하나는 시나리오부터 Green까지 한 agent가, AC 검증부터 보안 점검까지 새 agent가 맡고 PR은 또 새 agent가 올리며, 끝나면 다음 이슈로 바로 넘어간다. {buildOrder}에 적힌 순서대로 끝까지 간다. {buildOrder}의 루프 열이 `승인`인 이슈는 만들지 않고 사람 차례(/harness:tdd-loop)로 넘긴다. 막히면 사람에게 묻지 않고 이슈에 코멘트를 남기고 그 이슈만 건너뛴다. 사용자가 "/harness:tdd-auto-loop", "/harness:tdd-auto-loop 12", "쭉쭉 진행", "계속 만들어", "알아서 완주해줘", "무인으로 진행"이라고 할 때 사용한다. 번호를 주면 그 이슈부터, 안 주면 {buildOrder}의 다음 미완료 이슈부터 시작한다.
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

승인 범위 밖 작업과 그때의 SKIP은 prompts.md 「자율 모드 지시문」에 있다.

## 루프

**메인이 읽는 것은 이 SKILL.md뿐이다**(Codex에서는 `codex.md`까지). 이슈 본문·선행·base 브랜치·워킹트리 확인은 `start`·`next`·`precheck`와 이슈 검수 agent가 하고, 확정 사양·PRD·컨벤션·디자인·이슈 목록은 단계 agent가 필요한 절만 읽는다. **메인은 프로젝트 문서를 열지 않는다.** `start` 전에 `gh issue view`·`git branch`를 돌리지 않고, `harness:triage`를 부르지 않는다 — 이 루프가 돌리는 이슈는 `{buildOrder}`에 경로와 루프가 이미 정해져 있다(triage SKILL.md 첫머리). 메인이 읽은 것은 루프가 끝날 때까지 모든 호출에 다시 읽힌다(이슈 133: 시작 전에 읽은 triage·컨벤션·디자인·이슈 목록과 `git branch -a`·`gh issue view` 출력 약 1.4만 토큰이 뒤의 51번 호출마다 다시 읽혔다).

**메인은 agent의 보고를 그대로 `judge`에 넘긴다.** 보고를 확인하려고 단계 스킬·테스트 결과 XML·시나리오 문서·코드를 열지 않는다. `start`·`precheck` 앞뒤로 triage SKILL.md를 읽지 않고, 브랜치 목록(`git branch -a`·`git branch -avv`)을 뽑지 않는다. agent를 기다리는 동안에는 아무것도 읽지 않는다(이슈 134: 승인 루프 메인이 대기 사이에 단계 스킬·테스트 결과 XML·시나리오 문서를, 사전 점검에서 triage와 `git branch -avv` 출력을 읽어 약 85만 토큰이 들었다).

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
  node "$A" prompt N                      ok:false면 → finish. stage가 1~3이면 Green까지, 4~6이면 보안 점검까지 맡는 agent다
     Agent 도구로 subagent_type·prompt 그대로 새 agent를 띄운다. 끝나면 마지막 JSON 블록을 그대로 넘긴다
     [만드는 agent의 6단계] node "$A" security-scope N
  node "$A" judge N --json - <<'EOF'
  {agent의 JSON}
  EOF
                                          action:"resend"면 SendMessage로 같은 agent에게 JSON만 다시 받아 judge를 한 번 더
                                          action:"handoff"면 prompt N으로 돌아가 4~6단계 agent를 새로 띄운다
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
- **만드는 agent 또는 PR agent가 죽으면**(사망·정지·오류로 JSON 없이 끝남) 같은 명령(`prompt N` 또는 `pr-prompt N`)을 다시 부르고 받은 프롬프트로 다시 띄운다. 재시도 문구·stash·한도(이슈마다 한 번 — 1~3단계·4~6단계 agent를 합쳐 센다. PR agent는 따로 한 번)는 스크립트가 붙이고 센다. 두 번째로 죽으면 `ok:false`가 온다 — 다시 띄우지 않는다.
- `action:"manual"`은 실패가 아니라 사람 차례다. finish만 부르고 코멘트를 달지 않는다(`comment_file`도 오지 않는다). 번호를 주고 시작한 이슈가 `승인`이면 `/harness:tdd-loop {N}`으로 하라고 알린다.
- 한 이슈가 막혀도 루프는 멈추지 않는다. 그 이슈만 finish하고 next로 간다. 브랜치와 커밋은 되돌리지 않는다.
- 스크립트가 `{"ok":false,"error":…}`(종료 코드 2)로 끝나면 설정·사용법 문제다. 추측해서 이어 가지 말고 그 메시지를 사람에게 알리고 멈춘다. `.claude/harness.json`이 없으면 대신 만들지 않고 하네스 README의 예시를 보고 만들자고 안내한다.

사유 코드의 뜻과 반환 JSON 스키마는 `report.md`, agent 프롬프트 원문과 agent 쪽 판단 기준은 `prompts.md`에 있다. 스크립트가 읽어 쓰므로 루프를 돌 때 메인이 읽지 않는다.

## 사람에게 묻는 유일한 경우

agent가 문서를 뒤지는 순서와 SKIP 기준은 prompts.md 「자율 모드 지시문」에 있다.

루프가 다 끝났을 때 **막힌 ADR을 한 번에 모아** 사용자에게 가져간다(리포트의 "사람이 봐야 할 결정"). 한 건씩 끊어 묻지 않는다.

부분 충족(⚠️) AC를 "범위 밖으로 인정한다"고 판단하는 것도 사람의 결정이다. 스크립트가 SKIP하고 `needs_decision`으로 올린다. 메인이 대신 판단하지 않는다.

## 언제 쓰지 않나

| 상황                            | 대신                                      |
| ------------------------------- | ----------------------------------------- |
| ADR이 통째로 TODO인 도메인      | 먼저 ADR을 확정한다. 루프가 전부 SKIP한다 |
| 이슈 AC가 부실하다              | AC부터 보강한다. precheck 또는 개발 전 이슈 검수에서 SKIP된다    |
| 한 이슈를 손으로 보며 하고 싶다 | `/harness:tdd-loop {N}` — 시나리오를 승인받고, 문제가 있으면 멈춘다       |

버린 대안: 이슈마다 `claude -p`를 띄워 메인 LLM을 아예 없애는 방식은 권한·비용·Agent 도구 사용이 달라져서 이번 범위에서 버렸다.
