/**
 * scripts/mutation_test.mjs — 核心模块变异测试门禁（批次 80，路线图批次 80）
 *
 * 目的：证明测试套件能抓住核心逻辑被改错（测试覆盖率 ≠ 有效检错）。
 * 做法（零 npm 依赖）：
 *   - 在系统临时目录复制项目子集（assets/ tests/ scripts/ models/ package.json，跳过 >3MB 大文件与 deploy/vendor 等）；
 *   - 对目标文件生成确定性变异体：显式高价值变异 + 自动算子（if/三元比较符翻转、小数常量 ±15~18%、Math.max↔Math.min）；
 *   - 每个变异体：写回临时副本 → `node --check` 校验语法（语法非法计 invalid 并排除出分数）→ 依次运行该目标配置的 Node 回归测试；
 *     任一测试退出非 0 或超时即 killed；全部通过 = survived（测试盲区）；最后恢复原文件；
 *   - 先跑一遍基线（原版测试必须全绿，否则退出 2）；输出 `microx-mutation-report` JSON（--out 与 stdout 一致），
 *     按 killed/(total-invalid) 计算变异分数并与 --min-score 比较；达标退出 0，未达标退出 1，参数/基线/内部错误退出 2。
 * 用法：
 *   node scripts/mutation_test.mjs [--quick | --full] [--file <rel>]... [--max-per-file N] [--min-score 0.8]
 *     [--out report.json] [--no-baseline] [--keep] [--help]
 *   默认 --quick：每个目标文件取前 1 个变异体（优先显式高价值变异）以控制 CI 时间；
 *   --full 或 --max-per-file N：运行全部/前 N 个变异体（完整基线本地手动运行，记录在文档；不默认阻塞 CI）。
 *   第一百零二批：full 默认门槛收紧为 0.85（锁定长期目标；quick 仍 0.8）；目标 14→31（新增 17 个纯函数模块）；
 *   第一百零四批：目标 31→41（再补 acc02-readiness/au/spotting/delegate/errors/plugins/emotion-validation/subject/raw-store/schema 10 个模块，30 个显式变异）；
 *   新增目标仅启用显式高价值变异 explicitOnly，避免自动变异噪声；完整基线见 docs/精度与读心能力路线图.md 与 CHANGELOG。
 * 说明：变异体仅用于检验测试有效性，不代表真实数据准确率；完整基线见 docs/精度与读心能力路线图.md 与 CHANGELOG。
 */
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_VERSION } from '../assets/js/version.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const USAGE = [
  '用法：node scripts/mutation_test.mjs [选项]',
  '  --quick                仅每个目标文件运行 1 个变异体（默认；优先显式高价值变异，用于 CI 门禁）',
  '  --full                 运行全部候选变异体（本地手动基线；较慢）',
  '  --max-per-file N       每个目标文件最多运行 N 个候选变异体（覆盖 --quick/--full）',
  '  --file <rel>           仅运行指定目标文件（可重复；如 assets/js/temporal.js）',
  '  --min-score X          变异分数门槛 (0,1]（默认 quick=0.8；full=0.85 锁定长期目标；killed/(total-invalid)）',
  '  --out report.json      写出报告（stdout 仍输出同一 JSON）',
  '  --no-baseline          跳过原版基线测试（不建议；仅用于调试）',
  '  --keep                 保留临时工作目录（调试）',
  '  --help                 显示本帮助',
].join('\n');
const args = process.argv.slice(2);
if (!args.length) { console.error(USAGE); process.exit(2); }
if (args.includes('--help') || args.includes('-h')) { console.log(USAGE); process.exit(0); }
const fail = (msg) => { console.error(msg); process.exit(2); };
let mode = 'quick';
let maxPerFileOverride = null;
let minScoreOverride = null;
let outFile = null;
let baseline = true;
let keep = false;
const fileFilter = [];
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--quick') { mode = 'quick'; continue; }
  if (a === '--full') { mode = 'full'; continue; }
  if (a === '--no-baseline') { baseline = false; continue; }
  if (a === '--keep') { keep = true; continue; }
  if (a === '--help' || a === '-h') { console.log(USAGE); process.exit(0); }
  if (a === '--max-per-file' || a === '--min-score' || a === '--out' || a === '--file') {
    const v = args[++i];
    if (v == null || v === '' || v.startsWith('--')) fail(`${a} 需要参数值\n${USAGE}`);
    if (a === '--max-per-file') {
      const n = Number(v);
      if (!Number.isInteger(n) || n < 1) fail(`--max-per-file 需要正整数（当前 ${v}）\n${USAGE}`);
      maxPerFileOverride = n;
    } else if (a === '--min-score') {
      const n = Number(v);
      if (!Number.isFinite(n) || n <= 0 || n > 1) fail(`--min-score 需要在 (0,1] 之间（当前 ${v}）\n${USAGE}`);
      minScoreOverride = n;
    } else if (a === '--out') outFile = v;
    else fileFilter.push(v.replace(/\\/g, '/'));
    continue;
  }
  fail(`未知参数 ${a}\n${USAGE}`);
}
// 门槛默认：quick（CI 门禁，每文件 1 个显式变异）0.8；full 默认 0.85（第一百零二批起锁定路线图长期目标，可用 --min-score 覆盖）
const minScore = minScoreOverride ?? (mode === 'full' ? 0.85 : 0.8);

// 目标：文件 → 运行测试清单 + 显式高价值变异（quick 模式优先取显式变异）
const TARGETS = [
  {
    file: 'assets/js/detector.js', tests: ['selftest.mjs', 'stress.mjs'], maxCmp: 4, maxNum: 4, maxMath: 2,
    explicit: [
      { id: 'side-swap', description: '左右侧通道 stateKey/side 交换', find: "SIDE_CHANNELS.push({ stateKey: `${key}:L`, baseKey: key, side: 'left' });\n  SIDE_CHANNELS.push({ stateKey: `${key}:R`, baseKey: key, side: 'right' });", replace: "SIDE_CHANNELS.push({ stateKey: `${key}:L`, baseKey: key, side: 'right' });\n  SIDE_CHANNELS.push({ stateKey: `${key}:R`, baseKey: key, side: 'left' });" },
      { id: 'cusum-default-invert', description: 'features.cusum 默认开关取反（默认关闭 CUSUM）', find: 'cusum: f.cusum !== false,', replace: 'cusum: f.cusum === false,', tests: ['parity.mjs'] },
      { id: 'single-weak-off', description: '单 AU 弱证据拒绝 jointCount<=1 改为 <=99', find: 'const singleWeak = this.features.singleWeakReject && jointCount <= 1 && !fastStructure', replace: 'const singleWeak = this.features.singleWeakReject && jointCount <= 99 && !fastStructure' },
      { id: 'start-cross-never', description: 'fastCross 启动条件反转（act < startThEff）', find: 'const fastCross = act > startThEff;', replace: 'const fastCross = act < startThEff;' },
    ],
  },
  {
    file: 'assets/js/psych.js', tests: ['selftest.mjs', 'golden.mjs', 'stress.mjs'], maxCmp: 4, maxNum: 4, maxMath: 2,
    explicit: [
      { id: 'contempt-gate-relax', description: '轻蔑不对称门控阈值 0.3→0（对称笑可抢答）', find: 'const gate = clamp01((relMax - 0.3) / 0.3);', replace: 'const gate = clamp01((relMax - 0.0) / 0.1);' },
      { id: 'reject-threshold-001', description: '中性拒识阈值 0.075→0.001', find: 'if (max < 0.075) {', replace: 'if (max < 0.001) {' },
      { id: 'ambiguous-threshold', description: '歧义阈值 margin<0.03→0.001', find: 'ambiguous: margin < 0.03,', replace: 'ambiguous: margin < 0.001,' },
      { id: 'dedupe-cut-zero', description: '共激活去重扣减系数 ×0.5→×0', find: 'const cut = overlap * pair.redundancy * 0.5;', replace: 'const cut = overlap * pair.redundancy * 0;' },
    ],
  },
  {
    file: 'assets/js/gating.js', tests: ['selftest.mjs'], maxCmp: 4, maxNum: 4, maxMath: 2,
    explicit: [
      { id: 'oral-active-threshold', description: 'oralActive 阈值 0.35→0.95', find: 'const oralActive = gate.oralLevel > 0.35;', replace: 'const oralActive = gate.oralLevel > 0.95;' },
      { id: 'trust-decay-relax', description: 'trust=1-0.9*distract→1-0.1*distract', find: 'const trust = clamp01(1 - 0.9 * distract);', replace: 'const trust = clamp01(1 - 0.1 * distract);' },
      { id: 'blink-shield-off', description: '眨眼屏蔽分支恒关', find: 'if (BLINK_SET.has(k) && blinkW > 0) {', replace: 'if (false && BLINK_SET.has(k) && blinkW > 0) {' },
      { id: 'blink-active-threshold', description: '眨眼激活 eyesClosed>0.45→>0.95', find: 'if (eyesClosed > 0.45) {', replace: 'if (eyesClosed > 0.95) {' },
    ],
  },
  {
    file: 'assets/js/refine.js', tests: ['selftest.mjs', 'stress.mjs'], maxCmp: 4, maxNum: 4, maxMath: 2,
    explicit: [
      { id: 'joint-evidence-off', description: '离线精修关闭联合证据', find: 'if (features.jointEvidence) {', replace: 'if (false && features.jointEvidence) {' },
      { id: 'single-weak-off', description: '离线精修单 AU 弱证据拒绝失效（jointCount<1 恒假）', find: 'if (features.singleWeakReject && c.jointCount <= 1 && !c.fastStructure', replace: 'if (features.singleWeakReject && c.jointCount < 1 && !c.fastStructure' },
      { id: 'artifact-none', description: '伪迹标记恒为 null（不移除仅标记）', find: "const artifact = blinkHit ? 'blink' : avgQ < 0.3 ? 'quality' : avgStab < 0.45 ? 'motion' : null;", replace: 'const artifact = null;' },
      { id: 'fast-structure-ignore', description: 'micro 分类忽略 fastStructure', find: "let type = c.dur <= th0.microDur && c.fastStructure ? 'micro' : c.dur <= th0.subtleDur ? 'subtle' : 'macro';", replace: "let type = c.dur <= th0.microDur ? 'micro' : c.dur <= th0.subtleDur ? 'subtle' : 'macro';" },
    ],
  },
  {
    file: 'assets/js/geometry.js', tests: ['selftest.mjs'], maxCmp: 4, maxNum: 4, maxMath: 2,
    explicit: [
      { id: 'pose-comp-off', description: '头姿透视补偿恒为 1', find: 'const poseComp = Math.max(0.55, Math.cos(yawRad) * Math.cos(pitchRad));', replace: 'const poseComp = Math.max(0.55, 1);' },
      { id: 'au12-scale', description: 'AU12 几何缩放 0.06→0.6（笑肌项）', find: 'out.AU12 = clamp01(0.75 * Math.max(0, dSmile) / 0.06 + 0.25 * Math.max(0, dWidth) / 0.15);', replace: 'out.AU12 = clamp01(0.75 * Math.max(0, dSmile) / 0.6 + 0.25 * Math.max(0, dWidth) / 0.15);' },
      { id: 'au1-scale', description: 'AU1 几何缩放 0.1→1.0', find: 'out.AU1 = clamp01(Math.max(0, dInner) / 0.1);', replace: 'out.AU1 = clamp01(Math.max(0, dInner) / 1.0);' },
      { id: 'au4-scale', description: 'AU4 几何缩放 0.06→0.6', find: 'out.AU4 = clamp01(Math.max(0, -dInner) / 0.06);', replace: 'out.AU4 = clamp01(Math.max(0, -dInner) / 0.6);' },
    ],
  },
  {
    file: 'assets/js/asym.js', tests: ['selftest.mjs'], maxCmp: 4, maxNum: 4, maxMath: 2,
    explicit: [],
  },
  {
    file: 'assets/js/reliability.js', tests: ['calibration_tools.mjs', 'selftest.mjs'], maxCmp: 3, maxNum: 3, maxMath: 1,
    explicit: [
      { id: 'selective-flip-decision', description: '受控拒识判定 accept/abstain 互换', find: "out.selectiveDecision = c >= thr - 1e-12 ? 'accept' : 'abstain';", replace: "out.selectiveDecision = c >= thr - 1e-12 ? 'abstain' : 'accept';" },
      { id: 'cp-k0-zero', description: 'Clopper–Pearson k=0 上界直接返回 0', find: 'if (k === 0) return clamp01(1 - Math.pow(alpha, 1 / nn));', replace: 'if (k === 0) return 0;' },
      { id: 'aurc-n-plus-1', description: 'AURC 分母 n→n+1', find: 'const aurc = Number((aurcSum / n).toFixed(4));', replace: 'const aurc = Number((aurcSum / (n + 1)).toFixed(4));' },
      { id: 'selective-feasible-invert', description: '阈值可行性判断 ≤ 改为 ≥', find: 'if (ub <= targetRisk + 1e-12) {', replace: 'if (ub >= targetRisk + 1e-12) {' },
    ],
  },
  {
    file: 'assets/js/temporal.js', tests: ['selftest.mjs'], maxCmp: 4, maxNum: 4, maxMath: 1,
    explicit: [
      { id: 'micro-score-invert', description: 'micro 判定 score>=threshold→<=', find: 'if (dur <= th.microDur && score >= this.threshold) return { type: \'micro\', score };', replace: 'if (dur <= th.microDur && score <= this.threshold) return { type: \'micro\', score };' },
      { id: 'onset-weight', description: 'HMM 状态权重 onset 0.24→0.5', find: 'const s = 0.24 * onsetScore + 0.18 * offsetScore + 0.24 * rateScore + 0.22 * durScore + 0.12 * peakScore;', replace: 'const s = 0.5 * onsetScore + 0.18 * offsetScore + 0.24 * rateScore + 0.22 * durScore + 0.12 * peakScore;' },
    ],
  },
  {
    file: 'assets/js/au-validation.js', tests: ['au_tools.mjs'], maxCmp: 4, maxNum: 4, maxMath: 2,
    explicit: [
      { id: 'loa-lower-half', description: 'Bland–Altman 下界 bias−z·sd 改为 bias−0.5·z·sd', find: 'const lower = bias - z * sd;', replace: 'const lower = bias - z * sd * 0.5;' },
      { id: 'loa-upper-skip', description: 'Bland–Altman 上界 bias+z·sd 改为 bias', find: 'const upper = bias + z * sd;', replace: 'const upper = bias;' },
      { id: 'classify-r-flip', description: '可用性分级 Pearson r 阈值方向翻转', find: 'if (!Number.isFinite(r) || r < usableC.pearsonR) reasons.push(`pearsonR<${usableC.pearsonR}`);', replace: 'if (!Number.isFinite(r) || r > usableC.pearsonR) reasons.push(`pearsonR<${usableC.pearsonR}`);' },
      { id: 'f1-numerator', description: '阈值 F1 分子 2tp→tp', find: 'thresholdF1: round(ratio(2 * tp, 2 * tp + fp + fn)),', replace: 'thresholdF1: round(ratio(tp, 2 * tp + fp + fn)),' },
    ],
  },
  {
    file: 'assets/js/subject-metrics.js', tests: ['subject_ci_tools.mjs'], maxCmp: 4, maxNum: 4, maxMath: 2,
    explicit: [
      { id: 'insufficient-n', description: '受试者<2 保护改为 n<0', find: 'if (n < 2) {', replace: 'if (n < 0) {' },
      { id: 'far-time-scale', description: 'FAR/min 时长 /60→*60', find: 'farPerMinute: round(ratio(FP, durationSec / 60), 3),', replace: 'farPerMinute: round(ratio(FP, durationSec * 60), 3),' },
      { id: 'ci-swap', description: 'bootstrap CI 下/上界互换', find: 'return { estimate: round(point), ciLow: round(q(alpha / 2)), ciHigh: round(q(1 - alpha / 2)) };', replace: 'return { estimate: round(point), ciLow: round(q(1 - alpha / 2)), ciHigh: round(q(alpha / 2)) };' },
      { id: 'macro-max', description: 'macroF1 均值改为最大值', find: 'macroF1: round(macroF1),', replace: 'macroF1: round(f1s.length ? Math.max(...f1s) : 0),' },
    ],
  },
  {
    file: 'assets/js/annotation-agreement.js', tests: ['annotation_tools.mjs'], maxCmp: 4, maxNum: 3, maxMath: 1,
    explicit: [
      { id: 'cohen-denom', description: "Cohen κ 分母 1−pe→1+pe", find: 'const kappa = pe >= 1 ? 1 : (po - pe) / (1 - pe);', replace: 'const kappa = pe >= 1 ? 1 : (po - pe) / (1 + pe);' },
      { id: 'fleiss-denom', description: "Fleiss κ 分母 1−pE→1+pE", find: 'const kappa = pE >= 1 ? 1 : (pBar - pE) / (1 - pE);', replace: 'const kappa = pE >= 1 ? 1 : (pBar - pE) / (1 + pE);' },
      { id: 'tie-zero', description: '多数票并列不计数', find: 'if (top.length > 1) {\n      tie += 1;', replace: 'if (top.length > 1) {\n      tie += 0;' },
      { id: 'ci-swap', description: 'bootstrap κ 下/上界互换', find: 'ciLow: round(q(alpha / 2)),\n    ciHigh: round(q(1 - alpha / 2)),', replace: 'ciLow: round(q(1 - alpha / 2)),\n    ciHigh: round(q(alpha / 2)),' },
    ],
  },
  {
    file: 'assets/js/fairness.js', tests: ['fairness_tools.mjs'], maxCmp: 4, maxNum: 3, maxMath: 1,
    explicit: [
      { id: 'gap-sign-flip', description: 'maxF1Gap 最佳−最差→最差−最佳', find: 'maxF1Gap = round(best[1].f1 - worst[1].f1);', replace: 'maxF1Gap = round(worst[1].f1 - best[1].f1);' },
      { id: 'gap-threshold-strict', description: 'observed-gap 触发 ≥→>', find: 'if (maxF1Gap >= f1GapThreshold) {', replace: 'if (maxF1Gap > f1GapThreshold) {' },
      { id: 'perm-exceed-strict', description: '置换检验 exceed 比较 ≥→>', find: 'if (d >= observedGap - 1e-12) exceed += 1;', replace: 'if (d > observedGap + 1e-12) exceed += 1;' },
      { id: 'ci-swap', description: 'bootstrap CI 下/上界互换', find: 'ciLow: round(q(alpha / 2), 4),\n    ciHigh: round(q(1 - alpha / 2), 4),', replace: 'ciLow: round(q(1 - alpha / 2), 4),\n    ciHigh: round(q(alpha / 2), 4),' },
    ],
  },
  {
    file: 'assets/js/calibration-drift.js', tests: ['drift_tools.mjs'], maxCmp: 4, maxNum: 3, maxMath: 2,
    explicit: [
      { id: 'strikes-plus2', description: '连续计数 +1→+2', find: 'let strikes = r > policy.ratioThreshold ? prevStrikes + 1 : Math.max(0, prevStrikes - 1);', replace: 'let strikes = r > policy.ratioThreshold ? prevStrikes + 2 : Math.max(0, prevStrikes - 1);' },
      { id: 'cooldown-skip', description: '冷却时间检查失效（t-prevWarnAt>cooldown→恒真）', find: 'if (strikes >= policy.warnStrikes && t - prevWarnAt > policy.warnCooldownSec) {', replace: 'if (strikes >= policy.warnStrikes) {' },
      { id: 'warn-strikes-zero', description: '阈值判定 > 改为 >=（含相等）', find: 'let strikes = r > policy.ratioThreshold ? prevStrikes + 1 : Math.max(0, prevStrikes - 1);', replace: 'let strikes = r >= policy.ratioThreshold ? prevStrikes + 1 : Math.max(0, prevStrikes - 1);' },
    ],
  },
  {
    file: 'assets/js/config.js', tests: ['selftest.mjs'], maxCmp: 2, maxNum: 3, maxMath: 0,
    explicit: [
      { id: 'minpeak-floor', description: 'minPeakFloor 0.085→0.9（几乎无法结算事件）', find: 'minPeakFloor: 0.085,', replace: 'minPeakFloor: 0.9,' },
      { id: 'quiet-sec', description: 'quietSec 0.09→0.9', find: 'quietSec: 0.09,', replace: 'quietSec: 0.9,' },
    ],
  },
  // ===== 第一百零二批（扩容）：17 个新增纯函数模块，仅启用显式高价值变异（explicitOnly） =====
  {
    file: 'assets/js/validation-stats.js', tests: ['ab_compare_tools.mjs'], explicitOnly: true,
    explicit: [
      { id: 'vs-exact-p-denom', description: '精确置换 p 值分母 2^n→2^n+1', find: 'pValue: round(exceed / total, 6), exceed, total };', replace: 'pValue: round(exceed / (total + 1), 6), exceed, total };' },
      { id: 'vs-holm-bonf', description: 'Holm 校正系数 m−rank→m−rank+1', find: 'const val = Math.min(1, Math.max(prev, p * (m - rank)));', replace: 'const val = Math.min(1, Math.max(prev, p * (m - rank + 1)));' },
      { id: 'vs-bh-formula', description: 'BH 校正分母 rank+1→rank+2', find: 'const val = Math.min(1, Math.min(next, (p * m) / (rank + 1)));', replace: 'const val = Math.min(1, Math.min(next, (p * m) / (rank + 2)));' },
    ],
  },
  {
    file: 'assets/js/consensus.js', tests: ['consensus_tools.mjs'], explicitOnly: true,
    explicit: [
      { id: 'consensus-single-conflict-not', description: '单个反对来源不再判 conflict（>0→>1）', find: "if (flags.artifact || conflicts.length > 0) level = 'conflict';", replace: "if (flags.artifact || conflicts.length > 1) level = 'conflict';" },
      { id: 'consensus-agree-requires-3', description: 'agree 需要支持来源 ≥2→≥3', find: "else if (supports.length >= 2) level = 'agree';", replace: "else if (supports.length >= 3) level = 'agree';" },
      { id: 'consensus-needs-review-and', description: '需复核判定 conflict||insufficient 改为 &&（单一冲突不再需复核）', find: "else level = 'partial';\n  const needsReview = level === 'conflict' || level === 'insufficient';", replace: "else level = 'partial';\n  const needsReview = level === 'conflict' && level === 'insufficient';" },
    ],
  },
  {
    file: 'assets/js/error-profile.js', tests: ['error_report_tools.mjs'], explicitOnly: true,
    explicit: [
      { id: 'ep-blink-threshold', description: '眨眼串扰阈值 D.blinkLevel(0.55)→0.95', find: "if (Number.isFinite(w.maxBlink) && w.maxBlink > D.blinkLevel) factors.push('blink-crosstalk');", replace: "if (Number.isFinite(w.maxBlink) && w.maxBlink > 0.95) factors.push('blink-crosstalk');" },
      { id: 'ep-single-au-gate', description: 'single-au-weak 判定阈值 singleTh→minPeak（分支永不触发）', find: "else if (singleWeakOn && peak < singleTh && (Array.isArray(w.coActiveAus) ? w.coActiveAus.length : 0) === 0) factors.push('single-au-weak-reject');", replace: "else if (singleWeakOn && peak < minPeak && (Array.isArray(w.coActiveAus) ? w.coActiveAus.length : 0) === 0) factors.push('single-au-weak-reject');" },
      { id: 'ep-headbad-invert', description: '头动稳定度判定 < → >（方向反转）', find: 'const headBad = (Number.isFinite(w.meanStability) && w.meanStability < D.minStability)', replace: 'const headBad = (Number.isFinite(w.meanStability) && w.meanStability > D.minStability)' },
    ],
  },
  {
    file: 'assets/js/annotation-truth.js', tests: ['annotation_truth_tools.mjs'], explicitOnly: true,
    explicit: [
      { id: 'at-prior-denom', description: 'Dawid–Skene 先验分母漏乘类别数 C', find: 'priors = counts.map((x) => (x + priorSmoothing) / (N + priorSmoothing * C));', replace: 'priors = counts.map((x) => (x + priorSmoothing) / (N + priorSmoothing));' },
      { id: 'at-confusion-denom', description: '混淆矩阵分母漏乘类别数 C', find: 'm[y][c] = (newT[j][y][c] + confusionSmoothing) / (totals[j][c] + confusionSmoothing * C);', replace: 'm[y][c] = (newT[j][y][c] + confusionSmoothing) / (totals[j][c] + confusionSmoothing);' },
      { id: 'at-ceiling-denom', description: '估计上限分母 N→N+1', find: 'const estimatedCeiling = N ? maxSum / N : 0;', replace: 'const estimatedCeiling = N ? maxSum / (N + 1) : 0;' },
    ],
  },
  {
    file: 'assets/js/ood.js', tests: ['ood_tools.mjs'], explicitOnly: true,
    explicit: [
      { id: 'ood-outlier-invert', description: '离群判定 d > threshold 反转为 d < threshold', find: 'const outlierCount = threshold.available ? scores.filter((d) => d > threshold.threshold + 1e-12).length : 0;', replace: 'const outlierCount = threshold.available ? scores.filter((d) => d < threshold.threshold - 1e-12).length : 0;' },
      { id: 'ood-mean-denom', description: '参考均值分母 n→n+1', find: 'for (let i = 0; i < p; i++) mean[i] /= complete.length;', replace: 'for (let i = 0; i < p; i++) mean[i] /= (complete.length + 1);' },
      { id: 'ood-z-nostd', description: '特征漂移 z 值不再除以参考标准差', find: 'const z = (cMean - refMean[i]) / Math.max(1e-6, refStd[i]);', replace: 'const z = (cMean - refMean[i]);' },
    ],
  },
  {
    file: 'assets/js/conformal.js', tests: ['conformal_tools.mjs'], explicitOnly: true,
    explicit: [
      { id: 'conformal-quantile-n', description: '有限样本分位秩 (n+1)(1−α)→n(1−α)', find: 'const k = Math.ceil((n + 1) * (1 - a) - 1e-9);', replace: 'const k = Math.ceil(n * (1 - a) - 1e-9);' },
      { id: 'conformal-lac-score', description: 'LAC 非一致性分数 1−p_true→p_true', find: 'scores.push(round(clamp01(1 - p[idx]), 8));', replace: 'scores.push(round(clamp01(p[idx]), 8));' },
      { id: 'conformal-aci-sign', description: 'ACI 更新符号 +γ(α−err)→−γ(α−err)', find: 'const raw = prev + gamma * (alphaTarget - err);', replace: 'const raw = prev - gamma * (alphaTarget - err);' },
    ],
  },
  {
    file: 'assets/js/multimodal.js', tests: ['multimodal_tools.mjs'], explicitOnly: true,
    explicit: [
      { id: 'mm-offset-sign', description: '时钟偏移目标−参考→参考−目标（符号反转）', find: 'const deltas = anchors.map((k) => tgtMap.get(k) - refMap.get(k));', replace: 'const deltas = anchors.map((k) => refMap.get(k) - tgtMap.get(k));' },
      { id: 'mm-align-offset-sign', description: '时间轴对齐 t−offset→t+offset（符号反转）', find: 't: round(r.t - (resolvedOffsets[r.modality] || 0), 6),', replace: 't: round(r.t + (resolvedOffsets[r.modality] || 0), 6),' },
      { id: 'mm-rowcount-off', description: '时间轴网格行数 floor(duration·rate)+1 漏掉 +1', find: 'let rowCount = Math.floor(duration * gridRate + 1e-9) + 1;', replace: 'let rowCount = Math.floor(duration * gridRate + 1e-9);' },
    ],
  },
  {
    file: 'assets/js/active-probe.js', tests: ['active_probe_tools.mjs'], explicitOnly: true,
    explicit: [
      { id: 'ap-eig-sign', description: 'EIG = H−E[H] 改为 H+E[H]', find: 'let eig = entropyOfProbArray(p) - expectedH;', replace: 'let eig = entropyOfProbArray(p) + expectedH;' },
      { id: 'ap-posterior-normalize', description: '后验归一化 v/sum→v/(2·sum)', find: 'const post = unnorm.map((v) => v / sum);', replace: 'const post = unnorm.map((v) => v / (sum * 2));' },
      { id: 'ap-outcome-col', description: '结果概率仅取似然矩阵第 0 列（忽略结果 j）', find: 'const po = p.reduce((acc, pi, i) => acc + pi * matrix[i][j], 0);', replace: 'const po = p.reduce((acc, pi, i) => acc + pi * matrix[i][0], 0);' },
    ],
  },
  {
    file: 'assets/js/individualize.js', tests: ['individualize_tools.mjs'], explicitOnly: true,
    explicit: [
      { id: 'ind-weight-denom', description: '收缩权重 τ²/(τ²+SE²)→τ²/(τ²+2·SE²)', find: 'weight = tauSq / (tauSq + seVal * seVal);', replace: 'weight = tauSq / (tauSq + seVal * seVal * 2);' },
      { id: 'ind-shrink-invert', description: '个体化收缩方向反转 mu+weight·(raw−mu)→mu+(1−weight)·(raw−mu)', find: 'shrunk = mu + weight * (rawVal - mu);', replace: 'shrunk = mu + (1 - weight) * (rawVal - mu);' },
      { id: 'ind-posts', description: '后验方差 (1−w)²·priorSe²→(1−w)·priorSe²', find: 'postSd = Math.sqrt(weight * seVal * seVal + ((1 - weight) ** 2) * priorSe * priorSe);', replace: 'postSd = Math.sqrt(weight * seVal * seVal + (1 - weight) * priorSe * priorSe);' },
    ],
  },
  {
    file: 'assets/js/latent-state.js', tests: ['latent_state_tools.mjs'], explicitOnly: true,
    explicit: [
      { id: 'ls-stepindex-plus2', description: '粒子滤波步序 stepIndex+1 改为 +2', find: 'const stepIndex = (filterState.stepIndex || 0) + 1;', replace: 'const stepIndex = (filterState.stepIndex || 0) + 2;' },
      { id: 'ls-ess-scale', description: 'ESS = 1/Σw² 改为 1/(2·Σw²)', find: 'const ess = sumW2 > 0 ? 1 / sumW2 : N;', replace: 'const ess = sumW2 > 0 ? 1 / (sumW2 * 2) : N;' },
      { id: 'ls-obs-sd-invert', description: '观测残差标准差除法→乘法', find: 'const z = (obs.values[j] - x[base + j]) / O.obsSd[j];', replace: 'const z = (obs.values[j] - x[base + j]) * O.obsSd[j];' },
    ],
  },
  {
    file: 'assets/js/eval-governance.js', tests: ['eval_governance_tools.mjs'], explicitOnly: true,
    explicit: [
      { id: 'eg-dca-odds', description: 'DCA 阈值 odds=pt/(1−pt) 反转为 (1−pt)/pt', find: 'const odds = threshold / (1 - threshold);', replace: 'const odds = (1 - threshold) / threshold;' },
      { id: 'eg-dca-treatall', description: 'treatAll = prevalence − (1−prev)·odds 的减号改为加号', find: 'const treatAll = prevalence - (1 - prevalence) * odds;', replace: 'const treatAll = prevalence + (1 - prevalence) * odds;' },
      { id: 'eg-labels-exposed-invert', description: '盲测协议 hiddenLabelsExposed !== false 改为 !== true（合法协议被拒）', find: "if (protocol.hiddenLabelsExposed !== false) { issues.push({ code: 'labels-exposed', field: 'hiddenLabelsExposed'", replace: "if (protocol.hiddenLabelsExposed !== true) { issues.push({ code: 'labels-exposed', field: 'hiddenLabelsExposed'" },
    ],
  },
  {
    file: 'assets/js/information.js', tests: ['information_tools.mjs'], explicitOnly: true,
    explicit: [
      { id: 'info-entropy-bits', description: 'Shannon 熵以自然对数代替 log2（bits→nats）', find: 'for (const c of clean) { const p = c / total; h -= p * Math.log2(p); }', replace: 'for (const c of clean) { const p = c / total; h -= p * Math.log(p); }' },
      { id: 'info-maxentropy', description: '最大熵 log2(K)→log2(K+1)', find: 'const maxEntropyBits = categories > 1 ? Math.log2(categories) : 0;', replace: 'const maxEntropyBits = categories > 1 ? Math.log2(categories + 1) : 0;' },
      { id: 'info-mi-formula', description: '离散 MI = H(X)+H(Y)−H(X,Y) 改为 −2·H(X,Y)', find: 'const mi = Math.max(0, hx + hy - hxy);', replace: 'const mi = Math.max(0, hx + hy - 2 * hxy);' },
    ],
  },
  {
    file: 'assets/js/fusion.js', tests: ['fusion_tools.mjs'], explicitOnly: true,
    explicit: [
      { id: 'fusion-loglin-scale', description: '对数线性融合权重 α 缩放为 0.5·α', find: 'for (let k = 0; k < K; k++) logits[k] += nw.alpha[i] * Math.log(Math.max(used[i].p[k], floor));', replace: 'for (let k = 0; k < K; k++) logits[k] += 0.5 * nw.alpha[i] * Math.log(Math.max(used[i].p[k], floor));' },
      { id: 'fusion-brier-l1', description: 'Brier 分数平方误差 d² 改为绝对误差 |d|', find: 'for (let k = 0; k < K; k++) { const d = p[k] - (k === truth ? 1 : 0); b += d * d; }', replace: 'for (let k = 0; k < K; k++) { const d = p[k] - (k === truth ? 1 : 0); b += Math.abs(d); }' },
      { id: 'fusion-confidence', description: '融合置信度 1−H/log2K 改为 1−2·H/log2K', find: '    ...base, available: true, states, K, pool, prior: prior.map(round6), priorIncluded: true,\n    posterior: posterior.map(round6), map: states[mapIndex], mapIndex, topProb: round6(posterior[mapIndex]),\n    margin: round6(sorted[0] - sorted[1]), entropyBits: round6(h), normalizedEntropy: round6(h / Math.log2(K)),\n    confidence: round6(1 - h / Math.log2(K)), usedModalities: usedNames, missingModalities, excludedModalities,', replace: '    ...base, available: true, states, K, pool, prior: prior.map(round6), priorIncluded: true,\n    posterior: posterior.map(round6), map: states[mapIndex], mapIndex, topProb: round6(posterior[mapIndex]),\n    margin: round6(sorted[0] - sorted[1]), entropyBits: round6(h), normalizedEntropy: round6(h / Math.log2(K)),\n    confidence: round6(1 - 2 * h / Math.log2(K)), usedModalities: usedNames, missingModalities, excludedModalities,' },
    ],
  },
  {
    file: 'assets/js/inquiry.js', tests: ['inquiry_tools.mjs'], explicitOnly: true,
    explicit: [
      { id: 'inq-eig-sign', description: '探询问题 EIG = H−E[H] 改为 H+E[H]', find: 'const eig = Math.max(0, hBefore - expectedH);', replace: 'const eig = Math.max(0, hBefore + expectedH);' },
      { id: 'inq-outcome-col', description: '结果概率仅取似然矩阵第 0 列', find: 'for (let i = 0; i < K; i++) po += p[i] * matrix[i][j];', replace: 'for (let i = 0; i < K; i++) po += p[i] * matrix[i][0];' },
      { id: 'inq-update-col', description: '后验更新仅取似然矩阵第 0 列（忽略具体应答 oi）', find: 'postRaw[i] = p[i] * matrix[i][oi];', replace: 'postRaw[i] = p[i] * matrix[i][0];' },
    ],
  },
  {
    file: 'assets/js/behavior-sim.js', tests: ['behavior_tools.mjs'], explicitOnly: true,
    explicit: [
      { id: 'beh-gauss-sigma', description: '高斯机制 sigma 中 ln(1.25/δ)→ln(1.5/δ)', find: 'const sigma = p.sensitivity * Math.sqrt(2 * Math.log(1.25 / delta)) / p.epsilon;', replace: 'const sigma = p.sensitivity * Math.sqrt(2 * Math.log(1.5 / delta)) / p.epsilon;' },
      { id: 'beh-laplace-b', description: 'Laplace 尺度 b=Δ/ε 改为 Δ/(2ε)', find: 'const b = p.sensitivity / p.epsilon;', replace: 'const b = p.sensitivity / (2 * p.epsilon);' },
      { id: 'beh-delta-double', description: '隐私账本 δ 支出翻倍（deltaUsed+2δ）', find: 'const newDeltaUsed = ledger.deltaUsed + delta;', replace: 'const newDeltaUsed = ledger.deltaUsed + 2 * delta;' },
    ],
  },
  {
    file: 'assets/js/avatar-audit.js', tests: ['avatar_tools.mjs'], explicitOnly: true,
    explicit: [
      { id: 'av-ks-sign', description: 'KS 统计量 ECDF 差 i/|A|−j/|B| 方向反转', find: 'const d = i / A.length - j / B.length;', replace: 'const d = j / B.length - i / A.length;' },
      { id: 'av-mmd-denom', description: 'RBF 核分母 2·bandwidth²→bandwidth²', find: 'const denom = 2 * bandwidth * bandwidth;', replace: 'const denom = bandwidth * bandwidth;' },
      { id: 'av-claim-real-kind', description: '声明审计只认 kind=real-data（kind=real 被判非真实数据）', find: "if (kind === 'real') gates.push(gate('evaluation-real-data', true, null, { kind }));", replace: "if (kind === 'real-data') gates.push(gate('evaluation-real-data', true, null, { kind }));" },
    ],
  },
  {
    file: 'assets/js/identifiability.js', tests: ['identifiability_tools.mjs'], explicitOnly: true,
    explicit: [
      { id: 'id-tv-half', description: 'TV 距离漏掉 0.5 因子（Σ|p−q|）', find: 'tv += 0.5 * Math.abs(p[i] - q[i]);', replace: 'tv += Math.abs(p[i] - q[i]);' },
      { id: 'id-js-weight', description: 'JS 散度漏掉 0.5 权重（2 倍 JS）', find: 'if (p[i] > 1e-15) js += 0.5 * p[i] * Math.log2(p[i] / m);', replace: 'if (p[i] > 1e-15) js += p[i] * Math.log2(p[i] / m);' },
      { id: 'id-ppv-fp', description: '基率四格 FP=(1−sp)(1−π) 改为 sp(1−π)', find: 'const tp = se * pi; const fn = (1 - se) * pi; const fp = (1 - sp) * (1 - pi); const tn = sp * (1 - pi);', replace: 'const tp = se * pi; const fn = (1 - se) * pi; const fp = sp * (1 - pi); const tn = sp * (1 - pi);' },
    ],
  },
  // ===== 第一百零四批（扩容二期）：再补 10 个纯函数模块（acc02-readiness/au/spotting/delegate/errors/plugins/emotion-validation/subject/raw-store/schema），共 30 个显式变异 =====
  {
    file: 'assets/js/acc02-readiness.js', tests: ['acc02_readiness_tools.mjs'], explicitOnly: true,
    explicit: [
      { id: 'ar-min-subjects', description: '默认阈值 minSubjects 30→31', find: '    minSubjects: 30,', replace: '    minSubjects: 31,' },
      { id: 'ar-consent-invert', description: '知情同意门禁反转（已同意反而判未同意）', find: "if (du.consentObtained !== true) r.push('consent-not-obtained');", replace: "if (du.consentObtained === true) r.push('consent-not-obtained');" },
      { id: 'ar-real-source-invert', description: '真实来源门禁反转（syntheticOnly=false 反被判合成）', find: "if (ds.syntheticOnly !== false) r.push('synthetic-data-not-acc02');", replace: "if (ds.syntheticOnly === false) r.push('synthetic-data-not-acc02');" },
    ],
  },
  {
    file: 'assets/js/au.js', tests: ['selftest.mjs'], explicitOnly: true,
    explicit: [
      { id: 'au-geometry-null', description: 'computeAU 不再输出几何特征（geometry=null）', find: 'const geometry = computeGeometryFeatures(safeLm, head, frameSize);', replace: 'const geometry = null;' },
      { id: 'au-label-lang-swap', description: 'auLabel 中英名称互换', find: 'return `${key} ${lang === \'en\' ? d.en : d.name}`;', replace: 'return `${key} ${lang === \'en\' ? d.name : d.en}`;' },
      { id: 'au-sides-null', description: 'computeAU 左右通道 sides 输出 null', find: 'sides[key] = { left: clamp01(get(pair[0])), right: clamp01(get(pair[1])) };', replace: 'sides[key] = null;' },
    ],
  },
  {
    file: 'assets/js/spotting.js', tests: ['benchmark_tools.mjs', 'selftest.mjs'], explicitOnly: true,
    explicit: [
      { id: 'spot-uf1', description: 'UF1 分子 2·TP→TP', find: 'uf1: ratio(2 * TP, 2 * TP + FP + FN),', replace: 'uf1: ratio(TP, 2 * TP + FP + FN),' },
      { id: 'spot-covers-strict', description: '区间覆盖含端点改为严格开区间', find: 'if (t >= lo && t <= hi) return true;', replace: 'if (t > lo && t < hi) return true;' },
      { id: 'spot-uar', description: 'UAR 漏掉 /2（直接 Recall+Specificity）', find: 'uar: (recall + specificity) / 2,', replace: 'uar: (recall + specificity),' },
    ],
  },
  {
    file: 'assets/js/delegate.js', tests: ['selftest.mjs'], explicitOnly: true,
    explicit: [
      { id: 'del-normalize-gpu', description: 'normalizeDelegatePreference 不再接受 gpu（回退 auto）', find: "return v === 'cpu' || v === 'gpu' || v === 'auto' ? v : 'auto';", replace: "return v === 'cpu' || v === 'auto' ? v : 'auto';" },
      { id: 'del-order-invert', description: 'delegateAttemptOrder cpu→GPU 优先、auto/gpu→仅 CPU', find: "return p === 'cpu' ? ['CPU'] : ['GPU', 'CPU'];", replace: "return p === 'cpu' ? ['GPU', 'CPU'] : ['CPU'];" },
      { id: 'del-fallback-invert', description: 'gpu 偏好回退判定 delegate!==GPU→===GPU', find: "else if (requested === 'gpu') fallback = delegate !== 'GPU';", replace: "else if (requested === 'gpu') fallback = delegate === 'GPU';" },
    ],
  },
  {
    file: 'assets/js/errors.js', tests: ['selftest.mjs'], explicitOnly: true,
    explicit: [
      { id: 'err-camera-e001', description: '摄像头权限错误映射 MX-E001→MX-E002', find: "if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') return 'MX-E001';", replace: "if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') return 'MX-E002';" },
      { id: 'err-with-code-dup', description: 'withErrorCode 去掉已包含错误码去重（重复追加）', find: 'if (!isErrorCode(code) || msg.includes(`[${code}]`)) return msg;', replace: 'if (!isErrorCode(code)) return msg;' },
      { id: 'err-record-invert', description: 'recordError 合法码反而返回 null', find: 'export function recordError(state, code, message, extra = {}) {\n  if (!isErrorCode(code)) return null;', replace: 'export function recordError(state, code, message, extra = {}) {\n  if (isErrorCode(code)) return null;' },
    ],
  },
  {
    file: 'assets/js/plugins.js', tests: ['selftest.mjs'], explicitOnly: true,
    explicit: [
      { id: 'plug-dup-allowed', description: '重复插件名不再被拒绝', find: 'if (registry.has(name)) throw new Error(', replace: 'if (false && registry.has(name)) throw new Error(' },
      { id: 'plug-prototypes-off', description: 'pluginEmotionPrototypes 返回空（插件原型不参与解码）', find: 'if (emo && emo.key && emo.proto) out.push(emo);', replace: 'if (false) out.push(emo);' },
      { id: 'plug-unregister-noop', description: 'unregisterPlugin 不再删除注册项', find: 'export function unregisterPlugin(name) {\n  return registry.delete(name);\n}', replace: 'export function unregisterPlugin(name) {\n  return false;\n}' },
    ],
  },
  {
    file: 'assets/js/emotion-validation.js', tests: ['emotion_tools.mjs'], explicitOnly: true,
    explicit: [
      { id: 'ev-mae-half', description: '重测 MAE 漏除 2（误差减半）', find: 'for (const [x, y] of pairs) { mae += Math.abs(y - x); bias += y - x; }', replace: 'for (const [x, y] of pairs) { mae += Math.abs(y - x) / 2; bias += y - x; }' },
      { id: 'ev-icc-threshold', description: '重测 adequate 判定 icc<minIcc 反转为 icc>minIcc', find: '} else if (!Number.isFinite(icc) || icc < minIcc || mae > maxMae) {', replace: '} else if (!Number.isFinite(icc) || icc > minIcc || mae > maxMae) {' },
      { id: 'ev-minpairs-default', description: '默认 minPairs 10→5', find: '  minPairs: 10,', replace: '  minPairs: 5,' },
    ],
  },
  {
    file: 'assets/js/subject.js', tests: ['selftest.mjs'], explicitOnly: true,
    explicit: [
      { id: 'subj-box-center', description: 'faceBox 中心 cx 改为 maxX', find: 'return { minX, minY, maxX, maxY, w, h, area: w * h, cx: (minX + maxX) / 2, cy: (minY + maxY) / 2 };', replace: 'return { minX, minY, maxX, maxY, w, h, area: w * h, cx: maxX, cy: (minY + maxY) / 2 };' },
      { id: 'subj-area-filter', description: 'selectSubjectIndex 候选过滤面积阈值 area>0→area>1（全部候选被滤掉）', find: 'const list = (faces || []).filter((f) => f && f.bbox && f.bbox.area > 0);', replace: 'const list = (faces || []).filter((f) => f && f.bbox && f.bbox.area > 1);' },
      { id: 'subj-area-invert', description: '默认主体选择最大面积改为最小面积（<）', find: 'if (list[i].bbox.area > bestArea) { bestArea = list[i].bbox.area; best = i; }', replace: 'if (list[i].bbox.area < bestArea || bestArea < 0) { bestArea = list[i].bbox.area; best = i; }' },
    ],
  },
  {
    file: 'assets/js/raw-store.js', tests: ['selftest.mjs'], explicitOnly: true,
    explicit: [
      { id: 'rs-time-double', description: 'RawFrameStore.push 时间戳写入翻倍', find: 'this.t[i] = finite(f.t);', replace: 'this.t[i] = finite(f.t) * 2;' },
      { id: 'rs-valid-swap', description: 'valid 编码 no-face/calibration 互换', find: "this.validCodes[i] = v === 'no-face' ? 1 : v === 'calibration' ? 2 : 0;", replace: "this.validCodes[i] = v === 'no-face' ? 2 : v === 'calibration' ? 1 : 0;" },
      { id: 'rs-decimate-step', description: 'decimate 抽稀步长 k→2k（保留行更稀疏）', find: 'for (let i = 0; i < oldLen; i += k) idxs.push(i);', replace: 'for (let i = 0; i < oldLen; i += 2 * k) idxs.push(i);' },
    ],
  },
  {
    file: 'assets/js/schema.js', tests: ['schema_selftest.mjs'], explicitOnly: true,
    explicit: [
      { id: 'sch-app-invert', description: "validateSessionExport app==='MICRO-X' 判定反转为 !==", find: "if (obj.app !== 'MICRO-X') errors.push(msg(lang, 'app 必须为 MICRO-X', 'app must be MICRO-X'));", replace: "if (obj.app === 'MICRO-X') errors.push(msg(lang, 'app 必须为 MICRO-X', 'app must be MICRO-X'));" },
      { id: 'sch-events-invert', description: 'events 数组校验反转（合法数组报错）', find: "if (!Array.isArray(obj.events)) errors.push(msg(lang, 'events 必须为数组', 'events must be an array'));", replace: "if (Array.isArray(obj.events)) errors.push(msg(lang, 'events 必须为数组', 'events must be an array'));" },
      { id: 'sch-version-invert', description: 'version 字符串校验反转（合法字符串报错）', find: "if (typeof obj.version !== 'string') errors.push(msg(lang, '缺少 version', 'missing version'));", replace: "if (typeof obj.version === 'string') errors.push(msg(lang, '缺少 version', 'missing version'));" },
    ],
  },
];

// ---- 生成候选变异体 ----
function lineMutation(target, li, mutatedLine, category, description) {
  return {
    id: `${target.file}#${category}-L${li + 1}`,
    category, description, lineNo: li, mutatedLine, tests: target.tests,
  };
}
function generateCandidates(target, src) {
  const out = [];
  for (const m of target.explicit || []) {
    if (typeof m.find !== 'string' || !m.find || typeof m.replace !== 'string') continue;
    out.push({ id: `${target.file}#${m.id}`, category: 'explicit', description: m.description || m.id, find: m.find, replace: m.replace, tests: m.tests || target.tests });
  }
  if (target.explicitOnly) return out;
  const lines = src.split(/\r?\n/);
  const skipLine = (raw) => {
    const t = raw.trim();
    return !t || t.startsWith('//') || t.startsWith('*') || t.startsWith('/*') || raw.length > 230;
  };
  // 比较符翻转（仅 if/while/三元/=> 条件行，只取首个匹配）
  let cmp = 0;
  const maxCmp = target.maxCmp ?? 3;
  for (let li = 0; li < lines.length && cmp < maxCmp; li++) {
    const raw = lines[li];
    if (skipLine(raw)) continue;
    const masked = raw.replace(/(['"`])(?:\\.|(?!\1).)*\1/g, (s) => ' '.repeat(s.length));
    if (!/\b(if|while)\s*\(/.test(masked) && !/=>/.test(masked) && !/\?/.test(masked)) continue;
    const re = /(?<![=!<>+\-*/])(<=|>=|<|>)(?!=)/g;
    const m = re.exec(masked);
    if (!m) continue;
    const op = m[1];
    const rep = op === '<' ? '<=' : op === '<=' ? '<' : op === '>' ? '>=' : '>';
    const mutatedLine = raw.slice(0, m.index) + rep + raw.slice(m.index + op.length);
    const cand = lineMutation(target, li, mutatedLine, 'comparator', `比较符 ${op} → ${rep}`);
    out.push(cand);
    cmp += 1;
  }
  // 小数常量 ±15%/18%
  let num = 0;
  const maxNum = target.maxNum ?? 3;
  for (let li = 0; li < lines.length && num < maxNum; li++) {
    const raw = lines[li];
    if (skipLine(raw) || /['"`]/.test(raw)) continue;
    const re = /(?<![\w.])(\d+\.\d+)(?![\w.])/g;
    let m;
    while ((m = re.exec(raw))) {
      const v = Number(m[1]);
      if (!(v >= 0.005 && v <= 5)) continue;
      const nv = v * (num % 2 === 0 ? 0.85 : 1.18);
      const rep = String(Number(nv.toFixed(4)));
      if (rep === m[1]) continue;
      const mutatedLine = raw.slice(0, m.index) + rep + raw.slice(m.index + m[1].length);
      out.push(lineMutation(target, li, mutatedLine, 'numeric', `常量 ${m[1]} → ${rep}`));
      num += 1;
      break;
    }
  }
  // Math.max ↔ Math.min
  let math = 0;
  const maxMath = target.maxMath ?? 1;
  for (let li = 0; li < lines.length && math < maxMath; li++) {
    const raw = lines[li];
    if (skipLine(raw)) continue;
    const m = /Math\.(max|min)\(/.exec(raw);
    if (!m) continue;
    const rep = m[1] === 'max' ? 'min' : 'max';
    const mutatedLine = raw.slice(0, m.index) + `Math.${rep}(` + raw.slice(m.index + m[0].length);
    out.push(lineMutation(target, li, mutatedLine, 'math', `Math.${m[1]} → Math.${rep}`));
    math += 1;
  }
  return out;
}

// ---- 临时工作区 ----
const SKIP_DIRS = new Set(['deploy', 'vendor', 'release', 'samples', '.git', 'node_modules']);
const MAX_COPY_BYTES = 3 * 1024 * 1024;
function copyFilter(src) {
  const base = path.basename(src);
  if (SKIP_DIRS.has(base)) return false;
  if (path.basename(path.dirname(src)) === 'tests' && base === 'artifacts') return false;
  try {
    const st = statSync(src);
    if (st.isFile() && st.size > MAX_COPY_BYTES) return false;
  } catch { return false; }
  return true;
}
const targets = TARGETS.filter((t) => !fileFilter.length || fileFilter.includes(t.file));
if (!targets.length) fail(`--file 未匹配任何目标文件：${fileFilter.join(', ')}\n可选：${TARGETS.map((t) => t.file).join(', ')}`);
const workRoot = mkdtempSync(path.join(os.tmpdir(), 'microx-mutation-'));
const work = path.join(workRoot, 'proj');
let exitCode = 0;
let report = null;
try {
  // 第一百零二批：补复制 sw.js / docs/API.md / .github/workflows/ci.yml，供扩容目标的接线静态契约测试在临时工作区通过
  // P0-4（F-05）：补复制 index.html，供 active_probe_tools 校验主动探针自报控件接线（data-probe-self）在临时工作区通过
  for (const entry of ['assets', 'tests', 'scripts', 'models', 'index.html', 'package.json', 'sw.js', 'docs', '.github', 'README.md']) {
    const srcPath = path.join(ROOT, entry);
    if (!existsSync(srcPath)) continue;
    cpSync(srcPath, path.join(work, entry), { recursive: true, filter: copyFilter });
  }
  const runTest = (testFile, timeout = 60000) => {
    const started = Date.now();
    const r = spawnSync(process.execPath, [path.join(work, 'tests', testFile)], { cwd: work, encoding: 'utf8', timeout, maxBuffer: 8 * 1024 * 1024 });
    const timedOut = r.error && r.error.code === 'ETIMEDOUT';
    return { testFile, exitCode: typeof r.status === 'number' ? r.status : (timedOut ? 124 : 1), timedOut, durationMs: Date.now() - started };
  };
  const uniqueTests = [...new Set(targets.flatMap((t) => t.tests.concat((t.explicit || []).flatMap((m) => m.tests || []))))];
  const baselineResults = {};
  if (baseline) {
    for (const tf of uniqueTests) {
      const res = runTest(tf);
      baselineResults[tf] = { exitCode: res.exitCode, durationMs: res.durationMs };
      if (res.exitCode !== 0) {
        console.error(`基线测试失败（原版应全绿）：tests/${tf} 退出码=${res.exitCode}（临时目录 ${workRoot}）`);
        exitCode = 2;
        break;
      }
    }
  }
  if (exitCode !== 2) {
    const results = [];
    const byFile = {};
    const perFileLimit = maxPerFileOverride != null ? maxPerFileOverride : (mode === 'full' ? Infinity : 1);
    for (const target of targets) {
      const absFile = path.join(work, target.file);
      const original = readFileSync(absFile, 'utf8');
      const allCandidates = generateCandidates(target, original);
      const candidates = allCandidates.slice(0, perFileLimit);
      const originLines = original.split(/\r?\n/);
      byFile[target.file] = { total: 0, killed: 0, survived: 0, invalid: 0, score: null, candidatesGenerated: allCandidates.length, candidatesRun: candidates.length };
      for (const cand of candidates) {
        let mutated = null;
        if (cand.lineNo != null) {
          const linesCopy = originLines.slice();
          linesCopy[cand.lineNo] = cand.mutatedLine;
          mutated = linesCopy.join('\n');
        } else if (cand.find) {
          const count = original.split(cand.find).length - 1;
          if (count !== 1) {
            results.push({ file: target.file, id: cand.id, category: cand.category, description: cand.description, status: 'invalid', reason: `find 出现 ${count} 次（需唯一）`, killedBy: null, durationMs: 0 });
            byFile[target.file].total += 1; byFile[target.file].invalid += 1;
            continue;
          }
          mutated = original.replace(cand.find, cand.replace);
        }
        if (mutated == null || mutated === original) {
          results.push({ file: target.file, id: cand.id, category: cand.category, description: cand.description, status: 'invalid', reason: '变异未改变源码', killedBy: null, durationMs: 0 });
          byFile[target.file].total += 1; byFile[target.file].invalid += 1;
          continue;
        }
        writeFileSync(absFile, mutated, 'utf8');
        try {
          const chk = spawnSync(process.execPath, ['--check', absFile], { encoding: 'utf8', timeout: 15000 });
          if (chk.status !== 0) {
            results.push({ file: target.file, id: cand.id, category: cand.category, description: cand.description, status: 'invalid', reason: '语法非法（node --check 失败）', killedBy: null, durationMs: 0 });
            byFile[target.file].total += 1; byFile[target.file].invalid += 1;
            continue;
          }
          const started = Date.now();
          let killedBy = null; let timedOutAny = false;
          for (const tf of cand.tests) {
            const res = runTest(tf);
            if (res.exitCode !== 0) { killedBy = tf; if (res.timedOut) timedOutAny = true; break; }
          }
          const status = killedBy ? (timedOutAny ? 'timeout' : 'killed') : 'survived';
          const durationMs = Date.now() - started;
          results.push({ file: target.file, id: cand.id, category: cand.category, description: cand.description, status, killedBy, durationMs });
          byFile[target.file].total += 1;
          if (status === 'survived') byFile[target.file].survived += 1; else byFile[target.file].killed += 1;
        } finally {
          writeFileSync(absFile, original, 'utf8');
        }
      }
      const b = byFile[target.file];
      const scorable = b.total - b.invalid;
      b.score = scorable > 0 ? Number((b.killed / scorable).toFixed(4)) : null;
    }
    const total = results.length;
    const invalid = results.filter((r) => r.status === 'invalid').length;
    const killed = results.filter((r) => r.status === 'killed' || r.status === 'timeout').length;
    const survived = results.filter((r) => r.status === 'survived').length;
    const scorable = total - invalid;
    const score = scorable > 0 ? Number((killed / scorable).toFixed(4)) : 0;
    const passed = invalid === 0 && scorable > 0 && score >= minScore;
    report = {
      schema: 'microx-mutation-report',
      version: 1,
      generatedAt: new Date().toISOString(),
      appVersion: APP_VERSION,
      tool: 'scripts/mutation_test.mjs',
      mode: mode === 'full' && maxPerFileOverride == null ? 'full' : 'limited',
      config: { maxPerFile: perFileLimit === Infinity ? null : perFileLimit, minScore, baseline: baseline, files: targets.map((t) => t.file) },
      baseline: baseline ? { ok: true, tests: baselineResults } : { ok: null, skipped: true },
      summary: {
        targets: targets.length, total, killed, survived, invalid, timeout: results.filter((r) => r.status === 'timeout').length,
        scorable, killedRate: score, score, minScore, thresholdPassed: score >= minScore, invalidMutants: invalid, passed,
      },
      byFile,
      survivors: results.filter((r) => r.status === 'survived').map((r) => ({ file: r.file, id: r.id, category: r.category, description: r.description })),
      invalidMutants: results.filter((r) => r.status === 'invalid').map((r) => ({ file: r.file, id: r.id, reason: r.reason })),
      results,
      note: '变异测试仅检验测试套件能否捕获核心逻辑改动，不代表真实数据准确率；quick 模式仅每文件抽样 1 个变异体（CI 门禁），完整基线请用 --full 本地运行并记录在文档。',
    };
    exitCode = passed ? 0 : 1;
  }
} finally {
  if (!keep) { try { rmSync(workRoot, { recursive: true, force: true }); } catch {} }
}
if (!report) { console.error(`变异测试基线/内部错误（临时目录：${keep ? workRoot : '已清理'}）`); process.exit(exitCode || 2); }
const text = JSON.stringify(report, null, 2);
if (outFile) {
  try { writeFileSync(outFile, text + '\n', 'utf8'); } catch (err) { console.error(`无法写入 ${outFile}：${err?.message || err}`); process.exit(2); }
}
console.log(text);
const s = report.summary;
console.error(`\n变异测试（${report.mode}，每文件≤${report.config.maxPerFile ?? '全部'}）：killed=${s.killed}/${s.scorable} survived=${s.survived} invalid=${s.invalid} score=${s.score}（门槛 ${s.minScore}）→ ${s.passed ? 'PASS' : 'FAIL'}${report.survivors.length ? `；存活：${report.survivors.map((x) => x.id).join(', ')}` : ''}${report.invalidMutants.length ? `；无效：${report.invalidMutants.map((x) => `${x.id}(${x.reason})`).join(', ')}` : ''}`);
process.exit(exitCode);
