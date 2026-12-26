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
      title: T('眼周参与的笑（自发微笑线索）', 'Smile With Eye Involvement (Spontaneous-Smile Cue)'),
      body: T(
        `嘴角与眼周同时收紧（${ev || 'AU12 · AU6'}），是常见的杜尚式微笑动作模式。一个竞争假设是积极情绪或自发的愉悦；另一个同样成立的解释是礼节性、习惯性或情境要求的微笑。单次动作模式不足以区分"真心"与"配合"。`,
        `Mouth corners and the eye area tighten together (${ev || 'AU12 · AU6'}): a Duchenne-like movement pattern. One competing hypothesis is positive affect or a spontaneous smile; a plausible alternative is a polite, habitual, or context-required smile. A single movement pattern cannot separate "genuine" from "cooperative".`,
      ),
      tags: T(['自发微笑线索', '正向情绪线索', '表达一致假设'], ['Spontaneous smile cue', 'Positive-affect cue', 'Congruence hypothesis']),
      tendency: T('把它当作待验证线索：结合言语内容与后续具体表态核对，不凭单次表情判断对方是否"真心"。', 'Treat this as a cue to verify: check it against what is said and done next; do not judge sincerity from a single expression.'),
    };
  } else if (leakKey === 'joy' && has('AU12', 0.15)) {
    out = {
      title: T('嘴角上扬、眼周参与少（社交微笑线索）', 'Smile With Low Eye Involvement (Social-Smile Cue)'),
      body: T(
        '嘴角上扬，但眼周参与较少（AU6 偏低）。一种假设是礼节性或维持场面的微笑；也可能是低强度愉悦、习惯性表情，或只是说话时带出的嘴角动作。眼周参与度低不能单独推出"内心并不轻松"。',
        'The mouth corners lift, but the eye area barely joins in (low AU6). One hypothesis is a polite or socially managed smile; alternatives include low-intensity enjoyment, a habitual expression, or speech-related mouth movement. Low eye involvement alone does not imply the person is secretly uneasy.',
      ),
      tags: T(['社交微笑线索', '低唤醒线索', '待验证'], ['Social smile cue', 'Low-arousal cue', 'Needs verification']),
      tendency: T('不要仅凭笑意推断对方的真实感受；继续听具体表述并与后续行为核对。', 'Do not infer the person’s true feelings from the smile alone; keep listening to concrete statements and check them against later behavior.'),
    };
  } else if (leakKey === 'anger') {
    const masked = ['joy', 'neutral', 'surprise'].includes(surfaceKey);
    out = {
      title: masked ? T('被压住的火气线索（愤怒 vs 克制）', 'Suppressed-Anger Cue (Anger vs Restraint)') : T('显露的怒意线索', 'Visible-Anger Cue'),
      body: masked
        ? T(
          `眉间下压与眼睑收紧（${ev || 'AU4 · AU7'}）在很短时间内出现，表层仍维持${surfaceLabel}。可能的假设包括：短暂的不满被压回、专注或思考时的皱眉、光线刺眼或习惯性面部紧张。不能据此断定这是"被主动压抑的不满"。`,
          `A brief brow-lowering and eyelid-tightening flash (${ev || 'AU4 · AU7'}) appeared while the surface stayed ${surfaceLabel}. Competing hypotheses include a fleeting irritation that was dampened, concentration or thinking, glare, or habitual facial tension. This does not establish that dissatisfaction is "real but actively held back".`,
        )
        : T(
          `眉间下压、眼睑收紧（${ev || 'AU4 · AU7'}）。一种假设是愤怒或挫败感；同样常见的解释包括专注、困惑、强光或习惯性皱眉。可持续多久、是否随情境变化，比单次出现更能提供信息。`,
          `Brow lowering and eyelid tightening (${ev || 'AU4 · AU7'}). One hypothesis is anger or frustration; equally common alternatives include concentration, confusion, glare, or habitual frowning. Duration and context-sensitivity are more informative than a single occurrence.`,
        ),
      tags: masked ? T(['情绪抑制假设', '潜在分歧', '高唤醒线索'], ['Suppression hypothesis', 'Potential conflict', 'High-arousal cue'])
        : T(['愤怒线索', '冲突可能', '高唤醒线索'], ['Anger cue', 'Possible conflict', 'High-arousal cue']),
      tendency: masked
        ? T('先核对语境（是否谈到压力源、是否被打断、环境是否刺眼），用澄清式提问验证，而不是直接假定对方在压抑不满。', 'Check the context first (a stressor, an interruption, glare) and verify with a clarifying question instead of assuming suppressed anger.')
        : T('把重点放在具体事实与需求上，并用提问确认是否存在未说出口的分歧，而不是仅凭面部动作回应。', 'Focus on concrete facts and needs, and ask to check for unspoken disagreement instead of reacting to facial movement alone.'),
    };
  } else if (leakKey === 'contempt') {
    out = {
      title: T('轻蔑线索（不对称嘴角）', 'Contempt Cue (Asymmetric Mouth)'),
      body: T(
        `出现不对称的嘴角/酒窝上提（${ev || 'AU12 · AU14'}）。一种假设是轻蔑或"这件事不值得认真对待"的评价；同样可能的解释包括习惯性不对称表情、单侧咀嚼、说话动作、头姿偏斜或面部肌肉差异。单侧动作不能说明对方正在轻视谁或疏远谁。`,
        `Asymmetric lifting of a mouth corner/dimple (${ev || 'AU12 · AU14'}). One hypothesis is contempt or a dismissive appraisal; equally plausible alternatives include a habitual asymmetric expression, unilateral chewing or speech movement, head pose, or facial muscle differences. A one-sided movement does not establish widening psychological distance.`,
      ),
      tags: T(['不对称表情线索', '轻蔑假设', '待验证'], ['Asymmetric-expression cue', 'Contempt hypothesis', 'Needs verification']),
      tendency: T('先排除习惯性表情、头姿与口部动作等混淆因素，再结合言语内容复核；不要据此认定对方在轻视谁。', 'Rule out habitual asymmetry, head pose, and mouth movement first, then check against what is said; do not conclude that anyone is being looked down on.'),
    };
  } else if (leakKey === 'disgust') {
    out = {
      title: T('厌恶线索（鼻部皱起）', 'Disgust Cue (Nose Wrinkle)'),
      body: T(
        `鼻梁皱起与上唇上提（${ev || 'AU9 · AU10'}）。一种假设是厌恶或回避反应，触发源可能是气味、画面或某个话题；也可能只是鼻部发痒、眼镜滑落、闻嗅动作或说话时的上唇运动。`,
        `Nose wrinkling and upper-lip raising (${ev || 'AU9 · AU10'}). One hypothesis is disgust or an avoidance reaction to a smell, sight, or topic; alternatives include an itchy nose, slipping glasses, sniffing, or speech-related upper-lip movement.`,
      ),
      tags: T(['厌恶线索', '回避假设', '待验证'], ['Disgust cue', 'Avoidance hypothesis', 'Needs verification']),
      tendency: T('先检查是否有气味、烟雾、强光或画面等真实刺激源，再考虑话题因素；不要直接认定对方在排斥某人。', 'First check for a real stimulus such as odor, smoke, glare, or imagery before considering the topic; do not assume the person is rejecting someone.'),
    };
  } else if (leakKey === 'fear') {
    out = {
      title: T('警觉与不安线索', 'Alert-Vigilance Cue'),
      body: T(
        `眉毛内侧上扬、上眼睑放大并伴有唇部拉伸（${ev || 'AU1 · AU5 · AU20'}）。一种假设是威胁评估或不安；类似的组合也可能出现在惊讶、注意力高度集中、光线变化、疲劳或用眼过度时。不能直接推出"对方正在防备我"。`,
        `Inner brow raising, widened upper eyelids, and lip stretching (${ev || 'AU1 · AU5 · AU20'}). One hypothesis is threat appraisal or unease; similar combinations also occur with surprise, intense concentration, changing light, fatigue, or eye strain. It does not establish that the person is judging whether what comes next may harm them.`,
      ),
      tags: T(['威胁评估假设', '高警觉线索', '待验证'], ['Threat-appraisal hypothesis', 'High-vigilance cue', 'Needs verification']),
      tendency: T('先看情境中是否存在真实压力源或不确定性；用清晰、可预期的信息澄清，而不是假定对方害怕。', 'Check whether a real stressor or uncertainty is present; clarify with clear, predictable information instead of assuming fear.'),
    };
  } else if (leakKey === 'sadness') {
    out = {
      title: T('悲伤线索（内眉上扬 + 嘴角下压）', 'Sadness Cue (Inner Brow Raise + Mouth Corner Lowering)'),
      body: T(
        `内眉上扬配合嘴角下压（${ev || 'AU1 · AU15'}）。一种假设是悲伤或失落；也可能是疲劳、困惑、听到令人失望的信息，或说话时带出的嘴部动作。单次组合不能说明"情绪已经低落却装作没事"。`,
        `Inner brow raising with mouth-corner lowering (${ev || 'AU1 · AU15'}). One hypothesis is sadness or disappointment; alternatives include fatigue, confusion, hearing disappointing news, or speech-related mouth movement. A single combination does not show that mood has dropped or is being hidden.`,
      ),
      tags: T(['悲伤假设', '失落线索', '待验证'], ['Sadness hypothesis', 'Disappointment cue', 'Needs verification']),
      tendency: T('给表达留出空间，但不要仅凭微表情断定对方情绪；用温和的询问或后续观察验证。', 'Leave room for expression, but do not conclude emotion from a micro-expression; verify with a gentle question or further observation.'),
    };
  } else if (leakKey === 'surprise') {
    out = {
      title: T('意外与重估线索', 'Surprise-and-Reappraisal Cue'),
      body: T(
        `眉毛整体上扬、眼睛睁大（${ev || 'AU2 · AU5'}）。一种假设是刚接收到超出预期的信息并进入重新评估；也可能只是专注倾听、光线变化或习惯性睁眼。`,
        `Brows raised overall and eyes widened (${ev || 'AU2 · AU5'}). One hypothesis is that unexpected information was just received and is being reappraised; alternatives include focused listening, changing light, or habitual widening of the eyes.`,
      ),
      tags: T(['意外线索', '注意捕获假设', '待验证'], ['Surprise cue', 'Attention-capture hypothesis', 'Needs verification']),
      tendency: T('可暂停输出，用提问确认对方如何理解这条信息，而不是假定其内在状态。', 'Pause and ask how the person understood the information instead of assuming an internal state.'),
    };
  } else if (leakKey === 'anxiety') {
    out = {
      title: T('担忧与权衡线索', 'Worry-and-Weighing Cue'),
      body: T(
        `内侧眉毛上扬、眉间轻压并伴随轻微唇部收紧（${ev || 'AU1 · AU4 · AU23'}）。一种假设是权衡风险或担忧；类似的组合也可能来自专注思考、困惑、疲劳或强光。不能据此断定"对方正在反复思量某件事"。`,
        `Inner brows raised with light brow lowering and slight lip tightening (${ev || 'AU1 · AU4 · AU23'}). One hypothesis is weighing risk or worry; similar combinations can come from focused thinking, confusion, fatigue, or glare. This does not establish that the person is rehearsing something mentally.`,
      ),
      tags: T(['焦虑假设', '谨慎线索', '决策负荷线索'], ['Anxiety hypothesis', 'Caution cue', 'Decision-load cue']),
      tendency: T('给一点思考时间，用澄清式提问核对对方是否在权衡风险，而不是连续追问或催促表态。', 'Allow a little time and check with a clarifying question whether the person is weighing risk, rather than pressing for an answer.'),
    };
  } else if (incongruence > 0.5) {
    out = {
      title: T('表里不一致线索', 'Surface–Inner Mismatch Cue'),
      body: T(
        `快速出现的${leakLabel}线索与持续维持的${surfaceLabel}表层方向不一致。可能的假设有：情绪被管理或按角色表达；同样可能的解释包括礼节性表演、疲劳、动作伪迹、镜头角度或校准偏差。不能据此断定对方在有意压抑或隐藏真实感受。`,
        `A quick ${leakLabel} cue points in a different direction from the sustained ${surfaceLabel} surface. Possible hypotheses include managed or role-required emotion; equally possible explanations include polite performance, fatigue, movement artifacts, camera angle, or calibration error. This does not establish that the person is consciously managing a reaction or deliberately hiding true feelings.`,
      ),
      tags: T(['表里不一致假设', '情绪劳动假设', '待验证'], ['Mismatch hypothesis', 'Emotional-labor hypothesis', 'Needs verification']),
      tendency: T('表里不一致有多种解释（表情管理、礼节、疲劳、伪迹）；建议通过提问或更多观察验证，不必直接拆穿。', 'Mismatch has multiple explanations (expression management, politeness, fatigue, artifacts); verify through questions or further observation rather than calling it out.'),
    };
  } else if (stress > 62) {
    out = {
      title: T('高压下的克制线索', 'Restraint-Under-Pressure Cue'),
      body: T(
        '眉间、唇部与眨眼频率同时偏高，但没有出现明显的大幅动作。一种假设是在压力下维持稳定；也可能是专注、疲劳、咖啡因、环境光线或习惯性面部紧张。“高压”只是启发式指标，不是生理测量。',
        'Brow, lip, and blink indicators are all elevated, yet no large movement is evident. One hypothesis is maintaining composure under pressure; alternatives include concentration, fatigue, caffeine, lighting, or habitual facial tension. "Pressure" here is a heuristic index, not a physiological measurement.',
      ),
      tags: T(['高压线索', '克制假设', '生理唤醒线索'], ['Pressure cue', 'Restraint hypothesis', 'Arousal cue']),
      tendency: T('先检查环境压力、睡眠/疲劳等混淆因素，再决定是否调整节奏；必要时直接询问对方感受。', 'Check environmental stressors and confounds such as sleep or fatigue before adjusting the pace; when in doubt, ask the person directly.'),
    };
  } else if (leakStrength < 0.12) {
    out = {
      title: T('情绪平稳', 'Emotionally Steady'),
      body: T(
        '本时段未捕捉到明显的快速面部事件，AU 组合接近中性。这只说明当前画面中没有检测到显著的快速动作线索；内心状态可能与表面一致，也可能并未通过面部表现出来——不能反推为"一定放松或没有情绪"。',
        'No clear rapid facial event was captured in this period, and the AU combination is close to neutral. This only means no salient rapid movement cue was detected on camera; the inner state may match the surface, or it may simply not be expressed facially — it cannot be read as "definitely relaxed or emotion-free".',
      ),
      tags: T(['平稳线索', '低唤醒线索', '基线状态'], ['Steady cue', 'Low-arousal cue', 'Baseline']),
      tendency: T('当前没有不适信号不等于对方一定放松；继续结合语境与言语内容观察。', 'The absence of distress cues does not mean the person is definitely relaxed; keep checking against context and what is said.'),
    };
  } else {
    out = {
      title: T('轻微动作波动', 'Mild Movement Fluctuation'),
      body: T(
        `检测到以${leakLabel}线索为主的短暂面部变化（${ev || 'AU 组合'}），幅度不大、持续时间短。可能的解释包括轻微情绪反应、专注或疲劳带来的小动作、说话/吞咽等口部动作，或只是传感器噪声。`,
        `A brief facial change dominated by a ${leakLabel} cue (${ev || 'AU combination'}) was detected, small in amplitude and short in duration. Possible explanations include a mild emotional reaction, small movements from concentration or fatigue, speech/swallowing mouth movement, or sensor noise.`,
      ),
      tags: en ? [`${leakLabel} cue`, 'Low intensity', 'Fleeting movement'] : [`${leakLabel}线索`, '低强度', '瞬时动作'],
      tendency: T('单次小幅波动不足以说明心理状态；保持观察，必要时用提问确认。', 'A single small fluctuation is not enough to infer a mental state; keep observing and, if needed, ask to confirm.'),
    };
  }

  // 统一弱化措辞：明确这是假设而非结论；建议仅用于自我觉察/复核，不作为人际操控或试探策略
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
