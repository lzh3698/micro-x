/**
 * gaze.js — 5 点视线校准与注视区域映射（EXT-C-04）
 *
 * 纯函数：给定「每个屏幕目标点 → 采集到的虹膜偏移 (gx, gy)」样本，
 * 用最小二乘拟合仿射映射 screen = M · gaze + c（x/y 各一组系数），
 * 再把实时虹膜偏移映射到 0..1 屏幕坐标并归类为 center/left/right/up/down 注视区域。
 * 与头姿（yaw/pitch）分开输出，避免把转头当作视线回避。
 */

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

/** 5 点注视目标（画面归一化坐标 0..1：中心、左、右、上、下） */
export const GAZE_TARGETS = Object.freeze([
  Object.freeze({ key: 'center', x: 0.5, y: 0.5, label: '中心', labelEn: 'Center' }),
  Object.freeze({ key: 'left', x: 0.2, y: 0.5, label: '左', labelEn: 'Left' }),
  Object.freeze({ key: 'right', x: 0.8, y: 0.5, label: '右', labelEn: 'Right' }),
  Object.freeze({ key: 'up', x: 0.5, y: 0.2, label: '上', labelEn: 'Up' }),
  Object.freeze({ key: 'down', x: 0.5, y: 0.8, label: '下', labelEn: 'Down' }),
]);

/** 3×3 线性方程组求解（高斯消元 + 部分主元）；奇异返回 null */
function solve3(A, b) {
  const m = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < 3; col++) {
    let piv = col;
    for (let r = col + 1; r < 3; r++) if (Math.abs(m[r][col]) > Math.abs(m[piv][col])) piv = r;
    if (Math.abs(m[piv][col]) < 1e-12) return null;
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
 * 拟合视线仿射模型。
 * @param {Array<{gx:number,gy:number,tx:number,ty:number}>} samples
 * @returns {null | {a:number,b:number,c:number,d:number,e:number,f:number,n:number,residual:number,ok:boolean}}
 *   screenX = a*gx + b*gy + c；screenY = d*gx + e*gy + f
 */
export function fitGazeModel(samples) {
  const pts = (samples || []).filter((s) => s && [s.gx, s.gy, s.tx, s.ty].every(Number.isFinite));
  if (pts.length < 4) return null;
  // 输入变化不足（几乎没有注视差异）→ 退化，不生成模型
  const mgx = pts.reduce((a, s) => a + s.gx, 0) / pts.length;
  const mgy = pts.reduce((a, s) => a + s.gy, 0) / pts.length;
  const vx = pts.reduce((a, s) => a + (s.gx - mgx) ** 2, 0) / pts.length;
  const vy = pts.reduce((a, s) => a + (s.gy - mgy) ** 2, 0) / pts.length;
  if (vx + vy < 0.004) return null;

  const A = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  const bx = [0, 0, 0], by = [0, 0, 0];
  for (const s of pts) {
    const v = [s.gx, s.gy, 1];
    for (let i = 0; i < 3; i++) {
      for (let j = 0; j < 3; j++) A[i][j] += v[i] * v[j] * (i === j ? 1 + 1e-9 : 1);
      bx[i] += v[i] * s.tx;
      by[i] += v[i] * s.ty;
    }
  }
  const sx = solve3(A, bx);
  const sy = solve3(A, by);
  if (!sx || !sy) return null;
  const [a, b, c] = sx;
  const [d, e, f] = sy;
  if (![a, b, c, d, e, f].every(Number.isFinite)) return null;
  // 残差（屏幕归一化坐标 RMS）与合理性检查（不允许明显反向/爆炸的映射）
  let err = 0;
  for (const s of pts) {
    const px = a * s.gx + b * s.gy + c;
    const py = d * s.gx + e * s.gy + f;
    err += (px - s.tx) ** 2 + (py - s.ty) ** 2;
  }
  const residual = Math.sqrt(err / pts.length);
  const magnitudes = [Math.abs(a), Math.abs(b), Math.abs(d), Math.abs(e)];
  const ok = residual <= 0.22 && Math.max(...magnitudes) <= 12;
  return {
    a: Number(a.toFixed(6)), b: Number(b.toFixed(6)), c: Number(c.toFixed(6)),
    d: Number(d.toFixed(6)), e: Number(e.toFixed(6)), f: Number(f.toFixed(6)),
    n: pts.length, residual: Number(residual.toFixed(4)), ok,
  };
}

/** 将虹膜偏移映射到 0..1 屏幕坐标（未限幅，便于判断离群） */
export function applyGazeModel(model, gx, gy) {
  if (!model || !model.ok) return null;
  const x = model.a * gx + model.b * gy + model.c;
  const y = model.d * gx + model.e * gy + model.f;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x, y };
}

/** 把 0..1 屏幕坐标归类为注视区域：center / left / right / up / down */
export function gazeZone(x, y) {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return 'unknown';
  const dx = x - 0.5, dy = y - 0.5;
  const dead = 0.16;
  if (Math.abs(dx) <= dead && Math.abs(dy) <= dead) return 'center';
  if (Math.abs(dx) >= Math.abs(dy)) return dx < 0 ? 'left' : 'right';
  return dy < 0 ? 'up' : 'down';
}

/**
 * 由注视区域与头姿计算视线回避程度（0..1），头明显转动时降低“眼球偏移”部分权重，
 * 转头本身仍由 yawA 单独计入（区分“眼动”与“转头”）。
 */
export function gazeAversionFromModel(pos, head = {}) {
  const yaw = Number(head.yaw) || 0;
  const pitch = Number(head.pitch) || 0;
  const yawA = clamp((Math.abs(yaw) - 15) / 30, 0, 1);
  if (!pos) return { gazeAversion: yawA, eyeAversion: 0, yawA, zone: 'unknown', centerDev: 0 };
  const zone = gazeZone(pos.x, pos.y);
  const centerDev = Math.hypot(pos.x - 0.5, pos.y - 0.5);
  const rawEye = clamp((centerDev - 0.2) / 0.3, 0, 1);
  const headTurn = clamp(Math.max((Math.abs(yaw) - 12) / 28, (Math.abs(pitch) - 12) / 28), 0, 1);
  const eyeAversion = rawEye * (1 - 0.6 * headTurn);
  return { gazeAversion: clamp(Math.max(eyeAversion, yawA), 0, 1), eyeAversion, yawA, zone, centerDev };
}
