/** tests/golden.mjs — Golden fixtures 与核心模块回归（EXT-E-02） 用法：node tests/golden.mjs */
import assert from 'node:assert/strict';
import { decodeEmotions, buildReading, computeStress, computeArousal, computeLoad } from '../assets/js/psych.js';
import { TemporalHMM } from '../assets/js/temporal.js';
import { RawFrameStore } from '../assets/js/raw-store.js';
import { HeadHistory, createAppState, createStats, createMetrics, resetSessionRuntime } from '../assets/js/state.js';
import { validateSessionExport, validateBackup, migrateBackup } from '../assets/js/schema.js';
import { DEMO_CONTROL_FIXTURE } from './fixtures/demo-control.mjs';
import { demoFrame } from '../assets/js/demo.js';
import { MicroDetector } from '../assets/js/detector.js';

const checks = [];
const test = (name, fn) => { try { const d = fn(); checks.push([name, true, String(d ?? '')]); } catch (e) { checks.push([name, false, String(e.message || e)]); } };

test('情绪解码 golden 输出', () => {
  const d = decodeEmotions({ AU4: 0.62, AU7: 0.5, AU23: 0.4, AU5: 0.25 });
  assert.equal(d.top.key, 'anger');
  assert.ok(Math.abs(d.top.score - 0.98) < 0.02, `anger score=${d.top.score}`);
  return `${d.top.key}:${d.top.score.toFixed(2)}`;
});
test('指标计算 golden 输出', () => {
  const stress = computeStress({ au: { AU4: 0.6, AU23: 0.4 }, blinkRate: 30, gazeAversion: 0.2, headMotion: 0.1, stability: 0.9 });
  const arousal = computeArousal({ au: { AU26: 0.3, AU5: 0.4 }, emotionMax: 0.5, blinkRate: 20 });
  const load = computeLoad({ au: { AU4: 0.5, AU7: 0.3, AU23: 0.4 }, gazeAversion: 0.2, headMotion: 0.1 });
  assert.ok(Math.abs(stress - 49.65) < 1.5, `stress=${stress}`);
  assert.ok(Math.abs(arousal - 51.99) < 1.5, `arousal=${arousal}`);
  assert.ok(Math.abs(load - 59.02) < 1.5, `load=${load}`);
  return `${stress.toFixed(1)}/${arousal.toFixed(1)}/${load.toFixed(1)}`;
});
test('判读 golden 输出含假设声明', () => {
  const leak = decodeEmotions(DEMO_CONTROL_FIXTURE.leakAU);
  const surface = decodeEmotions({ AU12: 0.5, AU6: 0.25 });
  const r = buildReading({ leakAU: DEMO_CONTROL_FIXTURE.leakAU, leakEmotion: leak, surfaceEmotion: surface, incongruence: 0.6, leakStrength: 0.5, metrics: { stress: 55 }, quality: 0.9, stability: 0.9 });
  assert.ok(/压住|抵触|管理/.test(r.title), r.title);
  assert.ok(r.body.startsWith('以下只是基于有限面部动作线索的一种假设，不是结论'), r.body.slice(0, 30));
  return r.title;
});
test('TemporalHMM golden', () => {
  const m = new TemporalHMM();
  assert.equal(m.classify({ dur: 0.12, onset: 0.05, offset: 0.05, riseRate: 6, peak: 0.4 }).type, 'micro');
  assert.notEqual(m.classify({ dur: 0.4, onset: 0.18, offset: 0.18, riseRate: 2.2, peak: 0.4 }).type, 'micro');
  return 'ok';
});
test('RawFrameStore 列式存储读写/迭代/容量', () => {
  const s = new RawFrameStore(2);
  assert.equal(s.push({ t: 1, valid: 'face', au: { AU4: 0.2 }, quality: 0.9 }), true);
  assert.equal(s.push({ t: 2, valid: 'no-face', au: {}, quality: 0 }), true);
  assert.equal(s.push({ t: 3, au: {} }), false);
  const rows = [...s];
  assert.equal(rows.length, 2);
  assert.equal(rows[0].valid, 'face');
  assert.equal(rows[1].valid, 'no-face');
  assert.ok(s.byteLength > 0 && Math.abs(rows[0].au.AU4 - 0.2) < 1e-5);
  return `bytes=${s.byteLength}`;
});
test('HeadHistory 环形缓冲与运动量', () => {
  const h = new HeadHistory();
  for (let i = 0; i < 10; i++) h.push(i * 0.1, i % 2 ? 3 : -3, 0);
  assert.equal(h.length, 10);
  assert.ok(h.motion(0.9) > 0.1);
  h.reset();
  assert.equal(h.length, 0);
  return 'ok';
});
test('状态工厂与统一重置', () => {
  const st = createAppState();
  st.events.push({ id: 1 });
  st.stats.events = 5;
  st.rawFrames.push({ t: 0, au: {}, valid: 'face' });
  resetSessionRuntime(st);
  assert.equal(st.events.length, 0);
  assert.equal(st.stats.events, 0);
  assert.equal(st.rawFrames.length, 0);
  assert.equal(st.metrics.congruence, 100);
  assert.deepEqual(createStats().artifactCounts, { blink: 0, motion: 0, quality: 0, oral: 0 });
  assert.equal(createMetrics().stress, 0);
  return 'ok';
});
test('schema 校验与迁移 golden', () => {
  const r = validateSessionExport({ app: 'MICRO-X', version: '1.0.0', summary: {}, events: [] });
  assert.equal(r.ok, true);
  assert.equal(validateBackup(migrateBackup({ app: 'MICRO-X', profiles: [], sessions: [] })).ok, true);
  return 'ok';
});
test('演示信号→检测链路事件数（合成 golden）', () => {
  const det = new MicroDetector({ sensitivity: 1 });
  let n = 0;
  for (let i = 0; i < 30 * 30; i++) {
    const t = i / 30;
    const f = demoFrame(t);
    for (const ev of det.push({ t, au: f.au, eyesClosed: f.eyesClosed, stability: f.stability, quality: f.quality }).events) {
      if (ev.type !== 'macro' && !ev.artifact) n++;
    }
  }
  assert.ok(n >= 18 && n <= 26, `events=${n}`);
  return `${n} events`;
});

let pass = 0;
console.log('\n===== Golden 回归 =====');
for (const [name, ok, detail] of checks) { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  —  ${detail}`); if (ok) pass++; }
console.log(`\n结果：${pass}/${checks.length} ${pass === checks.length ? 'ALL PASS' : 'FAILED'}`);
process.exit(pass === checks.length ? 0 : 1);
