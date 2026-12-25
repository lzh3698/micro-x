/**
 * refine.js — 两遍式回溯精修（ACC-14）
 *
 * 实时检测器保持低延迟给出临时事件；会话结束/生成报告/导出时，对 rawFrames 中缓存的
 * 逐帧 AU（valid='face'）做第二遍非因果（offline）分析：
 *  - 零相位滤波：前向-后向 EMA 平滑 AU，不引入相位延迟；
 *  - 双向基线：前向-后向 EMA 基线；
 *  - 完整未来上下文：先收集全部候选峰，再在事件层做多 AU 联合判定、边界扩展与类型修正；
 *  - 伪迹：用整个事件窗口内的眨眼/画质/稳定度统计标记。
 * 输出 refined 事件与实时 provisional 事件的对照摘要，不改动实时事件数组。
 */

import { AU_KEYS, TRIGGER_AUS } from './au.js';
import { DETECTOR_CONFIG } from './config.js';

const clamp01 = (v) => {
  const x = Number(v);
  return Number.isFinite(x) ? (x < 0 ? 0 : x > 1 ? 1 : x) : 0;
};
const clamp = (v, a, b) => {
  const x = Number(v);
  if (!Number.isFinite(x)) return Number.isNaN(x) ? a : (x > 0 ? b : a);
  return x < a ? a : x > b ? b : x;
};

const REFINE_CFG = {
  smoothTau: 0.015,       // 零相位平滑时间常数（秒，小时间常数保留快升快降形态）
  baseTau: 0.9,           // 双向基线时间常数（秒）
  minCandGapSec: 0.12,    // 同 AU 候选样本聚类允许的最大间隔
  maxGapSec: 0.09,        // 峰两侧低于 endTh 的静默容忍（用于边界判定）
  boundaryFloorRatio: 0.5, // 边界回溯时允许的最低激活比例（相对 endTh）
  matchTolSec: 0.35,      // 实时事件与精修事件匹配时间容差
};

function emaForward(x, dtArr, tau) {
  const out = new Float64Array(x.length);
  let v = x[0] || 0;
  for (let i = 0; i < x.length; i++) {
    const dt = dtArr[i] || 1 / 30;
    const a = 1 - Math.exp(-dt / tau);
    v += ((x[i] || 0) - v) * a;
    out[i] = v;
  }
  return out;
}

function emaBackward(x, dtArr, tau) {
  const out = new Float64Array(x.length);
  if (!x.length) return out;
  let v = x[x.length - 1] || 0;
  for (let i = x.length - 1; i >= 0; i--) {
    const dt = dtArr[i] || 1 / 30;
    const a = 1 - Math.exp(-dt / tau);
    v += ((x[i] || 0) - v) * a;
    out[i] = v;
  }
  return out;
}

/** 零相位（前向+后向）EMA，用于滤波/基线，不产生相位延迟 */
function filtfilt(x, dtArr, tau) {
  if (!x.length) return new Float64Array(0);
  const fwd = emaForward(x, dtArr, tau);
  return emaBackward(fwd, dtArr, tau);
}

function templateMatchScore(onset, offset, riseRate) {
  const rise = clamp01(1 - onset / 0.18) * 0.4;
  const fall = clamp01(1 - Math.abs(offset - 0.08) / 0.16) * 0.3;
  const rate = clamp01(riseRate / 6) * 0.3;
  return clamp01(rise + fall + rate);
}

/** 稳健噪声：对残差取中位数与 MAD，并放大 1.4826 倍 */
function robustMad(arr) {
  if (!arr.length) return 0;
  const sorted = Array.from(arr).sort((a, b) => a - b);
  const med = sorted[Math.floor(sorted.length / 2)];
  const devs = sorted.map((v) => Math.abs(v - med)).sort((a, b) => a - b);
  return clamp((devs[Math.floor(devs.length / 2)] || 0) * 1.4826, 0, 0.3);
}

/**
 * 对缓存的逐帧数据执行离线精修。
 * @param {Iterable<{t:number,valid?:string,au:Object,quality?:number,stability?:number,blink?:number}>} frames
 * @param {{sensitivity?:number, thresholds?:Object}} [opts]
 * @returns {{events:Array, stats:{faceFrames:number, candidates:number, rejectedSingleWeak:number, artifacts:number, durationSec:number}}}
 */
export function refineSession(frames, opts = {}) {
  if (!opts || typeof opts !== 'object') opts = {};
  const sens = Number.isFinite(opts.sensitivity) ? opts.sensitivity : 1;
  const f = opts.features || {};
  const features = { jointEvidence: f.jointEvidence !== false, singleWeakReject: f.singleWeakReject !== false };
  const th0 = DETECTOR_CONFIG.thresholds;
  const startBase = Math.max(th0.startMin, th0.startScale / sens);
  const endBase = Math.max(th0.endMin, th0.endScale / sens);
  const minPeakBase = Math.max(th0.minPeakFloor, th0.minPeakScale / sens);

  // 1) 收集有效人脸帧（列式数组）
  const tList = [];
  const qList = [];
  const stabList = [];
  const blinkList = [];
  const rows = [];
  for (const f of frames || []) {
    if (!f || typeof f !== 'object' || (f.valid && f.valid !== 'face')) continue;
    // 对抗输入防护：跳过时间戳非有限的坏帧；画质/稳定度/眨眼非有限按安全默认值处理
    const tt = Number(f.t);
    if (!Number.isFinite(tt)) continue;
    rows.push(f);
    tList.push(tt);
    qList.push(f.quality != null && Number.isFinite(Number(f.quality)) ? Number(f.quality) : 1);
    stabList.push(f.stability != null && Number.isFinite(Number(f.stability)) ? Number(f.stability) : 1);
    const blink = Number(f.blink);
    blinkList.push(Number.isFinite(blink) ? Math.max(blink, 0) : 0);
  }
  const n = rows.length;
  const stats = { faceFrames: n, candidates: 0, rejectedSingleWeak: 0, artifacts: 0, durationSec: n ? Math.max(0, tList[n - 1] - tList[0]) : 0 };
  if (n < 6) return { events: [], stats };

  const t = Float64Array.from(tList);
  const dtArr = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    dtArr[i] = i === 0 ? 1 / 30 : clamp(t[i] - t[i - 1], 1 / 240, 0.5);
  }
  const duration = Math.max(0, t[n - 1] - t[0]);

  // 2) 逐触发 AU：零相位平滑 + 双向基线 + 候选峰检测
  const candidates = [];
  for (const key of TRIGGER_AUS) {
    const raw = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      // 逐帧 AU 消毒：非有限按 0、越界钳制到 [0,1]，避免单帧 Infinity/NaN 经零相位滤波扩散成 NaN 并吞掉该 AU 的后续候选
      const x = Number(rows[i].au && typeof rows[i].au === 'object' ? rows[i].au[key] : 0);
      raw[i] = Number.isFinite(x) ? (x < 0 ? 0 : x > 1 ? 1 : x) : 0;
    }
    // 去掉首尾各一小段暂态（双向滤波在边缘的估计不稳定）
    const smooth = filtfilt(raw, dtArr, REFINE_CFG.smoothTau);
    const base = filtfilt(raw, dtArr, REFINE_CFG.baseTau);
    const act = new Float64Array(n);
    for (let i = 0; i < n; i++) act[i] = smooth[i] - base[i];
    const noise = robustMad(act);
    const startTh = Math.max(startBase, Math.min(DETECTOR_CONFIG.noiseStartCap, noise * DETECTOR_CONFIG.noiseStartK));
    const endTh = endBase;
    const minPeakTh = Math.max(minPeakBase, Math.min(DETECTOR_CONFIG.noisePeakCap, noise * DETECTOR_CONFIG.noisePeakK));

    // 找出达到 minPeakTh 的样本，并将间隔很小的样本聚成候选峰
    let cluster = null;
    const flush = () => {
      if (!cluster) return;
      // 在簇内找最大激活位置
      let peakIdx = cluster.idxs[0];
      let peak = act[peakIdx];
      for (const idx of cluster.idxs) {
        if (act[idx] > peak) { peak = act[idx]; peakIdx = idx; }
      }
      // 边界回溯：从峰值向左右扩展，直到连续 maxGapSec 低于 endTh
      const gapFrames = Math.max(1, Math.round(REFINE_CFG.maxGapSec * 30));
      const floor = endTh * REFINE_CFG.boundaryFloorRatio;
      let li = peakIdx;
      let low = 0;
      let startIdx = peakIdx;
      while (li > 0) {
        li -= 1;
        if (act[li] <= endTh) {
          low += 1;
          if (low >= gapFrames) break;
          if (act[li] < floor) break;
        } else {
          low = 0;
          startIdx = li;
        }
      }
      let ri = peakIdx;
      let lowR = 0;
      let endIdx = peakIdx;
      while (ri < n - 1) {
        ri += 1;
        if (act[ri] <= endTh) {
          lowR += 1;
          if (lowR >= gapFrames) break;
          if (act[ri] < floor) break;
        } else {
          lowR = 0;
          endIdx = ri;
        }
      }
      const tStart = t[startIdx];
      const tEnd = t[endIdx];
      const peakT = t[peakIdx];
      const dur = Math.max(0, tEnd - tStart);
      if (peak >= minPeakTh && dur >= th0.minDur) {
        const onset = Math.max(0, peakT - tStart);
        const offset = Math.max(0, tEnd - peakT);
        const riseRate = peak / Math.max(0.02, onset);
        const fastStructure = onset <= DETECTOR_CONFIG.fastOnsetMax && offset <= DETECTOR_CONFIG.fastOffsetMax && riseRate >= DETECTOR_CONFIG.fastRiseRate;
        candidates.push({
          au: key, peak, peakT, tStart, tEnd, dur, onset, offset, riseRate, fastStructure,
          peakIdx, startIdx, endIdx, startTh, minPeakTh, matchScore: templateMatchScore(onset, offset, riseRate),
        });
      }
      cluster = null;
    };
    for (let i = 0; i < n; i++) {
      if (act[i] >= minPeakTh) {
        if (!cluster) cluster = { idxs: [i], lastIdx: i };
        else if (t[i] - t[cluster.lastIdx] <= REFINE_CFG.minCandGapSec) {
          cluster.idxs.push(i);
          cluster.lastIdx = i;
        } else {
          flush();
          cluster = { idxs: [i], lastIdx: i };
        }
      }
    }
    flush();
  }
  stats.candidates = candidates.length;

  // 3) 多 AU 联合证据（非因果：使用全部候选峰；ACC-10 消融可关闭）
  for (const c of candidates) {
    const joint = new Set();
    if (features.jointEvidence) {
      for (const o of candidates) {
        if (o === c || o.au === c.au) continue;
        if (Math.abs(o.peakT - c.peakT) <= (DETECTOR_CONFIG.jointWindowSec ?? 0.18) && o.peak >= c.minPeakTh * (DETECTOR_CONFIG.jointPeakRatio ?? 0.7)) {
          joint.add(o.au);
        }
      }
    }
    c.jointAus = [...joint];
    c.jointCount = 1 + c.jointAus.length;
  }

  // 4) 单 AU 弱证据门控 + 类型分类 + 伪迹统计
  const refined = [];
  for (const c of candidates) {
    if (features.singleWeakReject && c.jointCount <= 1 && !c.fastStructure && c.peak < c.minPeakTh * (DETECTOR_CONFIG.singlePeakFactor ?? 1.35)) {
      stats.rejectedSingleWeak += 1;
      continue;
    }
    let type = c.dur <= th0.microDur && c.fastStructure ? 'micro' : c.dur <= th0.subtleDur ? 'subtle' : 'macro';
    if (type === 'macro') continue;

    // 窗口统计（±0.25s 眨眼、均值画质/稳定度）
    const wLo = c.tStart - 0.25;
    const wHi = c.tEnd + 0.25;
    let blinkHit = false, qSum = 0, qN = 0, stabSum = 0, stabN = 0;
    for (let i = c.startIdx; i <= c.endIdx; i++) {
      qSum += qList[i]; qN += 1;
      stabSum += stabList[i]; stabN += 1;
    }
    for (let i = Math.max(0, c.startIdx - 8); i <= Math.min(n - 1, c.endIdx + 8); i++) {
      // 使用时间窗而非固定帧数，兼容低帧率
      if (t[i] >= wLo && t[i] <= wHi && blinkList[i] > 0.55) { blinkHit = true; break; }
    }
    const avgQ = qN ? qSum / qN : 1;
    const avgStab = stabN ? stabSum / stabN : 1;
    const artifact = blinkHit ? 'blink' : avgQ < 0.3 ? 'quality' : avgStab < 0.45 ? 'motion' : null;
    if (artifact) { stats.artifacts += 1; continue; }

    refined.push({
      refined: true,
      provisional: false,
      au: c.au,
      tStart: c.tStart,
      tEnd: c.tEnd,
      peakT: c.peakT,
      startSec: c.tStart,
      durationMs: Math.round(c.dur * 1000),
      dur: c.dur,
      type,
      peak: c.peak,
      activation: c.peak,
      onset: c.onset,
      offset: c.offset,
      riseRate: c.riseRate,
      matchScore: Number(c.matchScore.toFixed(3)),
      jointCount: c.jointCount,
      jointAus: c.jointAus,
      quality: avgQ,
      stability: avgStab,
      artifact: null,
    });
  }
  refined.sort((a, b) => a.tStart - b.tStart || a.au.localeCompare(b.au));
  return { events: refined, stats };
}

/**
 * 实时（provisional）事件与精修（refined）事件的对照。
 * 以精修事件为参照，报告一致率与边界偏移；不是对真实标注的准确率。
 */
export function compareRefinement(liveEvents, refinedEvents, tolSec = REFINE_CFG.matchTolSec) {
  // 非有限/负容差回退默认容差，避免 toleranceSec=NaN 进入报告
  const tol = Number.isFinite(Number(tolSec)) && Number(tolSec) >= 0 ? Number(tolSec) : REFINE_CFG.matchTolSec;
  const live = (Array.isArray(liveEvents) ? liveEvents : []).filter((e) => e && !e.artifact && e.type !== 'macro');
  const ref = Array.isArray(refinedEvents) ? refinedEvents : [];
  const used = new Set();
  const matched = [];
  // 全局按时间差最小贪心匹配（同 AU）
  const pairs = [];
  live.forEach((le, li) => {
    ref.forEach((re, ri) => {
      if (le.au !== re.au) return;
      const dt = Math.abs(le.tStart - re.tStart);
      if (dt <= tol) pairs.push({ li, ri, dt });
    });
  });
  pairs.sort((a, b) => a.dt - b.dt);
  const usedLive = new Set();
  for (const p of pairs) {
    if (usedLive.has(p.li) || used.has(p.ri)) continue;
    usedLive.add(p.li);
    used.add(p.ri);
    matched.push({ live: live[p.li], refined: ref[p.ri] });
  }
  const startShift = matched.map((m) => Math.abs(m.live.tStart - m.refined.tStart) * 1000);
  const endShift = matched.map((m) => Math.abs((m.live.tEnd ?? m.live.tStart) - (m.refined.tEnd ?? m.refined.tStart)) * 1000);
  const avg = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0);
  const p95 = (arr) => {
    if (!arr.length) return 0;
    const s = arr.slice().sort((a, b) => a - b);
    return s[Math.min(s.length - 1, Math.max(0, Math.ceil(s.length * 0.95) - 1))];
  };
  const liveCount = live.length;
  const refinedCount = ref.length;
  return {
    liveCount,
    refinedCount,
    matched: matched.length,
    onlyLive: liveCount - matched.length,
    onlyRefined: refinedCount - matched.length,
    // 相对精修参照：实时事件的 precision/recall（不是真实标注准确率）
    livePrecisionAgainstRefined: liveCount ? Number((matched.length / liveCount).toFixed(3)) : 0,
    liveRecallAgainstRefined: refinedCount ? Number((matched.length / refinedCount).toFixed(3)) : 0,
    meanAbsStartShiftMs: Number(avg(startShift).toFixed(1)),
    meanAbsEndShiftMs: Number(avg(endShift).toFixed(1)),
    p95AbsStartShiftMs: Number(p95(startShift).toFixed(1)),
    toleranceSec: tol,
  };
}
