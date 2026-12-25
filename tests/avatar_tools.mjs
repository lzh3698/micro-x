/**
 * tests/avatar_tools.mjs — 候选批次 99 / 第九十九批：数字人生成器与合成-真实域差审计引擎回归
 *
 * 8 项检查：
 *  1) 默认值冻结 + 画像归一化/夹取/未知回退 + 表达规则手算（零潜状态=截距、单位 valence/suppression、5 原型快照、expressiveness 变换、夹取/退化）；
 *  2) 反事实探针（valence/load 扫描、delta 手算、levels 夹取） + 生成器指纹（configHash/rulesHash、seed 不影响配置哈希、画像改变哈希） +
 *     合成生成器默认快照（300 样本、状态分布、row0/row1、摘要、确定性）、suppressed 缺失、missingRate、stateDistribution、controls、漂移公式、退化；
 *  3) 摘要统计 + 两样本 KS 手算（0/1/0.2/0.25）+ RBF-MMD² 手算（8×0 vs 8×1：标准化后带宽 1.936492、MMD²=2−2e^−0.5=0.786939、p 0.04）、
 *     自定义带宽 0.5（1.998894）、alpha 0.01 不显著、标准化不变性、恒等样本（0/1）、退化；
 *  4) 域差审计快照：同画像不同 seed → pass/low（max|SMD| 0.167261、maxKS 0.116667、max|logVarRatio| 0.183593、overall MMD p 0.58）；
 *     expressive → fail/high（max|SMD| 0.817999、maxKS 0.42、face/AU25、告警 5 项）；noiseScale 2.5 → 方差偏移 high；missingRate 0.3 → 缺失率偏移 high；
 *     标签偏斜 → critical（TV 0.61/JSD 0.405251）；恒等数据 → 全 0/pass；手造 8 行 [0..7] vs [2..9] → SMD −0.816497、KS 0.25；
 *  5) 域差审计结构/退化/稳健性：逐模态字段与告警、阈值回显、options、无共享模态/维度不符/单侧缺失/available=false 排除、
 *     样本不足/非法/空/无有效行、确定性、JSON 往返、入参不修改；
 *  6) 防“合成自证”声明门禁：全通过（real-data-claimable；告警 verification-caller-declared）、同源合成评测（synthetic-only）、
 *     未核验/非独立/受试者重叠/预处理泄漏/同源生成器/无域差/域差过大/域差不可用/CI 负/CI 缺失/CI NaN/缺生成器溯源/缺 configHash（仅告警）/
 *     无增益/未用合成/空声明/退化 invalid-claim；
 *  7) 端到端 runAvatarAudit：默认 + realRef（gap pass、verdict synthetic-only、门禁明细）、无 real（real-sample-missing + domain-gap-unaudited）、
 *     expressive real（gap fail → domain-gap-too-large）、全通过 claim（real-data-claimable）、null/空/坏 syntheticRows、坏 real、确定性、JSON 往返；
 *  8) Markdown 渲染（audit/gap/claim 三 schema 关键片段、lines.join、确定性、invalid-report）+ CLI 六子命令正向/与模块逐值对照/--out 逐字节一致/
 *     退化/非法 exit 2/--help + 接线静态契约（13 导出/≥281 符号、sw、package avatar:eval、run-all、ci.yml、ci_coverage、core_api、docs/API、无 DOM）。
 *
 * 全部为合成数字人数据、合成/代理参照样本与工具链验证；域差统计只描述样本分布差异而非完整真实域偏移度量或等价性证明；
 * 声明门禁只校验声明的来源/独立性/域差证据/不确定性/溯源字段（真实数据核验为调用方声明），不代表真实人类情绪/负荷识别准确率、
 * 真实合成-真实等价、真实临床或商业净收益、真实个性化效果或真实生产部署保证；真实数据、伦理审批与外部效度仍待 ACC-02。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as A from '../assets/js/avatar-audit.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail });
const near = (a, b, tol = 2e-6) => typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) <= tol;
const clone = (v) => JSON.parse(JSON.stringify(v));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const isRoundtrip = (v) => same(v, clone(v));
const D = A.AVATAR_DEFAULTS;
const STRIP = (x) => JSON.parse(JSON.stringify(x, (k, v) => (k === 'caveat' ? undefined : v)));
const CAV = /不代表真实人类情绪\/负荷识别准确率/;
const SYMBOLS = ['AVATAR_DEFAULTS', 'resolveAvatarProfile', 'avatarSignalFromLatents', 'avatarCounterfactualProbe', 'makeAvatarManifest', 'simulateAvatarSignals', 'summarizeAvatarSignals', 'twoSampleKs', 'domainMmdTest', 'auditDomainGap', 'auditSyntheticClaim', 'runAvatarAudit', 'renderAvatarAuditReport'];
const FACE = ['AU1', 'AU4', 'AU6', 'AU7', 'AU12', 'AU25'];
const VOICE = ['pitchMean', 'pitchSd', 'energy', 'speechRate'];
const GAZE = ['fixationStability', 'gazeAversion', 'pupilDilation'];
const BEHAVIOR = ['accuracy', 'responseTime', 'riskTaking'];

// ---------------------------------------------------------------------------
// 1) 默认值 / 画像 / 表达规则
// ---------------------------------------------------------------------------
try {
  const frozenOk = Object.isFrozen(D) && Object.isFrozen(D.states) && Object.isFrozen(D.latents) && Object.isFrozen(D.latentRanges) && Object.isFrozen(D.latentRanges.valence)
    && Object.isFrozen(D.modalities) && Object.isFrozen(D.featureNames) && FACE.every((k) => D.featureNames.face.includes(k)) && Object.isFrozen(D.featureNames.face)
    && Object.isFrozen(D.statePrototypes) && Object.isFrozen(D.statePrototypes.calm) && Object.isFrozen(D.rules) && Object.isFrozen(D.rules.face.AU1) && Object.isFrozen(D.rules.face.AU1.weights)
    && Object.isFrozen(D.noiseSd) && Object.isFrozen(D.driftDirection) && Object.isFrozen(D.archetypes) && Object.isFrozen(D.archetypes.neutral) && Object.isFrozen(D.archetypes.neutral.missing)
    && Object.isFrozen(D.profileBounds) && Object.isFrozen(D.gap) && Object.isFrozen(D.gap.thresholds) && Object.isFrozen(D.gap.thresholds.smd) && Object.isFrozen(D.claim)
    && isRoundtrip(D);
  const defOk = D.generatorId === 'microx-avatar-sim' && D.generatorVersion === '1.0' && D.rulesVersion === 'rules-1' && D.evidenceLevel === 'synthetic_or_toolchain_only'
    && same(D.states, ['calm', 'joy', 'stress', 'load', 'suppressed']) && same(D.latents, ['valence', 'arousal', 'load', 'engagement', 'suppression'])
    && same(D.latentRanges.valence, [-1, 1]) && same(D.latentRanges.arousal, [0, 1]) && same(D.modalities, ['face', 'voice', 'gaze', 'behavior'])
    && same(D.featureNames.face, FACE) && same(D.featureNames.voice, VOICE) && same(D.featureNames.gaze, GAZE) && same(D.featureNames.behavior, BEHAVIOR)
    && same(D.statePrototypes.calm, { valence: 0.35, arousal: 0.25, load: 0.2, engagement: 0.4, suppression: 0.05 })
    && same(D.statePrototypes.joy, { valence: 0.9, arousal: 0.65, load: 0.25, engagement: 0.75, suppression: 0.1 })
    && same(D.statePrototypes.stress, { valence: -0.65, arousal: 0.85, load: 0.65, engagement: 0.45, suppression: 0.35 })
    && same(D.statePrototypes.load, { valence: -0.25, arousal: 0.55, load: 0.9, engagement: 0.3, suppression: 0.25 })
    && same(D.statePrototypes.suppressed, { valence: -0.15, arousal: 0.6, load: 0.4, engagement: 0.5, suppression: 0.9 })
    && same(D.rules.face.AU1, { intercept: 0.12, weights: [-0.05, 0.08, 0.12, 0.02, 0.08] }) && same(D.rules.face.AU12, { intercept: 0.08, weights: [0.34, 0.1, -0.08, 0.1, -0.26] })
    && same(D.rules.voice.energy, { intercept: 0.4, weights: [0.12, 0.22, -0.04, 0.16, -0.16] }) && same(D.rules.gaze.gazeAversion, { intercept: 0.18, weights: [-0.1, 0.08, 0.22, -0.05, 0.12] })
    && same(D.rules.behavior.accuracy, { intercept: 0.72, weights: [0.08, -0.04, -0.26, 0.24, 0] })
    && D.signalFloor === 0.01 && D.signalCeiling === 0.99 && same(D.noiseSd, { face: 0.045, voice: 0.05, gaze: 0.055, behavior: 0.06 }) && D.latentNoiseSd === 0.08
    && same(D.driftDirection, [-0.12, 0.1, 0.15, -0.08, 0.1])
    && same(D.archetypes.neutral, { expressiveness: 1, noiseScale: 1, latentNoiseScale: 1, missing: { face: 0, voice: 0, gaze: 0, behavior: 0 }, driftScale: 0 })
    && same(D.archetypes.expressive, { expressiveness: 1.25, noiseScale: 0.9, latentNoiseScale: 1, missing: { face: 0, voice: 0, gaze: 0, behavior: 0 }, driftScale: 0.02 })
    && same(D.archetypes.suppressed, { expressiveness: 0.7, noiseScale: 1.05, latentNoiseScale: 1, missing: { face: 0.1, voice: 0.05, gaze: 0.05, behavior: 0.05 }, driftScale: 0.02 })
    && same(D.archetypes.fatigued, { expressiveness: 0.85, noiseScale: 1.3, latentNoiseScale: 1.15, missing: { face: 0.05, voice: 0.1, gaze: 0.1, behavior: 0.15 }, driftScale: 0.04 })
    && same(D.profileBounds.expressiveness, [0.2, 2.5]) && same(D.profileBounds.noiseScale, [0, 3]) && same(D.profileBounds.latentNoiseScale, [0, 2]) && same(D.profileBounds.driftScale, [0, 1])
    && same(D.profileBounds.latentNoiseSd, [0, 0.5]) && same(D.profileBounds.missingRate, [0, 0.8]) && same(D.profileBounds.missing, [0, 0.9])
    && D.samples === 300 && D.seed === 20261224 && D.gap.alpha === 0.05 && D.gap.permutations === 49 && D.gap.minSamples === 8 && D.gap.maxSamples === 120 && D.gap.seed === 42
    && same(D.gap.thresholds.smd, { moderate: 0.35, high: 0.6, critical: 1.0 }) && same(D.gap.thresholds.ks, { moderate: 0.25, high: 0.35, critical: 0.55 })
    && same(D.gap.thresholds.logVarRatio, { moderate: 0.35, high: 0.8, critical: 1.5 }) && same(D.gap.thresholds.missingGap, { moderate: 0.1, high: 0.25, critical: 0.5 }) && same(D.gap.thresholds.labelTv, { moderate: 0.1, high: 0.25, critical: 0.5 })
    && D.claim.requireDomainGap === true;

  // 画像
  const pNeutral = A.resolveAvatarProfile('neutral');
  const pExpr = A.resolveAvatarProfile('expressive');
  const pSup = A.resolveAvatarProfile('suppressed');
  const pFat = A.resolveAvatarProfile('fatigued');
  const pUnknown = A.resolveAvatarProfile('mystery');
  const pObj = A.resolveAvatarProfile({ archetype: 'suppressed', missingRate: 0.1, missing: { face: 0.2 }, noiseScale: 9, expressiveness: 0.1, driftScale: -1, latentNoiseScale: 5 });
  const pNone = A.resolveAvatarProfile(null);
  const profOk = pNeutral.name === 'neutral' && pNeutral.expressiveness === 1 && pNeutral.noiseScale === 1 && pNeutral.latentNoiseScale === 1 && pNeutral.driftScale === 0
    && same(pNeutral.missing, { face: 0, voice: 0, gaze: 0, behavior: 0 }) && same(pNeutral.warnings, [])
    && pExpr.name === 'expressive' && pExpr.expressiveness === 1.25 && pExpr.noiseScale === 0.9 && pExpr.driftScale === 0.02
    && pSup.name === 'suppressed' && pSup.expressiveness === 0.7 && pSup.noiseScale === 1.05 && same(pSup.missing, { face: 0.1, voice: 0.05, gaze: 0.05, behavior: 0.05 })
    && pFat.name === 'fatigued' && pFat.expressiveness === 0.85 && pFat.noiseScale === 1.3 && pFat.latentNoiseScale === 1.15 && pFat.driftScale === 0.04 && same(pFat.missing, { face: 0.05, voice: 0.1, gaze: 0.1, behavior: 0.15 })
    && pUnknown.name === 'neutral' && same(pUnknown.warnings, ['unknown-archetype-fallback-neutral'])
    // 夹取 + 缺失概率合成：face 1−(1−0.1)(1−0.1)(1−0.2)=0.352；voice/gaze/behavior 1−(1−0.05)(1−0.1)=0.145
    && pObj.name === 'suppressed' && pObj.expressiveness === 0.2 && pObj.noiseScale === 3 && pObj.latentNoiseScale === 2 && pObj.driftScale === 0
    && same(pObj.missing, { face: 0.352, voice: 0.145, gaze: 0.145, behavior: 0.145 }) && same(pObj.warnings, []) && pNone.name === 'neutral' && pNone.expressiveness === 1
    && isRoundtrip(pObj) && pObj.schema === 'microx-avatar-profile' && pObj.available === true && pObj.noEvidenceClaim === undefined && pObj.noAccuracyClaim === true;

  // 表达规则手算：全零潜状态 → 经 expressiveness=1 变换后恰为 intercepts
  const zero = A.avatarSignalFromLatents({ valence: 0, arousal: 0, load: 0, engagement: 0, suppression: 0 });
  const zeroOk = zero.available === true && zero.schema === 'microx-avatar-expression' && same(zero.face, [0.12, 0.08, 0.06, 0.1, 0.08, 0.1]) && same(zero.voice, [0.35, 0.28, 0.4, 0.42])
    && same(zero.gaze, [0.55, 0.18, 0.3]) && same(zero.behavior, [0.72, 0.35, 0.35]) && same(zero.modalityMeans, { face: 0.09, voice: 0.3625, gaze: 0.343333, behavior: 0.473333 })
    && same(zero.latents, { valence: 0, arousal: 0, load: 0, engagement: 0, suppression: 0 }) && zero.expressiveness === 1 && same(zero.warnings, []) && isRoundtrip(zero);
  // 单位 valence：intercept + w_valence（截断到 0.01）：AU1 0.07、AU4 0.08−0.22→0.01、AU6 0.32、AU7 −0.02→0.01、AU12 0.42、AU25 0.16
  const uV = A.avatarSignalFromLatents({ valence: 1 });
  const uVOk = uV.available && same(uV.face, [0.07, 0.01, 0.32, 0.01, 0.42, 0.16]) && same(uV.voice, [0.41, 0.38, 0.52, 0.47]) && same(uV.latents, { valence: 1, arousal: 0, load: 0, engagement: 0, suppression: 0 });
  // 单位 suppression：AU1 0.2、AU4 0.13、AU6 0.06−0.22→0.01、AU7 0.16、AU12 0.08−0.26→0.01、AU25 0.03；voice [0.31,0.18,0.24,0.3]
  const uS = A.avatarSignalFromLatents({ suppression: 1 });
  const uSOk = uS.available && same(uS.face, [0.2, 0.13, 0.01, 0.16, 0.01, 0.03]) && same(uS.voice, [0.31, 0.18, 0.24, 0.3]) && uS.latents.suppression === 1;
  // 5 原型快照
  const protoSnap = {
    calm: { face: [0.1585, 0.1435, 0.213, 0.18, 0.235, 0.2395], voice: [0.471, 0.407, 0.545, 0.5165], gaze: [0.549, 0.195, 0.4485], behavior: [0.782, 0.349, 0.432], means: { face: 0.194917, voice: 0.484875, gaze: 0.3975, behavior: 0.521 } },
    joy: { face: [0.18, 0.159, 0.4405, 0.2335, 0.48, 0.3985], voice: [0.6285, 0.584, 0.745, 0.643], gaze: [0.576, 0.1715, 0.619], behavior: [0.881, 0.322, 0.564], means: { face: 0.31525, voice: 0.650125, gaze: 0.4555, behavior: 0.589 } },
    stress: { face: [0.3355, 0.6825, 0.01, 0.5515, 0.01, 0.286], voice: [0.5695, 0.454, 0.499, 0.4555], gaze: [0.359, 0.4755, 0.6565], behavior: [0.573, 0.53, 0.46], means: { face: 0.312583, voice: 0.4945, gaze: 0.497, behavior: 0.521 } },
    load: { face: [0.3105, 0.5775, 0.01, 0.479, 0.01, 0.2545], voice: [0.526, 0.427, 0.463, 0.4025], gaze: [0.333, 0.462, 0.6265], behavior: [0.516, 0.565, 0.406], means: { face: 0.273583, voice: 0.454625, gaze: 0.473833, behavior: 0.495667 } },
    suppressed: { face: [0.3055, 0.456, 0.01, 0.417, 0.01, 0.234], voice: [0.509, 0.377, 0.434, 0.4245], gaze: [0.491, 0.414, 0.5805], behavior: [0.7, 0.456, 0.406], means: { face: 0.23875, voice: 0.436125, gaze: 0.495167, behavior: 0.520667 } },
  };
  const protosOk = D.states.every((s) => {
    const sig = A.avatarSignalFromLatents(D.statePrototypes[s]);
    const e = protoSnap[s];
    return sig.available && same(sig.face, e.face) && same(sig.voice, e.voice) && same(sig.gaze, e.gaze) && same(sig.behavior, e.behavior) && same(sig.modalityMeans, e.means);
  });
  // expressiveness=1.25：calm AU6 raw 0.213 → 0.5+1.25·(0.213−0.5)=0.14125；AU4 raw 0.1435 → 0.054375
  const ex = A.avatarSignalFromLatents(D.statePrototypes.calm, { expressiveness: 1.25 });
  const exOk = ex.available && ex.expressiveness === 1.25 && same(ex.face, [0.073125, 0.054375, 0.14125, 0.1, 0.16875, 0.174375])
    && same(ex.modalityMeans, { face: 0.118646, voice: 0.481094, gaze: 0.371875, behavior: 0.52625 }) && near(ex.face[2], 0.5 + 1.25 * (0.213 - 0.5), 2e-6);
  // 缺省维度回退 baseLatents；越界夹取并告警
  const partial = A.avatarSignalFromLatents({ valence: 0.5 }, { baseLatents: { valence: -0.2, arousal: 0.4 } });
  const clampSig = A.avatarSignalFromLatents({ valence: 2 });
  const hiSig = A.avatarSignalFromLatents({ valence: 0.5 }, { baseLatents: { valence: -0.2, arousal: 0.4 } });
  const partialOk = partial.available && same(partial.latents, { valence: 0.5, arousal: 0.4, load: 0, engagement: 0, suppression: 0 }) && same(partial.face, hiSig.face)
    && clampSig.available && clampSig.latents.valence === 1 && same(clampSig.warnings, ['latents-clamped']) && same(clampSig.face, uV.face);
  // 退化
  const degOk = A.avatarSignalFromLatents(null).reason === 'invalid-latents' && A.avatarSignalFromLatents('x').reason === 'invalid-latents' && A.avatarSignalFromLatents(5).reason === 'invalid-latents'
    && A.avatarSignalFromLatents({ valence: 'x' }).reason === 'invalid-latents' && A.avatarSignalFromLatents({ arousal: NaN }).reason === 'invalid-latents' && A.avatarSignalFromLatents({ load: Infinity }).reason === 'invalid-latents'
    && A.avatarSignalFromLatents(zero, { expressiveness: 0.1 }).reason === 'invalid-expressiveness' && A.avatarSignalFromLatents(zero, { expressiveness: 3 }).reason === 'invalid-expressiveness'
    && A.avatarSignalFromLatents(zero, { expressiveness: 'x' }).reason === 'invalid-expressiveness' && A.avatarSignalFromLatents(zero, { expressiveness: '1.2' }).available === true
    && A.avatarSignalFromLatents(zero, { expressiveness: '1.2' }).expressiveness === 1.2 && A.avatarSignalFromLatents({ suppression: 1 }).face.every((v) => v >= 0.01 && v <= 0.99);
  const ok = frozenOk && defOk && profOk && zeroOk && uVOk && uSOk && protosOk && exOk && partialOk && degOk;
  check('默认值冻结 + 画像归一化（4 画像/未知回退/夹取/缺失概率合成 face 0.352、voice 0.145）+ 表达规则手算（全零潜状态=截距 face [0.12,0.08,0.06,0.1,0.08,0.1]/voice [0.35,0.28,0.4,0.42]/gaze [0.55,0.18,0.3]/behavior [0.72,0.35,0.35]；单位 valence face [0.07,0.01,0.32,0.01,0.42,0.16]；单位 suppression face [0.2,0.13,0.01,0.16,0.01,0.03]；calm/joy/stress/load/suppressed 5 原型数组与均值快照；expressiveness 1.25 calm→AU6 0.14125/AU4 0.054375；缺省维度回退、越界夹取告警、6 类退化）', ok,
    JSON.stringify({ frozenOk, defOk, profOk, zeroOk, uVOk, uSOk, protosOk, exOk, partialOk, degOk }));
} catch (err) {
  check('默认值 + 画像 + 表达规则', false, String(err.stack || err));
}

// ---------------------------------------------------------------------------
// 2) 反事实探针 + 生成器指纹 + 合成生成器
// ---------------------------------------------------------------------------
try {
  const protoSnap = {
    calm: { face: [0.1585, 0.1435, 0.213, 0.18, 0.235, 0.2395], voice: [0.471, 0.407, 0.545, 0.5165], gaze: [0.549, 0.195, 0.4485], behavior: [0.782, 0.349, 0.432] },
    joy: { face: [0.18, 0.159, 0.4405, 0.2335, 0.48, 0.3985], voice: [0.6285, 0.584, 0.745, 0.643], gaze: [0.576, 0.1715, 0.619], behavior: [0.881, 0.322, 0.564] },
    stress: { face: [0.3355, 0.6825, 0.01, 0.5515, 0.01, 0.286], voice: [0.5695, 0.454, 0.499, 0.4555], gaze: [0.359, 0.4755, 0.6565], behavior: [0.573, 0.53, 0.46] },
  };
  // 探针：valence 扫描（基准 calm 原型）；level 0 的 face 可手算：0.12+0.08·0.25+0.12·0.2+0.02·0.4+0.08·0.05=0.176
  const pv = A.avatarCounterfactualProbe({});
  const pvOk = pv.available === true && pv.schema === 'microx-avatar-counterfactual' && pv.latent === 'valence' && same(pv.levelsRange, [-1, 1]) && pv.expressiveness === 1
    && same(pv.baseLatents, { valence: 0.35, arousal: 0.25, load: 0.2, engagement: 0.4, suppression: 0.05 }) && same(pv.warnings, [])
    && same(pv.baseline.modalityMeans, { face: 0.194917, voice: 0.484875, gaze: 0.3975, behavior: 0.521 })
    && pv.levels.length === 3 && same(pv.levels.map((r) => r.level), [-1, 0, 1])
    && same(pv.levels[0].face, [0.226, 0.4405, 0.01, 0.342, 0.01, 0.1585]) && same(pv.levels[0].latents, { valence: -1, arousal: 0.25, load: 0.2, engagement: 0.4, suppression: 0.05 })
    && pv.levels[1].level === 0 && near(pv.levels[1].face[0], 0.12 + 0.08 * 0.25 + 0.12 * 0.2 + 0.02 * 0.4 + 0.08 * 0.05, 2e-6) && same(pv.levels[1].face, [0.176, 0.2205, 0.122, 0.222, 0.116, 0.2185])
    && same(pv.levels[2].face, [0.126, 0.01, 0.382, 0.102, 0.456, 0.2785])
    && same(pv.levels.map((r) => r.deltaFromBaseline.modalityMeans.face), [0.002916, -0.01575, 0.030833])
    && same(pv.levels.map((r) => r.deltaFromBaseline.modalityMeans.voice), [-0.111375, -0.028875, 0.053625])
    && same(pv.levels.map((r) => r.deltaFromBaseline.modalityMeans.gaze), [-0.0045, -0.001167, 0.002167])
    && same(pv.levels.map((r) => r.deltaFromBaseline.modalityMeans.behavior), [-0.045, -0.011667, 0.021667])
    && near(pv.levels[2].deltaFromBaseline.face[4], 0.456 - 0.235, 2e-6) && isRoundtrip(pv);
  // load 扫描 + 越界夹取（2 → 1 重复，告警 levels-clamped）
  const pl = A.avatarCounterfactualProbe({ latent: 'load', levels: [0, 0.5, 1, 2] });
  const plOk = pl.available && pl.latent === 'load' && same(pl.levels.map((r) => r.level), [0, 0.5, 1, 1]) && same(pl.warnings, ['levels-clamped'])
    && same(pl.levels.map((r) => r.deltaFromBaseline.modalityMeans.face), [-0.018667, 0.028, 0.074666, 0.074666])
    && same(pl.levels.map((r) => r.deltaFromBaseline.modalityMeans.behavior), [0.006, -0.009, -0.024, -0.024]);
  // 退化
  const probeDeg = A.avatarCounterfactualProbe({ latent: 'nope' }).reason === 'invalid-latent' && A.avatarCounterfactualProbe({ base: { valence: 'x' } }).reason === 'invalid-base'
    && A.avatarCounterfactualProbe({ latent: 'load', levels: ['a'] }).reason === 'invalid-levels' && A.avatarCounterfactualProbe({ latent: 'load', levels: [] }).available === true
    && A.avatarCounterfactualProbe({ latent: 'load', levels: [] }).levels.length === 3 && A.avatarCounterfactualProbe(null).available === true;

  // 生成器指纹
  const m1 = A.makeAvatarManifest({});
  const m2 = A.makeAvatarManifest({ seed: 7 });
  const m3 = A.makeAvatarManifest({ archetype: 'expressive' });
  const m4 = A.makeAvatarManifest({ noiseScale: 1.4 });
  const M = A.makeAvatarManifest(5);
  const manOk = m1.schema === 'microx-avatar-manifest' && m1.available === true && m1.generatorId === 'microx-avatar-sim' && m1.generatorVersion === '1.0' && m1.rulesVersion === 'rules-1'
    && m1.configHash === '55cb9b3c' && m1.rulesHash === '2c98ecf1' && m1.profileName === 'neutral' && m1.seed === 20261224
    && same(m1.profile, { name: 'neutral', expressiveness: 1, noiseScale: 1, latentNoiseScale: 1, missing: { face: 0, voice: 0, gaze: 0, behavior: 0 }, driftScale: 0 })
    && same(m1.states, D.states) && same(m1.latents, D.latents) && same(m1.modalities, D.modalities) && same(m1.featureNames.face, FACE) && same(m1.warnings, [])
    && m2.configHash === m1.configHash && m2.seed === 7 && m3.configHash === '7472d258' && m3.configHash !== m1.configHash && m4.configHash !== m1.configHash && m4.configHash !== m3.configHash
    && m4.profileName === 'neutral' && m4.profile.noiseScale === 1.4 && M.configHash === m1.configHash && M.profileName === 'neutral' && m1.rulesHash === m3.rulesHash && isRoundtrip(m1);

  // 默认合成数据
  const sim = A.simulateAvatarSignals({});
  const row0Clean = { face: [0.330562, 0.501563, 0.01, 0.447207, 0.01, 0.209493], voice: [0.4797, 0.335236, 0.371534, 0.372301], gaze: [0.453498, 0.46825, 0.579594], behavior: [0.641, 0.502697, 0.355666] };
  const row0Feat = { face: [0.287245, 0.462879, 0.01, 0.428561, 0.01, 0.201525], voice: [0.491585, 0.328885, 0.317499, 0.425116], gaze: [0.448078, 0.492966, 0.6151], behavior: [0.584729, 0.564494, 0.418737] };
  const simOk = sim.available === true && sim.reason === null && sim.schema === 'microx-avatar-synthetic' && sim.syntheticOnly === true && sim.noAccuracyClaim === true && sim.evidenceLevel === 'synthetic_only'
    && typeof sim.caveat === 'string' && sim.caveat.includes('ACC-02') && sim.caveat.includes('不代表真实人类行为') && sim.generatorId === 'microx-avatar-sim' && sim.generatorVersion === '1.0'
    && sim.n === 300 && sim.samples === 300 && sim.rows.length === 300 && same(sim.manifest, m1)
    && sim.stateCounts.calm === 56 && sim.stateCounts.joy === 61 && sim.stateCounts.stress === 83 && sim.stateCounts.load === 55 && sim.stateCounts.suppressed === 45
    && Object.values(sim.stateCounts).reduce((a, b) => a + b, 0) === 300 && same(sim.warnings, [])
    && same(sim.options, { samples: 300, seed: 20261224, archetype: 'neutral', expressiveness: 1, noiseScale: 1, latentNoiseScale: 1, latentNoiseSd: 0.08, missing: { face: 0, voice: 0, gaze: 0, behavior: 0 }, driftScale: 0, mode: 'sampled' })
    // row0：suppressed 原型附近 + 噪声；clean 由 latents 表达规则决定（AU1 手算 0.12−0.05·(−0.217448)+0.08·0.475751+0.12·0.604079+0.02·0.477027+0.08·0.994993=0.330562）
    && same(sim.rows[0].latents, { valence: -0.217448, arousal: 0.475751, load: 0.604079, engagement: 0.477027, suppression: 0.994993 }) && sim.rows[0].state === 'suppressed' && sim.rows[0].t === 0 && sim.rows[0].avatarId === 'AV01'
    && same(sim.rows[0].clean, row0Clean) && same(sim.rows[0].features, row0Feat) && same(sim.rows[0].available, { face: true, voice: true, gaze: true, behavior: true })
    && near(sim.rows[0].clean.face[0], 0.12 - 0.05 * (-0.217448) + 0.08 * 0.475751 + 0.12 * 0.604079 + 0.02 * 0.477027 + 0.08 * 0.994993, 2e-6)
    && near(sim.rows[0].clean.face[0], A.avatarSignalFromLatents(sim.rows[0].latents).face[0], 2e-6)
    && sim.rows[1].t === 1 && sim.rows[1].state === 'stress' && sim.rows[1].latents.valence === -0.630989 && sim.rows[1].clean.face[1] === 0.65538 && sim.rows[1].features.voice[0] === 0.705197
    && sim.rows.every((r, i) => r.t === i && r.avatarId === 'AV01' && r.clean.face.length === 6 && r.clean.voice.length === 4 && r.clean.gaze.length === 3 && r.clean.behavior.length === 3
      && r.features.face.length === 6 && r.features.voice.length === 4 && r.features.gaze.length === 3 && r.features.behavior.length === 3 && (r.state === 'calm' || r.state === 'joy' || r.state === 'stress' || r.state === 'load' || r.state === 'suppressed')
      && same(r.clean, A.avatarSignalFromLatents(r.latents).face ? { face: A.avatarSignalFromLatents(r.latents).face, voice: A.avatarSignalFromLatents(r.latents).voice, gaze: A.avatarSignalFromLatents(r.latents).gaze, behavior: A.avatarSignalFromLatents(r.latents).behavior } : null))
    // 摘要（独立 summarize 与内嵌 summary 一致）
    && sim.summary.available === true && sim.summary.n === 300 && same(sim.summary.stateCounts, sim.stateCounts)
    && same(sim.summary.modalities.face.mean, [0.256743, 0.419308, 0.14564, 0.378657, 0.158184, 0.289113]) && same(sim.summary.modalities.face.sd, [0.091636, 0.235291, 0.165355, 0.158636, 0.18467, 0.074678])
    && same(sim.summary.modalities.voice.mean, [0.547312, 0.450861, 0.544489, 0.491596]) && same(sim.summary.modalities.voice.sd, [0.07672, 0.086648, 0.119934, 0.102271])
    && same(sim.summary.modalities.gaze.mean, [0.457797, 0.343512, 0.591865]) && same(sim.summary.modalities.gaze.sd, [0.11574, 0.147642, 0.09551])
    && same(sim.summary.modalities.behavior.mean, [0.684874, 0.45108, 0.461393]) && same(sim.summary.modalities.behavior.sd, [0.149142, 0.11776, 0.087619])
    && same(sim.summary.modalities.face.featureNames, FACE) && sim.summary.modalities.face.dim === 6 && sim.summary.modalities.face.nValid === 300 && sim.summary.modalities.face.missingRate === 0
    && same(sim.summary.modalities.voice.featureNames, VOICE) && same(sim.summary.modalities.gaze.featureNames, GAZE) && same(sim.summary.modalities.behavior.featureNames, BEHAVIOR)
    && same(sim.summary.latentsMean, { valence: -0.001481, arousal: 0.602525, load: 0.486809, engagement: 0.48475, suppression: 0.313507 }) && same(sim.summary.warnings, [])
    && same(sim.summary, A.summarizeAvatarSignals(sim.rows)) && isRoundtrip(sim);
  // 确定性 / 不同 seed
  const sim2 = A.simulateAvatarSignals({});
  const sim7 = A.simulateAvatarSignals({ seed: 7 });
  const detOk = same(sim, sim2) && sim7.manifest.configHash === sim.manifest.configHash && sim7.manifest.rulesHash === sim.manifest.rulesHash && sim7.manifest.seed === 7 && sim7.manifest.profileName === 'neutral' && !same(sim7.rows, sim.rows)
    && !same(A.simulateAvatarSignals({ samples: 300, seed: 20261224, archetype: 'expressive' }).manifest.configHash, sim.manifest.configHash);

  // suppressed 画像：缺失与种子快照（200 样本）
  const simSup = A.simulateAvatarSignals({ archetype: 'suppressed', samples: 200, seed: 5 });
  const supOk = simSup.available && simSup.n === 200 && simSup.options.archetype === 'suppressed' && simSup.options.expressiveness === 0.7 && simSup.options.noiseScale === 1.05
    && same(simSup.options.missing, { face: 0.1, voice: 0.05, gaze: 0.05, behavior: 0.05 }) && simSup.manifest.configHash === 'df33844c'
    && simSup.summary.modalities.face.missingRate === 0.065 && simSup.summary.modalities.voice.missingRate === 0.025 && simSup.summary.modalities.gaze.missingRate === 0.055 && simSup.summary.modalities.behavior.missingRate === 0.045
    && simSup.rows.some((r) => r.available.face === false && r.features.face === null && r.clean.face.length === 6)
    && simSup.rows.every((r) => Object.entries(r.available).every(([m, ok]) => (ok ? r.features[m] !== null && r.features[m].length === r.clean[m].length : r.features[m] === null)));
  // 显式 missingRate=0.3
  const simMiss = A.simulateAvatarSignals({ samples: 100, missingRate: 0.3, seed: 3 });
  const missOk = simMiss.available && same(simMiss.options.missing, { face: 0.3, voice: 0.3, gaze: 0.3, behavior: 0.3 }) && simMiss.manifest.configHash !== sim.manifest.configHash
    && same(simMiss.summary.modalities.face.missingRate, 0.34) && same(simMiss.summary.modalities.voice.missingRate, 0.3) && same(simMiss.summary.modalities.gaze.missingRate, 0.25) && same(simMiss.summary.modalities.behavior.missingRate, 0.32)
    && simMiss.rows.filter((r) => r.available.face === false).length === 34;
  // stateDistribution [1,1,0,0,0] 与非法分布回退
  const simDist = A.simulateAvatarSignals({ samples: 100, stateDistribution: [1, 1, 0, 0, 0], seed: 2 });
  const simBadDist = A.simulateAvatarSignals({ samples: 20, stateDistribution: [1, 2], seed: 2 });
  const distOk = simDist.available && same(simDist.warnings, []) && simDist.stateCounts.joy === 56 && simDist.stateCounts.calm === 44 && Object.keys(simDist.stateCounts).length === 2
    && simBadDist.available && same(simBadDist.warnings, ['invalid-state-distribution-fallback-uniform']) && Object.values(simBadDist.stateCounts).reduce((a, b) => a + b, 0) === 20;
  // controls 受控样本：干净信号=规则输出（noiseScale 0）；状态标签缺省用最近原型推断
  const simCtrl = A.simulateAvatarSignals({ controls: [{ state: 'calm' }, { latents: { valence: 0.9, arousal: 0.65, load: 0.25, engagement: 0.75, suppression: 0.1 } }, { latents: { valence: -0.5, arousal: 0.8, load: 0.7, engagement: 0.4, suppression: 0.4 } }], noiseScale: 0, seed: 1 });
  const ctrlOk = simCtrl.available && simCtrl.n === 3 && simCtrl.options.mode === 'controls' && simCtrl.options.samples === 3
    && same(simCtrl.rows.map((r) => r.state), ['calm', 'joy', 'stress'])
    && same(simCtrl.rows[0].clean, { face: protoSnap.calm.face, voice: protoSnap.calm.voice, gaze: protoSnap.calm.gaze, behavior: protoSnap.calm.behavior }) && same(simCtrl.rows[0].features, simCtrl.rows[0].clean)
    && same(simCtrl.rows[1].latents, { valence: 0.9, arousal: 0.65, load: 0.25, engagement: 0.75, suppression: 0.1 }) && same(simCtrl.rows[1].clean.face, protoSnap.joy.face)
    && same(simCtrl.rows[2].latents, { valence: -0.5, arousal: 0.8, load: 0.7, engagement: 0.4, suppression: 0.4 }) && same(simCtrl.rows[2].clean.face, [0.333, 0.652, 0.01, 0.534, 0.01, 0.277]) && same(simCtrl.rows[2].features, simCtrl.rows[2].clean);
  const ctrlDeg = A.simulateAvatarSignals({ controls: [{ state: 'nope' }] }).reason === 'invalid-controls' && A.simulateAvatarSignals({ controls: [5] }).reason === 'invalid-controls'
    && A.simulateAvatarSignals({ controls: [{ latents: { valence: 'x' } }] }).reason === 'invalid-controls' && A.simulateAvatarSignals({ controls: [{ latents: { valence: 'x' } }] }).index === 0
    && A.simulateAvatarSignals({ controls: [] }).reason === 'empty-controls' && A.simulateAvatarSignals({ controls: [{ latents: { valence: 'x' } }] }).schema === 'microx-avatar-synthetic';
  // 漂移公式：latentNoiseScale=0、driftScale=0.8 → latents = clamp(原型 + 0.8·lag·driftDirection)
  const simDrift = A.simulateAvatarSignals({ samples: 100, driftScale: 0.8, latentNoiseScale: 0, seed: 4 });
  const driftExpected = (row, i) => {
    const lag = (i - 49.5) / 49.5;
    const proto = D.statePrototypes[row.state];
    return D.latents.map((k, ki) => { const r = D.latentRanges[k]; return Math.round(Math.min(r[1], Math.max(r[0], proto[k] + 0.8 * lag * D.driftDirection[ki])) * 1e6) / 1e6; });
  };
  const driftOk = simDrift.available && same(simDrift.rows[0].latents.valence, -0.054) && same(simDrift.rows[99].latents.valence, 0.254) && simDrift.rows[0].state === 'suppressed' && simDrift.rows[99].state === 'calm'
    && [0, 1, 25, 50, 74, 98, 99].every((i) => same(D.latents.map((k) => simDrift.rows[i].latents[k]), driftExpected(simDrift.rows[i], i)))
    && same(simDrift.options.driftScale, 0.8) && near(simDrift.rows[0].latents.suppression, 0.82, 2e-6);
  // 摘要独立函数退化
  const sumDeg = A.summarizeAvatarSignals(null).reason === 'invalid-input' && A.summarizeAvatarSignals([]).reason === 'empty-input' && A.summarizeAvatarSignals([{ foo: 1 }]).reason === 'no-valid-rows';
  const ok = pvOk && plOk && probeDeg && manOk && simOk && detOk && supOk && missOk && distOk && ctrlOk && ctrlDeg && driftOk && sumDeg;
  check('反事实探针 + 生成器指纹 + 合成生成器：valence/load 探针（level 0 face [0.176,0.2205,0.122,0.222,0.116,0.2185] 手算、delta 均值快照、越界夹取告警）；manifest configHash 55cb9b3c/rulesHash 2c98ecf1（换 seed 不变、expressive→7472d258、改 noiseScale 变、rulesHash 不变）；默认 300 样本状态计数 56/61/83/55/45、row0 latents [−0.217448,0.475751,0.604079,0.477027,0.994993]/clean AU1 0.330562/features AU1 0.287245、摘要均值/SD、确定性；suppressed 200 样本缺失率 .065/.025/.055/.045、缺实行 null 而 clean 保留；missingRate 0.3 → .34/.3/.25/.32；stateDistribution [1,1,0,0,0] → calm44/joy56、非法回退均匀并告警；controls→[calm,joy,stress] 干净信号=原型；漂移公式逐值（row0 valence −0.054、row99 0.254）；退化', ok,
    JSON.stringify({ pvOk, plOk, probeDeg, manOk, simOk, detOk, supOk, missOk, distOk, ctrlOk, ctrlDeg, driftOk, sumDeg }));
} catch (err) {
  check('反事实探针 + 生成器指纹 + 合成生成器', false, String(err.stack || err));
}

// ---------------------------------------------------------------------------
// 3) 摘要 + KS + MMD
// ---------------------------------------------------------------------------
try {
  const sim = A.simulateAvatarSignals({});
  const s = A.summarizeAvatarSignals(sim.rows);
  const sumOk = s.available === true && s.schema === 'microx-avatar-summary' && s.n === 300 && same(s, sim.summary) && s.noAccuracyClaim === true
    && s.stateCounts.calm === 56 && s.modalities.face.nValid === 300 && same(s.modalities.face.mean, [0.256743, 0.419308, 0.14564, 0.378657, 0.158184, 0.289113]);
  const sMissing = A.summarizeAvatarSignals([{ features: { face: null, voice: [0.2, 0.3, 0.4, 0.5] }, available: { face: false } }, { features: { face: null, voice: [0.4, 0.5, 0.6, 0.7] }, available: { face: false } }]);
  const sMissOk = sMissing.available && sMissing.n === 2 && sMissing.modalities.face.nValid === 0 && sMissing.modalities.face.missingRate === 1 && sMissing.modalities.face.mean.length === 0
    && sMissing.modalities.voice.nValid === 2 && sMissing.modalities.voice.missingRate === 0 && sMissing.modalities.voice.mean[0] === 0.3 && sMissing.modalities.voice.sd[0] === 0.141421
    && sMissing.warnings.includes('face:all-missing') && sMissing.warnings.includes('state-labels-missing') && sMissing.missingStateCount === 2;
  const sDim = A.summarizeAvatarSignals([{ features: { face: [0.1, 0.2] } }, { features: { face: [0.1, 0.2, 0.3] } }, { features: { face: [0.2, 0.3] } }]);
  const sDimOk = sDim.available && sDim.modalities.face.dim === 2 && sDim.modalities.face.nValid === 2 && sDim.modalities.face.missingRate === 0.333333 && same(sDim.modalities.face.featureNames, ['f1', 'f2']);
  const sumDeg = A.summarizeAvatarSignals(null).reason === 'invalid-input' && A.summarizeAvatarSignals(5).reason === 'invalid-input' && A.summarizeAvatarSignals([]).reason === 'empty-input'
    && A.summarizeAvatarSignals({ rows: [] }).reason === 'empty-input' && A.summarizeAvatarSignals([{ foo: 1 }]).reason === 'no-valid-rows';

  // KS 手算
  const k1 = A.twoSampleKs([1, 2, 3, 4], [1, 2, 3, 4]);
  const k2 = A.twoSampleKs(Array(8).fill(0), Array(8).fill(1));
  const k3 = A.twoSampleKs([1, 2, 3, 4, 5], [2, 3, 4, 5, 6]);
  const k4 = A.twoSampleKs([1, 2, 2, 3], [2, 2, 2, 3]);
  const k5 = A.twoSampleKs([3, 4, 5, 6, 7], [1, 2, 3, 4, 5]);
  const ksOk = k1.available && k1.schema === 'microx-avatar-ks' && k1.ks === 0 && k1.direction === 'equal' && k1.maxAt === 1 && k1.nA === 4 && k1.nB === 4
    && k2.available && k2.ks === 1 && k2.maxAt === 0 && k2.direction === 'a>b' && k2.nA === 8 && k2.nB === 8
    && k3.available && k3.ks === 0.2 && k3.maxAt === 1 && k3.direction === 'a>b' && k3.nA === 5 && k3.nB === 5
    && k4.available && k4.ks === 0.25 && k4.maxAt === 1 && k4.direction === 'a>b' && k4.nA === 4 && k4.nB === 4
    && k5.available && k5.ks === 0.4 && k5.maxAt === 2 && k5.direction === 'b>a' && isRoundtrip(k4);
  const ksDeg = A.twoSampleKs(null, []).reason === 'invalid-input' && A.twoSampleKs('x', [1]).reason === 'invalid-input' && A.twoSampleKs([], [1]).reason === 'empty-input'
    && A.twoSampleKs([1, 'a'], [NaN, 2]).ks === 1 && A.twoSampleKs([1, 'a'], [2, 3]).ks === 1 && A.twoSampleKs([5], [1, 2, 3]).nA === 1
    && A.twoSampleKs([5], [1, 2, 3]).ks === 1 && A.twoSampleKs([5], [1, 2, 3]).direction === 'b>a' && A.twoSampleKs([5], [1, 2, 3]).maxAt === 3;

  // MMD 手算：8×0 vs 8×1
  const zeros = Array.from({ length: 8 }, () => [0]);
  const ones = Array.from({ length: 8 }, () => [1]);
  const mmdHand = 2 - 2 * Math.exp(-0.5);
  const bwHand = 1 / Math.sqrt((16 * 0.25) / 15);
  const mmd = A.domainMmdTest(zeros, ones, { permutations: 49, seed: 42 });
  const mmdOk = mmd.available === true && mmd.schema === 'microx-avatar-mmd' && mmd.statistic === 0.786939 && near(mmd.statistic, mmdHand, 2e-6) && mmd.pValue === 0.04 && mmd.permutations === 49
    && mmd.alpha === 0.05 && mmd.significant === true && mmd.bandwidth === 1.936492 && near(mmd.bandwidth, bwHand, 2e-6) && mmd.nSynthetic === 8 && mmd.nReal === 8 && mmd.featureDim === 1
    && mmd.standardized === true && mmd.seed === 42 && mmd.exceedCount === 1 && same(mmd.warnings, []) && isRoundtrip(mmd);
  // 自定义带宽 0.5 → 标准化距离 1.936492，exp(−3.75/0.5)=e^−7.5 → MMD²=2−2e^−7.5=1.998894；p=0.05（19 次置换 exceed 0）
  const mmdBw = A.domainMmdTest(zeros, ones, { bandwidth: 0.5, permutations: 19, seed: 7 });
  const mmdBwOk = mmdBw.available && mmdBw.statistic === 1.998894 && near(mmdBw.statistic, 2 - 2 * Math.exp(-7.5), 2e-6) && mmdBw.bandwidth === 0.5 && mmdBw.pValue === 0.05 && mmdBw.significant === true && mmdBw.exceedCount === 0 && mmdBw.permutations === 19;
  // alpha 0.01 → p 0.04 不显著；标准化不变性：放大平移（0→10 等距 4 点）统计量不变
  const mmdAlpha = A.domainMmdTest(zeros, ones, { permutations: 49, seed: 42, alpha: 0.01 });
  const mA = A.domainMmdTest([[0], [0.1], [0.2], [0.3]], [[10], [10.1], [10.2], [10.3]], { permutations: 49, seed: 42 });
  const mB = A.domainMmdTest([[0], [0.1], [0.2], [0.3]], [[0], [0.1], [0.2], [0.3]], { permutations: 49, seed: 42 });
  const mmdAlphaOk = mmdAlpha.available && mmdAlpha.pValue === 0.04 && mmdAlpha.alpha === 0.01 && mmdAlpha.significant === false
    && mA.available && mA.statistic === 0.811425 && mA.pValue === 0.04 && mA.significant === true && mA.bandwidth === 1.832954
    && mB.available && mB.statistic === 0 && mB.pValue === 1 && mB.significant === false && same(mB.warnings, []) && mA.standardized === true;
  // 恒等样本（打乱顺序）
  const pat = Array.from({ length: 30 }, (_, i) => [((i * 37) % 11) / 10]);
  const mmdSame = A.domainMmdTest(pat, pat.slice().reverse(), { permutations: 49, seed: 42 });
  const mmdSameOk = mmdSame.available && mmdSame.statistic === 0 && mmdSame.pValue === 1 && mmdSame.significant === false && mmdSame.nSynthetic === 30 && mmdSame.nReal === 30;
  // 多维/上限抽样/退化
  const many = Array.from({ length: 300 }, (_, i) => [i / 300, (i % 7) / 7]);
  const mmdCap = A.domainMmdTest(many, many.map((v) => v.slice()), { permutations: 19, seed: 3, maxSamples: 60 });
  const mmdCapOk = mmdCap.available && mmdCap.nSynthetic === 60 && mmdCap.nReal === 60 && mmdCap.featureDim === 2 && mmdCap.pValue === 1;
  const mmdDeg = A.domainMmdTest(null, []).reason === 'invalid-input' && A.domainMmdTest('x', [[1]]).reason === 'invalid-input' && A.domainMmdTest([], [[1]]).reason === 'empty-input'
    && A.domainMmdTest([[1, 2]], [[1]]).reason === 'dim-mismatch' && A.domainMmdTest([[1, 2], 'x'], [[1, 2, 3]]).reason === 'dim-mismatch'
    && A.domainMmdTest([[1], [2]], [[3], [4]]).reason === 'too-few-samples' && A.domainMmdTest([[1], [2]], [[3], [4]]).minSamples === 4
    && A.domainMmdTest([null, [1]], [[2], [3], [4], [5]]).reason === 'too-few-samples'
    && A.domainMmdTest([[1], [2], [3], [4]], [[5], [6], [7]]).reason === 'too-few-samples'
    && A.domainMmdTest([[1], [2], [3], [4]], [[5], [6], [7], [8]], { permutations: 3 }).permutations === 9
    && A.domainMmdTest([[1], [2], [3], [4]], [[5], [6], [7], [8]], { permutations: 5000 }).permutations === 1999;
  const ok = sumOk && sMissOk && sDimOk && sumDeg && ksOk && ksDeg && mmdOk && mmdBwOk && mmdAlphaOk && mmdSameOk && mmdCapOk && mmdDeg;
  check('摘要/KS/MMD：独立摘要与内嵌一致（face mean [0.256743,…]）；缺失模态全缺 → face nValid 0/缺失率 1/告警 face:all-missing，voice sd 0.141421；KS 手算 0/1/0.2/0.25/0.4（[1,2,2,3] vs [2,2,2,3] → 0.25@1 a>b；[3,4,5,6,7] vs [1,2,3,4,5] → 0.4@2 b>a）；MMD 8×0 vs 8×1：标准化带宽 1.936492、MMD²=2−2e^−0.5=0.786939、p 0.04（exceed 1/49）、显著；自定义带宽 0.5 → 2−2e^−7.5=1.998894、p 0.05（19 次）；alpha 0.01 不显著；平移不变（0→10 四点 0.811425）；同分布打乱 → 0/1 不显著；maxSamples 60 抽样；9 类退化', ok,
    JSON.stringify({ sumOk, sMissOk, sDimOk, sumDeg, ksOk, ksDeg, mmdOk, mmdBwOk, mmdAlphaOk, mmdSameOk, mmdCapOk, mmdDeg }));
} catch (err) {
  check('摘要 + KS + MMD', false, String(err.stack || err));
}

// ---------------------------------------------------------------------------
// 4) 域差审计快照
// ---------------------------------------------------------------------------
try {
  const sim = A.simulateAvatarSignals({});
  const simClone = clone(sim);
  const realSame = A.simulateAvatarSignals({ seed: 7 });
  const realExpr = A.simulateAvatarSignals({ archetype: 'expressive', seed: 7 });
  const realNoisy = A.simulateAvatarSignals({ seed: 7, noiseScale: 2.5 });
  const realMiss = A.simulateAvatarSignals({ seed: 7, missingRate: 0.3 });
  const realSkew = A.simulateAvatarSignals({ seed: 7, stateDistribution: [1, 1, 0, 0, 0] });

  // 同画像不同 seed → pass / low
  const gSame = A.auditDomainGap(sim, realSame, {});
  const gm = (g, m) => g.modalities.find((x) => x.modality === m);
  const sameOk = gSame.available === true && gSame.reason === null && gSame.schema === 'microx-avatar-domain-gap' && gSame.syntheticOnly === true && gSame.noAccuracyClaim === true && gSame.evidenceLevel === 'synthetic_or_toolchain_only'
    && typeof gSame.caveat === 'string' && gSame.caveat.includes('ACC-02')
    && gSame.nSyntheticRows === 300 && gSame.nRealRows === 300 && gSame.comparableModalities === 4 && same(gSame.excludedModalities, [])
    && gSame.overallLevel === 'low' && gSame.status === 'pass' && gSame.acceptable === true
    && gSame.maxSmd === 0.167261 && gSame.maxKs === 0.116667 && gSame.maxLogVarRatio === 0.183593 && gSame.dominantModality === 'gaze' && gSame.dominantFeature === 'gazeAversion' && gSame.dominantLevel === 'low'
    && same(gSame.warnings, []) && same(gSame.options, { alpha: 0.05, permutations: 49, maxSamples: 120, minSamples: 8, seed: 42, bandwidth: 'median' })
    && same(gSame.thresholds, clone(D.gap.thresholds)) && same(gSame.missingness, { byModality: { face: { missingSynthetic: 0, missingReal: 0, gap: 0 }, voice: { missingSynthetic: 0, missingReal: 0, gap: 0 }, gaze: { missingSynthetic: 0, missingReal: 0, gap: 0 }, behavior: { missingSynthetic: 0, missingReal: 0, gap: 0 } }, meanAbsGap: 0, maxGap: 0 })
    && gSame.overallMmd.available === true && gSame.overallMmd.statistic === 0.004901 && gSame.overallMmd.pValue === 0.58 && gSame.overallMmd.permutations === 49 && gSame.overallMmd.alpha === 0.05 && gSame.overallMmd.significant === false
    && gSame.overallMmd.nSynthetic === 120 && gSame.overallMmd.nReal === 120 && gSame.overallMmd.featureDim === 16 && gSame.overallMmd.bandwidth === 4.897622
    && gSame.labelShift.available === true && gSame.labelShift.reason === null && gSame.labelShift.tvDistance === 0.073333 && gSame.labelShift.jsdBits === 0.005529 && gSame.labelShift.level === 'low' && gSame.labelShift.warning === false
    && gSame.labelShift.nSynthetic === 300 && gSame.labelShift.nReal === 300 && same(gSame.labelShift.keys, ['calm', 'joy', 'load', 'stress', 'suppressed'])
    // 逐模态快照
    && gm(gSame, 'face').level === 'low' && gm(gSame, 'face').smdMax === 0.139559 && gm(gSame, 'face').smdMaxFeature === 'AU7' && gm(gSame, 'face').logVarRatioMax === 0.183593 && gm(gSame, 'face').logVarRatioMaxFeature === 'AU1' && gm(gSame, 'face').ksMaxFeature === 'AU1' && gm(gSame, 'face').ksMax === 0.11
    && gm(gSame, 'face').mmd.statistic === 0.005601 && gm(gSame, 'face').mmd.pValue === 0.5 && gm(gSame, 'face').mmd.significant === false && gm(gSame, 'face').nSynthetic === 300 && gm(gSame, 'face').nReal === 300
    && same(gm(gSame, 'face').featureNames, FACE) && same(gm(gSame, 'face').missingSynthetic, 0) && same(gm(gSame, 'face').missingReal, 0) && same(gm(gSame, 'face').warnings, []) && gm(gSame, 'face').mmd.nSynthetic === 120
    && gm(gSame, 'voice').smdMax === 0.154772 && gm(gSame, 'voice').smdMaxFeature === 'energy' && gm(gSame, 'voice').logVarRatioMax === 0.098452 && gm(gSame, 'voice').ksMax === 0.106667 && gm(gSame, 'voice').mmd.statistic === 0.004362 && gm(gSame, 'voice').mmd.pValue === 0.68
    && gm(gSame, 'gaze').smdMax === 0.167261 && gm(gSame, 'gaze').smdMaxFeature === 'gazeAversion' && gm(gSame, 'gaze').logVarRatioMax === 0.175839 && gm(gSame, 'gaze').ksMax === 0.116667 && gm(gSame, 'gaze').mmd.statistic === 0.009334 && gm(gSame, 'gaze').mmd.pValue === 0.3
    && gm(gSame, 'behavior').smdMax === 0.073065 && gm(gSame, 'behavior').smdMaxFeature === 'riskTaking' && gm(gSame, 'behavior').logVarRatioMax === 0.03694 && gm(gSame, 'behavior').ksMax === 0.083333 && gm(gSame, 'behavior').mmd.statistic === 0.002294 && gm(gSame, 'behavior').mmd.pValue === 0.94
    && gm(gSame, 'face').meanSynthetic.length === 6 && gm(gSame, 'face').sdSynthetic.length === 6 && gm(gSame, 'face').smd.length === 6 && gm(gSame, 'face').logVarRatio.length === 6 && gm(gSame, 'face').ks.length === 6
    && gm(gSame, 'behavior').meanSynthetic[0] === 0.684874 && gm(gSame, 'behavior').meanReal[0] === A.summarizeAvatarSignals(realSame.rows).modalities.behavior.mean[0]
    && same(gSame, A.auditDomainGap(sim, realSame, {})) && same(sim, simClone) && isRoundtrip(gSame);

  // 恒等数据 → 全 0 / pass
  const gId = A.auditDomainGap(sim.rows, sim.rows, {});
  const idOk = gId.available && gId.status === 'pass' && gId.overallLevel === 'low' && gId.acceptable === true && gId.maxSmd === 0 && gId.maxKs === 0 && gId.maxLogVarRatio === 0
    && gId.labelShift.tvDistance === 0 && gId.labelShift.jsdBits === 0 && gId.labelShift.level === 'low' && gId.overallMmd.statistic === 0 && gId.overallMmd.pValue === 1 && gId.overallMmd.significant === false
    && gId.modalities.every((x) => x.level === 'low' && x.smdMax === 0 && x.ksMax === 0 && x.logVarRatioMax === 0 && x.mmd.statistic === 0 && x.mmd.pValue === 1 && x.missingGap === 0) && same(gId.warnings, [])
    && A.auditDomainGap(sim, { rows: realSame.rows }, {}).status === 'pass';

  // expressive 域偏 → fail / high
  const gEx = A.auditDomainGap(sim, realExpr, {});
  const exWarn = ['synthetic-real-mean-shift', 'synthetic-real-shape-shift', 'synthetic-real-distribution-shift', 'synthetic-real-variance-shift', 'overall-distribution-shift'];
  const exOk = gEx.available && gEx.status === 'fail' && gEx.overallLevel === 'high' && gEx.acceptable === false && gEx.maxSmd === 0.817999 && gEx.maxKs === 0.42 && gEx.maxLogVarRatio === 0.391465
    && gEx.dominantModality === 'face' && gEx.dominantFeature === 'AU25' && gEx.dominantLevel === 'high' && same(gEx.warnings, exWarn) && gEx.overallMmd.statistic === 0.03269 && gEx.overallMmd.pValue === 0.04 && gEx.overallMmd.significant === true
    && gm(gEx, 'face').level === 'high' && gm(gEx, 'face').smdMax === 0.817999 && gm(gEx, 'face').smdMaxFeature === 'AU25' && gm(gEx, 'face').logVarRatioMax === 0.300472 && gm(gEx, 'face').ksMax === 0.42 && gm(gEx, 'face').mmd.statistic === 0.054693 && gm(gEx, 'face').mmd.pValue === 0.02 && gm(gEx, 'face').mmd.significant === true
    && same(gm(gEx, 'face').warnings, ['mean-shift', 'shape-shift', 'distribution-shift']) && gm(gEx, 'face').meanSynthetic[0] > gm(gEx, 'face').meanReal[0]
    && gm(gEx, 'voice').level === 'moderate' && gm(gEx, 'voice').smdMax === 0.170508 && gm(gEx, 'voice').logVarRatioMax === 0.391465 && gm(gEx, 'voice').ksMax === 0.14 && gm(gEx, 'voice').mmd.statistic === 0.019755 && gm(gEx, 'voice').mmd.pValue === 0.06 && gm(gEx, 'voice').mmd.significant === false && same(gm(gEx, 'voice').warnings, ['variance-shift'])
    && gm(gEx, 'gaze').level === 'low' && gm(gEx, 'gaze').smdMax === 0.272784 && gm(gEx, 'gaze').logVarRatioMax === 0.324669 && gm(gEx, 'gaze').ksMax === 0.176667 && same(gm(gEx, 'gaze').warnings, [])
    && gm(gEx, 'behavior').level === 'low' && gm(gEx, 'behavior').smdMax === 0.20639 && gm(gEx, 'behavior').logVarRatioMax === 0.308315 && gm(gEx, 'behavior').ksMax === 0.14
    && isRoundtrip(gEx) && same(gEx, A.auditDomainGap(sim, realExpr, {}));

  // 噪声域偏 → 方差偏移 high
  const gNoisy = A.auditDomainGap(sim, realNoisy, {});
  const noisyOk = gNoisy.available && gNoisy.status === 'fail' && gNoisy.overallLevel === 'high' && gNoisy.maxSmd === 0.176956 && gNoisy.maxKs === 0.23 && gNoisy.maxLogVarRatio === 1.297869
    && gNoisy.dominantModality === 'gaze' && same(gNoisy.warnings, ['synthetic-real-variance-shift', 'synthetic-real-distribution-shift', 'overall-distribution-shift'])
    && gNoisy.overallMmd.pValue === 0.02 && gNoisy.overallMmd.significant === true
    && gNoisy.modalities.every((x) => x.level === 'high') && gm(gNoisy, 'face').logVarRatioMax === 0.927885 && gm(gNoisy, 'face').mmd.pValue === 0.16 && gm(gNoisy, 'face').mmd.significant === false
    && gm(gNoisy, 'voice').logVarRatioMax === 1.120828 && gm(gNoisy, 'voice').mmd.pValue === 0.02 && gm(gNoisy, 'gaze').logVarRatioMax === 0.946184 && gm(gNoisy, 'gaze').mmd.pValue === 0.02
    && gm(gNoisy, 'behavior').logVarRatioMax === 1.297869 && gm(gNoisy, 'behavior').mmd.pValue === 0.02 && gm(gNoisy, 'gaze').smdMax === 0.176956 && gm(gNoisy, 'face').smdMax === 0.151454
    && near(gNoisy.modalities.reduce((a, x) => Math.max(a, x.mmd.pValue), 0), 0.16, 0);

  // 缺失率域偏 → 缺失率偏移 high
  const gMiss = A.auditDomainGap(sim, realMiss, {});
  const missOk = gMiss.available && gMiss.status === 'fail' && gMiss.overallLevel === 'high' && gMiss.acceptable === false && same(gMiss.warnings, ['synthetic-real-label-shift', 'synthetic-real-missingness-mismatch'])
    && same(gMiss.missingness.byModality.face, { missingSynthetic: 0, missingReal: 0.333333, gap: 0.333333 }) && same(gMiss.missingness.byModality.voice, { missingSynthetic: 0, missingReal: 0.32, gap: 0.32 })
    && same(gMiss.missingness.byModality.gaze, { missingSynthetic: 0, missingReal: 0.313333, gap: 0.313333 }) && same(gMiss.missingness.byModality.behavior, { missingSynthetic: 0, missingReal: 0.303333, gap: 0.303333 })
    && gMiss.missingness.meanAbsGap === 0.3175 && gMiss.missingness.maxGap === 0.333333 && gMiss.modalities.every((x) => x.level === 'high' && x.missingGap >= 0.3)
    && gm(gMiss, 'face').smdMax === 0.175427 && gm(gMiss, 'voice').smdMax === 0.214396 && gm(gMiss, 'gaze').smdMax === 0.203365 && gm(gMiss, 'behavior').smdMax === 0.19806
    && gm(gMiss, 'face').mmd.pValue === 0.52 && gm(gMiss, 'face').mmd.significant === false;

  // 标签偏斜 → critical
  const gSkew = A.auditDomainGap(sim, realSkew, {});
  const skewOk = gSkew.available && gSkew.status === 'fail' && gSkew.overallLevel === 'critical' && gSkew.acceptable === false
    && gSkew.labelShift.available === true && gSkew.labelShift.tvDistance === 0.61 && gSkew.labelShift.jsdBits === 0.405251 && gSkew.labelShift.level === 'critical' && gSkew.labelShift.warning === true
    && same(gSkew.labelShift.countsSynthetic, { calm: 56, joy: 61, load: 55, stress: 83, suppressed: 45 }) && same(gSkew.labelShift.countsReal, { calm: 135, joy: 165, load: 0, stress: 0, suppressed: 0 })
    && same(gSkew.labelShift.probabilitiesSynthetic, { calm: 0.186667, joy: 0.203333, load: 0.183333, stress: 0.276667, suppressed: 0.15 }) && same(gSkew.labelShift.probabilitiesReal, { calm: 0.45, joy: 0.55, load: 0, stress: 0, suppressed: 0 })
    && gSkew.warnings.includes('synthetic-real-label-shift') && gSkew.warnings.includes('overall-distribution-shift') && gSkew.overallMmd.significant === true;

  // 手造 8 行：face 特征1 [0..7] vs [2..9] → mean 3.5 vs 5.5、sd 2.44949、SMD −0.816497、logVarRatio 0、KS 0.25@f1、MMD 0.117436 p 0.36
  const mk = (arr) => arr.map((v) => ({ state: 'a', features: { face: [v, 0.5] } }));
  const gHand = A.auditDomainGap(mk([0, 1, 2, 3, 4, 5, 6, 7]), mk([2, 3, 4, 5, 6, 7, 8, 9]), {});
  const hand0 = gHand.modalities && gHand.modalities[0];
  const handOk = gHand.available && gHand.status === 'fail' && gHand.overallLevel === 'high' && gHand.maxSmd === 0.816497 && gHand.maxKs === 0.25 && gHand.maxLogVarRatio === 0
    && same(gHand.warnings, ['synthetic-real-mean-shift', 'synthetic-real-shape-shift']) && same(gHand.labelShift.keys, ['a']) && gHand.labelShift.tvDistance === 0 && gHand.labelShift.jsdBits === 0 && gHand.labelShift.level === 'low'
    && gHand.overallMmd.statistic === 0.117436 && gHand.overallMmd.pValue === 0.36 && gHand.overallMmd.significant === false && gHand.overallMmd.featureDim === 2 && gHand.overallMmd.nSynthetic === 8 && gHand.overallMmd.nReal === 8
    && hand0.modality === 'face' && same(hand0.featureNames, ['f1', 'f2']) && same(hand0.meanSynthetic, [3.5, 0.5]) && same(hand0.meanReal, [5.5, 0.5]) && same(hand0.sdSynthetic, [2.44949, 0]) && same(hand0.sdReal, [2.44949, 0])
    && same(hand0.smd, [-0.816497, 0]) && same(hand0.logVarRatio, [0, 0]) && same(hand0.ks, [0.25, 0]) && hand0.smdMaxFeature === 'f1' && hand0.ksMaxFeature === 'f1'
    && hand0.mmd.statistic === 0.117436 && hand0.mmd.pValue === 0.36 && hand0.mmd.significant === false && hand0.level === 'high' && same(hand0.warnings, ['mean-shift', 'shape-shift'])
    && gHand.comparableModalities === 1 && gHand.nSyntheticRows === 8 && gHand.nRealRows === 8;
  const ok = sameOk && idOk && exOk && noisyOk && missOk && skewOk && handOk;
  check('域差审计快照：同画像不同 seed → pass/low（max|SMD| 0.167261 gaze/gazeAversion、maxKS 0.116667、max|logVarRatio| 0.183593、overall MMD² 0.004901 p 0.58、featureDim 16、标签 TV 0.073333）；恒等数据全 0/p 1/pass；expressive → fail/high（face/AU25 max|SMD| 0.817999、face KS 0.42、face MMD² 0.054693 p 0.02；voice moderate 0.170508；告警 5 项）；noiseScale 2.5 → high 方差偏移（max|logVarRatio| 1.297869，MMD 显著）；missingRate 0.3 → high 缺失偏移（gap 0.333333/0.32/0.313333/0.303333）；stateDistribution 偏斜 → critical（TV 0.61/JSD 0.405251，calm 135/joy 165 vs S 56/61）；手造 8 行 → mean 3.5 vs 5.5、sd 2.44949、SMD −0.816497、KS 0.25、MMD 0.117436 p 0.36、high', ok,
    JSON.stringify({ sameOk, idOk, exOk, noisyOk, missOk, skewOk, handOk }));
} catch (err) {
  check('域差审计快照', false, String(err.stack || err));
}

// ---------------------------------------------------------------------------
// 5) 域差审计：结构 / 排除 / 退化 / 稳健性
// ---------------------------------------------------------------------------
try {
  const sim = A.simulateAvatarSignals({});
  // 自定义选项透传：alpha 0.01 / 置换 19 / maxSamples 60 / seed 7 / bandwidth 0.5
  const gOpt = A.auditDomainGap(sim, A.simulateAvatarSignals({ seed: 7 }), { alpha: 0.01, permutations: 19, maxSamples: 60, minSamples: 8, seed: 7, bandwidth: 0.5 });
  const optOk = gOpt.available && same(gOpt.options, { alpha: 0.01, permutations: 19, maxSamples: 60, minSamples: 8, seed: 7, bandwidth: 0.5 })
    && gOpt.modalities.every((m) => m.mmd.permutations === 19 && m.mmd.seed === 7 && m.mmd.alpha === 0.01 && m.mmd.bandwidth === 0.5 && m.mmd.nSynthetic === 60 && m.mmd.nReal === 60) && gOpt.overallMmd.permutations === 19 && gOpt.overallMmd.nSynthetic === 60;

  // 退化
  const degOk = A.auditDomainGap(null, []).reason === 'invalid-input' && A.auditDomainGap('x', []).reason === 'invalid-input' && A.auditDomainGap([], []).reason === 'empty-input'
    && A.auditDomainGap([], [{ foo: 1 }]).reason === 'empty-input' && A.auditDomainGap([{ foo: 1 }], [{ foo: 1 }]).reason === 'no-valid-rows' && A.auditDomainGap([{ features: {} }], [{ features: { face: [1, 2] } }]).reason === 'no-comparable-modalities';

  // 维度不符 / 仅单侧模态 / available=false 排除
  const synFace2 = Array.from({ length: 10 }, (_, i) => ({ features: { face: [i / 10, 0.5] } }));
  const realFace3 = Array.from({ length: 10 }, (_, i) => ({ features: { face: [i / 10, 0.5, 0.1] } }));
  const gDim = A.auditDomainGap(synFace2, realFace3, {});
  const dimOk = gDim.available === false && gDim.reason === 'no-comparable-modalities' && gDim.nSyntheticRows === 10 && gDim.nRealRows === 10 && gDim.warnings.includes('modalities-excluded')
    && same(gDim.excludedModalities, [{ modality: 'face', reason: 'dimension-mismatch', dimSynthetic: 2, dimReal: 3, nSynthetic: 10, nReal: 10 }]) && gDim.labelShift.available === false && gDim.labelShift.reason === 'no-state-labels';
  const gNoShare = A.auditDomainGap(synFace2, Array.from({ length: 10 }, (_, i) => ({ features: { gaze: [i / 10, 0.5] } })), {});
  const noShareOk = gNoShare.available === false && gNoShare.reason === 'no-comparable-modalities' && gNoShare.excludedModalities.length === 2
    && gNoShare.excludedModalities.every((e) => e.reason === 'modality-all-missing-one-side') && gNoShare.warnings.includes('modalities-excluded');
  const synAvFalse = synFace2.map((r) => ({ ...r, available: { face: false } }));
  const gAv = A.auditDomainGap(synAvFalse, synFace2, {});
  const avOk = gAv.available === false && gAv.reason === 'no-comparable-modalities' && gAv.excludedModalities[0].reason === 'modality-all-missing-one-side' && gAv.excludedModalities[0].nSynthetic === 0 && gAv.excludedModalities[0].nReal === 10;
  // 样本不足：5 行 → 全模态 too-few-samples
  const gFew = A.auditDomainGap(sim.rows.slice(0, 5), A.simulateAvatarSignals({ seed: 7 }).rows.slice(0, 5), {});
  const fewOk = gFew.available === false && gFew.reason === 'no-comparable-modalities' && gFew.excludedModalities.length === 4 && gFew.excludedModalities.every((e) => e.reason === 'too-few-samples' && e.minSamples === 8 && e.nSynthetic === 5 && e.nReal === 5);
  // 一个模态样本不足、其余可用 → 仅排除该模态并继续
  const realShort = A.simulateAvatarSignals({ seed: 7, samples: 300 }).rows.map((r, i) => (i < 296 ? { ...r, features: { ...r.features, voice: null }, available: { ...r.available, voice: false } } : r));
  const gPartial = A.auditDomainGap(sim.rows, realShort, {});
  const partialOk = gPartial.available === true && gPartial.comparableModalities === 3 && gPartial.excludedModalities.length === 1 && gPartial.excludedModalities[0].modality === 'voice' && gPartial.excludedModalities[0].reason === 'too-few-samples'
    && gPartial.excludedModalities[0].nReal === 4 && gPartial.warnings.includes('modalities-excluded') && gPartial.warnings.includes('synthetic-real-missingness-mismatch') && gPartial.missingness.byModality.voice.gap === 0.986667
    && gPartial.overallMmd.featureDim === 12 && gPartial.modalities.length === 3;
  // 异常行/非对象行计数：仅影响缺失率与 n 行数，不抛错
  const gJunk = A.auditDomainGap([...sim.rows, null, 5, { foo: 1 }], A.simulateAvatarSignals({ seed: 7 }).rows, {});
  const junkOk = gJunk.available === true && gJunk.nSyntheticRows === 303 && gJunk.nRealRows === 300 && gJunk.modalities[0].nSynthetic === 300 && gJunk.missingness.byModality.face.missingSynthetic === 0.009901;
  // 自定义模态名（features 中的未知模态）按字母序追加；自定义 state 标签频率
  const customRows = (vals, state) => vals.map((v) => ({ state, features: { custom: [v, 0.3] } }));
  const gCustom = A.auditDomainGap(customRows([0, 1, 2, 3, 4, 5, 6, 7], 'x'), customRows([0, 1, 2, 3, 4, 5, 6, 7], 'y'), {});
  const customOk = gCustom.available === true && gCustom.modalities.length === 1 && gCustom.modalities[0].modality === 'custom' && same(gCustom.modalities[0].featureNames, ['f1', 'f2'])
    && gCustom.labelShift.keys.length === 2 && gCustom.labelShift.tvDistance === 1 && gCustom.labelShift.level === 'critical' && gCustom.labelShift.jsdBits === 1 && gCustom.overallLevel === 'critical' && gCustom.status === 'fail' && gCustom.warnings.includes('synthetic-real-label-shift');
  // stderr/输出与入参不可变、确定性
  const simClone = clone(sim.rows);
  const gA = A.auditDomainGap(sim, A.simulateAvatarSignals({ seed: 7 }), {});
  const gB = A.auditDomainGap(sim, A.simulateAvatarSignals({ seed: 7 }), {});
  const detOk = same(gA, gB) && same(sim.rows, simClone) && isRoundtrip(gA) && isRoundtrip(gOpt) && isRoundtrip(gFew);
  const ok = optOk && degOk && dimOk && noShareOk && avOk && fewOk && partialOk && junkOk && customOk && detOk;
  check('域差审计结构与稳健性：自定义选项（alpha 0.01/置换 19/maxSamples 60/seed 7/bandwidth 0.5 → 逐模态 mmd 参数与 n 60）；维数不符/单侧模态/available=false 排除（no-comparable-modalities + excludedModalities 明细）；5 行 → 4 模态 too-few-samples；voice 仅 4 行有效 → 排除 voice 后 3 模态继续（missingness gap 0.986667、overall featureDim 12）；混杂 null/数字/空对象行 → nSyntheticRows 303/face 缺失率 0.009901；未知模态 custom 与 state 分布 TV 1/JSD 1 → critical；确定性/入参不修改/JSON 往返；退化', ok,
    JSON.stringify({ optOk, degOk, dimOk, noShareOk, avOk, fewOk, partialOk, junkOk, customOk, detOk }));
} catch (err) {
  check('域差审计结构/退化', false, String(err.stack || err));
}

// ---------------------------------------------------------------------------
// 6) 防“合成自证”声明门禁
// ---------------------------------------------------------------------------
try {
  const baseClaim = { claimId: 'c1', metric: 'accuracy', claimedGain: 0.04, ci95: [0.01, 0.07], training: { usedSynthetic: true, sourceGeneratorId: 'microx-avatar-sim', sourceConfigHash: '55cb9b3c' }, evaluation: { kind: 'real', verifiedReal: true, independent: true, sourceGeneratorId: 'real-cohort-1' }, domainGap: { acceptable: true, status: 'pass', overallLevel: 'low' } };
  const baseClone = clone(baseClaim);
  const pass = A.auditSyntheticClaim(baseClaim, {});
  const gateIds = ['evaluation-real-data', 'real-data-verified', 'evaluation-independence', 'domain-gap-audit', 'uncertainty', 'provenance'];
  const passOk = pass.available === true && pass.reason === null && pass.schema === 'microx-avatar-claim-audit' && pass.syntheticOnly === true && pass.noAccuracyClaim === true && pass.evidenceLevel === 'synthetic_or_toolchain_only'
    && pass.claimId === 'c1' && pass.metric === 'accuracy' && pass.claimable === true && pass.verdict === 'real-data-claimable' && same(pass.reasons, []) && same(pass.warnings, ['verification-caller-declared'])
    && same(pass.gates.map((g) => g.id), gateIds) && pass.gates.every((g) => g.passed === true && g.reason === null) && pass.gates[1].detail.callerDeclared === true
    && same(pass.options, { requireDomainGap: true }) && same(baseClaim, baseClone) && isRoundtrip(pass)
    && same(pass.declared, { evaluationKind: 'real', verifiedReal: true, independent: true, trainingUsedSynthetic: true, sourceGeneratorId: 'microx-avatar-sim', evaluationSourceGeneratorId: 'real-cohort-1', claimedGain: 0.04, ci95: [0.01, 0.07] });

  const g = (r, id) => r.gates.find((x) => x.id === id);
  // 同源合成评测 → synthetic-only
  const syn = A.auditSyntheticClaim({ ...baseClaim, evaluation: { kind: 'synthetic', sourceGeneratorId: 'microx-avatar-sim', independent: false } }, {});
  const synOk = syn.available && syn.claimable === false && syn.verdict === 'synthetic-only' && same(syn.reasons, ['evaluated-on-synthetic-data', 'real-data-unverified', 'same-generator-evaluation'])
    && g(syn, 'evaluation-real-data').reason === 'evaluated-on-synthetic-data' && g(syn, 'real-data-verified').reason === 'real-data-unverified' && g(syn, 'evaluation-independence').reason === 'same-generator-evaluation'
    && g(syn, 'domain-gap-audit').passed === true && g(syn, 'uncertainty').passed === true && g(syn, 'provenance').passed === true;
  const synOther = A.auditSyntheticClaim({ ...baseClaim, evaluation: { kind: 'synthetic', sourceGeneratorId: 'other-gen', independent: true } }, {});
  const synOtherOk = synOther.claimable === false && synOther.verdict === 'synthetic-only' && same(synOther.reasons, ['evaluated-on-synthetic-data', 'real-data-unverified'])
    && g(synOther, 'evaluation-independence').passed === true;
  const kindUnk = A.auditSyntheticClaim({ ...baseClaim, evaluation: { kind: 'field-study', verifiedReal: true, independent: true } }, {});
  const kindUnkOk = kindUnk.claimable === false && kindUnk.verdict === 'not-claimable' && same(kindUnk.reasons, ['evaluation-not-real-data']);
  const kindAvatar = A.auditSyntheticClaim({ ...baseClaim, evaluation: { kind: 'avatar-synthetic', independent: true } }, {});
  const kindAvatarOk = kindAvatar.verdict === 'synthetic-only' && kindAvatar.reasons.includes('evaluated-on-synthetic-data');

  // 未核验 / 非独立 / 重叠 / 泄漏 / 同源生成器
  const unver = A.auditSyntheticClaim({ ...baseClaim, evaluation: { kind: 'real', verifiedReal: false, independent: true } }, {});
  const unver2 = A.auditSyntheticClaim({ ...baseClaim, evaluation: { kind: 'real', independent: true } }, {});
  const unverOk = unver.claimable === false && unver.verdict === 'not-claimable' && same(unver.reasons, ['real-data-unverified']) && g(unver, 'real-data-verified').reason === 'real-data-unverified'
    && same(unver.warnings, []) && unver2.reasons.includes('real-data-unverified') && !unver2.warnings.includes('verification-caller-declared')
    && A.auditSyntheticClaim({ ...baseClaim, evaluation: { kind: 'real', realDataVerified: true, independent: true } }, {}).claimable === true;
  const noIndep = A.auditSyntheticClaim({ ...baseClaim, evaluation: { kind: 'real', verifiedReal: true } }, {});
  const indepFalse = A.auditSyntheticClaim({ ...baseClaim, evaluation: { kind: 'real', verifiedReal: true, independent: false } }, {});
  const indepOk = noIndep.claimable === false && same(noIndep.reasons, ['evaluation-not-independent']) && indepFalse.reasons.includes('evaluation-not-independent');
  const overlap = A.auditSyntheticClaim({ ...baseClaim, evaluation: { kind: 'real', verifiedReal: true, independent: true }, subjectOverlap: true }, {});
  const overlap2 = A.auditSyntheticClaim({ ...baseClaim, evaluation: { kind: 'real', verifiedReal: true, independent: true, overlapsTraining: true } }, {});
  const ovOk = overlap.claimable === false && same(overlap.reasons, ['subject-overlap']) && overlap2.reasons.includes('subject-overlap');
  const pre = A.auditSyntheticClaim({ ...baseClaim, preprocessFitOnEval: true }, {});
  const sameGen = A.auditSyntheticClaim({ ...baseClaim, evaluation: { kind: 'real', verifiedReal: true, independent: true, sourceGeneratorId: 'microx-avatar-sim' } }, {});
  const leakOk = pre.claimable === false && same(pre.reasons, ['preprocess-leakage']) && sameGen.claimable === false && same(sameGen.reasons, ['same-generator-evaluation'])
    && A.auditSyntheticClaim({ ...baseClaim, evaluation: { kind: 'real', verifiedReal: true, independent: true, sourceGeneratorId: 'real-cohort-1' }, subjectOverlap: true, preprocessFitOnEval: true }, {}).reasons[0] === 'subject-overlap';

  // 域差门禁
  const noGap = A.auditSyntheticClaim({ ...baseClaim, domainGap: undefined }, {});
  const noGapOk = A.auditSyntheticClaim({ ...baseClaim, domainGap: undefined }, { requireDomainGap: false });
  const noGapNull = A.auditSyntheticClaim({ ...baseClaim, domainGap: null }, {});
  const gapFail = A.auditSyntheticClaim({ ...baseClaim, domainGap: { acceptable: false, status: 'fail', overallLevel: 'high' } }, {});
  const gapReview = A.auditSyntheticClaim({ ...baseClaim, domainGap: { acceptable: false, status: 'review', overallLevel: 'moderate' } }, {});
  const gapUnavail = A.auditSyntheticClaim({ ...baseClaim, domainGap: { available: false, reason: 'no-comparable-modalities' } }, {});
  const gapVerdict = A.auditSyntheticClaim({ ...baseClaim, domainGap: { verdict: 'pass' } }, {});
  const gapOk = noGap.claimable === false && same(noGap.reasons, ['domain-gap-unaudited']) && g(noGap, 'domain-gap-audit').reason === 'domain-gap-unaudited'
    && noGapOk.claimable === true && noGapOk.verdict === 'real-data-claimable' && same(noGapOk.reasons, []) && same(noGapOk.warnings, ['verification-caller-declared', 'domain-gap-not-required']) && same(noGapOk.options, { requireDomainGap: false })
    && noGapNull.claimable === false && gapFail.claimable === false && same(gapFail.reasons, ['domain-gap-too-large']) && g(gapFail, 'domain-gap-audit').reason === 'domain-gap-too-large'
    && gapReview.claimable === false && gapReview.reasons.includes('domain-gap-too-large')
    && gapUnavail.claimable === false && same(gapUnavail.reasons, ['domain-gap-unavailable']) && g(gapUnavail, 'domain-gap-audit').detail.reason === 'no-comparable-modalities'
    && gapVerdict.claimable === true;

  // 不确定性门禁
  const ciNeg = A.auditSyntheticClaim({ ...baseClaim, claimedGain: 0.03, ci95: [-0.01, 0.06] }, {});
  const ciZero = A.auditSyntheticClaim({ ...baseClaim, claimedGain: 0.03, ci95: [0, 0.06] }, {});
  const ciMissing = A.auditSyntheticClaim({ ...baseClaim, ci95: undefined }, {});
  const ciShort = A.auditSyntheticClaim({ ...baseClaim, ci95: [0.01] }, {});
  const ciNaN = A.auditSyntheticClaim({ ...baseClaim, claimedGain: NaN }, {});
  const gainStr = A.auditSyntheticClaim({ ...baseClaim, claimedGain: '0.04' }, {});
  const noGain = A.auditSyntheticClaim({ ...baseClaim, claimedGain: undefined, ci95: undefined }, {});
  const gainZero = A.auditSyntheticClaim({ ...baseClaim, claimedGain: 0 }, {});
  const ciOk = ciNeg.claimable === false && same(ciNeg.reasons, ['gain-not-significant']) && g(ciNeg, 'uncertainty').reason === 'gain-not-significant'
    && ciZero.claimable === false && same(ciZero.reasons, ['gain-not-significant']) && ciMissing.claimable === false && same(ciMissing.reasons, ['gain-uncertain'])
    && ciShort.claimable === false && same(ciShort.reasons, ['gain-uncertain']) && ciNaN.claimable === false && same(ciNaN.reasons, ['gain-uncertain'])
    && gainStr.claimable === false && same(gainStr.reasons, ['gain-uncertain']) && noGain.claimable === true && gainZero.claimable === false && same(gainZero.reasons, ['gain-uncertain']);

  // 溯源门禁
  const noProv = A.auditSyntheticClaim({ ...baseClaim, training: { usedSynthetic: true } }, {});
  const noProvBlank = A.auditSyntheticClaim({ ...baseClaim, training: { usedSynthetic: true, sourceGeneratorId: '  ' } }, {});
  const noHash = A.auditSyntheticClaim({ ...baseClaim, training: { usedSynthetic: true, sourceGeneratorId: 'gen-x' } }, {});
  const noTrain = A.auditSyntheticClaim({ ...baseClaim, training: {} }, {});
  const noTrainUndef = A.auditSyntheticClaim({ ...baseClaim, training: undefined }, {});
  const provOk = noProv.claimable === false && same(noProv.reasons, ['missing-generator-provenance']) && g(noProv, 'provenance').reason === 'missing-generator-provenance'
    && noProvBlank.reasons.includes('missing-generator-provenance') && noHash.claimable === true && same(noHash.warnings, ['verification-caller-declared', 'missing-config-hash'])
    && noTrain.claimable === true && noTrainUndef.claimable === true && g(noTrain, 'provenance').detail.usedSynthetic === false;

  // 空声明/退化/组合
  const empty = A.auditSyntheticClaim({}, {});
  const emptyOk = empty.available === true && empty.claimable === false && empty.verdict === 'not-claimable' && same(empty.reasons, ['evaluation-not-real-data', 'real-data-unverified', 'evaluation-not-independent', 'domain-gap-unaudited'])
    && empty.gates[4].passed === true && empty.gates[5].passed === true && empty.claimId === null && empty.metric === null;
  const badOk = A.auditSyntheticClaim(null).reason === 'invalid-claim' && A.auditSyntheticClaim('x').reason === 'invalid-claim' && A.auditSyntheticClaim(5).reason === 'invalid-claim'
    && A.auditSyntheticClaim([]).reason === 'invalid-claim' && A.auditSyntheticClaim({}, null).available === true;
  const multi = A.auditSyntheticClaim({ ...baseClaim, claimedGain: 0.02, ci95: [-0.01, 0.04], training: { usedSynthetic: true }, domainGap: { acceptable: false, status: 'fail' }, evaluation: { kind: 'real', verifiedReal: false, independent: true, sourceGeneratorId: 'microx-avatar-sim' } }, {});
  const multiOk = multi.claimable === false && same(multi.reasons, ['real-data-unverified', 'domain-gap-too-large', 'gain-not-significant', 'missing-generator-provenance'])
    && multi.gates.filter((x) => x.passed).length === 2 && multi.gates[0].passed === true && multi.gates[2].passed === true;
  const ok = passOk && synOk && synOtherOk && kindUnkOk && kindAvatarOk && unverOk && indepOk && ovOk && leakOk && gapOk && ciOk && provOk && emptyOk && badOk && multiOk;
  check('防“合成自证”声明门禁：全通过 → claimable/real-data-claimable（6 门禁全过，告警 verification-caller-declared）；同源合成评测 → synthetic-only（reasons evaluated-on-synthetic-data/real-data-unverified/same-generator-evaluation）；异源合成仍 synthetic-only；kind 非 real/synthetic → not-claimable；未核验/非独立/受试者重叠/预处理泄漏/同源生成器/无域差/域差过大/不可用/CI 下界≤0/CI 缺失/CI 非数/claimedGain 非数/缺生成器溯源 各自单一 reason；缺 configHash 仅告警；无增益/未用合成 → 可 claim；空声明 4 项失败 + not-claimable；5 项组合失败顺序；invalid-claim 退化', ok,
    JSON.stringify({ passOk, synOk, synOtherOk, kindUnkOk, kindAvatarOk, unverOk, indepOk, ovOk, leakOk, gapOk, ciOk, provOk, emptyOk, badOk, multiOk }));
} catch (err) {
  check('声明门禁', false, String(err.stack || err));
}

// ---------------------------------------------------------------------------
// 7) 端到端 runAvatarAudit
// ---------------------------------------------------------------------------
try {
  const g = (r, id) => r.gates.find((x) => x.id === id);
  const realRef = A.simulateAvatarSignals({ seed: 7 });
  const claimIn = { claimId: 'demo', metric: 'brier', claimedGain: 0.02, ci95: [0.005, 0.04], evaluation: { kind: 'synthetic', sourceGeneratorId: 'other-gen', independent: false } };
  const realClone = clone(realRef.rows);
  const aud = A.runAvatarAudit({ real: realRef, claim: claimIn });
  const audOk = aud.available === true && aud.reason === null && aud.schema === 'microx-avatar-audit-report' && aud.syntheticOnly === true && aud.noAccuracyClaim === true && aud.evidenceLevel === 'synthetic_or_toolchain_only'
    && typeof aud.caveat === 'string' && aud.caveat.includes('ACC-02') && aud.manifest.configHash === '55cb9b3c' && aud.manifest.profileName === 'neutral' && aud.manifest.seed === 20261224
    && aud.synthetic.rowCount === 300 && aud.synthetic.summary.n === 300 && aud.synthetic.sample.length === 2 && same(aud.synthetic.sample[0], A.simulateAvatarSignals({}).rows[0])
    && same(aud.synthetic.channelMeans.face, [0.256743, 0.419308, 0.14564, 0.378657, 0.158184, 0.289113]) && same(aud.synthetic.channelMeans.behavior, [0.684874, 0.45108, 0.461393])
    && aud.gapAudited === true && aud.domainGap.available === true && aud.domainGap.status === 'pass' && aud.domainGap.overallLevel === 'low' && aud.domainGap.acceptable === true
    && aud.claimable === false && aud.verdict === 'synthetic-only' && same(aud.claimAudit.reasons, ['evaluated-on-synthetic-data', 'real-data-unverified', 'evaluation-not-independent'])
    && g(aud.claimAudit, 'provenance').passed === true && g(aud.claimAudit, 'provenance').detail.sourceGeneratorId === 'microx-avatar-sim' && aud.claimAudit.declared.sourceGeneratorId === 'microx-avatar-sim'
    && aud.claimAudit.declared.evaluationSourceGeneratorId === 'other-gen' && same(aud.claimAudit.warnings, []) && same(aud.warnings, [])
    && same(aud.options, { avatar: { archetype: 'neutral', seed: 20261224, profile: { name: 'neutral', expressiveness: 1, noiseScale: 1, latentNoiseScale: 1, missing: { face: 0, voice: 0, gaze: 0, behavior: 0 }, driftScale: 0 } }, gap: { alpha: 0.05, permutations: 49, maxSamples: 120, minSamples: 8, seed: 42, bandwidth: 'median' }, claimOptions: { requireDomainGap: true } })
    && same(realRef.rows, realClone) && isRoundtrip(aud) && same(aud, A.runAvatarAudit({ real: realRef, claim: claimIn }));

  // 无真实参照 → 域差不可用、real-sample-missing、默认同源合成评测 → synthetic-only
  const noReal = A.runAvatarAudit({ avatar: { samples: 80, seed: 3 } });
  const noRealOk = noReal.available && noReal.gapAudited === false && noReal.domainGap === null && noReal.verdict === 'synthetic-only' && noReal.claimable === false
    && same(noReal.claimAudit.reasons, ['evaluated-on-synthetic-data', 'real-data-unverified', 'same-generator-evaluation', 'domain-gap-unaudited']) && same(noReal.warnings, ['real-sample-missing'])
    && noReal.synthetic.rowCount === 80 && same(noReal.claimAudit.gates.map((x) => [x.id, x.passed, x.reason]), [['evaluation-real-data', false, 'evaluated-on-synthetic-data'], ['real-data-verified', false, 'real-data-unverified'], ['evaluation-independence', false, 'same-generator-evaluation'], ['domain-gap-audit', false, 'domain-gap-unaudited'], ['uncertainty', true, null], ['provenance', true, null]])
    && same(noReal.options.gap, null) && same(noReal.options.avatar.archetype, 'neutral') && noReal.options.avatar.seed === 3;

  // expressive 参照 → 域差 fail → domain-gap-too-large
  const expr = A.runAvatarAudit({ avatar: { samples: 150, seed: 1 }, real: A.simulateAvatarSignals({ samples: 150, seed: 2, archetype: 'expressive' }), claim: { claimId: 'expr', claimedGain: 0.05, ci95: [0.02, 0.08] } });
  const exprOk = expr.available && expr.domainGap.status === 'fail' && expr.domainGap.overallLevel === 'high' && expr.gapAudited === true && expr.claimable === false && expr.verdict === 'synthetic-only'
    && same(expr.claimAudit.reasons, ['evaluated-on-synthetic-data', 'real-data-unverified', 'same-generator-evaluation', 'domain-gap-too-large'])
    && expr.warnings.includes('domain-gap-unavailable') === false && expr.warnings.includes('synthetic-real-mean-shift') && expr.warnings.includes('overall-distribution-shift') && expr.warnings.includes('synthetic-real-distribution-shift')
    && g(expr.claimAudit, 'domain-gap-audit').reason === 'domain-gap-too-large' && same(expr.options.gap, { alpha: 0.05, permutations: 49, maxSamples: 120, minSamples: 8, seed: 42, bandwidth: 'median' });

  // 全通过 claim（调用方声明真实数据核验）→ real-data-claimable
  const passClaim = { claimId: 'ok', metric: 'brier', claimedGain: 0.04, ci95: [0.01, 0.07], training: { usedSynthetic: true, sourceGeneratorId: 'microx-avatar-sim', sourceConfigHash: '55cb9b3c' }, evaluation: { kind: 'real', verifiedReal: true, independent: true, sourceGeneratorId: 'real-cohort' }, domainGap: { acceptable: true, status: 'pass', overallLevel: 'low' } };
  const pass = A.runAvatarAudit({ avatar: { seed: 20261224 }, real: { rows: realRef.rows }, claim: passClaim, gap: { permutations: 49, seed: 42 } });
  const passOk = pass.available && pass.domainGap.status === 'pass' && pass.claimable === true && pass.verdict === 'real-data-claimable' && same(pass.claimAudit.reasons, []) && same(pass.warnings, ['verification-caller-declared'])
    && pass.claimAudit.gates.every((x) => x.passed === true) && pass.options.claimOptions.requireDomainGap === true && isRoundtrip(pass);

  // claimIn 自带 domainGap 优先；claimIn 自带 training/evaluation 覆盖默认
  const gapOverride = A.runAvatarAudit({ avatar: { samples: 60, seed: 3 }, real: A.simulateAvatarSignals({ samples: 60, seed: 4, archetype: 'expressive' }), claim: { claimId: 'ov', domainGap: { acceptable: true, status: 'pass' } } });
  const ovOk = gapOverride.domainGap.status === 'fail' && gapOverride.claimAudit.gates.find((x) => x.id === 'domain-gap-audit').passed === true && gapOverride.claimAudit.declared.evaluationKind === 'synthetic';
  const claimPassThrough = A.runAvatarAudit({ avatar: { samples: 60, seed: 3 }, real: A.simulateAvatarSignals({ samples: 60, seed: 4 }), claim: { claimId: 'pt', claimedGain: 0.03, ci95: [0.01, 0.05], training: { sourceGeneratorId: 'custom-gen', sourceConfigHash: 'abc' }, evaluation: { kind: 'real', verifiedReal: true, independent: true, sourceGeneratorId: 'cohort' }, domainGap: { acceptable: true } } });
  const ptOk = claimPassThrough.claimable === true && claimPassThrough.verdict === 'real-data-claimable' && claimPassThrough.claimAudit.declared.sourceGeneratorId === 'custom-gen' && g(claimPassThrough.claimAudit, 'provenance').passed === true;

  // null/非对象 opts、syntheticRows 直传、空/坏 syntheticRows、坏 real
  const nullAud = A.runAvatarAudit(null);
  const nullOk = nullAud.available === true && nullAud.gapAudited === false && nullAud.claimable === false && nullAud.verdict === 'synthetic-only' && same(nullAud.warnings, ['real-sample-missing']) && nullAud.synthetic.rowCount === 300 && same(nullAud.synthetic.summary.stateCounts, A.simulateAvatarSignals({}).stateCounts);
  const rowsDirect = A.simulateAvatarSignals({ samples: 25, seed: 9, archetype: 'fatigued' });
  const direct = A.runAvatarAudit({ syntheticRows: rowsDirect.rows, avatar: { seed: 9 } });
  const directOk = direct.available && direct.synthetic.rowCount === 25 && same(direct.synthetic.summary, A.summarizeAvatarSignals(rowsDirect.rows)) && direct.manifest.profileName === 'neutral' && direct.manifest.seed === 9 && direct.gapAudited === false;
  const synWrapped = A.runAvatarAudit({ syntheticRows: { rows: rowsDirect.rows } });
  const wrappedOk = synWrapped.available && synWrapped.synthetic.rowCount === 25 && synWrapped.manifest.configHash === '55cb9b3c';
  const synEmpty = A.runAvatarAudit({ syntheticRows: [] });
  const synBad = A.runAvatarAudit({ syntheticRows: [{ foo: 1 }] });
  const synBadObj = A.runAvatarAudit({ syntheticRows: 5 });
  const badRowsOk = synEmpty.available === false && synEmpty.reason === 'empty-synthetic-rows' && synBad.available === false && synBad.reason === 'no-valid-rows' && synBadObj.available === true && synBadObj.synthetic.rowCount === 300 && synBadObj.gapAudited === false;
  const realEmpty = A.runAvatarAudit({ avatar: { samples: 30, seed: 1 }, real: [] });
  const realBad = A.runAvatarAudit({ avatar: { samples: 30, seed: 1 }, real: [{ foo: 1 }] });
  const badRealOk = realEmpty.available === true && realEmpty.gapAudited === false && realEmpty.domainGap.available === false && realEmpty.domainGap.reason === 'empty-input' && realEmpty.warnings.includes('domain-gap-unavailable') && realEmpty.warnings.includes('domain-gap-empty-input')
    && realBad.available === true && realBad.gapAudited === false && realBad.domainGap.available === false && realBad.domainGap.reason === 'no-valid-rows' && realBad.warnings.includes('domain-gap-no-valid-rows')
    && realEmpty.claimAudit.reasons.includes('domain-gap-unavailable') && same(realEmpty.claimAudit.reasons, ['evaluated-on-synthetic-data', 'real-data-unverified', 'same-generator-evaluation', 'domain-gap-unavailable']) && realEmpty.verdict === 'synthetic-only'
    && same(realBad.claimAudit.reasons, ['evaluated-on-synthetic-data', 'real-data-unverified', 'same-generator-evaluation', 'domain-gap-unavailable']);
  const ok = audOk && noRealOk && exprOk && passOk && ovOk && ptOk && nullOk && directOk && wrappedOk && badRowsOk && badRealOk;
  check('端到端 runAvatarAudit：默认 + seed7 中性参照 → gap pass/low、centr...（合成 300 行摘要/信道均值、sample 2 行、manifest 55cb9b3c）、claim 透传（eval other-gen synthetic → synthetic-only，reasons 3 项，provenance 自动注入生成器 id）；无 real → gapAudited false/domainGap null/告警 real-sample-missing/4 项失败；expressive 参照 → gap fail/high、domain-gap-too-large、告警含 mean-shift/overall-distribution-shift；全通过 claim → real-data-claimable（告警 verification-caller-declared）；claim.domainGap 覆盖审计；claim 透传自定义生成器/评测；null opts → 默认 300 样本 + 告警；syntheticRows 直传/包装；空/坏 syntheticRows 退化；坏 real → available true 但 gap 不可用并告警 domain-gap-*；确定性/JSON 往返', ok,
    JSON.stringify({ audOk, noRealOk, exprOk, passOk, ovOk, ptOk, nullOk, directOk, wrappedOk, badRowsOk, badRealOk }));
} catch (err) {
  check('端到端 runAvatarAudit', false, String(err.stack || err));
}

// ---------------------------------------------------------------------------
// 8) Markdown 渲染 + CLI + 接线静态契约
// ---------------------------------------------------------------------------
try {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'microx-avatar-'));
  const W = (name, obj) => { const p = path.join(tmp, name); fs.writeFileSync(p, typeof obj === 'string' ? obj : JSON.stringify(obj), 'utf8'); return p; };
  const CLI = path.join(ROOT, 'scripts', 'avatar_eval.mjs');
  const run = (args) => spawnSync(process.execPath, [CLI, ...args], { cwd: ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  const runJson = (args) => {
    const r = run(args);
    let parsed = null;
    try { parsed = JSON.parse(r.stdout); } catch { parsed = null; }
    return { ...r, parsed };
  };
  const fileEqual = (r, outPath) => { try { return fs.readFileSync(outPath, 'utf8') === r.stdout; } catch { return false; } };

  // --- 正向：simulate（与模块逐值对照）+ --out
  const simOut = path.join(tmp, 'sim.json');
  const avatarArgs = { samples: 40, seed: 3, archetype: 'suppressed', stateDistribution: [0.3, 0.2, 0.2, 0.2, 0.1], noiseScale: 0.8, latentNoiseScale: 0.5, latentNoiseSd: 0.05, missingRate: 0.05, missing: { face: 0.1, voice: 0 }, driftScale: 0.1, avatarId: 'AV07' };
  const cs = runJson(['simulate', '--samples', '40', '--seed', '3', '--archetype', 'suppressed', '--state-distribution', '0.3,0.2,0.2,0.2,0.1', '--noise-scale', '0.8', '--latent-noise-scale', '0.5', '--latent-noise-sd', '0.05', '--missing-rate', '0.05', '--missing', 'face=0.1,voice=0', '--drift-scale', '0.1', '--avatar-id', 'AV07', '--out', simOut]);
  const expSim = A.simulateAvatarSignals(avatarArgs);
  const simCliOk = cs.status === 0 && cs.parsed && cs.parsed.available === true && cs.parsed.schema === 'microx-avatar-synthetic' && cs.parsed.tool === 'scripts/avatar_eval.mjs' && cs.parsed.appVersion === '1.0.0'
    && same(cs.parsed.rows, expSim.rows) && same(cs.parsed.manifest, expSim.manifest) && same(cs.parsed.summary, expSim.summary) && same(cs.parsed.stateCounts, expSim.stateCounts)
    && cs.parsed.n === 40 && cs.parsed.avatarId === undefined && cs.parsed.rows[0].avatarId === 'AV07' && expSim.options.archetype === 'suppressed'
    && expSim.options.missing.face === 0.2305 && expSim.options.missing.voice === 0.0975 && expSim.options.missing.gaze === 0.0975 && expSim.options.missing.behavior === 0.0975
    && same(cs.parsed.cliOptions, avatarArgs) && same(cs.parsed.source, { kind: 'synthetic' }) && fileEqual(cs, simOut) && /合成数字人信号/.test(cs.stderr) && CAV.test(cs.stderr) && /ACC-02/.test(cs.stderr);
  const csDef = runJson(['simulate']);
  const csDefOk = csDef.status === 0 && csDef.parsed && csDef.parsed.available === true && csDef.parsed.n === 120 && csDef.parsed.manifest.configHash === '55cb9b3c' && csDef.parsed.rows.length === 120
    && same(csDef.parsed.cliOptions, { samples: 120 }) && Object.values(csDef.parsed.stateCounts).reduce((a, b) => a + b, 0) === 120;
  // 生成文件供 gap/audit 使用：syn（默认 120 样本 seed=20261224）、realSame（120 样本 seed=7）、realExpr（expressive seed=7）
  const simFile = csDef.parsed;
  const realFile = W('real-same.json', runJson(['simulate', '--samples', '120', '--seed', '7']).parsed);
  const realExprFile = W('real-expr.json', runJson(['simulate', '--samples', '120', '--seed', '7', '--archetype', 'expressive']).parsed);
  const synFile = W('syn.json', simFile);

  // --- 正向：probe
  const probeOut = path.join(tmp, 'probe.json');
  const cp = runJson(['probe', '--latent', 'valence', '--levels', '-1,0,1', '--out', probeOut]);
  const expProbe = A.avatarCounterfactualProbe({ latent: 'valence', levels: [-1, 0, 1], expressiveness: 1 });
  const probeCliOk = cp.status === 0 && cp.parsed && cp.parsed.available === true && cp.parsed.schema === 'microx-avatar-counterfactual' && same(cp.parsed.levels, expProbe.levels) && same(cp.parsed.baseline, expProbe.baseline)
    && cp.parsed.latent === 'valence' && same(cp.parsed.cliOptions, { latent: 'valence', levels: [-1, 0, 1], baseState: 'calm', expressiveness: 1 }) && same(cp.parsed.source, { kind: 'parameters' })
    && fileEqual(cp, probeOut) && /反事实探针/.test(cp.stderr) && CAV.test(cp.stderr);
  const cp2 = runJson(['probe', '--latent', 'load', '--archetype', 'calm', '--expressiveness', '1.25']);
  const expProbe2 = A.avatarCounterfactualProbe({ latent: 'load', levels: [0, 0.5, 1], base: D.statePrototypes.calm, expressiveness: 1.25 });
  const probeCliOk2 = cp2.status === 0 && cp2.parsed && cp2.parsed.available === true && same(cp2.parsed.levels, expProbe2.levels) && same(cp2.parsed.cliOptions, { latent: 'load', levels: null, baseState: 'calm', expressiveness: 1.25 });
  const cp3 = runJson(['probe', '--latent', 'suppression', '--archetype', 'suppressed']);
  const expProbe3 = A.avatarCounterfactualProbe({ latent: 'suppression', levels: [0, 0.5, 1], base: D.statePrototypes.suppressed, expressiveness: 1 });
  const probeCliOk3 = cp3.status === 0 && cp3.parsed && cp3.parsed.available === true && same(cp3.parsed.levels, expProbe3.levels) && cp3.parsed.cliOptions.baseState === 'suppressed' && cp3.parsed.expressiveness === 1
    && same(cp3.parsed.baseLatents, D.statePrototypes.suppressed);

  // --- 正向：gap（与模块逐值对照）
  const gapOut = path.join(tmp, 'gap.json');
  const gapArgs = ['gap', synFile, realExprFile, '--alpha', '0.05', '--permutations', '99', '--min-samples', '8', '--max-samples', '100', '--gap-seed', '7', '--out', gapOut];
  const cg = runJson(gapArgs);
  const expGap = A.auditDomainGap(simFile.rows, JSON.parse(fs.readFileSync(realExprFile, 'utf8')).rows, { alpha: 0.05, permutations: 99, minSamples: 8, maxSamples: 100, seed: 7 });
  const gapCliOk = cg.status === 0 && cg.parsed && cg.parsed.available === true && cg.parsed.schema === 'microx-avatar-domain-gap' && same(cg.parsed.modalities, expGap.modalities) && same(cg.parsed.overallMmd, expGap.overallMmd)
    && same(cg.parsed.labelShift, expGap.labelShift) && same(cg.parsed.missingness, expGap.missingness) && same(cg.parsed.excludedModalities, expGap.excludedModalities) && same(cg.parsed.warnings, expGap.warnings)
    && same(cg.parsed.options, expGap.options) && same(cg.parsed.thresholds, expGap.thresholds) && cg.parsed.status === expGap.status && cg.parsed.overallLevel === expGap.overallLevel
    && cg.parsed.maxSmd === expGap.maxSmd && cg.parsed.maxKs === expGap.maxKs && cg.parsed.maxLogVarRatio === expGap.maxLogVarRatio && cg.parsed.dominantModality === expGap.dominantModality && cg.parsed.dominantFeature === expGap.dominantFeature
    && expGap.status === 'fail' && expGap.warnings.includes('synthetic-real-mean-shift') && same(cg.parsed.cliOptions, { alpha: 0.05, permutations: 99, minSamples: 8, maxSamples: 100, seed: 7 })
    && same(cg.parsed.source, { kind: 'file', synthetic: synFile, real: realExprFile }) && fileEqual(cg, gapOut) && /域差审计/.test(cg.stderr) && CAV.test(cg.stderr);
  const cgSame = runJson(['gap', synFile, realFile]);
  const expGapSame = A.auditDomainGap(simFile.rows, JSON.parse(fs.readFileSync(realFile, 'utf8')).rows, {});
  const gapCliOk2 = cgSame.status === 0 && cgSame.parsed && cgSame.parsed.available === true && cgSame.parsed.status === 'pass' && cgSame.parsed.overallLevel === 'low' && cgSame.parsed.acceptable === true
    && same(cgSame.parsed.overallMmd, expGapSame.overallMmd) && same(cgSame.parsed.cliOptions, {}) && same(cgSame.parsed.source, { kind: 'file', synthetic: synFile, real: realFile });

  // --- 正向：claim
  const claimPassFile = W('claim-pass.json', { claimId: 'cli-pass', metric: 'brier', claimedGain: 0.04, ci95: [0.01, 0.07], training: { usedSynthetic: true, sourceGeneratorId: 'microx-avatar-sim', sourceConfigHash: '55cb9b3c' }, evaluation: { kind: 'real', verifiedReal: true, independent: true, sourceGeneratorId: 'cohort' }, domainGap: { acceptable: true, status: 'pass', overallLevel: 'low' } });
  const claimOut = path.join(tmp, 'claim.json');
  const cc = runJson(['claim', claimPassFile, '--out', claimOut]);
  const expClaim = A.auditSyntheticClaim(JSON.parse(fs.readFileSync(claimPassFile, 'utf8')), {});
  const claimCliOk = cc.status === 0 && cc.parsed && cc.parsed.available === true && cc.parsed.schema === 'microx-avatar-claim-audit' && cc.parsed.claimable === true && cc.parsed.verdict === 'real-data-claimable'
    && same(cc.parsed.gates, expClaim.gates) && same(cc.parsed.reasons, []) && same(cc.parsed.warnings, ['verification-caller-declared']) && cc.parsed.claimId === 'cli-pass' && cc.parsed.metric === 'brier'
    && same(cc.parsed.cliOptions, {}) && same(cc.parsed.source, { kind: 'file', file: claimPassFile }) && fileEqual(cc, claimOut) && /声明门禁/.test(cc.stderr) && /claimable=true/.test(cc.stderr) && CAV.test(cc.stderr);
  const claimSynFile = W('claim-syn.json', { claimId: 'cli-syn', claimedGain: 0.03, ci95: [0.01, 0.05], training: { usedSynthetic: true, sourceGeneratorId: 'microx-avatar-sim' }, evaluation: { kind: 'synthetic', sourceGeneratorId: 'microx-avatar-sim', independent: false }, domainGap: { acceptable: true } });
  const ccSyn = runJson(['claim', claimSynFile]);
  const claimCliOk2 = ccSyn.status === 0 && ccSyn.parsed && ccSyn.parsed.available === true && ccSyn.parsed.claimable === false && ccSyn.parsed.verdict === 'synthetic-only'
    && same(ccSyn.parsed.reasons, ['evaluated-on-synthetic-data', 'real-data-unverified', 'same-generator-evaluation']) && ccSyn.parsed.warnings.includes('missing-config-hash') && /claimable=false/.test(ccSyn.stderr);

  // --- 正向：audit + report
  const auditOut = path.join(tmp, 'audit.json');
  const ca = runJson(['audit', realFile, '--samples', '120', '--seed', '20261224', '--archetype', 'neutral', '--claim-file', claimPassFile, '--permutations', '49', '--gap-seed', '42', '--out', auditOut]);
  const expAudit = A.runAvatarAudit({ avatar: { samples: 120, seed: 20261224, archetype: 'neutral' }, real: JSON.parse(fs.readFileSync(realFile, 'utf8')).rows, claim: JSON.parse(fs.readFileSync(claimPassFile, 'utf8')), gap: { permutations: 49, seed: 42 } });
  const auditCliOk = ca.status === 0 && ca.parsed && ca.parsed.available === true && ca.parsed.schema === 'microx-avatar-audit-report' && same(ca.parsed.manifest, expAudit.manifest) && same(ca.parsed.claimAudit, expAudit.claimAudit)
    && same(ca.parsed.domainGap.modalities, expAudit.domainGap.modalities) && same(ca.parsed.domainGap.overallMmd, expAudit.domainGap.overallMmd) && same(ca.parsed.domainGap.options, expAudit.domainGap.options)
    && ca.parsed.gapAudited === true && ca.parsed.domainGap.status === expAudit.domainGap.status && ca.parsed.claimable === true && ca.parsed.verdict === 'real-data-claimable'
    && same(ca.parsed.warnings, expAudit.warnings) && same(ca.parsed.cliOptions, { avatar: { samples: 120, seed: 20261224, archetype: 'neutral' }, gap: { permutations: 49, seed: 42 }, claimFile: claimPassFile })
    && same(ca.parsed.source, { kind: 'synthetic', realFile, claimFile: claimPassFile }) && fileEqual(ca, auditOut) && /端到端数字人与域差审计/.test(ca.stderr) && /claimable=true/.test(ca.stderr) && CAV.test(ca.stderr)
    && ca.parsed.synthetic.rowCount === 120 && ca.parsed.synthetic.sample.length === 2;
  const caNoReal = runJson(['audit', '--samples', '40', '--seed', '3']);
  const auditCliOk2 = caNoReal.status === 0 && caNoReal.parsed && caNoReal.parsed.available === true && caNoReal.parsed.gapAudited === false && caNoReal.parsed.domainGap === null && caNoReal.parsed.verdict === 'synthetic-only'
    && caNoReal.parsed.claimable === false && same(caNoReal.parsed.warnings, ['real-sample-missing']) && caNoReal.parsed.claimAudit.reasons.includes('domain-gap-unaudited')
    && same(caNoReal.parsed.source, { kind: 'synthetic', realFile: null, claimFile: null }) && same(caNoReal.parsed.cliOptions, { avatar: { samples: 40, seed: 3 }, gap: {}, claimFile: null }) && /gapAudited=false/.test(caNoReal.stderr);
  const caExpr = runJson(['audit', realExprFile, '--samples', '120', '--seed', '20261224', '--permutations', '49']);
  const auditCliOk3 = caExpr.status === 0 && caExpr.parsed && caExpr.parsed.available === true && caExpr.parsed.gapAudited === true && caExpr.parsed.domainGap.status === 'fail' && caExpr.parsed.domainGap.overallLevel === 'high'
    && caExpr.parsed.claimable === false && caExpr.parsed.verdict === 'synthetic-only' && caExpr.parsed.claimAudit.reasons.includes('domain-gap-too-large') && caExpr.parsed.warnings.includes('overall-distribution-shift') && /gapAudited=true/.test(caExpr.stderr);
  // report：渲染 audit 文件
  const reportOut = path.join(tmp, 'report.json');
  const cr = runJson(['report', auditOut, '--out', reportOut]);
  const expMd = A.renderAvatarAuditReport(JSON.parse(fs.readFileSync(auditOut, 'utf8')));
  const mdOfAudit = A.renderAvatarAuditReport(expAudit);
  const reportCliOk = cr.status === 0 && cr.parsed && cr.parsed.available === true && cr.parsed.schema === 'microx-avatar-audit-markdown' && cr.parsed.markdown === expMd.markdown && cr.parsed.markdown === mdOfAudit.markdown
    && same(cr.parsed.lines, expMd.lines) && /^# 数字人与域差审计报告/.test(cr.parsed.markdown) && cr.parsed.markdown.includes('| 模态 | 维度 | n(合成/真实) | 缺失率(合成/真实) | max|SMD| | max|logVarRatio| | maxKS | MMD² | MMD p | 级别 |')
    && cr.parsed.markdown.includes('## 生成器指纹') && cr.parsed.markdown.includes('## 合成-真实域差审计') && cr.parsed.markdown.includes('## 防“合成自证”声明门禁') && cr.parsed.markdown.includes('| evaluation-real-data | 是 | — |') && cr.parsed.markdown.includes('## 综合结论')
    && cr.parsed.markdown.includes('claimable=true；verdict=real-data-claimable') && ca.parsed.caveat.trim().length > 0 && cr.parsed.markdown.includes('claimable=true；verdict=real-data-claimable')
    && ca.parsed.caveat.trim().length > 0 && cr.parsed.markdown.includes('不代表真实人类行为') && same(cr.parsed.cliOptions, {}) && same(cr.parsed.source, { kind: 'file', file: auditOut }) && fileEqual(cr, reportOut) && /审计报告渲染/.test(cr.stderr) && CAV.test(cr.stderr);
  // 直接调用 render：audit / gap / claim 三种 schema 的结构、lines.join、确定性、无效输入
  const auditRendered = A.renderAvatarAuditReport(expAudit);
  const gapRendered = A.renderAvatarAuditReport(expGap);
  const claimRendered = A.renderAvatarAuditReport(expClaim);
  const renderOk = auditRendered.available && auditRendered.schema === 'microx-avatar-audit-markdown' && auditRendered.markdown === auditRendered.lines.join('\n') && auditRendered.lines[0] === '# 数字人与域差审计报告'
    && auditRendered.lines.length === 44 && auditRendered.markdown.includes('- generatorId: microx-avatar-sim（version 1.0，rules rules-1）') && auditRendered.markdown.includes('- configHash: 55cb9b3c；rulesHash: 2c98ecf1；archetype: neutral；seed: 20261224')
    && auditRendered.markdown.includes('- 状态：不可用') === false && auditRendered.markdown.includes('## 生成器指纹') && auditRendered.markdown.includes('| 门禁 | 通过 | 原因 |')
    && gapRendered.available && gapRendered.markdown === gapRendered.lines.join('\n') && gapRendered.lines.length === 21 && gapRendered.markdown.startsWith('# 数字人与域差审计报告') && gapRendered.markdown.includes('## 合成-真实域差审计') && !gapRendered.markdown.includes('## 防“合成自证”声明门禁')
    && claimRendered.available && claimRendered.markdown === claimRendered.lines.join('\n') && claimRendered.lines.length === 20 && claimRendered.markdown.includes('## 防“合成自证”声明门禁') && !claimRendered.markdown.includes('| 模态 |')
    && same(A.renderAvatarAuditReport(expAudit), auditRendered) && isRoundtrip(auditRendered) && isRoundtrip(expAudit) && isRoundtrip(expGap) && isRoundtrip(expClaim)
    && A.renderAvatarAuditReport(null).reason === 'invalid-report' && A.renderAvatarAuditReport({ schema: 'x' }).reason === 'invalid-report'
    && A.renderAvatarAuditReport(null).available === false && A.renderAvatarAuditReport({ foo: 1 }).markdown === undefined;

  // --- 退化（exit 0 + available:false / 告警 + stderr 明示）---
  const fEmpty = W('empty.json', '[]');
  const fBad = W('bad.json', '{broken');
  const fStr = W('string.json', '"hi"');
  const fArr = W('array.json', '[1, 2, 3]');
  const fNoRows = W('no-rows.json', { foo: 1 });
  const fBadRows = W('bad-rows.json', [{ foo: 1 }]);
  const fClaimNull = W('claim-null.json', 'null');
  const fClaimEmpty = W('claim-empty.json', '{}');
  const fClaimArr = W('claim-arr.json', '[1]');
  const fNoSchema = W('noschema.json', { foo: 1 });
  const dGap = runJson(['gap', synFile, realFile, '--min-samples', '999', '--out', path.join(tmp, 'dgap.json')]);
  const dGapOk = dGap.status === 0 && dGap.parsed && dGap.parsed.available === false && dGap.parsed.reason === 'no-comparable-modalities' && dGap.parsed.excludedModalities.length === 4
    && dGap.parsed.modalities === undefined && /不可用/.test(dGap.stderr) && fileEqual(dGap, path.join(tmp, 'dgap.json'));
  const dClaim = runJson(['claim', fClaimEmpty]);
  const dClaimOk = dClaim.status === 0 && dClaim.parsed && dClaim.parsed.available === true && dClaim.parsed.claimable === false && dClaim.parsed.verdict === 'not-claimable'
    && same(dClaim.parsed.reasons, ['evaluation-not-real-data', 'real-data-unverified', 'evaluation-not-independent', 'domain-gap-unaudited']) && /claimable=false/.test(dClaim.stderr);
  const dAudit = runJson(['audit', realFile, '--samples', '60', '--seed', '3', '--min-samples', '999']);
  const dAuditOk = dAudit.status === 0 && dAudit.parsed && dAudit.parsed.available === true && dAudit.parsed.gapAudited === false && dAudit.parsed.domainGap && dAudit.parsed.domainGap.available === false
    && dAudit.parsed.domainGap.reason === 'no-comparable-modalities' && dAudit.parsed.warnings.includes('domain-gap-unavailable') && dAudit.parsed.warnings.includes('domain-gap-no-comparable-modalities')
    && dAudit.parsed.claimAudit.reasons.includes('domain-gap-unavailable') && /gapAudited=false/.test(dAudit.stderr) && /不可用：no-comparable-modalities/.test(dAudit.stderr);
  const dBadReal = runJson(['audit', fBadRows, '--samples', '30', '--seed', '1']);
  const dBadRealOk = dBadReal.status === 0 && dBadReal.parsed && dBadReal.parsed.available === true && dBadReal.parsed.gapAudited === false && dBadReal.parsed.domainGap.available === false && dBadReal.parsed.domainGap.reason === 'no-valid-rows'
    && dBadReal.parsed.warnings.includes('domain-gap-no-valid-rows') && dBadReal.parsed.claimable === false;
  const dAuditNoClaim = runJson(['audit', realFile, '--samples', '60', '--seed', '3']);
  const dAuditNoClaimOk = dAuditNoClaim.status === 0 && dAuditNoClaim.parsed && dAuditNoClaim.parsed.available === true && dAuditNoClaim.parsed.gapAudited === true && ['pass', 'review'].includes(dAuditNoClaim.parsed.domainGap.status)
    && dAuditNoClaim.parsed.claimable === false && dAuditNoClaim.parsed.verdict === 'synthetic-only' && dAuditNoClaim.parsed.claimAudit.reasons.includes('evaluated-on-synthetic-data') && dAuditNoClaim.parsed.claimAudit.reasons.includes('same-generator-evaluation');
  const degenOk = dGapOk && dClaimOk && dAuditOk && dBadRealOk && dAuditNoClaimOk;

  // --- 非法输入（exit 2 / stdout 严格为空 / stderr 含用法）---
  const invalidCases = [
    ['无参数', []], ['未知子命令', ['bogus']], ['未知参数', ['simulate', '--nope']], ['重复指定 --seed', ['simulate', '--seed', '1', '--seed', '2']],
    ['缺失参数值 --seed', ['simulate', '--seed']], ['空参数值 --seed', ['simulate', '--seed', '']], ['--out 后接 flag', ['simulate', '--out', '--seed']],
    ['simulate 不支持 --alpha', ['simulate', '--alpha', '0.05']], ['simulate 位置参数', ['simulate', 'x']],
    ['--samples 0', ['simulate', '--samples', '0']], ['--samples 2001', ['simulate', '--samples', '2001']], ['--samples abc', ['simulate', '--samples', 'abc']],
    ['--seed 超范围', ['simulate', '--seed', '99999999999']], ['--seed abc', ['simulate', '--seed', 'abc']], ['--archetype magic', ['simulate', '--archetype', 'magic']],
    ['--state-distribution 2 项', ['simulate', '--state-distribution', '1,2']], ['--state-distribution 负数', ['simulate', '--state-distribution', '-1,1,1,1,1']],
    ['--state-distribution 全零', ['simulate', '--state-distribution', '0,0,0,0,0']], ['--state-distribution 非数', ['simulate', '--state-distribution', 'a,b,c,d,e']],
    ['--noise-scale 3.1', ['simulate', '--noise-scale', '3.1']], ['--noise-scale -0.1', ['simulate', '--noise-scale', '-0.1']], ['--latent-noise-scale -0.1', ['simulate', '--latent-noise-scale', '-0.1']],
    ['--latent-noise-scale 2.1', ['simulate', '--latent-noise-scale', '2.1']], ['--latent-noise-sd 0.6', ['simulate', '--latent-noise-sd', '0.6']], ['--missing-rate 0.9', ['simulate', '--missing-rate', '0.9']],
    ['--missing-rate abc', ['simulate', '--missing-rate', 'abc']], ['--missing face=1', ['simulate', '--missing', 'face=1']], ['--missing face=-0.1', ['simulate', '--missing', 'face=-0.1']],
    ['--missing nose=0.1', ['simulate', '--missing', 'nose=0.1']], ['--missing 重复', ['simulate', '--missing', 'face=0.1,face=0.2']], ['--missing 无等号', ['simulate', '--missing', 'face']],
    ['--missing 空项', ['simulate', '--missing', 'face=0.1,']], ['--drift-scale 1.1', ['simulate', '--drift-scale', '1.1']], ['--drift-scale abc', ['simulate', '--drift-scale', 'x']],
    ['--avatar-id 空白', ['simulate', '--avatar-id', '   ']],
    ['probe 位置参数', ['probe', 'x']], ['probe 未知参数', ['probe', '--nope']], ['probe --latent magic', ['probe', '--latent', 'magic']],
    ['probe --levels 越界 -2', ['probe', '--levels', '-2,0']], ['probe --levels 越界 2', ['probe', '--latent', 'load', '--levels', '0.5,2']],
    ['probe --levels 非数', ['probe', '--levels', 'a,b']], ['probe --levels 空', ['probe', '--levels', '']], ['probe --archetype expressive 非法', ['probe', '--archetype', 'expressive']],
    ['probe --expressiveness 0.1', ['probe', '--expressiveness', '0.1']], ['probe --expressiveness 3', ['probe', '--expressiveness', '3']], ['probe --expressiveness abc', ['probe', '--expressiveness', 'x']],
    ['gap 无位置参数', ['gap']], ['gap 1 个位置参数', ['gap', synFile]], ['gap 3 个位置参数', ['gap', synFile, realFile, synFile]],
    ['gap 文件不存在', ['gap', path.join(tmp, 'missing.json'), realFile]], ['gap JSON 语法错误', ['gap', fBad, realFile]], ['gap 根类型错误', ['gap', fStr, realFile]],
    ['gap 对象无 rows', ['gap', fNoRows, realFile]], ['gap 空数组', ['gap', fEmpty, realFile]], ['gap 真实集空数组', ['gap', synFile, fEmpty]],
    ['gap --alpha 0', ['gap', synFile, realFile, '--alpha', '0']], ['gap --alpha 0.6', ['gap', synFile, realFile, '--alpha', '0.6']], ['gap --alpha abc', ['gap', synFile, realFile, '--alpha', 'x']],
    ['gap --permutations 8', ['gap', synFile, realFile, '--permutations', '8']], ['gap --permutations 2000', ['gap', synFile, realFile, '--permutations', '2000']],
    ['gap --min-samples 3', ['gap', synFile, realFile, '--min-samples', '3']], ['gap --max-samples 3', ['gap', synFile, realFile, '--max-samples', '3']],
    ['gap --gap-seed 超范围', ['gap', synFile, realFile, '--gap-seed', '99999999999']], ['gap --bandwidth 0', ['gap', synFile, realFile, '--bandwidth', '0']], ['gap 不支持 --nope', ['gap', synFile, realFile, '--nope']],
    ['claim 无位置参数', ['claim']], ['claim 2 个位置参数', ['claim', claimPassFile, claimPassFile]], ['claim 文件不存在', ['claim', path.join(tmp, 'missing.json')]],
    ['claim JSON 语法错误', ['claim', fBad]], ['claim 根类型错误 字符串', ['claim', fStr]], ['claim 根类型错误 数组', ['claim', fClaimArr]], ['claim 根类型 null', ['claim', fClaimNull]],
    ['claim 不支持 --nope', ['claim', claimPassFile, '--nope']],
    ['audit 2 个位置参数', ['audit', synFile, realFile]], ['audit 文件不存在', ['audit', path.join(tmp, 'missing.json')]], ['audit JSON 语法错误', ['audit', fBad]],
    ['audit 根类型错误', ['audit', fStr]], ['audit 空数组', ['audit', fEmpty]], ['audit --samples 0', ['audit', '--samples', '0']], ['audit --archetype magic', ['audit', '--archetype', 'magic']],
    ['audit --claim-file 语法错误', ['audit', '--claim-file', fBad]], ['audit --claim-file 数组', ['audit', '--claim-file', fClaimArr]], ['audit --claim-file 不存在', ['audit', '--claim-file', path.join(tmp, 'missing.json')]],
    ['audit --missing 非法', ['audit', '--missing', 'bad']], ['audit --alpha 0', ['audit', '--alpha', '0']], ['audit 不支持 --nope', ['audit', '--nope']],
    ['report 无位置参数', ['report']], ['report 2 个位置参数', ['report', auditOut, auditOut]], ['report 文件不存在', ['report', path.join(tmp, 'missing.json')]],
    ['report JSON 语法错误', ['report', fBad]], ['report 根类型错误', ['report', fStr]], ['report 无 schema 对象', ['report', fNoSchema]], ['report 声明文件无 schema', ['report', claimPassFile]],
    ['report 空数组', ['report', fEmpty]], ['report 不支持 --nope', ['report', auditOut, '--nope']],
    ['simulate 写失败 --out 目录', ['simulate', '--out', tmp]], ['probe 写失败 --out 目录', ['probe', '--out', tmp]], ['gap 写失败 --out 目录', ['gap', synFile, realFile, '--out', tmp]],
    ['claim 写失败 --out 目录', ['claim', claimPassFile, '--out', tmp]], ['audit 写失败 --out 目录', ['audit', '--samples', '20', '--out', tmp]], ['report 写失败 --out 目录', ['report', auditOut, '--out', tmp]],
  ];
  const failedInvalid = [];
  for (const [label, args] of invalidCases) {
    const r = run(args);
    if (!(r.status === 2 && r.stdout === '' && /用法/.test(r.stderr))) failedInvalid.push({ label, status: r.status, stdoutLen: r.stdout.length, stderr: r.stderr.slice(0, 100) });
  }
  const invalidOk = failedInvalid.length === 0;
  const h1 = run(['--help']); const h2 = run(['-h']); const h3 = run(['gap', '--help']); const h4 = run(['audit', '--help']);
  const helpOk = h1.status === 0 && /用法：node scripts\/avatar_eval\.mjs/.test(h1.stdout) && h1.stderr === '' && h2.status === 0 && h2.stdout === h1.stdout && h3.status === 0 && h3.stdout === h1.stdout && h4.status === 0 && h4.stdout === h1.stdout;

  // --- 接线静态契约 ---
  const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
  const idx = read('assets/js/index.js');
  const core = await import('../assets/js/index.js');
  const coreOk = idx.includes("from './avatar-audit.js'") && SYMBOLS.every((s) => idx.includes(s) && core[s] === A[s]) && Object.keys(core).length >= 281 && Object.isFrozen(A.AVATAR_DEFAULTS);
  const sw = read('sw.js');
  const swOk = sw.includes("'./assets/js/avatar-audit.js'") && sw.indexOf("'./assets/js/avatar-audit.js'") < sw.indexOf("'./assets/js/calibration-drift.js'");
  const pkg = JSON.parse(read('package.json'));
  const runAllTxt = read('tests/run-all.mjs');
  const ciTxt = read('.github/workflows/ci.yml');
  const ciCovTxt = read('tests/ci_coverage.mjs');
  const coreApiTxt = read('tests/core_api.mjs');
  const apiDoc = read('docs/API.md');
  const wiringOk = pkg.scripts['avatar:eval'] === 'node scripts/avatar_eval.mjs'
    && runAllTxt.includes("await runNode('avatar_tools.mjs')") && runAllTxt.includes("summary.push(['avatar_tools.mjs'")
    && ciTxt.includes('node tests/avatar_tools.mjs') && ciTxt.includes('Digital human generator & synthetic-to-real domain gap audit tools (Node only)')
    && ciCovTxt.includes("'avatar:eval': 'node scripts/avatar_eval.mjs'") && ciCovTxt.includes('avatar_tools.mjs')
    && coreApiTxt.includes("'AVATAR_DEFAULTS'") && coreApiTxt.includes("'renderAvatarAuditReport'")
    && apiDoc.includes('`assets/js/avatar-audit.js`') && apiDoc.includes('数字人生成器与合成-真实域差审计引擎') && apiDoc.includes('AVATAR_DEFAULTS') && apiDoc.includes('ACC-02')
    && apiDoc.includes('数字人生成器与域差审计 CLI') && SYMBOLS.every((s) => apiDoc.includes(s));
  const moduleSrc = read('assets/js/avatar-audit.js');
  const pureOk = !/document\.|window\.|localStorage|indexedDB/.test(moduleSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, ''));
  const cliSrc = read('scripts/avatar_eval.mjs');
  const cliStaticOk = cliSrc.includes('数字人生成器与合成-真实域差审计') && cliSrc.includes('ACC-02') && cliSrc.includes('--help/-h') && cliSrc.includes('process.exit(2)');

  const ok = simCliOk && csDefOk && probeCliOk && probeCliOk2 && probeCliOk3 && gapCliOk && gapCliOk2 && claimCliOk && claimCliOk2 && auditCliOk && auditCliOk2 && auditCliOk3
    && reportCliOk && renderOk && degenOk && invalidOk && helpOk && coreOk && swOk && wiringOk && pureOk && cliStaticOk;
  check(`Markdown 渲染 + CLI 六子命令（simulate/probe/gap/claim/audit/report 正向与模块逐值对照 + --out 逐字节一致 + 退化/告警 5 类 + ${invalidCases.length} 类非法 exit 2 且 stdout 为空 + --help/-h）+ 接线静态契约（index.js 13 符号/≥281 导出、sw.js 预缓存、package.json avatar:eval、run-all、ci.yml、ci_coverage、core_api、docs/API 模块行与 CLI 节、无 DOM 依赖）`, ok,
    JSON.stringify({ simCliOk, csDefOk, probeCliOk, probeCliOk2, probeCliOk3, gapCliOk, gapCliOk2, claimCliOk, claimCliOk2, auditCliOk, auditCliOk2, auditCliOk3, reportCliOk, renderOk, degenOk, helpOk, invalidOk, invalidCount: invalidCases.length, failedInvalid: failedInvalid.slice(0, 8), coreOk, swOk, wiringOk, pureOk, coreCount: Object.keys(core).length }));
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
} catch (err) {
  check('Markdown 渲染 + CLI + 接线静态契约', false, String(err.stack || err));
}

console.log('\n===== 数字人生成器与合成-真实域差审计引擎回归（候选批次 99 / 第九十九批） =====');
let pass = 0;
for (const c of checks) {
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : '  → ' + c.detail}`);
  if (c.ok) pass += 1;
}
console.log(`\n结果：${pass}/${checks.length} ${pass === checks.length ? 'ALL PASS' : 'FAILED'}`);
process.exit(pass === checks.length ? 0 : 1);