/**
 * tests/stress.mjs — 合成压力回归（ACC-04 / ACC-05 / ACC-13 / ACC-14，纯 Node 无浏览器）
 *
 * 覆盖：
 *  - ACC-04：说话/咀嚼口部共变（AU25/26 + 口部 AU 周期性共变）下 oral 门控持续生效，
 *    口部 AU 不产生非伪迹事件，同时非口部 AU4 微表情仍被检出；
 *  - ACC-05：30s 慢漂移 + 静息抖动下无误报且滑窗 MAD 生效，后段真实多 AU 爆发仍被检出；
 *  - ACC-05：抖动约 12fps 低帧率 + 0.8s 断流（> dtResetSec）不崩溃、不跨断流误报、断流前后爆发均检出；
 *  - ACC-13：对称/轻微不对称/露齿笑共 200+ 参数组合均不得被轻蔑/厌恶抢答；典型不对称轻蔑与
 *    厌恶对照仍成立（含对称低 AU6 嘴角+酒窝不再判为轻蔑的修复回归）；
 *  - ACC-14：21s 长会话含 4 组真实多 AU 爆发、1 个单 AU 慢弱证据、眨眼与低画质伪迹及 no-face 行：
 *    精修保留 9 条真实事件、剔除弱证据与伪迹，实时/精修一致且边界偏移有限。
 *
 * 说明：全部为合成信号压力/回归用例，不代表真实摄像头或真实标注准确率；真实数据验证仍归 ACC-02。
 */
import { MicroDetector } from '../assets/js/detector.js';
import { applyPreGate, createGateState } from '../assets/js/gating.js';
import { decodeEmotions } from '../assets/js/psych.js';
import { refineSession, compareRefinement } from '../assets/js/refine.js';

const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail });
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

// 1) ACC-04：说话/咀嚼口部共变
try {
  const gate = createGateState();
  const det = new MicroDetector({ sensitivity: 1 });
  const evs = [];
  let oralActiveFrames = 0;
  let frames = 0;
  const dur = 6;
  for (let i = 0; i < dur * 30; i++) {
    const t = i / 30;
    const chew = 0.5 + 0.5 * Math.sin(2 * Math.PI * 2.2 * t);
    const eburst = Math.exp(-((t - 2.2) ** 2) / (2 * 0.055 * 0.055));
    const raw = {
      AU25: 0.25 + 0.28 * chew,
      AU26: 0.20 + 0.24 * chew,
      AU12: 0.10 + 0.22 * chew,
      AU14: 0.08 + 0.18 * chew,
      AU23: 0.08 + 0.16 * chew,
      AU4: 0.04 + 0.55 * eburst,
    };
    const pre = applyPreGate({ au: raw, eyesClosed: 0 }, gate, { dt: 1 / 30, stability: 1, quality: 0.95 });
    if (pre.gate.oralActive) oralActiveFrames += 1;
    frames += 1;
    for (const e of det.push({ t, au: pre.au, eyesClosed: 0, stability: 1, quality: 0.95, gate: pre.gate }).events) {
      if (e.type !== 'macro') evs.push({ au: e.au, type: e.type, artifact: e.artifact, tStart: e.tStart, activation: e.activation, oralGate: e.oralGate });
    }
  }
  const oralSet = new Set(['AU12', 'AU14', 'AU23', 'AU25', 'AU26']);
  const oralEvents = evs.filter((e) => oralSet.has(e.au) && !e.artifact);
  const au4Events = evs.filter((e) => e.au === 'AU4' && !e.artifact);
  const activeRatio = oralActiveFrames / frames;
  const ok = gate.oralLevel > 0.35 && activeRatio > 0.8
    && oralEvents.length === 0
    && au4Events.length === 1 && au4Events[0].type === 'micro' && Math.abs(au4Events[0].tStart - 2.1) < 0.25
    && au4Events[0].oralGate > 0.3;
  check('ACC-04 说话/咀嚼共变压力：oral 门控持续生效（>80% 帧）、口部 AU 0 非伪迹事件、AU4 微表情仍检出', ok,
    JSON.stringify({ oralLevel: Number(gate.oralLevel.toFixed(3)), activeRatio: Number(activeRatio.toFixed(2)), oralEvents, au4Events, allEvents: evs }));
} catch (err) {
  check('ACC-04 说话/咀嚼共变压力：oral 门控持续生效（>80% 帧）、口部 AU 0 非伪迹事件、AU4 微表情仍检出', false, String(err.stack || err));
}

// 2) ACC-05：30s 慢漂移 + 静息抖动 + 后段真实爆发
try {
  const det = new MicroDetector({ sensitivity: 1 });
  const evs = [];
  const names = ['AU4', 'AU7', 'AU23', 'AU12', 'AU10', 'AU9', 'AU1'];
  for (let i = 0; i < 30 * 30; i++) {
    const t = i / 30;
    const au = {};
    names.forEach((k, idx) => {
      const drift = 0.10 + 0.06 * Math.sin(2 * Math.PI * 0.04 * t + idx * 0.4);
      const jitter = 0.012 * Math.sin(i * 1.3 + idx) + 0.008 * Math.sin(i * 0.41 + idx * 2);
      au[k] = Math.max(0, drift + jitter);
    });
    const g = Math.exp(-((t - 26.0) ** 2) / (2 * 0.06 * 0.06));
    au.AU12 += 0.55 * g;
    au.AU6 = 0.45 * g;
    au.AU14 = 0.25 * g;
    for (const e of det.push({ t, au, eyesClosed: 0, stability: 1, quality: 0.95 }).events) {
      if (e.type !== 'macro') evs.push({ au: e.au, type: e.type, artifact: e.artifact, tStart: e.tStart, activation: e.activation, jointCount: e.jointCount });
    }
  }
  const before = evs.filter((e) => e.tStart < 25.4);
  const late = evs.filter((e) => e.tStart >= 25.4 && !e.artifact);
  const lateAus = [...new Set(late.map((e) => e.au))].sort();
  const rollMad = det.state.AU4.rollMad;
  const ok = before.length === 0 && rollMad > 0.005
    && late.length === 3 && JSON.stringify(lateAus) === JSON.stringify(['AU12', 'AU14', 'AU6'])
    && late.every((e) => e.jointCount >= 2 && e.type !== 'macro')
    && det.rejectedSingleWeak === 0;
  check('ACC-05 30s 漂移/噪声压力：前 25.4s 零误报、滑窗 MAD 生效、后段 AU12/AU6/AU14 爆发全部检出', ok,
    JSON.stringify({ before: before.length, late, rollMad: Number(rollMad.toFixed(4)), rejected: det.rejectedSingleWeak }));
} catch (err) {
  check('ACC-05 30s 漂移/噪声压力：前 25.4s 零误报、滑窗 MAD 生效、后段 AU12/AU6/AU14 爆发全部检出', false, String(err.stack || err));
}

// 3) ACC-05：抖动低帧率 + 0.8s 断流
try {
  const det = new MicroDetector({ sensitivity: 1 });
  const evs = [];
  let t = 0;
  let frames = 0;
  for (let i = 0; i < 360; i++) {
    const dt = 1 / 12 + 0.02 * Math.sin(i * 1.7);
    t += dt;
    if (t > 12 && t < 12.9) continue; // 0.8s > dtResetSec(0.5)
    frames += 1;
    const g1 = Math.exp(-((t - 3.0) ** 2) / (2 * 0.09 * 0.09));
    const g2 = Math.exp(-((t - 16.0) ** 2) / (2 * 0.09 * 0.09));
    const au = { AU4: 0.35 * g1 + 0.05, AU7: 0.28 * g1 + 0.03, AU12: 0.45 * g2 + 0.03, AU6: 0.35 * g2 + 0.02 };
    for (const e of det.push({ t, au, eyesClosed: 0, stability: 1, quality: 0.95 }).events) {
      if (e.type !== 'macro') evs.push({ au: e.au, type: e.type, artifact: e.artifact, tStart: e.tStart, activation: e.activation, jointCount: e.jointCount });
    }
  }
  const early = evs.filter((e) => e.tStart >= 2.0 && e.tStart < 4.0 && !e.artifact);
  const late = evs.filter((e) => e.tStart >= 15.0 && e.tStart < 17.2 && !e.artifact);
  const inGap = evs.filter((e) => e.tStart >= 11.0 && e.tStart < 14.5);
  const ok = frames >= 330 && frames <= 355
    && early.map((e) => e.au).sort().join(',') === 'AU4,AU7'
    && late.map((e) => e.au).sort().join(',') === 'AU12,AU6'
    && inGap.length === 0
    && [...early, ...late].every((e) => e.jointCount >= 2 && (e.type === 'micro' || e.type === 'subtle'));
  check('ACC-05 低帧率抖动（~12fps）+ 0.8s 断流：无跨断流误报，断流前后两组爆发均检出', ok,
    JSON.stringify({ frames, early, late, inGap, rejected: det.rejectedSingleWeak }));
} catch (err) {
  check('ACC-05 低帧率抖动（~12fps）+ 0.8s 断流：无跨断流误报，断流前后两组爆发均检出', false, String(err.stack || err));
}

// 4) ACC-13：笑容参数压力矩阵（对称/轻微不对称/露齿笑 + 轻蔑/厌恶对照）
try {
  const topOf = (au, asym = {}) => {
    const d = decodeEmotions(au, asym);
    return d.neutral ? 'neutral' : d.top.key;
  };
  const failures = [];
  let total = 0;
  let symmetric = 0;
  let mildAsym = 0;
  let teeth = 0;
  for (const a6 of [0, 0.05, 0.15, 0.3, 0.5, 0.8]) {
    for (const a12 of [0.2, 0.35, 0.55, 0.8]) {
      for (const a14 of [0, 0.15, 0.35, 0.5]) {
        total += 1; symmetric += 1;
        const got = topOf({ AU6: a6, AU12: a12, AU14: a14 });
        if (got !== 'joy') failures.push(`sym a6=${a6} a12=${a12} a14=${a14} → ${got}`);
      }
    }
  }
  for (const a6 of [0, 0.15, 0.45]) {
    for (const a12 of [0.2, 0.4, 0.7]) {
      for (const frac of [0.1, 0.2, 0.3]) {
        total += 1; mildAsym += 1;
        const got = topOf({ AU6: a6, AU12: a12, AU14: 0.2 }, { AU12: a12 * frac, AU14: 0.2 * frac });
        if (got !== 'joy') failures.push(`mildAsym a6=${a6} a12=${a12} frac=${frac} → ${got}`);
      }
    }
  }
  for (const a6 of [0.05, 0.15, 0.3]) {
    for (const a9 of [0.1, 0.25, 0.4]) {
      for (const a10 of [0.2, 0.45, 0.65]) {
        for (const a17 of [0.1, 0.3, 0.45]) {
          total += 1; teeth += 1;
          const got = topOf({ AU6: a6, AU12: 0.5, AU14: 0.25, AU9: a9, AU10: a10, AU17: a17 });
          if (got !== 'joy') failures.push(`teeth a6=${a6} a9=${a9} a10=${a10} a17=${a17} → ${got}`);
        }
      }
    }
  }
  // 对称低 AU6 嘴角+酒窝/提唇不得被轻蔑抢答（第五十一批修复回归）
  const symLow = decodeEmotions({ AU6: 0, AU12: 0.35, AU14: 0.35, AU17: 0.22 });
  const symLowTop = symLow.neutral ? 'neutral' : symLow.top.key;
  const symContemptScore = symLow.rows.find((r) => r.key === 'contempt').score;
  const symJoyScore = symLow.rows.find((r) => r.key === 'joy').score;
  const controls = [
    ['不对称轻蔑', { AU12: 0.34, AU14: 0.5, AU17: 0.22 }, { AU12: 0.42, AU14: 0.3 }, 'contempt'],
    ['强不对称轻蔑', { AU12: 0.15, AU14: 0.65, AU17: 0.3 }, { AU12: 0.12, AU14: 0.5 }, 'contempt'],
    ['典型厌恶', { AU9: 0.6, AU10: 0.5, AU4: 0.3, AU17: 0.3 }, { AU9: 0.6, AU10: 0.5 }, 'disgust'],
    ['仅 AU10 不判厌恶', { AU10: 0.4 }, {}, 'neutral'],
  ];
  const controlBad = controls.filter(([, au, asym, want]) => topOf(au, asym) !== want)
    .map(([name, , , want]) => `${name}: want ${want} got ${topOf(controls.find((c) => c[0] === name)[1], controls.find((c) => c[0] === name)[2])}`);
  const ok = failures.length === 0 && symLowTop === 'joy' && symJoyScore > symContemptScore && controlBad.length === 0;
  check('ACC-13 笑容压力矩阵：对称/轻微不对称/露齿笑 200+ 组合均判愉悦，对称低 AU6 不判轻蔑，轻蔑/厌恶对照成立', ok,
    JSON.stringify({ total, symmetric, mildAsym, teeth, failures: failures.slice(0, 8), symLow: { top: symLowTop, joy: symJoyScore, contempt: symContemptScore }, controlBad }));
} catch (err) {
  check('ACC-13 笑容压力矩阵：对称/轻微不对称/露齿笑 200+ 组合均判愉悦，对称低 AU6 不判轻蔑，轻蔑/厌恶对照成立', false, String(err.stack || err));
}

// 5) ACC-14：21s 长会话精修压力（弱证据/眨眼/低画质/no-face/实时对照）
try {
  const bursts = [
    { at: 2.0, sigma: 0.075, specs: [['AU4', 0.5], ['AU7', 0.36]] },
    { at: 5.0, sigma: 0.08, specs: [['AU12', 0.5], ['AU6', 0.38]] },
    { at: 8.0, sigma: 0.07, specs: [['AU9', 0.55], ['AU10', 0.45]] },
    { at: 11.0, sigma: 0.09, specs: [['AU12', 0.5], ['AU6', 0.3], ['AU14', 0.3]] },
    { at: 14.0, sigma: 0.13, specs: [['AU4', 0.20]], weak: true },
    { at: 16.5, sigma: 0.07, specs: [['AU6', 0.6], ['AU12', 0.5]], blinkSpec: true },
    { at: 18.0, sigma: 0.07, specs: [['AU4', 0.5], ['AU7', 0.35]], lowQ: true },
  ];
  const frames = [];
  for (let i = 0; i < 21 * 30; i++) {
    const t = i / 30;
    const au = {};
    const jitter = 0.012 * Math.sin(i * 1.3) + 0.008 * Math.sin(i * 0.41);
    au.AU4 = Math.max(0, 0.02 + jitter * 0.5);
    let blink = 0, quality = 0.92, stability = 0.95;
    for (const b of bursts) {
      const g = Math.exp(-((t - b.at) ** 2) / (2 * b.sigma * b.sigma));
      if (g > 0.004) for (const [k, v] of b.specs) au[k] = Math.max(au[k] || 0, v * g);
      if (b.blinkSpec && Math.abs(t - b.at) < 0.12) blink = 0.9;
      if (b.lowQ && Math.abs(t - b.at) < 0.3) quality = 0.15;
    }
    frames.push({ t, valid: 'face', au, quality, stability, blink });
  }
  frames.push({ t: 21.0, valid: 'no-face', au: {}, quality: 0, stability: 0, blink: 0 });
  const ref = refineSession(frames, { sensitivity: 1 });
  const live = [];
  const liveDet = new MicroDetector({ sensitivity: 1 });
  for (const f of frames) {
    if (f.valid !== 'face') continue;
    for (const ev of liveDet.push({ t: f.t, au: f.au, eyesClosed: f.blink, stability: f.stability, quality: f.quality }).events) {
      if (ev.type !== 'macro' && !ev.artifact) live.push({ ...ev, provisional: true });
    }
  }
  const cmp = compareRefinement(live, ref.events);
  const expected = [
    ['AU4', 2.0], ['AU7', 2.0], ['AU12', 5.0], ['AU6', 5.0], ['AU9', 8.0], ['AU10', 8.0],
    ['AU12', 11.0], ['AU6', 11.0], ['AU14', 11.0],
  ];
  const missingExpected = expected.filter(([au, at]) => !ref.events.some((e) => e.au === au && Math.abs(e.tStart - at) < 0.4));
  const nearWeak = ref.events.filter((e) => Math.abs(e.tStart - 14.0) < 0.6);
  const nearBlink = ref.events.filter((e) => Math.abs(e.tStart - 16.5) < 0.6);
  const nearLowQ = ref.events.filter((e) => Math.abs(e.tStart - 18.0) < 0.6);
  const ok = ref.stats.faceFrames === 630 && ref.stats.candidates === 14
    && ref.stats.rejectedSingleWeak === 1 && ref.stats.artifacts === 4
    && ref.events.length === 9 && missingExpected.length === 0
    && ref.events.every((e) => e.refined === true && e.provisional === false && e.jointCount >= 2 && e.matchScore >= 0 && e.matchScore <= 1)
    && nearWeak.length === 0 && nearBlink.length === 0 && nearLowQ.length === 0
    && live.length === 9 && cmp.liveCount === 9 && cmp.refinedCount === 9 && cmp.matched === 9
    && cmp.onlyLive === 0 && cmp.onlyRefined === 0
    && cmp.meanAbsStartShiftMs > 0 && Number.isFinite(cmp.p95AbsStartShiftMs) && cmp.meanAbsStartShiftMs < 80;
  check('ACC-14 长会话精修压力：保留 4 组真实爆发 9 条事件、剔除单 AU 弱证据 1 与眨眼/低画质伪迹 4、实时/精修 9/9 匹配', ok,
    JSON.stringify({ stats: ref.stats, events: ref.events.length, missingExpected, nearWeak, nearBlink, nearLowQ, live: live.length, cmp }));
} catch (err) {
  check('ACC-14 长会话精修压力：保留 4 组真实爆发 9 条事件、剔除单 AU 弱证据 1 与眨眼/低画质伪迹 4、实时/精修 9/9 匹配', false, String(err.stack || err));
}

console.log('\n===== 合成压力回归（ACC-04 / ACC-05 / ACC-13 / ACC-14） =====');
let pass = 0;
for (const c of checks) {
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : '  → ' + c.detail}`);
  if (c.ok) pass += 1;
}
console.log(`\n结果：${pass}/${checks.length} ${pass === checks.length ? 'ALL PASS' : 'FAILED'}`);
process.exit(pass === checks.length ? 0 : 1);
