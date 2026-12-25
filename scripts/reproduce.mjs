/**
 * scripts/reproduce.mjs — 可复现包一键复算（EXT-B-10）
 *
 * 用法：
 *   node scripts/reproduce.mjs <microx-session-*.json> --raw <microx-raw-au-*.csv> [--out reproduce-report.json] [--tol 0.02]
 *
 * 输入：
 *  - 会话 JSON（报告面板“导出 JSON”）：包含 meta.config / meta.sensitivity / meta.model / meta.calibration / refinement / summary；
 *  - 逐帧 AU CSV（报告面板“导出逐帧 AU”）：time_s,valid,AU...,quality,stability,yaw,pitch,roll,gaze_x,gaze_y,blink。
 * 复算：
 *  1) 校验会话 JSON 的关键元数据（config/model/exportSelfCheck）并计算 SHA-256 摘要；
 *  2) 用逐帧 CSV 重建 RawFrameStore，调用 refineSession() 重新计算离线精修事件与统计；
 *  3) 与会话 JSON 中已导出的 refinement / meta 计数逐项比对（默认容差 0.02s）；
 *  4) 输出可审计的 reproduce-report JSON，全部一致退出码 0，否则 2。
 *
 * 说明：该脚本只复算确定性的离线精修与数据质量口径，不重新运行浏览器渲染/摄像头采集；
 * 不依赖任何第三方包，可在另一台安装了 Node ≥22 的机器上离线运行。
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AU_KEYS } from '../assets/js/au.js';
import { RawFrameStore } from '../assets/js/raw-store.js';
import { refineSession, compareRefinement } from '../assets/js/refine.js';

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const round = (v, d = 3) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  const p = 10 ** d;
  return Math.round(n * p) / p;
};

function parseArgs(argv) {
  const out = { session: null, raw: null, out: null, tol: 0.02 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--raw') out.raw = argv[++i];
    else if (a === '--out') out.out = argv[++i];
    else if (a === '--tol') out.tol = Math.max(0, Number(argv[++i]) || 0.02);
    else if (!a.startsWith('--') && !out.session) out.session = a;
  }
  return out;
}

/** 解析逐帧 CSV（UTF-8 BOM 兼容；支持双引号字段） */
export function parseRawCSV(text) {
  const lines = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim().length);
  if (lines.length < 2) throw new Error('逐帧 CSV 为空或缺少数据行');
  const splitRow = (line) => {
    const cols = [];
    let cur = '';
    let inQ = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (inQ) {
        if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
        else if (ch === '"') inQ = false;
        else cur += ch;
      } else if (ch === '"') inQ = true;
      else if (ch === ',') { cols.push(cur); cur = ''; }
      else cur += ch;
    }
    cols.push(cur);
    return cols.map((c) => c.trim());
  };
  const header = splitRow(lines[0]);
  const idx = Object.fromEntries(header.map((h, i) => [h, i]));
  const missing = ['time_s', 'valid', ...AU_KEYS].filter((k) => !(k in idx));
  if (missing.length) throw new Error(`逐帧 CSV 缺少列：${missing.join(', ')}`);
  const num = (cols, key, dflt = 0) => {
    if (!(key in idx)) return dflt;
    const v = Number(cols[idx[key]]);
    return Number.isFinite(v) ? v : dflt;
  };
  const rows = [];
  for (let li = 1; li < lines.length; li++) {
    const cols = splitRow(lines[li]);
    if (cols.length < header.length) continue;
    const au = {};
    for (const k of AU_KEYS) au[k] = Number(cols[idx[k]]) || 0;
    rows.push({
      t: Number(cols[idx.time_s]) || 0,
      valid: cols[idx.valid] || 'face',
      au,
      quality: num(cols, 'quality', 1),
      stability: num(cols, 'stability', 1),
      yaw: num(cols, 'yaw', 0),
      pitch: num(cols, 'pitch', 0),
      roll: num(cols, 'roll', 0),
      gazeX: num(cols, 'gaze_x', 0),
      gazeY: num(cols, 'gaze_y', 0),
      blink: num(cols, 'blink', 0),
    });
  }
  return rows;
}

/** 在容差内匹配两组精修事件（同 AU + 起点/时长接近） */
export function matchEvents(expected, actual, tol = 0.02, durTolMs = 2) {
  const used = new Set();
  const pairs = [];
  (expected || []).forEach((e, ei) => {
    (actual || []).forEach((a, ai) => {
      if (e.au !== a.au) return;
      const dt = Math.abs((Number(e.startSec) || 0) - (Number(a.startSec) || 0));
      const dd = Math.abs((Number(e.durationMs) || 0) - (Number(a.durationMs) || 0));
      if (dt <= tol + 1e-9 && dd <= durTolMs) pairs.push({ ei, ai, dt, dd });
    });
  });
  pairs.sort((a, b) => a.dt - b.dt || a.dd - b.dd);
  const matched = [];
  const usedA = new Set();
  for (const p of pairs) {
    if (used.has(p.ei) || usedA.has(p.ai)) continue;
    used.add(p.ei);
    usedA.add(p.ai);
    matched.push(p);
  }
  const missing = (expected || []).filter((_, i) => !used.has(i))
    .map((e) => ({ au: e.au, startSec: e.startSec, durationMs: e.durationMs, type: e.type }));
  const extra = (actual || []).filter((_, i) => !usedA.has(i))
    .map((e) => ({ au: e.au, startSec: round(e.startSec, 3), durationMs: e.durationMs, type: e.type }));
  return { matched, missing, extra };
}

export function reproduce(session, rawRows, opts = {}) {
  const tol = Number.isFinite(opts.tol) ? opts.tol : 0.02;
  const meta = session.meta || {};
  const sens = Number.isFinite(meta.sensitivity) ? meta.sensitivity : 1;
  const store = new RawFrameStore(Math.max(1, rawRows.length));
  for (const r of rawRows) store.push(r);
  const refined = refineSession(store, { sensitivity: sens });
  const exportedEvents = session.refinement?.events || [];
  const match = matchEvents(exportedEvents, refined.events, tol);
  const counts = store.countByValid();
  const faceRows = rawRows.filter((r) => !r.valid || r.valid === 'face');
  const faceDurationSec = faceRows.length ? Math.max(0, faceRows[faceRows.length - 1].t - faceRows[0].t) : 0;
  const meanQuality = store.meanQuality();

  const checks = [];
  const check = (id, name, ok, detail) => checks.push({ id, name, ok: !!ok, detail });
  check('R-01', '导出事件数一致', match.missing.length === 0 && match.extra.length === 0,
    `exported=${exportedEvents.length} recomputed=${refined.events.length} matched=${match.matched.length}`);
  check('R-02', '精修事件时间/AU/时长一致（容差内）', match.missing.length === 0 && match.extra.length === 0,
    `missing=${match.missing.length} extra=${match.extra.length}`);
  const expStats = session.refinement?.stats || {};
  const statKeys = ['faceFrames', 'candidates', 'rejectedSingleWeak', 'artifacts'];
  const statMismatch = statKeys.filter((k) => Number(expStats[k] ?? 0) !== Number(refined.stats[k] ?? 0));
  check('R-03', '精修统计量一致', statMismatch.length === 0, statMismatch.length ? `不一致字段：${statMismatch.join(',')}` : 'faceFrames/candidates/rejectedSingleWeak/artifacts 一致');
  const expSummary = session.summary || {};
  const faceOk = expSummary.frames == null || Number(expSummary.frames) === counts.face;
  check('R-04', '有效人脸帧计数一致', faceOk, `exported=${expSummary.frames ?? '—'} recomputed=${counts.face}`);
  const rawMetaOk = meta.rawFrames == null || Number(meta.rawFrames) === rawRows.length;
  check('R-05', '逐帧缓存行数一致', rawMetaOk, `exported=${meta.rawFrames ?? '—'} rawCsv=${rawRows.length}`);
  const selfCheckOk = !meta.exportSelfCheck || meta.exportSelfCheck.ok !== false;
  check('R-06', '导出 JSON 自检通过', selfCheckOk, meta.exportSelfCheck ? `ok=${meta.exportSelfCheck.ok}` : '无 exportSelfCheck 字段（旧版导出）');
  check('R-07', '逐帧时间轴单调非负', rawRows.every((r, i) => Number.isFinite(r.t) && r.t >= 0 && (i === 0 || r.t >= rawRows[i - 1].t)), `rows=${rawRows.length}`);

  const liveSummary = compareRefinement(exportedEvents.map((e) => ({ ...e, tStart: e.startSec, tEnd: (e.startSec || 0) + (e.durationMs || 0) / 1000 })), refined.events, tol);

  return {
    app: 'MICRO-X',
    tool: 'scripts/reproduce.mjs',
    schema: 'microx-reproduce-report/1',
    generatedAt: new Date().toISOString(),
    input: {
      sensitivity: sens,
      temporalMode: meta.temporalMode || 'rule',
      preset: meta.preset || null,
      toleranceSec: tol,
      model: meta.model || null,
      configSha256: sha256(JSON.stringify(meta.config || {})),
    },
    recomputed: {
      faceFrames: refined.stats.faceFrames,
      faceDurationSec: round(faceDurationSec),
      meanQuality: round(meanQuality),
      counts,
      refinementStats: refined.stats,
      refinementSummary: liveSummary,
      events: refined.events.map((e) => ({
        au: e.au, startSec: round(e.startSec), durationMs: e.durationMs, type: e.type,
        peak: round(e.peak), matchScore: e.matchScore, jointCount: e.jointCount,
      })),
    },
    comparisons: {
      matched: match.matched.length,
      missing: match.missing,
      extra: match.extra,
      checks,
    },
    ok: checks.every((c) => c.ok),
  };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.session) {
    console.error('用法：node scripts/reproduce.mjs <session.json> --raw <raw-au.csv> [--out report.json] [--tol 0.02]');
    process.exit(1);
  }
  const sessionPath = path.resolve(args.session);
  const sessionBuf = fs.readFileSync(sessionPath);
  const session = JSON.parse(sessionBuf.toString('utf8').replace(/^\uFEFF/, ''));
  let rawPath = args.raw ? path.resolve(args.raw) : null;
  if (!rawPath) {
    // 未显式指定时，尝试同目录唯一的 raw CSV
    const dir = path.dirname(sessionPath);
    const cands = fs.readdirSync(dir).filter((f) => /^microx-raw-au-.*\.csv$/i.test(f));
    if (cands.length === 1) rawPath = path.join(dir, cands[0]);
  }
  if (!rawPath || !fs.existsSync(rawPath)) {
    console.error('错误：缺少逐帧 AU CSV（请在报告面板导出“逐帧 AU”，并用 --raw 指定路径）');
    process.exit(1);
  }
  const rawBuf = fs.readFileSync(rawPath);
  const rawRows = parseRawCSV(rawBuf.toString('utf8'));
  const report = reproduce(session, rawRows, { tol: args.tol });
  report.input.sessionFile = path.basename(sessionPath);
  report.input.rawFile = path.basename(rawPath);
  report.input.sessionSha256 = sha256(sessionBuf);
  report.input.rawSha256 = sha256(rawBuf);
  const outPath = args.out ? path.resolve(args.out) : path.join(path.dirname(sessionPath), 'microx-reproduce-report.json');
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2), 'utf8');
  for (const c of report.comparisons.checks) {
    console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.id} ${c.name} — ${c.detail}`);
  }
  console.log(`\n可复现报告：${outPath}`);
  console.log(report.ok ? '复算一致（ALL PASS）' : '复算存在差异（请查看 comparisons）');
  process.exit(report.ok ? 0 : 2);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  try { main(); } catch (err) {
    console.error('[reproduce] 失败：', err?.message || err);
    process.exit(1);
  }
}
