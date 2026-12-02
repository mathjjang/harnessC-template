// json-contract.mjs — 스크립트 --json 기계 출력 계약의 정본 모양(ADR-261201-script-json).
// 각 스크립트의 --self-test가 checkShape로 「정확히 이 키 집합」(중첩 포함)을 단언한다 — 키 하나를 빼거나 이름을 바꾸면 그 스크립트의 self-test가 실패한다.
// 모양 표기: 'string' · 'number' · 'boolean' · 'any' · 뒤에 '?'면 null도 됨 · [모양] = 그 모양의 배열([모양, '?'] = null도 됨) · { 키: 모양 } = 정확히 그 키들(키 뒤 '?' = 없어도 됨)
//            { '*': 모양 } = 키는 자유 · 값만 그 모양.
// 계약 규칙: 키 추가는 같은 버전(/1)에서 이 표에 더한다 · 제거 · 이름 · 뜻 변경은 /2.
// 실패 모양(모든 계약 공통): 종료 코드 ≠ 0 · stdout 비움 · 사유는 stderr의 사람 글. 성공일 때만 stdout에 JSON 한 줄.
export const CONTRACTS = {
  'harnessc.status/1': {
    schema: 'string', harness: 'string?', tier: 'string?',
    rules: { kb: 'number', budgetKb: 'number', over: 'boolean', files: [{ path: 'string', kb: 'number' }], scoped: [{ path: 'string', paths: ['string'] }] },
    activeFdrs: [{ id: 'string', status: 'string', stage: 'string?', resume: 'string?' }],
    queue: { '*': { open: 'number', blocking: 'number' } },
    handoffs: { '*': 'number' },
    collab: ['string'], mockup: ['string'],
    worktrees: { open: ['string'], stale: ['string'] },
    clutter: 'string', gates: ['string'], nextId: 'string',
    'sync?': 'string?',   // CLI(--json)만 — 원격 받기 한 줄 또는 null
  },
  'harnessc.lint/1': { schema: 'string', ok: 'boolean', violations: ['string'], warnings: ['string'] },   // warnings: O72(키 추가 — 같은 버전)
  'harnessc.work-list/1': { schema: 'string', worktrees: [{ id: 'string', status: 'string', dirty: 'boolean', closed: 'boolean' }] },
  'harnessc.work-start/1': { schema: 'string', id: 'string', branch: 'string', path: 'string', claimed: 'string?', notes: ['string'] },
  'harnessc.work-finish/1': { schema: 'string', id: 'string', merged: 'string', note: 'string?', notes: ['string'] },
  'harnessc.new-doc/1': { schema: 'string', id: 'string', path: 'string', collided: 'boolean' },
  'harnessc.runbooks/1': { schema: 'string', runbooks: [{ id: 'string?', entry: 'string', summary: 'string', args: 'string?', trigger: 'string?', path: 'string', pack: 'string?' }] },
  'harnessc.new-doc-kinds/1': { schema: 'string', kinds: [{ kind: 'string', prefix: 'string?', dir: 'string', args: ['string'], options: ['string'], requiresRef: 'boolean', external: 'boolean' }] },
  'harnessc.setup-questions/1': { schema: 'string', questions: [{ key: 'string', text: 'string', kind: 'string', required: 'boolean', 'default': 'any?', options: ['string', '?'] }] },
  'harnessc.init/1': {
    schema: 'string', name: 'string', tier: 'string', profile: 'string', merge: 'string', reviews: 'number', gateMode: 'string', alwaysOnKb: 'number',
    coreFiles: 'number', files: [{ path: 'string', status: 'string' }], adr: 'string', warnings: ['string'],
    actions: [{ kind: 'string', why: 'string', cmd: 'string', done: 'string?', remote: 'boolean' }], lint: { ok: 'boolean', violations: ['string'] },
  },
  'harnessc.index/1': {
    schema: 'string',
    records: [{ id: 'string', kind: 'string', title: 'string', status: 'string?', path: 'string' }],
    queue: [{ id: 'string', kind: 'string', title: 'string', state: 'string', blocking: 'boolean', severity: 'string?', owner: 'string?', due: 'string?' }],
  },
};

const typeOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);
function walk(spec, v, at, out) {
  if (typeof spec === 'string') {
    const nullable = spec.endsWith('?'); const t = nullable ? spec.slice(0, -1) : spec;
    if (v === null && nullable) return;
    if (t === 'any') { if (v === null || v === undefined) out.push(`${at}: 값이 있어야 함`); return; }
    if (typeOf(v) !== t) out.push(`${at}: ${t}${nullable ? '|null' : ''}이어야 하는데 ${typeOf(v)}`);
    return;
  }
  if (Array.isArray(spec)) {
    if (v === null && spec[1] === '?') return;
    if (!Array.isArray(v)) { out.push(`${at}: 배열이어야 하는데 ${typeOf(v)}`); return; }
    v.forEach((x, i) => walk(spec[0], x, `${at}[${i}]`, out));
    return;
  }
  if (typeOf(v) !== 'object') { out.push(`${at}: 객체여야 하는데 ${typeOf(v)}`); return; }
  if ('*' in spec) { for (const [k, x] of Object.entries(v)) walk(spec['*'], x, `${at}.${k}`, out); return; }
  const want = Object.keys(spec).map((k) => ({ key: k.replace(/\?$/, ''), optional: k.endsWith('?'), spec: spec[k] }));
  for (const w of want) {
    if (!(w.key in v)) { if (!w.optional) out.push(`${at}.${w.key}: 없음`); continue; }
    walk(w.spec, v[w.key], `${at}.${w.key}`, out);
  }
  for (const k of Object.keys(v)) if (!want.some((w) => w.key === k)) out.push(`${at}.${k}: 계약에 없는 키(추가는 json-contract.mjs 표에 먼저)`);
}

/** 기계 출력 하나가 계약과 정확히 맞는가 — 첫 키 schema · 값 = 계약 이름 · 키 집합(중첩) · 형식. 문제 목록(빈 배열 = 맞음) */
export function checkShape(obj, name) {
  const spec = CONTRACTS[name]; if (!spec) return [`모르는 계약: ${name}`];
  const out = [];
  if (typeOf(obj) !== 'object') return [`(루트): 객체여야 하는데 ${typeOf(obj)}`];
  if (Object.keys(obj)[0] !== 'schema') out.push('(루트): 첫 키가 schema가 아님');
  if (obj.schema !== name) out.push(`(루트).schema: ${JSON.stringify(obj.schema)} ≠ ${name}`);
  walk(spec, obj, '(루트)', out);
  return out;
}

// 자기 검사: node .harness/scripts/lib/json-contract.mjs --self-test — 검사기가 키 제거 · 추가 · 형식 · 중첩 · null을 실제로 잡는가
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop()) && process.argv.includes('--self-test')) {
  const good = { schema: 'harnessc.work-start/1', id: 'F', branch: 'b', path: 'p', claimed: null, notes: [] };
  const idx = { schema: 'harnessc.index/1', records: [{ id: 'a', kind: 'FDR', title: 't', status: null, path: 'p' }], queue: [{ id: 'q', kind: 'BL', title: 't', state: 'open', blocking: false, severity: null, owner: null, due: null }] };
  const st = { schema: 'harnessc.status/1', harness: '0', tier: 'S', rules: { kb: 1, budgetKb: 2, over: false, files: [{ path: 'a', kb: 1 }], scoped: [{ path: 'b', paths: ['docs/**'] }] }, activeFdrs: [{ id: 'F', status: 's', stage: null, resume: null }], queue: { PG: { open: 0, blocking: 0 } }, handoffs: { open: 1 }, collab: [], mockup: [], worktrees: { open: [], stale: [] }, clutter: 'c', gates: [], nextId: 'n' };
  const del = (o, path) => { const c = structuredClone(o); const ks = path.split('.'); let x = c; for (const k of ks.slice(0, -1)) x = x[k]; delete x[ks.at(-1)]; return c; };
  const cases = [
    ['work-start 맞음', good, 'harnessc.work-start/1', 0], ['work-start branch 뺌', del(good, 'branch'), 'harnessc.work-start/1', 1], ['work-start claimed 뺌', del(good, 'claimed'), 'harnessc.work-start/1', 1],
    ['work-start 키 더함', { ...good, extra: 1 }, 'harnessc.work-start/1', 1], ['work-start notes 형식', { ...good, notes: 'x' }, 'harnessc.work-start/1', 1], ['첫 키가 schema 아님', { id: 'F', ...good }, 'harnessc.work-start/1', 1],
    ['index 맞음', idx, 'harnessc.index/1', 0], ['index records.title 뺌', { ...idx, records: [del(idx.records[0], 'title')] }, 'harnessc.index/1', 1], ['index queue.due 뺌', { ...idx, queue: [del(idx.queue[0], 'due')] }, 'harnessc.index/1', 1],
    ['setup-questions 맞음(default 숫자 · options null)', { schema: 'harnessc.setup-questions/1', questions: [{ key: 'a', text: 't', kind: 'number', required: true, default: 1, options: null }] }, 'harnessc.setup-questions/1', 0],
    ['setup-questions options 형식', { schema: 'harnessc.setup-questions/1', questions: [{ key: 'a', text: 't', kind: 'choice', required: true, default: null, options: 'x' }] }, 'harnessc.setup-questions/1', 1],
    ['status 맞음', st, 'harnessc.status/1', 0], ['status sync 있어도 됨', { ...st, sync: null }, 'harnessc.status/1', 0], ['status rules.over 뺌', del(st, 'rules.over'), 'harnessc.status/1', 1],
    ['status queue 값 모양', { ...st, queue: { PG: { open: 0 } } }, 'harnessc.status/1', 1], ['status stage null 아님', { ...st, activeFdrs: [{ ...st.activeFdrs[0], stage: 3 }] }, 'harnessc.status/1', 1], ['모르는 계약', good, 'harnessc.nope/1', 1],
  ];
  let fail = 0; for (const [label, o, name, wantErr] of cases) { const e = checkShape(o, name); if ((e.length > 0) !== Boolean(wantErr)) { fail++; console.error(`FAIL ${label}: ${e.join(' · ') || '오류 0'}`); } }
  console.log(fail ? `self-test FAIL (${fail})` : `self-test OK (${cases.length}건 — 키 제거 · 추가 · 형식 · 중첩 · null · 자유 키 · 첫 키 · 모르는 계약 · 계약 ${Object.keys(CONTRACTS).length}개)`);
  process.exit(fail ? 1 : 0);
}
