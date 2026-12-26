/**
 * tests/selftest.mjs — 纯算法自检 CLI（不依赖浏览器 / 服务器 / Edge）
 *
 * 用法：node tests/selftest.mjs
 * 与 tests/selftest.html 执行同一组断言；退出码 0 = 全部通过，1 = 存在失败。
 */
import { demoFrame, runSelfTest } from '../assets/js/demo.js';
import { auLabel } from '../assets/js/au.js';
import { MicroDetector } from '../assets/js/detector.js';
import { decodeEmotions, dedupeCoactivation, buildReading, incongruenceBetween, localizedEmotionLabel, localizedEmotionByLabel } from '../assets/js/psych.js';
import { setLang, tr, t as i18nT } from '../assets/js/i18n.js';
import { TIMING_CONFIG, DETECTOR_CONFIG } from '../assets/js/config.js';
import { TemporalHMM } from '../assets/js/temporal.js';
import { fitAsymBias, correctAsym, relativeAsym } from '../assets/js/asym.js';
import { applyPreGate, createGateState } from '../assets/js/gating.js';
import { refineSession, compareRefinement } from '../assets/js/refine.js';
import { reliabilityBins, fitPlattScaling, applyPlatt, confidenceLevel, percentileStats, latencySummary, calibrateReadingConfidence, fitConfidenceCalibration, validateConfidenceCalibration, riskCoverageCurve, binomialUpperBound } from '../assets/js/reliability.js';
import { ERROR_CODES, describeErrorCode, withErrorCode, errorCodeForCamera, recordError, isErrorCode } from '../assets/js/errors.js';
import { analyzeFrameQuality, qualityIssueMessages } from '../assets/js/quality.js';
import { faceBox, selectSubjectIndex, resolveSubject } from '../assets/js/subject.js';
import { GAZE_TARGETS, fitGazeModel, applyGazeModel, gazeZone, gazeAversionFromModel } from '../assets/js/gaze.js';
import { createEmotionModel, predictEmotionModel } from '../assets/js/emotion-model.js';
import { computeAU } from '../assets/js/au.js';
import { RawFrameStore } from '../assets/js/raw-store.js';
import { computeGeometryFeatures, fitGeometryBaseline, geometryToAU, fuseGeometryAU, GEOMETRY_KEYS, GEOMETRY_FUSION_WEIGHTS } from '../assets/js/geometry.js';
import { MultiFaceAnalyzer, createFaceTrack, selectPrimaryTrack, summarizeMultiFace, MULTIFACE_LIMITS } from '../assets/js/multiface.js';
import { normalizeDelegatePreference, delegateAttemptOrder, delegateOutcome } from '../assets/js/delegate.js';
import { createAppState, resetSessionRuntime } from '../assets/js/state.js';
import { registerPlugin, unregisterPlugin, listPlugins } from '../assets/js/plugins.js';
import { getEmotionCatalog } from '../assets/js/psych.js';

const results = [];
function test(name, fn) {
  try {
    const detail = fn();
    results.push({ name, pass: true, detail: String(detail ?? '') });
  } catch (e) {
    results.push({ name, pass: false, detail: String((e && e.message) || e) });
  }
}
const assert = (cond, msg) => { if (!cond) throw new Error(msg); };

/* 1. 检测器自检 */
test('检测器脉冲自检', () => {
  const r = runSelfTest();
  assert(r.pass, r.text.replace(/\n/g, ' | '));
  return `${r.matched}/${r.total}，延迟 ${r.avgLatency.toFixed(0)}ms，误报 ${r.falsePositives}`;
});

/* 2. 演示信号 → 完整检测链路 */
const det = new MicroDetector({ sensitivity: 1 });
const events = [];
for (let i = 0; i < 30 * 30; i++) {
  const t = i / 30;
  const f = demoFrame(t);
  const res = det.push({ t, au: f.au, eyesClosed: f.eyesClosed, stability: f.stability, quality: f.quality });
  for (const e of res.events) if (e.type !== 'macro' && !e.artifact) events.push(e);
}
test('演示信号产生事件', () => {
  assert(events.length >= 6, `事件过少：${events.length}`);
  return `${events.length} 个非伪迹事件`;
});

/* 3. 每个脚本化爆发都被捕捉 */
const bursts = [
  [5.4, 'AU4'], [9.9, 'AU12'], [13.4, 'AU9'],
  [17.2, 'AU1'], [21.0, 'AU5'], [24.6, 'AU12'],
];
test('脚本化爆发逐项命中', () => {
  const missing = [];
  for (const [at, au] of bursts) {
    if (!events.some((e) => e.au === au && Math.abs(e.tStart - at) < 0.7)) missing.push(`${at}s/${au}`);
  }
  assert(missing.length === 0, `未命中：${missing.join('、')}`);
  return `${bursts.length}/${bursts.length}`;
});

/* 4. 情绪解码 */
test('愤怒解码', () => {
  const d = decodeEmotions({ AU4: 0.62, AU7: 0.5, AU23: 0.4, AU5: 0.25 });
  assert(d.top.key === 'anger', `得到 ${d.top.key}`);
  return `${d.top.label} ${d.top.score.toFixed(2)}`;
});
test('轻蔑依赖不对称', () => {
  const d = decodeEmotions({ AU12: 0.34, AU14: 0.5, AU17: 0.22 }, { AU12: 0.42, AU14: 0.3 });
  assert(d.top.key === 'contempt', `得到 ${d.top.key}`);
  return `${d.top.label} ${d.top.score.toFixed(2)}`;
});
test('无眼周参与的笑 → 社交微笑', () => {
  const d = decodeEmotions({ AU12: 0.55, AU6: 0.01 });
  return `${d.top.label} ${d.top.score.toFixed(2)}`;
});

/* 5. 表里不一致判读 */
test('表层愉悦 + 泄漏愤怒 → 压抑判读', () => {
  const leakAU = { AU4: 0.5, AU7: 0.4, AU23: 0.3 };
  const leak = decodeEmotions(leakAU);
  const surface = decodeEmotions({ AU12: 0.5, AU6: 0.25 });
  const inc = incongruenceBetween(leak, surface, 0.6);
  assert(inc > 0.3, `掩饰指数过低 ${inc}`);
  const r = buildReading({
    leakAU, leakEmotion: leak, surfaceEmotion: surface,
    incongruence: inc, leakStrength: 0.5,
    metrics: { stress: 55 }, quality: 0.9, stability: 0.9,
  });
  assert(/压住|抵触|管理/.test(r.title), `判读标题：${r.title}`);
  return `${r.title}（掩饰 ${(inc * 100).toFixed(0)}%）`;
});

/* 6. 基线一致性 */
test('中性 → 平稳', () => {
  const e = decodeEmotions({});
  const r = buildReading({
    leakAU: {}, leakEmotion: e, surfaceEmotion: e,
    incongruence: 0, leakStrength: 0,
    metrics: { stress: 10 }, quality: 1, stability: 1,
  });
  assert(r.title === '情绪平稳', `得到 ${r.title}`);
  return r.title;
});

/* 7. 校准：噪声不触发，真实脉冲仍能触发 */
test('个体校准', () => {
  const d2 = new MicroDetector({ sensitivity: 1 });
  const cal = { au: {} };
  for (const k of ['AU4', 'AU7', 'AU23']) cal.au[k] = { median: 0.1, mad: 0.02 };
  d2.applyCalibration(cal);

  let evs = [];
  for (let i = 0; i < 60; i++) {
    const t = i / 30;
    const au = { AU4: 0.1 + 0.015 * Math.sin(i * 1.7), AU7: 0.1, AU23: 0.1 };
    evs = evs.concat(d2.push({ t, au, eyesClosed: 0, stability: 1, quality: 1 }).events);
  }
  assert(evs.length === 0, `噪声误报 ${evs.length} 次`);

  for (let i = 0; i < 40; i++) {
    const t = 2 + i / 30;
    const g = Math.exp(-((t - 2.12) ** 2) / (2 * 0.08 * 0.08));
    const au = { AU4: 0.1 + 0.5 * g, AU7: 0.1 + 0.3 * g, AU23: 0.1 + 0.2 * g };
    evs = evs.concat(d2.push({ t, au, eyesClosed: 0, stability: 1, quality: 1 }).events);
  }
  const real = evs.filter((e) => !e.artifact && e.au === 'AU4');
  assert(real.length >= 1, '校准后漏掉真实脉冲');
  return `噪声 0 次，脉冲 ${real.length} 次`;
});

/* 8. ALG-16：60fps 更短脉冲（sigma=60ms）检出率 */
test('60fps 短脉冲检出', () => {
  const fps = 60;
  const t0 = 100;
  const d3 = new MicroDetector({ sensitivity: 1 });
  const injections = [
    { at: 2.0, au: { AU4: 0.6, AU7: 0.45 } },
    { at: 5.0, au: { AU12: 0.55, AU6: 0.45 } },
  ];
  const labels = [];
  for (const inj of injections) for (const k in inj.au) labels.push({ at: inj.at, au: k });
  const found = [];
  for (let i = 0; i < 10 * fps; i++) {
    const local = i / fps;
    const t = t0 + local;
    const au = {};
    for (const inj of injections) {
      const g = Math.exp(-((local - inj.at) ** 2) / (2 * 0.06 * 0.06));
      if (g > 0.004) for (const k in inj.au) au[k] = Math.max(au[k] || 0, inj.au[k] * g);
    }
    for (const ev of d3.push({ t, au, eyesClosed: 0, stability: 1, quality: 1 }).events) {
      if (!ev.artifact) found.push(ev);
    }
  }
  const hits = labels.filter((l) => found.some((e) => e.au === l.au && Math.abs(e.tStart - (t0 + l.at)) < 0.4));
  assert(hits.length / labels.length >= 0.8, `60fps 仅 ${hits.length}/${labels.length}`);
  return `${hits.length}/${labels.length}`;
});

/* 9. ALG-16：眨眼期间的快速 AU 变化应标记为 blink 伪迹 */
test('眨眼伪迹标记', () => {
  const d4 = new MicroDetector({ sensitivity: 1 });
  const evs = [];
  for (let i = 0; i < 90; i++) {
    const t = i / 30;
    const closed = t >= 1.0 && t < 1.1 ? 0.8 : 0;
    const g = Math.exp(-((t - 1.05) ** 2) / (2 * 0.06 * 0.06));
    const au = { AU4: 0.1 + 0.5 * g, AU7: 0.1 + 0.35 * g, AU23: 0.1 + 0.25 * g };
    for (const ev of d4.push({ t, au, eyesClosed: closed, stability: 1, quality: 1 }).events) evs.push(ev);
  }
  const real = evs.filter((e) => e.activation > 0.1);
  assert(real.length >= 1, '未检测到脉冲');
  assert(real.every((e) => e.artifact === 'blink'), `伪迹类型：${real.map((e) => e.artifact).join(',')}`);
  return `${real.length} 个事件均标记 blink`;
});

/* 10. ALG-01：慢升慢降 400ms 不应判为 micro，快升快降 120ms 应判为 micro */
test('onset/apex/offset 结构判定', () => {
  const run = (sigma) => {
    const d = new MicroDetector({ sensitivity: 1 });
    const out = [];
    for (let i = 0; i < 150; i++) {
      const t = i / 30;
      const g = Math.exp(-((t - 2.0) ** 2) / (2 * sigma * sigma));
      const au = { AU4: 0.5 * g };
      for (const ev of d.push({ t, au, eyesClosed: 0, stability: 1, quality: 1 }).events) out.push(ev);
    }
    return out.find((e) => e.au === 'AU4' && !e.artifact);
  };
  const slow = run(0.13);
  const fast = run(0.035);
  assert(slow && slow.type !== 'micro', `慢脉冲被判为 ${slow ? slow.type : 'missing'}`);
  assert(fast && fast.type === 'micro', `快脉冲被判为 ${fast ? fast.type : 'missing'}`);
  return `慢=${slow.type}(${Math.round(slow.dur * 1000)}ms) 快=${fast.type}(${Math.round(fast.dur * 1000)}ms)`;
});

/* 11. ALG-03：10fps 低帧率流仍能按真实 dt 检出脉冲（不被静默当作 8fps） */
test('10fps 低帧率检出', () => {
  const d = new MicroDetector({ sensitivity: 1 });
  const out = [];
  for (let i = 0; i < 50; i++) {
    const t = i / 10;
    const g = Math.exp(-((t - 2.0) ** 2) / (2 * 0.11 * 0.11));
    const au = { AU4: 0.55 * g, AU7: 0.35 * g };
    for (const ev of d.push({ t, au, eyesClosed: 0, stability: 1, quality: 1 }).events) out.push(ev);
  }
  const hit = out.find((e) => e.au === 'AU4' && !e.artifact);
  assert(hit, '10fps 下漏检');
  return `检出 dur=${Math.round(hit.dur * 1000)}ms onset=${Math.round(hit.onset * 1000)}ms`;
});

/* 12. EXT-C-02：轻量 HMM 时序模型可切换，快速起落判 micro、慢速降级 */
test('轻量 HMM 时序模型', () => {
  const m = new TemporalHMM();
  const fast = m.classify({ dur: 0.12, onset: 0.05, offset: 0.05, riseRate: 6, peak: 0.4, type: 'micro' });
  const slow = m.classify({ dur: 0.4, onset: 0.18, offset: 0.18, riseRate: 2.2, peak: 0.4, type: 'micro' });
  assert(fast.type === 'micro', `快脉冲判为 ${fast.type}(${fast.score.toFixed(2)})`);
  assert(slow.type !== 'micro', `慢脉冲判为 ${slow.type}(${slow.score.toFixed(2)})`);
  return `fast=${fast.type}(${fast.score.toFixed(2)}) slow=${slow.type}(${slow.score.toFixed(2)})`;
});

/* 13. ACC-13：笑容误判专项回归（对称笑/轻微左右差/抿嘴笑/露齿笑/仅 AU10） */
test('ACC-13 笑容误判回归', () => {
  const top = (au, asym) => {
    const d = decodeEmotions(au, asym || {});
    return d.neutral ? 'neutral' : d.top.key;
  };
  const cases = [
    ['对称真实笑', { AU6: 0.5, AU12: 0.7, AU14: 0.35 }, { AU12: 0.05, AU14: 0.03 }, 'joy'],
    ['轻微左右差', { AU6: 0.5, AU12: 0.7, AU14: 0.35 }, { AU12: 0.18, AU14: 0.15 }, 'joy'],
    ['抿嘴笑', { AU6: 0.04, AU12: 0.3 }, { AU12: 0.05 }, 'joy'],
    ['仅 AU12=0.15', { AU12: 0.15 }, {}, 'joy'],
    ['露齿笑带动鼻翼/上唇', { AU6: 0.1, AU12: 0.5, AU10: 0.5, AU9: 0.2, AU17: 0.2 }, {}, 'joy'],
    ['仅 AU10 上提不判厌恶', { AU10: 0.4 }, {}, 'neutral'],
    ['不对称笑伴颧部收紧', { AU6: 0.45, AU12: 0.45, AU14: 0.2 }, { AU12: 0.4, AU14: 0.2 }, 'joy'],
    ['典型厌恶仍成立', { AU9: 0.6, AU10: 0.5, AU4: 0.3, AU17: 0.3 }, {}, 'disgust'],
  ];
  const bad = [];
  for (const [name, au, asym, want] of cases) {
    const got = top(au, asym);
    if (got !== want) bad.push(`${name}: 期望 ${want} 得到 ${got}`);
  }
  assert(bad.length === 0, bad.join('；'));
  return `${cases.length}/${cases.length} 用例符合预期`;
});

/* 14. REV-02 / ACC-15：reset 保留校准；校准后预热期不产生假事件 */
test('reset 保留校准 + 校准后预热', () => {
  const d = new MicroDetector({ sensitivity: 1 });
  const cal = { au: {} };
  for (const k of ['AU4', 'AU7', 'AU23', 'AU12']) cal.au[k] = { median: 0.05, mad: 0.01 };
  d.applyCalibration(cal);
  d.reset();
  assert(Math.abs(d.state.AU4.base - 0.05) < 1e-9, 'reset 后 base 丢失校准');
  assert(Math.abs(d.state.AU4.noise - 0.01) < 1e-9, 'reset 后 noise 丢失校准');
  const evs = [];
  for (let i = 0; i < 24; i++) {
    const t = i / 30;
    const au = { ...Object.fromEntries(Object.keys(cal.au).map((k) => [k, 0.05])), AU4: 0.45, AU7: 0.35 };
    evs.push(...d.push({ t, au, eyesClosed: 0, stability: 1, quality: 1 }).events);
  }
  assert(evs.length === 0, `预热期不应产生事件：${evs.length}`);
  return '校准保留，0.8s 稳态高激活在预热期未误报';
});

/* 15. REV-16：闭眼尚未睁开即完成结算的偏移仍标记 blink */
test('闭眼期间结算标记 blink', () => {
  const d = new MicroDetector({ sensitivity: 1 });
  const evs = [];
  for (let i = 0; i < 90; i++) {
    const t = i / 30;
    const closed = t >= 1.0 ? 0.8 : 0;
    const g = Math.exp(-((t - 1.08) ** 2) / (2 * 0.05 * 0.05));
    const au = { AU4: 0.5 * g };
    for (const ev of d.push({ t, au, eyesClosed: closed, stability: 1, quality: 1 }).events) evs.push(ev);
  }
  const real = evs.filter((e) => e.activation > 0.1);
  assert(real.length >= 1, '未检测到脉冲');
  assert(real.every((e) => e.artifact === 'blink'), `伪迹类型：${real.map((e) => e.artifact).join(',')}`);
  return `${real.length} 个事件均标记 blink（闭眼未睁开）`;
});

/* 16. ACC-16：头姿归一化不对称——歪头造成的系统偏置被校准模型扣除，不误判轻蔑 */
test('ACC-16 头姿归一化不对称', () => {
  const samples = [];
  for (let i = 0; i < 60; i++) {
    const yaw = -18 + ((i * 7) % 37);
    const roll = -10 + ((i * 5) % 21);
    const head = { yaw, roll };
    samples.push({
      head,
      asym: {
        AU12: 0.03 * yaw + 0.015 * roll - 0.02,
        AU14: -0.01 * yaw + 0.02 * roll + 0.01,
      },
    });
  }
  const model = fitAsymBias(samples, ['AU12', 'AU14']);
  const head = { yaw: 15, roll: 6 };
  const rawAU12 = 0.03 * head.yaw + 0.015 * head.roll - 0.02 + 0.008;
  const corrected = correctAsym({ AU12: rawAU12, AU14: 0.02 }, head, model);
  assert(Math.abs(corrected.AU12 - 0.008) < 0.01, `AU12 残差 ${corrected.AU12.toFixed(3)}`);
  const rawDec = decodeEmotions({ AU6: 0.5, AU12: 0.7 }, { AU12: rawAU12 });
  const corDec = decodeEmotions({ AU6: 0.5, AU12: 0.7 }, corrected);
  assert(corDec.top.key === 'joy' && corDec.top.score > 0.8, `校正后得到 ${corDec.top.key} ${corDec.top.score.toFixed(2)}`);
  assert(Math.abs(relativeAsym(0.4, 0.5) - 0.4 / 1.12) < 1e-9, '相对不对称公式不符');
  return `残差=${corrected.AU12.toFixed(3)}，原始→${rawDec.top.key}/${rawDec.top.score.toFixed(2)}，校正后→${corDec.top.key}/${corDec.top.score.toFixed(2)}`;
});

/* 17. ACC-16：左右通道独立检测（对称→双侧；单侧弱激活→sideOnly 主事件；强单侧→左侧证据） */
test('ACC-16 左右通道独立检测', () => {
  const run = (leftAmp, rightAmp, avgAmp) => {
    const d = new MicroDetector({ sensitivity: 1 });
    const evs = [];
    for (let i = 0; i < 120; i++) {
      const t = i / 30;
      const g = Math.exp(-((t - 2.0) ** 2) / (2 * 0.06 * 0.06));
      const au = { AU12: avgAmp * g };
      const sides = { AU12: { left: leftAmp * g, right: rightAmp * g } };
      for (const ev of d.push({ t, au, sides, eyesClosed: 0, stability: 1, quality: 1 }).events) {
        if (ev.au === 'AU12') evs.push(ev);
      }
    }
    return evs;
  };
  const sym = run(0.52, 0.48, 0.5);
  assert(sym.length === 1, `对称笑应只产生 1 个 AU12 事件，得到 ${sym.length}`);
  const se = sym[0].sideEvidence?.AU12;
  assert(se && Math.min(se.leftPeak, se.rightPeak) >= Math.max(se.leftPeak, se.rightPeak) * 0.6, `对称笑应判为双侧：${JSON.stringify(se)}`);

  const weak = run(0.26, 0, 0.13);
  assert(weak.length === 1 && weak[0].sideOnly === true && weak[0].side === 'left', `单侧弱激活应由侧通道补检：${JSON.stringify(weak.map((e) => [e.side, e.sideOnly]))}`);
  assert(weak[0].sideEvidence?.AU12?.leftPeak > 0 && weak[0].sideEvidence.AU12.rightPeak === 0, '单侧弱激活应只有左侧峰值');

  const strong = run(0.6, 0.05, 0.325);
  assert(strong.length === 1 && strong[0].side === null, `强单侧仍由主通道产生单个事件：${strong.length}`);
  const st = strong[0].sideEvidence?.AU12;
  assert(st && st.leftPeak > st.rightPeak, `强单侧应左侧主导：${JSON.stringify(st)}`);
  return `对称:${se.leftPeak}/${se.rightPeak}，弱单侧:left-only，强单侧:${st.leftPeak}/${st.rightPeak}`;
});

/* 18. ACC-04：伪迹门控前置化——眨眼屏蔽、头动/画质联合门控、oral 门控抬高口部阈值 */
test('ACC-04 伪迹门控前置化', () => {
  // 眨眼串扰屏蔽
  const g1 = createGateState();
  let r;
  for (let i = 0; i < 15; i++) r = applyPreGate({ au: { AU4: 0.2, AU6: 0.1, AU12: 0.1 }, eyesClosed: 0 }, g1, { dt: 0.033, stability: 1, quality: 0.9 });
  const blink = applyPreGate({ au: { AU4: 0.2, AU6: 0.8, AU12: 0.8 }, eyesClosed: 0.85 }, g1, { dt: 0.033, stability: 1, quality: 0.9 });
  assert(blink.gate.blinkActive && blink.gate.blink >= 0.9, `未进入眨眼门控：${JSON.stringify(blink.gate)}`);
  assert(blink.au.AU6 < 0.25 && blink.au.AU12 < 0.25, `眨眼串扰未被屏蔽：AU6=${blink.au.AU6.toFixed(3)} AU12=${blink.au.AU12.toFixed(3)}`);
  assert(Math.abs(blink.au.AU4 - 0.2) < 0.02, '非眨眼敏感 AU 不应被改动');
  let rec;
  for (let i = 0; i < 6; i++) rec = applyPreGate({ au: { AU4: 0.2, AU6: 0.1, AU12: 0.1 }, eyesClosed: 0 }, g1, { dt: 0.033, stability: 1, quality: 0.9 });
  assert(rec.gate.blink === 0 && Math.abs(rec.au.AU6 - 0.1) < 0.02, '睁眼后门控应回落');

  // 头动/低画质联合门控
  const g2 = createGateState();
  for (let i = 0; i < 12; i++) applyPreGate({ au: { AU4: 0.1 }, eyesClosed: 0 }, g2, { dt: 0.033, stability: 1, quality: 0.9 });
  let bad;
  for (let i = 0; i < 15; i++) bad = applyPreGate({ au: { AU4: 0.7 }, eyesClosed: 0 }, g2, { dt: 0.033, stability: 0.1, quality: 0.1 });
  assert(bad.gate.trust < 0.3 && bad.au.AU4 < 0.3, `低稳定/低画质帧未被拉回基线：trust=${bad.gate.trust} AU4=${bad.au.AU4.toFixed(3)}`);

  // oral 活动度门控 + 检测器口部阈值抬高
  const g3 = createGateState();
  for (let i = 0; i < 40; i++) r = applyPreGate({ au: { AU25: 0.45, AU26: 0.35, AU12: 0.02 }, eyesClosed: 0 }, g3, { dt: 0.033, stability: 1, quality: 0.9 });
  assert(r.gate.oralActive && r.gate.oral > 0.35, `oral 门控未激活：${JSON.stringify(r.gate)}`);

  const countEvents = (amp, gateObj) => {
    const d = new MicroDetector({ sensitivity: 1 });
    let n = 0;
    for (let i = 0; i < 120; i++) {
      const t = i / 30;
      const g = Math.exp(-((t - 2.0) ** 2) / (2 * 0.06 * 0.06));
      for (const ev of d.push({ t, au: { AU12: amp * g }, eyesClosed: 0, stability: 1, quality: 1, gate: gateObj }).events) {
        if (ev.au === 'AU12' && !ev.artifact) n += 1;
      }
    }
    return n;
  };
  const noGate = countEvents(0.18, null);
  const withOral = countEvents(0.18, { oralActive: true, oral: 1 });
  assert(noGate === 1 && withOral === 0, `oral 门控未抬高口部阈值：无门控=${noGate} 有门控=${withOral}`);
  return `眨眼屏蔽 AU6=${blink.au.AU6.toFixed(2)}，低信任 AU4=${bad.au.AU4.toFixed(2)}，oral 门控 ${noGate}→${withOral}`;
});

/* 19. ACC-05：滚动稳健噪声（滑动 MAD）与多 AU 联合证据 / 单 AU 强证据门控 */
test('ACC-05 滚动噪声与联合证据', () => {
  // 静息抖动：应无事件，且滑动 MAD 被估计出来
  const dNoise = new MicroDetector({ sensitivity: 1 });
  let noiseEvents = 0;
  for (let i = 0; i < 150; i++) {
    const t = i / 30;
    const au = { AU4: 0.2 + 0.03 * Math.sin(i * 1.7) + 0.02 * Math.sin(i * 0.63) };
    noiseEvents += dNoise.push({ t, au, eyesClosed: 0, stability: 1, quality: 1 }).events.length;
  }
  const rollMad = dNoise.state.AU4.rollMad;
  assert(noiseEvents === 0, `静息抖动误报 ${noiseEvents}`);
  assert(rollMad > 0.015, `滑动 MAD 未生效：${rollMad}`);

  const sim = (sigma, specs) => {
    const d = new MicroDetector({ sensitivity: 1 });
    const evs = [];
    for (let i = 0; i < 150; i++) {
      const t = i / 30;
      const g = Math.exp(-((t - 2.5) ** 2) / (2 * sigma * sigma));
      const au = {};
      for (const [k, v] of specs) au[k] = v * g;
      for (const e of d.push({ t, au, eyesClosed: 0, stability: 1, quality: 1 }).events) evs.push(e);
    }
    return { evs, rejected: d.rejectedSingleWeak };
  };
  const singleSlow = sim(0.13, [['AU4', 0.20]]);
  assert(singleSlow.evs.length === 0 && singleSlow.rejected === 1, `单 AU 慢弱事件应被拒绝：events=${singleSlow.evs.length} rejected=${singleSlow.rejected}`);
  const multiSlow = sim(0.13, [['AU4', 0.20], ['AU7', 0.16]]);
  const m = multiSlow.evs.find((e) => e.au === 'AU4');
  assert(m && m.jointCount >= 2 && m.jointAus.includes('AU7'), `多 AU 协同应被接受：${JSON.stringify(multiSlow.evs.map((e) => [e.au, e.jointCount]))}`);
  const singleFast = sim(0.06, [['AU4', 0.18]]);
  const f = singleFast.evs.find((e) => e.au === 'AU4');
  assert(f && f.type === 'micro' && f.matchScore > 0.6, `单 AU 快形态应被接受并给出模板匹配分：${JSON.stringify(f)}`);
  return `滚动 MAD=${rollMad.toFixed(3)}，单慢拒绝，多慢 joint=${m.jointCount}，单快 match=${f.matchScore}`;
});

/* 20. ACC-14：两遍式回溯精修——非因果精修事件、实时对照摘要、保留 provisional/refined 标记 */
test('ACC-14 两遍式回溯精修', () => {
  const bursts = [
    { at: 2.0, specs: [['AU4', 0.5], ['AU7', 0.35]] },
    { at: 5.0, specs: [['AU12', 0.5], ['AU6', 0.4]] },
  ];
  const frames = [];
  for (let i = 0; i < 240; i++) {
    const t = i / 30;
    const au = {};
    for (const b of bursts) {
      const g = Math.exp(-((t - b.at) ** 2) / (2 * 0.085 * 0.085));
      if (g > 0.004) for (const [k, v] of b.specs) au[k] = Math.max(au[k] || 0, v * g);
    }
    frames.push({ t, valid: 'face', au, quality: 0.92, stability: 0.95, blink: 0 });
  }
  frames.push({ t: 6.0, valid: 'no-face', au: {}, quality: 0, stability: 0, blink: 0 });
  const liveDet = new MicroDetector({ sensitivity: 1 });
  const live = [];
  for (const f of frames) {
    if (f.valid !== 'face') continue;
    for (const ev of liveDet.push({ t: f.t, au: f.au, eyesClosed: 0, stability: f.stability, quality: f.quality }).events) {
      if (ev.type !== 'macro' && !ev.artifact) live.push({ ...ev, provisional: true });
    }
  }
  const { events, stats } = refineSession(frames, { sensitivity: 1 });
  assert(stats.faceFrames === 240, `应跳过 no-face 行：${stats.faceFrames}`);
  assert(events.length === 4, `精修事件数应为 4，得到 ${events.length}`);
  assert(events.every((e) => e.refined === true && e.provisional === false && e.matchScore >= 0 && e.matchScore <= 1 && e.jointCount >= 2), '精修事件字段不完整');
  for (const [at, au] of [[2.0, 'AU4'], [2.0, 'AU7'], [5.0, 'AU12'], [5.0, 'AU6']]) {
    assert(events.some((e) => e.au === au && Math.abs(e.tStart - at) < 0.4), `精修漏掉 ${au}@${at}`);
  }
  const cmp = compareRefinement(live, events);
  assert(cmp.liveCount === 4 && cmp.refinedCount === 4 && cmp.matched === 4 && cmp.onlyLive === 0 && cmp.onlyRefined === 0, `对照摘要异常：${JSON.stringify(cmp)}`);
  assert(cmp.meanAbsStartShiftMs >= 0 && Number.isFinite(cmp.p95AbsStartShiftMs), '边界偏移未计算');
  // 批次 80 变异门禁：离线精修的单 AU 弱证据拒绝与快速结构 micro 分类
  const trapFrames = (amp, up, hold, down, auKey = 'AU4') => {
    const out = [];
    const c = 2.0; const a = c - (up + hold / 2); const b = c + (down + hold / 2);
    for (let i = 0; i < 120; i++) {
      const t = i / 30;
      let v = 0;
      if (t > a && t < b) v = t < a + up ? amp * (t - a) / up : t > b - down ? amp * (b - t) / down : amp;
      out.push({ t, valid: 'face', au: { [auKey]: v }, quality: 1, stability: 1, blink: 0 });
    }
    return out;
  };
  const weakFrames = trapFrames(0.2, 0.3, 0.1, 0.3);
  const weakOn = refineSession(weakFrames, { sensitivity: 1 });
  const weakOff = refineSession(weakFrames, { sensitivity: 1, features: { singleWeakReject: false } });
  assert(weakOn.events.length === 0 && weakOn.stats.candidates === 1 && weakOn.stats.rejectedSingleWeak === 1, `单 AU 弱证据未被拒绝：${JSON.stringify(weakOn.stats)}`);
  assert(weakOff.events.length === 1 && weakOff.events[0].au === 'AU4' && weakOff.stats.rejectedSingleWeak === 0, `关闭 singleWeakReject 应放行弱候选：${JSON.stringify(weakOff.stats)}`);
  const slowPulse = refineSession(trapFrames(0.35, 0.22, 0, 0.22), { sensitivity: 1 });
  const fastPulse = refineSession(trapFrames(0.35, 0.05, 0, 0.05), { sensitivity: 1 });
  assert(slowPulse.events.length === 1 && slowPulse.events[0].type === 'subtle', `慢升降短脉冲应为 subtle（缺快速结构不得判 micro）：${JSON.stringify(slowPulse.events.map((e) => e.type))}`);
  assert(fastPulse.events.length === 1 && fastPulse.events[0].type === 'micro', `快升降短脉冲应为 micro：${JSON.stringify(fastPulse.events.map((e) => e.type))}`);
  return `精修 ${events.length} 条，实时 ${cmp.liveCount} / 匹配 ${cmp.matched}，边界平均偏移 ${cmp.meanAbsStartShiftMs}ms；弱证据门控与微表情快结构分类回归通过`;
});

/* 21. ACC-11：置信度可靠性分箱/ECE/Brier、Platt 缩放与低置信拒识提示 */
test('ACC-11 置信度校准工具与低置信拒识', () => {
  const pairs = [];
  for (let i = 0; i < 50; i++) pairs.push({ confidence: 0.2, correct: i < 5 });   // 10% 正确
  for (let i = 0; i < 50; i++) pairs.push({ confidence: 0.8, correct: i < 45 });  // 90% 正确
  const rel = reliabilityBins(pairs, 10);
  assert(rel.n === 100 && rel.bins.length === 2, `分箱异常：${JSON.stringify(rel.bins)}`);
  assert(Math.abs(rel.ece - 0.1) < 1e-6, `ECE 应为 0.1，得到 ${rel.ece}`);
  assert(Math.abs(rel.brier - 0.1) < 1e-6, `Brier 应为 0.1，得到 ${rel.brier}`);
  const model = fitPlattScaling(pairs);
  assert(model.calibrated && model.a > 0, `Platt 应可校准：${JSON.stringify(model)}`);
  assert(applyPlatt(0.8, model) > applyPlatt(0.2, model), 'Platt 映射应单调');
  assert(applyPlatt(0.2, model) < 0.35 && applyPlatt(0.8, model) > 0.65, `Platt 校准后概率异常：${applyPlatt(0.2, model).toFixed(3)}/${applyPlatt(0.8, model).toFixed(3)}`);
  assert(confidenceLevel(0).level === 'insufficient' && confidenceLevel(0.2).level === 'low' && confidenceLevel(0.5).level === 'medium' && confidenceLevel(0.8).level === 'high', '置信度分档不符');
  // 低置信判读应带弱化提示
  const lowEmo = decodeEmotions({ AU4: 0.12 });
  const lowReading = buildReading({
    leakAU: { AU4: 0.1 }, leakEmotion: lowEmo, surfaceEmotion: decodeEmotions({}),
    incongruence: 0, leakStrength: 0.001, metrics: { stress: 0 }, quality: 0, stability: 0,
  });
  assert(lowReading.confidenceLevel === 'low' && /低置信/.test(lowReading.body), `低置信提示缺失：${lowReading.confidenceLevel} / ${lowReading.body.slice(-30)}`);
  return `ECE=${rel.ece} Brier=${rel.brier} Platt a=${model.a} b=${model.b}，低置信提示已生效`;
});

/* 22. ACC-08：共激活冗余去重、泄漏去重与分组窗口配置统一 */
test('ACC-08 共激活去重与分组口径', () => {
  const raw = { AU6: 0.5, AU7: 0.5, AU12: 0.6, AU14: 0.5, AU25: 0.8, AU26: 0.8 };
  const dd = dedupeCoactivation(raw);
  assert(dd.applied.length === 3, `应识别 3 对冗余共激活：${JSON.stringify(dd.applied)}`);
  assert(dd.au.AU6 < raw.AU6 && dd.au.AU7 < raw.AU7 && dd.au.AU12 < raw.AU12 && dd.au.AU14 < raw.AU14 && dd.au.AU25 < raw.AU25 && dd.au.AU26 < raw.AU26, '冗余对的重复量未扣除');
  const dec = decodeEmotions({ AU6: 0.5, AU7: 0.5, AU12: 0.6, AU14: 0.5 });
  assert(dec.coactivation.length === 2 && dec.coactivation.some((p) => p.pair === 'AU6~AU7'), `解码结果应带共激活证据：${JSON.stringify(dec.coactivation)}`);
  assert(TIMING_CONFIG.mergeWindowSec === 0.32 && TIMING_CONFIG.groupWindowSec === 0.42, '分组窗口配置缺失');

  // currentLeak 对 AU6+AU7 同时出现应扣除冗余量，低于无去重的理论上限
  const d = new MicroDetector({ sensitivity: 1 });
  d.recentEvents = [
    { au: 'AU6', activation: 0.5, type: 'micro', tEnd: 10, artifact: null },
    { au: 'AU7', activation: 0.5, type: 'micro', tEnd: 10, artifact: null },
  ];
  const leakBoth = d.currentLeak(10);
  const leakSingle = (d.recentEvents = [{ au: 'AU6', activation: 0.5, type: 'micro', tEnd: 10, artifact: null }], d.currentLeak(10));
  const noDedup = 100 * (1 - Math.exp(-(100) / 65));
  assert(leakBoth > leakSingle && leakBoth < noDedup - 1, `泄漏去重未生效：both=${leakBoth.toFixed(1)} single=${leakSingle.toFixed(1)} noDedup=${noDedup.toFixed(1)}`);
  return `去重 3 对，解码证据 ${dec.coactivation.length} 条，泄漏 both=${leakBoth.toFixed(1)} < 无去重 ${noDedup.toFixed(1)}`;
});

/* 23. ACC-07：数据驱动情绪模型推理（轻量 MLP、温度缩放与拒识） */
test('ACC-07 数据驱动情绪模型推理', () => {
  const def = {
    version: 1, type: 'mlp', features: ['AU4', 'AU12'], classes: ['anger', 'joy'],
    layers: [
      { W: [[1, 0], [0, 1]], b: [0, 0] },
      { W: [[3, 0], [0, 3]], b: [0, 0] },
    ],
    normalization: { mean: [0, 0], std: [1, 1] },
    temperature: 1,
    reject: { minConfidence: 0.35, minMargin: 0.05 },
  };
  const model = createEmotionModel(def);
  const anger = predictEmotionModel(model, { AU4: 0.8, AU12: 0.0 });
  assert(anger.model === 'mlp' && !anger.rejected && anger.top.key === 'anger', `愤怒推理异常：${JSON.stringify({ top: anger.top, rejected: anger.rejected })}`);
  assert(anger.rows.length === 2 && anger.rows[0].score > 0.8 && anger.margin > 0.5, '概率/分差未按 softmax 计算');
  assert(anger.entropy >= 0 && anger.entropy <= 1, '熵范围异常');
  const tie = predictEmotionModel(model, { AU4: 0.05, AU12: 0.05 });
  assert(tie.rejected === true && tie.neutral === true && tie.top.key === 'neutral', `50/50 平局应拒识：${JSON.stringify({ top: tie.top, rejected: tie.rejected })}`);
  const empty = predictEmotionModel(model, {});
  assert(empty.rejected === true && empty.top.key === 'neutral', '空 AU 输入应拒识');
  // 温度缩放改变概率但不应改变类别
  const hot = createEmotionModel({ ...def, temperature: 3 });
  const angerHot = predictEmotionModel(hot, { AU4: 0.8, AU12: 0 });
  assert(angerHot.top.key === 'anger' && angerHot.top.score < anger.top.score, '温度缩放未软化概率');
  // 非法模型应抛出可读错误
  let threw = false;
  try { createEmotionModel({ classes: ['joy'], layers: [{ W: [[1, 2]], b: [0] }], features: ['AU1'] }); } catch { threw = true; }
  assert(threw, '非法维度模型未被拒绝');
  return `anger=${anger.top.score.toFixed(2)} entropy=${anger.entropy.toFixed(2)}，平局/空输入已拒识，温度缩放生效`;
});

/* 24. ACC-03/19：关键点几何特征、中性基线、几何 AU 估计与保守融合 */
test('ACC-03/19 关键点几何特征与融合', () => {
  const lm = Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.5, z: 0 }));
  lm[33] = { x: 0.35, y: 0.4, z: 0 }; lm[263] = { x: 0.65, y: 0.4, z: 0 };
  lm[159] = { x: 0.42, y: 0.38, z: 0 }; lm[145] = { x: 0.42, y: 0.40, z: 0 };
  lm[386] = { x: 0.58, y: 0.38, z: 0 }; lm[374] = { x: 0.58, y: 0.40, z: 0 };
  lm[105] = { x: 0.44, y: 0.33, z: 0 }; lm[334] = { x: 0.56, y: 0.33, z: 0 };
  lm[70] = { x: 0.36, y: 0.34, z: 0 }; lm[300] = { x: 0.64, y: 0.34, z: 0 };
  lm[61] = { x: 0.40, y: 0.48, z: 0 }; lm[291] = { x: 0.60, y: 0.48, z: 0 };
  lm[13] = { x: 0.5, y: 0.47, z: 0 }; lm[14] = { x: 0.5, y: 0.475, z: 0 };
  lm[0] = { x: 0.5, y: 0.46, z: 0 }; lm[17] = { x: 0.5, y: 0.485, z: 0 };
  lm[152] = { x: 0.5, y: 0.65, z: 0 }; lm[129] = { x: 0.45, y: 0.46, z: 0 }; lm[358] = { x: 0.55, y: 0.46, z: 0 };
  lm[50] = { x: 0.4, y: 0.44, z: 0 }; lm[280] = { x: 0.6, y: 0.44, z: 0 };
  const head = { yaw: 0, pitch: 0, roll: 0 };
  const fs = { width: 1280, height: 720 };
  const f0 = computeGeometryFeatures(lm, head, fs);
  assert(f0 && GEOMETRY_KEYS.every((k) => Number.isFinite(f0[k])), '几何特征缺失');
  const base = fitGeometryBaseline(Array.from({ length: 15 }, () => ({ geometry: f0 })));
  assert(base && base.samples === 15 && base.features.mouthWidth.mad >= 0.003, '几何基线拟合失败');

  const smile = lm.map((p) => ({ ...p }));
  smile[61] = { ...lm[61], y: 0.43 }; smile[291] = { ...lm[291], y: 0.43 };
  const fSmile = computeGeometryFeatures(smile, head, fs);
  const gSmile = geometryToAU(fSmile, base);
  assert(fSmile.smileLift > f0.smileLift && gSmile.AU12 > 0.5, `嘴角上提未被几何识别：AU12=${gSmile.AU12}`);
  // 批次 80 变异门禁：几何缩放标定须为精确值（AU12/AU4 在强位移下饱和到 1，缩放常数被放大 10 倍即泄漏）
  assert(gSmile.AU12 === 1, `AU12 强位移应饱和到 1（缩放 0.06 口径），得到 ${gSmile.AU12}`);

  const browUp = lm.map((p) => ({ ...p }));
  browUp[105] = { ...lm[105], y: 0.25 }; browUp[334] = { ...lm[334], y: 0.25 };
  const gUp = geometryToAU(computeGeometryFeatures(browUp, head, fs), base);
  assert(gUp.AU1 > 0.3 && gUp.AU4 === 0, `内眉上扬异常：AU1=${gUp.AU1} AU4=${gUp.AU4}`);
  const browDown = lm.map((p) => ({ ...p }));
  browDown[105] = { ...lm[105], y: 0.41 }; browDown[334] = { ...lm[334], y: 0.41 };
  const gDown = geometryToAU(computeGeometryFeatures(browDown, head, fs), base);
  assert(gDown.AU4 > 0.2, `眉间下压未被几何识别：AU4=${gDown.AU4}`);
  assert(gDown.AU4 === 1, `AU4 强位移应饱和到 1（缩放 0.06 口径），得到 ${gDown.AU4}`);

  const openMouth = lm.map((p) => ({ ...p }));
  openMouth[14] = { ...lm[14], y: 0.53 };
  const gOpen = geometryToAU(computeGeometryFeatures(openMouth, head, fs), base);
  assert(gOpen.AU25 > 0.2, `唇缝增大未被几何识别：AU25=${gOpen.AU25}`);

  const fused = fuseGeometryAU({ AU12: 0 }, fSmile, { geometry: base });
  assert(fused.AU12 > 0 && fused.AU12 <= 0.2 + 1e-9, `融合权重异常：${fused.AU12}`);
  const uncal = fuseGeometryAU({ AU12: 0.4 }, fSmile, {});
  assert(uncal.AU12 === 0.4, '无几何基线时不应改动 AU');

  const rawAU = computeAU(lm, [], null, fs);
  assert(rawAU.geometry && rawAU.geometry.mouthWidth > 0 && rawAU.sides && rawAU.sides.AU12, 'computeAU 未输出 geometry/sides');
  // 头姿归一化：同样几何在 yaw=30° 时特征值被 cos 补偿放大
  const fYaw = computeGeometryFeatures(lm, { yaw: 30, pitch: 0, roll: 0 }, fs);
  assert(fYaw.browInner > f0.browInner * 1.05, '头姿透视补偿未生效');
  return `特征 ${GEOMETRY_KEYS.length} 项；AU12=${gSmile.AU12.toFixed(2)} AU1=${gUp.AU1.toFixed(2)} AU4=${gDown.AU4.toFixed(2)} AU25=${gOpen.AU25.toFixed(2)}；融合权重≤0.2`;
});

/* 25. REV-30：逐帧缓存写满后的自适应抽稀（保留时间轴与最后一行，新帧继续追加） */
test('REV-30 逐帧缓存自适应抽稀', () => {
  const s = new RawFrameStore(6);
  for (let i = 0; i < 6; i++) {
    s.push({ t: i, valid: i === 4 ? 'no-face' : 'face', au: { AU4: i / 10 }, quality: 0.5, stability: 1 });
  }
  assert(s.length === 6 && s.decimations === 0, '初始写入异常');
  const n1 = s.decimate(2);
  assert(n1 === 4 && s.length === 4, `抽稀行长应为 4，得到 ${n1}`);
  const rows = [...s];
  assert(rows.map((r) => r.t).join(',') === '0,2,4,5', `抽稀后时间戳应保持单调并保留末行：${rows.map((r) => r.t).join(',')}`);
  assert(rows.every((r) => Math.abs(r.au.AU4 - r.t / 10) < 1e-4), '抽稀后 AU 列错位');
  assert(rows[2].valid === 'no-face', 'valid 标记列未同步搬移');
  assert(s.decimations === 1, '抽稀次数未记录');
  assert(s.push({ t: 6, au: { AU4: 0.6 } }) === true && s.length === 5, '抽稀后应可继续追加新帧');
  assert(s.push({ t: 7, au: { AU4: 0.7 } }) === true && s.length === 6, '第二次追加失败');
  assert(s.push({ t: 8, au: { AU4: 0.8 } }) === false, '达到容量后应返回 false 交由调用方抽稀');
  s.decimate(2);
  const ts2 = [...s].map((r) => r.t);
  assert(ts2.every((v, i) => i === 0 || v > ts2[i - 1]) && ts2[ts2.length - 1] === 7, `二次抽稀时间轴异常：${ts2.join(',')}`);
  return `6→4（[0,2,4,5]）→继续写入至 6→再抽稀为 ${ts2.length}（[${ts2.join(',')}]），共抽稀 ${s.decimations} 次`;
});

/* 26. ACC-05：CUSUM 累积与多尺度慢包络峰值检测 */
test('ACC-05 CUSUM 与多尺度峰值', () => {
  // 持续低幅平台（低于 fast 启动阈值）+ 随后的尖峰：事件携带 CUSUM/慢包络证据
  const d1 = new MicroDetector({ sensitivity: 1 });
  const evs1 = [];
  for (let i = 0; i < 120; i++) {
    const t = i / 30;
    let v = 0;
    if (t >= 0.6 && t < 1.0) v = 0.07;
    if (t >= 1.0 && t < 1.2) v = 0.35;
    for (const e of d1.push({ t, au: { AU4: v }, eyesClosed: 0, stability: 1, quality: 1 }).events) evs1.push(e);
  }
  const e1 = evs1.find((e) => e.au === 'AU4' && !e.artifact);
  assert(e1 && e1.cusumPeak > 0.15 && e1.slowPeak > 0.1, `CUSUM/慢包络证据缺失：${JSON.stringify(e1 && { cusum: e1.cusumPeak, slow: e1.slowPeak })}`);

  // 缓慢高斯脉冲（σ=0.25s）：慢包络启动/多尺度证据可用
  const d2 = new MicroDetector({ sensitivity: 1 });
  const evs2 = [];
  for (let i = 0; i < 180; i++) {
    const t = i / 30;
    const g = Math.exp(-((t - 3.0) ** 2) / (2 * 0.25 * 0.25));
    for (const e of d2.push({ t, au: { AU4: 0.3 * g }, eyesClosed: 0, stability: 1, quality: 1 }).events) evs2.push(e);
  }
  const e2 = evs2.find((e) => e.au === 'AU4' && !e.artifact);
  assert(e2 && e2.slowPeak > 0.2 && e2.cusumPeak >= 0, `慢脉冲多尺度证据异常：${JSON.stringify(e2 && { slow: e2.slowPeak, cusum: e2.cusumPeak })}`);
  assert(e1.cusumPeak >= 0 && e1.cusumPeak <= 1 && e2.slowPeak <= 1, 'CUSUM/慢包络取值越界');
  return `平台+尖峰 cusum=${e1.cusumPeak} slow=${e1.slowPeak}；σ=0.25s 脉冲 slow=${e2.slowPeak} cusum=${e2.cusumPeak}`;
});

/* 27. EXT-E-04：错误码映射、去重追加与诊断记录 */
test('EXT-E-04 错误码与诊断记录', () => {
  assert(isErrorCode('MX-E001') && !isErrorCode('MX-E999') && Object.keys(ERROR_CODES).length >= 15, '错误码表不完整');
  assert(describeErrorCode('MX-E013', 'en').includes('memory pressure') && describeErrorCode('MX-E013').includes('内存压力') && describeErrorCode('MX-E999', 'en') === null, '错误码英文描述异常');
  assert(withErrorCode('权限被拒绝', 'MX-E001') === '权限被拒绝 [MX-E001]', '错误码未追加');
  assert(withErrorCode('权限被拒绝 [MX-E001]', 'MX-E001') === '权限被拒绝 [MX-E001]', '错误码不应重复追加');
  assert(errorCodeForCamera({ name: 'NotAllowedError' }) === 'MX-E001' && errorCodeForCamera({ name: 'NotFoundError' }) === 'MX-E002' && errorCodeForCamera({ name: 'NotReadableError' }) === 'MX-E003', '摄像头错误分类异常');
  const st = { mode: 'live', errorLog: [] };
  recordError(st, 'MX-E006', '推理失败');
  recordError(st, 'MX-E004', '模型失败');
  assert(st.errorLog.length === 2 && st.errorLog[0].code === 'MX-E006' && st.errorLog[0].mode === 'live', '错误日志记录异常');
  for (let i = 0; i < 60; i++) recordError(st, 'MX-E013', `mem ${i}`);
  assert(st.errorLog.length === 50 && st.errorLog[49].message === 'mem 59', '错误日志上限未生效');
  return `错误码 ${Object.keys(ERROR_CODES).length} 个；摄像头错误分类与日志上限 50 正常`;
});

/* 28. EXT-C-08：端到端延迟分位数与漂移摘要 */
test('EXT-C-08 延迟分位数与端到端摘要', () => {
  const s = percentileStats([5, 1, 3, 2, 4, NaN]);
  assert(s.n === 5 && s.p50 === 3 && s.p95 === 5 && s.max === 5 && s.mean === 3, `分位数异常：${JSON.stringify(s)}`);
  assert(percentileStats([]).n === 0 && percentileStats([]).p95 === 0, '空样本应有 0 值');
  const sum = latencySummary({ inference: [10, 20, 30], presentToRender: [25, 30, 40, 100], captureLag: [55], timestampDriftMs: { current: -12.345, maxAbs: 20 } });
  assert(sum.inferenceMs.p50 === 20 && sum.presentToRenderMs.p95 === 100 && sum.captureLagMs.n === 1 && sum.timestampDriftMs.current === -12.3 && sum.timestampDriftMs.maxAbs === 20, `摘要异常：${JSON.stringify(sum)}`);
  return `p50=${sum.inferenceMs.p50}ms p95(呈现→结算)=${sum.presentToRenderMs.p95}ms 漂移=${sum.timestampDriftMs.current}ms`;
});

/* 29. EXT-C-06：画质套件（反光 / 口鼻遮挡 / 人脸过小） */
test('EXT-C-06 画质套件：反光/遮挡/人脸过小', () => {
  const W = 128, H = 72;
  const mkImg = (fn) => {
    const data = new Uint8ClampedArray(W * H * 4);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const v = Math.max(0, Math.min(255, fn(x / W, y / H, x, y)));
      const o = (y * W + x) * 4;
      data[o] = data[o + 1] = data[o + 2] = v; data[o + 3] = 255;
    }
    return { data, width: W, height: H };
  };
  const lm = Array.from({ length: 478 }, (_, i) => ({ x: 0.25 + ((i % 20) / 19) * 0.5, y: 0.2 + (Math.floor(i / 20) % 24) / 23 * 0.6 }));
  const set = (i, x, y) => { lm[i] = { x, y }; };
  set(33, 0.36, 0.38); set(133, 0.44, 0.38); set(263, 0.64, 0.38); set(362, 0.56, 0.38);
  set(61, 0.40, 0.62); set(291, 0.60, 0.62);
  for (const i of [13, 14, 0, 17, 78, 308, 415, 310, 324, 402, 178, 87, 88, 95, 185, 40, 39, 37, 267, 269, 270, 409]) {
    set(i, 0.44 + ((i * 7) % 13) / 13 * 0.12, 0.60 + ((i * 5) % 5) / 5 * 0.04);
  }
  const base = (u, v, x, y) => 120 + ((x % 4 < 2) ? 14 : -14) + ((y % 4 < 2) ? 8 : -8);
  const mouthTexture = (u, v, x, y) => (u > 0.38 && u < 0.62 && v > 0.55 && v < 0.70)
    ? 140 + ((x % 2 === 0) ? 45 : -45) + ((u > 0.48 && u < 0.52) ? -50 : 0)
    : base(u, v, x, y);
  const normal = analyzeFrameQuality(mkImg(mouthTexture), lm);
  assert(!normal.glare && !normal.occlusion && !normal.faceTooSmall, `正常画面误报：${JSON.stringify(normal)}`);
  assert(normal.score > 0.45 && normal.faceSize.w > 0.45 && normal.faceSize.h > 0.55, `正常画质分数/尺寸异常：${JSON.stringify(normal)}`);

  // 眼镜反光：眼周区域高亮饱和
  const glare = analyzeFrameQuality(mkImg((u, v, x, y) => {
    if (((u > 0.30 && u < 0.50) || (u > 0.50 && u < 0.70)) && v > 0.28 && v < 0.48) return 250;
    return mouthTexture(u, v, x, y);
  }), lm);
  assert(glare.glare === true && glare.glareFrac > 0.2, `反光未识别：${JSON.stringify(glare)}`);
  assert(glare.score < normal.score, `反光应降低画质分数：normal=${normal.score} glare=${glare.score}`);

  // 口鼻遮挡：口周区域变成平坦色块
  const occl = analyzeFrameQuality(mkImg((u, v, x, y) => (u > 0.36 && u < 0.64 && v > 0.54 && v < 0.72) ? 120 : base(u, v, x, y)), lm);
  assert(occl.occlusion === true && occl.mouthGrad < 3 && occl.cheekGrad > 5, `遮挡未识别：${JSON.stringify(occl)}`);
  assert(occl.score < normal.score, `遮挡应降低画质分数：normal=${normal.score} occl=${occl.score}`);

  // 人脸过小：关键点包围盒缩小到画面 1/6 以下
  const lmSmall = lm.map((p) => ({ x: 0.42 + (p.x - 0.25) * 0.25, y: 0.42 + (p.y - 0.2) * 0.25 }));
  const small = analyzeFrameQuality(mkImg(mouthTexture), lmSmall);
  assert(small.faceTooSmall === true && small.faceSize.h < 0.22, `人脸过小未识别：${JSON.stringify(small)}`);

  const msgs = qualityIssueMessages(glare).concat(qualityIssueMessages(occl)).concat(qualityIssueMessages(small));
  assert(msgs.length === 3 && qualityIssueMessages(normal).length === 0, '问题提示文案异常');
  return `正常 score=${normal.score}；反光 glareFrac=${glare.glareFrac} score=${glare.score}；遮挡 mouthGrad=${occl.mouthGrad}/cheekGrad=${occl.cheekGrad}；小人脸 h=${small.faceSize.h}`;
});

/* 30. EXT-B-11：多人脸主体选择（默认最大脸 / 点击指定 / 跨帧轨迹保持） */
test('EXT-B-11 多人脸主体选择与遮罩逻辑', () => {
  const box = (x0, y0, x1, y1) => { const w = x1 - x0, h = y1 - y0; return { bbox: { minX: x0, minY: y0, maxX: x1, maxY: y1, w, h, area: w * h, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2 } }; };
  const left = box(0.10, 0.20, 0.35, 0.70);   // 面积 0.125
  const right = box(0.55, 0.15, 0.90, 0.80);  // 面积 0.2275（默认主体）
  const faces = [left, right];
  assert(selectSubjectIndex(faces) === 1, '默认应选面积最大的右侧人脸');
  assert(selectSubjectIndex(faces, { pick: { x: 0.2, y: 0.4 } }) === 0, '点击左侧人脸内部应选中索引 0');
  assert(selectSubjectIndex(faces, { pick: { x: 0.42, y: 0.5 } }) === 0, '点击空白处应选最近中心（左侧）');
  assert(resolveSubject(faces, {}).index === 1, 'resolveSubject 默认应选最大脸');
  const r1 = resolveSubject(faces, { pick: { x: 0.2, y: 0.4 } });
  assert(r1.index === 0 && r1.track && Math.abs(r1.track.cx - 0.225) < 1e-9, '轨迹应记录所选主体中心');
  // 顺序交换 + 轻微移动后仍保持原主体（不因最大脸换人而跳变）
  const leftMoved = box(0.12, 0.20, 0.37, 0.70);
  const swapped = [right, leftMoved];
  const r2 = resolveSubject(swapped, { track: r1.track });
  assert(r2.index === 1, '轨迹应跟随移动后的原主体（索引 1）而非默认最大脸');
  // 主体离开（距离 > 0.22）→ 回退到最大脸
  assert(resolveSubject([box(0.1, 0.2, 0.35, 0.7)], { track: { cx: 0.8, cy: 0.5, w: 0.25 } }).index === 0, '仅剩一张脸时应选中它');
  const fb = faceBox([{ x: 0.2, y: 0.3 }, { x: 0.5, y: 0.7 }, { x: 0.35, y: 0.5 }]);
  assert(Math.abs(fb.cx - 0.35) < 1e-9 && Math.abs(fb.area - 0.12) < 1e-9, `faceBox 计算异常：${JSON.stringify(fb)}`);
  assert(selectSubjectIndex([]) === -1, '空人脸列表应返回 -1');
  return `默认最大脸=1；点击左侧=0；轨迹保持移动主体=${r2.index}；包围盒中心=${fb.cx}`;
});

/* 31. EXT-C-04：5 点视线校准（仿射拟合、注视区域、眼动与转头分离） */
test('EXT-C-04 5 点视线校准与注视区域', () => {
  assert(GAZE_TARGETS.length === 5 && GAZE_TARGETS.map((t) => t.key).join(',') === 'center,left,right,up,down', '注视目标应为 5 点');
  // 合成观察：真实映射约 tx = 0.5 + 0.35*gx，ty = 0.5 + 0.35*gy
  const rawG = {
    center: [0.02, -0.01], left: [-0.95, -0.01], right: [0.98, 0.02], up: [0.00, -0.85], down: [0.03, 0.90],
  };
  const samples = GAZE_TARGETS.map((t) => ({ gx: rawG[t.key][0], gy: rawG[t.key][1], tx: t.x, ty: t.y }));
  const model = fitGazeModel(samples);
  assert(model && model.ok && model.n === 5 && model.residual < 0.06, `拟合失败或残差过大：${JSON.stringify(model)}`);
  assert(Math.abs(model.a - 0.35) < 0.06 && Math.abs(model.e - 0.35) < 0.06 && Math.abs(model.b) < 0.06 && Math.abs(model.d) < 0.06, `系数偏离真实映射：${JSON.stringify(model)}`);
  assert(Math.abs(model.c - 0.5) < 0.06 && Math.abs(model.f - 0.5) < 0.06, '截距应接近中心 0.5');

  const centerPos = applyGazeModel(model, 0.02, -0.01);
  const leftPos = applyGazeModel(model, -0.95, -0.01);
  const upPos = applyGazeModel(model, 0.00, -0.85);
  const downPos = applyGazeModel(model, 0.03, 0.90);
  assert(gazeZone(centerPos.x, centerPos.y) === 'center', `中心样本应判为中心：${JSON.stringify(centerPos)}`);
  assert(gazeZone(leftPos.x, leftPos.y) === 'left', `左侧样本应判为左：${JSON.stringify(leftPos)}`);
  assert(gazeZone(upPos.x, upPos.y) === 'up' && gazeZone(downPos.x, downPos.y) === 'down', '上下样本区域判定异常');
  assert(gazeZone(0.9, 0.5) === 'right' && gazeZone(0.5, 0.5) === 'center' && gazeZone(null, 0.5) === 'unknown', 'gazeZone 边界异常');

  const grCenter = gazeAversionFromModel(centerPos, { yaw: 0, pitch: 0 });
  const grLeft = gazeAversionFromModel(leftPos, { yaw: 0, pitch: 0 });
  const grLeftTurned = gazeAversionFromModel(leftPos, { yaw: 40, pitch: 0 });
  assert(grCenter.zone === 'center' && grCenter.gazeAversion < 0.05, `中心注视不应判为回避：${JSON.stringify(grCenter)}`);
  assert(grLeft.zone === 'left' && grLeft.gazeAversion > 0.3, `侧方注视应产生回避提示：${JSON.stringify(grLeft)}`);
  assert(grLeftTurned.eyeAversion < grLeft.eyeAversion, '明显转头时应降低眼球偏移部分的权重（眼动与转头分离）');
  assert(grLeftTurned.yawA >= 0.8 && grLeftTurned.gazeAversion >= 0.8, '转头本身仍由 yawA 单独计入');

  assert(fitGazeModel(samples.slice(0, 3)) === null, '少于 4 点应返回 null');
  assert(fitGazeModel(samples.map((s) => ({ ...s, gx: 0.1, gy: 0.1 }))) === null, '注视无变化时应拒绝拟合（退化）');
  return `残差=${(model.residual * 100).toFixed(2)}%，a=${model.a} e=${model.e}；中心/左/上/下区域正确；转头眼动权重 ${grLeft.eyeAversion.toFixed(2)}→${grLeftTurned.eyeAversion.toFixed(2)}`;
});

/* 32. ACC-17：情绪解码拒识 / 歧义提示 / 负证据 / 判读弱化 */
test('ACC-17 拒识阈值、歧义标记与判读弱化', () => {
  const low = decodeEmotions({ AU10: 0.15 });
  assert(low.neutral === true && low.max < 0.075 && low.ambiguous === false, `单 AU10 弱证据应拒识为中性：${JSON.stringify({ top: low.top.key, max: low.max })}`);
  const zero = decodeEmotions({ AU4: 0.02 });
  assert(zero.neutral === true && zero.max < 0.075, '低于阈值应拒识');
  const smile = decodeEmotions({ AU12: 0.55, AU14: 0.35, AU6: 0.35, AU9: 0.12, AU10: 0.1 }, { AU12: 0, AU14: 0 });
  assert(smile.top.key === 'joy' || smile.top.key === 'neutral', `高 AU12 不应被厌恶抢答：${smile.top.key}`);
  const disgust = smile.rows.find((r) => r.key === 'disgust');
  const disgustOnly = decodeEmotions({ AU9: 0.5, AU10: 0.5, AU4: 0.35 }).rows.find((r) => r.key === 'disgust');
  assert(disgust.score < disgustOnly.score * 0.5, `负证据应显著压低笑容下的厌恶：${disgust.score} vs ${disgustOnly.score}`);
  const auAmb = { AU1: 0.39807, AU5: 0.1625, AU14: 0.03024, AU17: 0.35909, AU20: 0.14882 };
  const amb = decodeEmotions(auAmb);
  assert(amb.ambiguous === true && amb.margin < 0.03 && amb.neutral === false, `前两名接近应标记歧义：${JSON.stringify({ top: amb.top.key, margin: amb.margin })}`);
  const reading = buildReading({
    leakAU: auAmb, leakEmotion: amb, surfaceEmotion: amb, incongruence: 0, leakStrength: 0.5,
    metrics: { stress: 30, arousal: 20, load: 20, mask: 0, leak: 50, blinkRate: 15, gazeAversion: 0 }, quality: 0.9, stability: 1,
  });
  assert(reading.body.includes('难以区分') && reading.body.includes('不是结论'), '歧义时判读应追加“难以区分”且保持假设措辞');
  assert(reading.confidenceLabel && reading.tendency.includes('可考虑'), '判读应给出置信分档与弱化建议');
  const weak = buildReading({
    leakAU: {}, leakEmotion: decodeEmotions({}), surfaceEmotion: null, incongruence: 0, leakStrength: 0,
    metrics: { stress: 0 }, quality: 1, stability: 1,
  });
  assert(weak.confidence === 0 && weak.confidenceLevel === 'insufficient', '无证据时证据充分度应为 0/证据不足');
  return `拒识 max=${low.max.toFixed(3)}；笑+鼻部 AU 下厌恶 ${disgust.score.toFixed(3)} < 纯厌恶 ${disgustOnly.score.toFixed(3)} 的 50%；歧义 ${amb.rows[0].key}/${amb.rows[1].key} margin=${amb.margin.toFixed(3)}`;
});

/* 33. EXT-A-01：多人脸独立跟踪、每脸独立检测器/事件隔离 */
function mfBox(cx, cy, w, h) {
  return { minX: cx - w / 2, maxX: cx + w / 2, minY: cy - h / 2, maxY: cy + h / 2, w, h, area: w * h, cx, cy };
}
function mfFace(cx, cy, w, h, au = {}, extra = {}) {
  return {
    bbox: mfBox(cx, cy, w, h),
    landmarks: null,
    frame: {
      au, asym: extra.asym || {}, quality: extra.quality ?? 0.95, stability: extra.stability ?? 0.95,
      gaze: { x: 0, y: 0 }, head: { yaw: 0, pitch: 0, roll: 0 }, eyesClosed: 0,
    },
  };
}
const mfPulse = (t, c, s, amp) => amp * Math.exp(-((t - c) ** 2) / (2 * s * s));
function runMfFrames(analyzer, facesAt, start = 0, dur = 3, fps = 30) {
  const perTrack = new Map();
  let last = null;
  for (let i = 0; i <= Math.round(dur * fps); i++) {
    const t = start + i / fps;
    last = analyzer.update(facesAt(t), t, { width: 1280, height: 720, sensitivity: 1, temporalMode: 'rule', imgQuality: 0.9 });
    for (const tr of last.tracks) {
      if (tr.newEvents?.length) {
        if (!perTrack.has(tr.id)) perTrack.set(tr.id, []);
        perTrack.get(tr.id).push(...tr.newEvents.map((e) => ({ ...e })));
      }
    }
  }
  return { last, perTrack };
}
test('EXT-A-01 多人脸独立分析：事件不串人、每脸独立检测器/门控/基线', () => {
  const analyzer = new MultiFaceAnalyzer({ maxFaces: 5, sensitivity: 1, temporalMode: 'rule' });
  const facesAt = (t) => {
    // A（左侧）约 1.0s 产生 AU12+AU6（愉悦）
    const aJoy = mfPulse(t, 1.0, 0.14, 0.85);
    const andrew = mfFace(0.26, 0.5, 0.28, 0.46, { AU12: aJoy, AU6: aJoy * 0.8 });
    // B（右侧）约 2.0s 产生 AU4+AU7+AU23（愤怒）
    const bAng = mfPulse(t, 2.0, 0.14, 0.85);
    const bella = mfFace(0.74, 0.5, 0.24, 0.42, { AU4: bAng, AU7: bAng * 0.75, AU23: bAng * 0.7 });
    return [andrew, bella];
  };
  const { last, perTrack } = runMfFrames(analyzer, facesAt, 0, 3.2, 30);
  assert(last.visibleCount === 2 && last.tracks.length === 2, `应跟踪两张脸：${JSON.stringify({ visible: last.visibleCount, tracks: last.tracks.length })}`);
  assert(last.assignments.length === 2 && last.assignments[0] === 'F1' && last.assignments[1] === 'F2', `ID 分配异常：${JSON.stringify(last.assignments)}`);
  const [a, b] = last.tracks;
  assert(a.detector !== b.detector && a.gate !== b.gate, '每张脸必须有独立检测器与门控状态');
  const evA = perTrack.get('F1') || [];
  const evB = perTrack.get('F2') || [];
  assert(evA.length > 0 && evB.length > 0, `两条轨道都应产生事件：A=${evA.length}, B=${evB.length}`);
  const ausA = new Set(evA.flatMap((e) => (e.jointAus?.length ? e.jointAus : [e.au])));
  const ausB = new Set(evB.flatMap((e) => (e.jointAus?.length ? e.jointAus : [e.au])));
  assert([...ausA].some((k) => k === 'AU12' || k === 'AU6') && ![...ausA].some((k) => ['AU4', 'AU7', 'AU23'].includes(k)), `A 轨道混入 B 的 AU：${[...ausA]}`);
  assert([...ausB].some((k) => ['AU4', 'AU7', 'AU23'].includes(k)) && ![...ausB].some((k) => ['AU12', 'AU6'].includes(k)), `B 轨道混入 A 的 AU：${[...ausB]}`);
  assert(evA.every((e) => e.trackId === 'F1') && evB.every((e) => e.trackId === 'F2'), '事件 trackId 归属错误');
  assert(a.eventCount >= evA.length && b.eventCount >= evB.length, '每条轨道的事件计数应独立累计');
  assert(a.reading && b.reading && a.reading !== b.reading, '每条轨道应有自己的判读对象');
  return `A=${evA.length}(${[...ausA].join('/')}) B=${evB.length}(${[...ausB].join('/')})；独立检测器/门控/判读`;
});

test('EXT-A-01 稳定 ID 跟踪、TTL 过期与长期离开后重新编号', () => {
  const analyzer = new MultiFaceAnalyzer({ maxFaces: 3, ttlMs: 2000 });
  // 初始两张脸
  let t = 0;
  const step = (faces, secs = 1, fps = 30, start = null) => {
    let res = null;
    const t0 = start == null ? t : start;
    for (let i = 0; i <= Math.round(secs * fps); i++) res = analyzer.update(faces, t0 + i / fps);
    t = t0 + secs;
    return res;
  };
  const A = mfFace(0.25, 0.5, 0.26, 0.44, {});
  const B = mfFace(0.75, 0.5, 0.22, 0.40, {});
  let res = step([A, B], 0.8, 30, 0);
  assert(res.assignments.join(',') === 'F1,F2', `初始 ID 应为 F1,F2：${res.assignments}`);
  // A 离开 1.2s（TTL 2s 内），仅剩 B
  res = step([B], 1.2, 30, t + 1 / 30);
  assert(res.visibleCount === 1 && res.tracks.length === 2, `A 暂离应保留轨道：${JSON.stringify({ v: res.visibleCount, n: res.tracks.length })}`);
  assert(res.tracks.find((x) => x.id === 'F1').visible === false, 'A 暂离应标记不可见');
  // A 回到原位置 → 保持 F1；B 轻微移动仍为 F2
  const A2 = mfFace(0.255, 0.505, 0.26, 0.44, {});
  const B2 = mfFace(0.745, 0.5, 0.22, 0.40, {});
  res = step([A2, B2], 0.4, 30, t + 1 / 30);
  assert(res.assignments.join(',') === 'F1,F2', `返回后应保持 ID：${res.assignments}`);
  // 顺序交换仍按位置匹配，不按数组顺序
  res = step([B2, A2], 0.3, 30, t + 1 / 30);
  assert(res.assignments.join(',') === 'F2,F1', `交换输入顺序后仍按位置匹配：${res.assignments}`);
  // A 长期离开超过 TTL（2s）→ F1 被清理；新出现的脸拿到新编号 F3
  res = step([B], 2.4, 20, t + 1 / 30);
  assert(!res.tracks.some((x) => x.id === 'F1'), '超过 TTL 的轨道应被清理');
  const C = mfFace(0.25, 0.5, 0.26, 0.44, {});
  res = step([B, C], 0.2, 30, t + 1 / 30);
  assert(res.assignments.includes('F2'), `B 应保持 F2：${res.assignments}`);
  assert(res.assignments.includes('F3') && !res.assignments.includes('F1'), `新脸应获得新 ID F3：${res.assignments}`);
  // 无脸输入：全部不可见、newEvents 清空
  res = analyzer.update([], t + 0.4);
  assert(res.visibleCount === 0 && res.tracks.every((x) => x.visible === false && x.newEvents.length === 0), '无脸帧应清空可见性/新事件');
  return 'F1/F2 暂离返回保持；交换顺序仍按位置匹配；TTL 后清理并从 F3 递增';
});

test('EXT-A-01 超过上限丢弃最小人脸且不串入已有轨道；maxFaces 上限 5', () => {
  const analyzer = new MultiFaceAnalyzer({ maxFaces: 2 });
  assert(new MultiFaceAnalyzer({ maxFaces: 99 }).maxFaces === MULTIFACE_LIMITS.maxFaces && MULTIFACE_LIMITS.maxFaces === 5, 'maxFaces 应限制在 1~5');
  const big = mfFace(0.35, 0.5, 0.30, 0.46, {});
  const mid = mfFace(0.72, 0.5, 0.24, 0.42, {});
  const tiny = (t) => {
    const v = mfPulse(t, 1.2, 0.16, 1.0);
    return mfFace(0.1, 0.5, 0.10, 0.18, { AU4: v, AU7: v * 0.8, AU23: v * 0.8 });
  };
  let last = null;
  const evByTrack = new Map();
  for (let i = 0; i <= 120; i++) {
    const t = i / 30;
    last = analyzer.update([big, mid, tiny(t)], t, { imgQuality: 0.9 });
    for (const tr of last.tracks) {
      if (tr.newEvents?.length) evByTrack.set(tr.id, [...(evByTrack.get(tr.id) || []), ...tr.newEvents]);
    }
  }
  assert(last.visibleCount === 2 && last.tracks.length === 2, `最多 2 条轨道：${JSON.stringify({ v: last.visibleCount, n: last.tracks.length })}`);
  assert(last.assignments.length === 3 && last.assignments[2] === null, `第三张最小脸应被丢弃：${JSON.stringify(last.assignments)}`);
  assert(last.dropped > 100, `丢弃次数应逐帧累计：${last.dropped}`);
  assert(last.tracks.every((tr) => Math.abs(tr.bbox.cx - 0.1) > 0.1), '被丢弃的小脸不应对应任何轨道包围盒');
  assert(last.tracks.every((tr) => !(evByTrack.get(tr.id) || []).some((e) => e.au === 'AU4')), '被丢弃小脸的爆发不应串入已跟踪轨道');
  assert(last.tracks.every((tr) => tr.eventCount === 0), `已跟踪轨道不应产生事件：${last.tracks.map((x) => x.eventCount)}`);
  return `保留 2/3，dropped=${last.dropped}，小脸爆发未串入；maxFaces 上限=${MULTIFACE_LIMITS.maxFaces}`;
});

test('EXT-A-01 每张脸自适应基线互不污染（setExcluded 暂停/恢复重置该脸）', () => {
  const analyzer = new MultiFaceAnalyzer({ maxFaces: 2 });
  const A = mfFace(0.28, 0.5, 0.26, 0.44, { AU23: 0.45 });
  const B = mfFace(0.74, 0.5, 0.24, 0.42, {});
  let last = null;
  for (let i = 0; i <= 180; i++) last = analyzer.update([A, B], i / 30, { imgQuality: 0.9 });
  const tA = last.tracks.find((x) => x.id === 'F1');
  const tB = last.tracks.find((x) => x.id === 'F2');
  assert(tA.baselineAU.AU23 > tB.baselineAU.AU23 + 0.03, `A 的 AU23 自适应基线应高于 B：A=${tA.baselineAU.AU23} B=${tB.baselineAU.AU23}`);
  assert(tB.baselineAU.AU23 < 0.05, `B 的中性基线应接近 0：${tB.baselineAU.AU23}`);
  // 暂停 B 的分析（撤回同意）
  assert(analyzer.setExcluded('F2', true) === true, 'setExcluded 应作用于已有轨道');
  const evA0 = analyzer.tracks.get('F1').eventCount, evB0 = analyzer.tracks.get('F2').eventCount;
  const Bburst = mfFace(0.74, 0.5, 0.24, 0.42, { AU4: 0.9, AU7: 0.8, AU23: 0.8 });
  let excludedSawB = false;
  for (let i = 0; i <= 60; i++) {
    const res = analyzer.update([A, Bburst], 6.1 + i / 30, { imgQuality: 0.9 });
    if (res.visibleCount !== 1) excludedSawB = true;
    if (i === 60) last = res;
  }
  const tBx = last.tracks.find((x) => x.id === 'F2');
  assert(!excludedSawB && tBx.excluded === true, '被暂停的人脸不应计入可见分析人数');
  assert(tBx.eventCount === evB0 && tBx.newEvents.length === 0, '被暂停的人脸不产生事件');
  assert(analyzer.tracks.get('F1').eventCount >= evA0, '暂停 B 不影响 A 的连续分析');
  // 恢复分析：重置该脸基线，之后新爆发可再次触发全新事件
  assert(analyzer.setExcluded('F2', false) === true && analyzer.tracks.get('F2').excluded === false, '恢复分析应生效');
  let resumedEvents = 0;
  for (let i = 0; i <= 90; i++) {
    const t = 8.2 + i / 30;
    const pulse = mfPulse(t, 8.9, 0.14, 0.95);
    const B2 = mfFace(0.74, 0.5, 0.24, 0.42, { AU4: pulse, AU7: pulse * 0.8, AU23: pulse * 0.8 });
    analyzer.update([A, B2], t, { imgQuality: 0.9 });
    resumedEvents += analyzer.tracks.get('F2').newEvents.length;
  }
  assert(resumedEvents > 0, '恢复被暂停的人脸后应能以自己的新基线继续产生事件');
  return `A 基线 AU23=${tA.baselineAU.AU23} > B=${tB.baselineAU.AU23}；暂停期间 B 无事件；恢复后新事件=${resumedEvents}`;
});

test('EXT-A-01 主读轨道选择、resetStreams/clearTracks/reset 语义与摘要', () => {
  const analyzer = new MultiFaceAnalyzer({ maxFaces: 3 });
  const small = mfFace(0.25, 0.5, 0.16, 0.3, {});
  const large = mfFace(0.7, 0.5, 0.30, 0.48, {});
  const t = [0, 1 / 30, 2 / 30];
  let res = analyzer.update([small, large], 0, { imgQuality: 0.9 });
  // 新轨道按人脸面积从大到小分配编号：大脸 F1、小脸 F2（与输入数组顺序无关）
  const smallId = res.assignments[0];
  const largeId = res.assignments[1];
  assert(largeId === 'F1' && smallId === 'F2', `初始应按面积分配 F1=大脸/F2=小脸：${res.assignments}`);
  // 默认主读 = 可见未排除中面积最大
  let primary = selectPrimaryTrack(res.tracks, {});
  assert(primary.id === largeId, `默认主读应为最大脸 ${largeId}：${primary?.id}`);
  // 手动固定到小脸仍保持（即使不是最大）
  primary = selectPrimaryTrack(res.tracks, { manual: true, manualId: smallId });
  assert(primary.id === smallId, '手动固定应优先');
  // previousId 在仍可见时保留（避免主读跳变）
  primary = selectPrimaryTrack(res.tracks, { previousId: smallId });
  assert(primary.id === smallId, 'previousId 应保留');
  // 不可见/被排除的候选不参与
  analyzer.setExcluded(smallId, true);
  res = analyzer.update([small, large], 1 / 30, { imgQuality: 0.9 });
  primary = selectPrimaryTrack(res.tracks, { manual: true, manualId: smallId });
  assert(primary.id === largeId, '被排除的手动目标应回退到可见最大脸');
  analyzer.update([], 2 / 30);
  const tracksNow = analyzer.list();
  assert(selectPrimaryTrack(tracksNow, { previousId: largeId }) === null, '全部不可见时应返回 null');
  assert(selectPrimaryTrack([], {}) === null, '空轨道应返回 null');
  // 恢复小脸并累积一些事件/统计后测试 resetStreams 保留 ID 与历史但清空流状态
  analyzer.setExcluded(smallId, false);
  let evTotal = 0;
  for (let i = 0; i <= 90; i++) {
    const tt = 0.5 + i / 30;
    const p = mfPulse(tt, 1.2, 0.14, 0.9);
    const fLarge = mfFace(0.7, 0.5, 0.30, 0.48, { AU12: p, AU6: p * 0.8 });
    res = analyzer.update([small, fLarge], tt, { imgQuality: 0.9 });
    evTotal += res.tracks.reduce((n, tr) => n + tr.newEvents.length, 0);
  }
  assert(evTotal > 0, '重置前应有事件');
  const before = summarizeMultiFace(res.tracks, { enabled: true, maxFaces: 3, dropped: res.dropped, primaryTrackId: largeId });
  assert(before.enabled === true && before.trackCount === 2 && before.primaryTrackId === largeId, '摘要头部字段异常');
  const trLarge = before.tracks.find((x) => x.id === largeId);
  assert(trLarge && trLarge.events > 0 && trLarge.frames > 0 && trLarge.baselineAU && trLarge.artifactCounts, '摘要应包含每轨统计/基线');
  const histEvents = analyzer.tracks.get(largeId).eventCount;
  const histFrames = analyzer.tracks.get(largeId).stats.frames;
  analyzer.resetStreams();
  const largeAfter = analyzer.tracks.get(largeId);
  assert(largeAfter.eventCount === histEvents && largeAfter.stats.frames === histFrames && largeAfter.events.length > 0, 'resetStreams 应保留轨道 ID/历史事件与累计统计');
  assert(largeAfter.leak === 0 && largeAfter.reading === null && largeAfter.newEvents.length === 0 && largeAfter.surfaceInit === false, 'resetStreams 应清空流状态/判读/表层基线');
  // clearTracks 保留编号：新脸获得 F3 而非 F1
  analyzer.clearTracks();
  assert(analyzer.activeCount() === 0 && analyzer.list().length === 0, 'clearTracks 应清空轨道');
  res = analyzer.update([small], 5.0, { imgQuality: 0.9 });
  assert(res.assignments[0] === 'F3', `clearTracks 后新轨道应沿用递增编号 F3：${res.assignments}`);
  // reset() 重置编号与 dropped
  analyzer.reset();
  res = analyzer.update([small], 6.0, { imgQuality: 0.9 });
  assert(res.assignments[0] === 'F1' && res.dropped === 0, `reset() 后应从 F1 重新计数：${res.assignments}`);
  // 会话 resetSessionRuntime：清空多人脸轨道/事件并保留模式开关与对象
  const st = createAppState();
  st.multiFaceEnabled = true;
  st.multiFace = new MultiFaceAnalyzer({ maxFaces: 3 });
  st.multiFace.update([small], 0.1, { imgQuality: 0.9 });
  st.multiFaceTracks = st.multiFace.list();
  st.events.push({ id: 1 });
  st.multiFaceDropped = 4;
  resetSessionRuntime(st);
  assert(st.multiFaceEnabled === true && st.multiFaceTracks.length === 0 && st.multiFaceDropped === 0 && st.events.length === 0, 'resetSessionRuntime 应清空轨道/事件并保留模式开关');
  assert(st.multiFace.list().length === 0 && st.multiFacePrimaryId === null, 'resetSessionRuntime 应重置分析器');
  st.multiFace.update([small], 0.2, { imgQuality: 0.9 });
  assert(st.multiFace.list()[0].id === 'F1', '会话重置后编号从 F1 重新开始');
  return `主读回退/previousId 正常；resetStreams 保留 ${histEvents} 事件；clearTracks 后新 ID=F3；摘要轨道数=${before.trackCount}`;
});

/* 34. EXT-F-02：i18n 消息字典（中英切换/占位符/缺失回退/情绪名本地化） */
test('EXT-F-02 i18n 消息本地化、占位符与缺失 key 回退', () => {
  setLang('zh');
  const zhTitle = tr('report.title');
  const zhBadge = tr('mf.badge', { count: 3, max: 5, dropped: 2 });
  const zhMissing = tr('__no_such_key__', {}, '回退文案');
  assert(zhTitle === '会话分析报告', `zh 报告标题异常：${zhTitle}`);
  assert(zhBadge.includes('多人脸 3/5') && zhBadge.includes('超限已忽略 2'), `zh 徽标模板异常：${zhBadge}`);
  assert(zhMissing === '回退文案', `缺失 key 应回退调用方文案：${zhMissing}`);
  setLang('en');
  const enTitle = tr('report.title');
  const enBadge = tr('mf.badge', { count: 3, max: 5, dropped: 2 });
  const enNote = tr('report.mf.note', { maxFaces: 5, visible: 2, tracks: 3, dropped: 1, primary: 'F2' });
  const enLat = tr('report.quality.lat', { n: 30, p50: '10.0', p95: '20.0', e2e: '', cap: '', drift: '0', driftMax: '12' });
  assert(enTitle === 'Session Analysis Report', `en 报告标题异常：${enTitle}`);
  assert(enBadge.includes('Multi-face 3/5') && enBadge.includes('over-limit ignored 2'), `en 徽标模板异常：${enBadge}`);
  assert(enNote.includes('primary readout F2') && enNote.includes('over-limit faces ignored 1'), `en 多人脸说明占位异常：${enNote}`);
  assert(enLat.includes('Inference latency p50 10.0ms') && !/[\u4e00-\u9fff]/.test(enLat), `en 延迟文案残留中文或占位异常：${enLat}`);
  // 选择器/消息共用 t()：选择器优先；未知消息走 fallback
  assert(i18nT('#btnStart', 'x') === 'Start Camera', 't() 应保持旧选择器行为');
  assert(i18nT('report.title', 'x') === 'Session Analysis Report', 't() 应能读取 MESSAGES');
  assert(i18nT('__missing__', 'FALLBACK') === 'FALLBACK', 't() 未知 key 应回退 fallback');
  // 情绪显示名本地化（对象/中文标签两条路径，未知标签原样返回）
  assert(localizedEmotionLabel({ key: 'joy', label: '愉悦', labelEn: 'Joy' }, 'en') === 'Joy', 'en 情绪名应为 Joy');
  assert(localizedEmotionLabel({ key: 'joy', label: '愉悦', labelEn: 'Joy' }, 'zh') === '愉悦', 'zh 情绪名应为 愉悦');
  assert(localizedEmotionByLabel('愤怒', 'en') === 'Anger' && localizedEmotionByLabel('平静', 'en') === 'Neutral', '按中文标签映射英文失败');
  assert(localizedEmotionByLabel('未知情绪', 'en') === '未知情绪' && localizedEmotionByLabel('喜悦', 'zh') === '喜悦', '未知/中文标签应原样返回');
  // 解码行携带 labelEn，供报告/清单按语言显示
  const dec = decodeEmotions({ AU12: 0.9, AU6: 0.8 });
  assert(dec.rows.every((r) => typeof r.labelEn === 'string' && r.labelEn.length > 0), 'decodeEmotions.rows 应包含 labelEn');
  setLang('zh');
  return `zh/en 标题与徽标模板、占位符替换、缺失回退、情绪名本地化（${dec.rows.length} 类）均正常`;
});

/* 35. EXT-D-02：推理后端偏好（?delegate=auto|gpu|cpu）与回退判定 */
test('EXT-D-02 推理后端偏好规范化、尝试顺序与回退标记', () => {
  assert(normalizeDelegatePreference('GPU') === 'gpu' && normalizeDelegatePreference(' cpu ') === 'cpu' && normalizeDelegatePreference('auto') === 'auto', '大小写/空白规范化失败');
  assert(normalizeDelegatePreference('webgpu') === 'auto' && normalizeDelegatePreference(null) === 'auto' && normalizeDelegatePreference('') === 'auto', '未知/空偏好应回退 auto');
  assert(delegateAttemptOrder('cpu').join(',') === 'CPU', 'cpu 应仅尝试 CPU');
  assert(delegateAttemptOrder('auto').join(',') === 'GPU,CPU' && delegateAttemptOrder('gpu').join(',') === 'GPU,CPU', 'auto/gpu 应先 GPU 再 CPU');
  const a = delegateOutcome('auto', 'GPU');
  const b = delegateOutcome('auto', 'CPU');
  const c = delegateOutcome('cpu', 'CPU');
  const d = delegateOutcome('gpu', 'CPU');
  const e = delegateOutcome('gpu', 'GPU');
  assert(a.delegate === 'GPU' && a.fallback === false && a.requested === 'auto', 'auto+GPU 不应标记回退');
  assert(b.delegate === 'CPU' && b.fallback === true && b.requested === 'auto', 'auto+CPU 应标记回退');
  assert(c.delegate === 'CPU' && c.fallback === false && c.forcedCpu === true, 'cpu 强制不标记回退');
  assert(d.delegate === 'CPU' && d.fallback === true && d.requested === 'gpu', 'gpu 请求失败回退 CPU 应标记回退');
  assert(e.delegate === 'GPU' && e.fallback === false && e.forcedCpu === false, 'gpu 成功不应标记回退');
  return 'auto/gpu/cpu 尝试顺序与回退标记正确；未知偏好回退 auto；cpu 强制不误报回退';
});

/* 36. ACC-11 / EXT-B-05：置信度校准拟合、运行时应用与多人脸接线 */
test('ACC-11/EXT-B-05 置信度校准拟合、ECE/Brier 改善、运行时应用与退化保护', () => {
  const pairs = [];
  for (let i = 0; i < 30; i++) pairs.push({ confidence: 0.35, correct: i < 18 }); // 60%
  for (let i = 0; i < 30; i++) pairs.push({ confidence: 0.85, correct: i < 22 }); // 73%
  const pack = fitConfidenceCalibration(pairs, { bins: 5, generatedAt: '2026-01-01T00:00:00.000Z' });
  assert(pack.schema === 'microx-confidence-calibration' && pack.version === 1 && pack.platt.calibrated === true, '拟合结果头部异常');
  assert(pack.reliability.n === 60 && pack.reliability.eceAfter <= pack.reliability.eceBefore && pack.reliability.brierAfter <= pack.reliability.brierBefore,
    `校准后 ECE/Brier 应不升：${JSON.stringify({ ece: [pack.reliability.eceBefore, pack.reliability.eceAfter], brier: [pack.reliability.brierBefore, pack.reliability.brierAfter] })}`);
  assert(validateConfidenceCalibration(pack).ok, '合法校准包应通过校验');
  assert(!validateConfidenceCalibration({ ...pack, schema: 'x' }).ok && !validateConfidenceCalibration({ ...pack, platt: { ...pack.platt, a: -1 } }).ok && !validateConfidenceCalibration(null).ok, '非法校准包应被拒绝');
  const badEn = validateConfidenceCalibration({ schema: 'x', version: 2, platt: { a: -1, b: 0, calibrated: 'no', n: -1 }, reliability: [] }, 'en');
  assert(!badEn.ok && badEn.errors.length >= 4 && badEn.errors.every((e) => !/[\u4e00-\u9fff]/.test(e)) && badEn.errors.some((e) => e.includes('platt.a')), '校准校验英文错误异常：' + badEn.errors.join('; '));
  const raw = { confidence: 0.8, confidenceLevel: 'high', confidenceLabel: '高置信', title: 't', leakKey: 'anger' };
  const cal = calibrateReadingConfidence(raw, pack);
  assert(cal.calibrated === true && cal.confidenceRaw === 0.8 && cal.confidence === Number(applyPlatt(0.8, pack.platt).toFixed(4)), `校准值不符：${JSON.stringify(cal)}`);
  assert(cal.confidence !== raw.confidence && cal.confidenceLevel === confidenceLevel(cal.confidence).level && cal.confidenceLabel === confidenceLevel(cal.confidence).label, '校准应更新置信度与分档');
  assert(cal.calibrationStatus === 'real', `非合成校准包应标 real：${cal.calibrationStatus}`);
  assert(raw.confidence === 0.8 && raw.calibrated === undefined, '校准不应修改原判读对象');
  // P0-2（F-03）：合成样例校准包（syntheticOnly=true）单独标记；未加载/退化必须标 none 且 calibrated=false
  const syn = calibrateReadingConfidence(raw, { ...pack, syntheticOnly: true });
  assert(syn.calibrated === true && syn.calibrationStatus === 'synthetic', `合成样例校准包应标 synthetic：${JSON.stringify({ c: syn.calibrated, s: syn.calibrationStatus })}`);
  const noEv = calibrateReadingConfidence({ confidence: 0, confidenceLevel: 'insufficient', confidenceLabel: '证据不足' }, pack);
  assert(noEv.confidence === 0 && noEv.confidenceLevel === 'insufficient' && noEv.confidenceRaw === 0 && !noEv.calibrated && noEv.calibrationStatus === 'real', '无证据不得被校准抬高');
  const unusable = { ...pack, platt: { ...pack.platt, calibrated: false } };
  const unchanged = calibrateReadingConfidence(raw, unusable);
  assert(unchanged.confidence === 0.8 && !unchanged.calibrated && unchanged.calibrationStatus === 'none' && unchanged.confidenceRaw === undefined, '未拟合/退化校准不得改变输出且应标 none');
  const noCal = calibrateReadingConfidence(raw, null);
  assert(noCal.confidence === 0.8 && noCal.calibrated === false && noCal.calibrationStatus === 'none', '未加载校准包应标 none 且不改置信度');
  const small = fitConfidenceCalibration([{ confidence: 0.5, correct: true }, { confidence: 0.6, correct: false }]);
  assert(small.platt.calibrated === false && small.reliability.eceAfter === small.reliability.eceBefore, '样本不足应拒绝校准');
  const allTrue = fitConfidenceCalibration(Array.from({ length: 12 }, (_, i) => ({ confidence: 0.5 + (i % 3) * 0.1, correct: true })));
  assert(allTrue.platt.calibrated === false && allTrue.platt.degenerate === true, '单一标签应标记退化');
  // 多人脸分析器接线：注入校准后每条轨道判读与事件判读带 confidenceRaw/calibrated
  const analyzer = new MultiFaceAnalyzer({ maxFaces: 1 });
  analyzer.setConfidenceCalibration(pack);
  let sawCalibrated = false;
  let eventSeen = 0;
  for (let i = 0; i <= 90; i++) {
    const t = i / 30;
    const p = mfPulse(t, 1.2, 0.14, 0.9);
    const res = analyzer.update([mfFace(0.5, 0.5, 0.28, 0.44, { AU12: p, AU6: p * 0.8 })], t, { imgQuality: 0.95 });
    const tr = res.tracks[0];
    if (tr.reading?.calibrated && tr.reading.confidenceRaw > 0) sawCalibrated = true;
    for (const e of tr.newEvents || []) {
      if (e.artifact) continue;
      eventSeen += 1;
      assert(e.reading?.calibrated === true && e.reading.confidenceRaw > 0, '多人脸事件判读应带校准信息');
    }
  }
  assert(sawCalibrated && eventSeen > 0, `多人脸轨道判读应应用置信度校准（calibrated=${sawCalibrated}, events=${eventSeen}）`);
  return `Platt a=${pack.platt.a} b=${pack.platt.b}；ECE ${pack.reliability.eceBefore}→${pack.reliability.eceAfter}；Brier ${pack.reliability.brierBefore}→${pack.reliability.brierAfter}；0.8→${cal.confidence}；无证据保持 0；多人脸事件=${eventSeen}`;
});

/* 37. EXT-F-02：判读叙事、AU 名称与置信分档中英双语（buildReading / auLabel / confidenceLevel） */
test('EXT-F-02 判读叙事与 AU 名称中英双语（英文无中文残留，切回中文恢复）', () => {
  const au = { AU12: 0.75, AU6: 0.65 };
  const leak = decodeEmotions(au);
  const surface = decodeEmotions(au);
  setLang('en');
  const joy = buildReading({ leakAU: au, leakEmotion: leak, surfaceEmotion: surface, incongruence: 0, leakStrength: 0.7, metrics: { stress: 10 }, quality: 0.9, stability: 0.9 });
  // P0-1（F-02）：标题/正文/建议去确定性断言——保留线索含义但不再宣称“真实/Genuine”
  assert(joy.title === 'Smile With Eye Involvement (Spontaneous-Smile Cue)', `en 判读标题异常：${joy.title}`);
  assert(joy.body.includes('hypothesis based on limited facial movement cues') && joy.body.includes('Duchenne'), `en 正文异常：${joy.body.slice(0, 70)}`);
  assert(joy.tendency.includes('If this hypothesis holds') && joy.tags.includes('Spontaneous smile cue'), 'en 建议/标签异常');
  assert(!/[\u4e00-\u9fff]/.test([joy.title, joy.body, joy.tendency, ...joy.tags, joy.evidence].join(' ')), 'en 判读仍残留中文');
  assert(joy.confidenceLabel === 'High confidence' && joy.confidenceLevel === 'high', `en 置信标签异常：${joy.confidenceLabel}/${joy.confidenceLevel}`);
  assert(auLabel('AU12', 'en') === 'AU12 Lip Corner Puller' && auLabel('AU12') === 'AU12 嘴角上扬', 'AU 名称本地化异常');
  assert(joy.evidence.includes('Lip Corner Puller') && joy.evidence.includes('Cheek Raiser'), `en 证据 AU 名称异常：${joy.evidence}`);
  const calm = buildReading({ leakAU: {}, leakEmotion: decodeEmotions({}), surfaceEmotion: surface, incongruence: 0, leakStrength: 0, metrics: {}, quality: 1, stability: 1 });
  assert(calm.title === 'Emotionally Steady' && calm.confidence === 0 && calm.confidenceLabel === 'Insufficient evidence', `en 平稳判读异常：${calm.title}/${calm.confidenceLabel}`);
  const masked = buildReading({
    leakAU: { AU4: 0.8, AU7: 0.7 }, leakEmotion: decodeEmotions({ AU4: 0.8, AU7: 0.7 }),
    surfaceEmotion: decodeEmotions({ AU12: 0.8, AU6: 0.7 }), incongruence: 0.7, leakStrength: 0.8, metrics: { stress: 40 }, quality: 0.9, stability: 0.9,
  });
  assert(masked.title === 'Suppressed-Anger Cue (Anger vs Restraint)' && masked.body.includes('Joy'), `en 掩饰判读异常：${masked.title} / ${masked.body.slice(0, 140)}`);
  const ambiguous = buildReading({
    leakAU: { AU1: 0.6, AU15: 0.5, AU4: 0.5, AU5: 0.4, AU7: 0.4, AU20: 0.35 }, leakEmotion: decodeEmotions({ AU1: 0.6, AU15: 0.5, AU4: 0.5, AU5: 0.4, AU7: 0.4, AU20: 0.35 }),
    surfaceEmotion: surface, incongruence: 0, leakStrength: 0.6, metrics: { stress: 20 }, quality: 0.9, stability: 0.9,
  });
  if (ambiguous.title === 'Mild Movement Fluctuation' || ambiguous.body.includes('hypothesis')) {
    assert(!/[\u4e00-\u9fff]/.test(ambiguous.title + ambiguous.body), 'en 波动判读残留中文');
  }
  setLang('zh');
  const joyZh = buildReading({ leakAU: au, leakEmotion: leak, surfaceEmotion: surface, incongruence: 0, leakStrength: 0.7, metrics: { stress: 10 }, quality: 0.9, stability: 0.9 });
  assert(joyZh.title === '眼周参与的笑（自发微笑线索）' && joyZh.confidenceLabel === '高置信' && joyZh.body.includes('不是结论'), `zh 判读恢复异常：${joyZh.title}/${joyZh.confidenceLabel}`);
  assert(joyZh.evidence.includes('嘴角上扬') && joyZh.evidence.includes('颧部收紧'), `zh 证据 AU 名称异常：${joyZh.evidence}`);
  // P0-1（F-02/F-10）：全部 13 类判读均不得出现确定性心理断言；tendency 不得给出操控/试探型策略
  const HARD_CLAIMS = ['真实存在', '大概率是真实的', '有意识地管理', '不想被看出来', '刻意隐藏', '心理距离正在拉大', '正在心里反复打草稿', '本能的排斥', '对方正在判断', '情绪已经下沉', '并不认同', '只是不愿直接冲突', '大概率', '一定是', '肯定是'];
  const MANIPULATIVE = ['提出一个具体请求', '顺势推进当前话题', '安全的方式提问', '更安全的提问', '试探', '拿捏'];
  const scenarios = [
    { au: { AU12: 0.75, AU6: 0.65 }, stress: 10 },
    { au: { AU12: 0.7 }, stress: 10 },
    { au: { AU4: 0.8, AU7: 0.7 }, surface: { AU12: 0.8, AU6: 0.7 }, stress: 40 },
    { au: { AU4: 0.8, AU7: 0.7 }, stress: 40 },
    { au: { AU12: 0.45, AU14: 0.7, AU4: 0.25 }, stress: 20, asym: { AU12: 0.5, AU14: 0.6 } },
    { au: { AU9: 0.8, AU10: 0.7 }, stress: 20 },
    { au: { AU1: 0.7, AU5: 0.8, AU20: 0.6 }, stress: 30 },
    { au: { AU1: 0.7, AU15: 0.8 }, stress: 30 },
    { au: { AU2: 0.8, AU5: 0.8, AU25: 0.7, AU26: 0.7 }, stress: 20 },
    { au: { AU1: 0.65, AU4: 0.55, AU23: 0.5 }, stress: 40 },
    { au: {}, stress: 75 },
    { au: {}, stress: 10 },
  ];
  let checkedNarratives = 0;
  for (const lang of ['zh', 'en']) {
    setLang(lang);
    for (const sc of scenarios) {
      for (const surfaceAU of [sc.surface || { AU12: 0.6, AU6: 0.5 }, {}]) {
        const leakEmo = decodeEmotions(sc.au, sc.asym || {});
        const surfaceEmo = decodeEmotions(surfaceAU);
        const rd = buildReading({ leakAU: sc.au, leakEmotion: leakEmo, surfaceEmotion: surfaceEmo, incongruence: 0.6, leakStrength: 0.5, metrics: { stress: sc.stress }, quality: 0.9, stability: 0.9 });
        const full = `${rd.title} ${rd.body} ${rd.tendency || ''}`;
        for (const w of HARD_CLAIMS) assert(!full.includes(w), `${lang} 判读仍含确定性断言「${w}」：${rd.title}`);
        for (const w of MANIPULATIVE) assert(!full.includes(w), `${lang} 判读仍含操控/试探建议「${w}」：${rd.title}`);
        assert(/假设/.test(rd.body) || /hypothesis/.test(rd.body), `${lang} 判读缺少假设声明：${rd.title}`);
        assert(rd.tendency && (lang === 'zh' ? rd.tendency.includes('若该假设成立') : rd.tendency.includes('If this hypothesis holds')), `${lang} 建议缺少验证前置：${rd.title}`);
        checkedNarratives += 1;
      }
    }
  }
  setLang('zh');
  return `en: ${joy.title} (${joy.confidenceLabel}) / ${calm.title} (${calm.confidenceLabel}) / ${masked.title}；AU=${auLabel('AU12', 'en')}；zh 恢复 ${joyZh.title}；区间场景 ${checkedNarratives} 条判读无断言/操控词`;
});

/* 44. EXT-E-10：插件情绪原型接入 decodeEmotions / 本地化 / 表里一致性 */
test('EXT-E-10 插件情绪原型接入情绪解码与本地化', () => {
  let dupRejected = false;
  registerPlugin({
    name: 'selftest-emo', version: '1.0.0',
    emotionPrototypes: [
      { key: 'amusement', label: '逗乐', labelEn: 'Amusement', short: '逗乐', color: '#abcdef', proto: { AU12: 1.0, AU6: 0.8 } },
      { key: 'joy', label: '冲突', proto: { AU12: 1 } },
      { key: 'badproto', label: '空原型', proto: { nope: 1 } },
    ],
  });
  try { registerPlugin({ name: 'selftest-emo', version: '1.0.0' }); } catch { dupRejected = true; }
  assert(dupRejected, '重复插件名应被拒绝');
  assert(listPlugins().some((p) => p.name === 'selftest-emo'), '插件列表缺少已注册项');
  const catalog = getEmotionCatalog();
  assert(catalog.filter((e) => e.key === 'amusement').length === 1, '插件原型未进入目录');
  assert(catalog.filter((e) => e.key === 'joy').length === 1, '内置 key 冲突原型不应追加');
  assert(!catalog.some((e) => e.key === 'badproto'), '无效原型不应进入目录');
  const au = { AU12: 0.7, AU6: 0.4 };
  const dec = decodeEmotions(au, {});
  const row = dec.rows.find((r) => r.key === 'amusement');
  assert(row && row.score > 0.5 && row.plugin === undefined, '插件原型未参与解码');
  assert(dec.top.key === 'amusement' && dec.top.labelEn === 'Amusement', `插件原型未成为 top：${dec.top.key}`);
  assert(new Set(dec.rows.map((r) => r.key)).size === dec.rows.length, '解码 rows 出现重复 key');
  assert(localizedEmotionByLabel('逗乐', 'en') === 'Amusement', '插件情绪英文标签映射失败');
  assert(localizedEmotionLabel(dec.top, 'en') === 'Amusement' && localizedEmotionLabel(dec.top, 'zh') === '逗乐', '插件情绪双语显示失败');
  const inc = incongruenceBetween(dec, decodeEmotions({ AU12: 0.2 }), 0.6);
  assert(Number.isFinite(inc) && inc >= 0 && inc <= 1, `插件行导致表里一致性异常：${inc}`);
  unregisterPlugin('selftest-emo');
  assert(!decodeEmotions(au, {}).rows.some((r) => r.key === 'amusement'), '注销插件后原型仍残留');
  return `插件原型 top=${dec.top.key}/${dec.top.labelEn}，冲突与无效项已忽略，注销后复原`;
});

/* ===== 第一百零一批：变异基线补测（仅添加合法行为/边界/精度断言） ===== */
const nearNum = (a, b, eps = 1e-9) => Number.isFinite(a) && Math.abs(a - b) <= eps;

/* 45. 检测器：眨眼进入阈值严格大于 0.55、口部共激活伪迹、模板匹配分精度 */
test('变异补测：检测器眨眼阈值/口部伪迹/模板匹配分', () => {
  // 眨眼进入阈值严格大于 0.55：0.55 不触发、0.56 触发
  const b = new MicroDetector({ sensitivity: 1 });
  b.push({ t: 1, au: {}, eyesClosed: 0.55, stability: 1, quality: 1 });
  assert(b.nearBlink(1) === false, `eyesClosed=0.55 不应进入眨眼：${b.nearBlink(1)}/${b.blinkPhase}`);
  b.push({ t: 1.01, au: {}, eyesClosed: 0.56, stability: 1, quality: 1 });
  assert(b.nearBlink(1.01) === true && b.blinkPhase === 'closed', `eyesClosed=0.56 应进入眨眼：${b.nearBlink(1.01)}/${b.blinkPhase}`);

  // 口部共激活：AU25=0.6（oralSignal≈0.528>0.5）时 AU12 事件应标记 artifact='oral'
  const dOral = new MicroDetector({ sensitivity: 1 });
  const oralEvents = [];
  for (let i = 0; i < 160; i++) {
    const t = i / 30;
    const au = { AU25: 0.6 };
    if (t >= 2.0 && t <= 2.15) au.AU12 = 0.5;
    for (const e of dOral.push({ t, au, eyesClosed: 0, stability: 1, quality: 1 }).events) oralEvents.push(e);
  }
  const oralEv = oralEvents.find((e) => e.au === 'AU12');
  assert(oralEv && oralEv.artifact === 'oral', `口部共激活应标记 oral 伪迹：${JSON.stringify(oralEvents.map((e) => [e.au, e.artifact]))}`);

  // 模板匹配分：梯形脉冲（AU4+AU7，幅度 0.3，上升 0.07 / 保持 0.04 / 下降 0.11）→ onset/offset≈0.0667、riseRate≈3.761、matchScore=0.715
  const d = new MicroDetector({ sensitivity: 1 });
  const trapEvents = [];
  {
    const c = 2.0, up = 0.07, hold = 0.04, down = 0.11;
    const a = c - (up + hold / 2), bb = c + (down + hold / 2);
    for (let i = 0; i < 150; i++) {
      const t = i / 30;
      let v = 0;
      if (t > a && t < bb) v = t < a + up ? 0.3 * (t - a) / up : t > bb - down ? 0.3 * (bb - t) / down : 0.3;
      for (const e of d.push({ t, au: { AU4: v, AU7: v }, eyesClosed: 0, stability: 1, quality: 1 }).events) trapEvents.push(e);
    }
  }
  assert(trapEvents.length === 2, `梯形脉冲应产生 AU4/AU7 两个事件：${trapEvents.length}`);
  for (const e of trapEvents) {
    assert(nearNum(e.onset, 0.06666666666666665, 1e-9) && nearNum(e.offset, 0.06666666666666687, 1e-9), `${e.au} onset/offset 异常：${e.onset}/${e.offset}`);
    assert(nearNum(e.riseRate, 3.7610661036651947, 1e-9), `${e.au} riseRate 异常：${e.riseRate}`);
    assert(e.matchScore === 0.715, `${e.au} matchScore 应为 0.715（0.4·rise + 0.3·fall + 0.3·rate）：${e.matchScore}`);
  }
  return `眨眼阈值 0.55→${b.blinkPhase}；oral=${oralEv.artifact}；matchScore=${trapEvents.map((e) => e.matchScore).join('/')}`;
});

/* 46. 情绪解码：插件零权重过滤、共激活去重阈值与扣减精度、厌恶覆盖权重 */
test('变异补测：插件零权重/去共激活阈值/厌恶覆盖权重', () => {
  // 插件原型中非正权重应被忽略；全零原型不进入目录
  const pname = 'mut-probe-zero';
  let zeroOnlyListed = true, zeroProto = null;
  try {
    registerPlugin({
      name: pname, version: '1.0.0',
      emotionPrototypes: [
        { key: 'zeroOnly', label: '零权重', proto: { AU4: 0 } },
        { key: 'zeroPlus', label: '零加正', proto: { AU4: 0, AU12: 1 } },
      ],
    });
    const cat = getEmotionCatalog();
    zeroOnlyListed = cat.some((e) => e.key === 'zeroOnly');
    zeroProto = (cat.find((e) => e.key === 'zeroPlus') || {}).proto || null;
  } finally {
    unregisterPlugin(pname);
  }
  assert(zeroOnlyListed === false, '全零权重插件原型不应进入目录');
  assert(zeroProto && Object.keys(zeroProto).join(',') === 'AU12' && zeroProto.AU12 === 1, `零权重 AU 应被过滤：${JSON.stringify(zeroProto)}`);

  // 共激活去重：AU6~AU7 冗余 0.35，overlap=0.5 → cut=0.5×0.35×0.5=0.0875→0.087，各扣 0.0875
  const dd = dedupeCoactivation({ AU6: 0.5, AU7: 0.5 });
  assert(dd.applied.length === 1 && dd.applied[0].pair === 'AU6~AU7' && dd.applied[0].cut === 0.087, `去重 cut 异常：${JSON.stringify(dd.applied)}`);
  assert(nearNum(dd.au.AU6, 0.4125, 1e-12) && nearNum(dd.au.AU7, 0.4125, 1e-12), `去重扣减异常：${JSON.stringify(dd.au)}`);
  // 重叠恰为 0.04 时不触发去重（阈值需严格大于 0.04）
  const ddLow = dedupeCoactivation({ AU6: 0.04, AU7: 0.1 });
  assert(ddLow.applied.length === 0 && ddLow.au.AU6 === 0.04 && ddLow.au.AU7 === 0.1, `overlap=0.04 不应去重：${JSON.stringify(ddLow)}`);

  // 厌恶原型覆盖权重：raw=0.07 时仅 AU9/AU10/AU17/AU4 均未超过 0.08，coverage 权重 0.6
  const dg = decodeEmotions({ AU9: 0.07, AU10: 0.07, AU17: 0.07, AU4: 0.07 });
  const dgRow = dg.rows.find((r) => r.key === 'disgust');
  assert(dgRow && nearNum(dgRow.score, 0.01398456826648574, 1e-9), `厌恶分数异常：${JSON.stringify(dgRow)}`);
  return `插件零权重已过滤：${JSON.stringify(zeroProto)}；cut=${dd.applied[0].cut}，AU6=${dd.au.AU6}；disgust=${dgRow.score}`;
});

/* 47. 眨眼门控：阈值/抬升/回落线性衰减与默认 dt */
test('变异补测：眨眼门控权重边界与默认 dt', () => {
  const g = createGateState();
  applyPreGate({ au: { AU4: 0.2 }, eyesClosed: 0 }, g, { dt: 0.033, stability: 1, quality: 1 });
  // eyesClosed=0.45 不触发（阈值严格大于 0.45）
  const r45 = applyPreGate({ au: { AU4: 0.2 }, eyesClosed: 0.45 }, g, { dt: 0.033, stability: 1, quality: 1 });
  assert(r45.gate.blink === 0 && r45.gate.blinkActive === false && r45.au.AU4 === 0.2, `eyesClosed=0.45 不应触发眨眼门控：${JSON.stringify(r45.gate)}`);
  // eyesClosed=0.5 → clamp((0.5-0.3)/0.4, 0.5, 1)=0.5
  const r50 = applyPreGate({ au: { AU4: 0.2 }, eyesClosed: 0.5 }, g, { dt: 0.033, stability: 1, quality: 1 });
  assert(r50.gate.blink === 0.5 && r50.gate.blinkActive === true, `eyesClosed=0.5 门控权重应为 0.5：${JSON.stringify(r50.gate)}`);

  const g2 = createGateState();
  applyPreGate({ au: {}, eyesClosed: 0 }, g2, { dt: 0.033, stability: 1, quality: 1 });
  // eyesClosed=0.55 → (0.55-0.3)/0.4=0.625
  const r55 = applyPreGate({ au: {}, eyesClosed: 0.55 }, g2, { dt: 0.033, stability: 1, quality: 1 });
  assert(r55.gate.blink === 0.625, `eyesClosed=0.55 门控权重应为 0.625：${r55.gate.blink}`);
  // 达到 1 后以 dt=0.06 回落 → 1-0.06/0.12=0.5
  const r90 = applyPreGate({ au: {}, eyesClosed: 0.9 }, g2, { dt: 0.033, stability: 1, quality: 1 });
  assert(r90.gate.blink === 1, `eyesClosed=0.9 应达到 1：${r90.gate.blink}`);
  const d06 = applyPreGate({ au: {}, eyesClosed: 0 }, g2, { dt: 0.06, stability: 1, quality: 1 });
  assert(d06.gate.blink === 0.5 && d06.gate.blinkActive === true, `dt=0.06 回落应为 0.5 且仍活跃：${JSON.stringify(d06.gate)}`);

  // 默认 dt=0.033：达到 1 后不传 dt → 1-0.033/0.12=0.725
  const g3 = createGateState();
  applyPreGate({ au: {}, eyesClosed: 0 }, g3, { dt: 0.033, stability: 1, quality: 1 });
  applyPreGate({ au: {}, eyesClosed: 0.9 }, g3, { dt: 0.033, stability: 1, quality: 1 });
  const dDef = applyPreGate({ au: {}, eyesClosed: 0 }, g3, {});
  assert(dDef.gate.blink === 0.725, `默认 dt=0.033 回落应为 0.725：${dDef.gate.blink}`);
  return `blink: 0.45→0、0.5→0.5、0.55→0.625、0.9→1；回落 dt0.06→0.5、默认→0.725`;
});

/* 48. 几何特征：关键点数量边界、画幅宽 0 回退、头姿补偿与融合权重 */
test('变异补测：几何特征关键点边界/画幅/头姿补偿/融合权重', () => {
  const lm = Array.from({ length: 468 }, () => ({ x: 0, y: 0 }));
  lm[33] = { x: -0.5, y: 0 };
  lm[263] = { x: 0.5, y: 0 };
  lm[13] = { x: 0, y: 0 };
  lm[14] = { x: 0, y: 0.1 };
  const fs16 = { width: 1280, height: 720 };
  const gf = computeGeometryFeatures(lm, {}, fs16);
  assert(gf && gf.lipGap === 0.05625, `468 点应可用且 lipGap=0.05625：${JSON.stringify(gf)}`);
  assert(computeGeometryFeatures(lm.slice(0, 467), {}, fs16) === null, '467 个关键点应拒绝（需 >=468）');
  // yaw=50° 补偿：lipGap=0.05625/cos(50°)
  const gy = computeGeometryFeatures(lm, { yaw: 50, pitch: 0 }, fs16);
  const expYaw = 0.05625 / Math.cos(50 * Math.PI / 180);
  assert(gy && nearNum(gy.lipGap, expYaw, 1e-9), `yaw=50° 补偿异常：${gy && gy.lipGap} vs ${expYaw}`);
  // frameSize.width=0 应回退 16:9，与显式 1280×720 完全一致
  const gz = computeGeometryFeatures(lm, {}, { width: 0, height: 720 });
  assert(gz && JSON.stringify(gz) === JSON.stringify(gf), 'frameSize.width=0 应回退 16:9');
  // 融合权重为冻结常量，防止未验证时权重被静默改动
  const W = GEOMETRY_FUSION_WEIGHTS;
  assert(W.AU1 === 0.2 && W.AU2 === 0.2 && W.AU4 === 0.15 && W.AU6 === 0.15 && W.AU7 === 0.15
    && W.AU9 === 0.1 && W.AU10 === 0.1 && W.AU12 === 0.2 && W.AU15 === 0.2 && W.AU20 === 0.15
    && W.AU23 === 0.15 && W.AU25 === 0.15 && W.AU26 === 0.15, `几何融合权重异常：${JSON.stringify(W)}`);
  return `468 点 lipGap=${gf.lipGap}，467 点拒绝；yaw50=${gy.lipGap.toFixed(6)}；width0 回退一致；权重 ${Object.keys(W).length} 项`;
});

/* 49. 配置阈值与时间 HMM 默认结构/分类边界 */
test('变异补测：配置阈值与 TemporalHMM 默认结构/分类边界', () => {
  const th = DETECTOR_CONFIG.thresholds;
  assert(th.startMin === 0.048 && th.startScale === 0.085 && th.endMin === 0.026, `检测阈值常量异常：${JSON.stringify({ startMin: th.startMin, startScale: th.startScale, endMin: th.endMin })}`);
  assert(th.microDur === 0.5 && th.subtleDur === 0.95, `微表情时长阈值异常：${JSON.stringify({ microDur: th.microDur, subtleDur: th.subtleDur })}`);
  const hmm = new TemporalHMM();
  // 空事件：dur=0.1、onset=offset=0.4×dur=0.04、peak=0 → 0.5729444...
  const s0 = hmm.score({});
  assert(nearNum(s0, 0.5729444444444445, 1e-9), `TemporalHMM.score({}) 默认结构分异常：${s0}`);
  // dur 恰为 microDur=0.5 且快速结构 → 仍判 micro（边界含等号）
  const cMicro = hmm.classify({ dur: 0.5, onset: 0.01, offset: 0.01, peak: 0.5, type: 'micro' });
  assert(cMicro.type === 'micro', `dur=0.5 快速事件应为 micro：${JSON.stringify(cMicro)}`);
  // dur 恰为 subtleDur=0.95 → subtle（>0.95 才 macro）
  const cSub = hmm.classify({ dur: 0.95, onset: 0.01, offset: 0.01, peak: 0.5, type: 'micro' });
  assert(cSub.type === 'subtle', `dur=0.95 应为 subtle：${JSON.stringify(cSub)}`);
  return `阈值 ${th.startMin}/${th.startScale}/${th.endMin}、${th.microDur}/${th.subtleDur}；score({})=${s0}；classify 0.5→${cMicro.type}、0.95→${cSub.type}`;
});

/* 50. 头姿不对称校准：样本数下界、居中判定与斜率钳制 */
test('变异补测：不对称校准样本边界与斜率钳制', () => {
  const cal = (rows) => fitAsymBias(rows.map(([yaw, roll, y]) => ({ asym: { AU12: y }, head: { yaw, roll } })));
  // 恰 5 行样本可用；4 行不足应跳过
  const a5 = cal([[0, 0, 0], [5, 0, 0.1], [10, 0, 0.2], [20, 0, 0.4], [20, 10, 0.5]]);
  const e5 = a5.keys.AU12;
  assert(e5 && e5.n === 5 && nearNum(e5.coef[0], 0.24, 1e-9) && e5.coef[1] === 0 && e5.coef[2] === 0, `5 行校准应仅保存截距：${JSON.stringify(e5)}`);
  const a4 = cal([[0, 0, 0], [5, 0, 0.1], [10, 0, 0.2], [20, 0, 0.4]]);
  assert(!a4.keys.AU12, `4 行样本不应拟合：${JSON.stringify(a4.keys)}`);
  // 12 行但头姿变化极小（最大偏离 0.04675 < 0.05）→ 视为未居中，仅保存截距
  const aMid = cal([...Array(11).fill([0, 0, 0.1]), [1.02, 0, 0.9]]);
  const eMid = aMid.keys.AU12;
  assert(eMid && eMid.n === 12 && nearNum(eMid.coef[0], 1 / 6, 1e-9) && eMid.coef[1] === 0 && eMid.coef[2] === 0, `未居中 12 行应仅保存截距：${JSON.stringify(eMid)}`);
  // 斜率每 20° 最多修正 ±1.0（原始斜率≈2 被钳制到 1）
  const aYaw = cal([...Array(6).fill([0, 0, 0]), ...Array(6).fill([20, 0, 2])]);
  assert(aYaw.keys.AU12.coef[1] === 1, `yaw 斜率应钳制为 1：${JSON.stringify(aYaw.keys.AU12)}`);
  const aRoll = cal([...Array(6).fill([0, 0, 0]), ...Array(6).fill([0, 20, 2])]);
  assert(aRoll.keys.AU12.coef[2] === 1, `roll 斜率应钳制为 1：${JSON.stringify(aRoll.keys.AU12)}`);
  // 负斜率同样钳制到 -1.0（原始斜率≈-2）
  const aYawNeg = cal([...Array(6).fill([0, 0, 0]), ...Array(6).fill([20, 0, -2])]);
  assert(aYawNeg.keys.AU12.coef[1] === -1, `yaw 负斜率应钳制为 -1：${JSON.stringify(aYawNeg.keys.AU12)}`);
  const aRollNeg = cal([...Array(6).fill([0, 0, 0]), ...Array(6).fill([0, 20, -2])]);
  assert(aRollNeg.keys.AU12.coef[2] === -1, `roll 负斜率应钳制为 -1：${JSON.stringify(aRollNeg.keys.AU12)}`);
  // 居中判定严格大于 0.05：yaw 0.5° 与 2.5° 各 6 行（x 偏离均值恰为 0.05）→ 不算居中，仅保存截距
  const aEdge = cal([...Array(6).fill([0.5, 0, 0]), ...Array(6).fill([2.5, 0, 2])]);
  assert(aEdge.keys.AU12 && aEdge.keys.AU12.n === 12 && aEdge.keys.AU12.coef[1] === 0 && aEdge.keys.AU12.coef[2] === 0, `偏离恰为 0.05 不应线性拟合：${JSON.stringify(aEdge.keys.AU12)}`);
  return `5 行 n=${e5.n}/coef0=${e5.coef[0]}；4 行跳过；未居中 12 行 coef=${JSON.stringify(eMid.coef)}；钳制 yaw=${aYaw.keys.AU12.coef[1]}/${aYawNeg.keys.AU12.coef[1]} roll=${aRoll.keys.AU12.coef[2]}/${aRollNeg.keys.AU12.coef[2]}；偏离 0.05 边界 coef=${JSON.stringify(aEdge.keys.AU12.coef)}`;
});

/* 51. 离线精修：快/慢/中脉冲精确快照、6 帧最小样本、候选聚类间隔与边界低幅尾 */
test('变异补测：离线精修快照/6 帧边界/聚类间隔/边界阈值', () => {
  const trapFrames = (amp, up, hold, down, n = 120, fps = 30, pedestal = null) => {
    const out = [];
    const c = 2.0, a = c - (up + hold / 2), b = c + (down + hold / 2);
    for (let i = 0; i < n; i++) {
      const t = i / fps;
      let v = 0;
      if (t > a && t < b) v = t < a + up ? amp * (t - a) / up : t > b - down ? amp * (b - t) / down : amp;
      if (pedestal && t >= pedestal[0] && t <= pedestal[1]) v = Math.max(v, pedestal[2]);
      out.push({ t, valid: 'face', au: { AU4: v }, quality: 1, stability: 1, blink: 0 });
    }
    return out;
  };
  // 快速脉冲：边界恰为峰值前后 1 帧（1/30s），riseRate 由零相位平滑+双向基线唯一决定
  const fast = refineSession(trapFrames(0.35, 0.05, 0, 0.05), { sensitivity: 1 });
  assert(fast.events.length === 1 && fast.stats.candidates === 1 && fast.stats.faceFrames === 120, `快速脉冲事件数异常：${JSON.stringify({ n: fast.events.length, stats: fast.stats })}`);
  const fe = fast.events[0];
  assert(fe.au === 'AU4' && nearNum(fe.tStart, 59 / 30, 1e-9) && nearNum(fe.tEnd, 61 / 30, 1e-9) && fe.peakT === 2, `快速脉冲边界异常：${JSON.stringify({ tStart: fe.tStart, tEnd: fe.tEnd, peakT: fe.peakT })}`);
  assert(nearNum(fe.onset, 1 / 30, 1e-9) && nearNum(fe.offset, 1 / 30, 1e-9) && nearNum(fe.dur, 2 / 30, 1e-9), `快速脉冲时程异常：${JSON.stringify({ onset: fe.onset, offset: fe.offset, dur: fe.dur })}`);
  assert(nearNum(fe.riseRate, 8.73374130566223, 1e-3), `快速脉冲 riseRate 异常：${fe.riseRate}`);
  assert(fe.matchScore === 0.838 && fe.type === 'micro' && fe.jointCount === 1, `快速脉冲分类异常：${JSON.stringify({ matchScore: fe.matchScore, type: fe.type, jointCount: fe.jointCount })}`);
  // 慢速脉冲：平滑/基线时间常数变化会改变 riseRate 与 matchScore
  const slow = refineSession(trapFrames(0.35, 0.22, 0, 0.22), { sensitivity: 1 });
  assert(slow.events.length === 1, `慢速脉冲应产生 1 个事件：${slow.events.length}`);
  assert(nearNum(slow.events[0].riseRate, 1.7885515826856015, 1e-3) && slow.events[0].matchScore === 0.257 && slow.events[0].type === 'subtle', `慢速脉冲快照异常：${JSON.stringify({ rr: slow.events[0].riseRate, ms: slow.events[0].matchScore, type: slow.events[0].type })}`);
  // 中等不对称脉冲：保持 0.06/上升 0.07/下降 0.10
  const mid = refineSession(trapFrames(0.3, 0.07, 0.06, 0.10), { sensitivity: 1 });
  assert(mid.events.length === 1 && nearNum(mid.events[0].riseRate, 4.071356756645802, 1e-3) && mid.events[0].matchScore === 0.718 && mid.events[0].type === 'micro', `中等脉冲快照异常：${JSON.stringify(mid.events[0])}`);

  // 6 帧为最小可用样本（n<6 才返回空）
  const six = [];
  for (let i = 0; i < 6; i++) {
    const t = i / 30;
    const v = i >= 1 && i <= 3 ? 0.6 : 0.05;
    six.push({ t, valid: 'face', au: { AU4: v, AU7: v * 0.8 }, quality: 1, stability: 1, blink: 0 });
  }
  const sixRes = refineSession(six, { sensitivity: 1 });
  assert(sixRes.stats.faceFrames === 6 && sixRes.stats.candidates === 1 && sixRes.events.length === 1, `6 帧样本应可精修：${JSON.stringify({ stats: sixRes.stats, n: sixRes.events.length })}`);
  const fiveRes = refineSession(six.slice(0, 5), { sensitivity: 1 });
  assert(fiveRes.stats.faceFrames === 5 && fiveRes.stats.candidates === 0 && fiveRes.events.length === 0, `5 帧样本应直接返回空：${JSON.stringify(fiveRes.stats)}`);

  // 候选聚类间隔：两峰相隔 0.11s（<=0.12s）应聚为同一候选簇
  const dbl = [];
  for (let i = 0; i <= 60; i++) {
    const t = i / 30;
    const v = t > 1.95 && t < 2.05 ? (t < 2 ? 0.35 * (t - 1.95) / 0.05 : 0.35 * (2.05 - t) / 0.05) : 0;
    dbl.push({ t, valid: 'face', au: { AU4: v }, quality: 1, stability: 1, blink: 0 });
  }
  const p2 = 2.11;
  for (let j = 0; j < 60; j++) {
    const t = p2 + j / 30;
    const x = Math.abs(t - p2);
    const v = x < 0.05 ? 0.35 * (1 - x / 0.05) : 0;
    dbl.push({ t, valid: 'face', au: { AU4: v }, quality: 1, stability: 1, blink: 0 });
  }
  const gapRes = refineSession(dbl, { sensitivity: 1 });
  assert(gapRes.stats.candidates === 1 && gapRes.events.length === 1, `相隔 0.11s 的候选样本应聚为 1 簇：${JSON.stringify({ candidates: gapRes.stats.candidates, n: gapRes.events.length })}`);

  // 边界判定：峰值后 0.05 的低幅平台（低于 endTh=0.045? 经平滑略高于）不应把事件拖长为 0.33s；原实现边界止于 2.0333s
  const ped = refineSession(trapFrames(0.35, 0.05, 0, 0.05, 120, 30, [2.05, 2.3, 0.05]), { sensitivity: 1 });
  assert(ped.events.length === 1, `低幅尾平台应仍为 1 个事件：${ped.events.length}`);
  const pe = ped.events[0];
  assert(nearNum(pe.tEnd, 61 / 30, 1e-9) && nearNum(pe.dur, 2 / 30, 1e-9) && pe.matchScore === 0.838 && pe.type === 'micro', `低幅尾平台不应扩展边界：${JSON.stringify({ tEnd: pe.tEnd, dur: pe.dur, matchScore: pe.matchScore, type: pe.type })}`);
  return `fast rr=${fe.riseRate.toFixed(3)}/ms=${fe.matchScore}/${fe.type}；slow ms=${slow.events[0].matchScore}；mid ms=${mid.events[0].matchScore}；6 帧=${sixRes.stats.candidates} 候选；聚类间隔 0.11s→${gapRes.stats.candidates} 簇；尾平台 tEnd=${pe.tEnd.toFixed(4)}`;
});

/* 52. 可靠性工具：风险-覆盖默认覆盖率与 Clopper–Pearson 默认置信水平 */
test('变异补测：风险-覆盖默认覆盖率与二项上界默认置信水平', () => {
  const pairs = [];
  for (let i = 0; i < 10; i++) pairs.push({ confidence: 0.9, correct: i < 8 });
  const rc = riskCoverageCurve(pairs);
  assert(rc.available === true && rc.n === 10, `风险-覆盖输入异常：${JSON.stringify({ available: rc.available, n: rc.n })}`);
  assert(Object.keys(rc.riskAtCoverage).join(',') === '0.5,0.8,0.9', `默认覆盖率应为 [0.5,0.8,0.9]：${Object.keys(rc.riskAtCoverage).join(',')}`);
  assert(rc.aurc === 0.0311 && rc.optimalAurc === 0.0311 && rc.eaurc === 0, `AURC 精度异常：${JSON.stringify({ aurc: rc.aurc, optimalAurc: rc.optimalAurc, eaurc: rc.eaurc })}`);
  assert(rc.riskAtCoverage['0.9'].accepted === 9 && rc.riskAtCoverage['0.9'].errors === 1 && rc.riskAtCoverage['0.9'].errorRate === 0.1111, `覆盖率 0.9 风险异常：${JSON.stringify(rc.riskAtCoverage['0.9'])}`);
  // 自定义 coverages 全部非法时回退默认 [0.5,0.8,0.9]
  const rcFallback = riskCoverageCurve(pairs, { coverages: [0, 1.5] });
  assert(Object.keys(rcFallback.riskAtCoverage).join(',') === '0.5,0.8,0.9', `非法 coverages 应回退默认：${Object.keys(rcFallback.riskAtCoverage).join(',')}`);
  // 合法自定义 coverages 排序去重并保留：仅 [0.9, 0.5] → [0.5, 0.9]
  const rcCustom = riskCoverageCurve(pairs, { coverages: [0.9, 0.5, 0.5] });
  assert(Object.keys(rcCustom.riskAtCoverage).join(',') === '0.5,0.9', `自定义 coverages 应排序去重：${Object.keys(rcCustom.riskAtCoverage).join(',')}`);
  // Clopper–Pearson 默认 confidence=0.95：k=2,n=10 → upper≈0.5069013
  const ubDef = binomialUpperBound(2, 10);
  const ub95 = binomialUpperBound(2, 10, 0.95);
  const ub0 = binomialUpperBound(0, 10);
  assert(nearNum(ubDef, 0.5069013010632024, 1e-9) && ubDef === ub95, `二项上界默认 95% 异常：${ubDef} vs ${ub95}`);
  assert(nearNum(ub0, 0.2588655508930522, 1e-9), `二项上界 k=0 异常：${ub0}`);
  assert(nearNum(binomialUpperBound(2, 10, 0.8075), 0.3851102438972966, 1e-9), `二项上界显式置信水平异常：${binomialUpperBound(2, 10, 0.8075)}`);
  return `覆盖率=${Object.keys(rc.riskAtCoverage).join('/')}，AURC=${rc.aurc}；upper(2,10)=${ubDef}，upper(0,10)=${ub0}`;
});

const pass = results.filter((r) => r.pass).length;
console.log('\n===== 模块自检 =====');
for (const r of results) console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}  —  ${r.detail}`);
console.log(`\n结果：${pass}/${results.length} ${pass === results.length ? 'ALL PASS' : 'FAILED'}`);
process.exit(pass === results.length ? 0 : 1);
