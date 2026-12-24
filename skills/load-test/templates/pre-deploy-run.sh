#!/usr/bin/env bash
# 배포 전 구조 확인 실행기 템플릿(load-test "먼저 단계를 확인한다"). perf/{도메인}-run.sh로 복사해 TODO만 채운다.
# 새 실행기를 처음부터 짜지 않는다 — 모드·회차 메타·preflight·prep-ratio가 이미 들어 있다.
#
# 모드: smoke(도구 확인, 30초) / target(목표 부하 1번) / compare(구조를 고친 이슈의 기준선·개선본, 라벨 before·after로 1번씩)
# 계단·드라이런·반복 판정 모드를 더하지 않는다. preflight(종료 34)와 lint(pre-deploy-modes)가 막는다.
# 사용(저장소 루트, Git Bash): bash perf/{도메인}-run.sh smoke|target|compare [라벨]
# 회차가 도구 문제로 무효였으면: RERUN_REASON="이유" bash perf/{도메인}-run.sh target
set -euo pipefail
shopt -s inherit_errexit

MODE="${1:?smoke|target|compare}"
LABEL="${2:-$MODE}"
PROJECT={프로젝트}-perf-TODO       # 측정 compose 프로젝트. 이름은 PREFIX로 시작한다
PREFIX={프로젝트}-perf             # TODO: {프로젝트}를 이 저장소 이름으로
ROOT=perf/issue-TODO               # 결과 폴더(커밋 대상). preflight가 여기 preflight-runs.txt를 쌓아 회차와 실제 시간을 센다
BUDGET_MIN=30                      # 측정 계획 예산(분). 배포 전은 30 이하이고, 첫 회차부터 1.5배가 지나면 preflight가 멈춘다
LOAD_SCRIPT=perf/TODO-load.js      # k6 부하 스크립트. setup에서 로그인하지 않는다(준비는 *prepare.js가 스택당 한 번)
TARGET_SECONDS=180                 # 목표 부하 시간(초)
GUARD="${PERF_GUARD:-C:/tdd-harness/skills/load-test/scripts/perf-guard.mjs}"
OUT="$ROOT/$LABEL"

compose() { docker compose -p "$PROJECT" -f compose.yml -f perf/compose.TODO.yml "$@"; }
now() { date -u +%FT%TZ; }

case "$MODE" in
  smoke) DURATION=30 ;;
  target | compare) DURATION=$TARGET_SECONDS ;;
  *) echo "모드는 smoke|target|compare" >&2; exit 2 ;;
esac

mkdir -p "$OUT"
# preflight는 --out 파일이 있는 폴더에 회차를 센다. 라벨별 폴더($OUT)를 주면 회차·시간 제한이 갈라진다
node "$GUARD" preflight --stage pre-deploy --mode "$MODE" --budget-min "$BUDGET_MIN" \
  --project "$PROJECT" --prefix "$PREFIX" --out "$ROOT/host-before-$LABEL.txt"

{
  echo "mode $MODE"
  echo "label $LABEL"
  echo "commit $(git rev-parse HEAD)"
  echo "dirty_files $(git status --porcelain -- backend perf | wc -l)"
  echo "script_sha256 $(sha256sum "$LOAD_SCRIPT" | cut -d' ' -f1)"
  echo "started $(now)"
} > "$OUT/meta.txt"

# TODO 회차 앞 초기화: 측정이 바꾸는 데이터만 지우고, DB 작업은 접속 하나로 묶는다

# TODO 구조 지표 표본: 부하 동안 락 대기·커넥션 풀 대기·요청당 DB 왕복을 "$OUT"에 남긴다(백그라운드로 띄우고 아래 load_end 뒤에 거둔다)

echo "load_start $(now)" >> "$OUT/meta.txt"
set +e
# TODO k6 컨테이너의 스크립트·결과 마운트 경로를 compose에 맞춘다
MSYS_NO_PATHCONV=1 compose run --rm -T k6 run --duration "${DURATION}s" \
  --summary-export "/out/$LABEL/summary.json" "/scripts/$(basename "$LOAD_SCRIPT")" > "$OUT/k6.log" 2>&1
K6_RC=$?
set -e
echo "load_end $(now)" >> "$OUT/meta.txt"
echo "k6_exit $K6_RC" >> "$OUT/meta.txt"

# TODO 회차 뒤: 누적 지표·정합성 대조를 DB 접속 하나로 묶는다

echo "ended $(now)" >> "$OUT/meta.txt"

# 스모크의 준비 시간(부하 앞뒤)이 목표 부하 시간의 20%를 넘으면 목표 부하로 가지 않는다
if [ "$MODE" = smoke ]; then
  node "$GUARD" prep-ratio --load-seconds "$TARGET_SECONDS" "$OUT/meta.txt"
fi
exit "$K6_RC"
