/**
 * tests/fuzz_core.mjs — 确定性模糊与不变量回归（批次 79 / 零静默错误契约）
 *
 * 纯 Node、固定种子、可复现；合成信号不代表真实准确率。
 * 覆盖：
 *  1) 随机对抗流（2 seeds × 2500 帧，时间戳/稳定性/画质/AU/左右通道/眨眼随机注入 NaN/Infinity/越界/字符串/跳变）：
 *     applyPreGate → MicroDetector → decodeEmotions/currentLeak 全程不抛错、无 NaN、不变量成立；同种子两次运行逐字节一致；
 *  2) 干净随机多脉冲流（30 个多 AU 高斯脉冲 + 噪声）：检出比例、事件字段有限、ID 唯一、两次运行一致、refineSession 确定且有限；
 *  3) 随机几何关键点云（含 NaN/Infinity）→ computeGeometryFeatures/geometryToAU/fuseGeometryAU 全有限或 null；
 *  4) TemporalHMM 随机对抗特征；
 *  5) RawFrameStore 随机对抗写入/抽稀不变量。
 */
import * as core from '../assets/js/index.js';

const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail });

function makeRng(seed) {
  let s = seed >>> 0 || 1;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}
function nonFinitePaths(v, path = '', out = [], depth = 0) {
  if (out.length > 30 || depth > 12) return out;
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) out.push(`${path}=${v}`);
  } else if (Array.isArray(v)) {
    for (let i = 0; i < v.length; i++) nonFinitePaths(v[i], `${path}[${i}]`, out, depth + 1);
  } else if (v && typeof v === 'object') {
    for (const k of Object.keys(v)) nonFinitePaths(v[k], `${path}.${k}`, out, depth + 1);
  }
  return out;
}
const allFinite = (v) => nonFinitePaths(v).length === 0;

const TRIGGERS = core.TRIGGER_AUS;

/** 生成确定性随机对抗流并运行主链路；返回可比较摘要 */
function runAdversarialStream(seed, nFrames = 2500) {
  const rng = makeRng(seed);
  const pick = (arr) => arr[Math.floor(rng() * arr.length)];
  const det = new core.MicroDetector({ sensitivity: 0.7 + rng() * 1.3 });
  const gateState = core.createGateState();
  const events = [];
  const leaks = [];
  let liveCount = 0;
  let t = 0;
  let lastFiniteT = 0;
  const pulses = [];
  for (let at = 3 + rng() * 2; at < nFrames / 30; at += 1.5 + rng() * 2.2) {
    const k = 1 + Math.floor(rng() * 3);
    const aus = [...new Set(Array.from({ length: k }, () => pick(TRIGGERS)))];
    pulses.push({ at, aus, amp: 0.45 + rng() * 0.5, sigma: 0.055 + rng() * 0.05 });
  }
  for (let i = 0; i < nFrames; i++) {
    let dt = 1 / 60 + rng() * 0.07;
    const timeRoll = rng();
    if (timeRoll < 0.012) dt = 0;
    else if (timeRoll < 0.022) dt = -0.05 - rng() * 0.2;
    else if (timeRoll < 0.028) dt = 1.2 + rng() * 3;
    t += dt;
    let tf = t;
    const tRoll = rng();
    if (tRoll < 0.006) tf = NaN;
    else if (tRoll < 0.012) tf = Infinity;
    else if (tRoll < 0.016) tf = -Infinity;
    else if (tRoll < 0.026) tf = lastFiniteT;
    const rawAU = {};
    for (const k of core.AU_KEYS) rawAU[k] = Math.max(0, 0.015 + (rng() - 0.5) * 0.03);
    for (const p of pulses) {
      const d = t - p.at;
      if (Math.abs(d) > 0.45) continue;
      const g = Math.exp(-(d * d) / (2 * p.sigma * p.sigma));
      for (const au of p.aus) rawAU[au] = Math.min(1, Math.max(rawAU[au] || 0, p.amp * g + 0.015));
    }
    const au = { ...rawAU };
    if (rng() < 0.09) {
      const key = pick(TRIGGERS);
      au[key] = pick([NaN, Infinity, -Infinity, 99, -5, 1e9, 'x', null, undefined]);
    }
    if (rng() < 0.01) au.AU25 = pick([NaN, Infinity, 1e9]);
    const frame = { au };
    let stability = 0.65 + rng() * 0.35;
    let quality = 0.6 + rng() * 0.4;
    if (rng() < 0.05) stability = pick([NaN, Infinity, -1, 5]);
    if (rng() < 0.05) quality = pick([NaN, Infinity, -1, 5]);
    let eyesClosed = rng() < 0.07 ? 0.7 + rng() * 0.3 : 0;
    if (rng() < 0.02) eyesClosed = pick([NaN, Infinity, -3, 9]);
    const closeToPulse = pulses.some((p) => Math.abs(t - p.at) < 0.4);
    if (!closeToPulse && rng() < 0.02) { stability = NaN; quality = NaN; }
    frame.eyesClosed = eyesClosed;
    let sides;
    if (rng() < 0.45) {
      sides = {};
      for (const k of ['AU4', 'AU12', 'AU6', 'AU7']) {
        const base = Number.isFinite(Number(rawAU[k])) ? Number(rawAU[k]) : 0;
        sides[k] = { left: Math.max(0, base * (0.7 + rng() * 0.6)), right: Math.max(0, base * (0.7 + rng() * 0.6)) };
      }
      if (rng() < 0.08) sides.AU12 = { left: pick([NaN, Infinity, -Infinity]), right: pick([NaN, -2, 8]) };
      frame.sides = sides;
    }
    const gated = core.applyPreGate(frame, gateState, {
      dt: rng() < 0.03 ? pick([NaN, 0, -1, 1e9]) : Math.min(0.2, Math.max(0.001, dt)),
      stability, quality,
    });
    const res = det.push({
      t: tf, au: gated.au, sides: frame.sides, eyesClosed, stability, quality, gate: gated.gate,
      context: rng() < 0.2 ? { metrics: { stress: rng() * 100, arousal: rng() * 100, load: rng() * 100 }, asym: { AU12: rng() - 0.5 } } : undefined,
    });
    for (const ev of res.events) events.push(ev);
    for (const lv of res.live) { liveCount += 1; if (!Number.isFinite(lv.activation)) throw new Error('non-finite live activation'); }
    if (liveCount > 0 && rng() < 0.25) {
      const d = core.decodeEmotions(gated.au, rng() < 0.2 ? { AU12: pick([NaN, Infinity, -3, 5]), AU14: rng() - 0.5 } : { AU12: rng() - 0.5, AU14: rng() - 0.5 });
      if (nonFinitePaths(d.rows).length) throw new Error(`decode non-finite: ${nonFinitePaths(d.rows)[0]}`);
      if (!d.rows.every((r) => r.score >= 0 && r.score <= 1)) throw new Error('decode score out of range');
    }
    if (i % 5 === 0) {
      const nowT = Number.isFinite(tf) ? tf : lastFiniteT;
      const leak = det.currentLeak(nowT);
      if (!Number.isFinite(leak) || leak < 0 || leak > 100) throw new Error(`leak invalid: ${leak}`);
      leaks.push(Number(leak.toFixed(4)));
    }
    if (Number.isFinite(tf)) { lastFiniteT = tf; t = tf; }
  }
  const leakNow = det.currentLeak(lastFiniteT);
  return {
    events, leaks, liveCount,
    eventJson: JSON.stringify(events),
    leakJson: JSON.stringify(leaks),
    eventCount: events.length,
    rejected: det.rejectedSingleWeak || 0,
    blinkRate: det.blinkRate(),
    tailLeak: leakNow,
  };
}

try {
  // 1) 随机对抗流
  try {
    const summaries = [];
    for (const seed of [20261224, 79]) {
      const a = runAdversarialStream(seed, 2500);
      const b = runAdversarialStream(seed, 2500);
      if (a.eventJson !== b.eventJson || a.leakJson !== b.leakJson || a.liveCount !== b.liveCount) throw new Error(`同种子不确定 seed=${seed}`);
      if (!allFinite(a.events) || !a.events.every((e) => e.activation >= 0 && e.activation <= 1 && e.value >= 0 && e.value <= 1
        && e.quality >= 0 && e.quality <= 1 && e.riseRate >= 0 && e.matchScore >= 0 && e.matchScore <= 1
        && e.interval.every((x) => x >= 0 && x <= 1) && Number.isFinite(e.tStart) && Number.isFinite(e.tEnd) && Number.isFinite(e.peakT))) {
        throw new Error(`事件不变量失败 seed=${seed}: ${nonFinitePaths(a.events).slice(0, 3).join('; ')}`);
      }
      const ids = a.events.map((e) => e.id);
      if (new Set(ids).size !== ids.length) throw new Error(`事件 ID 重复 seed=${seed}`);
      if (!a.leaks.every((v) => Number.isFinite(v) && v >= 0 && v <= 100) || !Number.isFinite(a.blinkRate) || !Number.isFinite(a.tailLeak)) throw new Error(`leak/blink 非法 seed=${seed}`);
      if (a.eventCount < 1) throw new Error(`对抗流中真实脉冲全部未检出 seed=${seed}`);
      summaries.push({ seed, events: a.eventCount, rejected: a.rejected, live: a.liveCount });
    }
    const distinct = JSON.stringify(runAdversarialStream(20261224, 600).eventJson) !== JSON.stringify(runAdversarialStream(79, 600).eventJson);
    if (!distinct) throw new Error('不同种子产生完全相同输出（可疑）');
    check('随机对抗流（2 种子×2500 帧）：门控→检测→情绪解码→泄漏链路全程不抛错；事件/leak/blink 全有限且在范围、事件 ID 唯一、真实脉冲仍检出；同种子两次运行逐字节一致、不同种子输出不同', true);
  } catch (err) {
    check('随机对抗流（2 种子×2500 帧）：门控→检测→情绪解码→泄漏链路全程不抛错；事件/leak/blink 全有限且在范围、事件 ID 唯一、真实脉冲仍检出；同种子两次运行逐字节一致、不同种子输出不同', false, String(err.message || err));
  }

  // 2) 干净随机多脉冲流：检出、确定性、精修与对照有限
  try {
    const rng = makeRng(424242);
    const frames = [];
    const pulses = [];
    const pairs = [['AU4', 'AU7', 'AU23'], ['AU12', 'AU14', 'AU6'], ['AU9', 'AU10'], ['AU1', 'AU4'], ['AU5', 'AU7'], ['AU12', 'AU6'], ['AU15', 'AU17'], ['AU20', 'AU23']];
    const totalSec = 30;
    let at = 1.6;
    while (at < totalSec - 1.2) {
      pulses.push({ at, specs: pairs[pulses.length % pairs.length], amp: 0.55 + rng() * 0.35, sigma: 0.055 + rng() * 0.035 });
      at += 0.85 + rng() * 0.45;
    }
    for (let i = 0; i < totalSec * 30; i++) {
      const t = i / 30;
      const au = {};
      for (const k of core.AU_KEYS) au[k] = Math.max(0, 0.015 + (rng() - 0.5) * 0.02);
      for (const p of pulses) {
        const g = Math.exp(-((t - p.at) ** 2) / (2 * p.sigma * p.sigma));
        if (g < 0.003) continue;
        p.specs.forEach((k, idx) => { au[k] = Math.max(au[k] || 0, p.amp * (idx === 0 ? 1 : 0.55 + rng() * 0.25) * g); });
      }
      frames.push({ t, au, eyesClosed: 0, stability: 0.95, quality: 0.9 });
    }
    const eventsA = [];
    const eventsB = [];
    const leaksA = [];
    const leaksB = [];
    for (const [det, events, leaks] of [[new core.MicroDetector({ sensitivity: 1 }), eventsA, leaksA], [new core.MicroDetector({ sensitivity: 1 }), eventsB, leaksB]]) {
      for (const f of frames) {
        for (const ev of det.push(f).events) events.push(ev);
        if (frames.indexOf(f) % 10 === 0) leaks.push(Number(det.currentLeak(f.t).toFixed(4)));
      }
    }
    const refineA = core.refineSession(frames, { sensitivity: 1 });
    const refineB = core.refineSession(frames, { sensitivity: 1 });
    const cmp = core.compareRefinement(eventsA, refineA.events, 0.35);
    const ok = pulses.length >= 20 && eventsA.length >= Math.ceil(pulses.length * 0.6)
      && JSON.stringify(eventsA) === JSON.stringify(eventsB) && JSON.stringify(leaksA) === JSON.stringify(leaksB)
      && JSON.stringify(refineA.events) === JSON.stringify(refineB.events) && JSON.stringify(refineA.stats) === JSON.stringify(refineB.stats)
      && allFinite(eventsA) && allFinite(refineA) && allFinite(cmp) && refineA.events.length >= pulses.length * 0.6
      && cmp.matched + cmp.onlyLive === cmp.liveCount && cmp.matched + cmp.onlyRefined === cmp.refinedCount
      && cmp.toleranceSec === 0.35 && cmp.liveCount === eventsA.length;
    if (!ok) throw new Error(JSON.stringify({ pulses: pulses.length, events: eventsA.length, refine: refineA.events.length, matched: cmp.matched, onlyLive: cmp.onlyLive, onlyRefined: cmp.onlyRefined, cmp: { live: cmp.liveCount, ref: cmp.refinedCount } }));
    check('干净随机多脉冲流（≥20 个多 AU 高斯脉冲+噪声，30s@30fps）：检测事件≥60% 脉冲数且字段有限/两次运行逐字节一致；refineSession 事件与 stats 确定且≥60% 脉冲数；compareRefinement 匹配计数守恒且无 NaN', true);
  } catch (err) {
    check('干净随机多脉冲流（≥20 个多 AU 高斯脉冲+噪声，30s@30fps）：检测事件≥60% 脉冲数且字段有限/两次运行逐字节一致；refineSession 事件与 stats 确定且≥60% 脉冲数；compareRefinement 匹配计数守恒且无 NaN', false, String(err.message || err));
  }

  // 3) 随机几何关键点云 + 融合
  try {
    const rng = makeRng(778899);
    const pick = (arr) => arr[Math.floor(rng() * arr.length)];
    let validGeom = 0; let nullGeom = 0; let baseline = null; const samples = [];
    for (let it = 0; it < 200; it++) {
      const lm = Array.from({ length: 478 }, () => ({
        x: (rng() < 0.03 ? pick([NaN, Infinity, -Infinity]) : rng()),
        y: rng(), z: rng() * 0.05,
      }));
      const head = rng() < 0.15 ? null : { yaw: rng() < 0.1 ? NaN : rng() * 80 - 40, pitch: rng() < 0.1 ? Infinity : rng() * 50 - 25, roll: rng() * 40 - 20 };
      const gf = core.computeGeometryFeatures(lm, head, rng() < 0.2 ? { width: 0, height: 0 } : { width: 640, height: 360 });
      if (gf === null) { nullGeom += 1; continue; }
      if (!allFinite(gf)) throw new Error(`几何特征非有限 it=${it}: ${nonFinitePaths(gf).slice(0, 3)}`);
      validGeom += 1;
      samples.push({ geometry: gf });
      if (samples.length === 30) baseline = core.fitGeometryBaseline(samples);
    }
    if (!baseline || !allFinite(baseline) || validGeom === 0) throw new Error(JSON.stringify({ validGeom, nullGeom, baseline: !!baseline }));
    for (let it = 0; it < 150; it++) {
      const feats = Object.fromEntries(core.GEOMETRY_KEYS.map((k) => [k, rng() < 0.12 ? pick([NaN, Infinity, -Infinity, 1e9]) : rng() * 2 - 0.5]));
      const gau = core.geometryToAU(feats, baseline);
      if (!gau || !allFinite(gau) || !Object.values(gau).every((x) => x >= 0 && x <= 1)) throw new Error(`geometryToAU 非有限/越界 it=${it}`);
      const au = Object.fromEntries(core.AU_KEYS.map((k) => [k, rng() < 0.1 ? pick([NaN, Infinity, -2, 5]) : rng()]));
      const fused = core.fuseGeometryAU(au, feats, { geometry: baseline }, rng() < 0.15 ? { AU4: NaN, AU12: Infinity, AU6: 0.2 } : core.GEOMETRY_FUSION_WEIGHTS);
      if (!allFinite(fused) || !Object.values(fused).every((x) => x >= 0 && x <= 1)) throw new Error(`fuseGeometryAU 非有限/越界 it=${it}`);
    }
    check('随机几何云（200 组 478 点，3% 非有限坐标 + 非有限头姿/零尺寸帧）：computeGeometryFeatures 仅返回 null 或全有限特征（记录 null/有效计数）；fitGeometryBaseline 基线有限；150 组非有限特征/AU/非法权重经 geometryToAU/fuseGeometryAU 输出有限且∈[0,1]', true);
  } catch (err) {
    check('随机几何云（200 组 478 点，3% 非有限坐标 + 非有限头姿/零尺寸帧）：computeGeometryFeatures 仅返回 null 或全有限特征（记录 null/有效计数）；fitGeometryBaseline 基线有限；150 组非有限特征/AU/非法权重经 geometryToAU/fuseGeometryAU 输出有限且∈[0,1]', false, String(err.message || err));
  }

  // 4) TemporalHMM 随机对抗特征
  try {
    const rng = makeRng(31415);
    const hmm = new core.TemporalHMM();
    const pick = (arr) => arr[Math.floor(rng() * arr.length)];
    let micro = 0; let subtle = 0;
    for (let i = 0; i < 600; i++) {
      const ev = rng() < 0.08 ? pick([null, undefined, 'x', 5, []]) : {
        onset: rng() < 0.08 ? pick([NaN, Infinity, -Infinity, -1, 'x']) : rng() * 0.4,
        offset: rng() < 0.08 ? pick([NaN, Infinity, -1]) : rng() * 0.4,
        dur: rng() < 0.08 ? pick([NaN, Infinity, -5, 1e9]) : rng() * 1.5,
        riseRate: rng() < 0.08 ? pick([NaN, Infinity, -Infinity]) : rng() * 12,
        peak: rng() < 0.08 ? pick([NaN, Infinity, 1e9, -1]) : rng(),
        type: pick(['micro', 'subtle', 'macro']),
      };
      const sc = hmm.score(ev);
      const cls = hmm.classify(ev);
      if (!Number.isFinite(sc) || sc < 0 || sc > 1) throw new Error(`HMM score 非法 i=${i}: ${sc}`);
      if (!cls || !['micro', 'subtle', 'macro'].includes(cls.type) || !Number.isFinite(cls.score) || cls.score < 0 || cls.score > 1) throw new Error(`HMM classify 非法 i=${i}`);
      if (cls.type === 'micro') micro += 1; if (cls.type === 'subtle') subtle += 1;
    }
    const fast = hmm.classify({ onset: 0.06, offset: 0.07, dur: 0.13, riseRate: 8, peak: 0.7, type: 'micro' });
    const slow = hmm.classify({ onset: 0.4, offset: 0.4, dur: 0.8, riseRate: 0.9, peak: 0.3, type: 'subtle' });
    if (fast.type !== 'micro' || fast.score < 0.55 || slow.type === 'micro') throw new Error(JSON.stringify({ fast, slow }));
    check(`TemporalHMM 随机对抗特征（600 组含 null/NaN/±Infinity/负数/字符串/1e9）：score 与 classify 不抛错、分数∈[0,1]、类型合法（示例分布 micro=${micro} subtle=${subtle}）；快速小事件仍判 micro 且分≥0.55、慢事件不判 micro`, true);
  } catch (err) {
    check('TemporalHMM 随机对抗特征（600 组含 null/NaN/±Infinity/负数/字符串/1e9）：score 与 classify 不抛错、分数∈[0,1]、类型合法（示例分布 micro=' + '…）；快速小事件仍判 micro 且分≥0.55、慢事件不判 micro', false, String(err.message || err));
  }

  // 5) RawFrameStore 随机对抗 + 抽稀
  try {
    const rng = makeRng(271828);
    const pick = (arr) => arr[Math.floor(rng() * arr.length)];
    const store = new core.RawFrameStore(40);
    let pushed = 0; let rejectedFull = 0;
    for (let i = 0; i < 140; i++) {
      if (i === 40 || i === 80) {
        const n = store.decimate(2);
        if (n !== store.length || n < 3) throw new Error(`decimate 结果异常 i=${i} n=${n} len=${store.length}`);
      }
      const frame = {
        t: rng() < 0.05 ? pick([NaN, Infinity, -Infinity]) : i * 0.02 + rng() * 0.01,
        valid: pick(['face', 'face', 'face', 'no-face', 'calibration', 'weird']),
        au: Object.fromEntries(core.AU_KEYS.map((k) => [k, rng() < 0.06 ? pick([NaN, Infinity, -Infinity, 1e40, -1e39, 'x']) : rng()])),
        quality: rng() < 0.08 ? pick([NaN, Infinity, 1e40, -5]) : rng(),
        stability: rng() < 0.08 ? Infinity : rng(),
        blink: rng() < 0.08 ? NaN : rng(),
      };
      const okPush = store.push(frame);
      if (okPush) pushed += 1; else rejectedFull += 1;
    }
    const rows = [...store];
    const nf = nonFinitePaths(rows);
    const counts = store.countByValid();
    const ok = nf.length === 0 && rows.length === store.length && counts.total === store.length
      && counts.face + counts.noFace + counts.calibration === counts.total && store.decimations >= 2 && rejectedFull >= 50
      && pushed >= 70 && rows.every((r) => allFinite(r) && r.t >= 0) // 非有限被置 0；有限合法/越界值按原样保存（原始数据存储职责）
      && Object.values(counts).every((v) => Number.isFinite(v));
    if (!ok) throw new Error(JSON.stringify({ nf: nf.slice(0, 4), len: rows.length, counts, decim: store.decimations, pushed, rejectedFull }));
    check('RawFrameStore 随机对抗写入（140 帧含 NaN/±Infinity/1e40/负值/字符串/异常 valid，容量 40 并两次 decimate）：全量行无非有限值、valid 计数守恒、抽稀次数≥2、超容量 push 返回 false 并计数', true);
  } catch (err) {
    check('RawFrameStore 随机对抗写入（140 帧含 NaN/±Infinity/1e40/负值/字符串/异常 valid，容量 40 并两次 decimate）：全量行无非有限值、valid 计数守恒、抽稀次数≥2、超容量 push 返回 false 并计数', false, String(err.message || err));
  }
} finally {
  // 无副作用
}

console.log('\n===== 确定性模糊与不变量回归（批次 79 / 零静默错误契约） =====');
let pass = 0;
for (const c of checks) {
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : '  → ' + c.detail}`);
  if (c.ok) pass += 1;
}
console.log(`\n结果：${pass}/${checks.length} ${pass === checks.length ? 'ALL PASS' : 'FAILED'}`);
process.exit(pass === checks.length ? 0 : 1);
