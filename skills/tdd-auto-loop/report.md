# 자율 루프 — 반환 JSON·사유 코드·리포트

`SKILL.md`에서 뺀 절이다. 판정표는 `scripts/auto-loop.mjs`의 `judgeRows`에 있다. 그 스크립트가 이 파일의 사유 표와 반환 JSON을 읽어 쓴다 — 사유 코드를 더하거나 바꾸면 이 표가 기준이다.

## 반환 JSON

이슈 검수 agent의 반환 형식은 `agents/issue-checker.md`의 `## 출력`에 있다. 아래는 만드는 agent의 반환 형식이다.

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
  "gap_filled": [],
  "review_defects": 0,
  "review_fixed": [],
  "refactor": "done",
  "tests_added": 25,
  "tests_total": 94,
  "tests_failed": 0,
  "red_tests_passed": 0,
  "red_existing_passed": 0,
  "red_fixed": [],
  "coverage_pct": 75.4,
  "security_scan": "done",
  "typecheck_errors": 0,
  "blocking": [],
  "recommended": [],
  "needs_decision": null,
  "e2e": "skipped_not_configured"
}
```

`status`는 `OK` 또는 `SKIP`. SKIP이면 `stopped_at`에 어느 단계였는지, `reason`에 사유 코드를 넣는다.

만드는 agent는 `pr_url`·`e2e`를 `null`로 낸다. 메인이 PR agent의 JSON으로 채운다(`commit`도 PR agent 값으로 덮는다).

1~3단계 agent가 Green 커밋 뒤에 내는 `OK` JSON은 판정하지 않는다. `judge`는 브랜치의 `feat:` 커밋만 확인하고 4~6단계 agent를 띄우게 한다. 아래 집계 규칙은 4~6단계 agent의 JSON에 적용한다. 1~3단계 agent의 `SKIP`은 그대로 판정한다.

`ac_passed`는 **✅만 셌을 때 전부인지**다. `ac_partial`은 **⚠️ 부분 충족의 개수**다. 둘을 나눠 두는 이유가 있다. 실제로 AC 하나가 ⚠️인 채로 `ac_passed: true`가 나와 그대로 머지된 적이 있다. 판정에 ⚠️를 담을 칸이 없으면 agent는 그걸 ✅ 쪽으로 반올림한다.

`ac_*`는 첫 검증의 전체 판정으로 집계한다. 4-1에서 재검증했다면 해당 AC의 판정만 새 결과로 바꾼 뒤 집계한다. 첫 검증의 ✅는 그대로 반영하며, `ac_total`은 전체 AC 수다.

`gap_filled`는 4-1에서 붙인 시나리오 줄(글자 그대로)의 목록이고, 메우지 않았으면 빈 배열이다. 메운 시나리오도 `scenario_count`·`tests_added`에 들어간다. `red_tests_passed`는 2단계 Red만 센다 — 4-1에서 바로 통과한 테스트는 구현이 이미 있어서이므로 세지 않는다. 기존 구현 선언에 있는 테스트도 세지 않고 `red_existing_passed`에 센다. 1회 수정으로 좋은 실패가 된 테스트도 세지 않고 이름을 `red_fixed`에 담는다. 즉 `red_tests_passed`는 **선언 밖에서 수정 뒤에도 통과한 테스트 수**다.

`review_defects`는 4-2 뒤에 **고치지 못하고 남은** 리뷰 🔴 수다(제안 줄이 없던 것과 재현 못함으로 남은 것). `review_fixed`는 4-2에서 붙인 시나리오 줄의 목록이다. 이 시나리오도 `scenario_count`·`tests_added`에 들어가고, 바로 통과한 것은 `red_tests_passed`에 세지 않는다.

`refactor`는 5단계를 수행했으면 `done`, 코드 리뷰의 🟡가 0개여서 생략했으면 `skipped_no_yellow`다.

`tests_total`은 **저장소 전체 스위트**, `tests_added`는 **이번 이슈가 더한 개수**다. `tests_total`·`tests_failed`는 security-review 8단계에서 마지막으로 돌린 전체 검증의 출력에서 센다. `scenario_count`와 대조하는 건 `tests_added`다. 둘을 구분하지 않으면 멀쩡한 결과를 `collect_mismatch`로 잘못 SKIP한다.

`security_scan`은 스캔을 수행했으면 `done`, `security-scope`가 `scan: false`를 반환해 생략했으면 `skipped_out_of_scope`다. 전체 검증 결과와 코드 지문은 security-review 8단계에 따라 기록한다.

`needs_decision`은 문서에 답이 없어 막혔을 때만 채운다. 루프 끝에 모아서 사용자에게 가져간다.

```json
"needs_decision": {
  "id": "ADR-AUTH-2",
  "question": "카카오 주소 응답을 분해해 저장할지 통으로 둘지",
  "why": "관리자 화면이 시/도 → 시/군/구 필터를 요구한다"
}
```

---

## SKIP 사유 목록

| 사유                    | 뜻                                         |
| ----------------------- | ------------------------------------------ |
| `no_ac`                 | 이슈에 AC가 없다                           |
| `issue_gap`             | 개발 전 이슈 검수에서 구현을 막는 빈칸이 나왔다. 질문과 근거 위치를 `needs_decision`에 남긴다 |
| `no_prereq_field`       | 이슈 본문에 `**선행**` 줄이 없다 (선행이 없으면 `없음`이라도 적는다) |
| `dirty_worktree`        | 커밋되지 않은 변경이 있다                  |
| `blocked_by_open_issue` | 선행 이슈가 열려 있고, 이번 루프의 OK 위에 쌓을 수도 없다 |
| `blocked_by_skipped`    | 선행 이슈가 이번 루프에서 SKIP됐다         |
| `manual_loop`           | (사람 차례) `{buildOrder}`의 루프 열이 `승인`이거나 비어 있다(루프 미정) |
| `blocked_by_manual`     | (사람 차례) 선행 이슈가 `manual_loop`다    |
| `branch_exists`         | 재시도가 아닌데 대상 브랜치가 이미 있다    |
| `docker_off`            | 컨테이너 런타임이 꺼져 있다                |
| `gh_unauthenticated`    | `gh` 로그인이 안 되어 있다                 |
| `ac_not_covered`        | 시나리오가 AC를 다 덮지 못한다             |
| `red_has_passing_test`  | 기존 구현 선언 밖의 테스트가 1회 수정 뒤에도 통과한다 (가짜)  |
| `collect_mismatch`      | `check-scenarios.mjs`가 불일치를 냈다      |
| `scenario_check_error`  | `check-scenarios.mjs`가 대조를 못 했다 (문서·설정·git 오류, 종료 코드 2) |
| `green_failed`          | tdd-green의 재시도 한도까지 갔는데 통과하지 못했다 |
| `handoff_without_green` | 1~3단계 agent가 `OK`로 끝났는데 이슈 브랜치에 `feat:` 커밋이 없다 |
| `ac_gap`                | AC 충족이 확인되지 않았다 (❌ 또는 ⚠️ 부분 충족) |
| `review_defect`         | 코드 리뷰 🔴 중 제안 시나리오가 없거나 재현하지 못한 것이 남았다 |
| `refactor_broke_tests`  | 롤백 후에도 테스트가 깨져 있다             |
| `security_blocking`     | 즉시 수정이 필요한 항목이 있다             |
| `security_scan_missing` | 이슈 브랜치의 diff가 스캔 대상인데 보안 스캔을 생략했다 |
| `commitlint_failed`     | 커밋 메시지가 규칙을 어긴다                |
| `e2e_failed`            | E2E가 실패했다                             |
| `push_failed`           | push가 거부됐다                            |
| `adr_todo`              | 구조 결정이 필요한데 문서에 답이 없다      |
| `env_fact_unknown`      | 실제 환경에서만 확인되는 사실(프록시 뒤 IP 등)이 문서에 없고, 사용자 개발 환경을 건드리지 않고는 확인할 수 없다 |
| `db_drift`              | 개발 DB가 브랜치와 어긋난다 (리셋 금지)    |
| `tests_failing`         | 실패 중인 테스트가 남아 있다               |
| `schema_violation`      | agent가 스키마를 어겼다 (만드는 agent는 복구 요청 후에도, 이슈 검수 agent는 첫 결과가 없거나 형식이 어긋났을 때) |
| `agent_died_2x`         | agent가 두 번 죽었다. 재시도 금지, 사람에게 |
| `over_time_budget`      | 이슈 하나에 90분을 넘겼다                   |
| `measure_over_budget`   | 측정 실제 소요가 시나리오 문서에 적은 예산의 1.5배를 넘었다 (남은 회차는 돌지 않는다) |
| `outside_touch_list`    | 이슈의 ## 건드리는 것에 없는 저장 구조·API·기존 파일이 필요해졌거나 바뀌었다. 사람이 triage로 다시 분류한다 |
| `hot_path_touched`      | 이슈의 ## 자율 루프를 멈추는 조건(없으면 {conventions}의 트래픽 경로·장치)에 걸리는 곳을 고쳐야 했거나 고쳤다. 사람이 다시 분류한다 |
| `test_expectation_changed` | 기존 테스트의 기대값을 바꿨다(이슈가 적은 예외 제외). 사람이 다시 분류한다 |
| `scope_check_missing`   | 코드 리뷰에 범위 대조 절이 없다            |
| `yellow_undecided`      | 코드 리뷰·보안 점검 🟡의 결정이 빠졌거나 결정 형식·장부가 시나리오 문서와 어긋난다 |

---

## 스키마 위반 처리

만드는 agent에 **작업을 다시 시키지 않는다.** 코드와 커밋은 이미 나와 있고 없는 것은 보고서뿐이다. `SendMessage`로 같은 agent에게 JSON만 다시 요청한다. 1회 후에도 어긋나면 `schema_violation`으로 SKIP.

---

## 루프 리포트

{buildOrder}를 다 돌면 한 번 출력한다.

```
이슈 21개 — 완료 16 · SKIP 3 · 사람 차례 2

  ✅ #3 #4 #5 #6 #7 #8 #27 #9 #10 #39 #28 #29 #30 #11 #12 #13
  ⏭️  #14 ac_gap · #15 adr_todo · #16 blocked_by_skipped
  🙋 사람 차례 — /harness:tdd-loop 17 (승인) · #18은 #17 다음

  ⚠️ 사람이 봐야 할 결정 2건
     ADR-JOB-2  공고 version 이력을 스냅샷으로 둘지 diff로 둘지
     ADR-AGR-1  서명 캔버스 좌표를 어디서 정규화할지

  ⚠️ 갭 자동 메우기 2건 — #7(+2), #12(+1). PR 본문의 "자동으로 메운 갭"을 머지 전에 본다
  ⚠️ 리뷰 결함 수정 1건 — #9(+1). PR 본문의 "리뷰 결함 처리"를 머지 전에 본다
  ⚠️ 범위 대조 없음(이슈에 ## 건드리는 것이 없음) #N …

  ⚠️ security recommended 5건 · E2E 전부 미실행
  🟡 장부 4줄 · 가장 오래된 줄 2026-12-01
```

**`⚠️`를 반드시 낸다.** 자율 실행은 "문제 없었다"가 아니라 "SKIP 조건에 안 걸렸다"는 뜻이다.

`{yellowLedger}` 파일이 있으면 장부 데이터 행 수와 가장 이른 날짜를 표시한다. 빈 장부는 `🟡 장부 0줄`로 표시한다.

"범위 대조 없음"은 스크립트가 각 이슈 리뷰 절의 `목록 대조 안 함` 줄로 모은다. SKIP은 아니다.

agent가 보고한 `scenario_count`·`tests_added`가 `check-scenarios.mjs`의 숫자와 다르면 판정에는 쓰지 않고 `⚠️ agent 보고 숫자가 대조와 다름 — #N(…)` 줄로 남긴다.
