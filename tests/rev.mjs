/**
 * tests/rev.mjs — 2026-12-20 复核项浏览器回归（REV-01/02/03/04/05/13/19/22/31/32/33 + EXT-B-09 漂移导出与报告区块）
 *
 * 用法：node tests/rev.mjs（需先启动 server.js 8765，或直接 node tests/run-all.mjs）
 */
import { launchBrowser, sleep } from './cdp.mjs';

const BASE = 'http://localhost:8765/index.html?accept=1&rev-test=1';
const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail });
const allExceptions = [];

const { send, evaluate, waitFor, exceptions, consoleErrors, close } = await launchBrowser({
  prefix: 'microx-rev',
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
});

try {
  await send('Page.navigate', { url: BASE });
  await waitFor(`!!window.__MX_API && !!window.__MX_REVIEW`, Boolean, 20000, 150);

  // ---------- REV-01 / 02 / 05 / 32：基线保持、reset 重放、时序模式跨会话 ----------
  const firstStart = await evaluate(`(() => {
    const s = window.__MX;
    s.calibration = { au: { AU4: { median: 0.12, mad: 0.02 }, AU12: { median: 0.08, mad: 0.015 } }, samples: 30, duration: 8, capturedAt: 'rev-test' };
    const sel = document.querySelector('#temporalSelect');
    sel.value = 'model';
    sel.dispatchEvent(new Event('change'));
    window.__MX_API.startDemo();
    // 在首个演示帧到达前同步读取：base 应等于校准中位数（之后 Holt 基线会随帧自适应更新）
    return {
      hasCal: !!s.calibration,
      base: s.detector.state.AU4.base,
      noise: s.detector.state.AU12.noise,
      temporalMode: s.detector.temporalMode,
      stateMode: s.temporalMode,
    };
  })()`);
  await waitFor(`window.__MX.mode === 'demo' && window.__MX.running`, Boolean, 5000, 50);
  check('REV-01 新会话保留并应用个体校准', firstStart.hasCal && Math.abs(firstStart.base - 0.12) < 1e-9 && Math.abs(firstStart.noise - 0.015) < 1e-9, JSON.stringify(firstStart));
  check('REV-05 新会话检测器遵循时序模型选择', firstStart.temporalMode === 'model' && firstStart.stateMode === 'model', JSON.stringify(firstStart));

  await waitFor(`window.__MX.events.length > 0`, Boolean, 12000, 150);
  const modelInfo = await evaluate(`(() => {
    const s = window.__MX;
    return { events: s.events.length, modelScores: s.events.map((e) => e.modelScore).filter((v) => v != null).length };
  })()`);
  check('REV-05 model 模式事件带 modelScore', modelInfo.events > 0 && modelInfo.modelScores > 0, JSON.stringify(modelInfo));

  // 注入跨会话脏数据 -> 停止 -> 重新开始 demo
  const afterRestart = await evaluate(`(() => {
    const s = window.__MX;
    s.annotations = { 1: { label: 'true', note: 'old' } };
    s.clipClips.set(1, new Blob(['x']));
    s.droppedFrames = 7;
    s.latencySamples = [1, 2];
    s.maxFaceCount = 3;
    s.bystanderWarned = true;
    s.lastQualityWarnAt = 50;
    s.lastRadarAt = 12;
    s.probe.results = [{ a: 1 }];
    s.detector.recentEvents = [{ id: 99 }];
    window.__MX_REVIEW.checked.add(1);
    window.__MX_API.stopSession();
    window.__MX_API.startDemo();
    return {
      annotations: Object.keys(s.annotations || {}).length,
      clips: s.clipClips.size,
      droppedFrames: s.droppedFrames,
      latencySamples: s.latencySamples.length,
      maxFaceCount: s.maxFaceCount,
      bystanderWarned: s.bystanderWarned,
      lastQualityWarnAt: s.lastQualityWarnAt,
      lastRadarAt: s.lastRadarAt,
      probeResults: s.probe.results.length,
      recentEvents: s.detector.recentEvents.length,
      reviewChecked: window.__MX_REVIEW.checked.size,
      hasCal: !!s.calibration,
      base: s.detector.state.AU4.base,
      events: s.events.length,
      statsEvents: s.stats.events,
      temporalMode: s.detector.temporalMode,
    };
  })()`);
  const isolatedOk = afterRestart.annotations === 0 && afterRestart.clips === 0 && afterRestart.droppedFrames === 0
    && afterRestart.latencySamples === 0 && afterRestart.maxFaceCount === 0 && afterRestart.bystanderWarned === false
    && afterRestart.lastQualityWarnAt === -99 && afterRestart.lastRadarAt === 0 && afterRestart.probeResults === 0
    && afterRestart.recentEvents === 0 && afterRestart.reviewChecked === 0 && afterRestart.events === 0 && afterRestart.statsEvents === 0;
  check('REV-03/31 跨会话字段全部隔离清零', isolatedOk, JSON.stringify(afterRestart));
  check('REV-01/32 重新开始会话仍沿用校准基线', afterRestart.hasCal && Math.abs(afterRestart.base - 0.12) < 1e-9, JSON.stringify(afterRestart));
  check('REV-05 重新开始会话仍保持 model 模式', afterRestart.temporalMode === 'model', afterRestart.temporalMode);

  const resetCal = await evaluate(`(() => {
    const s = window.__MX;
    s.detector.reset();
    return { base: s.detector.state.AU4.base, noise: s.detector.state.AU4.noise };
  })()`);
  check('REV-02 detector.reset 自动重放校准', Math.abs(resetCal.base - 0.12) < 1e-9 && Math.abs(resetCal.noise - 0.02) < 1e-9, JSON.stringify(resetCal));

  // ---------- REV-04 / 33：回放与演示/重置互斥 ----------
  await waitFor(`window.__MX.rawFrames.length > 20`, Boolean, 8000, 150);
  await evaluate(`document.querySelector('#btnSaveSession').click()`);
  const saved = await waitFor(`document.querySelectorAll('[data-replay]').length > 0`, Boolean, 6000, 150);
  check('准备：保存会话可供回放', saved === true, '');

  await evaluate(`document.querySelector('[data-replay]').click()`);
  await waitFor(`window.__MX.replay.active === true`, Boolean, 4000, 50);
  const replayStarted = await evaluate(`({ active: window.__MX.replay.active, timer: !!window.__MX.replay.timer, mode: window.__MX.mode })`);
  check('回放启动且停止实时会话', replayStarted.active && replayStarted.timer && replayStarted.mode === 'idle', JSON.stringify(replayStarted));

  await evaluate(`window.__MX_API.startDemo()`);
  await sleep(450);
  const replayAfterDemo = await evaluate(`(() => { const s = window.__MX; return { active: s.replay.active, timer: s.replay.timer, frames: s.replay.frames.length, idx: s.replay.idx, mode: s.mode, running: s.running }; })()`);
  check('REV-04/33 回放中启动演示后回放停止且不推进', replayAfterDemo.active === false && replayAfterDemo.timer === 0 && replayAfterDemo.frames === 0 && replayAfterDemo.idx === 0 && replayAfterDemo.mode === 'demo' && replayAfterDemo.running === true, JSON.stringify(replayAfterDemo));

  await evaluate(`document.querySelector('[data-replay]').click()`);
  await waitFor(`window.__MX.replay.active === true`, Boolean, 4000, 50);
  const replayAfterReset = await evaluate(`(() => { window.__MX_API.resetSession(); const s = window.__MX; return { active: s.replay.active, timer: s.replay.timer }; })()`);
  check('REV-04/33 回放中重置会话后回放停止', replayAfterReset.active === false && replayAfterReset.timer === 0, JSON.stringify(replayAfterReset));

  // ---------- REV-22：X 弹窗保护与 Space 按钮放行 ----------
  await evaluate(`window.__MX_API.startDemo()`);
  await waitFor(`window.__MX.mode === 'demo' && window.__MX.running`, Boolean, 4000, 50);
  await evaluate(`document.querySelector('#btnReport').click()`);
  await waitFor(`document.querySelector('#reportDialog').open === true`, Boolean, 3000, 50);
  const beforeX = await evaluate(`(() => { const s = window.__MX; document.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', bubbles: true })); return { running: s.running, mode: s.mode, open: document.querySelector('#reportDialog').open }; })()`);
  check('REV-22 弹窗打开时 X 不触发紧急清除', beforeX.running === true && beforeX.mode === 'demo' && beforeX.open === true, JSON.stringify(beforeX));
  await evaluate(`document.querySelector('#reportDialog').close()`);

  const spaceOnButton = await evaluate(`(() => {
    const s = window.__MX;
    const btn = document.querySelector('#btnMirror');
    btn.focus();
    btn.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', key: ' ', bubbles: true }));
    const afterBtn = s.paused;
    document.body.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', key: ' ', bubbles: true }));
    const afterBody = s.paused;
    document.body.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', key: ' ', bubbles: true }));
    return { afterBtn, afterBody, finalPaused: s.paused };
  })()`);
  check('REV-22 焦点在按钮时空格不被全局暂停劫持', spaceOnButton.afterBtn === false && spaceOnButton.afterBody === true && spaceOnButton.finalPaused === false, JSON.stringify(spaceOnButton));

  // ---------- EXT-B-09（第五十五批）：校准漂移记录与重校准提示写入 JSON / 诊断包 ----------
  const drift = await evaluate(`(async () => {
    const s = window.__MX;
    const savedCal = s.calibration;
    s.calibration = null; // 暂停自动漂移检查，隔离本测试
    s.driftSamples = []; s.driftWarnings = []; s.driftStrikes = 0; s.lastDriftWarnAt = -99;
    window.__MX_API.handleDrift(1.2, 100);
    window.__MX_API.handleDrift(1.8, 102);
    window.__MX_API.handleDrift(1.8, 104);
    window.__MX_API.handleDrift(1.8, 106);
    const stateNow = {
      samples: s.driftSamples.slice(), warnings: s.driftWarnings.slice(),
      strikes: s.driftStrikes, lastWarn: s.lastDriftWarnAt,
      toast: document.querySelector('#toast')?.textContent || '',
    };
    const readDriftUI = () => {
      const sec = document.querySelector('#reportBody [data-calibration-drift]');
      return sec ? {
        exists: true,
        text: sec.textContent || '',
        title: sec.querySelector('h3')?.textContent || '',
        rows: sec.querySelectorAll('[data-drift-warnings] tbody tr').length,
        rowCells: [...sec.querySelectorAll('[data-drift-warnings] tbody tr td')].map((td) => td.textContent.trim()),
      } : { exists: false, text: '', title: '', rows: 0, rowCells: [] };
    };
    const captured = [];
    const origCreate = URL.createObjectURL.bind(URL);
    const origClick = HTMLAnchorElement.prototype.click;
    URL.createObjectURL = (blob) => { captured.push(blob); return origCreate(blob); };
    HTMLAnchorElement.prototype.click = function () {};
    let driftZh = null, driftEn = null;
    try {
      document.querySelector('#btnReport').click();
      await new Promise((r) => setTimeout(r, 120));
      driftZh = readDriftUI();
      document.querySelector('#reportBody [data-export="json"]').click();
      await new Promise((r) => setTimeout(r, 200));
      document.querySelector('#btnDiagPack').click();
      await new Promise((r) => setTimeout(r, 200));
      const langBtn = document.querySelector('#btnLang');
      if (langBtn) {
        langBtn.click();
        await new Promise((r) => setTimeout(r, 180));
        const en = readDriftUI();
        driftEn = { ...en, hasCjk: /[\\u4e00-\\u9fff]/.test(en.text || '') };
        langBtn.click();
        await new Promise((r) => setTimeout(r, 180));
      }
    } finally {
      URL.createObjectURL = origCreate;
      HTMLAnchorElement.prototype.click = origClick;
    }
    const texts = await Promise.all(captured.map((b) => b.text()));
    let json = null, diag = null;
    for (const t of texts) {
      try {
        const o = JSON.parse(t);
        if (o && o.app === 'MICRO-X' && o.noFaceData === true) diag = o;
        else if (o && o.app === 'MICRO-X' && o.meta) json = o;
      } catch {}
    }
    try { document.querySelector('#reportDialog').close(); } catch {}
    s.calibration = savedCal;
    return {
      stateNow,
      jsonMeta: json && json.meta && json.meta.calibrationDrift,
      selfCheck: json && json.meta && json.meta.exportSelfCheck,
      diagDrift: diag && diag.calibrationDrift,
      captured: captured.length,
      driftZh,
      driftEn,
    };
  })()`);
  const dm = drift.jsonMeta || {};
  const dd = drift.diagDrift || {};
  const sn = drift.stateNow || {};
  check('EXT-B-09 漂移检查记录与重校准提示写入 JSON meta 与诊断包（策略/样本/提示/离线摘要一致）',
    sn.samples && sn.samples.length === 4 && sn.samples[0].t === 100 && sn.samples[0].ratio === 1.2 && sn.samples[3].t === 106 && sn.samples[3].ratio === 1.8
    && sn.warnings && sn.warnings.length === 1 && sn.warnings[0].t === 106 && sn.warnings[0].ratio === 1.8
    && sn.strikes === 0 && sn.lastWarn === 106 && /静息面部抖动/.test(sn.toast || '')
    && dm.policy && dm.policy.ratioThreshold === 1.5 && dm.policy.warnStrikes === 3 && dm.policy.warnCooldownSec === 60 && dm.policy.checkIntervalSec === 2
    && Array.isArray(dm.samples) && dm.samples.length === 4 && Array.isArray(dm.warnings) && dm.warnings.length === 1
    && dm.summary && dm.summary.n === 4 && dm.summary.aboveThresholdSamples === 3 && dm.summary.longestAboveThresholdRun === 3
    && dm.summary.simulatedWarningCount === 1 && dm.summary.simulatedWarnings && dm.summary.simulatedWarnings[0].t === 106
    && drift.selfCheck && drift.selfCheck.ok === true
    && dd.policy && Array.isArray(dd.samples) && dd.samples.length === 4 && Array.isArray(dd.warnings) && dd.warnings.length === 1
    && dd.summary && dd.summary.simulatedWarningCount === 1 && dd.summary.n === 4
    && drift.captured >= 2,
    JSON.stringify({ sn, dm: dm && { policy: dm.policy, n: dm.summary && dm.summary.n, above: dm.summary && dm.summary.aboveThresholdSamples, warns: dm.summary && dm.summary.simulatedWarningCount }, dd: dd && { n: dd.summary && dd.summary.n, warns: dd.summary && dd.summary.simulatedWarningCount }, selfCheck: drift.selfCheck, captured: drift.captured }));

  const dz = drift.driftZh || {};
  const de = drift.driftEn || {};
  check('EXT-B-09 报告弹窗显示校准漂移监控区块（策略/样本/比值摘要与重校准提示行），切换英文即时重绘且无中文残留',
    dz.exists === true && /校准漂移监控/.test(dz.title || '') && /连续 3 次/.test(dz.text || '') && /> 1\.5/.test(dz.text || '') && /60s/.test(dz.text || '')
    && /样本 4 个/.test(dz.text || '') && /超阈值 3（75%）/.test(dz.text || '') && /最长连续 3/.test(dz.text || '') && /记录提示 1 条/.test(dz.text || '')
    && dz.rows === 1 && dz.rowCells && dz.rowCells.length === 2 && dz.rowCells[0] === '106.0' && dz.rowCells[1] === '1.80'
    && de.exists === true && /Calibration Drift Monitoring/.test(de.title || '') && /ratio > 1\.5/.test(de.text || '') && /4 samples/.test(de.text || '')
    && /above threshold 3 \(75%\)/.test(de.text || '') && /recorded alerts 1/.test(de.text || '') && de.rows === 1 && de.hasCjk === false,
    JSON.stringify({ dz, de }));

  // ---------- EXT-D-10：内存压力降级（关闭缩略图、压缩逐帧缓存、记录 MX-E013） ----------
  const mem = await evaluate(`(() => {
    const s = window.__MX;
    for (let i = 0; i < 9000; i++) s.rawFrames.push({ t: i / 30, valid: 'face', au: { AU4: 0.01 }, quality: 0.9, stability: 1 });
    const before = s.rawFrames.length;
    window.__MX_API.simulateMemoryPressure('rev-test');
    const last = s.errorLog[s.errorLog.length - 1] || null;
    return {
      before, after: s.rawFrames.length, degraded: s.memoryDegraded, snapshotsDisabled: s.snapshotsDisabled,
      snapshots: s.snapshots.length, decimations: s.rawFrames.decimations, code: last && last.code,
      toast: document.querySelector('#toast').textContent,
    };
  })()`);
  check('EXT-D-10 内存压力降级：压缩逐帧缓存并关闭缩略图', mem.before >= 9000 && mem.after <= 7500 && mem.after < mem.before && mem.decimations > 0 && mem.degraded === true && mem.snapshotsDisabled === true && mem.snapshots === 0, JSON.stringify(mem));
  check('EXT-E-04 错误码写入日志与 toast', mem.code === 'MX-E013' && /MX-E013/.test(mem.toast || ''), JSON.stringify({ code: mem.code, toast: mem.toast }));

  // ---------- EXT-C-08：端到端延迟与时间戳漂移样本 ----------
  const lat = await evaluate(`(() => { const s = window.__MX; return { e2e: s.e2eSamples.length, drift: { current: s.lastTimestampDriftMs, maxAbs: s.maxTimestampDriftMs } }; })()`);
  check('EXT-C-08 演示/实时帧记录时间戳漂移字段', typeof lat.drift.current === 'number' && typeof lat.drift.maxAbs === 'number', JSON.stringify(lat));

  // ---------- EXT-B-11：多人脸点击画面手动指定分析主体 ----------
  const pick = await evaluate(`(() => {
    const s = window.__MX;
    const wrap = document.querySelector('#videoWrap');
    const r = wrap.getBoundingClientRect();
    const prev = { mode: s.mode, faceCount: s.faceCount };
    s.mode = 'live'; s.faceCount = 2;
    s.faceBoxes = [
      { minX: 0.1, minY: 0.2, maxX: 0.4, maxY: 0.8, w: 0.3, h: 0.6, area: 0.18, cx: 0.25, cy: 0.5 },
      { minX: 0.6, minY: 0.2, maxX: 0.9, maxY: 0.8, w: 0.3, h: 0.6, area: 0.18, cx: 0.75, cy: 0.5 },
    ];
    wrap.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: r.left + r.width * 0.25, clientY: r.top + r.height * 0.5 }));
    const out = { pick: s.subjectPick, manual: s.subjectSelectionManual, toast: document.querySelector('#toast').textContent };
    s.mode = prev.mode; s.faceCount = prev.faceCount; s.faceBoxes = [];
    s.subjectPick = null; s.subjectSelectionManual = false; s.subjectTrack = null;
    return out;
  })()`);
  check('EXT-B-11 点击画面手动指定分析主体', pick.manual === true && pick.pick && typeof pick.pick.x === 'number' && typeof pick.pick.y === 'number' && /指定分析主体/.test(pick.toast || ''), JSON.stringify(pick));

  // ---------- EXT-C-06：画质套件问题计数重置与状态存在 ----------
  const qState = await evaluate(`(() => { const s = window.__MX; return { counts: s.qualityIssueCounts, hasImgIssues: 'imgIssues' in s }; })()`);
  check('EXT-C-06 画质套件状态字段存在', qState.counts && typeof qState.counts.glare === 'number' && typeof qState.counts.occlusion === 'number' && typeof qState.counts.faceTooSmall === 'number' && qState.hasImgIssues, JSON.stringify(qState));

  // ---------- EXT-C-04：注入 5 点视线模型后 demo 帧输出注视坐标与区域 ----------
  await evaluate(`(() => { window.__MX.gazeModel = { a: 0.35, b: 0, c: 0.5, d: 0, e: 0.35, f: 0.5, n: 5, residual: 0.02, ok: true }; })()`);
  await sleep(400);
  const gazeState = await evaluate(`(() => { const s = window.__MX; const out = { zone: s.gazeZone, pos: s.gazePos, hasGazeCalib: !!(s.gazeCalib && typeof s.gazeCalib === 'object') }; s.gazeModel = null; return out; })()`);
  check('EXT-C-04 5 点视线模型驱动注视区域输出', ['center', 'left', 'right', 'up', 'down'].includes(gazeState.zone) && gazeState.pos && Number.isFinite(gazeState.pos.x) && gazeState.hasGazeCalib, JSON.stringify(gazeState));

  allExceptions.push(...exceptions, ...consoleErrors.map((c) => `console.error: ${c}`));
} catch (err) {
  check('浏览器回归执行无异常', false, String(err?.stack || err));
} finally {
  close();
}

// ---------- REV-13 / 19：?demo=1 同意后自动演示；撤回同意停止分析 ----------
const second = await launchBrowser({ prefix: 'microx-consent' });
try {
  const { send, evaluate, waitFor, exceptions, close } = second;
  await send('Page.navigate', { url: 'http://localhost:8765/?demo=1' });
  const consentShown = await waitFor(`!!window.__MX_API && document.querySelector('#consentDialog').open === true`, Boolean, 8000, 100);
  const notStarted = await evaluate(`({ mode: window.__MX.mode, running: window.__MX.running })`);
  check('REV-13 未同意时 ?demo=1 不自动启动并显示同意框', consentShown === true && notStarted.mode === 'idle' && notStarted.running === false, JSON.stringify(notStarted));

  await evaluate(`document.querySelector('#btnConsentAccept').click()`);
  const demoAfterAccept = await waitFor(`window.__MX.mode === 'demo' && window.__MX.running === true`, Boolean, 4000, 100);
  check('REV-13 同意后继续执行 ?demo=1 自动演示', demoAfterAccept === true, '');

  await evaluate(`document.querySelector('#btnConsentWithdraw').click()`);
  await waitFor(`window.__MX.mode === 'idle'`, Boolean, 3000, 100);
  await sleep(500);
  const withdrawn = await evaluate(`({ mode: window.__MX.mode, running: window.__MX.running, consent: localStorage.getItem('microx_consent_v1'), dialogOpen: document.querySelector('#consentDialog').open })`);
  check('REV-19 撤回同意停止会话并要求重新确认', withdrawn.mode === 'idle' && withdrawn.running === false && withdrawn.consent === 'declined' && withdrawn.dialogOpen === true, JSON.stringify(withdrawn));
  allExceptions.push(...exceptions);
  close();
} catch (err) {
  check('REV-13/19 同意流程执行无异常', false, String(err?.stack || err));
  try { second.close(); } catch {}
}

// ---------- EXT-A-06 / EXT-H-06：?kiosk=1 自动演示、吸引屏、定时/手动清零与访客隔离 ----------
const third = await launchBrowser({ prefix: 'microx-kiosk' });
try {
  const { send, evaluate, waitFor, exceptions, close } = third;
  await send('Page.navigate', { url: 'http://localhost:8765/?kiosk=1&accept=1&attractSec=0&resetSec=30&idleSec=0' });
  await waitFor(`!!window.__MX_KIOSK && window.__MX.mode === 'demo' && window.__MX.running === true`, Boolean, 8000, 100);
  const kioskBoot = await evaluate(`(() => {
    const k = window.__MX_KIOSK;
    const panel = document.querySelector('.data-panel');
    return {
      cfg: k.cfg, resetCount: k.state.resetCount, attractHidden: document.querySelector('#kioskAttract').hidden,
      panelDisplay: panel ? getComputedStyle(panel).display : 'none', kioskAttr: document.documentElement.dataset.kiosk,
    };
  })()`);
  check('EXT-A-06 kiosk 配置与自动进入演示', kioskBoot.kioskAttr === '1' && kioskBoot.cfg.resetSec === 30 && kioskBoot.cfg.idleSec === 0 && kioskBoot.attractHidden === true && kioskBoot.resetCount >= 1, JSON.stringify(kioskBoot));
  check('EXT-H-06 kiosk 隐藏个人数据面板', kioskBoot.panelDisplay === 'none', JSON.stringify({ panelDisplay: kioskBoot.panelDisplay }));

  const kioskAfterReset = await evaluate(`(() => {
    const s = window.__MX;
    s.annotations = { 1: { label: 'true', note: 'visitor-A' } };
    s.events = [{ id: 1 }]; s.stats.events = 5;
    window.__MX_KIOSK.reset({ attractSec: 0 });
    return { resetCount: window.__MX_KIOSK.state.resetCount };
  })()`);
  await waitFor(`window.__MX.mode === 'demo' && window.__MX.running === true && window.__MX_KIOSK.state.resetCount >= 2`, Boolean, 6000, 100);
  const kioskIsolated = await evaluate(`(() => { const s = window.__MX; return { annotations: Object.keys(s.annotations || {}).length, events: s.events.length, statsEvents: s.stats.events, resetCount: window.__MX_KIOSK.state.resetCount, attractHidden: document.querySelector('#kioskAttract').hidden }; })()`);
  check('EXT-H-06 kiosk 清零重启后访客数据不残留', kioskAfterReset.resetCount === 2 && kioskIsolated.annotations === 0 && kioskIsolated.events === 0 && kioskIsolated.statsEvents === 0 && kioskIsolated.resetCount >= 2 && kioskIsolated.attractHidden === true, JSON.stringify({ kioskAfterReset, kioskIsolated }));
  allExceptions.push(...exceptions);
  close();
} catch (err) {
  check('EXT-A-06/H-06 kiosk 回归执行无异常', false, String(err?.stack || err));
  try { third.close(); } catch {}
}

check('无未捕获异常', allExceptions.length === 0, allExceptions.join(' | '));

console.log('\n===== 复核项浏览器回归 =====');
let pass = 0;
for (const c of checks) {
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : '  → ' + c.detail}`);
  if (c.ok) pass += 1;
}
console.log(`\n结果：${pass}/${checks.length} ${pass === checks.length ? 'ALL PASS' : 'FAILED'}`);
process.exit(pass === checks.length ? 0 : 1);
