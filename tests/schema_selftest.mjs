/** tests/schema_selftest.mjs — 运行时 schema/数据迁移校验（EXT-E-01） */
import { validateSessionExport, validateBackup, migrateBackup } from '../assets/js/schema.js';

const results = [];
const assert = (cond, msg) => { if (!cond) throw new Error(msg); };
const test = (name, fn) => { try { results.push([name, true, String(fn() ?? '')]); } catch (e) { results.push([name, false, String(e.message || e)]); } };

test('合法会话导出通过校验', () => {
  const r = validateSessionExport({
    app: 'MICRO-X', version: '1.0.0',
    summary: { durationSec: 1 },
    events: [{ startSec: 0.1, peak: 0.3 }],
    meta: { config: { detector: {} } },
  });
  assert(r.ok, r.errors.join('; '));
  return 'ok';
});
test('缺字段/类型错误给出可读错误', () => {
  const r = validateSessionExport({ app: 'OTHER', events: [{ startSec: 'x' }] });
  assert(!r.ok && r.errors.length >= 3, 'errors=' + r.errors.length);
  return r.errors.slice(0, 3).join(' | ');
});
test('备份校验与 v1 迁移', () => {
  const old = { app: 'MICRO-X', profiles: [], sessions: [] };
  const migrated = migrateBackup(old);
  assert(validateBackup(migrated).ok, validateBackup(migrated).errors.join('; '));
  assert(!validateBackup({ app: 'MICRO-X', profiles: {}, sessions: [], exportVersion: 2 }).ok, '应拒绝坏备份');
  return 'exportVersion=1';
});

let pass = 0;
console.log('\n===== Schema 校验 =====');
for (const [name, ok, detail] of results) { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  —  ${detail}`); if (ok) pass++; }
console.log(`\n结果：${pass}/${results.length} ${pass === results.length ? 'ALL PASS' : 'FAILED'}`);
process.exit(pass === results.length ? 0 : 1);
