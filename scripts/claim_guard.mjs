/**
 * scripts/claim_guard.mjs — P0-6（F-08）对外文案声明守卫（纯 Node，无浏览器）
 *
 * 目的：在 CI 拦截把“行为线索提示器 / 合成夹具通过”写成“真实读心/测谎/诊断/准确率保证”的对外文案，
 *       并校验精度契约与置信度语义不变量仍然成立。
 *
 * 扫描对外可见文件：index.html、assets/js/i18n.js、assets/js/psych.js、README.md
 * 规则：
 *  - 正向断言模式（中文/英文）：读心/测谎/看穿内心/读取想法、读心/测谎准确率、准确率数字百分比、100%/绝对准确、保证准确等；
 *    若命中位置前后 24 字符内出现否定词（不/非/勿/禁止/不得/并非/绝不/不是/不代表/不等于/无法/未能/never/not/no/cannot/without/does not/do not），视为边界声明，不计违规；
 *  - 不变量：accuracy-scorecard.json 必须 noAccuracyClaim=true、realDataStatus=real_data_unverified；
 *    docs/模型卡.md 必须保留“不宣称”读心与“禁用场景”声明；i18n 的证据充分度必须标明“未校准/非概率”（英文 uncalibrated / not a probability）。
 *
 * 用法：node scripts/claim_guard.mjs [--json]
 * 退出码：0 通过；1 存在违规/不变量失败（stdout 输出 JSON 报告）；2 参数非法。
 */
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) {
  console.log('用法：node scripts/claim_guard.mjs [--json] [--root DIR]\n退出码：0 通过；1 违规/不变量失败；2 参数非法');
  process.exit(0);
}
let ROOT = DEFAULT_ROOT;
const badArgs = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--json') continue;
  if (args[i] === '--root') {
    const v = args[++i];
    if (!v || v.startsWith('--')) failArg('--root 需要目录参数');
    ROOT = path.resolve(v);
    continue;
  }
  badArgs.push(args[i]);
}
function failArg(msg) {
  console.error(`${msg}\n用法：node scripts/claim_guard.mjs [--json] [--root DIR]`);
  process.exit(2);
}
if (badArgs.length) failArg(`未知参数：${badArgs.join(' ')}`);

const SCAN_FILES = ['index.html', 'assets/js/i18n.js', 'assets/js/psych.js', 'README.md'];
const RULES = [
  { id: 'zh-mindread-positive', re: /(?:可以|能够|能|可|实现|达到|精准|准确|可靠)(?:地)?(?:读心|测谎|看穿内心|读取(?:内心|想法|心思)|判断真假)/g },
  { id: 'zh-mindread-accuracy', re: /(?:读心|测谎)(?:准确率|精度|准确度|准确)/g },
  { id: 'zh-accuracy-number', re: /(?:准确率|精度|准确度)\s*(?:达到|超过|高达|为|约)?\s*\d+(?:\.\d+)?\s*%/g },
  { id: 'zh-absolute-claim', re: /(?:100\s*%|绝对)\s*(?:准确|精确|可靠)/g },
  { id: 'zh-guarantee', re: /(?:保证|确保)(?:准确|正确|可靠|读心|测谎)/g },
  { id: 'en-mindread-positive', re: /\b(?:can|could|will|able to|achieves?|achieving|accurately)\s+(?:reliably\s+)?(?:read (?:your |people'?s? |their )?minds?|detect lies?|lie detection|tell (?:if|whether) (?:someone|a person) is lying)\b/gi },
  { id: 'en-mindread-accuracy', re: /\b(?:mind[- ]reading|lie[- ]detection)\s+(?:accuracy|is accurate|works|reliable)\b/gi },
  { id: 'en-accuracy-number', re: /\b\d+(?:\.\d+)?\s*%\s*accuracy\b/gi },
];
const NEGATION_WINDOW = 24;
const NEGATION_RE = /不|非|勿|禁止|不得|并非|绝不|不是|不代表|不等于|无法|未能|未|无|免|把[“"']|所谓|改写为|而非|never|not|no\b|cannot|can't|without|does not|do not|doesn't|don't|nor\b/i;

const violations = [];
const scanned = [];
for (const rel of SCAN_FILES) {
  const abs = path.join(ROOT, rel);
  if (!existsSync(abs)) {
    violations.push({ file: rel, line: 0, rule: 'missing-file', excerpt: '文件不存在' });
    continue;
  }
  const text = readFileSync(abs, 'utf8');
  const lines = text.split(/\r?\n/);
  scanned.push({ file: rel, lines: lines.length });
  for (const rule of RULES) {
    rule.re.lastIndex = 0;
    let m;
    while ((m = rule.re.exec(text)) != null) {
      if (m[0].length === 0) { rule.re.lastIndex += 1; continue; }
      const start = m.index;
      const end = start + m[0].length;
      // 否定/边界上下文只在同一句内生效（不跨换行或句末标点），避免上一句的“不宣称…”把下一句的断言误豁免
      const sentRawStart = Math.max(text.lastIndexOf('\n', start - 1), text.lastIndexOf('。', start - 1), text.lastIndexOf('！', start - 1), text.lastIndexOf('？', start - 1), text.lastIndexOf('；', start - 1));
      const sentStart = sentRawStart + 1;
      const nextStops = ['\n', '。', '！', '？', '；'].map((ch) => { const i = text.indexOf(ch, end); return i < 0 ? text.length : i; });
      const sentEnd = Math.min(...nextStops);
      const before = text.slice(Math.max(sentStart, start - NEGATION_WINDOW), start);
      const after = text.slice(end, Math.min(sentEnd, end + NEGATION_WINDOW));
      // 否定词出现在命中之前（如“不宣称可以读心”）或紧随其后（如“可以读心——但这是不可能的”）时视为边界声明
      const negated = NEGATION_RE.test(before) || /^\s*(?:[”"'）)]?\s*)?(?:——|--|，|,)?\s*(?:不|并?非|不是|不构成|不代表|不可能|never|not|is not)\b/i.test(after) || /^\s*[”"'）)]?\s*(?:不|并?非|不是)/.test(after);
      if (negated) continue;
      const line = text.slice(0, start).split(/\r?\n/).length;
      violations.push({ file: rel, line, rule: rule.id, excerpt: (lines[line - 1] || '').trim().slice(0, 160) });
    }
  }
}

// 不变量
const invariants = [];
const scorecardPath = path.join(ROOT, 'accuracy-scorecard.json');
let scorecard = null;
try { scorecard = JSON.parse(readFileSync(scorecardPath, 'utf8')); } catch { scorecard = null; }
invariants.push({
  id: 'scorecard-no-accuracy-claim',
  ok: !!(scorecard && scorecard.noAccuracyClaim === true),
  detail: scorecard ? `noAccuracyClaim=${scorecard.noAccuracyClaim}` : '无法读取 accuracy-scorecard.json',
});
invariants.push({
  id: 'scorecard-real-data-unverified',
  ok: !!(scorecard && scorecard.realDataStatus === 'real_data_unverified' && scorecard.contracts?.realDataClosure?.status === 'real_data_unverified'),
  detail: scorecard ? `realDataStatus=${scorecard.realDataStatus}, realDataClosure=${scorecard.contracts?.realDataClosure?.status}` : 'missing',
});
const modelCardPath = path.join(ROOT, 'docs/模型卡.md');
let modelCard = '';
try { modelCard = readFileSync(modelCardPath, 'utf8'); } catch { modelCard = ''; }
invariants.push({
  id: 'model-card-boundary',
  ok: /不宣称/.test(modelCard) && /禁用场景/.test(modelCard) && /测谎/.test(modelCard),
  detail: 'docs/模型卡.md 必须保留“不宣称”与“禁用场景/测谎”声明',
});
const i18nText = existsSync(path.join(ROOT, 'assets/js/i18n.js')) ? readFileSync(path.join(ROOT, 'assets/js/i18n.js'), 'utf8') : '';
invariants.push({
  id: 'confidence-semantics-disclosed',
  ok: /conf\.suff[^:]*:\s*'[^']*(?:未校准|uncalibrated)/.test(i18nText) && /(?:非概率|not a probability)/.test(i18nText),
  detail: 'i18n 的置信度文案必须标明“未校准/非概率”（中英）',
});
const failedInvariants = invariants.filter((x) => !x.ok);
const ok = violations.length === 0 && failedInvariants.length === 0;
const report = {
  schema: 'microx-claim-guard', version: 1, ok,
  scanned, rules: RULES.map((r) => r.id),
  violations, invariants,
  note: '仅扫描对外文案中的正向“读心/测谎/准确率保证”断言与精度契约不变量；带否定词的边界声明不计违规。合成通过不等于真实精度。',
};
console.log(JSON.stringify(report, null, 2));
console.error(`claim guard: ${ok ? 'PASS' : 'FAIL'}（违规 ${violations.length}，失败不变量 ${failedInvariants.length}）`);
process.exit(ok ? 0 : 1);
