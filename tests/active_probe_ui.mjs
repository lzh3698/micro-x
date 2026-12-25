/**
 * tests/active_probe_ui.mjs — 主动探测浏览器回归（候选批次 90 / 第九十一批）
 *
 * 覆盖（?probe=adaptive&probeSeed=7 演示模式）：
 *  1) 启动后固定默认四段未被破坏（既有 regress/i18n 覆盖），本脚本验证自适应模式：
 *     首段由 EIG 选中 stress、/ 6 段计划、记录 eigBefore/初始后验、自然完成一段后后验已更新；
 *  2) 跳过剩余段后结果弹窗包含主动探测分析包（replayOk=true、任务时间轴、合成/工具链声明）；
 *  3) 导出分析包按钮产出 microx-active-probe-export JSON（含 log/results/analysis/taskTimeline/声明，无 NaN）；
 *  4) 会话 JSON 报告导出包含 activeProbe（schema/design/seed/log/analysis）且 meta.exportSelfCheck.ok=true；
 *  5) 将导出的会话 JSON 交给 scripts/active_probe_eval.mjs analyze 离线复算：exit 0、available:true、replayOk:true、
 *     stepCount 与浏览器记录一致。
 * 说明：全部为合成演示信号/注入任务电池验证；不代表真实读心、真实准确率、真实被试效应、现场性能或诊断/测谎结论；
 *       真实数据验证仍待 ACC-02。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser, sleep } from './cdp.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts', 'active_probe_eval.mjs');
const URL = 'http://localhost:8765/index.html?accept=1&demo=1&probe=adaptive&probeSeed=7&regress=1';
const { evaluate, waitFor, exceptions, close } = await launchBrowser({ prefix: 'microx-active-probe-ui', url: URL, windowSize: '1280,860' });

const mustWait = async (cond, label, timeout = 8000, interval = 80) => {
  const ok = await waitFor(cond, Boolean, timeout, interval);
  if (!ok) {
    let info = {};
    try {
      info = await evaluate(`(() => {
        const s = window.__MX || {};
        const p = s.probe || {};
        return { mode: s.mode, running: s.running, paused: s.paused, probe: { active: p.active, index: p.index, mode: p.mode, results: p.results?.length, log: p.log?.length, planKeys: p.planKeys }, dialogOpen: document.querySelector('#probeDialog')?.open, bodyLen: document.querySelector('#probeBody')?.textContent.length };
      })()`);
    } catch {}
    throw new Error(`等待失败：${label}（${JSON.stringify(info)}）`);
  }
  return true;
};

const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail });
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'microx-active-probe-ui-export-'));
let exportedSessionFile = null;

try {
  // launchBrowser 直接以目标 URL 启动；导航后等待新文档就绪
  const ready = await waitFor(`window.__MX?.mode === 'demo' && window.__MX?.running === true && window.__MX_API?.now() > 1.5`, Boolean, 30000, 150);
  if (!ready) {
    const info = await evaluate(`({ href: location.href, hasMX: !!window.__MX, mode: window.__MX?.mode, running: window.__MX?.running, api: !!window.__MX_API })`);
    throw new Error(`演示会话未就绪：${JSON.stringify(info)}`);
  }

  // 1) 启动自适应引导观察：首段应为 EIG 最高的 stress，计划总段数 6
  await evaluate(`document.querySelector('#btnProbe').click()`);
  await mustWait(`window.__MX?.probe?.active === true && window.__MX?.probe?.mode === 'adaptive' && window.__MX?.probe?.index === 0 && window.__MX?.probe?.current != null && !document.querySelector('#probeOverlay').hidden`, '自适应引导观察进入首段', 6000, 60);
  await sleep(250);
  const started = await evaluate(`(() => {
    const p = window.__MX.probe;
    const cur = p.current || {};
    const stepText = document.querySelector('#probeStep')?.textContent.trim() || '';
    const titleText = document.querySelector('#probeTitle')?.textContent.trim() || '';
    const top = window.__MX_API.activeProbe.selectNext(null, []);
    return {
      mode: p.mode, seed: p.seed, maxSteps: p.maxSteps, planKeys: [...p.planKeys],
      index: p.index, key: cur.key, samples: cur.samples, eigBefore: cur.eigBefore,
      entropyBefore: cur.entropyBefore, posteriorBefore: cur.posteriorBefore,
      topTask: top?.taskId, topEig: top?.eig,
      stepText, titleText, overlayVisible: !document.querySelector('#probeOverlay').hidden,
      debugMode: window.__MX_API.activeProbe.mode(),
      taskCount: window.__MX_API.activeProbe.tasks().length,
    };
  })()`);
  const okStarted = started.mode === 'adaptive' && started.seed === 7 && started.maxSteps === 6 && started.index === 0
    && started.overlayVisible === true && started.debugMode === 'adaptive' && started.taskCount === 8
    && started.planKeys.length >= 1 && started.planKeys[0] === 'stress' && started.key === 'stress'
    && started.topTask === 'stress' && Number.isFinite(started.topEig) && Math.abs(started.topEig - started.eigBefore) < 1e-9
    && /\/ 6/.test(started.stepText) && started.titleText === '压力回忆'
    && Number.isFinite(started.eigBefore) && Math.abs(started.eigBefore - 0.27286776095) < 1e-6
    && Math.abs(started.entropyBefore - Math.log2(5)) < 1e-6
    && started.posteriorBefore && Math.abs(started.posteriorBefore.calm - 0.2) < 1e-9 && Math.abs(started.posteriorBefore.stress - 0.2) < 1e-9;
  check('自适应引导观察启动：mode=adaptive、seed=7、6 段计划、EIG 首选 stress（eigBefore≈0.272868、先验均匀）、提示“第 1 / 6 段”和压力回忆标题', okStarted, JSON.stringify(started));

  // 2) 等首段自然完成（约 12s），确认结果/后验/日志已记录
  const firstDone = await waitFor(`window.__MX?.probe?.results?.length >= 1 && window.__MX?.probe?.results?.[0]?.skipped === false && window.__MX?.probe?.log?.length >= 1`, Boolean, 22000, 150);
  const firstInfo = await evaluate(`(() => {
    const p = window.__MX.probe;
    const r = p.results[0] || {};
    const l = p.log[0] || {};
    const states = ['calm', 'stress', 'joy', 'load', 'suppressed'];
    const post = p.posterior || {};
    const sum = states.reduce((a, s) => a + Number(post[s] || 0), 0);
    const uniform = states.every((s) => Math.abs(Number(post[s] || 0) - 0.2) < 1e-9);
    const after = r.posteriorAfter || {};
    const matchesAfter = states.every((s) => Math.abs(Number(post[s] || 0) - Number(after[s] || 0)) < 1e-9);
    return {
      results: p.results.length, logLen: p.log.length, key: r.key, taskId: l.taskId,
      samples: r.samples, skipped: r.skipped, invalid: r.invalid, outcome: r.outcome,
      responseScore: r.responseScore, eigBefore: r.eigBefore, entropyBefore: r.entropyBefore,
      posteriorAfter: r.posteriorAfter, infoGain: r.infoGain, predictedProbability: r.predictedProbability,
      tStart: r.tStart, tEnd: r.tEnd, logOutcome: l.outcome, logTaskId: l.taskId,
      posterior: post, sum, notUniform: !uniform, matchesAfter,
    };
  })()`);
  const okFirst = firstDone && firstInfo.results >= 1 && firstInfo.logLen >= 1
    && firstInfo.key === 'stress' && firstInfo.taskId === 'stress' && firstInfo.logTaskId === 'stress'
    && firstInfo.samples > 0 && firstInfo.skipped === false
    && ['low', 'mid', 'high'].includes(firstInfo.outcome) && firstInfo.logOutcome === firstInfo.outcome
    && Number.isFinite(firstInfo.responseScore) && firstInfo.responseScore >= 0 && firstInfo.responseScore <= 1
    && Number.isFinite(firstInfo.eigBefore) && Number.isFinite(firstInfo.infoGain) && Number.isFinite(firstInfo.predictedProbability)
    && Number.isFinite(firstInfo.tStart) && Number.isFinite(firstInfo.tEnd) && firstInfo.tEnd > firstInfo.tStart
    && Number.isFinite(firstInfo.sum) && Math.abs(firstInfo.sum - 1) < 1e-6 && firstInfo.notUniform === true
    && firstInfo.matchesAfter === true
    && firstInfo.posteriorAfter && firstInfo.posteriorAfter[firstInfo.outcome === 'low' ? 'calm' : 'stress'] >= 0;
  check('首段自然完成：记录结果与日志（stress、outcome low/mid/high、eigBefore/infoGain/predictedProbability/tStart<tEnd），后验已按贝叶斯更新且与 posteriorAfter 一致、不再均匀', okFirst, JSON.stringify(firstInfo));

  // 3) 跳过剩余段直到结果弹窗打开
  await sleep(600); // 避开 advanceProbe 的 0.5s 防抖
  for (let i = 0; i < 9; i++) {
    const done = await evaluate(`window.__MX?.probe?.active === false && document.querySelector('#probeDialog')?.open === true`);
    if (done) break;
    await evaluate(`document.querySelector('#btnProbeNext')?.click()`);
    await sleep(680);
  }
  await mustWait(`window.__MX?.probe?.active === false && document.querySelector('#probeDialog')?.open === true`, '结束自适应引导观察并打开结果弹窗', 8000, 100);
  const finalInfo = await evaluate(`(() => {
    const p = window.__MX.probe;
    const a = p.analysis || {};
    const body = document.querySelector('#probeBody');
    const text = body?.textContent || '';
    const tl = a.taskTimeline || {};
    const states = ['calm', 'stress', 'joy', 'load', 'suppressed'];
    const post = p.posterior || {};
    const finalPost = a.finalPosterior || {};
    const sameFinal = states.every((s) => Math.abs(Number(post[s] || 0) - Number(finalPost[s] || 0)) < 1e-9);
    return {
      active: p.active, results: p.results.length, logLen: p.log.length, planKeys: [...p.planKeys],
      analysis: { available: a.available, reason: a.reason, design: a.design, seed: a.seed, stepCount: a.stepCount, skippedSteps: a.skippedSteps, replayOk: a.replayOk, mismatches: a.mismatches, mapState: a.mapState, meanSelectedEig: a.meanSelectedEig, finalEntropy: a.finalEntropy, priorEntropy: a.priorEntropy, entropyReduction: a.entropyReduction },
      timeline: { available: tl.available, records: tl.records?.length, counts: tl.counts, first: tl.records?.[0], last: tl.records?.[tl.records?.length - 1] },
      sameFinal, hasAnalysisSection: !!body.querySelector('[data-probe-analysis]'), hasStats: (body.querySelector('[data-probe-analysis-stats]')?.textContent || '').length > 10,
      hasTimeline: !!body.querySelector('[data-probe-timeline]'), hasExportBtn: !!body.querySelector('[data-probe-export]'),
      hasHeading: /主动探测分析包|Active Probe Analysis Package/.test(text),
      hasCaveat: /不代表真实读心|does not establish real mind-reading/.test(text),
      hasReplayText: /离线复算一致|replay consistent/.test(text),
      bodyLen: text.trim().length,
    };
  })()`);
  const okFinal = finalInfo.active === false && finalInfo.results >= 1 && finalInfo.logLen >= 1
    && finalInfo.analysis.available === true && finalInfo.analysis.design === 'adaptive' && finalInfo.analysis.seed === 7
    && finalInfo.analysis.stepCount >= 1 && finalInfo.analysis.replayOk === true && finalInfo.analysis.mismatches.length === 0
    && Number.isFinite(finalInfo.analysis.mapState ? 1 : NaN) && Number.isFinite(finalInfo.analysis.meanSelectedEig)
    && Number.isFinite(finalInfo.analysis.finalEntropy) && Number.isFinite(finalInfo.analysis.entropyReduction)
    && finalInfo.analysis.entropyReduction >= 0 && finalInfo.sameFinal === true
    && finalInfo.timeline.available === true && finalInfo.timeline.records >= 2 && finalInfo.timeline.counts.start >= 1 && finalInfo.timeline.counts.end >= 1
    && finalInfo.timeline.first?.phase === 'start' && finalInfo.timeline.first?.taskId === 'stress'
    && finalInfo.timeline.last?.phase === 'end' && finalInfo.timeline.last?.taskId === 'stress'
    && finalInfo.hasAnalysisSection && finalInfo.hasStats && finalInfo.hasTimeline && finalInfo.hasExportBtn
    && finalInfo.hasHeading && finalInfo.hasCaveat && finalInfo.hasReplayText && finalInfo.bodyLen > 100;
  check('结果弹窗主动探测分析包：analysis.available/replayOk=true、stepCount≥1、最终后验与运行态一致、MAP/平均 EIG/熵下降有限；任务时间轴含 start/end（stress）；DOM 含分析区/统计/时间轴/导出按钮与合成声明', okFinal, JSON.stringify(finalInfo));

  // 4) 导出分析包按钮（拦截 Blob 捕获，不实际下载）
  const pkgExport = await evaluate(`(async () => {
    const captured = [];
    const origCreate = URL.createObjectURL.bind(URL);
    const origClick = HTMLAnchorElement.prototype.click;
    URL.createObjectURL = (blob) => { captured.push(blob); return origCreate(blob); };
    HTMLAnchorElement.prototype.click = function () {};
    try {
      document.querySelector('[data-probe-export]')?.click();
      await new Promise((r) => setTimeout(r, 200));
    } finally {
      URL.createObjectURL = origCreate;
      HTMLAnchorElement.prototype.click = origClick;
    }
    let text = '';
    try { text = await captured[0].text(); } catch {}
    let pkg = null;
    try { pkg = JSON.parse(text); } catch {}
    return {
      count: captured.length, textLen: text.length, bad: /:\\s*(NaN|Infinity|-Infinity)\\b/.test(text),
      toast: document.querySelector('#toast')?.textContent.trim() || '',
      pkg: pkg && {
        schema: pkg.schema, version: pkg.version, app: pkg.app, design: pkg.design, seed: pkg.seed,
        prior: pkg.prior, posterior: pkg.posterior, logLen: pkg.log?.length, resultsLen: pkg.results?.length,
        result0: pkg.results?.[0], analysis: pkg.analysis && { available: pkg.analysis.available, design: pkg.analysis.design, seed: pkg.analysis.seed, stepCount: pkg.analysis.stepCount, replayOk: pkg.analysis.replayOk, mismatches: pkg.analysis.mismatches?.length, mapState: pkg.analysis.mapState, finalPosterior: pkg.analysis.finalPosterior },
        timeline: pkg.analysis?.taskTimeline && { available: pkg.analysis.taskTimeline.available, records: pkg.analysis.taskTimeline.records?.length, counts: pkg.analysis.taskTimeline.counts },
        evidenceLevel: pkg.evidenceLevel, noAccuracyClaim: pkg.noAccuracyClaim, caveat: pkg.caveat,
      },
    };
  })()`);
  const pk = pkgExport.pkg;
  const postOk = (p) => {
    const st = ['calm', 'stress', 'joy', 'load', 'suppressed'];
    return !!p && st.every((s) => Number.isFinite(p[s]) && p[s] >= 0)
      && Math.abs(st.reduce((a, s) => a + p[s], 0) - 1) < 1e-6
      && st.some((s) => Math.abs(p[s] - 0.2) > 1e-6);
  };
  const okPkg = pkgExport.count === 1 && pkgExport.textLen > 200 && pkgExport.bad === false && !!pk
    && pk.schema === 'microx-active-probe-export' && pk.version === 1 && pk.app === 'MICRO-X'
    && pk.design === 'adaptive' && pk.seed === 7 && pk.prior?.stress === 0.2 && postOk(pk.posterior)
    && pk.logLen >= 1 && pk.resultsLen >= 1 && pk.result0 && pk.result0.taskId === 'stress'
    && ['low', 'mid', 'high'].includes(pk.result0.outcome) && Number.isFinite(pk.result0.responseScore)
    && pk.analysis && pk.analysis.available === true && pk.analysis.design === 'adaptive' && pk.analysis.seed === 7
    && pk.analysis.stepCount >= 1 && pk.analysis.replayOk === true && pk.analysis.mismatches === 0
    && pk.timeline && pk.timeline.available === true && pk.timeline.records >= 2 && pk.timeline.counts.start >= 1 && pk.timeline.counts.end >= 1
    && pk.evidenceLevel === 'synthetic_or_toolchain_only' && pk.noAccuracyClaim === true
    && /不代表真实读心/.test(pk.caveat || '') && /合成/.test(pk.caveat || '')
    && /已导出主动探测分析包|Active probe analysis package exported/.test(pkgExport.toast)
    && /可离线复算|offline replayable/.test(pkgExport.toast);
  check('导出分析包按钮：下载 1 个 JSON（microx-active-probe-export v1、adaptive/seed=7、prior/posterior、log/results、analysis.replayOk=true、taskTimeline、synthetic_or_toolchain_only 与合成声明，无 NaN/Infinity），toast 提示可离线复算', okPkg, JSON.stringify(pkgExport));

  // 5) 会话 JSON 报告导出包含 activeProbe，并离线交给 CLI analyze 复算
  await evaluate(`document.querySelector('#probeDialog')?.close()`);
  await evaluate(`document.querySelector('#btnReport')?.click()`);
  await mustWait(`document.querySelector('#reportDialog')?.open === true && document.querySelector('#reportBody')?.textContent.length > 100`, '打开报告弹窗', 6000, 100);
  const reportExport = await evaluate(`(async () => {
    const captured = [];
    const origCreate = URL.createObjectURL.bind(URL);
    const origClick = HTMLAnchorElement.prototype.click;
    URL.createObjectURL = (blob) => { captured.push(blob); return origCreate(blob); };
    HTMLAnchorElement.prototype.click = function () {};
    try {
      document.querySelector('[data-export="json"]')?.click();
      await new Promise((r) => setTimeout(r, 300));
    } finally {
      URL.createObjectURL = origCreate;
      HTMLAnchorElement.prototype.click = origClick;
    }
    let text = '';
    try { text = await captured[0].text(); } catch {}
    let data = null;
    try { data = JSON.parse(text); } catch {}
    return {
      count: captured.length, textLen: text.length, bad: /:\\s*(NaN|Infinity|-Infinity)\\b/.test(text),
      session: data && {
        app: data.app, version: data.version,
        selfCheck: data.meta?.exportSelfCheck && { ok: data.meta.exportSelfCheck.ok, errors: data.meta.exportSelfCheck.errors },
        activeProbe: data.activeProbe && {
          schema: data.activeProbe.schema, version: data.activeProbe.version, design: data.activeProbe.design, seed: data.activeProbe.seed,
          prior: data.activeProbe.prior, posterior: data.activeProbe.posterior,
          logLen: data.activeProbe.log?.length, resultsLen: data.activeProbe.results?.length,
          result0: data.activeProbe.results?.[0],
          analysis: data.activeProbe.analysis && { available: data.activeProbe.analysis.available, design: data.activeProbe.analysis.design, seed: data.activeProbe.analysis.seed, stepCount: data.activeProbe.analysis.stepCount, replayOk: data.activeProbe.analysis.replayOk, mismatches: data.activeProbe.analysis.mismatches?.length, finalPosterior: data.activeProbe.analysis.finalPosterior },
          evidenceLevel: data.activeProbe.evidenceLevel, noAccuracyClaim: data.activeProbe.noAccuracyClaim, caveat: data.activeProbe.caveat,
        },
      },
      rawLength: text.length,
    };
  })()`);
  // 保存原始 JSON 供 CLI 离线复算
  const rawSession = await evaluate(`(async () => {
    const captured = [];
    const origCreate = URL.createObjectURL.bind(URL);
    const origClick = HTMLAnchorElement.prototype.click;
    URL.createObjectURL = (blob) => { captured.push(blob); return origCreate(blob); };
    HTMLAnchorElement.prototype.click = function () {};
    try {
      document.querySelector('[data-export="json"]')?.click();
      await new Promise((r) => setTimeout(r, 300));
    } finally {
      URL.createObjectURL = origCreate;
      HTMLAnchorElement.prototype.click = origClick;
    }
    try { return await captured[0].text(); } catch { return ''; }
  })()`);
  exportedSessionFile = path.join(tmpDir, 'session-export.json');
  fs.writeFileSync(exportedSessionFile, rawSession, 'utf8');
  const se = reportExport.session;
  const ap = se?.activeProbe;
  const okReportExport = reportExport.count === 1 && reportExport.textLen > 500 && reportExport.bad === false
    && se && se.app === 'MICRO-X' && typeof se.version === 'string' && se.selfCheck?.ok === true && se.selfCheck.errors.length === 0
    && ap && ap.schema === 'microx-active-probe-export' && ap.version === 1 && ap.design === 'adaptive' && ap.seed === 7
    && ap.prior?.stress === 0.2 && postOk(ap.posterior) && ap.logLen >= 1 && ap.resultsLen >= 1
    && ap.result0 && ap.result0.taskId === 'stress' && ['low', 'mid', 'high'].includes(ap.result0.outcome)
    && ap.analysis && ap.analysis.available === true && ap.analysis.design === 'adaptive' && ap.analysis.seed === 7
    && ap.analysis.stepCount >= 1 && ap.analysis.replayOk === true && ap.analysis.mismatches === 0
    && Number.isFinite(ap.analysis.finalPosterior?.stress)
    && ap.evidenceLevel === 'synthetic_or_toolchain_only' && ap.noAccuracyClaim === true && /不代表真实读心/.test(ap.caveat || '');

  // CLI 离线复算导出的会话 JSON
  const cli = spawnSync(process.execPath, [SCRIPT, 'analyze', exportedSessionFile], { cwd: ROOT, encoding: 'utf8', timeout: 60000, maxBuffer: 16 * 1024 * 1024 });
  let cliJson = null;
  try { cliJson = JSON.parse(cli.stdout); } catch {}
  const okCli = cli.status === 0 && cliJson && cliJson.available === true && cliJson.design === 'adaptive' && cliJson.seed === 7
    && cliJson.replayOk === true && cliJson.mismatches.length === 0
    && cliJson.stepCount === ap?.analysis?.stepCount && cliJson.stepCount >= 1
    && cliJson.taskTimeline?.available === true && cliJson.taskTimeline.counts.start >= 1 && cliJson.taskTimeline.counts.end >= 1
    && /主动探测离线复算/.test(cli.stderr) && /复算一致/.test(cli.stderr) && /不代表真实读心/.test(cli.stderr)
    && !/:\s*(NaN|Infinity|-Infinity)\b/.test(cli.stdout);
  check('会话 JSON 导出与离线复算：activeProbe 含 schema/design/seed/prior/posterior/log/results/analysis（replayOk=true）/任务时间轴与合成声明，meta.exportSelfCheck.ok=true 且无 NaN；导出的会话 JSON 交 scripts/active_probe_eval.mjs analyze 复算 exit 0、available:true、replayOk:true、stepCount 与浏览器一致、stderr 复算一致与边界声明', okReportExport && okCli, JSON.stringify({ okReportExport, okCli, report: { count: reportExport.count, len: reportExport.textLen, selfCheck: se?.selfCheck, ap: ap && { schema: ap.schema, design: ap.design, logLen: ap.logLen, resultsLen: ap.resultsLen, result0: ap.result0, analysis: ap.analysis, evidenceLevel: ap.evidenceLevel, caveat: ap.caveat } }, cli: { status: cli.status, err: cli.stderr.slice(0, 240), parsed: cliJson && { available: cliJson.available, design: cliJson.design, seed: cliJson.seed, replayOk: cliJson.replayOk, stepCount: cliJson.stepCount, ma: cliJson.mismatches, tl: cliJson.taskTimeline && { av: cliJson.taskTimeline.available, counts: cliJson.taskTimeline.counts } } } }));

  check('无未捕获异常', exceptions.length === 0, exceptions.join(' | '));
} catch (err) {
  check('浏览器主动探测回归执行', false, String(err?.message || err));
} finally {
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  close();
}

console.log('\n===== 主动探测浏览器回归（候选批次 90） =====');
let pass = 0;
for (const c of checks) {
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : '  →  ' + c.detail}`);
  if (c.ok) pass += 1;
}
console.log(`\n结果：${pass}/${checks.length} ${pass === checks.length ? 'ALL PASS' : 'FAILED'}`);
process.exit(pass === checks.length ? 0 : 1);
