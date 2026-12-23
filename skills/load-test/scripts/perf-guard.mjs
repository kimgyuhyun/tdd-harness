#!/usr/bin/env node
// 부하 측정의 재발 방지 검사(load-test 스킬 "재발 방지"). 지난 측정에서 시간을 버리거나 결과를 망친 패턴을
// 글이 아니라 검사로 막는다. 세 시점에 건다:
//   lint       코드를 쓸 때 — perf 폴더에서 알려진 나쁜 패턴을 찾는다(검증 단계·실행기 사전 점검이 부른다)
//   preflight  측정을 시작할 때 — lint + 다른 측정·빌드·테스트와 겹침 + 이유 없는 새 측정 스택
//   prep-ratio 스모크 뒤 — 회차 안의 준비 시간이 본 측정 부하 시간에 비해 긴지(형태와 상관없이 반복 준비를 잡는다)
//
// 사용(저장소 루트에서, node 18+):
//   node perf-guard.mjs lint [--dir perf] [--allow perf/.perf-guard-allow]
//   node perf-guard.mjs preflight --stage pre-deploy --mode smoke|target|compare --budget-min <분>
//        --project <compose 프로젝트> --prefix <측정 프로젝트 접두사> --out <결과 폴더>/host-before-<모드>.txt
//        [--volume oracle-data] [--dir perf] [--allow ...] [--fresh-hours 6]
//   node perf-guard.mjs preflight --stage post-deploy --mode <모드> --target <배포한 서버 주소>
//        [--project ... --prefix ...(부하 생성기를 이 PC의 compose로 띄울 때)] [--out ...]
//        새 측정 스택을 일부러 띄웠으면 NEW_STACK_REASON="이유", 무효 회차를 다시 돌면 RERUN_REASON="이유" 환경변수로 남긴다
//   node perf-guard.mjs prep-ratio --load-seconds <본 측정 1회 부하 초> [--max 0.2] <meta.txt>...
//        meta.txt에 started·load_start·load_end·ended(ISO 시각) 줄이 있어야 한다
//   node perf-guard.mjs issue-check [--cwd <디렉터리>] < gh issue create 명령 전체
//        측정 관련 이슈에 "측정 설계" 칸이나 본문 첫 줄 "ADR 변경:"이 있는지 본다(하네스 금지 명령 훅의 check가 부른다)
//        docs/result/issues.md·build-order.md가 있으면 측정 설계가 있는 이슈의 도메인(라벨)에 측정 이슈가 이미 있는지도 본다
//   lint는 docs/result/issues.md·build-order.md(--issues·--build-order)가 있으면 빌드 순서의 남은 측정 이슈도 본다(plan-measurement)
// 종료 코드: 0 통과 / 1 lint 위반·준비 비율 초과 / 2 사용법·입력 오류(값을 못 읽음)
//            preflight: 30 lint 위반, 31 다른 측정 스택이 떠 있음, 32 빌드·테스트·다른 부하가 돌고 있음, 33 이유 없는 새 스택,
//                       34 측정 단계 위반(배포 전인데 계단·반복·긴 예산, 배포 후인데 대상이 이 PC)
import { appendFileSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

// ---------- lint ----------

// #N은 kimgyuhyun/live-streaming-project의 이슈 번호다
// 각 규칙의 근거 이슈는 live-streaming-project. 규칙을 더할 때도 근거(어느 측정에서 무엇을 잃었나)를 message에 적는다
export const RULES = [
  {
    id: 'setup-login',
    files: /\.js$/,
    message: '부하 스크립트 setup이 로그인한다 — 회차마다 다시 로그인하게 된다. 준비 스크립트(이름에 prepare)가 세션을 gitignore된 파일로 남기고, 부하 스크립트는 읽기만 한다 (#81: 회당 5~6분 중 부하 3.5분)',
    check: (text, file) => {
      if (/prepare/i.test(file)) return []
      const setup = setupBody(text)
      if (!setup) return []
      return /['"`][^'"`]*\/(login|signin|sign-in|auth|token)\b/i.test(setup.body) ? [setup.line] : []
    },
  },
  {
    id: 'setup-marker',
    files: /\.js$/,
    message: 'setup이 일을 하는데 끝 시각을 찍지 않는다 — 준비 시간을 잴 수 없다. setup 끝에 console.log(`setup done ${new Date().toISOString()}`)',
    check: (text, file) => {
      // 준비 스크립트는 스택당 한 번 도는 것이라 회차 시간에 들지 않는다
      if (/prepare/i.test(file)) return []
      const setup = setupBody(text)
      if (!setup) return []
      const work = setup.body.replace(/Date\.now\(\)/g, '').replace(/\breturn\b[^\n]*/g, '')
      if (!/\w\s*\(/.test(work)) return []
      return /setup done/.test(setup.body) ? [] : [setup.line]
    },
  },
  {
    id: 'long-wait',
    files: /\.js$/,
    message: '30초 이상 기다린다 — 횟수 제한 창 같은 상태가 지나가기를 기다리지 말고 그 상태(카운터 키)를 지운다 (#81: 61초 대기가 실제로 59.4초라 재현 3회를 다시 쟀다)',
    check: (text) => lines(text, (l) => {
      const s = l.match(/\bsleep\(\s*(\d+(?:\.\d+)?)\s*\)/)
      if (s && Number(s[1]) >= 30) return true
      const d = l.match(/Date\.now\(\)\s*-\s*\w+\s*<\s*([\d_]+)/)
      return Boolean(d && Number(d[1].replace(/_/g, '')) >= 30_000)
    }),
  },
  {
    id: 'long-wait-sh',
    files: /\.sh$/,
    message: '셸에서 30초 이상 sleep한다 — 상태가 지나가기를 기다리지 말고 그 상태(카운터 키 등)를 지운다. 기다림은 회차마다 붙는 준비 시간이 된다 (#81)',
    check: (text) => lines(text, (l) => {
      const m = l.match(/(?:^|[\s;&|(])sleep\s+(\d+(?:\.\d+)?)([smh]?)(?=$|[\s;&|)])/)
      return Boolean(m && Number(m[1]) * ({ '': 1, s: 1, m: 60, h: 3600 })[m[2]] >= 30)
    }),
  },
  {
    id: 'runner-guards',
    files: /\.sh$/,
    message: 'k6를 띄우는 실행기가 perf-guard preflight·prep-ratio를 부르지 않는다 — 측정 겹침·이유 없는 새 스택·회차 안의 준비 시간을 검사하지 않고 돈다. 측정을 시작할 때 preflight, 스모크 뒤(또는 회차마다) prep-ratio를 부른다 (load-test "재발 방지")',
    check: (text) => {
      const launches = lines(text, (l) => /\bk6\b.*\srun\b/.test(l))
      if (launches.length === 0) return []
      const code = text.split(/\r?\n/).filter((l) => !/^\s*#/.test(l)).join('\n')
      const guarded = /perf-guard/.test(code) && /\bpreflight\b/.test(code) && /\bprep-ratio\b/.test(code)
      return guarded ? [] : [launches[0]]
    },
  },
  {
    id: 'zero-fill',
    files: /\.sh$/,
    message: '실패를 0으로 채운다 — 조회 실패가 "대기 없음"으로 읽힌다. 실패 표시를 남기고 그 회차를 도구 실패로 끝낸다 (#81 lock_event)',
    check: (text) => lines(text, (l) => /\|\|\s*echo\s+["']?0(?:[,\s]+0)*["']?\s*(;|$|\))/.test(l)),
  },
  {
    id: 'budget-reset',
    files: /\.sh$/,
    message: '실행기를 부를 때마다 예산 시작 시각을 새로 잡는다 — 다시 시작·재개한 시간이 예산에서 빠진다. 처음 시작 시각을 파일에 남기고 이어 읽는다 (#70)',
    check: (text) => lines(text, (l) => /^\s*[A-Z_]*(BUDGET|PLAN)[A-Z_]*=\$\(date \+%s\)/.test(l)),
  },
  {
    id: 'db-exec-per-run',
    files: /\.sh$/,
    message: 'DB 클라이언트를 세 군데 넘게 띄운다 — 띄울 때마다 수 초가 든다. 회차 앞(초기화·누적 지표)과 뒤(누적 지표·대조)를 각각 접속 하나로 묶는다 (#81: sqlplus 한 번 약 9초 × 4~5번)',
    check: (text) => {
      const hits = lines(text, (l) => /\b(sqlplus|psql|mysql)\b|-sql\.sh\b/.test(l))
      return hits.length > 2 ? [hits[0]] : []
    },
  },
  {
    id: 'errexit-subshell',
    files: /\.sh$/,
    message: 'set -e를 쓰는데 shopt -s inherit_errexit가 없다 — $( ) 안의 실패가 조용히 넘어가 빈 값으로 분기한다 (#70)',
    check: (text) => {
      // $(( )) 산술은 명령 치환이 아니다
      if (!/^\s*set\s+-[a-z]*e/m.test(text) || !/\$\((?!\()/.test(text)) return []
      return /shopt\s+-s\s+inherit_errexit/.test(text) ? [] : [1]
    },
  },
  {
    id: 'global-msys-noconv',
    files: /\.sh$/,
    message: 'MSYS_NO_PATHCONV=1을 전역으로 export한다 — node 등 윈도 프로그램에 넘긴 경로까지 변환되지 않아 파일을 못 찾는다. docker 호출 앞에만 붙인다 (#70)',
    check: (text) => lines(text, (l) => /^\s*export\s+MSYS_NO_PATHCONV=1/.test(l)),
  },
  {
    id: 'fixed-image-name',
    files: /\.ya?ml$/,
    message: '측정 compose가 고정된 로컬 이미지 이름을 쓴다 — 측정 스택 둘이 서로의 이미지를 덮어쓴다. 이름에 compose 프로젝트 이름을 넣는다: image: ${COMPOSE_PROJECT_NAME}-nginx:local (-p 값으로 바뀐다, Docker Compose v2.39.4에서 확인)',
    check: (text) => lines(text, (l) => {
      const m = l.match(/^\s*image:\s*["']?([^\s"'#]+)/)
      return Boolean(m && !m[1].includes('/') && !m[1].includes('${'))
    }),
  },
  {
    id: 'pre-deploy-modes',
    files: /\.sh$/,
    message: '배포 전(--stage pre-deploy) 실행기에 계단·드라이런·반복 판정 모드 분기가 있다 — 배포 전에는 smoke·target·compare만 돈다. 쓰지 못할 모드를 짜는 데 드는 시간을 아낀다. 템플릿: load-test/templates/pre-deploy-run.sh (#42: 실행기 모드 4개와 픽스처를 짜는 데 측정보다 많은 토큰을 썼다)',
    check: (text) => {
      if (!/--stage\s+["']?pre-deploy/.test(text)) return []
      const forbidden = /^(steps?|ramp|stairs?|coarse|fine|dry-?run|main|judge|verdict|repeat|soak|stress|spike)$/
      return lines(text, (l) => {
        const m = l.match(/^\s*([\w|-]+)\)/)
        return Boolean(m && m[1].split('|').some((x) => forbidden.test(x)))
      })
    },
  },
]

function lines(text, test) {
  const out = []
  text.split(/\r?\n/).forEach((l, i) => {
    if (/^\s*(#|\/\/)/.test(l)) return
    if (test(l)) out.push(i + 1)
  })
  return out
}

// export function setup(...) { ... } 의 본문(중괄호 짝으로 자른다)과 시작 줄
export function setupBody(text) {
  const m = /export\s+function\s+setup\s*\(/.exec(text)
  if (!m) return null
  const open = text.indexOf('{', m.index)
  let depth = 0
  for (let i = open; i < text.length; i++) {
    if (text[i] === '{') depth++
    else if (text[i] === '}' && --depth === 0) {
      return { body: text.slice(open + 1, i), line: text.slice(0, m.index).split('\n').length }
    }
  }
  return null
}

// 허용 목록: "규칙 경로  # 이유" 한 줄에 하나. 이유가 없으면 입력 오류다(왜 남겼는지 모르는 예외는 지울 수 없다)
export function parseAllow(text) {
  const entries = []
  text.split(/\r?\n/).forEach((raw, i) => {
    const l = raw.trim()
    if (!l || l.startsWith('#')) return
    const m = l.match(/^(\S+)\s+(\S+)\s+#\s*(\S.*)$/)
    if (!m) throw new InputError(`허용 목록 ${i + 1}번 줄: "규칙 경로  # 이유" 형식이 아니다: ${l}`)
    entries.push({ rule: m[1], path: m[2], reason: m[3] })
  })
  return entries
}

// files: [{ path(저장소 기준, / 구분), text }]
// extra: 파일 규칙 밖에서 찾은 위반(planViolations). 허용 목록·stale 판정을 같이 받는다
export function lint(files, allow = [], extra = []) {
  const violations = [...extra]
  for (const f of files) {
    for (const rule of RULES) {
      if (!rule.files.test(f.path)) continue
      for (const line of rule.check(f.text, f.path)) violations.push({ rule: rule.id, path: f.path, line, message: rule.message })
    }
  }
  const isAllowed = (v) => allow.some((a) => a.rule === v.rule && a.path === v.path)
  const failing = violations.filter((v) => !isAllowed(v))
  const allowed = violations.filter(isAllowed)
  // 고쳐졌는데 허용 목록에 남은 줄 — 지우지 않으면 같은 파일에서 다시 생겨도 통과한다
  const stale = allow.filter((a) => !violations.some((v) => v.rule === a.rule && v.path === a.path))
  return { failing, allowed, stale }
}

function readTree(dir) {
  const out = []
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      if (name.startsWith('.') || name === 'node_modules') continue
      const p = join(d, name)
      if (statSync(p).isDirectory()) walk(p)
      else if (/\.(js|mjs|sh|ya?ml)$/.test(name)) out.push({ path: relative(process.cwd(), p).split(sep).join('/'), text: readFileSync(p, 'utf8') })
    }
  }
  walk(dir)
  return out
}

// ---------- 측정 이슈·후속 이슈 (기획 스킬 "측정 이슈", load-test "먼저 단계를 확인한다") ----------
// 근거: live-streaming-project #70·#81 측정 뒤 에이전트가 튜닝 이슈(#100~#104)를 빌드 순서에 넣어 로컬 측정이 이어졌다

const MEASURE = /잰다|재측정|부하\s*측정|측정\s*이슈|튜닝|\bp9[59]\b|\bk6\b/i
const STAGES = ['배포 전 구조 확인', '배포 후 측정']
const DESIGN_FIELDS = ['단계', '검증할 결정', '결과별 행동', '시간 상한']

// where: 'create'(gh issue create) | 'build-order'(빌드 순서 주 표의 남은 이슈)
export function issueProblems({ title = '', body = '', labels = [], where }) {
  if (!MEASURE.test(`${title}\n${body}`)) return []
  const bodyLines = body.split(/\r?\n/)
  const head = bodyLines.findIndex((l) => /^#{2,4}\s*측정 설계\s*$/.test(l.trim()))
  if (head >= 0) {
    const fields = {}
    for (const l of bodyLines.slice(head + 1)) {
      if (/^#/.test(l.trim())) break
      const m = l.match(/^\s*-\s*(단계|검증할 결정|결과별 행동|시간 상한)\s*:\s*(.*)$/)
      if (m && m[2].trim()) fields[m[1]] = m[2].trim()
    }
    const out = []
    const missing = DESIGN_FIELDS.filter((f) => !fields[f])
    if (missing.length) out.push(`측정 설계에 빠진 칸: ${missing.join('·')}`)
    if (fields['단계'] && !STAGES.includes(fields['단계'])) out.push(`측정 설계의 단계는 ${STAGES.join(' 또는 ')}다: ${fields['단계']}`)
    if (fields['단계'] === STAGES[0]) {
      const cap = Number((fields['시간 상한'] || '').match(/\d+/)?.[0])
      if (!(cap > 0) || cap > PRE_DEPLOY_BUDGET_MIN) out.push(`배포 전 구조 확인의 시간 상한은 ${PRE_DEPLOY_BUDGET_MIN}분 이하다: ${fields['시간 상한'] ?? '(없음)'}`)
    }
    return out
  }
  const first = bodyLines.find((l) => l.trim())?.trim() ?? ''
  const adr = first.match(/^ADR 변경:\s*(.*)$/)
  if (!adr) {
    return ['측정 관련 이슈인데 "## 측정 설계" 칸도, 본문 첫 줄의 "ADR 변경:"도 없다 — 측정 이슈면 측정 설계 칸(단계·검증할 결정·결과별 행동·시간 상한)을, 측정 뒤 후속 이슈면 첫 줄에 "ADR 변경: ADR-{번호} → {대안}" 또는 "ADR 변경: 없음"(backlog 라벨)을 쓴다']
  }
  if (/^없음/.test(adr[1].trim())) {
    if (where === 'build-order') return ['ADR 변경: 없음인 후속 이슈다 — 빌드 순서 주 표가 아니라 "배포 후 재측정" 목록에 두고 GitHub에는 backlog 라벨로 연다']
    return labels.includes('backlog') ? [] : ['ADR 변경: 없음인 후속 이슈는 backlog 라벨로 연다(--label backlog)']
  }
  return /→|->/.test(adr[1]) ? [] : [`ADR 변경에 무엇으로 바꾸는지(→ 대안)가 없다: ${first}`]
}

// 빌드 순서 주 표에서 아직 완료되지 않은 이슈만 본다. 완료된 이슈와 "배포 후 재측정" 목록은 앞으로 시간을 쓰지 않는다
export function planViolations(orderText, issuesText, issuesPath) {
  const out = []
  let deferred = false
  for (const l of orderText.split(/\r?\n/)) {
    if (/^#{1,6}\s/.test(l)) { deferred = /배포 후 재측정/.test(l); continue }
    const row = l.match(/^\|\s*\d+\s*\|\s*#(\d+)\s+([^|]*?)\s*\|.*\|\s*([^|]*?)\s*\|\s*$/)
    if (!row || deferred || row[3] === '완료') continue
    const [, n, title] = row
    const at = new RegExp(`^## #${n}\\b.*$`, 'm').exec(issuesText)
    let problems
    let line = 1
    if (!at) {
      problems = MEASURE.test(title) ? ['측정 관련 이슈인데 이슈 문서에 이 이슈의 절이 없다'] : []
    } else {
      line = issuesText.slice(0, at.index).split('\n').length
      const rest = issuesText.slice(at.index + at[0].length)
      const end = rest.search(/^#{1,2} /m)
      problems = issueProblems({ title, body: end < 0 ? rest : rest.slice(0, end), where: 'build-order' })
    }
    if (problems.length) out.push({ rule: 'plan-measurement', path: `${issuesPath}#${n}`, line, message: `#${n} ${title}: ${problems.join(' / ')}` })
  }
  return out
}

// ---------- 도메인당 측정 하나 (기획 스킬 "측정 이슈") ----------
// 근거: live-streaming-project #116 — 채널 도메인의 측정 이슈 #29가 끝났는데 "측정 이슈를 따로 두지 않는다"며
// 기능 이슈 안에 측정 설계를 넣었다. 측정에 30분 넘게 썼고 판정 불가로 끝났으며, 구조 결함은 테스트와 리뷰가 찾았다

const DESIGN_HEAD = /^#{2,4}\s*측정 설계\s*$/m

// 빌드 순서 표의 이슈 중 측정 이슈를 도메인별로 모은다. 측정 설계 칸이 있거나(기능 이슈 안의 측정 포함),
// 그 칸이 생기기 전의 측정 이슈처럼 제목이 측정이거나 본문에 k6가 있는 것. exceptTitle은 만들고 있는 이슈 자신이다
export function measureIssuesByDomain(orderText, issuesText, exceptTitle = '') {
  const byDomain = new Map()
  for (const l of orderText.split(/\r?\n/)) {
    const cells = l.split('|').slice(1, -1).map((c) => c.trim())
    const m = cells.length >= 4 && /^\d+$/.test(cells[0]) && cells[1].match(/^#(\d+)\s+(.*)$/)
    if (!m || m[2].trim() === exceptTitle.trim()) continue
    const at = new RegExp(`^## #${m[1]}\\b.*$`, 'm').exec(issuesText)
    let body = ''
    if (at) {
      const rest = issuesText.slice(at.index + at[0].length)
      const end = rest.search(/^#{1,2} /m)
      body = end < 0 ? rest : rest.slice(0, end)
    }
    if (!(DESIGN_HEAD.test(body) || MEASURE.test(m[2]) || /\bk6\b/i.test(body))) continue
    byDomain.set(cells[3], [...(byDomain.get(cells[3]) || []), `#${m[1]}`])
  }
  return byDomain
}

// 측정 설계가 있는 새 이슈가 이미 측정 이슈가 있는 도메인에 속하면 막는다. ADR을 바꾸는 후속 측정만 둔다
export function domainMeasureProblems({ title = '', body = '', labels = [] }, orderText, issuesText) {
  if (!DESIGN_HEAD.test(body)) return []
  const first = body.split(/\r?\n/).find((l) => l.trim())?.trim() ?? ''
  if (/^ADR 변경:.*(→|->)/.test(first)) return []
  if (!labels.length) return ['측정 설계가 있는 이슈에 도메인 라벨이 없다 — 같은 도메인에 측정 이슈가 이미 있는지 볼 수 없다(--label {도메인})']
  const byDomain = measureIssuesByDomain(orderText, issuesText, title)
  const hits = labels.filter((l) => byDomain.has(l)).map((l) => `${l}: ${byDomain.get(l).join(', ')}`)
  if (!hits.length) return []
  return [`이 도메인에는 측정 이슈가 이미 있다(${hits.join(' / ')}) — 도메인당 측정 이슈는 하나이고, 기능 이슈 안에 측정 설계를 넣는 것도 측정 이슈로 센다. 측정 설계와 측정 AC를 빼고 "하지 않는 것"에 "배포 후 측정"으로 적는다. 측정 결과로 ADR을 바꾸는 후속이면 본문 첫 줄에 "ADR 변경: ADR-{번호} → {대안}"을 쓴다. 그 밖의 예외는 사람이 직접 이슈를 연다`]
}

// gh issue create 명령에서 제목·본문·본문 파일·라벨을 읽는다. --body "$(cat <<'EOF' … EOF)" 형태는 heredoc 본문을 꺼낸다
export function parseIssueCommand(cmd) {
  const arg = (names) => [...cmd.matchAll(new RegExp(`(?:^|\\s)(?:${names})(?:=|\\s+)(?:"((?:[^"\\\\]|\\\\.)*)"|'([^']*)'|([^\\s"']\\S*))`, 'g'))]
    .map((m) => (m[1] !== undefined ? m[1].replace(/\\(["\\$`])/g, '$1') : m[2] ?? m[3]))
  let body = arg('--body|-b')[0] ?? ''
  body = body.replace(/^\$\(cat\s+<<-?\s*(['"]?)(\w+)\1\s*\r?\n([\s\S]*?)\r?\n\s*\2\s*\r?\n?\)\s*$/, '$3')
  return {
    title: arg('--title|-t')[0] ?? '',
    body,
    bodyFile: arg('--body-file|-F')[0] ?? null,
    labels: arg('--label|-l').flatMap((x) => x.split(',')).map((x) => x.trim()).filter(Boolean),
  }
}

function runIssueCheck(opts) {
  const cmd = readFileSync(0, 'utf8')
  const c = parseIssueCommand(cmd)
  const report = []
  if (c.bodyFile === '-') report.push('본문을 표준 입력(-F -)으로 넘기면 검사할 수 없다 — 파일이나 --body로 넘긴다')
  else if (c.bodyFile) {
    try {
      c.body = readFileSync(resolve(opts.cwd || process.cwd(), c.bodyFile), 'utf8')
    } catch (e) {
      report.push(`본문 파일을 읽지 못했다: ${c.bodyFile} (${e.code || e.message})`)
    }
  }
  if (!report.length) report.push(...issueProblems({ ...c, where: 'create' }))
  if (!report.length) {
    const plan = readPlanTexts(opts)
    if (plan) report.push(...domainMeasureProblems(c, plan.order, plan.issues))
  }
  return { ok: report.length === 0, report: report.length ? report : ['issue-check: 통과'] }
}

// 이 하네스 문서를 쓰지 않는 프로젝트면 null
function readPlanTexts(opts) {
  const issuesPath = opts.issues || 'docs/result/issues.md'
  const orderPath = opts['build-order'] || 'docs/result/build-order.md'
  const base = opts.cwd || process.cwd()
  try {
    return { issuesPath, order: readFileSync(resolve(base, orderPath), 'utf8'), issues: readFileSync(resolve(base, issuesPath), 'utf8') }
  } catch (e) {
    if (e.code === 'ENOENT') return null
    throw e
  }
}

function readPlan(opts) {
  const plan = readPlanTexts(opts)
  return plan ? planViolations(plan.order, plan.issues, plan.issuesPath) : []
}

function runLint(opts) {
  const dir = opts.dir || 'perf'
  const allowPath = opts.allow || `${dir}/.perf-guard-allow`
  let allow = []
  try {
    allow = parseAllow(readFileSync(allowPath, 'utf8'))
  } catch (e) {
    if (e.code !== 'ENOENT') throw e
  }
  const r = lint(readTree(dir), allow, readPlan(opts))
  const report = []
  for (const v of r.failing) report.push(`${v.path}:${v.line} [${v.rule}] ${v.message}`)
  for (const a of r.stale) report.push(`${allowPath} [${a.rule}] ${a.path} — 이제 위반이 없다. 허용 목록에서 지운다`)
  report.push(`perf lint: 위반 ${r.failing.length}, 허용 목록으로 남긴 것 ${r.allowed.length}, 지울 허용 줄 ${r.stale.length}`)
  return { ok: r.failing.length === 0 && r.stale.length === 0, report }
}

// ---------- preflight ----------

// docker compose ls --format json 결과에서, 내 프로젝트가 아닌 측정 스택 중 떠 있는 것
export function otherRunningStacks(stacks, project, prefix) {
  return stacks.filter((s) => s.Name !== project && s.Name.startsWith(prefix) && /running/i.test(s.Status))
}

// 측정과 CPU를 나눠 쓰는 프로세스(명령줄 기준). Gradle 데몬은 빌드가 끝나도 남아 놀고 있으므로 보지 않고,
// 실제로 일하는 테스트 실행기·워커·이미지 빌드·다른 부하 생성기만 본다
const BUSY = [
  [/Gradle Test Executor|GradleWorkerMain/, 'Gradle 테스트·빌드 워커'],
  [/\bvitest\b/, 'Vitest'],
  [/\bplaywright\b/, 'Playwright'],
  [/\bdocker(?:\.exe)?["']?\s+(?:buildx?\b|compose\b.*\s(?:build\b|--build\b))/, 'docker 이미지 빌드'],
  [/\bdocker(?:\.exe)?["']?\s+compose\b.*\srun\b.*\bk6\b|\bk6(?:\.exe)?["']?\s+run\b/, '다른 k6 부하'],
]
export function busyProcesses(cmdlines) {
  const out = []
  for (const c of cmdlines) {
    for (const [re, label] of BUSY) if (re.test(c)) { out.push(`${label}: ${c.slice(0, 160)}`); break }
  }
  return out
}

// 새 측정 스택 판정: 내 데이터 볼륨이 최근(freshHours 안)에 만들어졌는데 더 오래된 측정 볼륨이 따로 있으면
// 쓸 수 있는 스택(회원·채널)을 두고 새로 띄운 것이다. 이유가 있으면 통과하고 기록에 남긴다
export function freshStackWithoutReason(volumes, project, prefix, volume, freshHours, now, reason) {
  const mine = volumes.find((v) => v.name === `${project}_${volume}`)
  if (!mine || reason) return null
  const others = volumes.filter((v) => v.name !== mine.name && v.name.startsWith(prefix) && v.name.endsWith(`_${volume}`) && v.created < mine.created)
  if (others.length === 0 || now - mine.created > freshHours * 3600_000) return null
  return others.map((v) => v.name)
}

// 측정 단계 검사(load-test "먼저 단계를 확인한다"). 배포 전에는 앱·DB·부하 생성기가 한 PC를 나눠 써서 절대 수치를
// 믿을 수 없으므로 구조 확인(스모크·목표 부하 1번·전후 비교)만 돈다. 근거: live-streaming-project #70·#81에서 로컬 계단과
// 반복 판정에 측정 이슈마다 1시간 넘게 썼고, 그 수치에서 나온 튜닝 이슈(#100~#104)는 전부 배포 후로 미뤄졌다
export const PRE_DEPLOY_MODES = ['smoke', 'target', 'compare']
const PRE_DEPLOY_BUDGET_MIN = 30
// 전후 비교는 기준선·개선본 한 번씩. 스모크도 세는 것은 계단을 smoke라고 이름 붙여 도는 것을 막기 위해서다
const PRE_DEPLOY_MAX_RUNS = { smoke: 2, target: 1, compare: 2 }
const PRE_DEPLOY_MAX_TOTAL = 5

// startedAt: 이 결과 폴더의 첫 회차 preflight 시각(ms). 실행기가 적는 예산이 아니라 실제로 흐른 시간으로 끊는다
export function stageProblems({ stage, mode, budget, target, priorModes = [], rerunReason = '', startedAt = null, now = Date.now() }) {
  if (stage === 'post-deploy') {
    return isLocalTarget(target)
      ? [`배포 후 측정의 --target(${target ?? '없음'})이 이 PC나 compose 안의 주소다 — 배포한 서버 주소를 준다. 로컬에서 재는 것은 --stage pre-deploy다`]
      : []
  }
  if (stage !== 'pre-deploy') return ['--stage pre-deploy|post-deploy가 필요하다 — 측정 이슈의 "단계" 칸을 그대로 준다']
  const out = []
  if (!PRE_DEPLOY_MODES.includes(mode)) out.push(`배포 전 구조 확인에서 모드 ${mode ?? '(없음)'}는 돌지 않는다 — ${PRE_DEPLOY_MODES.join('·')}만. 계단·반복 판정·드라이런은 배포 후 측정에서 한다`)
  if (!(Number(budget) > 0)) out.push('--budget-min(측정 계획 예산, 분)이 필요하다')
  else if (Number(budget) > PRE_DEPLOY_BUDGET_MIN) out.push(`배포 전 구조 확인의 예산 ${budget}분이 ${PRE_DEPLOY_BUDGET_MIN}분을 넘는다 — 계획에서 회차를 줄인다`)
  const max = PRE_DEPLOY_MAX_RUNS[mode]
  if (max && !rerunReason && priorModes.filter((m) => m === mode).length >= max) {
    out.push(`배포 전 구조 확인에서 ${mode}는 ${max}번까지다 — 앞 회차가 도구 문제로 무효였으면 RERUN_REASON에 이유를 남기고 다시 돈다`)
  }
  if (!rerunReason && priorModes.length >= PRE_DEPLOY_MAX_TOTAL) {
    out.push(`배포 전 구조 확인의 회차는 합계 ${PRE_DEPLOY_MAX_TOTAL}번까지다 — 앞 회차가 도구 문제로 무효였으면 RERUN_REASON에 이유를 남긴다`)
  }
  // 실제 시간 상한은 RERUN_REASON으로도 넘지 못한다. 선언한 예산이 커도 30분으로 자른다
  const capMin = 1.5 * Math.min(Number(budget) > 0 ? Number(budget) : PRE_DEPLOY_BUDGET_MIN, PRE_DEPLOY_BUDGET_MIN)
  if (startedAt !== null && now - startedAt > capMin * 60_000) {
    out.push(`첫 회차부터 ${Math.round((now - startedAt) / 60_000)}분이 흘렀다 — 배포 전 구조 확인은 ${capMin}분(예산의 1.5배, 최대 45분)을 넘기면 남은 회차를 돌지 않는다. 남은 회차와 얻지 못한 값을 결과에 적는다`)
  }
  return out
}

export function firstRunAt(text) {
  const m = text.match(/^\s*\S+\s+(\S+)/)
  const t = m ? Date.parse(m[1]) : NaN
  return Number.isNaN(t) ? null : t
}

// 배포 후 측정 대상이 이 PC(루프백·.localhost·Docker 호스트)나 compose 서비스 이름(점이 없는 호스트)이면 참
export function isLocalTarget(target) {
  let host
  try {
    host = new URL(target).hostname
  } catch {
    return true
  }
  return host === 'localhost' || host.endsWith('.localhost') || /^127\./.test(host) || host === '[::1]'
    || host === 'host.docker.internal' || !host.includes('.')
}

// preflight-runs.txt의 "모드 시각" 줄에서 지난 모드를 읽는다
export function parseRuns(text) {
  return text.split(/\r?\n/).map((l) => l.trim().split(/\s+/)[0]).filter(Boolean)
}

function sh(cmd, args) {
  return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
}

function listCmdlines() {
  if (process.platform === 'win32') {
    return sh('powershell', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | ForEach-Object { $_.CommandLine }'])
      .split(/\r?\n/).filter(Boolean)
  }
  return sh('ps', ['-eo', 'args']).split('\n').slice(1).filter(Boolean)
}

function listVolumes(prefix) {
  const names = sh('docker', ['volume', 'ls', '--format', '{{.Name}}']).split(/\r?\n/).filter((n) => n.startsWith(prefix))
  return names.map((name) => ({ name, created: Date.parse(sh('docker', ['volume', 'inspect', '--format', '{{.CreatedAt}}', name]).trim()) }))
}

function runPreflight(opts) {
  // 배포 후 측정은 부하 생성기가 서버 밖 다른 머신에서 돌 수 있어 로컬 측정 스택이 없을 수 있다
  const local = opts.stage !== 'post-deploy'
  if (local) for (const k of ['project', 'prefix']) if (!opts[k]) throw new InputError(`--${k}가 필요하다`)
  if (local && !opts.out) throw new InputError('--out이 필요하다 — 배포 전 단계는 결과 폴더의 preflight-runs.txt로 회차 수를 센다')
  const report = [`preflight ${new Date().toISOString()} project=${opts.project ?? '-'} stage=${opts.stage ?? '-'} mode=${opts.mode ?? '-'}`]
  let code = 0
  const fail = (c, msg) => { report.push(`FAIL(${c}) ${msg}`); if (!code) code = c }

  const l = runLint(opts)
  report.push(...l.report)
  if (!l.ok) fail(30, 'perf lint 위반 — 측정 전에 고치거나 이유와 함께 허용 목록에 둔다')

  const runsPath = opts.out ? join(dirname(opts.out), 'preflight-runs.txt') : null
  let priorModes = []
  let startedAt = null
  if (runsPath) {
    try {
      const runs = readFileSync(runsPath, 'utf8')
      priorModes = parseRuns(runs)
      startedAt = firstRunAt(runs)
    } catch (e) {
      if (e.code !== 'ENOENT') throw e
    }
  }
  const rerunReason = process.env.RERUN_REASON || ''
  for (const p of stageProblems({ stage: opts.stage, mode: opts.mode, budget: opts['budget-min'], target: opts.target, priorModes, rerunReason, startedAt })) fail(34, p)
  if (rerunReason) report.push(`rerun reason: ${rerunReason}`)

  if (opts.project) {
    const stacks = JSON.parse(sh('docker', ['compose', 'ls', '--format', 'json']) || '[]')
    const others = otherRunningStacks(stacks, opts.project, opts.prefix)
    if (others.length) fail(31, `다른 측정 스택이 떠 있다: ${others.map((s) => s.Name).join(', ')} — 같은 PC에서 측정 둘이 CPU를 나눠 쓴다. 그 측정이 끝난 뒤 돈다`)
  }

  const busy = busyProcesses(listCmdlines().filter((c) => !c.includes('perf-guard')))
  if (busy.length) fail(32, `측정과 겹치는 작업이 돌고 있다:\n  ${busy.join('\n  ')}`)

  if (opts.project) {
    const reason = process.env.NEW_STACK_REASON || ''
    const older = freshStackWithoutReason(listVolumes(opts.prefix), opts.project, opts.prefix, opts.volume || 'oracle-data',
      Number(opts['fresh-hours'] || 6), Date.now(), reason)
    if (older) fail(33, `새 측정 스택(${opts.project})인데 쓸 수 있는 스택 데이터가 있다: ${older.join(', ')} — 그 프로젝트로 측정하거나, 새로 띄운 이유를 NEW_STACK_REASON으로 남긴다`)
    if (reason) report.push(`new stack reason: ${reason}`)
    report.push('docker ps:', sh('docker', ['ps', '--format', '{{.Names}}\t{{.Status}}']).trim())
  }

  if (opts.out) writeFileSync(opts.out, report.join('\n') + '\n')
  // 통과한 회차만 센다. 회차가 도구 문제로 무효가 되면 다음 preflight에 RERUN_REASON을 준다
  if (code === 0 && runsPath && opts.mode) appendFileSync(runsPath, `${opts.mode} ${new Date().toISOString()}\n`)
  return { ok: code === 0, code, report }
}

// ---------- prep-ratio ----------

// meta.txt의 "키 값" 줄에서 시각을 읽는다. 없거나 시각이 아니면 입력 오류(빈 값으로 판정하지 않는다)
export function prepSeconds(metaText, file = 'meta') {
  const get = (k) => {
    const m = metaText.match(new RegExp(`^${k}\\s+(\\S+)`, 'm'))
    const t = m ? Date.parse(m[1]) : NaN
    if (Number.isNaN(t)) throw new InputError(`${file}: ${k} 시각이 없다 — 실행기가 started·load_start·load_end·ended를 남겨야 한다`)
    return t
  }
  const started = get('started'), loadStart = get('load_start'), loadEnd = get('load_end'), ended = get('ended')
  return ((loadStart - started) + (ended - loadEnd)) / 1000
}

function runPrepRatio(opts, files) {
  const load = Number(opts['load-seconds'])
  if (!(load > 0)) throw new InputError('--load-seconds(본 측정 1회의 부하 초)가 필요하다')
  if (files.length === 0) throw new InputError('meta.txt 경로가 필요하다')
  const max = Number(opts.max ?? 0.2)
  const report = []
  let ok = true
  for (const f of files) {
    const prep = prepSeconds(readFileSync(f, 'utf8'), f)
    const ratio = prep / load
    if (ratio > max) ok = false
    report.push(`${ratio > max ? 'FAIL' : 'ok'} ${f}: 준비 ${prep.toFixed(0)}초 / 본 측정 부하 ${load}초 = ${(ratio * 100).toFixed(0)}% (한도 ${(max * 100).toFixed(0)}%)`)
  }
  if (!ok) report.push('회차 안의 준비가 길다 — 회원·세션은 스택당 한 번, 회차 사이 초기화는 측정이 바꾸는 데이터만, DB 작업은 접속 하나로 (load-test "회차 비용")')
  return { ok, report }
}

// ---------- CLI ----------

class InputError extends Error {}

function parseArgs(argv) {
  const opts = {}
  const rest = []
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) opts[argv[i].slice(2)] = argv[++i]
    else rest.push(argv[i])
  }
  return { opts, rest }
}

function main() {
  const [cmd, ...argv] = process.argv.slice(2)
  const { opts, rest } = parseArgs(argv)
  try {
    let r
    if (cmd === 'lint') r = runLint(opts)
    else if (cmd === 'preflight') r = runPreflight(opts)
    else if (cmd === 'prep-ratio') r = runPrepRatio(opts, rest)
    else if (cmd === 'issue-check') r = runIssueCheck(opts)
    else throw new InputError('사용: perf-guard.mjs lint|preflight|prep-ratio|issue-check (파일 머리 주석 참고)')
    ;(r.ok ? console.log : console.error)(r.report.join('\n'))
    process.exit(r.ok ? 0 : (r.code || 1))
  } catch (e) {
    console.error(e instanceof InputError ? e.message : e.stack)
    process.exit(2)
  }
}

if (import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) main()
