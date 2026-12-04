#!/usr/bin/env node
// check-session-log.mjs — Stop 훅. 오늘 커밋·수정이 닿은 기록 폴더(docs/<자리>/<ID>/ — lib/records.mjs)의 세션 로그에 오늘자 행이 없으면 경고한다.
// 로그 자리: 폴더의 session-log.md(standard FDR) 또는 본문 안 "## 세션 로그" 표(lite fdr.md · rfc.md). 둘 다 없는 기록(HO·MTG)은 검사하지 않는다.
// 차단하지 않는다(exit 0 + systemMessage). 강제 등급: report.
import { existsSync, readFileSync } from 'node:fs';
import { localDate } from './lib/dates.mjs';   // 날짜는 로컬로 한 곳에서(실증 O53)
import { git as runGit, gitPaths } from './lib/run.mjs';   // 외부 명령은 셸 없이(lint ㉔ — child_process는 run.mjs만)
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RECORD_PATH_RE } from './lib/records.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const today = localDate();

export function findMissing(root, changedPaths, date = today, exists = existsSync, read = (p) => readFileSync(p, 'utf8')) {
  const touched = new Set();
  for (const p of changedPaths) { const m = p.replace(/\\/g, '/').match(RECORD_PATH_RE); if (m && !m[2].endsWith('.md')) touched.add(`${m[1]}/${m[2]}`); }
  const missing = [];
  for (const d of touched) {
    const candidates = [join(root, d, 'session-log.md'), join(root, d, 'fdr.md'), join(root, d, 'rfc.md')].filter(exists);
    if (!candidates.length) continue;
    const text = read(candidates[0]);
    const section = candidates[0].endsWith('session-log.md') ? text : (text.split(/^## 세션 로그[^\n]*$/m)[1] || '');
    if (!section.includes(`| ${date} `)) missing.push(d);
  }
  return missing;
}

const DIRECT = !!process.argv[1] && /check-session-log\.mjs$/.test(process.argv[1]);   // 직접 실행일 때만 self-test·훅 본체 — 가져다 쓰는 쪽(work.mjs)의 인자에 반응하지 않게
if (DIRECT && process.argv.includes('--self-test')) {
  const fake = {
    'docs/features/FDR-260101-x/session-log.md': '| 2025-12-31 | a |',
    'docs/features/FDR-260101-lite/fdr.md': '# x\n## 4. Test\n| 2026-01-01 | 아님 |\n## 세션 로그\n| 2025-12-31 | a |',
    'docs/features/FDR-260101-ok/fdr.md': '# x\n## 세션 로그\n| 2026-01-01 | a |',
    'docs/research/RFC-260101-q/rfc.md': '# q\n## 세션 로그\n| 2025-12-30 | a |',
  };
  const ex = (p) => Object.keys(fake).some((k) => p.replace(/\\/g, '/').endsWith(k));
  const rd = (p) => fake[Object.keys(fake).find((k) => p.replace(/\\/g, '/').endsWith(k))];
  const miss = findMissing('/r', ['docs/features/FDR-260101-x/03-impl.md', 'docs/features/FDR-260101-lite/fdr.md', 'docs/features/FDR-260101-ok/fdr.md', 'docs/research/RFC-260101-q/rfc.md', 'docs/handoffs/HO-260101-h/01-codex.md', 'docs/decisions/ADR-260101-a.md', 'src/a.ts'], '2026-01-01', ex, rd);
  const ok = miss.sort().join() === ['docs/features/FDR-260101-x', 'docs/features/FDR-260101-lite', 'docs/research/RFC-260101-q'].sort().join();
  console.log(ok ? 'self-test OK (standard·lite·RFC 누락 3건 검출 · 오늘 행 있는 lite 제외 · HO·ADR 제외)' : 'self-test FAIL ' + JSON.stringify(miss));
  process.exit(ok ? 0 : 1);
}

// Stop 훅 본체 — 직접 실행할 때만(work.mjs finish가 findMissing을 가져다 쓴다)
if (DIRECT && !process.argv.includes('--self-test')) {
  let changed = [];
  try { { const e = gitPaths(ROOT, ['status', '--porcelain', '--untracked-files=all']); changed = []; for (let i = 0; i < e.length; i++) { changed.push(e[i].slice(3)); if (/^[RC]/.test(e[i])) i++; } }   /* -z(O57) — 이동 · 복사는 옛 경로가 다음 칸 */ } catch { /* git 없음 */ }
  const missing = findMissing(ROOT, changed);
  if (missing.length) console.log(JSON.stringify({ systemMessage: `세션 로그 미기록: ${missing.join(', ')} — session-log.md에 오늘 행(완료·가설·미결·재개점)을 남기라 (.harness/HARNESS.md §8)` }));
  process.exit(0);
}
