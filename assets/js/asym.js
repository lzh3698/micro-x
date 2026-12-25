/**
 * asym.js — 不对称度的头姿归一化（ACC-16）
 *
 * MediaPipe 的左右 blendshape 在 yaw/roll 下会天然出现系统偏差（歪头时一侧嘴角/眉部
 * 输出偏高），若直接用于轻蔑判定会把“歪头”误读成“单侧笑”。
 * 这里提供纯函数：
 *  - fitAsymBias(samples)：在校准采样（中性、包含不同头姿）上为每个不对称通道拟合
 *    `asym ≈ b0 + bYaw * (yaw/20°) + bRoll * (roll/20°)` 的线性偏置模型；
 *  - predictAsymBias / correctAsym：实时用当前 yaw/roll 预测并扣除系统偏差，得到残差 asym；
 *  - relativeAsym：相对不对称度 |L−R| / (L+R+ε)（其中 L+R = 2×AU 均值）。
 */

export const DEFAULT_ASYM_KEYS = ['AU12', 'AU14', 'AU4', 'AU7', 'AU2', 'AU6', 'AU15', 'AU9', 'AU10', 'AU20'];
const YAW_SCALE = 20;
const ROLL_SCALE = 20;

function solve3(A, b) {
  // 3×3 线性方程组（高斯消元 + 小岭正则），失败返回 null
  const m = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < 3; col++) {
    let piv = col;
    for (let r = col + 1; r < 3; r++) if (Math.abs(m[r][col]) > Math.abs(m[piv][col])) piv = r;
    if (Math.abs(m[piv][col]) < 1e-9) return null;
    [m[col], m[piv]] = [m[piv], m[col]];
    const div = m[col][col];
    for (let c = col; c < 4; c++) m[col][c] /= div;
    for (let r = 0; r < 3; r++) {
      if (r === col) continue;
      const f = m[r][col];
      if (!f) continue;
      for (let c = col; c < 4; c++) m[r][c] -= f * m[col][c];
    }
  }
  return [m[0][3], m[1][3], m[2][3]];
}

/**
 * 拟合校准期头姿 → 左右不对称偏置模型。
 * @param {Array<{asym?:Object, head?:{yaw?:number,pitch?:number,roll?:number}}>} samples
 * @returns {{keys:Object<string,{coef:number[], n:number}>}}
 */
export function fitAsymBias(samples, keys = DEFAULT_ASYM_KEYS) {
  const model = { keys: {} };
  if (!Array.isArray(samples) || !samples.length) return model;
  for (const key of keys) {
    const rows = [];
    for (const s of samples) {
      if (!s || !s.asym || !Number.isFinite(s.asym[key])) continue;
      const head = s.head || {};
      const yaw = Number.isFinite(head.yaw) ? head.yaw : 0;
      const roll = Number.isFinite(head.roll) ? head.roll : 0;
      rows.push({ x: [1, yaw / YAW_SCALE, roll / ROLL_SCALE], y: Number(s.asym[key]) });
    }
    if (rows.length < 5) continue;
    let meanYaw = 0, meanRoll = 0, meanY = 0;
    for (const r of rows) { meanYaw += r.x[1]; meanRoll += r.x[2]; meanY += r.y; }
    meanYaw /= rows.length; meanRoll /= rows.length; meanY /= rows.length;
    const centered = rows.some((r) => Math.abs(r.x[1] - meanYaw) > 0.05 || Math.abs(r.x[2] - meanRoll) > 0.05);
    if (!centered || rows.length < 12) {
      // 头姿变化不足时只保存中性偏置（截距），避免噪声拟合出虚假斜率
      model.keys[key] = { coef: [meanY, 0, 0], n: rows.length };
      continue;
    }
    const A = [[0, 0, 0], [0, 1e-3, 0], [0, 0, 1e-3]];
    const b = [0, 0, 0];
    for (const r of rows) {
      for (let i = 0; i < 3; i++) {
        b[i] += r.x[i] * r.y;
        for (let j = 0; j < 3; j++) A[i][j] += r.x[i] * r.x[j];
      }
    }
    const coef = solve3(A, b) || [meanY, 0, 0];
    // 限制斜率幅度（每 20° 头姿最多修正 1.0 的不对称量），避免校准样本异常时过度修正
    coef[1] = Math.max(-1.0, Math.min(1.0, coef[1]));
    coef[2] = Math.max(-1.0, Math.min(1.0, coef[2]));
    model.keys[key] = { coef, n: rows.length };
  }
  return model;
}

export function predictAsymBias(model, key, head = {}) {
  const entry = model?.keys?.[key];
  if (!entry) return 0;
  const yaw = Number.isFinite(head.yaw) ? head.yaw : 0;
  const roll = Number.isFinite(head.roll) ? head.roll : 0;
  const [b0, by, br] = entry.coef;
  return b0 + by * (yaw / YAW_SCALE) + br * (roll / ROLL_SCALE);
}

/** 用当前头姿扣除不对称的系统偏差（返回新对象，不修改入参） */
export function correctAsym(asym, head, model) {
  const src = asym || {};
  if (!model?.keys || !Object.keys(model.keys).length) return { ...src };
  const out = { ...src };
  for (const key of Object.keys(model.keys)) {
    const raw = Number.isFinite(src[key]) ? src[key] : 0;
    out[key] = Math.max(-1, Math.min(1, raw - predictAsymBias(model, key, head)));
  }
  return out;
}

/** 相对不对称度：|L−R| / (L+R+ε)，avg 为 L/R 均值（computeAU 输出的 AU） */
export function relativeAsym(diff, avgAU) {
  const total = 2 * Math.max(0, Number.isFinite(avgAU) ? avgAU : 0);
  return Math.abs(Number.isFinite(diff) ? diff : 0) / (total + 0.12);
}
