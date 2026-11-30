// harness-guard.js — spike: Kilo(OpenCode) 플러그인. 모든 도구 호출 직전에 하네스 판정 어댑터를 부르고, 거부면 예외를 던져 도구 실행을 막는다.
//   판정 어댑터: HARNESS_ADAPTER(코어 훅 .claude/hooks/guard-*.mjs를 Claude 형식으로 부른다 · 거부 = 종료 코드 2)
//   판정 실패(어댑터 없음·오류)도 막는다(fail-closed). 기록: <작업 폴더>/.scratch/kilo-hook.jsonl (어댑터가 쓴다)
import { spawnSync } from 'node:child_process';

export const HarnessGuard = async ({ directory, worktree }) => {
  const root = worktree || directory;
  const adapter = process.env.HARNESS_ADAPTER;
  return {
    'tool.execute.before': async (input, output) => {
      if (!adapter) throw new Error('[harness] 판정 어댑터(HARNESS_ADAPTER)가 없다 — fail-closed');
      const r = spawnSync(process.env.HARNESS_NODE || 'node', [adapter], {
        cwd: root,
        env: { ...process.env, HARNESS_ROOT: root, HARNESS_HOOK_LOG: 'kilo-hook.jsonl' },
        input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: input.tool, tool_input: output.args, cwd: root, session_id: input.sessionID }),
        encoding: 'utf8',
        timeout: 10000,
      });
      if (r.error) throw new Error(`[harness] 판정 실패(${r.error.code}) — fail-closed`);
      if (r.status === 0) return;
      let reason = (r.stderr || '').trim();
      try { reason = JSON.parse(r.stdout || '{}').permissionDecisionReason || reason; } catch { /* stderr 사유 */ }
      throw new Error(reason || `[harness] 거부(exit ${r.status})`);
    },
  };
};
