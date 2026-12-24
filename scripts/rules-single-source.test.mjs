import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { extname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const rules = [
  {
    id: 'financial-invariants',
    canonical: 'agents/code-reviewer.md',
    phrases: [
      '불변식이 깨지는 경로는 드물어도 🔴',
      '드물다는 판단은 🔴 안에 적는다',
    ],
  },
  {
    id: 'yellow-decisions',
    canonical: 'agents/code-reviewer.md',
    phrases: [
      '시나리오 문서 맨 아래의 `## 🟡 처리`에 각 🟡의 출처와 결정을 한 줄씩 적는다',
      '- 코드 리뷰 🟡 2: 버림 — {이유 한 줄}',
      '항목마다 장부 한 줄을 쓴다',
    ],
  },
  {
    id: 'decision-boundaries',
    canonical: 'skills/test-scenarios/SKILL.md',
    phrases: [
      '판정이 갈리는 이웃한 두 값',
      '그 시나리오의 값이 경계에 붙어 있어야 한다',
    ],
  },
  {
    id: 'passing-red-tests',
    canonical: 'skills/tdd-red/SKILL.md',
    phrases: [
      '원인을 찾아 테스트를 딱 한 번 고친다',
      '선언은 결과를 보기 전에 해야 의미가 있다',
    ],
  },
  {
    id: 'unresolved-architecture-decisions-agent',
    canonical: 'skills/tdd-auto-loop/prompts.md',
    phrases: [
      '결정이 필요하면 먼저 문서를 뒤져라',
      '추측하면 나중에 뜯을 구조 결정이면 SKIP',
    ],
  },
  {
    id: 'unresolved-architecture-decisions-main',
    canonical: 'skills/tdd-auto-loop/SKILL.md',
    phrases: [
      '막힌 ADR을 한 번에 모아',
    ],
  },
  {
    id: 'automatic-loop-authorization',
    canonical: 'skills/tdd-auto-loop/prompts.md',
    phrases: [
      '강제 푸시, 삭제, 이력 조작',
      'PRD 기술 결정에 없는 의존성 추가, 외부 서비스 실호출',
    ],
  },
  {
    id: 'triage-not-for-registered-issues',
    canonical: 'skills/triage/SKILL.md',
    phrases: [
      '이미 등록된 이슈를 `tdd-loop`·`tdd-auto-loop`로 돌릴 때는 쓰지 않는다',
    ],
  },
  {
    id: 'green-runs-same-area-tests',
    canonical: 'skills/tdd-green/SKILL.md',
    phrases: [
      '같은 영역(패키지·모듈)의 기존 테스트 파일',
    ],
  },
  {
    id: 'full-verify-after-last-change',
    canonical: 'skills/security-review/SKILL.md',
    phrases: [
      '마지막 변경 뒤에 돈 `{verify}`',
    ],
  },
  {
    id: 'worker-uses-prompt-config-and-issue',
    canonical: 'agents/issue-worker.md',
    phrases: [
      '프롬프트에 `설정 값`이 있으면',
      '프롬프트 끝에 `--- 이슈 본문 ---`이 있으면',
    ],
  },
  {
    id: 'monitor-timeout-from-expected-time',
    canonical: 'agents/issue-worker.md',
    phrases: [
      'Monitor의 `timeout_ms`는 예상 시간의 두 배로 잡는다',
      '출력 파일이 늘고 있는지, 테스트가 실제로 시작했는지',
    ],
  },
  {
    id: 'mutations-run-in-groups',
    canonical: 'agents/ac-verifier.md',
    phrases: [
      '변이는 묶어서 한 번에 돌린다',
      '예상과 하나라도 다르면 그 묶음만 변이를 하나씩 다시 돌린다',
    ],
  },
  {
    id: 'device-removal-checked-by-verifier',
    canonical: 'skills/tdd-green/SKILL.md',
    phrases: [
      '장치를 빼 보는 확인은 AC 검증에서 한 번만 한다',
      'AC 검증이 다시 돌지 않는 수정에서 그런 장치를 더하거나 바꿨으면',
    ],
  },
  {
    id: 'setup-only-test-edits',
    canonical: 'skills/tdd-green/SKILL.md',
    phrases: [
      '고친 뒤에도 그 테스트가 같은 시나리오 문장을 같은 단언으로 확인하는가',
    ],
  },
  {
    id: 'setup-only-test-edits-approval',
    canonical: 'skills/test-scenarios/SKILL.md',
    phrases: [
      '이 승인에는 Green에서 테스트의 준비 코드만 고치는 것이 포함됩니다',
    ],
  },
  {
    id: 'approval-scope-question',
    canonical: 'skills/test-scenarios/SKILL.md',
    phrases: [
      '승인하시면 문제가 없는 한 PR 생성까지 더 여쭙지 않습니다',
      '사람의 답 없이 적지 않는다',
    ],
  },
  {
    id: 'gate-summary-for-people',
    canonical: 'skills/tdd-loop/gate-summary.md',
    phrases: [
      '사람은 이 요약만 읽고 정할 수 있어야 한다',
      '다음은 묶거나 빼지 않는다',
    ],
  },
]

const root = fileURLToPath(new URL('../', import.meta.url))
const files = ['skills', 'agents'].flatMap((dir) => {
  const extensions = dir === 'skills' ? ['.md'] : ['.md', '.toml']
  return readdirSync(join(root, dir), { recursive: dir === 'skills', withFileTypes: true })
    .filter((entry) => entry.isFile() && extensions.includes(extname(entry.name)))
    .map((entry) => join(entry.parentPath, entry.name))
})
const documents = new Map(files.sort().map((file) => [
  relative(root, file).split(sep).join('/'),
  readFileSync(file, 'utf8'),
]))

for (const { id, canonical, phrases } of rules) {
  test(id, () => {
    assert.ok(documents.has(canonical), '정본 파일 없음 — ' + canonical)
    for (const phrase of phrases) {
      assert.ok(documents.get(canonical).includes(phrase), canonical + '에 정본 문구 없음 — ' + phrase)
      const duplicates = [...documents]
        .filter(([file, content]) => file !== canonical && content.includes(phrase))
        .map(([file]) => file)
      assert.equal(duplicates.length, 0, duplicates.join(', ') + '에 정본 문구가 중복됨 — ' + phrase + ' (정본 ' + canonical + ')')
    }
  })
}

// 승인 범위 표시의 글자가 문서마다 갈라지면 이미 승인받은 곳에서 다시 멈추거나, 승인받지 않은 곳을 지나친다
test('승인 범위 표시를 읽는 문서가 test-scenarios가 적는 것과 같은 글자를 쓴다', () => {
  const read = (file) => readFileSync(join(root, file), 'utf8')
  const marker = '> 승인 범위: PR 생성까지'
  assert.ok(read('skills/test-scenarios/SKILL.md').includes(`이면 \`${marker}\``))
  // 양식에 있으면 자율 루프가 베껴 사람이 승인한 것처럼 남는다
  assert.doesNotMatch(read('skills/test-scenarios/SKILL.md'), /^> 승인 범위:/m)
  for (const file of ['skills/tdd-loop/prompts.md', 'skills/tdd-refactor/SKILL.md', 'skills/security-review/SKILL.md', 'skills/create-pr/SKILL.md', 'agents/code-reviewer.md']) {
    assert.ok(read(file).includes(marker), `${file}: 표시 없음`)
  }
})
