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
import { METRIC_WEIGHTS } from './config.js';

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

// glyph：与颜色无关的形状编码，色弱/灰度环境下仍可区分不同情绪（UI-11）
export const EMOTIONS = [
  { key: 'joy',      label: '愉悦', short: '愉悦', glyph: '●', color: '#ffd166', proto: { AU6: 0.9,  AU12: 1.0, AU25: 0.3 } },
  { key: 'sadness',  label: '悲伤', short: '悲伤', glyph: '▼', color: '#6aa8ff', proto: { AU1: 0.8,  AU4: 0.45, AU15: 0.95, AU17: 0.35 } },
  { key: 'anger',    label: '愤怒', short: '愤怒', glyph: '▲', color: '#ff5d6c', proto: { AU4: 0.95, AU5: 0.45, AU7: 0.8,  AU23: 0.65, AU17: 0.3 } },
  { key: 'fear',     label: '恐惧', short: '恐惧', glyph: '◆', color: '#b48cff', proto: { AU1: 0.7,  AU2: 0.55, AU4: 0.4,  AU5: 0.85, AU7: 0.7, AU20: 0.6, AU25: 0.5 } },
  { key: 'surprise', label: '惊讶', short: '惊讶', glyph: '✦', color: '#35e6d0', proto: { AU1: 0.65, AU2: 0.85, AU5: 0.95, AU25: 0.7, AU26: 0.8 } },
  { key: 'disgust',  label: '厌恶', short: '厌恶', glyph: '■', color: '#a6d95c', proto: { AU9: 0.95, AU10: 0.75, AU17: 0.5, AU4: 0.35 } },
  { key: 'contempt', label: '轻蔑', short: '轻蔑', glyph: '◐', color: '#ff9f5a', proto: { AU12: 0.5, AU14: 0.9, AU17: 0.35, AU4: 0.25 } },
  { key: 'anxiety',  label: '焦虑', short: '焦虑', glyph: '◈', color: '#ff8fb8', proto: { AU1: 0.65, AU2: 0.5, AU4: 0.55, AU5: 0.55, AU20: 0.45, AU23: 0.5 } },
];

export const EMOTION_MAP = Object.fromEntries(EMOTIONS.map((e) => [e.key, e]));

export const NEUTRAL = { key: 'neutral', label: '平静', short: '平静', color: '#7c8aa5', score: 0 };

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
export function decodeEmotions(au, asym = {}) {
  const rows = EMOTIONS.map((e) => {
    let num = 0;
    let norm = 0;
    for (const k in e.proto) {
      const w = e.proto[k];
      num += w * Math.max(0, (au[k] || 0) - 0.04);
      norm += w * w;
    }
    // ALG-08：用 L2 范数（sqrt(Σw²)）替代 Σw 归一化，等价于非负向量余弦相似度的分子，
    // 避免“AU 数量多/权重和大的原型”（愤怒 5 AU、恐惧 7 AU）被系统性压低，
    // 也避免轻蔑/愉悦因权重和只有 2.0 左右而被系统性抬高。
    let score = norm > 0 ? num / Math.sqrt(norm) : 0;

    if (e.key === 'contempt') {
      // 取绝对值：左侧或右侧单侧笑都应贡献轻蔑证据
      const a12 = Math.abs(asym.AU12 || 0);
      const a14 = Math.abs(asym.AU14 || 0);
      const asymTerm = Math.min(1, (a12 * 1.3 + a14 * 0.8) * 1.8);
      score = score * 0.7 + asymTerm * 0.45;
    }
    if (e.key === 'joy') {
      // 有嘴角但完全无眼周参与 → 不是真正愉悦
      if ((au.AU12 || 0) > 0.18 && (au.AU6 || 0) < 0.06) score *= 0.55;
    }

    return { key: e.key, label: e.label, short: e.short, color: e.color, score: clamp01(score * 1.18) };
  }).sort((a, b) => b.score - a.score);

  const max = rows[0] ? rows[0].score : 0;
  if (max < 0.1) {
    return {
      rows,
      top: { ...NEUTRAL, score: clamp01(1 - max * 5) },
      max,
      neutral: true,
    };
  }
  return { rows, top: rows[0], max, neutral: false };
}

/* ------------------------------------------------------------------
   表里一致性
------------------------------------------------------------------ */
function emotionVec(rows) {
  const v = new Array(EMOTIONS.length).fill(0);
  for (const r of rows) {
    const i = EMOTIONS.findIndex((e) => e.key === r.key);
    if (i >= 0) v[i] = r.score;
  }
  return v;
}

export function incongruenceBetween(a, b, leakStrength = 1) {
  if (!a || !b || !a.rows || !b.rows) return 0;
  const va = emotionVec(a.rows);
  const vb = emotionVec(b.rows);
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
  // CODE-04：AU 中文名统一由 au.js 的 AU_DEFS（auLabel）提供，避免两份名称表漂移
  return auEvidence(au, limit).map((e) => auLabel(e.key)).join(' · ');
}

/**
 * 生成心理活动判读。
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
  const {
    leakAU = {},
    leakEmotion,
    surfaceEmotion,
    incongruence = 0,
    leakStrength = 0,
    metrics = {},
    quality = 1,
    stability = 1,
  } = ctx;

  const au = leakAU;
  const has = (k, t = 0.12) => (au[k] || 0) >= t;
  const leakRow = leakEmotion?.top || leakEmotion || {};
  const surfaceRow = surfaceEmotion?.top || surfaceEmotion || {};
  const leakKey = leakRow.key || 'neutral';
  const surfaceKey = surfaceRow.key || 'neutral';
  const leakLabel = leakRow.label || '平静';
  const surfaceLabel = surfaceRow.label || '平静';
  const ev = auList(au);
  const stress = metrics.stress || 0;

  let out;

  if (leakKey === 'joy' && has('AU6', 0.1)) {
    out = {
      title: '真实愉悦',
      body: `嘴角与眼周同步收紧（${ev || 'AU12 · AU6'}），这是自发性的杜尚式微笑。此刻的正面感受大概率是真实的，而不是礼节性回应。`,
      tags: ['自发微笑', '正向情绪', '表达一致'],
      tendency: '可以顺势推进当前话题，或提出一个具体请求。',
    };
  } else if (leakKey === 'joy' && has('AU12', 0.15)) {
    out = {
      title: '礼貌性微笑',
      body: `嘴角上扬，但眼周几乎没有参与（AU6 偏低）。这更像维持场面与礼貌的社交微笑，对方在配合，但内心未必同样轻松。`,
      tags: ['社交微笑', '低唤醒', '礼貌回应'],
      tendency: '不要把笑意直接当作承诺，留意后续的具体表态。',
    };
  } else if (leakKey === 'anger') {
    const masked = ['joy', 'neutral', 'surprise'].includes(surfaceKey);
    out = {
      title: masked ? '压住的火气' : '显露的怒意',
      body: masked
        ? `眉间下压与眼睑收紧（${ev || 'AU4 · AU7'}）在极短时间内出现又迅速压回，表层仍维持${surfaceLabel}。不满是真实存在的，只是被主动克制。`
        : `眉间持续下压、眼睑收紧（${ev || 'AU4 · AU7'}），怒意已经进入可观察范围。对方可能正在为某件事积累不满。`,
      tags: masked ? ['情绪抑制', '潜在冲突', '高唤醒'] : ['愤怒', '对抗倾向', '高唤醒'],
      tendency: masked ? '放慢语速，先确认是否有一句话踩到了对方的边界。' : '降低对抗姿态，先处理情绪再处理事情。',
    };
  } else if (leakKey === 'contempt') {
    out = {
      title: '轻蔑与距离感',
      body: `出现不对称的嘴角/酒窝上提（${ev || 'AU12 · AU14'}）。轻蔑通常不是愤怒，而是一种"你/这件事不值得我认真对待"的降级评价，心理距离正在拉大。`,
      tags: ['单向轻蔑', '心理距离', '低共情'],
      tendency: '避免说教或自证，改用平等、具体、可验证的表达。',
    };
  } else if (leakKey === 'disgust') {
    out = {
      title: '生理性排斥',
      body: `鼻梁皱起与上唇上提（${ev || 'AU9 · AU10'}）是本能的排斥反应，通常由气味、画面或某个令人不适的观点触发。这种反应比愤怒更接近"想远离"。`,
      tags: ['本能排斥', '厌恶', '回避倾向'],
      tendency: '检查是否有让对方不适的刺激源，先移除刺激再谈内容。',
    };
  } else if (leakKey === 'fear') {
    out = {
      title: '警觉与不安',
      body: `眉毛内侧上扬、上眼睑放大并伴有唇部拉伸（${ev || 'AU1 · AU5 · AU20'}）。这是典型的威胁评估组合：对方正在判断"接下来会不会对我不利"。`,
      tags: ['威胁评估', '高警觉', '不安'],
      tendency: '先降低压迫感，给出清晰、可预期的下一步。',
    };
  } else if (leakKey === 'sadness') {
    out = {
      title: '失落与强撑',
      body: `内眉上扬配合嘴角下压（${ev || 'AU1 · AU15'}），常见于被压住的悲伤。表层可能仍在正常交谈，但情绪已经下沉，只是不想被看出来。`,
      tags: ['压抑悲伤', '弱求助信号', '内耗'],
      tendency: '给对方留出表达空间，先接住情绪，不急着给解决方案。',
    };
  } else if (leakKey === 'surprise') {
    out = {
      title: '意外与重估',
      body: `眉毛整体上扬、眼睛睁大（${ev || 'AU2 · AU5'}），说明刚接收到超出预期的信息，注意力被瞬间捕获，随后会进入重新评估。`,
      tags: ['意外', '注意捕获', '信息重估'],
      tendency: '暂停输出，确认对方是如何理解这条信息的。',
    };
  } else if (leakKey === 'anxiety') {
    out = {
      title: '担忧与权衡',
      body: `内侧眉毛上扬、眉间轻压并伴随轻微唇部收紧（${ev || 'AU1 · AU4 · AU23'}）。这是权衡风险时常见的组合，说明对方正在心里反复打草稿。`,
      tags: ['焦虑', '谨慎', '决策负荷'],
      tendency: '给一点沉默的时间，不要连续追问或催促表态。',
    };
  } else if (incongruence > 0.5) {
    out = {
      title: '情绪被管理',
      body: `快速泄漏的${leakLabel}与持续维持的${surfaceLabel}方向不一致。对方在有意识地管理自己的反应——可能是职业要求，也可能是刻意隐藏真实感受。`,
      tags: ['表里不一致', '情绪劳动', '自我监控'],
      tendency: '不必拆穿，换一个更安全的提问方式可能得到更真实的回答。',
    };
  } else if (stress > 62) {
    out = {
      title: '高压下的克制',
      body: `眉间、唇部与眨眼频率同时偏高，但没有出现明显的情绪爆发。这更像是在压力下维持稳定的状态，而不是放松。`,
      tags: ['高压', '克制', '生理唤醒'],
      tendency: '先降低环境压力，再讨论需要判断力的话题。',
    };
  } else if (leakStrength < 0.12) {
    out = {
      title: '情绪平稳',
      body: `本时段未捕捉到明显的快速面部事件，AU 组合接近中性。对方的情绪表达与内在状态大体一致，没有明显的泄漏信号。`,
      tags: ['平稳', '低唤醒', '基线状态'],
      tendency: '当前是推进事实性沟通的好时机。',
    };
  } else {
    out = {
      title: '轻微情绪波动',
      body: `检测到以${leakLabel}为主的短暂面部变化（${ev || 'AU 组合'}），幅度不大、持续时间短。更像一次轻微的情绪闪过，而不是完整表情。`,
      tags: [leakLabel, '低强度', '瞬时反应'],
      tendency: '保持观察即可，不必对单次波动过度解读。',
    };
  }

  // ALG-18：统一弱化措辞——明确这是假设而非结论，行为建议改为“可考虑 + 结合语境验证”
  out = {
    ...out,
    body: `以下只是基于有限面部动作线索的一种假设，不是结论：${out.body}`,
    tendency: out.tendency
      ? `若该假设成立，可考虑：${String(out.tendency).replace(/[。.]$/, '')}；请结合语境与多次观察验证。`
      : out.tendency,
  };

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

  return {
    ...out,
    tone: leakKey,
    confidence,
    leakKey,
    surfaceKey,
    incongruence,
    evidence: ev,
  };
}
