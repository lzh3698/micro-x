/**
 * tests/eval_governance_tools.mjs — 评测防过拟合治理离线工具回归（候选批次 94 / 第九十四批，纯 Node，合成/工具链验证）
 *
 * 覆盖：
 *  1) 默认值冻结、纯 JS sha256Hex 已知向量与 Node crypto 交叉校验（ASCII/空串/中文/多块长文本）；
 *  2) 盲测协议：init 缺项/哈希/标签数量校验、加盐标签承诺（不泄露标签）、verify 结构/预算/篡改/标签复核、
 *     提交门禁（哈希缺失/非法/不匹配、预算耗尽）、确定性收据、不可变原协议；
 *  3) 模型/数据卡登记：构建默认值、结构/哈希/枚举/一致性与防“合成证据声称真实数据验证”fail-closed；
 *  4) 测量不变性：合成 3 组×40×4 题项夹具——测量等价→scalar、截距 DIF→metric（i2）、载荷 DIF→configural（i3）；
 *     手算 Wald/p 值、组键/退化/不可变/确定性；
 *  5) 纵向预测效度：合成 200 条记录手算 AUC/CI/Brier/ECE/相关/重校准/按 horizon 分层、脏记录跳过与退化；
 *  6) 决策曲线：逐阈值净获益手算、treat-all/treat-none、CI、最优阈值/获益范围、自定义/非法阈值与退化；
 *  7) 三个 CLI（blind_eval_protocol.mjs / measurement_invariance.mjs / predictive_validity.mjs）正反例、
 *     --out 与 stdout 一致、模块对照、退化 exit 0 + available:false/reason、61 类非法 exit 2、--help；
 *  8) 接线静态契约（index.js 13 符号、sw.js、package.json 三脚本、run-all、ci.yml、ci_coverage、docs/API）。
 * 说明：全部为合成夹具/合成记录与工具链验证；测量不变性为锚回归探索性近似，预测效度/DCA 不代表真实读心、
 *       真实临床净获益或真实准确率；真实数据、预注册与外部盲测仍待 ACC-02。
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BLIND_PROTOCOL_DEFAULTS, INVARIANCE_DEFAULTS, VALIDITY_DEFAULTS, DCA_DEFAULTS, sha256Hex,
  createBlindProtocol, verifyBlindProtocol, recordBlindSubmission,
  analyzeMeasurementInvariance, evaluatePredictiveValidity, decisionCurveAnalysis,
  buildModelDataCard, validateModelDataCard,
} from '../assets/js/eval-governance.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPTS = {
  blind: path.join(ROOT, 'scripts', 'blind_eval_protocol.mjs'),
  invariance: path.join(ROOT, 'scripts', 'measurement_invariance.mjs'),
  validity: path.join(ROOT, 'scripts', 'predictive_validity.mjs'),
};
const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail });
const run = (script, args) => spawnSync(process.execPath, [script, ...args], { cwd: ROOT, encoding: 'utf8', timeout: 120000, maxBuffer: 64 * 1024 * 1024 });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'microx-eval-governance-'));
const writeFile = (name, text) => { const p = path.join(tmp, name); fs.writeFileSync(p, text, 'utf8'); return p; };
const writeJson = (name, obj) => writeFile(name, JSON.stringify(obj));
const hasBadNum = (text) => /:\s*(NaN|Infinity|-Infinity)\b/.test(text);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const H1 = 'a'.repeat(64), H2 = 'b'.repeat(64), H3 = 'c'.repeat(64);
const LABELS = [1, 0, 1, 1, 0, 0, 1, 0, 1, 0, 1, 0];
function rng(seed) {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function gauss(r) { const u1 = Math.max(1e-12, r()), u2 = r(); return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2); }
function makeInvarianceData(mode) {
  const r = rng(20261224);
  const groups = ['A', 'B', 'C'];
  const items = ['i1', 'i2', 'i3', 'i4'];
  const inter = [0.2, 0.5, -0.1, 0.8];
  const load = [0.8, 1.0, 0.7, 0.9];
  const out = [];
  for (const g of groups) {
    for (let k = 0; k < 40; k++) {
      const lat = gauss(r);
      const it = {};
      items.forEach((name, j) => {
        let a = inter[j], l = load[j];
        if (mode === 'intercept' && g === 'C' && j === 1) a += 0.9;
        if (mode === 'loading' && g === 'B' && j === 2) l *= 2;
        it[name] = a + l * lat + gauss(r) * 0.5;
      });
      out.push({ group: g, items: it });
    }
  }
  return out;
}
function makePredictionData(n = 200, seed = 42, slope = 1.0) {
  const r = rng(seed);
  const out = [];
  for (let i = 0; i < n; i++) {
    const z = gauss(r);
    const p = 1 / (1 + Math.exp(-(0.2 + slope * z)));
    const y = r() < p ? 1 : 0;
    out.push({ prediction: p, outcome: y, horizon: i < n / 2 ? 'short' : 'long' });
  }
  return out;
}

try {
  // 1) 默认值 + SHA-256
  try {
    const BP = BLIND_PROTOCOL_DEFAULTS, IV = INVARIANCE_DEFAULTS, VA = VALIDITY_DEFAULTS, DC = DCA_DEFAULTS;
    const okDef = Object.isFrozen(BP) && Object.isFrozen(IV) && Object.isFrozen(VA) && Object.isFrozen(DC) && Object.isFrozen(DC.thresholds)
      && BP.schema === 'microx-blind-protocol' && BP.version === 1 && BP.maxSubmissions === 5 && BP.minSubmissions === 1
      && BP.maxSubmissionsLimit === 1000 && BP.minTestItems === 10 && BP.maxTestItems === 1000000
      && BP.defaultSalt === 'microx-blind-salt-20261224' && BP.hashAlgorithm === 'sha256'
      && BP.labelCommitmentPrefix === 'microx-blind-label-commitment-v1|' && BP.evidenceLevel === 'synthetic_or_toolchain_only'
      && IV.groupKey === 'group' && IV.minGroupN === 8 && IV.minItems === 3 && IV.maxGroups === 20 && IV.alpha === 0.05
      && IV.minVariance === 1e-6 && IV.anchor === 'mean-rest' && IV.evidenceLevel === 'synthetic_or_toolchain_only'
      && VA.minSamples === 20 && VA.bootstrapResamples === 200 && VA.bootstrapMinValid === 20 && VA.eceBins === 10
      && VA.seed === 42 && VA.minPrediction === 0 && VA.maxPrediction === 1 && VA.evidenceLevel === 'synthetic_or_toolchain_only'
      && DC.minSamples === 20 && DC.bootstrapResamples === 200 && DC.bootstrapMinValid === 20 && DC.seed === 42 && DC.alpha === 0.05
      && DC.maxThresholds === 99 && DC.evidenceLevel === 'synthetic_or_toolchain_only'
      && DC.thresholds.length === 19 && DC.thresholds[0] === 0.05 && DC.thresholds[9] === 0.5 && DC.thresholds[18] === 0.95;
    const shaVec = sha256Hex('abc') === 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
      && sha256Hex('') === 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
      && sha256Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq') === '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1';
    const samples = ['中文测试', 'x'.repeat(200), 'line1\nline2\t"quoted"', '😀 emoji', H1 + '|' + H2];
    const crossOk = samples.every((s) => sha256Hex(s) === createHash('sha256').update(s, 'utf8').digest('hex'));
    const badInputs = [null, undefined, 123, true];
    const badOk = badInputs.every((v) => sha256Hex(v) === createHash('sha256').update(v == null ? '' : String(v), 'utf8').digest('hex'));
    if (!(okDef && shaVec && crossOk && badOk)) throw new Error(JSON.stringify({ okDef, shaVec, crossOk, badOk }));
    check('默认值冻结（BLIND_PROTOCOL/INVARIANCE/VALIDITY/DCA）与纯 JS sha256Hex：空串/abc/两块标准向量一致、中文/长文本/引号/emoji/哈希串与 Node crypto 交叉一致、null/number 安全转文本', true);
  } catch (err) {
    check('默认值与 sha256Hex 向量', false, String(err.message || err));
  }

  // 2) 盲测协议
  try {
    const manifest = { protocolId: 'P1', modelSha256: H1, configSha256: H2, dataSha256: H3, testItems: 12, hiddenLabels: LABELS, datasetName: 'synthetic-demo' };
    const manifestSnap = JSON.stringify(manifest);
    const created = createBlindProtocol(manifest, { salt: 's1' });
    const p = created.protocol;
    const okCreate = created.available === true && created.schema === 'microx-blind-protocol' && same(created.issues, [])
      && p.schema === 'microx-blind-protocol' && p.version === 1 && p.available === true && p.protocolId === 'P1'
      && p.datasetName === 'synthetic-demo' && p.modelSha256 === H1 && p.configSha256 === H2 && p.dataSha256 === H3
      && p.testItems === 12 && p.hiddenLabelsExposed === false && p.labelCount === 12
      && p.labelCommitment === '8fab0736c85cf2482d5319c9007cd067743ed5d11e4d1e1f56cf608a1c5083f5'
      && p.maxSubmissions === 5 && p.submissionCount === 0 && p.remainingSubmissions === 5 && p.status === 'open'
      && Array.isArray(p.submissions) && p.submissions.length === 0 && p.hashAlgorithm === 'sha256'
      && p.evidenceLevel === 'synthetic_or_toolchain_only' && p.noAccuracyClaim === true && /ACC-02/.test(p.caveat)
      && !Object.prototype.hasOwnProperty.call(p, 'hiddenLabels') && !Object.prototype.hasOwnProperty.call(p, 'salt')
      && !JSON.stringify(created).includes('"hiddenLabels":') && JSON.stringify(manifest) === manifestSnap
      && same(createBlindProtocol(manifest, { salt: 's1' }), created)
      && !same(createBlindProtocol(manifest, { salt: 's2' }).protocol.labelCommitment, p.labelCommitment)
      && !same(createBlindProtocol({ ...manifest, hiddenLabels: [...LABELS].reverse() }, { salt: 's1' }).protocol.labelCommitment, p.labelCommitment);

    const vOk = verifyBlindProtocol(p, { hiddenLabels: LABELS, salt: 's1' });
    const okVerify = vOk.available === true && vOk.schema === 'microx-blind-protocol-verification' && vOk.valid === true && vOk.status === 'valid'
      && same(vOk.issues, []) && same(vOk.checks, { schema: true, identifiers: true, hashes: true, labelCommitment: true, budget: true, labels: true })
      && vOk.protocolId === 'P1' && vOk.submissionCount === 0 && vOk.maxSubmissions === 5 && vOk.remainingSubmissions === 5
      && vOk.noAccuracyClaim === true && /ACC-02/.test(vOk.caveat);
    const vNoLabels = verifyBlindProtocol(p);
    const okVerifyNoLabels = vNoLabels.valid === true && vNoLabels.checks.labels === null;
    const vWrongSalt = verifyBlindProtocol(p, { hiddenLabels: LABELS, salt: 's2' });
    const vWrongLabels = verifyBlindProtocol(p, { hiddenLabels: [...LABELS, 1], salt: 's1' });
    const okLabelReject = vWrongSalt.available === true && vWrongSalt.valid === false && vWrongSalt.status === 'invalid'
      && vWrongSalt.issues.some((it) => it.code === 'label-commitment-mismatch') && vWrongSalt.checks.labels === false
      && vWrongLabels.valid === false && vWrongLabels.issues.some((it) => it.code === 'label-count-mismatch');
    const tampered = (patch) => verifyBlindProtocol({ ...p, ...patch });
    const tampers = [
      [{ schema: 'x' }, 'invalid-schema'],
      [{ protocolId: '' }, 'missing-protocol-id'],
      [{ modelSha256: 'xyz' }, 'invalid-model-sha256'],
      [{ configSha256: '' }, 'missing-config-sha256'],
      [{ testItems: 5 }, 'too-few-test-items'],
      [{ labelCommitment: 'bad' }, 'missing-label-commitment'],
      [{ hiddenLabelsExposed: true }, 'labels-exposed'],
      [{ submissionCount: 2 }, 'budget-inconsistent'],
      [{ status: 'closed' }, 'status-inconsistent'],
      [{ maxSubmissions: 0 }, 'invalid-max-submissions'],
    ];
    const okTamper = tampers.every(([patch, code]) => {
      const r = tampered(patch);
      return r.available === true && r.valid === false && r.status === 'invalid' && r.issues.some((it) => it.code === code);
    });
    const badNull = verifyBlindProtocol(null);
    const okVerifyBad = badNull.available === false && badNull.valid === false && badNull.reason === 'invalid-protocol'
      && badNull.issues.some((it) => it.code === 'invalid-protocol') && same(badNull.checks, { schema: false, identifiers: false, hashes: false, labelCommitment: false, budget: false, labels: null });

    const badManifests = [
      [{ ...manifest, protocolId: '' }, 'missing-protocol-id'],
      [{ ...manifest, modelSha256: 'x' }, 'invalid-model-sha256'],
      [{ ...manifest, configSha256: undefined }, 'missing-config-sha256'],
      [{ ...manifest, dataSha256: 'g'.repeat(64) }, 'invalid-data-sha256'],
      [{ ...manifest, testItems: 9, hiddenLabels: LABELS.slice(0, 9) }, 'too-few-test-items'],
      [{ ...manifest, testItems: 12.5 }, 'invalid-test-items'],
      [{ ...manifest, hiddenLabels: [] }, 'empty-hidden-labels'],
      [{ ...manifest, hiddenLabels: [...LABELS.slice(0, 11), { a: 1 }] }, 'invalid-hidden-label'],
      [{ ...manifest, hiddenLabels: LABELS.slice(0, 11) }, 'label-count-mismatch'],
      [{ ...manifest, maxSubmissions: 0 }, 'invalid-max-submissions'],
      [{ ...manifest, hiddenLabels: undefined }, 'missing-hidden-labels'],
    ];
    const okBadCreate = badManifests.every(([m, code]) => {
      const r = createBlindProtocol(m, { salt: 's1' });
      return r.available === false && r.reason === code && r.protocol === null && r.issues.some((it) => it.code === code);
    }) && createBlindProtocol(null).available === false && createBlindProtocol(null).reason === 'missing-protocol-id';

    const sub = { modelSha256: H1, configSha256: H2, dataSha256: H3, predictionSha256: H1 };
    const receipt = recordBlindSubmission(p, sub);
    const okReceipt = receipt.available === true && receipt.accepted === true && receipt.schema === 'microx-blind-submission-receipt'
      && receipt.protocolId === 'P1' && receipt.submissionIndex === 1 && receipt.remainingSubmissions === 4 && receipt.status === 'open'
      && receipt.receiptId === 'b5d6758c1ccd91bd78251b31cb01a6b00d0744fc7196e8eec80a6778a6a64af4'
      && receipt.modelSha256 === H1 && receipt.configSha256 === H2 && receipt.dataSha256 === H3 && receipt.predictionSha256 === H1
      && receipt.updatedProtocol.submissionCount === 1 && receipt.updatedProtocol.remainingSubmissions === 4
      && receipt.updatedProtocol.submissions.length === 1 && same(receipt.updatedProtocol.submissions[0], {
        index: 1, receiptId: receipt.receiptId, modelSha256: H1, configSha256: H2, dataSha256: H3, predictionSha256: H1,
      })
      && p.submissionCount === 0 && p.submissions.length === 0 && !hasBadNum(JSON.stringify(receipt));

    const rejects = [
      [p, { modelSha256: H1, configSha256: H2 }, 'missing-submission-hash'],
      [p, { modelSha256: 'x', configSha256: H2, dataSha256: H3 }, 'invalid-submission-hash'],
      [p, { modelSha256: H1, configSha256: H2, dataSha256: 'd'.repeat(64) }, 'submission-hash-mismatch'],
      [p, null, 'invalid-submission'],
      [p, { modelSha256: H1, configSha256: H2, dataSha256: H3, predictionSha256: 'x' }, 'invalid-submission-hash'],
      [null, sub, 'invalid-protocol'],
      [{ ...p, submissionCount: 5, remainingSubmissions: 0, status: 'closed', submissions: [] }, sub, 'invalid-protocol'],
    ];
    const okRejects = rejects.every(([pr, s, code], idx) => {
      const r = recordBlindSubmission(pr, s);
      const expectedDetail = idx === rejects.length - 1 ? 'submissions-inconsistent' : code;
      return r.available === false && r.accepted === false && r.reason === code && r.issues.some((it) => it.code === expectedDetail)
        && !hasBadNum(JSON.stringify(r));
    });

    // 预算：maxSubmissions=2，两次成功后状态 closed；第三次拒；原协议不变
    const p2 = createBlindProtocol({ ...manifest, maxSubmissions: 2 }, { salt: 's1' }).protocol;
    const r1 = recordBlindSubmission(p2, { modelSha256: H1, configSha256: H2, dataSha256: H3 });
    const r2 = recordBlindSubmission(r1.updatedProtocol, { modelSha256: H1, configSha256: H2, dataSha256: H3, predictionSha256: H2 });
    const r3 = recordBlindSubmission(r2.updatedProtocol, { modelSha256: H1, configSha256: H2, dataSha256: H3 });
    const r2Verify = verifyBlindProtocol(r2.updatedProtocol);
    const okBudget = r1.available && r1.remainingSubmissions === 1 && r1.status === 'open'
      && r2.available && r2.submissionIndex === 2 && r2.remainingSubmissions === 0 && r2.status === 'closed'
      && r2.updatedProtocol.submissionCount === 2 && r2.updatedProtocol.submissions.length === 2
      && r2Verify.valid === true && r2Verify.remainingSubmissions === 0
      && r3.available === false && r3.accepted === false && r3.reason === 'submission-limit-reached' && r3.remainingSubmissions === 0
      && r3.updatedProtocol.submissionCount === 2 && p2.submissionCount === 0 && r2.receiptId !== r1.receiptId;

    if (!(okCreate && okVerify && okVerifyNoLabels && okLabelReject && okTamper && okVerifyBad && okBadCreate && okReceipt && okRejects && okBudget)) {
      throw new Error(JSON.stringify({ okCreate, okVerify, okVerifyNoLabels, okLabelReject, okTamper, okVerifyBad, okBadCreate, okReceipt, okRejects, okBudget, p, vOk }));
    }
    check('盲测协议：加盐标签承诺 8fab0736…（不输出隐藏标签/盐、标签或盐变化→承诺变化）、verify 标签复核/篡改 10 类/预算一致性、init 11 类缺项 reason、提交收据 b5d6758c…/哈希缺失·非法·不匹配/预算 2 次后 closed 与第三次拒绝/原协议不变', true);
  } catch (err) {
    check('盲测协议：标签承诺/校验/提交门禁/预算', false, String(err.message || err));
  }

  // 3) 模型/数据卡登记表
  try {
    const input = {
      cardId: 'C1',
      model: { name: 'microx-demo', version: '1.0.0', sha256: H1, intendedUse: 'research prototype', outOfScope: ['diagnosis', 'lie detection'] },
      data: { datasets: [{ name: 'synthetic-demo', sha256: H2, subjects: 10, role: 'test' }] },
      evaluation: { protocolId: 'P1' },
      governance: { owner: 'alice' },
    };
    const inputSnap = JSON.stringify(input);
    const built = buildModelDataCard(input);
    const card = built.card;
    const okBuild = built.available === true && built.valid === true && built.schema === 'microx-model-data-card-build'
      && built.issues.length === 0 && built.noAccuracyClaim === true && /ACC-02/.test(built.caveat)
      && card.schema === 'microx-model-data-card' && card.version === 1 && card.cardId === 'C1'
      && card.model.name === 'microx-demo' && card.model.version === '1.0.0' && card.model.sha256 === H1
      && card.model.intendedUse === 'research prototype' && same(card.model.outOfScope, ['diagnosis', 'lie detection'])
      && card.data.datasets.length === 1 && card.data.datasets[0].name === 'synthetic-demo' && card.data.datasets[0].sha256 === H2
      && card.data.datasets[0].subjects === 10 && card.data.datasets[0].role === 'test'
      && same(card.evaluation, { protocolId: 'P1', evidenceLevel: 'synthetic_or_toolchain_only', realDataStatus: 'real_data_unverified', frozenTest: false, preregistered: false, approvalRef: null, metricsSummary: null })
      && card.governance.owner === 'alice' && card.governance.reviewStatus === 'draft'
      && card.governance.knownLimitations.length === 1 && /不代表真实/.test(card.governance.knownLimitations[0])
      && card.governance.ethicsApproval === 'pending-ACC-02' && card.governance.updatedAt === null
      && card.noAccuracyClaim === true && /ACC-02/.test(card.caveat)
      && built.verification.available === true && built.verification.valid === true && built.verification.status === 'valid'
      && same(built.verification.checks, { schema: true, model: true, data: true, evaluation: true, governance: true, consistency: true })
      && JSON.stringify(input) === inputSnap && same(built, buildModelDataCard(input)) && same(JSON.parse(JSON.stringify(built)), built)
      && !hasBadNum(JSON.stringify(built));
    const okUppercase = validateModelDataCard({ ...card, model: { ...card.model, sha256: H1.toUpperCase() } }).valid === true
      && validateModelDataCard({ ...card, model: { ...card.model, sha256: H1.toUpperCase() } }).issues.length === 0;

    const tamperCases = [
      [null, 'invalid-card', true],
      [{ ...card, schema: 'x' }, 'invalid-schema', false],
      [{ ...card, cardId: '' }, 'missing-field', false],
      [{ ...card, model: { ...card.model, sha256: 'bad' } }, 'invalid-hash', false],
      [{ ...card, model: { ...card.model, outOfScope: [] } }, 'empty-list', false],
      [{ ...card, model: { ...card.model, intendedUse: '' } }, 'missing-field', false],
      [{ ...card, data: { datasets: [] } }, 'empty-list', false],
      [{ ...card, data: { datasets: [{ name: 'd', sha256: 'bad' }] } }, 'invalid-hash', false],
      [{ ...card, data: { datasets: [{ name: 'd', sha256: H2, subjects: -1 }] } }, 'invalid-subjects', false],
      [{ ...card, evaluation: { ...card.evaluation, evidenceLevel: 'x' } }, 'invalid-enum', false],
      [{ ...card, evaluation: { ...card.evaluation, realDataStatus: 'x' } }, 'invalid-enum', false],
      [{ ...card, evaluation: { ...card.evaluation, frozenTest: 'yes' } }, 'invalid-type', false],
      [{ ...card, evaluation: { ...card.evaluation, realDataStatus: 'real_data_verified' } }, 'synthetic-claims-real-data', false],
      [{ ...card, governance: { ...card.governance, owner: '' } }, 'missing-field', false],
      [{ ...card, governance: { ...card.governance, reviewStatus: 'x' } }, 'invalid-enum', false],
      [{ ...card, governance: { ...card.governance, knownLimitations: [] } }, 'empty-list', false],
      [{ ...card, governance: { ...card.governance, ethicsApproval: '' } }, 'missing-field', false],
    ];
    const okTamper = tamperCases.every(([c, code, nullish]) => {
      const v = validateModelDataCard(c);
      if (nullish) return v.available === false && v.valid === false && v.reason === code && v.issues.some((it) => it.code === code);
      return v.available === true && v.valid === false && v.status === 'invalid' && v.issues.some((it) => it.code === code);
    });
    // 真实数据声明：缺审批/冻结/预注册/证据等级 → 多个 unverified/consistency issues；全部满足才 valid
    const realClaimBad = validateModelDataCard({ ...card, evaluation: { ...card.evaluation, realDataStatus: 'real_data_verified', evidenceLevel: 'real_data_verified', frozenTest: true, preregistered: true } });
    const realClaimGood = validateModelDataCard({
      ...card,
      evaluation: { ...card.evaluation, realDataStatus: 'real_data_verified', evidenceLevel: 'real_data_verified', frozenTest: true, preregistered: true, approvalRef: 'IRB-2026-001' },
    });
    const okRealClaim = realClaimBad.available === true && realClaimBad.valid === false
      && realClaimBad.issues.filter((it) => it.code === 'unverified-real-data-claim').length === 1
      && realClaimBad.issues.some((it) => it.field === 'evaluation.approvalRef')
      && realClaimGood.available === true && realClaimGood.valid === true && same(realClaimGood.issues, []);
    const badBuilds = [
      [{ cardId: 'C1' }, 'missing-field'],
      [{ ...input, cardId: '' }, 'missing-field'],
      [{ ...input, model: { ...input.model, outOfScope: [] } }, 'empty-list'],
      [{ ...input, data: { datasets: [] } }, 'empty-list'],
      [{ ...input, evaluation: { ...input.evaluation, realDataStatus: 'real_data_verified' } }, 'synthetic-claims-real-data'],
    ];
    const okBadBuild = badBuilds.every(([inp, code]) => {
      const r = buildModelDataCard(inp);
      return r.available === false && r.valid === false && r.reason === code && r.card === null && r.issues.some((it) => it.code === code)
        && r.verification.valid === false && r.noAccuracyClaim === true && !hasBadNum(JSON.stringify(r));
    });
    if (!(okBuild && okUppercase && okTamper && okRealClaim && okBadBuild)) {
      throw new Error(JSON.stringify({ okBuild, okUppercase, okTamper, okRealClaim, okBadBuild, card }));
    }
    check('模型/数据卡登记表：合成默认卡构建通过（evaluation 默认 synthetic_or_toolchain_only/real_data_unverified、governance 默认 draft/pending-ACC-02/已知局限、checks 全 true、哈希大写归一）、17 类篡改/缺项/非法枚举/负样本数 issues；合成声称真实→synthetic-claims-real-data；真实声明缺审批→unverified-real-data-claim，配齐 evidence/frozen/preregistered/approvalRef 才 valid', true);
  } catch (err) {
    check('模型/数据卡登记表：构建/校验/真实数据声明一致性', false, String(err.message || err));
  }

  // 4) 测量不变性 / DIF
  try {
    const eqData = makeInvarianceData('equal');
    const eqSnap = JSON.stringify(eqData);
    const eq = analyzeMeasurementInvariance(eqData, {});
    const itemNames = ['i1', 'i2', 'i3', 'i4'];
    const mod = (array) => array.map((it) => [it.item, it.chiSquare, it.p, it.pAdjusted]);
    const okEq = eq.available === true && eq.schema === 'microx-measurement-invariance' && eq.evidenceLevel === 'synthetic_or_toolchain_only'
      && eq.noAccuracyClaim === true && eq.heuristic === true && /ACC-02/.test(eq.caveat)
      && eq.n === 120 && eq.skipped === 0 && eq.groupKey === 'group' && eq.groups.length === 3
      && same(eq.groups.map((g) => [g.name, g.n]), [['A', 40], ['B', 40], ['C', 40]])
      && eq.groupCount === 3 && same(eq.items, itemNames) && eq.itemCount === 4
      && same(eq.design, { anchor: 'mean-rest', baseGroup: 'A', alpha: 0.05, minGroupN: 8, minItems: 3, df: 2 })
      && eq.configural.passed === true && same(eq.configural.issues, [])
      && eq.metric.passed === true && eq.metric.nonInvariantItems.length === 0 && eq.metric.method === 'ols-group-anchor-interaction-joint-wald-holm'
      && same(mod(eq.metric.itemTests), [
        ['i1', 0.147369, 0.928965, 1], ['i2', 2.281599, 0.319563, 1], ['i3', 2.077553, 0.353887, 1], ['i4', 1.10226, 0.576298, 1],
      ])
      && eq.scalar.passed === true && eq.scalar.nonInvariantItems.length === 0
      && same(mod(eq.scalar.itemTests), [
        ['i1', 0.077293, 0.962091, 1], ['i2', 2.762679, 0.251242, 0.985424], ['i3', 0.115834, 0.943728, 1], ['i4', 2.801954, 0.246356, 0.985424],
      ])
      && same(eq.difItems, []) && eq.overallLevel === 'scalar' && JSON.stringify(eqData) === eqSnap
      && same(eq, analyzeMeasurementInvariance(eqData, {})) && same(JSON.parse(JSON.stringify(eq)), eq) && !hasBadNum(JSON.stringify(eq));

    const difData = makeInvarianceData('intercept');
    const dif = analyzeMeasurementInvariance(difData);
    const okDif = dif.available === true && dif.overallLevel === 'metric' && dif.configural.passed === true
      && dif.metric.passed === true && dif.metric.nonInvariantItems.length === 0
      && dif.scalar.passed === false && same(dif.scalar.nonInvariantItems, ['i2']) && same(dif.difItems, ['i2'])
      && dif.scalar.itemTests[1].item === 'i2' && dif.scalar.itemTests[1].chiSquare === 44.925474
      && dif.scalar.itemTests[1].p === 0 && dif.scalar.itemTests[1].pAdjusted === 0 && dif.scalar.itemTests[1].significant === true
      && dif.scalar.itemTests[0].p === 0.163113 && dif.scalar.itemTests[0].pAdjusted === 0.326226
      && same(dif.metric.itemTests.map((t) => t.chiSquare), [0.147369, 2.281599, 2.077553, 1.10226])
      && !same(dif.scalar.itemTests[1].chiSquare, eq.scalar.itemTests[1].chiSquare) && !hasBadNum(JSON.stringify(dif));

    const loadData = makeInvarianceData('loading');
    const load = analyzeMeasurementInvariance(loadData);
    const okLoad = load.available === true && load.overallLevel === 'configural' && load.configural.passed === true
      && load.metric.passed === false && same(load.metric.nonInvariantItems, ['i3']) && same(load.difItems, ['i3'])
      && load.metric.itemTests[2].item === 'i3' && load.metric.itemTests[2].chiSquare === 43.340476
      && load.metric.itemTests[2].p === 0 && load.metric.itemTests[2].pAdjusted === 0 && load.metric.itemTests[2].significant === true
      && load.metric.itemTests[1].item === 'i2' && load.metric.itemTests[1].p === 0.020056 && load.metric.itemTests[1].pAdjusted === 0.060168
      && load.metric.itemTests[1].significant === false && load.scalar.passed === false && load.scalar.nonInvariantItems.length === 0
      && !hasBadNum(JSON.stringify(load));

    // 自定义 groupKey（device）：等价分组重命名后结论不变
    const devData = eqData.map((r) => ({ device: 'dev-' + r.group, items: r.items }));
    const dev = analyzeMeasurementInvariance(devData, { groupKey: 'device' });
    const okKey = dev.available === true && dev.groupKey === 'device' && dev.overallLevel === 'scalar'
      && same(dev.groups.map((g) => g.name), ['dev-A', 'dev-B', 'dev-C'])
      && dev.design.baseGroup === 'dev-A' && dev.design.df === 2
      && dev.metric.passed === true && dev.scalar.passed === true;

    // 退化 reason
    const bad1 = [null, 'x', {}, { foo: 1 }].map((x) => analyzeMeasurementInvariance(x));
    const okBad1 = bad1.every((r) => r.available === false && r.reason === 'invalid-records' && Array.isArray(r.groups) && Array.isArray(r.items));
    const empty = analyzeMeasurementInvariance([]);
    const allBad = analyzeMeasurementInvariance([null, 3, { group: '', items: { a: 1 } }, { group: 'A', items: { a: 'x' } }]);
    const oneGroup = analyzeMeasurementInvariance(eqData.filter((r) => r.group === 'A'));
    const fewItems = analyzeMeasurementInvariance(eqData.map((r) => ({ group: r.group, items: { i1: r.items.i1, i2: r.items.i2 } })));
    const smallGroup = analyzeMeasurementInvariance(eqData, { minGroupN: 41 });
    const noVar = analyzeMeasurementInvariance(eqData.map((r) => ({ group: r.group, items: { ...r.items, i1: 0.5 } })));
    const okDeg = empty.available === false && empty.reason === 'no-records'
      && allBad.available === false && allBad.reason === 'no-valid-records' && allBad.skipped === 4
      && oneGroup.available === false && oneGroup.reason === 'too-few-groups'
      && fewItems.available === false && fewItems.reason === 'too-few-items'
      && smallGroup.available === false && smallGroup.reason === 'insufficient-group-sample' && smallGroup.groups.length === 3
      && noVar.available === false && noVar.reason === 'no-variance' && noVar.issues.some((it) => it.code === 'no-variance')
      && [empty, allBad, oneGroup, fewItems, smallGroup, noVar].every((r) => r.schema === 'microx-measurement-invariance' && r.noAccuracyClaim === true && /ACC-02/.test(r.caveat) && !hasBadNum(JSON.stringify(r)));

    // 脏记录跳过：追加 1 条非对象 + 1 条缺题项，结论与 eq 一致（skipped=2）
    const dirty = analyzeMeasurementInvariance([...eqData, null, { group: 'A', items: { i1: 1 } }]);
    const okDirty = dirty.available === true && dirty.skipped === 2 && dirty.n === 120 && same(dirty.design, eq.design)
      && same(dirty.items, eq.items) && same(dirty.metric.itemTests, eq.metric.itemTests)
      && same(dirty.scalar.itemTests, eq.scalar.itemTests) && dirty.overallLevel === 'scalar';

    if (!(okEq && okDif && okLoad && okKey && okBad1 && okDeg && okDirty)) {
      throw new Error(JSON.stringify({ okEq, okDif, okLoad, okKey, okBad1, okDeg, okDirty, eq: { m: mod(eq.metric.itemTests), s: mod(eq.scalar.itemTests) }, dif: { overall: dif.overallLevel, scalar: dif.scalar.itemTests, difItems: dif.difItems }, load: { overall: load.overallLevel, metric: load.metric.itemTests } }));
    }
    check('测量不变性筛查：3 组×40×4 合成夹具——等价→scalar（metric Wald 0.147369/2.281599/2.077553/1.10226、scalar 0.077293/2.762679/0.115834/2.801954 及 Holm p）、截距 DIF→metric（i2：χ²=44.925474 p=0，difItems=[i2]）、载荷 DIF→configural（i3：χ²=43.340476 p=0，i2 pAdj=0.060168 不显著）；groupKey=device 重命名等价；脏记录 skipped=2 且结论不变；空/全非法/单组/题项不足/组样本不足/无方差退化 reason', true);
  } catch (err) {
    check('测量不变性：等价/DIF/分组键/退化/跳过', false, String(err.message || err));
  }

  // 5) 预测效度
  try {
    const data = makePredictionData();
    const snap = JSON.stringify(data);
    const v = evaluatePredictiveValidity(data, {});
    const okBase = v.available === true && v.schema === 'microx-predictive-validity'
      && v.evidenceLevel === 'synthetic_or_toolchain_only' && v.noAccuracyClaim === true && /ACC-02/.test(v.caveat)
      && v.skipped === 0 && v.n === 200 && v.positives === 97 && v.negatives === 103 && v.eventRate === 0.485
      && v.auc === 0.736463 && same(v.aucCi95, { ci: [0.667062, 0.802334], validResamples: 200, requested: 200 })
      && v.brier === 0.208823 && v.brierSkill === 0.163955 && v.ece === 0.08298 && v.correlation === 0.40854
      && same(v.calibration, { intercept: -0.126022, slope: 0.952883, converged: true, meanPrediction: 0.511548, eventRate: 0.485, calibrationInTheLarge: 0.026548 })
      && v.eceBins.length === 10 && v.eceBins.reduce((s, b) => s + b.count, 0) === 200
      && v.eceBins.every((b) => b.count > 0 && b.meanPrediction !== null && b.eventRate !== null && Number.isFinite(b.gap))
      && same(v.eceBins.map((b) => b.count), [3, 13, 20, 27, 42, 23, 29, 24, 15, 4])
      && same(v.horizons, ['long', 'short']) && Object.keys(v.byHorizon).length === 2
      && same(v.byHorizon, {
        long: { n: 100, positives: v.byHorizon.long.positives, negatives: v.byHorizon.long.negatives, singleClass: false, auc: 0.7464, brier: 0.208448, brierSkill: v.byHorizon.long.brierSkill, ece: 0.075874, correlation: v.byHorizon.long.correlation, calibration: v.byHorizon.long.calibration },
        short: { n: 100, positives: v.byHorizon.short.positives, negatives: v.byHorizon.short.negatives, singleClass: false, auc: 0.725411, brier: 0.209198, brierSkill: v.byHorizon.short.brierSkill, ece: 0.133739, correlation: v.byHorizon.short.correlation, calibration: v.byHorizon.short.calibration },
      })
      && v.byHorizon.long.positives + v.byHorizon.short.positives === 97
      && v.byHorizon.long.positives >= 40 && v.byHorizon.short.positives >= 40
      && same(v.warnings, [])
      && same(v.options, { minSamples: 20, bootstrapResamples: 200, bootstrapMinValid: 20, eceBins: 10, seed: 42, horizonKey: 'horizon' })
      && JSON.stringify(data) === snap && same(v, evaluatePredictiveValidity(data, {}))
      && same(JSON.parse(JSON.stringify(v)), v) && !hasBadNum(JSON.stringify(v));

    // 自定义 horizonKey / 包装 / 脏记录跳过 / 确定性种子差异
    const wrapped = data.map((r) => ({ prediction: r.prediction, outcome: r.outcome === 1 ? true : false, period: r.horizon === 'short' ? 1 : 2 }));
    const vW = evaluatePredictiveValidity({ samples: wrapped }, { horizonKey: 'period', bootstrapResamples: 50, seed: 7, eceBins: 5 });
    const okCustom = vW.available === true && vW.n === 200 && vW.auc === v.auc && vW.brier === v.brier
      && same(vW.horizons, ['1', '2']) && vW.byHorizon['1'].n === 100 && vW.byHorizon['2'].n === 100
      && vW.options.horizonKey === 'period' && vW.options.bootstrapResamples === 50 && vW.options.seed === 7 && vW.options.eceBins === 5
      && vW.eceBins.length === 5 && vW.aucCi95.requested === 50 && vW.aucCi95.validResamples === 50
      && vW.aucCi95.ci !== null && vW.aucCi95.ci[0] >= 0 && vW.aucCi95.ci[1] <= 1
      && !same(vW.aucCi95, v.aucCi95) && same(vW, evaluatePredictiveValidity({ samples: wrapped }, { horizonKey: 'period', bootstrapResamples: 50, seed: 7, eceBins: 5 }));

    const dirty = [
      ...data,
      null, 'x', { prediction: 0.5, outcome: 2 }, { prediction: 1.5, outcome: 1 }, { prediction: -0.1, outcome: 0 },
      { prediction: 'x', outcome: 1 }, { outcome: 1 }, { prediction: 0.5 },
    ];
    const vDirty = evaluatePredictiveValidity(dirty);
    const okDirty = vDirty.available === true && vDirty.byHorizon.long && vDirty.n === 200 && vDirty.skipped === 8
      && vDirty.auc === v.auc && vDirty.brier === v.brier && vDirty.byHorizon.long.n === 100
      && vDirty.warnings.length === 1 && /8 条记录/.test(vDirty.warnings[0]);

    const badNull = [null, 'x', {}, { foo: 1 }].map((x) => evaluatePredictiveValidity(x));
    const okBad1 = badNull.every((r) => r.available === false && r.reason === 'invalid-records' && r.n === 0 && Array.isArray(r.warnings));
    const vEmpty = evaluatePredictiveValidity([]);
    const vAllBad = evaluatePredictiveValidity([null, { prediction: 2, outcome: 1 }]);
    const vFew = evaluatePredictiveValidity(data.slice(0, 19));
    const vSingle = evaluatePredictiveValidity(data.map((r) => ({ ...r, outcome: 1 })));
    const okBad2 = vEmpty.available === false && vEmpty.reason === 'no-records'
      && vAllBad.available === false && vAllBad.reason === 'no-valid-records' && vAllBad.skipped === 2
      && vFew.available === false && vFew.reason === 'too-few-samples' && vFew.n === 19 && vFew.minSamples === 20
      && vSingle.available === false && vSingle.reason === 'single-class' && vSingle.n === 200 && vSingle.positives === 200
      && [vEmpty, vAllBad, vFew, vSingle].every((r) => r.schema === 'microx-predictive-validity' && r.noAccuracyClaim === true && /ACC-02/.test(r.caveat) && !hasBadNum(JSON.stringify(r)));
    // 单类 horizon 不崩：把 long 全部 outcome=1
    const singleHorizon = evaluatePredictiveValidity(data.map((r) => (r.horizon === 'long' ? { ...r, outcome: 1 } : r)));
    const okSingleHorizon = singleHorizon.available === true && singleHorizon.byHorizon.long.singleClass === true
      && singleHorizon.byHorizon.long.auc === null && singleHorizon.byHorizon.short.singleClass === false
      && singleHorizon.byHorizon.short.auc !== null && singleHorizon.byHorizon.long.brier !== null;
    if (!(okBase && okCustom && okDirty && okBad1 && okBad2 && okSingleHorizon)) {
      throw new Error(JSON.stringify({ okBase, okCustom, okDirty, okBad1, okBad2, okSingleHorizon, v: { auc: v.auc, ci: v.aucCi95, brier: v.brier, ece: v.ece, cal: v.calibration, byH: v.byHorizon }, vW: vW.aucCi95 }));
    }
    check('预测效度：合成 200 条记录手算 AUC 0.736463/CI [0.667062,0.802334]/Brier 0.208823/skill 0.163955/ECE 0.08298/相关 0.40854/重校准截距 -0.126022 斜率 0.952883；horizon 分层 long 0.7464/short 0.725411；自定义 horizonKey+bootstrap 50 seed 7、8 条脏记录跳过、单类 horizon 不崩、空/全非法/样本不足/单类退化', true);
  } catch (err) {
    check('预测效度：指标/分层/脏记录/退化', false, String(err.message || err));
  }

  // 6) 决策曲线
  try {
    const data = makePredictionData();
    const snap = JSON.stringify(data);
    const d = decisionCurveAnalysis(data, {});
    const okBase = d.available === true && d.schema === 'microx-decision-curve'
      && d.evidenceLevel === 'synthetic_or_toolchain_only' && d.noAccuracyClaim === true && /ACC-02/.test(d.caveat)
      && d.skipped === 0 && d.n === 200 && d.positives === 97 && d.negatives === 103 && d.prevalence === 0.485
      && d.thresholds.length === 19 && same(d.thresholds, [...DCA_DEFAULTS.thresholds])
      && d.points.length === 19
      && same(d.points[0], {
        threshold: 0.05, netBenefit: 0.458158, treatAll: 0.457895, treatNone: 0, benefitOverTreatAll: 0.000263,
        benefitOverTreatNone: 0.458158, ci95: [0.384099, 0.532099], truePositives: 97, falsePositives: 102,
        flaggedRate: 0.995, beneficialOverBoth: true,
      })
      && same(d.points[3], {
        threshold: 0.2, netBenefit: 0.35125, treatAll: 0.35625, treatNone: 0, benefitOverTreatAll: -0.005,
        benefitOverTreatNone: 0.35125, ci95: [0.2675, 0.431531], truePositives: 93, falsePositives: 91,
        flaggedRate: 0.92, beneficialOverBoth: false,
      })
      && same(d.points[8], {
        threshold: 0.45, netBenefit: 0.179091, treatAll: 0.063636, treatNone: 0, benefitOverTreatAll: 0.115455,
        benefitOverTreatNone: 0.179091, ci95: [0.096341, 0.27333], truePositives: 71, falsePositives: 43,
        flaggedRate: 0.57, beneficialOverBoth: true,
      })
      && d.points.every((p) => Number.isFinite(p.netBenefit) && p.treatNone === 0 && Array.isArray(p.ci95) && p.ci95[0] <= p.ci95[1]
        && p.beneficialOverBoth === (p.netBenefit > Math.max(p.treatAll, 0) + 1e-9)
        && Math.abs(p.benefitOverTreatAll - (p.netBenefit - p.treatAll)) < 2e-6
        && Math.abs(p.benefitOverTreatNone - p.netBenefit) < 1e-9
        && Math.abs(p.netBenefit - (p.truePositives / 200 - (p.falsePositives / 200) * (p.threshold / (1 - p.threshold)))) < 2e-6)
      && d.summary.maxNetBenefit === 0.458158 && d.summary.optimalThreshold === 0.05
      && d.summary.beneficialOverBothCount === 15
      && same(d.summary.beneficialOverBothThresholds, [0.05, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9])
      && same(d.summary.rangeBeneficialOverBoth, [0.05, 0.9])
      && d.summary.ciAboveZeroCount === 14
      && same(d.summary.ciAboveZeroThresholds, [0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6, 0.75, 0.9])
      && same(d.warnings, []) && same(d.options, { minSamples: 20, bootstrapResamples: 200, bootstrapMinValid: 20, seed: 42, alpha: 0.05, thresholds: [...DCA_DEFAULTS.thresholds] })
      && JSON.stringify(data) === snap && same(d, decisionCurveAnalysis(data, {}))
      && same(JSON.parse(JSON.stringify(d)), d) && !hasBadNum(JSON.stringify(d));

    const d3 = decisionCurveAnalysis(data, [0.8, 0.2, 0.5, 0.5]);
    const okCustom = d3.available === true && same(d3.thresholds, [0.2, 0.5, 0.8]) && d3.points.length === 3
      && same(d3.points.map((p) => [p.threshold, p.netBenefit, p.treatAll, p.beneficialOverBoth]), [
        [0.2, 0.35125, 0.35625, false], [0.5, 0.135, -0.03, true], [0.8, 0.02, -1.575, true],
      ])
      && same(d3.summary.beneficialOverBothThresholds, [0.5, 0.8]) && d3.summary.beneficialOverBothCount === 2
      && same(d3.summary.rangeBeneficialOverBoth, [0.5, 0.8]) && d3.summary.maxNetBenefit === 0.35125 && d3.summary.optimalThreshold === 0.2
      && d3.options.thresholds.join(',') === '0.2,0.5,0.8' && same(d3.warnings, []);
    const dFiltered = decisionCurveAnalysis(data, { thresholds: [0, 1, -0.2, 'x', 0.5, NaN, 0.5, 0.25], seed: 7, bootstrapResamples: 50 });
    const okFilter = dFiltered.available === true && same(dFiltered.thresholds, [0.25, 0.5]) && dFiltered.points.length === 2
      && dFiltered.options.seed === 7 && dFiltered.options.bootstrapResamples === 50 && dFiltered.warnings.some((w) => /忽略 5 个非法阈值/.test(w))
      && dFiltered.points.every((p) => p.ci95 && p.ci95.length === 2);
    const dFallback = decisionCurveAnalysis(data, { thresholds: [0, 1, NaN] });
    const okFallback = dFallback.available === true && dFallback.thresholds.length === 19 && same(dFallback.thresholds, [...DCA_DEFAULTS.thresholds])
      && dFallback.warnings.some((w) => /忽略 3 个非法阈值/.test(w)) && dFallback.warnings.some((w) => /回退默认阈值网格/.test(w));

    const badNull = [null, 'x', {}, { foo: 1 }].map((x) => decisionCurveAnalysis(x));
    const okBad1 = badNull.every((r) => r.available === false && r.reason === 'invalid-records' && r.points.length === 0 && r.summary === null && Array.isArray(r.warnings));
    const dEmpty = decisionCurveAnalysis([]);
    const dAllBad = decisionCurveAnalysis([null, { prediction: 1.5, outcome: 1 }]);
    const dFew = decisionCurveAnalysis(data.slice(0, 19));
    const dSingle = decisionCurveAnalysis(data.map((r) => ({ ...r, outcome: 0 })));
    const okBad2 = dEmpty.available === false && dEmpty.reason === 'no-records'
      && dAllBad.available === false && dAllBad.reason === 'no-valid-records' && dAllBad.skipped === 2
      && dFew.available === false && dFew.reason === 'too-few-samples' && dFew.n === 19
      && dSingle.available === false && dSingle.reason === 'single-class' && dSingle.positives === 0 && dSingle.negatives === 200
      && [dEmpty, dAllBad, dFew, dSingle].every((r) => r.schema === 'microx-decision-curve' && r.noAccuracyClaim === true && /ACC-02/.test(r.caveat) && !hasBadNum(JSON.stringify(r)));
    // 常数风险手算：全预测 0.5、一半阳性 n=200 → 阈值 0.5 时 NB=0、treatAll=0；阈值 0.4 时 NB=treatAll=1/6
    const flat = decisionCurveAnalysis(Array.from({ length: 200 }, (_, i) => ({ prediction: 0.5, outcome: i < 100 ? 1 : 0 })), [0.5, 0.4]);
    const okFlat = flat.available === true && flat.points[0].threshold === 0.4 && flat.points[0].netBenefit === 0.166667
      && flat.points[0].treatAll === 0.166667 && flat.points[0].benefitOverTreatAll === 0
      && flat.points[0].truePositives === 100 && flat.points[0].falsePositives === 100
      && flat.points[1].threshold === 0.5 && flat.points[1].netBenefit === 0 && flat.points[1].treatAll === 0
      && flat.points[1].truePositives === 100 && flat.points[1].falsePositives === 100
      && flat.summary.maxNetBenefit === 0.166667 && flat.summary.optimalThreshold === 0.4
      && flat.summary.beneficialOverBothCount === 0 && flat.summary.rangeBeneficialOverBoth === null;

    if (!(okBase && okCustom && okFilter && okFallback && okBad1 && okBad2 && okFlat)) {
      throw new Error(JSON.stringify({ okBase, okCustom, okFilter, okFallback, okBad1, okBad2, okFlat, p0: d.points[0], p3: d.points[3], p8: d.points[8], sum: d.summary }));
    }
    check('决策曲线 DCA：合成 200 条记录逐阈值净获益手算（0.05→0.458158/treatAll 0.457895、0.2→0.35125/treatAll 0.35625、0.45→0.179091/CI [0.096341,0.27333]）、最优阈值 0.05/最大净获益 0.458158、优于 treat-all/零 15 个阈值范围 [0.05,0.9]、CI 上零 14 个；自定义排序去重 [0.2,0.5,0.8]、非法阈值过滤/回退、常数风险手算 NB=0、退化 reason', true);
  } catch (err) {
    check('决策曲线：净获益/对照/CI/阈值/退化', false, String(err.message || err));
  }

  // 7) CLI
  try {
    const manifestFile = writeJson('manifest.json', { protocolId: 'P1', modelSha256: H1, configSha256: H2, dataSha256: H3, testItems: 12, hiddenLabels: LABELS });
    const labelsFile = writeJson('labels.json', LABELS);
    const labelsObjFile = writeJson('labels-obj.json', { labels: LABELS });
    const protocolOut = path.join(tmp, 'protocol.json');
    const ri = run(SCRIPTS.blind, ['init', manifestFile, '--salt', 's1', '--out', protocolOut]);
    const pi = ri.status === 0 ? JSON.parse(ri.stdout) : null;
    const pModule = createBlindProtocol({ protocolId: 'P1', modelSha256: H1, configSha256: H2, dataSha256: H3, testItems: 12, hiddenLabels: LABELS }, { salt: 's1' }).protocol;
    const okInitCli = ri.status === 0 && pi && pi.available === true && pi.schema === 'microx-blind-protocol'
      && pi.tool === 'scripts/blind_eval_protocol.mjs' && typeof pi.appVersion === 'string' && pi.appVersion.length > 0
      && typeof pi.generatedAt === 'string' && !Number.isNaN(Date.parse(pi.generatedAt))
      && pi.protocolId === 'P1' && pi.labelCommitment === pModule.labelCommitment && pi.labelCount === 12 && pi.hiddenLabelsExposed === false
      && same(pi.options, { saltProvided: true, saltDefaulted: false, maxSubmissions: 5, testItems: 12 })
      && same(pi.source, { file: 'manifest.json' })
      && !JSON.stringify(pi).includes('"hiddenLabels"') && !JSON.stringify(pi).includes('"salt"')
      && ri.stdout === fs.readFileSync(protocolOut, 'utf8') && /隐藏标签未输出/.test(ri.stderr) && /不代表真实/.test(ri.stderr) && /ACC-02/.test(ri.stderr)
      && !hasBadNum(ri.stdout);
    const rv = run(SCRIPTS.blind, ['verify', protocolOut, '--labels', labelsObjFile, '--salt', 's1']);
    const pv = rv.status === 0 ? JSON.parse(rv.stdout) : null;
    const okVerifyCli = rv.status === 0 && pv && pv.valid === true && pv.available === true
      && pv.protocolId === 'P1' && pv.submissionCount === 0 && pv.maxSubmissions === 5 && pv.remainingSubmissions === 5
      && same(pv.checks, { schema: true, identifiers: true, hashes: true, labelCommitment: true, budget: true, labels: true })
      && same(pv.options, { labelsChecked: true, saltProvided: true })
      && /协议校验通过/.test(rv.stderr) && /标签承诺复核=通过/.test(rv.stderr) && /ACC-02/.test(rv.stderr) && !hasBadNum(rv.stdout);
    const rvBad = run(SCRIPTS.blind, ['verify', protocolOut, '--labels', labelsFile, '--salt', 's2']);
    const okVerifyBad = rvBad.status === 2 && rvBad.stdout === '' && /协议校验失败/.test(rvBad.stderr)
      && /label-commitment-mismatch/.test(rvBad.stderr) && /用法：/.test(rvBad.stderr) && /退出码/.test(rvBad.stderr);
    const subFile = writeJson('submission.json', { modelSha256: H1, configSha256: H2, dataSha256: H3, predictionSha256: H1 });
    const rsub = run(SCRIPTS.blind, ['submit', protocolOut, subFile]);
    const psub = rsub.status === 0 ? JSON.parse(rsub.stdout) : null;
    const okSubmitCli = rsub.status === 0 && psub && psub.accepted === true && psub.submissionIndex === 1 && psub.remainingSubmissions === 4
      && psub.status === 'open' && psub.receiptId === 'b5d6758c1ccd91bd78251b31cb01a6b00d0744fc7196e8eec80a6778a6a64af4'
      && psub.updatedProtocol.submissionCount === 1 && same(psub.source, { protocolFile: 'protocol.json', submissionFile: 'submission.json' })
      && JSON.parse(fs.readFileSync(protocolOut, 'utf8')).submissionCount === 0
      && /提交已受理/.test(rsub.stderr) && /ACC-02/.test(rsub.stderr) && !hasBadNum(rsub.stdout);
    const subRejectFile = writeJson('submission-reject.json', { modelSha256: H1, configSha256: H2, dataSha256: 'd'.repeat(64) });
    const rsubBad = run(SCRIPTS.blind, ['submit', protocolOut, subRejectFile]);
    const okSubmitReject = rsubBad.status === 2 && rsubBad.stdout === '' && /提交被拒/.test(rsubBad.stderr)
      && /submission-hash-mismatch/.test(rsubBad.stderr);

    const cardInputFile = writeJson('card-input.json', {
      cardId: 'C1',
      model: { name: 'm', version: '1', sha256: H1, intendedUse: 'research', outOfScope: ['diagnosis'] },
      data: { datasets: [{ name: 'syn', sha256: H2, subjects: 10 }] },
      evaluation: { protocolId: 'P1' },
      governance: { owner: 'alice' },
    });
    const cardOut = path.join(tmp, 'card.json');
    const rcard = run(SCRIPTS.blind, ['card', cardInputFile, '--out', cardOut]);
    const pcard = rcard.status === 0 ? JSON.parse(rcard.stdout) : null;
    const okCardCli = rcard.status === 0 && pcard && pcard.available === true && pcard.schema === 'microx-eval-governance-card'
      && pcard.card.cardId === 'C1' && pcard.verification.valid === true
      && pcard.card.evaluation.evidenceLevel === 'synthetic_or_toolchain_only' && pcard.card.evaluation.realDataStatus === 'real_data_unverified'
      && pcard.tool === 'scripts/blind_eval_protocol.mjs' && rcard.stdout === fs.readFileSync(cardOut, 'utf8')
      && /模型\/数据卡登记通过/.test(rcard.stderr) && /ACC-02/.test(rcard.stderr);
    const rawCardFile = writeJson('raw-card.json', pcard.card);
    const rverifyCard = run(SCRIPTS.blind, ['verify-card', rawCardFile]);
    const pverifyCard = rverifyCard.status === 0 ? JSON.parse(rverifyCard.stdout) : null;
    const okVerifyCardCli = rverifyCard.status === 0 && pverifyCard && pverifyCard.valid === true && pverifyCard.cardId === 'C1'
      && pverifyCard.checks.consistency === true && /模型\/数据卡校验通过/.test(rverifyCard.stderr);
    const badCardFile = writeJson('bad-card.json', { ...pcard.card, evaluation: { ...pcard.card.evaluation, realDataStatus: 'real_data_verified' } });
    const rverifyCardBad = run(SCRIPTS.blind, ['verify-card', badCardFile]);
    const okVerifyCardBad = rverifyCardBad.status === 2 && rverifyCardBad.stdout === '' && /模型\/数据卡校验失败/.test(rverifyCardBad.stderr)
      && /synthetic-claims-real-data/.test(rverifyCardBad.stderr);

    // invariance CLI
    const invEqFile = writeJson('inv-eq.json', makeInvarianceData('equal'));
    const invDifFile = writeJson('inv-dif.json', makeInvarianceData('intercept'));
    const invLoadFile = writeJson('inv-load.json', makeInvarianceData('loading'));
    const invOut = path.join(tmp, 'inv-out.json');
    const rInv = run(SCRIPTS.invariance, [invEqFile, '--out', invOut]);
    const pInv = rInv.status === 0 ? JSON.parse(rInv.stdout) : null;
    const invModule = analyzeMeasurementInvariance(makeInvarianceData('equal'));
    const okInvCli = rInv.status === 0 && pInv && pInv.available === true && pInv.schema === 'microx-eval-governance-invariance'
      && pInv.overallLevel === 'scalar' && pInv.metric.passed === true && pInv.scalar.passed === true && pInv.difItems.length === 0
      && same(pInv.groups, invModule.groups) && same(pInv.items, invModule.items) && same(pInv.design, invModule.design)
      && same(pInv.metric.itemTests, invModule.metric.itemTests) && same(pInv.scalar.itemTests, invModule.scalar.itemTests)
      && same(pInv.options, { groupKey: 'group', minGroupN: 8, minItems: 3, alpha: 0.05 }) && same(pInv.source, { file: 'inv-eq.json' })
      && pInv.tool === 'scripts/measurement_invariance.mjs' && rInv.stdout === fs.readFileSync(invOut, 'utf8')
      && /测量不变性筛查（3 组 × 4 题项/.test(rInv.stderr) && /overallLevel=scalar/.test(rInv.stderr) && /不代表真实/.test(rInv.stderr) && /ACC-02/.test(rInv.stderr)
      && !hasBadNum(rInv.stdout);
    const rInvDif = run(SCRIPTS.invariance, [invDifFile, '--group-key', 'group', '--alpha', '0.05']);
    const pInvDif = rInvDif.status === 0 ? JSON.parse(rInvDif.stdout) : null;
    const okInvDifCli = rInvDif.status === 0 && pInvDif && pInvDif.overallLevel === 'metric' && pInvDif.metric.passed === true
      && pInvDif.scalar.passed === false && same(pInvDif.difItems, ['i2']) && /DIF 题项=i2/.test(rInvDif.stderr);
    const rInvLoad = run(SCRIPTS.invariance, [invLoadFile]);
    const pInvLoad = rInvLoad.status === 0 ? JSON.parse(rInvLoad.stdout) : null;
    const okInvLoadCli = rInvLoad.status === 0 && pInvLoad && pInvLoad.overallLevel === 'configural'
      && pInvLoad.metric.passed === false && same(pInvLoad.difItems, ['i3']) && /DIF 题项=i3/.test(rInvLoad.stderr);
    const rInvDeg = run(SCRIPTS.invariance, [writeJson('empty.json', [])]);
    const pInvDeg = rInvDeg.status === 0 ? JSON.parse(rInvDeg.stdout) : null;
    const okInvDeg = rInvDeg.status === 0 && pInvDeg && pInvDeg.available === false && pInvDeg.reason === 'no-records'
      && /测量不变性筛查不可用（no-records）/.test(rInvDeg.stderr) && /ACC-02/.test(rInvDeg.stderr) && !hasBadNum(rInvDeg.stdout);

    // validity CLI
    const records = makePredictionData();
    const recordsFile = writeJson('records.json', records);
    const valOut = path.join(tmp, 'validity.json');
    const rVal = run(SCRIPTS.validity, [recordsFile, '--out', valOut]);
    const pVal = rVal.status === 0 ? JSON.parse(rVal.stdout) : null;
    const vModule = evaluatePredictiveValidity(records, {});
    const dModule = decisionCurveAnalysis(records, {});
    const okValCli = rVal.status === 0 && pVal && pVal.available === true && pVal.schema === 'microx-predictive-validity-dca'
      && pVal.tool === 'scripts/predictive_validity.mjs' && same(pVal.source, { file: 'records.json' })
      && same(pVal.predictiveValidity, vModule) && same(pVal.decisionCurve, dModule)
      && same(pVal.options, { horizonKey: 'horizon', bootstrapResamples: 200, seed: 42, eceBins: 10, minSamples: 20, thresholds: [...DCA_DEFAULTS.thresholds] })
      && pVal.predictiveValidity.auc === 0.736463 && pVal.decisionCurve.summary.optimalThreshold === 0.05
      && pVal.decisionCurve.summary.maxNetBenefit === 0.458158
      && rVal.stdout === fs.readFileSync(valOut, 'utf8') && /纵向预测效度与决策曲线（n=200/.test(rVal.stderr)
      && /AUC=0.736463 CI95=\[0.667062,0.802334\]/.test(rVal.stderr) && /DCA 最优阈值=0.05/.test(rVal.stderr)
      && /不代表真实/.test(rVal.stderr) && /ACC-02/.test(rVal.stderr) && /ACC-02/.test(pVal.caveat) && !hasBadNum(rVal.stdout);
    const rValThr = run(SCRIPTS.validity, [recordsFile, '--thresholds', '0.2,0.5,0.8', '--horizon-key', 'horizon', '--bootstrap', '50', '--seed', '7', '--ece-bins', '5', '--min-samples', '20']);
    const pValThr = rValThr.status === 0 ? JSON.parse(rValThr.stdout) : null;
    const okValThr = rValThr.status === 0 && pValThr && pValThr.available === true
      && same(pValThr.decisionCurve.thresholds, [0.2, 0.5, 0.8]) && pValThr.decisionCurve.points.length === 3
      && same(pValThr.decisionCurve.points.map((p) => p.netBenefit), [0.35125, 0.135, 0.02])
      && same(pValThr.options, { horizonKey: 'horizon', bootstrapResamples: 50, seed: 7, eceBins: 5, minSamples: 20, thresholds: [0.2, 0.5, 0.8] })
      && pValThr.predictiveValidity.auc === 0.736463 && pValThr.predictiveValidity.aucCi95.requested === 50
      && pValThr.predictiveValidity.options.seed === 7 && pValThr.predictiveValidity.eceBins.length === 5;
    const rValDeg = run(SCRIPTS.validity, [writeJson('few-records.json', records.slice(0, 5))]);
    const pValDeg = rValDeg.status === 0 ? JSON.parse(rValDeg.stdout) : null;
    const okValDeg = rValDeg.status === 0 && pValDeg && pValDeg.available === false && pValDeg.reason === 'too-few-samples'
      && pValDeg.schema === 'microx-predictive-validity-dca' && pValDeg.predictiveValidity.available === false
      && pValDeg.decisionCurve.available === false
      && /预测效度\/DCA 分析不可用（too-few-samples）/.test(rValDeg.stderr) && /ACC-02/.test(rValDeg.stderr) && !hasBadNum(rValDeg.stdout);

    // 非法输入（三脚本合计 56 类）：exit 2 + stdout 空 + 用法/退出码
    const blocker = writeFile('blocker', 'x');
    const missing = path.join(tmp, 'missing.json');
    const badJson = writeFile('bad.json', '{oops');
    const nullJson = writeFile('null.json', 'null');
    const arrFile = writeJson('arr.json', []);
    const objFile = writeJson('obj.json', {});
    const blindBad = [
      [], ['bogus'], ['--helpx'], ['init'], ['init', manifestFile, manifestFile], ['init', manifestFile, '--bogus'],
      ['init', manifestFile, '--out'], ['init', manifestFile, '--out', path.join(blocker, 'x.json')], ['init', badJson], ['init', nullJson],
      ['verify', manifestFile, '--bogus'], ['verify', manifestFile, '--labels', path.join(tmp, 'missing2.json')], ['verify', missing],
      ['submit', protocolOut], ['submit', protocolOut, subFile, '--bogus'], ['submit', protocolOut, subRejectFile],
      ['card', cardInputFile, '--salt', 'x'], ['card', objFile],
      ['verify-card', rawCardFile, '--labels', labelsFile], ['verify-card', badCardFile],
    ];
    const invBad = [
      [], ['x'], ['--helpx'], [invEqFile, invEqFile], [invEqFile, '--bogus'], [invEqFile, '--group-key'],
      [invEqFile, '--group-key', 'x', '--group-key', 'y'], [invEqFile, '--group-key', ''], [invEqFile, '--min-group-n', '1'],
      [invEqFile, '--min-group-n', 'abc'], [invEqFile, '--min-items', '1'], [invEqFile, '--alpha', '0.6'], [invEqFile, '--alpha', 'x'],
      [invEqFile, '--out'], [missing], [badJson], [nullJson], [objFile], [invEqFile, '--out', tmp],
    ];
    const valBad = [
      [], ['x'], ['--helpx'], [recordsFile, recordsFile], [recordsFile, '--bogus'], [recordsFile, '--bootstrap', '9'],
      [recordsFile, '--bootstrap', '5001'], [recordsFile, '--bootstrap', 'abc'], [recordsFile, '--seed', 'x'], [recordsFile, '--ece-bins', '1'],
      [recordsFile, '--min-samples', '1'], [recordsFile, '--horizon-key', ''], [recordsFile, '--thresholds', '0.5,1'], [recordsFile, '--thresholds', 'abc'],
      [recordsFile, '--thresholds', ''], [recordsFile, '--out'], [recordsFile, '--out', path.join(blocker, 'x.json')], [missing], [badJson], [nullJson], [objFile], [recordsFile, '--out', tmp],
    ];
    const badCount = blindBad.length + invBad.length + valBad.length;
    const badResults = [
      ...blindBad.map((args) => ({ args, script: SCRIPTS.blind, r: run(SCRIPTS.blind, args) })),
      ...invBad.map((args) => ({ args, script: SCRIPTS.invariance, r: run(SCRIPTS.invariance, args) })),
      ...valBad.map((args) => ({ args, script: SCRIPTS.validity, r: run(SCRIPTS.validity, args) })),
    ];
    const badFails = badResults.filter(({ r }) => !(r.status === 2 && r.stdout === '' && r.stderr.length > 0 && /用法：/.test(r.stderr) && /退出码/.test(r.stderr)));
    const okInvalid = badFails.length === 0;
    const helpBlind = run(SCRIPTS.blind, ['--help']);
    const helpBlind2 = run(SCRIPTS.blind, ['submit', '-h']);
    const helpInv = run(SCRIPTS.invariance, ['--help']);
    const helpInv2 = run(SCRIPTS.invariance, ['-h']);
    const helpVal = run(SCRIPTS.validity, ['--help']);
    const helpVal2 = run(SCRIPTS.validity, ['-h']);
    const okHelp = helpBlind.status === 0 && helpBlind.stderr === '' && helpBlind.stdout === helpBlind2.stdout
      && /盲测提交协议与模型\/数据卡登记表/.test(helpBlind.stdout) && /init manifest\.json/.test(helpBlind.stdout) && /退出码/.test(helpBlind.stdout)
      && helpInv.status === 0 && helpInv.stderr === '' && helpInv.stdout === helpInv2.stdout
      && /测量不变性\/DIF 探索性筛查/.test(helpInv.stdout) && /--group-key KEY/.test(helpInv.stdout) && /退出码/.test(helpInv.stdout)
      && helpVal.status === 0 && helpVal.stderr === '' && helpVal.stdout === helpVal2.stdout
      && /纵向预测效度与决策曲线/.test(helpVal.stdout) && /--thresholds LIST/.test(helpVal.stdout) && /退出码/.test(helpVal.stdout);

    if (!(okInitCli && okVerifyCli && okVerifyBad && okSubmitCli && okSubmitReject && okCardCli && okVerifyCardCli && okVerifyCardBad && okInvCli && okInvDifCli && okInvLoadCli && okInvDeg && okValCli && okValThr && okValDeg && okInvalid && okHelp)) {
      throw new Error(JSON.stringify({
        okInitCli, okVerifyCli, okVerifyBad, okSubmitCli, okSubmitReject, okCardCli, okVerifyCardCli, okVerifyCardBad,
        okInvCli, okInvDifCli, okInvLoadCli, okInvDeg, okValCli, okValThr, okValDeg, okInvalid, okHelp,
        badCount, badFails: badFails.slice(0, 6).map((x) => ({ args: x.args, status: x.r.status, out: x.r.stdout.slice(0, 60), err: x.r.stderr.slice(0, 160) })),
        initErr: ri.stderr.slice(0, 200), invErr: rInv.stderr.slice(0, 200), valErr: rVal.stderr.slice(0, 260),
      }));
    }
    check(`CLI 三脚本：blind_eval_protocol init/verify/submit/card/verify-card 正向+协议校验缺项/篡改/哈希不匹配/合成声称真实 exit 2；measurement_invariance 等价→scalar、截距 DIF→metric(i2)、载荷 DIF→configural(i3)、空数据退化 exit 0；predictive_validity AUC/CI/DCA/自定义阈值与退化 exit 0；三脚本 ${badCount} 类非法 exit 2 + --out 与 stdout 一致 + --help`, true);
  } catch (err) {
    check('CLI 三脚本：正向/退化/非法/--help', false, String(err.message || err));
  }

  // 8) 接线静态契约
  try {
    const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const idx = read('assets/js/index.js');
    const sw = read('sw.js');
    const pkg = JSON.parse(read('package.json'));
    const runAll = read('tests/run-all.mjs');
    const ci = read('.github/workflows/ci.yml');
    const ciCov = read('tests/ci_coverage.mjs');
    const api = read('docs/API.md');
    const scriptsText = {
      blind: read('scripts/blind_eval_protocol.mjs'),
      invariance: read('scripts/measurement_invariance.mjs'),
      validity: read('scripts/predictive_validity.mjs'),
    };
    const symbols = [
      'BLIND_PROTOCOL_DEFAULTS', 'INVARIANCE_DEFAULTS', 'VALIDITY_DEFAULTS', 'DCA_DEFAULTS', 'sha256Hex',
      'createBlindProtocol', 'verifyBlindProtocol', 'recordBlindSubmission',
      'analyzeMeasurementInvariance', 'evaluatePredictiveValidity', 'decisionCurveAnalysis',
      'buildModelDataCard', 'validateModelDataCard',
    ];
    const idxRe = /export\s*\{([^}]*)\}\s*from\s*'\.\/eval-governance\.js';/.exec(idx);
    const idxSyms = idxRe ? idxRe[1].split(',').map((s) => s.trim()).filter(Boolean) : [];
    const apiRow = (api.split(/\r?\n/).find((l) => /\|\s*`assets\/js\/eval-governance\.js`\s*\|/.test(l)) || '');
    const wiringOk = !!idxRe && idxSyms.length === symbols.length && symbols.every((s) => idxSyms.includes(s))
      && /'\.\/assets\/js\/eval-governance\.js'/.test(sw)
      && pkg.scripts['blind:eval'] === 'node scripts/blind_eval_protocol.mjs'
      && pkg.scripts.invariance === 'node scripts/measurement_invariance.mjs'
      && pkg.scripts.validity === 'node scripts/predictive_validity.mjs'
      && fs.existsSync(SCRIPTS.blind) && fs.existsSync(SCRIPTS.invariance) && fs.existsSync(SCRIPTS.validity)
      && /runNode\('eval_governance_tools\.mjs'\)/.test(runAll)
      && /summary\.push\(\['eval_governance_tools\.mjs', evalGovernanceToolsCode\]\)/.test(runAll)
      && /node tests\/eval_governance_tools\.mjs/.test(ci) && /Evaluation governance \(blind protocol \/ invariance \/ validity-DCA\) tools/.test(ci)
      && /'blind:eval':\s*'node scripts\/blind_eval_protocol\.mjs'/.test(ciCov)
      && /invariance:\s*'node scripts\/measurement_invariance\.mjs'/.test(ciCov)
      && /validity:\s*'node scripts\/predictive_validity\.mjs'/.test(ciCov)
      && /nodeTests\.includes\('eval_governance_tools\.mjs'\)/.test(ciCov)
      && /node tests\/eval_governance_tools\.mjs/.test(ciCov)
      && /from '\.\.\/assets\/js\/eval-governance\.js'/.test(scriptsText.blind)
      && ['createBlindProtocol', 'verifyBlindProtocol', 'recordBlindSubmission', 'buildModelDataCard', 'validateModelDataCard'].every((s) => scriptsText.blind.includes(s))
      && /from '\.\.\/assets\/js\/eval-governance\.js'/.test(scriptsText.invariance) && scriptsText.invariance.includes('analyzeMeasurementInvariance')
      && /from '\.\.\/assets\/js\/eval-governance\.js'/.test(scriptsText.validity)
      && ['evaluatePredictiveValidity', 'decisionCurveAnalysis'].every((s) => scriptsText.validity.includes(s))
      && /process\.exit\(2\)/.test(scriptsText.blind) && /process\.exit\(2\)/.test(scriptsText.invariance) && /process\.exit\(2\)/.test(scriptsText.validity)
      && /writeSync\(1,/.test(scriptsText.blind) && /writeSync\(1,/.test(scriptsText.invariance) && /writeSync\(1,/.test(scriptsText.validity)
      && apiRow.length > 0 && symbols.every((s) => apiRow.includes(s)) && /ACC-02/.test(apiRow)
      && /## 盲测协议与模型\/数据卡 CLI（`scripts\/blind_eval_protocol\.mjs`）/.test(api)
      && /## 测量不变性筛查 CLI（`scripts\/measurement_invariance\.mjs`）/.test(api)
      && /## 纵向预测效度与 DCA CLI（`scripts\/predictive_validity\.mjs`）/.test(api)
      && /node scripts\/blind_eval_protocol\.mjs init/.test(api) && /node scripts\/blind_eval_protocol\.mjs submit/.test(api)
      && /node scripts\/measurement_invariance\.mjs invariance-data\.json/.test(api)
      && /node scripts\/predictive_validity\.mjs records\.json/.test(api);
    if (!wiringOk) {
      throw new Error(JSON.stringify({
        idxRe: !!idxRe, idxSyms, sw: /eval-governance\.js/.test(sw),
        pkg: { blind: pkg.scripts['blind:eval'], inv: pkg.scripts.invariance, val: pkg.scripts.validity },
        runAll: /eval_governance_tools/.test(runAll), ci: /eval_governance_tools/.test(ci),
        ciStep: /Evaluation governance \(blind protocol \/ invariance \/ validity-DCA\) tools/.test(ci),
        ciCovMap: /'blind:eval':\s*'node scripts\/blind_eval_protocol\.mjs'/.test(ciCov),
        ciCovInv: /invariance:\s*'node scripts\/measurement_invariance\.mjs'/.test(ciCov),
        ciCovVal: /validity:\s*'node scripts\/predictive_validity\.mjs'/.test(ciCov),
        ciCovNode: /nodeTests\.includes\('eval_governance_tools\.mjs'\)/.test(ciCov),
        ciCovCi: /node tests\/eval_governance_tools\.mjs/.test(ciCov),
        apiRowLen: apiRow.length, apiCli: /## 盲测协议与模型\/数据卡 CLI/.test(api) && /## 测量不变性筛查 CLI/.test(api) && /## 纵向预测效度与 DCA CLI/.test(api),
        apiRowTail: apiRow.slice(-160),
      }));
    }
    check('接线静态契约：index.js 全部 13 符号、sw.js 预缓存 eval-governance.js、package.json 三脚本（blind:eval/invariance/validity）、run-all 清单与 summary.push、ci.yml Evaluation governance 步骤、ci_coverage 映射/清单/CI、docs/API 模块行（13 符号/ACC-02）与三 CLI 节', true);
  } catch (err) {
    check('接线静态契约：index/sw/package/run-all/ci/ci_coverage/docs/API', false, String(err.message || err));
  }
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
}

console.log('\n===== 评测防过拟合治理离线工具回归（候选批次 94） =====');
let pass = 0;
for (const c of checks) {
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : '  →  ' + c.detail}`);
  if (c.ok) pass += 1;
}
console.log(`\n结果：${pass}/${checks.length} ${pass === checks.length ? 'ALL PASS' : 'FAILED'}`);
process.exit(pass === checks.length ? 0 : 1);
