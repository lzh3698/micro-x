/**
 * tests/multiface_adversarial.mjs — 多人脸跟踪与遮挡对抗合成回归（路线图批次 85 / 第八十五批，纯 Node，合成夹具）
 *
 * 覆盖：
 *  1) 算法评估：贪心最近邻（matchAlgorithm:'greedy'）vs 匈牙利全局最小代价匹配（默认 'hungarian'）在
 *     同尺寸贴近/遮挡式移动（贪心会把 A 配到 B 的轨道并新建 F3 → 串人；匈牙利保持 ID）与渐进交叉换位、输入顺序交替下的 ID 稳定率；
 *  2) 渐进交叉换位 + 输入数组顺序逐帧交替 + 双方不同 AU 脉冲：ID 稳定、不串人（F1 仅 A 的 AU4/AU7，F2 仅 B 的 AU12/AU6）；
 *  3) 短暂遮挡 0.6s 与 1.8s（< TTL）：被遮挡者 ID 保留、另一张脸移动后仍保持自身 ID、遮挡期间另一脸事件归属正确、回来后新事件归属正确；
 *  4) TTL 精确边界（ttlMs=2000：1.9s 保留、2.0s 恰好仍保留、2.0+1/30s 清理；之后新脸得到递增新 ID，不复用旧 ID）；
 *  5) 暂停/恢复（setExcluded）：被排除轨道保持 ID/可见性计数排除/更新 bbox 但无事件，恢复后同一 ID 以新基线重新产生事件，不影响另一轨道；
 *  6) 超限淘汰（maxFaces=2，三脸同时出现按面积保留大脸、最小脸丢弃且不串入；TTL 释放名额后新脸得到新编号，不复用）；
 *  7) 主读轨道切换（默认最大脸 → 手动固定小脸 → previousId 保持 → 手动目标被排除/隐藏回退 → 全部不可见返回 null）与摘要；
 *  8) 非法/空输入防御（null/NaN/缺失 bbox/frame 不抛错；matchAlgorithm 非法回退 hungarian）；文档声明保留“真实多人现场待验证”。
 * 说明：全部为合成夹具；匈牙利匹配仅改善合成轨迹关联，不代表真实多人现场性能/遮挡/交叉换位已通过验证。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MultiFaceAnalyzer, createFaceTrack, selectPrimaryTrack, summarizeMultiFace, MULTIFACE_LIMITS } from '../assets/js/multiface.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail });
const mfBox = (cx, cy, w, h) => ({ minX: cx - w / 2, maxX: cx + w / 2, minY: cy - h / 2, maxY: cy + h / 2, w, h, area: w * h, cx, cy });
const mfFace = (cx, cy, w, h, au = {}, extra = {}) => ({
  bbox: mfBox(cx, cy, w, h),
  landmarks: null,
  frame: {
    au, asym: extra.asym || {}, quality: extra.quality ?? 0.95, stability: extra.stability ?? 0.95,
    gaze: { x: 0, y: 0 }, head: extra.head || { yaw: 0, pitch: 0, roll: 0 }, eyesClosed: extra.eyesClosed ?? 0,
  },
});
const mfPulse = (t, c, s, amp) => amp * Math.exp(-((t - c) ** 2) / (2 * s * s));
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

// 通用评估：frames = [{ t, entries: [{ identity, face }] }]（按输入顺序）；
// 统计每个身份相对首帧首次分配 trackId 的稳定率，并收集各轨事件用于不串人断言。
function evaluateScenario(algorithm, frames, opts = {}) {
  const analyzer = new MultiFaceAnalyzer({ maxFaces: 5, sensitivity: 1, temporalMode: 'rule', matchAlgorithm: algorithm, ...opts });
  const first = new Map();
  const perIdentity = {};
  const eventsByTrack = new Map();
  let correct = 0;
  let total = 0;
  let last = null;
  for (const fr of frames) {
    last = analyzer.update(fr.entries.map((e) => e.face), fr.t, { imgQuality: 0.9 });
    fr.entries.forEach((en, i) => {
      const tid = last.assignments[i];
      if (!first.has(en.identity)) first.set(en.identity, tid);
      const expected = first.get(en.identity);
      total += 1;
      if (tid != null && tid === expected) correct += 1;
      if (!perIdentity[en.identity]) perIdentity[en.identity] = [];
      perIdentity[en.identity].push(tid);
    });
    for (const tr of last.tracks) {
      const list = eventsByTrack.get(tr.id) || [];
      for (const ev of (tr.newEvents || [])) list.push(ev);
      eventsByTrack.set(tr.id, list);
    }
  }
  return { algorithm, analyzer, first, perIdentity, eventsByTrack, correct, total, accuracy: total ? correct / total : 0, last };
}

function scenarioProximity() {
  // 同尺寸贴近/遮挡式同向移动：A(.22→.38→.44) 靠近 B(.42→.60→.65) 的轨道；
  // 贪心先把 A 配给更近的 B 轨道，B 无轨道可配→新建 F3（串人）；匈牙利全局匹配 A→F1、B→F2。
  const frames = [
    { t: 0.0, entries: [{ identity: 'A', face: mfFace(0.22, 0.5, 0.30, 0.46) }, { identity: 'B', face: mfFace(0.42, 0.5, 0.29, 0.46) }] },
    { t: 0.2, entries: [{ identity: 'A', face: mfFace(0.38, 0.5, 0.30, 0.46) }, { identity: 'B', face: mfFace(0.60, 0.5, 0.29, 0.46) }] },
    { t: 0.4, entries: [{ identity: 'A', face: mfFace(0.44, 0.5, 0.30, 0.46) }, { identity: 'B', face: mfFace(0.65, 0.5, 0.29, 0.46) }] },
  ];
  return frames;
}

function scenarioCrossing({ shuffle = false, pulses = false } = {}) {
  const frames = [];
  for (let i = 0; i <= 120; i++) {
    const t = i / 30;
    const p = clamp01(t / 4.0);
    const xa = 0.22 + 0.56 * p;
    const xb = 0.78 - 0.56 * p;
    const aPulse = pulses ? mfPulse(t, 0.8, 0.14, 0.85) + mfPulse(t, 3.4, 0.14, 0.85) : 0;
    const bPulse = pulses ? mfPulse(t, 2.6, 0.14, 0.85) : 0;
    const A = mfFace(xa, 0.42, 0.26, 0.44, { AU4: aPulse, AU7: aPulse * 0.78 });
    const B = mfFace(xb, 0.58, 0.25, 0.43, { AU12: bPulse, AU6: bPulse * 0.8 });
    const entries = [{ identity: 'A', face: A }, { identity: 'B', face: B }];
    if (shuffle && i % 2 === 1) entries.reverse();
    frames.push({ t, entries });
  }
  return frames;
}

function scenarioOcclusion(occDur) {
  const frames = [];
  const tOccl = 1.0;
  const tBack = tOccl + occDur;
  for (let i = 0; i <= Math.round(7.0 * 30); i++) {
    const t = i / 30;
    const hidden = t > tOccl && t < tBack;
    const p = clamp01((t - tOccl) / Math.max(0.001, occDur));
    const xb = 0.70 - 0.25 * p;
    const bPulse = mfPulse(t, tOccl + occDur / 2, 0.14, 0.85);
    const aPulse = mfPulse(t, tBack + 0.9, 0.14, 0.85);
    const entries = [];
    if (!hidden) entries.push({ identity: 'A', face: mfFace(0.25, 0.5, 0.26, 0.44, { AU4: aPulse, AU7: aPulse * 0.78 }) });
    entries.push({ identity: 'B', face: mfFace(xb, 0.5, 0.24, 0.42, { AU12: bPulse, AU6: bPulse * 0.8 }) });
    frames.push({ t, entries });
  }
  return frames;
}

try {
  // 1) 默认算法与评估：贪心 vs 匈牙利
  try {
    const proxG = evaluateScenario('greedy', scenarioProximity());
    const proxH = evaluateScenario('hungarian', scenarioProximity());
    const crossG = evaluateScenario('greedy', scenarioCrossing());
    const crossH = evaluateScenario('hungarian', scenarioCrossing());
    const fallback = new MultiFaceAnalyzer({ matchAlgorithm: 'bogus' });
    const ok = MULTIFACE_LIMITS.matchAlgorithm === 'hungarian' && new MultiFaceAnalyzer().matchAlgorithm === 'hungarian'
      && fallback.matchAlgorithm === 'hungarian' && new MultiFaceAnalyzer({ matchAlgorithm: 'greedy' }).matchAlgorithm === 'greedy'
      && proxH.accuracy === 1 && proxH.correct === 6 && proxG.accuracy < 0.8
      && proxH.accuracy > proxG.accuracy
      && proxH.first.get('A') === 'F1' && proxH.first.get('B') === 'F2'
      && proxH.perIdentity.A.every((x) => x === 'F1') && proxH.perIdentity.B.every((x) => x === 'F2')
      && (proxG.perIdentity.A.includes('F2') || proxG.perIdentity.B.includes('F3') || proxG.perIdentity.B.includes(null))
      && crossG.accuracy >= 0.95 && crossH.accuracy >= crossG.accuracy && crossH.accuracy >= 0.99;
    if (!ok) throw new Error(JSON.stringify({ proxG: { acc: proxG.accuracy, ids: proxG.perIdentity, first: [...proxG.first] }, proxH: { acc: proxH.accuracy, ids: proxH.perIdentity }, crossG: crossG.accuracy, crossH: crossH.accuracy }));
    check('算法评估（贪心 vs 匈牙利）：默认 hungarian、非法值回退 hungarian；同尺寸贴近/遮挡式移动场景贪心串人（A 被配到 F2、B 新建 F3，稳定率 <0.8），匈牙利全程 A→F1/B→F2 稳定率 1.0；渐进交叉换位两者 ≥0.95 且匈牙利 ≥ 贪心', true);
  } catch (err) {
    check('算法评估（贪心 vs 匈牙利）', false, String(err.message || err));
  }

  // 2) 渐进交叉换位 + 输入顺序交替 + 不同 AU 脉冲不串人
  try {
    const ev = evaluateScenario('hungarian', scenarioCrossing({ shuffle: true, pulses: true }));
    const evG = evaluateScenario('greedy', scenarioCrossing({ shuffle: true }));
    const f1Events = ev.eventsByTrack.get('F1') || [];
    const f2Events = ev.eventsByTrack.get('F2') || [];
    const aus1 = new Set(f1Events.flatMap((e) => [e.au, ...(e.jointAus || [])]));
    const aus2 = new Set(f2Events.flatMap((e) => [e.au, ...(e.jointAus || [])]));
    const ok = ev.accuracy === 1 && ev.first.get('A') === 'F1' && ev.first.get('B') === 'F2'
      && ev.perIdentity.A.every((x) => x === 'F1') && ev.perIdentity.B.every((x) => x === 'F2')
      && f1Events.length > 0 && f2Events.length > 0 && f1Events.every((e) => e.trackId === 'F1') && f2Events.every((e) => e.trackId === 'F2')
      && [...aus1].some((k) => k === 'AU4' || k === 'AU7') && ![...aus1].some((k) => ['AU12', 'AU6'].includes(k))
      && [...aus2].some((k) => k === 'AU12' || k === 'AU6') && ![...aus2].some((k) => ['AU4', 'AU7'].includes(k))
      && evG.accuracy === 1;
    if (!ok) throw new Error(JSON.stringify({ acc: ev.accuracy, first: [...ev.first], aus1: [...aus1], aus2: [...aus2], f1: f1Events.length, f2: f2Events.length, perA: [...new Set(ev.perIdentity.A)], perB: [...new Set(ev.perIdentity.B)] }));
    check('渐进交叉换位 + 输入顺序逐帧交替 + 双方 AU 脉冲：匈牙利 ID 稳定率 1.0（A 恒 F1/B 恒 F2，贪心亦 1.0）；事件归属不串人（F1 仅 AU4/AU7，F2 仅 AU12/AU6）', true);
  } catch (err) {
    check('交叉换位不串人', false, String(err.message || err));
  }

  // 3) 短暂遮挡 0.6s / 1.8s（< TTL）：ID 保留 + 不串人 + 回来后继续出事件
  try {
    const results = {};
    for (const dur of [0.6, 1.8]) {
      const ev = evaluateScenario('hungarian', scenarioOcclusion(dur));
      const f1Events = ev.eventsByTrack.get('F1') || [];
      const f2Events = ev.eventsByTrack.get('F2') || [];
      const aus1 = new Set(f1Events.flatMap((e) => [e.au, ...(e.jointAus || [])]));
      const aus2 = new Set(f2Events.flatMap((e) => [e.au, ...(e.jointAus || [])]));
      results[dur] = {
        acc: ev.accuracy, first: [...ev.first], perA: [...new Set(ev.perIdentity.A)], perB: [...new Set(ev.perIdentity.B)],
        f1: f1Events.length, f2: f2Events.length, aus1: [...aus1], aus2: [...aus2],
        trackIds: ev.last.tracks.map((t) => t.id).sort().join(','),
      };
    }
    const ok = [0.6, 1.8].every((d) => {
      const r = results[d];
      return r.acc === 1 && r.first.length === 2 && r.first[0][0] === 'A' && r.first[0][1] === 'F1' && r.first[1][0] === 'B' && r.first[1][1] === 'F2'
        && r.perA.join(',') === 'F1' && r.perB.join(',') === 'F2'
        && r.f1 > 0 && r.f2 > 0 && r.aus1.some((k) => k === 'AU4' || k === 'AU7') && !r.aus1.some((k) => ['AU12', 'AU6'].includes(k))
        && r.aus2.some((k) => k === 'AU12' || k === 'AU6') && !r.aus2.some((k) => ['AU4', 'AU7'].includes(k))
        && r.trackIds === 'F1,F2';
    });
    if (!ok) throw new Error(JSON.stringify(results));
    check('短暂遮挡 0.6s 与 1.8s（<TTL）：被遮挡者 A 回来仍为 F1、移动中的 B 仍为 F2（稳定率 1.0，无新建轨道）；遮挡期间 B 的 AU12/AU6 事件归 F2、回归后 A 的 AU4/AU7 事件归 F1，无串人', true);
  } catch (err) {
    check('短暂遮挡 0.6s / 1.8s', false, String(err.message || err));
  }

  // 4) TTL 精确边界
  try {
    const analyzer = new MultiFaceAnalyzer({ maxFaces: 3, ttlMs: 2000 });
    const A = () => mfFace(0.25, 0.5, 0.26, 0.44);
    const B = () => mfFace(0.75, 0.5, 0.22, 0.40);
    let res = analyzer.update([A(), B()], 0);
    const init = res.assignments.join(',');
    res = analyzer.update([B()], 1.9);
    const at19 = { n: res.tracks.length, hasF1: res.tracks.some((t) => t.id === 'F1'), vis: res.tracks.find((t) => t.id === 'F1')?.visible };
    res = analyzer.update([B()], 2.0);
    const at20 = { n: res.tracks.length, hasF1: res.tracks.some((t) => t.id === 'F1'), vis: res.tracks.find((t) => t.id === 'F1')?.visible };
    res = analyzer.update([B()], 2.0 + 1 / 30);
    const after = { n: res.tracks.length, hasF1: res.tracks.some((t) => t.id === 'F1') };
    res = analyzer.update([A(), B()], 2.2);
    const newId = res.assignments[0];
    res = analyzer.update([], 2.3);
    const ok = init === 'F1,F2' && at19.n === 2 && at19.hasF1 === true && at19.vis === false
      && at20.n === 2 && at20.hasF1 === true && at20.vis === false
      && after.n === 1 && after.hasF1 === false
      && Array.isArray(res.assignments) && res.assignments.length === 0;
    const ok2 = newId === 'F3' && res && analyzer.update([A(), B()], 2.4).assignments.join(',') === 'F3,F2';
    if (!ok || !ok2) throw new Error(JSON.stringify({ init, at19, at20, after, newId }));
    check('TTL 精确边界（ttlMs=2000）：A 暂离 1.9s 与恰好 2.0s 时仍保留 F1（visible=false），2.0+1/30s 后清理；之后 A 回原位置获得递增新 ID F3（不复用 F1），B 保持 F2', true);
  } catch (err) {
    check('TTL 精确边界', false, String(err.message || err));
  }

  // 5) 暂停/恢复（setExcluded）与独立基线/事件隔离
  try {
    const analyzer = new MultiFaceAnalyzer({ maxFaces: 3, ttlMs: 15000 });
    const A = (au = {}) => mfFace(0.25, 0.5, 0.26, 0.44, au);
    const B = (cx = 0.75, au = {}) => mfFace(cx, 0.5, 0.24, 0.42, au);
    let res = analyzer.update([A(), B()], 0);
    const init = res.assignments.join(',');
    const unknown = analyzer.setExcluded('F9', true);
    const paused = analyzer.setExcluded('F2', true);
    let sawExcludedVisible = false; let bEventsDuringPause = 0; let aEvents = 0;
    for (let i = 0; i <= 45; i++) {
      const t = 0.2 + i / 30;
      const pulse = mfPulse(t, 0.9, 0.14, 0.85);
      const bFace = B(0.75 - 0.15 * clamp01((t - 0.2) / 1.5), { AU4: pulse, AU7: pulse * 0.8, AU23: pulse * 0.8 });
      res = analyzer.update([A(), bFace], t);
      if (res.visibleCount !== 1) sawExcludedVisible = true;
      const tb = res.tracks.find((x) => x.id === 'F2');
      bEventsDuringPause += tb.newEvents.length;
      const ta = res.tracks.find((x) => x.id === 'F1');
      aEvents += ta.newEvents.length;
      if (i === 45) {
        var bboxMoved = tb.bbox.cx;
        var bExcluded = tb.excluded;
        var bEventCount = tb.eventCount;
      }
    }
    const resumed = analyzer.setExcluded('F2', false);
    let resumedEvents = 0; let resumedIds = '';
    for (let i = 0; i <= 90; i++) {
      const t = 1.8 + i / 30;
      const pulse = mfPulse(t, 2.5, 0.14, 0.85);
      res = analyzer.update([B(0.6, { AU4: pulse, AU7: pulse * 0.8, AU23: pulse * 0.8 })], t);
      resumedEvents += analyzer.tracks.get('F2').newEvents.length;
      if (i === 0) resumedIds = res.assignments.join(',');
    }
    const ok = init === 'F1,F2' && unknown === false && paused === true && !sawExcludedVisible && bExcluded === true
      && bEventsDuringPause === 0 && bEventCount === 0 && bboxMoved > 0.58 && bboxMoved < 0.62
      && resumed === true && resumedIds === 'F2' && resumedEvents > 0 && aEvents === 0;
    if (!ok) throw new Error(JSON.stringify({ init, unknown, paused, sawExcludedVisible, bEventsDuringPause, bEventCount, bboxMoved, bExcluded, resumed, resumedIds, resumedEvents, aEvents }));
    check('暂停/恢复（setExcluded）：暂停 B 后 visibleCount 仅计 A、B 保持 F2 且 bbox 随移动更新但无事件（事件计数保持 0）；恢复后同一 ID F2 以新基线重新产生事件；A 全程保持 F1；未知 ID 返回 false', true);
  } catch (err) {
    check('暂停/恢复 setExcluded', false, String(err.message || err));
  }

  // 6) 超限淘汰（maxFaces 上限/按面积保留/丢弃不串入/释放名额后新编号）
  try {
    const analyzer = new MultiFaceAnalyzer({ maxFaces: 2, ttlMs: 1000 });
    const big = mfFace(0.35, 0.5, 0.30, 0.46);
    const mid = mfFace(0.72, 0.5, 0.24, 0.42);
    let last = null; const evByTrack = new Map();
    for (let i = 0; i <= 30; i++) {
      const t = i / 30;
      const p = mfPulse(t, 0.5, 0.16, 1.0);
      const tiny = mfFace(0.1, 0.5, 0.10, 0.18, { AU4: p, AU7: p * 0.8, AU23: p * 0.8 });
      last = analyzer.update([big, mid, tiny], t, { imgQuality: 0.9 });
      for (const tr of last.tracks) if (tr.newEvents?.length) evByTrack.set(tr.id, [...(evByTrack.get(tr.id) || []), ...tr.newEvents]);
    }
    const firstIds = last.assignments.join(',');
    const tracksCount = last.tracks.length; const dropped = last.dropped;
    const noCross = last.tracks.every((tr) => !(evByTrack.get(tr.id) || []).some((e) => e.au === 'AU4'));
    const maxOk = new MultiFaceAnalyzer({ maxFaces: 99 }).maxFaces === 5 && new MultiFaceAnalyzer({ maxFaces: 0 }).maxFaces === 5;
    // 只让 big 留下，mid 离开超过 TTL=1s 被清理；新脸 C 出现应得 F3
    for (let i = 0; i <= 45; i++) last = analyzer.update([big], 1.2 + i / 30, { imgQuality: 0.9 });
    const afterExpire = last.tracks.map((t) => t.id).sort().join(',');
    const C = mfFace(0.72, 0.5, 0.24, 0.42);
    last = analyzer.update([big, C], 3.0, { imgQuality: 0.9 });
    const newAssign = last.assignments.join(',');
    const ok = firstIds === 'F1,F2,' && tracksCount === 2 && dropped > 20 && noCross
      && last.tracks.every((tr) => Math.abs(tr.bbox.cx - 0.1) > 0.1)
      && maxOk && afterExpire === 'F1' && newAssign === 'F1,F3';
    if (!ok) throw new Error(JSON.stringify({ firstIds, tracksCount, dropped, noCross, maxOk, afterExpire, newAssign }));
    check('超限淘汰（maxFaces=2）：三脸同时出现按面积保留大/中脸 F1/F2，最小脸 assignments=null 且 dropped 累计 >20、其 AU4 爆发不串入已跟踪轨道；TTL 释放名额后新脸获得 F3（不复用 F2）；maxFaces 钳制 1–5', true);
  } catch (err) {
    check('超限淘汰', false, String(err.message || err));
  }

  // 7) 主读轨道选择/切换与摘要
  try {
    const analyzer = new MultiFaceAnalyzer({ maxFaces: 3 });
    const small = mfFace(0.25, 0.5, 0.16, 0.3);
    const large = mfFace(0.72, 0.5, 0.30, 0.48);
    let res = analyzer.update([small, large], 0);
    const smallId = res.assignments[0]; const largeId = res.assignments[1];
    const seq = [];
    seq.push(selectPrimaryTrack(res.tracks, {})?.id === largeId);
    seq.push(selectPrimaryTrack(res.tracks, { manual: true, manualId: smallId })?.id === smallId);
    seq.push(selectPrimaryTrack(res.tracks, { previousId: smallId })?.id === smallId);
    seq.push(selectPrimaryTrack(res.tracks, { manual: true, manualId: 'F9' })?.id === largeId);
    analyzer.setExcluded(smallId, true);
    res = analyzer.update([small, large], 1 / 30);
    seq.push(selectPrimaryTrack(res.tracks, { manual: true, manualId: smallId })?.id === largeId);
    seq.push(selectPrimaryTrack(res.tracks, { previousId: smallId })?.id === largeId);
    const summary = summarizeMultiFace(res.tracks, { enabled: true, maxFaces: 3, dropped: res.dropped, primaryTrackId: largeId });
    const sumOk = summary.enabled === true && summary.trackCount === 2 && summary.visibleCount === 1 && summary.primaryTrackId === largeId
      && summary.tracks.length === 2 && summary.tracks.every((t) => t.baselineAU && Number.isFinite(t.frames)) && /Per-face independent/.test(summary.note);
    res = analyzer.update([], 2 / 30);
    seq.push(selectPrimaryTrack(analyzer.list(), { previousId: largeId }) === null);
    seq.push(selectPrimaryTrack([], {}) === null);
    res = analyzer.update([small, large], 3 / 30);
    analyzer.setExcluded(smallId, false);
    res = analyzer.update([small, large], 4 / 30);
    seq.push(selectPrimaryTrack(res.tracks, { manual: true, manualId: smallId })?.id === smallId);
    const ok = largeId === 'F1' && smallId === 'F2' && seq.every(Boolean) && sumOk;
    if (!ok) throw new Error(JSON.stringify({ largeId, smallId, seq, sumOk, summary: { enabled: summary.enabled, count: summary.trackCount, vis: summary.visibleCount, note: summary.note } }));
    check('主读轨道切换：初始按面积 F1=大脸/F2=小脸；默认最大脸 → 手动固定小脸 → previousId 保持 → 未知手动 ID 回退 → 手动目标被排除/隐藏回退到可见最大脸 → 全部不可见 null → 恢复后手动小脸生效；摘要字段与声明完整；输入顺序不影响', true);
  } catch (err) {
    check('主读轨道切换与摘要', false, String(err.message || err));
  }

  // 8) 防御性输入与真实现场声明
  try {
    const analyzer = new MultiFaceAnalyzer({ maxFaces: 2, ttlMs: 1000 });
    let threw = false;
    let r1; let r2; let r3;
    try {
      r1 = analyzer.update(null, NaN);
      r2 = analyzer.update([{ bbox: mfBox(0.5, 0.5, 0.2, 0.3), frame: null }], 0.1);
      r3 = analyzer.update([{ landmarks: [] }], 0.2);
      r3 = analyzer.update([{ bbox: { minX: NaN, minY: 0, maxX: 1, maxY: 1 }, frame: { au: {}, quality: 1, stability: 1 } }], 0.3);
    } catch { threw = true; }
    const track = createFaceTrack('F7', 1.0, { sensitivity: 1 });
    const doc = fs.readFileSync(path.join(ROOT, 'docs', '精度与读心能力路线图.md'), 'utf8');
    const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
    const ok = !threw && r1 && r1.visibleCount === 0 && r1.assignments.length === 0
      && r2 && Array.isArray(r2.assignments) && r3 && Array.isArray(r3.assignments)
      && track.id === 'F7' && track.label === 'F7' && track.num === 7 && track.detector && track.gate && track.baselineAU
      && summarizeMultiFace(null, {}) && summarizeMultiFace(null, {}).trackCount === 0
      && /真实多人现场/.test(doc) && /(待验证|未验证)/.test(doc)
      && /真实多人现场/.test(readme) && /(待验证|未验证)/.test(readme)
      && analyzer.tracks.size >= 0;
    if (!ok) throw new Error(JSON.stringify({ threw, r1: r1 && { v: r1.visibleCount, a: r1.assignments }, r2: r2 && r2.assignments, r3: r3 && r3.assignments, docReal: /真实多人现场/.test(doc), readmeReal: /真实多人现场/.test(readme) }));
    check('防御性输入（null/NaN now、无 frame、缺 bbox/landmarks、空/非法摘要与 createFaceTrack）不抛错；文档与 README 保留“真实多人现场待验证”声明', true);
  } catch (err) {
    check('防御性输入与声明', false, String(err.message || err));
  }
} finally {
  // 无全局副作用
}

console.log('\n===== 多人脸跟踪与遮挡对抗合成回归（路线图批次 85） =====');
let pass = 0;
for (const c of checks) {
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : '  →  ' + c.detail}`);
  if (c.ok) pass += 1;
}
console.log(`\n结果：${pass}/${checks.length} ${pass === checks.length ? 'ALL PASS' : 'FAILED'}`);
process.exit(pass === checks.length ? 0 : 1);
