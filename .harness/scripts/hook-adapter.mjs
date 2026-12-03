#!/usr/bin/env node
// hook-adapter.mjs — 런타임 훅 형식 어댑터 (ADR-261130-hook-standard). 판정은 코어 훅(.claude/hooks/guard-*.mjs)이 한다 — 이 파일은 형식만 바꾼다.
//   표준 판정 입력 = Claude PreToolUse JSON { tool_name: Write|Edit|Bash, tool_input: { file_path | command }, cwd }.
//   사용: node .harness/scripts/hook-adapter.mjs --runtime vscode|copilot|claude|<이름>   (stdin = 그 런타임의 도구 호출 JSON)
//   출력: 한 JSON 객체 { decision: allow|deny, reason, updatedInput?, permissionDecision, permissionDecisionReason, hookSpecificOutput } — 런타임마다 읽는 칸이 달라 함께 담는다
//         거부 = 종료 코드 2(+ stderr 사유) · 허용 = 0. 판정을 못 하면(입력이 JSON 아님 · 코어 훅 없음 · 코어 훅 오류) 거부(fail-closed)
//   받는 입력: snake_case(tool_name·tool_input — Claude · VS Code · 소문자 도구 이름 런타임) · camelCase(toolName·toolArgs — Copilot) · toolArgs가 JSON 문자열이어도
//   도구 이름: 읽기(read·view·grep…)는 판정하지 않는다 · 셸(Bash·bash·powershell·run_in_terminal) · 쓰기(Write·Edit·write·edit·create_file·replace_string_in_file·apply_patch …)
//              이름을 모르면 인자 모양으로(경로 + 내용 = 쓰기 · 명령만 = 셸). apply_patch는 본문의 *** Add/Update/Delete File · Move to 경로를 모두 판정
//   기록(끄기 HARNESS_HOOK_NOLOG=1): 거부·판정 실패는 <저장소>/.scratch/harness-hook.jsonl 한 줄(런타임 · 도구 · 사유) — 거부를 따르지 않는 런타임(VS Code Local 하네스)에서는 이것이 경보다
//   런타임별 실측(RFC-261130-runtime-neutral-enforcement §2 G · HarnessC): 입구는 거부를 지키는 것이 실측된 런타임에만 둔다(원칙 16 — Kilo Code는 거부는 지켰으나 Windows 확장의 콘솔 창 문제로 입구를 두지 않는다 · ADR-261130-remove-kilo-entry) · VS Code 내장 채팅 Local = 불리지만 거부 무시(기록만)
// 자기 검사: node .harness/scripts/hook-adapter.mjs --self-test
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { git as runGit, runResult } from './lib/run.mjs';   // 외부 명령은 셸 없이(lint ㉔ — child_process는 run.mjs만)
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const CORE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');   // 코어 훅이 있는 저장소(이 파일의 자리)
const GUARDS = { write: ['guard-scratch.mjs', 'guard-reference.mjs'], bash: ['guard-search.mjs', 'guard-scratch.mjs', 'guard-reference.mjs'] };
const READ_RE = /^(read|view|read_file|readfile|read_file_range|read_currently_open_file|glob|grep|grep_search|file_glob_search|file_search|semantic_search|codebase|ls|list|list_dir|view_subdirectory|view_repo_map|view_diff|fetch|webfetch|web_fetch|fetch_webpage|fetch_url_content|search_web|websearch|ask_user|question|task|todowrite|todoread|todo|think|get_errors|get_changed_files|skill|read_skill|request_rule|lsp)$/;
const SHELL_RE = /^(bash|powershell|shell|run_in_terminal|runinterminal|execute\/runinterminal|run_terminal_command|terminal)$/;
const WRITE_RE = /^(write|edit|multiedit|notebookedit|create|create_file|createfile|edit\/createfile|editfiles|edit\/editfiles|replace_string_in_file|multi_replace_string_in_file|insert_edit_into_file|str_replace|apply_patch|patch|create_new_file|edit_existing_file|single_find_and_replace|multi_edit|delete|delete_file)$/;
const CONTENT_KEYS = ['content', 'file_text', 'fileText', 'new_str', 'newString', 'new_string', 'old_str', 'oldString', 'old_string', 'edits', 'text', 'patch', 'input', 'replacements'];

/** 런타임 입력 → [{ claudeTool, input }] (판정할 것이 없으면 []). 반환 throw = 판정 불가 */
export function normalize(ev) {
  const name = String(ev.tool_name ?? ev.toolName ?? ev.tool ?? '');
  let args = ev.tool_input ?? ev.toolArgs ?? ev.args ?? {};
  if (typeof args === 'string') { try { args = JSON.parse(args); } catch { args = { _raw: args }; } }
  if (!args || typeof args !== 'object') args = {};
  const pick = (...ks) => { for (const k of ks) if (typeof args[k] === 'string' && args[k]) return args[k]; return ''; };
  const patchText = typeof args.input === 'string' ? args.input : typeof args.patch === 'string' ? args.patch : typeof args.patchText === 'string' ? args.patchText : '';
  const patchPaths = [...patchText.matchAll(/^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/gm)].map((m) => m[1].trim());
  const filePath = pick('file_path', 'filePath', 'path', 'filepath', 'uri', 'target_file') || patchPaths[0] || '';
  const command = pick('command', 'cmd', 'script');
  const n = name.toLowerCase();
  if (READ_RE.test(n)) return { name, args, calls: [] };
  // 셸 · 쓰기 도구인데 판정할 대상(명령 문자열 · 경로)을 못 뽑으면 판정 불가 → throw(본체가 fail-closed 거부). 낯선 키 · 배열 명령 · 한 겹 더 중첩된 입력이 허용되던 것
  if (SHELL_RE.test(n) && !command) throw new Error(`셸 도구(${name})인데 명령 문자열을 찾지 못함`);
  if (WRITE_RE.test(n) && !filePath) throw new Error(`쓰기 도구(${name})인데 대상 경로를 찾지 못함`);
  if (SHELL_RE.test(n) || (!WRITE_RE.test(n) && !filePath && command)) return { name, args, calls: command ? [{ claudeTool: 'Bash', input: { command } }] : [] };
  if ((WRITE_RE.test(n) || CONTENT_KEYS.some((k) => k in args)) && filePath) {
    const tool = /create|write|add/.test(n) ? 'Write' : 'Edit';
    return { name, args, calls: (patchPaths.length > 1 ? patchPaths : [filePath]).map((p) => ({ claudeTool: tool, input: { file_path: p } })) };
  }
  return { name, args, calls: [] };
}

/** 코어 훅으로 판정. 반환 { deny, reason, updatedInput } */
export function judge(calls, cwd) {
  let updatedInput;
  for (const c of calls) for (const g of GUARDS[c.claudeTool === 'Bash' ? 'bash' : 'write']) {
    const p = join(CORE_ROOT, '.claude', 'hooks', g);
    if (!existsSync(p)) return { deny: true, reason: `[harness] 판정 훅이 없다(.claude/hooks/${g}) — fail-closed` };
    const input = c.claudeTool === 'Bash' && updatedInput?.command ? { command: updatedInput.command } : c.input;
    const r = runResult(process.execPath, [p], { cwd, input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: c.claudeTool, tool_input: input, cwd }), timeout: 10000 });
    if (r.error || (r.status !== 0 && !r.stdout)) return { deny: true, reason: `[harness] 판정 실패(${g}${r.error ? ' ' + r.error.code : ' exit ' + r.status}) — fail-closed` };
    let out = {}; try { out = JSON.parse(r.stdout || '{}'); } catch { /* 출력 없음 = 결정 없음 */ }
    const o = out.hookSpecificOutput || {};
    if (o.permissionDecision === 'deny') return { deny: true, reason: o.permissionDecisionReason || g };
    if (o.permissionDecision === 'ask') return { deny: true, reason: `${o.permissionDecisionReason || g} — 사람 확인이 필요한 쓰기: 사람이 직접 한다` };
    if (o.updatedInput) updatedInput = { ...(updatedInput || {}), ...o.updatedInput };
  }
  return { deny: false, updatedInput };
}

function repoRoot(cwd) { try { return runGit(cwd, ['rev-parse', '--show-toplevel'], { quiet: true }); } catch { return cwd; } }

/** 결과 → 출력 객체(한 객체에 런타임별 칸) */
export function render(verdict) {
  if (!verdict.deny) return verdict.updatedInput ? { decision: 'allow', updatedInput: verdict.updatedInput, hookSpecificOutput: { hookEventName: 'PreToolUse', updatedInput: verdict.updatedInput } } : {};
  const reason = verdict.reason;
  return { decision: 'deny', reason, permissionDecision: 'deny', permissionDecisionReason: reason, hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } };
}

if (process.argv.includes('--self-test')) {
  const { spawnSync } = await import('./lib/selftest-shell.mjs');   // self-test 전용 child_process(lint ㉔ — 본체는 lib/run.mjs만)
  // 이 저장소 루트에서 판정만 한다(파일을 만들지 않는다). guard-scratch 규칙: 루트 임시 이름·docs/ 새 폴더 거부 · .scratch/·기존 파일 허용
  const R = CORE_ROOT; const A = (p) => join(R, p);
  const patch = (...l) => ['*** Begin Patch', ...l, '*** End Patch'].join('\n');
  const cases = [
    ['claude Write 임시 이름', { tool_name: 'Write', tool_input: { file_path: '.tmp-x.log', content: 'x' } }, 'deny'],
    ['claude Edit 기존 파일', { tool_name: 'Edit', tool_input: { file_path: 'README.md', old_string: 'a', new_string: 'b' } }, 'allow'],
    ['vscode create_file 절대 경로 docs 새 폴더', { hook_event_name: 'PreToolUse', tool_name: 'create_file', tool_input: { filePath: A('docs/prompts/a.md'), content: 'x' } }, 'deny'],
    ['vscode create_file .scratch', { tool_name: 'create_file', tool_input: { filePath: A('.scratch/261130-t/a.md'), content: 'x' } }, 'allow'],
    ['vscode apply_patch 둘째 파일만 위반', { tool_name: 'apply_patch', tool_input: { input: patch(`*** Update File: ${A('README.md')}`, '@@', '-a', '+b', `*** Add File: ${A('.tmp-y.log')}`, '+x') } }, 'deny'],
    ['vscode read_file은 판정 안 함', { tool_name: 'read_file', tool_input: { filePath: A('.tmp-z.log') } }, 'allow'],
    ['vscode run_in_terminal 리다이렉션 임시 이름', { tool_name: 'run_in_terminal', tool_input: { command: 'echo x > .tmp-q.log' } }, 'deny'],
    ['copilot camel create (toolArgs 문자열)', { toolName: 'create', toolArgs: JSON.stringify({ path: '.tmp-c.log', file_text: 'x' }) }, 'deny'],
    ['copilot camel bash 허용', { toolName: 'bash', toolArgs: { command: 'git status' } }, 'allow'],
    ['copilot camel bash force push 거부(O58)', { toolName: 'bash', toolArgs: { command: 'git push --force origin main' } }, 'deny'],
    ['vscode run_in_terminal force-with-lease 거부(O58)', { tool_name: 'run_in_terminal', tool_input: { command: 'git push --force-with-lease' } }, 'deny'],
    ['vscode run_in_terminal 일반 push 허용', { tool_name: 'run_in_terminal', tool_input: { command: 'git push --dry-run origin rep/x' } }, 'allow'],
    ['소문자 write .scratch 허용', { tool_name: 'write', tool_input: { filePath: A('.scratch/261130-t/k.md'), content: 'x' } }, 'allow'],
    ['소문자 edit docs 새 폴더', { tool_name: 'edit', tool_input: { filePath: A('docs/notes/k.md'), oldString: 'a', newString: 'b' } }, 'deny'],
    ['소문자 bash grep -r 재작성', { tool_name: 'bash', tool_input: { command: 'grep -rn foo .' } }, 'allow+rewrite'],
    ['모르는 도구 · 경로+내용 = 쓰기', { tool_name: 'mystery', tool_input: { filePath: '.tmp-m.log', content: 'x' } }, 'deny'],
    ['모르는 도구 · 경로만 = 판정 안 함', { tool_name: 'mystery', tool_input: { filePath: '.tmp-m.log' } }, 'allow'],
  ];
  let fail = 0;
  for (const [label, ev, want] of cases) {
    const v = judge(normalize(ev).calls, R); const o = render(v);
    const got = v.deny ? 'deny' : v.updatedInput?.command && /--exclude-dir=\.worktrees/.test(v.updatedInput.command) ? 'allow+rewrite' : 'allow';
    const shape = !v.deny || (o.permissionDecision === 'deny' && o.hookSpecificOutput.permissionDecision === 'deny' && o.decision === 'deny');
    if (got !== want || !shape) { fail++; console.error(`FAIL ${label}: want ${want} got ${got}`, JSON.stringify(o).slice(0, 200)); }
  }
  // 입력 깨짐 · 코어 훅 없음 → 거부(프로세스로)
  const env = { ...process.env, HARNESS_HOOK_NOLOG: '1' };
  const bad = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--runtime', 'vscode'], { cwd: R, input: 'not json', encoding: 'utf8', env });
  if (bad.status !== 2 || !/fail-closed/.test(bad.stdout)) { fail++; console.error('FAIL 깨진 입력이 거부되지 않음', bad.status, bad.stdout); }
  // 판정 불가 입력 — 빈 입력 · 공백 · {} · 도구 이름 없음 · 빈 도구 이름 · 배열 · null · 숫자(전에는 빈 입력과 {}가 허용 0이었다)
  const undecidable = [['빈 입력', ''], ['공백만', '  \n'], ['{}', '{}'], ['도구 이름 없음', JSON.stringify({ tool_input: { file_path: '.tmp-x.log', content: 'x' } })], ['빈 도구 이름', JSON.stringify({ tool_name: ' ', tool_input: {} })], ['배열', '[]'], ['null', 'null'], ['숫자', '1'],
    // 쓰기 · 셸 도구인데 대상을 못 뽑음(리뷰 P1 — 낯선 경로 키 · tool_input 없음 · 낯선 명령 키 · 명령 배열 · 한 겹 더 중첩) · 도구 이름 키 중복(P2)
    ['Write 낯선 경로 키', JSON.stringify({ tool_name: 'Write', tool_input: { fsPath: '.tmp-x.log', content: 'x' } })], ['Write 입력 없음', JSON.stringify({ tool_name: 'Write' })],
    ['Bash 낯선 명령 키', JSON.stringify({ tool_name: 'Bash', tool_input: { commandLine: 'echo x > .tmp-q.log' } })], ['Bash 명령 배열', JSON.stringify({ tool_name: 'Bash', tool_input: { command: ['echo', 'x'] } })],
    ['한 겹 더 중첩', JSON.stringify({ tool_name: 'Write', tool_input: { tool_input: { file_path: '.tmp-x.log', content: 'x' } } })],
    ['도구 이름 키 중복', '{"tool_name":"Write","tool_name":"Read","tool_input":{"file_path":".tmp-x.log","content":"x"}}']];
  // BOM 하나 붙은 정상 입력은 내용대로 판정(셸이 BOM을 붙이는 런타임)
  { const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--runtime', 'vscode'], { cwd: R, input: '\uFEFF' + JSON.stringify({ tool_name: 'bash', tool_input: { command: 'git status' } }), encoding: 'utf8', env });
    if (r.status !== 0) { fail++; console.error('FAIL BOM 앞 정상 입력이 허용되지 않음', r.status, r.stdout); } }
  for (const [label, input] of undecidable) {
    const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--runtime', 'vscode'], { cwd: R, input, encoding: 'utf8', env });
    let o = {}; try { o = JSON.parse(r.stdout); } catch { /* */ }
    if (r.status !== 2 || o.permissionDecision !== 'deny' || !/fail-closed/.test(o.permissionDecisionReason || '')) { fail++; console.error(`FAIL 판정 불가 입력이 거부되지 않음(${label})`, r.status, r.stdout); }
  }
  const ok = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--runtime', 'claude'], { cwd: R, input: JSON.stringify({ tool_name: 'bash', tool_input: { command: 'git status' }, cwd: R }), encoding: 'utf8', env });
  if (ok.status !== 0) { fail++; console.error('FAIL 허용 종료 코드', ok.status, ok.stdout, ok.stderr); }
  const missing = judge([{ claudeTool: 'Write', input: { file_path: '.scratch/a.md' } }], R); GUARDS.write.push('guard-없음.mjs'); const m2 = judge([{ claudeTool: 'Write', input: { file_path: '.scratch/a.md' } }], R); GUARDS.write.pop();
  if (missing.deny || !m2.deny || !/판정 훅이 없다/.test(m2.reason)) { fail++; console.error('FAIL 코어 훅 없음 → 거부'); }
  console.log(fail ? `self-test FAIL (${fail})` : `self-test OK (형식 ${cases.length} — claude·vscode(절대 경로·apply_patch 다중)·copilot(camel·문자열 인자)·소문자 도구 이름 · 읽기 무판정 · 모르는 도구 · 깨진·빈 입력·{}·도구 이름 없음·대상 없는 쓰기·셸·도구 이름 중복·코어 훅 없음 fail-closed · BOM · 종료 코드)`);
  process.exit(fail ? 1 : 0);
}

// 본체
let raw = ''; try { raw = readFileSync(0, 'utf8').replace(/^\uFEFF/, ''); } catch { /* */ }   // 앞 BOM 하나만 벗긴다(BOM을 붙이는 셸 · 내용 판정은 그대로)
const runtime = process.argv.includes('--runtime') ? process.argv[process.argv.indexOf('--runtime') + 1] : '?';
let ev = null; try { ev = JSON.parse(raw); } catch { /* 아래에서 거부 */ }
// 도구 이름 키가 두 번 이상이면 JSON.parse는 뒤를 고르지만 런타임은 앞을 고를 수 있다 — 판정과 실행이 다른 도구를 볼 수 있어 판정 불가
const dupTool = ['tool_name', 'toolName'].some((k) => (raw.match(new RegExp(`(?<!\\\\)"${k}"\\s*:`, 'g')) || []).length > 1);
const isObj = ev !== null && typeof ev === 'object' && !Array.isArray(ev);
const cwd = (isObj && (ev.cwd || (Array.isArray(ev.workspace_roots) && ev.workspace_roots[0]))) || process.cwd();
let verdict; let name = '';
// 판정 불가는 거부(ADR-261130-hook-standard) — 빈 입력 · JSON 아님 · 객체 아님 · 도구 이름 없음. 빈 입력과 {}를 허용하던 fail-open을 막는다
if (!raw.trim()) verdict = { deny: true, reason: '[harness] 입력이 비었다 — 도구 호출을 알 수 없어 fail-closed' };
else if (ev === null && raw.trim() !== 'null') verdict = { deny: true, reason: '[harness] 입력이 JSON이 아니다 — 형식이 바뀌었을 수 있어 fail-closed' };
else if (!isObj) verdict = { deny: true, reason: '[harness] 입력이 JSON 객체가 아니다 — fail-closed' };
else if (dupTool) verdict = { deny: true, reason: '[harness] 도구 이름 키가 두 번 이상 — 어느 도구인지 정할 수 없어 fail-closed' };
else if (!String(ev.tool_name ?? ev.toolName ?? ev.tool ?? '').trim()) verdict = { deny: true, reason: '[harness] 도구 이름이 없다(tool_name · toolName · tool) — 판정할 수 없어 fail-closed' };
else { try { const n = normalize(ev); name = n.name; verdict = judge(n.calls, cwd); } catch (e) { verdict = { deny: true, reason: `[harness] 판정 실패(${e.message}) — fail-closed` }; } }
if (verdict.deny) {
  if (!process.env.HARNESS_HOOK_NOLOG) try { const root = repoRoot(cwd); mkdirSync(join(root, '.scratch'), { recursive: true }); appendFileSync(join(root, '.scratch', 'harness-hook.jsonl'), JSON.stringify({ at: new Date().toISOString(), runtime, tool: name, reason: verdict.reason }) + '\n'); } catch { /* 기록 실패는 판정에 영향 없음 */ }
  process.stdout.write(JSON.stringify(render(verdict)));
  process.stderr.write(verdict.reason);
  process.exit(2);
}
process.stdout.write(JSON.stringify(render(verdict)));
