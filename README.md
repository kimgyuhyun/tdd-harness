# harness — TDD 이슈 사이클 하네스

이슈 하나를 **시나리오 → Red → Green → AC 검증·코드 리뷰 → Refactor → 보안 점검 → PR**로 끝내는 Claude Code 플러그인이다.

프로젝트마다 다른 값(문서 경로, 테스트 명령, 브랜치 규칙)은 전부 그 프로젝트의 `.claude/harness.json`에서 읽는다. 스킬 본문에는 프로젝트 고유값이 없다.

적용 사례: [live-streaming-project](https://github.com/kimgyuhyun/live-streaming-project). 이슈 PR마다 `docs:` → `test:` → `feat:` → `refactor:` 단계 커밋이 남아 있다. 스킬 본문에 나오는 `#N`은 이 저장소의 이슈 번호다.

규칙이 생긴 배경과 실제 사례는 [docs/rationale.md](docs/rationale.md)에 모았다.

## 지키는 규칙

- **손대기 전에 경로를 정한다.** `harness:triage`가 변경 요청을 경량 변경·가벼운 이슈·기획 3단계로 나누고 루프를 정한다. 경량 변경이라도 새 규칙이나 API 변경이 있으면 코드 리뷰와 전체 검증을 거친다. 자율 루프는 이슈의 "건드리는 것" 밖으로 나가면 멈추고, code-reviewer가 diff와 대조한다.
- **단계 순서를 바꾸지 않는다.** `/harness:tdd-loop`는 시나리오에서 사람의 승인을 받고, 그 뒤로는 문제가 있을 때만 멈춘다(저장 구조·돈·권한이 걸리면 시그니처를 먼저 승인받는다). 머지는 사람이 한다. `/harness:tdd-auto-loop`은 이슈 순서 문서의 `루프` 열이 `자율`인 이슈만 만들고, `승인`인 이슈는 사람 차례로 넘긴다. 자율 루프는 구현 전에 `harness:issue-checker`가 이슈를 문서·코드와 대조하고, 리뷰 🟡가 0개면 Refactor를, diff가 의존성·설정·인증·로그를 건드리지 않으면 보안 스캔을 생략한다(승인 루프도 같다). 전체 검증과 코드 지문은 생략하지 않는다.
- **Red에서 실패를 눈으로 본다.** 실패하는 테스트를 먼저 쓰고, 시나리오 문장과 테스트 이름을 `scripts/check-scenarios.mjs`로 대조한다.
- **Green은 테스트의 단언을 고치지 않는다.** 바뀐 생성자에 맞춘 인자 같은 준비 코드만 고칠 수 있고, 따로 커밋해 기록한다. 끝날 때 `git diff`로 커밋하지 않은 테스트 변경이 없는지 기계로 확인한다. 막히면 같은 시도를 반복하지 않고 서로 다른 가설을 세워 원인을 찾는다(`skills/tdd-green/debugging.md`).
- **구현한 agent와 다른 agent가 검증한다.** `harness:ac-verifier`가 AC 충족을, `harness:code-reviewer`가 테스트가 짚지 않은 결함을 본다. 리뷰가 낸 🔴 결함은 바로 고치지 않고 실패하는 테스트부터 써서 Red → Green으로 처리한다. 🔴는 재현할 수 있다는 것만으로 매기지 않고, 정상 사용 흐름에서 겪는 등 영향 조건에 들 때만 매긴다(`agents/code-reviewer.md` 3절).
- **권장 지적을 방치하지 않는다.** 코드 리뷰·보안 점검의 🟡는 하나씩 고침·버림(이유)·장부 중 하나로 정한다. 결정이 빠지면 `scripts/yellow-decisions.mjs`가 PR 단계로 넘기지 않는다. 장부는 프로젝트의 `yellowLedger` 파일이다.
- **PRD를 PR 안에서 맞춘다.** create-pr은 PR 초안 전에 `scripts/prd-candidates.mjs`로 새 테이블·경로·패키지·의존성을 뽑아 PRD와 대조한다. 이번 이슈가 새로 정한 결정은 같은 PR의 `docs:` 커밋으로 PRD 「작은 결정」 표에 더한다.
- **전체 테스트는 PR 전에 한 번만 돈다.** 중간 단계는 이번 이슈와 바꾼 코드 근처의 테스트 파일만 돌린다. security-review가 전체 검증을 통과시키면 코드 지문을 남기고, create-pr은 지문이 같으면 다시 돌리지 않는다.
- **자율 루프는 막히면 넘긴다.** 막힌 이슈는 이슈에 코멘트를 남기고 건너뛴다. 죽은 agent는 한 번만 다시 띄우고, 이슈 하나에 90분을 넘기면 사람에게 넘긴다.
- **기획 문서는 맥락 없는 눈으로 확인한다.** feature-planner는 단계 2·3의 게이트 전에, 대화를 모르는 서브에이전트에게 문서만 읽혀 "이것만 보고 시작할 수 있는가"를 묻는다(`skills/feature-planner/builder-check.md`).
- **위험한 명령은 실행 전에 막는다.** 훅이 프로젝트의 `blockedCommands`에 적힌 명령을 막는다. 측정 이슈처럼 본문을 읽어야 가릴 수 있는 명령은 검사 스크립트에 맡긴다(아래 `check`).

## 들어 있는 것

| 스킬                        | 하는 일                                                  |
| --------------------------- | -------------------------------------------------------- |
| `/harness:triage`           | 변경 요청의 경로(경량 변경·가벼운 이슈·기획 3단계)와 루프(승인·자율)를 정한다 |
| `/harness:feature-planner`  | 아이디어 → 확정 사양 → PRD·ADR → GitHub 이슈             |
| `/harness:test-scenarios`   | 이슈 하나의 시그니처를 확정하고 시나리오를 뽑는다        |
| `/harness:tdd-red`          | 시나리오를 실패하는 테스트로 옮기고 빨간불을 확인한다    |
| `/harness:tdd-green`        | 대상 메서드 하나씩 통과시키는 최소 구현                  |
| `/harness:tdd-refactor`     | 초록불을 유지한 채 구조만 고친다                         |
| `/harness:security-review`  | 타입·보안을 3분류하고 🔴만 고친다                        |
| `/harness:e2e-write`        | 사용자 스토리를 Playwright 시나리오로                    |
| `/harness:create-pr`        | PRD 대조 → 검증 → push → PR                              |
| `/harness:tdd-loop`         | 시나리오 → Red → Green → AC 검증·코드 리뷰 → Refactor → 보안 점검 → PR 7단계를 순서대로. 시나리오를 승인하면 문제가 없는 한 PR 생성까지 간다 |
| `/harness:tdd-auto-loop`    | 묻지 않고 이슈를 연달아 만든다. 조건에 맞으면 Refactor·보안 스캔을 생략하고, 막힌 이슈는 사유를 남기고 건너뛴다. **명시 호출만 가능** |
| `/harness:load-test`        | 부하 측정 설계·실행. `scripts/perf-guard.mjs`가 측정 전 점검·lint·이슈 검사를 맡는다 |

| 그 외                       | 하는 일                                                  |
| --------------------------- | -------------------------------------------------------- |
| `harness:ac-verifier` 에이전트 | Green 뒤에 AC 충족을 독립 검증한다. 구현자가 아닌 다른 눈 |
| `harness:issue-checker` 에이전트 | 자율 루프에서 구현 전에 이슈의 AC·범위·기술 결정·선행 결과물을 검수한다 |
| `harness:code-reviewer` 에이전트 | AC 검증 뒤에 운영 코드 변경을 독립 리뷰한다. 🔴 결함은 시나리오로 Red→Green, 🟡 구조는 Refactor 후보 |
| `harness:issue-worker` 에이전트 | 두 루프의 작업 agent. 도구를 꼭 필요한 것만 받아 매 턴 기본 컨텍스트가 작다. 스킬은 `SKILL.md`를 경로로 읽는다 |
| `hooks/block-commands.mjs`  | `blockedCommands`에 적힌 명령을 PreToolUse에서 막는다. Claude Code에서는 Bash·PowerShell 도구를 둘 다 본다 |
| `hooks/require-review.mjs`  | 코드 리뷰를 안 한 브랜치의 `gh pr create`를 막는다. `harness.json`이 없는 프로젝트에서도 돈다(아래 「PR 리뷰 확인」) |
| `hooks/shell-segments.mjs`  | 두 훅이 같이 쓰는 셸 명령 해석 |
| `scripts/check-scenarios.mjs` | 시나리오 문장 ↔ 더한 테스트 이름을 기계로 대조한다. `--collected`로 실제 수집된 테스트 수도 대조한다 |
| `scripts/check-green-tests.mjs` | Green 단계에서 테스트 파일이 바뀌었는지 git으로 확인한다 |
| `scripts/check-pr-ready.mjs` | PR 전에 기본 브랜치가 아닌지, 작업 트리가 깨끗한지 확인한다 |
| `scripts/code-fingerprint.mjs` | 전체 검증을 돌린 코드의 지문을 남기고, PR 단계에서 같은 코드인지 대조한다 |
| `scripts/yellow-decisions.mjs` | 리뷰·보안 점검의 🟡마다 결정(고침·버림·장부)이 있는지, 장부에 줄이 있는지 대조한다 |
| `scripts/prd-candidates.mjs` | diff에서 PRD에 적힐 만한 결정 후보를 뽑아 PRD에 이름이 있는지 표시한다 |
| `scripts/harness-health.mjs` | 지난 이슈 기록에서 하네스가 자주 막히는 곳을 집계한다. 필요할 때 직접 돌린다(아래 「하네스 점검」) |
| `evals/run.mjs` | 규칙이 실제 실행에서 지켜지는지 과거 이슈로 여러 번 돌려 채점한다. 루프와 따로 돈다 |
| `scripts/rules-single-source.test.mjs` · `stack-neutral.test.mjs` · `codex-spawn.test.mjs` | 하네스 자체 테스트. 같은 규칙이 여러 문서에 복사되거나, 스킬·agent 문서에 특정 스택 이름이 섞이거나, Codex에서 하위 에이전트를 띄우거나 기다리는 문서에 `fork_turns: "none"`·`wait_agent` 대기 시간과 60초 대기 기본 지시의 예외·대기 사이 확인 금지·진행 메시지 금지·긴 셸 명령의 짧은 폴링 금지·긴 명령의 큰 pragma와 따로 wait 금지·피할 수 있는 샌드박스 밖 실행 금지·`.git`에 쓰는 git 명령의 밖 실행·add와 commit을 한 명령으로 묶기·한 파일씩 읽고 잘린 부분만 다시 읽기·셀 출력 약 6천 토큰 이하와 절 범위 하나씩 읽기·검증자와 리뷰어의 이슈 재조회 금지·받은 설정 값이 있을 때 harness.json 재읽기 금지가 빠지거나, 작업 agent 문서에 루프 문서와 다음 단계 스킬을 미리 읽지 않는 규칙이, 루프 메인 문서에 프로젝트 문서·triage를 열지 않는 규칙과 게이트에서 보고를 확인하려고 문서를 열지 않는 규칙이 빠지면 실패한다 |

**스킬 이름에 `harness:` 접두사가 붙는다.** 그래서 같은 이름의 프로젝트 스킬(`/tdd-red` 등)이 있어도 서로 덮지 않고 둘 다 뜬다. 에이전트는 반대로 프로젝트/개인 쪽이 플러그인을 덮으므로, 스킬 안에서는 항상 범위 이름 `harness:ac-verifier`로 부른다.

---

## 설치

### 방법 1 — 개인 스킬 폴더에 둔다 (설치 명령 없음)

`~/.claude/skills/` 아래에 이 저장소를 두면, 그 폴더의 `.claude-plugin/plugin.json` 때문에 **다음 세션부터 `harness@skills-dir` 플러그인으로 자동 로드된다.** 설치 명령도 플래그도 없다.

```bash
git clone <이 저장소 URL> ~/.claude/skills/harness
```

Windows에서 다른 위치에 체크아웃해 두고 링크만 걸고 싶으면 정션을 쓴다.

```powershell
New-Item -ItemType Junction -Path $HOME\.claude\skills\harness -Target C:\tdd-harness
```

`SKILL.md` 수정은 즉시 반영된다. `agents/`·`hooks/`를 고치면 `/reload-plugins` 또는 재시작이 필요하다.

### 방법 2 — 마켓플레이스로 설치한다 (팀 공유용)

이 저장소 자체가 마켓플레이스다 (`.claude-plugin/marketplace.json`의 `source`가 `"./"`).

```bash
claude plugin marketplace add <이 저장소 URL>
```

```bash
claude plugin install harness@tdd-harness
```

`plugin.json`에 `version`을 두지 않았다. 그래서 **커밋 SHA가 버전이 되어 push할 때마다 갱신이 잡힌다.** 버전을 고정하고 싶어지면 그때 `version`을 넣는다.

팀 전체에 자동 배포하려면 공식 문서의 **Configure team marketplaces**를 따라 `.claude/settings.json`의 `extraKnownMarketplaces`·`enabledPlugins`에 넣는다.

### Codex에서 쓰기

같은 저장소를 Codex도 읽는다. 스킬(`skills/`)·훅 스크립트·프로젝트 설정(`.claude/harness.json`)은 두 도구가 같이 쓰고, 도구마다 다른 것만 따로 둔다.

| 무엇 | Claude Code | Codex |
| --- | --- | --- |
| 스킬 | `~/.claude/skills/harness` 정션 → 이 저장소 | `~/.agents/skills/{스킬}` 정션 12개 → `skills/{스킬}` (아래 2) |
| 훅 배선 | `hooks/hooks.json` (`${CLAUDE_PLUGIN_ROOT}`) | 사용자 훅 `~/.codex/hooks.json` (아래 4) |
| 에이전트 | `agents/*.md` (본문) | `agents/*.toml` (md를 읽으라는 껍데기) |

**Codex에는 플러그인으로 설치하지 않는다.** Codex는 설치할 때 플러그인을 캐시에 복사해서, 이 저장소를 고쳐도 다시 설치하기 전까지 옛 내용으로 돈다. 캐시를 정션으로 바꾸면 반영은 되지만, 플러그인을 지우거나 다시 설치할 때 Codex가 캐시를 지우면서 정션 너머의 이 저장소까지 지울 수 있다. 그래서 Claude Code처럼 정션으로만 읽는다. 저장하면 바로 반영되고(새 대화부터), Codex가 이 저장소를 관리하지 않으니 지울 일도 없다. `.codex-plugin/`·`.agents/plugins/`는 플러그인으로 설치하고 싶은 사람을 위해 남겨 둔다.

1. 예전에 플러그인으로 설치했으면 먼저 뺀다. 앱에서 제거하거나 `~/.codex/config.toml`에서 `[marketplaces.tdd-harness]`·`[plugins."harness@tdd-harness"]` 블록을 지운다. 캐시 폴더가 정션이면 그 전에 `(Get-Item <캐시 폴더>).Delete()`로 정션만 지운다.
2. 스킬을 하나씩 연결한다(관리자 권한 불필요). Codex는 `~/.agents/skills/{이름}/SKILL.md` 모양만 읽어서 폴더 하나로 묶어 걸 수 없다.

   ```powershell
   Get-ChildItem C:\tdd-harness\skills -Directory | ForEach-Object {
     New-Item -ItemType Junction -Path "$HOME\.agents\skills\$($_.Name)" -Target $_.FullName
   }
   ```

   Codex에서는 스킬 이름에 `harness:`가 붙지 않는다(`tdd-auto-loop`). 스킬 목록 크기 제한(`[skills] max_context_tokens`)에 걸려 목록에 안 보여도 이름으로 부르면 된다. 스킬을 새로 추가하면 이 명령을 다시 돌린다(이미 있는 이름은 오류로 건너뛴다).
3. 에이전트 폴더를 연결한다(관리자 권한 불필요). `~/.codex/agents`가 이미 있으면 그 안에 `agents/*.toml`을 복사한다.

   ```powershell
   New-Item -ItemType Junction -Path $HOME\.codex\agents -Target C:\tdd-harness\agents
   ```

4. 금지 명령 훅과 PR 리뷰 확인 훅을 사용자 훅으로 건다. `~/.codex/hooks.json`:

   ```json
   {
     "hooks": {
       "PreToolUse": [
         {
           "matcher": "Bash",
           "hooks": [
             { "type": "command", "command": "node \"C:/tdd-harness/hooks/block-commands.mjs\"" },
             { "type": "command", "command": "node \"C:/tdd-harness/hooks/require-review.mjs\"", "timeout": 30 }
           ]
         }
       ],
       "SubagentStop": [
         {
           "matcher": "^code-reviewer$",
           "hooks": [{ "type": "command", "command": "node \"C:/tdd-harness/hooks/require-review.mjs\"", "timeout": 30 }]
         }
       ]
     }
   }
   ```

   그다음 Codex 앱을 다시 열고 **설정 → Hooks**에서 훅 셋을 신뢰한다. 새로 생기거나 바뀐 훅은 신뢰할 때까지 건너뛴다. 확인은 **새 대화**에서 한다(이어 쓰는 대화에는 반영되지 않았다).

   플러그인 매니페스트에 훅을 넣지 않은 이유: Codex 26.11 데스크톱 앱은 플러그인에 든 훅을 끄고 있다(로그의 `feature.plugin_hooks=false`). 사용자 훅(`feature.hooks`)은 켜져 있다. 셸 명령은 코드 모드에서 `pwsh -Command`로 돌지만 훅에는 `tool_name: "Bash"`, `tool_input.command`(안쪽 명령 문자열)로 들어와서, `block-commands.mjs`가 그대로 막는다(2026-11-30 확인). `.claude/harness.json`이 없는 프로젝트에서는 조용히 통과하므로 전역 훅이어도 다른 프로젝트에 영향이 없다.

- 에이전트 TOML은 하네스가 `C:\tdd-harness`에 있다고 가정한다. 다른 곳에 클론했으면 세 TOML의 경로를 고친다.
- 스킬 안의 Codex 안내는 하네스 루트를 `C:\tdd-harness`로 둔다. 정션으로 읽는 `SKILL.md`에서 폴더를 거슬러 올라가면 `~/.agents`가 나와 틀린다. 다른 곳에 클론했으면 TOML과 함께 고친다.
- 루프 스킬(`tdd-loop`·`tdd-auto-loop`)에는 "Codex에서 돌릴 때" 절이 있다. Claude 전용 표현(Agent 도구, `SendMessage`, `${CLAUDE_PLUGIN_ROOT}`)을 Codex에서 어떻게 읽는지 적었다.

---

## 프로젝트 설정 — `.claude/harness.json`

프로젝트 루트의 `.claude/harness.json`을 먼저 읽는다. 스킬의 `{scenariosDir}`·`{test}`처럼 설정 키를 중괄호로 감싼 표기는 이 파일의 값을 뜻한다. `{N}`·`{file}` 같은 자리표시자는 각 사용처에 맞춰 채운다.

**설정 파일이 없으면 멈춘다.** 값을 추측하거나 파일을 대신 만들지 않고 아래 예시를 보고 만들자고 안내한다. 선택 키가 비어 있으면 아래 표나 해당 스킬에 적힌 기본값 또는 생략 규칙을 따른다.

`examples/harness.example.json`을 복사해서 값만 바꾸면 된다. pnpm 모노레포(Nest + Next + Prisma) 기준으로 채워 둔 것이라, 다른 구성이면 명령만 바꾸면 된다.

스킬·agent 문서에는 규칙만 둔다. 스택별 이름·명령·예시는 `harness.json` 키나 `{conventions}`·`{glossary}`로 보낸다. 검사는 `scripts/stack-neutral.test.mjs`가 한다.

E2E 스킬은 Playwright를 전제한다.

### 키

| 키                   | 무엇                                                        |
| -------------------- | ----------------------------------------------------------- |
| `scenariosDir`       | 시나리오 문서 폴더. 파일은 `issue-{N}.md`                    |
| `specDoc`            | 확정 사양 문서 (제품 규칙)                                   |
| `prdDir`             | 도메인별 PRD 폴더. 확정된 ADR이 여기 있다                    |
| `adrDir`             | 3안 비교 원본 폴더                                           |
| `buildOrder`         | 자율 루프가 읽는 이슈 순서 문서                              |
| `issuesDoc`          | 이슈 목록 문서                                               |
| `glossary`           | 용어 사전 문서. 없으면 `""`                                  |
| `conventions`        | 계층별 참조 파일·네이밍·테스트 컨벤션이 적힌 문서 (보통 `CLAUDE.md`) |
| `securityExceptions` | 보안 예외 대장. 없으면 `""`                                  |
| `yellowLedger`       | 🟡 장부의 프로젝트 상대 경로. 미설정 프로젝트는 고침·버림으로 처리한다 |
| `designTokens`       | 색·간격 토큰 파일. 화면이 없는 프로젝트면 `""`               |
| `baseBranch`         | 기본 브랜치. 이슈 브랜치를 따고 PR을 보내는 곳. 없으면 `main`. 스킬 본문의 `main`은 전부 이 값으로 읽는다 |
| `branch`             | 브랜치 이름 규칙. `{domain}`·`{N}`을 채워 쓴다               |
| `test`               | 전체 테스트                                                  |
| `testFile`           | 파일 하나만 돌리는 명령. `{file}`을 채워 쓴다                |
| `testFiles`          | 여러 파일을 **한 번에** 돌리는 명령. `{files}`에 파일 경로를 공백으로 이어 채워 쓴다. 스킬은 이 값이 있으면 이번 이슈의 테스트 파일을 이 명령 한 번으로 돌리고, 없으면 `testFile`로 파일마다 돌린다. 실행마다 빌드 도구·DB 컨테이너가 다시 뜨는 프로젝트(Gradle + Testcontainers 등)에서 시간을 가장 크게 줄인다 |
| `testGlobs`          | 대조 스크립트가 셀 테스트 파일 (git pathspec). 없으면 `*.test.ts`·`*.test.tsx`. 단위 테스트가 `.spec.ts`면 `apps/api/*.spec.ts`처럼 E2E 폴더와 겹치지 않게. JUnit이면 `*Test.java` |
| `coverage`           | 커버리지 측정                                                |
| `verify`             | PR 전 검증. **빌드→타입→린트→테스트 순서 자체가 결정이다**   |
| `typecheck`          | 타입 검사만                                                  |
| `audit`              | 의존성 취약점 스캔                                           |
| `migrate`            | **파일만 만드는** 마이그레이션 명령. DB에 적용하면 안 된다   |
| `e2e`                | E2E 실행                                                     |
| `e2eInstall`         | E2E 도구 설치                                                |
| `e2eReport`          | E2E 리포트 열기                                              |
| `e2eConfig`          | E2E 설정 파일 경로. **이 파일의 유무로 E2E 게이트가 켜진다** |
| `e2eDir`             | E2E 시나리오 폴더                                            |
| `srcGlobs`           | 리팩토링·보안 스캔 대상 소스 경로                            |
| `generatedGlobs`     | 제외할 생성물 경로                                           |
| `blockedCommands`    | 훅이 막을 명령 목록 (아래)                                   |

### `blockedCommands`

```json
{
  "pattern": "prisma\\s+migrate\\s+(dev|reset)\\b",
  "unless": "--create-only",
  "reason": "공유 개발 DB에 대화형 프롬프트가 떠서 에이전트가 600초 멈춘 적이 있다. --create-only로 파일만 만든다"
}
```

- `pattern` — 대소문자 무시 정규식. **`^`로 앵커하지 않는다**
- `unless` — 같은 세그먼트에 이게 있으면 통과. 없으면 `null`
- `caseSensitive` — `true`면 대소문자를 가린다. `git branch -D`(강제 삭제)와 `-d`(병합된 것만 삭제)처럼 대소문자가 뜻을 가를 때만 쓴다. 없으면 `false`
- `reason` — 막혔을 때 에이전트가 읽는 문장. 왜 막는지를 쓴다
- `check` — 패턴만으로 가릴 수 없는 명령을 검사할 셸 명령. 패턴이 맞으면 명령 전체를 표준 입력으로 넘기고, 0으로 끝나면 통과, 아니면(15초 안에 못 끝난 경우 포함) 그 출력과 함께 막는다. 없으면 패턴이 맞는 순간 막는다

```json
{
  "pattern": "\\bgh\\b.*\\bissue\\s+create\\b",
  "check": "node C:/tdd-harness/skills/load-test/scripts/perf-guard.mjs issue-check",
  "reason": "측정 관련 이슈는 \"## 측정 설계\" 칸이나 첫 줄 \"ADR 변경:\"이 있어야 연다"
}
```

load-test 스킬을 쓰는 프로젝트는 이 규칙과 함께 `verify`에 `node …/perf-guard.mjs lint`를 더한다. 자세한 배선은 `skills/load-test/SKILL.md`의 "프로젝트에 거는 방법" 절이다.

앵커를 쓰지 않는 이유가 있다. `^docker`처럼 줄 머리에 걸면 `sudo docker`, `& docker`, `/usr/bin/docker`, `env A=1 docker`가 전부 통과한다. 훅은 명령을 세그먼트로 쪼개고(`;` `&&` `||` `|` 줄바꿈), 래퍼(`sudo`·`env`·`VAR=1`·`time`·괄호·따옴표 친 절대 경로)를 벗긴 뒤에 찾는다. 공백이 든 따옴표 인자와 heredoc·PowerShell here-string 본문은 사람이 읽는 텍스트로 보고 빼므로 커밋 메시지에 명령 이름이 들어가도 막히지 않는다. 단 셸이 그걸 코드로 받으면 빼지 않는다 — `sh -c "…"`·`pwsh -Command "…"`·`cmd /c "…"`(셸이 `timeout`·`docker compose exec` 뒤에 와도, `.exe`·경로가 붙어도), `… | sh`, `bash <<EOF`. `node -e`·`python -c`처럼 다른 언어로 감싼 명령은 보지 못한다.

대신 패턴은 **명령을 실행하는 모양**으로 쓴다. `db:migrate`처럼 스크립트 이름만 쓰면 `grep db:migrate package.json`처럼 이름을 읽기만 해도 막힌다. 자율 루프는 훅에 걸린 이슈를 SKIP하므로, 오탐 하나가 이슈 하나를 날린다. 스크립트 이름이면 앞에 실행기를 둔다 — `\b(pnpm|npm|yarn)\b.*\bdb:migrate\b`.

**설정 파일이 없거나 `blockedCommands`가 없으면 훅은 조용히 통과한다.** 이 플러그인이 켜진 다른 프로젝트에 영향을 주지 않는다.

---

## 프로젝트 쪽에 따로 넣을 것

플러그인은 프로젝트의 permissions와 lint 규칙을 설정하지 못한다. 아래는 각 프로젝트의 파일에 직접 넣는다.

### 1. `permissions.deny` — `.claude/settings.json`

되돌릴 수 없는 명령은 훅이 아니라 deny 규칙으로 막는 게 낫다. 단순 접두 매칭이면 충분하고, **deny는 `bypassPermissions`를 포함한 모든 모드에서 막는다.** allow 규칙이 deny의 예외를 파지 못한다는 점도 기억한다 — 그래서 `--create-only`만 허용해야 하는 마이그레이션은 deny가 아니라 훅으로 처리한다.

```json
"permissions": {
  "deny": [
    "Bash(git push --force*)",
    "Bash(git push -f*)",
    "Bash(git push * --force*)",
    "Bash(git reset --hard*)",
    "Bash(git branch -D*)",
    "Bash(git clean*)",
    "Bash(pnpm db:reset*)",
    "Bash(docker compose down -v*)"
  ]
}
```

### 2. lint 규칙 — 인자 없는 `toThrow()`

```
expect(...).rejects.toThrow()
```

인자가 없으면 **어떤 에러든 통과한다.** 타입이 틀렸든 오타로 다른 예외가 났든 초록불이다. 이건 프로즈로 "쓰지 마라"라고 적는 것보다 lint가 잡는 편이 훨씬 확실하다. 테스트 파일에만 건다.

```js
// eslint.config.js — 테스트 파일 override 안
'no-restricted-syntax': [
  'error',
  {
    selector: 'CallExpression[callee.property.name=/^toThrow(Error)?$/][arguments.length=0]',
    message: '인자 없는 toThrow()는 어떤 에러든 통과한다. 에러 클래스나 메시지를 넣는다.',
  },
],
```

`rejects.toThrow()`도 같은 셀렉터에 잡힌다.

### 3. `CLAUDE.md`에 넣을 블록

승인 게이트에 대한 서술이 스킬과 어긋나면, 에이전트가 어느 쪽을 따를지 모른다. 아래 문장을 그대로 넣고, 기존의 "모든 단계에 사람의 승인 게이트가 있다"·"묻지 않고 자동으로 커밋하지 않는다" 같은 문장은 이것과 충돌하지 않게 고친다.

```markdown
## TDD 하네스

- `/harness:tdd-loop`은 시나리오에서 승인을 받는다. 사람이 "PR 생성까지" 승인했으면 커밋·push·PR 생성까지 다시 묻지 않고, 스킬이 멈추라고 한 문제가 있을 때만 멈춘다. 머지는 승인 범위 밖이다.
- `/harness:tdd-auto-loop`은 **스킬을 부르는 것이 곧 승인이다.** 브랜치 생성·커밋·push·PR 생성·이슈 코멘트가 승인 범위 안이다.
- 자율 루프에서는 단계마다 커밋한다. 마지막에 한 번만 커밋하지 않는다.
- 승인 범위 밖(강제 푸시, 삭제, 이력 조작, PRD 기술 결정에 없는 의존성 추가, 외부 서비스 실호출)은 SKIP한다.
- 코드를 바꾸는 요청을 받으면 손대기 전에 `harness:triage`로 경로(경량 변경·가벼운 이슈·기획)와 루프를 정한다. 규칙은 그 스킬에만 있다. 프로젝트의 트래픽 경로와 장치는 `{conventions}`의 `## 트래픽 경로와 장치` 절에 둔다.
- Codex에서는 스킬을 `harness:` 없이 이름으로 부른다(`harness:triage` → `triage`, `/harness:tdd-loop` → `tdd-loop`).
```

### 4. 프로젝트 훅 — timeout과 경로

**`settings.json`의 `timeout`은 스크립트 내부 타임아웃보다 커야 한다.** 단위는 **초**, 기본값은 600이다. 기본값이면 아예 적지 않는 게 낫다.

초과하면 훅 출력이 **폐기되어 조용히 통과한다.** 검사가 돌지 않은 것과 통과한 것을 구분할 수 없게 된다. 게다가 강제 종료된 스크립트가 락 파일을 남기면, 그 뒤로 한동안 훅이 아무것도 안 하고 죽는다. 실제로 내부 타임아웃 300초짜리 스크립트에 `"timeout": 150`을 걸어 이 상태가 된 적이 있다.

**경로는 이렇게 잡는다.**

| 무엇                | 무엇으로                                                  |
| ------------------- | --------------------------------------------------------- |
| 스크립트 파일 경로  | `${CLAUDE_PROJECT_DIR}` (플러그인 훅이면 `${CLAUDE_PLUGIN_ROOT}`) |
| 검사할 기준 디렉터리 | stdin JSON의 `cwd`                                        |
| 상태·락 파일 위치   | `git rev-parse --git-dir`의 출력 아래                     |

```json
"command": "node \"${CLAUDE_PROJECT_DIR}/.claude/hooks/typecheck.mjs\""
```

```js
process.chdir(input.cwd || process.env.CLAUDE_PROJECT_DIR);
```

셋을 구분하는 이유는 **워크트리** 때문이다. `CLAUDE_PROJECT_DIR`는 워크트리 세션에서도 메인 체크아웃을 가리키고, 실제로 편집 중인 트리는 stdin의 `cwd`다. 그리고 워크트리에서는 `.git`이 디렉터리가 아니라 **파일**이라, `.git/something`에 쓰려 하면 실패한다. `git rev-parse --git-dir`가 진짜 위치를 알려준다.

---

## 검증

### 훅

**하네스를 쓰는 프로젝트 루트에서** 돌린다. 훅은 `cwd`가 속한 저장소의 `.claude/harness.json`을 읽기 때문에, 이 플러그인 저장소에서 돌리면 규칙이 없어 무엇을 넣어도 통과한다 — 검사한 게 아니다.

```bash
echo '{"tool_name":"Bash","cwd":".","tool_input":{"command":"pnpm db:migrate"}}' | node ~/.claude/skills/harness/hooks/block-commands.mjs
```

경로는 플러그인을 둔 곳이다(설치 방법 1 기준). 예시 설정을 그대로 썼다면 막혀야 한다. PowerShell 도구로 치는 명령은 `"tool_name":"PowerShell"`로 넣어 같은 방법으로 확인한다.

막히면 `permissionDecision":"deny"`가 든 JSON이 나온다. 통과하면 아무것도 안 나온다. **둘 다 종료 코드는 0이다** — 훅이 죽어서 통과한 것과 판정해서 통과한 것을 섞지 않으려고 출력으로만 구분한다.

`.claude/harness.json`이 없으면 통과한다. **있는데 못 읽으면**(JSON 오류, `blockedCommands`가 배열이 아님, `pattern`이 없거나 정규식이 아님) 셸 명령을 전부 막고 이유를 보여 준다. 오타 하나로 보호가 조용히 꺼지지 않게 하려는 것이다. 설정은 파일 편집 도구로 고친다.

### PR 리뷰 확인

`hooks/require-review.mjs`는 리뷰를 **했는지만** 본다. 지적이 남아 있어도 막지 않는다. 고칠지는 사람이 판단한다.

| 상황 | 결과 |
| --- | --- |
| `harness:code-reviewer`가 그 브랜치 이름이 적힌 프롬프트로 끝났다 | 통과 |
| 그 브랜치에서 `/code-review`를 불렀다 | 통과 |
| 문서만 바뀌었다(`docs/`, `.md`·`.txt`·`.rst`·`.adoc`) | 통과 |
| 사용자가 생략하라고 해서 명령 끝에 `# no-review: 이유`를 붙였다 | 통과 |
| Codex의 `code-reviewer`가 그 브랜치가 있는 폴더에서 `git diff A...B`를 실행하고 끝났다 | 통과 |
| 리뷰 기록이 없다 | 막고 리뷰하는 방법을 알려 준다 |
| 폴더나 브랜치 이름에 변수가 있어 어느 브랜치인지 모른다. Codex에서는 `--head`가 없어도 그렇다 | 막고 다시 쓰는 법을 알려 준다 |

기록은 `~/.claude/plugins/data/harness-skills-dir/reviews.jsonl`에 쌓이고 30일이 지나면 세지 않는다. Claude Code와 Codex가 같은 기록을 써서, 한쪽에서 한 리뷰를 다른 쪽도 인정한다. 리뷰 뒤에 커밋을 더해도 다시 막지 않는다. GitHub 화면이나 `gh api`로 만든 PR은 보지 못한다. Codex에서 `/review`로 한 리뷰는 기록되지 않는다.

### 시나리오 대조

```bash
node scripts/check-scenarios.mjs 32 main
```

```bash
node scripts/check-scenarios.mjs 32 4d3efc2~1..4d3efc2
```

두 번째 인자에 `..`가 있으면 그 범위의 **커밋만** 본다. 없으면 base로 보고 **base와 갈라진 지점부터 워킹트리까지** 본다 — 커밋 전 변경과 아직 `git add`하지 않은 새 테스트 파일도 센다. Red는 커밋 전에 대조하기 때문이다. **Windows에서 부모 커밋은 `^1`이 아니라 `~1`로 쓴다.** `^`는 cmd가 이스케이프 문자로 먹는다.

일치하면 종료 코드 0, 하나라도 어긋나면 1이다. **대조를 못 하면 2다** — 설정·문서를 못 읽거나, 시나리오 문장을 하나도 못 읽거나(0개 대 0개를 일치로 내보내지 않는다), 없는 base처럼 git이 실패한 경우다. 1은 불일치 한 가지 뜻으로만 쓴다. 백틱과 아포스트로피를 지우고 공백을 모은 뒤 **다중집합으로** 비교한다 — 같은 문장이 함수 둘에 쓰여 정상적으로 2번 나오는 경우를 오탐하지 않기 위해서다. 시나리오는 문서의 `## 테스트 시나리오` 절에서만 읽는다(없으면 파일 전체) — `## AC 검증`에 원문 그대로 붙인 검증자의 추가 시나리오 제안을 시나리오로 세지 않기 위해서다.

테스트 이름은 `it("…")`·`test("…")`와 **JUnit 테스트 메서드의 `@DisplayName("…")`**에서 읽는다. 메서드 이름은 대조하지 않는다. `it.skip`·`it.todo`와 `@Disabled`가 붙은 메서드는 돌지 않으므로 세지 않는다. 클래스(`@Nested` 포함)에 붙은 `@DisplayName`은 테스트가 아니라 묶음 이름이라 세지 않는다 — 어노테이션을 건너뛴 다음 선언 줄에 `class`·`interface`·`record`·`enum`이 있으면 클래스로 본다.

### 규칙 평가

스킬·agent 규칙이 실제 실행에서 지켜지는지 과거 이슈 시점에서 `claude -p`로 여러 번 돌려 채점한다. 사용법과 시나리오는 [`evals/README.md`](evals/README.md).

```bash
node evals/run.mjs all --self-test
```

### 하네스 점검

도메인 하나를 끝냈을 때, 또는 이슈 10개쯤마다 프로젝트 루트에서 실행한다. 기본은 항목별 상위 5개이며, `--all`은 전체, `--json`은 JSON으로 출력한다.

```bash
node <하네스>/scripts/harness-health.mjs [--json] [--all]
```

1. 자율 루프 SKIP 사유별 횟수와 이슈
2. AC 재검증 횟수와 ⚠️·❌ 개수
3. 리뷰 🔴를 고치지 않은 기록 (오탐 의심)
   고쳤지만 원래 고칠 필요가 없던 🔴(현실에서 안 나는 입력)는 여기서 잡히지 않고, reviewer eval이 맡는다.
4. 리뷰 🔴를 고친 기록과 처리 기록이 없는 🔴
5. 기존 구현으로 이미 동작한 시나리오의 개수와 비율
6. 🟡 결정 분포와 오래된 장부 항목
7. AC 수가 기준보다 큰 이슈와 시나리오 문서 크기

Claude를 호출하지 않는다. 결과에서 고칠 것을 정해 고친 뒤 관련 eval만 돌려 확인한다. 이 스크립트는 무엇을 고칠지 찾고, eval은 고친 것이 먹히는지 확인한다.

### 플러그인 구조

```bash
claude plugin validate .
```

---

## 프로젝트 스킬과의 관계 — 대체하지 않는다

**이 플러그인은 개인 것이고, 내가 쓰는 모든 프로젝트를 따라다닌다.** 프로젝트의 `.claude/skills/`에 있는 스킬은 그 프로젝트(또는 그 팀) 것이고, 그 자리에 그대로 둔다. 둘은 대체 관계가 아니다.

그래서 이름이 겹쳐도 아무 일도 일어나지 않는다.

| | 이름 | 충돌하면 |
|---|---|---|
| 프로젝트 스킬 | `/tdd-red` | — |
| 이 플러그인 | `/harness:tdd-red` | **접두사가 붙어 둘 다 뜬다.** 하나가 다른 하나를 덮지 않는다 |

에이전트는 반대다. 프로젝트·개인 `.claude/agents/`의 같은 이름이 플러그인 에이전트를 **덮는다.** 그래서 이 플러그인의 스킬은 검증자를 항상 범위 이름 `harness:ac-verifier`로 부른다.

### 설정이 없는 프로젝트에서는 아무것도 안 한다

플러그인이 켜져 있어도 `.claude/harness.json`이 없는 프로젝트에서는:

- **스킬** — [프로젝트 설정](#프로젝트-설정--claudeharnessjson)의 설정 파일이 없을 때의 절차를 따른다
- **훅** — 조용히 통과한다(종료 코드 0, 출력 없음). 남의 프로젝트의 명령을 막지 않는다
- **`/harness:tdd-auto-loop`** — `disable-model-invocation: true`라 내가 직접 부르기 전에는 목록에도 안 뜬다
- **루프 단계 스킬**(`test-scenarios`·`tdd-red`·`tdd-green`·`tdd-refactor`·`security-review`·`create-pr`·`e2e-write`)과 **`tdd-loop`**도 `disable-model-invocation: true`다. 설명이 대화 시작 컨텍스트에 실리지 않는다. 루프의 작업 agent는 단계 스킬을 `SKILL.md` 경로로 읽으므로 영향이 없고, 단계 하나만 돌릴 때는 `/harness:tdd-red 12`처럼 직접 부른다. 모델이 스스로 부르는 `triage`·`feature-planner`·`load-test`만 목록에 남는다

즉 **하네스를 쓰기로 한 프로젝트에만 켜진다.** 설정 파일 하나가 스위치다.

### 팀에 권하고 싶어지면

권하는 건 **플러그인 채택이 아니라 개별 수정**이다. 팀 스킬을 지우고 이걸로 갈아타자는 제안은 하지 않는다 — 팀 스킬은 그 저장소의 맥락을 담고 있고, 그건 플러그인이 알 수 없다.

대신 이 저장소를 만들면서 드러난 결함만 따로 들고 간다.

- 검증자 출력을 구현자가 고쳐 쓰면 무엇이 틀렸는지가 기록에서 사라진다 → 원문 보존
- ⚠️ 부분 충족을 담을 필드가 없으면 에이전트가 ✅ 쪽으로 반올림한다 → 필드 추가
- 시나리오 수를 센 사람이 보고하면 그건 검사가 아니다 → 대조 스크립트
- 공유 개발 DB에 적용하는 마이그레이션 명령은 에이전트를 600초 세운다 → 차단
- `git checkout -- <파일>`은 인덱스 기준이라 같은 파일의 앞선 항목까지 되돌린다 → 통과 즉시 `git add`

## 참고한 것

**뼈대** — 인프런 [나만의 Claude Code 하네스](https://www.inflearn.com/course/my-own-claude-code-h) (프롱트). 기획 인터뷰부터 TDD, 보안 점검, 자율 루프까지의 단계 구성과 기획 방식을 참고했다.

**규칙** — 아래 자료의 생각을 이 하네스에 맞게 고쳐 넣었다.

| 출처 | 참고한 것 | 들어간 곳 |
| --- | --- | --- |
| [obra/superpowers](https://github.com/obra/superpowers) (MIT) | 원인부터 찾는 디버깅, 독립 코드 리뷰, 손으로 계산한 기대값, 놓치기 쉬운 위험, builder-check, 되읽기, 실행한 출력으로만 완료 보고 | `tdd-green`, `code-reviewer`, `tdd-red`, `test-scenarios`, `feature-planner`, `issue-worker` |
| [addyosmani/agent-skills](https://github.com/addyosmani/agent-skills) `interview-me` (MIT) | 이유와 성공 기준 묻기, 모호한 답 되묻기 | `feature-planner` |
| [mattpocock/skills](https://github.com/mattpocock/skills) `grilling` (MIT) | 찾을 수 있는 사실은 묻지 않기 | `feature-planner` |
| 우아한형제들 [AI에게 일머리 가르치기 ①](https://techblog.woowahan.com/28663/) | 구현 뒤 기준 문서를 맞추는 일을 자동화 | `prd-candidates.mjs`, `create-pr` |
| 우아한형제들 [AI에게 일머리 가르치기 ②](https://techblog.woowahan.com/28696/) | 흐름은 코드로 강제, 판단 기준은 한곳에, 개발 전 검수 | `auto-loop.mjs`, `rules-single-source.test.mjs`, `issue-checker` |
| 우아한형제들 [ESLint에서 oxlint로](https://techblog.woowahan.com/28843/) | 기계로 판정되는 규칙은 스크립트로, 경고를 쌓아 두지 않기 | `check-green-tests.mjs`, `check-pr-ready.mjs`, `yellow-decisions.mjs` |

**쓰면서 더한 것** — 시나리오와 테스트 이름을 대조하는 스크립트, 검증자 원문 보존, AC 부분 충족 처리. 이유는 위 「팀에 권하고 싶어지면」에 적었다.
