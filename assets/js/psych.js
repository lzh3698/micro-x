/**
 * psych.js — 情绪解码与心理活动推断
 *
 * 两层结构：
 *  · decodeEmotions：AU 向量 → 8 类基本/社交情绪强度（原型匹配，非概率）
 *  · buildReading：微表情（泄漏）与表层表情（社会面具）的对比 → 文字判读
 *
 * 所有规则都是可解释的启发式，输出的是"行为线索"，不是诊断结论。
 */

import { auLabel } from './au.js';
import { METRIC_WEIGHTS, COACTIVATION_PAIRS } from './config.js';
import { relativeAsym } from './asym.js';
import { confidenceLevel } from './reliability.js';
import { getLang } from './i18n.js';
import { pluginEmotionPrototypes } from './plugins.js';

// 非有限输入按 0/下界处理，避免 NaN/Infinity 进入情绪行、指标或判读（零静默错误契约）
const clamp01 = (v) => {
  const x = Number(v);
  return Number.isFinite(x) ? (x < 0 ? 0 : x > 1 ? 1 : x) : 0;
};
const clamp = (v, a, b) => {
  const x = Number(v);
  if (!Number.isFinite(x)) return Number.isNaN(x) ? a : (x > 0 ? b : a);
  return x < a ? a : x > b ? b : x;
};

// glyph：与颜色无关的形状编码，色弱/灰度环境下仍可区分不同情绪（UI-11）
export const EMOTIONS = [
  { key: 'joy',      label: '愉悦', labelEn: 'Joy',      short: '愉悦', glyph: '●', color: '#ffd166', proto: { AU6: 0.9,  AU12: 1.0, AU25: 0.3 } },
  { key: 'sadness',  label: '悲伤', labelEn: 'Sadness',  short: '悲伤', glyph: '▼', color: '#6aa8ff', proto: { AU1: 0.8,  AU4: 0.45, AU15: 0.95, AU17: 0.35 } },
  { key: 'anger',    label: '愤怒', labelEn: 'Anger',    short: '愤怒', glyph: '▲', color: '#ff5d6c', proto: { AU4: 0.95, AU5: 0.45, AU7: 0.8,  AU23: 0.65, AU17: 0.3 } },
  { key: 'fear',     label: '恐惧', labelEn: 'Fear',     short: '恐惧', glyph: '◆', color: '#b48cff', proto: { AU1: 0.7,  AU2: 0.55, AU4: 0.4,  AU5: 0.85, AU7: 0.7, AU20: 0.6, AU25: 0.5 } },
  { key: 'surprise', label: '惊讶', labelEn: 'Surprise', short: '惊讶', glyph: '✦', color: '#35e6d0', proto: { AU1: 0.65, AU2: 0.85, AU5: 0.95, AU25: 0.7, AU26: 0.8 } },
  { key: 'disgust',  label: '厌恶', labelEn: 'Disgust',  short: '厌恶', glyph: '■', color: '#a6d95c', proto: { AU9: 0.95, AU10: 0.75, AU17: 0.5, AU4: 0.35 } },
  { key: 'contempt', label: '轻蔑', labelEn: 'Contempt', short: '轻蔑', glyph: '◐', color: '#ff9f5a', proto: { AU12: 0.5, AU14: 0.9, AU17: 0.35, AU4: 0.25 } },
  { key: 'anxiety',  label: '焦虑', labelEn: 'Anxiety',  short: '焦虑', glyph: '◈', color: '#ff8fb8', proto: { AU1: 0.65, AU2: 0.5, AU4: 0.55, AU5: 0.55, AU20: 0.45, AU23: 0.5 } },
];

export const EMOTION_MAP = Object.fromEntries(EMOTIONS.map((e) => [e.key, e]));

export const NEUTRAL = { key: 'neutral', label: '平静', labelEn: 'Neutral', short: '平静', color: '#7c8aa5', score: 0 };

/**
 * EXT-E-10：内置情绪原型 + 插件注册的自定义原型（经校验后追加，保持内置 8 类在前）。
 * 插件原型必须提供唯一 key 与非空 proto（至少一个有限正权重 AU）；与内置/先前插件冲突的条目被忽略。
 */
export function getEmotionCatalog() {
  const out = [...EMOTIONS];
  const seen = new Set(EMOTIONS.map((e) => e.key));
  let extras = [];
  try { extras = pluginEmotionPrototypes() || []; } catch { extras = []; }
  for (const raw of extras) {
    const key = String(raw?.key || '').trim();
    if (!key || key === 'neutral' || seen.has(key)) continue;
    const weights = {};
    let hasWeight = false;
    for (const [auKey, w] of Object.entries(raw.proto || {})) {
      if (!/^AU\d+$/.test(auKey)) continue;
      const n = Number(w);
      if (!Number.isFinite(n) || n <= 0) continue;
      weights[auKey] = n;
      hasWeight = true;
    }
    if (!hasWeight) continue;
    const label = String(raw.label || raw.labelEn || key).trim() || key;
    const labelEn = String(raw.labelEn || label).trim() || label;
    seen.add(key);
    out.push({
      key,
      label,
      labelEn,
      short: String(raw.short || label).trim() || label,
      glyph: String(raw.glyph || '◆'),
      color: String(raw.color || '#9aa7bd'),
      proto: weights,
      plugin: true,
    });
  }
  return out;
}

/** EXT-F-02：按语言返回情绪显示名（对象需含 labelEn，未提供时回退中文 label） */
export function localizedEmotionLabel(emotion, lang = 'zh') {
  if (!emotion) return '';
  return lang === 'en' ? (emotion.labelEn || emotion.label || '') : (emotion.label || '');
}
/** EXT-F-02：把事件/统计中按中文标签保存的情绪名映射到目标语言（未知标签原样返回） */
export function localizedEmotionByLabel(label, lang = 'zh') {
  if (!label) return '';
  if (lang !== 'en') return label;
  const catalog = getEmotionCatalog();
  const hit = catalog.find((e) => e.label === label) || catalog.find((e) => e.labelEn === label) || (label === NEUTRAL.label ? NEUTRAL : null);
  return hit ? localizedEmotionLabel(hit, 'en') : label;
}

/** AU 证据（按强度排序） */
export function auEvidence(au, limit = 3) {
  return Object.entries(au || {})
    .filter(([k, v]) => k.startsWith('AU') && v > 0.05)
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([k, v]) => ({ key: k, value: v }));
}

/**
 * AU → 情绪强度。
 * @param {Object} au AU 强度表
 * @param {Object} [asym] 左右不对称量
 * @returns {{rows:Array, top:Object, max:number, neutral:boolean}}
 */
/**
 * ACC-08：共激活冗余去重。对高度相关的 AU 对（AU6↔AU7、AU12↔AU14、AU25↔AU26），
 * 当两者同时活跃时各自减去 overlap × redundancy × 0.5 的重复量，避免同一动作被重复计分。
 * @returns {{au:Object, applied:Array<{pair:string, overlap:number, cut:number}>}}
 */
export function dedupeCoactivation(au) {
  const src = au && typeof au === 'object' ? au : {};
  const out = {};
  // 输入 AU 消毒为有限 [0,1]：Infinity/NaN/字符串/越界值不会产生 Infinity-Infinity=NaN 并污染情绪行
  for (const k of Object.keys(src)) {
    const x = Number(src[k]);
    if (Number.isFinite(x)) out[k] = x < 0 ? 0 : x > 1 ? 1 : x;
  }
  const applied = [];
  for (const pair of COACTIVATION_PAIRS) {
    const [a, b] = pair.keys;
    const va = Number(out[a]) || 0;
    const vb = Number(out[b]) || 0;
    const overlap = Math.min(va, vb);
    if (overlap <= 0.04) continue;
    const cut = overlap * pair.redundancy * 0.5;
    out[a] = Math.max(0, va - cut);
    out[b] = Math.max(0, vb - cut);
    applied.push({ pair: `${a}~${b}`, label: pair.label, overlap: Number(overlap.toFixed(3)), cut: Number(cut.toFixed(3)) });
  }
  return { au: out, applied };
}

export function decodeEmotions(au, asym = {}) {
  // 对抗输入防护：au/asym 允许 null/非对象输入（asym=null 时按空对象处理；AU 在 dedupeCoactivation 中消毒）
  asym = asym && typeof asym === 'object' ? asym : {};
  // ACC-13/ACC-17：解析真实笑容被误判为轻蔑/厌恶/平静的规则层修复
  //  - 轻蔑：改为“不成比例的相对不对称”才计入，对称笑/轻微左右差不再触发
  //  - 愉悦：缺 AU6 改为平滑降权，闭口/社交微笑不再被腰斩到中性线以下
  //  - 厌恶：高 AU12/AU14（正在笑）时施加负证据抑制；缺少核心 AU 时惩罚单 AU 抢答
  // ACC-08：先对共激活冗余对去重，再进行原型匹配与规则判定
  const deduped = dedupeCoactivation(au);
  const ad = deduped.au;
  const smileMask = Math.max(ad.AU12 || 0, ad.AU14 || 0);
  // EXT-E-10：内置 8 类 + 插件注册的自定义情绪原型（插件原型仅走通用原型匹配，不套用内置规则）
  const catalog = getEmotionCatalog();
  const rows = catalog.map((e) => {
    let num = 0;
    let norm = 0;
    let totalW = 0;
    let activeW = 0;
    for (const k in e.proto) {
      const w = e.proto[k];
      const raw = ad[k] || 0;
      totalW += w;
      if (raw > 0.08) activeW += w;
      num += w * Math.max(0, raw - 0.04);
      norm += w * w;
    }
    // ALG-08：用 L2 范数（sqrt(Σw²)）替代 Σw 归一化，等价于非负向量余弦相似度的分子，
    // 避免“AU 数量多/权重和大的原型”（愤怒 5 AU、恐惧 7 AU）被系统性压低，
    // 也避免轻蔑/愉悦因权重和只有 2.0 左右而被系统性抬高。
    let score = norm > 0 ? num / Math.sqrt(norm) : 0;

    if (e.key === 'disgust') {
      // 缺失惩罚：厌恶需要鼻梁皱起（AU9）与上唇上提（AU10）共同支持，单 AU10 不抢答
      const coverage = totalW > 0 ? activeW / totalW : 0;
      score *= 0.6 + 0.4 * coverage;
      if ((ad.AU9 || 0) < 0.08 && (ad.AU4 || 0) < 0.08) score *= 0.35;
      // 负证据：嘴角明显上扬（正在笑，如露齿笑）时抑制厌恶
      if (smileMask > 0.25 && smileMask > (ad.AU9 || 0) * 0.8) score *= 0.35;
    } else if (e.key === 'fear' || e.key === 'sadness' || e.key === 'anxiety') {
      const coverage = totalW > 0 ? activeW / totalW : 0;
      score *= 0.7 + 0.3 * coverage;
    }

    if (e.key === 'contempt') {
      // ACC-16：相对不对称 |L-R| / (L+R + ε)，L+R ≈ 2×AU 均值；低于 0.30 视为正常左右差
      const rel12 = relativeAsym(asym.AU12, ad.AU12 || 0);
      const rel14 = relativeAsym(asym.AU14, ad.AU14 || 0);
      const relMax = Math.max(rel12, rel14);
      const gate = clamp01((relMax - 0.3) / 0.3);
      const asymAbs = Math.abs(asym.AU12 || 0) + Math.abs(asym.AU14 || 0) * 0.8;
      const asymTerm = Math.min(1, gate * asymAbs * 1.4);
      score = score * 0.7 + asymTerm * 0.45;
      // 负证据：颧部明显收紧（AU6 高）伴随嘴角上扬时，更像真实/社交笑而非轻蔑
      if ((ad.AU6 || 0) > 0.3 && smileMask > 0.3) score *= 0.6;
      // ACC-13（第五十一批压力回归）：轻蔑以“不成比例的相对不对称”为必要条件。
      // 对称/近对称的嘴角上扬 + 酒窝/提唇（尤其 AU6 较低的社交笑）不能仅凭原始 AU 组合压过愉悦。
      score *= 0.15 + 0.85 * gate;
    }
    if (e.key === 'joy') {
      // 平滑的“眼周参与”权重：完全无 AU6 时约 0.82 折，不再直接腰斩；闭口笑仍归愉悦/社交微笑
      const a12 = ad.AU12 || 0;
      const a6 = ad.AU6 || 0;
      if (a12 > 0.1) {
        const cheek = 0.82 + 0.18 * clamp01(a6 / 0.12);
        score *= cheek;
      }
    }

    return { key: e.key, label: e.label, labelEn: e.labelEn, short: e.short, color: e.color, score: clamp01(score * 1.18) };
  }).sort((a, b) => b.score - a.score);

  const max = rows[0] ? rows[0].score : 0;
  // ACC-17：低于 0.075 拒识为平静；前两名过于接近时标记 ambiguous，提示难以区分而非硬下结论
  if (max < 0.075) {
    return {
      rows,
      top: { ...NEUTRAL, score: clamp01(1 - max * 5) },
      max,
      neutral: true,
      ambiguous: false,
      margin: max,
      coactivation: deduped.applied,
    };
  }
  const second = rows[1] ? rows[1].score : 0;
  const margin = max - second;
  return {
    rows,
    top: rows[0],
    max,
    neutral: false,
    ambiguous: margin < 0.03,
    margin,
    coactivation: deduped.applied,
  };
}

/* ------------------------------------------------------------------
   表里一致性
------------------------------------------------------------------ */
/** 把两组 rows 对齐到同一组 key（含插件原型行），避免内置/插件或不同模型类别数不一致 */
function emotionVecs(aRows, bRows) {
  const keys = [...new Set([...aRows, ...bRows].map((r) => r.key))];
  const vec = (rows) => keys.map((k) => {
    const hit = rows.find((r) => r.key === k);
    return hit && Number.isFinite(hit.score) ? hit.score : 0;
  });
  return [vec(aRows), vec(bRows)];
}

export function incongruenceBetween(a, b, leakStrength = 1) {
  if (!a || !b || !a.rows || !b.rows) return 0;
  const [va, vb] = emotionVecs(a.rows, b.rows);
  const na = Math.hypot(...va);
  const nb = Math.hypot(...vb);
  if (na < 0.04) return 0;
  if (nb < 0.05) {
    // 表层接近中性，而内在有泄漏 → 典型掩饰
    return clamp01(na * 0.95) * clamp(0.5 + leakStrength * 0.8, 0.5, 1);
  }
  let dot = 0;
  for (let i = 0; i < va.length; i++) dot += va[i] * vb[i];
  const cos = dot / (na * nb);
  return clamp01(((1 - cos) / 1.15) * (0.5 + 0.5 * Math.min(1, na * 1.6)) * clamp(0.55 + leakStrength, 0.55, 1));
}

/* ------------------------------------------------------------------
   生理/心理指标
------------------------------------------------------------------ */
// 权重统一来自 config.js（CODE-05），并在 JSON meta.metricWeights 导出以便复现
export function computeStress({ au, blinkRate, gazeAversion, headMotion, stability }) {
  const w = METRIC_WEIGHTS.stress;
  const brow = clamp01((au.AU4 || 0) * w.browGain);
  const lip = clamp01((au.AU23 || 0) * w.lipGain);
  const eye = clamp01(Math.max(au.AU5 || 0, au.AU7 || 0) * w.eyeGain);
  const blinkTerm = clamp01(Math.max(0, (blinkRate || 0) - w.blinkBase) / w.blinkSpan);
  const gazeTerm = clamp01(gazeAversion || 0);
  const motionTerm = clamp01(headMotion || 0);
  const stabilityTerm = clamp01(1 - (stability == null ? 1 : stability));
  const s = w.brow * brow + w.lip * lip + w.eye * eye + w.blink * blinkTerm + w.gaze * gazeTerm + w.motion * motionTerm + w.stability * stabilityTerm;
  return clamp01(s * w.scale) * 100;
}

export function computeArousal({ au, emotionMax, blinkRate }) {
  const w = METRIC_WEIGHTS.arousal;
  const eye = clamp01(Math.max(au.AU5 || 0, au.AU7 || 0) / w.eyeDiv);
  const jaw = clamp01((au.AU26 || 0) / w.jawDiv);
  const blink = clamp01((blinkRate || 0) / w.blinkDiv);
  return clamp01(w.emotion * clamp01(emotionMax) + w.eye * eye + w.blink * blink + w.jaw * jaw) * 100;
}

export function computeLoad({ au, gazeAversion, headMotion }) {
  const w = METRIC_WEIGHTS.load;
  const l = w.AU4 * clamp01((au.AU4 || 0) * w.AU4Gain) +
    w.AU7 * clamp01((au.AU7 || 0) * w.AU7Gain) +
    w.AU23 * clamp01((au.AU23 || 0) * w.AU23Gain) +
    w.gaze * clamp01(gazeAversion || 0) +
    w.motion * clamp01(headMotion || 0);
  return clamp01(l * w.scale) * 100;
}

/* ------------------------------------------------------------------
   文字判读
------------------------------------------------------------------ */
function auList(au, limit = 3) {
  // CODE-04：AU 名称统一由 au.js 的 AU_DEFS（auLabel）提供；EXT-F-02：按当前语言显示中文/英文名
  const lang = getLang();
  return auEvidence(au, limit).map((e) => auLabel(e.key, lang)).join(' · ');
}

/**
 * 生成心理活动判读（EXT-F-02：title/body/tags/tendency 随当前界面语言输出中文或英文）。
 * @param {Object} ctx
 * @param {Object} ctx.leakAU 微表情 AU 组合
 * @param {Object} ctx.leakEmotion decodeEmotions 结果
 * @param {Object} ctx.surfaceEmotion decodeEmotions 结果（慢速表层）
 * @param {number} ctx.incongruence 0–1
 * @param {number} ctx.leakStrength 0–1
 * @param {Object} ctx.metrics {stress, arousal, load, blinkRate, gazeAversion}
 * @param {number} ctx.quality 0–1
 * @param {number} ctx.stability 0–1
 */
export function buildReading(ctx) {
  const c = ctx && typeof ctx === 'object' ? ctx : {};
  const {
    leakAU = {},
    leakEmotion,
    surfaceEmotion,
    incongruence = 0,
    leakStrength = 0,
    metrics = {},
    quality = 1,
    stability = 1,
  } = c;

  const lang = getLang();
  const en = lang === 'en';
  const T = (zh, enText) => (en ? enText : zh);
  const au = leakAU;
  const has = (k, t = 0.12) => (au[k] || 0) >= t;
  const leakRow = leakEmotion?.top || leakEmotion || {};
  const surfaceRow = surfaceEmotion?.top || surfaceEmotion || {};
  const leakKey = leakRow.key || 'neutral';
  const surfaceKey = surfaceRow.key || 'neutral';
  const leakLabel = localizedEmotionByLabel(leakRow.label || '平静', lang) || T('平静', 'Neutral');
  const surfaceLabel = localizedEmotionByLabel(surfaceRow.label || '平静', lang) || T('平静', 'Neutral');
  const ev = auList(au);
  const stress = metrics.stress || 0;

  let out;

  if (leakKey === 'joy' && has('AU6', 0.1)) {
    out = {
      title: T('真实愉悦', 'Genuine Enjoyment'),
      body: T(
        `嘴角与眼周同步收紧（${ev || 'AU12 · AU6'}），这是自发性的杜尚式微笑。此刻的正面感受大概率是真实的，而不是礼节性回应。`,
        `Mouth corners and the eye area tighten together (${ev || 'AU12 · AU6'}): a spontaneous Duchenne smile. The positive feeling is likely genuine rather than a polite response.`,
      ),
      tags: T(['自发微笑', '正向情绪', '表达一致'], ['Spontaneous smile', 'Positive affect', 'Congruent expression']),
      tendency: T('可以顺势推进当前话题，或提出一个具体请求。', 'You can move the current topic forward, or make a specific request.'),
    };
  } else if (leakKey === 'joy' && has('AU12', 0.15)) {
    out = {
      title: T('礼貌性微笑', 'Polite Smile'),
      body: T(
        '嘴角上扬，但眼周几乎没有参与（AU6 偏低）。这更像维持场面与礼貌的社交微笑，对方在配合，但内心未必同样轻松。',
        'The mouth corners lift, but the eye area barely joins in (low AU6). This looks more like a social smile that keeps the interaction smooth and polite: the person is cooperating, but may not feel equally relaxed inside.',
      ),
      tags: T(['社交微笑', '低唤醒', '礼貌回应'], ['Social smile', 'Low arousal', 'Polite response']),
      tendency: T('不要把笑意直接当作承诺，留意后续的具体表态。', 'Do not treat the smile itself as a commitment; watch what is said next.'),
    };
  } else if (leakKey === 'anger') {
    const masked = ['joy', 'neutral', 'surprise'].includes(surfaceKey);
    out = {
      title: masked ? T('压住的火气', 'Suppressed Anger') : T('显露的怒意', 'Visible Anger'),
      body: masked
        ? T(
          `眉间下压与眼睑收紧（${ev || 'AU4 · AU7'}）在极短时间内出现又迅速压回，表层仍维持${surfaceLabel}。不满是真实存在的，只是被主动克制。`,
          `A brief brow-lowering and eyelid-tightening flash (${ev || 'AU4 · AU7'}) appeared and was quickly pushed back, while the surface stayed ${surfaceLabel}. Dissatisfaction is real but actively held back.`,
        )
        : T(
          `眉间持续下压、眼睑收紧（${ev || 'AU4 · AU7'}），怒意已经进入可观察范围。对方可能正在为某件事积累不满。`,
          `Sustained brow lowering and eyelid tightening (${ev || 'AU4 · AU7'}): anger is now observable. The person may be accumulating frustration about something.`,
        ),
      tags: masked ? T(['情绪抑制', '潜在冲突', '高唤醒'], ['Emotion suppression', 'Potential conflict', 'High arousal'])
        : T(['愤怒', '对抗倾向', '高唤醒'], ['Anger', 'Confrontational tendency', 'High arousal']),
      tendency: masked
        ? T('放慢语速，先确认是否有一句话踩到了对方的边界。', 'Slow down your speech and check whether something you said crossed their boundary.')
        : T('降低对抗姿态，先处理情绪再处理事情。', 'Lower the confrontational posture; address the emotion before the issue.'),
    };
  } else if (leakKey === 'contempt') {
    out = {
      title: T('轻蔑与距离感', 'Contempt and Distance'),
      body: T(
        `出现不对称的嘴角/酒窝上提（${ev || 'AU12 · AU14'}）。轻蔑通常不是愤怒，而是一种"你/这件事不值得我认真对待"的降级评价，心理距离正在拉大。`,
        `Asymmetric lifting of a mouth corner/dimple (${ev || 'AU12 · AU14'}). Contempt is usually not anger but a downgrading appraisal — "you/this isn't worth taking seriously" — and psychological distance is widening.`,
      ),
      tags: T(['单向轻蔑', '心理距离', '低共情'], ['One-sided contempt', 'Psychological distance', 'Low empathy']),
      tendency: T('避免说教或自证，改用平等、具体、可验证的表达。', 'Avoid lecturing or self-justifying; switch to equal, concrete, verifiable statements.'),
    };
  } else if (leakKey === 'disgust') {
    out = {
      title: T('生理性排斥', 'Visceral Disgust'),
      body: T(
        `鼻梁皱起与上唇上提（${ev || 'AU9 · AU10'}）是本能的排斥反应，通常由气味、画面或某个令人不适的观点触发。这种反应比愤怒更接近"想远离"。`,
        `Nose wrinkling and upper-lip raising (${ev || 'AU9 · AU10'}) is an instinctive rejection response, typically triggered by a smell, a sight, or an unpleasant idea. It is closer to "wanting to pull away" than to anger.`,
      ),
      tags: T(['本能排斥', '厌恶', '回避倾向'], ['Instinctive rejection', 'Disgust', 'Avoidance tendency']),
      tendency: T('检查是否有让对方不适的刺激源，先移除刺激再谈内容。', 'Check for a stimulus that is making the person uncomfortable; remove it before continuing.'),
    };
  } else if (leakKey === 'fear') {
    out = {
      title: T('警觉与不安', 'Alert Vigilance'),
      body: T(
        `眉毛内侧上扬、上眼睑放大并伴有唇部拉伸（${ev || 'AU1 · AU5 · AU20'}）。这是典型的威胁评估组合：对方正在判断"接下来会不会对我不利"。`,
        `Inner brow raising, widened upper eyelids, and lip stretching (${ev || 'AU1 · AU5 · AU20'}). This is a classic threat-appraisal pattern: the person is judging whether what comes next may harm them.`,
      ),
      tags: T(['威胁评估', '高警觉', '不安'], ['Threat appraisal', 'High vigilance', 'Unease']),
      tendency: T('先降低压迫感，给出清晰、可预期的下一步。', 'Reduce pressure first and offer a clear, predictable next step.'),
    };
  } else if (leakKey === 'sadness') {
    out = {
      title: T('失落与强撑', 'Held-Back Sadness'),
      body: T(
        `内眉上扬配合嘴角下压（${ev || 'AU1 · AU15'}），常见于被压住的悲伤。表层可能仍在正常交谈，但情绪已经下沉，只是不想被看出来。`,
        `Inner brow raising with mouth-corner lowering (${ev || 'AU1 · AU15'}), often seen when sadness is held back. The surface may still be conversational, but the mood has dropped and the person does not want it noticed.`,
      ),
      tags: T(['压抑悲伤', '弱求助信号', '内耗'], ['Suppressed sadness', 'Subtle help signal', 'Internal strain']),
      tendency: T('给对方留出表达空间，先接住情绪，不急着给解决方案。', 'Leave room for expression; acknowledge the feeling before offering solutions.'),
    };
  } else if (leakKey === 'surprise') {
    out = {
      title: T('意外与重估', 'Surprise and Reappraisal'),
      body: T(
        `眉毛整体上扬、眼睛睁大（${ev || 'AU2 · AU5'}），说明刚接收到超出预期的信息，注意力被瞬间捕获，随后会进入重新评估。`,
        `Brows raised overall and eyes widened (${ev || 'AU2 · AU5'}): information beyond expectation has just arrived, attention was captured, and reappraisal is likely to follow.`,
      ),
      tags: T(['意外', '注意捕获', '信息重估'], ['Surprise', 'Attention capture', 'Reappraisal']),
      tendency: T('暂停输出，确认对方是如何理解这条信息的。', 'Pause your point and check how the person understood the information.'),
    };
  } else if (leakKey === 'anxiety') {
    out = {
      title: T('担忧与权衡', 'Worry and Weighing Options'),
      body: T(
        `内侧眉毛上扬、眉间轻压并伴随轻微唇部收紧（${ev || 'AU1 · AU4 · AU23'}）。这是权衡风险时常见的组合，说明对方正在心里反复打草稿。`,
        `Inner brows raised with light brow lowering and slight lip tightening (${ev || 'AU1 · AU4 · AU23'}). This combination is common when weighing risk — the person is rehearsing something mentally.`,
      ),
      tags: T(['焦虑', '谨慎', '决策负荷'], ['Anxiety', 'Caution', 'Decision load']),
      tendency: T('给一点沉默的时间，不要连续追问或催促表态。', 'Allow a little silence; avoid rapid follow-up questions or pushing for a stance.'),
    };
  } else if (incongruence > 0.5) {
    out = {
      title: T('情绪被管理', 'Managed Emotion'),
      body: T(
        `快速泄漏的${leakLabel}与持续维持的${surfaceLabel}方向不一致。对方在有意识地管理自己的反应——可能是职业要求，也可能是刻意隐藏真实感受。`,
        `A quick leak of ${leakLabel} points in a different direction from the sustained surface of ${surfaceLabel}. The person is consciously managing their reaction — possibly due to role expectations, or deliberately hiding how they feel.`,
      ),
      tags: T(['表里不一致', '情绪劳动', '自我监控'], ['Surface–inner mismatch', 'Emotional labor', 'Self-monitoring']),
      tendency: T('不必拆穿，换一个更安全的提问方式可能得到更真实的回答。', 'Avoid calling it out directly; a safer way of asking may invite a more honest answer.'),
    };
  } else if (stress > 62) {
    out = {
      title: T('高压下的克制', 'Restraint Under Pressure'),
      body: T(
        '眉间、唇部与眨眼频率同时偏高，但没有出现明显的情绪爆发。这更像是在压力下维持稳定的状态，而不是放松。',
        'Brow tension, lip tension, and blink rate are all elevated, yet there is no clear emotional outburst. This looks more like maintaining composure under pressure than being relaxed.',
      ),
      tags: T(['高压', '克制', '生理唤醒'], ['High pressure', 'Restraint', 'Physiological arousal']),
      tendency: T('先降低环境压力，再讨论需要判断力的话题。', 'Reduce environmental pressure first, then discuss topics that require good judgment.'),
    };
  } else if (leakStrength < 0.12) {
    out = {
      title: T('情绪平稳', 'Emotionally Steady'),
      body: T(
        '本时段未捕捉到明显的快速面部事件，AU 组合接近中性。对方的情绪表达与内在状态大体一致，没有明显的泄漏信号。',
        'No clear rapid facial event was captured in this period, and the AU combination is close to neutral. Expression and inner state appear broadly consistent, with no clear leakage signal.',
      ),
      tags: T(['平稳', '低唤醒', '基线状态'], ['Steady', 'Low arousal', 'Baseline']),
      tendency: T('当前是推进事实性沟通的好时机。', 'This is a good moment to move factual communication forward.'),
    };
  } else {
    out = {
      title: T('轻微情绪波动', 'Mild Emotional Fluctuation'),
      body: T(
        `检测到以${leakLabel}为主的短暂面部变化（${ev || 'AU 组合'}），幅度不大、持续时间短。更像一次轻微的情绪闪过，而不是完整表情。`,
        `A brief facial change dominated by ${leakLabel} (${ev || 'AU combination'}) was detected, small in amplitude and short in duration — more like a fleeting emotional flash than a full expression.`,
      ),
      tags: en ? [leakLabel, 'Low intensity', 'Fleeting reaction'] : [leakLabel, '低强度', '瞬时反应'],
      tendency: T('保持观察即可，不必对单次波动过度解读。', 'Just keep observing; there is no need to over-interpret a single fluctuation.'),
    };
  }

  // ALG-18：统一弱化措辞——明确这是假设而非结论，行为建议改为“可考虑 + 结合语境验证”
  out = {
    ...out,
    body: T(
      `以下只是基于有限面部动作线索的一种假设，不是结论：${out.body}`,
      `What follows is only a hypothesis based on limited facial movement cues, not a conclusion: ${out.body}`,
    ),
    tendency: out.tendency
      ? T(
        `若该假设成立，可考虑：${String(out.tendency).replace(/[。.]$/, '')}；请结合语境与多次观察验证。`,
        `If this hypothesis holds, consider: ${String(out.tendency).replace(/[。.]$/, '')}; verify it against context and repeated observations.`,
      )
      : out.tendency,
  };

  // ACC-17：前两名情绪得分接近时明确标注不确定性，避免把难区分的线索写成确定结论
  if (leakEmotion?.ambiguous && leakKey !== 'neutral') {
    out = {
      ...out,
      body: out.body + T('（注意：前两名情绪得分接近，当前线索难以区分）', ' (Note: the top two emotion scores are close, so the current cues are hard to distinguish)'),
    };
  }

  const evidenceCount = Object.values(au).filter((v) => v > 0.08).length;
  // ALG-17：置信度表示“证据充分度”（启发式，不是概率）。
  // 没有任何泄漏证据（leakStrength≈0 且激活 AU 数为 0）时返回 0，UI 显示“证据不足”，不再有 25% 的虚假下限。
  const hasEvidence = (leakStrength || 0) > 0.001 || evidenceCount > 0;
  const confidence = hasEvidence ? clamp(
    0.3 +
      0.28 * Math.min(1, leakStrength * 1.6) +
      0.14 * Math.min(1, evidenceCount / 3) +
      0.16 * quality +
      0.1 * stability,
    0.25,
    0.9,
  ) : 0;

  // ACC-11：低置信/证据不足时明确给出拒识或弱化提示，而不是只给一个数值暗示确定结论
  const confInfo = confidenceLevel(confidence, lang);
  if (confInfo.level === 'low') {
    out = {
      ...out,
      body: out.body + T('（当前证据较弱，属于低置信线索，请勿据此下结论）', ' (Current evidence is weak: this is a low-confidence cue; do not draw conclusions from it)'),
    };
  }

  return {
    ...out,
    tone: leakKey,
    confidence,
    confidenceLevel: confInfo.level,
    confidenceLabel: confInfo.label,
    leakKey,
    surfaceKey,
    incongruence,
    evidence: ev,
  };
}
