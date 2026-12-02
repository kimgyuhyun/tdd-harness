#!/usr/bin/env node
// PreToolUse 훅. 프로젝트의 .claude/harness.json 에 적힌 blockedCommands 를 막는다.
//
// 설계 메모 — 앵커를 쓰지 않는 이유
//   ^docker 처럼 줄 머리에 앵커를 걸면 sudo docker, & docker, /usr/bin/docker,
//   env A=1 docker 가 전부 통과한다. 그래서 여기서는 명령을 세그먼트로 쪼개고
//   래퍼를 벗긴 뒤, 앵커 없이 패턴을 찾는다.
//
// 설계 메모 — 따옴표 안은 언제 보나
//   공백이 든 따옴표 인자와 heredoc·here-string 본문은 사람이 읽는 텍스트(커밋 메시지 등)로 보고 뺀다.
//   셸이 그걸 코드로 받을 때만 남긴다 — sh -c "…", pwsh -Command "…", cmd /c "…"
//   (셸이 timeout·docker compose exec 뒤에 와도, .exe·경로가 붙어도), … | sh, bash <<EOF.
//   node -e·python -c 처럼 다른 언어로 감싼 명령은 보지 못한다.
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
// 코드를 받아 실행하는 것들. .exe·경로가 붙어도 알아본다.
const SHELLS = String.raw`(?:sh|bash|zsh|dash|ash|powershell|pwsh|cmd|iex|invoke-expression)(?:\.exe)?`;
// 명령어 자리에 셸이 있다. 첫 토큰이 아니어도(timeout·docker compose exec 뒤) 잡는다.
const SHELL = new RegExp(String.raw`(?:^|[\s\\/|&;(])${SHELLS}(?=[\s;|&)]|$)`, 'i');
// … | sh — 앞 명령의 출력을 셸이 실행한다.
const PIPE_SHELL = new RegExp(String.raw`\|\s*(?:[^\s|;&]*[\\/])?${SHELLS}(?=[\s;|&)]|$)`, 'i');
// "C:\Program Files\Git\bin\bash.exe" — 공백이 든 경로여도 셸로 알아보게 따옴표를 벗긴다.
const QUOTED_SHELL = new RegExp(String.raw`(["'])((?:[^"']*[\\/])?${SHELLS})\1`, 'gi');

/** 따옴표 안을 지운 문자열. 셸은 따옴표 밖에서만 찾는다 — 커밋 메시지 속 "bash -c"는 코드가 아니다. */
const outsideQuotes = (s) => s.replace(/(["'])[^"']*\1/g, ' ');

/** 세그먼트 앞의 래퍼를 전부 벗기고, 패턴 검사에 쓸 문자열로 만든다. */
function normalize(segment, codeMode) {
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
  s = s.replace(QUOTED_SHELL, '$2');

  if (codeMode || SHELL.test(outsideQuotes(s))) {
    // sh -c "..." 의 본문은 텍스트가 아니라 코드다. 따옴표만 벗기고 그대로 본다.
    return s.replace(/["']/g, ' ');
  }

  // 공백이 든 따옴표 인자는 사람이 읽는 텍스트로 본다 (커밋 메시지 등).
  // 공백 없는 따옴표는 셸처럼 따옴표만 벗긴다 (npx "prisma" migrate dev).
  // 따옴표는 왼쪽부터 차례로 짝짓는다 — "x" --body "…" 에서 x 뒤 따옴표와 --body 뒤 따옴표를 한 쌍으로 묶지 않게.
  return s.replace(/(["'])[^"']*\1/g, (q) => (/\s/.test(q) ? ' ' : q.slice(1, -1)));
}

function decompose(command) {
  let text = String(command);

  // heredoc·here-string 본문은 뺀다. 단 여는 줄이나 닫는 줄에 셸이 있으면
  // (bash <<EOF, cat <<EOF | sh, iex @'…'@) 본문은 코드라 남겨서 검사한다.
  const unlessRun = (label) => (m, ...rest) => {
    const at = rest.at(-2);
    const all = rest.at(-1);
    const eol = (i) => (all.indexOf('\n', i) + 1 || all.length + 1) - 1;
    const opened = all.slice(all.lastIndexOf('\n', at - 1) + 1, eol(at));
    const closed = all.slice(at + m.length, eol(at + m.length));
    return SHELL.test(outsideQuotes(`${opened} ${closed}`)) ? m : ` ${label} `;
  };
  // heredoc — <<EOF ... EOF, <<-'EOF' ... EOF
  text = text.replace(/<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1[\s\S]*?^[ \t]*\2[ \t]*$/gm, unlessRun('<<HEREDOC'));
  // PowerShell here-string — @'...'@ , @"..."@
  text = text.replace(/@(['"])[\s\S]*?\1@/g, unlessRun('HERESTRING'));
  // 줄이음(백슬래시·백틱)을 실제로 이어 붙인다
  text = text.replace(/[\\`]\r?\n/g, ' ');

  // … | sh 면 앞 명령이 내놓는 것이 코드다. 그 명령의 따옴표 안도 코드로 본다.
  const piped = PIPE_SHELL.test(outsideQuotes(text));
  return splitSegments(text)
    .map((seg) => normalize(seg, piped))
    .filter(Boolean);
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
