/**
 * tests/reproduce.mjs — 可复现包脚本回归（EXT-B-10，纯 Node）
 * 构造合成的会话 JSON + 逐帧 AU CSV，验证 scripts/reproduce.mjs 能一致复算；
 * 篡改导出事件后应返回非零退出码并报告差异。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AU_KEYS } from '../assets/js/au.js';
import { RawFrameStore } from '../assets/js/raw-store.js';
import { refineSession } from '../assets/js/refine.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'microx-repro-'));
const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail });
const SCRIPT = path.join(ROOT, 'scripts', 'reproduce.mjs');

try {
  // 合成 6 秒 @30fps：2 组多 AU 爆发，约 3 条精修事件
  const rows = [];
  for (let i = 0; i < 180; i++) {
    const t = i / 30;
    const g1 = Math.exp(-((t - 1.5) ** 2) / (2 * 0.07 * 0.07));
    const g2 = Math.exp(-((t - 3.2) ** 2) / (2 * 0.07 * 0.07));
    const au = Object.fromEntries(AU_KEYS.map((k) => [k, 0]));
    au.AU4 = 0.62 * g1;
    au.AU7 = 0.55 * g1;
    au.AU12 = 0.6 * g2;
    au.AU14 = 0.48 * g2;
    rows.push({ t, valid: 'face', au, quality: 0.9, stability: 1, yaw: 0, pitch: 0, roll: 0, gazeX: 0, gazeY: 0, blink: 0 });
  }
  const store = new RawFrameStore(rows.length);
  for (const r of rows) store.push(r);
  const refined = refineSession(store, { sensitivity: 1 });
  check('合成数据产生精修事件', refined.events.length >= 2, `events=${refined.events.length}`);

  const header = ['time_s', 'valid', ...AU_KEYS, 'quality', 'stability', 'yaw', 'pitch', 'roll', 'gaze_x', 'gaze_y', 'blink'];
  const csvLines = [header.join(',')];
  for (const r of rows) {
    csvLines.push([
      r.t.toFixed(3), r.valid,
      ...AU_KEYS.map((k) => r.au[k].toFixed(4)),
      r.quality.toFixed(3), r.stability.toFixed(3), '0.00', '0.00', '0.00', '0.000', '0.000', '0.000',
    ].join(','));
  }
  const rawPath = path.join(tmp, 'microx-raw-au-test.csv');
  fs.writeFileSync(rawPath, '\uFEFF' + csvLines.join('\r\n'), 'utf8');

  const session = {
    app: 'MICRO-X', version: '1.0.0',
    meta: {
      sensitivity: 1, preset: 'balanced', temporalMode: 'rule',
      config: { detector: { thresholds: { startMin: 0.048 } }, timing: {} },
      model: { asset: 'models/face_landmarker.task', hash: 'abc', integrity: 'verified' },
      rawFrames: rows.length,
      exportSelfCheck: { ok: true, errors: [] },
    },
    summary: { durationSec: 6, frames: rows.length, events: refined.events.length, inferenceLatencyMs: { n: 0, p50: 0, p95: 0 } },
    events: [],
    refinement: { summary: {}, stats: refined.stats, events: refined.events },
  };
  const sessionPath = path.join(tmp, 'microx-session-test.json');
  const outPath = path.join(tmp, 'microx-reproduce-report.json');
  fs.writeFileSync(sessionPath, JSON.stringify(session, null, 2), 'utf8');

  let exitCode = 0;
  let stdout = '';
  try {
    stdout = execFileSync(process.execPath, [SCRIPT, sessionPath, '--raw', rawPath, '--out', outPath], { cwd: ROOT, encoding: 'utf8' });
  } catch (err) {
    exitCode = err.status ?? 1;
    stdout = String(err.stdout || err.stderr || '');
  }
  const report = fs.existsSync(outPath) ? JSON.parse(fs.readFileSync(outPath, 'utf8')) : null;
  check('reproduce 一致时退出码 0', exitCode === 0, `exit=${exitCode} ${stdout.split('\n').filter((l) => l.startsWith('FAIL')).join(' | ')}`);
  check('reproduce 报告 ok 且 7 项检查通过', !!report && report.ok === true && report.comparisons.checks.length === 7 && report.comparisons.checks.every((c) => c.ok), report ? `checks=${report.comparisons.checks.length}` : '无报告');
  check('reproduce 输入摘要与计数字段完整', !!report && /^[0-9a-f]{64}$/.test(report.input.sessionSha256 || '') && /^[0-9a-f]{64}$/.test(report.input.rawSha256 || '') && /^[0-9a-f]{64}$/.test(report.input.configSha256 || '') && report.recomputed.faceFrames === rows.length, report ? `faceFrames=${report.recomputed.faceFrames}` : '');
  check('reproduce 复算事件数与导出精修一致', !!report && report.recomputed.events.length === refined.events.length, report ? `recomputed=${report.recomputed.events.length} exported=${refined.events.length}` : '');

  // 篡改导出事件起点 → 应检出差异并以退出码 2 结束
  const tampered = JSON.parse(JSON.stringify(session));
  tampered.refinement.events[0].startSec += 0.5;
  const tamperedPath = path.join(tmp, 'microx-session-tampered.json');
  fs.writeFileSync(tamperedPath, JSON.stringify(tampered, null, 2), 'utf8');
  try {
    execFileSync(process.execPath, [SCRIPT, tamperedPath, '--raw', rawPath, '--out', outPath], { cwd: ROOT, encoding: 'utf8', stdio: 'pipe' });
    check('篡改后 reproduce 失败（退出码 2）', false, 'exit=0');
  } catch (err) {
    const r = fs.existsSync(outPath) ? JSON.parse(fs.readFileSync(outPath, 'utf8')) : null;
    check('篡改后 reproduce 失败（退出码 2）并列出差异', (err.status === 2) && r && r.ok === false && r.comparisons.missing.length + r.comparisons.extra.length >= 1, `exit=${err.status} missing=${r?.comparisons?.missing?.length} extra=${r?.comparisons?.extra?.length}`);
  }

  // 缺少 raw CSV 应给出明确错误退出码 1
  try {
    execFileSync(process.execPath, [SCRIPT, tamperedPath, '--raw', path.join(tmp, 'nope.csv')], { cwd: ROOT, encoding: 'utf8', stdio: 'pipe' });
    check('缺少逐帧 CSV 时明确报错', false, 'exit=0');
  } catch (err) {
    check('缺少逐帧 CSV 时明确报错', err.status === 1 && /逐帧 AU CSV/.test(String(err.stderr || '')), `exit=${err.status}`);
  }
} catch (err) {
  check('复现脚本测试执行无异常', false, String(err?.message || err));
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
}

console.log('\n===== 可复现包脚本回归（EXT-B-10） =====');
let pass = 0;
for (const c of checks) {
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : '  → ' + c.detail}`);
  if (c.ok) pass += 1;
}
console.log(`\n结果：${pass}/${checks.length} ${pass === checks.length ? 'ALL PASS' : 'FAILED'}`);
process.exit(pass === checks.length ? 0 : 1);
