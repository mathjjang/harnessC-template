// gates.mjs — 게이트 자신의 상태(ADR-261130-runtime-neutral-gates). harness-status(세션 카드) · work.mjs(start·finish)가 공유한다.
//   G0 pre-commit이 켜져 있는가 — core.hooksPath가 .harness/scripts/git-hooks를 가리키지 않으면 게이트 없이 커밋된다(README의 손 설정 한 줄뿐이라 새 PC·새 clone에서 빠진다).
// 자기 검사: harness-status.mjs --self-test (G0 3건)
import { execSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

/** pre-commit이 꺼져 있으면 경고 한 줄, 켜져 있거나 게이트 파일이 없는 저장소(git 밖 포함)면 '' */
export function hooksPathNote(root) {
  if (!existsSync(join(root, '.harness', 'scripts', 'git-hooks', 'pre-commit'))) return '';
  try { execSync('git rev-parse --git-dir', { cwd: root, stdio: 'ignore' }); } catch { return ''; }
  let hp = ''; try { hp = execSync('git config --get core.hooksPath', { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().replace(/\\/g, '/'); } catch { /* 미설정 */ }
  return /(^|\/)\.harness\/scripts\/git-hooks\/?$/.test(hp) ? '' : `⚠ pre-commit 꺼짐(core.hooksPath ${hp || '미설정'}) — 게이트 없이 커밋된다. git config core.hooksPath .harness/scripts/git-hooks`;
}
