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

**하위 에이전트를 기다리는 법.** 작업 agent를 띄운 뒤에는 `wait_agent`에 `timeout_ms: 600000`(10분)을 주고 기다린다. 스크립트 출력(`precheck`·`prompt`·`pr-prompt`·`action:"resend"`)에 있는 `wait_timeout_ms`를 `timeout_ms`에 그대로 넣는다. 이 값을 줄이지 않는다. Codex 기본 지시의 "60초보다 긴 대기를 피하라"는 `wait_agent`에는 적용하지 않는다(이슈 133: 자율 루프 메인이 그 지시를 따라 60000으로 40번 기다렸고, 그 호출이 메인 토큰의 80%였다). 대기는 하위 에이전트가 끝나거나 메시지를 보내면 바로 풀리고, 사용자가 말을 걸어도 풀리므로 길게 줘도 늦어지지 않는다. 시간이 다 돼 풀리면 같은 값으로 다시 기다린다.

**대기와 대기 사이에는 아무것도 하지 않는다.** `git status`·`git log`를 보지 않고, 시나리오 문서·테스트 결과·프로세스·코드를 읽지 않고, 웹을 검색하지 않고, 작업 agent에게 메시지를 보내지 않는다. 작업 agent가 일하는 동안 검증자나 리뷰어를 직접 띄우지도 않는다. 이런 호출은 하나마다 이 대화 전체를 다시 읽는다(이슈 131: 대기 45번과 확인 69번이 메인 토큰의 87%였다).

**agent가 돌려준 JSON은 그대로 `judge`에 넘긴다.** 그 보고를 확인하려고 단계 스킬의 `SKILL.md`·테스트 결과 XML·시나리오 문서·코드를 열지 않는다. `start`·`precheck` 앞뒤로 triage `SKILL.md`를 읽지 않고, 브랜치 목록(`git branch -a`·`git branch -avv`)을 뽑지 않는다. 대기 사이에는 아무것도 읽지 않는다(이슈 134: 승인 루프 메인이 대기 사이에 단계 스킬·테스트 결과 XML·시나리오 문서를 읽고, 사전 점검에서 triage를 읽고 `git branch -avv`를 돌렸다. 그 출력이 뒤의 호출마다 다시 읽혀 약 85만 토큰).

이 규칙은 진행 상황을 자주 알리라는 Codex 기본 지시보다 앞선다. 진행은 agent가 끝난 뒤 `finish`가 돌려주는 한 줄로 사용자에게 간다.

| 이런 생각이 들면 | 대신 |
| --- | --- |
| 사용자에게 진행 상황을 알려야 한다 | 알리지 않는다. 이슈가 끝나면 `finish`의 한 줄을 그대로 보인다 |
| 테스트가 잘 도는지 봐야 한다 | 작업 agent가 한다 |
| 작업 agent를 도와야 한다, 방향을 잡아 줘야 한다 | 지시를 보내지 않는다. 막히면 작업 agent가 SKIP하고 JSON으로 말한다 |
| 대기 시간을 줄여야 반응이 빠르다 | 끝나면 바로 풀린다. 줄이지 않는다 |

**30초를 넘길 셸 명령은 exec 셀 하나 안에서 기다린다.** 테스트·빌드처럼 오래 걸리는 명령은 exec 셀 하나 안에서 명령이 끝날 때까지 기다린다. 첫 줄 pragma의 `yield_time_ms`는 예상 시간의 두 배쯤으로 잡고, 출력은 끝부분만 모은다. 밖에서 돌릴 명령이면 `exec_command` 인자에 `sandbox_permissions`·`justification`을 더한다.

```js
// @exec: {"yield_time_ms": 900000, "max_output_tokens": 4000}
let r = await tools.exec_command({cmd: "...", yield_time_ms: 30000, max_output_tokens: 2000});
let tail = r.output;
while (r.exit_code === undefined) {
  r = await tools.write_stdin({session_id: r.session_id, chars: "", yield_time_ms: 300000, max_output_tokens: 2000});
  tail = (tail + r.output).slice(-8000);
}
text({exit_code: r.exit_code, tail});
```

`exec_command`를 셀 없이 부른 뒤 `write_stdin`을 10~60초 간격으로 모델 호출마다 따로 부르지 않는다. 호출 한 번마다 이 대화 전체를 다시 읽는다. 셀이 명령보다 먼저 돌아오면 `wait`에 `yield_time_ms: 600000`과 그 `cell_id`를 주고 한 번 기다린다.

**셀을 짧게 돌려보낸 뒤 `wait`를 따로 부르지 않는다.** `{test}`·전체 `{verify}`·프런트엔드 테스트·빌드처럼 긴 명령은 첫 줄 pragma의 `yield_time_ms`를 명령이 같은 셀 안에서 끝날 만큼 크게(600000 이상) 준다. 예: `// @exec: {"yield_time_ms": 600000, "max_output_tokens": 4000}`. pragma를 빼거나 짧게 주면 셀이 먼저 돌아오고, 그 뒤 따로 부르는 `wait`마다 이 대화 전체를 다시 읽는다. 그 사이에 할 다른 일이 없으면 `wait`를 따로 부르지 않는다. Codex 기본 지시의 "60초보다 긴 대기를 피하라"는 이 pragma에는 적용하지 않는다(이슈 134: 짧게 돌아온 셀 뒤에 `wait`를 26번 따로 불러 캐시 읽기 약 297만 토큰. 약 110초 걸린 명령도 셀 하나 안에서 끝났다).

**exec 셀 하나의 출력은 약 6천 토큰 이하로 둔다.** 문서는 명령 하나에 파일 하나씩 읽는다. 큰 문서는 먼저 `rg -n '^## ' <파일>`로 절 위치를 찾고, 필요한 줄 범위만 읽는다. 셀 하나에 범위 하나씩 읽고, 이미 읽은 범위는 다시 읽지 않는다. exec 출력은 약 1만 토큰을 넘으면 가운데가 잘리고 `Warning: truncated output (original token count: N)` 머리말과 `…N tokens truncated…` 표시가 남는다. 이 표시가 보이면 잘린 부분만 다시 읽은 뒤에 그 내용으로 판단한다. 스크립트가 돌려준 `prompt`도 같다. 잘린 프롬프트를 그대로 넘기지 않는다(이슈 132: 승인 루프의 메인이 두 SKILL.md를 한 번에 읽어 가운데가 잘렸고, 작업 agent는 test-scenarios SKILL.md 전체를 잃었다. 이슈 134: 여러 파일을 한 셀에 읽다 잘려 다시 읽은 것이 약 140만 토큰).

**샌드박스 밖에서 돌릴 명령.** Codex 샌드박스 안에서는 아래 명령이 환경 문제처럼 보이는 오류로 실패한다. 처음부터 샌드박스 밖 실행(`sandbox_permissions: "require_escalated"`, 짧은 `justification`)으로 돌린다. 권한 모드는 "나 대신 승인"(자동 검토)을 전제로 한다.

| 명령 | 샌드박스 안에서 보이는 오류(가짜) |
| --- | --- |
| `node …/scripts/auto-loop.mjs` (`report` 말고 전부) | 안에서 `gh`·`git fetch`·`git pull`·`git switch`·`git stash`·`docker`를 부르고, 상태를 `.git/harness-auto-loop.json`에 쓴다. 아래 오류가 JSON의 `error`·`stop`이나 `gh_unauthenticated`·`docker_off`로 나온다 |
| `gh` 전부 | "토큰이 유효하지 않다", `api.github.com` 연결 실패, DLL 초기화 실패 — 키링·네트워크가 막힌 것이다 |
| `git fetch`·`git pull`·`git push`·`git ls-remote` | `.git/FETCH_HEAD` 권한 거부, 원격 연결 실패 |
| git 중 `.git`에 쓰는 명령(`add`·`commit`·`switch`·`branch`·`merge` 등) | `.git/index.lock` 권한 거부 — 샌드박스 안에서 `.git`은 읽기 전용이다 |
| `docker`·`docker compose`, Testcontainers를 쓰는 테스트(`{test}`·`{testFiles}`·`{testFile}`·`{verify}`) | Docker 엔진 파이프 `Access is denied` |
| 로컬 캐시를 쓰는 빌드 도구 | 빌드 도구의 캐시 잠금 파일 권한 거부 |
| 네트워크를 쓰는 보안 검사(`{audit}`, 예: `npm audit`·`trivy`) | 레지스트리·취약점 DB 연결 실패 — 샌드박스 안에서는 네트워크가 꺼져 있다. `{audit}`은 명령 전체를 밖 실행 하나로 돌린다(이슈 135: npm audit을 샌드박스 안에서 돌려 네트워크 오류 뒤 다시 돌림, 약 15만 토큰) |
| 화면을 보는 headless 브라우저 | 오류도 출력도 없이 끝난다(이슈 175) |

`git add`와 `git commit`은 밖 실행 명령 하나로 묶는다. 예: PowerShell `git add <경로>; if ($?) { git commit -m "..." }`. 따로 올리면 자동 검토가 두 번 붙는다(이슈 134: add·commit을 따로 올려 약 62만 토큰).

이 오류를 샌드박스 안에서 보고 `gh_unauthenticated`·`docker_off` 같은 사유로 SKIP하지 않는다. 샌드박스 밖으로 다시 돌린 뒤에도 실패하면 그때가 진짜 사유다. 자동 검토가 요청을 거부하면 그 거부 사유를 적고 SKIP한다. 전체 접근으로 바꾸거나 Codex를 다른 설정으로 다시 띄우는 요청은 하지 않는다(자동 검토가 거부한다).

**샌드박스 밖으로 올리는 것은 위 표의 명령뿐이다.** 밖 실행은 명령마다 자동 검토 모델 호출이 따로 붙는다(이슈 130·131: 검토 70번·60번, 캐시 안 된 입력 토큰의 약 30~37%).

- 그 밖은 샌드박스 안에서 돌린다. 읽기(`Get-Content`·`rg`·`git status`·`git log`·`git diff`·`git show`·`git rev-parse`), 하네스·스킬 파일, `code-fingerprint.mjs`, Docker를 쓰지 않는 프런트엔드 단위 테스트·타입 검사·린트가 여기에 든다. `{audit}`은 네트워크를 써서 여기에 들지 않는다.
- 밖에서 돌린 명령이 남기는 로그·파일은 `$env:TEMP`가 아니라 작업 폴더 안(빌드 출력 폴더 아래 등)에 쓴다. 안과 밖은 TEMP 폴더가 달라서, 밖에서 쓴 파일을 안에서 못 찾고 다시 밖으로 올리게 된다.
- 돌고 있는 테스트를 프로세스 명령(`jps`·`jcmd`·`Get-Process`·`Stop-Process`)으로 들여다보지 않는다. 샌드박스는 다른 계정으로 돌아서 안에서는 그 프로세스가 보이지 않는다. 명령이 끝날 때까지 기다린 뒤(위 긴 명령 규칙) 로그와 테스트 결과 파일을 읽는다.
- 샌드박스 밖 명령을 한꺼번에 보내지 않는다(`Promise.allSettled` 등). 하나씩 따로 검토되고, 동시에 검토하면 검토 대화가 갈라져 더 든다.

## Windows에서 읽기 전용 검수 실행

하위 에이전트가 `app runtime provisioning service is unavailable; refusing helper fallback`으로 멈추고 Windows 샌드박스 로그에 `protected Core registration is missing or out of date`가 있으면 `elevated`의 Registered Core 등록을 확인한다. 서비스가 실행 중이어도 등록이 없으면 하위 에이전트가 읽기 명령을 시작하지 못한다.

MXC를 지원하는 PC에서는 검수 대상 프로젝트 루트에서 아래처럼 실행한다. `검수-요청.txt`에는 커스텀 `issue-checker`를 한 번 띄우라는 지시와 검수 입력을 담는다. `-c windows.sandbox=mxc`는 이번 실행에만 적용되고, `--sandbox read-only`는 하위 에이전트에도 적용된다.

```powershell
$OutputEncoding = [Text.UTF8Encoding]::new($false)
Get-Content -Raw -Encoding UTF8 -LiteralPath '검수-요청.txt' | codex -c windows.sandbox=mxc -c 'approval_policy="never"' exec --ephemeral --sandbox read-only -C $PWD.Path -
```
