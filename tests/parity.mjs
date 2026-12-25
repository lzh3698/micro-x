/**
 * tests/parity.mjs — 主线程 / Worker 后处理路径一致性与检测器确定性回归（批次 79）
 *
 * 纯 Node（用 mock self 加载 core-worker.js，不启动浏览器）；合成信号仅验证路径一致与确定性，不代表真实准确率。
 * 覆盖：
 *  1) Worker 等价路径（core-worker.js）与主线程 MicroDetector 等价序列在 init/config/calibration/reset/未知消息后
 *     逐帧对比 events/live/maxActivation/liveDecode/currentLeak/blinkRate/driftRatio 完全一致（含 2 组校准、rule/model 时序模式切换）；
 *  2) 未知消息返回 ok:false 且不破坏后续帧一致性；旧版 `frame`（landmarks+blendshapes）路径仍可用且输出全有限；
 *  3) 默认 features 与显式全开 features 输出逐字节一致；关闭任一特征开关至少有一种在合成流上改变输出（开关确实生效）；
 *  4) 检测器确定性：两个同配置实例逐字节一致；reset 后重放（含/不含校准）逐字节一致。
 */
import * as core from '../assets/js/index.js';

const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail });
function nonFinitePaths(v, path = '', out = [], depth = 0) {
  if (out.length > 30 || depth > 12) return out;
  if (typeof v === 'number') { if (!Number.isFinite(v)) out.push(`${path}=${v}`); }
  else if (Array.isArray(v)) { for (let i = 0; i < v.length; i++) nonFinitePaths(v[i], `${path}[${i}]`, out, depth + 1); }
  else if (v && typeof v === 'object') { for (const k of Object.keys(v)) nonFinitePaths(v[k], `${path}.${k}`, out, depth + 1); }
  return out;
}
const allFinite = (v) => nonFinitePaths(v).length === 0;
const J = (v) => JSON.stringify(v);

function makeRng(seed) {
  let s = seed >>> 0 || 1;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const PULSE_SETS = [
  [['AU4', 0.62], ['AU7', 0.5], ['AU23', 0.42]],
  [['AU12', 0.55], ['AU14', 0.6], ['AU6', 0.5]],
  [['AU9', 0.66], ['AU10', 0.55]],
  [['AU1', 0.5], ['AU4', 0.45]],
  [['AU5', 0.55], ['AU7', 0.4]],
  [['AU12', 0.58], ['AU6', 0.46], ['AU17', 0.3]],
];

function makeRawStream(seed, seconds, startAt = 1.4) {
  const rng = makeRng(seed);
  const frames = [];
  const pulses = [];
  let at = startAt;
  let pi = 0;
  while (at < seconds - 1.2) {
    pulses.push({ at, specs: PULSE_SETS[pi % PULSE_SETS.length], sigma: 0.06 + rng() * 0.03 });
    pi += 1;
    at += 0.95 + rng() * 0.45;
  }
  for (let i = 0; i < Math.round(seconds * 30); i++) {
    const t = i / 30;
    const au = {};
    for (const k of core.AU_KEYS) au[k] = Math.max(0, 0.014 + (rng() - 0.5) * 0.02);
    for (const p of pulses) {
      const g = Math.exp(-((t - p.at) ** 2) / (2 * p.sigma * p.sigma));
      if (g < 0.003) continue;
      for (const [k, v] of p.specs) au[k] = Math.max(au[k] || 0, v * g);
    }
    const asym = { AU12: (rng() - 0.5) * 0.5, AU14: (rng() - 0.5) * 0.3, AU4: (rng() - 0.5) * 0.3 };
    const eyesClosed = (i % 97 >= 94) ? 0.8 : 0;
    const sides = {};
    for (const k of ['AU4', 'AU12', 'AU6', 'AU7']) {
      const base = au[k] || 0;
      sides[k] = { left: Math.max(0, base * (0.72 + rng() * 0.5)), right: Math.max(0, base * (0.72 + rng() * 0.5)) };
    }
    frames.push({ t, au, asym, sides, eyesClosed, stability: 0.92 + rng() * 0.08, quality: 0.85 + rng() * 0.15 });
  }
  return frames;
}

/** 用 applyPreGate 生成 prepared 载荷（与主线程 ingest 的 prepared 字段结构一致） */
function toPreparedPayloads(rawFrames) {
  const gateState = core.createGateState();
  const out = [];
  for (const f of rawFrames) {
    const gated = core.applyPreGate({ au: f.au, eyesClosed: f.eyesClosed }, gateState, { dt: 1 / 30, stability: f.stability, quality: f.quality });
    out.push({
      prepared: true,
      t: f.t,
      au: gated.au,
      auEff: gated.au,
      sides: f.sides,
      eyesClosed: f.eyesClosed,
      stability: f.stability,
      quality: f.quality,
      gate: gated.gate,
      asym: f.asym,
      context: { metrics: { stress: 12, arousal: 20, load: 8, leak: 0 }, asym: f.asym },
    });
  }
  return out;
}

// ---- mock self + 加载 core-worker.js（与浏览器 Worker 相同源码）----
const prevSelf = globalThis.self;
const posted = [];
const mockSelf = {
  onmessage: null,
  postMessage(msg) { posted.push(msg); },
};
globalThis.self = mockSelf;

try {
  await import('../assets/js/core-worker.js');
  const workerOnMessage = mockSelf.onmessage;
  if (typeof workerOnMessage !== 'function') throw new Error('core-worker.js 未注册 onmessage');
  const sendWorker = (msg) => {
    posted.length = 0;
    workerOnMessage({ data: msg });
    if (posted.length !== 1) throw new Error(`Worker 应答数异常：${posted.length}（type=${msg.type}）`);
    return posted[0];
  };

  // ---- 主线程等价镜像（严格按 core-worker.js 的 applyConfig/resetDetector/帧处理语义）----
  const mirror = {
    det: new core.MicroDetector({ sensitivity: 1 }),
    calibration: null,
    temporalMode: 'rule',
    sensitivity: 1,
    applyConfig(msg = {}) {
      if (typeof msg.sensitivity === 'number' && Number.isFinite(msg.sensitivity)) {
        this.sensitivity = msg.sensitivity;
        this.det.setSensitivity(this.sensitivity);
      }
      if (msg.temporalMode) {
        this.temporalMode = msg.temporalMode === 'model' ? 'model' : 'rule';
        this.det.setTemporalMode(this.temporalMode);
      }
      if (msg.calibration !== undefined) this.calibration = msg.calibration || null;
    },
    resetDetector() {
      this.det = new core.MicroDetector({ sensitivity: this.sensitivity, temporalMode: this.temporalMode });
      if (this.calibration) this.det.applyCalibration(this.calibration);
    },
    driftRatio() {
      if (!this.calibration?.au) return null;
      let sum = 0, n = 0;
      for (const key of core.TRIGGER_AUS) {
        const mad = this.calibration.au[key]?.mad || 0;
        const s = this.det.state?.[key];
        if (mad > 0.004 && s && Number.isFinite(s.noiseEma)) {
          const est = Math.max(s.rollMad || 0, s.noiseEma || 0);
          sum += est / mad;
          n += 1;
        }
      }
      return n ? sum / n : null;
    },
    frame(f) {
      const res = this.det.push({
        t: f.t, au: f.au || {}, sides: f.sides || undefined, eyesClosed: f.eyesClosed || 0,
        stability: f.stability ?? 1, quality: f.quality ?? 1, gate: f.gate || undefined, context: f.context || undefined,
      });
      const liveDecode = core.decodeEmotions(f.auEff || f.au || {}, f.asym || {});
      return {
        events: res.events, live: res.live, maxActivation: res.maxActivation, liveDecode,
        currentLeak: this.det.currentLeak(f.t), blinkRate: this.det.blinkRate(), driftRatio: this.driftRatio(),
      };
    },
  };
  const sameReply = (w, m) => w && w.ok === true && J(w.events) === J(m.events) && J(w.live) === J(m.live)
    && J(w.maxActivation) === J(m.maxActivation) && J(w.liveDecode) === J(m.liveDecode)
    && J(w.currentLeak) === J(m.currentLeak) && J(w.blinkRate) === J(m.blinkRate) && J(w.driftRatio) === J(m.driftRatio);

  // 1) prepared 帧路径全流程一致性
  try {
    const streams = {
      A: toPreparedPayloads(makeRawStream(101, 8)),
      B: toPreparedPayloads(makeRawStream(202, 6)),
      C: toPreparedPayloads(makeRawStream(303, 4)),
      D: toPreparedPayloads(makeRawStream(404, 6)),
      E: toPreparedPayloads(makeRawStream(505, 2.5)),
    };
    const cal1 = { capturedAt: 'cal-1', samples: 90, au: { AU4: { median: 0.03, mad: 0.02 }, AU12: { median: 0.04, mad: 0.03 }, AU6: { median: 0.03, mad: 0.02 }, AU7: { median: 0.03, mad: 0.02 }, AU23: { median: 0.03, mad: 0.02 }, AU1: { median: 0.02, mad: 0.015 } } };
    const cal2 = { capturedAt: 'cal-2', samples: 120, au: { AU4: { median: 0.06, mad: 0.015 }, AU12: { median: 0.02, mad: 0.01 }, AU6: { median: 0.02, mad: 0.01 }, AU7: { median: 0.04, mad: 0.025 } } };
    const mismatches = [];
    let id = 1;
    let framesCompared = 0;
    let eventsCompared = 0;
    let modelEvents = 0;
    let driftSeen = 0;
    const runFrames = (payloads, label) => {
      for (const p of payloads) {
        const w = sendWorker({ id: id++, type: 'frame', frame: p });
        const m = mirror.frame(p);
        if (!sameReply(w, m)) {
          mismatches.push({ label, t: p.t, wOk: w.ok, err: w.error, evLen: [w.events?.length, m.events?.length], leak: [w.currentLeak, m.currentLeak], blink: [w.blinkRate, m.blinkRate], drift: [w.driftRatio, m.driftRatio], live: [w.live?.length, m.live?.length] });
          if (mismatches.length >= 3) break;
        }
        framesCompared += 1;
        eventsCompared += (w.events || []).length;
        if (label === 'B-model') {
          driftSeen += (w.driftRatio != null ? 1 : 0);
          modelEvents += (w.events || []).filter((e) => e.modelScore != null).length;
        }
      }
    };
    // init：sensitivity=1.2, rule, cal1
    const rInit = sendWorker({ id: id++, type: 'init', sensitivity: 1.2, temporalMode: 'rule', calibration: cal1 });
    mirror.applyConfig({ sensitivity: 1.2, temporalMode: 'rule', calibration: cal1 });
    mirror.resetDetector();
    if (!rInit.ok || rInit.role !== 'worker' || rInit.sensitivity !== 1.2 || rInit.temporalMode !== 'rule') mismatches.push({ init: rInit });
    runFrames(streams.A, 'A-init-rule-cal1');
    // config：sensitivity=0.85, model（不重置包络）
    const rCfg = sendWorker({ id: id++, type: 'config', sensitivity: 0.85, temporalMode: 'model' });
    mirror.applyConfig({ sensitivity: 0.85, temporalMode: 'model' });
    if (!rCfg.ok) mismatches.push({ config: rCfg });
    runFrames(streams.B, 'B-model');
    // config：sensitivity=1.0, rule, cal2 覆盖校准
    const rCfg2 = sendWorker({ id: id++, type: 'config', sensitivity: 1.0, temporalMode: 'rule', calibration: cal2 });
    mirror.applyConfig({ sensitivity: 1.0, temporalMode: 'rule', calibration: cal2 });
    mirror.det.applyCalibration(mirror.calibration);
    if (!rCfg2.ok) mismatches.push({ config2: rCfg2 });
    runFrames(streams.C, 'C-rule-cal2');
    // reset：按当前 sensitivity/temporalMode/calibration 重建并重放校准
    const rReset = sendWorker({ id: id++, type: 'reset' });
    mirror.resetDetector();
    if (!rReset.ok) mismatches.push({ reset: rReset });
    runFrames(streams.D, 'D-reset');
    // calibration：清空校准（null）
    const rCalNull = sendWorker({ id: id++, type: 'calibration', calibration: null });
    mirror.calibration = null;
    if (!rCalNull.ok) mismatches.push({ calNull: rCalNull });
    runFrames(streams.E, 'E-cal-null');
    // 恢复校准再跑一小段
    const rCalSet = sendWorker({ id: id++, type: 'calibration', calibration: cal1 });
    mirror.calibration = cal1;
    mirror.det.applyCalibration(cal1);
    if (!rCalSet.ok) mismatches.push({ calSet: rCalSet });
    runFrames(streams.E.slice(0, 40), 'F-cal-set');
    const ok = mismatches.length === 0 && framesCompared >= 700 && eventsCompared >= 12 && modelEvents >= 1;
    if (!ok) throw new Error(J({ mismatches: mismatches.slice(0, 3), framesCompared, eventsCompared, modelEvents }));
    check('Worker 等价路径一致性：mock self 加载 core-worker.js，与主线程镜像在 init(1.2/rule/cal1) → config(0.85/model) → config(1.0/rule/cal2) → reset → calibration(null) → calibration(cal1) 序列下逐帧对比 events/live/maxActivation/liveDecode/currentLeak/blinkRate/driftRatio 完全一致', `${framesCompared} 帧 / ${eventsCompared} 事件 / model 模式事件 ${modelEvents}`);
  } catch (err) {
    check('Worker 等价路径一致性：mock self 加载 core-worker.js，与主线程镜像在 init(1.2/rule/cal1) → config(0.85/model) → config(1.0/rule/cal2) → reset → calibration(null) → calibration(cal1) 序列下逐帧对比 events/live/maxActivation/liveDecode/currentLeak/blinkRate/driftRatio 完全一致', false, String(err.message || err));
  }

  // 2) 未知消息不破坏状态 + 旧版 frame（landmarks/blendshapes）路径
  try {
    const before = mirror.det.state.AU4?.fast;
    const unknown = sendWorker({ id: 9001, type: 'bogus' });
    const after = mirror.det.state.AU4?.fast;
    const payloads = toPreparedPayloads(makeRawStream(606, 3));
    let parityOk = true;
    let lastW = null; let lastM = null;
    for (const p of payloads) {
      lastW = sendWorker({ id: 9002, type: 'frame', frame: p });
      lastM = mirror.frame(p);
      if (!sameReply(lastW, lastM)) { parityOk = false; break; }
    }
    const lm = Array.from({ length: 478 }, (_, i) => ({ x: 0.3 + 0.2 * Math.sin(i * 0.31), y: 0.42 + 0.18 * Math.cos(i * 0.47), z: 0.01 + 0.002 * Math.sin(i) }));
    const blendshapes = [
      { categoryName: 'mouthSmileLeft', score: 0.6 }, { categoryName: 'mouthSmileRight', score: 0.6 },
      { categoryName: 'cheekSquintLeft', score: 0.45 }, { categoryName: 'cheekSquintRight', score: 0.45 },
      { categoryName: 'jawOpen', score: 0.2 }, { categoryName: 'eyeBlinkLeft', score: 0.1 }, { categoryName: 'eyeBlinkRight', score: 0.1 },
    ];
    const legacy = sendWorker({ id: 9003, type: 'frame', frame: { t: 1.25, landmarks: lm, blendshapes, matrix: null, frameSize: { width: 640, height: 360 }, stability: 0.95, quality: 0.9 } });
    const legacyOk = legacy.ok === true && legacy.frame && legacy.frame.t === 1.25 && legacy.frame.au && legacy.frame.asym && legacy.frame.gaze && legacy.frame.head
      && allFinite(legacy.frame) && allFinite(legacy.events) && allFinite(legacy.live) && legacy.liveDecode && legacy.liveDecode.rows.length === 8
      && Number.isFinite(legacy.currentLeak) && Number.isFinite(legacy.blinkRate);
    // 非法时间戳帧：Worker 与主线程均应返回空事件且不抛错（不应答 ok:false）
    const nanFrame = sendWorker({ id: 9004, type: 'frame', frame: { ...payloads[0], t: NaN } });
    const nanOk = nanFrame.ok === true && Array.isArray(nanFrame.events) && nanFrame.events.length === 0;
    const ok = unknown.ok === false && /Unknown message type: bogus/.test(unknown.error) && before === after
      && parityOk && legacyOk && nanOk && lastW && lastM;
    if (!ok) throw new Error(J({ unknown, before, after, parityOk, legacy: { ok: legacy.ok, err: legacy.error, frameKeys: legacy.frame && Object.keys(legacy.frame), nf: nonFinitePaths(legacy.frame || {}).slice(0, 3), eventsNf: nonFinitePaths(legacy.events || []).slice(0, 3) }, nan: { ok: nanFrame.ok, err: nanFrame.error, n: nanFrame.events?.length } }));
    check('未知消息返回 ok:false 且不改变检测器状态、后续 prepared 帧仍与主线程逐帧一致；旧版 frame（478 关键点+blendshapes）路径输出 frame/au/asym/gaze/head/events/liveDecode 全有限；NaN 时间戳帧返回 ok:true 且 events=[]（与主线程一致）', true);
  } catch (err) {
    check('未知消息返回 ok:false 且不改变检测器状态、后续 prepared 帧仍与主线程逐帧一致；旧版 frame（478 关键点+blendshapes）路径输出 frame/au/asym/gaze/head/events/liveDecode 全有限；NaN 时间戳帧返回 ok:true 且 events=[]（与主线程一致）', false, String(err.message || err));
  }
} finally {
  if (prevSelf === undefined) delete globalThis.self; else globalThis.self = prevSelf;
}

// 3) features 开关一致性：默认 = 显式全开；关闭任一开关至少改变一次输出
try {
  const frames = makeRawStream(707, 16, 1.2);
  const runDet = (opts) => {
    const det = new core.MicroDetector({ sensitivity: 1, ...opts });
    const events = []; const leaks = [];
    for (const [i, f] of frames.entries()) {
      for (const ev of det.push({ t: f.t, au: f.au, sides: f.sides, eyesClosed: f.eyesClosed, stability: f.stability, quality: f.quality }).events) events.push(ev);
      if (i % 10 === 0) leaks.push(Number(det.currentLeak(f.t).toFixed(5)));
    }
    return { json: J(events), leakJson: J(leaks), n: events.length, features: { ...det.features } };
  };
  const base = runDet({});
  const allOn = runDet({ features: { cusum: true, multiscale: true, jointEvidence: true, singleWeakReject: true, rollingNoise: true } });
  const offs = {};
  for (const feat of ['cusum', 'multiscale', 'jointEvidence', 'singleWeakReject', 'rollingNoise']) offs[feat] = runDet({ features: { [feat]: false } });
  const changed = Object.entries(offs).filter(([, r]) => r.json !== base.json || r.leakJson !== base.leakJson).map(([k]) => k);
  // 批次 80 变异门禁：默认 features 必须全部开启，显式开关仅关闭指定项（防止 `!== false` 被反转为 `=== false` 后全体默认关闭）
  const FEATS = ['cusum', 'multiscale', 'jointEvidence', 'singleWeakReject', 'rollingNoise'];
  const flagsOk = FEATS.every((k) => base.features[k] === true && allOn.features[k] === true)
    && FEATS.every((k) => offs[k].features[k] === false && FEATS.every((j) => j === k || offs[k].features[j] === true));
  const ok = base.n > 0 && base.json === allOn.json && base.leakJson === allOn.leakJson && changed.length >= 1 && flagsOk
    && Object.values(offs).every((r) => allFinite(JSON.parse(r.json)) && allFinite(JSON.parse(r.leakJson)));
  if (!ok) throw new Error(J({ baseN: base.n, allOnN: allOn.n, same: base.json === allOn.json, changed, counts: Object.fromEntries(Object.entries(offs).map(([k, r]) => [k, r.n])) }));
  check(`features 开关：默认检测器与显式全开 5 个特征开关事件/泄漏逐字节一致（${base.n} 事件）；关闭单个开关在 16s 多脉冲流上确有输出变化（${changed.join(',')}），所有变体输出有限`, true);
} catch (err) {
  check('features 开关：默认检测器与显式全开 5 个特征开关事件/泄漏逐字节一致；关闭单个开关在 16s 多脉冲流上确有输出变化，所有变体输出有限', false, String(err.message || err));
}

// 4) 检测器确定性：两个实例一致、reset 后重放一致（含校准）
try {
  const raw = makeRawStream(808, 8);
  const cal = { au: { AU4: { median: 0.03, mad: 0.02 }, AU12: { median: 0.04, mad: 0.03 }, AU6: { median: 0.03, mad: 0.02 }, AU7: { median: 0.03, mad: 0.02 } } };
  const replay = (withCal) => {
    const det = new core.MicroDetector({ sensitivity: 1.1, temporalMode: 'model' });
    if (withCal) det.applyCalibration(cal);
    const first = []; const second = []; const leaks1 = []; const leaks2 = [];
    const feed = (out, leaks) => {
      for (const [i, f] of raw.entries()) {
        for (const e of det.push({ t: f.t, au: f.au, sides: f.sides, eyesClosed: f.eyesClosed, stability: f.stability, quality: f.quality }).events) out.push(e);
        if (i % 15 === 0) leaks.push(Number(det.currentLeak(f.t).toFixed(5)));
      }
    };
    feed(first, leaks1);
    det.reset();
    feed(second, leaks2);
    return { first: J(first), second: J(second), leaks1: J(leaks1), leaks2: J(leaks2), blink: det.blinkRate(), n: first.length };
  };
  const a1 = replay(false); const a2 = replay(false);
  const b1 = replay(true); const b2 = replay(true);
  const ok = a1.n > 0 && b1.n > 0 && a1.first === a2.first && a1.second === a2.second
    && a1.first === a1.second && a1.leaks1 === a1.leaks2 && a1.leaks1 === a2.leaks1
    && b1.first === b2.first && b1.second === b2.second && b1.first === b1.second && b1.leaks1 === b1.leaks2
    && a1.blink === a2.blink && b1.blink === b2.blink && allFinite(JSON.parse(a1.first)) && allFinite(JSON.parse(b1.first));
  if (!ok) throw new Error(J({ a: { n: a1.n, firstEqSecond: a1.first === a1.second, instSame: a1.first === a2.first, leakSame: a1.leaks1 === a1.leaks2 }, b: { n: b1.n, firstEqSecond: b1.first === b1.second, instSame: b1.first === b2.first, leakSame: b1.leaks1 === b1.leaks2 } }));
  check(`检测器确定性：同配置两实例（含 model 时序模式）事件与泄漏逐字节一致；reset 后重放事件/泄漏逐字节一致（无校准 ${a1.n} 事件，有校准 ${b1.n} 事件）；最终 blinkRate 一致且输出全有限`, true);
} catch (err) {
  check('检测器确定性：同配置两实例（含 model 时序模式）事件与泄漏逐字节一致；reset 后重放事件/泄漏逐字节一致（无校准/有校准）；最终 blinkRate 一致且输出全有限', false, String(err.message || err));
}

console.log('\n===== 主线程/Worker 路径一致性与确定性回归（批次 79） =====');
let pass = 0;
for (const c of checks) {
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : '  → ' + c.detail}`);
  if (c.ok) pass += 1;
}
console.log(`\n结果：${pass}/${checks.length} ${pass === checks.length ? 'ALL PASS' : 'FAILED'}`);
process.exit(pass === checks.length ? 0 : 1);
