/**
 * tests/error_report_tools.mjs — 错误画像与最小复现流水线回归（路线图批次 84 / 第八十三批，纯 Node，合成夹具）
 *
 * 覆盖：
 *  1) assets/js/error-profile.js 纯函数：matchEventErrors（同 AU/受试者/tol 贪心一对一、FP/FN、非法过滤）；
 *     summarizeWindowStats（窗口帧统计/FPS/画质/稳定度/眨眼/头姿/峰值/共激活/hasLabelFrames）；
 *     classifyError（single-au-weak-reject / missed-weak-activation / label-outside-frames / blink-crosstalk /
 *     head-motion / low-quality / low-fps / boundary-shift / false-alarm-other 与 singleWeakReject=false 分支）；
 *     buildMinimalRepro（窗口裁剪/标签重叠/受试者隔离/等距抽稀/配置与期望实际）；buildErrorReport（计数/画像/Top-K/复现/警告）；
 *  2) scripts/error_report.mjs CLI：检测器模式（强脉冲 TP、弱脉冲 FN missed-weak-activation、标签落在帧外 FN label-outside-frames）；
 *     预测文件模式（6 类注入错误场景：边界偏移、眨眼串扰、头动、低帧率、低画质、单 AU 弱证据；macro/artifact 排除警告；
 *     聚合画像 bySubject/byAU/byEmotion/byEventType/byQuality/byHeadPose/byFps/byDuration/byCategory/byKind、Top-K、
 *     最小复现内容、--max-repro、--out 与确定性、--repro-dir 逐条回放 JSON）；
 *     --from-report（benchmark 报告 predictions）、--from-pipeline（pipeline-report 定位并校验 benchmark-test.json 与数据集 sha256、
 *     篡改/错配/缺步骤/非 pipeline schema 退出 2）、23+ 类非法参数退出 2 与 --help。
 * 说明：全部为合成夹具，仅验证能定位人为注入的漏检/误检/边界偏移并生成最小复现；分类为启发式，不代表真实数据结论或真实准确率。
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ERROR_PROFILE_DEFAULTS, matchEventErrors, summarizeWindowStats, classifyError,
  buildMinimalRepro, buildErrorReport,
} from '../assets/js/error-profile.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts', 'error_report.mjs');
const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail });
const run = (args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, encoding: 'utf8', timeout: 120000, maxBuffer: 40 * 1024 * 1024 });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'microx-errprofile-'));
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const writeJson = (name, obj) => { const p = path.join(tmp, name); fs.writeFileSync(p, JSON.stringify(obj, null, 2), 'utf8'); return p; };
const gauss = (t, c, s) => Math.exp(-((t - c) ** 2) / (2 * s * s));

function frame(subject, t, au = {}, extra = {}) {
  return { subject, t, au, quality: 1, stability: 1, eyesClosed: 0, blink: 0, ...extra };
}

try {
  // 1) 默认常量 + matchEventErrors
  try {
    const preds = [
      { subject: 'A', au: 'AU4', tStart: 2.0 },
      { subject: 'B', au: 'AU4', tStart: 2.1 },
      { subject: 'A', au: 'AU12', tStart: 5.0 },
      { subject: 'A', au: 'AU4', tStart: 3.0 },
      { subject: 'A', au: 'AU4', tStart: NaN },
      { subject: 'A', au: '', tStart: 1.0 },
    ];
    const labels = [
      { subject: 'A', au: 'AU4', tStart: 2.3 }, // 与 A 2.0 差 0.3 ≤ 0.35 → TP
      { subject: 'B', au: 'AU4', tStart: 2.0 }, // B 2.1 差 0.1 → TP
      { subject: 'A', au: 'AU25', tStart: 1.0 }, // FN
      { subject: 'A', au: 'AU12', tStart: 5.36 }, // 差 0.36 > 0.35 → FN；pred 5.0 → FP
      { subject: 'A', au: 'AU4', tStart: 2.0 }, // 已被首个 label 使用 → FN（B 的不能跨受试者）
    ];
    const m = matchEventErrors(preds, labels, { toleranceSec: 0.35 });
    const mTol = matchEventErrors(preds, labels, { toleranceSec: 0.4 });
    const ok = ERROR_PROFILE_DEFAULTS.toleranceSec === 0.35 && ERROR_PROFILE_DEFAULTS.windowPadSec === 1
      && ERROR_PROFILE_DEFAULTS.maxWindowFrames === 240 && ERROR_PROFILE_DEFAULTS.maxRepro === 100
      && ERROR_PROFILE_DEFAULTS.boundaryStartMs === 150 && ERROR_PROFILE_DEFAULTS.boundaryEndMs === 200
      && ERROR_PROFILE_DEFAULTS.lowFps === 12 && Object.isFrozen(ERROR_PROFILE_DEFAULTS)
      && m.counts.predictions === 4 && m.counts.labels === 5 && m.counts.TP === 2 && m.counts.FP === 2 && m.counts.FN === 3
      && m.matches[0].label.subject === 'A' && m.matches[0].pred.tStart === 2.0
      && m.matches[1].label.subject === 'B' && m.matches[1].pred.tStart === 2.1
      && m.falseNegatives.some((l) => l.au === 'AU25') && m.falsePositives.length === 2
      && mTol.counts.TP === 3 && mTol.counts.FP === 1 && mTol.counts.FN === 2;
    if (!ok) throw new Error(JSON.stringify({ counts: m.counts, mTol: mTol.counts, matches: m.matches.map((x) => [x.label.subject, x.label.tStart, x.pred.tStart]) }));
    check('ERROR_PROFILE_DEFAULTS 与 matchEventErrors：同 AU/受试者/容差贪心一对一（TP=2 FP=2 FN=3）；0.36s 不匹配、tol 0.4 时 TP=3；非法预测/重复标签不串受试者', true);
  } catch (err) {
    check('ERROR_PROFILE_DEFAULTS 与 matchEventErrors', false, String(err.message || err));
  }

  // 2) summarizeWindowStats
  try {
    const frames = [];
    for (let i = 0; i < 180; i++) {
      const t = i / 30;
      const g = gauss(t, 2.0, 0.08);
      frames.push(frame('A', t, { AU4: 0.6 * g, AU6: 0.45 * g, AU12: 0.12 * g }, { quality: 1, stability: 0.9, eyesClosed: 0.8 * gauss(t, 2.2, 0.03), head: { yaw: 30 * gauss(t, 2.0, 0.1), pitch: 0 } }));
    }
    const aFrames = frames.filter((f) => f.subject === 'A');
    aFrames.push({ subject: 'B', t: 2.0, au: { AU4: 1 }, quality: 1, stability: 1 }); // 若未按受试者筛选会污染峰值
    const s = summarizeWindowStats(frames.filter((f) => f.subject === 'A'), { au: 'AU4', tStart: 2.0, tEnd: 2.3, pad: 0.5 });
    const sNo = summarizeWindowStats(frames.filter((f) => f.subject === 'A'), { au: 'AU4', tStart: 8.0, tEnd: 8.2, pad: 0.5 });
    const sBad = summarizeWindowStats(null, { au: 'AU4', tStart: NaN });
    const ok = s.frameCount > 30 && s.frameCount < 60 && s.fps > 29 && s.fps < 32 && s.peakAu > 0.5 && s.peakAu <= 0.6
      && s.coActiveAus.length === 1 && s.coActiveAus[0] === 'AU6'
      && Math.abs(s.meanQuality - 1) < 1e-6 && s.meanStability > 0.85 && s.maxBlink > 0.7 && s.maxHeadAngleDeg > 20
      && s.hasLabelFrames === true && s.totalFrames === 180
      && sNo.frameCount === 0 && sNo.hasLabelFrames === false && sNo.fps === null && sNo.peakAu === 0
      && sBad.frameCount === 0 && sBad.tStart === null && sBad.hasLabelFrames === false;
    if (!ok) throw new Error(JSON.stringify({ s, sNo, sBad }));
    check('summarizeWindowStats：窗口帧数/FPS≈30/质量与稳定度均值/最大眨眼与头姿角/目标 AU 峰值 0.6/共激活 AU6（≥0.7×峰值）/hasLabelFrames；窗口外 hasLabelFrames=false、空/NaN 输入安全', true);
  } catch (err) {
    check('summarizeWindowStats', false, String(err.message || err));
  }

  // 3) classifyError 全部分类
  try {
    const baseWin = { meanQuality: 0.9, meanStability: 0.9, maxBlink: 0.1, maxHeadAngleDeg: 5, fps: 30, peakAu: 0.5, coActiveAus: [], hasLabelFrames: true };
    const cFnWeak = classifyError({ kind: 'fn', label: { au: 'AU4', tStart: 1 }, window: { ...baseWin, peakAu: 0.17, hasLabelFrames: true } });
    const cFnWeakOff = classifyError({ kind: 'fn', label: { au: 'AU4', tStart: 1 }, window: { ...baseWin, peakAu: 0.17, hasLabelFrames: true }, features: { singleWeakReject: false } });
    const cFnMiss = classifyError({ kind: 'fn', label: { au: 'AU4', tStart: 1 }, window: { ...baseWin, peakAu: 0.05 } });
    const cFnOut = classifyError({ kind: 'fn', label: { au: 'AU4', tStart: 99 }, window: { ...baseWin, peakAu: 0.5, hasLabelFrames: false } });
    const cFnCo = classifyError({ kind: 'fn', label: { au: 'AU4', tStart: 1 }, window: { ...baseWin, peakAu: 0.17, coActiveAus: ['AU12'] } });
    const cFpBlink = classifyError({ kind: 'fp', window: { ...baseWin, maxBlink: 0.8, peakAu: 0 } });
    const cFpHead = classifyError({ kind: 'fp', window: { ...baseWin, meanStability: 0.4, peakAu: 0 } });
    const cFpHead2 = classifyError({ kind: 'fp', window: { ...baseWin, maxHeadAngleDeg: 40, peakAu: 0 } });
    const cFpQual = classifyError({ kind: 'fp', window: { ...baseWin, meanQuality: 0.4, peakAu: 0 } });
    const cFpFps = classifyError({ kind: 'fp', window: { ...baseWin, fps: 8, peakAu: 0 } });
    const cFpOther = classifyError({ kind: 'fp', window: { ...baseWin, peakAu: 0 } });
    const cBnd = classifyError({ kind: 'boundary', window: baseWin, boundary: { startErrorMs: 250 } });
    const ok = cFnWeak.category === 'single-au-weak-reject' && cFnWeak.factors.includes('single-au-weak-reject') && !cFnWeak.factors.includes('missed-weak-activation')
      && cFnWeakOff.category === 'missed-other' && !cFnWeakOff.factors.includes('single-au-weak-reject')
      && cFnMiss.category === 'missed-weak-activation' && cFnMiss.factors.includes('missed-weak-activation')
      && cFnOut.category === 'label-outside-frames' && cFnOut.factors.includes('label-outside-frames')
      && cFnCo.category === 'missed-other' && !cFnCo.factors.includes('single-au-weak-reject') && !cFnCo.factors.includes('missed-weak-activation')
      && cFpBlink.category === 'blink-crosstalk' && cFpHead.category === 'head-motion' && cFpHead2.category === 'head-motion'
      && cFpQual.category === 'low-quality' && cFpFps.category === 'low-fps' && cFpOther.category === 'false-alarm-other'
      && cBnd.category === 'boundary-shift' && cBnd.factors.includes('boundary-shift');
    if (!ok) throw new Error(JSON.stringify({ cFnWeak, cFnWeakOff, cFnMiss, cFnOut, cFnCo, cFpBlink, cFpHead, cFpHead2, cFpQual, cFpFps, cFpOther, cBnd }));
    check('classifyError：FN 单 AU 弱证据 0.17（无共激活）/关闭 singleWeakReject/峰 0.05 漏检/标签在帧外/有共激活不判弱证据拒绝（missed-other）；FP 眨眼·头动（稳定度或头姿角）·低画质·低帧率·其他；边界偏移', true);
  } catch (err) {
    check('classifyError', false, String(err.message || err));
  }

  // 4) buildMinimalRepro
  try {
    const frames = [];
    for (let i = 0; i < 300; i++) {
      const t = i / 30; // 0..9.97s
      frames.push(frame('A', t, { AU4: Math.max(0, 0.5 - Math.abs(t - 5) / 2) }, { quality: 0.95, stability: 0.9, eyesClosed: 0, head: { yaw: 3, pitch: -2 } }));
    }
    frames.push(frame('B', 5.0, { AU4: 1 }));
    const labels = [
      { subject: 'A', au: 'AU4', tStart: 5.0, tEnd: 5.4, emotion: 'joy' },
      { subject: 'A', au: 'AU12', tStart: 9.0, tEnd: 9.2 },
      { subject: 'B', au: 'AU4', tStart: 5.0, tEnd: 5.4 },
    ];
    const repro = buildMinimalRepro({ frames, labels, subject: 'A', tStart: 5.0, tEnd: 5.4, pad: 0.5, expected: { au: 'AU4' }, actual: null, category: 'single-au-weak-reject', config: { sensitivity: 1 }, errorId: 'E7', kind: 'fn', au: 'AU4' });
    const cappedRepro = buildMinimalRepro({ frames, labels, subject: 'A', tStart: 5.0, tEnd: 5.4, pad: 0.5, maxFrames: 20, errorId: 'E7', kind: 'fn', au: 'AU4', category: 'single-au-weak-reject', config: { sensitivity: 1 } });
    const ok = repro.schema === 'microx-error-repro' && repro.errorId === 'E7' && repro.kind === 'fn' && repro.category === 'single-au-weak-reject'
      && repro.subject === 'A' && repro.window.startSec === 4.5 && repro.window.endSec === 5.9
      && repro.frames.length > 30 && repro.frames.every((f) => f.t >= 4.5 && f.t <= 5.9 && typeof f.t === 'number')
      && repro.frames.every((f) => !('subject' in f)) && repro.frames[0].quality === 0.95 && repro.frames[0].headYaw === 3 && repro.frames[0].headPitch === -2
      && repro.labels.length === 1 && repro.labels[0].emotion === 'joy' && repro.labels[0].au === 'AU4'
      && repro.originalFrameCount === repro.frameCount && repro.frameCount > 30
      && repro.expected && repro.expected.au === 'AU4' && repro.actual === null && repro.config.sensitivity === 1
      && typeof repro.howTo === 'string' && repro.howTo.includes('MicroDetector')
      && cappedRepro.frameCount <= 20 && cappedRepro.originalFrameCount === repro.originalFrameCount && cappedRepro.frames[0].t === repro.frames[0].t
      && cappedRepro.frames[cappedRepro.frames.length - 1].t === repro.frames[repro.frames.length - 1].t;
    if (!ok) throw new Error(JSON.stringify({ repro: { ...repro, frames: repro.frames.length, labels: repro.labels }, capped: cappedRepro.frameCount }));
    check('buildMinimalRepro：窗口 [4.5,5.9] 裁剪受试者 A 帧（排除 B）、标签仅重叠、保留画质/头姿字段、超 maxFrames=20 等距抽稀且首尾保留、配置/期望/实际/回放说明完整', true);
  } catch (err) {
    check('buildMinimalRepro', false, String(err.message || err));
  }

  // 5) 数据集构造：3 受试者 6s（S1 30fps，S2 10fps 低帧率，S3 30fps 含头动/低画质窗口）+ 6 类注入错误
  const dsFrames = [];
  for (let i = 0; i < 180; i++) {
    const t = i / 30;
    dsFrames.push(frame('S1', t, { AU4: 0.6 * gauss(t, 2.0, 0.07), AU12: 0.6 * gauss(t, 4.0, 0.07) }));
  }
  for (let i = 0; i < 60; i++) {
    const t = i / 10; // 10fps
    const blink = Math.exp(-((t - 0.8) ** 2) / (2 * 0.08 * 0.08));
    dsFrames.push(frame('S2', t, { AU4: 0.17 * gauss(t, 2.0, 0.25) }, { blink }));
  }
  for (let i = 0; i < 180; i++) {
    const t = i / 30;
    const nearHead = Math.abs(t - 1.0) <= 0.15;
    const stability = nearHead ? 0.4 : 1;
    const quality = t >= 3.0 ? 0.3 : 1;
    const head = { yaw: nearHead ? 40 : 0, pitch: 0 };
    dsFrames.push(frame('S3', t, { AU12: 0.5 * gauss(t, 4.0, 0.1) }, { stability, quality, head }));
  }
  const dsLabels = [
    { subject: 'S1', au: 'AU4', tStart: 2.0, tEnd: 2.3, emotion: 'joy' },
    { subject: 'S1', au: 'AU12', tStart: 4.0, tEnd: 4.3, emotion: 'anger' },
    { subject: 'S2', au: 'AU4', tStart: 2.0, tEnd: 2.3, emotion: 'joy' },
    { subject: 'S3', au: 'AU12', tStart: 4.0, tEnd: 4.3, emotion: 'fear' },
  ];
  const ds = { name: 'error-profile-synth', version: 'synthetic-1', syntheticOnly: true, frames: dsFrames, labels: dsLabels };
  const predsInjected = [
    { subject: 'S1', au: 'AU4', tStart: 2.0, tEnd: 2.3, type: 'subtle', peak: 0.6 },
    { subject: 'S1', au: 'AU12', tStart: 4.25, tEnd: 4.55, type: 'subtle', peak: 0.6 },
    { subject: 'S2', au: 'AU9', tStart: 0.8, tEnd: 1.0, type: 'micro', peak: 0.5 },
    { subject: 'S2', au: 'AU25', tStart: 5.0, tEnd: 5.2, type: 'micro', peak: 0.4 },
    { subject: 'S3', au: 'AU7', tStart: 0.9, tEnd: 1.1, type: 'subtle', peak: 0.5 },
    { subject: 'S1', au: 'AU4', tStart: 2.0, tEnd: 2.3, type: 'macro', peak: 0.9 },
    { subject: 'S1', au: 'AU4', tStart: 2.0, tEnd: 2.3, artifact: 'blink', type: 'subtle', peak: 0.2 },
  ];

  // 6) buildErrorReport 纯函数：计数/分类/画像/Top-K/复现/警告
  try {
    const cleanPreds = predsInjected.filter((p) => !p.artifact && p.type !== 'macro');
    const rep = buildErrorReport({ dataset: ds, predictions: cleanPreds, features: { singleWeakReject: true }, source: { kind: 'test' }, warnings: ['input-warning'] }, { topK: 5 });
    const cat = Object.fromEntries(rep.errors.map((e) => [e.id, e.category]));
    const cats = rep.errors.map((e) => e.category).sort();
    const wantCats = ['blink-crosstalk', 'boundary-shift', 'head-motion', 'low-fps', 'low-quality', 'single-au-weak-reject'];
    const bySub = Object.fromEntries(rep.profiles.bySubject.map((s) => [s.subject, s]));
    const byAu = Object.fromEntries(rep.profiles.byAU.map((a) => [a.au, a]));
    const byEmo = Object.fromEntries(rep.profiles.byEmotion.map((e) => [e.emotion, e]));
    const ok = rep.schema === 'microx-error-report' && rep.version === 1 && rep.noAccuracyClaim === true
      && rep.summary.predictions === 5 && rep.summary.labels === 4 && rep.summary.TP === 2 && rep.summary.FP === 3 && rep.summary.FN === 2 && rep.summary.boundaryErrors === 1
      && rep.summary.totalErrors === 6 && rep.summary.micro.precision === 0.4 && rep.summary.micro.recall === 0.5 && rep.summary.micro.f1 === 0.4444
      && rep.summary.errorsWithRepro === 6 && rep.summary.reproOmitted === 0
      && rep.summary.boundaryStartAbsMs.mean === 250 && rep.summary.boundaryStartAbsMs.max === 250
      && JSON.stringify(cats) === JSON.stringify(wantCats)
      && rep.profiles.byKind.FP === 3 && rep.profiles.byKind.FN === 2 && rep.profiles.byKind.boundary === 1
      && rep.profiles.byCategory.length === 6 && rep.profiles.byCategory.every((c) => c.count === 1)
      && bySub.S1.totalErrors === 1 && bySub.S1.TP === 2 && bySub.S1.microF1 === 1 && bySub.S1.avgAbsStartErrorMs === 125
      && bySub.S2.totalErrors === 3 && bySub.S2.FP === 2 && bySub.S2.FN === 1 && bySub.S2.microF1 === 0
      && bySub.S3.totalErrors === 2 && bySub.S3.FP === 1 && bySub.S3.FN === 1
      && byAu.AU4.TP === 1 && byAu.AU4.FN === 1 && byAu.AU4.fnRate === 0.5
      && byAu.AU9.FP === 1 && byAu.AU9.fpRate === 1
      && byAu.AU12.labels === 2 && byAu.AU12.TP === 1 && byAu.AU12.FN === 1 && byAu.AU12.boundaryErrors === 1
      && byEmo.joy.labels === 2 && byEmo.joy.TP === 1 && byEmo.joy.FN === 1 && byEmo.joy.missRate === 0.5
      && byEmo.anger.TP === 1 && byEmo.anger.FN === 0 && byEmo.fear.FN === 1 && byEmo.fear.missRate === 1
      && rep.profiles.byEventType.some((x) => x.type === 'micro' && x.FP === 2) && rep.profiles.byEventType.some((x) => x.type === 'subtle' && x.FP === 1 && x.boundaryErrors === 1)
      && rep.profiles.byQuality.find((b) => b.bucket === '<0.5').errors === 1
      && rep.profiles.byHeadPose.find((b) => b.bucket === '>25').errors === 1
      && rep.profiles.byFps.find((b) => b.bucket === 'low').errors === 3
      && rep.profiles.byDuration.find((b) => b.bucket === '0.25-0.5').errors === 3 && rep.profiles.byDuration.find((b) => b.bucket === '<0.25').errors === 3
      && rep.topK.worstSubjects[0].subject === 'S2' && rep.topK.worstSubjects[0].rank === 1 && rep.topK.worstSubjects[0].totalErrors === 3
      && rep.topK.worstSubjects[1].subject === 'S3' && rep.topK.worstSubjects[2].subject === 'S1'
      && rep.topK.worstEvents.length === 5 && rep.topK.worstEvents[0].kind === 'fn' && rep.topK.worstEvents[0].category === 'low-quality' && rep.topK.worstEvents[1].kind === 'fn'
      && rep.errors[0].severity >= rep.errors[1].severity && rep.errors[1].severity > rep.errors[2].severity
      && rep.errors.every((e) => e.repro && e.repro.schema === 'microx-error-repro' && e.repro.frames.length > 0 && e.repro.config.sensitivity === 1 && e.repro.window.startSec <= e.repro.window.endSec)
      && rep.errors.find((e) => e.kind === 'boundary').boundary.startErrorMs === 250 && rep.errors.find((e) => e.kind === 'boundary').boundary.endErrorMs === 250
      && rep.errors.find((e) => e.kind === 'fn' && e.category === 'single-au-weak-reject').window.peakAu === 0.17
      && rep.errors.find((e) => e.kind === 'fp' && e.category === 'blink-crosstalk').window.maxBlink > 0.9
      && rep.errors.find((e) => e.kind === 'fp' && e.category === 'head-motion').window.maxHeadAngleDeg > 25
      && rep.errors.find((e) => e.kind === 'fn' && e.category === 'low-quality').window.meanQuality < 0.5
      && rep.errors.find((e) => e.kind === 'fp' && e.category === 'low-fps').window.fps < 12
      && rep.warnings.includes('input-warning') && rep.caveat.includes('不代表真实数据分布');
    if (!ok) throw new Error(JSON.stringify({ summary: rep.summary, cats: rep.errors.map((e) => [e.id, e.kind, e.category, e.severity]), bySub, byAU: rep.profiles.byAU, byEmo: rep.profiles.byEmotion, byType: rep.profiles.byEventType, byQ: rep.profiles.byQuality, byH: rep.profiles.byHeadPose, byF: rep.profiles.byFps, byD: rep.profiles.byDuration, top: rep.topK, boundary: rep.errors.find((e) => e.kind === 'boundary')?.boundary, weak: rep.errors.find((e) => e.category === 'single-au-weak-reject')?.window }));
    check('buildErrorReport 纯函数：5 预测/4 标签 → TP2 FP3 FN2 边界 1（共 6 错误，micro P0.4/R0.5/F1 0.4444）；6 类错误各 1；bySubject/byAU/byEmotion/byEventType/byQuality/byHeadPose/byFps/byDuration/byCategory/byKind 精确；Top-K 最差受试者 S2>S3>S1、事件 FN 优先；每条错误含可回放 repro（窗口/配置）与边界/峰值/眨眼/稳定度/画质/FPS 统计', true);
  } catch (err) {
    check('buildErrorReport 纯函数', false, String(err.message || err));
  }

  // 7) CLI 预测模式：全契约、--out、确定性、stderr、--max-repro
  const dsFile = writeJson('dataset.json', ds);
  const predsFile = writeJson('preds.json', predsInjected);
  try {
    const outFile = path.join(tmp, 'error-report.json');
    const r = run([dsFile, '--predictions', predsFile, '--out', outFile]);
    const d = JSON.parse(r.stdout);
    const outD = JSON.parse(fs.readFileSync(outFile, 'utf8'));
    const r2 = run([dsFile, '--predictions', predsFile]);
    const d2 = JSON.parse(r2.stdout);
    const strip = (o) => { const c = { ...o }; delete c.generatedAt; return JSON.stringify(c); };
    const rMax = run([dsFile, '--predictions', predsFile, '--max-repro', '2', '--top-k', '2']);
    const dMax = JSON.parse(rMax.stdout);
    const ok = r.status === 0 && strip(d) === strip(outD) && strip(d) === strip(d2)
      && d.source.kind === 'predictions' && d.source.predictionsSource.file === path.basename(predsFile) && d.source.predictionsSource.sha256 === sha256(fs.readFileSync(predsFile))
      && d.source.dataset.sha256 === sha256(fs.readFileSync(dsFile)) && d.source.dataset.syntheticOnly === true
      && d.errors.length === 6 && d.summary.errorsWithRepro === 6
      && d.warnings.some((w) => /artifact\/macro/.test(w)) && !d.warnings.some((w) => /没有提供 emotion/.test(w))
      && d.config.topK === 5 && d.config.toleranceSec === 0.35 && d.config.windowPadSec === 1 && d.config.maxRepro === 100
      && d.reproConfig.sensitivity === 1 && d.reproConfig.features.singleWeakReject === true
      && /错误画像（predictions/.test(r.stderr) && /FP=3 FN=2/.test(r.stderr) && /不代表真实数据结论/.test(r.stderr)
      && rMax.status === 0 && dMax.summary.errorsWithRepro === 2 && dMax.summary.reproOmitted === 4
      && dMax.errors.filter((e) => e.repro).length === 2 && dMax.errors.filter((e) => e.reproOmitted && e.repro === null).length === 4
      && dMax.warnings.some((w) => /--max-repro/.test(w)) && dMax.topK.worstSubjects.length === 2;
    if (!ok) throw new Error(JSON.stringify({ status: r.status, stderr: r.stderr.slice(-220), source: d.source, summary: d.summary, warnings: d.warnings, max: dMax.summary }));
    check('CLI 预测模式：schema/source 指纹（数据集与预测 sha256）/排除 macro+artifact 警告/6 错误全 repro/--out 与 stdout 一致/同输入确定性/stderr 摘要/--max-repro 2 仅前 2 条含 repro 其余 repro:null 并警告/--top-k 2', true);
  } catch (err) {
    check('CLI 预测模式', false, String(err.message || err));
  }

  // 8) CLI --repro-dir 逐条回放 JSON
  try {
    const dir = path.join(tmp, 'repro-out');
    const r = run([dsFile, '--predictions', predsFile, '--repro-dir', dir]);
    const d = JSON.parse(r.stdout);
    const files = fs.existsSync(dir) ? fs.readdirSync(dir).sort() : [];
    const first = files.length ? JSON.parse(fs.readFileSync(path.join(dir, files[0]), 'utf8')) : null;
    const ok = r.status === 0 && files.length === 6 && files.join(',') === 'E1.json,E2.json,E3.json,E4.json,E5.json,E6.json'
      && first && first.schema === 'microx-error-repro' && first.errorId === 'E1' && Array.isArray(first.frames) && first.frames.length > 0
      && typeof first.howTo === 'string' && first.expected && first.config && first.config.sensitivity === 1
      && d.errors.every((e) => fs.existsSync(path.join(dir, `${e.id}.json`)));
    if (!ok) throw new Error(JSON.stringify({ status: r.status, files, first: first && { schema: first.schema, errorId: first.errorId, frames: first.frames?.length } }));
    check('CLI --repro-dir：逐条写出 E1..E6.json（6 个可回放 microx-error-repro 文件，含 frames/expected/config/howTo）', true);
  } catch (err) {
    check('CLI --repro-dir', false, String(err.message || err));
  }

  // 9) CLI 检测器模式：强脉冲 TP、弱脉冲 FN missed-weak-activation、标签在帧外 FN label-outside-frames
  try {
    const frames = [];
    const labels = [];
    for (let i = 0; i < 150; i++) {
      const t = i / 30;
      frames.push(frame('D1', t, { AU4: 0.62 * gauss(t, 2.0, 0.07) }));
      frames.push(frame('D2', t, { AU4: 0.07 * gauss(t, 2.0, 0.2) }));
    }
    for (let i = 0; i < 90; i++) frames.push(frame('D3', i / 30, { AU4: 0 }));
    labels.push({ subject: 'D1', au: 'AU4', tStart: 2.0, tEnd: 2.3 });
    labels.push({ subject: 'D2', au: 'AU4', tStart: 2.0, tEnd: 2.3 });
    labels.push({ subject: 'D3', au: 'AU4', tStart: 6.0, tEnd: 6.3 }); // D3 帧仅 0–2.97s → 标签在帧外
    const f = writeJson('detector-ds.json', { name: 'detector-profile', frames, labels, syntheticOnly: true });
    const r = run([f, '--sens', '1', '--out', path.join(tmp, 'det-rep.json')]);
    const d = JSON.parse(r.stdout);
    const fnErr = d.errors.filter((e) => e.kind === 'fn');
    const d2 = fnErr.find((e) => e.subject === 'D2');
    const d3 = fnErr.find((e) => e.subject === 'D3');
    const ok = r.status === 0 && d.source.kind === 'detector' && d.source.predictionsSource.kind === 'detector' && d.config.sensitivity === 1
      && d.summary.TP >= 1 && d.summary.FP === 0 && d.summary.FN === 2 && d.errors.length === 2
      && d2 && d2.category === 'missed-weak-activation' && d2.window.peakAu < 0.145
      && d3 && d3.category === 'label-outside-frames' && d3.repro && d3.repro.frames.length === 0 && d3.repro.labels.length === 1 && d3.window.hasLabelFrames === false
      && d2.repro && d2.repro.frames.length > 0 && d2.repro.labels.length === 1
      && d.summary.errorsWithRepro === 2 && /错误画像（detector/.test(r.stderr);
    if (!ok) throw new Error(JSON.stringify({ status: r.status, stderr: r.stderr.slice(-220), summary: d.summary, fn: fnErr.map((e) => ({ s: e.subject, c: e.category, p: e.window.peakAu, has: e.window.hasLabelFrames, rf: e.repro?.frames?.length })) }));
    check('CLI 检测器模式：D1 强脉冲 TP、D2 弱脉冲 FN missed-weak-activation（窗口峰值<0.145，repro 含帧）、D3 标签在帧外 FN label-outside-frames（repro 帧空但保留标签与窗口）；FP=0；source.kind=detector', true);
  } catch (err) {
    check('CLI 检测器模式', false, String(err.message || err));
  }

  // 10) CLI --from-report 与 --from-pipeline
  try {
    const benchFile = writeJson('benchmark-like.json', { predictions: predsInjected, metrics: { f1: 0.4444 }, dataset: { sha256: sha256(fs.readFileSync(dsFile)) }, model: { version: 'v1', sha256: 'a'.repeat(64) } });
    const rRep = run([dsFile, '--from-report', benchFile]);
    const dRep = JSON.parse(rRep.stdout);
    const pipelineDir = path.join(tmp, 'pipe');
    fs.mkdirSync(pipelineDir, { recursive: true });
    const benchText = JSON.stringify({ predictions: predsInjected, metrics: { f1: 0.4444 } }, null, 2) + '\n';
    const benchPath = path.join(pipelineDir, 'benchmark-test.json');
    fs.writeFileSync(benchPath, benchText, 'utf8');
    const pipeline = {
      schema: 'microx-validation-pipeline', version: 1, generatedAt: '2026-12-24T00:00:00.000Z', appVersion: '1.0.0',
      dataset: { file: path.basename(dsFile), sha256: sha256(fs.readFileSync(dsFile)) },
      evaluation: { frozenTestSha256: 'c'.repeat(64) },
      steps: [{ id: 'split', artifact: 'split/manifest.json' }, { id: 'benchmark', artifact: 'benchmark-test.json', artifactSha256: sha256(Buffer.from(benchText, 'utf8')) }],
    };
    const pipelinePath = writeJson(path.join('pipe', 'pipeline-report.json'), pipeline);
    const rPl = run([dsFile, '--from-pipeline', pipelinePath]);
    const dPl = JSON.parse(rPl.stdout);
    const okRep = rRep.status === 0 && dRep.source.kind === 'benchmark-report' && dRep.source.report.sha256 === sha256(fs.readFileSync(benchFile))
      && dRep.source.predictionsSource.count === 7 && dRep.errors.length === 6 && dRep.source.report.model.sha256 === 'a'.repeat(64);
    const okPl = rPl.status === 0 && dPl.source.kind === 'pipeline' && dPl.source.pipeline.schema === 'microx-validation-pipeline'
      && dPl.source.pipeline.datasetSha256 === sha256(fs.readFileSync(dsFile)) && dPl.source.pipeline.frozenTestSha256 === 'c'.repeat(64)
      && dPl.source.pipeline.benchmarkArtifact === 'benchmark-test.json' && dPl.source.pipeline.benchmarkArtifactSha256 === sha256(Buffer.from(benchText, 'utf8'))
      && dPl.source.pipeline.stepIds.join(',') === 'split,benchmark' && dPl.errors.length === 6
      && dPl.warnings.some((w) => /artifact\/macro/.test(w));
    if (!okRep || !okPl) throw new Error(JSON.stringify({ rep: [rRep.status, dRep.source, dRep.errors?.length], pl: [rPl.status, rPl.stderr.slice(-200), dPl.source, dPl.errors?.length] }));
    // 篡改 / 错配 / 缺步骤 / 非 pipeline
    const bad = [];
    const expect2 = (label, args, re) => { const r = run(args); if (r.status !== 2 || !re.test(r.stderr || '')) bad.push({ label, status: r.status, stderr: (r.stderr || '').slice(0, 140) }); };
    const tamperedBench = path.join(pipelineDir, 'tampered-benchmark-test.json');
    fs.writeFileSync(tamperedBench, benchText.replace('0.4444', '0.9999'), 'utf8');
    const plTamperStep = writeJson(path.join('pipe', 'pl-tamper.json'), { ...pipeline, steps: [{ id: 'benchmark', artifact: 'tampered-benchmark-test.json', artifactSha256: sha256(Buffer.from(benchText, 'utf8')) }] });
    expect2('benchmark 产物被篡改', [dsFile, '--from-pipeline', plTamperStep], /benchmark 步骤产物 sha256/);
    const otherDs = writeJson('other-ds.json', { ...ds, name: 'other' });
    expect2('数据集与 pipeline 不一致', [otherDs, '--from-pipeline', pipelinePath], /数据集 sha256.*不一致/);
    const plNoBench = writeJson(path.join('pipe', 'pl-nobench.json'), { ...pipeline, steps: [{ id: 'split', artifact: 'split/manifest.json' }] });
    expect2('pipeline 缺 benchmark 步骤', [dsFile, '--from-pipeline', plNoBench], /缺少 benchmark-test\.json/);
    expect2('--from-pipeline 非 pipeline schema', [dsFile, '--from-pipeline', benchFile], /schema='microx-validation-pipeline'/);
    expect2('--from-report 缺 predictions', [dsFile, '--from-report', writeJson('no-preds.json', { metrics: {} })], /--from-report 需要含 predictions/);
    const ok = okRep && okPl && bad.length === 0;
    if (!ok) throw new Error(JSON.stringify({ bad, okRep, okPl }));
    check('CLI --from-report 消费 benchmark 报告 predictions（source.report sha256/model 指纹/错误 6）；--from-pipeline 校验 dataset sha256 与同目录 benchmark-test.json artifactSha256 并嵌入 pipeline 溯源；篡改产物/数据集错配/缺 benchmark 步骤/非 pipeline schema/缺 predictions 均退出 2', true);
  } catch (err) {
    check('CLI --from-report 与 --from-pipeline', false, String(err.message || err));
  }

  // 11) CLI 非法参数与输入 fail-closed + --help
  try {
    const bad = [];
    const expect2 = (label, args, re) => { const r = run(args); if (r.status !== 2 || (re && !re.test(r.stderr || ''))) bad.push({ label, status: r.status, stderr: (r.stderr || '').slice(0, 120) }); };
    expect2('无参数', []);
    expect2('两个数据集', [dsFile, dsFile]);
    expect2('未知参数', [dsFile, '--bogus'], /未知参数/);
    expect2('--out 缺值', [dsFile, '--out']);
    expect2('--top-k 0', [dsFile, '--top-k', '0'], /--top-k/);
    expect2('--top-k 101', [dsFile, '--top-k', '101'], /--top-k/);
    expect2('--top-k 小数', [dsFile, '--top-k', '2.5'], /--top-k/);
    expect2('--tol 0', [dsFile, '--tol', '0'], /--tol/);
    expect2('--tol 2.5', [dsFile, '--tol', '2.5'], /--tol/);
    expect2('--pad -1', [dsFile, '--pad', '-1'], /--pad/);
    expect2('--pad 11', [dsFile, '--pad', '11'], /--pad/);
    expect2('--max-window-frames 5', [dsFile, '--max-window-frames', '5'], /--max-window-frames/);
    expect2('--max-repro 1001', [dsFile, '--max-repro', '1001'], /--max-repro/);
    expect2('--max-repro 1.5', [dsFile, '--max-repro', '1.5'], /--max-repro/);
    expect2('--sens 0.3', [dsFile, '--sens', '0.3'], /--sens/);
    expect2('--sens 3', [dsFile, '--sens', '3'], /--sens/);
    expect2('--boundary-start-ms 0', [dsFile, '--boundary-start-ms', '0'], /--boundary-start-ms/);
    expect2('--boundary-end-ms 6000', [dsFile, '--boundary-end-ms', '6000'], /--boundary-end-ms/);
    expect2('--low-fps 0', [dsFile, '--low-fps', '0'], /--low-fps/);
    expect2('--low-fps 200', [dsFile, '--low-fps', '200'], /--low-fps/);
    expect2('互斥预测输入', [dsFile, '--predictions', predsFile, '--from-report', dsFile], /只能指定一个/);
    expect2('数据集不存在', [path.join(tmp, 'nope.json')], /无法读取数据集/);
    const badJson = path.join(tmp, 'bad.json'); fs.writeFileSync(badJson, '{oops', 'utf8');
    expect2('数据集非法 JSON', [badJson], /不是有效 JSON/);
    expect2('数据集非对象', [writeJson('arr.json', [])], /必须是 JSON 对象/);
    expect2('缺 frames', [writeJson('noframes.json', { labels: [] })], /缺少 frames/);
    expect2('缺 labels', [writeJson('nolabels.json', { frames: [] })], /缺少 labels/);
    expect2('无有效 labels', [writeJson('emptylabels.json', { frames: [], labels: [{ au: 'AU4', tStart: 'x' }] })], /没有有效 labels/);
    expect2('预测格式非法', [dsFile, '--predictions', writeJson('badpreds.json', { foo: 1 })], /--predictions 需要预测数组/);
    expect2('预测全被排除', [dsFile, '--predictions', writeJson('allbadpreds.json', [{ au: 'AU4', tStart: 1, artifact: 'blink' }, { au: '' }])], /没有有效条目/);
    const rHelp = run(['--help']);
    const okHelp = rHelp.status === 0 && ['--predictions', '--from-report', '--from-pipeline', '--out', '--repro-dir', '--top-k', '--tol', '--pad', '--max-window-frames', '--max-repro', '--sens', '--boundary-start-ms', '--boundary-end-ms', '--low-fps', '退出码'].every((k) => rHelp.stdout.includes(k));
    const ok = bad.length === 0 && okHelp;
    if (!ok) throw new Error(JSON.stringify({ badCount: bad.length, bad: bad.slice(0, 5), okHelp }));
    check('CLI 非法参数与输入 fail-closed：无参数/双数据集/未知参数/缺值/--top-k 0·101·2.5/--tol 0·2.5/--pad -1·11/--max-window-frames 5/--max-repro 1001·1.5/--sens 0.3·3/--boundary-* 0·6000/--low-fps 0·200/互斥预测输入/不存在/非法 JSON/非对象/缺 frames·labels/无有效 labels/预测格式非法/预测全排除 共 30 类退出 2；--help 退出 0 且列出全部选项', true);
  } catch (err) {
    check('CLI 非法参数与输入 fail-closed 与 --help', false, String(err.message || err));
  }
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
}

console.log('\n===== 错误画像与最小复现流水线回归（路线图批次 84） =====');
let pass = 0;
for (const c of checks) {
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : '  →  ' + c.detail}`);
  if (c.ok) pass += 1;
}
console.log(`\n结果：${pass}/${checks.length} ${pass === checks.length ? 'ALL PASS' : 'FAILED'}`);
process.exit(pass === checks.length ? 0 : 1);
