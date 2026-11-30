// harness-guard.js — Kilo Code(OpenCode 기반) 입구 (하네스C 코어 · ADR-261130-hook-standard). 손으로 고치지 않는다 — 템플릿에서 고치고 sync-core.
//   모든 도구 호출 직전(tool.execute.before)에 형식 어댑터(.harness/scripts/hook-adapter.mjs --runtime kilo)를 부른다.
//   거부(종료 코드 2)면 예외를 던져 도구를 실행하지 않는다 — Kilo는 이 거부를 지킨다(쓰기·편집·터미널·하위 에이전트, 실측 Kilo 7.8.40).
//   판정을 못 하면(어댑터 없음 · 오류 · 시간 초과) 막는다(fail-closed). 명령 재작성(셸 검색 제외 폴더)은 args에 반영한다.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

export const HarnessGuard = async ({ directory, worktree }) => {
  const root = worktree || directory;
  const adapter = join(root, '.harness', 'scripts', 'hook-adapter.mjs');
  return {
    'tool.execute.before': async (input, output) => {
      if (!existsSync(adapter)) throw new Error('[harness] 형식 어댑터가 없다(.harness/scripts/hook-adapter.mjs) — fail-closed');
      const r = spawnSync('node', [adapter, '--runtime', 'kilo'], {
        cwd: root,
        input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: input.tool, tool_input: output.args, cwd: root, session_id: input.sessionID }),
        encoding: 'utf8',
        timeout: 15000,
      });
      if (r.error) throw new Error(`[harness] 판정 실패(${r.error.code}) — fail-closed`);
      let out = {}; try { out = JSON.parse(r.stdout || '{}'); } catch { /* 아래에서 종료 코드로 */ }
      if (r.status !== 0) throw new Error(out.reason || (r.stderr || '').trim() || `[harness] 거부(exit ${r.status})`);
      if (out.updatedInput && output.args && typeof output.args === 'object') Object.assign(output.args, out.updatedInput);
    },
  };
};
