/**
 * subject.js — 多人脸主体选择与旁观者遮罩（EXT-B-11）
 *
 * 纯函数：根据每张脸的归一化关键点计算包围盒，并在“手动指定点/上一帧轨迹”存在时
 * 选出唯一分析主体；未指定时默认选包围盒面积最大者（与旧行为一致）。
 * 其余人脸只用于遮罩与计数，不进入 AU / 事件 / 统计。
 */

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

/**
 * 由归一化关键点（0..1）计算人脸包围盒与中心/面积。
 * @param {Array<{x:number,y:number}>} landmarks
 */
export function faceBox(landmarks) {
  let minX = 1, maxX = 0, minY = 1, maxY = 0, n = 0;
  for (const p of landmarks || []) {
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
    n += 1;
  }
  if (!n) return { minX: 0, minY: 0, maxX: 0, maxY: 0, w: 0, h: 0, area: 0, cx: 0.5, cy: 0.5 };
  const w = Math.max(0, maxX - minX);
  const h = Math.max(0, maxY - minY);
  return { minX, minY, maxX, maxY, w, h, area: w * h, cx: (minX + maxX) / 2, cy: (minY + maxY) / 2 };
}

/**
 * 选择主体索引。
 * 优先级：
 *  1) 手动指定点 pick（归一化 0..1）：包含该点的脸优先，否则最近中心（距离相同时取面积更大者）；
 *  2) 上一帧轨迹 track（防止有人经过时主体跳变）：相对距离 < 0.75 个脸宽且 < 0.22 画面宽度者里最近的脸；
 *  3) 默认：包围盒面积最大的脸。
 * @param {Array<{bbox:{minX:number,minY:number,maxX:number,maxY:number,w:number,area:number,cx:number,cy:number}}>} faces
 * @param {{pick?:{x:number,y:number}|null, track?:{cx:number,cy:number,w?:number}|null}} [opts]
 * @returns {number} 索引；faces 为空返回 -1
 */
export function selectSubjectIndex(faces, opts = {}) {
  const list = (faces || []).filter((f) => f && f.bbox && f.bbox.area > 0);
  if (!list.length) return -1;
  const { pick, track } = opts || {};

  if (pick && Number.isFinite(pick.x) && Number.isFinite(pick.y)) {
    const px = clamp01(pick.x), py = clamp01(pick.y);
    let best = -1, bestScore = Infinity, bestArea = -1;
    for (let i = 0; i < list.length; i++) {
      const b = list[i].bbox;
      const inside = px >= b.minX && px <= b.maxX && py >= b.minY && py <= b.maxY;
      const d = Math.hypot(px - b.cx, py - b.cy);
      const score = inside ? -1 : d;
      if (score < bestScore - 1e-9 || (Math.abs(score - bestScore) <= 1e-9 && b.area > bestArea)) {
        best = i; bestScore = score; bestArea = b.area;
      }
    }
    return best;
  }

  if (track && Number.isFinite(track.cx) && Number.isFinite(track.cy)) {
    // 只要上一帧主体仍在附近（相对脸宽 < 0.75 且绝对距离 < 0.22），保持同一主体
    let best = -1, bestRel = Infinity;
    for (let i = 0; i < list.length; i++) {
      const b = list[i].bbox;
      const abs = Math.hypot(b.cx - track.cx, b.cy - track.cy);
      const rel = abs / Math.max(0.05, b.w || track.w || 0.1);
      if (abs <= 0.22 && rel <= 0.75 && rel < bestRel) { best = i; bestRel = rel; }
    }
    if (best >= 0) return best;
  }

  let best = 0, bestArea = -1;
  for (let i = 0; i < list.length; i++) {
    if (list[i].bbox.area > bestArea) { bestArea = list[i].bbox.area; best = i; }
  }
  return best;
}

/**
 * 任意顺序的多人脸主体状态机（供测试/主程序复用）：
 * 维护 track，并在 pick 存在时优先按 pick 选择；每帧返回 { index, track }。
 */
export function resolveSubject(faces, state = {}) {
  const index = selectSubjectIndex(faces, { pick: state.pick || null, track: state.track || null });
  if (index < 0) return { index: -1, track: null };
  const b = faces[index].bbox;
  return { index, track: { cx: b.cx, cy: b.cy, w: b.w } };
}
