// project-command.mjs — 프로젝트가 harness.yaml에 정한 셸 명령(work.setup — worktree를 연 뒤 의존성 설치 등)을 셸로 돌린다.
// 설계상 셸이다(package.json scripts처럼 프로젝트가 쓴 명령줄). 우회 통로가 되지 않게(#32 리뷰):
//  · 명령을 인자로 받지 않는다 — 저장소 루트의 harness.yaml work.setup 원문을 스스로 읽어 그대로 돌린다(값을 끼워 넣을 자리가 없다).
//  · 들일 수 있는 파일은 work.mjs 하나(lint ㉔ — 다른 코어 파일이 이 이름을 언급하면 위반).
import { execSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseWork } from '../check-branch-record.mjs';

/** 저장소 루트 harness.yaml의 work.setup 원문(없으면 '') */
export function projectSetupCommand(root) { const hy = join(root, 'harness.yaml'); if (!existsSync(hy)) return ''; const w = parseWork(readFileSync(hy, 'utf8')); return String(w.values?.setup ?? '').trim(); }
/** work.setup을 cwd(새 worktree)에서 그대로 돌린다 — 인자를 더 받지 않는다 */
export function runProjectSetup(root, cwd) {
  if (arguments.length !== 2) throw new TypeError('runProjectSetup(root, cwd) — 명령을 인자로 받지 않는다(harness.yaml work.setup 원문만)');
  const cmd = projectSetupCommand(root); if (!cmd) return false;
  execSync(cmd, { cwd, stdio: 'inherit' }); return true;
}

if (process.argv[1] && /(^|[\\/])project-command\.mjs$/i.test(process.argv[1]) && process.argv.includes('--self-test')) {
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs'); const { tmpdir } = await import('node:os'); const fails = [];
  const t = mkdtempSync(join(tmpdir(), 'projcmd-'));
  try {
    writeFileSync(join(t, 'harness.yaml'), 'work:\n  setup: node -e "require(\'fs\').writeFileSync(\'setup-ran.txt\', \'1\')"\n');
    if (!/setup-ran/.test(projectSetupCommand(t))) fails.push('work.setup 원문을 못 읽음: ' + projectSetupCommand(t));
    if (!runProjectSetup(t, t) || !existsSync(join(t, 'setup-ran.txt'))) fails.push('work.setup을 돌리지 않음');
    let threw = false; try { runProjectSetup(t, t, 'echo x'); } catch { threw = true; } if (!threw) fails.push('명령 인자를 더 받음');
    writeFileSync(join(t, 'harness.yaml'), 'work:\n  base: main\n'); if (runProjectSetup(t, t) !== false) fails.push('setup 없는데 돌림');
  } catch (e) { fails.push('예외 ' + String(e.message).split('\n')[0]); }
  rmSync(t, { recursive: true, force: true });
  console.log(fails.length ? 'self-test FAIL: ' + fails.join(' · ') : 'self-test OK (work.setup 원문 · 실행 · 인자 거부 · 없으면 안 돌림)');
  process.exit(fails.length ? 1 : 0);
}
