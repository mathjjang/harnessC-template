// gates.mjs — 게이트 자신의 상태(ADR-261130-runtime-neutral-gates). harness-status(세션 카드) · work.mjs(start·finish)가 공유한다.
//   G0 pre-commit이 켜져 있는가 — core.hooksPath가 .harness/scripts/git-hooks를 가리키지 않으면 게이트 없이 커밋된다(README의 손 설정 한 줄뿐이라 새 PC·새 clone에서 빠진다).
// 자기 검사: harness-status.mjs --self-test (G0 3건)
import { existsSync } from 'node:fs';
import { git as runGit } from './run.mjs';   // 외부 명령은 셸 없이(lint ㉔ — child_process는 run.mjs만)
import { join } from 'node:path';

/** pre-commit이 꺼져 있으면 경고 한 줄, 켜져 있거나 게이트 파일이 없는 저장소(git 밖 포함)면 '' */
export function hooksPathNote(root) {
  if (!existsSync(join(root, '.harness', 'scripts', 'git-hooks', 'pre-commit'))) return '';
  try { runGit(root, ['rev-parse', '--git-dir'], { quiet: true }); } catch { return ''; }
  let hp = ''; try { hp = runGit(root, ['config', '--get', 'core.hooksPath'], { quiet: true }).replace(/\\/g, '/'); } catch { /* 미설정 */ }
  return /(^|\/)\.harness\/scripts\/git-hooks\/?$/.test(hp) ? '' : `⚠ pre-commit 꺼짐(core.hooksPath ${hp || '미설정'}) — 게이트 없이 커밋된다. git config core.hooksPath .harness/scripts/git-hooks`;
}
