/**
 * quality.js — 画质套件（EXT-C-06）
 *
 * 在降采样帧（默认 128×72 RGBA）上计算：
 *  - 亮度 / 对比度 / 梯度清晰度（沿用 ALG-14 口径）；
 *  - 眼镜/镜片反光（高饱和高亮像素在眼周区域占比 + 相对面颊亮度）；
 *  - 口鼻遮挡（口周区域纹理/梯度显著低于面颊，或口周异常发暗）；
 *  - 人脸过小（人脸关键点包围盒占画面比例过低）。
 * 纯函数、无 DOM 依赖，可被 Node 自检直接测试；主线程每 0.25s 调用一次。
 */

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

// MediaPipe 478 关键点中用于定义区域的索引
const EYE_L = { outer: 33, inner: 133 };
const EYE_R = { outer: 263, inner: 362 };
const MOUTH_CORNER_L = 61;
const MOUTH_CORNER_R = 291;
const MOUTH_IDX = [61, 291, 13, 14, 0, 17, 78, 308, 415, 310, 324, 402, 178, 87, 88, 95, 185, 40, 39, 37, 267, 269, 270, 409];

function lumAt(data, i) {
  const o = i * 4;
  return 0.299 * data[o] + 0.587 * data[o + 1] + 0.114 * data[o + 2];
}

/**
 * 统计归一化矩形区域 [x0,x1]×[y0,y1] 的亮度/高光/暗部/梯度。
 * 坐标为归一化 0..1；自动裁剪到图像边界。
 */
function regionStats(lum, W, H, x0, y0, x1, y1) {
  const ix0 = Math.max(0, Math.min(W - 1, Math.floor(x0 * W)));
  const ix1 = Math.max(ix0, Math.min(W - 1, Math.ceil(x1 * W) - 1));
  const iy0 = Math.max(0, Math.min(H - 1, Math.floor(y0 * H)));
  const iy1 = Math.max(iy0, Math.min(H - 1, Math.ceil(y1 * H) - 1));
  let sum = 0, n = 0, sat = 0, dark = 0, grad = 0, gn = 0;
  for (let y = iy0; y <= iy1; y++) {
    for (let x = ix0; x <= ix1; x++) {
      const i = y * W + x;
      const v = lum[i];
      sum += v; n += 1;
      if (v >= 235) sat += 1;
      if (v <= 38) dark += 1;
      if (x + 1 <= ix1) { grad += Math.abs(lum[i + 1] - v); gn += 1; }
      if (y + 1 <= iy1) { grad += Math.abs(lum[i + W] - v); gn += 1; }
    }
  }
  return {
    n,
    mean: n ? sum / n : 0,
    satFrac: n ? sat / n : 0,
    darkFrac: n ? dark / n : 0,
    grad: gn ? grad / gn : 0,
    w: ix1 - ix0 + 1,
    h: iy1 - iy0 + 1,
  };
}

function boxAround(points, padX, padY) {
  let minX = 1, maxX = 0, minY = 1, maxY = 0;
  for (const p of points) {
    if (!p) continue;
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  const dx = (maxX - minX) * padX;
  const dy = (maxY - minY) * padY;
  return { x0: minX - dx, y0: minY - dy, x1: maxX + dx, y1: maxY + dy };
}

/**
 * 分析一帧降采样 RGBA 图像与对应人脸关键点。
 * @param {{data:Uint8ClampedArray|Uint8Array, width:number, height:number}} image
 * @param {Array<{x:number,y:number}>} [landmarks] 归一化 0..1 关键点（缺省时只计算全局画质）
 * @returns {{score:number, brightness:number, contrast:number, sharpness:number, glare:boolean, glareFrac:number, occlusion:boolean, faceTooSmall:boolean, faceSize:{w:number,h:number}, mouthGrad:number, cheekGrad:number}}
 */
export function analyzeFrameQuality(image, landmarks) {
  const { data, width: W, height: H } = image || {};
  const n = W * H;
  const lum = new Float32Array(n);
  let sum = 0, sum2 = 0;
  for (let i = 0; i < n; i++) {
    const y = lumAt(data, i);
    lum[i] = y;
    sum += y;
    sum2 += y * y;
  }
  const mean = sum / n;
  const variance = Math.max(0, sum2 / n - mean * mean);
  let grad = 0, count = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (x + 1 < W) { grad += Math.abs(lum[i + 1] - lum[i]); count += 1; }
      if (y + 1 < H) { grad += Math.abs(lum[i + W] - lum[i]); count += 1; }
    }
  }
  const brightness = clamp01(1 - Math.abs(mean - 128) / 110);
  const contrast = clamp01(Math.sqrt(variance) / 52);
  const sharpness = clamp01((grad / Math.max(1, count)) / 22);
  let score = clamp01(0.4 * brightness + 0.25 * contrast + 0.35 * sharpness);
  const out = {
    score, brightness, contrast, sharpness,
    glare: false, glareFrac: 0, occlusion: false, faceTooSmall: false,
    faceSize: { w: 0, h: 0 }, mouthGrad: 0, cheekGrad: 0,
  };
  if (!landmarks || landmarks.length < 400) return out;

  // 人脸包围盒（占画面比例）
  const face = boxAround(landmarks, 0, 0);
  const fw = Math.max(0, face.x1 - face.x0);
  const fh = Math.max(0, face.y1 - face.y0);
  out.faceSize = { w: Number(fw.toFixed(3)), h: Number(fh.toFixed(3)) };
  out.faceTooSmall = fh < 0.22 || fw < 0.16;

  // 眼周区域（镜片反光）：以两眼外/内角中点为中心，按眼距放大
  const eyeBox = (e) => {
    const a = landmarks[e.outer], b = landmarks[e.inner];
    if (!a || !b) return null;
    const cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
    const d = Math.hypot(a.x - b.x, a.y - b.y) || 0.05;
    return { x0: cx - d * 0.95, y0: cy - d * 0.8, x1: cx + d * 0.95, y1: cy + d * 0.8 };
  };
  const boxStat = (b) => (b ? regionStats(lum, W, H, b.x0, b.y0, b.x1, b.y1) : null);

  // 面颊参考区：眼外角与同侧嘴角的中点
  const cheekBox = (eyeOuter, mouthCorner) => {
    const a = landmarks[eyeOuter], m = landmarks[mouthCorner];
    if (!a || !m) return null;
    const cx = (a.x + m.x) / 2, cy = (a.y + m.y) / 2;
    const hw = Math.max(0.022, fw * 0.10), hh = Math.max(0.02, fh * 0.10);
    return { x0: cx - hw, y0: cy - hh, x1: cx + hw, y1: cy + hh };
  };
  const cL = boxStat(cheekBox(EYE_L.outer, MOUTH_CORNER_L));
  const cR = boxStat(cheekBox(EYE_R.outer, MOUTH_CORNER_R));
  const cheekList = [cL, cR].filter(Boolean);
  const cheekMean = cheekList.length ? cheekList.reduce((a, s) => a + s.mean, 0) / cheekList.length : mean;
  const cheekGrad = cheekList.length ? cheekList.reduce((a, s) => a + s.grad, 0) / cheekList.length : grad / Math.max(1, count);

  // 眼镜反光：眼周高亮像素占比，或眼周比面颊明显更亮且已有高光
  const eL = boxStat(eyeBox(EYE_L));
  const eR = boxStat(eyeBox(EYE_R));
  const eyeStats = [eL, eR].filter(Boolean);
  const eyeSat = eyeStats.length ? Math.max(...eyeStats.map((s) => s.satFrac)) : 0;
  const eyeBright = eyeStats.length ? Math.max(...eyeStats.map((s) => s.mean)) : 0;
  const relBright = eyeBright - cheekMean;
  out.glareFrac = Number(eyeSat.toFixed(3));
  out.glare = eyeSat > 0.22 || (eyeSat > 0.12 && relBright > 42);
  // 过曝画面（整体高亮占比过高）同样按反光降级
  const globalSat = regionStats(lum, W, H, 0, 0, 1, 1).satFrac;
  if (globalSat > 0.35 && brightness < 0.45) out.glare = true;

  // 口鼻遮挡：口周区域关键点包围盒；纹理显著低于面颊（且画面本身不模糊）或异常发暗
  const mouthPts = MOUTH_IDX.map((i) => landmarks[i]).filter(Boolean);
  const mBox = mouthPts.length >= 8 ? boxAround(mouthPts, 0.35, 0.45) : null;
  const mouth = boxStat(mBox);
  if (mouth) {
    out.mouthGrad = Number(mouth.grad.toFixed(2));
    out.cheekGrad = Number(cheekGrad.toFixed(2));
    const flat = sharpness > 0.32 && mouth.n >= 12 && mouth.grad < cheekGrad * 0.48 && mouth.grad < 6.5;
    const dark = mouth.mean < 42 && cheekMean > 60 && mouth.darkFrac > 0.55;
    out.occlusion = flat || dark;
  }

  // 画质总分扣除问题项（仍保留 0-1 范围；用于 quality 伪迹与提示）
  score = clamp01(score - (out.glare ? 0.32 : 0) - (out.occlusion ? 0.32 : 0) - (out.faceTooSmall ? 0.12 : 0));
  out.score = Number(score.toFixed(4));
  return out;
}

/** 质量问题的提示文案（EXT-F-02：可选 lang='en' 输出英文，默认中文） */
export function qualityIssueMessages(issues, lang = 'zh') {
  const msgs = [];
  if (!issues) return msgs;
  const en = lang === 'en';
  if (issues.glare) msgs.push(en ? 'Lens glare or overexposure detected: adjust the angle and avoid strong light hitting the camera' : '检测到镜片反光或画面过曝：请调整角度、避免强光直射镜头');
  if (issues.occlusion) msgs.push(en ? 'Mouth/nose or lower face may be occluded: remove the mask or move the obstruction' : '口鼻/下半脸可能被遮挡：请取下口罩或移开遮挡物');
  if (issues.faceTooSmall) msgs.push(en ? 'Your face is too small in the frame: move closer to the camera' : '人脸在画面中偏小：请靠近镜头');
  return msgs;
}
