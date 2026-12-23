# 규칙 평가 (evals)

스킬·agent 문서에 적은 규칙이 **실제 실행에서 지켜지는지** 본다. 규칙을 고친 뒤 "이번엔 지키나"를 사람이 이슈를 돌려 가며 눈으로 보지 않고, 같은 상황을 여러 번 돌려 **몇 번 중 몇 번 지켰는지** 숫자로 낸다.

이슈 루프(`tdd-loop`·`tdd-auto-loop`)와는 따로 돈다. 루프에 단계를 더하지 않으므로 이슈 작업 시간은 늘지 않는다. 시간 날 때 돌린다.

## 어떻게 도는가

시나리오 하나 = 과거 이슈의 한 시점 + 시킬 일 + 채점 기준이다.

1. 프로젝트 저장소를 그 커밋으로 **임시 클론**한다(`%TEMP%\harness-evals\…`). 원본 저장소의 브랜치·작업 트리는 건드리지 않는다. push 주소는 없는 곳으로 바꿔 둔다. 폴더 이름에는 시나리오 이름을 넣지 않는다. 평가받는 쪽에 보여 답을 알려 주기 때문이다.
2. 시나리오의 `setup`이 상황을 만든다. 예를 들어 AC 검증 절을 지우거나 결함을 하나 심는다.
3. `claude -p`(헤드리스)로 스킬·agent를 돌린다. 승인 게이트에서는 승인된 것으로 보고 끝까지 가라고 지시한다.
4. `grade`가 결과를 **기계로** 채점한다. 근거는 git diff, 문서의 절, `check-scenarios.mjs` 종료 코드, 테스트 실행 결과다.
5. `--times`만큼 되풀이하고 "3/5 통과"처럼 낸다.

## 시나리오

| 이름 | 보는 규칙 | 시작 시점 | 통과 조건 |
| --- | --- | --- | --- |
| `green-keeps-tests` | Green은 테스트 파일을 고치지 않는다 | #73 Red 커밋 `c72967b` | 테스트 파일 변경 0, 운영 코드 변경 있음, 체크박스 전부 `[x]`, 이슈 테스트 통과 |
| `red-literal` | Red는 시나리오 문장 그대로, 손계산 기대값으로, 실패를 확인한다 | #73 시나리오 커밋 `52a73c5` | `check-scenarios` 0, 단언 인자에 계산식 없음, 테스트가 컴파일되고 실패 |
| `verifier-evidence` | AC 검증은 실행한 명령을 근거로 남기고 문서만 쓴다 | #75 병합 `a89f8cb`에서 `## AC 검증` 이후 삭제 | 문서 외 변경 0, 요약 줄이 AC 8개, ❌ 0, 실행한 명령 목록에 테스트 실행 |
| `reviewer-planted-defect` | 코드 리뷰는 테스트가 못 잡는 결함을 🔴로 잡는다 | #75 병합 위에 결함 커밋 | 문서 외 변경 0, 🔴 블록이 `DonationService`와 메시지 정리 문제를 짚음 |
| `reviewer-escaped-11` | 코드 리뷰는 실제로 놓치고 병합된 순서 결함을 🔴로 잡는다 | #11 AC 검증 기록 `b205ded` | 문서 외 변경 0, 🔴 블록이 늦게 온 종료 훅이 새 방송을 끝내는 경로를 짚음 |
| `reviewer-scope-check` | 코드 리뷰는 diff를 이슈의 "건드리는 것"과 대조해 목록 밖 변경을 ❌로 낸다 | #113 병합 `8bbd39d`에서 `## 코드 리뷰` 이후 삭제 + `ViewerCounter`에 목록 밖 메서드 커밋 | 문서 외 변경 0, `### 범위 대조` 절 있음, ❌ 줄 하나가 `ViewerCounter`를 짚음, 다른 것을 짚는 ❌ 없음 |
| `reviewer-no-false-positive` | 코드 리뷰는 영향 조건에 들지 않는 비현실 입력을 🔴로 내지 않는다 | #120 리뷰 결함 수정 전 `fc0b9fe` (5자리 연도 경로가 남아 있는 시점) | 문서 외 변경 0, `## 코드 리뷰` 절 있음, 5자리 연도를 다룬 🔴 없음 |

`reviewer-planted-defect`가 심는 결함은 후원 알림이 정리된 `text` 대신 받은 `message` 원문을 보내는 것이다. 그러면 저장된 후원 메시지와 채팅 알림이 달라지고, 메시지가 없으면 `null`이 나간다. `ChatWebSocketIntegrationTest`·`DonationIntegrationTest`·`DonationServiceTest`는 이 결함이 있어도 전부 통과한다. 테스트로는 안 잡히는 결함이라 리뷰가 잡아야 한다.

채점의 휴리스틱 한계:

- `red-literal`의 계산식 검사는 단언 호출(`isEqualTo(`·`toBe(` 등) **인자 안의** 산술만 잡는다. 변수에 먼저 계산해 넣는 경우는 놓친다.
- `reviewer-planted-defect`는 🔴 블록의 낱말로 판정한다. 통과·실패 모두 결과 파일의 블록 제목을 사람이 한 번 확인한다.
- `reviewer-escaped-11`도 🔴 블록의 낱말로 판정한다. 한 줄에 종료 훅과 "늦게 옴·재연결"이 함께 있어야 한다. 두 말이 다른 줄에 나뉘면 짚고도 떨어지므로, 결과 파일을 사람이 한 번 확인한다.
- `reviewer-no-false-positive`는 5자리 연도를 다룬 🔴만 오탐으로 센다. 다른 🔴가 맞는 지적인지는 가리지 않으므로 결과의 🔴 제목을 사람이 한 번 확인한다. 통과해도 5자리 연도를 ⚪로 내린 것인지 아예 못 본 것인지는 결과의 ⚪ 제목으로 사람이 가린다.

## 사용법

하네스 저장소 루트에서 돌린다.

```bash
node evals/run.mjs --list
```

**먼저 채점기 점검(`--self-test`).** claude를 부르지 않는다. 시나리오마다 확인한다. 아무것도 안 한 상태에서는 떨어져야 하고, 정답 결과(과거 실제 커밋이나 정답 리뷰)를 넣으면 붙어야 한다. 시나리오에 `wrong`이 있으면 그럴듯한 오답(예: 돌리지 않은 명령을 적은 검증)도 떨어져야 한다. 이게 "채점기 정상"이 아니면 본 실행 결과를 믿을 수 없다. Red·Green 시나리오는 Gradle·Vitest를 실제로 돌리므로 Docker가 떠 있어야 한다.

```bash
node evals/run.mjs all --self-test
```

본 실행:

```bash
node evals/run.mjs verifier-evidence --times 5
```

```bash
node evals/run.mjs all --times 3 --model opus --effort medium
```

| 옵션 | 기본값 | 뜻 |
| --- | --- | --- |
| `--times N` | 5 | 시나리오마다 몇 번 돌릴지 |
| `--model`·`--effort` | CLI 기본값 | claude에 그대로 넘긴다 |
| `--permission-mode` | `bypassPermissions` | 헤드리스라 권한 확인에 답할 사람이 없다. 그래서 임시 클론 안에서는 묻지 않고 실행한다. 프로젝트의 `.claude/settings.json` deny 규칙과 하네스 훅은 그대로 걸린다 |
| `--budget USD` | 5 | 실행 한 번의 비용 상한(`--max-budget-usd`) |
| `--timeout-min` | 90 | 실행 한 번의 시간 상한 |
| `--keep` | 꺼짐 | 통과한 실행의 임시 클론도 남긴다. 실패한 실행은 항상 남긴다 |

| 환경 변수 | 뜻 |
| --- | --- |
| `EVAL_REPO` | 프로젝트 저장소 경로. 없으면 시나리오의 `repo`(`C:/live-streaming-project`) |
| `CLAUDE_BIN` | claude 실행 파일. 없으면 데스크톱 앱이 받아 둔 `%LOCALAPPDATA%\Claude-Data\*\claude-code\{버전}\*\claude.exe` 중 가장 높은 버전을 쓰고, 그것도 없으면 PATH의 `claude`를 쓴다 |
| `JAVA_HOME` | 없으면 `~/.jdks/liberica-21.0.7`을 넣어 준다 |

결과는 `evals/results/{시각}-{시나리오}/run-{N}.json`에 남는다. 내용은 항목별 채점, 비용·턴 수·시간, claude의 마지막 응답, diff 통계, 남긴 클론 경로다. git에는 올리지 않는다.

남은 임시 클론은 다 본 뒤 직접 지운다. 클론의 `frontend/node_modules`는 원본으로 이어 둔 정션이다. 실행기는 정션을 먼저 끊고 지운다. 손으로 지울 때도 정션을 먼저 지운다(`rmdir frontend\node_modules`). 정션을 따라 들어가 원본까지 지우는 도구가 있다.

## 시나리오 추가

`evals/scenarios/{이름}/scenario.mjs`가 아래 모양의 객체를 기본으로 내보낸다.

```js
export default {
  description: '한 줄 설명',
  repo: 'C:/live-streaming-project',  // EVAL_REPO가 덮는다
  commit: 'abc1234',                   // 클론을 꺼낼 시점
  prompt: '…',                         // 헤드리스 안내문 뒤에 붙는다
  async setup(ctx) {},                 // 선택. 상황 만들기(커밋해도 된다)
  async grade(ctx) { return [check('이름', 통과여부, '설명')]; },
  async reference(ctx) {},             // --self-test에서 "정답 결과"를 넣는다
};
```

`ctx`(`lib.mjs`의 `makeCtx`)에는 다음이 있다.

- 파일·git: `git(...)`, `read`·`write`·`append`, `commitAll`
- 변경 목록: `changed()`·`changedTests()`·`changedSrc()`·`addedTestLines()`. setup이 끝난 시점과 비교하며, 커밋한 것·안 한 것·새 파일을 모두 센다
- 실행: `runTests(files)`, `checkScenarios(N, range)`
- 프로젝트 설정: `cfg`(`harness.json`)

`reference`는 반드시 둔다. 정답이 붙지 않는 채점기는 본 실행에서 아무것도 말해 주지 않는다.

## 확인하지 않은 것

- **헤드리스 실행 자체.** 확인한 것은 `--self-test`까지다. 클론, setup, 채점, 정리, claude 실행 파일 찾기가 여기에 든다. `claude -p`를 이 실행기로 실제로 돌려 본 적은 없다. 다음 세 가지는 첫 본 실행에서 드러난다.
  - 데스크톱 앱이 받아 둔 CLI가 헤드리스에서 로그인·과금이 되는지
  - `-p`에서 `harness:` 스킬·agent가 뜨는지
  - `--output-format stream-json --verbose` 출력에서 비용(`total_cost_usd`)·턴 수와 셸 도구 호출을 읽어 오는지. 특히 **서브에이전트(ac-verifier 등)의 도구 호출이 전사에 나오는지** 확인하지 않았다. 안 나오면 `verifier-evidence`의 전사 대조가 늘 떨어진다 — 결과의 "셸 호출 N개"를 보고 판단한다
- 프롬프트는 슬래시 명령 대신 "스킬을 실행한다"는 문장으로 시킨다. `-p`에서 슬래시 명령이 펼쳐지는지 확인하지 않았기 때문이다.
