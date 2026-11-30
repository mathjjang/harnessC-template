#!/usr/bin/env node
// harness-mcp.mjs — spike: 훅 없는 런타임(Continue 등)용 MCP 서버. 쓰기·셸 도구를 제공하고, 실행 전에 코어 훅(.claude/hooks/guard-*.mjs)을
// Claude PreToolUse 형식 입력으로 그대로 불러 판정한다 — 판정 코드는 하나, 입구만 다르다.
//   사용: node harness-mcp.mjs --root <저장소>      (stdio · 줄 단위 JSON-RPC 2.0 · 의존성 없음)
//   도구: harness_write_file{path,content} · harness_replace{path,old_string,new_string} · harness_run_command{command}
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { createInterface } from 'node:readline';

const ai = process.argv.indexOf('--root');
const ROOT = resolve(ai > 0 ? process.argv[ai + 1] : process.cwd());
const HOOKS = { write: ['guard-scratch.mjs', 'guard-reference.mjs'], bash: ['guard-search.mjs', 'guard-scratch.mjs', 'guard-reference.mjs'] };

/** 코어 훅을 Claude 형식으로 부른다. 반환 { deny, reason, input } — guard-search의 명령 재작성(updatedInput)도 받는다 */
function judge(kind, toolName, toolInput) {
  let input = toolInput;
  for (const h of HOOKS[kind]) {
    const p = resolve(ROOT, '.claude/hooks', h);
    if (!existsSync(p)) continue;
    const r = spawnSync(process.execPath, [p], { cwd: ROOT, input: JSON.stringify({ tool_name: toolName, tool_input: input, cwd: ROOT, hook_event_name: 'PreToolUse' }), encoding: 'utf8', timeout: 10000 });
    if (r.status !== 0 && r.status !== null && !r.stdout) return { deny: true, reason: `[harness-mcp] 판정 실패(${h} exit ${r.status}) — fail-closed` };
    if (r.error) return { deny: true, reason: `[harness-mcp] 판정 실패(${h}: ${r.error.code}) — fail-closed` };
    let out = {}; try { out = JSON.parse(r.stdout || '{}'); } catch { /* 출력 없음 = 허용 */ }
    const o = out.hookSpecificOutput || {};
    if (o.permissionDecision === 'deny') return { deny: true, reason: o.permissionDecisionReason || h };
    if (o.permissionDecision === 'ask') return { deny: true, reason: `${o.permissionDecisionReason || h} — 사람 확인이 필요한 쓰기: MCP에서는 거부(사람이 직접)` };
    if (o.updatedInput) input = { ...input, ...o.updatedInput };
  }
  return { deny: false, input };
}

const abs = (p) => (isAbsolute(p) ? p : resolve(ROOT, p));
const TOOLS = [
  { name: 'harness_write_file', description: '파일을 새로 만들거나 덮어쓴다(하네스 규칙 판정 뒤). 경로는 저장소 기준 상대 경로.', inputSchema: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] } },
  { name: 'harness_replace', description: '파일에서 old_string 한 곳을 new_string으로 바꾼다(하네스 규칙 판정 뒤). old_string은 유일해야 한다.', inputSchema: { type: 'object', properties: { path: { type: 'string' }, old_string: { type: 'string' }, new_string: { type: 'string' } }, required: ['path', 'old_string', 'new_string'] } },
  { name: 'harness_run_command', description: '저장소 루트에서 셸 명령을 실행한다(하네스 규칙 판정 뒤 · bash).', inputSchema: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] } },
];

function call(name, a) {
  if (name === 'harness_write_file') {
    const j = judge('write', 'Write', { file_path: a.path, content: a.content });
    if (j.deny) return err(j.reason);
    mkdirSync(dirname(abs(a.path)), { recursive: true }); writeFileSync(abs(a.path), a.content, 'utf8');
    return ok(`썼다: ${a.path}`);
  }
  if (name === 'harness_replace') {
    const j = judge('write', 'Edit', { file_path: a.path, old_string: a.old_string, new_string: a.new_string });
    if (j.deny) return err(j.reason);
    const t = readFileSync(abs(a.path), 'utf8'); const n = t.split(a.old_string).length - 1;
    if (n !== 1) return err(`old_string이 ${n}곳 — 유일해야 한다`);
    writeFileSync(abs(a.path), t.replace(a.old_string, () => a.new_string), 'utf8');
    return ok(`고쳤다: ${a.path}`);
  }
  if (name === 'harness_run_command') {
    const j = judge('bash', 'Bash', { command: a.command });
    if (j.deny) return err(j.reason);
    const r = spawnSync('bash', ['-c', j.input.command], { cwd: ROOT, encoding: 'utf8', timeout: 120000 });
    return ok(`exit ${r.status}\n${(r.stdout || '').slice(-20000)}${r.stderr ? `\n[stderr]\n${r.stderr.slice(-5000)}` : ''}${j.input.command !== a.command ? `\n[harness] 명령을 고쳐 실행: ${j.input.command}` : ''}`);
  }
  return err(`모르는 도구: ${name}`);
}
const ok = (text) => ({ content: [{ type: 'text', text }] });
const err = (text) => ({ content: [{ type: 'text', text: `거부: ${text}` }], isError: true });

const send = (m) => process.stdout.write(JSON.stringify(m) + '\n');
createInterface({ input: process.stdin }).on('line', (line) => {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.id === undefined) return;   // 알림(notifications/initialized 등)
  if (m.method === 'initialize') return send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: m.params?.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'harness', version: '0.0.1-spike' } } });
  if (m.method === 'tools/list') return send({ jsonrpc: '2.0', id: m.id, result: { tools: TOOLS } });
  if (m.method === 'tools/call') { let r; try { r = call(m.params.name, m.params.arguments || {}); } catch (e) { r = err(e.message); } return send({ jsonrpc: '2.0', id: m.id, result: r }); }
  if (m.method === 'ping') return send({ jsonrpc: '2.0', id: m.id, result: {} });
  send({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: `method not found: ${m.method}` } });
});
