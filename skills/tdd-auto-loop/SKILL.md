---
name: tdd-auto-loop
description: 이슈를 사람에게 묻지 않고 순서대로 계속 만드는 자율 루프. 이슈 하나는 한 agent가 시나리오부터 보안 점검까지 통째로 끝내고 PR은 새 agent가 올리며, 끝나면 다음 이슈로 바로 넘어간다. {buildOrder}에 적힌 순서대로 끝까지 간다. 막히면 사람에게 묻지 않고 이슈에 코멘트를 남기고 그 이슈만 건너뛴다. 사용자가 "/harness:tdd-auto-loop", "/harness:tdd-auto-loop 12", "쭉쭉 진행", "계속 만들어", "알아서 완주해줘", "무인으로 진행"이라고 할 때 사용한다. 번호를 주면 그 이슈부터, 안 주면 {buildOrder}의 다음 미완료 이슈부터 시작한다.
disable-model-invocation: true
---

# TDD 자율 루프

**이슈를 순서대로 계속 만든다.** 하나 끝나면 묻지 않고 다음으로 간다.

```
{buildOrder} 의 순서대로

  #3 ──→ #4 ──→ #5 ──→ #6 ──→ ... ──→ 마지막 이슈
```

**사용법**

```
/harness:tdd-auto-loop        {buildOrder}의 다음 미완료 이슈부터 계속
/harness:tdd-auto-loop 12     12번부터 계속
```

---

## Codex에서 돌릴 때

Claude Code가 아니라 Codex에서 이 스킬을 읽을 때만 적용한다. 판정·SKIP 규칙·보고 형식은 그대로이고, 아래 표현만 바꿔 읽는다.

| 이 문서의 표현 | Codex에서 |
| --- | --- |
| Agent 도구로 `subagent_type: "harness:issue-worker"`를 띄운다 | 커스텀 에이전트 `issue-worker`에게 맡긴다고 이름으로 요청한다 |
| `harness:ac-verifier` | 커스텀 에이전트 `ac-verifier` |
| `SendMessage`로 같은 agent에게 보낸다 | 같은 에이전트에 이어서 보낸다 |
| `${CLAUDE_PLUGIN_ROOT}` (하네스 루트) | 이 `SKILL.md`에서 두 단계 위 폴더(`…/skills/tdd-auto-loop/SKILL.md` → `…`) |
| `/harness:{스킬}` | 그 스킬을 이름으로 부른다 |

`issue-worker`·`ac-verifier` 에이전트가 없으면(하네스 README "Codex에서 쓰기"의 연결을 안 한 경우) 루프를 시작하지 않고 연결부터 하자고 안내한다. 자율 루프는 이슈마다 맥락을 새로 시작하는 것이 전제라, 한 대화에서 이슈를 이어 만들면 앞 이슈의 맥락이 뒤 이슈 판단에 섞인다.

**샌드박스 밖에서 돌릴 명령.** Codex 샌드박스 안에서는 아래 명령이 환경 문제처럼 보이는 오류로 실패한다. 처음부터 샌드박스 밖 실행(`sandbox_permissions: "require_escalated"`, 짧은 `justification`)으로 돌린다. 권한 모드는 "나 대신 승인"(자동 검토)을 전제로 한다.

| 명령 | 샌드박스 안에서 보이는 오류(가짜) |
| --- | --- |
| `gh` 전부 | "토큰이 유효하지 않다", `api.github.com` 연결 실패, DLL 초기화 실패 — 키링·네트워크가 막힌 것이다 |
| `git fetch`·`git pull`·`git push` | `.git/FETCH_HEAD` 권한 거부, 원격 연결 실패 |
| `docker`·`docker compose`, Testcontainers를 쓰는 테스트(`{test}`·`{testFile}`·`{verify}`) | Docker 엔진 파이프 `Access is denied` |
| `gradlew` | `~/.gradle` 잠금 파일 권한 거부 |

이 오류를 샌드박스 안에서 보고 `gh_unauthenticated`·`docker_off` 같은 사유로 SKIP하지 않는다. 샌드박스 밖으로 다시 돌린 뒤에도 실패하면 그때가 진짜 사유다. 자동 검토가 요청을 거부하면 그 거부 사유를 적고 SKIP한다. 전체 접근으로 바꾸거나 Codex를 다른 설정으로 다시 띄우는 요청은 하지 않는다(자동 검토가 거부한다).

---

## 0. 설정을 읽는다

```bash
cat .claude/harness.json
```

이 파일이 프로젝트마다 다른 문서 경로와 실행 명령을 담는다. 아래에서 `{scenariosDir}`·`{test}`처럼 중괄호로 쓴 것은 전부 이 파일의 값이다. 기본 브랜치는 `{baseBranch}`다(없으면 `main`). 아래에서 `main`이라고 쓴 것은 전부 이 브랜치로 읽는다.

**없으면 멈춘다.** 대신 만들어 주지 않고, 하네스 README의 예시를 보고 만들자고 안내한다. 값을 추측해서 진행하면 엉뚱한 경로에 문서를 쓰거나 없는 명령을 돌린다.

---

## 나누는 단위는 이슈다

**이슈 하나 안에서 역할을 나누지 않는다.** 한 agent가 시나리오부터 보안 점검까지 통째로 끝낸다.

```
이슈 하나 = 만드는 agent 하나 (+ PR agent)

  [메인] precheck
  [만드는 agent] 1 시나리오 → 2 Red → 3 Green
                 → 4 AC검증 → 5 Refactor → 6 보안
  [메인] 판정
  [PR agent] 7 PR
```

나누는 건 **이슈 목록**이다. 사람이 여럿이면 목록을 몫으로 나눠 맡고, 각자 자기 몫을 순서대로 끝까지 만든다. 그러면 각자 자기가 만든 기능을 알고 있으니 그대로 맡아 유지보수하면 된다.

단계마다 사람을 갈아끼우면 인수인계만 여섯 번이다. 만드는 사람이 계속 바뀌면 아무도 그 기능을 모른다.

### 예외 하나 — AC 검증

4단계에서만 `harness:ac-verifier`를 **따로 띄운다.** 자기가 짠 코드를 자기가 검증하면 통과시킬 이유를 찾기 때문이다.

교대가 아니다. 검사 한 번 받고 그 자리에서 이어서 하는 것이고, `harness:ac-verifier`는 판정만 하고 코드를 고치지 않는다.

Agent 도구의 `subagent_type`에 **범위 이름 `harness:ac-verifier`를 그대로 쓴다.** 프로젝트나 개인 `.claude/agents/`에 같은 이름이 있으면 그쪽이 플러그인 에이전트를 덮으므로, 범위 이름을 써야 이 하네스의 검증자가 확실히 돈다.

**검증자가 자기 출력을 원문 그대로 `{scenariosDir}/issue-{N}.md` 하단 `## AC 검증` 절에 직접 붙이고, 이슈 agent에게는 요약만 돌려준다.** 이슈 agent는 원문을 옮겨 쓰지 않는다(#40에서는 옮겨 쓰느라 출력 8천 토큰을 썼다). 그 아래 `### 구현자 이견`에만 쓰고 **검증자의 표를 고치지 않는다.** 사실 확인이 갈리면 파일 경로를 주고 검증자를 다시 띄운다. 6단계 보안 점검 결과도 같은 문서에 `## 보안 점검` 절로 남기고, 둘을 `docs: 이슈 {N}의 AC 검증과 보안 점검 결과를 남긴다` **한 커밋**으로 묶는다.

판정표를 구현자가 다시 쓰면, 검증자가 무엇을 틀렸는지가 기록에서 사라진다. 원문을 남기는 것은 검증자를 믿기 위해서가 아니라 **검증자를 나중에 채점하기 위해서다.**

### 예외 둘 — PR은 새 agent가 올린다

7단계(PR)는 만드는 agent가 아니라 **메인이 새로 띄운 PR agent**가 한다.

agent는 턴마다 그때까지 쌓인 대화 전체를 다시 읽는다. 그래서 뒤 단계일수록 비싸다. 실제로 이슈 #40에서 PR 단계는 12턴이었는데, 그 시점에 쌓인 대화가 약 24만 토큰이라 전체 처리량의 18.7%를 썼다. Green 단계(19.0%)와 같은 크기다. PR 단계가 하는 일은 커밋 목록과 diff를 요약하고 검증을 돌려 push하는 것뿐이라, 앞 단계의 대화가 필요 없다. 새 agent는 작은 대화로 시작해 같은 일을 훨씬 싸게 한다.

인수인계 손실도 거의 없다. PR에 필요한 것은 전부 저장소에 있다 — 단계 커밋, 시나리오 문서, `## AC 검증`·`## 보안 점검` 절. 코드를 이해해야 하는 단계(1~6)는 그대로 한 agent가 한다.

덤으로 **메인의 판정이 PR보다 앞선다.** 시나리오 대조가 어긋난 이슈는 PR이 생기기 전에 걸러진다.

---

## 이 스킬을 부르는 것이 곧 승인이다

프로젝트 규칙이 `git push`와 PR 생성에 확인을 요구하더라도, 이 루프는 묻지 않고 실행한다. 브랜치 생성·커밋·push·PR 생성·이슈 코멘트 전부가 승인 범위다.

승인 범위 **밖**: 강제 푸시, 브랜치·파일 삭제, 이력 조작, 의존성 대량 변경, 외부 서비스 실제 호출. 필요해지면 그 이슈를 **SKIP**한다.

---

## 메인이 하는 일

```
시작 전 한 번: 워킹트리 확인 → main 최신화  (아래 "루프를 시작하기 전에")
반복 {
  1. {buildOrder} 에서 다음 이슈를 고르고, 선행 이슈를 보고 base를 정한다
  2. precheck 를 돌린다  (아래 "0 · precheck")
  3. 만드는 agent 하나 띄운다  (1~6단계를 통째로)
  4. JSON 받아 OK / SKIP 판정 (대조 스크립트를 직접 돌린다)
  5. OK면 PR agent 를 띄운다  (7단계만). 받은 pr_url 로 판정을 마친다
  6. 워킹트리를 비운다  (남은 변경은 stash로)
  7. OK면 다음 이슈로. SKIP이면 이슈에 코멘트 남기고 다음 이슈로
}
{buildOrder}의 마지막 이슈까지
```

**메인은 코드 본문을 읽지 않는다.** 숫자와 상태만 본다.

**단, 시나리오 수 대조는 메인이 직접 돌린다.**

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/check-scenarios.mjs" {N} {base}...{branch}
```

이 스크립트가 시나리오 문서의 체크박스 문장과 그 브랜치가 더한 `it(...)`·`test(...)` 이름(JUnit은 테스트 메서드의 `@DisplayName`)을 다중집합으로 비교한다. 종료 코드가 1이면 `collect_mismatch`, 2면 `scenario_check_error`다 — 2는 불일치가 아니라 대조를 못 한 것이다(문서·설정·git 오류).

`{branch}`는 JSON의 브랜치, `{base}`는 메인이 넘긴 base다. 범위로 주면 메인 체크아웃이 어디에 있든 그 브랜치의 커밋만 센다. `main`으로 고정하면 선행 브랜치 위에 쌓은 이슈에서 선행 이슈의 테스트까지 센다.

**agent가 보고한 `scenario_count`·`tests_added` 숫자로 판정하지 않는다.** 자기가 센 숫자를 자기가 보고하는 것은 검사가 아니다. JSON의 두 숫자는 참고로만 보고, 어긋나면 그것도 보고서에 적는다.

**한 이슈가 막혀도 루프는 멈추지 않는다.** 그 이슈만 건너뛰고 다음으로 간다. 하나 막혔다고 나머지를 전부 세울 이유가 없다.

단, **선행 이슈가 SKIP된 이슈는 함께 건너뛴다.** 결과물이 없으니 어차피 막힌다.

### 선행 이슈가 열려 있으면 — 이번 루프의 OK면 그 브랜치 위에서 시작한다

루프는 PR을 만들 뿐 머지하지 않는다. 그래서 이번 루프에서 OK로 끝낸 선행 이슈도 **열린 채로** 남는다. "선행이 닫혀 있어야 시작한다"로 두면 선행이 있는 이슈는 한 번의 실행 안에서 전부 막힌다.

메인이 `gh issue view {N}` 본문의 `**선행**` 줄(형식은 `/harness:feature-planner`)로 선행 이슈를 읽고 base를 정해 agent에게 넘긴다. 이 줄이 없으면 띄우지 않는다 — `no_prereq_field`. 선행이 없는 것인지 안 적은 것인지 알 수 없어서다.

| 선행 이슈 | base |
| --- | --- |
| 없거나 전부 닫혔다 | `main` |
| 열린 것이 전부 이번 루프의 OK이고, 한 줄로 쌓여 있다 | 맨 위 선행의 `branch` (JSON) |
| 열린 것 중 이번 루프에서 SKIP된 것이 있다 | 띄우지 않는다 — `blocked_by_skipped` |
| 그 밖에 열려 있다 | 띄우지 않는다 — `blocked_by_open_issue` |

"한 줄로 쌓여 있다"는 맨 위 브랜치가 나머지 선행 브랜치를 전부 품고 있다는 뜻이다 (`git merge-base --is-ancestor <선행 브랜치> <맨 위 브랜치>`). 서로 갈라진 브랜치를 합치는 건 사람 몫이다.

쌓은 PR은 **선행 PR부터 merge commit(`--no-ff`)으로** 머지한다. 그러면 선행 커밋이 SHA 그대로 main에 들어가 뒤 PR에는 자기 변경만 남는다. squash나 rebase로 머지하면 뒤 PR에 선행 커밋이 다시 보여 `git rebase --onto main <선행 브랜치> <뒤 브랜치>`가 필요하다.

### 재시도 한도 — 이게 없으면 무한히 돈다

**agent가 죽으면(사망·정지·오류) 그 이슈는 딱 한 번만 다시 띄운다. 두 번째로 죽으면 재시도하지 말고 `agent_died_2x`로 SKIP하고 사람에게 넘긴다.**

만드는 agent를 다시 띄울 때는 프롬프트 끝에 아래를 붙인다. 메인도 이번 precheck에서는 `branch_exists`를 보지 않는다 — 보면 죽은 agent가 만든 브랜치 때문에 재시도가 아무것도 안 하고 끝난다.

```
[재시도] 이 이슈는 한 번 죽었다. {branch}가 있으면 새로 만들지 말고 그 브랜치로 간다 (없으면 처음처럼 {base}에서 딴다).
git log {base}..{branch} 의 단계 커밋으로 끝난 단계를 확인하고, 그다음 단계부터 이어서 한다.
```

PR agent가 죽으면 같은 한도(한 번)로 PR agent만 다시 띄운다. 만드는 agent를 다시 띄우지 않는다 — 1~6단계는 이미 커밋돼 있다. PR이 이미 있으면(`gh pr view {branch}`) 새로 만들지 말고 그 URL을 쓰라고 붙인다.

**이슈 하나에 90분을 넘기면 결과와 무관하게 멈추고 사람에게 넘긴다.**

실제로 이 한도가 없어서 이슈 #3 하나에 agent를 네 번 다시 띄웠고, 사용자가 자는 동안 밤새 돌았다. `green_failed`는 **agent 안쪽** 한도지 메인이 몇 번 다시 띄우는지가 아니다. 그 빈칸을 메우는 규칙이다.

### 이슈가 끝날 때마다 워킹트리를 비운다 — 안 그러면 뒤 이슈가 전부 SKIP된다

agent는 모두 같은 체크아웃에서 돈다. 한 agent가 커밋하지 않은 변경을 남기고 끝나면(SKIP·사망·시간 초과), 다음 이슈는 precheck에서 `dirty_worktree`로 SKIP되고 그다음 이슈도 똑같이 SKIP된다. 하나 막힌 것이 루프 전체를 세운다.

그래서 agent가 끝나면 결과와 무관하게 메인이 비운다.

```bash
git status --porcelain
git stash push -u -m "harness: #{N} 남은 변경"
```

지우지 않고 stash로 옮긴다. 사람이 `git stash list`에서 찾아 이어 쓸 수 있다. 재시도 agent도 stash를 되살리지 않고 마지막 단계 커밋부터 다시 한다 — 반쯤 쓴 변경은 믿을 수 없다.

같은 이유로 **루프를 시작하기 전에** 워킹트리가 깨끗한지 본다. 더러우면 시작하지 않는다. 사람이 하던 작업을 메인이 stash로 치우면 안 된다.

### 루프를 시작하기 전에 `main`을 최신으로 맞춘다

PR은 GitHub에서 머지되므로 로컬 `main`은 대개 뒤처져 있다. 그대로 브랜치를 따면 지난 이슈의 머지가 빠진 코드 위에서 작업하게 되고, 같은 파일을 고친 이슈끼리 PR에서 충돌한다.

워킹트리가 깨끗한 것을 확인한 뒤, **루프를 시작할 때 한 번** 돌린다.

```bash
git fetch origin
git switch {baseBranch}
git pull --ff-only origin {baseBranch}
```

- 지금 머지된 지난 이슈 브랜치에 있어도 그대로 `main`으로 옮긴다. 워킹트리가 깨끗하니 딸려 가는 것이 없다
- **`--ff-only`가 실패하면 시작하지 않는다.** 로컬 `main`에 원격에 없는 커밋이 있다는 뜻이다. merge·rebase·reset으로 맞추지 말고 사람에게 알린다. 이력을 다루는 일이다
- 이슈마다 다시 돌리지 않는다. 루프는 머지하지 않으므로 한 번 실행하는 동안 원격 `main`은 바뀌지 않는다

---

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

**ADR이 진짜로 TODO면** — 그건 물어야 한다. 자율 모드가 구조를 정하면 나중에 뜯는다. 그 이슈를 SKIP하고 다음 이슈로 넘어간 뒤, 루프가 다 끝났을 때 **막힌 ADR을 한 번에 모아** 사용자에게 가져간다. 한 건씩 끊어 묻지 않는다.

---

## 이슈 하나를 도는 agent 프롬프트

### 만드는 agent

Agent 도구의 `subagent_type`은 **범위 이름 `harness:issue-worker`**다. 일반 agent를 쓰지 않는다.

이 agent는 도구를 꼭 필요한 것만 받는다(Read·Edit·Write·Glob·Grep·Bash·Agent·Monitor). 일반 agent는 쓰지 않는 도구 설명과 스킬 목록 때문에 첫 턴부터 약 6만 토큰이었고, 그것이 89턴 내내 다시 읽혔다(#40). 도구 5개인 `harness:ac-verifier`는 1.6만이었다. 대신 Skill 도구가 없으므로 단계 스킬은 `SKILL.md`를 경로로 읽게 한다. 하네스 루트는 위 대조 스크립트 경로에서 `/scripts/check-scenarios.mjs`를 뗀 것이다.

```
너는 이슈 {N} "{제목}"을 시나리오부터 보안 점검까지 만든다. PR은 만들지 않는다 — 메인이 따로 올린다.
하네스 루트: ${CLAUDE_PLUGIN_ROOT}
아래 여섯 단계를 순서대로, 중간에 멈추지 말고 끝까지 수행하라. "수행"은 그 SKILL.md를 읽고 절차를 따른다는 뜻이다.

  1. {하네스 루트}/skills/test-scenarios/SKILL.md 를 수행한다
  2. {하네스 루트}/skills/tdd-red/SKILL.md        를 수행한다
  3. {하네스 루트}/skills/tdd-green/SKILL.md      를 수행한다
  4. Agent 도구로 subagent_type "harness:ac-verifier" 를 띄워 AC 충족을 독립 검증받는다.
     검증자가 원문을 {scenariosDir}/issue-{N}.md 의 ## AC 검증 절에 직접 붙이고 요약만 돌려준다 — 옮겨 쓰지 마라.
     이견이 있으면 그 아래 ### 구현자 이견 에만 쓴다. 검증자의 표를 고치지 마라
  5. {하네스 루트}/skills/tdd-refactor/SKILL.md   를 수행한다
  6. {하네스 루트}/skills/security-review/SKILL.md 를 수행한다

precheck는 메인이 이미 했다 — 다시 하지 마라.
  {precheck 결과 한 줄: AC 체크박스 있음 · 워킹트리 깨끗 · 브랜치 없음 · 도커 켜짐 · gh 인증}

먼저 .claude/harness.json 을 읽어라. 아래 중괄호 값은 전부 거기서 온다.
CLAUDE.md는 이미 컨텍스트에 있다 — {conventions}가 CLAUDE.md면 다시 읽지 마라. 구현 전에 아래를 반드시 읽어라.
  {specDoc} 의 해당 절
  {prdDir}/{도메인}.md 의 확정된 ADR

**문서는 필요한 절만 읽어라.** 전체를 Read하지 말고, 제목(`^## `)을 grep으로 찾아 그 범위만 offset·limit으로 읽는다.
읽은 것은 끝날 때까지 매 턴 다시 읽히므로, 처음에 한 번 크게 읽으면 뒤의 모든 턴이 비싸진다.

**거기 정해진 값을 네가 다시 정하지 마라.** 이미 정해져 있다.

브랜치: {branch}  ({base} 에서 딴다)
push하지 마라. 커밋만 한다.

**단계마다 커밋하라. 마지막에 한 번만 커밋하지 마라.**
  1단계 끝 → docs: {제목}의 테스트 시나리오를 도출
  2단계 끝 → test: {제목}의 실패 테스트와 stub를 추가
  3단계 끝 → feat: {제목}   (본문에 closes #{N})
  4·6단계 끝 → docs: 이슈 {N}의 AC 검증과 보안 점검 결과를 남긴다
긴 작업은 중간에 죽는다. 커밋해 두지 않으면 그때까지 한 게 전부 날아간다.
commitlint 주의 — 제목을 대문자로 시작하면 거부된다 (subject-case).

시나리오는 AC당 4~6개를 목표로 한다. 경계값은 진짜 경계만 넣는다.

{자율 모드 블록}
{JSON 스키마}
```

메인이 프롬프트를 조립할 때 `{하네스 루트}`에는 **실제 절대 경로**를 채워 넣는다. 이 스킬 본문의 플러그인 경로 변수는 스킬을 불러올 때 이미 실제 경로로 바뀌어 있으니 그 값을 쓰면 된다. 메인이 손으로 쓰는 프롬프트에서는 변수가 바뀌지 않으므로, 변수를 그대로 옮겨 쓰지 않는다.

### PR agent

메인의 판정(아래 "메인의 SKIP 판정"에서 `pr_url`을 뺀 나머지)이 전부 통과했을 때만 띄운다. 이 agent도 `subagent_type`은 `harness:issue-worker`다.

```
너는 이슈 {N} "{제목}"의 PR만 올린다. 코드는 이미 다 만들어져 커밋돼 있다.
하네스 루트: ${CLAUDE_PLUGIN_ROOT}

  git switch {branch}
  {하네스 루트}/skills/create-pr/SKILL.md 를 읽고 수행한다

PR의 base는 {base}다. 본문에 closes #{N}을 넣는다.
PR에 필요한 것은 저장소에 다 있다 — git log {base}..{branch} 의 단계 커밋,
{scenariosDir}/issue-{N}.md 의 시나리오·## AC 검증·## 보안 점검 절. 소스 코드 본문은 읽지 마라.
코드를 고치지 마라. 검증이나 E2E가 실패하면 고치지 말고 SKIP한다.

{자율 모드 블록}
출력은 맨 마지막에 JSON 한 블록만이다:
{"issue": {N}, "status": "OK", "reason": null, "commit": "<짧은 SHA>", "pr_url": "<URL>", "e2e": "<passed|failed|skipped_not_configured>"}
```

메인은 이 JSON의 `pr_url`·`e2e`·`commit`을 만드는 agent의 JSON에 채워 넣고 판정을 마친다. PR agent가 SKIP하면 그 `reason`(`commitlint_failed`·`e2e_failed`·`push_failed` 등)이 이슈의 사유가 된다.

### 0 · precheck — 메인이 한다

만드는 agent를 띄우기 전에 **메인이** 돌린다. agent에게 시키면 이미 확인한 것을 다시 확인하느라 턴을 쓰고, 그 턴의 출력이 뒤의 모든 턴에 다시 읽힌다(#40에서 13턴, 처리량의 8.6%). 결과는 한 줄로 agent 프롬프트에 넣는다.

```bash
gh issue view {N} --json number,title,body,labels,state
git status --porcelain
docker info > /dev/null 2>&1
```

| 확인                 | 어긋나면 SKIP           |
| -------------------- | ----------------------- |
| AC 체크박스가 있는가 | `no_ac`                 |
| worktree가 깨끗한가  | `dirty_worktree`        |
| 대상 브랜치가 없는가 (재시도면 보지 않는다) | `branch_exists` |
| 컨테이너 런타임이 켜져 있는가 | `docker_off`   |
| `gh` 인증됐는가      | `gh_unauthenticated`    |

어긋나면 agent를 띄우지 않고 그 사유로 SKIP한다.

선행 이슈는 base를 정하면서 이미 봤다. 여기서 다시 보지 않는다 — 열려 있다고 SKIP하면 선행 위에 쌓은 이슈가 전부 막힌다.

### 진행 중 스스로 확인할 것

사람에게 묻지 않되, 어긋나면 SKIP한다. **승인 게이트가 아니라 사실 확인이다.**

| 경계  | 확인                                      | 어긋나면               |
| ----- | ----------------------------------------- | ---------------------- |
| 1 → 2 | 시나리오가 AC를 전부 덮었는가             | `ac_not_covered`       |
| 2 → 3 | `check-scenarios.mjs`가 0으로 끝나는가    | 1이면 `collect_mismatch`, 2면 `scenario_check_error` |
| 2 → 3 | **Red에서 통과한 테스트가 0개인가**       | `red_has_passing_test` |
| 4     | AC가 전부 ✅인가 (⚠️ 부분 충족도 갭이다)   | `ac_gap`               |
| 5     | 롤백 후에도 테스트가 깨져 있는가          | `refactor_broke_tests` |
| 6     | `blocking` 항목이 있는가                  | `security_blocking`    |
| 7 (PR agent) | commitlint · E2E · push            | 각각 `*_failed`        |

Red 조건이 가장 중요하다. **구현이 없는데 통과했다는 건 그 테스트가 가짜라는 뜻이다.** 통과한 테스트가 있으면 그걸 고쳐서 실패시키는 게 아니라 SKIP한다.

AC 갭은 자동으로 메우지 않는다. 테스트를 더 쓰라고 시키면 통과할 때까지 쓰게 되고, 그건 AC 충족이 아니라 통과 조작이다.

Green이 실패하면 **agent 안에서 `harness:tdd-green`이 정한 한도까지** 재시도한다. 메인에게 돌아오지 않는다. 한도를 여기서 따로 정하지 않는 이유는, 두 문서에 다른 숫자가 적혀 있으면 어느 쪽이 맞는지 아무도 모르기 때문이다.

### 공유 개발 DB를 건드리지 마라

**DB에 실제로 적용하는 마이그레이션 명령을 그냥 돌리지 마라.** 개발 DB는 브랜치 전체가 하나를 공유하는데 브랜치마다 마이그레이션이 다르다. 다른 브랜치가 적용해 둔 마이그레이션이 DB에 남아 있으면 마이그레이션 도구가 드리프트로 보고 **대화형으로 물어본다.** agent는 답할 수 없어 그대로 멈춘다 — 실제로 600초 정지 후 죽었다.

- 마이그레이션 SQL이 필요하면 설정의 `{migrate}` 명령으로 **파일만** 만든다
- **테스트는 컨테이너가 격리된 새 DB를 띄운다.** 공유 개발 DB가 필요 없다
- 개발 DB를 실제로 맞추는 건 사람이 개발 서버를 띄울 때 할 일이다
- 하네스의 `block-commands` 훅이 설정의 `{blockedCommands}`에 적힌 명령을 막는다. 훅에 걸리면 우회하지 말고 SKIP한다

DB를 리셋해야 할 것 같으면 그건 SKIP 사유다. 지우지 마라.

### 단계마다 커밋한다 — 죽어도 안 날아가게

**긴 agent는 죽는다.** API 오류, 프로세스 종료 — 실제로 6개 중 3개가 죽었다. 마지막에 한 번만 커밋하면 24분째에 죽을 때 24분이 통째로 날아간다.

그래서 **각 단계가 끝날 때마다 커밋한다.** 적어도 네 번이다.

| 단계 끝    | 커밋                                       |
| ---------- | ------------------------------------------ |
| 1 시나리오 | `docs: {제목}의 테스트 시나리오를 도출`    |
| 2 Red      | `test: {제목}의 실패 테스트와 stub를 추가` |
| 3 Green    | `feat: {제목}` (본문에 `closes #{N}`)      |
| 4·6 기록   | `docs: 이슈 {N}의 AC 검증과 보안 점검 결과를 남긴다` |

5·6단계에서 고친 것이 있으면 그때도 커밋한다.

죽은 뒤에 이어받는 agent는 `git log`만 보면 어디까지 됐는지 안다. 커밋이 쪼개져 있으면 PR도 읽기 쉬워진다 — 시나리오 → 테스트 → 구현 순서가 그대로 보인다.

---

## 자율 모드 지시문

**모든 agent 프롬프트 끝에 그대로 붙인다.**

```
[자율 모드]
- 이 작업은 사람이 지켜보지 않는다. 스킬 안의 사용자 승인 게이트는 네가 판단해 통과시킨다.
- 사람에게 묻지 마라. 확인·승인·선택을 요청하지 마라.
- 맡은 단계는 중간에 멈추지 말고 끝까지 간다. 단계 사이에 보고하지 않는다.
- 결정이 필요하면 먼저 문서를 뒤져라 — {specDoc}, {prdDir}/{도메인}.md, {adrDir}/{도메인}.md,
  이슈 AC, 기존 코드. 거기 답이 있으면 그대로 쓴다.
- 문서에도 없고 추측하면 나중에 뜯을 구조 결정이면 SKIP한다. 묻지 말고 SKIP이다.
- 승인 범위 밖(강제 푸시, 삭제, 이력 조작, 의존성 대량 변경, 외부 서비스 실호출)이
  필요하면 SKIP한다.
- 출력은 맨 마지막에 JSON 한 블록만이다. 그 앞뒤로 설명·인사·요약을 쓰지 마라.
- 스키마의 키를 추가·제거·개명하지 마라. 값만 채운다.
- SKIP하더라도 JSON은 반드시 낸다. 끝낸 것은 채우고 못 간 것은 null로 둔다.
```

---

## 반환 JSON

```json
{
  "issue": 4,
  "status": "OK",
  "reason": null,
  "stopped_at": null,
  "domain": "auth-member",
  "branch": "feat/auth-member/issue-4",
  "commit": "2630bb5",
  "pr_url": "https://github.com/<owner>/<repo>/pull/41",
  "scenario_count": 25,
  "ac_total": 4,
  "ac_passed": true,
  "ac_partial": 0,
  "ac_gaps": [],
  "tests_added": 25,
  "tests_total": 94,
  "tests_failed": 0,
  "red_tests_passed": 0,
  "coverage_pct": 75.4,
  "typecheck_errors": 0,
  "blocking": [],
  "recommended": [],
  "needs_decision": null,
  "e2e": "skipped_not_configured"
}
```

`status`는 `OK` 또는 `SKIP`. SKIP이면 `stopped_at`에 어느 단계였는지, `reason`에 사유 코드를 넣는다.

만드는 agent는 `pr_url`·`e2e`를 `null`로 낸다. 메인이 PR agent의 JSON으로 채운다(`commit`도 PR agent 값으로 덮는다).

`ac_passed`는 **✅만 셌을 때 전부인지**다. `ac_partial`은 **⚠️ 부분 충족의 개수**다. 둘을 나눠 두는 이유가 있다. 실제로 AC 하나가 ⚠️인 채로 `ac_passed: true`가 나와 그대로 머지된 적이 있다. 판정에 ⚠️를 담을 칸이 없으면 agent는 그걸 ✅ 쪽으로 반올림한다.

`tests_total`은 **저장소 전체 스위트**, `tests_added`는 **이번 이슈가 더한 개수**다. `scenario_count`와 대조하는 건 `tests_added`다. 둘을 구분하지 않으면 멀쩡한 결과를 `collect_mismatch`로 잘못 SKIP한다.

`needs_decision`은 문서에 답이 없어 막혔을 때만 채운다. 루프 끝에 모아서 사용자에게 가져간다.

```json
"needs_decision": {
  "id": "ADR-AUTH-2",
  "question": "카카오 주소 응답을 분해해 저장할지 통으로 둘지",
  "why": "관리자 화면이 시/도 → 시/군/구 필터를 요구한다"
}
```

**메인의 SKIP 판정**

| 조건                                   | 사유 코드          |
| -------------------------------------- | ------------------ |
| `status == "SKIP"`                     | agent가 보고한 사유 |
| `ac_passed == false`                   | `ac_gap`           |
| **`ac_partial > 0`**                   | **`ac_gap`**       |
| `red_tests_passed > 0`                 | `red_has_passing_test` |
| `check-scenarios.mjs` 종료 코드 1      | `collect_mismatch` |
| `check-scenarios.mjs` 종료 코드 2      | `scenario_check_error` |
| `tests_failed > 0`                     | `tests_failing`    |
| `blocking`이 비어있지 않음             | `security_blocking` |
| `pr_url`이 없음 (PR agent 뒤에 본다)   | PR agent의 `reason`, 없으면 `push_failed` |

`pr_url`을 뺀 나머지 줄은 **PR agent를 띄우기 전에** 본다. 하나라도 걸리면 PR agent를 띄우지 않는다.

**`ac_partial > 0`이면 SKIP이고, `needs_decision`에 그 AC를 담아 올린다.** 부분 충족을 "범위 밖으로 인정한다"고 판단하는 것은 **사람의 결정**이다. 자율 루프가 그 판단을 대신하면, 이슈를 닫을 근거가 없는 PR이 조용히 머지된다.

```json
"needs_decision": {
  "id": "AC-PARTIAL-32-1",
  "question": "AC 1의 경계값(정확히 10분)이 검증되지 않았다. 범위 밖으로 볼지 테스트를 더할지",
  "why": "검증자가 ⚠️ 부분 충족으로 판정했고 시나리오에 경계 항목이 없다"
}
```

---

## 진행 표시

이슈 하나당 한 줄이다.

```
[#3]  OK   시나리오 22 · 테스트 +22 · PR #41
[#4]  OK   시나리오 25 · 테스트 +25 · PR #42
[#5]  SKIP ac_gap — AC 3이 ⚠️ 부분 충족
[#6]  OK   시나리오 19 · 테스트 +19 · PR #43
```

---

## SKIP 처리

**멈추지 않는다.** 이슈에 코멘트를 남기고 다음 이슈로 간다.

```bash
gh issue comment {N} --body-file {리포트파일}
```

브랜치와 커밋은 그대로 둔다. 되돌리지 않는다 — 사람이 이어서 하거나 버릴지 판단할 몫이다. 커밋 안 된 변경은 메인이 stash로 옮긴다 (위 "워킹트리를 비운다").

선행이 SKIP된 이슈는 함께 건너뛰고 `blocked_by_skipped`로 기록한다.

---

## SKIP 사유 목록

| 사유                    | 뜻                                         |
| ----------------------- | ------------------------------------------ |
| `no_ac`                 | 이슈에 AC가 없다                           |
| `no_prereq_field`       | 이슈 본문에 `**선행**` 줄이 없다 (선행이 없으면 `없음`이라도 적는다) |
| `dirty_worktree`        | 커밋되지 않은 변경이 있다                  |
| `blocked_by_open_issue` | 선행 이슈가 열려 있고, 이번 루프의 OK 위에 쌓을 수도 없다 |
| `blocked_by_skipped`    | 선행 이슈가 이번 루프에서 SKIP됐다         |
| `branch_exists`         | 재시도가 아닌데 대상 브랜치가 이미 있다    |
| `docker_off`            | 컨테이너 런타임이 꺼져 있다                |
| `gh_unauthenticated`    | `gh` 로그인이 안 되어 있다                 |
| `ac_not_covered`        | 시나리오가 AC를 다 덮지 못한다             |
| `red_has_passing_test`  | 구현이 없는데 통과한 테스트가 있다 (가짜)  |
| `collect_mismatch`      | `check-scenarios.mjs`가 불일치를 냈다      |
| `scenario_check_error`  | `check-scenarios.mjs`가 대조를 못 했다 (문서·설정·git 오류, 종료 코드 2) |
| `green_failed`          | tdd-green의 재시도 한도까지 갔는데 통과하지 못했다 |
| `ac_gap`                | AC 충족이 확인되지 않았다 (❌ 또는 ⚠️ 부분 충족) |
| `refactor_broke_tests`  | 롤백 후에도 테스트가 깨져 있다             |
| `security_blocking`     | 즉시 수정이 필요한 항목이 있다             |
| `commitlint_failed`     | 커밋 메시지가 규칙을 어긴다                |
| `e2e_failed`            | E2E가 실패했다                             |
| `push_failed`           | push가 거부됐다                            |
| `adr_todo`              | 구조 결정이 필요한데 문서에 답이 없다      |
| `env_fact_unknown`      | 실제 환경에서만 확인되는 사실(프록시 뒤 IP 등)이 문서에 없고, 사용자 개발 환경을 건드리지 않고는 확인할 수 없다 |
| `db_drift`              | 개발 DB가 브랜치와 어긋난다 (리셋 금지)    |
| `tests_failing`         | 실패 중인 테스트가 남아 있다               |
| `schema_violation`      | agent가 스키마를 어겼다 (복구 요청 후에도) |
| `agent_died_2x`         | agent가 두 번 죽었다. 재시도 금지, 사람에게 |
| `over_time_budget`      | 이슈 하나에 90분을 넘겼다                   |

---

## 스키마 위반 처리

**작업을 다시 시키지 않는다.** 코드와 커밋은 이미 나와 있고 없는 것은 보고서뿐이다. `SendMessage`로 같은 agent에게 JSON만 다시 요청한다. 1회 후에도 어긋나면 `schema_violation`으로 SKIP.

---

## 루프 리포트

{buildOrder}를 다 돌면 한 번 출력한다.

```
이슈 19개 — 완료 16 · SKIP 3

  ✅ #3 #4 #5 #6 #7 #8 #27 #9 #10 #39 #28 #29 #30 #11 #12 #13
  ⏭️  #14 ac_gap · #15 adr_todo · #16 blocked_by_skipped

  ⚠️ 사람이 봐야 할 결정 2건
     ADR-JOB-2  공고 version 이력을 스냅샷으로 둘지 diff로 둘지
     ADR-AGR-1  서명 캔버스 좌표를 어디서 정규화할지

  ⚠️ security recommended 5건 · E2E 전부 미실행
```

**`⚠️`를 반드시 낸다.** 자율 실행은 "문제 없었다"가 아니라 "SKIP 조건에 안 걸렸다"는 뜻이다.

---

## 언제 쓰지 않나

| 상황                            | 대신                                      |
| ------------------------------- | ----------------------------------------- |
| ADR이 통째로 TODO인 도메인      | 먼저 ADR을 확정한다. 루프가 전부 SKIP한다 |
| 이슈 AC가 부실하다              | AC부터 보강한다. precheck에서 SKIP된다    |
| 한 이슈를 손으로 보며 하고 싶다 | `/harness:tdd-loop {N}` — 게이트마다 멈춘다       |
