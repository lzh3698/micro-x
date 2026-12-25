/**
 * tests/confidence.mjs — ACC-11 / EXT-B-05：运行时置信度校准（?confidenceCalib=）浏览器回归
 *
 * 验证：
 *  - 加载 models/confidence-calibration.sample.json（合成冒烟夹具）后：
 *    判读/事件 confidence 按 Platt 曲线调整，保留 confidenceRaw，分档与 UI 文案（校准命中概率）同步；
 *    JSON 导出 meta.confidenceCalibration + events[].confidenceRaw/confidenceCalibrated，schema 自检通过；
 *  - 未加载 ?confidenceCalib 时行为不变（meta.confidenceCalibration={loaded:false, calibrated:false}，confidence===confidenceRaw）；
 *  - 报告弹窗在已加载校准包时显示 Platt/ECE·Brier、可靠性图 SVG、分箱表与导出 SVG，切换英文即时重绘；
 *  - 校准文件 404 或结构非法时回退未校准并提示，不产生异常；
 *  - 无未捕获异常。
 */
import { launchBrowser } from './cdp.mjs';

const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail });
const { send, evaluate, waitFor, exceptions, consoleErrors, close } = await launchBrowser({ prefix: 'microx-confidence', windowSize: '1280,860' });
const BASE = 'http://localhost:8765/index.html';

const waitDemo = () => waitFor(
  `!!window.__MX && window.__MX.mode === 'demo' && window.__MX.running === true`,
  Boolean, 15000, 150,
);

const captureExports = () => evaluate(`(async () => {
  const captured = [];
  const origCreate = URL.createObjectURL.bind(URL);
  const origClick = HTMLAnchorElement.prototype.click;
  URL.createObjectURL = (blob) => { captured.push(blob); return origCreate(blob); };
  HTMLAnchorElement.prototype.click = function () {};
  try {
    document.querySelector('#btnReport').click();
    await new Promise((r) => setTimeout(r, 150));
    document.querySelector('#reportBody [data-export="json"]').click();
    document.querySelector('#reportBody [data-export="csv"]').click();
    await new Promise((r) => setTimeout(r, 220));
  } finally {
    URL.createObjectURL = origCreate;
    HTMLAnchorElement.prototype.click = origClick;
  }
  const texts = await Promise.all(captured.map((b) => b.text()));
  let json = null;
  try { json = JSON.parse(texts[0] || ''); } catch {}
  return {
    json: json ? {
      meta: json.meta && json.meta.confidenceCalibration,
      selfCheck: json.meta && json.meta.exportSelfCheck,
      events: json.events || [],
    } : null,
    csvHead: (texts[1] || '').replace(/^\\uFEFF/, '').split('\\r\\n')[0] || '',
    hasCsv: (texts[1] || '').length > 20,
  };
})()`);

try {
  // ---------- 1) 加载有效校准 + 演示事件 ----------
  await send('Page.navigate', { url: `${BASE}?accept=1&demo=1&confidenceCalib=./models/confidence-calibration.sample.json` });
  await waitDemo();
  const loaded = await waitFor(`(() => { const i = window.__MX.confidenceCalibrationInfo; return !!(i && i.loaded === true && i.calibrated === true); })()`, Boolean, 5000, 100);
  const info = await evaluate(`(() => {
    const s = window.__MX, i = s.confidenceCalibrationInfo, c = s.confidenceCalibration;
    return {
      info: i, packPlatt: c && c.platt, packReliability: c && c.reliability && { n: c.reliability.n, eceBefore: c.reliability.eceBefore, eceAfter: c.reliability.eceAfter },
      syntheticOnly: c && c.syntheticOnly, multiFaceBound: !!(s.multiFace && typeof s.multiFace.setConfidenceCalibration === 'function'),
      workerEnabled: s.workerEnabled,
    };
  })()`);
  check('?confidenceCalib= 加载合成冒烟校准：loaded/calibrated、Platt 参数与校准前后 ECE/Brier 就绪',
    loaded === true && info.info && info.info.loaded === true && info.info.calibrated === true
    && Number.isFinite(info.info.a) && Number.isFinite(info.info.b) && info.info.n > 0
    && Number.isFinite(info.info.eceBefore) && Number.isFinite(info.info.eceAfter)
    && info.info.eceAfter < info.info.eceBefore && info.syntheticOnly === true
    && info.packPlatt && info.packPlatt.calibrated === true,
    JSON.stringify(info));

  const evSeen = await waitFor(
    `window.__MX.events.some((e) => !e.artifact && e.reading && e.reading.calibrated === true && e.reading.confidenceRaw > 0)`,
    Boolean, 14000, 150,
  );
  const uiOk = await waitFor(`document.querySelector('#confTag').textContent.includes('校准命中概率')`, Boolean, 4000, 100);
  const runtime = await evaluate(`(async () => {
    const s = window.__MX;
    const { applyPlatt, confidenceLevel } = await import('./assets/js/reliability.js');
    const platt = s.confidenceCalibration.platt;
    const evs = s.events.filter((e) => !e.artifact && e.reading && e.reading.confidenceRaw > 0);
    const mismatches = [];
    for (const e of evs) {
      const expected = Number(applyPlatt(e.reading.confidenceRaw, platt).toFixed(4));
      if (!e.reading.calibrated || e.reading.calibrated !== true) mismatches.push('ev' + e.id + ':not-calibrated');
      else if (e.reading.confidence !== expected) mismatches.push('ev' + e.id + ':val ' + e.reading.confidence + '≠' + expected);
      else if (e.confidence !== e.reading.confidence) mismatches.push('ev' + e.id + ':ev.confidence≠reading');
      else if (e.reading.confidenceLabel !== confidenceLevel(e.reading.confidence).label) mismatches.push('ev' + e.id + ':label');
    }
    return {
      events: evs.length,
      mismatches,
      changed: evs.some((e) => Math.abs(e.reading.confidence - e.reading.confidenceRaw) > 0.01),
      confTag: document.querySelector('#confTag').textContent.trim(),
      readingCalibrated: !!(s.reading && s.reading.calibrated === true),
      rawSample: evs[0] ? { raw: evs[0].reading.confidenceRaw, conf: evs[0].reading.confidence, label: evs[0].reading.confidenceLabel } : null,
    };
  })()`);
  check('运行时判读/事件按 Platt 曲线校准：保留 confidenceRaw、confidence=applyPlatt(raw)、分档与 UI 文案同步',
    evSeen === true && uiOk === true && runtime.events > 0 && runtime.mismatches.length === 0 && runtime.changed === true
    && runtime.confTag.includes('校准命中概率') && runtime.readingCalibrated === true,
    JSON.stringify(runtime));

  const expCal = await captureExports();
  const jCal = expCal.json;
  const nonArt = jCal ? jCal.events.filter((e) => !e.artifact) : [];
  const metaOk = jCal && jCal.meta && jCal.meta.loaded === true && jCal.meta.calibrated === true
    && jCal.meta.a === info.info.a && jCal.meta.b === info.info.b && jCal.meta.syntheticOnly === true;
  const evCalOk = nonArt.length > 0 && nonArt.every((e) => typeof e.confidenceRaw === 'number' && e.confidenceCalibrated === true
    && Math.abs(e.confidence - Math.max(0, Math.min(1, e.confidence)) ) < 1e-9);
  check('JSON 导出记录 meta.confidenceCalibration（Platt/ECE/Brier/合成标记）与事件 confidenceRaw/confidenceCalibrated，schema 自检通过',
    !!jCal && jCal.selfCheck && jCal.selfCheck.ok === true && metaOk && evCalOk,
    JSON.stringify({ meta: jCal && jCal.meta, selfCheck: jCal && jCal.selfCheck, sample: nonArt.slice(0, 2).map((e) => ({ conf: e.confidence, raw: e.confidenceRaw, cal: e.confidenceCalibrated })) }));
  check('校准模式下报告/CSV 仍正常导出', expCal.hasCsv && expCal.csvHead.includes('"置信度"'), JSON.stringify({ csvHead: expCal.csvHead.slice(0, 80) }));

  // 第四十九批：报告弹窗内置信度校准区块（Platt/ECE·Brier、可靠性图 SVG、分箱表、导出 SVG、英文即时重绘）
  const repConf = await evaluate(`(async () => {
    const body = document.querySelector('#reportBody');
    const pack = window.__MX.confidenceCalibration;
    const section = body.querySelector('[data-confidence-calibration]');
    const svg = section ? section.querySelector('svg[role="img"]') : null;
    const beforeDots = section ? section.querySelectorAll('svg g[data-series="before"] circle').length : 0;
    const afterDots = section ? section.querySelectorAll('svg g[data-series="after"] circle').length : 0;
    const rowsBefore = section ? section.querySelectorAll('[data-conf-bins] tbody tr[data-conf-stage="before"]').length : 0;
    const rowsAfter = section ? section.querySelectorAll('[data-conf-bins] tbody tr[data-conf-stage="after"]').length : 0;
    const btn = section ? section.querySelector('[data-export="reliability-svg"]') : null;
    const text = section ? section.textContent : '';
    const zh = {
      hasSection: !!section,
      title: text.includes('置信度校准（离线拟合）'),
      note: text.includes('已启用') && text.includes('合成冒烟夹具') && text.includes(String(pack.platt.a)) && text.includes(String(pack.platt.b)),
      ece: text.includes(String(pack.reliability.eceBefore)) && text.includes(String(pack.reliability.eceAfter)) && text.includes(String(pack.reliability.brierBefore)) && text.includes(String(pack.reliability.brierAfter)),
      svg: !!svg,
      aria: svg ? (svg.getAttribute('aria-label') || '') : '',
      beforeDots, afterDots,
      packBefore: pack.reliability.before.bins.length, packAfter: pack.reliability.after.bins.length,
      rowsBefore, rowsAfter,
      btn: !!btn,
      btnLabel: btn ? btn.textContent.trim() : '',
      sel: section?.querySelector('[data-conf-selective]') ? {
        feasible: section.querySelector('[data-conf-selective]').getAttribute('data-selective-feasible'),
        text: section.querySelector('[data-conf-selective]').textContent,
        rows: section.querySelectorAll('[data-conf-risk-table] tbody tr').length,
      } : null,
    };
    let exported = { ok: false, svg: '', toast: '' };
    if (btn) {
      const captured = [];
      const origCreate = URL.createObjectURL.bind(URL);
      const origClick = HTMLAnchorElement.prototype.click;
      URL.createObjectURL = (blob) => { captured.push(blob); return origCreate(blob); };
      HTMLAnchorElement.prototype.click = function () {};
      try {
        btn.click();
        await new Promise((r) => setTimeout(r, 150));
      } finally {
        URL.createObjectURL = origCreate;
        HTMLAnchorElement.prototype.click = origClick;
      }
      const texts = await Promise.all(captured.map((b) => b.text()));
      exported = { ok: captured.length === 1, svg: texts[0] || '', toast: document.querySelector('#toast')?.textContent || '' };
    }
    const langBtn = document.querySelector('#btnLang');
    let en = null;
    if (langBtn) {
      langBtn.click();
      await new Promise((r) => setTimeout(r, 180));
      const enSection = document.querySelector('#reportBody [data-confidence-calibration]');
      const enSvg = enSection ? enSection.querySelector('svg[role="img"]') : null;
      const enSvgText = enSvg ? enSvg.textContent : '';
      en = {
        title: !!enSection && enSection.textContent.includes('Confidence Calibration (offline fit)'),
        note: !!enSection && enSection.textContent.includes('enabled') && enSection.textContent.includes('synthetic smoke fixture'),
        svgText: enSvgText,
        btnLabel: enSection?.querySelector('[data-export="reliability-svg"]')?.textContent?.trim() || '',
        selText: enSection?.querySelector('[data-conf-selective]')?.textContent || '',
        selFeasible: enSection?.querySelector('[data-conf-selective]')?.getAttribute('data-selective-feasible') || '',
        noCjk: !!enSection && !/[\\u4e00-\\u9fff]/.test(enSection.textContent || '') && !/[\\u4e00-\\u9fff]/.test(enSvgText),
      };
      langBtn.click();
      await new Promise((r) => setTimeout(r, 180));
    }
    return {
      zh,
      exported: { ok: exported.ok, len: exported.svg.length, hasBefore: exported.svg.includes('data-series="before"'), hasAfter: exported.svg.includes('data-series="after"'), hasEce: exported.svg.includes('ECE '), toast: exported.toast },
      en,
    };
  })()`);
  const rc = repConf;
  check('校准模式下报告显示可靠性区块：Platt/ECE·Brier 文案、可靠性图 SVG（前/后分箱点）、分箱表与导出按钮；切换英文即时重绘且无中文',
    rc.zh.hasSection && rc.zh.title && rc.zh.note && rc.zh.ece && rc.zh.svg && rc.zh.aria.length > 10 && rc.zh.aria.includes('置信度可靠性图')
    && rc.zh.beforeDots === rc.zh.packBefore && rc.zh.afterDots === rc.zh.packAfter && rc.zh.beforeDots > 0 && rc.zh.afterDots > 0
    && rc.zh.rowsBefore === rc.zh.packBefore && rc.zh.rowsAfter === rc.zh.packAfter
    && rc.zh.btn && rc.zh.btnLabel.includes('导出可靠性图')
    && rc.zh.sel && rc.zh.sel.feasible === '0' && /选择性预测与受控拒识/.test(rc.zh.sel.text) && /无可行阈值/.test(rc.zh.sel.text) && /AURC 0\.1363/.test(rc.zh.sel.text) && /E-AURC 0\.0705/.test(rc.zh.sel.text) && rc.zh.sel.rows === 3
    && rc.exported.ok && rc.exported.len > 1000 && rc.exported.hasBefore && rc.exported.hasAfter && rc.exported.hasEce
    && rc.exported.toast.includes('可靠性图 SVG 已导出')
    && rc.en && rc.en.title && rc.en.note && rc.en.svgText.includes('Mean confidence') && rc.en.svgText.includes('Observed accuracy') && rc.en.svgText.includes('Before calibration') && rc.en.btnLabel.includes('Export Reliability Diagram') && rc.en.noCjk
    && rc.en.selFeasible === '0' && /Selective Prediction and Risk-Controlled Abstention/.test(rc.en.selText) && /No feasible threshold/.test(rc.en.selText) && /AURC 0\.1363/.test(rc.en.selText) && /Target coverage/.test(rc.en.selText),
    JSON.stringify(rc));

  // ---------- 1b) 批次 81：可行受控拒识阈值（selective-calibration.sample.json）运行时 accept/abstain、报告区块、JSON 字段 ----------
  await send('Page.navigate', { url: `${BASE}?accept=1&demo=1&confidenceCalib=./models/selective-calibration.sample.json` });
  await waitDemo();
  const selLoaded = await waitFor(`(() => { const i = window.__MX.confidenceCalibrationInfo; return !!(i && i.loaded === true && i.calibrated === true && i.selectiveFeasible === true); })()`, Boolean, 8000, 120);
  const selEvSeen = await waitFor(`window.__MX.events.some((e) => !e.artifact && e.reading && e.reading.calibrated === true && e.reading.confidenceRaw > 0 && (e.reading.selectiveDecision === 'accept' || e.reading.selectiveDecision === 'abstain'))`, Boolean, 14000, 150);
  const selRun = await evaluate(`(async () => {
    const s = window.__MX;
    const { applyPlatt } = await import('./assets/js/reliability.js');
    const pack = s.confidenceCalibration;
    const info = s.confidenceCalibrationInfo;
    const thr = pack.selective && pack.selective.threshold;
    const evs = s.events.filter((e) => !e.artifact && e.reading && e.reading.confidenceRaw > 0);
    const mismatches = [];
    let acceptN = 0, abstainN = 0;
    for (const e of evs) {
      const c = applyPlatt(e.reading.confidenceRaw, pack.platt);
      const expect = c >= thr - 1e-12 ? 'accept' : 'abstain';
      if (e.reading.selectiveDecision !== expect) mismatches.push('ev' + e.id + ':' + e.reading.selectiveDecision + '!=' + expect);
      if (e.reading.selectiveThreshold !== thr || e.reading.selectiveRiskTarget !== pack.selective.targetRisk) mismatches.push('ev' + e.id + ':threshold/risk');
      if (e.reading.selectiveDecision === 'accept') acceptN += 1; else abstainN += 1;
    }
    return {
      infoSel: { feasible: info.selectiveFeasible, threshold: info.selectiveThreshold, targetRisk: info.selectiveTargetRisk, coverage: info.selectiveCoverage, upper: info.selectiveErrorUpperBound, aurc: info.riskAurc, eaurc: info.riskEaurc },
      packSel: pack.selective, packAurc: pack.riskCoverage && pack.riskCoverage.aurc,
      events: evs.length, mismatches, acceptN, abstainN,
    };
  })()`);
  await evaluate(`document.querySelector('#btnReport').click()`);
  await waitFor(`document.querySelector('#reportDialog')?.open === true && !!document.querySelector('#reportBody [data-conf-selective]')`, Boolean, 5000, 100);
  const selRep = await evaluate(`(() => {
    const sec = document.querySelector('#reportBody [data-confidence-calibration]');
    const box = sec?.querySelector('[data-conf-selective]');
    return {
      open: document.querySelector('#reportDialog')?.open === true,
      feasible: box?.getAttribute('data-selective-feasible') || '',
      text: box?.textContent || '',
      rows: sec ? sec.querySelectorAll('[data-conf-risk-table] tbody tr').length : 0,
    };
  })()`);
  await evaluate(`(() => { const d = document.querySelector('#reportDialog'); if (d && d.open) d.close(); })()`);
  const selExp = await captureExports();
  const selJson = selExp.json;
  const selNonArt = selJson ? selJson.events.filter((e) => !e.artifact) : [];
  const selMeta = selJson && selJson.meta;
  const selEvOk = selNonArt.length > 0 && selNonArt.every((e) => (e.selectiveDecision === 'accept' || e.selectiveDecision === 'abstain')
    && e.confidenceCalibrated === true
    && Math.abs(e.selectiveThreshold - 0.980006) < 1e-9);
  check('批次 81 可行阈值样例：加载后 info/pack 含 selective（阈值 0.980006、覆盖 0.8333、上界 0.0616≤0.08）与 AURC；事件 reading.selectiveDecision 按未四舍五入校准值正确给出 accept/abstain 且带阈值/风险目标；报告区块显示可行阈值/风险表；JSON 导出 meta/事件字段齐全且 schema 自检通过',
    selLoaded === true && selEvSeen === true && selRun.events > 0 && selRun.mismatches.length === 0
    && selRun.acceptN + selRun.abstainN === selRun.events
    && selRun.infoSel.feasible === true && selRun.infoSel.threshold === 0.980006 && selRun.infoSel.targetRisk === 0.08 && selRun.infoSel.coverage === 0.8333
    && Math.abs(selRun.infoSel.upper - 0.0616) < 1e-9 && selRun.infoSel.aurc === 0.0851 && selRun.infoSel.eaurc === 0.0795 && selRun.packAurc === 0.0851
    && selRun.packSel.feasible === true && selRun.packSel.acceptedCount === 100 && selRun.packSel.errors === 2
    && selRep.open && selRep.feasible === '1' && /可行阈值/.test(selRep.text) && /0\.980/.test(selRep.text) && /目标风险 0\.080/.test(selRep.text) && /建议复核/.test(selRep.text) && selRep.rows === 3
    && selJson && selJson.selfCheck && selJson.selfCheck.ok === true && selMeta && selMeta.selectiveFeasible === true && selMeta.selectiveThreshold === 0.980006 && selMeta.riskAurc === 0.0851
    && selEvOk && selExp.hasCsv,
    JSON.stringify({ selLoaded, selEvSeen, selRun, selRep, selMeta, selEvOk, selfCheck: selJson && selJson.selfCheck, hasJson: !!selJson, csvHead: (selExp.csvHead || '').slice(0, 60), sample: selNonArt.slice(0, 2).map((e) => ({ d: e.selectiveDecision, t: e.selectiveThreshold, c: e.confidence, raw: e.confidenceRaw })) }));
  // 关闭报告弹窗，继续后续未加载/非法用例
  await evaluate(`(() => { const d = document.querySelector('#reportDialog'); if (d && d.open) d.close(); })()`);

  // ---------- 2) 未加载校准：行为不变 ----------
  await send('Page.navigate', { url: `${BASE}?accept=1&demo=1` });
  await waitDemo();
  const hasEv = await waitFor(`window.__MX.events.some((e) => !e.artifact && e.reading && e.reading.confidence > 0)`, Boolean, 14000, 150);
  const expRaw = await captureExports();
  const jRaw = expRaw.json;
  const rawNonArt = jRaw ? jRaw.events.filter((e) => !e.artifact) : [];
  check('未加载 ?confidenceCalib 时保持不变：meta={loaded:false,calibrated:false}、事件 confidenceCalibrated=false、confidence 与 raw 相同',
    hasEv === true && !!jRaw && jRaw.selfCheck && jRaw.selfCheck.ok === true
    && jRaw.meta && jRaw.meta.loaded === false && jRaw.meta.calibrated === false
    && rawNonArt.length > 0 && rawNonArt.every((e) => e.confidenceCalibrated === false)
    && rawNonArt.every((e) => Math.abs(e.confidence - e.confidenceRaw) < 0.0011),
    JSON.stringify({ meta: jRaw && jRaw.meta, sample: rawNonArt.slice(0, 2).map((e) => ({ conf: e.confidence, raw: e.confidenceRaw, cal: e.confidenceCalibrated })) }));

  // ---------- 3) 校准文件 404 / 结构非法：回退未校准并提示，不崩溃 ----------
  await send('Page.navigate', { url: `${BASE}?accept=1&confidenceCalib=./models/no-such-calibration.json` });
  await waitFor(`!!window.__MX && window.__MX.confidenceCalibrationInfo && window.__MX.confidenceCalibrationInfo.loaded === false`, Boolean, 8000, 100);
  const bad404 = await evaluate(`(() => { const s = window.__MX; return { info: s.confidenceCalibrationInfo, pack: s.confidenceCalibration, toast: document.querySelector('#toast')?.textContent || '' }; })()`);
  check('校准文件 404：记录 loaded=false 与错误信息、不保留校准包、toast 提示回退未校准',
    bad404.info && bad404.info.loaded === false && bad404.info.calibrated === false && /HTTP 404/.test(bad404.info.error || '')
    && bad404.pack === null && bad404.toast.includes('置信度校准加载失败'),
    JSON.stringify(bad404));

  await send('Page.navigate', { url: `${BASE}?accept=1&confidenceCalib=./models/emotion-model.sample.json` });
  await waitFor(`!!window.__MX && window.__MX.confidenceCalibrationInfo && window.__MX.confidenceCalibrationInfo.loaded === false`, Boolean, 8000, 100);
  const badSchema = await evaluate(`(() => { const s = window.__MX; return { info: s.confidenceCalibrationInfo, pack: s.confidenceCalibration }; })()`);
  check('校准文件结构非法（误传情绪模型 JSON）：validateConfidenceCalibration 拒绝并回退未校准',
    badSchema.info && badSchema.info.loaded === false && /schema/.test(badSchema.info.error || '') && badSchema.pack === null,
    JSON.stringify(badSchema));

  // MediaPipe/TFLite 在 CPU 委托初始化时会以 console.error 输出一条 INFO 日志，不属于应用错误
  const consoleErrs = consoleErrors.filter((c) => !/^INFO: Created TensorFlow Lite XNNPACK delegate/.test(c));
  const ex = [...exceptions, ...consoleErrs.map((c) => `console.error: ${c}`)];
  check('无未捕获异常', exceptions.length === 0 && consoleErrs.length === 0, ex.join(' | '));
} catch (err) {
  check('置信度校准浏览器回归执行无异常', false, String(err?.stack || err));
} finally {
  close();
}

console.log('\n===== 运行时置信度校准回归（ACC-11 / EXT-B-05） =====');
let pass = 0;
for (const c of checks) {
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : '  → ' + c.detail}`);
  if (c.ok) pass += 1;
}
console.log(`\n结果：${pass}/${checks.length} ${pass === checks.length ? 'ALL PASS' : 'FAILED'}`);
process.exit(pass === checks.length ? 0 : 1);
