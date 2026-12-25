/**
 * geometry.js — 关键点几何特征与 AU 融合（ACC-03 / ACC-19）
 *
 * blendshape 之外的独立几何测量：以两眼外角距离（IOD）归一化，按 yaw/pitch 余弦做
 * 透视压缩补偿，再与个体中性校准基线（中位数）比较得到相对变化，映射为部分 AU 估计。
 * 融合权重保守（默认 0.10–0.20），仅对已有几何特征且已完成校准的会话生效。
 */

const clamp01 = (v) => {
  const x = Number(v);
  return Number.isFinite(x) ? (x < 0 ? 0 : x > 1 ? 1 : x) : 0;
};
const clamp = (v, a, b) => {
  const x = Number(v);
  return Number.isFinite(x) ? (x < a ? a : x > b ? b : x) : a;
};

export const GEOMETRY_KEYS = Object.freeze([
  'eyeOpen', 'browInner', 'browOuter', 'mouthWidth', 'lipGap', 'lipThickness',
  'smileLift', 'jawDrop', 'noseWidth', 'cheekGap',
]);

/** 各几何 AU 估计相对 blendshape AU 的融合权重（保守，避免未验证时主导结果） */
export const GEOMETRY_FUSION_WEIGHTS = Object.freeze({
  AU1: 0.20, AU2: 0.20, AU4: 0.15, AU6: 0.15, AU7: 0.15,
  AU9: 0.10, AU10: 0.10, AU12: 0.20, AU15: 0.20, AU20: 0.15,
  AU23: 0.15, AU25: 0.15, AU26: 0.15,
});

// 必需点包含参与全部 10 项特征计算的索引（含鼻/唇/颧部可选回退点）：任一点非有限即拒绝几何特征（fail-closed，不产出 NaN）
const REQUIRED = [33, 263, 61, 291, 13, 14, 159, 145, 386, 374, 105, 334, 70, 300, 152, 0, 17, 129, 358, 98, 327, 50, 280];

function hasLandmarks(lm) {
  if (!Array.isArray(lm) || lm.length < 468) return false;
  for (const i of REQUIRED) {
    const p = lm[i];
    if (!p || typeof p !== 'object' || !Number.isFinite(Number(p.x)) || !Number.isFinite(Number(p.y))) return false;
  }
  return true;
}

/**
 * 计算关键点几何特征（单位：IOD 归一化后的比值）。
 * @param {Array} landmarks 478 个归一化关键点
 * @param {{yaw?:number,pitch?:number,roll?:number}} [head]
 * @param {{width:number,height:number}} [frameSize]
 * @returns {Object<string,number>|null}
 */
export function computeGeometryFeatures(landmarks, head = {}, frameSize) {
  if (!hasLandmarks(landmarks)) return null;
  const lm = landmarks;
  const aspect = frameSize && frameSize.width > 0 && frameSize.height > 0 ? frameSize.width / frameSize.height : 16 / 9;
  const yScale = 1 / aspect; // H / W
  const dist = (a, b) => Math.hypot(a.x - b.x, (a.y - b.y) * yScale);
  const iod = dist(lm[33], lm[263]) || 1e-3;
  const headSafe = head && typeof head === 'object' ? head : {};
  const yaw = Number.isFinite(Number(headSafe.yaw)) ? Number(headSafe.yaw) : 0;
  const pitch = Number.isFinite(Number(headSafe.pitch)) ? Number(headSafe.pitch) : 0;
  const yawRad = (yaw * Math.PI) / 180;
  const pitchRad = (pitch * Math.PI) / 180;
  const poseComp = Math.max(0.55, Math.cos(yawRad) * Math.cos(pitchRad));
  const norm = (v) => v / iod / poseComp;

  const eyeL = (lm[145].y - lm[159].y) * yScale;
  const eyeR = (lm[374].y - lm[386].y) * yScale;
  const browInner = (((lm[159].y - lm[105].y) + (lm[386].y - lm[334].y)) / 2) * yScale;
  const browOuter = (((lm[33].y - lm[70].y) + (lm[263].y - lm[300].y)) / 2) * yScale;
  const mouthWidth = dist(lm[61], lm[291]);
  const lipGap = dist(lm[13], lm[14]);
  const lipThickness = lm[0] && lm[17] ? dist(lm[0], lm[17]) : lipGap;
  const lipMidY = (lm[13].y + lm[14].y) / 2;
  const cornerY = (lm[61].y + lm[291].y) / 2;
  const smileLift = (lipMidY - cornerY) * yScale;
  const jawDrop = (lm[152].y - lipMidY) * yScale;
  const noseWidth = lm[129] && lm[358] ? dist(lm[129], lm[358]) : (lm[98] && lm[327] ? Math.abs(lm[98].x - lm[327].x) : iod * 0.7);
  const cheekGap = lm[50] && lm[280]
    ? (((lm[145].y - lm[50].y) + (lm[374].y - lm[280].y)) / 2) * yScale
    : eyeL * 1.5;

  const out = {
    eyeOpen: norm((eyeL + eyeR) / 2),
    browInner: norm(browInner),
    browOuter: norm(browOuter),
    mouthWidth: norm(mouthWidth),
    lipGap: norm(lipGap),
    lipThickness: norm(lipThickness),
    smileLift: norm(smileLift),
    jawDrop: norm(jawDrop),
    noseWidth: norm(noseWidth),
    cheekGap: norm(cheekGap),
  };
  // 任一特征非有限则整组拒绝（返回 null），避免 NaN 进入融合/基线
  return GEOMETRY_KEYS.every((k) => Number.isFinite(out[k])) ? out : null;
}

/**
 * 在中性校准样本上拟合几何特征基线（中位数/MAD）。
 * @param {Array<{geometry?:Object}>} samples
 */
export function fitGeometryBaseline(samples) {
  const rows = (samples || []).filter((s) => s && s.geometry && GEOMETRY_KEYS.every((k) => Number.isFinite(s.geometry[k])));
  if (rows.length < 10) return null;
  const features = {};
  for (const k of GEOMETRY_KEYS) {
    const vals = rows.map((s) => s.geometry[k]).sort((a, b) => a - b);
    const median = vals[Math.floor(vals.length / 2)] || 0;
    const devs = vals.map((v) => Math.abs(v - median)).sort((a, b) => a - b);
    const mad = (devs[Math.floor(devs.length / 2)] || 0) * 1.4826;
    features[k] = { median, mad: Math.max(0.003, mad) };
  }
  return { version: 1, samples: rows.length, features };
}

/**
 * 几何特征相对基线 → 部分 AU 估计（0–1，百分位保守缩放）。
 * @returns {Object<string,number>|null}
 */
export function geometryToAU(features, baseline) {
  if (!features || !baseline?.features) return null;
  const d = (k) => (Number.isFinite(features[k]) ? features[k] - (baseline.features[k]?.median || 0) : 0);
  const out = {};
  const dInner = d('browInner');
  const dOuter = d('browOuter');
  const dEye = d('eyeOpen');
  const dSmile = d('smileLift');
  const dWidth = d('mouthWidth');
  const dLipGap = d('lipGap');
  const dLipThick = d('lipThickness');
  const dJaw = d('jawDrop');
  const dNose = d('noseWidth');
  const dCheek = d('cheekGap');

  out.AU1 = clamp01(Math.max(0, dInner) / 0.1);
  out.AU4 = clamp01(Math.max(0, -dInner) / 0.06);
  out.AU2 = clamp01(Math.max(0, dOuter) / 0.1);
  out.AU5 = clamp01(Math.max(0, dEye) / 0.05);
  out.AU7 = clamp01(Math.max(0, -dEye) / 0.06);
  out.AU6 = clamp01(Math.max(0, dSmile) / 0.08 + Math.max(0, -dCheek) / 0.06);
  out.AU12 = clamp01(0.75 * Math.max(0, dSmile) / 0.06 + 0.25 * Math.max(0, dWidth) / 0.15);
  out.AU14 = clamp01(0.4 * Math.max(0, dSmile) / 0.06);
  out.AU15 = clamp01(Math.max(0, -dSmile) / 0.05);
  out.AU20 = clamp01(Math.max(0, dWidth) / 0.15);
  out.AU23 = clamp01(0.6 * Math.max(0, -dLipThick) / 0.05 + 0.4 * Math.max(0, -dLipGap) / 0.04);
  out.AU9 = clamp01(0.6 * Math.max(0, dNose) / 0.08);
  out.AU10 = clamp01(0.5 * Math.max(0, dNose) / 0.08 + 0.3 * Math.max(0, -dLipGap) / 0.05);
  out.AU25 = clamp01(Math.max(0, dLipGap) / 0.08);
  out.AU26 = clamp01(Math.max(0, dJaw) / 0.12);
  return out;
}

/**
 * 将几何 AU 估计按保守权重融入 blendshape AU；未校准/无几何时原样返回。
 * @returns {Object} 新 AU 表（不修改入参）
 */
export function fuseGeometryAU(au, features, calibration, weights = GEOMETRY_FUSION_WEIGHTS) {
  const geo = geometryToAU(features, calibration?.geometry);
  if (!geo) return au;
  const out = Object.create(null);
  for (const k of Object.keys(au || {})) out[k] = clamp01(au[k] || 0);
  for (const [k, wRaw] of Object.entries(weights || {})) {
    if (!Number.isFinite(geo[k])) continue;
    const w = Number(wRaw);
    if (!Number.isFinite(w)) continue;
    const ww = Math.min(1, Math.max(0, w));
    const base = out[k] || 0;
    out[k] = clamp01(base * (1 - ww) + clamp01(geo[k]) * ww);
  }
  return out;
}
