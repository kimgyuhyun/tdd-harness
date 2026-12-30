#!/usr/bin/env node
// PreToolUse 훅. 프로젝트의 .claude/harness.json 에 적힌 blockedCommands 를 막는다.
//
// 설계 메모 — 앵커를 쓰지 않는 이유
//   ^docker 처럼 줄 머리에 앵커를 걸면 sudo docker, & docker, /usr/bin/docker,
//   env A=1 docker 가 전부 통과한다. 그래서 여기서는 명령을 세그먼트로 쪼개고
//   래퍼를 벗긴 뒤, 앵커 없이 패턴을 찾는다.
//
// 명령을 쪼개는 방법과 따옴표 안을 언제 보는지는 shell-segments.mjs 에 있다.
//
// 규칙에 check(셸 명령)가 있으면 패턴이 맞을 때 바로 막지 않고, 명령 전체를 그 검사의 표준 입력으로 넘겨
// 0이 아닌 종료일 때만 막는다(예: gh issue create 본문 검사 — perf-guard.mjs issue-check).
//
// 설정이 없으면 조용히 통과한다. 이 플러그인이 켜진 다른 프로젝트를 막으면 안 된다.
// 설정이 있는데 못 읽으면(JSON 오류, blockedCommands가 배열이 아님, 패턴이 정규식이 아님) 셸 명령을 전부 막는다.
// 그냥 통과시키면 오타 하나로 보호가 다 꺼져도 아무도 모른다. 고치는 것은 파일 편집 도구로 한다.

import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { decompose } from './shell-segments.mjs';

const PASS = 0;

function readStdin() {
  try {
    return readFileSync(0, 'utf8').replace(/^﻿/, '');
  } catch {
    return '';
  }
}

function findRoot(cwd) {
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd,
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return cwd;
  }
}

// { rules } 또는 { error }. 파일이 없으면 규칙 0개(하네스를 안 쓰는 프로젝트)다.
function loadRules(cwd) {
  const path = join(findRoot(cwd), '.claude', 'harness.json');
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch (e) {
    return e.code === 'ENOENT' ? { rules: [] } : { error: `${path} 을 읽지 못했다 (${e.code || e.message})` };
  }
  let cfg;
  try {
    cfg = JSON.parse(text.replace(/^﻿/, ''));
  } catch (e) {
    return { error: `${path} 이 올바른 JSON이 아니다 (${e.message})` };
  }
  if (cfg.blockedCommands === undefined) return { rules: [] };
  if (!Array.isArray(cfg.blockedCommands)) return { error: `${path} 의 blockedCommands 가 배열이 아니다` };
  for (const [i, rule] of cfg.blockedCommands.entries()) {
    if (!rule || typeof rule.pattern !== 'string' || !rule.pattern) return { error: `${path} 의 blockedCommands[${i}] 에 pattern 이 없다` };
    try {
      new RegExp(rule.pattern);
    } catch (e) {
      return { error: `${path} 의 blockedCommands[${i}].pattern 이 정규식이 아니다 (${e.message})` };
    }
  }
  return { rules: cfg.blockedCommands };
}

function deny(reason) {
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: reason,
      },
    })
  );
  process.exit(PASS);
}

function main() {
  const raw = readStdin();
  if (!raw.trim()) process.exit(PASS);

  let input;
  try {
    input = JSON.parse(raw);
  } catch {
    process.exit(PASS);
  }

  if (!/^(Bash|PowerShell)$/.test(input.tool_name || '')) process.exit(PASS);

  const command = (input.tool_input && (input.tool_input.command || input.tool_input.script)) || '';
  if (!command.trim()) process.exit(PASS);

  const cwd = input.cwd || process.cwd();
  const { rules, error } = loadRules(cwd);
  if (error) {
    deny(`금지 명령 설정을 읽지 못해 셸 명령을 막았습니다.\n\n  ${error}\n\n파일 편집 도구로 설정을 고친 뒤 다시 실행하세요.`);
  }
  if (rules.length === 0) process.exit(PASS);

  const segments = decompose(command);

  for (const rule of rules) {
    // git branch -D(강제 삭제)와 -d(병합된 것만 삭제)처럼 대소문자가 뜻을 가르는 규칙만 caseSensitive를 켠다
    const re = new RegExp(rule.pattern, rule.caseSensitive ? '' : 'i');
    let unless = null;
    if (rule.unless) {
      try {
        unless = new RegExp(rule.unless, 'i');
      } catch {
        unless = null;
      }
    }
    for (const seg of segments) {
      if (!re.test(seg)) continue;
      if (unless && unless.test(seg)) continue;
      if (rule.check) {
        // 패턴만으로 가릴 수 없는 명령(본문 파일을 읽어야 하는 gh issue create 등)은 검사 명령에 맡긴다.
        // 명령 전체를 표준 입력으로 넘기고, 0으로 끝나면 통과, 아니면(못 돌린 경우 포함) 그 출력과 함께 막는다
        const r = spawnSync(rule.check, { input: command, cwd, shell: true, encoding: 'utf8', timeout: 15000 });
        if (r.status === 0) continue;
        const out = `${r.stdout || ''}${r.stderr || ''}`.trim() || (r.error ? r.error.message : `종료 ${r.status}`);
        deny(
          `하네스 검사가 막은 명령입니다.\n\n  세그먼트: ${seg.trim()}\n  검사: ${rule.check}\n  이유: ${rule.reason || '(.claude/harness.json 의 blockedCommands 참조)'}\n\n${out}`
        );
      }
      deny(
        `하네스가 막은 명령입니다.\n\n  세그먼트: ${seg.trim()}\n  규칙: ${rule.pattern}\n  이유: ${rule.reason || '(.claude/harness.json 의 blockedCommands 참조)'}` +
          (rule.unless ? `\n  허용 조건: ${rule.unless}` : '')
      );
    }
  }

  process.exit(PASS);
}

main();
