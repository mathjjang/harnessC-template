// dates.mjs — 하네스가 쓰는 날짜는 한 곳에서 · 로컬 날짜(프로세스 시간대 — TZ로 바꿀 수 있다).
// 세션 로그 · 작성 줄은 사람이 로컬 날짜로 쓴다. 스크립트가 UTC(toISOString)로 쓰면 한국 아침 9시 전 같은 날 작업이 「어제」가 되어
// 「세션 로그 미기록」이 거짓으로 남았다(실증 O53). 기록 ID(YYMMDD) · updated · 작성 줄 · 세션 로그 판정이 모두 이것을 쓴다.
// 자기 검사: node .harness/scripts/lib/dates.mjs --self-test
import { node as runNode } from './run.mjs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const p2 = (n) => String(n).padStart(2, '0');
/** YYYY-MM-DD(로컬) */
export const localDate = (d = new Date()) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
/** YYMMDD(로컬 — 기록 ID) */
export const localYymmdd = (d = new Date()) => localDate(d).slice(2).replace(/-/g, '');

if (process.argv[1] && /(^|[\\/])dates\.mjs$/i.test(process.argv[1]) && process.argv.includes('--self-test')) {
  const fails = []; const url = pathToFileURL(fileURLToPath(import.meta.url)).href;
  // 같은 순간이 시간대마다 다른 날 — UTC와 로컬이 갈리는 시각(한국 아침 5시 = UTC 전날 20시)
  const at = (tz, iso) => String(runNode(process.cwd(), ['--input-type=module', '-e', `const m = await import(${JSON.stringify(url)}); const d = new Date(${JSON.stringify(iso)}); console.log(m.localDate(d) + ' ' + m.localYymmdd(d));`], { env: { TZ: tz } })).trim();
  for (const [tz, iso, want] of [['Asia/Seoul', '2026-01-01T20:00:00Z', '2026-01-02 260102'], ['UTC', '2026-01-01T20:00:00Z', '2026-01-01 260101'], ['America/Los_Angeles', '2026-01-02T03:00:00Z', '2026-01-01 260101'], ['Asia/Seoul', '2025-12-31T15:30:00Z', '2026-01-01 260101']]) {
    let got = ''; try { got = at(tz, iso); } catch (e) { got = 'ERR ' + String(e.message).split('\n')[0]; }
    if (got !== want) fails.push(`${tz} ${iso}: ${got} ≠ ${want}`);
  }
  console.log(fails.length ? 'self-test FAIL: ' + fails.join(' · ') : 'self-test OK (로컬 날짜 — UTC와 갈리는 시각 4: 서울 아침 · UTC · LA · 연말)');
  process.exit(fails.length ? 1 : 0);
}
