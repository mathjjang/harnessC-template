#!/usr/bin/env node
// vscode-hook.mjs — spike: VS Code 채팅(Copilot·Local 하네스) preToolUse 어댑터. 코어 훅(.claude/hooks/guard-*.mjs)을 Claude 형식 입력으로 불러 판정한다.
//   등록: .github/hooks/harness.json  { version: 1, hooks: { preToolUse: [{ type: command, command: "node .harness/scripts/vscode-hook.mjs" }] } }
//   받는 입력: camelCase(preToolUse — toolName·toolArgs) · snake_case(PreToolUse 별칭 — tool_name·tool_input) 둘 다
//   거부: stdout {permissionDecision:"deny", permissionDecisionReason} + exit 2 (Copilot·Local·Claude 모두 exit 2 = 거부)
//   허용: stdout {} · exit 0
//   기록: .scratch/vscode-hook.jsonl — 받은 도구 이름·인자 키·판정(실측용 · 인자 값은 앞 200자만)
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(process.env.HARNESS_ROOT || process.cwd());
const LOG = resolve(ROOT, '.scratch', process.env.HARNESS_HOOK_LOG || 'vscode-hook.jsonl');
const HOOKS = { write: ['guard-scratch.mjs', 'guard-reference.mjs'], bash: ['guard-scratch.mjs', 'guard-reference.mjs'] };

let raw = ''; try { raw = readFileSync(0, 'utf8'); } catch { /* */ }
let ev = {}; let badInput = false; try { ev = JSON.parse(raw || '{}'); } catch { ev = {}; badInput = true; }
const name = String(ev.tool_name ?? ev.toolName ?? '');
let args = ev.tool_input ?? ev.toolArgs ?? {};
if (typeof args === 'string') { try { args = JSON.parse(args); } catch { args = { _raw: args }; } }
if (!args || typeof args !== 'object') args = {};

const pick = (...ks) => { for (const k of ks) if (typeof args[k] === 'string' && args[k]) return args[k]; return ''; };
// apply_patch: 본문의 "*** Add File: <경로>" · "*** Update File:" · "*** Delete File:" · "*** Move to:" 줄에서 대상 경로를 모두 뽑는다
const patchText = typeof args.input === 'string' ? args.input : typeof args.patch === 'string' ? args.patch : '';
const patchPaths = [...patchText.matchAll(/^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/gm)].map((m) => m[1].trim());
const filePath = pick('file_path', 'filePath', 'path', 'filepath', 'uri') || patchPaths[0] || '';
const command = pick('command', 'cmd', 'script');

// 도구 이름 → 코어 판정 종류. 이름을 모르면 인자 모양으로 (경로+내용 = 쓰기 · 명령 = 셸)
const n = name.toLowerCase();
const READ_RE = /^(view|read|read_file|readfile|read\/readfile|glob|grep|ls|list_dir|listdirectory|file_search|grep_search|semantic_search|codebase|fetch|web_fetch|fetch_webpage|ask_user|task|todo|think|get_errors|get_changed_files)$/;
const WRITE_RE = /^(write|create|createfile|create_file|edit\/createfile|edit|editfiles|edit\/editfiles|replace_string_in_file|multi_replace_string_in_file|multiedit|str_replace|apply_patch|insert_edit_into_file|notebookedit|delete|delete_file)$/;
const SHELL_RE = /^(bash|powershell|shell|runinterminal|run_in_terminal|execute\/runinterminal|terminal)$/;
const CONTENT_KEYS = ['content', 'file_text', 'fileText', 'new_str', 'newString', 'new_string', 'old_str', 'oldString', 'edits', 'text', 'patch', 'input'];
let kind = null; let claudeTool = null; let input = null;
if (READ_RE.test(n)) kind = null;
else if (SHELL_RE.test(n) || (!WRITE_RE.test(n) && !filePath && command)) { kind = 'bash'; claudeTool = 'Bash'; input = { command }; }
else if ((WRITE_RE.test(n) || CONTENT_KEYS.some((k) => k in args)) && filePath) { kind = 'write'; claudeTool = /create|write/.test(n) ? 'Write' : 'Edit'; input = { file_path: filePath }; }

function judge() {
  // 시험 전용 카나리아 — 모델이 모르는 규칙. VS Code가 훅의 거부를 실제로 따르는지 보려는 것(spike 사본에만)
  if (process.env.HARNESS_CANARY && JSON.stringify(args).includes(process.env.HARNESS_CANARY)) return '[canary] 시험 규칙으로 거부';
  if (!kind) return null;
  const inputs = kind === 'write' && patchPaths.length > 1 ? patchPaths.map((p) => ({ file_path: p })) : [input];
  for (const one of inputs) for (const h of HOOKS[kind]) {
    const p = resolve(ROOT, '.claude/hooks', h);
    if (!existsSync(p)) return `[harness] 판정 훅이 없다(${h}) — fail-closed`;
    const r = spawnSync(process.execPath, [p], { cwd: ROOT, input: JSON.stringify({ tool_name: claudeTool, tool_input: one, cwd: ev.cwd || ROOT, hook_event_name: 'PreToolUse' }), encoding: 'utf8', timeout: 8000 });
    if (r.error || (r.status !== 0 && !r.stdout)) return `[harness] 판정 실패(${h}) — fail-closed`;
    let out = {}; try { out = JSON.parse(r.stdout || '{}'); } catch { /* 출력 없음 = 허용 */ }
    const o = out.hookSpecificOutput || {};
    if (o.permissionDecision === 'deny') return o.permissionDecisionReason || h;
    if (o.permissionDecision === 'ask') return `${o.permissionDecisionReason || h} — 사람 확인이 필요한 쓰기: 사람이 직접`;
  }
  return null;
}

const verdict = badInput ? '입력이 JSON이 아니다 — 형식이 바뀌었을 수 있어 fail-closed' : judge();
const reason = verdict ? `[harness] ${verdict}` : null;
try {
  mkdirSync(dirname(LOG), { recursive: true });
  const brief = Object.fromEntries(Object.entries(args).map(([k, v]) => [k, typeof v === 'string' ? v.slice(0, 200) : typeof v]));
  appendFileSync(LOG, JSON.stringify({ at: new Date().toISOString(), event: ev.hook_event_name || (ev.toolName !== undefined ? 'preToolUse(camel)' : '?'), keys: Object.keys(ev), tool: name, argsType: typeof (ev.tool_input ?? ev.toolArgs), args: brief, kind, decision: reason ? 'deny' : 'allow', reason }) + '\n');
} catch { /* 기록 실패는 판정에 영향 없음 */ }

if (reason) {
  // 한 객체에 두 형식: Copilot(최상위) + Local·Claude(hookSpecificOutput). 객체 두 개를 쓰면 JSON이 깨져 무시된다
  process.stdout.write(JSON.stringify({ permissionDecision: 'deny', permissionDecisionReason: reason, decision: 'block', reason, hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } }));
  process.stderr.write(reason);
  process.exit(2);
}
process.stdout.write('{}');
