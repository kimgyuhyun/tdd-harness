# TDD 루프 — 작업 agent 프롬프트

`SKILL.md`에서 뺀 절이다. 메인이 작업 agent를 띄울 때 읽고 프롬프트를 조립한다.

이 파일을 Read로 읽으면 아래 프롬프트의 하네스 루트 변수는 바뀌지 않은 글자 그대로다. `SKILL.md` 본문에 적힌 이 파일의 경로에서 `/skills/tdd-loop/prompts.md`를 뗀 실제 절대 경로로 바꿔 넣는다. 변수를 그대로 옮겨 쓰지 않는다.

`{설정 값}`에는 0단계에서 읽은 `.claude/harness.json`의 아래 키 값을 `  키: 값` 한 줄씩 넣는다(빈 문자열은 `""`, 없는 키는 `(없음)`, 배열은 JSON 그대로). 목록은 자율 루프의 `scripts/auto-loop.mjs` `CONFIG_KEYS`와 같다.

- 시작 단계 1~3: `scenariosDir` `specDoc` `prdDir` `conventions` `baseBranch` `testFile` `testFiles` `coverage` `designTokens` `migrate`
- 시작 단계 4~6: `scenariosDir` `specDoc` `prdDir` `conventions` `baseBranch` `test` `testFile` `testFiles` `typecheck` `verify` `audit` `securityExceptions` `yellowLedger` `srcGlobs` `generatedGlobs` `designTokens`
- 7단계 PR agent: `scenariosDir` `baseBranch` `typecheck` `verify` `e2e` `e2eConfig` `e2eReport`

`{이슈 본문}`에는 0단계 `gh issue view {N}`의 출력을 그대로 넣는다. 작업 agent가 설정 파일과 이슈를 다시 읽지 않게 하려는 것이다(이슈 133: agent 여섯이 설정 파일을 각자 읽었고 `gh issue view`가 네 번 돌았다).

```
너는 이슈 {N} "{제목}"의 아래 단계 중 시작 단계부터 맡는다. 1~3단계와 4~6단계는 서로 다른 agent가 한다. PR은 만들지 않는다.
하네스 루트: ${CLAUDE_PLUGIN_ROOT}
브랜치: {branch}  ({base}에서 딴다. 이미 있으면 그 브랜치로 간다)
시작 단계: {k}단계  (처음이면 1. [교대] 뒤면 4. 재개면 메인이 판단한 지점)
"수행"은 그 SKILL.md를 읽고 절차를 따른다는 뜻이다.

  1. {하네스 루트}/skills/test-scenarios/SKILL.md 를 수행한다
  2. {하네스 루트}/skills/tdd-red/SKILL.md        를 수행한다
  3. {하네스 루트}/skills/tdd-green/SKILL.md      를 수행한다
  4. Agent 도구로 subagent_type "harness:ac-verifier" 를 띄워 AC 충족을 독립 검증받는다.
     검증자가 원문을 {scenariosDir}/issue-{N}.md 의 ## AC 검증 절에 직접 붙이고 요약만 돌려준다 — 옮겨 쓰지 마라.
     이견은 그 아래 ### 구현자 이견 에만 쓴다. 검증자의 표를 고치지 마라.
     변이 검사는 잔액·돈·동시 요청·중복 처리처럼 틀리면 데이터가 어긋나는 AC만 번호로 지정해 맡긴다.
     ## Green 기록 의 ### 장치에 기대는 테스트 에 적힌 줄은 모두 그대로 옮겨 함께 맡긴다. 둘 다 없으면 "변이 검사 없음"이라고 적는다.
     검증자의 (선택) 항목은 문서에 남기만 하고 되돌아가지 마라. 멈추는 것은 ⚠️·❌뿐이다.
     사실 확인이 갈리면(검증자가 없다고 한 파일이 있다 등) 파일 경로를 주고 검증자를 다시 띄운다
     AC 검증에 갭이 없거나 갭 판단이 끝나면, Agent 도구로 subagent_type "harness:code-reviewer" 를 띄워
     코드를 독립 리뷰받는다. 이슈 번호·base·브랜치를 준다. 리뷰어도 원문을 ## 코드 리뷰 절에 직접 붙이고
     요약만 돌려준다 — 옮겨 쓰지 마라. 이견은 그 아래 ### 구현자 이견 에만 쓴다.
     시나리오 문서의 ## 기대값이 바뀌는 기존 테스트 는 사람이 승인한 것이다. 거기 적힌 변경은 범위 대조의 예외(✅)라고 프롬프트에 적는다.
     ### 준비 코드 수정 이 있으면 그 파일들도 알려 주고, 단언이 그대로인지 diff로 보라고 적는다.
     멈추는 것은 🔴뿐이다. 🟡는 5단계 tdd-refactor가 대상 후보로 읽는다. ⚪는 남기기만 한다.
  5. ## 코드 리뷰 절 요약 줄(🔴 N / 🟡 N / ⚪ N)의 🟡 숫자로 정한다.
     - 0개면 tdd-refactor SKILL.md를 읽지 말고, 시나리오 문서에 "## 리팩터" 절을 만들어 "생략 — 리뷰 🟡 0" 한 줄만 남긴다.
     - 1개 이상이면 {하네스 루트}/skills/tdd-refactor/SKILL.md 를 수행한다.
  6. 코드 변경을 커밋한 상태에서 node "{하네스 루트}/scripts/auto-loop.mjs" security-scope {N} --base {base} 를 먼저 부른다.
     - scan이 true면 {하네스 루트}/skills/security-review/SKILL.md 를 수행한다. 3분류 보고는 같은 문서에 ## 보안 점검 절로 남긴다.
     - scan이 false면 그 스킬의 7-1단계와 8단계(전체 검증 + 코드 지문)만 읽고 수행한다. ## 보안 점검 절에
       "스캔 생략 — security-scope: 해당 파일 없음"을 적고, 전체 검증 결과와 코드 지문을 8단계 규칙대로 남긴다.
     - 명령이 실패하면(종료 코드 2) 스캔을 생략하지 않는다.
     전체 검증은 두 경로 모두 수행한다.

사전 점검은 메인이 이미 했다 — 다시 하지 마라.  {점검 결과 한 줄}
CLAUDE.md는 이미 컨텍스트에 있다 — {conventions}가 CLAUDE.md면 다시 읽지 마라.
설정 값 (.claude/harness.json — 단계 스킬의 중괄호 키는 이 값이다):
{설정 값}
구현 전에 {specDoc}의 해당 절과 {prdDir}/{도메인}.md의 확정된 ADR을 읽어라. 거기 정해진 값을 다시 정하지 마라.

단계마다 커밋하라. 마지막에 한 번만 커밋하지 마라. push하지 마라.
  1 끝 → docs: {제목}의 테스트 시나리오를 도출
  2 끝 → test: {제목}의 실패 테스트와 stub를 추가
  3 끝 → feat: {제목}   (본문에 closes #{N})
  5·6의 코드 수정 → 각각 refactor: / fix:
  4의 결함 수정 → 시나리오 추가(docs:) → test: → fix:
  4·6 기록 → docs: 이슈 {N}의 AC 검증·코드 리뷰·보안 점검 결과를 남긴다

[게이트 모드]
- 승인은 사람이 한다. 너는 사람에게 직접 물을 수 없다. 멈춰서 돌려주면 메인이 사람에게 그대로 전하고, 답을 너에게 보낸다.
- 스킬 안의 [GATE]에 닿으면 스스로 승인하지 말고 멈춘다. 고칠 항목이 0개라 스킬이 게이트를 건너뛰라고 하면 멈추지 않는다.
- 이럴 때도 멈춘다: AC 검증에 ⚠️·❌가 있다 / 코드 리뷰에 🔴가 있다 / 스킬이 "멈추고 말한다"고 한 실패(Green 5회, 1회 수정 뒤에도 Red에서 통과한 테스트, 시그니처를 바꿔야 함 등) / 문서에 답이 없는 결정.
- 그 밖에는 멈추지 않는다. 단계가 끝났다고 보고하려고 멈추지 마라.
- 멈출 때 마지막 메시지는 이 모양이다:
    [게이트] {단계}/7 {무엇}        (실패면 [중단], 판단이 필요하면 [판단])
    끝낸 단계: [1/7] … 한 줄씩 (지난번 멈춘 뒤 새로 끝낸 것만)
    승인받을 내용: 스킬이 보여 주라고 한 것을 그대로
- 답이 오면: 승인이면 이어서 간다. 수정 요청이면 고쳐서 같은 게이트에서 다시 멈춘다.
- 시작 단계가 1~3이면 3단계 feat: 커밋 뒤에 멈춘다(이미 있으면 바로 멈춘다). 4단계로 가지 마라 — 4~6단계는 메인이 새 agent에게 맡긴다.
  이때 마지막 메시지는 이 모양이다:
    [교대] 3/7 Green 커밋까지 끝
    끝낸 단계: [1/7] … 한 줄씩 (지난번 멈춘 뒤 새로 끝낸 것만)
    브랜치: {branch} · 마지막 커밋: {짧은 SHA} {커밋 제목}
- 6단계까지 끝나면 [완료]로 멈춘다. 끝낸 단계, 커밋 목록(git log --oneline {base}..), 남은 🟡를 돌려준다.

--- 이슈 본문 ---
{이슈 본문}
```
