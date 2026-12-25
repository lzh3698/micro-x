/**
 * identifiability.js — 可识别性与社会信号审计引擎（候选批次 100 / 第一百批；纯 ESM，无 DOM 依赖）
 *
 * 目标：把“换挡 4（理论换挡：信息论上限 + 可识别性 + 社会信号模型）”落成可复算的审计底座：
 *  - 可识别性审计：观测-标签记录（离散类别或数值分箱）→ 每个标签的观测条件分布 P(obs|label)；
 *    两两 TV / JS / 重叠度 / Bhattacharyya；按阈值把“观测上不可分”的标签连成混淆图，连通分量即等价类
 *    （单元素类=可识别标签，多元素类=混淆/歧义等价类）；同时给出标签-观测冲突箱、冲突质量、
 *    H(label)/H(label|obs)/MI、经验贝叶斯准确率上限与多数类基线；
 *  - 合成冲突数据生成器：按发射矩阵确定性生成观测-标签冲突样本（默认 calm/joy 与 stress/load 两对混淆）；
 *  - 社会信号渠道与策略性表达：两类发送者（calm/stress）信号渠道 + 4 种表达动作
 *    （truthful/mask/exaggerate/mimic）的诱导观测分布与动作成本；
 *  - 信号博弈模拟：枚举纯发送者策略（动作×动作）与纯接收者规则（观测告警子集），给出全部纯策略纳什均衡、
 *    接收者准确率/增益/诱导分布 TV 与互信息/是否池化（pooling）以及发送者/接收者收益；
 *  - 识别上限：给定发送者可自由选择表达策略时，Stackelberg（接收者已知策略后最优响应）与 maximin（接收者先承诺规则）
 *    两种纯策略检测上限、池化策略与“策略性泄漏”；说明无成本/无约束时发送者可通过模仿实现池化、检测不可能优于基率；
 *  - 基率上限：敏感度/特异度/流行率 → PPV/NPV/准确率/误报占比（低基率下高敏感度+高特异度仍可能 PPV 很低）；
 *  - 社会信号/欺骗检测声明审计：任务约束、线索范围（欺骗类需多模态，仅面部不够）、真实数据核验（调用方声明）、
 *    独立评测、预注册、信号审计完成、指标不确定性；欺骗/掩饰类声明最高只能 bounded-task-only（永不 real-data-claimable）；
 *  - 端到端审计流水线与 Markdown 报告渲染。
 *
 * 零静默错误契约：不修改入参、不扩散 NaN/Infinity、输出可 JSON 往返；固定种子（mulberry32）确定性可复现；
 * 退化输入返回 { available:false, reason } 而不抛错；数值选项越界夹取并记录在输出 options/warnings。
 *
 * 边界声明：全部为合成冲突记录、理想化离散信号渠道与玩具博弈枚举及工具链验证；观测分箱、阈值、平滑、渠道分布、
 * 动作成本、先验与声明门禁字段均为理想化/启发式设定；等价类只是给定样本与阈值下混淆图的连通分量闭包，
 * 经验贝叶斯上限只是给定观测分箱的样本内拟合上限，博弈/识别上限只说明该玩具模型内的策略性表达效应，
 * 不构成真实世界可识别性、真实测谎/欺骗识别能力、真实读心或临床/商业净收益的证明；真实数据、伦理审批与外部效度仍待 ACC-02。
 */

export const IDENTIFIABILITY_DEFAULTS = Object.freeze({
  schemaVersion: '1.0',
  evidenceLevel: 'synthetic_or_toolchain_only',
  conflict: Object.freeze({
    criterion: 'tv',
    tvThreshold: 0.2,
    jsThreshold: 0.05,
    minLabelSamples: 5,
    minRecords: 6,
    binCount: 4,
    smoothing: 0,
  }),
  synthetic: Object.freeze({
    labels: Object.freeze(['calm', 'joy', 'stress', 'load']),
    observations: Object.freeze(['low', 'mid', 'high']),
    emissions: Object.freeze({
      calm: Object.freeze([0.7, 0.25, 0.05]),
      joy: Object.freeze([0.68, 0.27, 0.05]),
      stress: Object.freeze([0.08, 0.27, 0.65]),
      load: Object.freeze([0.1, 0.25, 0.65]),
    }),
    perLabel: 30,
    seed: 20261224,
  }),
  channel: Object.freeze({
    types: Object.freeze(['calm', 'stress']),
    observations: Object.freeze(['low', 'mid', 'high']),
    prior: Object.freeze([0.6, 0.4]),
    distributions: Object.freeze({
      calm: Object.freeze([0.6, 0.3, 0.1]),
      stress: Object.freeze([0.1, 0.3, 0.6]),
      neutral: Object.freeze([0.4, 0.4, 0.2]),
    }),
    actions: Object.freeze(['truthful', 'mask', 'exaggerate', 'mimic']),
    maskStrength: 0.7,
    exaggerateGain: 0.3,
    actionCost: Object.freeze({ truthful: 0, mask: 0.15, exaggerate: 0.05, mimic: 0.25 }),
  }),
  baseRate: Object.freeze({ sensitivity: 0.9, specificity: 0.9, prevalence: 0.1 }),
  claim: Object.freeze({ chanceLevel: 0.5, requireSignalAudit: true }),
  game: Object.freeze({ tvPoolThreshold: 1e-9, accuracyTieTolerance: 1e-12 }),
});

const CAVEAT = '可识别性与社会信号审计仅以合成冲突记录、理想化离散信号渠道与玩具博弈枚举及工具链验证；观测分箱、阈值、平滑、渠道分布、动作成本、先验与声明门禁字段均为理想化/启发式设定；等价类只是给定样本与阈值下混淆图的连通分量闭包，经验贝叶斯准确率只是给定观测分箱的样本内拟合上限，博弈与识别上限只说明该玩具模型内的策略性表达效应，不构成真实世界可识别性、真实测谎/欺骗识别能力、真实读心或临床/商业净收益的证明；不代表真实人类情绪/负荷识别准确率、真实欺骗检测能力或真实合成-真实等价；真实数据、伦理审批与外部效度仍待 ACC-02。';
const ENVELOPE = { evidenceLevel: IDENTIFIABILITY_DEFAULTS.evidenceLevel, noAccuracyClaim: true, caveat: CAVEAT };
const CFG = IDENTIFIABILITY_DEFAULTS.conflict;
const CH = IDENTIFIABILITY_DEFAULTS.channel;
const ACTIONS = CH.actions;
const DECEPTION_TARGETS = ['deception', 'concealment', 'lying', 'lie', 'deceit', '欺骗', '掩饰', '说谎'];

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isFiniteNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isStr = (v) => typeof v === 'string' && v.trim().length > 0;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round6 = (v) => {
  if (!isFiniteNum(v)) return 0;
  const r = Math.round(v * 1e6) / 1e6;
  return r === 0 ? 0 : r;
};
const roundOrNull = (v) => (isFiniteNum(v) ? round6(v) : null);
const intOpt = (v, def, lo, hi) => {
  if (v === undefined || v === null) return def;
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) return def;
  return clamp(Math.trunc(n), lo, hi);
};
const numOpt = (v, def, lo, hi) => {
  if (v === undefined || v === null) return def;
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) return def;
  return clamp(n, lo, hi);
};
const pushWarn = (arr, w) => { if (!arr.includes(w)) arr.push(w); };
function mulberry32(a) {
  let t = a | 0;
  return function () {
    t = (t + 0x6d2b79f5) | 0;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}
function entropyBits(probs) {
  let h = 0;
  for (const p of probs) if (isFiniteNum(p) && p > 1e-15) h -= p * Math.log2(p);
  return h < 0 ? 0 : h;
}
function normalizeProbs(arr) {
  if (!Array.isArray(arr) || arr.length === 0) return null;
  if (arr.some((v) => !isFiniteNum(v) || v < 0)) return null;
  const s = arr.reduce((a, b) => a + b, 0);
  if (!(s > 0)) return null;
  return arr.map((v) => v / s);
}
function extractRows(input) {
  if (Array.isArray(input)) return input;
  if (isObj(input) && Array.isArray(input.rows)) return input.rows;
  if (isObj(input) && isObj(input.data) && Array.isArray(input.data.rows)) return input.data.rows;
  return null;
}
function roundArr(arr) { return arr.map(round6); }

// ---------------------------------------------------------------------------
// 观测分布散度与渠道互信息
// ---------------------------------------------------------------------------
/**
 * observationDivergence(pObsA, pObsB, opts) — 两个离散观测分布的散度（`microx-observation-divergence`）。
 * pObsA/pObsB：非负有限数值数组（等长、和>0；自动归一化）。输出：tv=0.5·Σ|p−q|、jsBits=0.5·KL(p‖m)+0.5·KL(q‖m)（base 2，m=(p+q)/2）、
 *   overlap=Σmin(p,q)=1−tv、bhattacharyya=Σ√(p·q)、hellingerSq=1−bhattacharyya、identical=(tv≤1e-12)。
 * 退化：invalid-input/dim-mismatch/empty-input/invalid-distribution。
 */
export function observationDivergence(pObsA, pObsB, opts = {}) {
  const base = { schema: 'microx-observation-divergence', available: false, ...ENVELOPE };
  if (!Array.isArray(pObsA) || !Array.isArray(pObsB)) return { ...base, reason: 'invalid-input' };
  if (pObsA.length === 0 || pObsB.length === 0) return { ...base, reason: 'empty-input' };
  if (pObsA.length !== pObsB.length) return { ...base, reason: 'dim-mismatch', nA: pObsA.length, nB: pObsB.length };
  const p = normalizeProbs(pObsA);
  const q = normalizeProbs(pObsB);
  if (!p || !q) return { ...base, reason: 'invalid-distribution' };
  const n = p.length;
  let tv = 0; let overlap = 0; let bc = 0; let js = 0;
  for (let i = 0; i < n; i++) {
    tv += 0.5 * Math.abs(p[i] - q[i]);
    overlap += Math.min(p[i], q[i]);
    bc += Math.sqrt(p[i] * q[i]);
    const m = 0.5 * (p[i] + q[i]);
    if (p[i] > 1e-15) js += 0.5 * p[i] * Math.log2(p[i] / m);
    if (q[i] > 1e-15) js += 0.5 * q[i] * Math.log2(q[i] / m);
  }
  tv = clamp(tv, 0, 1);
  overlap = clamp(overlap, 0, 1);
  bc = clamp(bc, 0, 1);
  js = Math.max(0, js);
  return {
    ...base, available: true, reason: null, nCategories: n, tv: round6(tv), jsBits: round6(js), overlap: round6(overlap),
    bhattacharyya: round6(bc), hellingerSq: round6(Math.max(0, 1 - bc)), identical: tv <= 1e-12,
  };
}

/**
 * channelMutualInformation(channel, prior, opts) — 离散渠道的类型-观测互信息（`microx-channel-mi`）。
 * channel：{type0:[...], type1:[...], ...}（每行非负、和>0、等长；自动归一化）或数组的数组；prior：与类型数等长的非负先验（默认均匀；自动归一化）。
 * 输出 typeEntropyBits=H(T)、obsEntropyBits=H(O)、conditionalEntropyBits=H(O|T)（=H(T|O) 不在输出；输出 conditionalEntropyBits 与 typeGivenObsEntropyBits）、
 *   miBits=H(O)−H(O|T)=H(T)−H(T|O)、normalizedMi=miBits/H(T)（H(T)=0 时 null 并告警 zero-type-entropy）、marginalObs、prior、types。
 * 退化：invalid-input/invalid-channel/invalid-prior/zero-entropy。
 */
export function channelMutualInformation(channel, prior, opts = {}) {
  const base = { schema: 'microx-channel-mi', available: false, ...ENVELOPE };
  let names = null;
  let rows = null;
  if (Array.isArray(channel)) rows = channel;
  else if (isObj(channel)) { names = Object.keys(channel); rows = names.map((k) => channel[k]); }
  if (!rows || rows.length === 0) return { ...base, reason: 'invalid-input' };
  if (rows.some((r) => !Array.isArray(r))) return { ...base, reason: 'invalid-channel' };
  const K = rows.length;
  const nobs = rows[0].length;
  if (nobs === 0 || rows.some((r) => r.length !== nobs)) return { ...base, reason: 'invalid-channel' };
  const qs = rows.map(normalizeProbs);
  if (qs.some((r) => r === null)) return { ...base, reason: 'invalid-channel' };
  let pr;
  if (prior === undefined || prior === null) pr = new Array(K).fill(1 / K);
  else {
    pr = normalizeProbs(prior);
    if (!pr || pr.length !== K) return { ...base, reason: 'invalid-prior' };
  }
  const types = names || Array.from({ length: K }, (_, i) => `type${i + 1}`);
  const hT = entropyBits(pr);
  const marg = new Array(nobs).fill(0);
  for (let t = 0; t < K; t++) for (let o = 0; o < nobs; o++) marg[o] += pr[t] * qs[t][o];
  const hO = entropyBits(marg);
  let hOgivenT = 0;
  for (let t = 0; t < K; t++) hOgivenT += pr[t] * entropyBits(qs[t]);
  const mi = Math.max(0, hO - hOgivenT);
  const warnings = [];
  if (hT <= 1e-12) pushWarn(warnings, 'zero-type-entropy');
  if (hO <= 1e-12) pushWarn(warnings, 'zero-obs-entropy');
  return {
    ...base, available: true, reason: null, types: [...types], prior: roundArr(pr), marginalObs: roundArr(marg),
    typeEntropyBits: round6(hT), obsEntropyBits: round6(hO), conditionalEntropyBits: round6(hOgivenT),
    typeGivenObsEntropyBits: round6(Math.max(0, hT - mi)), miBits: round6(mi), normalizedMi: hT > 1e-12 ? round6(mi / hT) : null, warnings,
  };
}

// ---------------------------------------------------------------------------
// 等价类（混淆图连通分量）
// ---------------------------------------------------------------------------
/**
 * identifiabilityClasses(pairs, labels, opts) — 由混淆对构建等价类（`microx-identifiability-classes`）。
 * pairs：[{a,b,tv?,jsBits?}]；labels：标签顺序（缺省由 pairs 首次出现顺序推断）；opts：criterion('tv'|'js'，默认 tv)、tvThreshold(0.2)、
 *   jsThreshold(0.05)。混淆边：criterion 对应散度 ≤ 阈值；等价类=混淆图的连通分量（并查集；类顺序按 labels 中最早出现的标签）。
 * 输出 classes[{id:'EC1'.., labels, size, identifiable, maxTv, minSeparationTv}]（maxTv=类内对最大 TV（无对内对为 0）；
 *   minSeparationTv=与其它类任一对的最小 TV（仅 1 类时 null））、ambiguousClasses（size>1 的类对象）、identifiableLabels（单元素类标签）、
 *   classOf{label:classId}、thresholdUsed/criterion。退化：invalid-input/empty-input/invalid-labels（labels 非字符串数组）。
 */
export function identifiabilityClasses(pairsInput, labelsInput, opts = {}) {
  const o = isObj(opts) ? opts : {};
  const base = { schema: 'microx-identifiability-classes', available: false, ...ENVELOPE };
  let pairs = pairsInput;
  let labels = labelsInput;
  if (isObj(pairsInput) && Array.isArray(pairsInput.pairs)) {
    pairs = pairsInput.pairs;
    if (!labels) labels = pairsInput.labels;
  }
  if (!Array.isArray(pairs)) return { ...base, reason: 'invalid-input' };
  if (!Array.isArray(labels) || labels.length === 0) {
    if (pairs.length === 0) return { ...base, reason: 'empty-input' };
    const seen = [];
    for (const p of pairs) { if (isObj(p)) { if (isStr(p.a) && !seen.includes(p.a)) seen.push(p.a); if (isStr(p.b) && !seen.includes(p.b)) seen.push(p.b); } }
    labels = seen;
  }
  if (!labels.every((l) => isStr(l))) return { ...base, reason: 'invalid-labels' };
  const criterion = o.criterion === 'js' ? 'js' : 'tv';
  const tvThreshold = numOpt(o.tvThreshold, CFG.tvThreshold, 0, 1);
  const jsThreshold = numOpt(o.jsThreshold, CFG.jsThreshold, 0, 2);
  const thresholdUsed = criterion === 'js' ? jsThreshold : tvThreshold;
  const idx = new Map(labels.map((l, i) => [l, i]));
  const parent = labels.map((_, i) => i);
  const find = (i) => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
  const union = (i, j) => { const a = find(i); const b = find(j); if (a !== b) parent[Math.max(a, b)] = Math.min(a, b); };
  const pairTv = new Map();
  const seenPair = new Set();
  const normPairs = [];
  for (const p of pairs) {
    if (!isObj(p) || !isStr(p.a) || !isStr(p.b) || p.a === p.b) continue;
    if (!idx.has(p.a) || !idx.has(p.b)) continue;
    const key = p.a < p.b ? `${p.a}\u0000${p.b}` : `${p.b}\u0000${p.a}`;
    if (seenPair.has(key)) continue;
    seenPair.add(key);
    const tv = isFiniteNum(p.tv) ? p.tv : null;
    const jsBits = isFiniteNum(p.jsBits) ? p.jsBits : null;
    const metric = criterion === 'js' ? (jsBits ?? Infinity) : (tv ?? Infinity);
    normPairs.push({ a: p.a, b: p.b, tv, jsBits, metric });
    if (metric <= thresholdUsed + 1e-12) union(idx.get(p.a), idx.get(p.b));
    if (tv !== null) pairTv.set(key, tv);
  }
  // 类（按 labels 顺序）
  const groups = new Map();
  for (const l of labels) { const r = find(idx.get(l)); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(l); }
  const rootOf = new Map();
  const rawClasses = [...groups.entries()].map(([r, ls], i) => ({ id: `EC${i + 1}`, root: r, labels: ls }));
  for (const c of rawClasses) for (const l of c.labels) rootOf.set(l, c.root);
  const classes = rawClasses.map((c) => {
    let maxTv = 0;
    for (let i = 0; i < c.labels.length; i++) for (let j = i + 1; j < c.labels.length; j++) {
      const key = c.labels[i] < c.labels[j] ? `${c.labels[i]}\u0000${c.labels[j]}` : `${c.labels[j]}\u0000${c.labels[i]}`;
      const tv = pairTv.get(key);
      if (tv !== undefined && tv > maxTv) maxTv = tv;
    }
    let minSep = null;
    for (const p of normPairs) {
      if (p.tv === null) continue;
      const ra = rootOf.get(p.a); const rb = rootOf.get(p.b);
      if (ra !== rb && (ra === c.root || rb === c.root)) { if (minSep === null || p.tv < minSep) minSep = p.tv; }
    }
    return { id: c.id, labels: c.labels, size: c.labels.length, identifiable: c.labels.length === 1, maxTv: round6(maxTv), minSeparationTv: roundOrNull(minSep) };
  });
  const classOf = {};
  for (const c of classes) for (const l of c.labels) classOf[l] = c.id;
  return {
    ...base, available: true, reason: null, labels: [...labels], pairs: normPairs.length, classes, classOf,
    ambiguousClasses: classes.filter((c) => c.size > 1), identifiableLabels: classes.filter((c) => c.size === 1).flatMap((c) => c.labels),
    criterion, thresholdUsed: round6(thresholdUsed), thresholds: { tvThreshold: round6(tvThreshold), jsThreshold: round6(jsThreshold) },
  };
}

// ---------------------------------------------------------------------------
// 合成冲突数据生成器
// ---------------------------------------------------------------------------
/**
 * simulateConflictRecords(opts) — 合成观测-标签冲突记录（`microx-conflict-synthetic`，syntheticOnly/noAccuracyClaim）。
 * opts：labels（≥2 唯一非空字符串，默认 calm/joy/stress/load）、observations（≥2 唯一非空字符串，默认 low/mid/high）、
 *   emissions{label:[...]}（每行长度=观测数、非负、和>0；默认 calm[.7,.25,.05]/joy[.68,.27,.05]/stress[.08,.27,.65]/load[.1,.25,.65]）、
 *   perLabel(1–2000，默认 30；每个标签采样数)、seed(默认 20261224)。按标签顺序、每标签 perLabel 次用确定性 mulberry32 采样观测类别，
 *   行 {t, label, observation}。输出 rows/n/labelCounts/observationCounts/options/warnings；
 *   退化：invalid-labels/invalid-observations/invalid-emissions/invalid-input（labels/observations/emissions 类型或维度错误）。
 */
export function simulateConflictRecords(opts = {}) {
  const o = isObj(opts) ? opts : {};
  const base = { schema: 'microx-conflict-synthetic', available: false, syntheticOnly: true, noAccuracyClaim: true, evidenceLevel: 'synthetic_only', caveat: CAVEAT };
  if (opts !== null && opts !== undefined && !isObj(opts)) return { ...base, reason: 'invalid-input' };
  const labels = o.labels === undefined ? [...IDENTIFIABILITY_DEFAULTS.synthetic.labels] : o.labels;
  if (!Array.isArray(labels) || labels.length < 2 || labels.some((l) => !isStr(l))) return { ...base, reason: 'invalid-labels' };
  const labelNames = labels.map((l) => l.trim());
  if (new Set(labelNames).size !== labelNames.length) return { ...base, reason: 'invalid-labels' };
  const observations = o.observations === undefined ? [...IDENTIFIABILITY_DEFAULTS.synthetic.observations] : o.observations;
  if (!Array.isArray(observations) || observations.length < 2 || observations.some((v) => !isStr(v))) return { ...base, reason: 'invalid-observations' };
  const obsNames = observations.map((v) => v.trim());
  if (new Set(obsNames).size !== obsNames.length) return { ...base, reason: 'invalid-observations' };
  let emissionsSrc = o.emissions === undefined ? IDENTIFIABILITY_DEFAULTS.synthetic.emissions : o.emissions;
  if (!isObj(emissionsSrc)) return { ...base, reason: 'invalid-emissions' };
  const emissions = {};
  for (const label of labelNames) {
    const row = emissionsSrc[label];
    if (!Array.isArray(row) || row.length !== obsNames.length || row.some((v) => !isFiniteNum(v) || v < 0) || !(row.reduce((a, b) => a + b, 0) > 0)) return { ...base, reason: 'invalid-emissions', label };
    const sum = row.reduce((a, b) => a + b, 0);
    emissions[label] = row.map((v) => v / sum);
  }
  const perLabel = intOpt(o.perLabel, IDENTIFIABILITY_DEFAULTS.synthetic.perLabel, 1, 2000);
  const seed = intOpt(o.seed, IDENTIFIABILITY_DEFAULTS.synthetic.seed, -2147483648, 2147483647);
  const rng = mulberry32(seed);
  const rows = [];
  let t = 0;
  for (const label of labelNames) {
    const cum = [];
    let acc = 0;
    for (const p of emissions[label]) { acc += p; cum.push(acc); }
    for (let i = 0; i < perLabel; i++) {
      const u = rng();
      let k = 0;
      while (k < cum.length - 1 && u > cum[k]) k += 1;
      rows.push({ t, label, observation: obsNames[k] });
      t += 1;
    }
  }
  const labelCounts = {};
  const observationCounts = {};
  for (const l of labelNames) labelCounts[l] = perLabel;
  for (const v of obsNames) observationCounts[v] = 0;
  for (const r of rows) observationCounts[r.observation] = (observationCounts[r.observation] || 0) + 1;
  return {
    ...base, available: true, reason: null, rows, n: rows.length, labelCounts, observationCounts,
    options: { perLabel, seed, labels: labelNames, observations: obsNames, emissions: Object.fromEntries(labelNames.map((l) => [l, roundArr(emissions[l])])) }, warnings: [],
  };
}

// ---------------------------------------------------------------------------
// 可识别性审计（观测-标签冲突 → 等价类 + 上限）
// ---------------------------------------------------------------------------
function extractRecord(row) {
  if (!isObj(row)) return null;
  let label = null;
  for (const k of ['label', 'state', 'condition', 'truth']) if (label === null && isStr(row[k])) label = row[k].trim();
  if (label === null) return null;
  let obs = null;
  for (const k of ['observation', 'obs', 'signal', 'cue']) {
    if (obs === null && row[k] !== undefined && row[k] !== null) {
      const v = row[k];
      if (isFiniteNum(v) || isStr(v)) { obs = isStr(v) ? v.trim() : v; break; }
    }
  }
  if (obs === null) return null;
  if (typeof obs === 'string' && obs.length === 0) return null;
  return { label, obs };
}

/**
 * auditIdentifiability(records, opts) — 观测-标签冲突可识别性审计（`microx-identifiability-audit`）。
 * records：数组或 {rows}，每项 {label|state|condition, observation|obs|signal|cue}（观测为字符串类别或有限数值）。
 * opts：criterion('tv'|'js'，默认 tv；非法回退 tv 并告警)、tvThreshold(0–1，默认 0.2)、jsThreshold(≥0，默认 0.05)、
 *   minLabelSamples(每个标签进入审计的最少记录数，默认 5)、minRecords(默认 6)、binCount(2–20，默认 4；无 binEdges 时数值观测等宽分箱)、
 *   binEdges(递增数值边界数组，长度≥2；数值观测按 [e0,e1),…,[e_{k-1},e_k] 分箱，越界夹取并告警)、smoothing(≥0，默认 0；条件分布 Laplace 平滑)。
 * 流程：提取有效记录（非法跳过计数）→ 字符串观测按类别、数值观测按箱（键 b0..b{k-1}）→ 标签计数 < minLabelSamples 的标签列入 excludedLabels
 *   → 对可识别标签：P(obs|label)（可平滑）→ 两两 observationDivergence（tv/jsBits/overlap/bhattacharyya）→ confusable = 散度 ≤ 阈值
 *   → identifiabilityClasses 连通分量 = 等价类（单元素=可识别、多元素=歧义等价类）→ 冲突箱/冲突质量/熵/MI/经验贝叶斯准确率上限。
 * 输出：classes/ambiguousClasses/identifiableLabels/classOf/confusablePairs/pairs/conditionals/counts/bins/conflictBins/conflictMass/
 *   labelEntropyBits/conditionalEntropyBits/mutualInformationBits/normalizedMi/empiricalBayesAccuracy/empiricalBayesError/
 *   majorityBaselineAccuracy/accuracyGainOverMajority/excludedLabels/n/skipped/thresholds/options/warnings。
 * 退化：invalid-input/empty-input/no-valid-records/too-few-labels/too-few-eligible-labels/too-few-records/
 *   invalid-bin-edges（binEdges 提供但非法时回退等宽分箱并告警，不退化）。
 */
export function auditIdentifiability(records, opts = {}) {
  const o = isObj(opts) ? opts : {};
  const base = { schema: 'microx-identifiability-audit', available: false, ...ENVELOPE };
  const rows = extractRows(records);
  if (!rows) return { ...base, reason: 'invalid-input' };
  if (rows.length === 0) return { ...base, reason: 'empty-input' };
  const warnings = [];
  let criterion = o.criterion === undefined || o.criterion === null ? CFG.criterion : o.criterion;
  if (criterion !== 'tv' && criterion !== 'js') { criterion = 'tv'; pushWarn(warnings, 'invalid-criterion-fallback-tv'); }
  const tvThreshold = numOpt(o.tvThreshold, CFG.tvThreshold, 0, 1);
  const jsThreshold = numOpt(o.jsThreshold, CFG.jsThreshold, 0, 2);
  const minLabelSamples = intOpt(o.minLabelSamples, CFG.minLabelSamples, 1, 100000);
  const minRecords = intOpt(o.minRecords, CFG.minRecords, 2, 100000);
  const binCount = intOpt(o.binCount, CFG.binCount, 2, 20);
  const smoothing = numOpt(o.smoothing, CFG.smoothing, 0, 10);
  if (smoothing > 0) pushWarn(warnings, 'smoothing-applied');
  const parsed = [];
  let skipped = 0;
  for (const row of rows) {
    const r = extractRecord(row);
    if (r) parsed.push(r); else skipped += 1;
  }
  if (parsed.length === 0) return { ...base, reason: 'no-valid-records', skipped };
  const labelsAll = [...new Set(parsed.map((r) => r.label))].sort();
  if (labelsAll.length < 2) return { ...base, reason: 'too-few-labels', n: parsed.length, labels: labelsAll, skipped };
  if (parsed.length < minRecords) return { ...base, reason: 'too-few-records', n: parsed.length, minRecords, skipped };
  const labelCountsAll = {};
  for (const l of labelsAll) labelCountsAll[l] = 0;
  for (const r of parsed) labelCountsAll[r.label] += 1;
  const eligible = labelsAll.filter((l) => labelCountsAll[l] >= minLabelSamples);
  const excludedLabels = labelsAll.filter((l) => labelCountsAll[l] < minLabelSamples).map((l) => ({ label: l, n: labelCountsAll[l] }));
  if (excludedLabels.length > 0) pushWarn(warnings, 'labels-excluded');
  if (eligible.length < 2) return { ...base, reason: 'too-few-eligible-labels', eligible, excludedLabels, minLabelSamples, skipped };
  const eligSet = new Set(eligible);
  const usable = parsed.filter((r) => eligSet.has(r.label));
  if (usable.length < minRecords) return { ...base, reason: 'too-few-records', n: usable.length, minRecords, skipped };
  // 观测类型：全部数值 → 分箱；否则字符串类别（数字转字符串）
  const numeric = usable.every((r) => isFiniteNum(r.obs));
  let categories = [];
  let binEdges = null;
  let keyOf;
  if (numeric) {
    const vals = usable.map((r) => r.obs);
    if (Array.isArray(o.binEdges)) {
      const be = o.binEdges;
      if (be.length >= 2 && be.every(isFiniteNum) && be.every((v, i) => i === 0 || v > be[i - 1])) binEdges = be.slice();
      else { pushWarn(warnings, 'invalid-bin-edges-fallback-equal-width'); binEdges = null; }
    }
    if (!binEdges) {
      let mn = Infinity; let mx = -Infinity;
      for (const v of vals) { if (v < mn) mn = v; if (v > mx) mx = v; }
      if (mx - mn <= 1e-12) { binEdges = [mn, mn]; } else {
        const K = binCount;
        binEdges = Array.from({ length: K + 1 }, (_, i) => (i === K ? mx : mn + ((mx - mn) * i) / K));
      }
    }
    const nb = Math.max(1, binEdges.length - 1);
    categories = Array.from({ length: nb }, (_, i) => `b${i}`);
    const tol = 1e-12;
    let clamped = false;
    keyOf = (v) => {
      if (nb === 1) return 'b0';
      if (v < binEdges[0] - tol) { clamped = true; return 'b0'; }
      if (v > binEdges[nb] + tol) { clamped = true; return `b${nb - 1}`; }
      for (let i = 0; i < nb; i++) {
        const lo = binEdges[i]; const hi = binEdges[i + 1];
        if (i === nb - 1 ? v <= hi + tol : (v >= lo - tol && v < hi - tol)) return `b${i}`;
      }
      if (v < binEdges[0]) { clamped = true; return 'b0'; }
      clamped = true;
      return `b${nb - 1}`;
    };
    for (const r of usable) keyOf(r.obs);
    if (clamped) pushWarn(warnings, 'out-of-range-clamped');
  } else {
    categories = [...new Set(usable.map((r) => (typeof r.obs === 'number' ? round6(r.obs).toString() : r.obs)))].sort();
    keyOf = (v) => (typeof v === 'number' ? round6(v).toString() : v);
  }
  const nCats = categories.length;
  const catIdx = new Map(categories.map((c, i) => [c, i]));
  const counts = {};
  for (const l of eligible) counts[l] = new Array(nCats).fill(0);
  for (const r of usable) { const i = catIdx.get(keyOf(r.obs)); if (i !== undefined) counts[r.label][i] += 1; }
  // 条件分布（可平滑）
  const conditionals = {};
  for (const l of eligible) {
    const tot = counts[l].reduce((a, b) => a + b, 0);
    conditionals[l] = roundArr(counts[l].map((c) => (c + smoothing) / (tot + smoothing * nCats)));
  }
  // 两两散度
  const pairs = [];
  for (let i = 0; i < eligible.length; i++) for (let j = i + 1; j < eligible.length; j++) {
    const a = eligible[i]; const b = eligible[j];
    const div = observationDivergence(counts[a].map((c) => c + smoothing), counts[b].map((c) => c + smoothing));
    const metric = criterion === 'js' ? div.jsBits : div.tv;
    const confusable = metric <= (criterion === 'js' ? jsThreshold : tvThreshold) + 1e-12;
    pairs.push({ a, b, tv: div.tv, jsBits: div.jsBits, overlap: div.overlap, bhattacharyya: div.bhattacharyya, confusable });
  }
  const classesRes = identifiabilityClasses(pairs, eligible, { criterion, tvThreshold, jsThreshold });
  const classes = classesRes.classes;
  const ambiguousClasses = classes.filter((c) => c.size > 1);
  const identifiableLabels = classesRes.identifiableLabels;
  if (ambiguousClasses.length > 0) pushWarn(warnings, 'ambiguous-equivalence-class');
  if (identifiableLabels.length === 0) pushWarn(warnings, 'no-identifiable-labels');
  // 冲突箱 / 熵 / 经验贝叶斯上限（仅 eligible 标签与记录）
  const N = usable.length;
  const labelCounts = {};
  for (const l of eligible) labelCounts[l] = counts[l].reduce((a, b) => a + b, 0);
  const labelPrior = eligible.map((l) => labelCounts[l] / N);
  const labelEntropy = entropyBits(labelPrior);
  const obsTotals = new Array(nCats).fill(0);
  for (const l of eligible) for (let c = 0; c < nCats; c++) obsTotals[c] += counts[l][c];
  let conditionalEntropy = 0; let bayesCorrect = 0; let conflictMass = 0;
  const bins = [];
  const conflictBins = [];
  for (let c = 0; c < nCats; c++) {
    const tot = obsTotals[c];
    if (tot === 0) continue;
    const post = {}; const lc = {};
    let maxCount = 0; let majorityLabel = eligible[0];
    for (const l of eligible) {
      lc[l] = counts[l][c];
      post[l] = round6(counts[l][c] / tot);
      if (counts[l][c] > maxCount) { maxCount = counts[l][c]; majorityLabel = l; }
    }
    const majorityShare = maxCount / tot;
    const ent = entropyBits(eligible.map((l) => counts[l][c] / tot));
    conditionalEntropy += (tot / N) * ent;
    bayesCorrect += maxCount;
    const mixed = eligible.filter((l) => counts[l][c] > 0).length >= 2;
    if (mixed) conflictMass += tot;
    const bin = {
      bin: categories[c], n: tot, labelCounts: lc, labelPosterior: post, majorityLabel, majorityShare: round6(majorityShare),
      impurity: round6(1 - majorityShare), entropyBits: round6(ent), mixed,
      ...(numeric ? { range: [round6(binEdges[c]), round6(binEdges[c + 1])] } : {}),
    };
    bins.push(bin);
    if (mixed) conflictBins.push(bin);
  }
  const conditionalEntropyBits = conditionalEntropy;
  const mi = Math.max(0, labelEntropy - conditionalEntropyBits);
  const empiricalBayesAccuracy = bayesCorrect / N;
  const majorityBaselineAccuracy = Math.max(...labelPrior);
  const conflictMassShare = conflictMass / N;
  if (conflictMassShare > 0) pushWarn(warnings, 'conflict-bins-present');
  return {
    ...base, available: true, reason: null, n: N, nInput: parsed.length, skipped, observationType: numeric ? 'numeric-binned' : 'categorical',
    labels: eligible, excludedLabels, binEdges: numeric ? binEdges.map(round6) : null, bins: categories, counts,
    conditionals, pairs, confusablePairs: pairs.filter((p) => p.confusable), classOf: classesRes.classOf, classes, ambiguousClasses,
    identifiableLabels, labelCounts, labelPrior: Object.fromEntries(eligible.map((l, i) => [l, round6(labelPrior[i])])),
    labelEntropyBits: round6(labelEntropy), conditionalEntropyBits: round6(conditionalEntropyBits), mutualInformationBits: round6(mi),
    normalizedMi: labelEntropy > 1e-12 ? round6(mi / labelEntropy) : null,
    conflictBins, conflictMass: round6(conflictMassShare), conflictBinCount: conflictBins.length, obsBins: bins,
    empiricalBayesAccuracy: round6(empiricalBayesAccuracy), empiricalBayesError: round6(1 - empiricalBayesAccuracy),
    majorityBaselineAccuracy: round6(majorityBaselineAccuracy), accuracyGainOverMajority: round6(empiricalBayesAccuracy - majorityBaselineAccuracy),
    majorityLabelOverall: eligible[labelPrior.indexOf(Math.max(...labelPrior))],
    thresholds: { criterion, tvThreshold: round6(tvThreshold), jsThreshold: round6(jsThreshold), minLabelSamples, minRecords, smoothing: round6(smoothing) },
    options: { binCount, binEdges: numeric && Array.isArray(o.binEdges) && binEdges && binEdges.length === o.binEdges.length && o.binEdges.every((v, i) => v === binEdges[i]) ? o.binEdges.slice() : null, numeric },
    warnings,
  };
}

// ---------------------------------------------------------------------------
// 社会信号渠道与策略性表达
// ---------------------------------------------------------------------------
/**
 * signalingChannel(opts) — 社会信号渠道与策略性表达动作分布（`microx-signaling-channel`）。
 * opts：types（二元发送者类型，默认 ['calm','stress']；须 2 个唯一非空字符串）、observations（≥2 唯一非空字符串，默认 low/mid/high）、
 *   distributions{type0,type1,neutral}（每行与观测等长、非负、和>0；默认 calm[.6,.3,.1]/stress[.1,.3,.6]/neutral[.4,.4,.2]）、
 *   prior（2 个非负数，默认 [.6,.4]；自动归一化）、maskStrength(0–1，默认 0.7)、exaggerateGain(0–1，默认 0.3)、
 *   actionCost{truthful,mask,exaggerate,mimic}（各 0–1，缺省/非法回退默认 0/0.15/0.05/0.25）。
 * 动作：truthful=本类型渠道分布；mask=(1−m)·q_type+m·q_neutral；exaggerate=normalize(max(0,(1+g)·q_type−g·q_other))；
 *   mimic=另一类型渠道分布。默认手算：calm mask [.46,.37,.17]、stress mask [.31,.37,.32]、calm exaggerate [.714286,.285714,0]、
 *   stress exaggerate [0,.285714,.714286]、calm mimic=stress 分布 [.1,.3,.6]、stress mimic=calm 分布 [.6,.3,.1]。
 * 输出 actions{type:{action:[...]}}、actionCost、prior、types、observations、neutral、maskStrength、exaggerateGain、actionsList、warnings；
 * 退化：invalid-input/invalid-types/invalid-observations/invalid-channel/invalid-prior。
 */
export function signalingChannel(opts = {}) {
  const o = isObj(opts) ? opts : {};
  const base = { schema: 'microx-signaling-channel', available: false, ...ENVELOPE };
  if (opts !== null && opts !== undefined && !isObj(opts)) return { ...base, reason: 'invalid-input' };
  const types = o.types === undefined ? [...CH.types] : o.types;
  if (!Array.isArray(types) || types.length !== 2 || types.some((t) => !isStr(t)) || types[0].trim() === types[1].trim()) return { ...base, reason: 'invalid-types' };
  const typeNames = types.map((t) => t.trim());
  const observations = o.observations === undefined ? [...CH.observations] : o.observations;
  if (!Array.isArray(observations) || observations.length < 2 || observations.some((v) => !isStr(v))) return { ...base, reason: 'invalid-observations' };
  const obsNames = observations.map((v) => v.trim());
  if (new Set(obsNames).size !== obsNames.length) return { ...base, reason: 'invalid-observations' };
  const nobs = obsNames.length;
  const distSrc = o.distributions === undefined ? CH.distributions : o.distributions;
  if (!isObj(distSrc)) return { ...base, reason: 'invalid-channel' };
  const q = {};
  for (const key of [typeNames[0], typeNames[1], 'neutral']) {
    const row = distSrc[key];
    const norm = normalizeProbs(row);
    if (!Array.isArray(row) || row.length !== nobs || row.some((v) => !isFiniteNum(v) || v < 0)) return { ...base, reason: 'invalid-channel', field: key };
    if (!norm) return { ...base, reason: 'invalid-channel', field: key };
    q[key] = norm;
  }
  let prior;
  if (o.prior === undefined || o.prior === null) prior = [...CH.prior];
  else {
    if (!Array.isArray(o.prior) || o.prior.length !== 2 || o.prior.some((v) => !isFiniteNum(v) || v < 0) || !(o.prior[0] + o.prior[1] > 0)) return { ...base, reason: 'invalid-prior' };
    prior = [o.prior[0] / (o.prior[0] + o.prior[1]), o.prior[1] / (o.prior[0] + o.prior[1])];
  }
  const maskStrength = numOpt(o.maskStrength, CH.maskStrength, 0, 1);
  const exaggerateGain = numOpt(o.exaggerateGain, CH.exaggerateGain, 0, 1);
  const warnings = [];
  const costSrc = isObj(o.actionCost) ? o.actionCost : {};
  for (const k of Object.keys(costSrc)) if (!ACTIONS.includes(k)) pushWarn(warnings, `unknown-action-cost-${k}-ignored`);
  const actionCost = {};
  for (const a of ACTIONS) {
    const def = CH.actionCost[a];
    const v = costSrc[a];
    if (v === undefined || v === null) actionCost[a] = def;
    else if (isFiniteNum(v) && v >= 0 && v <= 1) actionCost[a] = v;
    else { actionCost[a] = def; pushWarn(warnings, `invalid-action-cost-${a}-fallback-default`); }
  }
  const actions = {};
  for (let ti = 0; ti < 2; ti++) {
    const t = typeNames[ti];
    const other = typeNames[1 - ti];
    const qt = q[t]; const qo = q[other]; const qn = q.neutral;
    const maskRaw = qt.map((v, j) => (1 - maskStrength) * v + maskStrength * qn[j]);
    const mask = normalizeProbs(maskRaw) || qt.slice();
    const exRaw = qt.map((v, j) => Math.max(0, (1 + exaggerateGain) * v - exaggerateGain * qo[j]));
    let ex = normalizeProbs(exRaw);
    if (!ex) { ex = qt.slice(); pushWarn(warnings, 'exaggerate-degenerate-fallback'); }
    actions[t] = { truthful: roundArr(qt), mask: roundArr(mask), exaggerate: roundArr(ex), mimic: roundArr(qo) };
  }
  const neutralRounded = roundArr(q.neutral);
  return {
    ...base, available: true, reason: null, types: typeNames, observations: obsNames, prior: roundArr(prior), neutral: neutralRounded,
    distributions: Object.fromEntries([...typeNames, 'neutral'].map((k) => [k, roundArr(q[k])])),
    maskStrength: round6(maskStrength), exaggerateGain: round6(exaggerateGain), actionCost: Object.fromEntries(ACTIONS.map((a) => [a, round6(actionCost[a])])),
    actions, actionsList: [...ACTIONS], warnings,
  };
}

function receiverRuleFromMask(mask, nobs, obsNames) {
  const alarmSet = [];
  for (let j = 0; j < nobs; j++) if (mask & (1 << j)) alarmSet.push(obsNames[j]);
  return { mask, alarmSet };
}
function accuracyOf(distA, distB, prior, mask, nobs) {
  // 类型0应不告警、类型1应告警
  let acc = 0;
  for (let j = 0; j < nobs; j++) {
    const alarm = (mask & (1 << j)) !== 0;
    if (!alarm) acc += prior[0] * distA[j];
    if (alarm) acc += prior[1] * distB[j];
  }
  return acc;
}
function noAlarmProb(dist, mask, nobs) {
  let p = 0;
  for (let j = 0; j < nobs; j++) if ((mask & (1 << j)) === 0) p += dist[j];
  return p;
}

/**
 * simulateSignalingGame(opts) — 策略性表达/掩饰的 Bayesian 信号博弈模拟（`microx-signaling-game`）。
 * opts：透传 signalingChannel（types/observations/distributions/prior/maskStrength/exaggerateGain/actionCost）。
 * 模型：类型 T∈{types[0],types[1]}（先验 prior；types[1] 为接收者“告警/识别为压力”正类）；发送者按类型选择表达动作 a∈{truthful,mask,exaggerate,mimic}
 *   并产生观测分布 Q_{T,a}；接收者仅看到观测，纯策略 = 对观测类别子集告警（2^nobs 条规则）。
 *   发送者收益：两种类型都偏好“不被告警”（P(no alarm | T,a,rule) − actionCost(a)），服务“掩饰动机”；接收者收益 = 分类准确率
 *   （类型0不告警、类型1告警）。
 * 枚举：全部纯发送者策略（动作×动作 = 4²）与全部纯接收者规则，计算发送者最优反应（按类型逐类最大化收益，允许并列）与接收者最优反应
 *   （最大化准确率，容差 1e-12 内并列均视为最优）；纯策略纳什均衡 = 双方均无严格有利偏离的 (sender, rule) 对（按发送者枚举序、规则 mask 升序）。
 * 输出：senderStrategies[{id, actions:{type:action}, induced, tv, leakageBits, pooling, receiverBestRule:{mask,alarmSet}, receiverBestAccuracy,
 *   senderPayoff:{type:payoff}, expectedSenderPayoff}]、receiverRules[{mask,alarmSet}]、equilibria[{senderId, sender:{type:action}, receiver:{mask,alarmSet},
 *   senderPayoff, expectedSenderPayoff, receiverAccuracy, baselineAccuracy, accuracyGain, tv, pooling, leakageBits}]、pureEquilibriumCount、
 *   selected（equilibria[0] 或 null）、baselineAccuracy=max(prior)、selectedAccuracyGain、warnings（无纯均衡 no-pure-equilibrium；极化/池化提示）。
 * 退化同 signalingChannel；opts 非对象回退默认。
 */
export function simulateSignalingGame(opts = {}) {
  const o = isObj(opts) ? opts : {};
  const ch = signalingChannel(o);
  const base = { schema: 'microx-signaling-game', available: false, ...ENVELOPE };
  if (!ch.available) return { ...base, reason: ch.reason, field: ch.field ?? null };
  const types = ch.types;
  const [t0, t1] = types;
  const obs = ch.observations;
  const nobs = obs.length;
  const prior = ch.prior.map((v) => v / (ch.prior[0] + ch.prior[1]));
  const warnings = [];
  for (const w of ch.warnings) pushWarn(warnings, w);
  const nRules = 1 << nobs;
  const rules = Array.from({ length: nRules }, (_, m) => receiverRuleFromMask(m, nobs, obs));
  const accSpace = []; // [senderIndex][ruleMask]
  const senderList = [];
  for (let i = 0; i < ACTIONS.length; i++) for (let j = 0; j < ACTIONS.length; j++) {
    const a0 = ACTIONS[i]; const a1 = ACTIONS[j];
    const d0 = ch.actions[t0][a0]; const d1 = ch.actions[t1][a1];
    const acc = new Array(nRules).fill(0);
    for (let r = 0; r < nRules; r++) acc[r] = accuracyOf(d0, d1, prior, r, nobs);
    accSpace.push(acc);
    const bestAcc = Math.max(...acc);
    const bestMasks = [];
    for (let r = 0; r < nRules; r++) if (acc[r] >= bestAcc - 1e-12) bestMasks.push(r);
    const tvRes = observationDivergence(d0, d1);
    const miRes = channelMutualInformation([d0, d1], prior);
    const pooling = tvRes.tv <= IDENTIFIABILITY_DEFAULTS.game.tvPoolThreshold;
    senderList.push({
      index: senderList.length, id: `${a0}/${a1}`, actions: { [t0]: a0, [t1]: a1 }, induced: { [t0]: d0, [t1]: d1 }, tv: tvRes.tv, leakageBits: miRes.available ? miRes.miBits : null,
      pooling, receiverBestMasks: bestMasks, receiverBestRule: rules[bestMasks[0]], receiverBestAccuracy: round6(bestAcc),
    });
  }
  const accAt = (si, mask) => accSpace[si][mask];
  // 发送者最优反应（给定规则 mask）
  const senderBestResponses = (mask) => {
    const bestA0 = []; const bestA1 = [];
    let best0 = -Infinity; let best1 = -Infinity;
    for (let i = 0; i < ACTIONS.length; i++) { const v = noAlarmProb(ch.actions[t0][ACTIONS[i]], mask, nobs) - ch.actionCost[ACTIONS[i]]; if (v > best0 + 1e-12) best0 = v; }
    for (let i = 0; i < ACTIONS.length; i++) { const v = noAlarmProb(ch.actions[t0][ACTIONS[i]], mask, nobs) - ch.actionCost[ACTIONS[i]]; if (Math.abs(v - best0) <= 1e-12) bestA0.push(ACTIONS[i]); }
    for (let i = 0; i < ACTIONS.length; i++) { const v = noAlarmProb(ch.actions[t1][ACTIONS[i]], mask, nobs) - ch.actionCost[ACTIONS[i]]; if (v > best1 + 1e-12) best1 = v; }
    for (let i = 0; i < ACTIONS.length; i++) { const v = noAlarmProb(ch.actions[t1][ACTIONS[i]], mask, nobs) - ch.actionCost[ACTIONS[i]]; if (Math.abs(v - best1) <= 1e-12) bestA1.push(ACTIONS[i]); }
    return { actions0: bestA0, actions1: bestA1 };
  };
  const bestRespByRule = rules.map((r) => senderBestResponses(r.mask));
  // 接收者最优反应（给定 sender index）
  const receiverBestBySender = senderList.map((s) => s.receiverBestMasks);
  const equilibria = [];
  for (const s of senderList) {
    for (const r of rules) {
      const br = bestRespByRule[r.mask];
      const senderOk = br.actions0.includes(s.actions[t0]) && br.actions1.includes(s.actions[t1]);
      const recvOk = receiverBestBySender[s.index].includes(r.mask);
      if (!senderOk || !recvOk) continue;
      const pay0 = round6(noAlarmProb(ch.actions[t0][s.actions[t0]], r.mask, nobs) - ch.actionCost[s.actions[t0]]);
      const pay1 = round6(noAlarmProb(ch.actions[t1][s.actions[t1]], r.mask, nobs) - ch.actionCost[s.actions[t1]]);
      const acc = accAt(s.index, r.mask);
      const tr = observationDivergence(s.induced[t0], s.induced[t1]);
      const mi = channelMutualInformation([s.induced[t0], s.induced[t1]], prior);
      equilibria.push({
        senderId: s.id, sender: { ...s.actions }, receiver: { mask: r.mask, alarmSet: [...r.alarmSet] }, senderPayoff: { [t0]: pay0, [t1]: pay1 },
        expectedSenderPayoff: round6(prior[0] * pay0 + prior[1] * pay1), receiverAccuracy: round6(acc), baselineAccuracy: round6(Math.max(prior[0], prior[1])),
        accuracyGain: round6(acc - Math.max(prior[0], prior[1])), tv: tr.tv, pooling: tr.tv <= IDENTIFIABILITY_DEFAULTS.game.tvPoolThreshold, leakageBits: mi.available ? mi.miBits : null,
      });
    }
  }
  if (equilibria.length === 0) pushWarn(warnings, 'no-pure-equilibrium');
  if (equilibria.length > 0 && equilibria.every((e) => e.pooling)) pushWarn(warnings, 'all-equilibria-pooling');
  if (equilibria.length > 0 && equilibria.every((e) => e.accuracyGain <= 0)) pushWarn(warnings, 'no-equilibrium-accuracy-gain');
  const baselineAccuracy = Math.max(prior[0], prior[1]);
  const selected = equilibria.length > 0 ? equilibria[0] : null;
  return {
    ...base, available: true, reason: null, types, observations: obs, prior: roundArr(prior), actionsList: [...ACTIONS], actionCost: { ...ch.actionCost },
    maskStrength: ch.maskStrength, exaggerateGain: ch.exaggerateGain, baselineAccuracy: round6(baselineAccuracy),
    receiverRules: rules.map((r) => ({ mask: r.mask, alarmSet: [...r.alarmSet] })),
    senderStrategies: senderList, equilibria, pureEquilibriumCount: equilibria.length, selected, selectedAccuracyGain: selected ? selected.accuracyGain : null,
    warnings,
  };
}

/**
 * strategicDetectionBound(opts) — 策略性表达下的识别上限（`microx-detection-bound`）。
 * opts：透传 signalingChannel。仅考虑纯发送者策略（动作×动作）与纯接收者规则（观测告警子集），不考虑动作成本（成本只影响均衡，不影响上限）。
 * 对每个发送者策略 s：induced 分布、TV、leakageBits、pooling（TV≤1e-9）、bayesAccuracy(s)=接收者已知 s 后的最优准确率=max_r Acc(s,r)。
 * 上限：baselineAccuracy=max(prior)；stackelbergValue=min_s max_r Acc(s,r)（接收者先观察策略再最优响应的最坏情形，接收者视角的保证上限），
 *   stackelbergStrategies=达到最小值的策略 id 列表（通常为池化策略：truthful/mimic 等），strategicLeakage=stackelbergValue−baselineAccuracy；
 *   maximinValue=max_r min_s Acc(s,r)（接收者先承诺纯规则的保证下界）、maximinReceiverRule（首个达到的规则）、adversaryResponse
 *   （对该规则使准确率最小的发送者策略 id）；minBayesAccuracy/maxBayesAccuracy；poolingStrategyCount；maxAccuracyStrategy（首个性状）。
 * 输出 strategies[{id, actions, bayesAccuracy, bestMasks, tv, leakageBits, pooling}]、bounds{...}、warnings（strategicLeakage<=0 时 'pooling-nullifies-detection-advantage'）。
 * 退化同 signalingChannel。
 */
export function strategicDetectionBound(opts = {}) {
  const o = isObj(opts) ? opts : {};
  const ch = signalingChannel(o);
  const base = { schema: 'microx-detection-bound', available: false, ...ENVELOPE };
  if (!ch.available) return { ...base, reason: ch.reason, field: ch.field ?? null };
  const types = ch.types; const [t0, t1] = types; const obs = ch.observations; const nobs = obs.length;
  const prior = ch.prior.map((v) => v / (ch.prior[0] + ch.prior[1]));
  const nRules = 1 << nobs;
  const warnings = [];
  for (const w of ch.warnings) pushWarn(warnings, w);
  const strategies = [];
  for (let i = 0; i < ACTIONS.length; i++) for (let j = 0; j < ACTIONS.length; j++) {
    const a0 = ACTIONS[i]; const a1 = ACTIONS[j];
    const d0 = ch.actions[t0][a0]; const d1 = ch.actions[t1][a1];
    let best = -Infinity; const bestMasks = [];
    const accs = [];
    for (let r = 0; r < nRules; r++) { const a = accuracyOf(d0, d1, prior, r, nobs); accs.push(a); if (a > best + 1e-12) best = a; }
    for (let r = 0; r < nRules; r++) if (accs[r] >= best - 1e-12) bestMasks.push(r);
    const tvRes = observationDivergence(d0, d1);
    const mi = channelMutualInformation([d0, d1], prior);
    strategies.push({
      id: `${a0}/${a1}`, actions: { [t0]: a0, [t1]: a1 }, induced: { [t0]: d0, [t1]: d1 }, accs, bayesAccuracy: best, bestMasks,
      tv: tvRes.tv, leakageBits: mi.available ? mi.miBits : null, pooling: tvRes.tv <= IDENTIFIABILITY_DEFAULTS.game.tvPoolThreshold,
    });
  }
  const baselineAccuracy = Math.max(prior[0], prior[1]);
  let minBayes = Infinity; let maxBayes = -Infinity;
  for (const s of strategies) { if (s.bayesAccuracy < minBayes) minBayes = s.bayesAccuracy; if (s.bayesAccuracy > maxBayes) maxBayes = s.bayesAccuracy; }
  const stackelbergStrategies = strategies.filter((s) => s.bayesAccuracy <= minBayes + 1e-12).map((s) => s.id);
  // maximin：接收者先选纯规则，发送者再选使准确率最低的策略
  let maximinValue = -Infinity; let maximinRule = null; let maximinAdversary = null;
  const perRuleWorst = [];
  for (let r = 0; r < nRules; r++) {
    let worst = Infinity; let worstId = null;
    for (const s of strategies) { if (s.accs[r] < worst - 1e-12) { worst = s.accs[r]; worstId = s.id; } }
    perRuleWorst.push({ mask: r, worstAccuracy: round6(worst), adversary: worstId });
    if (worst > maximinValue + 1e-12) { maximinValue = worst; maximinRule = r; maximinAdversary = worstId; }
  }
  const strategicLeakage = Math.max(0, minBayes - baselineAccuracy);
  if (strategicLeakage <= 1e-12) pushWarn(warnings, 'pooling-nullifies-detection-advantage');
  const poolingStrategyCount = strategies.filter((s) => s.pooling).length;
  const strategiesOut = strategies.map((s) => ({
    id: s.id, actions: s.actions, induced: s.induced, bayesAccuracy: round6(s.bayesAccuracy), bestMasks: s.bestMasks, tv: s.tv, leakageBits: s.leakageBits, pooling: s.pooling,
  }));
  const worstStrategy = strategies.find((s) => s.bayesAccuracy <= minBayes + 1e-12);
  const bestStrategy = strategies.find((s) => s.bayesAccuracy >= maxBayes - 1e-12);
  return {
    ...base, available: true, reason: null, types, observations: obs, prior: roundArr(prior),
    strategies: strategiesOut, comparableStrategyCount: strategies.length,
    bounds: {
      baselineAccuracy: round6(baselineAccuracy), stackelbergValue: round6(minBayes), maximinValue: round6(maximinValue), strategicLeakage: round6(strategicLeakage),
      minBayesAccuracy: round6(minBayes), maxBayesAccuracy: round6(maxBayes), poolingStrategyCount,
      stackelbergStrategies, maximinReceiverRule: receiverRuleFromMask(maximinRule, nobs, obs), maximinAdversary: maximinAdversary,
      worstStrategy: worstStrategy ? { id: worstStrategy.id, actions: { ...worstStrategy.actions }, tv: worstStrategy.tv, leakageBits: worstStrategy.leakageBits, pooling: worstStrategy.pooling } : null,
      bestStrategy: bestStrategy ? { id: bestStrategy.id, actions: { ...bestStrategy.actions }, tv: bestStrategy.tv, leakageBits: bestStrategy.leakageBits } : null,
      perRuleWorst: perRuleWorst.map((x) => ({ ...x, alarmSet: receiverRuleFromMask(x.mask, nobs, obs).alarmSet })),
    },
    warnings,
  };
}

// ---------------------------------------------------------------------------
// 基率上限
// ---------------------------------------------------------------------------
/**
 * deceptionBaseRateCeiling(params) — 检测/识别指标的基率上限（`microx-detection-base-rate`）。
 * params：{sensitivity∈[0,1], specificity∈[0,1], prevalence∈(0,1)}（缺省字段用 IDENTIFIABILITY_DEFAULTS.baseRate=.9/.9/.1；非数值或越界→invalid-parameters）。
 * PPV=se·π/(se·π+(1−sp)(1−π))（分母为 0 时 null 并告警 degenerate-zero-alarms）、NPV=sp(1−π)/(sp(1−π)+(1−se)π)、
 *   accuracy=se·π+sp(1−π)、alarmRate=se·π+(1−sp)(1−π)、falseAlarmShare=1−PPV（阳性报警中假阳性占比；null 时 null）、
 *   likelihoodRatioPos=se/(1−sp)（sp=1 时 null）、likelihoodRatioNeg=(1−se)/sp。
 * 手算：se .9/sp .9/π .1 → PPV .5、NPV .987805、accuracy .9、alarmRate .18、falseAlarmShare .5、LR+ 9、LR− .111111；π .05 → PPV .321429、alarmRate .14。
 * 退化：invalid-parameters（附 field: sensitivity|specificity|prevalence）。
 */
export function deceptionBaseRateCeiling(params = {}) {
  const p = isObj(params) ? params : {};
  const base = { schema: 'microx-detection-base-rate', available: false, ...ENVELOPE };
  const D = IDENTIFIABILITY_DEFAULTS.baseRate;
  const se = p.sensitivity === undefined || p.sensitivity === null ? D.sensitivity : p.sensitivity;
  const sp = p.specificity === undefined || p.specificity === null ? D.specificity : p.specificity;
  const pi = p.prevalence === undefined || p.prevalence === null ? D.prevalence : p.prevalence;
  if (!isFiniteNum(se)) return { ...base, reason: 'invalid-parameters', field: 'sensitivity' };
  if (!isFiniteNum(sp)) return { ...base, reason: 'invalid-parameters', field: 'specificity' };
  if (!isFiniteNum(pi)) return { ...base, reason: 'invalid-parameters', field: 'prevalence' };
  if (se < 0 || se > 1 || sp < 0 || sp > 1 || pi <= 0 || pi >= 1) {
    const field = pi <= 0 || pi >= 1 ? 'prevalence' : (se < 0 || se > 1 ? 'sensitivity' : 'specificity');
    return { ...base, reason: 'invalid-parameters', field };
  }
  const warnings = [];
  const tp = se * pi; const fn = (1 - se) * pi; const fp = (1 - sp) * (1 - pi); const tn = sp * (1 - pi);
  const alarmRate = tp + fp;
  const ppv = alarmRate > 1e-15 ? tp / alarmRate : null;
  if (ppv === null) pushWarn(warnings, 'degenerate-zero-alarms');
  const npvDen = sp * (1 - pi) + (1 - se) * pi;
  const npv = npvDen > 1e-15 ? tn / npvDen : null;
  return {
    ...base, available: true, reason: null, sensitivity: round6(se), specificity: round6(sp), prevalence: round6(pi),
    ppv: roundOrNull(ppv), npv: roundOrNull(npv), accuracy: round6(tp + tn), alarmRate: round6(alarmRate),
    falseAlarmShare: ppv === null ? null : round6(1 - ppv), falseDiscoveryRate: ppv === null ? null : round6(1 - ppv),
    truePositiveRate: round6(se), falsePositiveRate: round6(1 - sp), missRate: round6(1 - se),
    likelihoodRatioPos: 1 - sp > 1e-12 ? round6(se / (1 - sp)) : null, likelihoodRatioNeg: sp > 1e-12 ? round6((1 - se) / sp) : null,
    cellProbabilities: { tp: round6(tp), fp: round6(fp), fn: round6(fn), tn: round6(tn) }, warnings,
  };
}

// ---------------------------------------------------------------------------
// 社会信号/欺骗检测声明审计
// ---------------------------------------------------------------------------
/**
 * auditSocialClaim(claim, opts) — 社会信号/欺骗检测声明审计（`microx-social-claim-audit`）。
 * claim：{claimId?, target('deception'|'concealment'|'lying'|'lie'|'deceit'|'state'|...), task('constrained-game'|'unconstrained-life'|...),
 *   taskBoundaryDeclared?, cueScope('face-only'|'multimodal'|...), realDataVerified?, independentTest?, preRegistered?,
 *   channelAudited?, strategicGameAudited?, claimedMetric?, ci95?, chanceLevel?}
 * opts：{chanceLevel=0.5, requireSignalAudit=true}。七道门禁：
 *   1) task-scope：欺骗/掩饰类（target ∈ deception 别名）须 task='constrained-game' 且 taskBoundaryDeclared=true（否则 unconstrained-deception-not-supported）；
 *      非欺骗类通过（仅记录 task）。
 *   2) cue-scope：欺骗类须 cueScope='multimodal'（否则 face-only-insufficient 或 cue-scope-insufficient）；非欺骗类通过（face-only 告警 face-only-limited）。
 *   3) real-data-verified：realDataVerified===true（否则 real-data-unverified）；通过时告警 verification-caller-declared。
 *   4) independent-test：independentTest===true（否则 evaluation-not-independent）。
 *   5) pre-registered：preRegistered===true（否则 not-preregistered）。
 *   6) signal-audited（requireSignalAudit 时）：channelAudited===true 且 strategicGameAudited===true（否则 channel-not-audited / strategic-game-not-audited）；
 *      requireSignalAudit=false 时通过并告警 signal-audit-not-required。
 *   7) uncertainty：无 claimedMetric → 通过；否则须有限、> chanceLevel 且 ci95=[lo,hi] 有限、lo>chanceLevel
 *      （非数/坏 CI → metric-uncertain；claimedMetric≤chance → metric-not-above-chance；ci95[0]≤chance → metric-not-significant）。
 * 结论：support：欺骗类全部通过 → 'bounded-task-only'（永不 real-data-claimable；始终告警 general-deception-claim-not-supported，claimable=false）；
 *   任一失败 → 'not-supportable'；非欺骗类全部通过 → 'real-data-claimable'（claimable=true），否则 'not-supportable'。
 * 输出 claimId/target/isDeception/support/claimable/gates/reasons/warnings/declared/options；退化 invalid-claim（非对象）。
 */
export function auditSocialClaim(claim, opts = {}) {
  const o = isObj(opts) ? opts : {};
  const base = { schema: 'microx-social-claim-audit', available: false, ...ENVELOPE };
  if (!isObj(claim)) return { ...base, reason: 'invalid-claim' };
  const warnings = [];
  const W = (w) => pushWarn(warnings, w);
  const targetRaw = isStr(claim.target) ? claim.target.trim() : null;
  const isDeception = targetRaw !== null && DECEPTION_TARGETS.includes(targetRaw.toLowerCase());
  if (isDeception) W('general-deception-claim-not-supported');
  const task = isStr(claim.task) ? claim.task.trim() : null;
  const cueScope = isStr(claim.cueScope) ? claim.cueScope.trim() : null;
  const requireSignalAudit = o.requireSignalAudit !== false;
  const chanceOpt = numOpt(o.chanceLevel ?? claim.chanceLevel, IDENTIFIABILITY_DEFAULTS.claim.chanceLevel, 0, 0.99);
  const gate = (id, passed, reason, detail) => ({ id, passed: !!passed, reason: passed ? null : reason, detail: detail ?? null });
  const gates = [];
  // 1) task-scope
  if (!isDeception) gates.push(gate('task-scope', true, null, { task }));
  else if (task === 'constrained-game' && claim.taskBoundaryDeclared === true) gates.push(gate('task-scope', true, null, { task, taskBoundaryDeclared: true }));
  else if (task === 'constrained-game') gates.push(gate('task-scope', false, 'task-boundary-not-declared', { task }));
  else gates.push(gate('task-scope', false, 'unconstrained-deception-not-supported', { task }));
  // 2) cue-scope
  if (!isDeception) {
    if (cueScope === 'face-only') W('face-only-limited');
    gates.push(gate('cue-scope', true, null, { cueScope }));
  } else if (cueScope === 'multimodal') gates.push(gate('cue-scope', true, null, { cueScope }));
  else if (cueScope === 'face-only') gates.push(gate('cue-scope', false, 'face-only-insufficient', { cueScope }));
  else gates.push(gate('cue-scope', false, 'cue-scope-insufficient', { cueScope }));
  // 3) real-data-verified
  if (claim.realDataVerified === true) { gates.push(gate('real-data-verified', true, null, { callerDeclared: true })); W('verification-caller-declared'); }
  else gates.push(gate('real-data-verified', false, 'real-data-unverified', null));
  // 4) independent-test
  if (claim.independentTest === true) gates.push(gate('independent-test', true, null, null));
  else gates.push(gate('independent-test', false, 'evaluation-not-independent', null));
  // 5) pre-registered
  if (claim.preRegistered === true) gates.push(gate('pre-registered', true, null, null));
  else gates.push(gate('pre-registered', false, 'not-preregistered', null));
  // 6) signal-audited
  if (!requireSignalAudit) { gates.push(gate('signal-audited', true, null, { required: false })); W('signal-audit-not-required'); }
  else if (claim.channelAudited === true && claim.strategicGameAudited === true) gates.push(gate('signal-audited', true, null, { channelAudited: true, strategicGameAudited: true }));
  else if (claim.channelAudited !== true) gates.push(gate('signal-audited', false, 'channel-not-audited', null));
  else gates.push(gate('signal-audited', false, 'strategic-game-not-audited', null));
  // 7) uncertainty
  const hasMetric = claim.claimedMetric !== undefined && claim.claimedMetric !== null;
  if (!hasMetric) gates.push(gate('uncertainty', true, null, { claimedMetric: null }));
  else if (!isFiniteNum(claim.claimedMetric) || !Array.isArray(claim.ci95) || claim.ci95.length !== 2 || !claim.ci95.every(isFiniteNum) || claim.ci95[1] < claim.ci95[0]) {
    gates.push(gate('uncertainty', false, 'metric-uncertain', { claimedMetric: isFiniteNum(claim.claimedMetric) ? claim.claimedMetric : null }));
  } else if (!(claim.claimedMetric > chanceOpt)) {
    gates.push(gate('uncertainty', false, 'metric-not-above-chance', { claimedMetric: round6(claim.claimedMetric), chanceLevel: round6(chanceOpt) }));
  } else if (!(claim.ci95[0] > chanceOpt)) {
    gates.push(gate('uncertainty', false, 'metric-not-significant', { ci95: [round6(claim.ci95[0]), round6(claim.ci95[1])], chanceLevel: round6(chanceOpt) }));
  } else gates.push(gate('uncertainty', true, null, { claimedMetric: round6(claim.claimedMetric), ci95: [round6(claim.ci95[0]), round6(claim.ci95[1])], chanceLevel: round6(chanceOpt) }));
  const allPass = gates.every((g) => g.passed);
  const support = isDeception ? (allPass ? 'bounded-task-only' : 'not-supportable') : (allPass ? 'real-data-claimable' : 'not-supportable');
  const claimable = support === 'real-data-claimable';
  const reasons = gates.filter((g) => !g.passed).map((g) => g.reason);
  return {
    ...base, available: true, reason: null, claimId: isStr(claim.claimId) ? claim.claimId.trim() : null, target: targetRaw, isDeception, support, claimable, gates, reasons, warnings,
    declared: {
      task, taskBoundaryDeclared: claim.taskBoundaryDeclared === true, cueScope, realDataVerified: claim.realDataVerified === true, independentTest: claim.independentTest === true,
      preRegistered: claim.preRegistered === true, channelAudited: claim.channelAudited === true, strategicGameAudited: claim.strategicGameAudited === true,
      claimedMetric: hasMetric ? (isFiniteNum(claim.claimedMetric) ? round6(claim.claimedMetric) : null) : null,
      ci95: Array.isArray(claim.ci95) && claim.ci95.length === 2 && claim.ci95.every(isFiniteNum) ? [round6(claim.ci95[0]), round6(claim.ci95[1])] : null,
    },
    options: { chanceLevel: round6(chanceOpt), requireSignalAudit },
  };
}

// ---------------------------------------------------------------------------
// 端到端审计流水线 + Markdown 报告
// ---------------------------------------------------------------------------
/**
 * runSocialSignalAudit(opts) — 可识别性与社会信号端到端审计流水线（`microx-social-signal-audit-report`）。
 * opts：records（可选观测-标签记录；缺省用 simulateConflictRecords(opts.conflictSynthetic || {}) 生成合成冲突记录）、identifiability（透传 auditIdentifiability）、
 *   channel（透传 signalingChannel/simulateSignalingGame/strategicDetectionBound；同时用于 channelMutualInformation 默认渠道）、
 *   baseRate（透传 deceptionBaseRateCeiling；缺省用 IDENTIFIABILITY_DEFAULTS.baseRate）、claim（可选声明；缺省默认“无约束生活欺骗检测+仅面部”声明）、
 *   claimOptions（透传 auditSocialClaim）。流程：可识别性审计（records 或合成）→ 渠道 + 信号博弈 + 识别上限（同一 channel 选项）→ 基率上限 →
 *   声明审计；汇总 warnings 与 summary；若渠道不可用 → available:false reason 'channel-<reason>'。
 * 输出 identifiability（含 recordsSource: 'synthetic'|'provided' 与合成记录摘要）、channel、game、bound、baseRate、claimAudit、
 *   summary{classes, ambiguousClasses, identifiableLabels, conflictMass, empiricalBayesAccuracy, miBits, pureEquilibriumCount, selected, baselineAccuracy,
 *   stackelbergValue, maximinValue, strategicLeakage, ppv, falseAlarmShare, support, claimable}、support、claimable、warnings、options。
 * 退化：渠道非法 → available:false；identifiability 不可用 → 保留子结果 available:false 并告警 identifiability-unavailable；records/claim 非法由子模块处理。
 */
export function runSocialSignalAudit(opts = {}) {
  const o = isObj(opts) ? opts : {};
  const base = { schema: 'microx-social-signal-audit-report', available: false, ...ENVELOPE };
  if (opts !== null && opts !== undefined && !isObj(opts)) return { ...base, reason: 'invalid-input' };
  const warnings = [];
  const W = (w) => pushWarn(warnings, w);
  // 1) 可识别性
  let identifiability;
  let recordsSource; let conflictRecords = null;
  if (o.records !== undefined && o.records !== null) {
    identifiability = auditIdentifiability(o.records, isObj(o.identifiability) ? o.identifiability : {});
    recordsSource = 'provided';
  } else {
    conflictRecords = simulateConflictRecords(isObj(o.conflictSynthetic) ? o.conflictSynthetic : {});
    if (conflictRecords.available) {
      identifiability = auditIdentifiability(conflictRecords.rows, isObj(o.identifiability) ? o.identifiability : {});
      recordsSource = 'synthetic';
      W('synthetic-conflict-records');
    } else {
      identifiability = { ...base, schema: 'microx-identifiability-audit', available: false, reason: `synthetic-${conflictRecords.reason}` };
      recordsSource = 'synthetic';
    }
  }
  if (!identifiability.available) { W('identifiability-unavailable'); if (identifiability.reason) W(`identifiability-${identifiability.reason}`); }
  for (const w of identifiability.warnings || []) W(w);
  // 2) 渠道/博弈/上限
  const channelOpts = isObj(o.channel) ? o.channel : {};
  const channel = signalingChannel(channelOpts);
  if (!channel.available) {
    return { ...base, reason: `channel-${channel.reason || 'unavailable'}`, channel, identifiability, recordsSource, warnings };
  }
  const game = simulateSignalingGame(channelOpts);
  const bound = strategicDetectionBound(channelOpts);
  const channelMi = channelMutualInformation([channel.distributions[channel.types[0]], channel.distributions[channel.types[1]]], channel.prior);
  for (const w of channel.warnings) W(w);
  for (const w of game.warnings) W(w);
  for (const w of bound.warnings) W(w);
  if (bound.available && bound.bounds.strategicLeakage <= 1e-12) W('strategic-sender-can-pool');
  // 3) 基率上限
  const baseRate = deceptionBaseRateCeiling(isObj(o.baseRate) ? o.baseRate : IDENTIFIABILITY_DEFAULTS.baseRate);
  // 4) 声明审计
  const defaultClaim = { claimId: 'default-deception-claim', target: 'deception', task: 'unconstrained-life', cueScope: 'face-only', realDataVerified: false, independentTest: false, preRegistered: false, channelAudited: true, strategicGameAudited: true };
  const claimIn = isObj(o.claim) ? o.claim : defaultClaim;
  const claimAudit = auditSocialClaim(claimIn, isObj(o.claimOptions) ? o.claimOptions : {});
  for (const w of claimAudit.warnings) W(w);
  const selected = game.available ? game.selected : null;
  const identOk = identifiability.available;
  const classesSummary = identOk ? identifiability.classes.map((c) => ({ id: c.id, labels: [...c.labels], size: c.size, identifiable: c.identifiable, maxTv: c.maxTv, minSeparationTv: c.minSeparationTv })) : [];
  return {
    ...base, available: true, reason: null, recordsSource, syntheticRecords: conflictRecords && conflictRecords.available ? { n: conflictRecords.n, labelCounts: conflictRecords.labelCounts, observationCounts: conflictRecords.observationCounts, options: conflictRecords.options } : null,
    identifiability, channel, channelMi, game, bound, baseRate, claimAudit,
    summary: {
      identifiabilityAvailable: identOk, classes: classesSummary, ambiguousClasses: identOk ? identifiability.ambiguousClasses.map((c) => [...c.labels]) : [],
      identifiableLabels: identOk ? [...identifiability.identifiableLabels] : [], conflictMass: identOk ? identifiability.conflictMass : null,
      empiricalBayesAccuracy: identOk ? identifiability.empiricalBayesAccuracy : null, miBits: identOk ? identifiability.mutualInformationBits : null,
      pureEquilibriumCount: game.available ? game.pureEquilibriumCount : null, selected: selected ? { senderId: selected.senderId, sender: { ...selected.sender }, receiver: { ...selected.receiver }, receiverAccuracy: selected.receiverAccuracy, accuracyGain: selected.accuracyGain, pooling: selected.pooling } : null,
      baselineAccuracy: bound.available ? bound.bounds.baselineAccuracy : null, stackelbergValue: bound.available ? bound.bounds.stackelbergValue : null,
      maximinValue: bound.available ? bound.bounds.maximinValue : null, strategicLeakage: bound.available ? bound.bounds.strategicLeakage : null,
      ppv: baseRate.available ? baseRate.ppv : null, falseAlarmShare: baseRate.available ? baseRate.falseAlarmShare : null,
      support: claimAudit.available ? claimAudit.support : null, claimable: claimAudit.available ? claimAudit.claimable : false,
    },
    support: claimAudit.available ? claimAudit.support : null, claimable: claimAudit.available ? claimAudit.claimable : false,
    warnings, options: { conflictSynthetic: conflictRecords ? conflictRecords.options : null, identifiability: isObj(o.identifiability) ? o.identifiability : {}, channel: isObj(o.channel) ? o.channel : {}, baseRate: isObj(o.baseRate) ? o.baseRate : { ...IDENTIFIABILITY_DEFAULTS.baseRate }, claimProvided: isObj(o.claim) },
  };
}

/**
 * renderSocialSignalReport(report) — 将端到端社会信号审计报告渲染为 Markdown（`microx-social-signal-markdown`）。
 * report：schema='microx-social-signal-audit-report' 的对象（无效输入 available:false reason:'invalid-report'）。
 * 输出确定性 markdown/lines：标题、边界声明、可识别性（等价类表 + 标签/冲突质量/熵/MI/经验贝叶斯上限）、策略性表达信号博弈（均衡表 + 选中的发送者/接收者/收益/准确率）、
 *   识别上限（baseline/stackelberg/maximin/strategicLeakage + 池化策略数）、基率上限、声明审计（support/claimable/gates 表/reasons/warnings）。
 */
export function renderSocialSignalReport(report) {
  const base = { schema: 'microx-social-signal-markdown', available: false, ...ENVELOPE };
  if (!isObj(report) || report.schema !== 'microx-social-signal-audit-report') return { ...base, reason: 'invalid-report' };
  const L = [];
  L.push('# 可识别性与社会信号审计报告');
  L.push('');
  L.push(`> 边界：${isStr(report.caveat) ? report.caveat : CAVEAT}`);
  L.push('');
  const id = report.identifiability;
  L.push('## 可识别性审计（观测-标签冲突 → 等价类）');
  if (!id || !id.available) {
    L.push(`- 状态：不可用（${id && id.reason ? id.reason : 'unknown'}）`);
  } else {
    L.push(`- 记录：source=${report.recordsSource}，n=${id.n}（输入有效 ${id.nInput}，跳过 ${id.skipped}，排除标签 ${id.excludedLabels.length}）；观测类型=${id.observationType}；标签=${id.labels.join(', ')}`);
    L.push(`- 阈值：criterion=${id.thresholds.criterion}，tvThreshold=${id.thresholds.tvThreshold}，jsThreshold=${id.thresholds.jsThreshold}，minLabelSamples=${id.thresholds.minLabelSamples}，smoothing=${id.thresholds.smoothing}`);
    L.push(`- 混淆图：可识别标签=[${id.identifiableLabels.join(', ') || '无'}]；歧义等价类=${id.ambiguousClasses.length}；冲突质量=${id.conflictMass}（冲突箱 ${id.conflictBinCount}）`);
    L.push(`- 信息/上限：H(label)=${id.labelEntropyBits} bits，H(label|obs)=${id.conditionalEntropyBits} bits，MI=${id.mutualInformationBits} bits（normalized=${fmt(id.normalizedMi)}）；经验贝叶斯准确率上限=${id.empiricalBayesAccuracy}（误差 ${id.empiricalBayesError}；多数类基线 ${id.majorityBaselineAccuracy}；增益 ${id.accuracyGainOverMajority}）`);
    L.push('');
    L.push('| 等价类 | 标签 | 大小 | 可识别 | 类内 maxTV | 与其它类 minTV |');
    L.push('|---|---|---|---|---|---|');
    for (const c of id.classes) L.push(`| ${c.id} | ${c.labels.join(', ')} | ${c.size} | ${c.identifiable ? '是' : '否'} | ${c.maxTv} | ${fmt(c.minSeparationTv)} |`);
    L.push('');
    if (id.confusablePairs.length) {
      L.push(`- 混淆对：${id.confusablePairs.map((p) => `${p.a}~${p.b}(TV=${p.tv}, JS=${p.jsBits})`).join('；')}`);
    }
    L.push(`- 告警：${id.warnings.length ? id.warnings.join('、') : '无'}`);
  }
  L.push('');
  const g = report.game;
  L.push('## 策略性表达/掩饰信号博弈');
  if (!g || !g.available) L.push(`- 状态：不可用（${g && g.reason ? g.reason : 'unknown'}）`);
  else {
    L.push(`- 类型=${g.types.join(' / ')}；观测=${g.observations.join(' / ')}；先验=[${g.prior.join(', ')}]；动作=${g.actionsList.join('/')}；成本=${JSON.stringify(g.actionCost)}`);
    L.push(`- 纯策略纳什均衡数=${g.pureEquilibriumCount}（发送者纯策略 ${g.senderStrategies.length} × 接收者规则 ${g.receiverRules.length}）；基线准确率=${g.baselineAccuracy}`);
    if (g.selected) {
      const s = g.selected;
      L.push(`- 选中均衡：发送者 ${s.senderId}（${Object.entries(s.sender).map(([k, v]) => `${k}→${v}`).join('，')}）；接收者告警集合 [${s.receiver.alarmSet.join(', ')}]；准确率=${s.receiverAccuracy}（增益 ${s.accuracyGain}）；TV=${s.tv}，leakageBits=${fmt(s.leakageBits)}，pooling=${s.pooling}`);
      L.push(`- 发送者收益：${Object.entries(s.senderPayoff).map(([k, v]) => `${k}=${v}`).join('，')}；期望收益=${s.expectedSenderPayoff}`);
    } else L.push('- 选中均衡：无纯策略均衡（需混合策略，见识别上限）');
    L.push(`- 告警：${g.warnings.length ? g.warnings.join('、') : '无'}`);
  }
  L.push('');
  const b = report.bound;
  L.push('## 识别上限（策略性发送者）');
  if (!b || !b.available) L.push(`- 状态：不可用（${b && b.reason ? b.reason : 'unknown'}）`);
  else {
    const bb = b.bounds;
    L.push(`- baselineAccuracy=${bb.baselineAccuracy}；stackelbergValue=${bb.stackelbergValue}（发送者最优策略：${bb.stackelbergStrategies.join(', ')}）；maximinValue=${bb.maximinValue}（接收者规则 [${bb.maximinReceiverRule.alarmSet.join(', ')}]，对抗策略 ${bb.maximinAdversary}）；strategicLeakage=${bb.strategicLeakage}`);
    L.push(`- 策略范围：minBayesAccuracy=${bb.minBayesAccuracy}，maxBayesAccuracy=${bb.maxBayesAccuracy}（最优 ${bb.bestStrategy ? bb.bestStrategy.id : '—'}），池化策略数=${bb.poolingStrategyCount}`);
    L.push(`- 告警：${b.warnings.length ? b.warnings.join('、') : '无'}`);
  }
  L.push('');
  const br = report.baseRate;
  L.push('## 基率上限（检测/识别指标）');
  if (!br || !br.available) L.push(`- 状态：不可用（${br && br.reason ? br.reason : 'unknown'}）`);
  else L.push(`- sensitivity=${br.sensitivity}，specificity=${br.specificity}，prevalence=${br.prevalence} → PPV=${fmt(br.ppv)}，NPV=${fmt(br.npv)}，accuracy=${br.accuracy}，alarmRate=${br.alarmRate}，falseAlarmShare=${fmt(br.falseAlarmShare)}，LR+=${fmt(br.likelihoodRatioPos)}`);
  L.push('');
  const ca = report.claimAudit;
  L.push('## 社会信号/欺骗检测声明审计');
  if (!ca || !ca.available) L.push(`- 状态：不可用（${ca && ca.reason ? ca.reason : 'unknown'}）`);
  else {
    L.push(`- claimId=${ca.claimId ?? '—'}；target=${ca.target ?? '—'}；isDeception=${ca.isDeception}；support=${ca.support}；claimable=${ca.claimable}`);
    L.push('');
    L.push('| 门禁 | 通过 | 原因 |');
    L.push('|---|---|---|');
    for (const gt of ca.gates) L.push(`| ${gt.id} | ${gt.passed ? '是' : '否'} | ${gt.reason ?? '—'} |`);
    L.push('');
    L.push(`- 未通过理由：${ca.reasons.length ? ca.reasons.join('、') : '无'}`);
    L.push(`- 告警：${ca.warnings.length ? ca.warnings.join('、') : '无'}`);
    L.push('- 说明：真实数据核验为调用方声明；欺骗/掩饰类声明最高仅 bounded-task-only，不构成一般测谎或读心能力。');
  }
  L.push('');
  L.push('## 综合结论');
  L.push(`- support=${report.support}；claimable=${report.claimable}；告警=${report.warnings.length ? report.warnings.join('、') : '无'}`);
  const markdown = L.join('\n');
  return { ...base, available: true, reason: null, markdown, lines: L };
}
function fmt(v) { return v === null || v === undefined ? '—' : String(v); }