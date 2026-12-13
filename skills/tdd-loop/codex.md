# TDD 루프 — Codex에서 돌릴 때

`SKILL.md`에서 뺀 절이다. Codex에서 이 스킬을 읽을 때만 적용한다. 이 폴더의 다른 파일(`prompts.md`)은 `C:\tdd-harness\skills\tdd-loop\`에서 읽는다.

Claude Code가 아니라 Codex에서 이 스킬을 읽을 때만 적용한다. 단계·게이트·멈추는 곳은 그대로이고, 아래 표현만 바꿔 읽는다.

| 이 문서의 표현 | Codex에서 |
| --- | --- |
| Agent 도구로 `subagent_type: "harness:issue-worker"`를 띄운다 | 커스텀 에이전트 `issue-worker`에게 맡긴다고 이름으로 요청한다 |
| `harness:ac-verifier` | 커스텀 에이전트 `ac-verifier` |
| `harness:code-reviewer` | 커스텀 에이전트 `code-reviewer` |
| `SendMessage`로 같은 agent에게 보낸다 | 같은 에이전트에 이어서 보낸다. 이어 보낼 수 없으면 이 대화에서 그 단계부터 직접 이어 간다 |
| `${CLAUDE_PLUGIN_ROOT}` (하네스 루트) | `C:\tdd-harness` (에이전트 TOML과 같은 가정). 스킬을 `~/.agents/skills`의 정션으로 읽으므로 이 `SKILL.md`에서 폴더를 거슬러 올라가 구하지 않는다 |
| `/harness:{스킬} {N}`, `harness:{스킬}`(위 에이전트 말고) | 그 스킬을 `harness:` 없이 이름으로 부른다(`harness:triage` → `triage`) |

`issue-worker`·`ac-verifier`·`code-reviewer` 에이전트가 없으면(하네스 README "Codex에서 쓰기"의 연결을 안 한 경우) 1~6단계를 이 대화에서 차례로 직접 진행한다. 4단계 AC 검증과 코드 리뷰만은 구현한 맥락과 떨어뜨려야 하므로, 에이전트가 없으면 진행하지 말고 연결부터 하자고 안내한다.

**하위 에이전트를 띄우는 법.** `spawn_agent`에 `fork_turns: "none"`을 반드시 적는다. 빼면 기본값 `"all"`이 적용돼 부모 대화가 통째로 넘어간다. 그러면 매 턴 다시 읽는 토큰이 늘고, 검증자와 리뷰어가 구현 과정을 본 채로 판정한다. 하위 에이전트는 이 대화를 보지 못하므로 `message`에 조립한 프롬프트 전문을 그대로 넣는다. 요약하거나 앞 대화를 가리키지 않는다.

**하위 에이전트를 기다리는 법.** `wait_agent`에 `timeout_ms: 3600000`(최대값)을 준다. 빼면 기본값 30초가 적용돼, 하위 에이전트가 일하는 동안 이 대화가 30초마다 깨어나 대화 전체를 다시 읽는다. 대기는 하위 에이전트가 끝나거나 메시지를 보내면 바로 풀리고, 사용자가 말을 걸어도 풀리므로 길게 줘도 늦어지지 않는다. 시간이 다 돼 풀리면 같은 값으로 다시 기다린다.

**샌드박스 밖에서 돌릴 명령.** `gh` 전부, `git fetch`·`pull`·`push`, `docker`, Testcontainers를 쓰는 테스트, `gradlew`는 Codex 샌드박스 안에서 "토큰이 유효하지 않다"·`Access is denied`·권한 거부처럼 환경 문제로 보이는 가짜 오류를 낸다. 처음부터 샌드박스 밖 실행(`sandbox_permissions: "require_escalated"`)으로 돌리고, 그 오류를 근거로 멈추지 않는다.
