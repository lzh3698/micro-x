/**
 * tests/multiface.mjs — EXT-A-01：?multiface=1 多人脸独立分析端到端浏览器回归
 *
 * 真实摄像头在 CI/无人值守环境无法保证出现多张人脸，因此用 DEBUG_HOOKS 下的
 * __MX_API.multiFace（仅 localhost / ?debug=1 且 ?multiface=1 时存在）注入确定性合成帧：
 *  - 先以假摄像头启动实时会话（提供真实 live 状态/视频尺寸/UI 容器），再 holdLive 暂停真实帧；
 *  - 注入 3 张位置/大小不同的合成人脸，A 微笑、B 愤怒、C 先中性后被暂停再恢复；
 *  - 断言：每脸独立事件/基线/判读、事件归属不串人、主读固定（点击画面/点击清单）、
 *    暂停人脸不产生事件且恢复后独立继续、多人脸徽标/轨道清单、报告/JSON/CSV 导出与 schema 自检。
 *
 * 用法：node tests/multiface.mjs（需先启动 server.js 8765 或由 tests/run-all.mjs 自动拉起）
 * 稳定性（第五十七批）：页面就绪等待放宽到 40s；假摄像头 + 本地模型冷启动等待放宽到 60s，
 * 超时时输出 mode/running/busy/status/engineError/videoWidth/toast 便于定位。
 */
import { launchBrowser, sleep } from './cdp.mjs';

const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail });
const allExceptions = [];
const { send, evaluate, waitFor, exceptions, consoleErrors, close } = await launchBrowser({
  prefix: 'microx-multiface',
  windowSize: '1280,860',
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
});

const BASE = 'http://localhost:8765/index.html';
const FPS = 30;
const gauss = (t, c, s) => Math.exp(-((t - c) ** 2) / (2 * s * s));
const joyShapes = (p) => ({ mouthSmileLeft: p, mouthSmileRight: p, cheekSquintLeft: p * 0.85, cheekSquintRight: p * 0.85 });
const angerShapes = (p) => ({ browDownLeft: p, browDownRight: p, eyeSquintLeft: p * 0.8, eyeSquintRight: p * 0.8, mouthPressLeft: p * 0.8, mouthPressRight: p * 0.8 });
// 三张脸：A 左（中偏小，带固定嘴唇收紧基线）、B 中（最大脸，默认主读）、C 右（最小）
const faceSpecs = (t, { smileA = true, angerB = true, cMode = 'neutral' } = {}) => {
  const aBurst = smileA ? gauss(t, 0.9, 0.14) * 0.9 : 0;
  const bBurst = angerB ? gauss(t, 2.0, 0.14) * 0.9 : 0;
  const cShapes = cMode === 'anger' ? angerShapes(gauss(t, 3.9, 0.14) * 0.9)
    : cMode === 'joy' ? joyShapes(gauss(t, 5.1, 0.14) * 0.9) : {};
  return [
    { cx: 0.22, cy: 0.5, w: 0.22, h: 0.40, shapes: { mouthPressLeft: 0.42, mouthPressRight: 0.42, ...joyShapes(aBurst) } },
    { cx: 0.5, cy: 0.5, w: 0.30, h: 0.48, shapes: angerShapes(bBurst) },
    { cx: 0.8, cy: 0.5, w: 0.20, h: 0.38, shapes: cShapes },
  ];
};
const neutralC = (t) => faceSpecs(t, { smileA: false, angerB: false, cMode: 'neutral' });

try {
  await send('Page.navigate', { url: `${BASE}?accept=1&multiface=1&worker=1` });
  await waitFor(`!!document.querySelector('#btnStart') && !document.querySelector('#btnStart').disabled && !!window.__MX_API`, Boolean, 40000, 150);

  // ---------- 1) 启动参数：多人脸启用、Worker 强制关闭、limits 存在 ----------
  const boot = await evaluate(`(() => {
    const s = window.__MX, api = window.__MX_API;
    return {
      enabled: s.multiFaceEnabled, maxFaces: s.multiFace && s.multiFace.maxFaces,
      workerEnabled: s.workerEnabled, workerFailed: s.workerFailed,
      hasApi: !!(api.multiFace && api.multiFace.inject && api.multiFace.pin && api.multiFace.snapshot),
      limits: api.multiFace && api.multiFace.limits,
      badgeExists: !!document.querySelector('#multiFaceBadge'), listExists: !!document.querySelector('#multiFaceList'),
    };
  })()`);
  check('?multiface=1 启用多人脸模式（最多 5 张脸）且调试注入 API 就绪',
    boot.enabled === true && boot.maxFaces === 5 && boot.hasApi && boot.limits?.maxFaces === 5 && boot.badgeExists && boot.listExists,
    JSON.stringify(boot));
  check('多人脸模式下 ?worker=1 被忽略（不走单主体 Worker 管线）', boot.workerEnabled === false && boot.workerFailed === false, JSON.stringify(boot));

  // 启动假摄像头实时会话（提供真实 live 状态与 video 尺寸）
  await evaluate(`document.querySelector('#btnStart').click()`);
  const started = await waitFor(
    `document.querySelector('#statusText')?.textContent.includes('实时分析') && document.querySelector('#video').videoWidth > 0 && window.__MX.running === true && window.__MX.mode === 'live'`,
    Boolean, 60000, 200,
  );
  if (!started) {
    let diag = {};
    try {
      diag = await evaluate(`(() => {
        const s = window.__MX || {};
        return {
          mode: s.mode, running: s.running, busy: s.busy,
          status: document.querySelector('#statusText')?.textContent || '',
          engineError: s.engineError ? String(s.engineError.message || s.engineError) : null,
          videoWidth: document.querySelector('#video')?.videoWidth || 0,
          toast: document.querySelector('#toast')?.textContent || '',
        };
      })()`);
    } catch {}
    throw new Error(`假摄像头实时会话未在 60s 内启动：${JSON.stringify(diag)}`);
  }

  // 暂停真实帧并锚定合成时间线（从当前会话时间之后开始，确保事件时间戳落在会话范围内）
  const timing = await evaluate(`(() => {
    const api = window.__MX_API;
    api.multiFace.holdLive(true);
    const t0 = Math.max(api.multiFace.clock(), api.now()) + 0.15;
    return { t0, paused: !!window.__MX.multiFaceHoldLive, wallNow: api.now(), clock: api.multiFace.clock(), calibrationDisabled: !!document.querySelector('#btnCalib')?.disabled, imgQualityAtHold: window.__MX.imgQuality };
  })()`);
  const t0 = timing.t0;
  check('测试锚点：holdLive 生效并记录会话时间基准', timing.paused === true, JSON.stringify(timing));

  // 生成帧序列（相对时间 → 绝对会话时间）
  const makeFrames = (from, to, specsAt) => {
    const list = [];
    const n0 = Math.round(from * FPS), n1 = Math.round(to * FPS);
    for (let i = n0; i <= n1; i++) {
      const rel = i / FPS;
      list.push({ t: Number((t0 + rel).toFixed(4)), faces: specsAt(rel) });
    }
    return list;
  };
  const inject = async (frames) => evaluate(`((list) => {
    const out = window.__MX_API.multiFace.inject(list);
    return { n: out.length, first: out[0], last: out[out.length - 1] };
  })(${JSON.stringify(frames)})`);

  // ---------- 2) 阶段一：A 微笑(0.9s) / B 愤怒(2.0s) / C 中性 ----------
  await inject(makeFrames(0, 3.30, (t) => faceSpecs(t, { cMode: 'neutral' })));
  await sleep(320); // 超过 UI 节流窗口后再注入一帧刷新清单
  await inject([{ t: Number((t0 + 3.33).toFixed(4)), faces: neutralC(3.33) }]);

  const phase1 = await evaluate(`(() => {
    const s = window.__MX, api = window.__MX_API, snap = api.multiFace.snapshot();
    const badge = document.querySelector('#multiFaceBadge');
    const list = document.querySelector('#multiFaceList');
    const rows = [...list.querySelectorAll('.mf-row')].map((el) => ({
      id: el.dataset.mfTrack, cls: el.className, text: el.textContent.replace(/\\s+/g, ' ').trim(),
    }));
    const toggles = [...list.querySelectorAll('.mf-toggle')].map((el) => ({
      id: el.dataset.mfToggle, text: el.textContent.trim(), pressed: el.getAttribute('aria-pressed'), title: el.getAttribute('title'),
    }));
    const evByFace = {};
    for (const e of snap.events) { (evByFace[e.faceId] = evByFace[e.faceId] || []).push(e.au); }
    const primaryTrack = s.multiFaceTracks.find((t) => t.id === s.multiFacePrimaryId);
    const baseline = Object.fromEntries(snap.tracks.map((t) => [t.id, t.baselineAU && t.baselineAU.AU23]));
    return {
      tracks: snap.tracks.map((t) => ({ id: t.id, events: t.events, micro: t.micro, subtle: t.subtle, frames: t.frames, reading: t.reading, visible: t.visible, excluded: t.excluded })),
      primaryId: s.multiFacePrimaryId, manual: s.multiFacePrimaryManual,
      faceCount: s.faceCount, maxSeen: s.multiFaceMaxSeen, maxFaceCount: s.maxFaceCount, dropped: s.multiFaceDropped,
      evByFace, totalEvents: s.events.length, statsEvents: s.stats.events,
      nonArtifactEvents: s.events.filter((e) => !e.artifact).length,
      artifactEvents: s.events.filter((e) => !!e.artifact).length,
      allFaceTagged: s.events.every((e) => typeof e.faceId === 'string' && e.faceId === e.trackId),
      badge: { hidden: badge.hidden, on: badge.classList.contains('on'), text: badge.textContent.trim() },
      listHidden: list.hidden, rows, toggles,
      primaryFrameAU23: s.frameAU.AU23, primaryFrameAU12: s.frameAU.AU12,
      primaryLiveTop: s.liveDecode && s.liveDecode.top && s.liveDecode.top.key,
      primaryHasReading: !!s.reading, primaryReading: s.reading && s.reading.title,
      primaryTrackReadSame: !!(primaryTrack && primaryTrack.reading && s.reading && primaryTrack.reading.title === s.reading.title),
      baseline,
      workerApplied: s.workerApplied, workerEnabled: s.workerEnabled,
      imgQuality: s.imgQuality,
    };
  })()`);

  const tr = (id) => phase1.tracks.find((t) => t.id === id) || {};
  check('3 张人脸各自建立独立轨道（面积降序 F1=B/F2=A/F3=C），含独立判读与统计',
    phase1.tracks.length === 3 && tr('F1').events >= 3 && tr('F2').events >= 2 && tr('F3').events === 0
    && tr('F1').frames > 80 && tr('F2').frames > 80 && tr('F3').frames > 80
    && !!tr('F1').reading && !!tr('F2').reading && !!tr('F3').reading,
    JSON.stringify(phase1.tracks));
  check('事件按人脸隔离：F2(A) 仅 AU12/AU6 微笑、F1(B) 仅 AU4/AU7/AU23 愤怒、F3(C) 无事件',
    (phase1.evByFace.F2 || []).length >= 2 && (phase1.evByFace.F2 || []).every((au) => ['AU12', 'AU6'].includes(au))
    && (phase1.evByFace.F1 || []).length >= 3 && (phase1.evByFace.F1 || []).every((au) => ['AU4', 'AU7', 'AU23'].includes(au))
    && !(phase1.evByFace.F3) && !(phase1.evByFace.F2 || []).some((au) => ['AU4', 'AU7', 'AU23'].includes(au))
    && !(phase1.evByFace.F1 || []).some((au) => ['AU12', 'AU6'].includes(au)),
    JSON.stringify(phase1.evByFace));
  check('每张脸自适应基线互不污染（A 恒定嘴唇收紧 → F2 的 AU23 基线显著高于 F1/B）',
    Number.isFinite(phase1.baseline.F2) && Number.isFinite(phase1.baseline.F1) && phase1.baseline.F2 > 0.35 && phase1.baseline.F1 < 0.16 && phase1.baseline.F2 - phase1.baseline.F1 > 0.2,
    JSON.stringify(phase1.baseline));
  check('会话事件流全部带 faceId/trackId，统计（有效事件/伪迹/轨道事件数）一致',
    phase1.allFaceTagged && phase1.nonArtifactEvents === phase1.statsEvents
    && phase1.totalEvents === phase1.statsEvents + phase1.artifactEvents
    && phase1.totalEvents === phase1.tracks.reduce((n, t) => n + t.events, 0)
    && phase1.faceCount === 3 && phase1.maxSeen === 3 && phase1.maxFaceCount >= 3 && phase1.dropped === 0,
    JSON.stringify({ total: phase1.totalEvents, stats: phase1.statsEvents, nonArt: phase1.nonArtifactEvents, artEv: phase1.artifactEvents, faceCount: phase1.faceCount, maxSeen: phase1.maxSeen, dropped: phase1.dropped }));
  check('默认主读 = 最大人脸 F1(B)，其字段投影到 state（frameAU/liveDecode/reading 一致）',
    phase1.primaryId === 'F1' && phase1.manual === false && phase1.primaryFrameAU23 < 0.03
    && typeof phase1.primaryLiveTop === 'string' && phase1.primaryHasReading && phase1.primaryTrackReadSame,
    JSON.stringify({ primaryId: phase1.primaryId, manual: phase1.manual, au23: phase1.primaryFrameAU23, top: phase1.primaryLiveTop, read: phase1.primaryReading }));
  check('多人脸徽标与轨道清单可见（3/5，3 行 + 3 个暂停按钮，主读行高亮 F1）',
    phase1.badge.hidden === false && phase1.badge.on && phase1.badge.text.includes('多人脸 3/5')
    && phase1.listHidden === false && phase1.rows.length === 3
    && phase1.rows.find((r) => r.id === 'F1')?.cls.includes('primary')
    && phase1.rows.filter((r) => r.id !== 'F1').every((r) => !r.cls.includes('primary'))
    && phase1.rows.every((r) => /事件/.test(r.text))
    && phase1.toggles.length === 3 && phase1.toggles.every((t) => t.text === '暂停' && t.pressed === 'false' && /暂停该人脸/.test(t.title || '')),
    JSON.stringify({ badge: phase1.badge, rows: phase1.rows, toggles: phase1.toggles }));
  check('多人脸模式不触发 Worker 后处理、合成帧不重新采样像素画质',
    phase1.workerApplied === 0 && phase1.workerEnabled === false && phase1.imgQuality === timing.imgQualityAtHold,
    JSON.stringify({ workerApplied: phase1.workerApplied, imgQuality: phase1.imgQuality, atHold: timing.imgQualityAtHold }));

  // ---------- 3) 点击画面中 A(F2) 的包围盒 → 固定主读焦点；投影随之切换 ----------
  const clickRes = await evaluate(`(() => {
    const s = window.__MX;
    const ov = document.querySelector('#overlay');
    const rect = ov.getBoundingClientRect();
    const target = s.multiFaceTracks.find((t) => t.id === 'F2');
    const vw = document.querySelector('#video').videoWidth || 1280;
    const vh = document.querySelector('#video').videoHeight || 720;
    const scale = Math.max(ov.width / vw, ov.height / vh);
    const dw = vw * scale, dh = vh * scale;
    const ox = (ov.width - dw) / 2, oy = (ov.height - dh) / 2;
    const fx = s.mirror ? 1 - target.bbox.cx : target.bbox.cx;
    const cx = ox + fx * dw, cy = oy + target.bbox.cy * dh;
    const clientX = rect.left + cx * rect.width / ov.width;
    const clientY = rect.top + cy * rect.height / ov.height;
    const wrap = document.querySelector('#videoWrap');
    wrap.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX, clientY }));
    return {
      rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
      ov: { w: ov.width, h: ov.height }, video: { w: vw, h: vh }, box: target.bbox,
      primaryId: s.multiFacePrimaryId, manual: s.multiFacePrimaryManual,
      rowPrimary: document.querySelector('#multiFaceList .mf-row.primary')?.dataset.mfTrack || null,
    };
  })()`);
  await inject(makeFrames(3.37, 3.37, () => neutralC(3.37)));
  const afterPin = await evaluate(`(() => {
    const s = window.__MX;
    return {
      primaryId: s.multiFacePrimaryId, manual: s.multiFacePrimaryManual,
      frameAU23: s.frameAU.AU23, frameAU12: s.frameAU.AU12,
      rowPrimary: document.querySelector('#multiFaceList .mf-row.primary')?.dataset.mfTrack || null,
      top: s.liveDecode && s.liveDecode.top && s.liveDecode.top.key,
      gateInfo: !!s.gateInfo, surfaceInit: !!s.surfaceInit,
    };
  })()`);
  check('点击画面人脸包围盒可固定主读焦点 F2（manual=true，清单主读行切换）',
    clickRes.primaryId === 'F2' && clickRes.manual === true && clickRes.rowPrimary === 'F2' && afterPin.primaryId === 'F2' && afterPin.manual === true && afterPin.rowPrimary === 'F2',
    JSON.stringify({ clickRes, afterPin }));
  check('主读切换后 state 字段投影为 F2 的独立数据（frameAU.AU23≈0.42 而非 F1 的 0）',
    Math.abs(afterPin.frameAU23 - 0.42) < 0.03 && afterPin.frameAU12 < 0.05 && typeof afterPin.top === 'string' && afterPin.surfaceInit === true,
    JSON.stringify(afterPin));

  // ---------- 4) 通过轨道清单的“暂停”按钮暂停 C(F3)：其愤怒爆发被忽略、不产生事件；UI 标注“已暂停” ----------
  const exRes = await evaluate(`(() => {
    const btn = document.querySelector('#multiFaceList [data-mf-toggle="F3"]');
    const beforeText = btn && btn.textContent.trim();
    if (btn) btn.click();
    const after = document.querySelector('#multiFaceList [data-mf-toggle="F3"]');
    return {
      clicked: !!btn, beforeText, afterText: after && after.textContent.trim(), pressed: after && after.getAttribute('aria-pressed'),
      tracks: window.__MX.multiFaceTracks.map((t) => ({ id: t.id, excluded: t.excluded, visible: t.visible })),
    };
  })()`);
  const beforePhase2 = await evaluate(`(() => { const s = window.__MX; return { events: s.events.length, f3: s.multiFaceTracks.find((t) => t.id === 'F3')?.eventCount }; })()`);
  await inject(makeFrames(3.40, 4.40, (t) => faceSpecs(t, { smileA: false, angerB: false, cMode: 'anger' })));
  await sleep(320);
  await inject([{ t: Number((t0 + 4.43).toFixed(4)), faces: neutralC(4.43) }]);
  const phase2 = await evaluate(`(() => {
    const s = window.__MX, snap = window.__MX_API.multiFace.snapshot();
    const badge = document.querySelector('#multiFaceBadge');
    const row = document.querySelector('#multiFaceList .mf-row[data-mf-track="F3"]');
    const f3 = s.multiFaceTracks.find((t) => t.id === 'F3');
    return {
      events: s.events.length, f3EventCount: f3 && f3.eventCount, f3Excluded: f3 && f3.excluded, f3Visible: f3 && f3.visible,
      f3Reading: f3 && f3.reading, f3Leak: f3 && f3.leak, faceCount: s.faceCount,
      badgeText: badge.textContent.trim(), rowCls: row && row.className, rowText: row && row.textContent.replace(/\\s+/g, ' ').trim(),
      toggleText: document.querySelector('#multiFaceList [data-mf-toggle="F3"]')?.textContent.trim(),
      togglePressed: document.querySelector('#multiFaceList [data-mf-toggle="F3"]')?.getAttribute('aria-pressed'),
      f3Ids: snap.events.filter((e) => e.faceId === 'F3').length,
      primaryId: s.multiFacePrimaryId, manual: s.multiFacePrimaryManual,
      trackIds: snap.tracks.map((t) => t.id),
    };
  })()`);
  check('点击清单“暂停”按钮暂停 F3 生效：C 的愤怒爆发不产生事件、不进入判读/泄漏，轨道 ID 保留且可见数降为 2',
    exRes.clicked === true && exRes.beforeText === '暂停' && exRes.afterText === '恢复' && exRes.pressed === 'true'
    && phase2.f3Excluded === true && phase2.f3Visible === true && phase2.f3EventCount === 0
    && phase2.events === beforePhase2.events && phase2.f3Ids === 0 && phase2.f3Reading === null && phase2.f3Leak === 0
    && phase2.faceCount === 2 && phase2.trackIds.join(',') === 'F1,F2,F3',
    JSON.stringify({ exRes, beforePhase2, phase2 }));
  check('暂停人脸在 UI 中标注“已暂停”/excluded、按钮变为“恢复”，徽标计数为 2/5，主读仍固定 F2',
    phase2.badgeText.includes('多人脸 2/5') && /excluded/.test(phase2.rowCls || '') && /已暂停/.test(phase2.rowText || '')
    && phase2.toggleText === '恢复' && phase2.togglePressed === 'true'
    && phase2.primaryId === 'F2' && phase2.manual === true,
    JSON.stringify({ badgeText: phase2.badgeText, rowCls: phase2.rowCls, rowText: phase2.rowText, toggle: phase2.toggleText, primary: phase2.primaryId }));

  // ---------- 5) 通过“恢复”按钮恢复 C(F3)：以全新基线独立分析，微笑爆发只归属 F3 ----------
  const reEnable = await evaluate(`(() => {
    const btn = document.querySelector('#multiFaceList [data-mf-toggle="F3"]');
    if (btn) btn.click();
    const after = document.querySelector('#multiFaceList [data-mf-toggle="F3"]');
    return { clicked: !!btn, text: after && after.textContent.trim(), pressed: after && after.getAttribute('aria-pressed'), excluded: window.__MX.multiFaceTracks.find((t) => t.id === 'F3')?.excluded };
  })()`);
  const beforePhase3 = await evaluate(`(() => { const s = window.__MX; return { events: s.events.length, f1: s.multiFaceTracks.find((t) => t.id === 'F1')?.eventCount, f2: s.multiFaceTracks.find((t) => t.id === 'F2')?.eventCount, f3: s.multiFaceTracks.find((t) => t.id === 'F3')?.eventCount }; })()`);
  await inject(makeFrames(4.45, 5.65, (t) => faceSpecs(t, { smileA: false, angerB: false, cMode: 'joy' })));
  await sleep(320);
  await inject([{ t: Number((t0 + 5.70).toFixed(4)), faces: neutralC(5.70) }]);
  const phase3 = await evaluate(`(() => {
    const s = window.__MX, snap = window.__MX_API.multiFace.snapshot();
    const badge = document.querySelector('#multiFaceBadge');
    const rows = [...document.querySelectorAll('#multiFaceList .mf-row')].map((el) => ({ id: el.dataset.mfTrack, cls: el.className, text: el.textContent.replace(/\\s+/g, ' ').trim() }));
    const evByFace = {};
    for (const e of snap.events) { (evByFace[e.faceId] = evByFace[e.faceId] || []).push(e.au); }
    const f3 = s.multiFaceTracks.find((t) => t.id === 'F3');
    return {
      reEnabled: f3 && f3.excluded === false, f3EventCount: f3 && f3.eventCount, f3Visible: f3 && f3.visible,
      events: s.events.length, evByFace, faceCount: s.faceCount, maxSeen: s.multiFaceMaxSeen,
      badgeText: badge.textContent.trim(), rows,
      primaryId: s.multiFacePrimaryId, manual: s.multiFacePrimaryManual,
      frameAU23: s.frameAU.AU23, primaryProjectedIsF2: !!(s.liveDecode && s.multiFaceTracks.find((t) => t.id === 'F2') && s.multiFaceTracks.find((t) => t.id === 'F2').decode === s.liveDecode),
    };
  })()`);
  check('恢复 F3 后：C 的微笑爆发独立产生事件且仅归属 F3（F1/F2 无新增事件、主读保持 F2）',
    reEnable.clicked === true && reEnable.text === '暂停' && reEnable.pressed === 'false' && reEnable.excluded === false
    && phase3.reEnabled === true && phase3.f3EventCount >= 2 && phase3.f3Visible === true
    && (phase3.evByFace.F3 || []).length >= 2 && (phase3.evByFace.F3 || []).every((au) => ['AU12', 'AU6'].includes(au))
    && (phase3.evByFace.F1 || []).length === (phase1.evByFace.F1 || []).length + 0
    && (phase3.evByFace.F2 || []).length === (phase1.evByFace.F2 || []).length + 0
    && phase3.events === beforePhase3.events + phase3.f3EventCount
    && phase3.faceCount === 3 && phase3.primaryId === 'F2' && phase3.manual === true,
    JSON.stringify({ reEnable, beforePhase3, phase3: { evByFace: phase3.evByFace, events: phase3.events, f3EventCount: phase3.f3EventCount, f3Visible: phase3.f3Visible, faceCount: phase3.faceCount } }));
  check('恢复后 UI 回到 3/5、三行均非 excluded 且主读行仍为 F2',
    phase3.badgeText.includes('多人脸 3/5') && phase3.rows.length === 3
    && phase3.rows.every((r) => !r.cls.includes('excluded'))
    && phase3.rows.find((r) => r.id === 'F2')?.cls.includes('primary')
    && phase3.rows.find((r) => r.id === 'F3')?.text.includes('事件'),
    JSON.stringify({ badgeText: phase3.badgeText, rows: phase3.rows }));

  // ---------- 6) 等待墙钟追上合成时间线，导出 JSON/CSV 校验 ----------
  const wallOk = await waitFor(`window.__MX_API.now() >= ${(t0 + 5.95).toFixed(3)}`, Boolean, 9000, 100);
  check('墙钟追上合成时间线（保证导出事件时间戳不越界）', wallOk === true, JSON.stringify({ t0, wallOk }));

  const exported = await evaluate(`(async () => {
    const captured = [];
    const origCreate = URL.createObjectURL.bind(URL);
    const origClick = HTMLAnchorElement.prototype.click;
    URL.createObjectURL = (blob) => { captured.push(blob); return origCreate(blob); };
    HTMLAnchorElement.prototype.click = function () {};
    try {
      document.querySelector('#btnReport').click();
      await new Promise((r) => setTimeout(r, 150));
      document.querySelector('[data-export="json"]').click();
      document.querySelector('[data-export="csv"]').click();
      await new Promise((r) => setTimeout(r, 200));
    } finally {
      URL.createObjectURL = origCreate;
      HTMLAnchorElement.prototype.click = origClick;
    }
    const texts = await Promise.all(captured.map((b) => b.text()));
    let json = null;
    try { json = texts[0] ? JSON.parse(texts[0]) : null; } catch {}
    const reportEl = document.querySelector('#reportBody');
    const reportText = reportEl.textContent || '';
    const reportRows = [...reportEl.querySelectorAll('.report-table')].map((tbl) => tbl.querySelectorAll('tbody tr').length);
    const reportHasMf = reportText.includes('多人脸独立分析');
    const csvLines = (texts[1] || '').replace(/^\\uFEFF/, '').split('\\r\\n');
    const s = window.__MX;
    return {
      captured: texts.length,
      json: json ? {
        selfCheck: json.meta && json.meta.exportSelfCheck,
        multiFace: json.meta && json.meta.multiFace,
        worker: json.meta && json.meta.worker,
        events: json.events,
        summary: { events: json.summary.events, exportedEvents: json.summary.exportedEvents, outOfRangeEvents: json.summary.outOfRangeEvents },
      } : null,
      csvHeader: csvLines[0] || '',
      csvRows: csvLines.slice(1).filter(Boolean).map((l) => l.split('","').map((c) => c.replace(/^"|"$/g, ''))),
      report: { open: document.querySelector('#reportDialog').open, hasMf: reportHasMf, rows: reportRows, text: reportText.slice(0, 200) },
      stateEvents: s.events.length,
    };
  })()`);

  const j = exported.json;
  const mf = j && j.multiFace;
  const jt = (id) => (mf?.tracks || []).find((t) => t.id === id) || {};
  check('JSON 导出：meta.multiFace 完整（enabled/maxFaces/tracks/primaryTrackId/droppedFaces）且通过 schema 自检',
    !!j && mf && mf.enabled === true && mf.maxFaces === 5 && mf.trackCount === 3 && mf.visibleCount === 3
    && mf.primaryTrackId === 'F2' && mf.droppedFaces === 0 && Array.isArray(mf.tracks) && mf.tracks.length === 3
    && jt('F1').events >= 3 && jt('F2').events >= 2 && jt('F3').events >= 2
    && jt('F2').baselineAU && jt('F2').baselineAU.AU23 > jt('F1').baselineAU.AU23 + 0.15
    && !!jt('F2').reading && jt('F1').frames > 80
    && j.selfCheck && j.selfCheck.ok === true,
    JSON.stringify({ mf: mf && { ...mf, tracks: (mf.tracks || []).map((t) => ({ id: t.id, events: t.events, frames: t.frames, au23: t.baselineAU?.AU23, reading: t.reading })) }, selfCheck: j && j.selfCheck }));
  check('JSON 导出：所有事件带 faceId/trackId，归属人脸与 AU 不串人，无越界剔除',
    !!j && j.events.length === exported.stateEvents && j.summary.outOfRangeEvents === 0
    && j.events.every((e) => typeof e.faceId === 'string' && e.faceId === e.trackId)
    && j.events.filter((e) => e.faceId === 'F1').every((e) => Object.keys(e.aus).every((k) => ['AU4', 'AU7', 'AU23'].includes(k)))
    && j.events.filter((e) => e.faceId === 'F2').every((e) => Object.keys(e.aus).every((k) => ['AU12', 'AU6'].includes(k)))
    && j.events.filter((e) => e.faceId === 'F3').every((e) => Object.keys(e.aus).every((k) => ['AU12', 'AU6'].includes(k)))
    && j.events.filter((e) => e.faceId === 'F3').length >= 2,
    JSON.stringify({ events: j && j.events.map((e) => ({ faceId: e.faceId, aus: Object.keys(e.aus) })), summary: j && j.summary, stateEvents: exported.stateEvents }));
  check('JSON 导出：多人脸模式 meta.worker.enabled=false（真实 Worker 未被使用）', !!j && j.worker && j.worker.enabled === false && j.worker.applied === 0, JSON.stringify(j && j.worker));

  const csvHead = exported.csvHeader.replace(/^"|"$/g, '');
  check('CSV 导出：新增“人脸/轨道”列，逐行写入正确轨道 ID 且行数与 JSON 事件数一致',
    exported.csvHeader.includes('"人脸","轨道"') && exported.csvRows.length === (j ? j.events.length : -1)
    && exported.csvRows.every((r) => ['F1', 'F2', 'F3'].includes(r[r.length - 2]) && r[r.length - 2] === r[r.length - 1]),
    JSON.stringify({ head: csvHead.slice(-60), rows: exported.csvRows.length, jsonEvents: j && j.events.length }));

  check('报告弹窗：包含“多人脸独立分析”区块与 3 条轨道记录，报告正常打开',
    exported.report.open === true && exported.report.hasMf && exported.report.rows.includes(3),
    JSON.stringify(exported.report));

  // ---------- 7) 默认行为不变：无 ?multiface / ?multiface=0 不启用多人脸，无调试注入 API ----------
  await evaluate(`window.__MX_API.stopSession()`);
  await send('Page.navigate', { url: `${BASE}?accept=1` });
  await waitFor(`!!window.__MX && !!window.__MX_API && typeof window.__MX.multiFaceEnabled === 'boolean'`, Boolean, 15000, 100);
  const defaultOff = await evaluate(`(() => {
    const s = window.__MX;
    return {
      enabled: s.multiFaceEnabled, hasApi: typeof window.__MX_API.multiFace !== 'undefined',
      workerEnabled: s.workerEnabled,
      badgeHidden: document.querySelector('#multiFaceBadge').hidden, listHidden: document.querySelector('#multiFaceList').hidden,
      badgeText: document.querySelector('#multiFaceBadge').textContent,
    };
  })()`);
  check('默认（无 ?multiface）不启用多人脸：无注入 API、徽标隐藏、默认单主体/Worker 配置不变',
    defaultOff.enabled === false && defaultOff.hasApi === false && defaultOff.workerEnabled === false
    && defaultOff.badgeHidden === true && defaultOff.listHidden === true && defaultOff.badgeText === '',
    JSON.stringify(defaultOff));

  await send('Page.navigate', { url: `${BASE}?accept=1&multiface=3` });
  await waitFor(`!!window.__MX && !!window.__MX_API && window.__MX.multiFaceEnabled === true`, Boolean, 15000, 100);
  const custom = await evaluate(`({ maxFaces: window.__MX.multiFace.maxFaces, hasApi: !!window.__MX_API.multiFace, limits: window.__MX_API.multiFace.limits.maxFaces })`);
  check('?multiface=3 支持自定义上限（1~5 内取 3）', custom.maxFaces === 3 && custom.hasApi === true && custom.limits === 5, JSON.stringify(custom));

  // MediaPipe/TFLite 在 CPU 委托初始化时会以 console.error 输出一条 INFO 日志，不属于应用错误
  const consoleErrs = consoleErrors.filter((c) => !/^INFO: Created TensorFlow Lite XNNPACK delegate/.test(c));
  const ex = [...exceptions, ...consoleErrs.map((c) => `console.error: ${c}`)];
  allExceptions.push(...ex);
  check('无未捕获异常', exceptions.length === 0 && consoleErrs.length === 0, ex.join(' | '));
} catch (err) {
  check('多人脸浏览器回归执行无异常', false, String(err?.stack || err));
} finally {
  close();
}

console.log('\n===== 多人脸独立分析回归（EXT-A-01） =====');
let pass = 0;
for (const c of checks) {
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : '  → ' + c.detail}`);
  if (c.ok) pass += 1;
}
console.log(`\n结果：${pass}/${checks.length} ${pass === checks.length ? 'ALL PASS' : 'FAILED'}`);
process.exit(pass === checks.length ? 0 : 1);
