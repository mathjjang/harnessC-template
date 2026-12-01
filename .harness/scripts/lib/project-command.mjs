// project-command.mjs — 프로젝트가 harness.yaml에 정한 셸 명령(work.setup — worktree를 연 뒤 의존성 설치 등)을 셸로 돌린다.
// 설계상 셸이다(package.json scripts처럼 프로젝트가 쓴 명령줄). 하네스가 값을 끼워 넣지 않는다 — 명령 원문 그대로, 작업 폴더만 정한다.
// lint ㉔(구조 게이트)의 예외 — 카탈로그 run.mjs child_process_allow에 적혀 있다. 다른 용도로 쓰지 않는다.
import { execSync } from 'node:child_process';
/** harness.yaml work.setup 같은 프로젝트 명령을 cwd에서 그대로 돌린다(출력은 사람에게) */
export function runProjectCommand(command, cwd) { if (typeof command !== 'string' || !command.trim()) return; execSync(command, { cwd, stdio: 'inherit' }); }
