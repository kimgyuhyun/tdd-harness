// perf-guard.mjs 검사 규칙 확인. 실행: node --test C:/tdd-harness/skills/load-test/scripts/
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { lint, parseAllow, setupBody, otherRunningStacks, busyProcesses, freshStackWithoutReason, prepSeconds, stageProblems, parseRuns, firstRunAt, issueProblems, planViolations, parseIssueCommand, domainMeasureProblems } from './perf-guard.mjs'

const ids = (files, allow) => lint(files, allow).failing.map((v) => v.rule)

test('setup-login: 부하 스크립트 setup의 로그인을 잡고, 준비 스크립트는 두고, setup 밖의 로그인은 둔다', () => {
  const load = 'export function setup() {\n  http.post(`${NGINX}/api/auth/login`, body)\n  console.log(`setup done ${x}`)\n}\n'
  assert.deepEqual(ids([{ path: 'perf/a-load.js', text: load }]), ['setup-login'])
  assert.deepEqual(ids([{ path: 'perf/a-prepare.js', text: load }]), [])
  assert.deepEqual(ids([{ path: 'perf/a-load.js', text: 'export default function () { http.post("/api/auth/login") }' }]), [])
})

test('setup-marker: 일을 하는 setup에 끝 시각이 없으면 잡고, 시각만 돌려주는 setup은 둔다', () => {
  assert.deepEqual(ids([{ path: 'perf/a.js', text: 'export function setup() {\n  charge(c, 1)\n  return {}\n}' }]), ['setup-marker'])
  assert.deepEqual(ids([{ path: 'perf/a.js', text: 'export function setup() {\n  return { start: Date.now() + 3000 }\n}' }]), [])
  assert.deepEqual(ids([{ path: 'perf/a.js', text: 'export function setup() {\n  charge(c, 1)\n  console.log(`setup done ${t}`)\n}' }]), [])
  assert.deepEqual(ids([{ path: 'perf/a-prepare.js', text: 'export function setup() {\n  charge(c, 1)\n  return {}\n}' }]), [], '준비 스크립트는 회차 밖')
})

test('setupBody: 중괄호가 중첩돼도 setup 끝에서 자른다', () => {
  const s = setupBody('x\nexport function setup() {\n  if (a) { b() }\n  return { c: 1 }\n}\nfunction other() { login() }')
  assert.equal(s.line, 2)
  assert.ok(!s.body.includes('other'))
})

test('long-wait: 30초 이상 sleep과 Date.now 대기를 잡고, 짧은 대기는 둔다', () => {
  assert.deepEqual(ids([{ path: 'perf/a.js', text: 'sleep(61)' }]), ['long-wait'])
  assert.deepEqual(ids([{ path: 'perf/a.js', text: 'while (Date.now() - charged < 65_000) sleep(1)' }]), ['long-wait'])
  assert.deepEqual(ids([{ path: 'perf/a.js', text: 'sleep(1)\nsleep(29)' }]), [])
})

test('long-wait-sh: 셸의 30초 이상 sleep(단위 포함)을 잡고, 짧은 sleep과 주석은 둔다', () => {
  assert.deepEqual(ids([{ path: 'perf/a.sh', text: 'sleep 65' }]), ['long-wait-sh'])
  assert.deepEqual(ids([{ path: 'perf/a.sh', text: 'reset; sleep 1m' }]), ['long-wait-sh'])
  assert.deepEqual(ids([{ path: 'perf/a.sh', text: '  sleep 1\nsleep 29s\n# sleep 120 주석' }]), [])
})

test('runner-guards: k6를 띄우는 셸 스크립트가 preflight·prep-ratio를 부르지 않으면 잡는다', () => {
  const launch = '$P --profile perf run --rm k6 run -q /perf/a.js\n'
  assert.deepEqual(ids([{ path: 'perf/run.sh', text: launch }]), ['runner-guards'])
  assert.deepEqual(ids([{ path: 'perf/run.sh', text: 'G=x/perf-guard.mjs\nnode "$G" preflight --project p\n' + launch }]), ['runner-guards'], 'prep-ratio가 빠짐')
  assert.deepEqual(ids([{ path: 'perf/run.sh', text: 'G=x/perf-guard.mjs\nnode "$G" preflight --project p\n' + launch + 'node "$G" prep-ratio --load-seconds 230 m\n' }]), [])
  assert.deepEqual(ids([{ path: 'perf/run.sh', text: '# perf-guard preflight prep-ratio 주석만으로는 통과하지 않는다\n' + launch }]), ['runner-guards'])
  assert.deepEqual(ids([{ path: 'perf/stats.sh', text: 'docker stats --no-stream\n' }]), [], 'k6를 띄우지 않는 스크립트는 대상이 아니다')
})

test('zero-fill: 실패를 0으로 채우는 줄을 잡는다', () => {
  assert.deepEqual(ids([{ path: 'perf/a.sh', text: 'X=$(q | grep x || echo "0,0")' }]), ['zero-fill'])
  assert.deepEqual(ids([{ path: 'perf/a.sh', text: 'q | grep x || echo "실패" >&2' }]), [])
})

test('budget-reset: 예산 시작을 date로 새로 잡는 줄을 잡고, 파일에서 읽는 줄은 둔다', () => {
  assert.deepEqual(ids([{ path: 'perf/a.sh', text: 'BUDGET_START=$(date +%s)' }]), ['budget-reset'])
  assert.deepEqual(ids([{ path: 'perf/a.sh', text: 'PLAN_START=$(cat "$BASE/plan-start")' }]), [])
})

test('db-exec-per-run: DB 클라이언트 호출이 세 군데면 잡고 두 군데는 둔다', () => {
  const two = 'perf/x-sql.sh app < a.sql\nperf/x-sql.sh app < b.sql\n'
  assert.deepEqual(ids([{ path: 'perf/run.sh', text: two }]), [])
  assert.deepEqual(ids([{ path: 'perf/run.sh', text: two + 'perf/x-sql.sh app < c.sql\n' }]), ['db-exec-per-run'])
  assert.deepEqual(ids([{ path: 'perf/run.sh', text: two + '# perf/x-sql.sh 주석은 세지 않는다\n' }]), [])
})

test('errexit-subshell: set -e와 $( )가 있는데 inherit_errexit가 없으면 잡는다', () => {
  assert.deepEqual(ids([{ path: 'perf/a.sh', text: 'set -euo pipefail\nX=$(f)' }]), ['errexit-subshell'])
  assert.deepEqual(ids([{ path: 'perf/a.sh', text: 'set -euo pipefail\nX=$(( 1 + 2 ))' }]), [], '산술은 명령 치환이 아니다')
  assert.deepEqual(ids([{ path: 'perf/a.sh', text: 'set -euo pipefail\nshopt -s inherit_errexit\nX=$(f)' }]), [])
})

test('global-msys-noconv: 전역 export를 잡고 docker 호출 앞 붙임은 둔다', () => {
  assert.deepEqual(ids([{ path: 'perf/a.sh', text: 'export MSYS_NO_PATHCONV=1' }]), ['global-msys-noconv'])
  assert.deepEqual(ids([{ path: 'perf/a.sh', text: 'MSYS_NO_PATHCONV=1 docker compose run k6' }]), [])
})

test('fixed-image-name: 고정 로컬 이미지 이름을 잡고, 공개 이미지와 변수 이름은 둔다', () => {
  assert.deepEqual(ids([{ path: 'perf/c.yml', text: '  nginx:\n    image: live-streaming-perf-nginx:local' }]), ['fixed-image-name'])
  assert.deepEqual(ids([{ path: 'perf/c.yml', text: '    image: grafana/k6:2.1.0\n    image: ${PERF_PROJECT}-nginx:local' }]), [])
})

test('허용 목록: 규칙·경로가 맞으면 통과, 고쳐진 줄은 stale로 남는다', () => {
  const files = [{ path: 'perf/a.sh', text: 'export MSYS_NO_PATHCONV=1' }]
  const allow = parseAllow('# 머리\nglobal-msys-noconv perf/a.sh  # #97이 고치는 중\nzero-fill perf/b.sh  # 이미 고침\n')
  const r = lint(files, allow)
  assert.equal(r.failing.length, 0)
  assert.equal(r.allowed.length, 1)
  assert.deepEqual(r.stale.map((a) => a.path), ['perf/b.sh'])
})

test('허용 목록: 이유가 없는 줄은 입력 오류다', () => {
  assert.throws(() => parseAllow('zero-fill perf/a.sh\n'), /형식이 아니다/)
})

test('otherRunningStacks: 내 프로젝트가 아닌 떠 있는 측정 스택만', () => {
  const stacks = [
    { Name: 'app-perf', Status: 'running(8)' },
    { Name: 'app-perf97', Status: 'running(8)' },
    { Name: 'app-perf2', Status: 'exited(3)' },
    { Name: 'app', Status: 'running(7)' },
  ]
  assert.deepEqual(otherRunningStacks(stacks, 'app-perf', 'app-perf').map((s) => s.Name), ['app-perf97'])
})

test('busyProcesses: 일하는 빌드·테스트·부하만 잡고 노는 Gradle 데몬은 둔다', () => {
  const hits = busyProcesses([
    'java -cp gradle-daemon.jar org.gradle.launcher.daemon.bootstrap.GradleDaemon 8.14',
    'java ... worker.org.gradle.process.internal.worker.GradleWorkerMain \'Gradle Test Executor 3\'',
    'node node_modules/vitest/vitest.mjs run',
    '"C:\\Program Files\\Docker\\docker.exe" compose -p x up -d --build api-1',
    'docker compose -p y -f compose.yml run --rm k6 run /perf/a.js',
    'docker compose ps',
  ])
  assert.equal(hits.length, 4)
})

test('freshStackWithoutReason: 오래된 측정 볼륨을 두고 방금 새로 만든 스택이면 그 볼륨들을 돌려준다', () => {
  const h = 3600_000
  const now = 100 * h
  const vols = [{ name: 'p_oracle-data', created: 10 * h }, { name: 'p97_oracle-data', created: now - h }]
  assert.deepEqual(freshStackWithoutReason(vols, 'p97', 'p', 'oracle-data', 6, now, ''), ['p_oracle-data'])
  assert.equal(freshStackWithoutReason(vols, 'p97', 'p', 'oracle-data', 6, now, '기준선은 빈 DB가 필요'), null)
  assert.equal(freshStackWithoutReason(vols, 'p', 'p', 'oracle-data', 6, now, ''), null, '오래된 쪽을 다시 쓰면 통과')
  assert.equal(freshStackWithoutReason(vols, 'p97', 'p', 'oracle-data', 6, now + 10 * h, ''), null, '만든 지 오래면 이미 판단이 끝난 스택')
})

test('prepSeconds: 부하 앞뒤 준비 시간을 더하고, 시각이 없으면 입력 오류다', () => {
  const meta = 'started 2026-12-02T00:00:00Z\nload_start 2026-12-02T00:02:00Z\nload_end 2026-12-02T00:05:30Z\nended 2026-12-02T00:06:00Z\n'
  assert.equal(prepSeconds(meta), 150)
  assert.throws(() => prepSeconds('started 2026-12-02T00:00:00Z\nended 2026-12-02T00:06:00Z\n'), /load_start/)
})

test('stageProblems: 단계를 밝히지 않으면 멈춘다', () => {
  assert.match(stageProblems({ mode: 'target', budget: 20 }).join('\n'), /--stage/)
  assert.match(stageProblems({ stage: 'later', mode: 'target', budget: 20 }).join('\n'), /--stage/)
})

test('stageProblems: 배포 전 구조 확인은 스모크·목표 부하·전후 비교 모드만 통과한다', () => {
  for (const mode of ['smoke', 'target', 'compare']) assert.deepEqual(stageProblems({ stage: 'pre-deploy', mode, budget: 30 }), [], mode)
  for (const mode of ['steps', 'dryrun', 'main', undefined]) assert.equal(stageProblems({ stage: 'pre-deploy', mode, budget: 30 }).length, 1, String(mode))
})

test('stageProblems: 배포 전 예산은 30분까지, 없으면 멈춘다', () => {
  assert.deepEqual(stageProblems({ stage: 'pre-deploy', mode: 'smoke', budget: 30 }), [])
  assert.match(stageProblems({ stage: 'pre-deploy', mode: 'smoke', budget: 31 }).join('\n'), /30분/)
  assert.match(stageProblems({ stage: 'pre-deploy', mode: 'smoke' }).join('\n'), /--budget-min/)
})

test('stageProblems: 배포 전 목표 부하는 한 번, 전후 비교는 두 번까지이고 이유가 있으면 다시 돈다', () => {
  assert.equal(stageProblems({ stage: 'pre-deploy', mode: 'target', budget: 20, priorModes: ['smoke', 'smoke'] }).length, 0, '스모크는 여러 번')
  assert.equal(stageProblems({ stage: 'pre-deploy', mode: 'target', budget: 20, priorModes: ['smoke', 'target'] }).length, 1)
  assert.equal(stageProblems({ stage: 'pre-deploy', mode: 'target', budget: 20, priorModes: ['target'], rerunReason: '생성기 오류로 회차 무효' }).length, 0)
  assert.equal(stageProblems({ stage: 'pre-deploy', mode: 'compare', budget: 20, priorModes: ['compare'] }).length, 0, '기준선·개선본 한 번씩')
  assert.equal(stageProblems({ stage: 'pre-deploy', mode: 'compare', budget: 20, priorModes: ['compare', 'compare'] }).length, 1)
})

test('stageProblems: 배포 후 측정은 모드를 막지 않지만, 대상이 이 PC의 주소면 멈춘다', () => {
  assert.deepEqual(stageProblems({ stage: 'post-deploy', mode: 'steps', target: 'https://api.example.com' }), [])
  assert.deepEqual(stageProblems({ stage: 'post-deploy', mode: 'target', target: 'http://10.0.1.5:8080' }), [], '같은 망의 서버 사설 주소는 통과')
  for (const target of ['http://localhost:8000', 'http://127.0.0.1', 'http://[::1]:8000', 'http://nginx:80', 'http://host.docker.internal:8000', 'http://app.localhost', undefined, 'not a url']) {
    assert.equal(stageProblems({ stage: 'post-deploy', mode: 'target', target }).length, 1, String(target))
  }
})

test('parseRuns: preflight 기록에서 지난 모드를 읽는다', () => {
  assert.deepEqual(parseRuns('smoke 2026-12-03T00:00:00Z\ntarget 2026-12-03T00:10:00Z\n'), ['smoke', 'target'])
  assert.deepEqual(parseRuns(''), [])
})

test('stageProblems: 배포 전에는 첫 회차부터 실제로 흐른 시간이 예산의 1.5배(최대 45분)를 넘으면 이유가 있어도 멈춘다', () => {
  const min = 60_000
  const base = { stage: 'pre-deploy', mode: 'compare', budget: 30, priorModes: ['smoke'], startedAt: 0 }
  assert.deepEqual(stageProblems({ ...base, now: 45 * min }), [])
  assert.match(stageProblems({ ...base, now: 45 * min + 1 }).join('\n'), /45분/)
  assert.match(stageProblems({ ...base, now: 46 * min, rerunReason: '도구 오류' }).join('\n'), /45분/, 'RERUN_REASON으로 넘지 못한다')
  assert.match(stageProblems({ ...base, budget: 20, now: 31 * min }).join('\n'), /30분/, '적은 예산이면 그 1.5배')
  assert.deepEqual(stageProblems({ ...base, budget: 999, now: 40 * min }).filter((p) => /흘렀/.test(p)), [], '부풀린 예산도 30분으로 자른다')
  assert.match(stageProblems({ ...base, budget: 999, now: 46 * min }).join('\n'), /흘렀/)
})

test('stageProblems: 배포 전 회차는 스모크 2번, 합계 5번까지이고 이유가 있으면 넘긴다', () => {
  const base = { stage: 'pre-deploy', budget: 20 }
  assert.equal(stageProblems({ ...base, mode: 'smoke', priorModes: ['smoke'] }).length, 0)
  assert.equal(stageProblems({ ...base, mode: 'smoke', priorModes: ['smoke', 'smoke'] }).length, 1, '계단을 smoke로 불러도 세 번째에서 멈춘다')
  const five = ['smoke', 'smoke', 'target', 'compare', 'compare']
  assert.match(stageProblems({ ...base, mode: 'target', priorModes: five, rerunReason: '' }).join('\n'), /합계/)
  assert.equal(stageProblems({ ...base, mode: 'smoke', priorModes: five, rerunReason: '스택이 죽어 무효' }).length, 0)
})

test('firstRunAt: preflight 기록의 첫 시각, 기록이 없으면 null', () => {
  assert.equal(firstRunAt('smoke 2026-12-03T00:00:00Z\ntarget 2026-12-03T00:10:00Z\n'), Date.parse('2026-12-03T00:00:00Z'))
  assert.equal(firstRunAt(''), null)
})

test('pre-deploy-modes: 배포 전 실행기에 계단·드라이런·반복 판정 모드 분기가 있으면 잡는다', () => {
  const head = 'node "$GUARD" preflight --stage pre-deploy --mode "$MODE"\ncase "$MODE" in\n'
  assert.deepEqual(ids([{ path: 'perf/a-run.sh', text: head + '  smoke) run ;;\n  target) run ;;\n  compare) run ;;\n  selftest) t ;;\n  *) usage ;;\nesac' }]), [])
  for (const m of ['steps', 'dryrun', 'main', 'ramp', 'smoke|steps']) {
    assert.deepEqual(ids([{ path: 'perf/a-run.sh', text: head + `  ${m}) run ;;\nesac` }]), ['pre-deploy-modes'], m)
  }
  assert.deepEqual(ids([{ path: 'perf/a-run.sh', text: 'node g preflight --stage post-deploy\ncase "$M" in\n  steps) run ;;\nesac' }]), [], '배포 후 실행기는 둔다')
})

test('issueProblems: 측정과 관계없는 이슈는 둔다', () => {
  assert.deepEqual(issueProblems({ title: '채팅을 쓴다', body: '본문', labels: [], where: 'create' }), [])
})

test('issueProblems: 측정 이슈는 측정 설계 칸이 다 있어야 하고, 배포 전이면 시간 상한 30분 이하', () => {
  const design = (stage, cap) => `설명\n\n## 측정 설계\n- 단계: ${stage}\n- 검증할 결정: V1 집계\n- 결과별 행동: 통과 → 닫음 / 미달 → 기록 후 닫음 / 판정 불가 → 원인 기록\n- 시간 상한: ${cap}분\n`
  const t = '시청자 수 집계를 잰다'
  assert.deepEqual(issueProblems({ title: t, body: design('배포 전 구조 확인', 30), labels: [], where: 'create' }), [])
  assert.deepEqual(issueProblems({ title: t, body: design('배포 후 측정', 90), labels: [], where: 'create' }), [])
  assert.match(issueProblems({ title: t, body: design('배포 전 구조 확인', 60), labels: [], where: 'create' }).join('\n'), /30분/)
  assert.match(issueProblems({ title: t, body: design('나중에', 20), labels: [], where: 'create' }).join('\n'), /단계/)
  assert.match(issueProblems({ title: t, body: '## 측정 설계\n- 단계: 배포 후 측정\n- 시간 상한: 20분\n', labels: [], where: 'create' }).join('\n'), /검증할 결정.*결과별 행동|결과별 행동.*검증할 결정/s)
  assert.match(issueProblems({ title: t, body: '그냥 잰다', labels: [], where: 'create' }).join('\n'), /측정 설계/)
})

test('issueProblems: 측정 후속 이슈는 본문 첫 줄 ADR 변경이 있어야 하고, 없음이면 backlog로만', () => {
  const t = '채팅 전달 지연 튜닝'
  assert.deepEqual(issueProblems({ title: t, body: 'ADR 변경: ADR-D4 → 대안 B(슬롯 분할)\n설명', labels: [], where: 'build-order' }), [])
  assert.deepEqual(issueProblems({ title: t, body: '\nADR 변경: 없음\n설명', labels: ['donation', 'backlog'], where: 'create' }), [])
  assert.match(issueProblems({ title: t, body: 'ADR 변경: 없음\n설명', labels: ['donation'], where: 'create' }).join('\n'), /backlog/)
  assert.match(issueProblems({ title: t, body: 'ADR 변경: 없음\n설명', labels: ['backlog'], where: 'build-order' }).join('\n'), /배포 후 재측정/)
  assert.match(issueProblems({ title: t, body: '설명\nADR 변경: ADR-D4 → B', labels: [], where: 'create' }).join('\n'), /첫 줄/, '첫 줄이 아니면 없는 것')
  assert.match(issueProblems({ title: t, body: 'ADR 변경: ADR-D4\n설명', labels: [], where: 'create' }).join('\n'), /→/, '무엇으로 바꾸는지 없으면 잡는다')
})

test('planViolations: 빌드 순서 주 표의 남은 측정 이슈만 보고, 완료·배포 후 재측정 목록은 둔다', () => {
  const order = [
    '## 시청자', '| 순서 | 이슈 | 선행 | 도메인 | 루프 |', '| --- | --- | --- | --- | --- |',
    '| 1 | #1 가입한다 | 없음 | member | 완료 |',
    '| 2 | #42 시청자 수를 잰다 | #41 | viewer | 승인 |',
    '| 3 | #81 후원을 잰다 | #80 | donation | 완료 |',
    '| 4 | #104 커밋 대기 튜닝 | #97 | donation | 승인 |',
    '| 5 | #50 채팅을 쓴다 | #12 | chat | 자율 |',
    '## 배포 후 재측정', '| 순서 | 이슈 | 선행 | 도메인 | 루프 |', '| 9 | #100 연결 2,000 튜닝 | #70 | chat | 승인 |',
  ].join('\n')
  const issues = [
    '## #42 시청자 수를 잰다', '그냥 잰다', '',
    '## #104 커밋 대기 튜닝', 'ADR 변경: 없음', '',
    '## #50 채팅을 쓴다', 'p95를 말하는 기능 이슈도 측정 관련으로 본다', '',
    '# 다른 도메인', '## #100 연결 2,000 튜닝', '설명',
  ].join('\n')
  const v = planViolations(order, issues, 'docs/issues.md')
  assert.deepEqual(v.map((x) => x.path), ['docs/issues.md#42', 'docs/issues.md#104', 'docs/issues.md#50'])
  assert.ok(v.every((x) => x.rule === 'plan-measurement'))
})

test('planViolations: 측정 제목인데 issues.md에 절이 없으면 잡는다', () => {
  const order = '| 1 | #7 부하 측정 | 없음 | x | 승인 |'
  assert.deepEqual(planViolations(order, '', 'i.md').map((x) => x.path), ['i.md#7'])
})

test('domainMeasureProblems: 같은 도메인에 측정 이슈가 있으면 기능 이슈 안의 측정 설계를 막고, 다른 도메인·첫 측정·ADR 변경 후속은 둔다', () => {
  const order = [
    '| 순서 | 이슈 | 선행 | 도메인 | 루프 |', '| --- | --- | --- | --- | --- |',
    '| 1 | #29 채널 조회를 nginx에서 캐시한다 | #12 | channel | 완료 |',
    '| 2 | #31 공개 API는 요청 수를 제한한다 | #29 | channel | 완료 |',
    '| 3 | #42 시청자 수를 잰다 | #41 | viewer | 완료 |',
    '| 4 | #63 채팅을 보낸다 | #12 | chat | 완료 |',
    '| 5 | #116 방송 썸네일을 만든다 | #11 | channel | 승인 |',
  ].join('\n')
  const issues = [
    '## #29 채널 조회를 nginx에서 캐시한다', 'k6로 캐시 전 기준선을 잰다', '',
    '## #31 공개 API는 요청 수를 제한한다', '설명', '',
    '## #42 시청자 수를 잰다', '### 측정 설계', '- 단계: 배포 전 구조 확인', '',
    '## #63 채팅을 보낸다', '설명', '',
    '## #116 방송 썸네일을 만든다', '### 측정 설계', '- 단계: 배포 전 구조 확인', '',
  ].join('\n')
  const design = '설명\n\n## 측정 설계\n- 단계: 배포 전 구조 확인\n'
  const check = (title, body, labels) => domainMeasureProblems({ title, body, labels }, order, issues).join('\n')
  assert.match(check('방송 미리보기를 만든다', design, ['channel']), /#29/, '본문에 k6가 있는 옛 측정 이슈를 찾는다')
  assert.match(check('방송 미리보기를 만든다', design, ['channel']), /#116/, '측정 설계가 있는 기능 이슈도 측정 이슈로 센다')
  assert.doesNotMatch(check('방송 미리보기를 만든다', design, ['channel']), /#31/, '측정이 없는 기능 이슈는 세지 않는다')
  assert.match(check('시청 기록을 남긴다', design, ['viewer']), /#42/)
  assert.equal(check('채팅 전달 지연을 잰다', design, ['chat']), '', '도메인의 첫 측정 이슈는 둔다')
  assert.equal(check('방송 썸네일을 만든다', design, ['channel', '담당:kim']).includes('#116'), false, '만들고 있는 이슈 자신은 세지 않는다')
  assert.equal(check('적립 슬롯을 나눈다', `ADR 변경: ADR-C4 → B\n${design}`, ['channel']), '', 'ADR을 바꾸는 후속 측정은 둔다')
  assert.equal(check('방송 미리보기를 만든다', '설명', ['channel']), '', '측정 설계가 없으면 이 검사는 보지 않는다')
  assert.match(check('방송 미리보기를 만든다', design, []), /도메인 라벨/)
})

test('parseIssueCommand: gh issue create의 제목·본문·라벨을 읽는다', () => {
  const c = parseIssueCommand(`gh issue create --title "후원 튜닝" --label donation,backlog -l "perf" --body "$(cat <<'EOF'\nADR 변경: 없음\n설명\nEOF\n)"`)
  assert.equal(c.title, '후원 튜닝')
  assert.deepEqual(c.labels, ['donation', 'backlog', 'perf'])
  assert.equal(c.body.split('\n')[0], 'ADR 변경: 없음')
  assert.equal(parseIssueCommand('gh issue create -t x --body-file body.md').bodyFile, 'body.md')
  assert.equal(parseIssueCommand("gh issue create -t x -F 'my body.md'").bodyFile, 'my body.md')
})
