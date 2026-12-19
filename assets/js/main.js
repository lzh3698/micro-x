/**
 * main.js — MICRO-X 应用装配层
 *
 * 负责：摄像头 / 演示信号源 → 面部检测 → AU 计算 → 微表情检测 →
 *       情绪解码与心理判读 → UI 渲染 / 事件流 / 报告导出。
 */

import { FaceEngine } from './face-engine.js';
import { FaceLandmarker } from '../../vendor/tasks-vision/vision_bundle.js';
import { computeAU, AU_DEFS, AU_KEYS, TRIGGER_AUS } from './au.js';
import { MicroDetector } from './detector.js';
import {
  decodeEmotions,
  buildReading,
  incongruenceBetween,
  computeStress,
  computeArousal,
  computeLoad,
  EMOTIONS,
  EMOTION_MAP,
} from './psych.js';
import { RadarChart, CurveChart, valuesOf, dprCap } from './charts.js';
import { DemoSource, drawDemoFace, runSelfTest } from './demo.js';
import { APP_VERSION, APP_VERSION_LABEL } from './version.js';
import { createReportModule } from './report.js';
import { initI18n } from './i18n.js';
import { DETECTOR_CONFIG, METRIC_WEIGHTS, TIMING_CONFIG } from './config.js';
import { LIMITS, createAppState, resetSessionRuntime } from './state.js';
import {
  listProfiles, saveProfile, deleteProfile, listSessions, saveSession, deleteSession,
  clearAllData, exportAllData, importAllData, hasIDB,
} from './storage.js';

/* ============================================================
   基础工具
   ============================================================ */
const $ = (sel, root = document) => root.querySelector(sel);
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const perfNow = () => performance.now() / 1000;
// CODE-10：调试/自动化钩子只在 localhost / 127.0.0.1 或显式 ?debug=1 时挂载，
// 避免部署到公网时暴露内部 state 与启动摄像头能力。
const DEBUG_HOOKS = new URLSearchParams(location.search).has('debug') ||
  ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function fmtClock(sec) {
  const s = Math.max(0, sec);
  const m = Math.floor(s / 60);
  const ss = Math.floor(s % 60);
  return `${String(m).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
}
function fmtMs(sec) {
  return `${Math.round(sec * 1000)}ms`;
}
function fmtDateTime(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/* ============================================================
   DOM
   ============================================================ */
const video = $('#video');
const overlay = $('#overlay');
const demoFace = $('#demoFace');
const videoWrap = $('#videoWrap');
const stageEmpty = $('#stageEmpty');
const hudBottom = $('#hudBottom');
const liveBadge = $('#liveBadge');

const statusChip = $('#statusChip');
const statusText = $('#statusText');
const mFps = $('#mFps');
const mFace = $('#mFace');
const mTime = $('#mTime');
const sourceTag = $('#sourceTag');
const camTag = $('#camTag');

const hudLeak = $('#hudLeak');
const hudLeakBar = $('#hudLeakBar');
const hudStress = $('#hudStress');
const hudStressBar = $('#hudStressBar');
const hudCong = $('#hudCong');
const hudCongBar = $('#hudCongBar');

const surfaceEmo = $('#surfaceEmo');
const surfaceSub = $('#surfaceSub');
const innerBlock = $('#innerBlock');
const innerEmo = $('#innerEmo');
const innerIntensity = $('#innerIntensity');
const innerPulse = $('#innerPulse');
const narrative = $('#narrative');
const readChips = $('#readChips');
const tendency = $('#tendency');
const confTag = $('#confTag');
const maskVal = $('#maskVal');
const maskBar = $('#maskBar');
const arousalVal = $('#arousalVal');
const arousalBar = $('#arousalBar');
const loadVal = $('#loadVal');
const loadBar = $('#loadBar');

const auGrid = $('#auGrid');
const emotionList = $('#emotionList');
const radarCanvas = $('#radar');
const curveCanvas = $('#curve');
const eventList = $('#eventList');
const eventCount = $('#eventCount');

const btnStart = $('#btnStart');
const btnDemo = $('#btnDemo');
const btnProbe = $('#btnProbe');
const btnMirror = $('#btnMirror');
const btnSnap = $('#btnSnap');
const btnCalib = $('#btnCalib');
const btnReport = $('#btnReport');
const btnReset = $('#btnReset');
const btnClear = $('#btnClear');
const btnHelp = $('#btnHelp');
const btnSelfTest = $('#btnSelfTest');
const selfTestOut = $('#selfTestOut');
const camSelect = $('#camSelect');
const sens = $('#sens');
const sensVal = $('#sensVal');

const calibOverlay = $('#calibOverlay');
const calibRing = $('#calibRing');
const calibCount = $('#calibCount');
const calibSamples = $('#calibSamples');
const calibPct = $('#calibPct');
const btnSkipCalib = $('#btnSkipCalib');

const probeOverlay = $('#probeOverlay');
const probeStep = $('#probeStep');
const probeTitle = $('#probeTitle');
const probePrompt = $('#probePrompt');
const probeCount = $('#probeCount');
const probeBar = $('#probeBar');
const probeHint = $('#probeHint');
const btnProbeNext = $('#btnProbeNext');
const btnProbeStop = $('#btnProbeStop');
const probeDialog = $('#probeDialog');
const probeBody = $('#probeBody');

const eventDialog = $('#eventDialog');
const eventBody = $('#eventBody');
const reportDialog = $('#reportDialog');
const reportBody = $('#reportBody');
const helpDialog = $('#helpDialog');
const toastEl = $('#toast');
const btnA11y = $('#btnA11y');
const btnLang = $('#btnLang');
const btnPanic = $('#btnPanic');
const btnGazeCalib = $('#btnGazeCalib');
const btnFlipCam = $('#btnFlipCam');
const clipBadge = $('#clipBadge');
const btnClipRec = $('#btnClipRec');
const temporalSelect = $('#temporalSelect');
const presetSelect = $('#presetSelect');
const consentDialog = $('#consentDialog');
const onboardDialog = $('#onboardDialog');
const onboardBody = $('#onboardBody');
const btnOnboardRetry = $('#btnOnboardRetry');
const btnOnboardDemo = $('#btnOnboardDemo');
const btnConsentAccept = $('#btnConsentAccept');
const btnConsentDecline = $('#btnConsentDecline');
const profileSelect = $('#profileSelect');
const newProfileName = $('#newProfileName');
const btnNewProfile = $('#btnNewProfile');
const btnDeleteProfile = $('#btnDeleteProfile');
const sessionName = $('#sessionName');
const btnSaveSession = $('#btnSaveSession');
const savedSessionsEl = $('#savedSessions');
const btnExportAll = $('#btnExportAll');
const importFile = $('#importFile');
const btnWipeAll = $('#btnWipeAll');
const btnDiagPack = $('#btnDiagPack');
const btnExportAnnotations = $('#btnExportAnnotations');
const btnReview = $('#btnReview');
const reviewDialog = $('#reviewDialog');
const reviewBody = $('#reviewBody');
const btnCompareSessions = $('#btnCompareSessions');
const compareResultEl = $('#compareResult');
const compareA = $('#compareA');
const compareB = $('#compareB');
const replayPanel = $('#replayPanel');
const replayTitle = $('#replayTitle');
const replayTime = $('#replayTime');
const btnReplayPlay = $('#btnReplayPlay');
const btnReplayPrev = $('#btnReplayPrev');
const btnReplayNext = $('#btnReplayNext');
const replaySpeed = $('#replaySpeed');
const btnReplayClose = $('#btnReplayClose');

/* ============================================================
   状态
   ============================================================ */
const EMO_INDEX = Object.fromEntries(EMOTIONS.map((e, i) => [e.key, i]));
// ALG-13：参与不对称统计的 AU（单侧微笑/轻蔑，以及单侧嘴角下压/鼻翼/上唇/拉伸）
const ASYM_KEYS = ['AU12', 'AU14', 'AU4', 'AU7', 'AU2', 'AU6', 'AU15', 'AU9', 'AU10', 'AU20'];
const EMPTY_HINT = `<div class="empty-hint"><span>事件将按时间排列在此处</span><small>点击任意事件可查看 AU 组合与判读依据</small></div>`;


const PROBE_STEPS = [
  {
    key: 'baseline',
    title: '自然基线',
    prompt: '请放松面部，随便聊几句今天做了什么，保持自然表情。',
    hint: '不用刻意控制表情，像平时一样就好',
    dur: 10,
  },
  {
    key: 'stress',
    title: '压力回忆',
    prompt: '请回忆最近一件让你感到压力或焦虑的事，不用说出来。',
    hint: '让画面自然发生，不要刻意皱眉或克制',
    dur: 12,
  },
  {
    key: 'joy',
    title: '愉悦回忆',
    prompt: '请回忆一件让你真心开心的事，允许自己自然微笑。',
    hint: '如果是真心的笑，眼周通常会一起参与',
    dur: 12,
  },
  {
    key: 'suppress',
    title: '克制观察',
    prompt: '请想一件你不太想让别人知道的小事，但尽量保持表情平静。',
    hint: '不用真的说出来，只看表情管理时的细微变化',
    dur: 12,
  },
];


const state = createAppState();

/* CODE-01：报告/导出模块已拆分到 assets/js/report.js；此处注入共享依赖 */
const reportModule = createReportModule({
  state, LIMITS, EMOTIONS, AU_KEYS, TRIGGER_AUS,
  esc, fmtClock, fmtMs, fmtDateTime, perfNow, toast, reportDialog, reportBody,
  APP_VERSION, APP_VERSION_LABEL, DETECTOR_CONFIG, METRIC_WEIGHTS, TIMING_CONFIG,
});
const { openReport, exportJSON, exportCSV, exportRawCSV, download } = reportModule;

/* ============================================================
   会话状态工具
   ============================================================ */
function nextSessionToken() {
  state.sessionToken += 1;
  return state.sessionToken;
}

function isCurrentSession(token) {
  return token === state.sessionToken;
}

/** 用校准中位数把原始 AU 转成“相对个人基线”的 AU（不修改原对象） */
function effectiveAU(au) {
  const cal = state.calibration;
  if (!cal?.au) return au;
  const out = Object.create(null);
  for (const k of AU_KEYS) {
    const median = cal.au[k]?.median || 0;
    out[k] = clamp01((au[k] || 0) - median);
  }
  return out;
}

function showSessionStoppedUI() {
  innerBlock.dataset.tone = 'neutral';
  innerEmo.textContent = '—';
  innerEmo.style.color = '';
  innerIntensity.textContent = '';
  narrative.textContent = '分析已结束。事件与报告仍可查看；点击「生成报告」导出本次会话。';
  readChips.innerHTML = '';
  tendency.hidden = true;
  confTag.textContent = '置信度 --';
  surfaceEmo.textContent = '—';
  surfaceEmo.style.color = '';
  surfaceSub.textContent = '无实时信号';
  maskVal.textContent = '0%';
  maskBar.style.width = '0%';
  arousalVal.textContent = '0%';
  arousalBar.style.width = '0%';
  loadVal.textContent = '0%';
  loadBar.style.width = '0%';
  mTime.textContent = '00:00';
}

function resetAnalysisUI() {
  eventList.innerHTML = EMPTY_HINT;
  eventCount.textContent = '0 个事件';
  videoWrap.querySelectorAll('.flash-pill').forEach((p) => p.remove());
  auGrid.querySelectorAll('.au-item').forEach((el) => el.classList.remove('hot', 'has-peak'));
  for (const k in auEls) {
    auEls[k].bar.style.width = '0%';
    auEls[k].val.textContent = '0.00';
    auEls[k].peak.style.left = '0%';
  }
  innerBlock.dataset.tone = 'neutral';
  innerEmo.textContent = '—';
  innerEmo.style.color = '';
  innerIntensity.textContent = '无显著泄漏';
  narrative.textContent = '系统正在等待第一个可用的面部信号。检测开始后，这里会显示对当下心理状态的推断。';
  readChips.innerHTML = '';
  tendency.hidden = true;
  confTag.textContent = '置信度 --';
  surfaceEmo.textContent = '平静';
  surfaceEmo.style.color = '';
  surfaceSub.textContent = '等待稳定读数';
  hudLeak.textContent = '0';
  hudLeakBar.style.width = '0%';
  hudStress.textContent = '0';
  hudStressBar.style.width = '0%';
  hudCong.textContent = '--';
  hudCongBar.style.width = '0%';
  maskVal.textContent = '0%';
  maskBar.style.width = '0%';
  arousalVal.textContent = '0%';
  arousalBar.style.width = '0%';
  loadVal.textContent = '0%';
  loadBar.style.width = '0%';
  mTime.textContent = '00:00';
  radar.values = new Array(EMOTIONS.length).fill(0);
  radar.ghost = new Array(EMOTIONS.length).fill(0);
  radar.draw();
  curve.draw([], [], 0);
}

/**
 * 清空一次分析会话的所有带时间戳数据与 UI。
 * 不负责：关闭摄像头、改动 mode、重算校准值。
 */
function resetAnalysisData({ resetClock = true, clearUI = true } = {}) {
  clearPendingGroups();
  // CODE-02：所有会话级数组/对象/标量统一由 state.js 的 resetSessionRuntime 清空，
  // 本函数只负责时钟字段与 UI 刷新，新增会话字段时不会再漏清。
  resetSessionRuntime(state);

  if (resetClock) {
    state.sessionStart = perfNow();
    state.stopAt = 0;
    state.lastNoFaceRawAt = -1;
    state.lastIngestAt = 0;
    state.lastRender = 0;
    state.lastCurveAt = 0;
    state.lastCurveDraw = 0;
    state.lastSurfaceDecode = -1;
    state.lastThumbAt = 0;
    state.lastEventAt = 0;
    state.lastVideoTime = -1;
    state.missingSince = 0;
    state.noFaceHandled = false;
    state.faceSeen = false;
    state.frameCount = 0;
    state.fps = 0;
    state.fpsFrames = 0;
    state.fpsAt = perfNow();
    state.lastTick = 0;
    state.hiddenAt = 0;
  }

  if (clearUI) resetAnalysisUI();
}

/* ============================================================
   图表
   ============================================================ */
const radar = new RadarChart(radarCanvas);
const curve = new CurveChart(curveCanvas);

/* ============================================================
   UI 构建
   ============================================================ */
const auEls = {};
function buildAUGrid() {
  const frag = document.createDocumentFragment();
  for (const def of AU_DEFS) {
    const el = document.createElement('div');
    el.className = 'au-item';
    el.title = `${def.key} · ${def.name} (${def.en})`;
    el.innerHTML = `
      <div class="au-top">
        <span class="au-key">${def.key}</span>
        <span class="au-name">${def.name}</span>
        <span class="au-val">0.00</span>
      </div>
      <div class="au-track"><i></i><em></em></div>`;
    frag.append(el);
    auEls[def.key] = {
      root: el,
      val: el.querySelector('.au-val'),
      bar: el.querySelector('i'),
      peak: el.querySelector('em'),
    };
  }
  auGrid.append(frag);
}

const emoEls = {};
function buildEmotionList() {
  const frag = document.createDocumentFragment();
  for (const e of EMOTIONS) {
    const row = document.createElement('div');
    row.className = 'emo-row';
    row.innerHTML = `
      <span class="name"><span class="emo-glyph" aria-hidden="true">${e.glyph || '•'}</span>${e.short}</span>
      <span class="track"><i style="background:${e.color}"></i></span>
      <span class="val">0</span>`;
    frag.append(row);
    emoEls[e.key] = {
      row,
      bar: row.querySelector('i'),
      val: row.querySelector('.val'),
    };
  }
  emotionList.append(frag);
}

function setStatus(kind, text) {
  statusChip.dataset.state = kind;
  statusText.textContent = text;
  if (DEBUG_HOOKS) {
    window.__MX_STATUS = window.__MX_STATUS || [];
    window.__MX_STATUS.push({ t: Math.round(performance.now()), kind, text });
    if (window.__MX_STATUS.length > 80) window.__MX_STATUS.shift();
  }
}

let toastTimer = 0;
function toast(msg, kind = '') {
  toastEl.textContent = msg;
  toastEl.className = `toast show ${kind}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2800);
}

/* ============================================================
   模型加载
   ============================================================ */
function ensureEngine() {
  if (state.engine) return Promise.resolve(state.engine);
  if (state.enginePromise) return state.enginePromise;

  setStatus('loading', '模型加载中');
  btnStart.disabled = true;
  state.enginePromise = FaceEngine.create({
    onStage: (t) => {
      if (state.mode !== 'demo') setStatus('loading', t);
    },
  })
    .then((engine) => {
      state.engine = engine;
      state.engineError = null;
      btnStart.disabled = false;
      if (state.mode === 'live') setStatus('live', '实时分析中');
      else if (state.mode === 'demo') setStatus('demo', '演示运行中');
      else setStatus('ready', '模型就绪');
      if (engine.delegate === 'CPU') {
        toast('GPU 推理不可用，已切换到 CPU 模式', 'err');
      }
      return engine;
    })
    .catch((err) => {
      state.engineError = err;
      state.enginePromise = null;
      btnStart.disabled = false;
      if (state.mode === 'demo') setStatus('demo', '演示运行中');
      else setStatus('error', '模型加载失败');
      console.error('[MICRO-X] 模型加载失败', err);
      toast('模型加载失败，仍可使用演示模式', 'err');
      throw err;
    });
  return state.enginePromise;
}

/* ============================================================
   摄像头
   ============================================================ */
async function openCamera(deviceId, facingMode = 'user') {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error('当前环境不支持摄像头（需通过 http://localhost 或 HTTPS 打开）');
  }
  const base = { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 60 }, aspectRatio: { ideal: 16 / 9 } };
  const primary = deviceId
    ? { audio: false, video: { ...base, deviceId: { exact: deviceId } } }
    : { audio: false, video: { ...base, facingMode } };
  try {
    return await navigator.mediaDevices.getUserMedia(primary);
  } catch (err) {
    if (['OverconstrainedError', 'NotFoundError', 'NotReadableError'].includes(err.name)) {
      // 回退：先试默认设备，再退回前置摄像头
      try {
        return await navigator.mediaDevices.getUserMedia({ audio: false, video: { ...base, facingMode: 'user' } });
      } catch (err2) {
        if (facingMode !== 'environment' && !deviceId) {
          return navigator.mediaDevices.getUserMedia({ audio: false, video: { ...base, facingMode: 'environment' } });
        }
        throw err2;
      }
    }
    throw err;
  }
}

async function refreshCameraList() {
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const cams = devices.filter((d) => d.kind === 'videoinput');
    const current = camSelect.value;
    camSelect.innerHTML = `<option value="">默认设备</option>`;
    cams.forEach((d, i) => {
      const opt = document.createElement('option');
      opt.value = d.deviceId;
      opt.textContent = d.label || `摄像头 ${i + 1}`;
      camSelect.append(opt);
    });
    if (current && cams.some((c) => c.deviceId === current)) camSelect.value = current;
  } catch {}
}

function updateCaptureInfo(track) {
  if (track) {
    const s = track.getSettings?.() || {};
    state.capture = {
      width: s.width || 0,
      height: s.height || 0,
      fps: s.frameRate || 0,
      label: track.label || '',
      facing: s.facingMode || '',
    };
  }
  const c = state.capture;
  if (!c || !c.width) {
    camTag.textContent = state.mode === 'demo' ? '合成信号' : '已连接';
    return;
  }
  const fps = Math.round(c.fps || 0);
  camTag.textContent = fps ? `${c.height}p · ${fps}fps` : `${c.height}p`;
  camTag.classList.add('live');
}

function stopStream(stream) {
  if (!stream) return;
  stream.getTracks().forEach((t) => t.stop());
  if (state.stream === stream) {
    state.stream = null;
    try { video.pause(); } catch {}
    video.srcObject = null;
    video.classList.remove('ready');
  }
}

async function startLive() {
  if (!ensureConsent()) return;
  if (state.busy) return;
  const token = nextSessionToken();
  state.busy = true;
  try {
    cancelCalibration(false);
    cancelProbe(false);
    if (state.mode === 'demo') stopMediaOnly();
    btnStart.disabled = true;
    setStatus('loading', '连接摄像头');
    const engine = await ensureEngine();
    if (!isCurrentSession(token)) return;
    if (!engine) throw new Error('模型尚未就绪');

    const stream = await openCamera(camSelect.value || undefined, state.facingMode || 'user');
    if (!isCurrentSession(token)) {
      stopStream(stream);
      return;
    }
    if (state.stream) state.stream.getTracks().forEach((t) => t.stop());
    state.stream = stream;
    video.srcObject = stream;
    video.style.visibility = '';
    demoFace.hidden = true;

    const ready = await new Promise((resolve) => {
      if (video.readyState >= 2 && video.videoWidth) return resolve(true);
      let done = false;
      const finish = (ok) => { if (!done) { done = true; video.onloadedmetadata = null; resolve(ok); } };
      video.onloadedmetadata = () => finish(true);
      setTimeout(() => finish(false), 3000);
    });
    if (!isCurrentSession(token)) {
      stopStream(stream);
      return;
    }
    if (!ready || !video.videoWidth) {
      throw new Error('摄像头未能提供画面，请检查设备占用、权限或浏览器设置');
    }
    try {
      await video.play();
    } catch (err) {
      throw new Error(`视频播放被浏览器阻止：${err?.message || '未知原因'}`);
    }
    if (!isCurrentSession(token)) {
      stopStream(stream);
      return;
    }
    video.classList.add('ready');

    const track = stream.getVideoTracks()[0];
    track?.addEventListener?.('ended', () => {
      if (!isCurrentSession(token) || state.stream !== stream) return;
      toast('摄像头已断开或被系统回收，分析已停止', 'err');
      stopSession();
    });
    updateCaptureInfo(track);
    sourceTag.textContent = (track?.label || 'CAMERA').slice(0, 26).toUpperCase();
    await refreshCameraList();
    if (!isCurrentSession(token)) {
      stopStream(stream);
      return;
    }

    state.mode = 'live';
    state.demoSource = null;
    beginSession();
    toast('分析已开始，请正对镜头');
    if (state.capture?.fps && state.capture.fps < 45) {
      if (state.lowFpsTimer) clearTimeout(state.lowFpsTimer);
      state.lowFpsTimer = setTimeout(() => {
        state.lowFpsTimer = 0;
        if (!state.running || state.mode !== 'live') return;
        toast(`当前采集约 ${Math.round(state.capture?.fps || 0)}fps，微表情可能被漏掉；60fps 摄像头更可靠`);
      }, 2200);
    }
  } catch (err) {
    if (!isCurrentSession(token)) return;
    console.error('[MICRO-X] 摄像头启动失败', err);
    let msg = '摄像头启动失败';
    if (err.name === 'NotAllowedError') msg = '摄像头权限被拒绝，请在浏览器站点设置中允许';
    else if (err.name === 'NotFoundError' || err.name === 'DevicesNotFoundError') msg = '未找到可用摄像头，请尝试演示模式';
    else if (err.message) msg = err.message;
    toast(msg, 'err');
    openOnboard(err);
    setStatus(state.engine ? 'ready' : 'idle', state.engine ? '模型就绪' : '系统待机');
    stopMediaOnly();
    if (state.mode === 'demo') {
      state.mode = 'idle';
      state.demoSource = null;
      demoFace.hidden = true;
      btnDemo.textContent = '演示模式';
      btnDemo.classList.remove('is-on');
      sourceTag.textContent = 'CAMERA 01';
      camTag.textContent = '未连接';
      camTag.classList.remove('live');
    }
    showEmptyState();
  } finally {
    state.busy = false;
    btnStart.disabled = false;
  }
}

function stopMediaOnly() {
  state.running = false;
  cancelAnimationFrame(state.raf);
  if (state.demoTimer) {
    clearInterval(state.demoTimer);
    state.demoTimer = 0;
  }
  if (state.lowFpsTimer) {
    clearTimeout(state.lowFpsTimer);
    state.lowFpsTimer = 0;
  }
  if (state.stream) {
    state.stream.getTracks().forEach((t) => t.stop());
    state.stream = null;
  }
  try { video.pause(); } catch {}
  video.srcObject = null;
  video.classList.remove('ready');
  video.style.visibility = '';
  overlay.getContext('2d')?.clearRect(0, 0, overlay.width, overlay.height);
}

function stopSession() {
  nextSessionToken();
  cancelCalibration(false);
  cancelProbe(false);
  clearPendingGroups();
  try { clipRecorder.stop(); } catch {}
  // 冻结墙钟：报告时长与事件时间戳停在停止时刻
  state.stopAt = state.paused ? (state.pauseAt || perfNow()) : perfNow();
  stopMediaOnly();
  if (state.mode === 'demo') {
    state.demoSource = null;
  }
  state.mode = 'idle';
  state.paused = false;
  state.hiddenAt = 0;
  state.raf && cancelAnimationFrame(state.raf);
  state.raf = 0;
  state.faceSeen = false;
  state.demoSource = null;
  demoFace.hidden = true;
  demoFace.getContext('2d')?.clearRect(0, 0, demoFace.width, demoFace.height);
  overlay.getContext('2d')?.clearRect(0, 0, overlay.width, overlay.height);
  hudBottom.classList.remove('on');
  liveBadge.classList.remove('on');
  showSessionStoppedUI();
  state.capture = null;
  camTag.textContent = '未连接';
  camTag.classList.remove('live');
  sourceTag.textContent = 'CAMERA 01';
  mFace.textContent = '--';
  mFps.textContent = '0';
  mTime.textContent = '00:00';
  btnStart.textContent = '启动摄像头';
  btnStart.classList.remove('is-stop');
  btnDemo.textContent = '演示模式';
  btnDemo.classList.remove('is-on');
  btnProbe.classList.remove('is-on');
  calibOverlay.hidden = true;
  probeOverlay.hidden = true;
  btnCalib.disabled = false;
  if (state.engine && !state.engineError) setStatus('ready', '模型就绪');
  else if (state.engineError) setStatus('error', '模型加载失败');
  else setStatus('idle', '系统待机');
  showEmptyState();
}

function showEmptyState() {
  stageEmpty.classList.remove('hide');
}

/* ============================================================
   演示模式
   ============================================================ */
function startDemo() {
  if (!ensureConsent()) return;
  if (state.mode === 'demo') return;
  nextSessionToken();
  cancelCalibration(false);
  cancelProbe(false);
  stopMediaOnly();
  state.demoSource = new DemoSource();
  state.mode = 'demo';
  demoFace.hidden = false;
  video.style.visibility = 'hidden';
  sourceTag.textContent = 'SYNTHETIC SIGNAL';
  camTag.textContent = '合成信号';
  camTag.classList.remove('live');
  state.capture = null;
  beginSession();
  btnDemo.textContent = '退出演示';
  btnDemo.classList.add('is-on');
  setStatus('demo', '演示运行中');
  toast('演示模式：使用合成面部信号驱动分析链路');
}

/* ============================================================
   中性基线校准
   ============================================================ */
function updateCalibUI(now) {
  const c = state.calib;
  if (!c?.active) return;
  const elapsed = clamp(now - c.start, 0, c.duration);
  const pct = elapsed / c.duration;
  calibCount.textContent = String(Math.max(0, Math.ceil(c.duration - elapsed)));
  calibPct.textContent = `${Math.round(pct * 100)}%`;
  calibRing.style.strokeDashoffset = String(327 * (1 - pct));
  calibSamples.textContent = c.samples.length ? `有效样本 ${c.samples.length} 帧` : '等待清晰人脸…';
}

function startCalibration({ auto = false } = {}) {
  if (!state.running || state.mode !== 'live') {
    if (!auto) toast('校准需要先启动摄像头', 'err');
    return;
  }
  if (state.calib.active) return;
  cancelProbe(false);
  clearPendingGroups();

  // 不要把旧校准直接丢掉：先暂存，跳过/样本不足时恢复
  const previous = state.calibration;
  state.calib = { active: true, start: perfNow(), duration: 8, samples: [], tick: 0, previous };
  state.detector.reset();
  state.surfaceInit = false;
  state.surfaceDecoded = null;
  state.reading = null;
  state.leakStrength = 0;
  state.leakEmotion = null;

  calibOverlay.hidden = false;
  btnCalib.disabled = true;
  innerBlock.dataset.tone = 'neutral';
  innerEmo.textContent = '—';
  innerIntensity.textContent = '';
  narrative.textContent = '正在采集中性基线，请保持放松并看向镜头…';
  readChips.innerHTML = '';
  tendency.hidden = true;
  confTag.textContent = '校准中';
  updateCalibUI(perfNow());

  state.calib.tick = setInterval(() => {
    if (!state.calib.active) return;
    const now = perfNow();
    updateCalibUI(now);
    if (now - state.calib.start >= state.calib.duration) finishCalibration();
  }, 100);
}

function finishCalibration(skipped = false) {
  const c = state.calib;
  if (!c?.active) return;
  c.active = false;
  if (c.tick) clearInterval(c.tick);
  c.tick = 0;

  calibOverlay.hidden = true;
  btnCalib.disabled = false;

  let cal = null;
  if (!skipped && c.samples.length >= 30) {
    cal = { au: {}, capturedAt: new Date().toISOString(), duration: c.duration, samples: c.samples.length };
    // 所有 AU 都保存中位数，供情绪解码减基线；detector 仍只使用 trigger AU
    for (const key of AU_KEYS) {
      const vals = c.samples.map((s) => s.au[key] || 0).sort((a, b) => a - b);
      const median = vals[Math.floor(vals.length / 2)] || 0;
      const devs = vals.map((v) => Math.abs(v - median)).sort((a, b) => a - b);
      const mad = (devs[Math.floor(devs.length / 2)] || 0) * 1.4826;
      cal.au[key] = { median, mad: Math.max(0.005, mad) };
    }
  }

  const fallback = c.previous || null;
  state.calibration = cal || fallback;
  persistProfileCalibration();

  // 校准不计入分析时长：时钟、统计、事件、缩略图、曲线全部清空
  resetAnalysisData({ resetClock: true, clearUI: true });
  state.detector.reset();
  if (state.calibration) state.detector.applyCalibration(state.calibration);

  if (cal) toast(`中性基线校准完成（${c.samples.length} 帧），计时重新开始`);
  else if (skipped) toast(fallback ? '已跳过校准，沿用上一次基线' : '已跳过校准，使用自适应基线');
  else toast(fallback ? '有效样本不足，沿用上一次基线' : '有效样本不足，已改用自适应基线', 'err');
}

function cancelCalibration(showToast = false) {
  if (!state.calib.active) return;
  state.calib.active = false;
  if (state.calib.tick) clearInterval(state.calib.tick);
  state.calib.tick = 0;
  calibOverlay.hidden = true;
  btnCalib.disabled = false;
  state.detector.reset();
  if (state.calibration) state.detector.applyCalibration(state.calibration);
  innerBlock.dataset.tone = 'neutral';
  innerEmo.textContent = '—';
  innerIntensity.textContent = '';
  narrative.textContent = '校准已取消，继续分析。';
  readChips.innerHTML = '';
  tendency.hidden = true;
  confTag.textContent = '置信度 --';
  if (showToast) {
    toast(state.calibration ? '已取消校准，沿用上一次基线' : '已取消校准，使用自适应基线');
  }
}

/* ============================================================
   引导观察（刺激—反应）
   ============================================================ */
function clearProbeTimers() {
  if (state.probe.tick) clearInterval(state.probe.tick);
  if (state.probe.timer) clearTimeout(state.probe.timer);
  state.probe.tick = 0;
  state.probe.timer = 0;
}

function startProbe() {
  if (state.mode !== 'live' && state.mode !== 'demo') {
    toast('引导观察需要先启动摄像头或演示模式', 'err');
    return;
  }
  if (state.calib.active) {
    toast('请先完成中性基线校准', 'err');
    return;
  }
  if (!state.running) {
    toast('请先继续分析，再开始引导观察', 'err');
    return;
  }
  if (state.probe.active) return;

  state.probe = { active: true, index: -1, start: 0, duration: 0, current: null, results: [], tick: 0, timer: 0, lastAdvanceAt: 0 };
  probeOverlay.hidden = false;
  btnProbe.classList.add('is-on');
  beginProbePhase(0);
}

function beginProbePhase(i) {
  if (!state.probe.active || i >= PROBE_STEPS.length) return;
  clearProbeTimers();
  const step = PROBE_STEPS[i];
  const now = perfNow();
  state.probe.index = i;
  state.probe.start = now;
  state.probe.duration = step.dur;
  state.probe.current = {
    key: step.key,
    title: step.title,
    start: now,
    dur: step.dur,
    samples: 0,
    auSum: Object.create(null),
    emoSum: Object.create(null),
    stressSum: 0,
    loadSum: 0,
    arousalSum: 0,
    maxLeak: 0,
    events: [],
  };

  probeStep.textContent = `第 ${i + 1} / ${PROBE_STEPS.length} 段`;
  probeTitle.textContent = step.title;
  probePrompt.textContent = step.prompt;
  probeHint.textContent = step.hint;
  probeCount.textContent = String(step.dur);
  probeBar.style.width = '0%';

  state.probe.tick = setInterval(() => {
    if (!state.probe.active || !state.probe.current) return;
    const elapsed = perfNow() - state.probe.start;
    const left = Math.max(0, step.dur - elapsed);
    probeCount.textContent = String(Math.ceil(left));
    probeBar.style.width = `${Math.min(100, (elapsed / step.dur) * 100)}%`;
    if (elapsed >= step.dur) advanceProbe();
  }, 100);
}

function finalizeProbePhase(p, skipped) {
  const n = Math.max(1, p.samples);
  p.auAvg = Object.create(null);
  for (const k of AU_KEYS) p.auAvg[k] = (p.auSum[k] || 0) / n;
  p.emoAvg = Object.create(null);
  for (const e of EMOTIONS) p.emoAvg[e.key] = (p.emoSum[e.key] || 0) / n;
  p.stress = p.stressSum / n;
  p.load = p.loadSum / n;
  p.arousal = p.arousalSum / n;
  p.skipped = Boolean(skipped);
  p.elapsed = Math.max(0, perfNow() - p.start);
  p.invalid = p.samples < 30;
  p.partial = !p.skipped && p.elapsed < p.dur * 0.5;
  state.probe.results.push(p);
}

function advanceProbe(skipped = false) {
  if (!state.probe.active) return;
  const now = perfNow();
  if (state.probe.lastAdvanceAt && now - state.probe.lastAdvanceAt < 0.5) return;
  state.probe.lastAdvanceAt = now;
  clearProbeTimers();
  const p = state.probe.current;
  if (p) {
    finalizeProbePhase(p, skipped);
    state.probe.current = null;
  }
  const next = state.probe.index + 1;
  if (next >= PROBE_STEPS.length) {
    finishProbe();
    return;
  }
  state.probe.index = next;
  probeStep.textContent = `第 ${next + 1} / ${PROBE_STEPS.length} 段`;
  probeTitle.textContent = '准备下一段';
  probePrompt.textContent = '深呼吸，放松一下，下一段马上开始。';
  probeHint.textContent = '保持自然，不需要刻意表演';
  probeCount.textContent = '2';
  probeBar.style.width = '100%';
  state.probe.timer = setTimeout(() => {
    if (state.probe.active) beginProbePhase(next);
  }, 1500);
}

function finishProbe() {
  if (!state.probe.active) return;
  clearProbeTimers();
  state.probe.active = false;
  state.probe.current = null;
  probeOverlay.hidden = true;
  btnProbe.classList.remove('is-on');
  renderProbeResults();
}

function stopProbeAndShow() {
  if (!state.probe.active) return;
  clearProbeTimers();
  const p = state.probe.current;
  // 手动结束的当前段按“跳过/未完成”处理，避免短样本污染对比
  if (p) finalizeProbePhase(p, true);
  state.probe.active = false;
  state.probe.current = null;
  probeOverlay.hidden = true;
  btnProbe.classList.remove('is-on');
  renderProbeResults();
}

function cancelProbe(showToast = false) {
  if (!state.probe.active) {
    probeOverlay.hidden = true;
    btnProbe.classList.remove('is-on');
    return;
  }
  clearProbeTimers();
  state.probe.active = false;
  state.probe.current = null;
  state.probe.results = [];
  probeOverlay.hidden = true;
  btnProbe.classList.remove('is-on');
  if (showToast) toast('已结束引导观察');
}

function topEmotionOf(p) {
  let best = { label: '平静', color: '#7c8aa5', score: 0 };
  for (const e of EMOTIONS) {
    const v = p.emoAvg?.[e.key] || 0;
    if (v > best.score) best = { label: e.label, color: e.color, score: v };
  }
  return best;
}

function renderProbeResults() {
  const res = state.probe.results;
  if (!res.length) return;
  const usable = res.filter((r) => !r.skipped && !r.invalid);
  const base = usable.find((r) => r.key === 'baseline');
  const stress = usable.find((r) => r.key === 'stress');
  const joy = usable.find((r) => r.key === 'joy');
  const suppress = usable.find((r) => r.key === 'suppress');
  const statusOf = (p) => p.skipped ? '（跳过）' : p.invalid ? '（样本不足）' : p.partial ? '（未完成）' : '';

  const cards = res.map((p) => {
    const e = topEmotionOf(p);
    return `<div class="probe-phase">
      <span>${esc(p.title)}${statusOf(p)}</span>
      <b style="color:${e.color}">${esc(e.label)}</b>
      <small>压力 ${Math.round(p.stress)} · 负荷 ${Math.round(p.load)}<br>微表情 ${p.events.length} 次 · 样本 ${p.samples}</small>
    </div>`;
  }).join('');

  const rows = [];
  const addRow = (label, value, max, delta, deltaUnit = '%', color = '') => {
    const pct = clamp01(value / max) * 100;
    const up = delta > 0.02;
    rows.push(`<div class="row">
      <span>${esc(label)}</span>
      <div class="track"><i style="width:${pct}%${color ? `;background:${color}` : ''}"></i></div>
      <span class="v ${up ? 'up' : ''}">${delta >= 0 ? '+' : ''}${deltaUnit === '%' ? Math.round(delta * 100) : Math.round(delta)}</span>
    </div>`);
  };
  if (base && stress) {
    addRow('压力段 · 压力', stress.stress, 100, (stress.stress - base.stress) / 100);
    addRow('压力段 · 眉间', stress.auAvg.AU4, 1, stress.auAvg.AU4 - base.auAvg.AU4);
    addRow('压力段 · 唇部', stress.auAvg.AU23, 1, stress.auAvg.AU23 - base.auAvg.AU23);
  }
  if (base && joy) {
    const b = (base.auAvg.AU6 + base.auAvg.AU12) / 2;
    const v = (joy.auAvg.AU6 + joy.auAvg.AU12) / 2;
    addRow('愉悦段 · 眼角笑', v, 1, v - b, '%', '#ffd166');
  }
  if (base && suppress) {
    addRow('克制段 · 泄漏峰值', suppress.maxLeak, 100, (suppress.maxLeak - base.maxLeak) / 100);
  }

  const notes = [];
  if (!base) {
    notes.push('没有有效的自然基线（被跳过或样本不足），因此不计算“相对基线”的差值；请重新跑一遍并保持自然基线段有效。');
  }
  if (base && stress) {
    const d = stress.stress - base.stress;
    if (d > 8) notes.push(`压力回忆段的压力指标比自然基线高 ${Math.round(d)} 分，眉间、唇部的收紧也更明显。`);
  }
  if (base && joy) {
    const b = (base.auAvg.AU6 + base.auAvg.AU12) / 2;
    const v = (joy.auAvg.AU6 + joy.auAvg.AU12) / 2;
    if (v - b > 0.04) notes.push('愉悦回忆段，眼周与嘴角的协同上扬比基线更明显，更像自发性的笑。');
  }
  if (suppress && suppress.events.length > 0) {
    notes.push(`克制段出现了 ${suppress.events.length} 次快速面部变化。表层看起来平静，但表情管理并不完全轻松。`);
  }
  if (!notes.length) {
    notes.push('各段之间没有出现足够稳定的差异。可能是提示词没有触动、光线或姿态变化，也可能是个体表达本身较平缓。');
  }

  probeBody.innerHTML = `
    <h2><i class="tick"></i>引导观察结果</h2>
    <p class="report-note" style="margin-top:0">四段提示词 · 每段 10–12 秒 · 共 ${res.length} 段</p>
    <div class="probe-grid">${cards}</div>
    <div class="report-section">
      <h3>相对自然基线的变化</h3>
      <div class="probe-compare">${rows.join('') || '<p class="report-note">没有足够的对比数据。</p>'}</div>
    </div>
    <div class="report-section">
      <h3>观察结论（保守）</h3>
      <p class="ev-narrative">${notes.map(esc).join(' ')}</p>
    </div>
    <div class="report-actions">
      <button class="primary-btn" data-probe-again>再来一次</button>
      <button class="ghost-btn" data-probe-close>关闭</button>
    </div>
    <p class="report-note">这是“提示词—面部反应”的对比，不是读心。单次结果会受光线、姿态、疲劳、话题熟悉度影响；请结合多次观察，不要据此判断他人是否诚实。</p>`;

  if (!probeDialog.open) probeDialog.showModal();
}

/* ============================================================
   会话生命周期
   ============================================================ */
function beginSession() {
  clearPendingGroups();
  state.running = true;
  state.paused = false;
  state.sessionStart = perfNow();
  state.stopAt = 0;
  state.lastNoFaceRawAt = -1;
  state.lastIngestAt = 0;
  state.lastRender = 0;
  state.lastCurveAt = 0;
  state.lastCurveDraw = 0;
  state.lastSurfaceDecode = -1;
  state.lastThumbAt = 0;
  state.lastEventAt = 0;
  state.lastVideoTime = -1;
  state.missingSince = 0;
  state.noFaceHandled = false;
  state.faceSeen = false;
  state.frameCount = 0;
  state.fpsFrames = 0;
  state.fpsAt = performance.now() / 1000;
  state.fps = 0;
  state.lastTick = 0;
  state.demoSource?.reset?.();

  state.detector = new MicroDetector({ sensitivity: state.sensitivity });
  state.calibration = null;
  state.calib = { active: false, start: 0, duration: 8, samples: [], tick: 0 };
  state.probe = { active: false, index: -1, start: 0, duration: 0, current: null, results: [], tick: 0, timer: 0 };
  calibOverlay.hidden = true;
  probeOverlay.hidden = true;
  btnProbe.classList.remove('is-on');
  btnCalib.disabled = false;
  state.rawFrames.clear();
  state.events = [];
  state.pendingGroups = [];
  state.markers = [];
  state.thumbEpoch = (state.thumbEpoch || 0) + 1;
  state.snapshots = [];
  state.curve = [];
  state.nextGroupId = 1;
  state.nextEventId = 1;
  state.inner = new Array(EMOTIONS.length).fill(0);
  state.reading = null;
  state.leakAU = {};
  state.leakEmotion = null;
  state.leakStrength = 0;
  state.surfaceAU = {};
  state.surfaceAsym = {};
  state.surfaceInit = false;
  state.surfaceDecoded = null;
  state.liveDecode = null;
  state.liveScores = new Array(EMOTIONS.length).fill(0);
  state.liveActs = {};
  state.auPeak = {};
  state.headHistory.reset();
  state.headMotion = 0;
  state.stability = 1;
  state.imgQuality = null;
  state.lastImgQualityAt = -1;
  state.metrics = {
    stress: 0, arousal: 0, load: 0, mask: 0, leak: 0,
    congruence: 100, incongruence: 0, blinkRate: 0, gazeAversion: 0,
  };
  state.stats = {
    dt: 0, frames: 0, events: 0, micro: 0, subtle: 0, artifacts: 0,
    artifactCounts: { blink: 0, motion: 0, quality: 0, oral: 0 },
    emotionCounts: {}, stressSum: 0, leakSum: 0, congSum: 0, maxLeak: 0,
  };

  state.truncated = { events: false, rawFrames: false, snapshots: false, curve: false };

  eventList.innerHTML = EMPTY_HINT;
  eventCount.textContent = '0 个事件';
  auGrid.querySelectorAll('.au-item').forEach((el) => el.classList.remove('hot', 'has-peak'));
  for (const k in auEls) {
    auEls[k].bar.style.width = '0%';
    auEls[k].val.textContent = '0.00';
    auEls[k].peak.style.left = '0%';
  }
  innerBlock.dataset.tone = 'neutral';
  innerEmo.textContent = '—';
  innerIntensity.textContent = '';
  narrative.textContent = '系统正在等待第一个可用的面部信号。检测开始后，这里会显示对当下心理状态的推断。';
  readChips.innerHTML = '';
  tendency.hidden = true;
  confTag.textContent = '置信度 --';
  surfaceEmo.textContent = '平静';
  surfaceSub.textContent = '等待稳定读数';
  radar.values = new Array(EMOTIONS.length).fill(0);
  radar.ghost = new Array(EMOTIONS.length).fill(0);
  radar.draw();

  stageEmpty.classList.add('hide');
  hudBottom.classList.add('on');
  liveBadge.classList.add('on');
  btnStart.textContent = '结束分析';
  btnStart.classList.add('is-stop');
  btnStart.disabled = false;
  if (state.mode === 'live') setStatus('live', '实时分析中');

  cancelAnimationFrame(state.raf);
  state.raf = requestAnimationFrame(loop);

  if (state.mode === 'demo') {
    if (state.demoTimer) clearInterval(state.demoTimer);
    // 双保险：某些环境（后台标签页 / 无合成器的无头浏览器）rAF 可能不触发
    state.demoTimer = setInterval(() => {
      if (!state.running || state.paused || state.mode !== 'demo') return;
      tickDemo();
    }, 33);
  }

  if (state.mode === 'live') startCalibration({ auto: true });
}

function clearPendingGroups() {
  for (const g of state.pendingGroups) if (g.timer) clearTimeout(g.timer);
  state.pendingGroups = [];
}

function togglePause() {
  if (state.mode === 'idle') {
    startLive();
    return;
  }
  if (state.paused) {
    const pausedFor = Math.max(0, perfNow() - (state.pauseAt || perfNow()));
    state.sessionStart += pausedFor;
    state.demoSource?.reset?.();
    state.detector.reset();
    if (state.calibration) state.detector.applyCalibration(state.calibration);
    state.paused = false;
    state.running = true;
    state.lastIngestAt = 0;
    state.lastVideoTime = -1;
    state.lastTick = 0;
    state.fpsFrames = 0;
    state.fpsAt = perfNow();
    liveBadge.classList.add('on');
    btnStart.textContent = '结束分析';
    btnStart.classList.add('is-stop');
    setStatus(state.mode === 'demo' ? 'demo' : 'live', state.mode === 'demo' ? '演示运行中' : '实时分析中');
    state.raf = requestAnimationFrame(loop);
  } else {
    state.running = false;
    state.paused = true;
    state.pauseAt = perfNow();
    cancelAnimationFrame(state.raf);
    cancelCalibration(false);
    cancelProbe(false);
    liveBadge.classList.remove('on');
    btnStart.textContent = '继续分析';
    btnStart.classList.remove('is-stop');
    setStatus('paused', '已暂停');
  }
}

/* ============================================================
   画面质量采样（ALG-14）
   每 0.25s 把视频帧缩到 64×36 计算亮度、对比度与梯度清晰度，
   与几何可用度（脸部大小/头姿）合并成 frame.quality；逆光、过暗、运动模糊会显著拉低。
   ============================================================ */
const qualityCanvas = document.createElement('canvas');
qualityCanvas.width = 64;
qualityCanvas.height = 36;
const qualityCtx = qualityCanvas.getContext('2d', { willReadFrequently: true });
function sampleImageQuality() {
  if (!video.videoWidth || !video.videoHeight || !qualityCtx) return null;
  try {
    qualityCtx.drawImage(video, 0, 0, 64, 36);
    const { data } = qualityCtx.getImageData(0, 0, 64, 36);
    const W = 64, H = 36, n = W * H;
    const lum = new Float32Array(n);
    let sum = 0, sum2 = 0;
    for (let i = 0; i < n; i++) {
      const o = i * 4;
      const y = 0.299 * data[o] + 0.587 * data[o + 1] + 0.114 * data[o + 2];
      lum[i] = y;
      sum += y;
      sum2 += y * y;
    }
    const mean = sum / n;
    const variance = Math.max(0, sum2 / n - mean * mean);
    let grad = 0, count = 0;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        if (x + 1 < W) { grad += Math.abs(lum[i + 1] - lum[i]); count++; }
        if (y + 1 < H) { grad += Math.abs(lum[i + W] - lum[i]); count++; }
      }
    }
    const brightness = clamp01(1 - Math.abs(mean - 128) / 110);
    const contrast = clamp01(Math.sqrt(variance) / 52);
    const sharpness = clamp01((grad / Math.max(1, count)) / 22);
    return clamp01(0.4 * brightness + 0.25 * contrast + 0.35 * sharpness);
  } catch {
    return null;
  }
}

/* ============================================================
   主循环
   ============================================================ */
function tickDemo() {
  if (!state.demoSource) return;
  const wall = performance.now();
  if (wall - state.lastTick < 28) return;
  state.lastTick = wall;
  const now = perfNow() - state.sessionStart;
  const frame = state.demoSource.tick(wall);
  frame.t = now;
  state.frameCount += 1;
  drawDemoFace(demoFace, frame);
  ingest(frame, now);
}

function loop(ts) {
  if (!state.running) return;
  state.raf = requestAnimationFrame(loop);
  const now = perfNow() - state.sessionStart;

  const wall = ts / 1000;
  if (wall - state.fpsAt >= 1) {
    state.fps = state.fpsFrames / (wall - state.fpsAt);
    state.fpsFrames = 0;
    state.fpsAt = wall;
  }

  if (state.mode === 'demo') {
    tickDemo();
    return;
  }

  if (!video.videoWidth) return;
  if (video.currentTime === state.lastVideoTime) return;
  // EXT-D-03：按视频时间戳估算被跳过的帧数（rAF 总是处理最新帧，不排队拖尾）
  if (state.lastVideoTime >= 0) {
    const dtv = video.currentTime - state.lastVideoTime;
    const expected = 1 / Math.max(1, state.capture?.fps || 30);
    if (dtv > expected * 1.8) state.droppedFrames += Math.max(0, Math.round(dtv / expected) - 1);
  }
  state.lastVideoTime = video.currentTime;

  // EXT-C-08：记录单帧推理耗时（采集→推理），用于报告/诊断包中的 p50/p95 延迟
  const inferStart = performance.now();
  const det = state.engine?.detect(video, performance.now());
  const inferMs = performance.now() - inferStart;
  if (Number.isFinite(inferMs) && inferMs >= 0) {
    state.latencySamples.push(inferMs);
    if (state.latencySamples.length > 180) state.latencySamples.shift();
  }
  if (!det) {
    state.faceCount = 0;
    if ((state.engine?.errorCount || 0) >= 3) onInferenceError();
    else onNoFace(now);
    return;
  }
  // EXT-B-11 / EXT-G-02：多张人脸时只分析最大人脸（主体），旁观者只计数并提示
  state.faceCount = det.faceCount || 1;
  if (state.faceCount > state.maxFaceCount) state.maxFaceCount = state.faceCount;
  if (state.faceCount > 1 && !state.bystanderWarned) {
    state.bystanderWarned = true;
    toast('检测到多张人脸：仅分析画面主体（最大人脸），不输出旁观者的 AU/事件；请确保已获得所有在场者同意');
  }
  if (state.inferenceError) {
    state.inferenceError = false;
    state.inferenceErrorShown = false;
    setStatus('live', '实时分析中');
  }

  const auData = computeAU(det.landmarks, det.blendshapes, det.matrix, {
    width: video.videoWidth,
    height: video.videoHeight,
  });
  if (now - state.lastImgQualityAt >= 0.25) {
    state.lastImgQualityAt = now;
    state.imgQuality = sampleImageQuality();
    // EXT-A-07：低光/模糊/镜头脏污的现场提示（节流 10 秒，避免刷屏）
    if (state.imgQuality != null && state.imgQuality < 0.3 && now > 2.5 && now - (state.lastQualityWarnAt || -99) > 10) {
      state.lastQualityWarnAt = now;
      toast('画面偏暗、对比度低或模糊：请增加光线、擦净镜头或靠近一些', 'err');
    }
  }
  if (state.imgQuality != null) {
    // 几何可用度与像素级画质各占一半；过暗/模糊/低对比会显著拉低 quality 并触发 quality 伪迹
    auData.quality = clamp01(0.55 * auData.quality + 0.45 * state.imgQuality);
  }
  const frame = { t: now, ...auData };
  state.frameCount += 1;
  state.faceSeen = true;
  state.missingSince = 0;
  state.noFaceHandled = false;
  drawOverlay(det.landmarks, frame, now);
  ingest(frame, now);
}

function onInferenceError() {
  state.inferenceError = true;
  state.faceSeen = false;
  drawNoFace();
  const errNow = perfNow() - state.sessionStart;
  if (!state.paused && errNow - state.lastNoFaceRawAt >= 0.25) {
    state.lastNoFaceRawAt = errNow;
    recordRawFrame(errNow, null, 'no-face');
  }
  if (state.inferenceErrorShown) return;
  state.inferenceErrorShown = true;
  setStatus('error', '推理异常');
  toast('面部推理连续失败，请检查浏览器/GPU 状态或刷新页面', 'err');
  narrative.textContent = '面部推理出现异常（不是“未检测到人脸”）。请尝试刷新页面或切换浏览器。';
  readChips.innerHTML = '';
  tendency.hidden = true;
  innerBlock.dataset.tone = 'neutral';
  confTag.textContent = '推理异常';
}

function onNoFace(now) {
  if (!state.missingSince) state.missingSince = now;
  state.faceSeen = false;
  drawNoFace();
  // 无脸间隙每 0.25s 写一行占位，保证逐帧导出的时间轴可识别空洞
  if (now - state.lastNoFaceRawAt >= 0.25) {
    state.lastNoFaceRawAt = now;
    recordRawFrame(now, null, 'no-face');
  }
  if (now - state.missingSince > 1.6 && !state.noFaceHandled) {
    state.noFaceHandled = true;
    clearPendingGroups();
    state.detector.reset();
    state.surfaceInit = false;
    state.reading = null;
    state.leakStrength = 0;
    state.leakEmotion = null;
    state.surfaceDecoded = null;
    state.liveDecode = null;
    state.liveActs = {};
    state.metrics.leak = 0;
    state.metrics.mask = 0;
    state.metrics.arousal = 0;
    state.metrics.load = 0;
    state.metrics.stress = 0;
    state.metrics.congruence = null;
    innerEmo.textContent = '—';
    innerIntensity.textContent = '';
    narrative.textContent = '画面中未检测到清晰人脸。请调整距离、光线或角度，让面部完整出现在取景框内。';
    readChips.innerHTML = '';
    tendency.hidden = true;
    innerBlock.dataset.tone = 'neutral';
    confTag.textContent = '置信度 --';
    surfaceEmo.textContent = '—';
    surfaceEmo.style.color = '';
    surfaceSub.textContent = '无有效面部信号';
  }
  renderLive(now, 0.016);
}

/* ============================================================
   帧处理
   ============================================================ */
function updateStability(frame, now, dt = 0.033) {
  const yaw = frame.head?.yaw || 0;
  const pitch = frame.head?.pitch || 0;
  state.headHistory.push(now, yaw, pitch);
  const motion = state.headHistory.motion(now);
  state.headMotion += (motion - state.headMotion) * (1 - Math.exp(-dt / 0.35));
  state.stability = clamp01(1 - state.headMotion * 1.35) * (0.6 + 0.4 * state.quality);
}

function initSurface(frame, auEff) {
  if (!state.surfaceInit) {
    state.surfaceAU = { ...(auEff || frame.au) };
    state.surfaceAsym = { ...(frame.asym || {}) };
    state.surfaceInit = true;
  }
}

function updateSurface(frame, dt, auEff) {
  const a = 1 - Math.exp(-dt / 1.8);
  const au = auEff || frame.au;
  for (const k of AU_KEYS) {
    const v = au[k] || 0;
    state.surfaceAU[k] = (state.surfaceAU[k] || 0) + (v - (state.surfaceAU[k] || 0)) * a;
  }
  for (const k of ASYM_KEYS) {
    const v = frame.asym?.[k] || 0;
    state.surfaceAsym[k] = (state.surfaceAsym[k] || 0) + (v - (state.surfaceAsym[k] || 0)) * a;
  }
}

function updateMetrics(frame, now, dt, res, auForMetrics) {
  const blinkRate = state.detector.blinkRate();
  // 修正头姿轴后，yaw 才是“转头”；同时纳入纵向视线偏移
  // EXT-C-04：扣除中心注视基线（视线归零校准），减少天生眼位/摄像头位置造成的偏移
  const gbx = state.gazeBaseline?.x || 0;
  const gby = state.gazeBaseline?.y || 0;
  const gx = Math.max(0, Math.abs(state.gaze.x - gbx) - 0.12) / 0.35;
  const gy = Math.max(0, Math.abs(state.gaze.y - gby) - 0.12) / 0.3;
  const yawA = Math.max(0, Math.abs(state.head.yaw || 0) - 15) / 30;
  const gazeAversion = clamp01(Math.max(gx, gy, yawA));
  const au = auForMetrics || frame.au;

  const stressT = computeStress({
    au,
    blinkRate,
    gazeAversion,
    headMotion: state.headMotion,
    stability: state.stability,
  });
  const arousalT = computeArousal({ au, emotionMax: state.liveDecode?.max || 0, blinkRate });
  const loadT = computeLoad({ au, gazeAversion, headMotion: state.headMotion });

  const k = Math.min(1, dt * 5);
  state.metrics.stress += (stressT - state.metrics.stress) * k;
  state.metrics.arousal += (arousalT - state.metrics.arousal) * k;
  state.metrics.load += (loadT - state.metrics.load) * k;
  state.metrics.blinkRate = blinkRate;
  state.metrics.gazeAversion = gazeAversion;

  const incongT = incongruenceBetween(state.liveDecode, state.surfaceDecoded, Math.min(1, res.maxActivation * 2));
  state.metrics.incongruence += (incongT - state.metrics.incongruence) * Math.min(1, dt * 3);
  state.metrics.congruence = (1 - state.metrics.incongruence) * 100;
  state.metrics.mask = state.metrics.incongruence * 100;

  const leakT = state.detector.currentLeak(now);
  state.metrics.leak += (leakT - state.metrics.leak) * Math.min(1, dt * 8);

  state.stats.dt += dt;
  state.stats.frames += 1;
  state.stats.stressSum += state.metrics.stress * dt;
  state.stats.leakSum += state.metrics.leak * dt;
  state.stats.congSum += state.metrics.congruence * dt;
  state.stats.maxLeak = Math.max(state.stats.maxLeak, state.metrics.leak);
}

/**
 * 记录一行逐帧原始数据。valid 标记该行类型：
 *   face       有效人脸帧（参与统计与均值）
 *   calibration 校准采样帧（正常会话结束校准时会被清空重置）
 *   no-face    无人脸/推理异常间隙（每 0.25s 记录一行占位，AU 全 0，quality=0）
 * 研究导出据此识别时间轴空洞，而不是把空洞误当成“脸部完全静止”。
 */
function recordRawFrame(now, frame, valid = 'face') {
  if (state.rawFrames.length >= LIMITS.rawFrames) {
    state.truncated.rawFrames = true;
    return;
  }
  const isFace = valid === 'face' || valid === 'calibration';
  const au = frame?.au || {};
  const auCopy = Object.create(null);
  for (const k of AU_KEYS) auCopy[k] = isFace ? (au[k] || 0) : 0;
  const head = valid === 'face' ? (state.head || {}) : (frame?.head || {});
  const gaze = valid === 'face' ? (state.gaze || {}) : (frame?.gaze || {});
  const ok = state.rawFrames.push({
    t: now,
    valid,
    au: auCopy,
    quality: isFace ? (frame?.quality ?? state.quality ?? 0) : 0,
    stability: valid === 'face' ? (state.stability ?? 0) : 0,
    yaw: isFace ? (head.yaw || 0) : 0,
    pitch: isFace ? (head.pitch || 0) : 0,
    roll: isFace ? (head.roll || 0) : 0,
    gazeX: isFace ? (gaze.x || 0) : 0,
    gazeY: isFace ? (gaze.y || 0) : 0,
    blink: isFace ? (frame?.eyesClosed || 0) : 0,
  });
  if (!ok) state.truncated.rawFrames = true;
}

function ingest(frame, now) {
  state.fpsFrames += 1;
  const dt = Math.min(0.2, Math.max(0.001, now - (state.lastIngestAt || now)));
  state.lastIngestAt = now;
  state.faceSeen = true;
  state.missingSince = 0;
  state.noFaceHandled = false;

  state.frameAU = frame.au;
  state.asym = frame.asym || {};
  state.gaze = frame.gaze || { x: 0, y: 0 };
  state.head = frame.head || { yaw: 0, pitch: 0, roll: 0 };
  state.quality = frame.quality == null ? 1 : frame.quality;
  // 近 5 秒真实峰值（包含未形成事件的缓慢变化）
  for (const k of AU_KEYS) {
    const v = frame.au[k] || 0;
    const cur = state.auPeak[k];
    if (!cur || now - cur.t > 5 || v >= cur.v) state.auPeak[k] = { v, t: now };
  }
  // 个体基线只用于情绪/指标解读；检测器内部使用原始 AU + 自身 Holt 基线
  const auEff = effectiveAU(frame.au);

  // 校准阶段：只采样，不产生事件
  if (state.calib.active) {
    if (state.quality > 0.45 && (frame.eyesClosed || 0) < 0.45) {
      state.calib.samples.push({ au: { ...frame.au }, quality: state.quality });
      if (state.calib.samples.length > 900) state.calib.samples.shift();
    }
    recordRawFrame(now, frame, 'calibration');
    state.liveDecode = decodeEmotions(auEff, state.asym);
    state.liveScores = valuesOf(state.liveDecode.rows);
    renderLive(now, dt);
    return;
  }

  updateStability(frame, now, dt);
  initSurface(frame, auEff);
  updateSurface(frame, dt, auEff);

  const res = state.detector.push({
    t: now,
    au: frame.au,
    eyesClosed: frame.eyesClosed || 0,
    stability: state.stability,
    quality: state.quality,
    context: { metrics: state.metrics, asym: state.asym },
  });

  for (const ev of res.events) {
    if (ev.type === 'macro') continue;
    if (ev.artifact === 'blink') {
      state.stats.artifacts += 1;
      state.stats.artifactCounts.blink += 1;
      continue;
    }
    groupEvent(ev, now);
  }

  state.liveActs = Object.create(null);
  for (const lv of res.live || []) state.liveActs[lv.au] = lv.activation;

  state.liveDecode = decodeEmotions(auEff, state.asym);
  state.liveScores = valuesOf(state.liveDecode.rows);
  for (let i = 0; i < state.inner.length; i++) state.inner[i] *= Math.exp(-dt / 6);
  // 泄漏强度不再只增不减：无新事件时缓慢回落，避免“峰值”永久停留
  state.leakStrength *= Math.exp(-dt / 8);

  if (now - state.lastSurfaceDecode > 0.25) {
    state.surfaceDecoded = decodeEmotions(state.surfaceAU, state.surfaceAsym);
    state.lastSurfaceDecode = now;
  }

  updateMetrics(frame, now, dt, res, auEff);

  // 引导观察：累积当前阶段数据
  if (state.probe.active && state.probe.current) {
    const p = state.probe.current;
    p.samples += 1;
    for (const k of AU_KEYS) p.auSum[k] = (p.auSum[k] || 0) + (auEff[k] || 0);
    p.stressSum += state.metrics.stress;
    p.loadSum += state.metrics.load;
    p.arousalSum += state.metrics.arousal;
    for (const r of state.liveDecode.rows) p.emoSum[r.key] = (p.emoSum[r.key] || 0) + r.score;
    p.maxLeak = Math.max(p.maxLeak, state.metrics.leak);
  }

  // 逐帧原始数据（研究导出用；valid='face' 标记有效人脸帧）
  recordRawFrame(now, frame, 'face');

  if (now - state.lastCurveAt > 0.15) {
    state.lastCurveAt = now;
    state.curve.push({ t: now, leak: state.metrics.leak, stress: state.metrics.stress });
    // PERF-18：不做逐点 shift（O(n)），超出上限后先容忍一个缓冲区间，再批量 splice 裁剪
    if (state.curve.length > LIMITS.curve) {
      state.truncated.curve = true;
      if (state.curve.length > LIMITS.curve + 80) {
        state.curve.splice(0, state.curve.length - LIMITS.curve);
      }
    }
  }

  if (now - state.lastThumbAt > 0.45) {
    state.lastThumbAt = now;
    captureThumb(now);
  }

  // 一段时间没有事件 → 回到"情绪平稳"的判读（仍有明显激活时先不急着下结论）
  if (state.reading && state.reading.leakKey !== 'neutral' && now - state.lastEventAt > 5 && state.metrics.leak < 22) {
    state.reading = buildReading({
      leakAU: {},
      leakEmotion: decodeEmotions({}),
      surfaceEmotion: state.surfaceDecoded,
      incongruence: 0,
      leakStrength: 0,
      metrics: state.metrics,
      quality: state.quality,
      stability: state.stability,
    });
    state.leakStrength = 0;
    state.leakEmotion = null;
    renderReading();
  } else if (!state.reading && now > 8 && now - state.lastEventAt > 4 && state.metrics.leak < 18) {
    state.reading = buildReading({
      leakAU: {},
      leakEmotion: decodeEmotions({}),
      surfaceEmotion: state.surfaceDecoded,
      incongruence: 0,
      leakStrength: 0,
      metrics: state.metrics,
      quality: state.quality,
      stability: state.stability,
    });
    renderReading();
  }

  renderLive(now, dt);
}

/* ============================================================
   事件分组 / 结算
   ============================================================ */
function groupEvent(ev, now) {
  let g = state.pendingGroups.find((x) => Math.abs(x.tStart - ev.tStart) < 0.32);
  if (!g) {
    g = {
      id: state.nextGroupId++,
      tStart: ev.tStart,
      tEnd: ev.tEnd,
      peakT: ev.peakT,
      peak: 0,
      aus: {},
      values: {},
      asym: {},
      metrics: null,
      artifacts: [],
      quality: 0,
      qN: 0,
      timer: 0,
    };
    state.pendingGroups.push(g);
  }
  g.tStart = Math.min(g.tStart, ev.tStart);
  g.tEnd = Math.max(g.tEnd, ev.tEnd);
  if (ev.activation > g.peak) {
    g.peak = ev.activation;
    g.peakT = ev.peakT;
    g.interval = ev.interval || null;
    g.uncertain = !!ev.uncertain;
    g.modelScore = ev.modelScore ?? null;
    if (ev.metrics) g.metrics = ev.metrics;
  }
  g.aus[ev.au] = Math.max(g.aus[ev.au] || 0, ev.activation);
  g.values[ev.au] = Math.max(g.values[ev.au] || 0, ev.value);
  const asymSrc = ev.asym || state.asym || {};
  for (const k of ASYM_KEYS) {
    const v = asymSrc[k] || 0;
    if (Math.abs(v) > Math.abs(g.asym[k] || 0)) g.asym[k] = v;
  }
  if (ev.artifact) g.artifacts.push(ev.artifact);
  g.quality += ev.quality;
  g.qN += 1;

  if (g.timer) clearTimeout(g.timer);
  g.timer = setTimeout(() => finalizeGroup(g.id), 420);
}

function finalizeGroup(id) {
  const idx = state.pendingGroups.findIndex((g) => g.id === id);
  if (idx < 0) return;
  const g = state.pendingGroups.splice(idx, 1)[0];
  if (g.timer) clearTimeout(g.timer);
  if (state.mode === 'idle') return;
  if (g.peak < 0.12) return;

  // 暂停期间允许已开始的 pending group 结算，但时间戳停在暂停点
  const now = state.paused ? (state.pauseAt - state.sessionStart) : perfNow() - state.sessionStart;
  const dur = Math.max(0.08, g.tEnd - g.tStart);
  const leakEmo = decodeEmotions(g.aus, g.asym);
  if (leakEmo.neutral && g.peak < 0.22) return;

  const surface = state.surfaceDecoded || decodeEmotions({});
  const incong = incongruenceBetween(leakEmo, surface, g.peak);
  const reading = buildReading({
    leakAU: g.aus,
    leakEmotion: leakEmo,
    surfaceEmotion: surface,
    incongruence: incong,
    leakStrength: g.peak,
    metrics: g.metrics || state.metrics,
    quality: g.qN ? g.quality / g.qN : state.quality,
    stability: state.stability,
  });

  const ev = {
    id: state.nextEventId++,
    groupId: g.id,
    tStart: g.tStart,
    tEnd: g.tEnd,
    peakT: g.peakT,
    t: now,
    dur,
    // detector 已在 ingest 过滤 macro；这里不再用合并时长重新造出 macro
    type: dur <= 0.5 ? 'micro' : 'subtle',
    aus: g.aus,
    values: g.values,
    asym: g.asym,
    peak: g.peak,
    interval: g.interval || null,
    uncertain: !!g.uncertain,
    modelScore: g.modelScore ?? null,
    rows: leakEmo.rows,
    emotion: leakEmo.top,
    neutral: leakEmo.neutral,
    surface,
    incongruence: incong,
    reading,
    confidence: reading.confidence,
    thumb: pickSnapshot(g.peakT),
    artifact: g.artifacts[0] || null,
    quality: g.qN ? g.quality / g.qN : state.quality,
  };

  state.events.push(ev);
  // EXT-A-08：仅在用户显式开启本地片段录制时，把当前内存缓冲（最近约 4 秒）关联到事件
  if (clipRecorder.active) {
    const blob = clipRecorder.snapshot(4);
    if (blob) state.clipClips.set(ev.id, blob);
  }

  if (state.probe.active && state.probe.current && !ev.artifact) {
    state.probe.current.events.push({
      t: g.tStart,
      emotion: ev.neutral ? null : ev.emotion.label,
      peak: ev.peak,
      dur: ev.dur,
    });
  }
  if (state.events.length > LIMITS.events) {
    state.events.splice(0, state.events.length - LIMITS.events);
    state.truncated.events = true;
  }

  if (!ev.artifact) {
    state.lastEventAt = now;
    state.leakAU = g.aus;
    state.leakEmotion = leakEmo.top;
    state.leakStrength = Math.max(state.leakStrength, g.peak);
    state.reading = reading;
    addInner(leakEmo.rows, g.peak);

    state.stats.events += 1;
    if (ev.type === 'micro') state.stats.micro += 1;
    else if (ev.type === 'subtle') state.stats.subtle += 1;
    if (!ev.neutral) {
      state.stats.emotionCounts[ev.emotion.label] = (state.stats.emotionCounts[ev.emotion.label] || 0) + 1;
      state.markers.push({ t: g.peakT, color: ev.emotion.color });
      if (state.markers.length > 200) state.markers.shift();
    }
    flashEvent(ev);
  } else {
    state.stats.artifacts += 1;
    if (state.stats.artifactCounts[ev.artifact] != null) {
      state.stats.artifactCounts[ev.artifact] += 1;
    }
  }

  appendEventChip(ev);
  updateEventCount();
  if (!ev.artifact) renderReading();
}

function addInner(rows, strength) {
  for (const r of rows) {
    const i = EMO_INDEX[r.key];
    if (i == null) continue;
    state.inner[i] = Math.max(state.inner[i], r.score * (0.55 + 0.45 * Math.min(1, strength * 1.6)));
  }
}

function pickSnapshot(t) {
  if (!state.snapshots.length) return null;
  let best = null;
  let bd = Infinity;
  for (const s of state.snapshots) {
    const d = Math.abs(s.t - t);
    if (d < bd) { bd = d; best = s; }
  }
  // 没有足够接近的快照时宁可不放图，避免把别的事件/会话截图配错
  return best && bd <= 1.5 ? best.url : null;
}

function updateEventCount() {
  const n = state.stats.events;
  const a = state.stats.artifacts;
  eventCount.textContent = a ? `${n} 个事件 · ${a} 伪迹` : `${n} 个事件`;
}

/* ============================================================
   缩略图 / 截屏
   ============================================================ */
const thumbCanvas = document.createElement('canvas');
thumbCanvas.width = 160;
thumbCanvas.height = 120;

function drawCover(ctx, src, sw, sh, dw, dh) {
  if (!sw || !sh) return;
  const scale = Math.max(dw / sw, dh / sh);
  const cw = dw / scale;
  const ch = dh / scale;
  ctx.drawImage(src, (sw - cw) / 2, (sh - ch) / 2, cw, ch, 0, 0, dw, dh);
}

let thumbPending = false;
function drawThumbTo(ctx) {
  ctx.clearRect(0, 0, 160, 120);
  ctx.fillStyle = '#05080f';
  ctx.fillRect(0, 0, 160, 120);
  if (state.mode === 'demo') {
    if (demoFace.width) drawCover(ctx, demoFace, demoFace.width, demoFace.height, 160, 120);
  } else if (video.videoWidth) {
    drawCover(ctx, video, video.videoWidth, video.videoHeight, 160, 120);
  }
}
function finishThumbBlob(blob, now, epoch) {
  thumbPending = false;
  if (!blob || (state.thumbEpoch || 0) !== epoch) return;
  const fr = new FileReader();
  fr.onload = () => {
    // 会话重置/清空期间完成的旧缩略图直接丢弃，避免串线
    if ((state.thumbEpoch || 0) !== epoch) return;
    state.snapshots.push({ t: now, url: fr.result });
    while (state.snapshots.length > LIMITS.snapshots) {
      state.snapshots.shift();
      state.truncated.snapshots = true;
    }
  };
  fr.onerror = () => {};
  fr.readAsDataURL(blob);
}
function captureThumb(now) {
  // PERF-10 / EXT-D-02：优先使用 OffscreenCanvas.convertToBlob（离屏异步编码）；
  // 不可用时回退 HTMLCanvasElement.toBlob，均避免主线程同步 JPEG 编码。
  if (thumbPending) return;
  const epoch = state.thumbEpoch || 0;
  try {
    thumbPending = true;
    if (typeof OffscreenCanvas !== 'undefined') {
      const off = new OffscreenCanvas(160, 120);
      const octx = off.getContext('2d');
      drawThumbTo(octx);
      off.convertToBlob({ type: 'image/jpeg', quality: 0.62 })
        .then((blob) => finishThumbBlob(blob, now, epoch))
        .catch(() => { thumbPending = false; });
      return;
    }
    const ctx = thumbCanvas.getContext('2d');
    drawThumbTo(ctx);
    thumbCanvas.toBlob((blob) => finishThumbBlob(blob, now, epoch), 'image/jpeg', 0.62);
  } catch {
    thumbPending = false;
  }
}

async function snapshot() {
  const active = state.mode === 'live' || state.mode === 'demo';
  if (!active) {
    toast('请先启动摄像头或演示模式', 'err');
    return;
  }
  try {
    const c = document.createElement('canvas');
    let ctx;
    if (state.mode === 'demo') {
      const w = demoFace.width || 1280;
      const h = demoFace.height || 720;
      c.width = w;
      c.height = h;
      ctx = c.getContext('2d');
      // 与屏幕一致：演示画面同样跟随镜像开关
      ctx.save();
      if (state.mirror) { ctx.translate(w, 0); ctx.scale(-1, 1); }
      ctx.drawImage(demoFace, 0, 0, w, h);
      ctx.restore();
    } else {
      // 截图与屏幕显示一致：先按 object-fit: cover 的取景比例裁剪视频帧，
      // 再把 overlay（按容器尺寸绘制）等比铺满同一裁剪区域，避免拉伸导致标签错位。
      const vw = video.videoWidth || 1280;
      const vh = video.videoHeight || 720;
      const wrap = overlayRect || videoWrap.getBoundingClientRect();
      let sw = vw;
      let sh = vh;
      if (overlay.width && wrap.width > 0 && wrap.height > 0) {
        const cover = Math.max(wrap.width / vw, wrap.height / vh);
        sw = Math.min(vw, wrap.width / cover);
        sh = Math.min(vh, wrap.height / cover);
      }
      const cw = Math.max(1, Math.round(sw));
      const ch = Math.max(1, Math.round(sh));
      c.width = cw;
      c.height = ch;
      ctx = c.getContext('2d');
      const sx = (vw - sw) / 2;
      const sy = (vh - sh) / 2;
      ctx.save();
      if (state.mirror) { ctx.translate(cw, 0); ctx.scale(-1, 1); }
      if (video.readyState >= 2 && vw > 0 && vh > 0) {
        ctx.drawImage(video, sx, sy, sw, sh, 0, 0, cw, ch);
      }
      ctx.restore();
      if (overlay.width && overlay.height) ctx.drawImage(overlay, 0, 0, cw, ch);
    }
    const blob = await new Promise((resolve) => c.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('浏览器未能生成截图数据');
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `microx-frame-${fmtDateTime()}.png`;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    toast('当前画面已保存');
  } catch (err) {
    console.error('[MICRO-X] 截图失败', err);
    toast(`截图失败：${err?.message || '未知错误'}`, 'err');
  }
}

/* ============================================================
   渲染
   ============================================================ */
function mixedScores() {
  return EMOTIONS.map((e, i) => clamp01(Math.max(state.inner[i], (state.liveScores[i] || 0) * 0.95)));
}

function renderLive(now, dt) {
  if (now - state.lastRender < 0.085) return;
  state.lastRender = now;
  const dtRadar = state.lastRadarAt ? Math.min(0.5, Math.max(0.016, now - state.lastRadarAt)) : 0.085;
  state.lastRadarAt = now;

  mFps.textContent = String(Math.round(state.fps));
  mTime.textContent = state.calib.active ? '--:--' : fmtClock(now);
  mFace.textContent = state.faceSeen ? (state.quality < 0.35 ? '信号弱' : '已锁定') : '--';

  const met = state.metrics;
  hudLeak.textContent = String(Math.round(met.leak));
  hudLeakBar.style.width = `${clamp01(met.leak / 100) * 100}%`;
  hudStress.textContent = String(Math.round(met.stress));
  hudStressBar.style.width = `${clamp01(met.stress / 100) * 100}%`;
  hudCong.textContent = met.congruence == null ? '--' : String(Math.round(met.congruence));
  hudCongBar.style.width = `${clamp01(met.congruence / 100) * 100}%`;

  maskVal.textContent = `${Math.round(met.mask)}%`;
  maskBar.style.width = `${clamp01(met.mask / 100) * 100}%`;
  arousalVal.textContent = `${Math.round(met.arousal)}%`;
  arousalBar.style.width = `${clamp01(met.arousal / 100) * 100}%`;
  loadVal.textContent = `${Math.round(met.load)}%`;
  loadBar.style.width = `${clamp01(met.load / 100) * 100}%`;

  if (state.leakStrength > 0.1) {
    innerIntensity.textContent = `峰值 ${Math.round(state.leakStrength * 100)}`;
  } else {
    innerIntensity.textContent = '无显著泄漏';
  }

  // 表层
  if (state.surfaceDecoded) {
    const top = state.surfaceDecoded.top;
    surfaceEmo.textContent = top.label;
    surfaceEmo.style.color = state.surfaceDecoded.neutral ? '#c3d1e8' : top.color;
    surfaceSub.textContent = state.surfaceDecoded.neutral ? '慢速基线 · 接近中性' : `慢速基线 · 强度 ${Math.round(top.score * 100)}`;
  }

  const scores = mixedScores();
  const surfaceScores = valuesOf(state.surfaceDecoded?.rows);

  // 情绪列表
  let topIdx = 0;
  for (let i = 1; i < scores.length; i++) if (scores[i] > scores[topIdx]) topIdx = i;
  EMOTIONS.forEach((e, i) => {
    const el = emoEls[e.key];
    const v = scores[i];
    el.bar.style.width = `${clamp01(v) * 100}%`;
    el.val.textContent = String(Math.round(v * 100));
    el.row.classList.toggle('top', i === topIdx && v > 0.12);
  });

  radar.draw(scores, surfaceScores, dtRadar);

  // AU 面板
  updateAUGrid(now);

  if (now - (state.lastCurveDraw || 0) > 0.45) {
    state.lastCurveDraw = now;
    curve.draw(state.curve, state.markers.slice(-60), now);
  }
}

function updateAUGrid(now) {
  const peakWindow = now - 5;
  for (const def of AU_DEFS) {
    const el = auEls[def.key];
    const v = state.frameAU[def.key] || 0;
    // 近 5 秒峰值：优先用每帧记录的真实峰值，再叠加检测器事件峰值
    let peak = v;
    const tracked = state.auPeak[def.key];
    if (tracked && now - tracked.t <= 5) peak = Math.max(peak, tracked.v);
    for (const ev of state.detector.recentEvents) {
      if (ev.tEnd < peakWindow) continue;
      if (ev.au !== def.key) continue;
      peak = Math.max(peak, ev.value);
    }
    const act = state.liveActs[def.key] || 0;
    el.bar.style.width = `${clamp01(v) * 100}%`;
    el.val.textContent = v.toFixed(2);
    el.peak.style.left = `${clamp01(peak) * 100}%`;
    el.root.classList.toggle('has-peak', peak > 0.16);
    el.root.classList.toggle('hot', act > 0.1 || v > 0.55);
  }
}

function renderReading() {
  const r = state.reading;
  if (!r) return;
  innerBlock.dataset.tone = r.tone || 'neutral';
  const label = r.tone === 'neutral' ? '平稳' : state.leakEmotion?.label || EMOTION_MAP[r.leakKey]?.label || '—';
  innerEmo.textContent = label;
  innerEmo.style.color = '';
  narrative.innerHTML = `<b>${esc(r.title)}</b>　${esc(r.body)}`;
  const chips = [];
  if (r.evidence) chips.push(`<span class="chip au">${esc(r.evidence)}</span>`);
  for (const t of r.tags || []) chips.push(`<span class="chip">${esc(t)}</span>`);
  readChips.innerHTML = chips.join('');
  if (r.tendency) {
    tendency.hidden = false;
    tendency.querySelector('b').textContent = r.tendency;
  } else {
    tendency.hidden = true;
  }
  confTag.textContent = formatConfidence(r.confidence);
}

/** 证据充分度展示：0 表示无泄漏证据，不再显示为“25% 置信度” */
function formatConfidence(c) {
  const v = Number(c) || 0;
  return v > 0 ? `证据充分度 ${Math.round(v * 100)}%` : '证据不足';
}

/* ============================================================
   事件卡片 / 弹窗
   ============================================================ */
function appendEventChip(ev) {
  const hint = eventList.querySelector('.empty-hint');
  if (hint) hint.remove();

  const chip = document.createElement('button');
  chip.className = `event-chip${ev.artifact ? ' artifact' : ''}`;
  chip.style.setProperty('--ec', ev.emotion.color);
  chip.dataset.id = String(ev.id);
  const kindLabel = ev.type === 'micro' ? 'MICRO' : ev.type === 'subtle' ? 'SUBTLE' : 'MACRO';
  const aus = Object.entries(ev.aus)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([k, v]) => `<span>${esc(k)} ${(v * 100).toFixed(0)}</span>`)
    .join('');
  chip.innerHTML = `
    <div class="ev-head">
      <span class="ev-emo">${esc(ev.neutral ? '未定' : ev.emotion.label)}</span>
      <span class="ev-kind ${ev.type}">${kindLabel}</span>
    </div>
    <div class="ev-meta"><span>${fmtClock(ev.tStart)}</span><span><b>${fmtMs(ev.dur)}</b></span><span>峰值 ${(ev.peak * 100).toFixed(0)}</span></div>
    <div class="ev-aus">${aus}</div>
    ${ev.thumb ? `<div class="ev-thumb"><img src="${ev.thumb}" alt=""></div>` : ''}
    <span class="ev-conf">${Math.round(ev.confidence * 100)}%</span>`;
  chip.addEventListener('click', () => openEvent(ev.id));
  eventList.prepend(chip);
  // 新事件在列表最左侧；确保它可见（即使之前滚动到中间）
  if (eventList.scrollLeft > 4) eventList.scrollLeft = 0;

  // 限制卡片数量，避免 DOM 无限增长
  while (eventList.querySelectorAll('.event-chip').length > LIMITS.chips) {
    eventList.lastElementChild?.remove();
  }
}

function flashEvent(ev) {
  const pills = videoWrap.querySelectorAll('.flash-pill');
  if (pills.length >= 3) pills[0].remove();

  const el = document.createElement('div');
  el.className = 'flash-pill';
  el.style.setProperty('--flash', ev.emotion.color);
  el.innerHTML = `<span class="f-dot"></span>${esc(ev.emotion.label)}<b>+${(ev.peak * 100).toFixed(0)}</b><em>${fmtMs(ev.dur)}</em>`;
  videoWrap.append(el);
  setTimeout(() => {
    el.classList.add('out');
    setTimeout(() => el.remove(), 430);
  }, 1600);

  innerPulse.classList.add('beat');
  setTimeout(() => innerPulse.classList.remove('beat'), 650);
}

function openEvent(id) {
  const ev = state.events.find((e) => e.id === id);
  if (!ev) {
    toast('该事件已从缓存中移除，无法查看详情', 'err');
    return;
  }

  const aus = Object.entries(ev.aus).sort((a, b) => b[1] - a[1]).slice(0, 7);
  const auName = (k) => AU_DEFS.find((d) => d.key === k)?.name || '';
  const auBars = aus
    .map(([k, v]) => `
      <div class="detail-au">
        <span class="k">${esc(k)}</span>
        <span class="track"><i style="width:${Math.min(100, v * 100)}%"></i></span>
        <span class="v">${v.toFixed(2)}</span>
      </div>`)
    .join('');

  const emoBars = (ev.rows || [])
    .filter((r) => r.score > 0.04)
    .slice(0, 5)
    .map((r) => `
      <div class="detail-au">
        <span class="k" style="width:auto;color:${r.color}">${esc(r.label)}</span>
        <span class="track"><i style="width:${Math.min(100, r.score * 120)}%;background:${r.color}"></i></span>
        <span class="v">${Math.round(r.score * 100)}</span>
      </div>`)
    .join('') || '<p class="ev-caveat">未匹配到明确的情绪原型。</p>';

  const kindLabel = ev.type === 'micro' ? '微表情' : ev.type === 'subtle' ? '细微表情' : '宏观表情';
  const artifactLabel = ev.artifact
    ? { blink: '眨眼伪迹', motion: '头部运动', quality: '画质不足', oral: '口部运动（疑似说话/咀嚼）' }[ev.artifact] || '伪迹'
    : null;
  const ann = state.annotations?.[ev.id] || null;

  eventBody.innerHTML = `
    <div class="ev-detail-top">
      <span class="tag">EVENT #${ev.id}</span>
      <span class="time">${fmtClock(ev.tStart)} · ${kindLabel} · ${fmtMs(ev.dur)}</span>
      ${artifactLabel ? `<span class="tag" style="color:var(--amber);border-color:rgba(255,180,84,.3)">${artifactLabel}</span>` : ''}
    </div>
    <div class="ev-detail-title" style="--ec:${ev.emotion.color}">
      <b>${esc(ev.neutral ? '未定' : ev.emotion.label)}</b>
      <span>峰值激活 ${Math.round(ev.peak * 100)} · 判读证据充分度 ${ev.confidence > 0 ? `${Math.round(ev.confidence * 100)}%` : '不足'}</span>
    </div>
    <div class="ev-detail-grid">
      <div class="ev-detail-panel">
        <h3>AU 组合 · ACTION UNITS</h3>
        <div class="detail-aus">${auBars}</div>
        <div class="detail-meta">
          ${aus.map(([k]) => `<span class="chip au">${esc(k)} ${esc(auName(k))}</span>`).join('')}
        </div>
      </div>
      <div class="ev-detail-panel">
        <h3>情绪原型匹配</h3>
        <div class="detail-aus">${emoBars}</div>
        ${ev.thumb ? `<img class="ev-thumb-lg" style="margin-top:10px" src="${ev.thumb}" alt="事件画面">` : ''}
      </div>
    </div>
    <div class="ev-detail-panel" style="margin-top:14px">
      <h3>判读</h3>
      <div class="ev-detail-title" style="margin-bottom:4px"><b style="font-size:19px;--ec:${ev.emotion.color}">${esc(ev.reading.title)}</b></div>
      <p class="ev-narrative">${esc(ev.reading.body)}</p>
      <div class="detail-meta">
        <span class="chip">表层：${esc(ev.surface?.top?.label || '平静')}</span>
        <span class="chip warn" title="事件 AU 组合与 1.8 秒表层表情的不一致程度（不等同于说谎）">事件掩饰指数 ${Math.round(ev.incongruence * 100)}%</span>
        ${(ev.reading.tags || []).map((t) => `<span class="chip">${esc(t)}</span>`).join('')}
      </div>
      ${ev.reading.tendency ? `<div class="tendency" style="display:flex"><span>行为倾向</span><b>${esc(ev.reading.tendency)}</b></div>` : ''}
    </div>
    <p class="ev-caveat">单次微表情只能说明"出现了某种快速面部动作"，不能唯一推出情绪，更不能用于判断说谎。请结合语境与多次观察。</p>
    <div class="ev-annotate" data-ann-id="${ev.id}">
      <span>事件标注：</span>
      ${[['true', '真'], ['false', '假'], ['unsure', '不确定']].map(([k, label]) => `<button class="mini-btn${ann?.label === k ? ' is-on' : ''}" type="button" data-ann="${k}">${label}</button>`).join('')}
      <input type="text" class="ann-note" maxlength="120" placeholder="备注（可选，存本机）" value="${esc(ann?.note || '')}" />
    </div>
    ${state.clipClips?.has?.(ev.id) ? `<div style="margin-top:8px"><button class="mini-btn" type="button" data-clip-id="${ev.id}">保存事件附近片段（约 4 秒，本地生成）</button><span class="help-note" style="margin-left:8px">片段仅保存在内存，关闭/清除后消失</span></div>` : ''}`;

  if (!eventDialog.open) eventDialog.showModal();
}

/* ============================================================
   摄像头画面叠加层
   ============================================================ */
let overlayRect = null;
function refreshOverlayRect() {
  const r = videoWrap.getBoundingClientRect();
  overlayRect = { width: r.width, height: r.height };
}
if (typeof ResizeObserver !== 'undefined') {
  new ResizeObserver(refreshOverlayRect).observe(videoWrap);
}

function overlayCtx() {
  // 缓存尺寸：避免 60fps 每帧强制 layout；由 ResizeObserver / resize 失效
  if (!overlayRect) refreshOverlayRect();
  const rect = overlayRect;
  const dpr = dprCap();
  if (overlay.width !== Math.round(rect.width * dpr) || overlay.height !== Math.round(rect.height * dpr)) {
    overlay.width = Math.round(rect.width * dpr);
    overlay.height = Math.round(rect.height * dpr);
  }
  const ctx = overlay.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, rect.width, rect.height);
  return { ctx, w: rect.width, h: rect.height };
}

function drawConnections(ctx, lm, connections, sx, sy, color, width) {
  if (!connections) return;
  ctx.beginPath();
  for (const c of connections) {
    const a = lm[c.start];
    const b = lm[c.end];
    if (!a || !b) continue;
    ctx.moveTo(sx(a.x), sy(a.y));
    ctx.lineTo(sx(b.x), sy(b.y));
  }
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.stroke();
}

function drawNoFace() {
  const { ctx, w, h } = overlayCtx();
  ctx.save();
  ctx.font = '600 12px "PingFang SC", "Microsoft YaHei", sans-serif';
  ctx.fillStyle = 'rgba(255,180,84,0.85)';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('未检测到人脸 · 请正对镜头', w / 2, h / 2);
  ctx.restore();
}

function drawOverlay(lm, frame, now) {
  const { ctx, w, h } = overlayCtx();
  if (!lm || !state.engine) return;

  const vw = video.videoWidth || 1280;
  const vh = video.videoHeight || 720;
  const scale = Math.max(w / vw, h / vh);
  const dw = vw * scale;
  const dh = vh * scale;
  const ox = (w - dw) / 2;
  const oy = (h - dh) / 2;
  const px = (x) => ox + x * dw;
  const sx = (x) => (state.mirror ? w - px(x) : px(x));
  const sy = (y) => oy + y * dh;

  const FL = FaceLandmarker;
  const groups = [
    [FL.FACE_LANDMARKS_FACE_OVAL, 'rgba(53,230,208,0.38)', 1.1],
    [FL.FACE_LANDMARKS_LEFT_EYEBROW, 'rgba(53,230,208,0.5)', 1],
    [FL.FACE_LANDMARKS_RIGHT_EYEBROW, 'rgba(53,230,208,0.5)', 1],
    [FL.FACE_LANDMARKS_LEFT_EYE, 'rgba(120,245,232,0.55)', 1],
    [FL.FACE_LANDMARKS_RIGHT_EYE, 'rgba(120,245,232,0.55)', 1],
    [FL.FACE_LANDMARKS_LIPS, 'rgba(120,245,232,0.45)', 1],
  ];

  // PERF-02：面部网格每帧数百条线，去掉 shadowBlur（低端设备最大开销之一），
  // 连接线用稍高不透明度保持可见性；只对少量活跃热区保留轻微发光。
  ctx.save();
  ctx.lineCap = 'round';
  for (const [conns, color, lw] of groups) {
    drawConnections(ctx, lm, conns, sx, sy, color, lw);
  }
  ctx.restore();

  // 瞳孔
  const irisSets = [FL.FACE_LANDMARKS_LEFT_IRIS, FL.FACE_LANDMARKS_RIGHT_IRIS];
  for (const set of irisSets) {
    if (!set) continue;
    for (const c of set) {
      const p = lm[c.start];
      if (!p) continue;
      ctx.beginPath();
      ctx.arc(sx(p.x), sy(p.y), 1.2, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(130,250,240,0.55)';
      ctx.fill();
    }
  }

  // 活跃 AU 热区
  const ranked = AU_DEFS
    .map((d) => ({
      def: d,
      v: frame.au[d.key] || 0,
      act: state.liveActs[d.key] || 0,
      delta: (frame.au[d.key] || 0) - (state.surfaceAU[d.key] || 0),
    }))
    .filter((x) => x.act > 0.1 && x.v > 0.15)
    .sort((a, b) => b.delta - a.delta)
    .slice(0, 3);

  const toneColor = state.reading?.tone && EMOTION_MAP[state.reading.tone]
    ? EMOTION_MAP[state.reading.tone].color
    : '#35e6d0';

  for (const item of ranked) {
    const anchors = item.def.anchors.map((i) => lm[i]).filter(Boolean);
    if (!anchors.length) continue;
    const inten = clamp01(Math.max(item.v, item.act));
    const r = 10 + inten * 12;

    // 所有锚点都画热区（成对 AU 不再只亮一侧）
    for (const anchor of anchors) {
      const ax = sx(anchor.x);
      const ay = sy(anchor.y);
      ctx.save();
      ctx.beginPath();
      ctx.arc(ax, ay, r, 0, Math.PI * 2);
      ctx.strokeStyle = toneColor;
      ctx.globalAlpha = 0.8;
      ctx.lineWidth = 1.6;
      ctx.shadowColor = toneColor;
      ctx.shadowBlur = anchors.length > 2 ? 4 : 8;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(ax, ay, 2, 0, Math.PI * 2);
      ctx.fillStyle = toneColor;
      ctx.fill();
      ctx.restore();
    }

    // 标签只画一次，放在第一个锚点旁边
    const anchor = anchors[0];
    const x = sx(anchor.x);
    const y = sy(anchor.y);
    const label = `${item.def.key} ${item.def.name} ${Math.round(item.v * 100)}`;
    ctx.font = '9.5px "Cascadia Code", Consolas, monospace';
    const tw = ctx.measureText(label).width;
    const bw = tw + 14;
    let bx = x + r + 6;
    let by = y - 10;
    if (bx + bw > w - 8) bx = x - r - 6 - bw;
    if (bx < 8) bx = 8;
    if (by < 8) by = 8;

    ctx.beginPath();
    roundRect(ctx, bx, by, bw, 18, 4);
    ctx.fillStyle = 'rgba(4,10,17,0.82)';
    ctx.fill();
    ctx.strokeStyle = toneColor + '88';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = toneColor;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.fillText(label, bx + 7, by + 9.5);
  }
}

function roundRect(ctx, x, y, w, h, r) {
  const rr = Math.min(r, h / 2, w / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

/* ============================================================
   重置
   ============================================================ */
function clearEventStream() {
  clearPendingGroups();
  state.detector.recentEvents = [];
  state.events = [];
  state.markers = [];
  state.thumbEpoch = (state.thumbEpoch || 0) + 1;
  state.snapshots = [];
  state.reading = null;
  state.leakAU = {};
  state.leakEmotion = null;
  state.leakStrength = 0;
  state.lastEventAt = 0;
  state.inner = new Array(EMOTIONS.length).fill(0);
  state.stats.events = 0;
  state.stats.micro = 0;
  state.stats.subtle = 0;
  state.stats.artifacts = 0;
  state.stats.emotionCounts = {};
  state.stats.maxLeak = 0;

  eventList.innerHTML = EMPTY_HINT;
  eventCount.textContent = '0 个事件';
  videoWrap.querySelectorAll('.flash-pill').forEach((p) => p.remove());
  innerBlock.dataset.tone = 'neutral';
  innerEmo.textContent = '—';
  innerIntensity.textContent = '无显著泄漏';
  narrative.textContent = '系统正在等待第一个可用的面部信号。检测开始后，这里会显示对当下心理状态的推断。';
  readChips.innerHTML = '';
  tendency.hidden = true;
  confTag.textContent = '置信度 --';
  radar.draw(new Array(EMOTIONS.length).fill(0), valuesOf(state.surfaceDecoded?.rows));
  toast('事件流已清空');
}

function resetSession() {
  nextSessionToken();
  cancelCalibration(false);
  cancelProbe(false);
  state.calibration = null;
  state.calib = { active: false, start: 0, duration: 8, samples: [], tick: 0 };
  state.probe = { active: false, index: -1, start: 0, duration: 0, current: null, results: [], tick: 0, timer: 0 };
  state.detector.reset();
  resetAnalysisData({ resetClock: true, clearUI: true });
  state.demoSource?.reset?.();
  // 暂停中重置时同步暂停起点，避免恢复时 sessionStart 被加到未来
  if (state.paused) state.pauseAt = perfNow();
  toast('会话已重置');
  if (state.mode === 'live' && state.running) startCalibration({ auto: true });
}

/* ============================================================
   事件绑定
   ============================================================ */
buildAUGrid();
buildEmotionList();
radar.draw();
curve.draw([], [], 0);
setStatus('idle', '系统待机');
// 模型按需加载：只有用户点击“启动摄像头”时才加载 23MB 运行时；
// 演示模式/算法自检不需要模型。

btnStart.addEventListener('click', () => {
  if (state.mode === 'idle') startLive();
  else if (state.paused) togglePause();
  else stopSession();
});

btnDemo.addEventListener('click', () => {
  if (state.mode === 'demo') stopSession();
  else startDemo();
});

$('#btnEmptyStart').addEventListener('click', startLive);
$('#btnEmptyDemo').addEventListener('click', startDemo);

btnMirror.addEventListener('click', () => {
  state.mirror = !state.mirror;
  video.classList.toggle('mirrored', state.mirror);
  demoFace.classList.toggle('mirrored', state.mirror);
  btnMirror.classList.toggle('is-on', state.mirror);
});
video.classList.toggle('mirrored', state.mirror);
demoFace.classList.toggle('mirrored', state.mirror);

btnSnap.addEventListener('click', snapshot);
btnReport.addEventListener('click', openReport);
btnReset.addEventListener('click', resetSession);
btnClear.addEventListener('click', clearEventStream);
btnHelp.addEventListener('click', () => { if (!helpDialog.open) helpDialog.showModal(); });
for (const dlg of [eventDialog, reportDialog, probeDialog, helpDialog, consentDialog, reviewDialog]) {
  dlg?.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
}

btnCalib.addEventListener('click', () => {
  if (state.mode !== 'live' || !state.running) {
    toast('校准需要先启动摄像头', 'err');
    return;
  }
  startCalibration();
});
btnSkipCalib.addEventListener('click', () => finishCalibration(true));

btnProbe.addEventListener('click', () => {
  if (state.probe.active) stopProbeAndShow();
  else startProbe();
});
btnProbeNext.addEventListener('click', () => advanceProbe(true));
btnProbeStop.addEventListener('click', () => stopProbeAndShow());

probeBody.addEventListener('click', (e) => {
  if (e.target.closest('[data-probe-close]')) {
    probeDialog.close();
  } else if (e.target.closest('[data-probe-again]')) {
    probeDialog.close();
    setTimeout(startProbe, 320);
  }
});

btnSelfTest.addEventListener('click', () => {
  const result = runSelfTest();
  selfTestOut.hidden = false;
  selfTestOut.textContent = result.text;
  selfTestOut.style.color = result.pass ? '#9fe9df' : '#ffb0b8';
});

camSelect.addEventListener('change', async () => {
  if (state.mode !== 'live' || state.busy) return;
  const token = nextSessionToken();
  state.busy = true;
  try {
    cancelCalibration(false);
    cancelProbe(false);
    const requestedCam = camSelect.value || '';
    const stream = await openCamera(requestedCam || undefined, state.facingMode || 'user');
    if (!isCurrentSession(token)) {
      stopStream(stream);
      return;
    }
    const actualCam = stream.getVideoTracks()[0]?.getSettings?.().deviceId || '';
    if (requestedCam && actualCam && actualCam !== requestedCam) {
      const exists = [...camSelect.options].some((o) => o.value === actualCam);
      camSelect.value = exists ? actualCam : '';
      toast('所选摄像头不可用，已回退到其他设备', 'err');
    }
    if (state.stream) state.stream.getTracks().forEach((t) => t.stop());
    state.stream = stream;
    video.srcObject = stream;
    video.classList.add('ready');
    try { await video.play(); } catch {}
    if (!isCurrentSession(token)) {
      stopStream(stream);
      return;
    }
    state.lastVideoTime = -1;
    state.lastIngestAt = 0;
    state.detector.reset();
    // 暂停中切换时 startCalibration 会直接返回，必须恢复旧校准
    if (state.calibration) state.detector.applyCalibration(state.calibration);
    state.surfaceInit = false;
    state.surfaceDecoded = null;
    state.noFaceHandled = false;
    state.missingSince = 0;
    const track = stream.getVideoTracks()[0];
    track?.addEventListener?.('ended', () => {
      if (!isCurrentSession(token) || state.stream !== stream) return;
      toast('摄像头已断开或被系统回收，分析已停止', 'err');
      stopSession();
    });
    updateCaptureInfo(track);
    sourceTag.textContent = (track?.label || 'CAMERA').slice(0, 26).toUpperCase();
    toast('摄像头已切换，请重新校准');
    startCalibration({ auto: true });
  } catch (err) {
    if (!isCurrentSession(token)) return;
    console.error('[MICRO-X] 切换摄像头失败', err);
    toast('摄像头切换失败，请重试', 'err');
  } finally {
    state.busy = false;
  }
});

navigator.mediaDevices?.addEventListener?.('devicechange', () => { refreshCameraList(); });

sens.addEventListener('input', () => {
  state.sensitivity = Number(sens.value);
  state.detector.setSensitivity(state.sensitivity);
  sensVal.textContent = `${state.sensitivity.toFixed(2)}×`;
  // 手动拖动灵敏度后进入“自定义”预设（EXT-E-05），报告/导出会记录
  state.preset = 'custom';
  if (presetSelect) presetSelect.value = 'custom';
});

reportBody.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-export]');
  if (!btn) return;
  if (btn.dataset.export === 'json') exportJSON();
  else if (btn.dataset.export === 'csv') exportCSV();
  else if (btn.dataset.export === 'raw') exportRawCSV();
  else if (btn.dataset.export === 'print') window.print();
});

document.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.repeat) return;
  if (document.querySelector('dialog[open]')) return;
  if (e.target?.closest?.('input, select, textarea, [contenteditable="true"]')) return;
  if (e.code === 'Space') {
    e.preventDefault();
    if (state.mode === 'idle') startLive();
    else togglePause();
  } else if (e.key === 'm' || e.key === 'M') {
    btnMirror.click();
  } else if (e.key === 's' || e.key === 'S') {
    snapshot();
  } else if (e.key === 'e' || e.key === 'E') {
    openReport();
  } else if (e.key === 'd' || e.key === 'D') {
    btnDemo.click();
  }
});

function disposeEngine() {
  try { state.engine?.close?.(); } catch {}
  state.engine = null;
  state.enginePromise = null;
}

window.addEventListener('beforeunload', () => {
  stopMediaOnly();
  disposeEngine();
});

window.addEventListener('pagehide', () => {
  stopMediaOnly();
  disposeEngine();
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    if (state.running && !state.paused && !state.hiddenAt) state.hiddenAt = perfNow();
    return;
  }
  if (!state.hiddenAt) return;
  const away = perfNow() - state.hiddenAt;
  state.hiddenAt = 0;
  if (!state.running || state.paused) return;
  // 后台时间不计入“分析时长”，并重置帧/包络，避免恢复时产生跨时间跳跃
  state.sessionStart += away;
  state.lastIngestAt = 0;
  state.lastVideoTime = -1;
  state.lastTick = 0;
  state.detector.reset();
  if (state.calibration) state.detector.applyCalibration(state.calibration);
  if (state.mode === 'demo') state.demoSource?.reset?.();
});

window.addEventListener('resize', () => {
  refreshOverlayRect();
  if (state.mode === 'demo' && state.frameAU) {
    drawDemoFace(demoFace, {
      t: 0,
      au: state.frameAU,
      asym: state.asym,
      gaze: state.gaze,
      head: state.head,
      eyesClosed: 0,
    });
  }
});

/* 展厅 / 调试：index.html?demo=1 自动进入演示模式 */
if (new URLSearchParams(location.search).has('demo')) {
  setTimeout(startDemo, 200);
}

/* ============================================================
   使用同意 / 无障碍 / 预设 / 本地存储 / 回放 / 紧急清除 / 诊断包
   （EXT-G-01/05、EXT-F-03、EXT-E-05、EXT-A-02/03/09、EXT-D-09）
   ============================================================ */
const URL_PARAMS = new URLSearchParams(location.search);
const CONSENT_KEY = 'microx_consent_v1';

function consentGranted() {
  if (URL_PARAMS.get('accept') === '1') return true;
  try { return localStorage.getItem(CONSENT_KEY) === 'accepted'; } catch { return false; }
}
function ensureConsent() {
  if (consentGranted()) return true;
  if (consentDialog && !consentDialog.open) { try { consentDialog.showModal(); } catch {} }
  toast('请先阅读并确认使用边界', 'err');
  return false;
}
btnConsentAccept?.addEventListener('click', () => {
  try { localStorage.setItem(CONSENT_KEY, 'accepted'); } catch {}
  consentDialog?.close();
  toast('已确认使用边界');
});
btnConsentDecline?.addEventListener('click', () => {
  try { localStorage.setItem(CONSENT_KEY, 'declined'); } catch {}
  consentDialog?.close();
  toast('未同意使用边界：已禁用摄像头与演示分析', 'err');
});
function initConsent() {
  if (URL_PARAMS.get('decline') === '1') {
    try { localStorage.setItem(CONSENT_KEY, 'declined'); } catch {}
  }
  if (!consentGranted()) setTimeout(() => ensureConsent(), 120);
}

// ---- 大字 / 高对比模式（EXT-F-03） ----
const A11Y_KEY = 'microx_a11y';
const A11Y_MODES = ['', 'large', 'contrast'];
const A11Y_LABELS = { '': '标准', large: '大字', contrast: '高对比' };
let a11yMode = '';
function applyA11y(mode) {
  a11yMode = A11Y_MODES.includes(mode) ? mode : '';
  if (a11yMode) document.documentElement.dataset.a11y = a11yMode;
  else delete document.documentElement.dataset.a11y;
  try { localStorage.setItem(A11Y_KEY, a11yMode); } catch {}
  if (btnA11y) {
    btnA11y.title = `显示模式：${A11Y_LABELS[a11yMode]}（点击切换 标准/大字/高对比）`;
    btnA11y.classList.toggle('is-on', !!a11yMode);
  }
}
btnA11y?.addEventListener('click', () => {
  const next = A11Y_MODES[(A11Y_MODES.indexOf(a11yMode) + 1) % A11Y_MODES.length];
  applyA11y(next);
  toast(`显示模式：${A11Y_LABELS[next]}`);
});
function initA11y() {
  let saved = '';
  try { saved = localStorage.getItem(A11Y_KEY) || ''; } catch {}
  applyA11y(saved);
}

// ---- 检测预设（EXT-E-05） ----
const PRESET_SENS = { balanced: 1.0, high: 1.5, low: 0.75, research: 1.0 };
function applyPreset(name, { silent = false } = {}) {
  state.preset = Object.prototype.hasOwnProperty.call(PRESET_SENS, name) ? name : 'balanced';
  if (presetSelect) presetSelect.value = state.preset;
  const v = PRESET_SENS[state.preset];
  if (v != null) {
    sens.value = String(v);
    state.sensitivity = v;
    state.detector.setSensitivity(v);
    sensVal.textContent = `${v.toFixed(2)}×`;
  }
  if (!silent) toast(`已切换预设：${presetSelect?.selectedOptions?.[0]?.textContent || state.preset}`);
}
presetSelect?.addEventListener('change', () => applyPreset(presetSelect.value));

// ---- 本地档案 / 会话持久化（IndexedDB） ----
let profilesCache = [];
let sessionsCache = [];

async function ensureDefaultProfile() {
  let p = profilesCache.find((x) => x.id === 'default');
  if (!p) {
    p = { id: 'default', name: '默认档案', createdAt: new Date().toISOString(), calibration: null };
    profilesCache.push(p);
    await saveProfile(p);
  }
  return p;
}
function renderProfileOptions() {
  if (!profileSelect) return;
  profileSelect.innerHTML = profilesCache
    .map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`)
    .join('');
  profileSelect.value = state.profileId;
}
async function refreshSavedSessions() {
  if (!savedSessionsEl) return;
  try { sessionsCache = await listSessions(state.profileId); } catch { sessionsCache = []; }
  const opts = sessionsCache.map((s) => `<option value="${esc(s.id)}">${esc(s.name)} · ${esc(new Date(s.savedAt).toLocaleString('zh-CN'))}</option>`).join('');
  if (compareA) compareA.innerHTML = `<option value="">会话 A（较旧）</option>${opts}`;
  if (compareB) compareB.innerHTML = `<option value="">会话 B（较新）</option>${opts}`;
  if (compareA && compareB && sessionsCache.length >= 2) {
    compareB.value = sessionsCache[0].id;
    compareA.value = sessionsCache[1].id;
  }
  if (!sessionsCache.length) {
    savedSessionsEl.innerHTML = '<p class="help-note" style="margin:4px 0">当前档案暂无已保存会话。点击“保存当前会话”即可写入本机 IndexedDB。</p>';
    return;
  }
  savedSessionsEl.innerHTML = sessionsCache.map((s) => `
    <div class="saved-session">
      <b>${esc(s.name)}</b>
      <span>${esc(new Date(s.savedAt).toLocaleString('zh-CN'))}</span>
      <span>${Math.round(s.summary?.wallSec || 0)}s · ${s.summary?.events || 0} 事件 · ${(s.replayFrames || []).length} 回放帧</span>
      <button class="mini-btn" type="button" data-replay="${esc(s.id)}">回放</button>
      <button class="mini-btn danger" type="button" data-del-session="${esc(s.id)}">删除</button>
    </div>`).join('');
}
async function initStorageUI() {
  if (!hasIDB()) {
    if (savedSessionsEl) savedSessionsEl.innerHTML = '<p class="help-note">当前环境不支持 IndexedDB，本地持久化不可用（实时分析不受影响）。</p>';
    return;
  }
  try {
    profilesCache = await listProfiles();
    await ensureDefaultProfile();
    const want = URL_PARAMS.get('profile');
    state.profileId = profilesCache.some((p) => p.id === want) ? want : 'default';
    renderProfileOptions();
    const prof = profilesCache.find((p) => p.id === state.profileId);
    if (prof?.calibration) {
      state.calibration = prof.calibration;
      state.detector.applyCalibration(state.calibration);
    }
    await refreshSavedSessions();
  } catch (err) {
    console.warn('[MICRO-X] 本地存储初始化失败', err);
  }
}
function persistProfileCalibration() {
  if (!hasIDB()) return;
  const prof = profilesCache.find((p) => p.id === state.profileId);
  if (!prof) return;
  prof.calibration = state.calibration;
  saveProfile(prof).catch(() => {});
}
function sessionWallSec() {
  if (state.paused) return Math.max(0, (state.pauseAt || state.sessionStart) - state.sessionStart);
  if (state.mode === 'idle') return state.stopAt ? Math.max(0, state.stopAt - state.sessionStart) : 0;
  return Math.max(0, perfNow() - state.sessionStart);
}
function buildSessionRecord() {
  const faceFrames = state.rawFrames.filter((f) => f.valid === 'face');
  const step = Math.max(1, Math.ceil(faceFrames.length / 6000));
  const replayFrames = [];
  for (let i = 0; i < faceFrames.length; i += step) {
    const f = faceFrames[i];
    replayFrames.push({ t: Number(f.t.toFixed(3)), au: { ...f.au } });
  }
  return {
    id: `s_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    profileId: state.profileId,
    name: (sessionName?.value.trim() || `会话 ${new Date().toLocaleString('zh-CN')}`).slice(0, 60),
    savedAt: new Date().toISOString(),
    mode: state.mode,
    summary: {
      wallSec: Number(sessionWallSec().toFixed(1)),
      analysisSec: Number(state.stats.dt.toFixed(1)),
      events: state.stats.events,
      micro: state.stats.micro,
      subtle: state.stats.subtle,
      artifacts: state.stats.artifacts,
    },
    events: state.events.map((e) => ({ ...e, thumb: null, annotation: state.annotations?.[e.id] || null })),
    annotations: { ...(state.annotations || {}) },
    curve: state.curve.map((p) => ({ t: Number(p.t.toFixed(3)), leak: Number(p.leak.toFixed(1)), stress: Number(p.stress.toFixed(1)) })),
    markers: state.markers.slice(-200),
    replayFrames,
    config: {
      sensitivity: state.sensitivity,
      preset: state.preset,
      thresholds: state.detector.thresholds,
      calibration: state.calibration,
    },
  };
}
btnSaveSession?.addEventListener('click', async () => {
  if (!hasIDB()) { toast('当前环境不支持本地持久化', 'err'); return; }
  try {
    const rec = buildSessionRecord();
    await saveSession(rec);
    if (sessionName) sessionName.value = '';
    await refreshSavedSessions();
    toast(`会话已保存到本机：${rec.name}`);
  } catch (err) {
    console.error('[MICRO-X] 保存会话失败', err);
    toast('保存会话失败：' + (err?.message || '未知错误'), 'err');
  }
});
profileSelect?.addEventListener('change', async () => {
  const id = profileSelect.value;
  if (id === state.profileId) return;
  try {
    if (state.running || state.mode !== 'idle') stopSession();
    state.profileId = id;
    const prof = profilesCache.find((p) => p.id === id);
    state.calibration = prof?.calibration || null;
    state.detector = new MicroDetector({ sensitivity: state.sensitivity });
    if (state.calibration) state.detector.applyCalibration(state.calibration);
    resetAnalysisData({ resetClock: true, clearUI: true });
    await refreshSavedSessions();
    toast(`已切换到档案：${prof?.name || id}${state.calibration ? '（已载入独立基线）' : '（尚无校准基线）'}`);
  } catch (err) {
    console.error('[MICRO-X] 切换档案失败', err);
  }
});
btnNewProfile?.addEventListener('click', async () => {
  const name = newProfileName?.value.trim();
  if (!name) { toast('请输入新档案名称', 'err'); return; }
  if (!hasIDB()) { toast('当前环境不支持本地持久化', 'err'); return; }
  const prof = { id: `p_${Date.now().toString(36)}`, name, createdAt: new Date().toISOString(), calibration: null };
  await saveProfile(prof);
  profilesCache.push(prof);
  newProfileName.value = '';
  renderProfileOptions();
  profileSelect.value = prof.id;
  profileSelect.dispatchEvent(new Event('change'));
  toast(`已创建档案：${name}`);
});
btnDeleteProfile?.addEventListener('click', async () => {
  if (state.profileId === 'default') { toast('默认档案不可删除', 'err'); return; }
  const prof = profilesCache.find((p) => p.id === state.profileId);
  if (!confirm(`确定删除档案“${prof?.name || state.profileId}”及其全部保存会话？此操作不可恢复。`)) return;
  await deleteProfile(state.profileId);
  profilesCache = profilesCache.filter((p) => p.id !== state.profileId);
  state.profileId = 'default';
  const def = profilesCache.find((p) => p.id === 'default');
  state.calibration = def?.calibration || null;
  state.detector = new MicroDetector({ sensitivity: state.sensitivity });
  if (state.calibration) state.detector.applyCalibration(state.calibration);
  renderProfileOptions();
  await refreshSavedSessions();
  toast('档案及其会话已删除');
});
savedSessionsEl?.addEventListener('click', async (e) => {
  const replayBtn = e.target.closest('[data-replay]');
  const delBtn = e.target.closest('[data-del-session]');
  if (replayBtn) {
    const rec = sessionsCache.find((s) => s.id === replayBtn.dataset.replay);
    if (rec) startReplay(rec);
  } else if (delBtn) {
    if (!confirm('确定删除这条已保存会话？')) return;
    await deleteSession(delBtn.dataset.delSession);
    await refreshSavedSessions();
    toast('已删除保存的会话');
  }
});
btnExportAll?.addEventListener('click', async () => {
  try {
    const pack = await exportAllData();
    download(`microx-backup-${fmtDateTime()}.json`, JSON.stringify(pack, null, 2), 'application/json;charset=utf-8');
    toast(`已导出备份：${pack.profiles.length} 个档案、${pack.sessions.length} 条会话`);
  } catch (err) {
    toast('导出备份失败：' + (err?.message || '未知错误'), 'err');
  }
});
importFile?.addEventListener('change', async () => {
  const f = importFile.files?.[0];
  if (!f) return;
  try {
    const pack = JSON.parse(await f.text());
    const r = await importAllData(pack);
    profilesCache = await listProfiles();
    await ensureDefaultProfile();
    if (!profilesCache.some((p) => p.id === state.profileId)) state.profileId = 'default';
    renderProfileOptions();
    await refreshSavedSessions();
    toast(`已导入备份：${r.profiles} 个档案、${r.sessions} 条会话`);
  } catch (err) {
    toast('导入失败：' + (err?.message || '文件格式不正确'), 'err');
  } finally {
    importFile.value = '';
  }
});
btnWipeAll?.addEventListener('click', async () => {
  if (!confirm('确定删除全部本地数据（所有档案、保存的会话与缩略图）？此操作不可恢复。')) return;
  try {
    await clearAllData();
    profilesCache = [];
    sessionsCache = [];
    await ensureDefaultProfile();
    state.profileId = 'default';
    state.calibration = null;
    state.detector = new MicroDetector({ sensitivity: state.sensitivity });
    resetAnalysisData({ resetClock: true, clearUI: true });
    renderProfileOptions();
    await refreshSavedSessions();
    toast('已删除全部本地数据（含缩略图与会话）');
  } catch (err) {
    toast('删除本地数据失败：' + (err?.message || '未知错误'), 'err');
  }
});

// ---- 会话回放（EXT-A-03）：只读回放，不修改统计/事件 ----
function stopReplay({ clear = true } = {}) {
  const r = state.replay;
  if (r?.timer) clearInterval(r.timer);
  if (r) { r.active = false; r.playing = false; r.timer = 0; r.frames = []; r.events = []; }
  if (replayPanel) replayPanel.hidden = true;
  if (clear && !state.running) resetAnalysisData({ resetClock: true, clearUI: true });
}
function renderReplayFrame() {
  const r = state.replay;
  if (!r.active) return;
  const f = r.frames[r.idx];
  if (!f) return;
  state.frameAU = f.au;
  state.asym = {};
  state.gaze = { x: 0, y: 0 };
  state.head = { yaw: 0, pitch: 0, roll: 0 };
  state.liveActs = {};
  state.auPeak = {};
  state.quality = 1;
  state.stability = 1;
  updateAUGrid(f.t);
  const dec = decodeEmotions(f.au, {});
  radar.draw(valuesOf(dec.rows), null, 0.1);
  if (replayTime) replayTime.textContent = `${fmtClock(f.t)} / ${fmtClock(r.frames[r.frames.length - 1].t)}`;
}
function replayStep() {
  const r = state.replay;
  if (!r.active) return;
  if (r.playing) {
    const sp = Number(replaySpeed?.value) || 1;
    r.idx += Math.max(1, Math.round(sp * 2));
    if (r.idx >= r.frames.length - 1) {
      r.idx = r.frames.length - 1;
      r.playing = false;
      if (btnReplayPlay) btnReplayPlay.textContent = '播放';
    }
  }
  renderReplayFrame();
}
function startReplay(session) {
  const frames = session.replayFrames || [];
  if (!frames.length) { toast('该会话没有可回放的逐帧数据', 'err'); return; }
  if (state.running || state.mode !== 'idle') stopSession();
  stopReplay({ clear: false });
  resetSessionRuntime(state);
  resetAnalysisUI();
  state.replay = {
    active: true, playing: true, frames, idx: 0, timer: 0,
    speed: Number(replaySpeed?.value) || 1,
    title: session.name || '会话回放',
    events: session.events || [],
  };
  if (replayPanel) replayPanel.hidden = false;
  if (replayTitle) replayTitle.textContent = `${session.name || '会话回放'} · ${frames.length} 帧`;
  if (btnReplayPlay) btnReplayPlay.textContent = '暂停';
  renderReplayFrame();
  state.replay.timer = setInterval(replayStep, 80);
}
function jumpReplayEvent(dir) {
  const r = state.replay;
  if (!r?.active) return;
  const curT = r.frames[r.idx]?.t || 0;
  const evs = (r.events || []).filter((e) => !e.artifact).slice().sort((a, b) => a.tStart - b.tStart);
  const target = dir > 0
    ? evs.find((e) => e.tStart > curT + 0.05)
    : evs.slice().reverse().find((e) => e.tStart < curT - 0.05);
  if (!target) { toast(dir > 0 ? '已经是最后一个事件' : '已经是第一个事件'); return; }
  const want = Math.max(0, target.tStart - 2);
  let idx = 0;
  for (let i = 0; i < r.frames.length; i++) { if (r.frames[i].t >= want) { idx = i; break; } }
  r.idx = idx;
  r.playing = false;
  if (btnReplayPlay) btnReplayPlay.textContent = '播放';
  renderReplayFrame();
}
btnReplayPlay?.addEventListener('click', () => {
  const r = state.replay;
  if (!r?.active) return;
  if (!r.playing && r.idx >= r.frames.length - 1) r.idx = 0;
  r.playing = !r.playing;
  btnReplayPlay.textContent = r.playing ? '暂停' : '播放';
});
btnReplayPrev?.addEventListener('click', () => jumpReplayEvent(-1));
btnReplayNext?.addEventListener('click', () => jumpReplayEvent(1));
btnReplayClose?.addEventListener('click', () => stopReplay());

// ---- 紧急清除（EXT-G-05）：立即清空内存中的事件、缩略图与原始帧 ----
function emergencyClear() {
  nextSessionToken();
  cancelCalibration(false);
  cancelProbe(false);
  clearPendingGroups();
  try { clipRecorder.stop(); } catch {}
  state.clipClips = new Map();
  stopReplay({ clear: false });
  if (state.mode !== 'idle' || state.running) stopSession();
  resetAnalysisData({ resetClock: true, clearUI: true });
  for (const d of [eventDialog, reportDialog, probeDialog, helpDialog, reviewDialog]) { try { if (d.open) d.close(); } catch {} }
  videoWrap.querySelectorAll('.flash-pill').forEach((p) => p.remove());
  toast('已紧急清除当前会话、事件与画面缓存（不可恢复）');
}
btnPanic?.addEventListener('click', emergencyClear);
document.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
  if (e.key !== 'x' && e.key !== 'X') return;
  if (e.target?.closest?.('input, select, textarea, [contenteditable="true"]')) return;
  e.preventDefault();
  emergencyClear();
});

// ---- 诊断包（EXT-D-09）：不含人脸画面的脱敏环境信息 ----
function exportDiagnosticPack() {
  const pack = {
    generatedAt: new Date().toISOString(),
    app: 'MICRO-X',
    version: APP_VERSION,
    versionLabel: APP_VERSION_LABEL,
    noFaceData: true,
    mode: state.mode,
    running: state.running,
    paused: state.paused,
    userAgent: navigator.userAgent,
    language: navigator.language,
    platform: navigator.platform,
    dpr: window.devicePixelRatio || 1,
    hardwareConcurrency: navigator.hardwareConcurrency || null,
    deviceMemory: navigator.deviceMemory || null,
    capture: state.capture,
    fps: Number((state.fps || 0).toFixed(1)),
    sensitivity: state.sensitivity,
    preset: state.preset,
    thresholds: state.detector.thresholds,
    config: { detector: DETECTOR_CONFIG, metricWeights: METRIC_WEIGHTS, timing: TIMING_CONFIG },
    calibration: state.calibration ? {
      samples: state.calibration.samples,
      duration: state.calibration.duration,
      capturedAt: state.calibration.capturedAt,
    } : null,
    counts: {
      events: state.events.length,
      statsEvents: state.stats.events,
      rawFrames: state.rawFrames.length,
      snapshots: state.snapshots.length,
      artifacts: state.stats.artifacts,
      droppedFrames: state.droppedFrames,
      maxFaceCount: state.maxFaceCount,
    },
    errors: {
      engineError: state.engineError ? String(state.engineError.message || state.engineError) : null,
      inferenceError: !!state.inferenceError,
    },
    storage: {
      indexedDB: hasIDB(),
      profiles: profilesCache.length,
      savedSessions: sessionsCache.length,
      rawFrameBytes: state.rawFrames.byteLength,
    },
    consent: consentGranted(),
    displayMode: A11Y_LABELS[a11yMode] || '标准',
  };
  download(`microx-diagnostics-${fmtDateTime()}.json`, JSON.stringify(pack, null, 2), 'application/json;charset=utf-8');
  toast('诊断包已导出（不含人脸画面、缩略图与逐帧 AU 原始数据）');
}
btnDiagPack?.addEventListener('click', exportDiagnosticPack);

/* ---- 事件审核标注（EXT-A-04 / EXT-B-01） ---- */
eventBody.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-ann]');
  if (!btn) return;
  const wrap = btn.closest('[data-ann-id]');
  const id = Number(wrap?.dataset.annId);
  if (!id) return;
  const cur = state.annotations?.[id] || {};
  state.annotations = state.annotations || {};
  state.annotations[id] = { ...cur, label: btn.dataset.ann, note: wrap.querySelector('.ann-note')?.value || cur.note || '', at: new Date().toISOString() };
  wrap.querySelectorAll('[data-ann]').forEach((b) => b.classList.toggle('is-on', b.dataset.ann === btn.dataset.ann));
  toast('已记录标注');
});
eventBody.addEventListener('change', (e) => {
  if (!e.target.classList?.contains('ann-note')) return;
  const wrap = e.target.closest('[data-ann-id]');
  const id = Number(wrap?.dataset.annId);
  if (!id) return;
  const cur = state.annotations?.[id] || {};
  state.annotations = state.annotations || {};
  state.annotations[id] = { ...cur, label: cur.label || null, note: e.target.value.trim(), at: new Date().toISOString() };
});
btnExportAnnotations?.addEventListener('click', () => {
  const events = state.events.filter((e) => state.annotations?.[e.id]?.label || state.annotations?.[e.id]?.note);
  if (!events.length) { toast('暂无标注：请先在事件详情中标记“真/假/不确定”或填写备注', 'err'); return; }
  const header = ['事件ID', '时间(秒)', '类型', '主导情绪', '峰值', '伪迹', '标注', '备注', '标注时间'];
  const rows = events.map((e) => {
    const a = state.annotations[e.id];
    return [e.id, e.tStart.toFixed(2), e.type, e.neutral ? '' : e.emotion.label, e.peak.toFixed(3), e.artifact || '', a.label || '', a.note || '', a.at || ''];
  });
  const csv = [header, ...rows].map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\r\n');
  download(`microx-annotations-${fmtDateTime()}.csv`, '\uFEFF' + csv, 'text/csv;charset=utf-8');
  toast(`已导出 ${events.length} 条事件标注`);
});

/* ---- 前后摄像头切换（EXT-F-05）：切换 facingMode 并重新打开摄像头，清空 deviceId 选择 ---- */
btnFlipCam?.addEventListener('click', async () => {
  state.facingMode = state.facingMode === 'environment' ? 'user' : 'environment';
  if (camSelect) camSelect.value = '';
  toast(state.facingMode === 'environment' ? '已切换到后置摄像头' : '已切换到前置摄像头');
  if (state.mode === 'live' && state.running && !state.busy) {
    stopSession();
    startLive();
  }
});

/* ---- 首次使用向导与权限恢复（EXT-A-07） ---- */
function openOnboard(err) {
  if (!onboardDialog) return;
  const name = err?.name || '';
  const tip = name === 'NotAllowedError'
    ? '检测到摄像头权限被拒绝：请点击地址栏左侧站点图标 → 摄像头 → 允许，然后点下方「重新尝试启动摄像头」。'
    : name === 'NotFoundError' || name === 'DevicesNotFoundError'
      ? '没有找到可用摄像头：请连接摄像头，或先使用演示模式体验。'
      : name === 'NotReadableError' || name === 'AbortError'
        ? '摄像头可能被其他程序占用：请关闭占用程序后重试。'
        : '启动摄像头失败：请检查设备与浏览器权限后重试，或使用演示模式。';
  const note = onboardBody?.querySelector('.onboard-error');
  if (note) note.textContent = tip;
  else if (onboardBody) onboardBody.insertAdjacentHTML('afterbegin', `<p class="help-note onboard-error" style="color:var(--amber)">${tip}</p>`);
  if (!onboardDialog.open) { try { onboardDialog.showModal(); } catch {} }
}
btnOnboardRetry?.addEventListener('click', () => { onboardDialog?.close(); startLive(); });
btnOnboardDemo?.addEventListener('click', () => { onboardDialog?.close(); startDemo(); });
for (const dlg of [onboardDialog]) dlg?.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });

/* ---- 事件审核工作台（EXT-A-04）：筛选/搜索/排序/批量标注/备注/导出评估集 ---- */
const reviewState = { search: '', filter: 'all', sort: 'new', checked: new Set() };
function reviewFilteredEvents() {
  const q = reviewState.search.trim().toLowerCase();
  let list = state.events.slice();
  const ann = (e) => state.annotations?.[e.id] || {};
  if (reviewState.filter !== 'all') {
    list = list.filter((e) => {
      const a = ann(e);
      if (reviewState.filter === 'labeled') return !!(a.label || a.note);
      if (reviewState.filter === 'unlabeled') return !(a.label || a.note);
      return a.label === reviewState.filter;
    });
  }
  if (q) {
    list = list.filter((e) => {
      const a = ann(e);
      const text = `${e.neutral ? '' : e.emotion?.label || ''} ${Object.keys(e.aus || {}).join(' ')} ${a.note || ''} ${e.type} ${e.artifact || ''}`.toLowerCase();
      return text.includes(q);
    });
  }
  if (reviewState.sort === 'old') list.sort((a, b) => a.tStart - b.tStart);
  else if (reviewState.sort === 'peak') list.sort((a, b) => b.peak - a.peak);
  else list.sort((a, b) => b.tStart - a.tStart);
  return list;
}
function reviewRowsHTML() {
  const list = reviewFilteredEvents();
  if (!list.length) return '<div class="review-empty">没有符合条件的事件。请先运行分析/演示，或调整搜索与筛选条件。</div>';
  return list.map((e) => {
    const a = state.annotations?.[e.id] || {};
    const kind = e.type === 'micro' ? '微表情' : e.type === 'subtle' ? '细微' : '宏观';
    const emo = e.neutral ? '未定' : e.emotion?.label || '';
    const aus = Object.keys(e.aus || {}).slice(0, 3).join(' ');
    return `<div class="review-row" data-row-id="${e.id}">
      <input type="checkbox" data-review-check="${e.id}" aria-label="选择事件 ${e.id}" ${reviewState.checked.has(e.id) ? 'checked' : ''} />
      <span class="review-meta">#${e.id} · ${fmtClock(e.tStart)} · ${kind} · ${esc(emo)} · 峰值 ${Math.round(e.peak * 100)} · ${esc(aus)}${e.artifact ? ` · 伪迹:${esc(e.artifact)}` : ''}${e.uncertain ? ' · 不确定' : ''}</span>
      ${['true', 'false', 'unsure'].map((k) => `<button class="mini-btn${a.label === k ? ' is-on' : ''}" type="button" data-set-label="${k}" data-id="${e.id}">${{ true: '真', false: '假', unsure: '不确定' }[k]}</button>`).join('')}
      <input class="review-note" type="text" maxlength="140" placeholder="备注" value="${esc(a.note || '')}" data-review-note="${e.id}" aria-label="事件 ${e.id} 备注" />
    </div>`;
  }).join('');
}
function renderReviewList() {
  const list = reviewFilteredEvents();
  const labeled = state.events.filter((e) => state.annotations?.[e.id]?.label).length;
  const listEl = reviewBody.querySelector('#reviewList');
  if (listEl) listEl.innerHTML = reviewRowsHTML();
  const cnt = reviewBody.querySelector('#reviewCount');
  if (cnt) cnt.textContent = `显示 ${list.length}/${state.events.length} 条 · 已标注 ${labeled} 条`;
  const all = reviewBody.querySelector('#reviewAll');
  if (all) all.checked = list.length > 0 && list.every((e) => reviewState.checked.has(e.id));
}
function openReview() {
  if (!state.events.length) { toast('当前会话暂无事件可审核，请先运行分析或演示模式', 'err'); return; }
  reviewBody.innerHTML = `
    <h2><i class="tick"></i>事件审核工作台</h2>
    <p class="report-note" style="margin-top:0">对当前会话事件进行筛选、搜索、批量标注与备注；标注随会话保存一起持久化，并可导出评估集 CSV/JSON。单次事件只是行为线索，不等于情绪或说谎。</p>
    <div class="review-toolbar">
      <input id="reviewSearch" type="search" placeholder="搜索情绪 / AU / 备注 / 类型…" value="${esc(reviewState.search)}" aria-label="搜索事件" />
      <select id="reviewFilter" aria-label="筛选标注状态">
        <option value="all">全部事件</option><option value="labeled">已标注/有备注</option><option value="unlabeled">未标注</option>
        <option value="true">标注：真</option><option value="false">标注：假</option><option value="unsure">标注：不确定</option>
      </select>
      <select id="reviewSort" aria-label="排序方式">
        <option value="new">时间：新→旧</option><option value="old">时间：旧→新</option><option value="peak">峰值：高→低</option>
      </select>
      <span id="reviewCount" class="help-note"></span>
    </div>
    <div class="review-batch">
      <label><input type="checkbox" id="reviewAll" /> 全选当前列表</label>
      <button class="mini-btn" type="button" data-batch="true">批量：真</button>
      <button class="mini-btn" type="button" data-batch="false">批量：假</button>
      <button class="mini-btn" type="button" data-batch="unsure">批量：不确定</button>
      <button class="mini-btn" type="button" data-batch="clear">批量：清除标注</button>
      <button class="mini-btn" type="button" data-review-action="export-csv">导出评估集 CSV</button>
      <button class="mini-btn" type="button" data-review-action="export-json">导出评估集 JSON</button>
    </div>
    <div class="review-list" id="reviewList"></div>`;
  const $f = (s) => reviewBody.querySelector(s);
  $f('#reviewFilter').value = reviewState.filter;
  $f('#reviewSort').value = reviewState.sort;
  renderReviewList();
  if (!reviewDialog.open) reviewDialog.showModal();
}
function applyReviewLabel(ids, label) {
  state.annotations = state.annotations || {};
  for (const id of ids) {
    const cur = state.annotations[id] || {};
    if (label === 'clear') {
      if (cur.note) state.annotations[id] = { ...cur, label: null, at: new Date().toISOString() };
      else delete state.annotations[id];
    } else {
      state.annotations[id] = { ...cur, label, note: cur.note || '', at: new Date().toISOString() };
    }
  }
  renderReviewList();
}
btnReview?.addEventListener('click', openReview);
reviewBody?.addEventListener('click', (e) => {
  const labelBtn = e.target.closest('[data-set-label]');
  if (labelBtn) {
    const id = Number(labelBtn.dataset.id);
    const cur = state.annotations?.[id]?.label;
    applyReviewLabel([id], cur === labelBtn.dataset.setLabel ? 'clear' : labelBtn.dataset.setLabel);
    return;
  }
  const batch = e.target.closest('[data-batch]');
  if (batch) {
    if (!reviewState.checked.size) { toast('请先勾选要批量标注的事件', 'err'); return; }
    applyReviewLabel([...reviewState.checked], batch.dataset.batch);
    return;
  }
  const act = e.target.closest('[data-review-action]');
  if (act) {
    if (act.dataset.reviewAction === 'export-csv') btnExportAnnotations?.click();
    else exportAnnotationSetJSON();
  }
});
reviewBody?.addEventListener('change', (e) => {
  if (e.target.id === 'reviewFilter') { reviewState.filter = e.target.value; renderReviewList(); return; }
  if (e.target.id === 'reviewSort') { reviewState.sort = e.target.value; renderReviewList(); return; }
  if (e.target.id === 'reviewAll') {
    const list = reviewFilteredEvents();
    if (e.target.checked) list.forEach((x) => reviewState.checked.add(x.id));
    else list.forEach((x) => reviewState.checked.delete(x.id));
    renderReviewList();
    return;
  }
  if (e.target.matches('[data-review-check]')) {
    const id = Number(e.target.dataset.reviewCheck);
    if (e.target.checked) reviewState.checked.add(id); else reviewState.checked.delete(id);
    return;
  }
  if (e.target.matches('[data-review-note]')) {
    const id = Number(e.target.dataset.reviewNote);
    const cur = state.annotations?.[id] || {};
    state.annotations = state.annotations || {};
    state.annotations[id] = { ...cur, label: cur.label || null, note: e.target.value.trim(), at: new Date().toISOString() };
    renderReviewList();
  }
});
reviewBody?.addEventListener('input', (e) => {
  if (e.target.id === 'reviewSearch') {
    reviewState.search = e.target.value;
    renderReviewList();
  }
});
function exportAnnotationSetJSON() {
  const rows = state.events.filter((e) => state.annotations?.[e.id]?.label || state.annotations?.[e.id]?.note || state.annotations?.[e.id]?.at)
    .map((e) => ({
      id: e.id, startSec: Number(e.tStart.toFixed(2)), durationMs: Math.round(e.dur * 1000), type: e.type,
      au: Object.keys(e.aus || {}), activation: e.aus || {}, peak: Number(e.peak.toFixed(3)),
      emotion: e.neutral ? null : e.emotion?.label || null, artifact: e.artifact || null,
      annotation: state.annotations?.[e.id] || null,
    }));
  if (!rows.length) { toast('暂无标注可导出', 'err'); return; }
  const pack = {
    app: 'MICRO-X', exportVersion: 1, generatedAt: new Date().toISOString(), profileId: state.profileId,
    sessionSummary: { wallSec: Number(sessionWallSec().toFixed(1)), events: state.events.length, labeled: rows.length },
    events: rows,
    note: '标注集仅用于评估/复核；单次事件不是情绪或说谎的确定证据。',
  };
  download(`microx-annotation-set-${fmtDateTime()}.json`, JSON.stringify(pack, null, 2), 'application/json;charset=utf-8');
  toast(`已导出 ${rows.length} 条标注事件（JSON）`);
}

/* ---- 会话前后对比（EXT-A-05）：仅描述差异，不作诊断 ---- */
btnCompareSessions?.addEventListener('click', () => {
  if (!sessionsCache.length) { toast('当前档案还没有保存的会话', 'err'); return; }
  if (sessionsCache.length < 2) { toast('至少保存两条会话后才能对比', 'err'); return; }
  const pickA = compareA?.value || sessionsCache[1].id;
  const pickB = compareB?.value || sessionsCache[0].id;
  if (pickA === pickB) { toast('请选择两条不同的会话进行对比', 'err'); return; }
  const b = sessionsCache.find((s) => s.id === pickA) || sessionsCache[1]; // 较旧/基线
  const a = sessionsCache.find((s) => s.id === pickB) || sessionsCache[0]; // 较新/对比
  const d = (k) => Math.round(((a.summary?.[k] || 0) - (b.summary?.[k] || 0)) * 10) / 10;
  const sign = (v) => (v > 0 ? `+${v}` : `${v}`);
  const text = `对比「${b.name}」（${new Date(b.savedAt).toLocaleString('zh-CN')}）→「${a.name}」：有效分析时长 ${sign(d('analysisSec'))}s，事件数 ${sign(d('events'))}，微表情 ${sign(d('micro'))}，伪迹 ${sign(d('artifacts'))}。样本量较小时差异可能来自光线/姿态/话题；趋势仅作自我观察参考，不构成诊断或心理评估。`;
  if (compareResultEl) compareResultEl.textContent = text;
  toast('已生成所选两次会话的差异摘要');
});

/* ---- 低端设备降级（EXT-D-06） ---- */
const lowEndDevice = (navigator.deviceMemory && navigator.deviceMemory <= 4) || (navigator.hardwareConcurrency && navigator.hardwareConcurrency <= 4);
if (lowEndDevice) {
  document.documentElement.dataset.lowend = '1';
  if (!Number(window.MICROX_DPR_CAP)) window.MICROX_DPR_CAP = 1.5;
}
state.lowEndDevice = !!lowEndDevice;

/* ---- 展台 / 无人值守（EXT-A-06 / EXT-H-06）：?kiosk=1 自动演示并定时清零 ---- */
if (URL_PARAMS.has('kiosk')) {
  document.documentElement.dataset.kiosk = '1';
  setTimeout(() => { if (!state.running) startDemo(); }, 350);
  setInterval(() => {
    try {
      stopSession();
      resetAnalysisData({ resetClock: true, clearUI: true });
      startDemo();
    } catch {}
  }, 5 * 60 * 1000);
  window.addEventListener('error', () => { setTimeout(() => location.reload(), 1500); });
}

/* ---- 图形上下文丢失/恢复（EXT-D-10） ---- */
document.addEventListener('webglcontextlost', (e) => {
  try { e.preventDefault(); } catch {}
  state.inferenceError = true;
  setStatus('error', '图形上下文丢失');
  toast('图形上下文丢失，正在尝试恢复…', 'err');
}, true);
document.addEventListener('webglcontextrestored', () => {
  state.inferenceError = false;
  if (state.mode === 'live' && state.running) setStatus('live', '实时分析中');
  else if (state.mode === 'idle') setStatus(state.engine && !state.engineError ? 'ready' : 'idle', state.engine && !state.engineError ? '模型就绪' : '系统待机');
  toast('图形上下文已恢复');
}, true);

/* ---- 可选时序模型切换（EXT-C-02） ---- */
temporalSelect?.addEventListener('change', () => {
  const mode = temporalSelect.value === 'model' ? 'model' : 'rule';
  state.temporalMode = mode;
  state.detector.setTemporalMode(mode);
  toast(mode === 'model' ? '已切换：轻量 HMM 时序模型（证据仍可导出 modelScore）' : '已切换：规则模式（可解释默认）');
});
state.temporalMode = 'rule';
if (temporalSelect) temporalSelect.value = 'rule';

/* ---- 本地片段录制（EXT-A-08）：默认关闭，需用户点击开启，仅在内存保留最近约 6 秒 ---- */
const clipRecorder = {
  active: false,
  recorder: null,
  chunks: [],
  mime: 'video/webm',
  start(stream) {
    if (!stream || typeof MediaRecorder === 'undefined') { toast('当前浏览器不支持本地片段录制', 'err'); return false; }
    try {
      const types = ['video/webm;codecs=vp8', 'video/webm', 'video/mp4'];
      const mimeType = types.find((t) => MediaRecorder.isTypeSupported?.(t));
      this.recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      this.mime = this.recorder.mimeType || mimeType || 'video/webm';
      this.chunks = [];
      this.recorder.ondataavailable = (e) => {
        if (e.data && e.data.size) {
          this.chunks.push({ t: Date.now(), blob: e.data });
          if (this.chunks.length > 16) this.chunks.shift();
        }
      };
      this.recorder.start(500);
      this.active = true;
      if (clipBadge) clipBadge.hidden = false;
      if (btnClipRec) btnClipRec.textContent = '关闭本地片段录制';
      return true;
    } catch (err) {
      console.warn('[MICRO-X] 片段录制启动失败', err);
      toast('片段录制启动失败', 'err');
      return false;
    }
  },
  stop() {
    try { this.recorder?.stop(); } catch {}
    this.recorder = null;
    this.active = false;
    this.chunks = [];
    if (clipBadge) clipBadge.hidden = true;
    if (btnClipRec) btnClipRec.textContent = '开启本地片段录制';
  },
  snapshot(seconds = 4) {
    if (!this.active || !this.chunks.length) return null;
    const cutoff = Date.now() - seconds * 1000;
    let parts = this.chunks.filter((c) => c.t >= cutoff).map((c) => c.blob);
    if (!parts.length) parts = [this.chunks[this.chunks.length - 1].blob];
    return new Blob(parts, { type: this.mime });
  },
};
btnClipRec?.addEventListener('click', () => {
  if (clipRecorder.active) { clipRecorder.stop(); toast('已关闭本地片段录制，内存缓冲已清空'); return; }
  if (state.mode !== 'live' || !state.running || !state.stream) { toast('请先启动摄像头（本地片段录制仅支持实时摄像头）', 'err'); return; }
  if (!confirm('开启本地片段录制？开启后仅在浏览器内存保留最近数秒画面，用于手动保存事件附近片段；不会上传，关闭/停止/清除后即消失。')) return;
  if (clipRecorder.start(state.stream)) toast('已开启本地片段录制（仅本机内存，默认不落盘）');
});
eventBody.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-clip-id]');
  if (!btn) return;
  const id = Number(btn.dataset.clipId);
  const blob = state.clipClips?.get?.(id);
  if (!blob) { toast('该事件的本地片段已不存在', 'err'); return; }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `microx-clip-event-${id}.${String(clipRecorder.mime).includes('mp4') ? 'mp4' : 'webm'}`;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
  toast('事件附近片段已保存到本地');
});

/* ---- 视线中心基线校准（EXT-C-04）：单点中心注视，后续可扩展为 5/9 点 ---- */
btnGazeCalib?.addEventListener('click', () => {
  if (state.mode !== 'live' || !state.running) { toast('视线归零需要先启动摄像头', 'err'); return; }
  const samples = [];
  let tick = 0;
  btnGazeCalib.disabled = true;
  toast('请注视镜头中心保持不动约 1.5 秒…');
  const timer = setInterval(() => {
    tick += 1;
    if (state.gaze) samples.push({ x: state.gaze.x || 0, y: state.gaze.y || 0 });
    if (tick >= 30) {
      clearInterval(timer);
      btnGazeCalib.disabled = false;
      if (!samples.length) return;
      const bx = samples.reduce((a, s) => a + s.x, 0) / samples.length;
      const by = samples.reduce((a, s) => a + s.y, 0) / samples.length;
      state.gazeBaseline = { x: bx, y: by };
      try { localStorage.setItem('microx_gaze_baseline', JSON.stringify(state.gazeBaseline)); } catch {}
      toast('视线中心基线已归零');
    }
  }, 50);
});
(function initGazeBaseline() {
  try {
    const raw = localStorage.getItem('microx_gaze_baseline');
    if (raw) { const b = JSON.parse(raw); if (Number.isFinite(b.x) && Number.isFinite(b.y)) state.gazeBaseline = { x: b.x, y: b.y }; }
  } catch {}
})();

// 启动初始化
initConsent();
initA11y();
initI18n(btnLang);
initStorageUI();
applyPreset('balanced', { silent: true });

/* DEP-11：可选 PWA。Service Worker 采用 network-first + 离线回退缓存；不支持或注册失败时静默降级 */
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}

/* 版本标签由 version.js 单一来源注入（CODE-09） */
const verLabelEl = $('#verLabel');
if (verLabelEl) verLabelEl.textContent = APP_VERSION_LABEL;

/* 调试 / 自动化钩子（不参与业务逻辑；CODE-10：仅本机或 ?debug=1 暴露） */
if (DEBUG_HOOKS) {
  window.__MX = state;
  window.__MX_BOOT = Date.now();
  window.__MX_API = {
    startDemo,
    startLive,
    stopSession,
    togglePause,
    resetSession,
    now: () => perfNow() - state.sessionStart,
  };
}
