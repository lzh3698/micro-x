/**
 * tests/fairness_tools.mjs — EXT-B-06：公平性分层评测工具链纯 Node 回归
 *
 * 覆盖：
 *  - assets/js/fairness.js 纯函数：无元数据提示、布尔/多值元数据展开、缺失元数据警告、
 *    小样本警告、满足最小样本量分组的观察差距警告与阈值；
 *  - scripts/subject_eval.mjs：数据集 subjectMeta 分层、--meta 合并覆盖与 --min-group-size、
 *    分组 micro 指标/警告计数/metaSources、noGeneralizationClaim 与 A02 口径不变；
 *  - 参数错误（缺 --meta 值、非法 --min-group-size、缺失/非法/空元数据文件）退出 2，--help 退出 0。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stratifyFairness, FAIRNESS_DIMENSIONS, FAIRNESS_DEFAULTS, FAIRNESS_INFERENCE_DEFAULTS, bootstrapGroupF1CI, permutationGapTest } from '../assets/js/fairness.js';
import { normalizeFairnessReport, renderFairnessReportHTML, fairnessReportModel } from '../assets/js/fairness-ui.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts', 'subject_eval.mjs');
const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail });
const run = (args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 });
const subj = (subject, TP, FP, FN, f1, durationSec = 10, avgLatencyMs = 100) => ({
  subject, TP, FP, FN, precision: TP + FP ? TP / (TP + FP) : 0, recall: TP + FN ? TP / (TP + FN) : 0,
  f1, durationSec, avgLatencyMs,
});
const sumWarnings = (r) => Object.values(r.dimensions || {}).reduce((s, d) => s + (d.warnings ? d.warnings.length : 0), 0);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'microx-fair-'));
try {
  // 1) 无 subjectMeta
  try {
    const r = stratifyFairness([subj('A', 2, 0, 0, 1)], {});
    const ok = r.schema === 'microx-fairness-report' && r.version === 1
      && r.available === false && r.dimensionsEvaluated.length === 0
      && r.counts.noMetadata === 1 && r.warnings.length === 1 && r.warnings[0].type === 'no-metadata'
      && r.noGeneralizationClaim === true && /通用/.test(r.caveat) && /无偏/.test(r.caveat)
      && r.minGroupSize === FAIRNESS_DEFAULTS.minGroupSize && r.f1GapThreshold === FAIRNESS_DEFAULTS.f1GapThreshold
      && r.dimensionsRequested.length === FAIRNESS_DIMENSIONS.length;
    check('无 subjectMeta：available=false、no-metadata 警告、禁止泛化提示与默认阈值', ok, JSON.stringify({ available: r.available, warnings: r.warnings, counts: r.counts }));
  } catch (err) {
    check('无 subjectMeta：available=false、no-metadata 警告、禁止泛化提示与默认阈值', false, String(err.message || err));
  }

  // 2) 布尔/多值展开、缺失元数据与小样本警告（默认 minGroupSize=5）
  try {
    const subjects = [subj('A', 2, 0, 0, 1), subj('B', 2, 0, 0, 1), subj('C', 2, 0, 0, 1), subj('D', 2, 0, 0, 1)];
    const meta = {
      A: { glasses: true, neurodiversity: ['autism', 'ADHD'], skinTone: 'III' },
      B: { glasses: false, skinTone: 'IV' },
      C: { skinTone: '' },
      D: { glasses: false },
    };
    const r = stratifyFairness(subjects, meta);
    const st = r.dimensions.skinTone || {};
    const gl = r.dimensions.glasses || {};
    const nd = r.dimensions.neurodiversity || {};
    const ok = r.available === true && JSON.stringify(r.dimensionsEvaluated) === JSON.stringify(['skinTone', 'glasses', 'neurodiversity'])
      && r.subjectsWithMeta === 3 && r.totalSubjects === 4
      && gl.groups && gl.groups.yes && gl.groups.no && gl.groups.yes.subjects === 1 && gl.groups.no.subjects === 2
      && JSON.stringify(gl.groups.no.subjectIds) === JSON.stringify(['B', 'D']) && gl.groups.yes.smallSample === true
      && st.groups && st.groups.III && st.groups.IV && st.groups.III.subjects === 1 && st.groups.IV.subjects === 1
      && JSON.stringify(st.missingMetadataSubjects) === JSON.stringify(['C', 'D'])
      && st.warnings.some((w) => w.type === 'missing-metadata' && w.dimension === 'skinTone' && w.subjects === 2)
      && gl.warnings.some((w) => w.type === 'missing-metadata' && w.dimension === 'glasses' && w.subjects === 1 && w.subjectIds[0] === 'C')
      && nd.warnings.some((w) => w.type === 'missing-metadata' && w.dimension === 'neurodiversity' && w.subjects === 3)
      && nd.groups && nd.groups.autism && nd.groups.ADHD
      && JSON.stringify(nd.groups.autism.subjectIds) === JSON.stringify(['A'])
      && JSON.stringify(nd.groups.ADHD.subjectIds) === JSON.stringify(['A'])
      && st.comparable === false && st.maxF1Gap === null && st.observedF1Gap === 0 && st.gapFlag === false
      && st.warnings.some((w) => w.type === 'insufficient-groups')
      && r.counts.smallSample === 6 && r.counts.missingMetadata === 3 && r.counts.insufficientGroups === 3 && r.counts.observedGap === 0 && r.counts.noMetadata === 0
      && r.warningCount === 12 && sumWarnings(r) === r.warningCount && r.warnings.length === r.warningCount
      && r.noGeneralizationClaim === true;
    check('小样本/缺失元数据/布尔与多值元数据：分组排除缺失、展开多值、小样本与不足 2 组警告', ok,
      JSON.stringify({ dims: r.dimensionsEvaluated, counts: r.counts, withMeta: r.subjectsWithMeta, gl: gl.groups && Object.keys(gl.groups), nd: nd.groups && Object.keys(nd.groups), stMissing: st.missingMetadataSubjects }));
  } catch (err) {
    check('小样本/缺失元数据/布尔与多值元数据：分组排除缺失、展开多值、小样本与不足 2 组警告', false, String(err.message || err));
  }

  // 3) 可比较分组的观察差距警告与阈值
  try {
    const subjects = [
      subj('A', 2, 0, 0, 1, 10, 80), subj('B', 2, 0, 0, 1, 10, 120),
      subj('C', 1, 1, 1, 0.5, 10, 200), subj('D', 1, 1, 1, 0.5, 10, 200),
    ];
    const meta = { A: { skinTone: 'III' }, B: { skinTone: 'III' }, C: { skinTone: 'IV' }, D: { skinTone: 'IV' } };
    const r = stratifyFairness(subjects, meta, { minGroupSize: 2 });
    const st = r.dimensions.skinTone || {};
    const g3 = st.groups?.III || {};
    const g4 = st.groups?.IV || {};
    const gapW = (st.warnings || []).find((w) => w.type === 'observed-gap');
    const rHigh = stratifyFairness(subjects, meta, { minGroupSize: 2, f1GapThreshold: 0.6 });
    const stHigh = rHigh.dimensions.skinTone || {};
    // 批次 80 变异门禁：差距恰等于阈值时仍须触发（>= 而非 >）
    const rEq = stratifyFairness(subjects, meta, { minGroupSize: 2, f1GapThreshold: 0.5 });
    const stEq = rEq.dimensions.skinTone || {};
    const ok = st.comparable === true && st.adequateGroups.join(',') === 'III,IV'
      && st.maxF1Gap === 0.5 && st.gapFlag === true && st.observedF1Gap === 0.5
      && gapW && gapW.gap === 0.5 && gapW.worstGroup === 'IV' && gapW.bestGroup === 'III' && gapW.worstF1 === 0.5 && gapW.bestF1 === 1
      && /描述性观察/.test(gapW.message)
      && r.counts.observedGap === 1 && r.counts.smallSample === 0 && r.counts.insufficientGroups === 0
      && g3.subjects === 2 && g3.labels === 4 && g3.TP === 4 && g3.FP === 0 && g3.FN === 0 && g3.precision === 1 && g3.recall === 1 && g3.f1 === 1
      && g3.macroF1 === 1 && g3.worstSubjectF1 === 1 && g3.falseAlarmsPerMinute === 0 && g3.avgLatencyMs === 100 && g3.smallSample === false
      && g4.subjects === 2 && g4.labels === 4 && g4.TP === 2 && g4.FP === 2 && g4.FN === 2 && g4.precision === 0.5 && g4.recall === 0.5 && g4.f1 === 0.5
      && g4.macroF1 === 0.5 && g4.worstSubjectF1 === 0.5 && g4.falseAlarmsPerMinute === 6 && g4.avgLatencyMs === 200 && g4.smallSample === false
      && stHigh.comparable === true && stHigh.maxF1Gap === 0.5 && stHigh.gapFlag === false && !(stHigh.warnings || []).some((w) => w.type === 'observed-gap')
      && stEq.comparable === true && stEq.maxF1Gap === 0.5 && stEq.gapFlag === true && (stEq.warnings || []).some((w) => w.type === 'observed-gap');
    check('可比较分组（≥minGroupSize）：micro 指标聚合正确，F1 差距≥阈值（含恰等于阈值）触发描述性 observed-gap 警告，阈值提高后不触发', ok,
      JSON.stringify({ st: { comparable: st.comparable, maxF1Gap: st.maxF1Gap, gapFlag: st.gapFlag, warnings: st.warnings }, g3, g4, high: { gapFlag: stHigh.gapFlag, warnings: stHigh.warnings }, eq: { gapFlag: stEq.gapFlag, warnings: stEq.warnings } }));
  } catch (err) {
    check('可比较分组（≥minGroupSize）：micro 指标聚合正确，F1 差距≥阈值触发描述性 observed-gap 警告，阈值提高后不触发', false, String(err.message || err));
  }

  // 合成 4 受试者数据集（每受试者 2 个 AU 事件）
  const frames = [];
  const labels = [];
  for (const sub of ['S01', 'S02', 'S03', 'S04']) {
    for (let i = 0; i < 180; i++) {
      const t = i / 30;
      const g1 = Math.exp(-((t - 2.0) ** 2) / (2 * 0.07 * 0.07));
      const g2 = Math.exp(-((t - 5.0) ** 2) / (2 * 0.07 * 0.07));
      frames.push({ subject: sub, t, au: { AU4: 0.62 * g1, AU12: 0.62 * g2 }, eyesClosed: 0, stability: 1, quality: 1 });
    }
    labels.push({ subject: sub, au: 'AU4', tStart: 2.0, tEnd: 2.3 });
    labels.push({ subject: sub, au: 'AU12', tStart: 5.0, tEnd: 5.3 });
  }
  const dataset = {
    name: 'fairness-probe', version: 'v1', frames, labels,
    subjectMeta: {
      S01: { skinTone: 'III', glasses: false },
      S02: { skinTone: 'III', glasses: true },
      S03: { skinTone: 'IV', glasses: true },
      S04: { skinTone: 'IV', glasses: false },
    },
  };
  const dsFile = path.join(tmp, 'dataset.json');
  fs.writeFileSync(dsFile, JSON.stringify(dataset), 'utf8');

  // 4) CLI：数据集 subjectMeta 默认分层 + --json 兼容
  try {
    const r = run([dsFile, '--json']);
    if (r.status !== 0) throw new Error(`退出码=${r.status} stderr=${r.stderr}`);
    const d = JSON.parse(r.stdout);
    const f = d.fairness || {};
    const st = f.dimensions?.skinTone || {};
    const gl = f.dimensions?.glasses || {};
    const ok = d.subjectCount === 4 && d.micro.TP === 8 && d.micro.FP === 0 && d.micro.FN === 0 && d.micro.f1 === 1
      && f.schema === 'microx-fairness-report' && f.available === true
      && JSON.stringify(f.dimensionsEvaluated) === JSON.stringify(['skinTone', 'glasses'])
      && f.totalSubjects === 4 && f.subjectsWithMeta === 4 && f.minGroupSize === 5 && f.f1GapThreshold === 0.1
      && JSON.stringify(f.metaSources) === JSON.stringify(['fairness-probe:subjectMeta'])
      && st.groups?.III?.subjects === 2 && JSON.stringify(st.groups.III.subjectIds) === JSON.stringify(['S01', 'S02'])
      && st.groups.III.TP === 4 && st.groups.III.f1 === 1 && st.groups.III.smallSample === true
      && st.groups?.IV?.subjects === 2 && JSON.stringify(st.groups.IV.subjectIds) === JSON.stringify(['S03', 'S04'])
      && st.comparable === false && st.maxF1Gap === null && st.gapFlag === false
      && JSON.stringify(st.missingMetadataSubjects) === JSON.stringify([])
      && gl.groups?.no?.subjects === 2 && JSON.stringify(gl.groups.no.subjectIds) === JSON.stringify(['S01', 'S04'])
      && gl.groups?.yes?.subjects === 2 && JSON.stringify(gl.groups.yes.subjectIds) === JSON.stringify(['S02', 'S03'])
      && f.counts.smallSample === 4 && f.counts.insufficientGroups === 2 && f.counts.missingMetadata === 0 && f.counts.observedGap === 0
      && f.warningCount === 6 && sumWarnings(f) === f.warningCount
      && f.noGeneralizationClaim === true && /通用/.test(f.caveat)
      && /公平性分层/.test(r.stderr);
    check('CLI 数据集 subjectMeta：输出 fairness（6 维度请求/2 维度评估、分组 micro、小样本与不足组警告、metaSources、禁止泛化提示）且 A02 指标不变', ok,
      JSON.stringify({ counts: f.counts, dims: f.dimensionsEvaluated, metaSources: f.metaSources, st: { III: st.groups?.III, IV: st.groups?.IV, warnings: st.warnings }, gl: { no: gl.groups?.no, yes: gl.groups?.yes }, stderr: r.stderr.slice(-220) }));
  } catch (err) {
    check('CLI 数据集 subjectMeta：输出 fairness（6 维度请求/2 维度评估、分组 micro、小样本与不足组警告、metaSources、禁止泛化提示）且 A02 指标不变', false, String(err.message || err));
  }

  // 5) CLI：--meta 合并覆盖 + --min-group-size 2
  try {
    const metaFile = path.join(tmp, 'meta.json');
    fs.writeFileSync(metaFile, JSON.stringify({
      subjectMeta: {
        S01: { glasses: false },
        S02: { glasses: false, facialHair: 'beard' },
        S03: { facialHair: 'none' },
        S04: { facialHair: 'beard' },
      },
    }), 'utf8');
    const r = run([dsFile, '--meta', metaFile, '--min-group-size', '2']);
    if (r.status !== 0) throw new Error(`退出码=${r.status} stderr=${r.stderr}`);
    const d = JSON.parse(r.stdout);
    const f = d.fairness || {};
    const st = f.dimensions?.skinTone || {};
    const gl = f.dimensions?.glasses || {};
    const fh = f.dimensions?.facialHair || {};
    const ok = d.subjectCount === 4 && d.micro.TP === 8
      && JSON.stringify(f.dimensionsEvaluated) === JSON.stringify(['skinTone', 'glasses', 'facialHair'])
      && f.minGroupSize === 2 && f.totalSubjects === 4 && f.subjectsWithMeta === 4
      && f.metaSources.length === 2 && f.metaSources[0] === 'fairness-probe:subjectMeta' && f.metaSources[1] === 'meta.json'
      && st.comparable === true && st.adequateGroups.join(',') === 'III,IV' && st.maxF1Gap === 0 && st.gapFlag === false
      && st.warnings.length === 0
      && gl.groups?.yes?.subjects === 1 && JSON.stringify(gl.groups.yes.subjectIds) === JSON.stringify(['S03'])
      && gl.groups?.no?.subjects === 3 && JSON.stringify(gl.groups.no.subjectIds) === JSON.stringify(['S01', 'S02', 'S04'])
      && gl.comparable === false && gl.groups.yes.smallSample === true
      && fh.groups?.beard?.subjects === 2 && JSON.stringify(fh.groups.beard.subjectIds) === JSON.stringify(['S02', 'S04'])
      && fh.groups?.none?.subjects === 1 && JSON.stringify(fh.missingMetadataSubjects) === JSON.stringify(['S01'])
      && fh.comparable === false
      && f.counts.smallSample === 2 && f.counts.missingMetadata === 1 && f.counts.insufficientGroups === 2 && f.counts.observedGap === 0
      && f.warningCount === 5 && sumWarnings(f) === f.warningCount
      && f.noGeneralizationClaim === true;
    check('CLI --meta 合并覆盖 + --min-group-size 2：glasses 覆盖生效、facialHair 合并、skinTone 可比较（gap=0 不告警）、警告计数与 metaSources 正确', ok,
      JSON.stringify({ dims: f.dimensionsEvaluated, counts: f.counts, metaSources: f.metaSources, st: { comparable: st.comparable, maxF1Gap: st.maxF1Gap, adequate: st.adequateGroups }, gl: gl.groups, fh: { beard: fh.groups?.beard, none: fh.groups?.none, missing: fh.missingMetadataSubjects } }));
  } catch (err) {
    check('CLI --meta 合并覆盖 + --min-group-size 2：glasses 覆盖生效、facialHair 合并、skinTone 可比较（gap=0 不告警）、警告计数与 metaSources 正确', false, String(err.message || err));
  }

  // 6) 参数错误与 --help
  try {
    const badMeta = path.join(tmp, 'bad-meta.json');
    const emptyMeta = path.join(tmp, 'empty-meta.json');
    fs.writeFileSync(badMeta, '{bad json', 'utf8');
    fs.writeFileSync(emptyMeta, '{}', 'utf8');
    const missingVal = run(['--meta']);
    const badMin = run(['--min-group-size', '0', dsFile]);
    const missingFile = run([dsFile, '--meta', path.join(tmp, 'no-such-meta.json')]);
    const invalidJson = run([dsFile, '--meta', badMeta]);
    const empty = run([dsFile, '--meta', emptyMeta]);
    const help = run(['--help']);
    const ok = missingVal.status === 2 && /--meta/.test(missingVal.stderr)
      && badMin.status === 2 && /正整数/.test(badMin.stderr)
      && missingFile.status === 2 && /无法读取元数据/.test(missingFile.stderr)
      && invalidJson.status === 2 && /无法读取元数据/.test(invalidJson.stderr)
      && empty.status === 2 && /没有有效的受试者条目/.test(empty.stderr)
      && help.status === 0 && /用法/.test(help.stdout) && /--meta/.test(help.stdout) && /--min-group-size/.test(help.stdout);
    check('参数校验：--meta 缺值/缺文件/坏 JSON/空条目与非法 --min-group-size 退出 2，--help 退出 0', ok,
      JSON.stringify({ missingVal: missingVal.status, badMin: badMin.status, missingFile: missingFile.status, invalidJson: invalidJson.status, empty: empty.status, help: help.status }));
  } catch (err) {
    check('参数校验：--meta 缺值/缺文件/坏 JSON/空条目与非法 --min-group-size 退出 2，--help 退出 0', false, String(err.message || err));
  }

  // 7) 展示层纯函数：报告归一化、双语 HTML、转义与警告级别
  try {
    const subjects = [
      subj('A', 2, 0, 0, 1, 10, 80), subj('B', 2, 0, 0, 1, 10, 120),
      subj('C', 1, 1, 1, 0.5, 10, 200), subj('D', 1, 1, 1, 0.5, 10, 200),
    ];
    const meta = { A: { skinTone: 'III' }, B: { skinTone: 'III' }, C: { skinTone: 'IV' }, D: { skinTone: 'IV' } };
    const gap = stratifyFairness(subjects, meta, { minGroupSize: 2 });
    const wrapped = normalizeFairnessReport({ note: 'wrapper', fairness: gap });
    const raw = normalizeFairnessReport(gap);
    let rejects = 0;
    for (const bad of [null, {}, { schema: 'wrong' }, { fairness: { schema: 'microx-fairness-report' } }]) {
      try { normalizeFairnessReport(bad); } catch { rejects += 1; }
    }
    const html = renderFairnessReportHTML({ fairness: gap }, 'zh');
    const modelEn = fairnessReportModel({ fairness: gap }, 'en');
    const en = renderFairnessReportHTML({ fairness: gap }, 'en');
    const empty = renderFairnessReportHTML({ fairness: stratifyFairness([subj('A', 1, 0, 0, 1)], {}) }, 'zh');
    const xr = JSON.parse(JSON.stringify(gap));
    const xssKey = 'IV<img src=x onerror="window.__mxXss=1">';
    const st = xr.dimensions.skinTone;
    st.groups[xssKey] = st.groups.IV;
    delete st.groups.IV;
    st.adequateGroups = st.adequateGroups.map((v) => (v === 'IV' ? xssKey : v));
    for (const w of st.warnings || []) if (w.type === 'observed-gap') w.worstGroup = xssKey;
    for (const w of xr.warnings || []) if (w.type === 'observed-gap') w.worstGroup = xssKey;
    const xhtml = renderFairnessReportHTML(xr, 'zh');
    const enHasCjk = /[\u3400-\u9fff]/.test(en.replace(/<[^>]+>/g, ' '));
    const ok = wrapped.schema === 'microx-fairness-report' && raw.schema === 'microx-fairness-report'
      && wrapped.counts.observedGap === 1 && rejects === 4
      && html.includes('data-fairness-report="1"') && html.includes('data-banner-level="gap"')
      && html.includes('data-fairness-banner="1"') && html.includes('data-warning-type="observed-gap"')
      && html.includes('data-fairness-table="skinTone"') && html.includes('data-fairness-group="III"')
      && html.includes('data-fairness-group="IV"') && html.includes('data-fairness-caveat="1"')
      && /描述性警告/.test(html) && /不得据此宣称/.test(html) && /无偏/.test(html) && /通用/.test(html)
      && /4\/0\/0|2\/2\/2/.test(html)
      && modelEn.level === 'gap' && modelEn.dimensions.length === 1 && modelEn.dimensions[0].gapFlag === true
      && modelEn.dimensions[0].groups.length === 2 && modelEn.dimensions[0].groups[1].f1 === 0.5
      && en.includes('Descriptive warning') && en.includes('Precision') && en.includes('Observed gap')
      && en.includes('not statistical significance') && en.includes('must not be used to claim')
      && enHasCjk === false
      && empty.includes('data-banner-level="caution"') && empty.includes('fairness-not-available')
      && /subjectMeta/.test(empty) && /通用/.test(empty)
      && xhtml.includes('&lt;img src=x onerror=&quot;window.__mxXss=1&quot;&gt;') && !xhtml.includes('<img ');
    check('公平性展示层：外层/裸报告归一化与非法拒绝、中文差距警告/指标表/禁止泛化提示、英文无中文残留、动态字段转义、无元数据提示', ok,
      JSON.stringify({ rejects, level: modelEn.level, enHasCjk, emptyLevel: /data-banner-level="(\w+)"/.exec(empty)?.[1], xssEscaped: xhtml.includes('&lt;img') }));
  } catch (err) {
    check('公平性展示层：外层/裸报告归一化与非法拒绝、中文差距警告/指标表/禁止泛化提示、英文无中文残留、动态字段转义、无元数据提示', false, String(err.message || err));
  }

  // 8) 展示层：其余警告类型（小样本/缺失元数据/分组不足）、caution/ok 横幅与英文无中文残留
  try {
    const warnSubjects = [
      subj('A', 1, 0, 0, 1, 10, 80), subj('B', 1, 0, 0, 1, 10, 90), subj('C', 0, 0, 1, 0, 10, 100),
    ];
    const warnMeta = { A: { skinTone: 'III' }, B: { skinTone: 'IV' } }; // C 缺 skinTone
    const warnReport = stratifyFairness(warnSubjects, warnMeta, { minGroupSize: 2 });
    const zhWarn = renderFairnessReportHTML({ fairness: warnReport }, 'zh');
    const enWarn = renderFairnessReportHTML({ fairness: warnReport }, 'en');
    const warnTypes = new Set(warnReport.warnings.map((w) => w.type));
    const enWarnText = enWarn.replace(/<[^>]+>/g, ' ');
    const noMeta = stratifyFairness(warnSubjects, {});
    const zhNoMeta = renderFairnessReportHTML({ fairness: noMeta }, 'zh');
    const enNoMeta = renderFairnessReportHTML({ fairness: noMeta }, 'en');
    const sameF1 = [
      subj('A', 1, 0, 0, 1, 10, 80), subj('B', 1, 0, 0, 1, 10, 90),
      subj('C', 1, 0, 0, 1, 10, 100), subj('D', 1, 0, 0, 1, 10, 110),
    ];
    const sameMeta = { A: { skinTone: 'III' }, B: { skinTone: 'III' }, C: { skinTone: 'IV' }, D: { skinTone: 'IV' } };
    const okReport = stratifyFairness(sameF1, sameMeta, { minGroupSize: 2 });
    const zhOk = renderFairnessReportHTML({ fairness: okReport }, 'zh');
    const enOk = renderFairnessReportHTML({ fairness: okReport }, 'en');
    const ok = warnTypes.has('small-sample') && warnTypes.has('missing-metadata') && warnTypes.has('insufficient-groups')
      && warnTypes.has('observed-gap') === false
      && zhWarn.includes('data-banner-level="caution"') && zhWarn.includes('data-warning-type="small-sample"')
      && zhWarn.includes('data-warning-type="missing-metadata"') && zhWarn.includes('data-warning-type="insufficient-groups"')
      && zhWarn.includes('data-small-sample="1"') && /小样本/.test(zhWarn) && /名受试者缺少/.test(zhWarn) && /不做组间差异比较/.test(zhWarn)
      && /Small sample/.test(enWarn) && /Missing metadata/.test(enWarn) && /Insufficient comparable groups/.test(enWarn)
      && /insufficient for between-group comparison/.test(enWarn) && /do not claim/.test(enWarn)
      && !/[\u3400-\u9fff]/.test(enWarnText) && /Skin tone/.test(enWarn)
      && /notice\(s\)/.test(enWarn)
      && /fairness-banner is-caution/.test(enNoMeta) && zhNoMeta.includes('data-warning-type="no-metadata"')
      && /无法进行公平性分层/.test(zhNoMeta) && /不得/.test(zhNoMeta)
      && /fairness-banner is-caution/.test(enNoMeta) && /no usable stratification metadata/.test(enNoMeta)
      && /no unbiased\/general claim can be made/.test(enNoMeta)
      && !/[\u3400-\u9fff]/.test(enNoMeta.replace(/<[^>]+>/g, ' '))
      && /data-banner-level="ok"/.test(zhOk) && /data-banner-level="ok"/.test(enOk)
      && /未触发组间差距警告/.test(zhOk) && /描述性统计/.test(zhOk)
      && /No between-group gap warning/.test(enOk) && /descriptive/i.test(enOk)
      && !/[\u3400-\u9fff]/.test(enOk.replace(/<[^>]+>/g, ' '));
    check('公平性展示层：小样本/缺失元数据/分组不足警告与 caution 横幅、无元数据提示、无差距 ok 横幅，中英渲染且英文无中文残留',
      ok, JSON.stringify({ types: [...warnTypes], zhWarn: zhWarn.slice(0, 220), enNoMetaCjk: /[\u3400-\u9fff]/.test(enNoMeta.replace(/<[^>]+>/g, ' ')), okLevel: /data-banner-level="(\w+)"/.exec(zhOk)?.[1] }));
  } catch (err) {
    check('公平性展示层：小样本/缺失元数据/分组不足警告与 caution 横幅、无元数据提示、无差距 ok 横幅，中英渲染且英文无中文残留', false, String(err.message || err));
  }

  // 9) 探索性统计推断纯函数：bootstrap CI 确定性与边界、置换检验 p 值与样本不足
  try {
    const good = [subj('G1', 4, 0, 0, 1), subj('G2', 4, 0, 0, 1), subj('G3', 4, 0, 0, 1), subj('G4', 4, 0, 0, 1), subj('G5', 4, 0, 0, 1), subj('G6', 2, 2, 2, 0.5)];
    const poor = [subj('P1', 1, 2, 3, 0.286), subj('P2', 1, 2, 3, 0.286), subj('P3', 1, 2, 3, 0.286), subj('P4', 1, 2, 3, 0.286), subj('P5', 1, 2, 3, 0.286)];
    const ciA1 = bootstrapGroupF1CI(good, { bootstrap: 120, seed: 11, alpha: 0.05 });
    const ciA2 = bootstrapGroupF1CI(good, { bootstrap: 120, seed: 11, alpha: 0.05 });
    const ciPoor = bootstrapGroupF1CI(poor, { bootstrap: 120, seed: 11, alpha: 0.05 });
    const ciTiny = bootstrapGroupF1CI([good[0]], { bootstrap: 120, seed: 11 });
    const ciEmpty = bootstrapGroupF1CI([], {});
    const ciClamped = bootstrapGroupF1CI(good, { bootstrap: 5, seed: 11 });
    const perm1 = permutationGapTest(good, poor, { permutations: 300, seed: 5, alpha: 0.05 });
    const perm2 = permutationGapTest(good, poor, { permutations: 300, seed: 5, alpha: 0.05 });
    const permSame = permutationGapTest(good, good, { permutations: 200, seed: 5 });
    const permEmpty = permutationGapTest(good, [], { permutations: 100, seed: 5 });
    const expGap = Math.abs(ciA1.observedF1 - ciPoor.observedF1);
    const ok = FAIRNESS_INFERENCE_DEFAULTS.bootstrap === 300 && FAIRNESS_INFERENCE_DEFAULTS.permutations === 1000
      && FAIRNESS_INFERENCE_DEFAULTS.alpha === 0.05 && FAIRNESS_INFERENCE_DEFAULTS.seed === 42
      && ciA1.subjects === 6 && ciA1.resamples === 120 && ciA1.seed === 11 && ciA1.alpha === 0.05
      && ciA1.insufficientData === false && ciA1.validResamples === 120 && ciA1.exploratoryOnly === true
      && ciA1.ciLow >= 0 && ciA1.ciHigh <= 1 && ciA1.ciLow <= ciA1.observedF1 && ciA1.observedF1 <= ciA1.ciHigh
      && ciA1.ciLow === ciA2.ciLow && ciA1.ciHigh === ciA2.ciHigh && ciA1.observedF1 === ciA2.observedF1
      && ciPoor.ciLow >= 0 && ciPoor.ciHigh <= 1 && ciPoor.observedF1 < ciA1.observedF1
      && ciTiny.insufficientData === true && ciTiny.ciLow === null && ciTiny.ciHigh === null && ciTiny.resamples === 0
      && ciEmpty.insufficientData === true && ciEmpty.subjects === 0
      && ciClamped.resamples === 10 && ciClamped.insufficientData === false
      && perm1.groupA.subjects === 6 && perm1.groupB.subjects === 5 && perm1.permutations === 300 && perm1.seed === 5
      && perm1.observedGap === Number(expGap.toFixed(4)) && perm1.exploratoryOnly === true && perm1.multiplicityAdjusted === false
      && perm1.pValue >= 0 && perm1.pValue <= 1 && perm1.pValue === perm2.pValue && perm1.exceed === perm2.exceed
      && perm1.pValue <= 0.05 && ciA1.observedF1 > ciPoor.observedF1
      && permSame.observedGap === 0 && permSame.pValue === 1
      && permEmpty.insufficientData === true && permEmpty.pValue === null;
    check('探索性推断纯函数：bootstrap 受试者级 CI 确定性/边界/受试者<2 与空组保护/重采样数钳制；置换检验分离组 p≤0.05、相同组 p=1、空组保护、同种子可复现', ok,
      JSON.stringify({ ciA1, ciPoor, ciTiny, perm1, permSame, permEmpty }));
  } catch (err) {
    check('探索性推断纯函数：bootstrap 受试者级 CI 确定性/边界/受试者<2 与空组保护/重采样数钳制；置换检验分离组 p≤0.05、相同组 p=1、空组保护、同种子可复现', false, String(err.message || err));
  }

  // 10) stratifyFairness 接入：默认不输出 inference；开启后按维度附加探索性推断（含不可比较维度说明与确定性）
  try {
    const subjects = [
      subj('A', 3, 0, 0, 1), subj('B', 2, 0, 1, 0.8), subj('C', 3, 0, 0, 1),
      subj('D', 1, 2, 2, 0.333), subj('E', 1, 1, 2, 0.4), subj('F', 1, 2, 2, 0.333),
    ];
    const meta = {
      A: { skinTone: 'III', glasses: false }, B: { skinTone: 'III', glasses: false }, C: { skinTone: 'III', glasses: true },
      D: { skinTone: 'IV', glasses: false }, E: { skinTone: 'IV' }, F: { skinTone: 'IV', glasses: true },
    };
    const base = stratifyFairness(subjects, meta, { minGroupSize: 2 });
    const inf1 = stratifyFairness(subjects, meta, { minGroupSize: 2, inference: { bootstrap: 80, permutations: 150, seed: 9, alpha: 0.1 } });
    const inf2 = stratifyFairness(subjects, meta, { minGroupSize: 2, inference: { bootstrap: 80, permutations: 150, seed: 9, alpha: 0.1 } });
    const st = inf1.dimensions.skinTone || {};
    const gl = inf1.dimensions.glasses || {};
    const si = st.inference || {};
    const gi = gl.inference || {};
    const ok = !('inference' in base) && !('inference' in (base.dimensions.skinTone || {}))
      && inf1.inference && inf1.inference.requested === true && inf1.inference.performedDimensions === 2
      && inf1.inference.bootstrap === 80 && inf1.inference.permutations === 150 && inf1.inference.seed === 9 && inf1.inference.alpha === 0.1
      && inf1.inference.exploratoryOnly === true && inf1.inference.multiplicityAdjusted === false
      && /探索性/.test(inf1.inference.caveat)
      && si.performed === true && si.alpha === 0.1 && si.bootstrap === 80 && si.permutations === 150 && si.seed === 9
      && si.ciPercent === 90 && si.exploratoryOnly === true && si.multiplicityAdjusted === false
      && si.pair && si.pair.worstGroup === 'IV' && si.pair.bestGroup === 'III' && si.pair.observedGap === st.maxF1Gap
      && si.pair.worstF1 === 0.353 && si.pair.bestF1 === 0.941 && si.pair.pValue >= 0 && si.pair.pValue <= 1
      && si.pair.exploratoryOnly === true && si.pair.multiplicityAdjusted === false
      && si.groups && si.groups.III && si.groups.IV && si.groups.III.ciLow <= si.groups.III.observedF1 && si.groups.III.observedF1 <= si.groups.III.ciHigh
      && si.groups.IV.subjects === 3 && si.comparisons === 1
      && gi.performed === true && gi.pair && gi.pair.worstGroup === 'yes' && gi.pair.bestGroup === 'no' && gi.pair.observedGap === gl.maxF1Gap
      && gi.pair.pValue === 1 && gi.groups && gi.groups.no.subjects === 3 && gi.groups.yes.subjects === 2
      && gl.comparable === true && gl.maxF1Gap === 0.039
      && JSON.stringify(inf1.dimensions.skinTone.inference) === JSON.stringify(inf2.dimensions.skinTone.inference)
      && JSON.stringify(inf1.dimensions.glasses.inference) === JSON.stringify(inf2.dimensions.glasses.inference)
      && JSON.stringify(inf1.inference) === JSON.stringify(inf2.inference)
      && base.dimensions.skinTone.maxF1Gap === st.maxF1Gap && base.warningCount === inf1.warningCount;
    // 不可比较维度（受试者不足 minGroupSize）应标记 performed=false / insufficient-groups
    const small = stratifyFairness([subj('A', 2, 0, 0, 1), subj('B', 1, 0, 1, 0.8), subj('C', 2, 0, 0, 1), subj('D', 1, 2, 2, 0.333)], { A: { skinTone: 'III' }, B: { skinTone: 'III' }, C: { skinTone: 'IV' }, D: { skinTone: 'IV' } }, { minGroupSize: 3, inference: { bootstrap: 40, permutations: 60, seed: 2 } });
    const smallInf = small.dimensions.skinTone?.inference || {};
    const smallOk = small.inference?.performedDimensions === 0 && small.dimensions.skinTone.comparable === false
      && smallInf.performed === false && smallInf.reason === 'insufficient-groups';
    if (!ok || !smallOk) throw new Error(JSON.stringify({ ok, smallOk, smallInf, baseHasInf: 'inference' in base, rootInf: inf1.inference, si, gi }));
    check('stratifyFairness：默认输出不变（无 inference 字段）；开启 inference 后为可比较维度附加探索性推断（组 CI、最差/最佳置换 p/α/重采样/种子、非校正标记）、不可比较维度标记 insufficient-groups，同种子可复现', true);
  } catch (err) {
    check('stratifyFairness：默认输出不变（无 inference 字段）；开启 inference 后为可比较维度附加探索性推断（组 CI、最差/最佳置换 p、α/重采样/种子、非校正标记）且不可比较维度标记 insufficient-groups、同种子可复现', false, String(err.message || err));
  }

  // 11) CLI：--inference/--bootstrap/--permutations/--inference-seed/--alpha 与参数校验
  try {
    const bad = [];
    const expect2 = (label, args, re) => {
      const r = run(args);
      if (r.status !== 2 || !re.test(r.stderr || '')) bad.push({ label, status: r.status, stderr: (r.stderr || '').slice(0, 160) });
    };
    const rInf = run([dsFile, '--min-group-size', '2', '--inference', '--bootstrap', '80', '--permutations', '200', '--inference-seed', '7', '--alpha', '0.1']);
    if (rInf.status !== 0) throw new Error(`--inference 退出码=${rInf.status} stderr=${rInf.stderr}`);
    const dInf = JSON.parse(rInf.stdout);
    const f = dInf.fairness || {};
    const st = f.dimensions?.skinTone || {};
    const gl = f.dimensions?.glasses || {};
    const si = st.inference || {};
    const infOk = f.inference && f.inference.requested === true && f.inference.performedDimensions === 2
      && f.inference.bootstrap === 80 && f.inference.permutations === 200 && f.inference.seed === 7 && f.inference.alpha === 0.1
      && f.inference.exploratoryOnly === true && f.inference.multiplicityAdjusted === false
      && si.performed === true && si.ciPercent === 90 && si.pair && si.pair.worstGroup === 'III' && si.pair.bestGroup === 'IV'
      && si.pair.observedGap === 0 && si.pair.pValue === 1 && si.pair.permutations === 200
      && si.groups?.III?.ciLow === 1 && si.groups?.III?.ciHigh === 1 && si.groups?.IV?.ciLow === 1 && si.groups?.IV?.ciHigh === 1
      && gl.inference?.performed === true && gl.inference?.groups?.no?.subjects === 2 && gl.inference?.groups?.yes?.subjects === 2
      && gl.inference?.groups?.no?.ciLow === 1 && gl.inference?.groups?.yes?.ciHigh === 1
      && /探索性推断 2 维度/.test(rInf.stderr);
    const rBootOnly = run([dsFile, '--min-group-size', '2', '--bootstrap', '40']);
    const dBoot = rBootOnly.status === 0 ? JSON.parse(rBootOnly.stdout) : null;
    const bootOnlyOk = !!dBoot && dBoot.fairness?.inference?.requested === true && dBoot.fairness.inference.bootstrap === 40
      && dBoot.fairness.inference.permutations === FAIRNESS_INFERENCE_DEFAULTS.permutations && dBoot.fairness.inference.seed === 42
      && dBoot.fairness.inference.alpha === 0.05 && dBoot.fairness.dimensions?.skinTone?.inference?.pair?.pValue === 1;
    const rPlain = run([dsFile]);
    const dPlain = rPlain.status === 0 ? JSON.parse(rPlain.stdout) : null;
    const plainOk = !!dPlain && !('inference' in (dPlain.fairness || {})) && !('inference' in (dPlain.fairness?.dimensions?.skinTone || {}));
    expect2('--bootstrap 缺值', [dsFile, '--bootstrap'], /--bootstrap 需要参数值/);
    expect2('--permutations 缺值', [dsFile, '--permutations'], /--permutations 需要参数值/);
    expect2('--inference-seed 缺值', [dsFile, '--inference-seed'], /--inference-seed 需要参数值/);
    expect2('--alpha 缺值', [dsFile, '--alpha'], /--alpha 需要参数值/);
    expect2('--bootstrap 低于下限', [dsFile, '--bootstrap', '5'], /--bootstrap 需要在 10–2000 之间/);
    expect2('--bootstrap 超过上限', [dsFile, '--bootstrap', '5000'], /--bootstrap 需要在 10–2000 之间/);
    expect2('--bootstrap 非整数', [dsFile, '--bootstrap', 'abc'], /--bootstrap 需要非负整数/);
    expect2('--permutations 低于下限', [dsFile, '--permutations', '10'], /--permutations 需要在 50–20000 之间/);
    expect2('--permutations 非整数', [dsFile, '--permutations', '1.5'], /--permutations 需要非负整数/);
    expect2('--inference-seed 负数', [dsFile, '--inference-seed', '-1'], /--inference-seed 需要非负整数/);
    expect2('--alpha=0', [dsFile, '--alpha', '0'], /--alpha 需要 \(0,1\)/);
    expect2('--alpha=1', [dsFile, '--alpha', '1'], /--alpha 需要 \(0,1\)/);
    expect2('--alpha 非数值', [dsFile, '--alpha', 'abc'], /--alpha 需要 \(0,1\)/);
    const help = run(['--help']);
    const helpOk = help.status === 0 && /--inference/.test(help.stdout || '') && /--bootstrap/.test(help.stdout || '') && /--permutations/.test(help.stdout || '') && /--alpha/.test(help.stdout || '');
    if (!infOk || !bootOnlyOk || !plainOk || bad.length || !helpOk) throw new Error(JSON.stringify({ infOk, bootOnlyOk, plainOk, bad, helpOk, stderr: rInf.stderr.slice(-200) }));
    check('CLI 探索性推断：--inference 全参数输出 fairness.inference 与各维度 inference（CI/置换 p/α/种子/非校正）；仅 --bootstrap 自动开启并采用默认参数；无参数不输出 inference；缺值/越界/非整数/非法 alpha 退出 2；--help 含新选项', true);
  } catch (err) {
    check('CLI 探索性推断：--inference 全参数输出 fairness.inference 与各维度 inference（CI/置换 p/α/种子/非校正）；仅 --bootstrap 自动开启并采用默认参数；无参数不输出 inference；缺值/越界/非整数/非法 alpha 退出 2；--help 含新选项', false, String(err.message || err));
  }

  // 12) 展示层：inference 区块中英渲染、无 inference 不渲染、动态分组名转义
  try {
    const subjects = [subj('A', 3, 0, 0, 1), subj('B', 2, 0, 1, 0.8), subj('C', 3, 0, 0, 1), subj('D', 1, 2, 2, 0.333), subj('E', 1, 1, 2, 0.4), subj('F', 1, 2, 2, 0.333)];
    const meta = { A: { skinTone: 'III' }, B: { skinTone: 'III' }, C: { skinTone: 'III' }, D: { skinTone: 'IV' }, E: { skinTone: 'IV' }, F: { skinTone: 'IV' } };
    const plain = stratifyFairness(subjects, meta, { minGroupSize: 2 });
    const withInf = stratifyFairness(subjects, meta, { minGroupSize: 2, inference: { bootstrap: 60, permutations: 120, seed: 3, alpha: 0.05 } });
    const zhPlain = renderFairnessReportHTML({ fairness: plain }, 'zh');
    const zhInf = renderFairnessReportHTML({ fairness: withInf }, 'zh');
    const enInf = renderFairnessReportHTML({ fairness: withInf }, 'en');
    const modelEn = fairnessReportModel({ fairness: withInf }, 'en');
    const modelDim = modelEn.dimensions[0] || {};
    const enInfText = enInf.replace(/<[^>]+>/g, ' ');
    const xr = JSON.parse(JSON.stringify(withInf));
    const xss = 'IV<script>window.__x=1</script>';
    const g = xr.dimensions.skinTone.groups.IV;
    xr.dimensions.skinTone.groups[xss] = g; delete xr.dimensions.skinTone.groups.IV;
    if (xr.dimensions.skinTone.inference?.groups?.IV) {
      xr.dimensions.skinTone.inference.groups[xss] = xr.dimensions.skinTone.inference.groups.IV;
      delete xr.dimensions.skinTone.inference.groups.IV;
    }
    if (xr.dimensions.skinTone.inference?.pair) { xr.dimensions.skinTone.inference.pair.worstGroup = xss; xr.dimensions.skinTone.inference.pair.bestGroup = xss; }
    const xhtml = renderFairnessReportHTML(xr, 'zh');
    const ok = !zhPlain.includes('data-fairness-inference') && zhInf.includes('data-fairness-inference="1"')
      && zhInf.includes('data-fairness-inference-table="skinTone"') && zhInf.includes('data-fairness-inference-group="III"') && zhInf.includes('data-fairness-inference-group="IV"')
      && zhInf.includes('data-inference-p=') && /探索性统计推断（bootstrap 置信区间 \/ 置换检验）/.test(zhInf)
      && /置换检验 p = /.test(zhInf) && /bootstrap 95% 置信区间/.test(zhInf) && /未做多重比较校正/.test(zhInf) && /不等于确证性统计显著/.test(zhInf)
      && /0\.\d+–0\.\d+|1–1/.test(zhInf)
      && modelDim.inference && modelDim.inference.performed === true && modelDim.inference.ciGroups.length === 2 && modelDim.inference.pair && typeof modelDim.inference.pair.pValue === 'number'
      && enInf.includes('Exploratory Statistical Inference (bootstrap CI / permutation test)') && /permutation test p = /.test(enInf)
      && /bootstrap 95% CI/.test(enInf) && /No multiple-comparison correction/.test(enInf) && /not confirmatory statistical significance/.test(enInf)
      && !/[\u3400-\u9fff]/.test(enInfText)
      && xhtml.includes('&lt;script&gt;') && !xhtml.includes('<script>');
    check('公平性展示层：无 inference 报告不渲染推断区块；含 inference 时渲染探索性推断标题/汇总/组 CI 表/caveat（中文），英文无中文残留且明确未校正非确证，动态分组名转义', ok,
      JSON.stringify({ hasInfZh: zhInf.includes('data-fairness-inference="1"'), dimInf: { performed: modelDim.inference?.performed, ciGroups: modelDim.inference?.ciGroups?.length, pair: modelDim.inference?.pair }, enCjk: /[\u3400-\u9fff]/.test(enInfText), xss: xhtml.includes('&lt;script&gt;') }));
  } catch (err) {
    check('公平性展示层：无 inference 报告不渲染推断区块；含 inference 时渲染探索性推断标题/汇总/组 CI 表/caveat（中文），英文无中文残留且明确未校正非确证，动态分组名转义', false, String(err.message || err));
  }

  // 13) 变异基线补测：bootstrap alpha=0 回退、全零受试者组置换检验 p=1（F1 按 0 处理而非 NaN）
  try {
    const subjList = [];
    for (const g of ['a', 'b']) for (let i = 0; i < 4; i++) subjList.push({ subject: g + i, TP: 3, FP: 1, FN: 1, durationSec: 60, f1: 0.75 });
    const fc = bootstrapGroupF1CI(subjList, { alpha: 0, bootstrap: 20 });
    const zeroGroup = (prefix) => [
      { subject: prefix + '1', TP: 0, FP: 0, FN: 0, durationSec: 60 },
      { subject: prefix + '2', TP: 0, FP: 0, FN: 0, durationSec: 60 },
    ];
    const gap = permutationGapTest(zeroGroup('a'), zeroGroup('b'), { permutations: 60, seed: 1 });
    const ok = fc.alpha === 0.05 && fc.resamples === 20 && fc.validResamples === 20 && fc.insufficientData === false
      && fc.observedF1 === 0.75 && fc.ciLow === 0.75 && fc.ciHigh === 0.75
      && gap.observedGap === 0 && gap.groupA.f1 === 0 && gap.groupB.f1 === 0
      && gap.exceed === gap.permutations && gap.pValue === 1 && gap.insufficientData === false;
    if (!ok) throw new Error(JSON.stringify({ fc, gap: { obs: gap.observedGap, gA: gap.groupA, gB: gap.groupB, exceed: gap.exceed, p: gap.pValue } }));
    check('分组推断边界：bootstrapGroupF1CI 的 alpha=0 回退默认 0.05（同质 8 受试者 CI=[0.75,0.75]）；两组全零受试者（TP=FP=FN=0）F1 按 0 处理，置换检验 observedGap=0、exceed=permutations、pValue=1（不因 0/0 产生 NaN）', true);
  } catch (err) {
    check('分组推断边界：bootstrapGroupF1CI 的 alpha=0 回退默认 0.05（同质 8 受试者 CI=[0.75,0.75]）；两组全零受试者（TP=FP=FN=0）F1 按 0 处理，置换检验 observedGap=0、exceed=permutations、pValue=1（不因 0/0 产生 NaN）', false, String(err.message || err));
  }
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
}

console.log('\n===== 公平性分层评测工具回归（EXT-B-06） =====');
let pass = 0;
for (const c of checks) {
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : '  → ' + c.detail}`);
  if (c.ok) pass += 1;
}
console.log(`\n结果：${pass}/${checks.length} ${pass === checks.length ? 'ALL PASS' : 'FAILED'}`);
process.exit(pass === checks.length ? 0 : 1);
