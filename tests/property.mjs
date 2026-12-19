/** tests/property.mjs — 零依赖 property-based 不变量测试（EXT-E-02） 用法：node tests/property.mjs */
import assert from 'node:assert/strict';
import { decodeEmotions, computeStress, computeArousal, computeLoad, incongruenceBetween } from '../assets/js/psych.js';
import { MicroDetector } from '../assets/js/detector.js';
import { TemporalHMM } from '../assets/js/temporal.js';
import { RawFrameStore } from '../assets/js/raw-store.js';
import { AU_KEYS } from '../assets/js/au.js';

// 确定性伪随机（可复现）
let seed = 123456789;
const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
const randAU = () => { const au = {}; for (const k of AU_KEYS) if (rand() < 0.35) au[k] = Number((rand() * 1.1 - 0.05).toFixed(3)); return au; };
const randAsym = () => ({ AU12: rand() * 2 - 1, AU14: rand() * 2 - 1, AU4: rand() * 2 - 1 });

const checks = [];
const test = (name, fn) => { try { const d = fn(); checks.push([name, true, String(d ?? '')]); } catch (e) { checks.push([name, false, String(e.message || e)]); } };

test('decodeEmotions 始终输出 8 类、分数有限且在 [0,1]、top 为最高分', () => {
  for (let i = 0; i < 200; i++) {
    const d = decodeEmotions(randAU(), randAsym());
    assert.equal(d.rows.length, 8);
    for (const r of d.rows) assert.ok(Number.isFinite(r.score) && r.score >= 0 && r.score <= 1, `score=${r.score}`);
    for (let j = 1; j < d.rows.length; j++) assert.ok(d.rows[j - 1].score >= d.rows[j].score);
    assert.ok(d.max >= 0 && d.max <= 1);
  }
  return '200 samples';
});

test('指标计算始终在 [0,100] 且对空输入稳定', () => {
  for (let i = 0; i < 200; i++) {
    const au = randAU();
    const args = { au, blinkRate: rand() * 80, gazeAversion: rand(), headMotion: rand(), stability: rand(), emotionMax: rand() };
    for (const v of [computeStress(args), computeArousal(args), computeLoad(args)]) {
      assert.ok(Number.isFinite(v) && v >= 0 && v <= 100, `metric=${v}`);
    }
  }
  assert.equal(computeStress({ au: {} }), 0);
  assert.equal(computeLoad({ au: {} }), 0);
  return '200 samples';
});

test('incongruenceBetween 输出在 [0,1] 且空输入为 0', () => {
  assert.equal(incongruenceBetween(null, null), 0);
  for (let i = 0; i < 100; i++) {
    const a = decodeEmotions(randAU(), randAsym());
    const b = decodeEmotions(randAU(), randAsym());
    const v = incongruenceBetween(a, b, rand());
    assert.ok(Number.isFinite(v) && v >= 0 && v <= 1, `inc=${v}`);
  }
  return '100 samples';
});

test('MicroDetector 随机流不抛错，事件字段完整', () => {
  const det = new MicroDetector({ sensitivity: 0.8 + rand() * 0.8 });
  let t = 0, events = 0;
  for (let i = 0; i < 600; i++) {
    t += 0.01 + rand() * 0.05;
    const au = randAU();
    const res = det.push({ t, au, eyesClosed: rand() < 0.1 ? 0.8 : 0, stability: 0.5 + rand() * 0.5, quality: 0.4 + rand() * 0.6 });
    assert.ok(Array.isArray(res.events) && Array.isArray(res.live));
    for (const ev of res.events) {
      events++;
      assert.ok(['micro', 'subtle', 'macro'].includes(ev.type));
      assert.ok(ev.dur >= 0 && ev.activation >= 0 && ev.activation <= 1);
      assert.ok(ev.onset >= 0 && ev.offset >= 0);
      assert.ok(Array.isArray(ev.interval) && ev.interval.length === 2);
      assert.ok(ev.modelScore === null || (ev.modelScore >= 0 && ev.modelScore <= 1));
    }
    const leak = det.currentLeak(t);
    assert.ok(Number.isFinite(leak) && leak >= 0 && leak <= 100);
  }
  return `${events} events`;
});

test('TemporalHMM 分数在 [0,1]，空/极端特征不抛错', () => {
  const m = new TemporalHMM();
  for (let i = 0; i < 200; i++) {
    const s = m.score({ onset: rand() * 0.5, offset: rand() * 0.5, dur: 0.01 + rand(), riseRate: rand() * 20, peak: rand() });
    assert.ok(Number.isFinite(s) && s >= 0 && s <= 1);
  }
  assert.ok(Number.isFinite(m.classify({}).score));
  return '200 samples';
});

test('RawFrameStore 随机写入/迭代不变量', () => {
  const cap = 50 + Math.floor(rand() * 100);
  const s = new RawFrameStore(cap);
  for (let i = 0; i < cap + 20; i++) {
    const ok = s.push({ t: i, valid: i % 7 === 0 ? 'no-face' : 'face', au: rand() ? { AU4: rand() } : {}, quality: rand(), stability: rand() });
    assert.equal(ok, i < cap);
  }
  assert.equal(s.length, cap);
  const rows = s.filter(() => true);
  assert.equal(rows.length, cap);
  assert.ok(s.every((r) => typeof r.t === 'number' && Array.isArray([r.valid])));
  return `cap=${cap}`;
});

let pass = 0;
console.log('\n===== Property 测试 =====');
for (const [name, ok, detail] of checks) { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  —  ${detail}`); if (ok) pass++; }
console.log(`\n结果：${pass}/${checks.length} ${pass === checks.length ? 'ALL PASS' : 'FAILED'}`);
process.exit(pass === checks.length ? 0 : 1);
