/**
 * eval-governance.js — 评测防过拟合治理离线工具（候选批次 94 / 第九十四批；纯 ESM，无 DOM 依赖）
 *
 * 目标：把“精度数字”变成可审计、可复现、可证伪的评测资产：
 *  - 盲测提交协议：隐藏标签承诺（不输出原始标签，仅输出加盐 SHA-256 承诺）、
 *    模型/配置/数据 SHA-256 登记、提交次数预算、提交收据与不可变协议副本；
 *  - 模型/数据卡登记表：模型版本/哈希/用途/禁用范围 + 数据集哈希/角色/受试者数 + 评测证据等级/真实数据状态
 *    + 治理字段（负责人/审阅状态/已知局限/伦理审批）；对“未满足审批/冻结/预注册却宣称真实数据验证”fail-closed；
 *  - 测量不变性+DIF 探索性筛查：按群体键（站点/设备/语言等）对多题项量表做 configural 筛选，
 *    用“其余题项均值锚”回归 + 群体×锚交互联合 Wald（OLS，df=G−1，Holm 校正）检验载荷（metric）与截距（scalar）不变性；
 *  - 纵向预测效度：二分类结局的 AUC（确定性 bootstrap CI）、Brier/Brier skill、ECE、点二列相关、
 *    逻辑重校准截距/斜率，以及按 horizon/时间标签分层的预测效度；
 *  - 决策曲线/净获益（DCA）：逐阈值 net benefit、treat-all/treat-none 对照、确定性 bootstrap CI、
 *    最大净获益阈值与优于 treat-all/零的阈值范围。
 *
 * 零静默错误契约：
 *  - 非法/缺失/非有限输入逐条跳过并计数；不扩散 NaN/Infinity；
 *  - 退化输入返回 { available:false, reason } 而不抛错；协议/卡片缺项或伪造声明以 issues 明示；
 *  - 不修改入参；固定种子确定性可复现；输出可 JSON 往返。
 *
 * 边界声明：全部为合成夹具/合成记录与工具链验证；测量不变性为基于锚回归的探索性近似（未做完整多组 CFA
 * 与测量误差建模），预测效度/DCA 数值只验证脚本与统计管线，不代表真实读心、真实临床获益、真实准确率、
 * 真实公平性结论或诊断/测谎结论；真实数据、真实预注册与外部盲测仍待 ACC-02 合规流程。
 */

const STATE_NAMES = ['modelSha256', 'configSha256', 'dataSha256'];
const HASH_RE = /^[a-f0-9]{64}$/;

export const BLIND_PROTOCOL_DEFAULTS = Object.freeze({
  schema: 'microx-blind-protocol',
  version: 1,
  maxSubmissions: 5,
  minSubmissions: 1,
  maxSubmissionsLimit: 1000,
  minTestItems: 10,
  maxTestItems: 1000000,
  defaultSalt: 'microx-blind-salt-20261224',
  hashAlgorithm: 'sha256',
  labelCommitmentPrefix: 'microx-blind-label-commitment-v1|',
  evidenceLevel: 'synthetic_or_toolchain_only',
});

export const INVARIANCE_DEFAULTS = Object.freeze({
  groupKey: 'group',
  minGroupN: 8,
  minItems: 3,
  maxGroups: 20,
  alpha: 0.05,
  minVariance: 1e-6,
  anchor: 'mean-rest',
  evidenceLevel: 'synthetic_or_toolchain_only',
});

export const VALIDITY_DEFAULTS = Object.freeze({
  minSamples: 20,
  bootstrapResamples: 200,
  bootstrapMinValid: 20,
  eceBins: 10,
  seed: 42,
  minPrediction: 0,
  maxPrediction: 1,
  evidenceLevel: 'synthetic_or_toolchain_only',
});

export const DCA_DEFAULTS = Object.freeze({
  thresholds: Object.freeze([0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9, 0.95]),
  minSamples: 20,
  bootstrapResamples: 200,
  bootstrapMinValid: 20,
  seed: 42,
  alpha: 0.05,
  maxThresholds: 99,
  evidenceLevel: 'synthetic_or_toolchain_only',
});

const CARD_REVIEW_STATUS = ['draft', 'reviewed', 'approved'];
const CARD_EVIDENCE_LEVELS = ['synthetic_only', 'synthetic_or_toolchain_only', 'real_data_verified'];
const CARD_REAL_STATUS = ['real_data_unverified', 'real_data_verified'];

const CAVEAT = '评测治理工具链（盲测协议/模型数据卡/测量不变性筛查/预测效度与决策曲线）仅以合成夹具与离线记录验证流程；不代表真实读心、真实临床净获益、真实准确率、真实公平性/不变性或诊断/测谎结论；真实数据、预注册与外部盲测仍待 ACC-02。';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isFiniteNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isNonEmptyStr = (v) => typeof v === 'string' && v.trim().length > 0;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round6 = (v) => {
  if (!isFiniteNum(v)) return 0;
  const r = Math.round(v * 1e6) / 1e6;
  return r === 0 ? 0 : r;
};
const roundOrNull = (v) => (isFiniteNum(v) ? round6(v) : null);
const intOpt = (v, def, lo, hi) => {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) return def;
  return clamp(Math.trunc(n), lo, hi);
};
const numOpt = (v, def, lo, hi) => {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) return def;
  return clamp(n, lo, hi);
};
const objOpt = (v) => (isObj(v) ? v : {});
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const pushWarning = (warnings, text, cap = 20) => { if (warnings.length < cap) warnings.push(text); };

// ---------------------------------------------------------------------------
// 纯 JS SHA-256（同步、浏览器/Node 通用；用于协议/收据/标签承诺/卡片哈希）
// ---------------------------------------------------------------------------
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);
const rotr = (x, n) => ((x >>> n) | (x << (32 - n))) >>> 0;

/** 同步 SHA-256（UTF-8 文本 → 64 位小写十六进制）。 */
export function sha256Hex(input) {
  const text = typeof input === 'string' ? input : input == null ? '' : String(input);
  const bytes = new TextEncoder().encode(text);
  const bitLen = bytes.length * 8;
  const paddedLen = ((bytes.length + 9 + 63) >> 6) << 6;
  const msg = new Uint8Array(paddedLen);
  msg.set(bytes);
  msg[bytes.length] = 0x80;
  const dv = new DataView(msg.buffer);
  dv.setUint32(paddedLen - 8, Math.floor(bitLen / 4294967296));
  dv.setUint32(paddedLen - 4, bitLen >>> 0);
  const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const w = new Uint32Array(64);
  for (let off = 0; off < paddedLen; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = (rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3)) >>> 0;
      const s1 = (rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10)) >>> 0;
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7];
    for (let i = 0; i < 64; i++) {
      const S1 = (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) >>> 0;
      const ch = ((e & f) ^ (~e & g)) >>> 0;
      const t1 = (hh + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) >>> 0;
      const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
      const t2 = (S0 + maj) >>> 0;
      hh = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h[0] = (h[0] + a) >>> 0; h[1] = (h[1] + b) >>> 0; h[2] = (h[2] + c) >>> 0; h[3] = (h[3] + d) >>> 0;
    h[4] = (h[4] + e) >>> 0; h[5] = (h[5] + f) >>> 0; h[6] = (h[6] + g) >>> 0; h[7] = (h[7] + hh) >>> 0;
  }
  return Array.from(h).map((x) => x.toString(16).padStart(8, '0')).join('');
}

function canonicalJson(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v === undefined ? null : v);
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(v[k])}`).join(',')}}`;
}

const normalizeHash = (v) => (typeof v === 'string' ? v.trim().toLowerCase() : '');

// ---------------------------------------------------------------------------
// 盲测提交协议
// ---------------------------------------------------------------------------
function labelCommitment(labels, salt) {
  return sha256Hex(`${BLIND_PROTOCOL_DEFAULTS.labelCommitmentPrefix}${canonicalJson(labels)}|${salt}`);
}

function validateHashInput(v, label, issues) {
  if (v == null || v === '') { issues.push({ code: `missing-${label}`, field: label, message: `缺少 ${label}` }); return ''; }
  const h = normalizeHash(v);
  if (!HASH_RE.test(h)) { issues.push({ code: `invalid-${label}`, field: label, message: `${label} 需为 64 位小写十六进制 SHA-256` }); return ''; }
  return h;
}

/**
 * 由清单创建盲测协议：校验必填项/哈希/标签数量，隐藏标签仅输出加盐 SHA-256 承诺。
 * 缺项/非法返回 available:false + reason + issues（不抛错）。
 * @param {object} manifest
 * @param {object} [opts]
 */
export function createBlindProtocol(manifest, opts = {}) {
  const m = objOpt(manifest);
  const o = objOpt(opts);
  const D = BLIND_PROTOCOL_DEFAULTS;
  const issues = [];
  const protocolId = isNonEmptyStr(m.protocolId) ? m.protocolId.trim() : (isNonEmptyStr(o.protocolId) ? o.protocolId.trim() : '');
  if (!protocolId) issues.push({ code: 'missing-protocol-id', field: 'protocolId', message: '缺少 protocolId' });
  const modelSha256 = validateHashInput(m.modelSha256, 'model-sha256', issues);
  const configSha256 = validateHashInput(m.configSha256, 'config-sha256', issues);
  const dataSha256 = validateHashInput(m.dataSha256, 'data-sha256', issues);
  let testItems = m.testItems;
  if (testItems == null) issues.push({ code: 'missing-test-items', field: 'testItems', message: '缺少 testItems' });
  else if (!Number.isInteger(testItems) || testItems <= 0) issues.push({ code: 'invalid-test-items', field: 'testItems', message: 'testItems 需为正整数' });
  else if (testItems < D.minTestItems) issues.push({ code: 'too-few-test-items', field: 'testItems', message: `testItems 至少 ${D.minTestItems}` });
  else if (testItems > D.maxTestItems) issues.push({ code: 'too-many-test-items', field: 'testItems', message: `testItems 至多 ${D.maxTestItems}` });

  let maxSubmissions = m.maxSubmissions == null ? D.maxSubmissions : m.maxSubmissions;
  if (!Number.isInteger(maxSubmissions) || maxSubmissions < D.minSubmissions || maxSubmissions > D.maxSubmissionsLimit) {
    issues.push({ code: 'invalid-max-submissions', field: 'maxSubmissions', message: `maxSubmissions 需为 ${D.minSubmissions}–${D.maxSubmissionsLimit} 的整数` });
    maxSubmissions = D.maxSubmissions;
  }
  const labels = Array.isArray(m.hiddenLabels) ? m.hiddenLabels : (Array.isArray(m.labels) ? m.labels : null);
  if (!labels) issues.push({ code: 'missing-hidden-labels', field: 'hiddenLabels', message: '缺少 hiddenLabels 数组' });
  else if (!labels.length) issues.push({ code: 'empty-hidden-labels', field: 'hiddenLabels', message: 'hiddenLabels 不能为空' });
  else {
    const badIdx = labels.findIndex((v) => !(typeof v === 'number' && Number.isFinite(v)) && typeof v !== 'string' && typeof v !== 'boolean');
    if (badIdx >= 0) issues.push({ code: 'invalid-hidden-label', field: 'hiddenLabels', index: badIdx, message: 'hiddenLabels 仅允许有限数字/字符串/布尔值' });
    if (Number.isInteger(testItems) && labels.length !== testItems) {
      issues.push({ code: 'label-count-mismatch', field: 'hiddenLabels', message: `hiddenLabels 数量 ${labels.length} 与 testItems ${testItems} 不一致` });
    }
  }
  const saltRaw = isNonEmptyStr(o.salt) ? o.salt : (isNonEmptyStr(m.salt) ? m.salt : D.defaultSalt);
  if (issues.length) {
    return {
      schema: D.schema, available: false, reason: issues[0].code, issues, protocol: null,
      evidenceLevel: D.evidenceLevel, noAccuracyClaim: true, caveat: CAVEAT,
    };
  }
  const labelCommit = labelCommitment(labels, saltRaw);
  const datasetName = isNonEmptyStr(m.datasetName) ? m.datasetName.trim() : 'unspecified-dataset';
  const protocol = {
    schema: D.schema,
    version: D.version,
    available: true,
    protocolId,
    datasetName,
    modelSha256,
    configSha256,
    dataSha256,
    testItems,
    hiddenLabelsExposed: false,
    labelCount: labels.length,
    labelCommitment: labelCommit,
    maxSubmissions,
    submissionCount: 0,
    remainingSubmissions: maxSubmissions,
    status: 'open',
    submissions: [],
    hashAlgorithm: D.hashAlgorithm,
    evidenceLevel: D.evidenceLevel,
    noAccuracyClaim: true,
    caveat: CAVEAT,
  };
  return { schema: D.schema, available: true, issues: [], protocol, evidenceLevel: D.evidenceLevel, noAccuracyClaim: true, caveat: CAVEAT };
}

/**
 * 校验盲测协议结构与预算一致性；可选传入 hiddenLabels/salt 复核标签承诺；缺项/非法返回 valid:false + issues。
 * @param {object} protocol
 * @param {object} [opts] { hiddenLabels?, salt?, maxSubmissionsLimit? }
 */
export function verifyBlindProtocol(protocol, opts = {}) {
  const D = BLIND_PROTOCOL_DEFAULTS;
  const base = { schema: 'microx-blind-protocol-verification', evidenceLevel: D.evidenceLevel, noAccuracyClaim: true, caveat: CAVEAT };
  if (!isObj(protocol)) {
    const issues = [{ code: 'invalid-protocol', field: 'protocol', message: '协议不是对象' }];
    return { ...base, available: false, valid: false, status: 'invalid', reason: 'invalid-protocol', issues, checks: { schema: false, identifiers: false, hashes: false, labelCommitment: false, budget: false, labels: null } };
  }
  const o = objOpt(opts);
  const issues = [];
  const checks = { schema: true, identifiers: true, hashes: true, labelCommitment: true, budget: true, labels: null };
  if (protocol.schema !== D.schema) { issues.push({ code: 'invalid-schema', field: 'schema', message: `schema 需为 ${D.schema}` }); checks.schema = false; }
  if (protocol.version !== D.version) { issues.push({ code: 'invalid-version', field: 'version', message: `version 需为 ${D.version}` }); checks.schema = false; }
  if (!isNonEmptyStr(protocol.protocolId)) { issues.push({ code: 'missing-protocol-id', field: 'protocolId', message: '缺少 protocolId' }); checks.identifiers = false; }
  if (protocol.hashAlgorithm != null && protocol.hashAlgorithm !== 'sha256') { issues.push({ code: 'unsupported-hash-algorithm', field: 'hashAlgorithm', message: '仅支持 sha256' }); checks.hashes = false; }
  for (const field of STATE_NAMES) {
    if (!isNonEmptyStr(protocol[field])) { issues.push({ code: `missing-${field === 'modelSha256' ? 'model-sha256' : field === 'configSha256' ? 'config-sha256' : 'data-sha256'}`, field, message: `缺少 ${field}` }); checks.hashes = false; }
    else if (!HASH_RE.test(normalizeHash(protocol[field]))) { issues.push({ code: `invalid-${field === 'modelSha256' ? 'model-sha256' : field === 'configSha256' ? 'config-sha256' : 'data-sha256'}`, field, message: `${field} 非法` }); checks.hashes = false; }
  }
  if (!Number.isInteger(protocol.testItems) || protocol.testItems <= 0) { issues.push({ code: 'invalid-test-items', field: 'testItems', message: 'testItems 非法' }); checks.identifiers = false; }
  else if (protocol.testItems < D.minTestItems) { issues.push({ code: 'too-few-test-items', field: 'testItems', message: `testItems 至少 ${D.minTestItems}` }); checks.identifiers = false; }
  if (protocol.hiddenLabelsExposed !== false) { issues.push({ code: 'labels-exposed', field: 'hiddenLabelsExposed', message: '协议不得包含/暴露隐藏标签' }); checks.labelCommitment = false; }
  if (!Number.isInteger(protocol.labelCount) || protocol.labelCount <= 0) { issues.push({ code: 'invalid-label-count', field: 'labelCount', message: 'labelCount 非法' }); checks.labelCommitment = false; }
  else if (Number.isInteger(protocol.testItems) && protocol.labelCount !== protocol.testItems) { issues.push({ code: 'label-count-mismatch', field: 'labelCount', message: 'labelCount 与 testItems 不一致' }); checks.labelCommitment = false; }
  if (!isNonEmptyStr(protocol.labelCommitment) || !HASH_RE.test(normalizeHash(protocol.labelCommitment))) {
    issues.push({ code: 'missing-label-commitment', field: 'labelCommitment', message: '缺少/非法 labelCommitment' }); checks.labelCommitment = false;
  }
  if (!Number.isInteger(protocol.maxSubmissions) || protocol.maxSubmissions < D.minSubmissions || protocol.maxSubmissions > D.maxSubmissionsLimit) {
    issues.push({ code: 'invalid-max-submissions', field: 'maxSubmissions', message: 'maxSubmissions 非法' }); checks.budget = false;
  }
  if (!Number.isInteger(protocol.submissionCount) || protocol.submissionCount < 0) {
    issues.push({ code: 'invalid-submission-count', field: 'submissionCount', message: 'submissionCount 非法' }); checks.budget = false;
  }
  if (issues.length === 0 || checks.budget) {
    const maxOk = Number.isInteger(protocol.maxSubmissions);
    const cntOk = Number.isInteger(protocol.submissionCount) && protocol.submissionCount >= 0;
    if (maxOk && cntOk) {
      if (protocol.submissionCount > protocol.maxSubmissions) { issues.push({ code: 'submission-limit-exceeded', field: 'submissionCount', message: '提交次数超过上限' }); checks.budget = false; }
      const expectedRemaining = Math.max(0, protocol.maxSubmissions - protocol.submissionCount);
      if (protocol.remainingSubmissions !== expectedRemaining) { issues.push({ code: 'budget-inconsistent', field: 'remainingSubmissions', message: `remainingSubmissions 应为 ${expectedRemaining}` }); checks.budget = false; }
      const expectedStatus = expectedRemaining > 0 ? 'open' : 'closed';
      if (protocol.status !== expectedStatus) { issues.push({ code: 'status-inconsistent', field: 'status', message: `status 应为 ${expectedStatus}` }); checks.budget = false; }
      if (Array.isArray(protocol.submissions) && protocol.submissions.length !== protocol.submissionCount) {
        issues.push({ code: 'submissions-inconsistent', field: 'submissions', message: 'submissions 长度与 submissionCount 不一致' }); checks.budget = false;
      }
    }
  }
  if (Array.isArray(o.hiddenLabels)) {
    checks.labels = true;
    if (protocol.hiddenLabelsExposed !== false || !isNonEmptyStr(protocol.labelCommitment)) {
      checks.labels = false;
    } else {
      const salt = isNonEmptyStr(o.salt) ? o.salt : D.defaultSalt;
      if (protocol.labelCount !== o.hiddenLabels.length) issues.push({ code: 'label-count-mismatch', field: 'hiddenLabels', message: '隐藏标签数量与协议 labelCount 不一致' });
      const computed = labelCommitment(o.hiddenLabels, salt);
      if (computed !== normalizeHash(protocol.labelCommitment)) { issues.push({ code: 'label-commitment-mismatch', field: 'labelCommitment', message: '隐藏标签承诺不匹配（标签或盐不一致）' }); checks.labels = false; }
    }
  }
  const valid = issues.length === 0;
  if (!valid) {
    for (const it of issues) {
      if (String(it.code).startsWith('label-')) checks.labelCommitment = false;
      if (/sha256|hash/.test(String(it.code))) checks.hashes = false;
    }
  }
  return {
    ...base,
    available: true,
    valid,
    status: valid ? 'valid' : 'invalid',
    protocolId: isNonEmptyStr(protocol.protocolId) ? protocol.protocolId : null,
    submissionCount: Number.isInteger(protocol.submissionCount) ? protocol.submissionCount : null,
    maxSubmissions: Number.isInteger(protocol.maxSubmissions) ? protocol.maxSubmissions : null,
    remainingSubmissions: Number.isInteger(protocol.remainingSubmissions) ? protocol.remainingSubmissions : null,
    checks,
    issues,
  };
}

/**
 * 提交一次盲测结果：校验协议、预算、模型/配置/数据 SHA-256 与可选 predictionSha256；
 * 通过时返回确定性收据与更新后的协议副本（不修改原协议）；拒绝时不计入提交次数。
 * @param {object} protocol
 * @param {object} submission
 */
export function recordBlindSubmission(protocol, submission) {
  const D = BLIND_PROTOCOL_DEFAULTS;
  const base = { schema: 'microx-blind-submission-receipt', evidenceLevel: D.evidenceLevel, noAccuracyClaim: true, caveat: CAVEAT };
  const verification = verifyBlindProtocol(protocol);
  if (!verification.available || !verification.valid) {
    return { ...base, available: false, accepted: false, reason: 'invalid-protocol', issues: verification.issues, updatedProtocol: protocol ?? null, verification };
  }
  if (protocol.submissionCount >= protocol.maxSubmissions) {
    return {
      ...base, available: false, accepted: false, reason: 'submission-limit-reached',
      issues: [{ code: 'submission-limit-reached', field: 'submissionCount', message: `已达到最大提交次数 ${protocol.maxSubmissions}` }],
      protocolId: protocol.protocolId, remainingSubmissions: 0, updatedProtocol: protocol,
    };
  }
  const issues = [];
  const sub = isObj(submission) ? submission : {};
  if (!isObj(submission)) issues.push({ code: 'invalid-submission', field: 'submission', message: '提交不是对象' });
  const submitted = {};
  for (const [key, label] of [['modelSha256', 'model'], ['configSha256', 'config'], ['dataSha256', 'data']]) {
    const expected = normalizeHash(protocol[key]);
    const raw = sub[key];
    if (raw == null || raw === '') { issues.push({ code: 'missing-submission-hash', field: key, message: `提交缺少 ${key}` }); continue; }
    const h = normalizeHash(raw);
    if (!HASH_RE.test(h)) { issues.push({ code: 'invalid-submission-hash', field: key, message: `${key} 需为 64 位十六进制 SHA-256` }); continue; }
    if (h !== expected) { issues.push({ code: 'submission-hash-mismatch', field: key, expected, actual: h, message: `${key} 与协议登记不一致` }); continue; }
    submitted[key] = h;
  }
  let predictionSha256 = null;
  if (sub.predictionSha256 != null && sub.predictionSha256 !== '') {
    const h = normalizeHash(sub.predictionSha256);
    if (!HASH_RE.test(h)) issues.push({ code: 'invalid-submission-hash', field: 'predictionSha256', message: 'predictionSha256 非法' });
    else predictionSha256 = h;
  }
  if (issues.length) {
    return { ...base, available: false, accepted: false, reason: issues[0].code, issues, protocolId: protocol.protocolId, remainingSubmissions: protocol.remainingSubmissions, updatedProtocol: protocol };
  }
  const index = protocol.submissionCount + 1;
  const remaining = protocol.maxSubmissions - index;
  const status = remaining > 0 ? 'open' : 'closed';
  const receiptId = sha256Hex(canonicalJson({
    protocolId: protocol.protocolId, index, modelSha256: submitted.modelSha256,
    configSha256: submitted.configSha256, dataSha256: submitted.dataSha256, predictionSha256,
  }));
  const entry = {
    index, receiptId,
    modelSha256: submitted.modelSha256, configSha256: submitted.configSha256, dataSha256: submitted.dataSha256,
    predictionSha256,
  };
  const updatedProtocol = {
    ...protocol,
    submissionCount: index,
    remainingSubmissions: remaining,
    status,
    submissions: [...(Array.isArray(protocol.submissions) ? protocol.submissions : []), entry],
  };
  return {
    ...base,
    available: true,
    accepted: true,
    protocolId: protocol.protocolId,
    submissionIndex: index,
    receiptId,
    modelSha256: submitted.modelSha256,
    configSha256: submitted.configSha256,
    dataSha256: submitted.dataSha256,
    predictionSha256,
    remainingSubmissions: remaining,
    status,
    updatedProtocol,
  };
}

// ---------------------------------------------------------------------------
// 模型/数据卡登记表
// ---------------------------------------------------------------------------
function validateCard(card, opts = {}) {
  const base = { schema: 'microx-model-data-card-verification', evidenceLevel: 'synthetic_or_toolchain_only', noAccuracyClaim: true, caveat: CAVEAT };
  if (!isObj(card)) {
    return { ...base, available: false, valid: false, status: 'invalid', reason: 'invalid-card', issues: [{ code: 'invalid-card', field: 'card', message: '卡片不是对象' }], checks: { schema: false, model: false, data: false, evaluation: false, governance: false, consistency: false } };
  }
  const issues = [];
  const checks = { schema: true, model: true, data: true, evaluation: true, governance: true, consistency: true };
  const bad = (code, field, message, check) => { issues.push({ code, field, message }); if (check) checks[check] = false; };
  if (card.schema !== 'microx-model-data-card') bad('invalid-schema', 'schema', 'schema 需为 microx-model-data-card', 'schema');
  if (card.version !== 1) bad('invalid-version', 'version', 'version 需为 1', 'schema');
  if (!isNonEmptyStr(card.cardId)) bad('missing-field', 'cardId', '缺少 cardId', 'schema');
  const model = isObj(card.model) ? card.model : {};
  for (const f of ['name', 'version', 'intendedUse']) if (!isNonEmptyStr(model[f])) bad('missing-field', `model.${f}`, `缺少 model.${f}`, 'model');
  if (!isNonEmptyStr(model.sha256) || !HASH_RE.test(normalizeHash(model.sha256))) bad('invalid-hash', 'model.sha256', 'model.sha256 需为 SHA-256', 'model');
  if (!Array.isArray(model.outOfScope) || !model.outOfScope.length || model.outOfScope.some((v) => !isNonEmptyStr(v))) bad('empty-list', 'model.outOfScope', 'model.outOfScope 需为非空字符串数组', 'model');
  const data = isObj(card.data) ? card.data : {};
  if (!Array.isArray(data.datasets) || !data.datasets.length) bad('empty-list', 'data.datasets', 'data.datasets 需为非空数组', 'data');
  else {
    data.datasets.forEach((ds, i) => {
      if (!isObj(ds)) { bad('missing-field', `data.datasets[${i}]`, '数据集条目需为对象', 'data'); return; }
      if (!isNonEmptyStr(ds.name)) bad('missing-field', `data.datasets[${i}].name`, '缺少数据集名称', 'data');
      if (!isNonEmptyStr(ds.sha256) || !HASH_RE.test(normalizeHash(ds.sha256))) bad('invalid-hash', `data.datasets[${i}].sha256`, '数据集 sha256 非法', 'data');
      if (ds.subjects != null && (!Number.isInteger(ds.subjects) || ds.subjects <= 0)) bad('invalid-subjects', `data.datasets[${i}].subjects`, 'subjects 需为正整数', 'data');
    });
  }
  const ev = isObj(card.evaluation) ? card.evaluation : {};
  if (!isNonEmptyStr(ev.protocolId)) bad('missing-field', 'evaluation.protocolId', '缺少 evaluation.protocolId', 'evaluation');
  if (!CARD_EVIDENCE_LEVELS.includes(ev.evidenceLevel)) bad('invalid-enum', 'evaluation.evidenceLevel', 'evidenceLevel 非法', 'evaluation');
  if (!CARD_REAL_STATUS.includes(ev.realDataStatus)) bad('invalid-enum', 'evaluation.realDataStatus', 'realDataStatus 非法', 'evaluation');
  if (typeof ev.frozenTest !== 'boolean') bad('invalid-type', 'evaluation.frozenTest', 'frozenTest 需为布尔值', 'evaluation');
  if (typeof ev.preregistered !== 'boolean') bad('invalid-type', 'evaluation.preregistered', 'preregistered 需为布尔值', 'evaluation');
  const gov = isObj(card.governance) ? card.governance : {};
  if (!isNonEmptyStr(gov.owner)) bad('missing-field', 'governance.owner', '缺少 governance.owner', 'governance');
  if (!CARD_REVIEW_STATUS.includes(gov.reviewStatus)) bad('invalid-enum', 'governance.reviewStatus', 'reviewStatus 非法', 'governance');
  if (!Array.isArray(gov.knownLimitations) || !gov.knownLimitations.length || gov.knownLimitations.some((v) => !isNonEmptyStr(v))) bad('empty-list', 'governance.knownLimitations', 'knownLimitations 需为非空字符串数组', 'governance');
  if (!isNonEmptyStr(gov.ethicsApproval)) bad('missing-field', 'governance.ethicsApproval', '缺少 governance.ethicsApproval', 'governance');
  // 诚实性一致性：合成证据等级不得声称真实数据已验证；声称真实数据已验证必须同时满足审批/冻结/预注册/真实证据等级
  if (CARD_EVIDENCE_LEVELS.includes(ev.evidenceLevel) && String(ev.evidenceLevel).startsWith('synthetic') && ev.realDataStatus === 'real_data_verified') {
    bad('synthetic-claims-real-data', 'evaluation.realDataStatus', '合成证据等级不得声称 real_data_verified', 'consistency');
  }
  if (ev.realDataStatus === 'real_data_verified') {
    const okRef = isNonEmptyStr(ev.approvalRef);
    if (!okRef) bad('unverified-real-data-claim', 'evaluation.approvalRef', '声称真实数据验证缺少 approvalRef', 'consistency');
    if (ev.frozenTest !== true) bad('unverified-real-data-claim', 'evaluation.frozenTest', '声称真实数据验证要求 frozenTest=true', 'consistency');
    if (ev.preregistered !== true) bad('unverified-real-data-claim', 'evaluation.preregistered', '声称真实数据验证要求 preregistered=true', 'consistency');
    if (ev.evidenceLevel !== 'real_data_verified') bad('inconsistent-real-data-status', 'evaluation.evidenceLevel', 'real_data_verified 需配套 evidenceLevel=real_data_verified', 'consistency');
  }
  const valid = issues.length === 0;
  return { ...base, available: true, valid, status: valid ? 'valid' : 'invalid', cardId: isNonEmptyStr(card.cardId) ? card.cardId : null, checks, issues };
}

function buildCardCandidate(info, opts = {}) {
  const m = objOpt(info);
  const o = objOpt(opts);
  const model = isObj(m.model) ? m.model : {};
  const data = isObj(m.data) ? m.data : {};
  const ev = isObj(m.evaluation) ? m.evaluation : {};
  const gov = isObj(m.governance) ? m.governance : {};
  const defaultLimitation = '合成夹具/工具链验证，不代表真实读心、真实准确率、真实临床获益或诊断/测谎结论；真实数据待 ACC-02';
  const datasets = Array.isArray(data.datasets) ? data.datasets.map((ds) => (isObj(ds) ? { ...ds, sha256: ds.sha256 == null ? ds.sha256 : normalizeHash(ds.sha256) } : ds)) : [];
  return {
    schema: 'microx-model-data-card',
    version: 1,
    cardId: isNonEmptyStr(m.cardId) ? m.cardId.trim() : '',
    model: {
      name: isNonEmptyStr(model.name) ? model.name.trim() : '',
      version: isNonEmptyStr(model.version) ? model.version.trim() : '',
      sha256: model.sha256 == null ? '' : normalizeHash(model.sha256),
      intendedUse: isNonEmptyStr(model.intendedUse) ? model.intendedUse.trim() : '',
      outOfScope: Array.isArray(model.outOfScope) ? model.outOfScope.filter((v) => isNonEmptyStr(v)) : [],
      trainingData: model.trainingData ?? null,
    },
    data: {
      datasets,
      license: data.license ?? null,
      privacy: data.privacy ?? null,
    },
    evaluation: {
      protocolId: isNonEmptyStr(ev.protocolId) ? ev.protocolId.trim() : '',
      evidenceLevel: ev.evidenceLevel ?? 'synthetic_or_toolchain_only',
      realDataStatus: ev.realDataStatus ?? 'real_data_unverified',
      frozenTest: ev.frozenTest ?? false,
      preregistered: ev.preregistered ?? false,
      approvalRef: ev.approvalRef ?? null,
      metricsSummary: ev.metricsSummary ?? null,
    },
    governance: {
      owner: isNonEmptyStr(gov.owner) ? gov.owner.trim() : (isNonEmptyStr(o.owner) ? o.owner.trim() : 'unassigned'),
      reviewStatus: gov.reviewStatus ?? 'draft',
      knownLimitations: Array.isArray(gov.knownLimitations) && gov.knownLimitations.length ? gov.knownLimitations.filter((v) => isNonEmptyStr(v)) : [defaultLimitation],
      ethicsApproval: isNonEmptyStr(gov.ethicsApproval) ? gov.ethicsApproval.trim() : 'pending-ACC-02',
      updatedAt: gov.updatedAt ?? null,
    },
    noAccuracyClaim: true,
    caveat: CAVEAT,
  };
}

/**
 * 由输入清单构建并校验模型/数据卡；缺项/非法返回 available:false + issues + verification，不生成可宣称的卡片。
 * @param {object} info
 * @param {object} [opts]
 */
export function buildModelDataCard(info, opts = {}) {
  const card = buildCardCandidate(info, opts);
  const verification = validateCard(card, opts);
  if (!verification.available || !verification.valid) {
    return {
      schema: 'microx-model-data-card-build', available: false, valid: false, reason: verification.issues[0]?.code || 'invalid-card',
      issues: verification.issues, card: null, verification, evidenceLevel: 'synthetic_or_toolchain_only', noAccuracyClaim: true, caveat: CAVEAT,
    };
  }
  return {
    schema: 'microx-model-data-card-build', available: true, valid: true, reason: null,
    issues: [], card, verification, evidenceLevel: 'synthetic_or_toolchain_only', noAccuracyClaim: true, caveat: CAVEAT,
  };
}

/** 校验既有模型/数据卡（结构、哈希、枚举、真实数据声明一致性）；缺项返回 available:false/valid:false + issues。 */
export function validateModelDataCard(card, opts = {}) {
  return validateCard(card, opts);
}

// ---------------------------------------------------------------------------
// 测量不变性 / DIF（探索性锚回归 + 联合 Wald + Holm）
// ---------------------------------------------------------------------------
function makeInvarianceOptions(opts = {}) {
  const o = objOpt(opts);
  const D = INVARIANCE_DEFAULTS;
  return {
    groupKey: isNonEmptyStr(o.groupKey) ? o.groupKey.trim() : D.groupKey,
    minGroupN: intOpt(o.minGroupN, D.minGroupN, 2, 100000),
    minItems: intOpt(o.minItems, D.minItems, 2, 1000),
    maxGroups: intOpt(o.maxGroups, D.maxGroups, 2, 100),
    alpha: numOpt(o.alpha, D.alpha, 1e-6, 0.5),
    minVariance: numOpt(o.minVariance, D.minVariance, 1e-12, 1),
    anchor: D.anchor,
  };
}

function invertMatrix(A) {
  const n = A.length;
  const M = A.map((row, i) => [...row, ...Array.from({ length: n }, (_, j) => (i === j ? 1 : 0))]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(M[r][col]) > Math.abs(M[pivot][col])) pivot = r;
    if (Math.abs(M[pivot][col]) < 1e-12) return null;
    if (pivot !== col) { const tmp = M[pivot]; M[pivot] = M[col]; M[col] = tmp; }
    const pv = M[col][col];
    for (let j = 0; j < 2 * n; j++) M[col][j] /= pv;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = M[r][col];
      if (f === 0) continue;
      for (let j = 0; j < 2 * n; j++) M[r][j] -= f * M[col][j];
    }
  }
  return M.map((row) => row.slice(n));
}

function fitOls(y, X) {
  const n = y.length;
  const p = X[0].length;
  if (n <= p) return null;
  const XtX = Array.from({ length: p }, () => new Array(p).fill(0));
  const Xty = new Array(p).fill(0);
  for (let i = 0; i < n; i++) {
    const xi = X[i];
    for (let a = 0; a < p; a++) {
      Xty[a] += xi[a] * y[i];
      for (let b = 0; b < p; b++) XtX[a][b] += xi[a] * xi[b];
    }
  }
  const inv = invertMatrix(XtX);
  if (!inv) return null;
  const beta = new Array(p).fill(0);
  for (let a = 0; a < p; a++) for (let b = 0; b < p; b++) beta[a] += inv[a][b] * Xty[b];
  let sse = 0;
  for (let i = 0; i < n; i++) {
    let pred = 0;
    for (let a = 0; a < p; a++) pred += X[i][a] * beta[a];
    const r = y[i] - pred;
    sse += r * r;
  }
  const df = n - p;
  if (!(df > 0)) return null;
  const sigma2 = sse / df;
  const cov = Array.from({ length: p }, (_, a) => Array.from({ length: p }, (_, b) => inv[a][b] * sigma2));
  return { beta, cov, df, sigma2, n, p };
}

function waldTest(fit, indices) {
  const k = indices.length;
  const b = indices.map((i) => fit.beta[i]);
  const V = indices.map((i) => indices.map((j) => fit.cov[i][j]));
  const inv = invertMatrix(V);
  if (!inv) return null;
  let chi = 0;
  for (let a = 0; a < k; a++) for (let b2 = 0; b2 < k; b2++) chi += b[a] * inv[a][b2] * b[b2];
  if (!isFiniteNum(chi) || chi < 0) return null;
  return { chiSquare: round6(chi), df: k, p: round6(chi2Survival(chi, k)) };
}

function lgamma(z) {
  const g = 7;
  const c = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  if (z < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * z)) - lgamma(1 - z);
  z -= 1;
  let x = c[0];
  for (let i = 1; i < g + 2; i++) x += c[i] / (z + i);
  const t = z + g + 0.5;
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(x);
}
function gammaSeries(a, x) {
  let sum = 1 / a;
  let del = sum;
  let ap = a;
  for (let n = 1; n < 300; n++) {
    ap += 1;
    del *= x / ap;
    sum += del;
    if (Math.abs(del) < Math.abs(sum) * 1e-13) break;
  }
  return sum * Math.exp(-x + a * Math.log(x) - lgamma(a));
}
function gammaCf(a, x) {
  const FPMIN = 1e-300;
  let b = x + 1 - a;
  let c = 1 / FPMIN;
  let d = 1 / b;
  let h = d;
  for (let i = 1; i < 300; i++) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = b + an / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 1e-13) break;
  }
  return Math.exp(-x + a * Math.log(x) - lgamma(a)) * h;
}
function gammaQ(a, x) {
  if (!(x > 0)) return 1;
  if (x < a + 1) return clamp(1 - gammaSeries(a, x), 0, 1);
  return clamp(gammaCf(a, x), 0, 1);
}
function chi2Survival(x, df) {
  if (!(x > 0)) return 1;
  if (!(df > 0)) return 0;
  return clamp(gammaQ(df / 2, x / 2), 0, 1);
}

function holmAdjust(pvals) {
  const m = pvals.length;
  const order = pvals.map((p, i) => ({ p, i })).sort((a, b) => a.p - b.p || a.i - b.i);
  const adj = new Array(m).fill(1);
  let running = 0;
  for (let k = 0; k < m; k++) {
    const v = Math.min(1, order[k].p * (m - k));
    running = Math.max(running, v);
    adj[order[k].i] = running;
  }
  return adj;
}

function meanOf(arr) {
  if (!arr.length) return 0;
  let s = 0;
  for (const v of arr) s += v;
  return s / arr.length;
}
function pearson(a, b) {
  const n = a.length;
  if (n < 2) return null;
  const ma = meanOf(a), mb = meanOf(b);
  let sab = 0, saa = 0, sbb = 0;
  for (let i = 0; i < n; i++) {
    const da = a[i] - ma, db = b[i] - mb;
    sab += da * db; saa += da * da; sbb += db * db;
  }
  if (saa <= 0 || sbb <= 0) return null;
  return sab / Math.sqrt(saa * sbb);
}

/**
 * 探索性测量不变性/DIF 筛查（跨群体/设备/语言等任意分组键）：
 *  - configural：组内样本量/题项方差/题项-余项相关方向的一致性筛选；
 *  - metric：每题 OLS `item ~ anchorCenter + group + group×anchorCenter` 的交互项联合 Wald（df=G−1），Holm 校正；
 *  - scalar：同一模型中群体主效应（锚均值处截距差）联合 Wald，Holm 校正；
 *  - 输出 overallLevel 与 difItems；全部为锚回归近似，非完整多组 CFA，仅工具链/合成验证。
 * @param {Array|object} input 记录数组或 {records}/{samples}
 * @param {object} [opts] { groupKey='group', minGroupN=8, minItems=3, alpha=0.05 }
 */
export function analyzeMeasurementInvariance(input, opts = {}) {
  const O = makeInvarianceOptions(opts);
  const base = { schema: 'microx-measurement-invariance', available: false, evidenceLevel: INVARIANCE_DEFAULTS.evidenceLevel, noAccuracyClaim: true, caveat: CAVEAT };
  let raw;
  if (Array.isArray(input)) raw = input;
  else if (isObj(input) && Array.isArray(input.records)) raw = input.records;
  else if (isObj(input) && Array.isArray(input.samples)) raw = input.samples;
  else return { ...base, reason: 'invalid-records', groups: [], items: [] };
  if (!raw.length) return { ...base, reason: 'no-records', groups: [], items: [] };
  let skipped = 0;
  const candidates = [];
  for (const rec of raw) {
    if (!isObj(rec)) { skipped += 1; continue; }
    const gv = rec[O.groupKey];
    const group = (typeof gv === 'string' || typeof gv === 'number') ? String(gv).trim() : '';
    const itemsObj = isObj(rec.items) ? rec.items : (isObj(rec.values) ? rec.values : null);
    if (!group || !itemsObj) { skipped += 1; continue; }
    const entries = Object.entries(itemsObj);
    if (!entries.length || entries.some(([, v]) => !isFiniteNum(v))) { skipped += 1; continue; }
    candidates.push({ group, items: Object.fromEntries(entries) });
  }
  if (!candidates.length) return { ...base, reason: 'no-valid-records', skipped, groups: [], items: [] };
  const itemNames = [...new Set(candidates.flatMap((r) => Object.keys(r.items)))].sort();
  const rows = [];
  for (const rec of candidates) {
    if (itemNames.some((name) => !isFiniteNum(rec.items[name]))) { skipped += 1; continue; }
    rows.push(rec);
  }
  if (!rows.length) return { ...base, reason: 'no-valid-records', skipped, groups: [], items: [] };
  if (itemNames.length < O.minItems) return { ...base, reason: 'too-few-items', skipped, items: itemNames, itemCount: itemNames.length, minItems: O.minItems };
  const groupMap = new Map();
  for (const r of rows) {
    if (!groupMap.has(r.group)) groupMap.set(r.group, []);
    groupMap.get(r.group).push(r);
  }
  const groupNames = [...groupMap.keys()].sort();
  if (groupNames.length < 2) return { ...base, reason: 'too-few-groups', skipped, groups: groupNames.map((g) => ({ name: g, n: groupMap.get(g).length })), items: itemNames };
  if (groupNames.length > O.maxGroups) return { ...base, reason: 'too-many-groups', skipped, groupCount: groupNames.length, maxGroups: O.maxGroups, items: itemNames };
  const groups = groupNames.map((name) => ({ name, n: groupMap.get(name).length }));
  const small = groups.filter((g) => g.n < O.minGroupN);
  if (small.length) return { ...base, reason: 'insufficient-group-sample', skipped, groups, items: itemNames, minGroupN: O.minGroupN };
  // 方差与 configural 检查
  const configuralIssues = [];
  for (const g of groupNames) {
    const grows = groupMap.get(g);
    for (const item of itemNames) {
      const vals = grows.map((r) => r.items[item]);
      const mu = meanOf(vals);
      const variance = vals.reduce((s, v) => s + (v - mu) * (v - mu), 0) / Math.max(1, vals.length - 1);
      if (!(variance > O.minVariance)) configuralIssues.push({ code: 'no-variance', group: g, item });
      const rest = grows.map((r) => (itemNames.reduce((s, n) => s + (n === item ? 0 : r.items[n]), 0)) / (itemNames.length - 1));
      const corr = pearson(vals, rest);
      if (!(corr > 0)) configuralIssues.push({ code: 'non-positive-item-rest-correlation', group: g, item, corr: roundOrNull(corr) });
    }
  }
  if (configuralIssues.some((it) => it.code === 'no-variance')) {
    return { ...base, reason: 'no-variance', issues: configuralIssues, groups, items: itemNames, skipped };
  }
  // 锚回归（每题一次）
  const G = groupNames.length;
  const p = 2 + 2 * (G - 1);
  const itemsOut = [];
  for (const item of itemNames) {
    const otherMean = rows.map((r) => (itemNames.reduce((s, n) => s + (n === item ? 0 : r.items[n]), 0)) / (itemNames.length - 1));
    const anchorCenter = meanOf(otherMean);
    const y = rows.map((r) => r.items[item]);
    const X = rows.map((r, i) => {
      const row = [1, otherMean[i] - anchorCenter];
      for (let k = 1; k < G; k++) row.push(r.group === groupNames[k] ? 1 : 0);
      for (let k = 1; k < G; k++) row.push((r.group === groupNames[k] ? 1 : 0) * (otherMean[i] - anchorCenter));
      return row;
    });
    const fit = fitOls(y, X);
    if (!fit) return { ...base, reason: 'singular-design', skipped, groups, items: itemNames, failedItem: item };
    const idxMain = [];
    for (let k = 1; k < G; k++) idxMain.push(1 + k);
    const idxInter = [];
    for (let k = 1; k < G; k++) idxInter.push(1 + (G - 1) + k);
    const loadingTest = waldTest(fit, idxInter);
    const interceptTest = waldTest(fit, idxMain);
    if (!loadingTest || !interceptTest) return { ...base, reason: 'singular-design', skipped, groups, items: itemNames, failedItem: item };
    const slopes = {};
    const intercepts = {};
    slopes[groupNames[0]] = round6(fit.beta[1]);
    intercepts[groupNames[0]] = round6(fit.beta[0]);
    for (let k = 1; k < G; k++) {
      slopes[groupNames[k]] = round6(fit.beta[1] + fit.beta[idxInter[k - 1]]);
      intercepts[groupNames[k]] = round6(fit.beta[0] + fit.beta[idxMain[k - 1]]);
    }
    itemsOut.push({ item, n: rows.length, anchorMean: round6(anchorCenter), slopes, intercepts, loadingTest, interceptTest });
  }
  const metricP = itemsOut.map((it) => it.loadingTest.p);
  const scalarP = itemsOut.map((it) => it.interceptTest.p);
  const metricAdj = holmAdjust(metricP);
  const scalarAdj = holmAdjust(scalarP);
  itemsOut.forEach((it, i) => {
    it.loadingTest.pAdjusted = round6(metricAdj[i]);
    it.loadingTest.significant = metricAdj[i] < O.alpha;
    it.interceptTest.pAdjusted = round6(scalarAdj[i]);
    it.interceptTest.significant = scalarAdj[i] < O.alpha;
  });
  const metricNon = itemsOut.filter((it) => it.loadingTest.significant).map((it) => it.item);
  const scalarNon = itemsOut.filter((it) => it.interceptTest.significant).map((it) => it.item);
  const configuralPassed = configuralIssues.length === 0;
  const metricPassed = configuralPassed && metricNon.length === 0;
  const scalarPassed = metricPassed && scalarNon.length === 0;
  const difItems = [...new Set([...metricNon, ...scalarNon])].sort();
  const overallLevel = scalarPassed ? 'scalar' : (metricPassed ? 'metric' : (configuralPassed ? 'configural' : 'none'));
  return {
    ...base,
    available: true,
    reason: null,
    n: rows.length,
    skipped,
    groupKey: O.groupKey,
    groups,
    groupCount: G,
    items: itemNames,
    itemCount: itemNames.length,
    design: { anchor: O.anchor, baseGroup: groupNames[0], alpha: O.alpha, minGroupN: O.minGroupN, minItems: O.minItems, df: G - 1 },
    configural: { passed: configuralPassed, issues: configuralIssues },
    metric: { passed: metricPassed, alpha: O.alpha, method: 'ols-group-anchor-interaction-joint-wald-holm', nonInvariantItems: metricNon, itemTests: itemsOut.map((it) => ({ item: it.item, ...it.loadingTest })) },
    scalar: { passed: scalarPassed, alpha: O.alpha, method: 'ols-group-main-effect-at-mean-anchor-joint-wald-holm', nonInvariantItems: scalarNon, itemTests: itemsOut.map((it) => ({ item: it.item, ...it.interceptTest })) },
    difItems,
    overallLevel,
    heuristic: true,
    caveat: CAVEAT,
  };
}

// ---------------------------------------------------------------------------
// 预测效度与决策曲线
// ---------------------------------------------------------------------------
function rngFactory(seed) {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function normalizePredictionRecords(input, opts = {}) {
  const base = { records: [], skipped: 0, available: false };
  let raw;
  if (Array.isArray(input)) raw = input;
  else if (isObj(input) && Array.isArray(input.records)) raw = input.records;
  else if (isObj(input) && Array.isArray(input.samples)) raw = input.samples;
  else return { ...base, reason: 'invalid-records' };
  if (!raw.length) return { ...base, reason: 'no-records' };
  let skipped = 0;
  const records = [];
  const horizonKey = isNonEmptyStr(opts.horizonKey) ? opts.horizonKey.trim() : 'horizon';
  for (const rec of raw) {
    if (!isObj(rec)) { skipped += 1; continue; }
    const p = rec.prediction ?? rec.prob ?? rec.probability ?? rec.risk;
    let y = rec.outcome ?? rec.label;
    if (typeof y === 'boolean') y = y ? 1 : 0;
    if (!isFiniteNum(p) || p < 0 || p > 1 || (y !== 0 && y !== 1)) { skipped += 1; continue; }
    let hRaw = rec[horizonKey] ?? rec.horizon;
    let horizon = 'all';
    if (typeof hRaw === 'string' && hRaw.trim()) horizon = hRaw.trim();
    else if (isFiniteNum(hRaw)) horizon = String(hRaw);
    records.push({ prediction: p, outcome: y, horizon });
  }
  if (!records.length) return { ...base, reason: 'no-valid-records', skipped };
  return { ...base, available: true, reason: null, records, skipped };
}

function makeValidityOptions(opts = {}) {
  const o = objOpt(opts);
  const D = VALIDITY_DEFAULTS;
  return {
    minSamples: intOpt(o.minSamples, D.minSamples, 2, 1000000),
    bootstrapResamples: intOpt(o.bootstrapResamples ?? o.resamples, D.bootstrapResamples, 10, 5000),
    bootstrapMinValid: intOpt(o.bootstrapMinValid, D.bootstrapMinValid, 2, 5000),
    eceBins: intOpt(o.eceBins, D.eceBins, 2, 100),
    seed: intOpt(o.seed, D.seed, -2147483648, 2147483647),
    horizonKey: isNonEmptyStr(o.horizonKey) ? o.horizonKey.trim() : 'horizon',
  };
}

function computeAuc(records) {
  const nPos = records.filter((r) => r.outcome === 1).length;
  const nNeg = records.length - nPos;
  if (!nPos || !nNeg) return null;
  const sorted = [...records].sort((a, b) => a.prediction - b.prediction || a.outcome - b.outcome);
  let rankSumPos = 0;
  let i = 0;
  while (i < sorted.length) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1].prediction === sorted[i].prediction) j += 1;
    const avgRank = (i + 1 + j + 1) / 2;
    for (let k = i; k <= j; k++) if (sorted[k].outcome === 1) rankSumPos += avgRank;
    i = j + 1;
  }
  return (rankSumPos - (nPos * (nPos + 1)) / 2) / (nPos * nNeg);
}

function computeBrier(records, prev) {
  const n = records.length;
  let brier = 0;
  for (const r of records) brier += (r.prediction - r.outcome) ** 2;
  brier /= n;
  const brierNull = prev * (1 - prev);
  return { brier, brierSkill: brierNull > 0 ? 1 - brier / brierNull : null };
}

function computeEce(records, bins) {
  const counts = new Array(bins).fill(0);
  const sumPred = new Array(bins).fill(0);
  const sumOut = new Array(bins).fill(0);
  for (const r of records) {
    const idx = Math.min(bins - 1, Math.floor(r.prediction * bins));
    counts[idx] += 1;
    sumPred[idx] += r.prediction;
    sumOut[idx] += r.outcome;
  }
  let ece = 0;
  const out = [];
  for (let b = 0; b < bins; b++) {
    if (!counts[b]) { out.push({ bin: b, from: round6(b / bins), to: round6((b + 1) / bins), count: 0, meanPrediction: null, eventRate: null, gap: null }); continue; }
    const mp = sumPred[b] / counts[b];
    const er = sumOut[b] / counts[b];
    ece += (counts[b] / records.length) * Math.abs(mp - er);
    out.push({ bin: b, from: round6(b / bins), to: round6((b + 1) / bins), count: counts[b], meanPrediction: round6(mp), eventRate: round6(er), gap: round6(mp - er) });
  }
  return { ece, bins: out };
}

function logisticCalibration(records) {
  // IRLS: logit P(y=1) = a + b * logit(clip(p))
  const eps = 1e-4;
  const xs = records.map((r) => {
    const p = clamp(r.prediction, eps, 1 - eps);
    return Math.log(p / (1 - p));
  });
  const ys = records.map((r) => r.outcome);
  let a = 0, b = 1;
  let converged = false;
  for (let iter = 0; iter < 60; iter++) {
    let g0 = 0, g1 = 0, h00 = 0, h01 = 0, h11 = 0;
    for (let i = 0; i < records.length; i++) {
      const eta = clamp(a + b * xs[i], -30, 30);
      const mu = 1 / (1 + Math.exp(-eta));
      const w = Math.max(1e-9, mu * (1 - mu));
      const diff = ys[i] - mu;
      g0 += diff; g1 += diff * xs[i];
      h00 += w; h01 += w * xs[i]; h11 += w * xs[i] * xs[i];
    }
    const det = h00 * h11 - h01 * h01;
    if (!(Math.abs(det) > 1e-12)) break;
    const da = (h11 * g0 - h01 * g1) / det;
    const db = (-h01 * g0 + h00 * g1) / det;
    if (!isFiniteNum(da) || !isFiniteNum(db)) break;
    a += clamp(da, -5, 5);
    b += clamp(db, -5, 5);
    if (Math.abs(da) < 1e-8 && Math.abs(db) < 1e-8) { converged = true; break; }
  }
  if (!isFiniteNum(a) || !isFiniteNum(b) || Math.abs(a) > 50 || Math.abs(b) > 50) return { intercept: null, slope: null, converged: false };
  return { intercept: round6(a), slope: round6(b), converged };
}

function bootstrapAucCi(records, O) {
  const rng = rngFactory(O.seed);
  const n = records.length;
  const vals = [];
  for (let b = 0; b < O.bootstrapResamples; b++) {
    const sample = new Array(n);
    for (let i = 0; i < n; i++) sample[i] = records[Math.floor(rng() * n) % n];
    const auc = computeAuc(sample);
    if (auc != null && isFiniteNum(auc)) vals.push(auc);
  }
  if (vals.length < O.bootstrapMinValid || vals.length < 2) return { ci: null, validResamples: vals.length, requested: O.bootstrapResamples };
  vals.sort((x, y) => x - y);
  const q = (p) => {
    const pos = (vals.length - 1) * p;
    const lo = Math.floor(pos), hi = Math.ceil(pos);
    return lo === hi ? vals[lo] : vals[lo] * (1 - (pos - lo)) + vals[hi] * (pos - lo);
  };
  return { ci: [round6(q(0.025)), round6(q(0.975))], validResamples: vals.length, requested: O.bootstrapResamples };
}

function validityMetrics(records, O, includeBootstrap) {
  const n = records.length;
  const positives = records.filter((r) => r.outcome === 1).length;
  const negatives = n - positives;
  const prev = positives / n;
  const singleClass = positives === 0 || negatives === 0;
  const auc = singleClass ? null : computeAuc(records);
  const { brier, brierSkill } = computeBrier(records, prev);
  const { ece, bins } = computeEce(records, O.eceBins);
  const corr = singleClass ? null : pearson(records.map((r) => r.prediction), records.map((r) => r.outcome));
  const calibration = singleClass ? { intercept: null, slope: null, converged: false } : logisticCalibration(records);
  const boot = includeBootstrap && !singleClass ? bootstrapAucCi(records, O) : { ci: null, validResamples: 0, requested: 0 };
  const meanPrediction = meanOf(records.map((r) => r.prediction));
  return {
    n, positives, negatives, singleClass,
    auc: roundOrNull(auc),
    aucCi95: boot,
    brier: round6(brier),
    brierSkill: roundOrNull(brierSkill),
    ece: round6(ece),
    correlation: roundOrNull(corr),
    calibration: {
      intercept: calibration.intercept,
      slope: calibration.slope,
      converged: calibration.converged,
      meanPrediction: round6(meanPrediction),
      eventRate: round6(prev),
      calibrationInTheLarge: round6(meanPrediction - prev),
    },
    eceBins: bins,
  };
}

/**
 * 纵向预测效度评估：AUC（确定性 bootstrap 95% CI）、Brier/Brier skill、ECE、点二列相关、
 * 逻辑重校准截距/斜率，并按 horizon/时间标签输出分层预测效度。
 * 输入：数组或 {records}/{samples}，每项 { prediction∈[0,1], outcome:0|1, horizon? }。
 * @param {Array|object} input
 * @param {object} [opts] { minSamples=20, bootstrapResamples=200, seed=42, eceBins=10, horizonKey='horizon' }
 */
export function evaluatePredictiveValidity(input, opts = {}) {
  const O = makeValidityOptions(opts);
  const base = { schema: 'microx-predictive-validity', evidenceLevel: VALIDITY_DEFAULTS.evidenceLevel, noAccuracyClaim: true, caveat: CAVEAT };
  const norm = normalizePredictionRecords(input, O);
  if (!norm.available) return { ...base, available: false, reason: norm.reason, skipped: norm.skipped || 0, n: 0, warnings: [], options: publicValidityOptions(O) };
  const records = norm.records;
  const warnings = [];
  if (norm.skipped > 0) pushWarning(warnings, `${norm.skipped} 条记录因非对象/越界概率/非二分类结局被跳过`);
  if (records.length < O.minSamples) {
    return { ...base, available: false, reason: 'too-few-samples', skipped: norm.skipped, n: records.length, minSamples: O.minSamples, warnings, options: publicValidityOptions(O) };
  }
  const positives = records.filter((r) => r.outcome === 1).length;
  if (positives === 0 || positives === records.length) {
    return { ...base, available: false, reason: 'single-class', skipped: norm.skipped, n: records.length, positives, negatives: records.length - positives, warnings, options: publicValidityOptions(O) };
  }
  const overall = validityMetrics(records, O, true);
  if (overall.aucCi95 && overall.aucCi95.validResamples < overall.aucCi95.requested) pushWarning(warnings, `AUC bootstrap 有效重抽样 ${overall.aucCi95.validResamples}/${overall.aucCi95.requested}`);
  if (!overall.calibration.converged) pushWarning(warnings, '逻辑重校准未收敛（可能为极端概率/分离），截距/斜率仅参考');
  const horizonMap = new Map();
  for (const r of records) {
    if (!horizonMap.has(r.horizon)) horizonMap.set(r.horizon, []);
    horizonMap.get(r.horizon).push(r);
  }
  const horizonNames = [...horizonMap.keys()].sort((a, b) => (a === 'all' ? -1 : b === 'all' ? 1 : a < b ? -1 : a > b ? 1 : 0));
  const byHorizon = {};
  for (const h of horizonNames) {
    const rows = horizonMap.get(h);
    const m = validityMetrics(rows, O, false);
    byHorizon[h] = {
      n: m.n, positives: m.positives, negatives: m.negatives, singleClass: m.singleClass,
      auc: m.auc, brier: m.brier, brierSkill: m.brierSkill, ece: m.ece, correlation: m.correlation, calibration: m.calibration,
    };
  }
  return {
    ...base,
    available: true,
    reason: null,
    skipped: norm.skipped,
    n: overall.n,
    positives: overall.positives,
    negatives: overall.negatives,
    eventRate: round6(overall.positives / overall.n),
    auc: overall.auc,
    aucCi95: overall.aucCi95,
    brier: overall.brier,
    brierSkill: overall.brierSkill,
    ece: overall.ece,
    correlation: overall.correlation,
    calibration: overall.calibration,
    eceBins: overall.eceBins,
    byHorizon,
    horizons: horizonNames,
    warnings,
    options: publicValidityOptions(O),
  };
}

function publicValidityOptions(O) {
  return { minSamples: O.minSamples, bootstrapResamples: O.bootstrapResamples, bootstrapMinValid: O.bootstrapMinValid, eceBins: O.eceBins, seed: O.seed, horizonKey: O.horizonKey };
}

function netBenefitAt(records, threshold) {
  const n = records.length;
  const odds = threshold / (1 - threshold);
  let tp = 0, fp = 0;
  for (const r of records) {
    if (r.prediction >= threshold) {
      if (r.outcome === 1) tp += 1; else fp += 1;
    }
  }
  const nb = tp / n - (fp / n) * odds;
  const positive = records.filter((r) => r.outcome === 1).length;
  const prevalence = positive / n;
  const treatAll = prevalence - (1 - prevalence) * odds;
  return { tp, fp, netBenefit: nb, treatAll, treatNone: 0 };
}

function makeDcaOptions(opts = {}) {
  const o = objOpt(opts);
  const D = DCA_DEFAULTS;
  return {
    minSamples: intOpt(o.minSamples, D.minSamples, 2, 1000000),
    bootstrapResamples: intOpt(o.bootstrapResamples ?? o.resamples, D.bootstrapResamples, 10, 5000),
    bootstrapMinValid: intOpt(o.bootstrapMinValid, D.bootstrapMinValid, 2, 5000),
    seed: intOpt(o.seed, D.seed, -2147483648, 2147483647),
    alpha: numOpt(o.alpha, D.alpha, 0.001, 0.5),
    maxThresholds: intOpt(o.maxThresholds, D.maxThresholds, 1, 999),
    horizonKey: isNonEmptyStr(o.horizonKey) ? o.horizonKey.trim() : 'horizon',
  };
}

/**
 * 决策曲线分析（DCA）：逐阈值净获益 net benefit = TP/n − FP/n·pt/(1−pt)，
 * 对照 treat-all 与 treat-none（0），确定性受试者级 bootstrap 95% CI；输出最大净获益阈值与获益阈值范围。
 * @param {Array|object} input 记录数组或 {records}/{samples}，每项 { prediction∈[0,1], outcome:0|1 }
 * @param {object|number[]} [thresholdsOrOpts] 阈值数组，或 opts { thresholds?, resamples=200, seed=42, alpha=0.05 }
 */
export function decisionCurveAnalysis(input, thresholdsOrOpts = {}) {
  const D = DCA_DEFAULTS;
  const base = { schema: 'microx-decision-curve', evidenceLevel: D.evidenceLevel, noAccuracyClaim: true, caveat: CAVEAT };
  const isThresholdArray = Array.isArray(thresholdsOrOpts);
  const optsRaw = isThresholdArray ? {} : objOpt(thresholdsOrOpts);
  const O = makeDcaOptions(optsRaw);
  const warnings = [];
  const rawThresholds = isThresholdArray ? thresholdsOrOpts : (Array.isArray(optsRaw.thresholds) ? optsRaw.thresholds : null);
  let thresholds = [];
  if (rawThresholds) {
    const clean = rawThresholds.filter((t) => isFiniteNum(t) && t > 0 && t < 1);
    if (clean.length !== rawThresholds.length) pushWarning(warnings, `忽略 ${rawThresholds.length - clean.length} 个非法阈值（需在 (0,1)）`);
    thresholds = [...new Set(clean.map((t) => round6(t)))].sort((a, b) => a - b);
    if (thresholds.length > O.maxThresholds) { thresholds = thresholds.slice(0, O.maxThresholds); pushWarning(warnings, `阈值数量超过上限 ${O.maxThresholds}，已截断`); }
  }
  if (!thresholds.length) {
    if (rawThresholds) pushWarning(warnings, '无有效阈值，回退默认阈值网格');
    thresholds = [...D.thresholds];
  }
  const norm = normalizePredictionRecords(input, O);
  if (!norm.available) return { ...base, available: false, reason: norm.reason, skipped: norm.skipped || 0, n: 0, thresholds: [], points: [], summary: null, warnings, options: publicDcaOptions(O, thresholds) };
  const records = norm.records;
  if (norm.skipped > 0) pushWarning(warnings, `${norm.skipped} 条记录因非法预测/结局被跳过`);
  if (records.length < O.minSamples) {
    return { ...base, available: false, reason: 'too-few-samples', skipped: norm.skipped, n: records.length, minSamples: O.minSamples, thresholds: [], points: [], summary: null, warnings, options: publicDcaOptions(O, thresholds) };
  }
  const positives = records.filter((r) => r.outcome === 1).length;
  const negatives = records.length - positives;
  if (positives === 0 || negatives === 0) {
    return { ...base, available: false, reason: 'single-class', skipped: norm.skipped, n: records.length, positives, negatives, thresholds: [], points: [], summary: null, warnings, options: publicDcaOptions(O, thresholds) };
  }
  const n = records.length;
  const rng = rngFactory(O.seed);
  const points = thresholds.map((t) => {
    const base0 = netBenefitAt(records, t);
    const draws = [];
    for (let b = 0; b < O.bootstrapResamples; b++) {
      const sample = new Array(n);
      for (let i = 0; i < n; i++) sample[i] = records[Math.floor(rng() * n) % n];
      draws.push(netBenefitAt(sample, t).netBenefit);
    }
    let ci95 = null;
    if (draws.length >= O.bootstrapMinValid && draws.length >= 2) {
      draws.sort((a, b) => a - b);
      const q = (p) => {
        const pos = (draws.length - 1) * p;
        const lo = Math.floor(pos), hi = Math.ceil(pos);
        return lo === hi ? draws[lo] : draws[lo] * (1 - (pos - lo)) + draws[hi] * (pos - lo);
      };
      ci95 = [round6(q(0.025)), round6(q(0.975))];
    }
    const nb = base0.netBenefit;
    return {
      threshold: round6(t),
      netBenefit: round6(nb),
      treatAll: round6(base0.treatAll),
      treatNone: 0,
      benefitOverTreatAll: round6(nb - base0.treatAll),
      benefitOverTreatNone: round6(nb),
      ci95,
      truePositives: base0.tp,
      falsePositives: base0.fp,
      flaggedRate: round6((base0.tp + base0.fp) / n),
      beneficialOverBoth: nb > Math.max(base0.treatAll, 0) + 1e-12,
    };
  });
  let best = points[0];
  for (const pt of points) if (pt.netBenefit > best.netBenefit) best = pt;
  const beneficial = points.filter((p) => p.beneficialOverBoth).map((p) => p.threshold);
  const ciAboveZero = points.filter((p) => p.ci95 && p.ci95[0] > 0).map((p) => p.threshold);
  const summary = {
    maxNetBenefit: best.netBenefit,
    optimalThreshold: best.threshold,
    beneficialOverBothThresholds: beneficial,
    beneficialOverBothCount: beneficial.length,
    rangeBeneficialOverBoth: beneficial.length ? [beneficial[0], beneficial[beneficial.length - 1]] : null,
    ciAboveZeroThresholds: ciAboveZero,
    ciAboveZeroCount: ciAboveZero.length,
  };
  return {
    ...base,
    available: true,
    reason: null,
    skipped: norm.skipped,
    n,
    positives,
    negatives,
    prevalence: round6(positives / n),
    thresholds,
    points,
    summary,
    warnings,
    options: publicDcaOptions(O, thresholds),
  };
}

function publicDcaOptions(O, thresholds) {
  return { minSamples: O.minSamples, bootstrapResamples: O.bootstrapResamples, bootstrapMinValid: O.bootstrapMinValid, seed: O.seed, alpha: O.alpha, thresholds };
}
