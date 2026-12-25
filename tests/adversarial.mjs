/**
 * tests/adversarial.mjs — 检测内核对抗输入回归（EXT-E-02 / 批次 79）
 *
 * 目标（零静默错误契约）：非法/畸形/非有限输入下核心纯函数与检测器/精修不抛错、不产出 NaN/Infinity、
 * 不静默写入伪事件、不因单帧坏数据永久毒化后续检测。全部为纯 Node 合成夹具，不代表真实准确率。
 *
 * 覆盖：
 *  - computeAU：null/空数组/非有限关键点/blendshape null 项/NaN/Infinity/越界分数/非有限矩阵/非法 frameSize；
 *  - geometry / gating / TemporalHMM / RawFrameStore：null、NaN、Infinity、超 Float32 范围、极端坐标；
 *  - MicroDetector：null/非对象帧、NaN/±Infinity t（不更新 lastT）、Infinity/NaN/越界 AU、NaN 稳定性/画质（fail-closed）、
 *    NaN/Infinity 左右通道、异常 gate/eyesClosed；坏帧后真实脉冲仍可检出；
 *  - psych：decodeEmotions/buildReading/指标/incongruence 对 NaN/Infinity/空输入的有限输出；
 *  - refineSession：空/null/不足 6 帧、非有限时间戳（跳过）、Infinity/NaN AU、坏帧不吞掉后续脉冲。
 */
import * as core from '../assets/js/index.js';

const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail });

function nonFinitePaths(v, path = '', out = [], depth = 0) {
  if (out.length > 40 || depth > 12) return out;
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
const auInRange = (au) => Object.values(au || {}).every((x) => Number.isFinite(x) && x >= 0 && x <= 1);

function pulseFrames({ t0 = 1.5, n = 150, specs = { AU4: 0.62, AU12: 0.6, AU6: 0.5 }, sigma = 0.07 } = {}) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const t = i / 30;
    const g = Math.exp(-((t - t0) ** 2) / (2 * sigma * sigma));
    const au = {};
    for (const [k, v] of Object.entries(specs)) au[k] = v * g;
    out.push({ t, au, eyesClosed: 0, stability: 1, quality: 1 });
  }
  return out;
}

try {
  // 1) computeAU 对抗输入
  try {
    const lmOk = Array.from({ length: 478 }, (_, i) => ({ x: 0.3 + 0.2 * Math.sin(i), y: 0.4 + 0.2 * Math.cos(i), z: 0.01 }));
    const cases = [
      ['null 全部', [null, null, null, null]],
      ['空数组/空对象', [[], [], [], {}]],
      ['blendshape null/非法项', [lmOk, [null, 5, 'x', { categoryName: 'jawOpen', score: 0.5 }, { categoryName: null, score: 0.4 }], null, { width: 640, height: 360 }]],
      ['blendshape NaN/Infinity/越界/未知键', [null, [{ categoryName: 'browInnerUp', score: NaN }, { categoryName: 'jawOpen', score: Infinity }, { categoryName: 'mouthSmileLeft', score: Infinity }, { categoryName: 'mouthSmileRight', score: -3 }, { categoryName: 'browDownLeft', score: 2 }, { categoryName: 'unknownShape', score: 1 }], null, { width: 0, height: 0 }]],
      ['关键点部分 NaN', [lmOk.map((p, i) => (i % 7 === 0 ? { x: NaN, y: p.y, z: NaN } : p)), [{ categoryName: 'jawOpen', score: 0.5 }], null, { width: 640, height: 360 }]],
      ['关键点部分 Infinity', [lmOk.map((p, i) => (i === 468 ? { x: Infinity, y: 0.5, z: 0 } : p)), [{ categoryName: 'eyeBlinkLeft', score: 0.5 }], null, { width: 640, height: 360 }]],
      ['关键点全部 NaN', [lmOk.map(() => ({ x: NaN, y: NaN, z: NaN })), [{ categoryName: 'browInnerUp', score: 0.8 }], null, { width: 640, height: 360 }]],
      ['非法矩阵/尺寸', [lmOk.slice(0, 100), [{ categoryName: 'jawOpen', score: 0.4 }], Array(16).fill(NaN), { width: NaN, height: -1 }]],
      ['全 0/全 1 blendshape', [null, ['browInnerUp', 'jawOpen', 'eyeBlinkLeft', 'eyeBlinkRight', 'mouthSmileLeft', 'mouthSmileRight'].map((categoryName) => ({ categoryName, score: 1 })), null, null]],
    ];
    const bad = [];
    for (const [name, args] of cases) {
      let r;
      try { r = core.computeAU(...args); } catch (err) { bad.push({ name, threw: String(err?.message || err) }); continue; }
      const nf = nonFinitePaths(r);
      const okCase = r && r.au && r.asym && r.gaze && r.head && r.sides
        && nf.length === 0 && auInRange(r.au) && auInRange(r.sides.AU12) && Object.values(r.asym).every((x) => Number.isFinite(x) && Math.abs(x) <= 1)
        && r.eyesClosed >= 0 && r.eyesClosed <= 1 && r.quality >= 0 && r.quality <= 1
        && (r.geometry === null || allFinite(r.geometry));
      if (!okCase) bad.push({ name, nf: nf.slice(0, 4), au25: r?.au?.AU25, asym12: r?.asym?.AU12, q: r?.quality });
    }
    if (bad.length) throw new Error(JSON.stringify(bad));
    check('computeAU 对抗输入：null/空数组/非对象 blendshape 项/NaN·Infinity·越界分数/部分或全部非有限关键点/非法矩阵与尺寸 → 不抛错、无 NaN/Infinity（含 asym 有限且在 [-1,1]、AU/视线/眼闭/质量在范围内、几何特征为 null 或全有限）', true);
  } catch (err) {
    check('computeAU 对抗输入：null/空数组/非对象 blendshape 项/NaN·Infinity·越界分数/部分或全部非有限关键点/非法矩阵与尺寸 → 不抛错、无 NaN/Infinity（含 asym 有限且在 [-1,1]、AU/视线/眼闭/质量在范围内、几何特征为 null 或全有限）', false, String(err.message || err));
  }

  // 2) geometry / gating / TemporalHMM / RawFrameStore 对抗
  try {
    const bad = [];
    const lmOk = Array.from({ length: 478 }, (_, i) => ({ x: 0.3 + 0.2 * Math.sin(i * 0.7), y: 0.4 + 0.2 * Math.cos(i * 0.9), z: 0.01 }));
    // geometry
    if (core.computeGeometryFeatures(null, null, null) !== null) bad.push('geom null 应返回 null');
    if (core.computeGeometryFeatures([], {}, { width: 640, height: 360 }) !== null) bad.push('geom 空数组应返回 null');
    // 可选点索引 0 非有限 → 整组拒绝
    if (core.computeGeometryFeatures(lmOk.map((p, i) => (i === 0 ? { x: NaN, y: 0.5, z: 0 } : p)), { yaw: 0, pitch: 0, roll: 0 }, { width: 640, height: 360 }) !== null) bad.push('geom 可选点非有限应返回 null');
    const gf = core.computeGeometryFeatures(lmOk, null, { width: 640, height: 360 });
    if (!gf || !allFinite(gf)) bad.push('geom head=null 应有限');
    const gfHead = core.computeGeometryFeatures(lmOk, { yaw: NaN, pitch: Infinity, roll: -Infinity }, { width: 640, height: 360 });
    if (!gfHead || !allFinite(gfHead)) bad.push('geom 头姿非有限应有限');
    if (core.geometryToAU(null, null) !== null) bad.push('geometryToAU(null,null) 应 null');
    const fakeBaseline = { features: Object.fromEntries(core.GEOMETRY_KEYS.map((k) => [k, { median: 0.5, mad: 0.01 }])) };
    const gau = core.geometryToAU(Object.fromEntries(core.GEOMETRY_KEYS.map((k) => [k, NaN])), fakeBaseline);
    if (!gau || !allFinite(gau) || !Object.values(gau).every((x) => x >= 0 && x <= 1)) bad.push('geometryToAU 非有限特征应输出有限 [0,1]');
    if (core.fitGeometryBaseline([]) !== null || core.fitGeometryBaseline([{ geometry: { eyeOpen: NaN } }]) !== null) bad.push('fitGeometryBaseline 空/NaN 应 null');
    const fuseNoBaseline = core.fuseGeometryAU({ AU4: 0.2 }, gf, null);
    if (fuseNoBaseline.AU4 !== 0.2) bad.push('fuseGeometryAU 未校准应原样返回');
    const fuseWeird = core.fuseGeometryAU({ AU4: Infinity, AU12: NaN, AU6: -1 }, gf, { geometry: { features: fakeBaseline.features } }, { AU4: NaN, AU12: Infinity, AU6: 0.15 });
    if (!allFinite(fuseWeird) || Object.values(fuseWeird).some((x) => x < 0 || x > 1)) bad.push({ fuseWeird });
    const fuseClampW = core.fuseGeometryAU({ AU4: 0.2 }, gf, { geometry: { features: fakeBaseline.features } }, { AU4: 99 });
    if (!allFinite(fuseClampW) || fuseClampW.AU4 > 1 || fuseClampW.AU4 < 0) bad.push({ fuseClampW });
    // gating
    for (const [label, frame, ctx] of [
      ['null 帧/NaN ctx', null, { dt: NaN, stability: NaN, quality: NaN }],
      ['NaN/Infinity AU', { au: { AU4: NaN, AU12: Infinity, AU6: -2, AU25: 1e9, AU26: undefined }, eyesClosed: Infinity }, { dt: -1, stability: Infinity, quality: -Infinity }],
      ['非对象帧', 'bad', null],
    ]) {
      try {
        const g = core.applyPreGate(frame, core.createGateState(), ctx);
        if (!g || !allFinite(g) || !auInRange(g.au)) bad.push({ label, g });
      } catch (err) { bad.push({ label, threw: String(err?.message || err) }); }
    }
    const gs = core.createGateState();
    for (let i = 0; i < 120; i++) {
      const weird = { au: { AU4: NaN, AU6: Infinity, AU25: 0.5 + (i % 3) }, eyesClosed: NaN };
      const g = core.applyPreGate(weird, gs, { dt: NaN, stability: i % 5 === 0 ? NaN : 0.9, quality: NaN });
      if (!allFinite(g) || !auInRange(g.au)) { bad.push({ gatingLoop: i }); break; }
    }
    // TemporalHMM
    const hmm = new core.TemporalHMM();
    for (const [label, ev] of [['null', null], ['undefined', undefined], ['NaN/Infinity', { onset: NaN, offset: Infinity, dur: NaN, riseRate: NaN, peak: Infinity, activation: -Infinity }], ['负数/极端', { onset: -5, offset: -1, dur: -100, riseRate: -Infinity, peak: 1e9 }], ['字符串', { onset: 'x', offset: 'y', dur: 'z', riseRate: 'q', peak: 'p' }]]) {
      try {
        const sc = hmm.score(ev);
        const cls = hmm.classify(ev);
        if (!Number.isFinite(sc) || sc < 0 || sc > 1) bad.push({ label, sc });
        if (!cls || !['micro', 'subtle', 'macro'].includes(cls.type) || !Number.isFinite(cls.score) || cls.score < 0 || cls.score > 1) bad.push({ label, cls });
      } catch (err) { bad.push({ label, threw: String(err?.message || err) }); }
    }
    // RawFrameStore
    const store = new core.RawFrameStore(4);
    for (const f of [
      { t: 1, au: { AU4: Infinity, AU12: NaN, AU6: 1e40, AU7: -Infinity }, quality: 1e40, stability: Infinity, blink: NaN, valid: 'face' },
      { t: NaN, au: { AU4: -0.2 }, quality: -1e39, valid: 'no-face' },
      null,
      { t: Infinity, au: null },
    ]) {
      try { store.push(f); } catch (err) { bad.push({ storePushThrew: String(err?.message || err) }); }
    }
    const rows = [...store];
    if (rows.length !== 4 || nonFinitePaths(rows).length !== 0) bad.push({ storeRows: nonFinitePaths(rows).slice(0, 5) });
    if (store.at(1).t !== 0 || store.at(0).valid !== 'face' || store.at(1).valid !== 'no-face') bad.push({ storeMeta: { t1: store.at(1).t, v0: store.at(0).valid, v1: store.at(1).valid } });
    if (store.countByValid().total !== 4) bad.push('store countByValid');
    if (bad.length) throw new Error(JSON.stringify(bad.slice(0, 6)));
    check('geometry/gating/TemporalHMM/RawFrameStore 对抗：null/非有限关键点与头姿拒绝或有限化；非法权重跳过/钳制；门控 NaN/Infinity 帧输出有限且在范围；HMM null/NaN/Infinity/负数/字符串不抛错且分数∈[0,1]；帧存储非有限与超 Float32 值按 0 且 valid 计数正确', true);
  } catch (err) {
    check('geometry/gating/TemporalHMM/RawFrameStore 对抗：null/非有限关键点与头姿拒绝或有限化；非法权重跳过/钳制；门控 NaN/Infinity 帧输出有限且在范围；HMM null/NaN/Infinity/负数/字符串不抛错且分数∈[0,1]；帧存储非有限与超 Float32 值按 0 且 valid 计数正确', false, String(err.message || err));
  }

  // 3) MicroDetector 对抗：坏帧不毒化后续、非有限 AU/稳定性/画质/左右通道/gate 全部有限
  try {
    const bad = [];
    // a) 非对象/NaN/Infinity 时间戳不更新 lastT，后续真实脉冲仍检出
    {
      const det = new core.MicroDetector({ sensitivity: 1 });
      const events = [];
      const pre = [];
      for (let i = 0; i < 40; i++) pre.push({ t: i / 30, au: { AU4: 0.02, AU12: 0.01 }, eyesClosed: 0, stability: 1, quality: 1 });
      for (const f of pre) events.push(...det.push(f).events);
      const emptyBefore = det.push(null).events.length + det.push(undefined).events.length + det.push('bad').events.length
        + det.push({ t: NaN, au: { AU4: 0.5 } }).events.length + det.push({ t: Infinity, au: { AU4: 0.5 } }).events.length
        + det.push({ t: -Infinity, au: { AU4: 0.5 } }).events.length;
      const lastTBefore = det.lastT;
      det.push({ t: NaN, au: { AU4: 0.9 }, stability: 1, quality: 1 });
      const lastTAfter = det.lastT;
      const burstBase = 40 / 30;
      for (const f of pulseFrames({ t0: 1.5, n: 150 })) events.push(...det.push({ ...f, t: burstBase + f.t + 0.08 }).events);
      if (emptyBefore !== 0 || !Number.isFinite(lastTBefore) || lastTAfter !== lastTBefore) bad.push({ badTime: { emptyBefore, lastTBefore, lastTAfter } });
      if (events.length < 3 || nonFinitePaths(events).length || !events.every((e) => auInRange({ x: e.activation }) && auInRange({ x: e.value }) && e.interval.every((x) => x >= 0 && x <= 1))) bad.push({ badTimeEvents: events.length, nf: nonFinitePaths(events).slice(0, 4) });
      if (!Number.isFinite(det.currentLeak(10)) || det.currentLeak(10) < 0 || det.currentLeak(10) > 100) bad.push({ leak: det.currentLeak(10) });
      if (nonFinitePaths(det.blinkRate()).length || !Number.isFinite(det.blinkRate())) bad.push({ blink: det.blinkRate() });
    }
    // b) Infinity/NaN/越界 AU 注入脉冲 → 事件全部有限且 activation/value ∈ [0,1]
    {
      const det = new core.MicroDetector({ sensitivity: 1 });
      const events = [];
      for (const [i, f] of pulseFrames({ t0: 1.5, n: 150 }).entries()) {
        const g = { ...f, au: { ...f.au } };
        if (i === 43) g.au.AU4 = Infinity;
        if (i === 47) g.au.AU12 = NaN;
        if (i === 49) g.au.AU6 = 99;
        if (i === 51) g.au.AU4 = -5;
        if (i >= 60 && i <= 68) g.sides = { AU12: { left: NaN, right: Infinity }, AU4: { left: -1, right: 99 } };
        events.push(...det.push(g).events);
      }
      if (!events.length || nonFinitePaths(events).length || !events.every((e) => e.activation >= 0 && e.activation <= 1 && e.value >= 0 && e.value <= 1
        && e.riseRate >= 0 && e.matchScore >= 0 && e.matchScore <= 1 && e.interval.every((x) => x >= 0 && x <= 1))) bad.push({ infAu: events.length, nf: nonFinitePaths(events).slice(0, 4) });
    }
    // c) 活动期内 NaN 稳定性/画质 → fail-closed：不得以 artifact=null + NaN quality 写入事件
    {
      const det = new core.MicroDetector({ sensitivity: 1 });
      const events = [];
      for (const f of pulseFrames({ t0: 1.5, n: 150 })) {
        const g = { ...f };
        if (g.t > 1.44 && g.t < 1.66) { g.stability = NaN; g.quality = NaN; }
        events.push(...det.push(g).events);
      }
      if (!events.length || nonFinitePaths(events).length || events.some((e) => e.quality < 0 || e.quality > 1 || !Number.isFinite(e.quality))) bad.push({ nanAq: events.length, nf: nonFinitePaths(events).slice(0, 3) });
      if (events.some((e) => e.artifact == null)) bad.push({ nanArtifact: events.map((e) => ({ au: e.au, artifact: e.artifact, q: e.quality })) });
    }
    // d) 异常 gate / eyesClosed / 稳定性越界不产生非有限事件
    {
      const det = new core.MicroDetector({ sensitivity: 1 });
      const events = [];
      for (const f of pulseFrames({ t0: 1.5, n: 150 })) {
        const g = { ...f, gate: { oralActive: true, oral: NaN, blinkActive: false }, eyesClosed: NaN, stability: 99, quality: -3 };
        events.push(...det.push(g).events);
      }
      if (nonFinitePaths(events).length) bad.push({ gateNf: nonFinitePaths(events).slice(0, 3) });
      if (!events.every((e) => e.activation >= 0 && e.activation <= 1 && e.quality >= 0 && e.quality <= 1)) bad.push({ gateRange: events.length });
    }
    // e) 重复时间戳/倒退时间/超长断流不产生非有限事件且不抛错
    {
      const det = new core.MicroDetector({ sensitivity: 1 });
      const events = [];
      const frames = pulseFrames({ t0: 1.5, n: 150 });
      for (const [i, f] of frames.entries()) {
        const t = i === 20 ? frames[19].t : i === 21 ? frames[19].t - 0.1 : i === 80 ? 100 : f.t;
        events.push(...det.push({ ...f, t }).events);
      }
      if (nonFinitePaths(events).length || !allFinite(det.currentLeak(120))) bad.push({ timeChaos: nonFinitePaths(events).slice(0, 3) });
    }
    if (bad.length) throw new Error(JSON.stringify(bad.slice(0, 6)));
    check('MicroDetector 对抗：非对象/NaN/±Infinity 时间戳被忽略且不更新 lastT（坏帧后真实 3 AU 脉冲仍检出）；Infinity/NaN/越界 AU 与左右通道、异常 gate/eyesClosed、NaN 稳定性/画质（事件全带 artifact 不为 null）、重复/倒退/断流时间戳均无 NaN/Infinity，activation/value/quality/interval 在范围内', true);
  } catch (err) {
    check('MicroDetector 对抗：非对象/NaN/±Infinity 时间戳被忽略且不更新 lastT（坏帧后真实 3 AU 脉冲仍检出）；Infinity/NaN/越界 AU 与左右通道、异常 gate/eyesClosed、NaN 稳定性/画质（事件全带 artifact 不为 null）、重复/倒退/断流时间戳均无 NaN/Infinity，activation/value/quality/interval 在范围内', false, String(err.message || err));
  }

  // 4) psych 情绪解码/指标/判读 对抗
  try {
    const bad = [];
    const weirdAus = [
      null, {}, { AU4: NaN }, { AU4: Infinity, AU12: -Infinity, AU6: 9, AU7: -3, AU25: 1e9 },
      { AU12: '0.5', AU14: null, AU6: undefined, AU4: 'x' },
    ];
    for (const au of weirdAus) {
      for (const asym of [undefined, null, {}, { AU12: NaN, AU4: Infinity, AU14: -Infinity }, { AU12: 9, AU4: -9 }]) {
        try {
          const d = core.decodeEmotions(au, asym);
          if (!d || !Array.isArray(d.rows) || d.rows.length !== 8 && d.rows.length < 8) bad.push({ au, asym, rows: d?.rows?.length });
          if (nonFinitePaths({ rows: d.rows, max: d.max, entropy: d.entropy, margin: d.margin, ambiguous: d.ambiguous }).length) bad.push({ decodeNf: nonFinitePaths(d).slice(0, 3), au });
          if (!d.rows.every((r) => r.score >= 0 && r.score <= 1 && Number.isFinite(r.score))) bad.push({ decodeRange: d.rows });
        } catch (err) { bad.push({ decodeThrew: String(err?.message || err), au }); }
      }
      for (const [name, fn] of [['stress', core.computeStress], ['arousal', core.computeArousal], ['load', core.computeLoad]]) {
        try {
          const v = fn({ au: au || {}, blinkRate: NaN, gazeAversion: Infinity, headMotion: NaN, stability: -Infinity, emotionMax: NaN });
          if (!Number.isFinite(v) || v < 0 || v > 100) bad.push({ metric: name, v });
        } catch (err) { bad.push({ metric: name, threw: String(err?.message || err) }); }
      }
    }
    if (!Number.isFinite(core.incongruenceBetween(null, null, NaN)) || core.incongruenceBetween(null, null, NaN) !== 0) bad.push('incongruence null');
    for (let i = 0; i < 30; i++) {
      const v = core.incongruenceBetween(core.decodeEmotions({ AU12: 0.5 }), core.decodeEmotions({ AU4: 0.5 }), i % 2 ? NaN : Infinity);
      if (!Number.isFinite(v) || v < 0 || v > 1) bad.push({ incong: v });
    }
    // buildReading：空对象 / 非有限字段不抛错且不产出 NaN 文本
    for (const ctx of [
      {},
      { leakAU: { AU4: NaN }, leakEmotion: null, surfaceEmotion: null, incongruence: NaN, leakStrength: NaN, metrics: { stress: NaN, arousal: Infinity, load: NaN, leak: NaN }, quality: NaN, stability: NaN },
      { leakAU: {}, leakEmotion: core.decodeEmotions({}), surfaceEmotion: core.decodeEmotions({ AU12: 0.7 }), incongruence: 0.4, leakStrength: 50, metrics: { stress: 20, arousal: 30, load: 10, leak: 20 }, quality: 0.8, stability: 0.9 },
    ]) {
      try {
        const r = core.buildReading(ctx);
        if (!r || typeof r.title !== 'string' || typeof r.body !== 'string') bad.push({ readingShape: Object.keys(r || {}) });
        if (nonFinitePaths({ confidence: r.confidence, confidenceRaw: r.confidenceRaw, scores: r.scores }).length) bad.push({ readingNf: nonFinitePaths(r).slice(0, 3) });
      } catch (err) { bad.push({ readingThrew: String(err?.message || err) }); }
    }
    if (bad.length) throw new Error(JSON.stringify(bad.slice(0, 6)));
    check('psych 对抗：decodeEmotions 对 null/NaN/Infinity/越界/字符串输入始终 8 类且分数有限∈[0,1]；computeStress/Arousal/Load 对 NaN/Infinity 输入有限∈[0,100]；incongruence 对非有限权重有限∈[0,1]；buildReading 对空/非有限上下文不抛错且置信/分数有限', true);
  } catch (err) {
    check('psych 对抗：decodeEmotions 对 null/NaN/Infinity/越界/字符串输入始终 8 类且分数有限∈[0,1]；computeStress/Arousal/Load 对 NaN/Infinity 输入有限∈[0,100]；incongruence 对非有限权重有限∈[0,1]；buildReading 对空/非有限上下文不抛错且置信/分数有限', false, String(err.message || err));
  }

  // 5) refineSession 对抗
  try {
    const bad = [];
    for (const [label, frames, opts] of [
      ['null', null, {}], ['空数组', [], {}], ['不足 6 帧', [{ t: 0, au: { AU4: 0.1 } }, { t: 0.03, au: { AU4: 0.2 } }], { sensitivity: NaN }],
      ['全 null/坏对象', [null, undefined, 'x', 5, {}, { t: NaN }], { sensitivity: 1 }],
    ]) {
      try {
        const r = core.refineSession(frames, opts);
        if (!r || !Array.isArray(r.events) || !r.stats || nonFinitePaths(r).length) bad.push({ label, nf: nonFinitePaths(r).slice(0, 4) });
      } catch (err) { bad.push({ label, threw: String(err?.message || err) }); }
    }
    const frames = pulseFrames({ t0: 2.0, n: 180, specs: { AU4: 0.62, AU12: 0.6, AU6: 0.5 } });
    frames.splice(40, 0, null, { t: NaN, au: { AU4: 0.9 }, quality: 1, stability: 1, eyesClosed: 0 });
    frames[80] = { t: frames[80].t, au: { AU4: Infinity, AU12: NaN, AU6: 0.3 }, quality: NaN, stability: Infinity, eyesClosed: NaN, blink: NaN };
    frames.push({ t: Infinity, au: { AU4: 0.9 }, quality: 1, stability: 1, eyesClosed: 0 });
    frames.push({ t: -Infinity, au: { AU4: 0.9 }, quality: 1, stability: 1, eyesClosed: 0 });
    try {
      const r = core.refineSession(frames, { sensitivity: 1 });
      const nf = nonFinitePaths(r);
      if (nf.length) bad.push({ refineNf: nf.slice(0, 6) });
      if (!r.events.length || !r.events.every((e) => e.tStart >= 0 && e.tEnd >= e.tStart && e.peak >= 0 && e.peak <= 1 && e.quality >= 0 && e.quality <= 1)) bad.push({ refineEvents: r.events });
      if (!Number.isFinite(r.stats.durationSec) || r.stats.faceFrames !== 180) bad.push({ refineStats: r.stats });
      // 坏帧不得吞掉 AU4 的脉冲：Infinity 帧被消毒为 0 后，AU4 仍应形成候选/事件（至少 AU12/AU6）
      if (!r.events.some((e) => e.au === 'AU4')) bad.push({ au4Missing: r.events.map((e) => e.au) });
      const cmp = core.compareRefinement(r.events, r.events, NaN);
      if (!cmp || !allFinite(cmp)) bad.push({ cmpNf: nonFinitePaths(cmp).slice(0, 4) });
    } catch (err) { bad.push({ refineThrew: String(err?.message || err) }); }
    if (bad.length) throw new Error(JSON.stringify(bad.slice(0, 6)));
    check('refineSession 对抗：null/空/不足 6 帧/全坏对象/NaN 或 ±Infinity 时间戳（跳过）与 Infinity·NaN AU/画质/稳定度/眨眼输入 → 不抛错、事件与 stats 全有限、duration 有限、坏帧后 AU4 脉冲仍被检出、compareRefinement 非有限容差不产生 NaN', true);
  } catch (err) {
    check('refineSession 对抗：null/空/不足 6 帧/全坏对象/NaN 或 ±Infinity 时间戳（跳过）与 Infinity·NaN AU/画质/稳定度/眨眼输入 → 不抛错、事件与 stats 全有限、duration 有限、坏帧后 AU4 脉冲仍被检出、compareRefinement 非有限容差不产生 NaN', false, String(err.message || err));
  }
} finally {
  // 无副作用
}

console.log('\n===== 检测内核对抗输入回归（批次 79 / 零静默错误契约） =====');
let pass = 0;
for (const c of checks) {
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : '  → ' + c.detail}`);
  if (c.ok) pass += 1;
}
console.log(`\n结果：${pass}/${checks.length} ${pass === checks.length ? 'ALL PASS' : 'FAILED'}`);
process.exit(pass === checks.length ? 0 : 1);
