#!/usr/bin/env node
// PreToolUse 훅. 프로젝트의 .claude/harness.json 에 적힌 blockedCommands 를 막는다.
//
// 설계 메모 — 앵커를 쓰지 않는 이유
//   ^docker 처럼 줄 머리에 앵커를 걸면 sudo docker, & docker, /usr/bin/docker,
//   env A=1 docker 가 전부 통과한다. 그래서 여기서는 명령을 세그먼트로 쪼개고
//   래퍼를 벗긴 뒤, 앵커 없이 패턴을 찾는다.
//
// 설정이 없으면 조용히 통과한다. 이 플러그인이 켜진 다른 프로젝트를 막으면 안 된다.

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const PASS = 0;

function readStdin() {
  try {
    return readFileSync(0, 'utf8').replace(/^﻿/, '');
  } catch {
    return '';
  }
}

/** 따옴표 상태를 보면서 구분자로 자른다. 따옴표 안의 && 나 | 로는 자르지 않는다. */
function splitSegments(text) {
  const out = [];
  let buf = '';
  let quote = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      buf += c;
      if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      buf += c;
      continue;
    }
    const two = text.slice(i, i + 2);
    if (two === '&&' || two === '||') {
      out.push(buf);
      buf = '';
      i++;
      continue;
    }
    if (c === ';' || c === '|' || c === '\n' || c === '\r') {
      out.push(buf);
      buf = '';
      continue;
    }
    buf += c;
  }
  out.push(buf);
  return out;
}

const WRAPPERS = /^(?:sudo|doas|time|nohup|exec|command|builtin|then|do|else|&|!|\(|\{)\s+/i;
const ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S*)\s+/;
const ENV = /^env(?:\s+-\w+)*\s+/i;
const INTERPRETERS = /^(?:sh|bash|zsh|dash|ash|powershell|pwsh|cmd|cmd\.exe)$/i;

/** 세그먼트 앞의 래퍼를 전부 벗기고, 패턴 검사에 쓸 문자열로 만든다. */
function normalize(segment) {
  let s = segment.trim().replace(/^[()\s{]+/, '').trim();

  for (let i = 0; i < 20; i++) {
    const before = s;
    s = s.replace(WRAPPERS, '').replace(ENV, '').replace(ASSIGN, '').trim();
    if (s === before) break;
  }
  s = s.replace(/\s*&\s*$/, '').trim();

  // 따옴표 친 첫 토큰(절대 경로 등)은 따옴표만 벗긴다.
  const lead = /^(["'])([^"']+)\1/.exec(s);
  if (lead) s = lead[2] + s.slice(lead[0].length);

  const first = (s.split(/\s+/)[0] || '').replace(/^.*[\\/]/, '');
  if (INTERPRETERS.test(first)) {
    // sh -c "..." 의 본문은 텍스트가 아니라 코드다. 따옴표만 벗기고 그대로 본다.
    return s.replace(/["']/g, ' ');
  }

  // 공백이 든 따옴표 인자는 사람이 읽는 텍스트로 본다 (커밋 메시지 등).
  return s.replace(/(["'])[^"']*\s[^"']*\1/g, ' ');
}

function decompose(command) {
  let text = String(command);

  // heredoc 본문 제거 — <<EOF ... EOF, <<-'EOF' ... EOF
  text = text.replace(
    /<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1[\s\S]*?^[ \t]*\2[ \t]*$/gm,
    ' <<HEREDOC '
  );
  // PowerShell here-string 본문 제거 — @'...'@ , @"..."@
  text = text.replace(/@(['"])[\s\S]*?\1@/g, ' HERESTRING ');
  // 줄이음(백슬래시·백틱)을 실제로 이어 붙인다
  text = text.replace(/[\\`]\r?\n/g, ' ');

  return splitSegments(text).map(normalize).filter(Boolean);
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

function loadRules(cwd) {
  const root = findRoot(cwd);
  try {
    const cfg = JSON.parse(readFileSync(join(root, '.claude', 'harness.json'), 'utf8'));
    return Array.isArray(cfg.blockedCommands) ? cfg.blockedCommands : [];
  } catch {
    return [];
  }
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
  const rules = loadRules(cwd);
  if (rules.length === 0) process.exit(PASS);

  const segments = decompose(command);

  for (const rule of rules) {
    if (!rule || !rule.pattern) continue;
    let re;
    try {
      re = new RegExp(rule.pattern, 'i');
    } catch {
      continue;
    }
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
      deny(
        `하네스가 막은 명령입니다.\n\n  세그먼트: ${seg.trim()}\n  규칙: ${rule.pattern}\n  이유: ${rule.reason || '(.claude/harness.json 의 blockedCommands 참조)'}` +
          (rule.unless ? `\n  허용 조건: ${rule.unless}` : '')
      );
    }
  }

  process.exit(PASS);
}

main();
