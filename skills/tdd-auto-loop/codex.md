# 자율 루프 — Codex에서 돌릴 때

`SKILL.md`에서 뺀 절이다. Codex에서 이 스킬을 읽을 때만 적용한다. 이 폴더의 다른 파일(`prompts.md`·`report.md`)은 `C:\tdd-harness\skills\tdd-auto-loop\`에서 읽는다.

Claude Code가 아니라 Codex에서 이 스킬을 읽을 때만 적용한다. 판정·SKIP 규칙·보고 형식은 그대로이고, 아래 표현만 바꿔 읽는다.

| 이 문서의 표현 | Codex에서 |
| --- | --- |
| Agent 도구로 `subagent_type: "harness:issue-worker"`를 띄운다 | 커스텀 에이전트 `issue-worker`에게 맡긴다고 이름으로 요청한다 |
| `harness:issue-checker` | 커스텀 에이전트 `issue-checker` |
| `harness:ac-verifier` | 커스텀 에이전트 `ac-verifier` |
| `harness:code-reviewer` | 커스텀 에이전트 `code-reviewer` |
| `SendMessage`로 같은 agent에게 보낸다 | 같은 에이전트에 이어서 보낸다 |
| `${CLAUDE_PLUGIN_ROOT}` (하네스 루트) | `C:\tdd-harness` (에이전트 TOML과 같은 가정). 스킬을 `~/.agents/skills`의 정션으로 읽으므로 이 `SKILL.md`에서 폴더를 거슬러 올라가 구하지 않는다 |
| `/harness:{스킬}`, `harness:{스킬}`(위 에이전트 말고) | 그 스킬을 `harness:` 없이 이름으로 부른다(`harness:triage` → `triage`) |

`issue-checker`·`issue-worker`·`ac-verifier`·`code-reviewer` 에이전트가 없으면(하네스 README "Codex에서 쓰기"의 연결을 안 한 경우) 루프를 시작하지 않고 연결부터 하자고 안내한다. 자율 루프는 이슈마다 맥락을 새로 시작하는 것이 전제라, 한 대화에서 이슈를 이어 만들면 앞 이슈의 맥락이 뒤 이슈 판단에 섞인다.

**하위 에이전트를 띄우는 법.** `spawn_agent`에 `fork_turns: "none"`을 반드시 적는다. 빼면 기본값 `"all"`이 적용돼 부모 대화가 통째로 넘어간다. 그러면 매 턴 다시 읽는 토큰이 늘고, 검증자와 리뷰어가 구현 과정을 본 채로 판정한다. 하위 에이전트는 이 대화를 보지 못하므로 `message`에 스크립트가 돌려준 `prompt` 전문을 그대로 넣는다. 요약하거나 앞 대화를 가리키지 않는다.

**하위 에이전트를 기다리는 법.** `wait_agent`에 `timeout_ms: 3600000`(최대값)을 준다. 빼면 기본값 30초가 적용돼, 하위 에이전트가 일하는 동안 이 대화가 30초마다 깨어나 대화 전체를 다시 읽는다. 대기는 하위 에이전트가 끝나거나 메시지를 보내면 바로 풀리고, 사용자가 말을 걸어도 풀리므로 길게 줘도 늦어지지 않는다. 시간이 다 돼 풀리면 같은 값으로 다시 기다린다.

**샌드박스 밖에서 돌릴 명령.** Codex 샌드박스 안에서는 아래 명령이 환경 문제처럼 보이는 오류로 실패한다. 처음부터 샌드박스 밖 실행(`sandbox_permissions: "require_escalated"`, 짧은 `justification`)으로 돌린다. 권한 모드는 "나 대신 승인"(자동 검토)을 전제로 한다.

| 명령 | 샌드박스 안에서 보이는 오류(가짜) |
| --- | --- |
| `node …/scripts/auto-loop.mjs` (`report` 말고 전부) | 안에서 `gh`·`git fetch`·`git pull`·`docker`를 부른다. 아래 오류가 JSON의 `error`·`stop`이나 `gh_unauthenticated`·`docker_off`로 나온다 |
| `gh` 전부 | "토큰이 유효하지 않다", `api.github.com` 연결 실패, DLL 초기화 실패 — 키링·네트워크가 막힌 것이다 |
| `git fetch`·`git pull`·`git push` | `.git/FETCH_HEAD` 권한 거부, 원격 연결 실패 |
| `docker`·`docker compose`, Testcontainers를 쓰는 테스트(`{test}`·`{testFiles}`·`{testFile}`·`{verify}`) | Docker 엔진 파이프 `Access is denied` |
| 로컬 캐시를 쓰는 빌드 도구 | 빌드 도구의 캐시 잠금 파일 권한 거부 |

이 오류를 샌드박스 안에서 보고 `gh_unauthenticated`·`docker_off` 같은 사유로 SKIP하지 않는다. 샌드박스 밖으로 다시 돌린 뒤에도 실패하면 그때가 진짜 사유다. 자동 검토가 요청을 거부하면 그 거부 사유를 적고 SKIP한다. 전체 접근으로 바꾸거나 Codex를 다른 설정으로 다시 띄우는 요청은 하지 않는다(자동 검토가 거부한다).

## Windows에서 읽기 전용 검수 실행

하위 에이전트가 `app runtime provisioning service is unavailable; refusing helper fallback`으로 멈추고 Windows 샌드박스 로그에 `protected Core registration is missing or out of date`가 있으면 `elevated`의 Registered Core 등록을 확인한다. 서비스가 실행 중이어도 등록이 없으면 하위 에이전트가 읽기 명령을 시작하지 못한다.

MXC를 지원하는 PC에서는 검수 대상 프로젝트 루트에서 아래처럼 실행한다. `검수-요청.txt`에는 커스텀 `issue-checker`를 한 번 띄우라는 지시와 검수 입력을 담는다. `-c windows.sandbox=mxc`는 이번 실행에만 적용되고, `--sandbox read-only`는 하위 에이전트에도 적용된다.

```powershell
$OutputEncoding = [Text.UTF8Encoding]::new($false)
Get-Content -Raw -Encoding UTF8 -LiteralPath '검수-요청.txt' | codex -c windows.sandbox=mxc -c 'approval_policy="never"' exec --ephemeral --sandbox read-only -C $PWD.Path -
```
