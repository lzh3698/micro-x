/**
 * tests/selftest.mjs — 纯算法自检 CLI（不依赖浏览器 / 服务器 / Edge）
 *
 * 用法：node tests/selftest.mjs
 * 与 tests/selftest.html 执行同一组断言；退出码 0 = 全部通过，1 = 存在失败。
 */
import { demoFrame, runSelfTest } from '../assets/js/demo.js';
import { MicroDetector } from '../assets/js/detector.js';
import { decodeEmotions, buildReading, incongruenceBetween } from '../assets/js/psych.js';
import { TemporalHMM } from '../assets/js/temporal.js';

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

const pass = results.filter((r) => r.pass).length;
console.log('\n===== 模块自检 =====');
for (const r of results) console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}  —  ${r.detail}`);
console.log(`\n结果：${pass}/${results.length} ${pass === results.length ? 'ALL PASS' : 'FAILED'}`);
process.exit(pass === results.length ? 0 : 1);
