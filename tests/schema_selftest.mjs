/** tests/schema_selftest.mjs — 运行时 schema/数据迁移校验（EXT-E-01） */
import { validateSessionExport, validateBackup, migrateBackup } from '../assets/js/schema.js';
import { importAllData } from '../assets/js/storage.js';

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

test('EXT-A-01 多人脸导出 meta 与事件归属字段校验', () => {
  const base = () => ({
    app: 'MICRO-X', version: '1.0.0',
    summary: { durationSec: 12, events: 2 },
    meta: {
      config: { detector: {} },
      multiFace: {
        enabled: true, maxFaces: 5, visibleCount: 2, trackCount: 2, droppedFaces: 3, primaryTrackId: 'F1',
        note: 'per-face independent',
        tracks: [
          { id: 'F1', visible: true, excluded: false, firstSeen: 0.1, lastSeen: 12, events: 2, micro: 1, subtle: 1, artifacts: 1, emotion: '愉悦', leak: 12.5, incongruence: 0.234, reading: '轻微笑意', frames: 300, durationSec: 10.5, avgStress: 18.2, avgLeak: 9.1, avgCongruence: 88.4, maxLeak: 25.0, baselineAU: { AU12: 0.12, AU23: 0.05 } },
          { id: 'F2', visible: false, excluded: true, eventCount: 0, firstSeen: 0.2, lastSeen: 4.2, events: 0, micro: 0, subtle: 0, artifacts: 0, leak: 0, incongruence: 0, frames: 80, durationSec: 2.6, baselineAU: {} },
        ],
      },
    },
    events: [
      { startSec: 1.2, peak: 0.5, faceId: 'F1', trackId: 'F1' },
      { startSec: 2.3, peak: 0.4, faceId: null, trackId: null },
    ],
  });
  const ok = validateSessionExport(base());
  assert(ok.ok, ok.errors.join('; '));

  const bad = base();
  bad.meta.multiFace.enabled = 'yes';
  bad.meta.multiFace.maxFaces = 9;
  bad.meta.multiFace.visibleCount = -1;
  bad.meta.multiFace.primaryTrackId = 123;
  bad.meta.multiFace.tracks[0].baselineAU = { AU12: 1.7, badKey: 0.2 };
  bad.meta.multiFace.tracks[0].events = -2;
  bad.meta.multiFace.tracks[1] = { id: '', excluded: 'no', baselineAU: [] };
  bad.events[0].faceId = '';
  bad.events[1].trackId = 5;
  const r = validateSessionExport(bad);
  assert(!r.ok, '非法多人脸字段应被拒绝');
  const text = r.errors.join(' | ');
  for (const frag of ['meta.multiFace.enabled', 'meta.multiFace.maxFaces', 'meta.multiFace.visibleCount', 'meta.multiFace.primaryTrackId', 'baselineAU.AU12', '非法 AU 键', 'tracks[0].events', 'trackId', 'tracks[1].id', 'tracks[1].excluded', 'tracks[1].baselineAU', 'events[0].faceId', 'events[1].trackId']) {
    assert(text.includes(frag), `缺少错误片段 ${frag}：${text}`);
  }
  // 未启用多人脸的旧导出（无 meta.multiFace）仍兼容
  const legacy = base();
  delete legacy.meta.multiFace;
  delete legacy.events[0].faceId; delete legacy.events[0].trackId;
  delete legacy.events[1].faceId; delete legacy.events[1].trackId;
  const legacyRes = validateSessionExport(legacy);
  assert(legacyRes.ok, '旧导出应保持兼容：' + legacyRes.errors.join('; '));
  // { enabled: false } 也合法
  const off = base();
  off.meta.multiFace = { enabled: false };
  delete off.events[0].faceId; delete off.events[0].trackId;
  delete off.events[1].faceId; delete off.events[1].trackId;
  assert(validateSessionExport(off).ok, '未启用多人脸摘要应合法');
  return `合法通过；非法场景给出 ${r.errors.length} 条可读错误；旧格式兼容`;
});

test('ACC-11 置信度校准 meta 与事件原始置信度字段校验', () => {
  const base = () => ({
    app: 'MICRO-X', version: '1.0.0', summary: { durationSec: 10, events: 1 },
    meta: {
      config: { detector: {} },
      confidenceCalibration: {
        loaded: true, calibrated: true, schema: 'microx-confidence-calibration', target: 'event-validity',
        a: 0.2575, b: 0.565, n: 60, eceBefore: 0.1833, eceAfter: 0.02, brierBefore: 0.2558, brierAfter: 0.2178, syntheticOnly: false,
      },
    },
    events: [{ startSec: 1.2, peak: 0.5, confidence: 0.715, confidenceRaw: 0.8, confidenceCalibrated: true }],
  });
  const ok = validateSessionExport(base());
  assert(ok.ok, ok.errors.join('; '));
  const notLoaded = base();
  notLoaded.meta.confidenceCalibration = { loaded: false, calibrated: false, error: 'HTTP 404' };
  notLoaded.events[0].confidenceRaw = 0.8; notLoaded.events[0].confidenceCalibrated = false;
  assert(validateSessionExport(notLoaded).ok, '未加载校准的元数据应合法');
  const bad = base();
  bad.meta.confidenceCalibration = { loaded: 'yes', calibrated: 1, a: 'x', b: 25, n: -1, eceBefore: -0.2, brierAfter: 'z' };
  bad.events[0].confidenceRaw = 1.4;
  bad.events[0].confidenceCalibrated = 'yes';
  const r = validateSessionExport(bad);
  assert(!r.ok, '非法校准元数据应被拒绝');
  const text = r.errors.join(' | ');
  for (const frag of ['confidenceCalibration.loaded', 'confidenceCalibration.calibrated', 'confidenceCalibration.a', 'confidenceCalibration.b', 'confidenceCalibration.n', 'confidenceCalibration.eceBefore', 'confidenceCalibration.brierAfter', 'events[0].confidenceRaw', 'events[0].confidenceCalibrated']) {
    assert(text.includes(frag), `缺少错误片段 ${frag}：${text}`);
  }
  return `合法/未加载/旧事件兼容；非法场景给出 ${r.errors.length} 条可读错误`;
});

test('EXT-F-02 英文校验错误（schema/备份/migrate 默认中文保持）', () => {
  const bad = validateSessionExport({ app: 'X', events: [{ startSec: 'x', peak: null, confidenceRaw: 2 }] }, 'en');
  const txt = bad.errors.join(' | ');
  const zh = validateSessionExport({ app: 'X' });
  const backup = validateBackup({ app: 'MICRO-X', profiles: [{}], sessions: [], exportVersion: 2 }, 'en');
  let mig = ''; try { migrateBackup(null, 'en'); } catch (e) { mig = e.message; }
  assert(!bad.ok && bad.errors.length >= 5 && !/[\u4e00-\u9fff]/.test(txt) && txt.includes('app must be MICRO-X') && txt.includes('events[0].startSec must be a number'), '英文会话校验异常：' + txt);
  assert(!zh.ok && /app 必须为 MICRO-X/.test(zh.errors.join(' | ')), '默认中文校验文案被破坏');
  assert(!backup.ok && backup.errors.length >= 2 && backup.errors.every((e) => !/[\u4e00-\u9fff]/.test(e)) && backup.errors.some((e) => e.includes('Unsupported export format version: 2')) && backup.errors.some((e) => e.includes('profiles[0].id is missing')), '英文备份校验异常：' + backup.errors.join(' | '));
  assert(mig === 'Invalid backup file format', '英文迁移错误异常：' + mig);
  return `英文会话 ${bad.errors.length} 条 / 备份 ${backup.errors.length} 条；中文默认保持`;
});

test('批次 81 受控拒识与风险-覆盖字段校验（事件 selectiveDecision/selectiveThreshold + meta 摘要，中英可读错误）', () => {
  const base = () => ({
    app: 'MICRO-X', version: '1.0.0', summary: {},
    events: [{ startSec: 0, peak: 0.1, selectiveDecision: 'accept', selectiveThreshold: 0.98 }],
    meta: { config: { detector: {} }, confidenceCalibration: { loaded: true, calibrated: true, a: 1.2, b: 0.3, n: 40, selectiveFeasible: true, selectiveThreshold: 0.98, selectiveTargetRisk: 0.05, selectiveCoverage: 0.8, selectiveErrorUpperBound: 0.03, riskAurc: 0.12, riskEaurc: 0.05 } },
  });
  const good = validateSessionExport(base());
  assert(good.ok, `合法 selective 字段应通过：${good.errors.join(' | ')}`);
  const nullFields = base();
  nullFields.events[0].selectiveDecision = null; nullFields.events[0].selectiveThreshold = null;
  nullFields.meta.confidenceCalibration = { loaded: true, calibrated: true, a: 1, b: 0, n: 5, selectiveFeasible: false, selectiveThreshold: null, riskAurc: 0.2, riskEaurc: 0.1 };
  assert(validateSessionExport(nullFields).ok, 'null/不可行阈值字段应通过');
  const bad = base();
  bad.events[0].selectiveDecision = 'maybe'; bad.events[0].selectiveThreshold = 2;
  bad.meta.confidenceCalibration.selectiveFeasible = 'yes'; bad.meta.confidenceCalibration.riskAurc = 'x'; bad.meta.confidenceCalibration.selectiveTargetRisk = null;
  const zh = validateSessionExport(bad);
  const en = validateSessionExport(bad, 'en');
  const zt = zh.errors.join(' | '); const et = en.errors.join(' | ');
  assert(!zh.ok && zt.includes('events[0].selectiveDecision') && zt.includes('events[0].selectiveThreshold') && zt.includes('meta.confidenceCalibration.selectiveFeasible') && zt.includes('meta.confidenceCalibration.riskAurc'), `中文错误缺失：${zt}`);
  assert(!en.ok && et.includes('events[0].selectiveDecision must be accept, abstain or null') && et.includes('events[0].selectiveThreshold must be a finite number in 0–1 or null') && et.includes('meta.confidenceCalibration.selectiveFeasible must be a boolean') && et.includes('meta.confidenceCalibration.riskAurc must be a finite number or null') && !/[\u4e00-\u9fff]/.test(et), `英文错误缺失：${et}`);
  return `合法/ null / 不可行阈值兼容；非法 selective 字段中文 ${zh.errors.length} 条 / 英文 ${en.errors.length} 条可读错误`;
});

test('P0-2 置信度校准语义字段校验（事件/元数据 calibrationStatus 与 confidenceSemantics，中英可读错误）', () => {
  const base = () => ({
    app: 'MICRO-X', version: '1.0.0', summary: {},
    events: [{ startSec: 0, peak: 0.1, confidenceRaw: 0.5, confidenceCalibrated: false, calibrationStatus: 'none', confidenceSemantics: 'uncalibrated-heuristic' }],
    meta: { config: { detector: {} }, confidenceCalibration: { loaded: false, calibrated: false, calibrationStatus: 'none' } },
  });
  assert(validateSessionExport(base()).ok, '合法校准语义字段应通过');
  const syn = base();
  syn.events[0].confidenceCalibrated = true; syn.events[0].calibrationStatus = 'synthetic'; syn.events[0].confidenceSemantics = 'calibrated-probability';
  syn.meta.confidenceCalibration = { loaded: true, calibrated: true, calibrationStatus: 'synthetic', a: 1, b: 0, n: 20, syntheticOnly: true };
  assert(validateSessionExport(syn).ok, 'synthetic/real 合法值应通过');
  const bad = base();
  bad.events[0].calibrationStatus = 'maybe'; bad.events[0].confidenceSemantics = 'probability';
  bad.meta.confidenceCalibration = { loaded: true, calibrated: true, calibrationStatus: 'fake', a: 1, b: 0, n: 20 };
  const zh = validateSessionExport(bad);
  const en = validateSessionExport(bad, 'en');
  const zt = zh.errors.join(' | '); const et = en.errors.join(' | ');
  assert(!zh.ok && zt.includes('events[0].calibrationStatus') && zt.includes('events[0].confidenceSemantics') && zt.includes('meta.confidenceCalibration.calibrationStatus'), `中文错误缺失：${zt}`);
  assert(!en.ok && et.includes('events[0].calibrationStatus must be none, synthetic or real') && et.includes('events[0].confidenceSemantics must be calibrated-probability or uncalibrated-heuristic') && et.includes('meta.confidenceCalibration.calibrationStatus must be none, synthetic or real') && !/[\u4e00-\u9fff]/.test(et), `英文错误缺失：${et}`);
  return `合法 none/synthetic 通过；非法值中文 ${zh.errors.length} 条 / 英文 ${en.errors.length} 条`;
});

const asyncTest = async (name, fn) => { try { results.push([name, true, String((await fn()) ?? '')]); } catch (e) { results.push([name, false, String(e.message || e)]); } };

await asyncTest('EXT-F-02 英文备份导入错误（storage.importAllData 校验/格式/无 IndexedDB）', async () => {
  const err = async (pack, lang) => { try { await importAllData(pack, lang); return ''; } catch (e) { return String(e?.message || e); } };
  const badEn = await err({ app: 'X', profiles: [], sessions: [] }, 'en');
  const badZh = await err({ app: 'X', profiles: [], sessions: [] });
  const badNull = await err(null, 'en');
  const noIdb = await err({ app: 'MICRO-X', exportVersion: 1, profiles: [], sessions: [] }, 'en');
  assert(badEn.startsWith('Backup validation failed: ') && /app must be MICRO-X/.test(badEn) && !/[\u4e00-\u9fff]/.test(badEn), '英文导入校验错误异常：' + badEn);
  assert(badZh.startsWith('备份文件校验失败：') && /app 必须为 MICRO-X/.test(badZh), '默认中文导入校验错误异常：' + badZh);
  assert(badNull === 'Invalid backup file format', '英文格式错误异常：' + badNull);
  assert(noIdb === 'Local storage is unavailable; backup cannot be imported', '英文无存储错误异常：' + noIdb);
  return '英文校验/格式/存储错误均为英文，中文默认保持';
});

let pass = 0;
console.log('\n===== Schema 校验 =====');
for (const [name, ok, detail] of results) { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  —  ${detail}`); if (ok) pass++; }
console.log(`\n结果：${pass}/${results.length} ${pass === results.length ? 'ALL PASS' : 'FAILED'}`);
process.exit(pass === results.length ? 0 : 1);
