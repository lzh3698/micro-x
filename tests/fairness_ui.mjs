/**
 * tests/fairness_ui.mjs — EXT-B-06：公平性分层审计帮助面板 UI 警告回归（浏览器）
 *
 * 验证：
 *  - scripts/subject_eval.mjs 生成的合成受试者评测 JSON（存在组间 F1 观察差距）导入帮助面板；
 *  - 中文界面显示描述性警告横幅、警告清单、肤色分层指标表、禁止泛化/无偏提示与导入 toast；
 *  - 切换英文无需刷新：横幅/表头/警告/限制说明即时英译且面板无中文残留，按钮文案同步；
 *  - 报告弹窗同步展示导入报告（独立标注为数据集评测、非当前会话结果），报告打开时切英文即时重绘且无中文残留；
 *  - 非法 JSON 不覆盖已加载的有效报告并提示错误（MX-E009）；
 *  - 表格中的恶意分组名被转义（不产生 DOM 元素/脚本执行）；
 *  - 第七十一批：合成报告带 --inference（bootstrap 60 / permutations 120 / α 0.05），验证帮助面板中
 *    探索性推断区块的中英渲染（标题/置换 p 汇总/分组 CI 表/caveat，未校正非确证）；
 *  - 清除后恢复空状态；无未捕获异常。
 * 说明：数据为合成夹具，仅验证 UI 警告与工具链，不代表真实公平性/准确率结论。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from './cdp.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'microx-fairui-'));

function buildSyntheticReport() {
  const frames = [];
  const labels = [];
  for (const sub of ['S01', 'S02', 'S03', 'S04']) {
    for (let i = 0; i < 150; i++) {
      const t = i / 30;
      const g = Math.exp(-((t - 2.0) ** 2) / (2 * 0.07 * 0.07));
      const strong = sub === 'S01' || sub === 'S02';
      frames.push({ subject: sub, t, au: { AU4: strong ? 0.62 * g : 0 }, eyesClosed: 0, stability: 1, quality: 1 });
    }
    labels.push({ subject: sub, au: 'AU4', tStart: 2.0, tEnd: 2.3 });
  }
  const dataset = {
    name: 'fairness-ui-probe', version: 'v1', frames, labels,
    subjectMeta: {
      S01: { skinTone: 'III' }, S02: { skinTone: 'III' },
      S03: { skinTone: 'IV' }, S04: { skinTone: 'IV' },
    },
  };
  const file = path.join(tmp, 'dataset.json');
  fs.writeFileSync(file, JSON.stringify(dataset), 'utf8');
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'subject_eval.mjs'), file, '--min-group-size', '2', '--inference', '--bootstrap', '60', '--permutations', '120', '--inference-seed', '3', '--alpha', '0.05', '--json'], {
    cwd: ROOT, encoding: 'utf8', maxBuffer: 20 * 1024 * 1024,
  });
  if (r.status !== 0) throw new Error(`subject_eval 退出码 ${r.status}: ${r.stderr}`);
  const report = JSON.parse(r.stdout);
  if (!report.fairness || report.fairness.counts.observedGap < 1) throw new Error('合成报告未触发 observedGap');
  if (!report.fairness.inference || report.fairness.inference.performedDimensions !== 1) throw new Error('合成报告未输出探索性推断');
  return report;
}

const { send, evaluate, waitFor, exceptions, consoleErrors, close } = await launchBrowser({ prefix: 'microx-fairness-ui', windowSize: '1280,900' });
const URL = 'http://localhost:8765/index.html?accept=1&demo=1&debug=1';

const importInPage = async (name, text) => {
  await evaluate(`(() => {
    const input = document.querySelector('#fairnessFile');
    const dt = new DataTransfer();
    dt.items.add(new File([${JSON.stringify(text)}], ${JSON.stringify(name)}, { type: 'application/json' }));
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
};

try {
  const report = buildSyntheticReport();
  const reportText = JSON.stringify(report);

  await send('Page.navigate', { url: URL });
  await waitFor(`!!window.__MX_API && window.__MX && window.__MX.mode === 'demo' && window.__MX.running === true`, Boolean, 20000, 150);
  await evaluate(`document.querySelector('#btnHelp').click()`);
  await waitFor(`document.querySelector('#helpDialog')?.open === true`, Boolean, 4000, 100);

  // ---------- 1) 初始空状态 ----------
  const empty = await evaluate(`(() => {
    const v = document.querySelector('#fairnessView');
    return {
      stateNull: window.__MX.fairnessReport === null,
      empty: !!v.querySelector('[data-fairness-empty="1"]'),
      text: v.textContent.trim(),
      clearDisabled: document.querySelector('#btnFairnessClear').disabled,
      title: document.querySelector('#fairnessTitle').textContent.trim(),
    };
  })()`);
  check('公平性面板初始为空：帮助面板含审计区块、提示尚未加载、清除按钮禁用',
    empty.stateNull && empty.empty && empty.clearDisabled && /尚未加载公平性评测报告/.test(empty.text)
    && /公平性分层审计/.test(empty.title),
    JSON.stringify(empty));

  // ---------- 2) 导入合成 subject_eval 报告（中文，观察差距警告） ----------
  await importInPage('fairness-probe.json', reportText);
  await waitFor(`!!document.querySelector('#fairnessView [data-fairness-report="1"]') && document.querySelector('#toast').textContent.includes('已导入公平性评测报告')`, Boolean, 5000, 100);
  const zh = await evaluate(`(() => {
    const s = window.__MX;
    const v = document.querySelector('#fairnessView');
    const p = v.querySelector('[data-fairness-report="1"]');
    const tab = v.querySelector('[data-fairness-table="skinTone"]');
    return {
      stored: !!s.fairnessReport,
      sourceName: s.fairnessReportSource && s.fairnessReportSource.name,
      level: p && p.getAttribute('data-banner-level'),
      warningCount: p && p.getAttribute('data-warning-count'),
      banner: v.querySelector('[data-fairness-banner="1"]')?.textContent || '',
      summary: v.querySelector('[data-fairness-summary="1"]')?.textContent || '',
      warnings: [...v.querySelectorAll('[data-fairness-warnings] li')].map((li) => ({ type: li.getAttribute('data-warning-type'), text: li.textContent })),
      header: tab ? [...tab.querySelectorAll('th')].map((th) => th.textContent.trim()) : [],
      rows: tab ? [...tab.querySelectorAll('tbody tr')].map((tr) => ({ group: tr.getAttribute('data-fairness-group'), cells: [...tr.querySelectorAll('td')].map((td) => td.textContent.trim()) })) : [],
      caveat: v.querySelector('[data-fairness-caveat="1"]')?.textContent || '',
      clearDisabled: document.querySelector('#btnFairnessClear').disabled,
      toast: document.querySelector('#toast').textContent,
      toastClass: document.querySelector('#toast').className,
    };
  })()`);
  const rowIII = zh.rows.find((r) => r.group === 'III');
  const rowIV = zh.rows.find((r) => r.group === 'IV');
  check('中文导入：显示描述性差距警告/禁止宣称通用无偏/警告清单/肤色分层指标表与导入 toast',
    zh.stored && zh.sourceName === 'fairness-probe.json' && zh.level === 'gap' && zh.warningCount === '1'
    && /描述性警告/.test(zh.banner) && /不等于统计显著/.test(zh.banner) && /无偏/.test(zh.banner) && /通用/.test(zh.banner)
    && /受试者 4/.test(zh.summary) && /评估维度 1/.test(zh.summary) && /最小分组 2/.test(zh.summary) && /提示 1 条/.test(zh.summary) && /观察差距 1/.test(zh.summary)
    && zh.warnings.length === 1 && zh.warnings[0].type === 'observed-gap'
    && /肤色/.test(zh.warnings[0].text) && /IV 0 vs III 1/.test(zh.warnings[0].text) && /描述性观察/.test(zh.warnings[0].text) && /不等于统计显著/.test(zh.warnings[0].text)
    && zh.header.join('|').includes('分组|受试者|TP/FP/FN|精确率|召回率|F1|误报/分钟|平均延迟(ms)')
    && zh.rows.length === 2 && rowIII && rowIII.cells.join('|') === 'III|2|2/0/0|1|1|1|0|133.3'
    && rowIV && rowIV.cells.join('|') === 'IV|2|0/0/2|0|0|0|0|0'
    && /不得用于宣称/.test(zh.caveat) && /通用/.test(zh.caveat)
    && zh.clearDisabled === false
    && /已导入公平性评测报告/.test(zh.toast) && /描述性警告/.test(zh.toast) && /不得宣称无偏\/通用/.test(zh.toast)
    && /\berr\b/.test(zh.toastClass),
    JSON.stringify(zh));

  // ---------- 2b) 探索性推断区块（中文） ----------
  const infZh = await evaluate(`(() => {
    const v = document.querySelector('#fairnessView');
    const box = v.querySelector('[data-fairness-dim="skinTone"] [data-fairness-inference="1"]');
    const tab = box?.querySelector('[data-fairness-inference-table="skinTone"]');
    return {
      exists: !!box,
      p: box?.getAttribute('data-inference-p') || '',
      heading: box?.querySelector('h5')?.textContent || '',
      summary: box?.querySelector('[data-fairness-inference-summary="1"]')?.textContent || '',
      header: tab ? [...tab.querySelectorAll('th')].map((th) => th.textContent.trim()) : [],
      rows: tab ? [...tab.querySelectorAll('tbody tr')].map((tr) => ({ group: tr.getAttribute('data-fairness-inference-group'), cells: [...tr.querySelectorAll('td')].map((td) => td.textContent.trim()) })) : [],
      caveat: box?.querySelector('[data-fairness-inference-caveat="1"]')?.textContent || '',
      hasCjk: /[\u3400-\u9fff]/.test(v.textContent),
    };
  })()`);
  const pNum = Number(infZh.p);
  const rowIIIi = infZh.rows.find((r) => r.group === 'III');
  const rowIVi = infZh.rows.find((r) => r.group === 'IV');
  check('中文探索性推断区块：数据可见性推断标题/置换检验 p 与 bootstrap CI 汇总/分组 CI 表/caveat（未校正、非确证）',
    infZh.exists && infZh.p !== '' && Number.isFinite(pNum) && pNum > 0 && pNum <= 0.5
    && /探索性统计推断（bootstrap 置信区间 \/ 置换检验）/.test(infZh.heading)
    && /置换检验 p = /.test(infZh.summary) && /120 次置换/.test(infZh.summary) && /60 次受试者级 bootstrap 的 95% 百分位区间/.test(infZh.summary)
    && /未做多重比较校正/.test(infZh.summary) && /不等于确证性统计显著/.test(infZh.summary) && /α = 0.05/.test(infZh.summary)
    && infZh.header.join('|') === '分组|受试者|F1|bootstrap 95% 置信区间'
    && infZh.rows.length === 2 && rowIIIi && rowIIIi.cells.join('|') === 'III|2|1|1–1'
    && rowIVi && rowIVi.cells.join('|') === 'IV|2|0|0–0'
    && /未做多重比较校正/.test(infZh.caveat) && /不等于确证性统计显著/.test(infZh.caveat) && /“无偏”或“通用”/.test(infZh.caveat),
    JSON.stringify(infZh));

  // ---------- 3) 报告弹窗：导入的公平性报告独立区块 ----------
  await evaluate(`document.querySelector('#helpDialog').close(); document.querySelector('#btnReport').click();`);
  await waitFor(`document.querySelector('#reportDialog')?.open === true && !!document.querySelector('#reportBody [data-report-fairness="1"] [data-fairness-report="1"]')`, Boolean, 5000, 100);
  const repZh = await evaluate(`(() => {
    const sec = document.querySelector('#reportBody [data-report-fairness="1"]');
    const tab = sec?.querySelector('[data-fairness-table="skinTone"]');
    const other = [...document.querySelectorAll('#reportBody .report-section')].filter((x) => x !== sec).length;
    return {
      exists: !!sec,
      hasPanel: !!sec?.querySelector('[data-fairness-report="1"]'),
      title: sec?.querySelector('h3')?.textContent || '',
      note: sec?.querySelector('p.report-note')?.textContent || '',
      level: sec?.querySelector('[data-fairness-report="1"]')?.getAttribute('data-banner-level'),
      banner: sec?.querySelector('[data-fairness-banner="1"]')?.textContent || '',
      header: tab ? [...tab.querySelectorAll('th')].map((th) => th.textContent.trim()) : [],
      rows: tab ? [...tab.querySelectorAll('tbody tr')].map((tr) => ({ group: tr.getAttribute('data-fairness-group'), cells: [...tr.querySelectorAll('td')].map((td) => td.textContent.trim()) })) : [],
      caveat: sec?.querySelector('[data-fairness-caveat="1"]')?.textContent || '',
      otherSections: other,
      reportOpen: document.querySelector('#reportDialog')?.open === true,
    };
  })()`);
  check('报告弹窗同步展示导入的公平性审计：独立数据集评测标题/非当前会话说明/差距警告/分层表/caveat 与原生报告区块并存',
    repZh.exists && repZh.hasPanel && repZh.reportOpen
    && /公平性分层审计（导入的数据集评测）/.test(repZh.title)
    && /帮助面板导入的数据集公平性评测报告/.test(repZh.note) && /不属于当前会话结果/.test(repZh.note) && /不等于统计显著/.test(repZh.note)
    && repZh.level === 'gap' && /描述性警告/.test(repZh.banner)
    && repZh.header.join('|') === '分组|受试者|TP/FP/FN|精确率|召回率|F1|误报/分钟|平均延迟(ms)'
    && repZh.rows.length === 2 && repZh.rows.some((r) => r.group === 'III' && r.cells.join('|') === 'III|2|2/0/0|1|1|1|0|133.3')
    && repZh.rows.some((r) => r.group === 'IV' && r.cells.join('|') === 'IV|2|0/0/2|0|0|0|0|0')
    && /不得用于宣称/.test(repZh.caveat) && repZh.otherSections >= 3,
    JSON.stringify(repZh));

  // ---------- 3b) 报告弹窗打开时切英文：区块即时重绘且无中文残留 ----------
  await evaluate(`document.querySelector('#btnLang').click()`);
  await waitFor(`document.documentElement.lang === 'en' && !!document.querySelector('#reportBody [data-report-fairness="1"] [data-fairness-report="1"]')`, Boolean, 4000, 100);
  const repEn = await evaluate(`(() => {
    const sec = document.querySelector('#reportBody [data-report-fairness="1"]');
    const tab = sec?.querySelector('[data-fairness-table="skinTone"]');
    return {
      title: sec?.querySelector('h3')?.textContent || '',
      note: sec?.querySelector('p.report-note')?.textContent || '',
      level: sec?.querySelector('[data-fairness-report="1"]')?.getAttribute('data-banner-level'),
      banner: sec?.querySelector('[data-fairness-banner="1"]')?.textContent || '',
      header: tab ? [...tab.querySelectorAll('th')].map((th) => th.textContent.trim()) : [],
      caveat: sec?.querySelector('[data-fairness-caveat="1"]')?.textContent || '',
      hasCjk: /[\u3400-\u9fff]/.test(sec?.textContent || ''),
      reportOpen: document.querySelector('#reportDialog')?.open === true,
    };
  })()`);
  check('报告弹窗打开时切英文：公平性区块标题/说明/警告/表头/caveat 即时英译且区块无中文残留',
    repEn.reportOpen && /Fairness Stratification Audit \(imported dataset evaluation\)/.test(repEn.title)
    && /dataset fairness evaluation report imported in the Help panel/.test(repEn.note)
    && /not a result of the current session/.test(repEn.note) && /observed gaps are not statistical significance/.test(repEn.note)
    && repEn.level === 'gap' && /Descriptive warning/.test(repEn.banner) && /not statistical significance/.test(repEn.banner)
    && repEn.header.join('|') === 'Group|Subjects|TP/FP/FN|Precision|Recall|F1|False alarms/min|Mean latency (ms)'
    && /Descriptive statistics based only on available subjectMeta/.test(repEn.caveat)
    && /not statistical significance/.test(repEn.caveat) && repEn.hasCjk === false,
    JSON.stringify(repEn));

  // 关闭报告、重开帮助：帮助面板应已同步为英文
  await evaluate(`document.querySelector('#reportDialog').close(); document.querySelector('#btnHelp').click();`);
  await waitFor(`document.querySelector('#helpDialog')?.open === true && document.documentElement.lang === 'en'`, Boolean, 4000, 100);

  // ---------- 4) 帮助面板在英文下同步重绘无中文残留 ----------
  const en = await evaluate(`(() => {
    const v = document.querySelector('#fairnessView');
    const tab = v.querySelector('[data-fairness-table="skinTone"]');
    return {
      level: v.querySelector('[data-fairness-report="1"]')?.getAttribute('data-banner-level'),
      banner: v.querySelector('[data-fairness-banner="1"]')?.textContent || '',
      summary: v.querySelector('[data-fairness-summary="1"]')?.textContent || '',
      warnings: [...v.querySelectorAll('[data-fairness-warnings] li')].map((li) => ({ type: li.getAttribute('data-warning-type'), text: li.textContent })),
      header: tab ? [...tab.querySelectorAll('th')].map((th) => th.textContent.trim()) : [],
      rows: tab ? [...tab.querySelectorAll('tbody tr')].map((tr) => ({ group: tr.getAttribute('data-fairness-group'), cells: [...tr.querySelectorAll('td')].map((td) => td.textContent.trim()) })) : [],
      caveat: v.querySelector('[data-fairness-caveat="1"]')?.textContent || '',
      clearLabel: document.querySelector('#btnFairnessClear').textContent.trim(),
      heading: document.querySelector('#fairnessTitle').textContent.trim(),
      hasCjk: /[\u3400-\u9fff]/.test(v.textContent),
      viewText: v.textContent,
    };
  })()`);
  check('切换英文即时重绘公平性面板：Descriptive warning/Observed gap/Precision/F1 表头/not statistical significance，无中文残留',
    en.level === 'gap' && /Descriptive warning/.test(en.banner) && /not statistical significance/.test(en.banner)
    && /unbiased/.test(en.banner) && /general/.test(en.banner)
    && /Subjects 4/.test(en.summary) && /evaluated dimensions 1/.test(en.summary) && /observed gap 1/.test(en.summary)
    && en.warnings.length === 1 && en.warnings[0].type === 'observed-gap'
    && /Skin tone/.test(en.warnings[0].text) && /IV 0 vs III 1/.test(en.warnings[0].text) && /not statistical significance/.test(en.warnings[0].text)
    && en.header.join('|').includes('Group|Subjects|TP/FP/FN|Precision|Recall|F1|False alarms/min|Mean latency (ms)')
    && en.rows.length === 2 && en.rows.some((r) => r.group === 'III' && r.cells.join('|') === 'III|2|2/0/0|1|1|1|0|133.3')
    && /Descriptive statistics based only on available subjectMeta/.test(en.caveat) && /not statistical significance/.test(en.caveat)
    && en.clearLabel === 'Clear Fairness Report' && /Fairness Stratification Audit/.test(en.heading) && en.hasCjk === false,
    JSON.stringify({ ...en, viewText: undefined }));

  // ---------- 4b) 英文探索性推断区块 ----------
  const infEn = await evaluate(`(() => {
    const v = document.querySelector('#fairnessView');
    const box = v.querySelector('[data-fairness-dim="skinTone"] [data-fairness-inference="1"]');
    const tab = box?.querySelector('[data-fairness-inference-table="skinTone"]');
    return {
      exists: !!box,
      heading: box?.querySelector('h5')?.textContent || '',
      summary: box?.querySelector('[data-fairness-inference-summary="1"]')?.textContent || '',
      header: tab ? [...tab.querySelectorAll('th')].map((th) => th.textContent.trim()) : [],
      rows: tab ? [...tab.querySelectorAll('tbody tr')].map((tr) => ({ group: tr.getAttribute('data-fairness-inference-group'), cells: [...tr.querySelectorAll('td')].map((td) => td.textContent.trim()) })) : [],
      caveat: box?.querySelector('[data-fairness-inference-caveat="1"]')?.textContent || '',
    };
  })()`);
  check('英文探索性推断区块：标题/置换检验汇总/bootstrap CI 表头/caveat 即时英译且无中文残留',
    infEn.exists && infEn.heading === 'Exploratory Statistical Inference (bootstrap CI / permutation test)'
    && /Exploratory inference:/.test(infEn.summary) && /permutation test p = /.test(infEn.summary) && /120 permutations/.test(infEn.summary)
    && /subject-level bootstrap 60 resamples, 95% percentile intervals/.test(infEn.summary) && /No multiple-comparison correction/.test(infEn.summary)
    && /not confirmatory statistical significance/.test(infEn.summary)
    && infEn.header.join('|') === 'Group|Subjects|F1|bootstrap 95% CI'
    && infEn.rows.length === 2 && infEn.rows.some((r) => r.group === 'III' && r.cells.join('|') === 'III|2|1|1–1')
    && infEn.rows.some((r) => r.group === 'IV' && r.cells.join('|') === 'IV|2|0|0–0')
    && /no multiple-comparison correction/i.test(infEn.caveat) && /not confirmatory statistical significance/.test(infEn.caveat)
    && !/[\u3400-\u9fff]/.test([infEn.heading, infEn.summary, infEn.header.join(' '), infEn.caveat, infEn.rows.map((r) => r.cells.join(' ')).join(' ')].join(' ')),
    JSON.stringify(infEn));

  // ---------- 5) 非法 JSON：不覆盖有效报告并提示错误 ----------
  await importInPage('broken.json', '{not valid json');
  await waitFor(`document.querySelector('#toast').textContent.includes('Unrecognized fairness evaluation report')`, Boolean, 4000, 100);
  const invalid = await evaluate(`(() => {
    const s = window.__MX;
    const p = document.querySelector('#fairnessView [data-fairness-report="1"]');
    return {
      stillStored: !!s.fairnessReport,
      sourceName: s.fairnessReportSource && s.fairnessReportSource.name,
      stillRendered: !!p && p.getAttribute('data-banner-level') === 'gap',
      toast: document.querySelector('#toast').textContent,
      toastClass: document.querySelector('#toast').className,
      lastErrorCode: (s.errorLog || []).slice(-1)[0]?.code || null,
    };
  })()`);
  check('非法报告不覆盖已加载的有效报告：保留 gap 面板并提示 Unrecognized + MX-E009',
    invalid.stillStored && invalid.sourceName === 'fairness-probe.json' && invalid.stillRendered
    && /Unrecognized fairness evaluation report/.test(invalid.toast) && /\berr\b/.test(invalid.toastClass)
    && invalid.lastErrorCode === 'MX-E009',
    JSON.stringify(invalid));

  // ---------- 6) 动态分组名转义：不执行脚本/不注入元素 ----------
  const xss = JSON.parse(reportText);
  const xssKey = '<img src=x onerror="window.__mxFairXss=1">';
  const st = xss.fairness.dimensions.skinTone;
  st.groups[xssKey] = st.groups.IV;
  delete st.groups.IV;
  st.adequateGroups = st.adequateGroups.map((v) => (v === 'IV' ? xssKey : v));
  for (const w of st.warnings || []) if (w.type === 'observed-gap') w.worstGroup = xssKey;
  for (const w of xss.fairness.warnings || []) if (w.type === 'observed-gap') w.worstGroup = xssKey;
  await importInPage('xss.json', JSON.stringify(xss));
  await waitFor(`window.__MX.fairnessReportSource?.name === 'xss.json' && !!document.querySelector('#fairnessView [data-fairness-report="1"]')`, Boolean, 4000, 100);
  const escaped = await evaluate(`(() => {
    const v = document.querySelector('#fairnessView');
    return {
      imgCount: v.querySelectorAll('img').length,
      xssRan: window.__mxFairXss === 1,
      literalShown: v.textContent.includes('<img src=x onerror=') || v.textContent.includes('<img src=x'),
      rowCount: v.querySelectorAll('[data-fairness-table="skinTone"] tbody tr').length,
      rowText: [...v.querySelectorAll('[data-fairness-table="skinTone"] tbody tr')].map((tr) => tr.textContent.replace(/\s+/g, ' ').trim()),
    };
  })()`);
  check('恶意分组名转义：不生成 img 元素、不执行 onerror、文本按字面展示且表格仍渲染 2 组',
    escaped.imgCount === 0 && escaped.xssRan === false && escaped.literalShown === true && escaped.rowCount === 2,
    JSON.stringify(escaped));

  // ---------- 7) 清除报告恢复空状态 ----------
  await evaluate(`document.querySelector('#btnFairnessClear').click()`);
  await waitFor(`window.__MX.fairnessReport === null && !!document.querySelector('#fairnessView [data-fairness-empty="1"]')`, Boolean, 4000, 100);
  const cleared = await evaluate(`(() => {
    const v = document.querySelector('#fairnessView');
    return {
      stateNull: window.__MX.fairnessReport === null,
      empty: !!v.querySelector('[data-fairness-empty="1"]'),
      text: v.textContent.trim(),
      clearDisabled: document.querySelector('#btnFairnessClear').disabled,
      toast: document.querySelector('#toast').textContent,
      hasCjk: /[\u3400-\u9fff]/.test(v.textContent),
    };
  })()`);
  // 重新打开报告：公平性区块应已消失
  await evaluate(`document.querySelector('[data-fairness-empty="1"]') && document.querySelector('#helpDialog').close(); document.querySelector('#btnReport').click();`);
  await waitFor(`document.querySelector('#reportDialog')?.open === true && !document.querySelector('#reportBody [data-report-fairness="1"]')`, Boolean, 4000, 100);
  const clearedReport = await evaluate(`({
    reportOpen: document.querySelector('#reportDialog')?.open === true,
    fairnessSection: !!document.querySelector('#reportBody [data-report-fairness]'),
    bodyHasCjk: /[\u3400-\u9fff]/.test(document.querySelector('#reportBody')?.textContent || ''),
  })`);
  await evaluate(`document.querySelector('#reportDialog').close(); document.querySelector('#btnHelp').click();`);
  await waitFor(`document.querySelector('#helpDialog')?.open === true`, Boolean, 4000, 100);
  check('清除公平性报告：恢复英文空状态、按钮禁用并提示 cleared（仅内存），重开报告不再显示公平性区块',
    cleared.stateNull && cleared.empty && cleared.clearDisabled && cleared.hasCjk === false
    && /No fairness evaluation report loaded/.test(cleared.text)
    && /Fairness evaluation report cleared/.test(cleared.toast)
    && clearedReport.reportOpen && clearedReport.fairnessSection === false && clearedReport.bodyHasCjk === false,
    JSON.stringify({ cleared, clearedReport }));

  // ---------- 7) 无未捕获异常 ----------
  check('无未捕获页面异常', exceptions.length === 0, JSON.stringify(exceptions.slice(0, 3)));
} catch (err) {
  check('公平性 UI 回归执行完成（未抛异常）', false, String(err?.stack || err));
} finally {
  try { await close(); } catch {}
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
}

console.log('\n===== 公平性分层审计帮助面板 UI 回归（EXT-B-06） =====');
let pass = 0;
for (const c of checks) {
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : '  → ' + c.detail}`);
  if (c.ok) pass += 1;
}
console.log(`\n结果：${pass}/${checks.length} ${pass === checks.length ? 'ALL PASS' : 'FAILED'}`);
process.exit(pass === checks.length ? 0 : 1);
