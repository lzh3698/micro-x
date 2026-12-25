/**
 * au.js — 面部动作单元（Action Unit）映射层
 *
 * MediaPipe FaceLandmarker 输出 52 组混合形状（blendshapes，近似 ARKit 命名）与
 * 478 个三维面部关键点。本模块把它们换算成可解释的 AU 强度（0–1）、
 * 左右不对称度、视线偏移与头部姿态。
 *
 * 说明：blendshape → AU 是工程近似，并非 FACS 官方编码。
 */

import { computeGeometryFeatures } from './geometry.js';

// 非有限输入（NaN/±Infinity/非数值）按 0 处理：零静默错误契约下不向后续统计传播 NaN
export const clamp01 = (v) => {
  const x = Number(v);
  return Number.isFinite(x) ? (x < 0 ? 0 : x > 1 ? 1 : x) : 0;
};
export const avg = (arr) => (arr.length ? arr.reduce((s, v) => s + (Number.isFinite(Number(v)) ? Number(v) : 0), 0) / arr.length : 0);

/** AU 定义表：UI 展示与心理学层共用 */
export const AU_DEFS = [
  { key: 'AU1',  name: '内眉上扬', en: 'Inner Brow Raiser',    bs: ['browInnerUp'],                                  anchors: [105, 334, 66, 296], trigger: true },
  { key: 'AU2',  name: '外眉上扬', en: 'Outer Brow Raiser',    bs: ['browOuterUpLeft', 'browOuterUpRight'],          anchors: [70, 300, 63, 293], trigger: true },
  { key: 'AU4',  name: '眉间下压', en: 'Brow Lowerer',         bs: ['browDownLeft', 'browDownRight'],                anchors: [107, 336, 168],     trigger: true },
  { key: 'AU5',  name: '上睑提肌', en: 'Upper Lid Raiser',     bs: ['eyeWideLeft', 'eyeWideRight'],                  anchors: [159, 386, 145, 374], trigger: true },
  { key: 'AU6',  name: '颧部收紧', en: 'Cheek Raiser',         bs: ['cheekSquintLeft', 'cheekSquintRight'],          anchors: [205, 425, 50, 280], trigger: true },
  { key: 'AU7',  name: '眼睑收紧', en: 'Lid Tightener',        bs: ['eyeSquintLeft', 'eyeSquintRight'],              anchors: [159, 386, 145, 374], trigger: true },
  { key: 'AU9',  name: '鼻梁皱起', en: 'Nose Wrinkler',        bs: ['noseSneerLeft', 'noseSneerRight'],              anchors: [2, 98, 327, 129],   trigger: true },
  { key: 'AU10', name: '上唇上提', en: 'Upper Lip Raiser',     bs: ['mouthUpperUpLeft', 'mouthUpperUpRight'],        anchors: [13, 312, 82, 87],   trigger: true },
  { key: 'AU12', name: '嘴角上扬', en: 'Lip Corner Puller',    bs: ['mouthSmileLeft', 'mouthSmileRight'],            anchors: [61, 291, 205, 425], trigger: true },
  { key: 'AU14', name: '酒窝收紧', en: 'Dimpler',              bs: ['mouthDimpleLeft', 'mouthDimpleRight'],          anchors: [61, 291, 205, 425], trigger: true },
  { key: 'AU15', name: '嘴角下压', en: 'Lip Corner Depressor', bs: ['mouthFrownLeft', 'mouthFrownRight'],            anchors: [61, 291, 84, 314],  trigger: true },
  { key: 'AU17', name: '下巴上提', en: 'Chin Raiser',          bs: ['mouthShrugLower'],                              anchors: [152, 175, 199],     trigger: true },
  { key: 'AU20', name: '嘴唇拉伸', en: 'Lip Stretcher',        bs: ['mouthStretchLeft', 'mouthStretchRight'],        anchors: [61, 291, 13, 14],   trigger: true },
  { key: 'AU23', name: '嘴唇收紧', en: 'Lip Tightener',        bs: ['mouthPressLeft', 'mouthPressRight'],            anchors: [13, 14, 61, 291],   trigger: true },
  { key: 'AU25', name: '双唇分开', en: 'Lips Part',            bs: [],                                              anchors: [13, 14, 61, 291],   trigger: false },
  { key: 'AU26', name: '下颌下垂', en: 'Jaw Drop',             bs: ['jawOpen'],                                     anchors: [152, 13, 14],       trigger: false },
];

export const AU_KEYS = AU_DEFS.map((d) => d.key);
export const TRIGGER_AUS = AU_DEFS.filter((d) => d.trigger).map((d) => d.key);

/** 左右成对的 blending shape */
const PAIRS = {
  AU2: ['browOuterUpLeft', 'browOuterUpRight'],
  AU4: ['browDownLeft', 'browDownRight'],
  AU5: ['eyeWideLeft', 'eyeWideRight'],
  AU6: ['cheekSquintLeft', 'cheekSquintRight'],
  AU7: ['eyeSquintLeft', 'eyeSquintRight'],
  AU9: ['noseSneerLeft', 'noseSneerRight'],
  AU10: ['mouthUpperUpLeft', 'mouthUpperUpRight'],
  AU12: ['mouthSmileLeft', 'mouthSmileRight'],
  AU14: ['mouthDimpleLeft', 'mouthDimpleRight'],
  AU15: ['mouthFrownLeft', 'mouthFrownRight'],
  AU20: ['mouthStretchLeft', 'mouthStretchRight'],
  AU23: ['mouthPressLeft', 'mouthPressRight'],
};

/**
 * 归一化关键点距离。
 * MediaPipe 的 x 按宽归一化、y 按高归一化；比较纵向与横向距离时必须把 y 乘 H/W。
 * yScale 默认 9/16（16:9 视频），调用方应传入实际 frameSize。
 */
const dist = (a, b, yScale = 9 / 16) => Math.hypot(a.x - b.x, (a.y - b.y) * yScale);

function irisOffset(lm, irisIdx, outer, inner, top, bottom) {
  let cx = 0, cy = 0;
  for (const i of irisIdx) { cx += lm[i].x; cy += lm[i].y; }
  cx /= irisIdx.length; cy /= irisIdx.length;
  const midX = (lm[outer].x + lm[inner].x) / 2;
  const halfW = Math.abs(lm[outer].x - lm[inner].x) / 2 + 1e-5;
  const midY = (lm[top].y + lm[bottom].y) / 2;
  const halfH = Math.abs(lm[bottom].y - lm[top].y) / 2 + 1e-5;
  return { x: (cx - midX) / halfW, y: (cy - midY) / halfH };
}

function headPoseFromLandmarksSafe(lm) {
  return lm && lm[1] && lm[234] && lm[454] && lm[152] && lm[33] && lm[263] ? headPoseFromLandmarks(lm) : null;
}

function headPoseFromMatrix(data) {
  if (!data || data.length < 11) return null;
  // MediaPipe MatrixData 是 column-major：data[col * 4 + row]
  const r00 = data[0], r10 = data[1], r20 = data[2];
  const r21 = data[6], r22 = data[10];
  // 标准 ZYX 分解：yaw 绕 Y、pitch 绕 X、roll 绕 Z
  const yaw = Math.atan2(-r20, Math.hypot(r21, r22));
  const pitch = Math.atan2(r21, r22);
  const roll = Math.atan2(r10, r00);
  const deg = 180 / Math.PI;
  // 符号方向取决于 MediaPipe 相机坐标系；如现场左右/上下相反，在此统一取负
  return { yaw: yaw * deg, pitch: pitch * deg, roll: roll * deg };
}

function headPoseFromLandmarks(lm) {
  const nose = lm[1], left = lm[234], right = lm[454], chin = lm[152];
  const midX = (left.x + right.x) / 2;
  const halfW = Math.abs(right.x - left.x) / 2 + 1e-5;
  const eyeMidY = (lm[33].y + lm[263].y) / 2;
  const eyeToChin = Math.abs(chin.y - eyeMidY) + 1e-5;
  const yaw = ((nose.x - midX) / halfW) * 48;
  const pitch = ((nose.y - (eyeMidY + eyeToChin * 0.45)) / eyeToChin) * 70;
  return { yaw, pitch, roll: 0 };
}

/**
 * 从一帧检测结果计算 AU 与上下文指标。
 * @param {Array} landmarks 归一化关键点数组（478 个）
 * @param {Array} blendshapes [{categoryName, score}]
 * @param {number[]|null} matrix 4x4 列主序矩阵
 * @param {{width:number,height:number}} [frameSize]
 * @returns {{
 *   au: Object<string, number>,
 *   asym: Object<string, number>,
 *   gaze: {x:number, y:number},
 *   eyesClosed: number,
 *   head: {yaw:number, pitch:number, roll:number},
 *   quality: number
 * }} AU 强度（0-1）、左右不对称（左-右）、视线、闭眼度、头姿（度）与画面可用度
 */
export function computeAU(landmarks, blendshapes, matrix, frameSize) {
  const bs = Object.create(null);
  if (Array.isArray(blendshapes)) {
    for (const c of blendshapes) {
      if (!c || typeof c !== 'object') continue;
      const name = typeof c.categoryName === 'string' ? c.categoryName : '';
      const score = Number(c.score);
      if (name && Number.isFinite(score)) bs[name] = score;
    }
  }
  // 关键点消毒：任一点坐标非有限则置 null；后续按需检查，避免 NaN/Infinity 污染 AU/视线/头姿/质量
  const safeLm = Array.isArray(landmarks)
    ? landmarks.map((p) => {
      if (!p || typeof p !== 'object') return null;
      const x = Number(p.x), y = Number(p.y);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
      const z = Number(p.z);
      return { x, y, z: Number.isFinite(z) ? z : 0 };
    })
    : null;
  const lmOk = (i) => !!(safeLm && safeLm[i]);

  const get = (k) => {
    const v = Number(bs[k]);
    return Number.isFinite(v) ? (v < 0 ? 0 : v > 1 ? 1 : v) : 0;
  };
  const pairAvg = (p) => (get(p[0]) + get(p[1])) / 2;
  const rawHead = (matrix ? headPoseFromMatrix(matrix) : null) || (safeLm ? headPoseFromLandmarksSafe(safeLm) : null) || { yaw: 0, pitch: 0, roll: 0 };
  const head = {
    yaw: Number.isFinite(rawHead.yaw) ? rawHead.yaw : 0,
    pitch: Number.isFinite(rawHead.pitch) ? rawHead.pitch : 0,
    roll: Number.isFinite(rawHead.roll) ? rawHead.roll : 0,
  };

  const au = Object.create(null);
  au.AU1 = clamp01(get('browInnerUp'));
  au.AU2 = clamp01(pairAvg(PAIRS.AU2));
  au.AU4 = clamp01(pairAvg(PAIRS.AU4));
  au.AU5 = clamp01(pairAvg(PAIRS.AU5));
  au.AU6 = clamp01(pairAvg(PAIRS.AU6));
  au.AU7 = clamp01(pairAvg(PAIRS.AU7));
  au.AU9 = clamp01(pairAvg(PAIRS.AU9));
  au.AU10 = clamp01(pairAvg(PAIRS.AU10));
  au.AU12 = clamp01(pairAvg(PAIRS.AU12));
  au.AU14 = clamp01(pairAvg(PAIRS.AU14));
  au.AU15 = clamp01(pairAvg(PAIRS.AU15));
  au.AU20 = clamp01(pairAvg(PAIRS.AU20));
  au.AU23 = clamp01(pairAvg(PAIRS.AU23));

  // ALG-12：下巴上提主要对应下唇/下巴上推（mouthShrugLower）；
  // mouthShrugUpper 更多反映上唇/鼻翼运动，混入会削弱 AU17 的动作特异性，故不再计入。
  au.AU17 = clamp01(get('mouthShrugLower'));

  // 下颌 / 双唇：blendshape + 几何双重校正（避免说话时误触发）
  const jaw = clamp01(get('jawOpen'));
  const aspect = frameSize && frameSize.width > 0 && frameSize.height > 0
    ? frameSize.width / frameSize.height
    : 16 / 9;
  const yScale = 1 / aspect; // H / W
  let lipsRatio = 0;
  if (lmOk(13) && lmOk(14) && lmOk(61) && lmOk(291)) {
    // 2D 唇缝（保留作为兜底）
    const open2d = dist(safeLm[13], safeLm[14], yScale);
    const width2d = dist(safeLm[61], safeLm[291], yScale) + 1e-5;
    const ratio2d = open2d / width2d;
    // ALG-11：结合 3D 关键点（z 与 x 同量纲，按宽高比换算到与 y 相同尺度），
    // 并按头姿 yaw/pitch 的余弦做透视压缩补偿；侧脸/俯仰时 2D 距离被压扁的问题得到缓解。
    const p3 = (a, b) => Math.hypot((a.x - b.x) * aspect, a.y - b.y, ((a.z || 0) - (b.z || 0)) * aspect);
    const hasZ = Number.isFinite(safeLm[13].z) && Number.isFinite(safeLm[14].z);
    let ratio3d = ratio2d;
    if (hasZ) {
      const open3d = p3(safeLm[13], safeLm[14]);
      const width3d = p3(safeLm[61], safeLm[291]) + 1e-5;
      ratio3d = open3d / width3d;
    }
    const yawRad = ((head.yaw || 0) * Math.PI) / 180;
    const pitchRad = ((head.pitch || 0) * Math.PI) / 180;
    const poseComp = Math.max(0.55, Math.cos(yawRad) * Math.cos(pitchRad));
    lipsRatio = ((ratio2d + ratio3d) / 2) / poseComp;
    if (!Number.isFinite(lipsRatio)) lipsRatio = 0;
  }
  au.AU25 = clamp01((lipsRatio - 0.035) / 0.2);
  au.AU26 = clamp01(jaw * 0.85 + au.AU25 * 0.15);

  // 左右不对称（用于轻蔑 / 单侧微笑识别）
  const asym = Object.create(null);
  asym.AU12 = get('mouthSmileLeft') - get('mouthSmileRight');
  asym.AU14 = get('mouthDimpleLeft') - get('mouthDimpleRight');
  asym.AU4  = get('browDownLeft') - get('browDownRight');
  asym.AU7  = get('eyeSquintLeft') - get('eyeSquintRight');
  asym.AU2  = get('browOuterUpLeft') - get('browOuterUpRight');
  // ALG-13：不对称也覆盖单侧嘴角下压 / 鼻翼 / 上唇 / 嘴唇拉伸
  asym.AU15 = get('mouthFrownLeft') - get('mouthFrownRight');
  asym.AU9  = get('noseSneerLeft') - get('noseSneerRight');
  asym.AU10 = get('mouthUpperUpLeft') - get('mouthUpperUpRight');
  asym.AU20 = get('mouthStretchLeft') - get('mouthStretchRight');
  asym.AU6  = get('cheekSquintLeft') - get('cheekSquintRight');

  // 视线
  let gaze = { x: 0, y: 0 };
  let eyesClosed = clamp01((get('eyeBlinkLeft') + get('eyeBlinkRight')) / 2);
  const irisIdx = [468, 469, 470, 471, 472, 473, 474, 475, 476, 477, 33, 133, 159, 145, 263, 362, 386, 374];
  if (safeLm && safeLm.length >= 478 && irisIdx.every(lmOk)) {
    const l = irisOffset(safeLm, [468, 469, 470, 471, 472], 33, 133, 159, 145);
    const r = irisOffset(safeLm, [473, 474, 475, 476, 477], 263, 362, 386, 374);
    const gx = (l.x + r.x) / 2, gy = (l.y + r.y) / 2;
    if (Number.isFinite(gx) && Number.isFinite(gy)) gaze = { x: gx, y: gy };
  }

  // 画面可用度（几何部分；像素级光照/对比度/清晰度由 main.js 的图像质量采样合并，ALG-14）
  let quality = 1;
  if (safeLm) {
    let minX = 1, maxX = 0, minY = 1, maxY = 0;
    for (const p of safeLm) {
      if (!p) continue;
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    const w = maxX - minX;
    const h = maxY - minY;
    const sizeScore = Math.min(1, w / 0.26);
    // ALG-15：头姿三轴加权（yaw 对关键点影响最大，roll 次之；修正轴序后重新校准权重）
    const poseScore = Math.max(0, 1 - (Math.abs(head.yaw) + Math.abs(head.pitch) + 0.6 * Math.abs(head.roll)) / 80);
    quality = clamp01(0.35 + 0.45 * sizeScore + 0.2 * poseScore);
    if (frameSize && frameSize.width) {
      const covered = (w * frameSize.width * h * frameSize.height) / (frameSize.width * frameSize.height);
      if (covered < 0.03) quality *= 0.75;
    }
  }

  // ACC-16：保留左右通道原始值，供检测层左右独立通道使用（au 仍为双侧平均，保持兼容）
  const sides = Object.create(null);
  for (const key in PAIRS) {
    const pair = PAIRS[key];
    sides[key] = { left: clamp01(get(pair[0])), right: clamp01(get(pair[1])) };
  }

  // ACC-03/19：独立关键点几何特征（未校准时仅作为证据导出，不直接改变 AU）
  const geometry = computeGeometryFeatures(safeLm, head, frameSize);

  return { au, asym, sides, geometry, gaze, eyesClosed, head, quality };
}

/** 便于 UI 显示的标签（EXT-F-02：可选 lang='en' 输出英文 AU 名称） */
export function auLabel(key, lang = 'zh') {
  const d = AU_DEFS.find((x) => x.key === key);
  if (!d) return key;
  return `${key} ${lang === 'en' ? d.en : d.name}`;
}
