/**
 * main.js — MICRO-X 应用装配层
 *
 * 负责：摄像头 / 演示信号源 → 面部检测 → AU 计算 → 微表情检测 →
 *       情绪解码与心理判读 → UI 渲染 / 事件流 / 报告导出。
 */

import { FaceEngine } from './face-engine.js';
import { normalizeDelegatePreference } from './delegate.js';
import { ChartWorkerClient } from './chart-worker-client.js';
import { LayerWorkerClient } from './layer-worker-client.js';
import { buildOverlayConfig, paintOverlay, paintNoFace } from './overlay-render.js';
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
  localizedEmotionLabel,
} from './psych.js';
import { RadarChart, CurveChart, valuesOf, dprCap } from './charts.js';
import { DemoSource, drawDemoFace, drawDemoFaceContent, runSelfTest } from './demo.js';
import { APP_VERSION, APP_VERSION_LABEL } from './version.js';
import { createReportModule } from './report.js';
import { initI18n, t as i18nT, tr, getLang } from './i18n.js';
import { normalizeFairnessReport, renderFairnessReportHTML } from './fairness-ui.js';
import { DETECTOR_CONFIG, CONSENSUS_CONFIG, METRIC_WEIGHTS, TIMING_CONFIG } from './config.js';
import { fitAsymBias, correctAsym, DEFAULT_ASYM_KEYS } from './asym.js';
import { applyPreGate } from './gating.js';
import { fitGeometryBaseline, fuseGeometryAU, geometryToAU } from './geometry.js';
import { computeEventConsensus } from './consensus.js';
import { createRuntimeInference, stepRuntimeInference, compactInferenceSnapshot } from './state-inference.js';
import { confidenceLevel, latencySummary, calibrateReadingConfidence, validateConfidenceCalibration } from './reliability.js';
import { driftDecision as evaluateDriftDecision, buildCalibrationDriftExport } from './calibration-drift.js';
import { withErrorCode, errorCodeForCamera, recordError } from './errors.js';
import { analyzeFrameQuality, qualityIssueMessages } from './quality.js';
import { resolveSubject, faceBox } from './subject.js';
import { MultiFaceAnalyzer, summarizeMultiFace, selectPrimaryTrack, MULTIFACE_LIMITS } from './multiface.js';
import { GAZE_TARGETS, fitGazeModel, applyGazeModel, gazeAversionFromModel } from './gaze.js';
import { createEmotionModel, predictEmotionModel } from './emotion-model.js';
import {
  ACTIVE_PROBE_DEFAULTS, ACTIVE_PROBE_TASKS, ACTIVE_PROBE_LIKELIHOOD_META,
  normalizePosterior, expectedInformationGain,
  selectNextProbeTask, updateProbePosterior, quantizeProbeResponse, buildRandomizedProbePlan,
  buildActiveProbeAnalysis,
} from './active-probe.js';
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
// EXT-A-01：?multiface=1 启用多人脸独立分析（可选 2~5 张脸，每脸独立检测器/基线/事件/判读）；默认关闭
const MULTI_FACE_MODE = (() => {
  const v = new URLSearchParams(location.search).get('multiface');
  return v !== null && v !== '0';
})();
const MULTI_FACE_MAX = (() => {
  const n = Number(new URLSearchParams(location.search).get('multiface'));
  return Number.isFinite(n) && n >= 2 ? Math.min(MULTIFACE_LIMITS.maxFaces, Math.floor(n)) : MULTIFACE_LIMITS.maxFaces;
})();
// EXT-D-01：?worker=1 启用 Web Worker 后处理管线（检测器/情绪解码/泄漏计算离开主线程）；失败自动回退主线程
// 多人脸模式使用每脸独立检测器，不走单主体 Worker 管线（同时给出两个参数时以多人脸为准）
const WORKER_MODE = (() => {
  if (MULTI_FACE_MODE) return false;
  const v = new URLSearchParams(location.search).get('worker');
  return v !== null && v !== '0';
})();
// EXT-D-02：?delegate=auto|gpu|cpu 推理后端偏好（GPU=MediaPipe WebGL 后端，失败按偏好自动回退 CPU）
const DELEGATE_PREF = normalizeDelegatePreference(new URLSearchParams(location.search).get('delegate'));
// EXT-D-02：?render=worker 时把雷达图/时间曲线移交 OffscreenCanvas Worker 绘制；默认主线程 Canvas 2D
const RENDER_MODE = new URLSearchParams(location.search).get('render') === 'worker' ? 'worker' : 'main';
// 候选批次 90：?probe=adaptive（EIG 自适应选题）/ ?probe=randomized（随机化区组）；默认固定四段保持既有行为
const PROBE_MODE = (() => {
  const v = new URLSearchParams(location.search).get('probe');
  return v === 'adaptive' ? 'adaptive' : (v === 'randomized' ? 'randomized-block' : 'fixed');
})();
const PROBE_SEED = (() => {
  const v = new URLSearchParams(location.search).get('probeSeed');
  if (v == null || v === '') return ACTIVE_PROBE_DEFAULTS.seed;
  const n = Number(v);
  return Number.isFinite(n) ? Math.floor(n) : ACTIVE_PROBE_DEFAULTS.seed;
})();
// P0-3（F-04）：?inference=1 灰度启用运行时后验推断（粒子滤波 + 预测集 + OOD）；默认关闭，主流程与既有行为不变
const INFERENCE_MODE = new URLSearchParams(location.search).get('inference') === '1';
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
const multiFaceBadge = $('#multiFaceBadge');
const multiFaceList = $('#multiFaceList');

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
const inferChip = $('#inferChip');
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
const probeSelf = $('#probeSelf');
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
const gazeOverlay = $('#gazeOverlay');
const gazeDot = $('#gazeDot');
const gazeHint = $('#gazeHint');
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
const btnConsentWithdraw = $('#btnConsentWithdraw');
const profileSelect = $('#profileSelect');
const newProfileName = $('#newProfileName');
const btnNewProfile = $('#btnNewProfile');
const btnDeleteProfile = $('#btnDeleteProfile');
const sessionName = $('#sessionName');
const btnSaveSession = $('#btnSaveSession');
const savedSessionsEl = $('#savedSessions');
const btnExportAll = $('#btnExportAll');
const importFile = $('#importFile');
const fairnessFile = $('#fairnessFile');
const fairnessView = $('#fairnessView');
const btnFairnessClear = $('#btnFairnessClear');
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
// ACC-16：键集合由 asym.js 统一导出，供头姿偏置模型与事件/导出共用
const ASYM_KEYS = DEFAULT_ASYM_KEYS;
function emptyHintHtml() {
  return `<div class="empty-hint"><span>${esc(tr('events.emptyTitle', {}, '事件将按时间排列在此处'))}</span><small>${esc(tr('events.emptySub', {}, '点击任意事件可查看 AU 组合与判读依据'))}</small></div>`;
}


// 候选批次 90：主动探测任务电池（纯逻辑与似然表见 assets/js/active-probe.js；此处只维护中英文提示词）
const PROBE_TEXT = {
  baseline: {
    title: '自然基线', titleEn: 'Natural Baseline',
    prompt: '请放松面部，随便聊几句今天做了什么，保持自然表情。',
    promptEn: 'Relax your face and chat briefly about what you did today, keeping a natural expression.',
    hint: '不用刻意控制表情，像平时一样就好',
    hintEn: 'No need to control your expression; just be yourself',
  },
  stress: {
    title: '压力回忆', titleEn: 'Stress Recall',
    prompt: '请回忆最近一件让你感到压力或焦虑的事，不用说出来。',
    promptEn: 'Recall a recent situation that made you feel stressed or anxious; you do not need to say it out loud.',
    hint: '让画面自然发生，不要刻意皱眉或克制',
    hintEn: 'Let it happen naturally; do not force a frown or suppress it',
  },
  joy: {
    title: '愉悦回忆', titleEn: 'Joyful Memory',
    prompt: '请回忆一件让你真心开心的事，允许自己自然微笑。',
    promptEn: 'Recall something that genuinely made you happy and allow yourself to smile naturally.',
    hint: '如果是真心的笑，眼周通常会一起参与',
    hintEn: 'In a genuine smile, the eye area usually joins in',
  },
  suppress: {
    title: '克制观察', titleEn: 'Suppression Watch',
    prompt: '请想一件你不太想让别人知道的小事，但尽量保持表情平静。',
    promptEn: 'Think of a small matter you would rather not share, while keeping your expression calm.',
    hint: '不用真的说出来，只看表情管理时的细微变化',
    hintEn: 'You do not need to say it; just observe subtle changes while managing your expression',
  },
  nback: {
    title: '认知负荷·倒减', titleEn: 'Cognitive Load · Serial Subtraction',
    prompt: '请从 100 开始每次减 7，默数并尽快在心里给出答案，保持自然。',
    promptEn: 'Count down from 100 by 7s silently as quickly as you can; keep your face natural.',
    hint: '注意保持节奏，不必说出答案',
    hintEn: 'Keep the pace; you do not need to say the answer out loud',
  },
  'dual-task': {
    title: '认知负荷·双任务', titleEn: 'Cognitive Load · Dual Task',
    prompt: '请一边记住屏幕上的三个词，一边从 200 开始每次减 13，保持自然。',
    promptEn: 'Remember three words while counting down from 200 by 13s; keep your face natural.',
    hint: '把注意力放在任务上，不必刻意控制表情',
    hintEn: 'Focus on the task; do not deliberately control your expression',
  },
  'qa-open': {
    title: '问答·开放题', titleEn: 'Question Answering · Open Prompt',
    prompt: '请用一两句话回答：如果现在可以休息一天，你会怎么安排？',
    promptEn: 'Answer briefly: if you could take a day off right now, how would you spend it?',
    hint: '像平常聊天一样自然回答',
    hintEn: 'Answer as naturally as in an ordinary conversation',
  },
  'trust-game': {
    title: '博弈·分配决策', titleEn: 'Game · Allocation Decision',
    prompt: '想象你和一位陌生人要分配 10 元，你提出一个分配方案，并在心里决定给对方多少。',
    promptEn: 'Imagine splitting 10 yuan with a stranger: propose a split and decide silently how much to give them.',
    hint: '没有标准答案，按第一反应决定即可',
    hintEn: 'There is no right answer; go with your first instinct',
  },
};
const PROBE_STEPS = ACTIVE_PROBE_TASKS.map((t) => {
  const txt = PROBE_TEXT[t.id] || {};
  return {
    ...t,
    key: t.id,
    title: txt.title || t.label, titleEn: txt.titleEn || t.labelEn,
    prompt: txt.prompt || '', promptEn: txt.promptEn || txt.prompt || '',
    hint: txt.hint || '', hintEn: txt.hintEn || txt.hint || '',
    dur: Number.isFinite(t.durationSec) ? t.durationSec : 12,
    legacy: ['baseline', 'stress', 'joy', 'suppress'].includes(t.id),
  };
});
const PROBE_BY_ID = Object.fromEntries(PROBE_STEPS.map((s) => [s.key, s]));

/** EXT-F-02：引导观察步骤标题/提示词按当前语言显示 */
function probeStepText(step) {
  const en = getLang() === 'en';
  return en ? { title: step.titleEn || step.title, prompt: step.promptEn || step.prompt, hint: step.hintEn || step.hint } : { title: step.title, prompt: step.prompt, hint: step.hint };
}
function probeTitleFor(key) {
  const s = PROBE_STEPS.find((x) => x.key === key);
  return s ? probeStepText(s).title : key;
}

// 候选批次 90：主动探测（默认固定四段保持既有行为；?probe=adaptive 用后验 EIG 选题，?probe=randomized 用随机化区组）
const LEGACY_PROBE_IDS = ['baseline', 'stress', 'joy', 'suppress'];
const PROBE_TASK_IDS = PROBE_STEPS.map((s) => s.key);
const PROBE_STATES = ACTIVE_PROBE_DEFAULTS.states;
const PROBE_OUTCOMES = ACTIVE_PROBE_DEFAULTS.outcomes;
function probeStepFor(key) {
  return PROBE_BY_ID[key] || PROBE_STEPS.find((s) => s.key === key) || null;
}
function probeTotalSteps() {
  const p = state.probe || {};
  return p.mode === 'adaptive' ? (p.maxSteps || ACTIVE_PROBE_DEFAULTS.adaptiveSteps) : Math.max(1, p.planKeys?.length || LEGACY_PROBE_IDS.length);
}
function probeUniformPosterior() {
  return { ...normalizePosterior(null, { states: PROBE_STATES }).posterior };
}
function probePosteriorObj() {
  const p = state.probe?.posterior;
  const out = {};
  let sum = 0;
  for (const s of PROBE_STATES) {
    const v = p && typeof p === 'object' ? Number(p[s]) : NaN;
    const q = Number.isFinite(v) && v >= 0 ? v : 0;
    out[s] = q;
    sum += q;
  }
  if (sum > 0) {
    for (const s of PROBE_STATES) out[s] = out[s] / sum;
    return out;
  }
  return probeUniformPosterior();
}
function probeClockTime(now) {
  const t = Number(now) - Number(state.sessionStart);
  return Number.isFinite(t) && t >= 0 ? t : 0;
}
function chooseAdaptiveProbeKey() {
  const p = state.probe;
  if (!p || p.mode !== 'adaptive') return null;
  if (p.planKeys.length >= p.maxSteps) return null;
  const sel = selectNextProbeTask(probePosteriorObj(), {
    states: PROBE_STATES, outcomes: PROBE_OUTCOMES,
    tasks: PROBE_TASK_IDS, usedTaskIds: p.planKeys, excludeUsed: true,
  });
  if (!sel.available || !PROBE_BY_ID[sel.taskId]) return null;
  return sel.taskId;
}
function recomputeProbeAnalysis() {
  const p = state.probe;
  if (!p) return null;
  p.analysis = buildActiveProbeAnalysis({
    design: p.mode || 'fixed',
    seed: Number.isFinite(Number(p.seed)) ? Number(p.seed) : ACTIVE_PROBE_DEFAULTS.seed,
    prior: p.prior || probeUniformPosterior(),
    states: PROBE_STATES, outcomes: PROBE_OUTCOMES,
    steps: Array.isArray(p.log) ? p.log : [],
  });
  p.timeline = p.analysis?.taskTimeline || null;
  return p.analysis;
}
function activeProbeExportObject() {
  const p = state.probe;
  const analysis = p.analysis || (Array.isArray(p.log) && p.log.length ? recomputeProbeAnalysis() : null);
  const fin = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
  return {
    schema: 'microx-active-probe-export', version: 1, generatedAt: new Date().toISOString(),
    app: 'MICRO-X', appVersion: APP_VERSION,
    design: p.mode || 'fixed',
    seed: fin(p.seed) ?? ACTIVE_PROBE_DEFAULTS.seed,
    prior: p.prior || probeUniformPosterior(),
    posterior: probePosteriorObj(),
    // P0-4（F-05 透明度）：后验来自手写启发式似然表 + 面部派生观测，不是实证拟合结果
    likelihoodSource: ACTIVE_PROBE_LIKELIHOOD_META.source,
    likelihoodVersion: ACTIVE_PROBE_LIKELIHOOD_META.version,
    likelihoodHash: ACTIVE_PROBE_LIKELIHOOD_META.hash,
    likelihoodNote: ACTIVE_PROBE_LIKELIHOOD_META.note,
    posteriorKind: 'heuristic_likelihood_plus_face_derived_outcome',
    log: Array.isArray(p.log) ? p.log : [],
    results: (Array.isArray(p.results) ? p.results : []).map((r) => ({
      taskId: r.key ?? r.taskId ?? null, samples: fin(r.samples), elapsed: fin(r.elapsed),
      stress: fin(r.stress), load: fin(r.load), arousal: fin(r.arousal), maxLeak: fin(r.maxLeak),
      skipped: !!r.skipped, invalid: !!r.invalid, partial: !!r.partial,
      outcome: r.outcome ?? null, responseScore: fin(r.responseScore),
      // outcome 为面部派生观测（启发式量化）；selfReport 为用户主动自报的研究标签（可选，未参与后验更新）
      selfReport: r.selfReport || null,
      eigBefore: fin(r.eigBefore), infoGain: fin(r.infoGain),
      tStart: fin(r.tStart), tEnd: fin(r.tEnd),
    })),
    analysis,
    evidenceLevel: 'synthetic_or_toolchain_only', noAccuracyClaim: true,
    caveat: '主动探测分析包仅重放任务选择/离散观测/后验更新并校验可复算性；似然表与观测量化均为合成/启发式设定，不代表真实读心、真实准确率、临床诊断或测谎结论；真实数据验证仍待 ACC-02。',
  };
}
function exportActiveProbePackage() {
  const pkg = activeProbeExportObject();
  download(`microx-active-probe-${fmtDateTime()}.json`, JSON.stringify(pkg, null, 2), 'application/json;charset=utf-8');
  const en = getLang() === 'en';
  toast(tr('probe.exported', {}, en ? 'Active probe analysis package exported (offline replayable; synthetic/toolchain validation only)' : '已导出主动探测分析包（可离线复算；仅合成/工具链验证）'));
}

const state = createAppState();
state.workerEnabled = WORKER_MODE;
if (MULTI_FACE_MODE) {
  state.multiFaceEnabled = true;
  state.multiFace = new MultiFaceAnalyzer({ maxFaces: MULTI_FACE_MAX, sensitivity: state.sensitivity, temporalMode: state.temporalMode });
}

/* CODE-01：报告/导出模块已拆分到 assets/js/report.js；此处注入共享依赖 */
const reportModule = createReportModule({
  state, LIMITS, EMOTIONS, AU_KEYS, TRIGGER_AUS,
  esc, fmtClock, fmtMs, fmtDateTime, perfNow, toast, reportDialog, reportBody,
  APP_VERSION, APP_VERSION_LABEL, DETECTOR_CONFIG, METRIC_WEIGHTS, TIMING_CONFIG,
  multiFaceSummary: () => (state.multiFaceEnabled
    ? summarizeMultiFace(state.multiFaceTracks, {
      enabled: true,
      maxFaces: state.multiFace?.maxFaces || MULTI_FACE_MAX,
      dropped: state.multiFaceDropped || 0,
      primaryTrackId: state.multiFacePrimaryId || null,
    })
    : { enabled: false }),
});
const { openReport, exportJSON, exportCSV, exportRawCSV, exportRefinedCSV, exportReliabilitySVG, download } = reportModule;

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

/** ACC-16：用校准期拟合的头姿偏置模型扣除左右不对称的系统偏差（如歪头/侧脸） */
function effectiveAsym(frame) {
  const raw = frame?.asym || {};
  const model = state.calibration?.asymModel;
  if (!model?.keys || !Object.keys(model.keys).length) return { ...raw };
  return correctAsym(raw, frame?.head || state.head || {}, model);
}

/**
 * ACC-16：把左右通道原始值换算为“扣除头姿偏置后的左右通道”。
 * 平均强度不变，差值改为 effectiveAsym 后的残差 asym，使左右独立通道与配对 AU 口径一致。
 */
function normalizedSides(frame, asym) {
  const raw = frame?.sides;
  if (!raw) return null;
  const out = Object.create(null);
  for (const key of Object.keys(raw)) {
    const r = raw[key];
    if (!r) continue;
    const avg = frame.au?.[key] ?? (((r.left || 0) + (r.right || 0)) / 2);
    const d = asym?.[key] || 0;
    out[key] = { left: clamp01(avg + d / 2), right: clamp01(avg - d / 2) };
  }
  return out;
}

/** 把分组内累积的左右通道峰值汇总为“双侧 / 左侧主导 / 右侧主导”证据 */
function summarizeSideEvidence(map) {
  const out = {};
  for (const [key, v] of Object.entries(map || {})) {
    const left = v.leftPeak || 0;
    const right = v.rightPeak || 0;
    const mx = Math.max(left, right);
    const mn = Math.min(left, right);
    if (mx <= 0.03) continue;
    const mode = mn >= mx * 0.6 ? 'bilateral' : (left > right ? 'left' : 'right');
    out[key] = { mode, leftPeak: Number(left.toFixed(3)), rightPeak: Number(right.toFixed(3)) };
  }
  return out;
}

/** ACC-06：按当前表情状态选择分层中性基线（闭口/微张 × 注视居中/偏移）；无足够样本层回退全局基线 */
function calibrationLayerKey(frame) {
  const au = frame?.au || {};
  const parted = (au.AU25 || 0) >= 0.22 || (au.AU26 || 0) >= 0.22;
  const gaze = frame?.gaze || {};
  const centered = Math.abs(gaze.x || 0) <= 0.4 && Math.abs(gaze.y || 0) <= 0.4;
  return `${parted ? 'parted' : 'closed'}_${centered ? 'centered' : 'offcenter'}`;
}

/** ACC-07：若已加载离线训练的情绪模型则用 MLP 推理，否则回退可解释启发式 decodeEmotions */
function decodeEmotionsRuntime(au, asym) {
  if (state.emotionModel) return predictEmotionModel(state.emotionModel, au, asym);
  return decodeEmotions(au, asym);
}

/** 用（分层）校准中位数把原始 AU 转成“相对个人基线”的 AU（不修改原对象） */
function effectiveAU(au, layerKey = null) {
  const cal = state.calibration;
  if (!cal?.au) return au;
  const layerAu = layerKey ? cal.layers?.buckets?.[layerKey]?.au : null;
  const src = layerAu || cal.au;
  const out = Object.create(null);
  for (const k of AU_KEYS) {
    const median = src[k]?.median ?? cal.au[k]?.median ?? 0;
    out[k] = clamp01((au[k] || 0) - median);
  }
  return out;
}

/** 把校准样本按（口部状态 × 注视居中）分桶，计算每层中位数/MAD；样本 <30 的层不生效 */
function buildCalibrationLayers(samples) {
  const buckets = {};
  for (const s of samples || []) {
    const key = calibrationLayerKey({ au: s.au, gaze: s.gaze });
    if (!buckets[key]) buckets[key] = [];
    buckets[key].push(s);
  }
  const out = { version: 1, minSamples: 30, buckets: {} };
  for (const [key, list] of Object.entries(buckets)) {
    if (list.length < 30) continue;
    const au = {};
    for (const k of AU_KEYS) {
      const vals = list.map((s) => s.au?.[k] || 0).sort((a, b) => a - b);
      const median = vals[Math.floor(vals.length / 2)] || 0;
      const devs = vals.map((v) => Math.abs(v - median)).sort((a, b) => a - b);
      const mad = (devs[Math.floor(devs.length / 2)] || 0) * 1.4826;
      au[k] = { median, mad: Math.max(0.005, mad) };
    }
    out.buckets[key] = { samples: list.length, au };
  }
  return out;
}

function showSessionStoppedUI() {
  state.uiPhase = 'stopped';
  innerBlock.dataset.tone = 'neutral';
  innerEmo.textContent = '—';
  innerEmo.style.color = '';
  innerIntensity.textContent = '';
  narrative.textContent = tr('readout.stoppedNarrative', {}, '分析已结束。事件与报告仍可查看；点击「生成报告」导出本次会话。');
  readChips.innerHTML = '';
  tendency.hidden = true;
  confTag.textContent = tr('readout.confTagIdle', {}, '置信度 --');
  surfaceEmo.textContent = '—';
  surfaceEmo.style.color = '';
  surfaceSub.textContent = tr('readout.noLiveSignal', {}, '无实时信号');
  maskVal.textContent = '0%';
  maskBar.style.width = '0%';
  arousalVal.textContent = '0%';
  arousalBar.style.width = '0%';
  loadVal.textContent = '0%';
  loadBar.style.width = '0%';
  mTime.textContent = '00:00';
}

function resetAnalysisUI() {
  state.uiPhase = 'waiting';
  state.lastCurveNow = 0;
  eventList.innerHTML = emptyHintHtml();
  eventCount.textContent = tr('events.count', { n: 0 }, '0 个事件');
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
  innerIntensity.textContent = tr('readout.noLeak', {}, '无显著泄漏');
  narrative.textContent = tr('readout.waitingNarrative', {}, '系统正在等待第一个可用的面部信号。检测开始后，这里会显示对当下心理状态的推断。');
  readChips.innerHTML = '';
  tendency.hidden = true;
  confTag.textContent = tr('readout.confTagIdle', {}, '置信度 --');
  if (inferChip) inferChip.hidden = true;
  surfaceEmo.textContent = tr('readout.neutralEmo', {}, '平静');
  surfaceEmo.style.color = '';
  surfaceSub.textContent = tr('readout.waitingStable', {}, '等待稳定读数');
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
  curve.draw([], [], 0, { waitingText: tr('chart.waiting', {}, '等待数据流…') });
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
    // ACC-09：重置会话时钟时同步重置视频帧时间戳基准
    state.videoClockBase = state.mode === 'live' && video.videoWidth ? (Number.isFinite(video.currentTime) ? video.currentTime : 0) : 0;
    state.currentFrameMediaTime = null;
    state.lastFrameMediaTime = null;
  }

  if (clearUI) resetAnalysisUI();
}

/* ============================================================
   图表
   EXT-D-02：?render=worker 且支持 OffscreenCanvas/module Worker/transferControlToOffscreen 时
   雷达图与时间曲线在 Worker 中绘制；否则回退主线程 Canvas 2D（默认）。
   ============================================================ */
let radar;
let curve;
let chartClient = null;
state.chartRenderRequested = RENDER_MODE;
state.chartRendering = 'main';
state.chartRenderFallback = null;
state.chartRenderFailed = false;
state.chartRenderError = null;
state.chartStats = null;
if (RENDER_MODE === 'worker') {
  if (ChartWorkerClient.supported()) {
    chartClient = new ChartWorkerClient({
      radarCanvas,
      curveCanvas,
      lang: 'zh',
      onStats: (stats) => { state.chartStats = stats; },
      onError: (message) => { state.chartRenderFailed = true; state.chartRenderError = message; },
    });
    radar = chartClient.radar;
    curve = chartClient.curve;
    state.chartRendering = 'worker';
    state.chartStats = { radarDraws: 0, curveDraws: 0, radarInk: 0, curveInk: 0, updatedAt: 0 };
  } else {
    state.chartRenderFallback = 'offscreen-unsupported';
  }
}
if (!radar) {
  radar = new RadarChart(radarCanvas);
  curve = new CurveChart(curveCanvas);
}

/* EXT-D-02：?render=worker 时同一 Worker 渲染管线也接管叠加层 #overlay 与合成演示脸 #demoFace */
const overlayConfig = buildOverlayConfig(FaceLandmarker);
let layerClient = null;
state.layerRenderRequested = RENDER_MODE;
state.layerRendering = 'main';
state.layerRenderFallback = null;
state.layerRenderFailed = false;
state.layerRenderError = null;
state.layerStats = null;
if (RENDER_MODE === 'worker') {
  if (LayerWorkerClient.supported()) {
    try {
      layerClient = new LayerWorkerClient({
        overlayCanvas: overlay,
        demoFaceCanvas: demoFace,
        getOverlaySize: () => {
          if (!overlayRect) refreshOverlayRect();
          return overlayRect;
        },
        overlayConfig,
        lang: getLang(),
        onStats: (stats) => { state.layerStats = stats; },
        onError: (message) => { state.layerRenderFailed = true; state.layerRenderError = message; },
      });
      if (layerClient.failed) {
        state.layerRenderFailed = true;
        state.layerRenderError = layerClient.error || 'layer worker init failed';
        if (!layerClient.ownsOverlay && !layerClient.ownsDemo) {
          layerClient = null;
          state.layerRenderFallback = 'worker-failed';
        }
      } else {
        state.layerRendering = 'worker';
        state.layerStats = {
          overlayDraws: 0, demoDraws: 0, noFaceDraws: 0,
          overlayInk: 0, demoInk: 0, overlayW: 0, overlayH: 0, demoW: 0, demoH: 0, updatedAt: 0,
        };
      }
    } catch (err) {
      layerClient = null;
      state.layerRenderFailed = true;
      state.layerRenderError = String((err && err.message) || err);
      state.layerRenderFallback = 'worker-failed';
    }
  } else {
    state.layerRenderFallback = 'offscreen-unsupported';
  }
}

/* ============================================================
   UI 构建
   ============================================================ */
const auEls = {};
/** EXT-F-02：AU 名称按当前语言显示中文/英文（其余调用点同样复用） */
function auDisplayName(def) {
  if (!def) return '';
  return getLang() === 'en' ? def.en : def.name;
}
/** EXT-F-02：AU 卡片 title 按语言（中文保留“中文名 (English)”，英文只显示英文名） */
function auTitle(def) {
  if (!def) return '';
  return getLang() === 'en' ? `${def.key} · ${def.en}` : `${def.key} · ${def.name} (${def.en})`;
}
function buildAUGrid() {
  const frag = document.createDocumentFragment();
  for (const def of AU_DEFS) {
    const el = document.createElement('div');
    el.className = 'au-item';
    el.dataset.au = def.key;
    el.title = auTitle(def);
    el.innerHTML = `
      <div class="au-top">
        <span class="au-key">${def.key}</span>
        <span class="au-name">${esc(auDisplayName(def))}</span>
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
    row.dataset.emo = e.key;
    row.innerHTML = `
      <span class="name"><span class="emo-glyph" aria-hidden="true">${e.glyph || '•'}</span>${esc(localizedEmotionLabel(e, getLang()) || e.short)}</span>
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

// EXT-F-02：状态栏中文原文 → i18n key（未知文本原样显示）
const STATUS_TEXT_KEYS = {
  '系统待机': 'status.idle', '模型加载中': 'status.loading', '模型就绪': 'status.ready', '模型加载失败': 'status.loadFailed',
  '实时分析中': 'status.live', '演示运行中': 'status.demo', '连接摄像头': 'status.connecting', '已暂停': 'status.paused',
  '推理异常': 'status.inferenceError', '图形上下文丢失': 'status.glLost',
  '加载视觉运行时…': 'status.stageRuntime', '加载面部模型 (GPU)…': 'status.stageModelGpu', '加载面部模型 (CPU)…': 'status.stageModelCpu',
  'GPU 不可用，回退 CPU…': 'status.stageCpuFallback',
};
function statusLabel(text) {
  const key = STATUS_TEXT_KEYS[text];
  return key ? tr(key, {}, text) : text;
}
function setStatus(kind, text) {
  state.statusKind = kind;
  state.statusText = text;
  statusChip.dataset.state = kind;
  statusText.textContent = statusLabel(text);
  if (DEBUG_HOOKS) {
    window.__MX_STATUS = window.__MX_STATUS || [];
    window.__MX_STATUS.push({ t: Math.round(performance.now()), kind, text });
    if (window.__MX_STATUS.length > 80) window.__MX_STATUS.shift();
  }
}

let toastTimer = 0;
function toast(msg, kind = '', code = null) {
  let text = String(msg);
  if (code) {
    recordError(state, code, text);
    text = withErrorCode(text, code);
  }
  toastEl.textContent = text;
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
    // EXT-A-01：多人脸模式最多检测 2~5 张脸；默认模式仍为 2（1 主体 + 旁观者提示/遮罩）
    numFaces: MULTI_FACE_MODE ? MULTI_FACE_MAX : 2,
    // EXT-D-02：?delegate=auto|gpu|cpu（GPU 为 MediaPipe 的 WebGL 后端；cpu 跳过 GPU 尝试）
    delegate: DELEGATE_PREF,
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
      if (engine.delegate === 'CPU' && engine.delegateFallback) {
        toast(tr(engine.delegateRequested === 'gpu' ? 'model.gpuFallbackGpu' : 'model.gpuFallback', {}, engine.delegateRequested === 'gpu' ? 'GPU 推理不可用（?delegate=gpu），已回退到 CPU 模式' : 'GPU 推理不可用，已切换到 CPU 模式'), '', 'MX-E005');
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
      toast(tr('model.loadFailedToast', {}, '模型加载失败，仍可使用演示模式'), 'err', 'MX-E004');
      throw err;
    });
  return state.enginePromise;
}

/* ============================================================
   摄像头
   ============================================================ */
async function openCamera(deviceId, facingMode = 'user') {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error(tr('cam.unsupported', {}, '当前环境不支持摄像头（需通过 http://localhost 或 HTTPS 打开）'));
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
    camSelect.innerHTML = `<option value="">${esc(tr('cam.default', {}, '默认设备'))}</option>`;
    cams.forEach((d, i) => {
      const opt = document.createElement('option');
      opt.value = d.deviceId;
      opt.textContent = d.label || tr('cam.label', { n: i + 1 }, `摄像头 ${i + 1}`);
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
    camTag.textContent = state.mode === 'demo' ? tr('cam.synthetic', {}, '合成信号') : tr('cam.connected', {}, '已连接');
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
  if (!ensureConsent(startLive)) return;
  if (state.busy) return;
  const token = nextSessionToken();
  state.busy = true;
  try {
    stopReplay({ clear: false });
    cancelCalibration(false);
    cancelProbe(false);
    if (state.mode === 'demo') stopMediaOnly();
    btnStart.disabled = true;
    setStatus('loading', '连接摄像头');
    const engine = await ensureEngine();
    if (!isCurrentSession(token)) return;
    if (!engine) throw new Error(tr('error.modelNotReady', {}, '模型尚未就绪'));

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
      throw new Error(tr('cam.noFrame', {}, '摄像头未能提供画面，请检查设备占用、权限或浏览器设置'));
    }
    try {
      await video.play();
    } catch (err) {
      throw new Error(tr('cam.playBlocked', { reason: err?.message || tr('cam.unknownReason', {}, '未知原因') }, `视频播放被浏览器阻止：${err?.message || '未知原因'}`));
    }
    if (!isCurrentSession(token)) {
      stopStream(stream);
      return;
    }
    video.classList.add('ready');

    const track = stream.getVideoTracks()[0];
    track?.addEventListener?.('ended', () => {
      if (!isCurrentSession(token) || state.stream !== stream) return;
      toast(tr('cam.disconnectedToast', {}, '摄像头已断开或被系统回收，分析已停止'), 'err', 'MX-E007');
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
    toast(tr('cam.startedToast', {}, '分析已开始，请正对镜头'));
    if (state.capture?.fps && state.capture.fps < 45) {
      if (state.lowFpsTimer) clearTimeout(state.lowFpsTimer);
      state.lowFpsTimer = setTimeout(() => {
        state.lowFpsTimer = 0;
        if (!state.running || state.mode !== 'live') return;
        toast(tr('cam.lowFpsToast', { fps: Math.round(state.capture?.fps || 0) }, `当前采集约 ${Math.round(state.capture?.fps || 0)}fps，微表情可能被漏掉；60fps 摄像头更可靠`));
      }, 2200);
    }
  } catch (err) {
    if (!isCurrentSession(token)) return;
    console.error('[MICRO-X] 摄像头启动失败', err);
    let msg = tr('cam.startFailed', {}, '摄像头启动失败');
    if (err.name === 'NotAllowedError') msg = tr('cam.permissionDenied', {}, '摄像头权限被拒绝，请在浏览器站点设置中允许');
    else if (err.name === 'NotFoundError' || err.name === 'DevicesNotFoundError') msg = tr('cam.notFound', {}, '未找到可用摄像头，请尝试演示模式');
    else if (err.message) msg = err.message;
    toast(msg, 'err', errorCodeForCamera(err));
    openOnboard(err);
    setStatus(state.engine ? 'ready' : 'idle', state.engine ? '模型就绪' : '系统待机');
    stopMediaOnly();
    if (state.mode === 'demo') {
      state.mode = 'idle';
      state.demoSource = null;
      demoFace.hidden = true;
      btnDemo.textContent = i18nT('#btnDemo', '演示模式');
      btnDemo.classList.remove('is-on');
      sourceTag.textContent = 'CAMERA 01';
      camTag.textContent = tr('cam.disconnected', {}, '未连接');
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
  state.raf = 0;
  cancelVideoFrame();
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
  clearOverlayCanvas();
}

function stopSession() {
  nextSessionToken();
  cancelCalibration(false);
  cancelProbe(false);
  cancelGazeCalib();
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
  clearDemoFaceCanvas();
  clearOverlayCanvas();
  hudBottom.classList.remove('on');
  liveBadge.classList.remove('on');
  renderMultiFaceUI(0);
  showSessionStoppedUI();
  state.capture = null;
  camTag.textContent = tr('cam.disconnected', {}, '未连接');
  camTag.classList.remove('live');
  sourceTag.textContent = 'CAMERA 01';
  mFace.textContent = '--';
  mFps.textContent = '0';
  mTime.textContent = '00:00';
  btnStart.textContent = i18nT('#btnStart', '启动摄像头');
  btnStart.classList.remove('is-stop');
  btnDemo.textContent = i18nT('#btnDemo', '演示模式');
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
  if (!ensureConsent(startDemo)) return;
  if (state.mode === 'demo') return;
  nextSessionToken();
  stopReplay({ clear: false });
  cancelCalibration(false);
  cancelProbe(false);
  stopMediaOnly();
  state.demoSource = new DemoSource();
  state.mode = 'demo';
  demoFace.hidden = false;
  video.style.visibility = 'hidden';
  sourceTag.textContent = 'SYNTHETIC SIGNAL';
  camTag.textContent = tr('cam.synthetic', {}, '合成信号');
  camTag.classList.remove('live');
  state.capture = null;
  beginSession();
  btnDemo.textContent = tr('btn.demoExit', {}, '退出演示');
  btnDemo.classList.add('is-on');
  setStatus('demo', '演示运行中');
  toast(tr('demo.startedToast', {}, '演示模式：使用合成面部信号驱动分析链路'));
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
  calibSamples.textContent = c.samples.length ? tr('calib.samples', { n: c.samples.length }, `有效样本 ${c.samples.length} 帧`) : tr('calib.waitingFace', {}, '等待清晰人脸…');
}

function startCalibration({ auto = false } = {}) {
  if (!state.running || state.mode !== 'live') {
    if (!auto) toast(tr('calib.needCamera', {}, '校准需要先启动摄像头'), 'err');
    return;
  }
  if (MULTI_FACE_MODE) {
    if (!auto) toast(tr('mf.calibDisabled', {}, '多人脸模式下已停用全局校准：每张脸使用自己的自适应基线，避免把一人的基线套给其他人'), 'err');
    return;
  }
  if (state.calib.active) return;
  cancelProbe(false);
  clearPendingGroups();

  // 不要把旧校准直接丢掉：先暂存，跳过/样本不足时恢复
  const previous = state.calibration;
  // ACC-15：记录被门控拒绝的样本原因，样本不足时给出可操作提示
  state.calib = { active: true, start: perfNow(), duration: 8, samples: [], rejected: { pose: 0, mouth: 0, blink: 0, quality: 0 }, tick: 0, previous };
  state.detector.reset();
  markWorkerReset();
  state.surfaceInit = false;
  state.surfaceDecoded = null;
  state.reading = null;
  state.leakStrength = 0;
  state.leakEmotion = null;
  state.uiPhase = 'calibrating';

  calibOverlay.hidden = false;
  if (calibSamples) calibSamples.textContent = tr('calib.waitingFace', {}, '等待清晰人脸…');
  btnCalib.disabled = true;
  innerBlock.dataset.tone = 'neutral';
  innerEmo.textContent = '—';
  innerIntensity.textContent = '';
  narrative.textContent = tr('calib.narrative', {}, '正在采集中性基线，请保持放松并看向镜头…');
  readChips.innerHTML = '';
  tendency.hidden = true;
  confTag.textContent = tr('calib.tag', {}, '校准中');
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
  btnCalib.disabled = MULTI_FACE_MODE;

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
    // ACC-16：在同样的中性校准样本上拟合“头姿 → 左右不对称偏置”模型
    cal.asymModel = fitAsymBias(c.samples, ASYM_KEYS);
    // ACC-06：分层中性基线（闭口/微张 × 注视居中/偏移），样本不足的层自动忽略
    cal.layers = buildCalibrationLayers(c.samples);
    // ACC-03/19：几何特征中性基线（中位数/MAD），仅当样本含足够几何数据时生成
    cal.geometry = fitGeometryBaseline(c.samples);
  }

  const fallback = c.previous || null;
  state.calibration = cal || fallback;
  persistProfileCalibration();

  // 校准不计入分析时长：时钟、统计、事件、缩略图、曲线全部清空
  resetAnalysisData({ resetClock: true, clearUI: true });
  state.detector.reset();
  markWorkerReset();
  if (state.calibration) state.detector.applyCalibration(state.calibration);

  if (cal) toast(tr('calib.doneToast', { n: c.samples.length }, `中性基线校准完成（${c.samples.length} 帧），计时重新开始`));
  else if (skipped) toast(tr(fallback ? 'calib.skipFallback' : 'calib.skipAdaptive', {}, fallback ? '已跳过校准，沿用上一次基线' : '已跳过校准，使用自适应基线'));
  else {
    const r = c.rejected || {};
    const reasons = [];
    if (r.pose) reasons.push(tr('calib.rejPose', { n: r.pose }, `姿态${r.pose}`));
    if (r.mouth) reasons.push(tr('calib.rejMouth', { n: r.mouth }, `口部${r.mouth}`));
    if (r.blink) reasons.push(tr('calib.rejBlink', { n: r.blink }, `眨眼${r.blink}`));
    if (r.quality) reasons.push(tr('calib.rejQuality', { n: r.quality }, `画质${r.quality}`));
    const detail = reasons.length ? tr('calib.rejectedDetail', { reasons: reasons.join('/') }, `（门控剔除：${reasons.join('/')} 帧）`) : '';
    toast(tr(fallback ? 'calib.insufficientFallback' : 'calib.insufficientAdaptive', {}, fallback ? '有效样本不足，沿用上一次基线' : '有效样本不足，已改用自适应基线') + detail, 'err');
  }
}

function cancelCalibration(showToast = false) {
  if (!state.calib.active) return;
  state.calib.active = false;
  if (state.calib.tick) clearInterval(state.calib.tick);
  state.calib.tick = 0;
  state.uiPhase = 'calibCancelled';
  calibOverlay.hidden = true;
  btnCalib.disabled = MULTI_FACE_MODE;
  state.detector.reset();
  markWorkerReset();
  if (state.calibration) state.detector.applyCalibration(state.calibration);
  innerBlock.dataset.tone = 'neutral';
  innerEmo.textContent = '—';
  innerIntensity.textContent = '';
  narrative.textContent = tr('calib.cancelledNarrative', {}, '校准已取消，继续分析。');
  readChips.innerHTML = '';
  tendency.hidden = true;
  confTag.textContent = tr('readout.confTagIdle', {}, '置信度 --');
  if (showToast) {
    toast(tr(state.calibration ? 'calib.cancelFallback' : 'calib.cancelAdaptive', {}, state.calibration ? '已取消校准，沿用上一次基线' : '已取消校准，使用自适应基线'));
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
    toast(tr('probe.needSession', {}, '引导观察需要先启动摄像头或演示模式'), 'err');
    return;
  }
  if (state.calib.active) {
    toast(tr('probe.needCalib', {}, '请先完成中性基线校准'), 'err');
    return;
  }
  if (!state.running) {
    toast(tr('probe.needResume', {}, '请先继续分析，再开始引导观察'), 'err');
    return;
  }
  if (state.probe.active) return;

  // 默认 fixed：保持既有四段固定顺序；adaptive：EIG 自适应选题；randomized-block：随机化区组（确定性 seed）
  const mode = PROBE_MODE;
  let planKeys = [];
  let plan = null;
  if (mode === 'adaptive') {
    plan = buildRandomizedProbePlan({ design: 'randomized-block', tasks: PROBE_TASK_IDS, blocks: 1, seed: PROBE_SEED });
  } else if (mode === 'randomized-block') {
    plan = buildRandomizedProbePlan({ design: 'randomized-block', tasks: PROBE_TASK_IDS, blocks: 1, seed: PROBE_SEED });
    planKeys = plan.available ? plan.items.map((it) => it.taskId).filter((id) => PROBE_BY_ID[id]) : [...LEGACY_PROBE_IDS];
  } else {
    plan = buildRandomizedProbePlan({ design: 'fixed', tasks: LEGACY_PROBE_IDS, blocks: 1, seed: PROBE_SEED });
    planKeys = [...LEGACY_PROBE_IDS];
  }
  const prior = probeUniformPosterior();
  state.probe = {
    active: true, index: -1, start: 0, duration: 0, current: null, results: [], tick: 0, timer: 0, lastAdvanceAt: 0,
    mode, seed: PROBE_SEED, maxSteps: mode === 'adaptive' ? ACTIVE_PROBE_DEFAULTS.adaptiveSteps : planKeys.length,
    plan, planKeys, prior, posterior: { ...prior }, log: [], analysis: null, timeline: null,
  };
  probeOverlay.hidden = false;
  btnProbe.classList.add('is-on');
  if (mode === 'adaptive') {
    const first = chooseAdaptiveProbeKey();
    if (!first) { finishProbe(); return; }
    state.probe.planKeys.push(first);
    beginProbePhase(0);
  } else {
    if (!state.probe.planKeys.length) state.probe.planKeys = [...LEGACY_PROBE_IDS];
    beginProbePhase(0);
  }
}

function beginProbePhase(i) {
  if (!state.probe.active || i < 0 || i >= probeTotalSteps()) return;
  const key = state.probe.planKeys[i] || (state.probe.mode === 'adaptive' ? null : LEGACY_PROBE_IDS[i]);
  const step = probeStepFor(key);
  if (!step) return;
  clearProbeTimers();
  const now = perfNow();
  const pNow = probePosteriorObj();
  const eigRes = expectedInformationGain(pNow, step.key, { states: PROBE_STATES, outcomes: PROBE_OUTCOMES });
  state.probe.index = i;
  state.probe.start = now;
  state.probe.duration = step.dur;
  state.probe.current = {
    key: step.key,
    taskId: step.key,
    title: step.title,
    start: now,
    tStart: probeClockTime(now),
    dur: step.dur,
    samples: 0,
    auSum: Object.create(null),
    emoSum: Object.create(null),
    stressSum: 0,
    loadSum: 0,
    arousalSum: 0,
    maxLeak: 0,
    events: [],
    eigBefore: eigRes.available ? eigRes.eig : null,
    entropyBefore: eigRes.available ? eigRes.entropyBefore : null,
    expectedPosteriorEntropy: eigRes.available ? eigRes.expectedPosteriorEntropy : null,
    posteriorBefore: { ...pNow },
    posteriorAfter: null,
    entropyAfter: eigRes.available ? eigRes.entropyBefore : null,
    infoGain: null,
    predictedProbability: null,
    outcome: null,
    responseScore: null,
    selfReport: null,
    tEnd: null,
  };
  // 重置自报按钮选中态，每段最多可选 1 次（可选，不阻塞计时/推进）
  if (probeSelf) {
    for (const b of probeSelf.querySelectorAll('[data-probe-self]')) {
      b.classList.remove('is-on');
      b.setAttribute('aria-pressed', 'false');
    }
  }

  const localized = probeStepText(step);
  const total = probeTotalSteps();
  probeStep.textContent = tr('probe.step', { i: i + 1, total }, `第 ${i + 1} / ${total} 段`);
  probeTitle.textContent = localized.title;
  probePrompt.textContent = localized.prompt;
  probeHint.textContent = localized.hint;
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
  p.tStart = Number.isFinite(Number(p.tStart)) && Number(p.tStart) >= 0 ? Number(p.tStart) : 0;
  p.tEnd = Math.max(p.tStart, probeClockTime(perfNow()));
  p.invalid = p.samples < 30;
  p.partial = !p.skipped && p.elapsed < p.dur * 0.5;

  // 候选批次 90：把本段响应量化为离散结果（low/mid/high），有效段按贝叶斯更新后验；跳过段不更新
  const q = quantizeProbeResponse(
    { stress: p.stress, load: p.load, arousal: p.arousal, maxLeak: p.maxLeak },
    { outcomes: PROBE_OUTCOMES },
  );
  p.responseScore = q.available ? q.score : null;
  p.quantized = q.available;
  p.outcome = (!p.skipped && q.available && p.samples > 0) ? q.outcome : null;
  // P0-4：用户自报仅作为研究标签记录，不参与后验更新（后验仍由启发式似然 + 面部派生 outcome 计算）
  p.selfReport = p.selfReport && typeof p.selfReport === 'object' ? p.selfReport : null;
  p.posteriorAfter = null;
  p.infoGain = null;
  p.entropyAfter = p.entropyBefore;
  p.predictedProbability = null;
  if (p.outcome != null) {
    const upd = updateProbePosterior(
      p.posteriorBefore || probePosteriorObj(), p.key, p.outcome,
      { states: PROBE_STATES, outcomes: PROBE_OUTCOMES },
    );
    if (upd.available) {
      p.posteriorAfter = upd.posterior;
      p.entropyAfter = upd.entropyAfter;
      p.infoGain = upd.infoGain;
      p.predictedProbability = upd.predictedProbability;
      state.probe.posterior = { ...upd.posterior };
    }
  }
  state.probe.log.push({
    step: state.probe.index + 1, taskId: p.key, outcome: p.outcome, skipped: p.skipped,
    selfReport: p.selfReport || null,
    tStart: p.tStart, tEnd: p.tEnd,
    eigBefore: p.eigBefore, entropyBefore: p.entropyBefore,
    infoGain: p.infoGain, posteriorAfter: p.posteriorAfter,
    entropyAfter: p.entropyAfter, predictedProbability: p.predictedProbability,
    responseScore: p.responseScore, samples: p.samples, invalid: p.invalid, partial: p.partial,
  });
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
  if (state.probe.mode === 'adaptive') {
    if (next >= state.probe.maxSteps) {
      finishProbe();
      return;
    }
    // 自适应：按当前后验为接下来的索引补齐 EIG 最高且未使用的任务（跳过准备间隙时也保持计划可解释）
    while (state.probe.planKeys.length <= next) {
      const key = chooseAdaptiveProbeKey();
      if (!key) break;
      state.probe.planKeys.push(key);
    }
    if (next >= state.probe.planKeys.length) {
      finishProbe();
      return;
    }
  } else if (next >= state.probe.planKeys.length) {
    finishProbe();
    return;
  }
  state.probe.index = next;
  const total = probeTotalSteps();
  probeStep.textContent = tr('probe.step', { i: next + 1, total }, `第 ${next + 1} / ${total} 段`);
  probeTitle.textContent = tr('probe.nextTitle', {}, '准备下一段');
  probePrompt.textContent = tr('probe.nextPrompt', {}, '深呼吸，放松一下，下一段马上开始。');
  probeHint.textContent = tr('probe.nextHint', {}, '保持自然，不需要刻意表演');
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
  recomputeProbeAnalysis();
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
  recomputeProbeAnalysis();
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
  state.probe.log = [];
  state.probe.analysis = null;
  state.probe.timeline = null;
  state.probe.posterior = { ...(state.probe.prior || probeUniformPosterior()) };
  probeOverlay.hidden = true;
  btnProbe.classList.remove('is-on');
  if (showToast) toast(tr('probe.ended', {}, '已结束引导观察'));
}

function topEmotionOf(p) {
  const en = getLang() === 'en';
  let best = { key: 'neutral', label: en ? 'Steady' : '平静', labelEn: 'Steady', color: '#7c8aa5', score: 0 };
  for (const e of EMOTIONS) {
    const v = p.emoAvg?.[e.key] || 0;
    if (v > best.score) best = { key: e.key, label: en ? (e.labelEn || e.label) : e.label, labelEn: e.labelEn, color: e.color, score: v };
  }
  return best;
}

function renderProbeResults() {
  const res = state.probe.results;
  if (!res.length) return;
  const en = getLang() === 'en';
  const usable = res.filter((r) => !r.skipped && !r.invalid);
  const base = usable.find((r) => r.key === 'baseline');
  const stress = usable.find((r) => r.key === 'stress');
  const joy = usable.find((r) => r.key === 'joy');
  const suppress = usable.find((r) => r.key === 'suppress');
  const statusOf = (p) => p.skipped
    ? (en ? ' (skipped)' : '（跳过）')
    : p.invalid
      ? (en ? ' (insufficient samples)' : '（样本不足）')
      : p.partial
        ? (en ? ' (incomplete)' : '（未完成）')
        : '';

  const cards = res.map((p) => {
    const e = topEmotionOf(p);
    return `<div class="probe-phase">
      <span>${esc(probeTitleFor(p.key) || p.title)}${statusOf(p)}</span>
      <b style="color:${e.color}">${esc(e.label)}</b>
      <small>${en
        ? `Stress ${Math.round(p.stress)} · Load ${Math.round(p.load)}<br>Micro-events ${p.events.length} · Samples ${p.samples}`
        : `压力 ${Math.round(p.stress)} · 负荷 ${Math.round(p.load)}<br>微表情 ${p.events.length} 次 · 样本 ${p.samples}`}</small>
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
    addRow(en ? 'Stress segment · Stress' : '压力段 · 压力', stress.stress, 100, (stress.stress - base.stress) / 100);
    addRow(en ? 'Stress segment · Brow' : '压力段 · 眉间', stress.auAvg.AU4, 1, stress.auAvg.AU4 - base.auAvg.AU4);
    addRow(en ? 'Stress segment · Lips' : '压力段 · 唇部', stress.auAvg.AU23, 1, stress.auAvg.AU23 - base.auAvg.AU23);
  }
  if (base && joy) {
    const b = (base.auAvg.AU6 + base.auAvg.AU12) / 2;
    const v = (joy.auAvg.AU6 + joy.auAvg.AU12) / 2;
    addRow(en ? 'Joy segment · Eye-corner smile' : '愉悦段 · 眼角笑', v, 1, v - b, '%', '#ffd166');
  }
  if (base && suppress) {
    addRow(en ? 'Suppression segment · Peak leak' : '克制段 · 泄漏峰值', suppress.maxLeak, 100, (suppress.maxLeak - base.maxLeak) / 100);
  }

  const notes = [];
  if (!base) {
    notes.push(en
      ? 'No valid natural baseline (skipped or insufficient samples), so changes relative to baseline were not computed; run it again and keep the baseline segment valid.'
      : '没有有效的自然基线（被跳过或样本不足），因此不计算“相对基线”的差值；请重新跑一遍并保持自然基线段有效。');
  }
  if (base && stress) {
    const d = stress.stress - base.stress;
    if (d > 8) {
      notes.push(en
        ? `The stress indicator in the stress-recall segment was ${Math.round(d)} points above the natural baseline, with more visible brow and lip tension.`
        : `压力回忆段的压力指标比自然基线高 ${Math.round(d)} 分，眉间、唇部的收紧也更明显。`);
    }
  }
  if (base && joy) {
    const b = (base.auAvg.AU6 + base.auAvg.AU12) / 2;
    const v = (joy.auAvg.AU6 + joy.auAvg.AU12) / 2;
    if (v - b > 0.04) {
      notes.push(en
        ? 'In the joyful-memory segment, coordinated lifting of the eye area and mouth corners was clearer than at baseline, more like a spontaneous smile.'
        : '愉悦回忆段，眼周与嘴角的协同上扬比基线更明显，更像自发性的笑。');
    }
  }
  if (suppress && suppress.events.length > 0) {
    notes.push(en
      ? `${suppress.events.length} rapid facial changes appeared in the suppression segment. The surface looked calm, but managing the expression was not completely effortless.`
      : `克制段出现了 ${suppress.events.length} 次快速面部变化。表层看起来平静，但表情管理并不完全轻松。`);
  }
  if (!notes.length) {
    notes.push(en
      ? 'No sufficiently consistent differences emerged across segments. The prompts may not have resonated, lighting or posture may have changed, or this person\'s expressivity may simply be flatter.'
      : '各段之间没有出现足够稳定的差异。可能是提示词没有触动、光线或姿态变化，也可能是个体表达本身较平缓。');
  }

  const probeMode = state.probe.mode || 'fixed';
  if (state.probe.log?.length && !state.probe.analysis) recomputeProbeAnalysis();
  const ap = state.probe.analysis || null;
  const totalPlan = probeTotalSteps();
  const subtitle = probeMode === 'fixed'
    ? (en ? `Four prompts · 10–12 s each · ${res.length} segments in total` : `四段提示词 · 每段 10–12 秒 · 共 ${res.length} 段`)
    : (en
      ? `${totalPlan} planned segments · ${probeMode === 'adaptive' ? 'EIG-adaptive selection' : 'randomized blocks'} · ${res.length} recorded`
      : `${totalPlan} 段计划 · ${probeMode === 'adaptive' ? 'EIG 自适应选题' : '随机化区组'} · 已记录 ${res.length} 段`);
  const modeLabel = probeMode === 'adaptive'
    ? (en ? 'EIG-adaptive selection' : '后验 EIG 自适应选题')
    : probeMode === 'randomized-block'
      ? (en ? 'Randomized block' : '随机化区组')
      : (en ? 'Fixed 4-segment battery' : '固定四段电池');
  const timelineRecs = ap?.taskTimeline?.records || [];
  const timelinePreview = timelineRecs.slice(0, 8).map((r) => `${r.taskId}@${r.t}s:${r.phase}${r.skipped ? (en ? '(skipped)' : '（跳过）') : ''}`).join(en ? ', ' : '，');
  const analysisStats = ap && ap.available
    ? (en
      ? `Steps ${ap.stepCount} (skipped ${ap.skippedSteps}) · MAP ${ap.mapState} p=${ap.mapProbability} · mean EIG ${ap.meanSelectedEig} bits · entropy reduction ${ap.entropyReduction} bits · replay ${ap.replayOk ? 'consistent' : `mismatch ${ap.mismatches.length}`}`
      : `有效步骤 ${ap.stepCount}（跳过 ${ap.skippedSteps}）· MAP ${ap.mapState} p=${ap.mapProbability} · 平均 EIG ${ap.meanSelectedEig} bits · 熵下降 ${ap.entropyReduction} bits · 离线复算${ap.replayOk ? '一致' : `不一致 ${ap.mismatches.length} 处`}`)
    : (en ? `Analysis unavailable: ${ap?.reason || 'no-valid-steps'}` : `分析不可用：${ap?.reason || 'no-valid-steps'}`);
  const analysisHtml = `<div class="report-section" data-probe-analysis>
      <h3>${en ? 'Active Probe Analysis Package (Synthetic Toolchain)' : '主动探测分析包（合成工具链）'}</h3>
      <p class="report-note">${esc(modeLabel)} · ${en ? `recorded ${res.length} / ${totalPlan} segments` : `已记录 ${res.length} / ${totalPlan} 段`}</p>
      <p class="report-note" data-probe-analysis-stats>${esc(analysisStats)}</p>
      ${timelineRecs.length ? `<p class="report-note" data-probe-timeline>${en ? 'Task timeline: ' : '任务时间轴：'}${esc(timelinePreview)}${timelineRecs.length > 8 ? (en ? ` …(+${timelineRecs.length - 8} more)` : ` …（共 ${timelineRecs.length} 条）`) : ''}</p>` : ''}
      <p class="report-note">${en
        ? 'The analysis package replays discrete response bins and posterior updates from synthetic/heuristic likelihood tables for offline recalculation only; it does not establish real mind-reading, accuracy, diagnosis, or lie-detection validity (real data pending ACC-02).'
        : '该分析包按合成/启发式似然表重放离散结果与后验更新，仅用于离线复算；不代表真实读心、真实准确率、诊断或测谎结论（真实数据待 ACC-02）。'}</p>
    </div>`;

  probeBody.innerHTML = `
    <h2><i class="tick"></i>${en ? 'Guided Probe Results' : '引导观察结果'}</h2>
    <p class="report-note" style="margin-top:0">${esc(subtitle)}</p>
    <div class="probe-grid">${cards}</div>
    <div class="report-section">
      <h3>${en ? 'Changes Relative to the Natural Baseline' : '相对自然基线的变化'}</h3>
      <div class="probe-compare">${rows.join('') || `<p class="report-note">${en ? 'Not enough comparison data.' : '没有足够的对比数据。'}</p>`}</div>
    </div>
    <div class="report-section">
      <h3>${en ? 'Observations (Conservative)' : '观察结论（保守）'}</h3>
      <p class="ev-narrative">${notes.map(esc).join(' ')}</p>
    </div>
    ${analysisHtml}
    <div class="report-actions">
      <button class="primary-btn" data-probe-again>${en ? 'Run Again' : '再来一次'}</button>
      <button class="ghost-btn" data-probe-export>${en ? 'Export Analysis Package' : '导出分析包'}</button>
      <button class="ghost-btn" data-probe-close>${en ? 'Close' : '关闭'}</button>
    </div>
    <p class="report-note">${en
      ? 'This is a comparison between prompts and facial responses, not mind-reading. A single result is affected by lighting, posture, fatigue, and familiarity with the topic; combine repeated observations and do not use it to judge whether someone is honest.'
      : '这是“提示词—面部反应”的对比，不是读心。单次结果会受光线、姿态、疲劳、话题熟悉度影响；请结合多次观察，不要据此判断他人是否诚实。'}</p>`;

  if (!probeDialog.open) probeDialog.showModal();
}

/* ============================================================
   会话生命周期
   ============================================================ */
/** 统一检测器工厂（REV-01/02/05）：灵敏度、时序模式与个体校准只在此处装配 */
function createDetector() {
  const det = new MicroDetector({ sensitivity: state.sensitivity, temporalMode: state.temporalMode });
  if (state.calibration) det.applyCalibration(state.calibration);
  markWorkerReset();
  return det;
}

function beginSession() {
  clearPendingGroups();
  stopReplay({ clear: false });
  // EXT-D-01：Worker 模式预热加载客户端（失败自动回退主线程）
  if (WORKER_MODE && !state.workerFailed) ensureWorker();
  state.running = true;
  state.paused = false;
  state.sessionStart = perfNow();
  state.stopAt = 0;
  state.lastIngestAt = 0;
  state.lastRender = 0;
  state.lastCurveAt = 0;
  state.lastCurveDraw = 0;
  state.lastSurfaceDecode = -1;
  state.lastThumbAt = 0;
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

  // REV-01/05：不再在会话开始时清空 state.calibration；档案里的基线会在这里被应用
  state.detector = createDetector();
  state.calib = { active: false, start: 0, duration: 8, samples: [], rejected: { pose: 0, mouth: 0, blink: 0, quality: 0 }, tick: 0 };
  state.probe = { active: false, index: -1, start: 0, duration: 0, current: null, results: [], tick: 0, timer: 0 };
  calibOverlay.hidden = true;
  probeOverlay.hidden = true;
  btnProbe.classList.remove('is-on');
  btnCalib.disabled = MULTI_FACE_MODE;
  btnCalib.title = MULTI_FACE_MODE ? tr('mf.calibTitle', {}, '多人脸模式：每张脸独立自适应基线，全局中性校准已停用') : tr('calib.recalibTitle', {}, '重新校准中性基线');
  // REV-03/06：会话级字段统一由 resetSessionRuntime 清理，避免上一会话的标注/片段/统计串入
  resetSessionRuntime(state);
  reviewState.checked.clear();

  eventList.innerHTML = emptyHintHtml();
  eventCount.textContent = tr('events.count', { n: 0 }, '0 个事件');
  auGrid.querySelectorAll('.au-item').forEach((el) => el.classList.remove('hot', 'has-peak'));
  for (const k in auEls) {
    auEls[k].bar.style.width = '0%';
    auEls[k].val.textContent = '0.00';
    auEls[k].peak.style.left = '0%';
  }
  innerBlock.dataset.tone = 'neutral';
  innerEmo.textContent = '—';
  innerIntensity.textContent = '';
  narrative.textContent = tr('readout.waitingNarrative', {}, '系统正在等待第一个可用的面部信号。检测开始后，这里会显示对当下心理状态的推断。');
  readChips.innerHTML = '';
  tendency.hidden = true;
  confTag.textContent = tr('readout.confTagIdle', {}, '置信度 --');
  if (inferChip) inferChip.hidden = true;
  surfaceEmo.textContent = tr('readout.neutralEmo', {}, '平静');
  surfaceSub.textContent = tr('readout.waitingStable', {}, '等待稳定读数');
  radar.values = new Array(EMOTIONS.length).fill(0);
  radar.ghost = new Array(EMOTIONS.length).fill(0);
  radar.draw();

  stageEmpty.classList.add('hide');
  hudBottom.classList.add('on');
  liveBadge.classList.add('on');
  btnStart.textContent = tr('btn.stop', {}, '结束分析');
  btnStart.classList.add('is-stop');
  btnStart.disabled = false;
  if (state.mode === 'live') setStatus('live', '实时分析中');
  // EXT-A-01：多人脸模式首次启动时明确说明分析范围与知情要求
  if (MULTI_FACE_MODE && !state.multiFaceNoticeShown) {
    state.multiFaceNoticeShown = true;
    toast(tr('mf.notice', { max: MULTI_FACE_MAX }, `多人脸独立分析已启用：最多跟踪 ${MULTI_FACE_MAX} 张人脸，每张脸独立检测/基线/判读；请确保已获得所有在场者同意`));
  }
  renderMultiFaceUI(0);

  cancelAnimationFrame(state.raf);
  state.raf = 0;
  cancelVideoFrame();
  if (state.mode === 'live') {
    // ACC-09：实时模式以视频帧时间戳为时间基准；优先使用 requestVideoFrameCallback
    state.videoClockBase = Number.isFinite(video.currentTime) ? video.currentTime : 0;
    state.currentFrameMediaTime = null;
    state.lastFrameMediaTime = null;
    state.lastVideoTime = -1;
    scheduleLiveFrame();
  } else {
    state.raf = requestAnimationFrame(loop);
  }

  if (state.mode === 'demo') {
    if (state.demoTimer) clearInterval(state.demoTimer);
    // 双保险：某些环境（后台标签页 / 无合成器的无头浏览器）rAF 可能不触发
    state.demoTimer = setInterval(() => {
      if (!state.running || state.paused || state.mode !== 'demo') return;
      tickDemo();
    }, 33);
  }

  // REV-01：已有个体基线时直接沿用；仅首次（无基线）自动进入校准
  // EXT-A-01：多人脸模式每张脸使用独立自适应基线，跳过全局 8s 校准
  if (state.mode === 'live' && !state.calibration && !MULTI_FACE_MODE) startCalibration({ auto: true });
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
    // ACC-09：视频仍在播放（currentTime 在暂停期间前进），同步平移视频时间戳基准
    if (state.mode === 'live') state.videoClockBase = (state.videoClockBase || 0) + pausedFor;
    state.currentFrameMediaTime = null;
    state.lastFrameMediaTime = null;
    state.demoSource?.reset?.();
    state.detector.reset();
    markWorkerReset();
    if (state.calibration) state.detector.applyCalibration(state.calibration);
    // 暂停/恢复后每张脸以全新门控/检测器状态继续（保留轨道 ID 与历史统计）
    state.multiFace?.resetStreams?.();
    state.paused = false;
    state.running = true;
    state.lastIngestAt = 0;
    state.lastVideoTime = -1;
    state.lastTick = 0;
    state.fpsFrames = 0;
    state.fpsAt = perfNow();
    liveBadge.classList.add('on');
    btnStart.textContent = tr('btn.stop', {}, '结束分析');
    btnStart.classList.add('is-stop');
    setStatus(state.mode === 'demo' ? 'demo' : 'live', state.mode === 'demo' ? '演示运行中' : '实时分析中');
    scheduleLiveFrame();
  } else {
    state.running = false;
    state.paused = true;
    state.pauseAt = perfNow();
    cancelAnimationFrame(state.raf);
    state.raf = 0;
    cancelVideoFrame();
    cancelCalibration(false);
    cancelProbe(false);
    cancelGazeCalib();
    state.multiFace?.resetStreams?.();
    liveBadge.classList.remove('on');
    renderMultiFaceUI(0);
    btnStart.textContent = tr('btn.resume', {}, '继续分析');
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
qualityCanvas.width = 128;
qualityCanvas.height = 72;
const qualityCtx = qualityCanvas.getContext('2d', { willReadFrequently: true });
// EXT-C-06：128×72 降采样足以覆盖眼周/口周区域；每 0.25s 采样一次，仅在采样时读取像素
function sampleImageQuality(landmarks) {
  if (!video.videoWidth || !video.videoHeight || !qualityCtx) return null;
  try {
    qualityCtx.drawImage(video, 0, 0, 128, 72);
    const img = qualityCtx.getImageData(0, 0, 128, 72);
    // 纯函数 analyzeFrameQuality() 计算全局画质 + 反光/遮挡/人脸过小
    return analyzeFrameQuality(img, landmarks);
  } catch {
    return null;
  }
}

/** EXT-C-06：节流的整帧像素画质采样 + 现场提示（单脸与多人脸共用；多人脸以最大人脸区域估计） */
function sampleFrameQuality(now, landmarks) {
  if (now - state.lastImgQualityAt < 0.25) return state.imgQuality;
  state.lastImgQualityAt = now;
  // EXT-C-06：画质套件（亮度/对比度/清晰度 + 镜片反光/口鼻遮挡/人脸过小）
  const q = sampleImageQuality(landmarks);
  if (!q) return state.imgQuality;
  const prev = state.imgIssues || {};
  state.imgQuality = q.score;
  state.imgIssues = {
    glare: q.glare, occlusion: q.occlusion, faceTooSmall: q.faceTooSmall,
    glareFrac: q.glareFrac, faceSize: q.faceSize, mouthGrad: q.mouthGrad, cheekGrad: q.cheekGrad,
  };
  for (const k of ['glare', 'occlusion', 'faceTooSmall']) {
    if (q[k] && !prev[k]) state.qualityIssueCounts[k] = (state.qualityIssueCounts[k] || 0) + 1;
  }
  // EXT-A-07 / EXT-C-06：低光/模糊/反光/遮挡/人脸过小的现场提示（节流 10 秒，避免刷屏）
  const msgs = qualityIssueMessages(q, getLang());
  if (now > 2.5 && now - (state.lastQualityWarnAt || -99) > 10 && (msgs.length || q.score < 0.3)) {
    state.lastQualityWarnAt = now;
    toast(msgs.length ? msgs[0] : tr('quality.poorToast', {}, '画面偏暗、对比度低或模糊：请增加光线、擦净镜头或靠近一些'), 'err');
  }
  return state.imgQuality;
}

/* ============================================================
   EXT-A-01：多人脸独立分析接入（?multiface=1）
   - 每张脸在 MultiFaceAnalyzer 内有独立检测器、门控、自适应基线与事件/判读；
   - 这里负责把各轨道事件写入会话事件流（带 faceId/trackId），并把当前主读轨道
     投影为单脸 UI/报告读取的 state 字段；单脸管线与 Worker 在多人脸模式下不运行。
   ============================================================ */
function multiFacePrimaryTrack(tracks) {
  if (state.multiFacePrimaryManual && state.multiFacePrimaryId) {
    const pinned = tracks.find((t) => t.id === state.multiFacePrimaryId);
    if (!pinned || !pinned.visible || pinned.excluded) {
      state.multiFacePrimaryManual = false;
      state.multiFacePrimaryId = null;
    }
  }
  const primary = selectPrimaryTrack(tracks, {
    manual: state.multiFacePrimaryManual,
    manualId: state.multiFacePrimaryId,
    previousId: state.multiFacePrimaryId,
  });
  state.multiFacePrimaryId = primary ? primary.id : null;
  return primary;
}

/** 批次 82：多源一致性弱化——冲突/证据不足时限制判读置信度、降档并建议拒识（不修改既有 confidenceRaw） */
function applyConsensusToReading(reading, consensus) {
  if (!reading || !consensus) return reading;
  reading.consensus = consensus;
  if (consensus.weakened) {
    const cap = CONSENSUS_CONFIG.weakenedConfidenceCap;
    const c = Math.min(Number.isFinite(Number(reading.confidence)) ? Number(reading.confidence) : 0, cap);
    reading.confidence = c;
    const info = confidenceLevel(c, getLang());
    reading.confidenceLevel = info.level;
    reading.confidenceLabel = info.label;
    reading.selectiveDecision = 'abstain';
    reading.consensusWeakened = true;
  }
  return reading;
}

function buildMultiFaceSessionEvent(track, tev, now) {
  const reading = calibrateReadingConfidence(tev.reading || track.reading || buildReading({
    leakAU: track.auEff || {}, leakEmotion: track.decode, surfaceEmotion: track.surfaceDecoded,
    incongruence: tev.incongruence ?? 0, leakStrength: tev.activation ?? 0,
    metrics: tev.metrics || track.metrics, quality: tev.quality ?? track.quality ?? 1, stability: track.stability ?? 1,
  }), state.confidenceCalibration);
  const emotion = tev.emotion || reading?.emotion || { key: 'neutral', label: '平静', color: '#7c8aa5' };
  const auKey = tev.au;
  const evOut = {
    id: state.nextEventId++,
    groupId: tev.id ?? null,
    faceId: track.id,
    trackId: track.id,
    tStart: tev.tStart,
    tEnd: tev.tEnd,
    peakT: tev.peakT ?? tev.tEnd,
    t: now,
    dur: Math.max(0.08, (tev.tEnd || 0) - (tev.tStart || 0)),
    type: tev.type,
    aus: auKey ? { [auKey]: tev.activation || 0 } : {},
    values: auKey ? { [auKey]: tev.value ?? tev.peak ?? tev.activation ?? 0 } : {},
    asym: { ...(tev.asym || {}) },
    sides: {},
    peak: tev.activation || 0,
    interval: Array.isArray(tev.interval) ? tev.interval : null,
    uncertain: !!tev.uncertain,
    modelScore: tev.modelScore ?? null,
    matchScore: tev.matchScore ?? null,
    jointCount: tev.jointCount ?? 1,
    jointAus: Array.isArray(tev.jointAus) ? tev.jointAus : [],
    rows: tev.rows || track.decode?.rows || [],
    emotion,
    neutral: !!tev.neutral,
    surface: tev.surface || track.surfaceDecoded || null,
    incongruence: Number.isFinite(tev.incongruence) ? tev.incongruence : 0,
    reading,
    confidence: Number.isFinite(reading?.confidence) ? reading.confidence : 0,
    thumb: pickSnapshot(tev.peakT ?? tev.tEnd ?? now),
    artifact: tev.artifact || null,
    quality: Number.isFinite(tev.quality) ? tev.quality : (track.quality ?? 1),
  };
  // 批次 82：多人脸事件同样做多源一致性标记（几何/精修在多人脸模式暂不可用；情绪原型 vs MLP 可用时校验）
  try {
    const protoDecoded = decodeEmotions(track.auEff || (auKey ? { [auKey]: evOut.peak } : {}), {});
    const prototypeTop = protoDecoded?.top ? { key: protoDecoded.top.key, score: protoDecoded.top.score } : null;
    const modelTop = state.emotionModel && track.decode?.top ? { key: track.decode.top.key, score: track.decode.top.score } : null;
    evOut.consensus = computeEventConsensus(evOut, {
      temporalMode: state.temporalMode,
      refineKept: null,
      geometryAvailable: false,
      geometryAU: null,
      prototypeTop,
      mlpTop: modelTop,
      minPeakGate: track.detector?.thresholds?.minPeak ?? state.detector?.thresholds?.minPeak,
      sensitivity: state.sensitivity,
    });
    evOut.needsReview = evOut.consensus.needsReview;
    evOut.suggestedDecision = evOut.consensus.suggestedDecision;
    applyConsensusToReading(evOut.reading, evOut.consensus);
    evOut.confidence = Number.isFinite(Number(evOut.reading?.confidence)) ? evOut.reading.confidence : evOut.confidence;
  } catch { /* 一致性失败不影响事件主流程 */ }
  return evOut;
}

function ingestMultiFaceEvent(track, tev, now, isPrimary) {
  const ev = buildMultiFaceSessionEvent(track, tev, now);
  state.events.push(ev);
  // EXT-A-08：仅显式开启本地片段录制时把最近内存缓冲关联到事件
  if (clipRecorder.active) {
    const blob = clipRecorder.snapshot(4);
    if (blob) state.clipClips.set(ev.id, blob);
  }
  if (state.events.length > LIMITS.events) {
    state.events.splice(0, state.events.length - LIMITS.events);
    state.truncated.events = true;
  }
  if (!ev.artifact) {
    state.lastEventAt = now;
    state.stats.events += 1;
    if (ev.type === 'micro') state.stats.micro += 1;
    else if (ev.type === 'subtle') state.stats.subtle += 1;
    if (ev.neutral) state.stats.neutralEvents = (state.stats.neutralEvents || 0) + 1;
    if (!ev.neutral) {
      state.stats.emotionCounts[ev.emotion.label] = (state.stats.emotionCounts[ev.emotion.label] || 0) + 1;
      state.markers.push({ t: ev.peakT, color: ev.emotion.color });
      if (state.markers.length > 200) state.markers.shift();
    }
    if (isPrimary) {
      state.leakAU = ev.aus;
      state.leakEmotion = ev.emotion;
      addInner(ev.rows, ev.peak);
      flashEvent(ev);
    }
  } else {
    state.stats.artifacts += 1;
    if (state.stats.artifactCounts[ev.artifact] != null) state.stats.artifactCounts[ev.artifact] += 1;
  }
  appendEventChip(ev);
  return ev;
}

/** 多人脸模式：人数徽标 + 轨道清单（点击可固定主读焦点；不改变各轨道独立分析） */
function renderMultiFaceUI(forceVisible = null) {
  if (!MULTI_FACE_MODE || !multiFaceBadge || !multiFaceList) return;
  const tracks = state.multiFaceTracks || [];
  const visibleTracks = tracks.filter((t) => t.visible);
  const visibleActive = visibleTracks.filter((t) => !t.excluded);
  const liveActive = !!state.multiFace && state.running && !state.paused && state.mode === 'live';
  const count = forceVisible == null ? visibleActive.length : forceVisible;
  if (!liveActive || count <= 0) {
    multiFaceBadge.hidden = true;
    multiFaceBadge.classList.remove('on');
    multiFaceBadge.textContent = '';
    delete multiFaceBadge.dataset.text;
    multiFaceList.hidden = true;
    multiFaceList.innerHTML = '';
    multiFaceList.dataset.sig = '';
    state.lastMultiFaceUiAt = -99;
    return;
  }
  const now = perfNow();
  if (state.lastMultiFaceUiAt >= 0 && now - state.lastMultiFaceUiAt < 0.18) return;
  state.lastMultiFaceUiAt = now;

  const maxFaces = state.multiFace?.maxFaces || MULTI_FACE_MAX;
  const dropped = state.multiFaceDropped || 0;
  const badgeText = tr('mf.badge', { count, max: maxFaces, dropped }, `多人脸 ${count}/${maxFaces} · 每脸独立分析${dropped ? ` · 超限已忽略 ${dropped}` : ''}`);
  if (multiFaceBadge.dataset.text !== badgeText) {
    multiFaceBadge.dataset.text = badgeText;
    multiFaceBadge.innerHTML = `<i></i>${esc(badgeText)}`;
  }
  multiFaceBadge.hidden = false;
  multiFaceBadge.classList.add('on');

  const lang = getLang();
  const html = tracks.slice().sort((a, b) => (a.num || 0) - (b.num || 0)).map((t) => {
    const isPrimary = t.id === state.multiFacePrimaryId;
    const dec = t.decode;
    const emoLabel = t.excluded ? tr('mf.excluded', {}, '已暂停') : (dec?.neutral ? tr('mf.steady', {}, '平稳') : (localizedEmotionLabel(dec?.top, lang) || '—'));
    const emoColor = t.excluded ? '#ffb454' : (dec?.neutral ? '#7c8aa5' : (dec?.top?.color || '#9fb4cc'));
    const mask = Math.round(t.metrics?.mask || 0);
    const metaText = t.excluded ? tr('mf.metaExcluded', {}, '未参与分析') : tr('mf.meta', { mask, events: t.eventCount || 0 }, `掩饰 ${mask}% · ${t.eventCount || 0} 事件`);
    const cls = ['mf-row', isPrimary ? 'primary' : '', t.excluded ? 'excluded' : '', t.visible ? '' : 'away'].filter(Boolean).join(' ');
    return `<div class="mf-item">
      <button type="button" class="${cls}" data-mf-track="${esc(t.id)}" title="${esc(tr('mf.pinTitle', {}, '点击设为主读焦点（不影响每张脸的独立分析）'))}">
        <span class="mf-id">${esc(t.id)}${isPrimary ? `<em>${esc(tr('mf.primaryTag', {}, '主'))}</em>` : ''}</span>
        <span class="mf-emo" style="color:${emoColor}">${esc(emoLabel)}</span>
        <span class="mf-meta">${esc(metaText)}</span>
      </button>
      <button type="button" class="mf-toggle${t.excluded ? ' is-paused' : ''}" data-mf-toggle="${esc(t.id)}" aria-pressed="${t.excluded ? 'true' : 'false'}" title="${esc(t.excluded ? tr('mf.resumeTitle', {}, '恢复该人脸的独立分析（以新的自适应基线重新开始）') : tr('mf.pauseTitle', {}, '暂停该人脸的分析（撤回同意/未同意者：不输出 AU/事件/判读）'))}">${esc(t.excluded ? tr('mf.resume', {}, '恢复') : tr('mf.pause', {}, '暂停'))}</button>
    </div>`;
  }).join('');
  if (multiFaceList.dataset.sig !== html) {
    multiFaceList.innerHTML = html;
    multiFaceList.dataset.sig = html;
  }
  multiFaceList.hidden = false;
}

/**
 * 多人脸模式逐帧处理（与单脸 processLiveFrame 同级；由 processLiveFrame 或调试注入调用）。
 * 返回 analyzer.update 的结果；所有活跃轨道的独立结果保存在各 track 内，
 * 主读轨道字段投影到 state（UI/报告/导出主面板）。
 */
function processMultiFaceFrame(faces, now, opts = {}) {
  const analyzer = state.multiFace;
  if (!analyzer) return null;
  const rawFaces = Array.isArray(faces) ? faces.filter(Boolean) : [];
  // 整帧像素画质只采样一次；用面积最大的人脸区域估计反光/遮挡/过小
  let qLandmarks = null;
  if (rawFaces.length) {
    let best = rawFaces[0];
    for (const f of rawFaces) if ((f?.bbox?.area || 0) > (best?.bbox?.area || 0)) best = f;
    qLandmarks = best?.landmarks || null;
  }
  // 合成调试帧不采样真实像素画质，保持测试确定性
  if (!opts.synthetic) sampleFrameQuality(now, qLandmarks);

  const res = analyzer.update(rawFaces, now, {
    width: opts.width || video.videoWidth || 1280,
    height: opts.height || video.videoHeight || 720,
    sensitivity: state.sensitivity,
    temporalMode: state.temporalMode,
    imgQuality: state.imgQuality,
  });
  const tracks = res.tracks || [];
  state.multiFaceTracks = tracks;
  state.multiFaceAssignments = res.assignments || [];
  state.multiFaceDropped = res.dropped || 0;
  state.multiFaceMaxSeen = Math.max(state.multiFaceMaxSeen || 0, res.visibleCount || 0);
  state.lastMultiFaceAt = now;

  // 同框超过上限的人脸被忽略：节流提示，避免每帧刷屏
  if (res.dropped > 0 && res.visibleCount > 0 && now - (state.lastMultiFaceDroppedWarnAt ?? -99) > 15) {
    state.lastMultiFaceDroppedWarnAt = now;
    state.multiFaceDroppedWarned = (state.multiFaceDroppedWarned || 0) + 1;
    toast(tr('mf.dropped', { max: analyzer.maxFaces, dropped: res.dropped }, `同框人脸超过上限 ${analyzer.maxFaces} 张：超限人脸已忽略（累计 ${res.dropped} 次），不会误关联到已跟踪的人脸`));
  }

  const primary = multiFacePrimaryTrack(tracks);
  const visibleTracks = tracks.filter((t) => t.visible && !t.excluded);
  const dtFrame = Math.min(0.2, Math.max(0.001, now - (state.lastIngestAt || now)));
  state.lastIngestAt = now;
  state.fpsFrames += 1;
  state.faceCount = visibleTracks.length;
  state.maxFaceCount = Math.max(state.maxFaceCount || 0, res.visibleCount || 0);
  state.faceBoxes = visibleTracks.map((t) => t.bbox).filter(Boolean);
  state.faceSubjectIndex = primary ? visibleTracks.findIndex((t) => t.id === primary.id) : -1;
  if (primary && state.inferenceError) {
    state.inferenceError = false;
    state.inferenceErrorShown = false;
    if (state.mode === 'live') setStatus('live', '实时分析中');
  }

  // 1) 各轨道事件进入会话事件流（带 faceId/trackId；伪迹只计入统计不触发判读）
  let anyEvent = false;
  let primaryHadEvent = false;
  for (const track of tracks) {
    if (track.excluded) { track.newEvents = []; track.newArtifacts = []; continue; }
    for (const art of track.newArtifacts || []) {
      // 眨眼伪迹在 analyzer 中已单独计数且不进入 newEvents；这里只同步会话统计
      if (art === 'blink') {
        state.stats.artifacts += 1;
        state.stats.artifactCounts.blink += 1;
      }
    }
    for (const tev of track.newEvents || []) {
      const isPrimary = !!primary && track.id === primary.id;
      const ev = ingestMultiFaceEvent(track, tev, now, isPrimary);
      anyEvent = true;
      if (isPrimary && ev && !ev.artifact) primaryHadEvent = true;
    }
  }
  if (anyEvent) updateEventCount();

  if (!primary) {
    state.faceSeen = false;
    state.liveDecode = null;
    state.liveScores = valuesOf(null);
    state.reading = null;
    state.leakStrength = 0;
    state.leakEmotion = null;
    state.leakAU = {};
    if (state.metrics) { state.metrics.leak = 0; state.metrics.mask = 0; }
    renderMultiFaceUI(0);
    // opts.noFace === false 用于推理异常分支：由 onInferenceError 统一提示，避免重复占位
    if (opts.noFace !== false) onNoFace(now);
  } else {
    state.faceSeen = true;
    state.missingSince = 0;
    state.noFaceHandled = false;
    // 2) 主读轨道投影到单脸 UI/报告字段（其它轨道结果仍保留在各自 track 中）
    state.frameAU = primary.au || {};
    state.gatedAU = primary.gatedAU || null;
    state.gateInfo = primary.gateInfo || null;
    state.asym = primary.asym || {};
    state.gaze = primary.gaze || { x: 0, y: 0 };
    state.head = primary.head || { yaw: 0, pitch: 0, roll: 0 };
    state.eyesClosed = primary.eyesClosed || 0;
    state.quality = Number.isFinite(primary.quality) ? primary.quality : 1;
    state.stability = Number.isFinite(primary.stability) ? primary.stability : 1;
    state.surfaceAU = primary.surfaceAU || {};
    state.surfaceAsym = primary.surfaceAsym || {};
    state.surfaceInit = !!primary.surfaceInit;
    state.surfaceDecoded = primary.surfaceDecoded || null;
    state.liveDecode = primary.decode || null;
    state.liveScores = valuesOf(primary.decode?.rows);
    state.liveActs = primary.liveActs || Object.create(null);
    state.metrics = primary.metrics;
    state.reading = primary.reading || state.reading;
    state.leakAU = primary.auEff || {};
    state.leakEmotion = primary.decode?.neutral ? null : (primary.decode?.top || null);
    state.leakStrength = primary.leakStrength || 0;

    for (const k of AU_KEYS) {
      const v = state.frameAU[k] || 0;
      const cur = state.auPeak[k];
      if (!cur || now - cur.t > 5 || v >= cur.v) state.auPeak[k] = { v, t: now };
    }
    // 会话统计与曲线/缩略图按主读轨道的有效分析时长累积（与单脸口径一致）
    state.stats.dt += dtFrame;
    state.stats.frames += 1;
    state.stats.stressSum += (state.metrics.stress || 0) * dtFrame;
    state.stats.leakSum += (state.metrics.leak || 0) * dtFrame;
    state.stats.congSum += (state.metrics.congruence ?? 100) * dtFrame;
    state.stats.maxLeak = Math.max(state.stats.maxLeak || 0, state.metrics.leak || 0);
    recordRawFrame(now, {
      t: now, au: state.frameAU, head: state.head, gaze: state.gaze,
      eyesClosed: state.eyesClosed, quality: state.quality,
    }, 'face');

    if (now - state.lastCurveAt > 0.15) {
      state.lastCurveAt = now;
      state.curve.push({ t: now, leak: state.metrics.leak, stress: state.metrics.stress });
      if (state.curve.length > LIMITS.curve) {
        state.truncated.curve = true;
        if (state.curve.length > LIMITS.curve + 80) state.curve.splice(0, state.curve.length - LIMITS.curve);
      }
    }
    if (now - state.lastThumbAt > 0.45) {
      state.lastThumbAt = now;
      captureThumb(now);
    }

    state.frameCount += 1;
    if (primaryHadEvent || now - (state.lastMultiFaceReadingAt ?? -99) > 0.45) {
      state.lastMultiFaceReadingAt = now;
      renderReading();
    }
    drawOverlay(primary.landmarks, {
      t: now, au: state.frameAU, asym: state.asym, gaze: state.gaze,
      head: state.head, eyesClosed: state.eyesClosed,
    }, now, {
      multiFace: { tracks, primaryId: primary.id },
      debug: !!opts.debug,
    });
    renderMultiFaceUI(res.visibleCount);
    renderLive(now, dtFrame);
  }

  // EXT-C-08：端到端（呈现 → 推理+渲染+结算）耗时（仅真实视频帧；调试合成帧不污染延迟样本）
  if (Number.isFinite(opts.presentedAtMs)) {
    const renderMs = performance.now() - opts.presentedAtMs;
    if (renderMs >= 0) {
      state.e2eSamples.push(renderMs);
      if (state.e2eSamples.length > 180) state.e2eSamples.shift();
    }
  }
  return res;
}

/* ============================================================
   主循环
   ============================================================ */
/** 每秒实测帧率更新；ACC-09：实时模式实测低于 40fps 时每会话提示一次 */
function updateFps(wall, now) {
  if (wall - state.fpsAt < 1) return;
  const elapsed = wall - state.fpsAt;
  if (elapsed > 0) state.fps = state.fpsFrames / elapsed;
  state.fpsFrames = 0;
  state.fpsAt = wall;
  checkMemoryBudget();
  if (state.mode === 'live' && !state.lowFpsWarned && now > 4 && state.fps > 0 && state.fps < 40) {
    state.lowFpsWarned = true;
    toast(tr('engine.lowFpsToast', { fps: Math.round(state.fps) }, `实测帧率约 ${Math.round(state.fps)}fps（低于 40fps），微表情可能被漏掉；请提高光照、关闭占用或使用 60fps 摄像头`), 'err');
  }
}

function tickDemo() {
  if (!state.demoSource) return;
  const wall = performance.now();
  const now = perfNow() - state.sessionStart;
  updateFps(wall / 1000, now);
  if (wall - state.lastTick < 28) return;
  state.lastTick = wall;
  const frame = state.demoSource.tick(wall);
  frame.t = now;
  state.frameCount += 1;
  state.lastDemoFrame = frame;
  drawDemoFaceFrame(frame);
  safeIngest(frame, now);
}

/* ---- EXT-D-10：内存不足降级路径（关闭缩略图、压缩逐帧缓存、避免整页崩溃） ---- */
function handleMemoryPressure(source = 'oom') {
  state.memoryDegraded = true;
  state.snapshotsDisabled = true;
  state.truncated.snapshots = true;
  state.snapshots = [];
  state.thumbEpoch = (state.thumbEpoch || 0) + 1;
  // 逐帧缓存按容量 1/4 作为降级目标反复抽稀（保留完整时间轴，较早帧更稀疏）
  const floor = Math.max(1000, Math.floor(LIMITS.rawFrames / 4));
  let guard = 0;
  while (state.rawFrames.length > floor && guard < 8) {
    state.rawFrames.decimate(2);
    state.truncated.rawFrames = true;
    guard += 1;
  }
  if (guard) state.rawDecimation = state.rawFrames.decimations;
  const t = perfNow();
  if (t - (state.lastMemoryPressureAt ?? -99) > 5) {
    state.lastMemoryPressureAt = t;
    toast(tr('engine.memoryPressureToast', { source, lines: state.rawFrames.length }, `内存压力过高（${source}）：已关闭缩略图并压缩逐帧缓存至 ${state.rawFrames.length} 行，分析继续`), 'err', 'MX-E013');
  }
}

/** 每 2 秒检查 Chromium 的 performance.memory 堆占比；超过 88% 主动降级 */
function checkMemoryBudget() {
  if (state.memoryDegraded) return;
  const now = perfNow();
  if (now - (state.lastMemoryCheckAt || 0) < 2) return;
  state.lastMemoryCheckAt = now;
  const mem = typeof performance !== 'undefined' ? performance.memory : null;
  if (mem && Number.isFinite(mem.usedJSHeapSize) && Number.isFinite(mem.jsHeapSizeLimit) && mem.jsHeapSizeLimit > 0) {
    if (mem.usedJSHeapSize / mem.jsHeapSizeLimit > 0.88) handleMemoryPressure('heap');
  }
}

/** 包裹 ingest：内存分配失败（RangeError/OOM）时触发降级并重试一次，避免整帧循环崩溃 */
function safeIngest(frame, now) {
  try {
    ingest(frame, now);
  } catch (err) {
    const msg = String(err?.message || err || '');
    if (err?.name === 'RangeError' || /memory|allocation|out of/i.test(msg)) {
      handleMemoryPressure('alloc');
      try { ingest(frame, now); } catch (e2) {
        console.error('[MICRO-X] 降级后仍无法处理该帧，已跳过', e2);
      }
      return;
    }
    console.error('[MICRO-X] ingest 异常', err);
    if (!state.inferenceErrorShown) {
      state.inferenceError = true;
      onInferenceError();
    }
  }
}

/* ---- ACC-09：视频帧时间戳对齐（requestVideoFrameCallback 优先，回退 rAF + currentTime） ---- */
function cancelVideoFrame() {
  if (state.rvfcId && typeof video.cancelVideoFrameCallback === 'function') {
    try { video.cancelVideoFrameCallback(state.rvfcId); } catch {}
  }
  state.rvfcId = 0;
}

function scheduleLiveFrame() {
  cancelVideoFrame();
  cancelAnimationFrame(state.raf);
  state.raf = 0;
  if (!state.running || state.paused) return;
  if (state.mode === 'live' && typeof video.requestVideoFrameCallback === 'function') {
    state.rvfcId = video.requestVideoFrameCallback(onVideoFrame);
  } else {
    state.raf = requestAnimationFrame(loop);
  }
}

function onVideoFrame(nowMs, meta) {
  state.rvfcId = 0;
  if (!state.running || state.paused || state.mode !== 'live') return;
  if (!video.videoWidth) {
    if (state.running && !state.paused && state.mode === 'live') state.rvfcId = video.requestVideoFrameCallback(onVideoFrame);
    return;
  }
  const mt = meta && Number.isFinite(meta.mediaTime) ? meta.mediaTime : null;
  // 显式处理重复帧：同一 mediaTime 不重复推理
  if (mt != null && mt === state.lastFrameMediaTime) {
    state.duplicateFrames = (state.duplicateFrames || 0) + 1;
    state.rvfcId = video.requestVideoFrameCallback(onVideoFrame);
    return;
  }
  state.currentFrameMediaTime = mt;
  state.currentFrameMeta = meta || null;
  const framePresentedAt = Number.isFinite(nowMs) ? nowMs : performance.now();
  processLiveFrame(framePresentedAt / 1000, framePresentedAt);
  if (mt != null) state.lastFrameMediaTime = mt;
  state.currentFrameMediaTime = null;
  state.currentFrameMeta = null;
  if (state.running && !state.paused && state.mode === 'live') {
    state.rvfcId = video.requestVideoFrameCallback(onVideoFrame);
  }
}

/** 当前帧时间（秒，会话时间基）：实时模式优先 mediaTime/currentTime，回退性能时钟 */
function liveNow() {
  if (state.mode === 'live') {
    const mt = state.currentFrameMediaTime != null
      ? state.currentFrameMediaTime
      : (Number.isFinite(video.currentTime) ? video.currentTime : null);
    if (mt != null && video.videoWidth) return Math.max(0, mt - (state.videoClockBase || 0));
  }
  return perfNow() - state.sessionStart;
}

function processLiveFrame(tsSec, presentedAtMs = performance.now()) {
  if (!state.running || state.paused) return;
  // EXT-A-01 测试钩子：仅由 DEBUG_HOOKS 下的 __MX_API.multiFace.holdLive(true) 设置，用于暂停真实帧以注入确定性合成帧
  if (MULTI_FACE_MODE && state.multiFaceHoldLive) return;
  const now = liveNow();
  const wall = tsSec;
  updateFps(wall, now);
  // EXT-C-08：视频轨时间戳 vs 性能时钟的累计漂移（毫秒），用于报告/诊断判断音画/时间轴偏移
  if (state.mode === 'live') {
    const driftMs = (now - (perfNow() - state.sessionStart)) * 1000;
    if (Number.isFinite(driftMs)) {
      state.lastTimestampDriftMs = driftMs;
      if (Math.abs(driftMs) > Math.abs(state.maxTimestampDriftMs || 0)) state.maxTimestampDriftMs = driftMs;
    }
  }
  const frameMeta = state.currentFrameMeta;
  if (frameMeta && Number.isFinite(frameMeta.captureTime) && frameMeta.captureTime > 0) {
    // captureTime 为秒（与 performance.now 同一时间原点）；只接受 0–5s 的合理采集延迟
    const lag = presentedAtMs - frameMeta.captureTime * 1000;
    if (lag >= 0 && lag < 5000) {
      state.captureLagSamples.push(lag);
      if (state.captureLagSamples.length > 180) state.captureLagSamples.shift();
    }
  }

  if (!video.videoWidth) return;
  const frameMedia = state.currentFrameMediaTime != null ? state.currentFrameMediaTime : null;
  const videoT = frameMedia != null ? frameMedia : video.currentTime;
  if (frameMedia == null && videoT === state.lastVideoTime) return;
  // EXT-D-03 / ACC-09：按视频帧时间戳估算被跳过的帧数，并显式记录重复帧
  if (state.lastVideoTime >= 0) {
    const dtv = videoT - state.lastVideoTime;
    const expected = 1 / Math.max(1, state.capture?.fps || 30);
    if (dtv > expected * 1.8) state.droppedFrames += Math.max(0, Math.round(dtv / expected) - 1);
    else if (dtv <= 0) state.duplicateFrames = (state.duplicateFrames || 0) + 1;
  }
  state.lastVideoTime = videoT;

  // EXT-C-08：记录单帧推理耗时（采集→推理），用于报告/诊断包中的 p50/p95 延迟
  const inferStart = performance.now();
  const det = state.engine?.detect(video, performance.now());
  const inferMs = performance.now() - inferStart;
  if (Number.isFinite(inferMs) && inferMs >= 0) {
    state.latencySamples.push(inferMs);
    if (state.latencySamples.length > 180) state.latencySamples.shift();
  }
  // EXT-A-01：多人脸模式接入（每张脸独立检测器/基线/判据；不走单主体/Worker 管线）
  if (MULTI_FACE_MODE && state.multiFace) {
    if (!det) {
      state.faceCount = 0;
      state.faceBoxes = [];
      state.faceSubjectIndex = -1;
      const errored = (state.engine?.errorCount || 0) >= 3;
      processMultiFaceFrame([], now, { presentedAtMs, noFace: !errored });
      if (errored) onInferenceError();
      return;
    }
    const mfFaces = (det.faces && det.faces.length)
      ? det.faces
      : [{ landmarks: det.landmarks, blendshapes: det.blendshapes, matrix: det.matrix, bbox: faceBox(det.landmarks || []) }];
    processMultiFaceFrame(mfFaces, now, { presentedAtMs });
    return;
  }
  if (!det) {
    state.faceCount = 0;
    state.faceBoxes = [];
    state.faceSubjectIndex = -1;
    if ((state.engine?.errorCount || 0) >= 3) onInferenceError();
    else onNoFace(now);
    return;
  }
  // EXT-B-11 / EXT-G-02：多人脸时只分析唯一主体（默认最大人脸；可点击画面手动指定），
  // 旁观者只计数/遮罩，不输出其 AU/事件。
  const faces = (det.faces && det.faces.length)
    ? det.faces
    : [{ landmarks: det.landmarks, blendshapes: det.blendshapes, matrix: det.matrix, bbox: faceBox(det.landmarks) }];
  const subjectChoice = resolveSubject(faces, { pick: state.subjectPick, track: state.subjectTrack });
  const subjectIdx = subjectChoice.index >= 0 ? subjectChoice.index : 0;
  const subject = faces[subjectIdx] || faces[0];
  state.subjectTrack = subjectChoice.track;
  state.faceCount = det.faceCount || faces.length || 1;
  state.faceBoxes = faces.map((f) => f.bbox);
  state.faceSubjectIndex = subjectIdx;
  if (state.faceCount > state.maxFaceCount) state.maxFaceCount = state.faceCount;
  if (state.faceCount > 1 && !state.bystanderWarned) {
    state.bystanderWarned = true;
    toast(tr('subject.multipleToast', {}, '检测到多张人脸：仅分析画面主体（最大人脸），其余人脸已遮罩；可点击画面中的人脸手动指定主体；请确保已获得所有在场者同意'));
  }
  if (state.inferenceError) {
    state.inferenceError = false;
    state.inferenceErrorShown = false;
    setStatus('live', '实时分析中');
  }

  const auData = computeAU(subject.landmarks, subject.blendshapes, subject.matrix, {
    width: video.videoWidth,
    height: video.videoHeight,
  });
  if (now - state.lastImgQualityAt >= 0.25) {
    state.lastImgQualityAt = now;
    // EXT-C-06：画质套件（亮度/对比度/清晰度 + 镜片反光/口鼻遮挡/人脸过小）
    const q = sampleImageQuality(subject.landmarks);
    if (q) {
      const prev = state.imgIssues || {};
      state.imgQuality = q.score;
      state.imgIssues = {
        glare: q.glare, occlusion: q.occlusion, faceTooSmall: q.faceTooSmall,
        glareFrac: q.glareFrac, faceSize: q.faceSize, mouthGrad: q.mouthGrad, cheekGrad: q.cheekGrad,
      };
      for (const k of ['glare', 'occlusion', 'faceTooSmall']) {
        if (q[k] && !prev[k]) state.qualityIssueCounts[k] = (state.qualityIssueCounts[k] || 0) + 1;
      }
      // EXT-A-07 / EXT-C-06：低光/模糊/反光/遮挡/人脸过小的现场提示（节流 10 秒，避免刷屏）
      const msgs = qualityIssueMessages(q, getLang());
      if (now > 2.5 && now - (state.lastQualityWarnAt || -99) > 10 && (msgs.length || q.score < 0.3)) {
        state.lastQualityWarnAt = now;
        toast(msgs.length ? msgs[0] : tr('quality.poorToast', {}, '画面偏暗、对比度低或模糊：请增加光线、擦净镜头或靠近一些'), 'err');
      }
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
  drawOverlay(subject.landmarks, frame, now, { faces, subjectIndex: subjectIdx });
  safeIngest(frame, now);
  // EXT-C-08：端到端（帧呈现 → 推理+渲染+结算完成）耗时，保留最近 180 帧
  const renderMs = performance.now() - presentedAtMs;
  if (Number.isFinite(renderMs) && renderMs >= 0) {
    state.e2eSamples.push(renderMs);
    if (state.e2eSamples.length > 180) state.e2eSamples.shift();
  }
}

function loop(ts) {
  if (!state.running) return;
  state.raf = 0;
  if (state.mode === 'demo') {
    state.raf = requestAnimationFrame(loop);
    tickDemo();
    return;
  }
  if (typeof video.requestVideoFrameCallback === 'function') {
    // rVFC 路径由 onVideoFrame 自行续期；这里仅兜底重新进入
    scheduleLiveFrame();
    return;
  }
  state.raf = requestAnimationFrame(loop);
  processLiveFrame(ts / 1000);
}

function onInferenceError() {
  state.inferenceError = true;
  state.uiPhase = 'inferenceError';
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
  toast(tr('engine.inferenceErrorToast', {}, '面部推理连续失败，请检查浏览器/GPU 状态或刷新页面'), 'err', 'MX-E006');
  narrative.textContent = tr('engine.inferenceErrorNarrative', {}, '面部推理出现异常（不是“未检测到人脸”）。请尝试刷新页面或切换浏览器。');
  readChips.innerHTML = '';
  tendency.hidden = true;
  innerBlock.dataset.tone = 'neutral';
  confTag.textContent = tr('status.inferenceError', {}, '推理异常');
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
    state.uiPhase = 'noFace';
    clearPendingGroups();
    state.detector.reset();
    markWorkerReset();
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
    state.metrics.incongruence = 0;
    innerEmo.textContent = '—';
    innerIntensity.textContent = '';
    narrative.textContent = tr('readout.noFaceNarrative', {}, '画面中未检测到清晰人脸。请调整距离、光线或角度，让面部完整出现在取景框内。');
    readChips.innerHTML = '';
    tendency.hidden = true;
    innerBlock.dataset.tone = 'neutral';
    confTag.textContent = tr('readout.confTagIdle', {}, '置信度 --');
    surfaceEmo.textContent = '—';
    surfaceEmo.style.color = '';
    surfaceSub.textContent = tr('readout.noFaceSignal', {}, '无有效面部信号');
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
    state.surfaceAsym = { ...(state.asym || {}) };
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
    const v = state.asym?.[k] || 0;
    state.surfaceAsym[k] = (state.surfaceAsym[k] || 0) + (v - (state.surfaceAsym[k] || 0)) * a;
  }
}

/**
 * ACC-15 / EXT-B-09：静息噪声漂移监控。
 * 比较检测器在线 noiseEma 与校准时 MAD；持续显著升高时提示重新校准（不自动改动基线）。
 */
function checkCalibrationDrift(now) {
  if (!state.calibration?.au) return;
  if (now - (state.lastDriftCheckAt || 0) < 2) return;
  state.lastDriftCheckAt = now;
  let sum = 0, n = 0;
  for (const key of TRIGGER_AUS) {
    const mad = state.calibration.au[key]?.mad || 0;
    const s = state.detector?.state?.[key];
    if (mad > 0.004 && s && Number.isFinite(s.noiseEma)) {
      // ACC-05：优先使用滚动稳健噪声（滑动 MAD），无估计时回退慢速 EMA
      const est = Math.max(s.rollMad || 0, s.noiseEma || 0);
      sum += est / mad;
      n += 1;
    }
  }
  if (!n) return;
  handleDriftRatio(sum / n, now);
}

/** EXT-B-09 / ACC-06：静息噪声/校准 MAD 比值（>1.5 连续 3 次检查触发重校准提示，冷却 60s）；主线程与 Worker 共用 */
function handleDriftRatio(ratio, now) {
  if (!Number.isFinite(ratio) || !Number.isFinite(now)) return;
  const t = Number(now.toFixed(2));
  const r = Number(ratio.toFixed(4));
  const decision = evaluateDriftDecision({ strikes: state.driftStrikes || 0, lastWarnAt: state.lastDriftWarnAt ?? -99 }, r, t);
  state.driftStrikes = decision.strikes;
  state.lastDriftWarnAt = decision.lastWarnAt;
  // EXT-B-09（第五十五批）：记录漂移检查样本与重校准提示（有界缓存，供 JSON/诊断包导出与离线复核）
  if (!Array.isArray(state.driftSamples)) state.driftSamples = [];
  state.driftSamples.push({ t, ratio: r });
  if (state.driftSamples.length > 1800) state.driftSamples.splice(0, state.driftSamples.length - 1800);
  if (decision.warn) {
    if (!Array.isArray(state.driftWarnings)) state.driftWarnings = [];
    state.driftWarnings.push({ t, ratio: r });
    if (state.driftWarnings.length > 50) state.driftWarnings.shift();
    toast(tr('engine.tremorToast', {}, '静息面部抖动相对校准基线明显升高：如光线/姿态变化较大，建议重新校准中性基线'), 'err');
  }
}

/** EXT-B-09：导出/诊断包统一的校准漂移记录（策略/样本/提示/离线重放摘要） */
function calibrationDriftExport() {
  return buildCalibrationDriftExport(state.driftSamples || [], state.driftWarnings || []);
}

function updateMetrics(frame, now, dt, res, auForMetrics, workerOut = null) {
  // EXT-D-01：Worker 模式下 blinkRate/currentLeak 由 Worker 检测器返回；主线程模式直接读本地检测器
  const blinkRate = workerOut && Number.isFinite(workerOut.blinkRate) ? workerOut.blinkRate : state.detector.blinkRate();
  // 修正头姿轴后，yaw 才是“转头”；同时纳入纵向视线偏移
  // EXT-C-04：已做 5 点视线校准时用仿射映射得到注视区域（center/left/right/up/down）并区分眼动与转头；
  // 未校准时回退到单点中心基线（视线归零），减少天生眼位/摄像头位置造成的偏移。
  let gazeAversion;
  if (state.gazeModel?.ok) {
    const pos = applyGazeModel(state.gazeModel, state.gaze.x || 0, state.gaze.y || 0);
    state.gazePos = pos ? { x: Number(pos.x.toFixed(3)), y: Number(pos.y.toFixed(3)) } : null;
    const gr = gazeAversionFromModel(pos, state.head);
    state.gazeZone = gr.zone;
    gazeAversion = gr.gazeAversion;
  } else {
    state.gazeZone = 'uncalibrated';
    state.gazePos = null;
    const gbx = state.gazeBaseline?.x || 0;
    const gby = state.gazeBaseline?.y || 0;
    const gx = Math.max(0, Math.abs(state.gaze.x - gbx) - 0.12) / 0.35;
    const gy = Math.max(0, Math.abs(state.gaze.y - gby) - 0.12) / 0.3;
    const yawA = Math.max(0, Math.abs(state.head.yaw || 0) - 15) / 30;
    gazeAversion = clamp01(Math.max(gx, gy, yawA));
  }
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

  const leakT = workerOut && Number.isFinite(workerOut.currentLeak) ? workerOut.currentLeak : state.detector.currentLeak(now);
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
  // REV-30：容量满时不再停止记录，而是自适应抽稀旧帧一半并继续追加，保留完整时间轴
  if (state.rawFrames.length >= LIMITS.rawFrames) {
    state.rawFrames.decimate(2);
    state.truncated.rawFrames = true;
    state.rawDecimation = state.rawFrames.decimations;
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
  state.asym = effectiveAsym(frame);
  state.gaze = frame.gaze || { x: 0, y: 0 };
  state.head = frame.head || { yaw: 0, pitch: 0, roll: 0 };
  state.quality = frame.quality == null ? 1 : frame.quality;
  // 近 5 秒真实峰值（包含未形成事件的缓慢变化）
  for (const k of AU_KEYS) {
    const v = frame.au[k] || 0;
    const cur = state.auPeak[k];
    if (!cur || now - cur.t > 5 || v >= cur.v) state.auPeak[k] = { v, t: now };
  }
  // 个体基线只用于情绪/指标解读；检测器内部使用（门控后）AU + 自身 Holt 基线
  const layerKey = calibrationLayerKey(frame);
  const auEffRaw = effectiveAU(frame.au, layerKey);

  // 校准阶段：只采样，不产生事件
  if (state.calib.active) {
    // ACC-15：校准采样质量门控——正脸、闭口、非眨眼、画质达标才计入中性基线
    const c = state.calib;
    c.rejected = c.rejected || { pose: 0, mouth: 0, blink: 0, quality: 0 };
    const head = frame.head || {};
    const poseOk = Math.abs(head.yaw || 0) <= 20 && Math.abs(head.pitch || 0) <= 16;
    const mouthOk = (frame.au.AU25 || 0) < 0.5 && (frame.au.AU26 || 0) < 0.55 && (frame.au.AU12 || 0) < 0.45;
    const eyesOk = (frame.eyesClosed || 0) < 0.35;
    const qualityOk = state.quality > 0.5;
    const gaze = frame.gaze || {};
    // ACC-06：注视是否居中用于分层基线（口部状态 × 注视居中）；明显偏离镜头也可采样但进入 offcenter 层
    if (poseOk && mouthOk && eyesOk && qualityOk) {
      // 保存原始 asym/头姿/视线/眼闭，用于拟合头姿偏置与分层基线（ACC-16/ACC-06）
      c.samples.push({
        au: { ...frame.au },
        quality: state.quality,
        asym: { ...(frame.asym || {}) },
        head: { ...(frame.head || {}) },
        gaze: { x: gaze.x || 0, y: gaze.y || 0 },
        eyesClosed: frame.eyesClosed || 0,
        geometry: frame.geometry || null,
      });
      if (c.samples.length > 900) c.samples.shift();
    } else {
      if (!poseOk) c.rejected.pose += 1;
      if (!mouthOk) c.rejected.mouth += 1;
      if (!eyesOk) c.rejected.blink += 1;
      if (!qualityOk) c.rejected.quality += 1;
    }
    recordRawFrame(now, frame, 'calibration');
    state.liveDecode = decodeEmotionsRuntime(auEffRaw, state.asym);
    state.liveScores = valuesOf(state.liveDecode.rows);
    renderLive(now, dt);
    return;
  }

  updateStability(frame, now, dt);
  // ACC-04：进入检测/解码前先做伪迹门控（眨眼屏蔽、oral 活动度、头动/画质联合门控）
  const gated = applyPreGate(frame, state.gate, { dt, stability: state.stability, quality: state.quality });
  const gatedAU = gated.au;
  state.gateInfo = gated.gate;
  // ACC-03/19：几何特征按保守权重融入 blendshape AU（需已完成校准且含几何基线）
  const fusedAU = fuseGeometryAU(gatedAU, frame.geometry, state.calibration);
  // 批次 82：记录当帧几何推导 AU（仅已完成几何基线校准时可用），供事件多源一致性校验
  state.lastGeometryAU = (frame.geometry && state.calibration?.geometry?.features)
    ? geometryToAU(frame.geometry, state.calibration.geometry) : null;
  state.gatedAU = fusedAU;
  const auEff = effectiveAU(fusedAU, layerKey);
  // ACC-16：归一化后的左右通道（使用门控/融合后的 AU 与头姿校正 asym；合成信号无 sides 时为 null）
  const sideAU = normalizedSides({ au: fusedAU, sides: frame.sides }, state.asym);
  state.sideAU = sideAU;
  initSurface(frame, auEff);
  updateSurface(frame, dt, auEff);

  const detInput = {
    t: now,
    au: fusedAU,
    sides: sideAU || undefined,
    eyesClosed: frame.eyesClosed || 0,
    stability: state.stability,
    quality: state.quality,
    gate: gated.gate,
    context: { metrics: state.metrics, asym: state.asym },
  };
  const ctx = { frame, now, dt, auEff, detInput, epoch: state.dataEpoch };
  // EXT-D-01：?worker=1 时检测器/情绪解码/泄漏计算走 Worker；失败或不支持时回退主线程
  if (WORKER_MODE && !state.workerFailed) {
    dispatchWorkerFrame(ctx);
    return;
  }
  const res = state.detector.push(detInput);
  applyDetectorOutcome(ctx, res, null);
}

/**
 * P0-3（F-04）：灰度运行时后验推断（?inference=1）。把当前帧的 AU/启发式指标/情绪原型映射为
 * 潜状态观测 → 粒子滤波后验 → 机制后验的（演示用）保形预测集 → 定期 OOD 检查。
 * 全部为启发式/合成工具链演示（syntheticOnly=true），不参与主判读与事件置信度，只写入
 * state.stateInference 与事件/报告的 stateInference 快照；异常时静默跳过（不影响主流）。
 */
function updateInferChip() {
  if (!inferChip) return;
  const o = state.stateInference;
  if (!INFERENCE_MODE || !o || o.available !== true) { inferChip.hidden = true; return; }
  inferChip.hidden = false;
  inferChip.textContent = tr('infer.chip', {}, '后验·灰度演示');
  inferChip.title = tr('infer.chipTitle', { map: o.mechanism?.map || '—', ood: o.ood?.status || 'unavailable' }, '?inference=1 灰度运行时后验推断（合成/启发式工具链演示）；不参与主判读，不代表真实读心或准确率');
}

function maybeStepInference(now, frame, auEff) {
  try {
    if (!state.inference) state.inference = createRuntimeInference({ seed: 42 });
    const res = stepRuntimeInference(state.inference, {
      t: now,
      au: auEff || state.gatedAU || frame?.au || {},
      metrics: state.metrics,
      quality: state.quality,
      stability: state.stability,
      gazeAversion: state.metrics.gazeAversion,
      emotionRows: state.liveDecode?.rows || [],
      leakStrength: state.leakStrength,
    });
    state.inference = res.engine;
    if (res.output && res.output.available) state.stateInference = res.output;
    updateInferChip();
    return res.output;
  } catch (err) {
    console.warn('[MICRO-X] 运行时后验推断失败（已跳过本帧，不影响主流）', err);
    return null;
  }
}

/**
 * 检测器结果落地（主线程与 Worker 共用）：事件分组、情绪解码、指标、引导观察、逐帧缓存、
 * 曲线、缩略图、判读与渲染。workerOut 非空时包含 Worker 返回的
 * events/live/maxActivation/liveDecode/currentLeak/blinkRate/driftRatio。
 */
function applyDetectorOutcome(ctx, res, workerOut) {
  const { frame, now, dt, auEff } = ctx;
  const events = (workerOut ? workerOut.events : res?.events) || [];
  for (const ev of events) {
    if (ev.type === 'macro') continue;
    if (ev.artifact === 'blink') {
      state.stats.artifacts += 1;
      state.stats.artifactCounts.blink += 1;
      continue;
    }
    groupEvent(ev, now);
  }

  state.liveActs = Object.create(null);
  for (const lv of ((workerOut ? workerOut.live : res?.live) || [])) state.liveActs[lv.au] = lv.activation;

  state.liveDecode = workerOut ? workerOut.liveDecode : decodeEmotionsRuntime(auEff, state.asym);
  state.liveScores = valuesOf(state.liveDecode.rows);
  for (let i = 0; i < state.inner.length; i++) state.inner[i] *= Math.exp(-dt / 6);
  // 泄漏强度不再只增不减：无新事件时缓慢回落，避免“峰值”永久停留
  state.leakStrength *= Math.exp(-dt / 8);

  if (now - state.lastSurfaceDecode > 0.25) {
    state.surfaceDecoded = decodeEmotionsRuntime(state.surfaceAU, state.surfaceAsym);
    state.lastSurfaceDecode = now;
  }

  updateMetrics(frame, now, dt, workerOut ? { maxActivation: workerOut.maxActivation } : res, auEff, workerOut || null);
  if (workerOut) {
    if (workerOut.driftRatio != null) handleDriftRatio(workerOut.driftRatio, now);
  } else {
    checkCalibrationDrift(now);
  }
  // P0-3（F-04）：灰度后验推断（默认关闭；异常不影响主流）
  if (INFERENCE_MODE) maybeStepInference(now, frame, auEff);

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
    const calmCtx = {
      leakAU: {},
      leakEmotion: decodeEmotionsRuntime({}),
      surfaceEmotion: state.surfaceDecoded,
      incongruence: 0,
      leakStrength: 0,
      metrics: state.metrics,
      quality: state.quality,
      stability: state.stability,
    };
    state.lastReadingCtx = calmCtx;
    state.reading = calibrateReadingConfidence(buildReading(calmCtx), state.confidenceCalibration);
    state.leakStrength = 0;
    state.leakEmotion = null;
    renderReading();
  } else if (!state.reading && now > 8 && now - state.lastEventAt > 4 && state.metrics.leak < 18) {
    const calmCtx = {
      leakAU: {},
      leakEmotion: decodeEmotionsRuntime({}),
      surfaceEmotion: state.surfaceDecoded,
      incongruence: 0,
      leakStrength: 0,
      metrics: state.metrics,
      quality: state.quality,
      stability: state.stability,
    };
    state.lastReadingCtx = calmCtx;
    state.reading = calibrateReadingConfidence(buildReading(calmCtx), state.confidenceCalibration);
    renderReading();
  }

  renderLive(now, dt);
}

/* ============================================================
   EXT-D-01：Web Worker 后处理客户端（?worker=1）
   主线程发送已门控/融合/基线扣除的帧，Worker 返回检测事件与情绪解码；
   采用“最新帧优先”背压：Worker 忙时仅保留最新等待帧，旧等待帧计入 workerDropped。
   ============================================================ */
let workerInitPromise = null;
const workerSync = { resetDirty: false, synced: null };

function markWorkerReset() {
  if (WORKER_MODE) workerSync.resetDirty = true;
}

async function ensureWorker() {
  if (!WORKER_MODE || state.workerFailed) return null;
  if (state.workerClient) return state.workerClient;
  if (!workerInitPromise) {
    workerInitPromise = (async () => {
      const mod = await import('./core-worker-client.js');
      const client = new mod.CoreWorkerClient();
      state.workerClient = client;
      workerSync.resetDirty = true;
      workerSync.synced = null;
      return client;
    })().catch((err) => {
      console.warn('[MICRO-X] Web Worker 初始化失败，回退主线程管线', err);
      state.workerFailed = true;
      state.workerClient = null;
      workerInitPromise = null;
      toast(tr('engine.workerInitFailedToast', {}, 'Web Worker 初始化失败，已回退主线程管线'), 'err');
      return null;
    });
  }
  return workerInitPromise;
}

function workerConfigSnapshot() {
  const cal = state.calibration;
  return {
    sensitivity: state.sensitivity,
    temporalMode: state.temporalMode,
    calRef: cal,
    calKey: cal ? `${cal.capturedAt || ''}:${cal.samples || 0}` : '',
  };
}

async function syncWorkerBeforeFrame(client) {
  const snap = workerConfigSnapshot();
  if (workerSync.resetDirty) {
    // init = 新建检测器并应用当前灵敏度/时序模式/校准，保证 reset 语义与主线程一致
    await client.init({ sensitivity: snap.sensitivity, temporalMode: snap.temporalMode, calibration: state.calibration || null });
    workerSync.resetDirty = false;
    workerSync.synced = snap;
    return;
  }
  const s = workerSync.synced;
  if (!s || s.sensitivity !== snap.sensitivity || s.temporalMode !== snap.temporalMode || s.calRef !== snap.calRef || s.calKey !== snap.calKey) {
    await client.request('config', { sensitivity: snap.sensitivity, temporalMode: snap.temporalMode, calibration: state.calibration || null });
    workerSync.synced = snap;
  }
}

function processContextMainThread(ctx) {
  const res = state.detector.push(ctx.detInput);
  applyDetectorOutcome(ctx, res, null);
}

function dispatchWorkerFrame(ctx) {
  if (state.workerInFlight) {
    // 背压：只保留最新一帧等待发送（旧等待帧直接丢弃并计数）
    if (state.workerPending) state.workerDropped = (state.workerDropped || 0) + 1;
    state.workerPending = ctx;
    return;
  }
  runWorkerContext(ctx);
}

async function runWorkerContext(ctx) {
  if (!state.running || state.paused || ctx.epoch !== state.dataEpoch) return;
  state.workerInFlight = true;
  const started = performance.now();
  try {
    const client = await ensureWorker();
    if (!client) {
      if (ctx.epoch === state.dataEpoch && state.running && !state.paused) processContextMainThread(ctx);
      return;
    }
    await syncWorkerBeforeFrame(client);
    const payload = {
      prepared: true,
      t: ctx.detInput.t,
      au: ctx.detInput.au,
      auEff: ctx.auEff,
      sides: ctx.detInput.sides,
      eyesClosed: ctx.detInput.eyesClosed,
      stability: ctx.detInput.stability,
      quality: ctx.detInput.quality,
      gate: ctx.detInput.gate,
      asym: state.asym,
      context: { metrics: { ...state.metrics }, asym: { ...(state.asym || {}) } },
    };
    const out = await client.frame(payload);
    const elapsed = performance.now() - started;
    if (ctx.epoch === state.dataEpoch && state.running) {
      state.workerApplied = (state.workerApplied || 0) + 1;
      state.workerLastMs = Number(elapsed.toFixed(2));
      if (!Array.isArray(state.workerLatencySamples)) state.workerLatencySamples = [];
      state.workerLatencySamples.push(elapsed);
      if (state.workerLatencySamples.length > 180) state.workerLatencySamples.shift();
      applyDetectorOutcome(ctx, null, out);
    }
  } catch (err) {
    console.warn('[MICRO-X] Worker 后处理失败，回退主线程', err);
    state.workerFailed = true;
    try { state.workerClient?.terminate?.(); } catch {}
    state.workerClient = null;
    workerInitPromise = null;
    if (ctx.epoch === state.dataEpoch && state.running && !state.paused) processContextMainThread(ctx);
    toast(tr('engine.workerPostFailedToast', {}, 'Worker 后处理失败，已回退主线程管线'), 'err');
  } finally {
    state.workerInFlight = false;
    drainWorkerQueue();
  }
}

function drainWorkerQueue() {
  const next = state.workerPending;
  state.workerPending = null;
  if (!next) return;
  if (!state.running || state.paused || next.epoch !== state.dataEpoch) return;
  if (state.workerFailed) {
    processContextMainThread(next);
    return;
  }
  dispatchWorkerFrame(next);
}

/* ============================================================
   事件分组 / 结算
   ============================================================ */
function groupEvent(ev, now) {
  // ACC-08：合并窗口与确认延迟统一读取 TIMING_CONFIG
  const mergeWindow = TIMING_CONFIG.mergeWindowSec ?? 0.32;
  const confirmDelayMs = Math.round((TIMING_CONFIG.groupWindowSec ?? 0.42) * 1000);
  let g = state.pendingGroups.find((x) => Math.abs(x.tStart - ev.tStart) < mergeWindow);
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
      sideEvidence: {},
      quality: 0,
      qN: 0,
      jointCount: 1,
      jointAus: [],
      geometryAU: null,
      geometryAvailable: false,
      timer: 0,
    };
    state.pendingGroups.push(g);
  }
  // ACC-16：合并左右通道峰值证据（主事件与 sideOnly 事件都可能携带）
  if (ev.sideEvidence) {
    for (const [k, v] of Object.entries(ev.sideEvidence)) {
      const cur = g.sideEvidence[k] || { leftPeak: 0, rightPeak: 0 };
      cur.leftPeak = Math.max(cur.leftPeak, v.leftPeak || 0);
      cur.rightPeak = Math.max(cur.rightPeak, v.rightPeak || 0);
      g.sideEvidence[k] = cur;
    }
  }
  g.tStart = Math.min(g.tStart, ev.tStart);
  g.tEnd = Math.max(g.tEnd, ev.tEnd);
  if (ev.activation > g.peak) {
    g.peak = ev.activation;
    g.peakT = ev.peakT;
    g.interval = ev.interval || null;
    g.uncertain = !!ev.uncertain;
    g.modelScore = ev.modelScore ?? null;
    // 批次 82：峰值时刻的几何 AU 证据（无几何基线/无 geometry 时为不可用）
    g.geometryAvailable = !!(state.lastGeometryAU && Number.isFinite(Number(state.lastGeometryAU[ev.au])));
    g.geometryAU = g.geometryAvailable ? Number(state.lastGeometryAU[ev.au]) : null;
    if (ev.metrics) g.metrics = ev.metrics;
  }
  g.aus[ev.au] = Math.max(g.aus[ev.au] || 0, ev.activation);
  g.values[ev.au] = Math.max(g.values[ev.au] || 0, ev.value);
  // 批次 82：合并协同 AU 证据
  const evJoint = Number.isFinite(Number(ev.jointCount)) ? Number(ev.jointCount) : 1;
  g.jointCount = Math.max(g.jointCount || 1, evJoint);
  if (Array.isArray(ev.jointAus)) {
    for (const k of ev.jointAus) {
      if (typeof k === 'string' && k && k !== ev.au && !g.jointAus.includes(k)) g.jointAus.push(k);
    }
  }
  // REV-18：只使用事件峰值时刻记录的 asym，缺失时不回退到结算时刻的当前帧
  const asymSrc = ev.asym || {};
  for (const k of ASYM_KEYS) {
    const v = asymSrc[k] || 0;
    if (Math.abs(v) > Math.abs(g.asym[k] || 0)) g.asym[k] = v;
  }
  if (ev.artifact) g.artifacts.push(ev.artifact);
  g.quality += ev.quality;
  g.qN += 1;

  if (g.timer) clearTimeout(g.timer);
  g.timer = setTimeout(() => finalizeGroup(g.id), confirmDelayMs);
}

/** 按合并后的持续时间分类；超过 subtleDur 视为宏观表情，不进入事件流（REV-14） */
function classifyEventType(dur) {
  const t = DETECTOR_CONFIG.thresholds;
  if (dur > t.subtleDur) return 'macro';
  return dur <= t.microDur ? 'micro' : 'subtle';
}

function finalizeGroup(id) {
  const idx = state.pendingGroups.findIndex((g) => g.id === id);
  if (idx < 0) return;
  const g = state.pendingGroups.splice(idx, 1)[0];
  if (g.timer) clearTimeout(g.timer);
  if (state.mode === 'idle') return;
  // REV-15：分组门槛跟随灵敏度对应的实际 minPeak，不再写死 0.12 / 0.22；被过滤数量计入统计
  const minGate = state.detector.thresholds.minPeak;
  if (g.peak < minGate) {
    state.stats.filtered += 1;
    return;
  }

  // 暂停期间允许已开始的 pending group 结算，但时间戳停在暂停点
  const now = state.paused ? (state.pauseAt - state.sessionStart) : perfNow() - state.sessionStart;
  const dur = Math.max(0.08, g.tEnd - g.tStart);
  const type = classifyEventType(dur);
  if (type === 'macro') {
    state.stats.filtered += 1;
    return;
  }
  const leakEmo = decodeEmotionsRuntime(g.aus, g.asym);
  if (leakEmo.neutral && g.peak < minGate * 1.8) {
    state.stats.filtered += 1;
    return;
  }

  const surface = state.surfaceDecoded || decodeEmotionsRuntime({});
  const incong = incongruenceBetween(leakEmo, surface, g.peak);
    const readingCtx = {
      leakAU: g.aus,
      leakEmotion: leakEmo,
      surfaceEmotion: surface,
      incongruence: incong,
      leakStrength: g.peak,
      metrics: g.metrics || state.metrics,
      quality: g.qN ? g.quality / g.qN : state.quality,
      stability: state.stability,
    };
    // EXT-F-02：保留判读输入上下文，切换语言时无需刷新即可重建同一条判读的中/英文版本
    state.lastReadingCtx = readingCtx;
    // ACC-11 / EXT-B-05：若通过 ?confidenceCalib= 加载了已标注事件拟合的 Platt 校准，则在此应用到判读置信度
    const reading = calibrateReadingConfidence(buildReading(readingCtx), state.confidenceCalibration);

  const ev = {
    id: state.nextEventId++,
    groupId: g.id,
    tStart: g.tStart,
    tEnd: g.tEnd,
    peakT: g.peakT,
    t: now,
    dur,
    // REV-14：合并后超过 subtleDur 的事件在上面按 macro 丢弃，不会伪装成 subtle
    type,
    aus: g.aus,
    values: g.values,
    asym: g.asym,
    sides: summarizeSideEvidence(g.sideEvidence),
    peak: g.peak,
    interval: g.interval || null,
    uncertain: !!g.uncertain,
    modelScore: g.modelScore ?? null,
    jointCount: g.jointCount || 1,
    jointAus: g.jointAus || [],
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

  // 批次 82：多源一致性与不确定标记（实时源：规则/HMM/几何/情绪原型·MLP/联合 AU；离线精修在报告/导出时补算）
  try {
    const prototypeDecoded = decodeEmotions(g.aus, g.asym);
    const prototypeTop = prototypeDecoded?.top ? { key: prototypeDecoded.top.key, score: prototypeDecoded.top.score } : null;
    const modelTop = state.emotionModel && leakEmo?.top ? { key: leakEmo.top.key, score: leakEmo.top.score } : null;
    const consensus = computeEventConsensus(ev, {
      temporalMode: state.temporalMode,
      refineKept: null,
      geometryAvailable: !!g.geometryAvailable,
      geometryAU: g.geometryAvailable ? g.geometryAU : null,
      prototypeTop,
      mlpTop: modelTop,
      minPeakGate: minGate,
      sensitivity: state.sensitivity,
    });
    ev.consensus = consensus;
    ev.needsReview = consensus.needsReview;
    ev.suggestedDecision = consensus.suggestedDecision;
    applyConsensusToReading(ev.reading, consensus);
    ev.confidence = Number.isFinite(Number(ev.reading?.confidence)) ? ev.reading.confidence : ev.confidence;
  } catch { /* 一致性失败不影响事件主流程 */ }

  // P0-3（F-04）：灰度后验推断开启时，给事件附加当时的后验/预测集/OOD 快照（默认关闭时不出现该字段）
  if (INFERENCE_MODE && state.stateInference) {
    const snap = compactInferenceSnapshot(state.stateInference);
    if (snap) ev.stateInference = snap;
  }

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
    if (ev.neutral) state.stats.neutralEvents = (state.stats.neutralEvents || 0) + 1;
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
  eventCount.textContent = a ? tr('events.countWithArtifacts', { n, a }, `${n} 个事件 · ${a} 伪迹`) : tr('events.count', { n }, `${n} 个事件`);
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
function renderDemoFrameFallback(frame, width, height) {
  const tmp = document.createElement('canvas');
  tmp.width = Math.max(1, Math.round(width));
  tmp.height = Math.max(1, Math.round(height));
  drawDemoFaceContent(
    tmp, tmp.width, tmp.height, 1, frame,
    tr('demo.watermark', {}, 'SYNTHETIC SIGNAL · 合成演示信号'),
  );
  return tmp;
}

function drawThumbTo(ctx) {
  ctx.clearRect(0, 0, 160, 120);
  ctx.fillStyle = '#05080f';
  ctx.fillRect(0, 0, 160, 120);
  if (state.mode === 'demo') {
    if (layerClient && state.lastDemoFrame) {
      // EXT-D-02：演示脸已移交 Worker，缩略图低频路径用最近帧在独立小画布重绘（不触碰已移交画布）
      try {
        const tmp = renderDemoFrameFallback(state.lastDemoFrame, 160, 120);
        ctx.drawImage(tmp, 0, 0, 160, 120);
      } catch {}
    } else if (demoFace.width) {
      drawCover(ctx, demoFace, demoFace.width, demoFace.height, 160, 120);
    }
  } else if (video.videoWidth) {
    drawCover(ctx, video, video.videoWidth, video.videoHeight, 160, 120);
  }
}
function finishThumbBlob(blob, now, epoch) {
  thumbPending = false;
  if (!blob || state.snapshotsDisabled || (state.thumbEpoch || 0) !== epoch) return;
  const fr = new FileReader();
  fr.onload = () => {
    // 会话重置/清空期间完成的旧缩略图直接丢弃，避免串线
    if (state.snapshotsDisabled || (state.thumbEpoch || 0) !== epoch) return;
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
  if (thumbPending || state.snapshotsDisabled || state.memoryDegraded) return;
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
    toast(tr('cam.needSessionToast', {}, '请先启动摄像头或演示模式'), 'err');
    return;
  }
  try {
    const c = document.createElement('canvas');
    let ctx;
    if (state.mode === 'demo') {
      let w, h, source = null;
      if (layerClient && state.lastDemoFrame) {
        const lay = layerClient.lastDemoLayout || { width: 1280, height: 720 };
        w = Math.max(1, Math.round(lay.width));
        h = Math.max(1, Math.round(lay.height));
        source = renderDemoFrameFallback(state.lastDemoFrame, w, h);
      } else if (demoFace.width) {
        w = demoFace.width;
        h = demoFace.height || 720;
        source = demoFace;
      }
      if (!source) throw new Error(tr('snap.noBlob', {}, '浏览器未能生成截图数据'));
      c.width = w;
      c.height = h;
      ctx = c.getContext('2d');
      // 与屏幕一致：演示画面同样跟随镜像开关
      ctx.save();
      if (state.mirror) { ctx.translate(w, 0); ctx.scale(-1, 1); }
      ctx.drawImage(source, 0, 0, w, h);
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
      try { if (overlay.width && overlay.height) ctx.drawImage(overlay, 0, 0, cw, ch); } catch {}
    }
    const blob = await new Promise((resolve) => c.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error(tr('snap.noBlob', {}, '浏览器未能生成截图数据'));
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `microx-frame-${fmtDateTime()}.png`;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    toast(tr('snap.savedToast', {}, '当前画面已保存'));
  } catch (err) {
    console.error('[MICRO-X] 截图失败', err);
    toast(tr('snap.failedToast', { msg: err?.message || tr('common.unknownError', {}, '未知错误') }, `截图失败：${err?.message || '未知错误'}`), 'err', 'MX-E010');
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
  mFace.textContent = state.faceSeen ? (state.quality < 0.35 ? tr('readout.faceWeak', {}, '信号弱') : tr('readout.faceLocked', {}, '已锁定')) : '--';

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
    innerIntensity.textContent = tr('readout.peakLeak', { v: Math.round(state.leakStrength * 100) }, `峰值 ${Math.round(state.leakStrength * 100)}`);
  } else {
    innerIntensity.textContent = tr('readout.noLeak', {}, '无显著泄漏');
  }

  // 表层
  if (state.surfaceDecoded) {
    const top = state.surfaceDecoded.top;
    surfaceEmo.textContent = localizedEmotionLabel(top, getLang()) || top.label;
    surfaceEmo.style.color = state.surfaceDecoded.neutral ? '#c3d1e8' : top.color;
    surfaceSub.textContent = state.surfaceDecoded.neutral ? tr('readout.surfaceNeutral', {}, '慢速基线 · 接近中性') : tr('readout.surfaceStrength', { v: Math.round(top.score * 100) }, `慢速基线 · 强度 ${Math.round(top.score * 100)}`);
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
    state.lastCurveNow = now;
    curve.draw(state.curve, state.markers.slice(-60), now, { waitingText: tr('chart.waiting', {}, '等待数据流…') });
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
  state.uiPhase = 'reading';
  innerBlock.dataset.tone = r.tone || 'neutral';
  const emoDef = state.leakEmotion || EMOTION_MAP[r.leakKey];
  const label = r.tone === 'neutral'
    ? tr('mf.steady', {}, '平稳')
    : (emoDef ? localizedEmotionLabel(emoDef, getLang()) : '—');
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
  confTag.textContent = formatConfidence(r.confidence, r);
}

/** 置信度展示（ACC-11/EXT-F-02）：0=证据不足；未校准时为证据充分度；已校准后显示校准命中概率；文案跟随语言 */
function formatConfidence(c, reading = null) {
  const v = Number(c) || 0;
  const lv = confidenceLevel(v, getLang());
  if (lv.level === 'insufficient') return tr('conf.insufficient', {}, '证据不足');
  // P0-2（F-03）：未加载真实校准包时，百分比仅为启发式证据充分度，不冒充概率；合成样例校准包单独标注
  if (reading && reading.calibrated) {
    const word = reading.calibrationStatus === 'synthetic'
      ? tr('conf.calibratedSynthetic', {}, '校准命中概率（合成样例，仅演示，非真实校准）')
      : tr('conf.calibrated', {}, '校准命中概率');
    return `${lv.label} · ${word} ${Math.round(v * 100)}%`;
  }
  const word = tr('conf.sufficiency', {}, '证据充分度（未校准启发式，非概率）');
  return `${lv.label} · ${word} ${Math.round(v * 100)}%`;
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
      <span class="ev-emo">${esc(ev.neutral ? tr('ev.neutral', {}, '未定') : localizedEmotionLabel(ev.emotion, getLang()))}</span>
      <span class="ev-kind ${ev.type}">${kindLabel}</span>
    </div>
    <div class="ev-meta"><span>${fmtClock(ev.tStart)}</span><span><b>${fmtMs(ev.dur)}</b></span><span class="ev-peak">${esc(tr('ev.peak', { v: (ev.peak * 100).toFixed(0) }, `峰值 ${(ev.peak * 100).toFixed(0)}`))}</span></div>
    <div class="ev-aus">${aus}</div>
    ${ev.thumb ? `<div class="ev-thumb"><img src="${ev.thumb}" alt=""></div>` : ''}
    <span class="ev-conf" title="${esc(formatConfidence(ev.confidence, ev.reading))}">${Math.round(ev.confidence * 100)}%${ev.reading?.calibrated ? '' : '*'}</span>`;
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
  el.innerHTML = `<span class="f-dot"></span>${esc(localizedEmotionLabel(ev.emotion, getLang()))}<b>+${(ev.peak * 100).toFixed(0)}</b><em>${fmtMs(ev.dur)}</em>`;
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
    toast(tr('ev.toastMissing', {}, '该事件已从缓存中移除，无法查看详情'), 'err');
    return;
  }

  const lang = getLang();
  const en = lang === 'en';
  const aus = Object.entries(ev.aus).sort((a, b) => b[1] - a[1]).slice(0, 7);
  const auName = (k) => auDisplayName(AU_DEFS.find((d) => d.key === k));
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
        <span class="k" style="width:auto;color:${r.color}">${esc(localizedEmotionLabel(r, lang))}</span>
        <span class="track"><i style="width:${Math.min(100, r.score * 120)}%;background:${r.color}"></i></span>
        <span class="v">${Math.round(r.score * 100)}</span>
      </div>`)
    .join('') || `<p class="ev-caveat">${en ? 'No clear emotion prototype matched.' : '未匹配到明确的情绪原型。'}</p>`;

  const kindLabel = ev.type === 'micro'
    ? (en ? 'Micro-expression' : '微表情')
    : ev.type === 'subtle'
      ? (en ? 'Subtle expression' : '细微表情')
      : (en ? 'Macro expression' : '宏观表情');
  const artifactLabel = ev.artifact
    ? (en
      ? ({ blink: 'Blink artifact', motion: 'Head motion', quality: 'Low frame quality', oral: 'Oral movement (likely talking/chewing)' }[ev.artifact] || 'Artifact')
      : ({ blink: '眨眼伪迹', motion: '头部运动', quality: '画质不足', oral: '口部运动（疑似说话/咀嚼）' }[ev.artifact] || '伪迹'))
    : null;
  const ann = state.annotations?.[ev.id] || null;
  const surfaceTop = ev.surface?.top;
  const surfaceLabel = surfaceTop ? localizedEmotionLabel(surfaceTop, lang) : (en ? 'Steady' : '平静');
  const sideMode = (mode) => (en
    ? (mode === 'left' ? 'Left-dominant' : mode === 'right' ? 'Right-dominant' : 'Bilateral')
    : (mode === 'left' ? '左侧主导' : mode === 'right' ? '右侧主导' : '双侧'));
  const annButtons = en ? [['true', 'True'], ['false', 'False'], ['unsure', 'Unsure']] : [['true', '真'], ['false', '假'], ['unsure', '不确定']];

  eventBody.innerHTML = `
    <div class="ev-detail-top">
      <span class="tag">EVENT #${ev.id}</span>
      <span class="time">${fmtClock(ev.tStart)} · ${kindLabel} · ${fmtMs(ev.dur)}</span>
      ${artifactLabel ? `<span class="tag" style="color:var(--amber);border-color:rgba(255,180,84,.3)">${artifactLabel}</span>` : ''}
    </div>
    <div class="ev-detail-title" style="--ec:${ev.emotion.color}">
      <b>${esc(ev.neutral ? tr('ev.neutral', {}, '未定') : localizedEmotionLabel(ev.emotion, lang))}</b>
      <span>${en ? 'Peak activation' : '峰值激活'} ${Math.round(ev.peak * 100)} · ${ev.confidence > 0 ? formatConfidence(ev.confidence, ev.reading) : tr('conf.insufficient', {}, '证据不足')}</span>
    </div>
    <div class="ev-detail-grid">
      <div class="ev-detail-panel">
        <h3>${en ? 'AU Combination · ACTION UNITS' : 'AU 组合 · ACTION UNITS'}</h3>
        <div class="detail-aus">${auBars}</div>
        <div class="detail-meta">
          ${aus.map(([k]) => `<span class="chip au">${esc(k)} ${esc(auName(k))}</span>`).join('')}
        </div>
      </div>
      <div class="ev-detail-panel">
        <h3>${en ? 'Emotion Prototype Match' : '情绪原型匹配'}</h3>
        <div class="detail-aus">${emoBars}</div>
        ${ev.thumb ? `<img class="ev-thumb-lg" style="margin-top:10px" src="${ev.thumb}" alt="${en ? 'Event frame' : '事件画面'}">` : ''}
      </div>
    </div>
    <div class="ev-detail-panel" style="margin-top:14px">
      <h3>${en ? 'Reading' : '判读'}</h3>
      <div class="ev-detail-title" style="margin-bottom:4px"><b style="font-size:19px;--ec:${ev.emotion.color}">${esc(ev.reading.title)}</b></div>
      <p class="ev-narrative">${esc(ev.reading.body)}</p>
      <div class="detail-meta">
        <span class="chip">${en ? 'Surface' : '表层'}：${esc(surfaceLabel)}</span>
        <span class="chip warn" title="${en ? 'Degree of mismatch between the event AU combination and the 1.8s surface expression (not equivalent to lying)' : '事件 AU 组合与 1.8 秒表层表情的不一致程度（不等同于说谎）'}">${en ? 'Event masking index' : '事件掩饰指数'} ${Math.round(ev.incongruence * 100)}%</span>
        ${Object.entries(ev.sides || {}).map(([k, v]) => `<span class="chip" title="${en ? `Independent left/right channels: ${esc(k)} left peak ${v.leftPeak} / right peak ${v.rightPeak} (after head-pose bias correction)` : `左右通道独立检测：${esc(k)} 左峰值 ${v.leftPeak} / 右峰值 ${v.rightPeak}（扣除头姿偏置后）`}">${esc(k)}${en ? ': ' : '：'}${sideMode(v.mode)}</span>`).join('')}
        ${ev.jointCount > 1 ? `<span class="chip" title="${en ? `Other AUs active near the peak: ${esc((ev.jointAus || []).join(', '))}` : `峰值附近同时激活的其它 AU：${esc((ev.jointAus || []).join('、'))}`}">${en ? 'Joint AUs' : '协同 AU'} ${ev.jointCount}</span>` : ''}
        ${Number.isFinite(ev.matchScore) ? `<span class="chip" title="${en ? 'Template match score for the fast-rise/slow-fall micro-expression shape (0–1; evidence only, does not determine event type)' : '微表情快升慢降模板匹配分（0–1，仅作证据，不直接决定事件类型）'}">${en ? 'Shape match' : '形态匹配'} ${Math.round(ev.matchScore * 100)}%</span>` : ''}
        ${ev.consensus ? `<span class="chip${ev.consensus.needsReview ? ' warn' : ''}" title="${en ? 'Multi-source consensus (rule / HMM / offline refinement / geometry / emotion prototype·MLP / joint AU); conflict or insufficient evidence weakens confidence and suggests abstention — heuristic, not a diagnosis' : '多源一致性（规则 / HMM 时序 / 离线精修 / 几何 / 情绪原型·MLP / 联合 AU）；冲突或证据不足时弱化置信度并建议拒识——启发式交叉校验，不是诊断结论'}">${esc(tr('consensus.level.' + ev.consensus.level, {}, ev.consensus.level))}${(ev.consensus.factors || []).length ? ` · ${ev.consensus.factors.map((f) => tr('consensus.factor.' + f, {}, f)).join(en ? ', ' : '、')}` : ''}${ev.consensus.needsReview ? ` · ${tr('consensus.review', {}, en ? 'Review needed' : '建议复核')}` : ''}</span>` : ''}
        ${(ev.reading.tags || []).map((t) => `<span class="chip">${esc(t)}</span>`).join('')}
      </div>
      ${ev.reading.tendency ? `<div class="tendency" style="display:flex"><span>${tr('readout.tendency', {}, '行为倾向')}</span><b>${esc(ev.reading.tendency)}</b></div>` : ''}
    </div>
    <p class="ev-caveat">${en
      ? 'A single micro-expression only shows that "some rapid facial movement occurred"; it cannot uniquely imply an emotion, let alone be used to judge lying. Combine it with context and repeated observations.'
      : '单次微表情只能说明"出现了某种快速面部动作"，不能唯一推出情绪，更不能用于判断说谎。请结合语境与多次观察。'}</p>
    <div class="ev-annotate" data-ann-id="${ev.id}">
      <span>${en ? 'Event annotation:' : '事件标注：'}</span>
      ${annButtons.map(([k, label]) => `<button class="mini-btn${ann?.label === k ? ' is-on' : ''}" type="button" data-ann="${k}">${label}</button>`).join('')}
      <input type="text" class="ann-note" maxlength="120" placeholder="${en ? 'Note (optional, stored locally)' : '备注（可选，存本机）'}" value="${esc(ann?.note || '')}" />
    </div>
    ${state.clipClips?.has?.(ev.id) ? `<div style="margin-top:8px"><button class="mini-btn" type="button" data-clip-id="${ev.id}">${en ? 'Save clip around event (~4 s, generated locally)' : '保存事件附近片段（约 4 秒，本地生成）'}</button><span class="help-note" style="margin-left:8px">${en ? 'Clips are kept in memory only and disappear on close/clear' : '片段仅保存在内存，关闭/清除后消失'}</span></div>` : ''}`;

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

function overlaySizeNow() {
  if (!overlayRect) refreshOverlayRect();
  return overlayRect || { width: 0, height: 0 };
}

function overlayCtx() {
  // 缓存尺寸：避免 60fps 每帧强制 layout；由 ResizeObserver / resize 失效
  const rect = overlaySizeNow();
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

function clearOverlayCanvas() {
  if (layerClient) { layerClient.clearOverlay(); return; }
  overlay.getContext('2d')?.clearRect(0, 0, overlay.width, overlay.height);
}

function clearDemoFaceCanvas() {
  if (layerClient) { layerClient.clearDemoFace(); return; }
  demoFace.getContext('2d')?.clearRect(0, 0, demoFace.width, demoFace.height);
}

function drawDemoFaceFrame(frame) {
  if (layerClient) { layerClient.drawDemoFace(frame); return; }
  drawDemoFace(demoFace, frame);
}

function buildOverlayPayload(lm, frame, subjects, width, height) {
  const mf = subjects?.multiFace && Array.isArray(subjects.multiFace.tracks)
    ? {
        primaryId: subjects.multiFace.primaryId,
        tracks: subjects.multiFace.tracks.map((t) => ({
          id: t.id,
          visible: !!t.visible,
          bbox: t.bbox || null,
          excluded: !!t.excluded,
          eventCount: t.eventCount || 0,
          metrics: { mask: t.metrics?.mask || 0 },
          decode: t.decode ? {
            neutral: !!t.decode.neutral,
            top: t.decode.top ? {
              key: t.decode.top.key,
              label: t.decode.top.label,
              labelEn: t.decode.top.labelEn,
              short: t.decode.top.short,
              glyph: t.decode.top.glyph,
              color: t.decode.top.color,
            } : null,
          } : null,
        })),
      }
    : null;
  const faces = subjects && Array.isArray(subjects.faces)
    ? subjects.faces.map((f) => ({ bbox: f?.bbox || null }))
    : null;
  return {
    landmarks: lm || null,
    frame: { au: { ...(frame?.au || {}) } },
    width,
    height,
    videoWidth: video.videoWidth || 1280,
    videoHeight: video.videoHeight || 720,
    mirror: !!state.mirror,
    engineReady: !!state.engine,
    liveActs: { ...(state.liveActs || {}) },
    surfaceAU: { ...(state.surfaceAU || {}) },
    readingTone: state.reading?.tone || null,
    subjectSelectionManual: !!state.subjectSelectionManual,
    subjects: subjects ? {
      faces,
      subjectIndex: subjects.subjectIndex,
      multiFace: mf,
    } : null,
  };
}

function drawNoFace() {
  if (layerClient) {
    layerClient.drawNoFace();
    return;
  }
  const { ctx, w, h } = overlayCtx();
  paintNoFace(ctx, { width: w, height: h, text: tr('overlay.noFace', {}, '未检测到人脸 · 请正对镜头') });
}

function drawOverlay(lm, frame, now, subjects = null) {
  if (layerClient) {
    const size = overlaySizeNow();
    layerClient.drawOverlay(buildOverlayPayload(lm, frame, subjects, size.width, size.height));
    return;
  }
  const { ctx, w, h } = overlayCtx();
  paintOverlay(ctx, buildOverlayPayload(lm, frame, subjects, w, h), overlayConfig);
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
  state.stats.neutralEvents = 0;
  state.stats.artifacts = 0;
  state.stats.emotionCounts = {};
  state.stats.maxLeak = 0;

  eventList.innerHTML = emptyHintHtml();
  eventCount.textContent = tr('events.count', { n: 0 }, '0 个事件');
  videoWrap.querySelectorAll('.flash-pill').forEach((p) => p.remove());
  innerBlock.dataset.tone = 'neutral';
  innerEmo.textContent = '—';
  innerIntensity.textContent = tr('readout.noLeak', {}, '无显著泄漏');
  narrative.textContent = tr('readout.waitingNarrative', {}, '系统正在等待第一个可用的面部信号。检测开始后，这里会显示对当下心理状态的推断。');
  readChips.innerHTML = '';
  tendency.hidden = true;
  confTag.textContent = tr('readout.confTagIdle', {}, '置信度 --');
  radar.draw(new Array(EMOTIONS.length).fill(0), valuesOf(state.surfaceDecoded?.rows));
  toast(tr('events.clearedToast', {}, '事件流已清空'));
}

function resetSession() {
  nextSessionToken();
  stopReplay({ clear: false });
  cancelCalibration(false);
  cancelProbe(false);
  cancelGazeCalib();
  state.calib = { active: false, start: 0, duration: 8, samples: [], rejected: { pose: 0, mouth: 0, blink: 0, quality: 0 }, tick: 0 };
  state.probe = { active: false, index: -1, start: 0, duration: 0, current: null, results: [], tick: 0, timer: 0 };
  // 保留个体校准基线（REV-01）：重置只清空会话数据，不抹掉档案基线
  state.detector = createDetector();
  resetAnalysisData({ resetClock: true, clearUI: true });
  reviewState.checked.clear();
  state.demoSource?.reset?.();
  // 暂停中重置时同步暂停起点，避免恢复时 sessionStart 被加到未来
  if (state.paused) state.pauseAt = perfNow();
  toast(tr('session.resetToast', {}, '会话已重置'));
  if (state.mode === 'live' && state.running && !state.calibration && !MULTI_FACE_MODE) startCalibration({ auto: true });
}

/* ============================================================
   事件绑定
   ============================================================ */
buildAUGrid();
buildEmotionList();
radar.draw();
curve.draw([], [], 0, { waitingText: tr('chart.waiting', {}, '等待数据流…') });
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
    toast(tr('calib.needCamera', {}, '校准需要先启动摄像头'), 'err');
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
// P0-4（F-05）：主动探针每段可选 1 次用户自报，仅记作研究标签（selfReport），不参与面部后验更新
if (probeSelf) {
  probeSelf.addEventListener('click', (e) => {
    const btn = e.target && e.target.closest ? e.target.closest('[data-probe-self]') : null;
    if (!btn || !state.probe?.active || !state.probe.current) return;
    const key = btn.getAttribute('data-probe-self');
    const t = probeClockTime(perfNow());
    const cur = state.probe.current;
    if (key === 'skip') {
      cur.selfReport = { state: null, skipped: true, source: 'user-self-report', t };
    } else if (PROBE_STATES.includes(key)) {
      cur.selfReport = { state: key, skipped: false, source: 'user-self-report', t };
    } else return;
    for (const b of probeSelf.querySelectorAll('[data-probe-self]')) {
      const on = b === btn;
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
  });
}

probeBody.addEventListener('click', (e) => {
  if (e.target.closest('[data-probe-close]')) {
    probeDialog.close();
  } else if (e.target.closest('[data-probe-again]')) {
    probeDialog.close();
    setTimeout(startProbe, 320);
  } else if (e.target.closest('[data-probe-export]')) {
    exportActiveProbePackage();
  }
});

btnSelfTest.addEventListener('click', () => {
  const result = runSelfTest(getLang());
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
      toast(tr('cam.fallbackToast', {}, '所选摄像头不可用，已回退到其他设备'), 'err');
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
    markWorkerReset();
    // EXT-A-01：切换摄像头后清空旧轨道并保留人脸编号递增，避免新旧画面复用同一 faceId
    if (MULTI_FACE_MODE && state.multiFace) {
      state.multiFace.clearTracks();
      state.multiFaceTracks = [];
      state.multiFaceAssignments = [];
      state.multiFacePrimaryId = null;
      state.multiFacePrimaryManual = false;
      state.lastMultiFaceAt = -1;
    }
    // 暂停中切换时 startCalibration 会直接返回，必须恢复旧校准
    if (state.calibration) state.detector.applyCalibration(state.calibration);
    state.surfaceInit = false;
    state.surfaceDecoded = null;
    state.noFaceHandled = false;
    state.missingSince = 0;
    const track = stream.getVideoTracks()[0];
    track?.addEventListener?.('ended', () => {
      if (!isCurrentSession(token) || state.stream !== stream) return;
      toast(tr('cam.disconnectedToast', {}, '摄像头已断开或被系统回收，分析已停止'), 'err', 'MX-E007');
      stopSession();
    });
    updateCaptureInfo(track);
    sourceTag.textContent = (track?.label || 'CAMERA').slice(0, 26).toUpperCase();
    toast(MULTI_FACE_MODE ? tr('mf.clearToast', {}, '摄像头已切换：多人脸轨道已清空，将以新 ID 重新跟踪') : tr('cam.switchedToast', {}, '摄像头已切换，请重新校准'));
    if (!MULTI_FACE_MODE) startCalibration({ auto: true });
  } catch (err) {
    if (!isCurrentSession(token)) return;
    console.error('[MICRO-X] 切换摄像头失败', err);
    toast(tr('cam.switchFailedToast', {}, '摄像头切换失败，请重试'), 'err', errorCodeForCamera(err));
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
  else if (btn.dataset.export === 'refined-csv') exportRefinedCSV();
  else if (btn.dataset.export === 'reliability-svg') exportReliabilitySVG();
  else if (btn.dataset.export === 'print') window.print();
});

document.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.repeat) return;
  if (document.querySelector('dialog[open]')) return;
  if (e.target?.closest?.('input, select, textarea, [contenteditable="true"]')) return;
  if (e.code === 'Space') {
    // REV-22：焦点在按钮/链接上时把空格留给控件自身（可正常激活按钮）
    if (e.target?.closest?.('button, a, [role="button"]')) return;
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
    // REV-04：页面隐藏时暂停回放，避免后台定时器继续推进
    if (state.replay?.active && state.replay.playing) {
      state.replay.playing = false;
      if (btnReplayPlay) btnReplayPlay.textContent = tr('replay.play', {}, '播放');
    }
    // REV-08：后台不完成校准/引导观察计时，避免恢复后时钟基准错位
    if (state.calib.active) {
      cancelCalibration(false);
      toast(tr('calib.backgroundCancelToast', {}, '页面切到后台，已取消本次校准；返回后可重新校准'));
    }
    if (state.probe.active) cancelProbe(false);
    return;
  }
  if (!state.hiddenAt) return;
  const away = perfNow() - state.hiddenAt;
  state.hiddenAt = 0;
  if (!state.running || state.paused) return;
  // 后台时间不计入“分析时长”，并重置帧/包络，避免恢复时产生跨时间跳跃
  state.sessionStart += away;
  if (state.mode === 'live') state.videoClockBase = (state.videoClockBase || 0) + away;
  state.currentFrameMediaTime = null;
  state.lastFrameMediaTime = null;
  state.lastIngestAt = 0;
  state.lastVideoTime = -1;
  state.lastTick = 0;
  state.detector.reset();
  markWorkerReset();
  if (state.calibration) state.detector.applyCalibration(state.calibration);
  state.multiFace?.resetStreams?.();
  if (state.mode === 'demo') {
    state.demoSource?.reset?.();
    if (!state.raf) state.raf = requestAnimationFrame(loop);
  } else if (state.mode === 'live') {
    cancelVideoFrame();
    scheduleLiveFrame();
  }
});

window.addEventListener('resize', () => {
  refreshOverlayRect();
  if (state.mode === 'demo' && state.frameAU) {
    const frame = {
      t: 0,
      au: state.frameAU,
      asym: state.asym,
      gaze: state.gaze,
      head: state.head,
      eyesClosed: 0,
    };
    state.lastDemoFrame = frame;
    drawDemoFaceFrame(frame);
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

/** ACC-07：可选加载离线训练的轻量 MLP 情绪模型（?emotionModel=./models/emotion-model.sample.json），失败回退启发式原型 */
async function loadEmotionModelFrom(url) {
  try {
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const def = await res.json();
    const model = createEmotionModel(def);
    state.emotionModel = model;
    state.emotionModelInfo = {
      url,
      type: model.type,
      classes: model.classes,
      temperature: model.temperature,
      trainedOn: model.trainedOn,
      metrics: model.metrics,
    };
    toast(tr('model.loadedToast', { synthetic: !!model.trainedOn?.syntheticOnly }, `已加载数据驱动情绪模型（实验性）${model.trainedOn?.syntheticOnly ? '：合成冒烟模型，仅用于验证管线' : ''}`));
  } catch (err) {
    console.warn('[MICRO-X] 情绪模型加载失败，回退启发式原型', err);
    state.emotionModel = null;
    state.emotionModelInfo = null;
    toast(tr('model.loadFailedToast', {}, '情绪模型加载失败，继续使用启发式原型解码'), 'err');
  }
}
if (URL_PARAMS.get('emotionModel')) {
  setTimeout(() => loadEmotionModelFrom(URL_PARAMS.get('emotionModel')), 0);
}

/**
 * ACC-11 / EXT-B-05：可选加载离线拟合的置信度校准文件（?confidenceCalib=./models/confidence-calibration.sample.json）。
 * 由 scripts/calibrate_confidence.mjs 在「会话 JSON + 审核标注集 JSON」上拟合 Platt 缩放与可靠性分箱；
 * 仅当 platt.calibrated=true 时应用到判读/事件置信度（无证据仍为 0/证据不足），失败或退化时保持未校准。
 */
async function loadConfidenceCalibrationFrom(url) {
  try {
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const pack = await res.json();
    const chk = validateConfidenceCalibration(pack, getLang());
    if (!chk.ok) throw new Error(chk.errors.join('; '));
    const usable = pack.platt?.calibrated === true;
    // P0-2（F-03）：none=未加载/不可用；synthetic=合成样例校准包（仅演示）；real=非合成校准包
    const calibrationStatus = !usable ? 'none' : (pack.syntheticOnly === true ? 'synthetic' : 'real');
    state.confidenceCalibration = pack;
    state.confidenceCalibrationInfo = {
      url,
      loaded: true,
      calibrated: usable,
      calibrationStatus,
      schema: pack.schema,
      target: pack.target || 'event-validity',
      a: pack.platt.a,
      b: pack.platt.b,
      n: pack.platt.n,
      degenerate: !!pack.platt.degenerate,
      eceBefore: pack.reliability?.eceBefore ?? null,
      eceAfter: pack.reliability?.eceAfter ?? null,
      brierBefore: pack.reliability?.brierBefore ?? null,
      brierAfter: pack.reliability?.brierAfter ?? null,
      // 批次 81：可选受控拒识阈值/风险-覆盖摘要（写入 meta.confidenceCalibration 便于导出追溯）
      selectiveFeasible: !!(pack.selective && pack.selective.feasible === true && Number.isFinite(Number(pack.selective.threshold))),
      selectiveThreshold: Number.isFinite(Number(pack.selective?.threshold)) ? Number(pack.selective.threshold) : null,
      selectiveTargetRisk: Number.isFinite(Number(pack.selective?.targetRisk)) ? Number(pack.selective.targetRisk) : null,
      selectiveCoverage: Number.isFinite(Number(pack.selective?.coverage)) ? Number(pack.selective.coverage) : null,
      selectiveErrorUpperBound: Number.isFinite(Number(pack.selective?.errorUpperBound)) ? Number(pack.selective.errorUpperBound) : null,
      riskAurc: Number.isFinite(Number(pack.riskCoverage?.aurc)) ? Number(pack.riskCoverage.aurc) : null,
      riskEaurc: Number.isFinite(Number(pack.riskCoverage?.eaurc)) ? Number(pack.riskCoverage.eaurc) : null,
      syntheticOnly: !!pack.syntheticOnly,
    };
    state.multiFace?.setConfidenceCalibration?.(usable ? pack : null);
    if (usable) {
      toast(tr('confidence.loadedToast', { synthetic: !!pack.syntheticOnly }, `已加载置信度校准${pack.syntheticOnly ? '（合成冒烟校准，仅用于验证管线）' : ''}：事件/判读置信度将按标注拟合曲线调整`));
    } else {
      toast(tr('confidence.insufficientToast', {}, '已加载置信度校准文件，但样本不足或退化：未启用校准，保持原始证据充分度'));
    }
  } catch (err) {
    console.warn('[MICRO-X] 置信度校准加载失败，保持未校准证据充分度', err);
    state.confidenceCalibration = null;
    state.confidenceCalibrationInfo = { url, loaded: false, calibrated: false, calibrationStatus: 'none', error: String(err?.message || err) };
    state.multiFace?.setConfidenceCalibration?.(null);
    toast(tr('confidence.loadFailedToast', {}, '置信度校准加载失败，继续使用未校准的证据充分度'), 'err');
  }
}
if (URL_PARAMS.get('confidenceCalib')) {
  setTimeout(() => loadConfidenceCalibrationFrom(URL_PARAMS.get('confidenceCalib')), 0);
}

function consentGranted() {
  if (URL_PARAMS.get('accept') === '1') return true;
  try { return localStorage.getItem(CONSENT_KEY) === 'accepted'; } catch { return false; }
}
let pendingConsentAction = null;
function ensureConsent(action = null) {
  if (consentGranted()) return true;
  // REV-13：记录用户同意后要继续执行的动作（?demo=1 / ?kiosk=1 / 点击启动等）
  if (typeof action === 'function') pendingConsentAction = action;
  if (consentDialog && !consentDialog.open) { try { consentDialog.showModal(); } catch {} }
  toast(tr('consent.needAcceptToast', {}, '请先阅读并确认使用边界'), 'err');
  return false;
}
btnConsentAccept?.addEventListener('click', () => {
  try { localStorage.setItem(CONSENT_KEY, 'accepted'); } catch {}
  consentDialog?.close();
  toast(tr('consent.acceptedToast', {}, '已确认使用边界'));
  const action = pendingConsentAction;
  pendingConsentAction = null;
  if (typeof action === 'function') setTimeout(action, 0);
});
btnConsentDecline?.addEventListener('click', () => {
  try { localStorage.setItem(CONSENT_KEY, 'declined'); } catch {}
  pendingConsentAction = null;
  consentDialog?.close();
  toast(tr('consent.declinedToast', {}, '未同意使用边界：已禁用摄像头与演示分析'), 'err');
});
btnConsentWithdraw?.addEventListener('click', () => {
  const wasRunning = state.running || state.mode !== 'idle';
  pendingConsentAction = null;
  stopReplay({ clear: false });
  if (wasRunning) stopSession();
  try { localStorage.setItem(CONSENT_KEY, 'declined'); } catch {}
  toast(tr('consent.withdrawnToast', {}, '已撤回使用同意：摄像头与演示分析已停用；如需再次使用请重新确认边界'), 'err');
  setTimeout(() => ensureConsent(), 350);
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
function a11yLabel(mode) {
  const key = mode === 'large' ? 'a11y.modeLarge' : mode === 'contrast' ? 'a11y.modeContrast' : 'a11y.modeStandard';
  const fb = mode === 'large' ? '大字' : mode === 'contrast' ? '高对比' : '标准';
  return tr(key, {}, fb);
}
let a11yMode = '';
function applyA11y(mode) {
  a11yMode = A11Y_MODES.includes(mode) ? mode : '';
  if (a11yMode) document.documentElement.dataset.a11y = a11yMode;
  else delete document.documentElement.dataset.a11y;
  try { localStorage.setItem(A11Y_KEY, a11yMode); } catch {}
  if (btnA11y) {
    btnA11y.title = tr('a11y.title', { mode: a11yLabel(a11yMode) }, `显示模式：${a11yLabel(a11yMode)}（点击切换 标准/大字/高对比）`);
    btnA11y.classList.toggle('is-on', !!a11yMode);
  }
}
btnA11y?.addEventListener('click', () => {
  const next = A11Y_MODES[(A11Y_MODES.indexOf(a11yMode) + 1) % A11Y_MODES.length];
  applyA11y(next);
  toast(tr('a11y.toast', { mode: a11yLabel(next) }, `显示模式：${a11yLabel(next)}`));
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
  if (!silent) toast(tr('preset.switchedToast', { name: presetSelect?.selectedOptions?.[0]?.textContent || state.preset }, `已切换预设：${presetSelect?.selectedOptions?.[0]?.textContent || state.preset}`));
}
presetSelect?.addEventListener('change', () => applyPreset(presetSelect.value));

// ---- 本地档案 / 会话持久化（IndexedDB） ----
let profilesCache = [];
let sessionsCache = [];

async function ensureDefaultProfile() {
  let p = profilesCache.find((x) => x.id === 'default');
  if (!p) {
    p = { id: 'default', name: tr('profile.defaultName', {}, '默认档案'), createdAt: new Date().toISOString(), calibration: null };
    profilesCache.push(p);
    await saveProfile(p);
  }
  return p;
}
function renderProfileOptions() {
  if (!profileSelect) return;
  profileSelect.innerHTML = profilesCache
    .map((p) => `<option value="${esc(p.id)}">${esc(p.id === 'default' ? tr('help.defaultProfile', {}, '默认档案') : p.name)}</option>`)
    .join('');
  profileSelect.value = state.profileId;
}
async function refreshSavedSessions() {
  if (!savedSessionsEl) return;
  try { sessionsCache = await listSessions(state.profileId); } catch { sessionsCache = []; }
  const locale = getLang() === 'en' ? 'en-US' : 'zh-CN';
  const prevA = compareA?.value || '';
  const prevB = compareB?.value || '';
  const opts = sessionsCache.map((s) => `<option value="${esc(s.id)}">${esc(s.name)} · ${esc(new Date(s.savedAt).toLocaleString(locale))}</option>`).join('');
  if (compareA) compareA.innerHTML = `<option value="">${esc(tr('help.compareAOld', {}, '会话 A（较旧）'))}</option>${opts}`;
  if (compareB) compareB.innerHTML = `<option value="">${esc(tr('help.compareBNew', {}, '会话 B（较新）'))}</option>${opts}`;
  if (compareA && compareB && sessionsCache.length >= 2) {
    compareB.value = sessionsCache.some((s) => s.id === prevB) ? prevB : sessionsCache[0].id;
    compareA.value = sessionsCache.some((s) => s.id === prevA) ? prevA : sessionsCache[1].id;
  }
  const en = getLang() === 'en';
  if (!sessionsCache.length) {
    savedSessionsEl.innerHTML = `<p class="help-note" style="margin:4px 0">${en ? 'No saved sessions in this profile yet. Click "Save Current Session" to write to local IndexedDB.' : '当前档案暂无已保存会话。点击“保存当前会话”即可写入本机 IndexedDB。'}</p>`;
    return;
  }
  savedSessionsEl.innerHTML = sessionsCache.map((s) => `
    <div class="saved-session">
      <b>${esc(s.name)}</b>
      <span>${esc(new Date(s.savedAt).toLocaleString(locale))}</span>
      <span>${Math.round(s.summary?.wallSec || 0)}s · ${s.summary?.events || 0} ${en ? 'events' : '事件'} · ${(s.replayFrames || []).length} ${en ? 'replay frames' : '回放帧'}</span>
      <button class="mini-btn" type="button" data-replay="${esc(s.id)}">${en ? 'Replay' : '回放'}</button>
      <button class="mini-btn danger" type="button" data-del-session="${esc(s.id)}">${en ? 'Delete' : '删除'}</button>
    </div>`).join('');
}
async function initStorageUI() {
  if (!hasIDB()) {
    if (savedSessionsEl) savedSessionsEl.innerHTML = `<p class="help-note">${esc(tr('storage.unsupported', {}, '当前环境不支持 IndexedDB，本地持久化不可用（实时分析不受影响）。'))}</p>`;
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
  // REV-27：按列直接抽取回放帧，不再先物化 30000 个行对象
  const replayFrames = state.rawFrames.replayFrames(6000);
  return {
    id: `s_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    profileId: state.profileId,
    name: (sessionName?.value.trim() || tr('session.defaultName', { time: new Date().toLocaleString(getLang() === 'en' ? 'en-US' : 'zh-CN') }, `会话 ${new Date().toLocaleString('zh-CN')}`)).slice(0, 60),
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
  if (!hasIDB()) { toast(tr('session.unsupportedIdb', {}, '当前环境不支持本地持久化'), 'err', 'MX-E008'); return; }
  try {
    const rec = buildSessionRecord();
    await saveSession(rec);
    if (sessionName) sessionName.value = '';
    await refreshSavedSessions();
    toast(getLang() === 'en' ? `Session saved locally: ${rec.name}` : `会话已保存到本机：${rec.name}`);
  } catch (err) {
    console.error('[MICRO-X] 保存会话失败', err);
    toast((getLang() === 'en' ? 'Failed to save session: ' : '保存会话失败：') + (err?.message || (getLang() === 'en' ? 'Unknown error' : '未知错误')), 'err', 'MX-E008');
  }
});
profileSelect?.addEventListener('change', async () => {
  const id = profileSelect.value;
  if (id === state.profileId) return;
  try {
    if (state.running || state.mode !== 'idle') stopSession();
    stopReplay({ clear: false });
    state.profileId = id;
    const prof = profilesCache.find((p) => p.id === id);
    state.calibration = prof?.calibration || null;
    state.detector = createDetector();
    resetAnalysisData({ resetClock: true, clearUI: true });
    await refreshSavedSessions();
    toast(tr('profile.switched', { name: prof?.name || id, hasCal: !!state.calibration }, `已切换到档案：${prof?.name || id}${state.calibration ? '（已载入独立基线）' : '（尚无校准基线）'}`));
  } catch (err) {
    console.error('[MICRO-X] 切换档案失败', err);
  }
});
btnNewProfile?.addEventListener('click', async () => {
  const name = newProfileName?.value.trim();
  if (!name) { toast(tr('profile.nameRequired', {}, '请输入新档案名称'), 'err'); return; }
  if (!hasIDB()) { toast(tr('session.unsupportedIdb', {}, '当前环境不支持本地持久化'), 'err', 'MX-E008'); return; }
  const prof = { id: `p_${Date.now().toString(36)}`, name, createdAt: new Date().toISOString(), calibration: null };
  await saveProfile(prof);
  profilesCache.push(prof);
  newProfileName.value = '';
  renderProfileOptions();
  profileSelect.value = prof.id;
  profileSelect.dispatchEvent(new Event('change'));
  toast(tr('profile.created', { name }, `已创建档案：${name}`));
});
btnDeleteProfile?.addEventListener('click', async () => {
  if (state.profileId === 'default') { toast(tr('profile.defaultUndeletable', {}, '默认档案不可删除'), 'err'); return; }
  const prof = profilesCache.find((p) => p.id === state.profileId);
  if (!confirm(tr('confirm.deleteProfile', { name: prof?.name || state.profileId }, `确定删除档案“${prof?.name || state.profileId}”及其全部保存会话？此操作不可恢复。`))) return;
  // REV-07：删除档案前先停止运行中的会话与校准，避免校准结果写回新档案
  if (state.running || state.mode !== 'idle') stopSession();
  stopReplay({ clear: false });
  await deleteProfile(state.profileId);
  profilesCache = profilesCache.filter((p) => p.id !== state.profileId);
  state.profileId = 'default';
  const def = profilesCache.find((p) => p.id === 'default');
  state.calibration = def?.calibration || null;
  state.detector = createDetector();
  resetAnalysisData({ resetClock: true, clearUI: true });
  renderProfileOptions();
  await refreshSavedSessions();
  toast(tr('profile.deleted', {}, '档案及其会话已删除'));
});
savedSessionsEl?.addEventListener('click', async (e) => {
  const replayBtn = e.target.closest('[data-replay]');
  const delBtn = e.target.closest('[data-del-session]');
  if (replayBtn) {
    const rec = sessionsCache.find((s) => s.id === replayBtn.dataset.replay);
    if (rec) startReplay(rec);
  } else if (delBtn) {
    if (!confirm(tr('confirm.deleteSession', {}, '确定删除这条已保存会话？'))) return;
    await deleteSession(delBtn.dataset.delSession);
    await refreshSavedSessions();
    toast(tr('session.deleted', {}, '已删除保存的会话'));
  }
});
btnExportAll?.addEventListener('click', async () => {
  try {
    const pack = await exportAllData();
    download(`microx-backup-${fmtDateTime()}.json`, JSON.stringify(pack, null, 2), 'application/json;charset=utf-8');
    toast(tr('backup.exported', { p: pack.profiles.length, s: pack.sessions.length }, `已导出备份：${pack.profiles.length} 个档案、${pack.sessions.length} 条会话`));
  } catch (err) {
    toast(tr('backup.exportFailed', { msg: err?.message || tr('common.unknownError', {}, '未知错误') }, '导出备份失败：' + (err?.message || '未知错误')), 'err');
  }
});
importFile?.addEventListener('change', async () => {
  const f = importFile.files?.[0];
  if (!f) return;
  try {
    const pack = JSON.parse(await f.text());
    const r = await importAllData(pack, getLang());
    profilesCache = await listProfiles();
    await ensureDefaultProfile();
    if (!profilesCache.some((p) => p.id === state.profileId)) state.profileId = 'default';
    renderProfileOptions();
    await refreshSavedSessions();
    toast(tr('backup.imported', { p: r.profiles, s: r.sessions }, `已导入备份：${r.profiles} 个档案、${r.sessions} 条会话`));
  } catch (err) {
    toast(tr('backup.importFailed', { msg: err?.message || tr('backup.badFormat', {}, '文件格式不正确') }, '导入失败：' + (err?.message || '文件格式不正确')), 'err', 'MX-E009');
  } finally {
    importFile.value = '';
  }
});

/* EXT-B-06：公平性分层审计导入（脚本 subject_eval JSON → 帮助面板描述性警告/指标表；仅内存，不上传） */
function renderFairnessPanel() {
  if (!fairnessView) return;
  if (!state.fairnessReport) {
    fairnessView.innerHTML = `<p class="help-note fairness-empty" data-fairness-empty="1">${esc(tr('fairness.empty', {}, '尚未加载公平性评测报告。'))}</p>`;
    if (btnFairnessClear) btnFairnessClear.disabled = true;
    return;
  }
  fairnessView.innerHTML = renderFairnessReportHTML(state.fairnessReport, getLang());
  if (btnFairnessClear) btnFairnessClear.disabled = false;
}

fairnessFile?.addEventListener('change', async () => {
  const f = fairnessFile.files?.[0];
  if (!f) return;
  try {
    const parsed = JSON.parse(await f.text());
    const report = normalizeFairnessReport(parsed);
    state.fairnessReport = report;
    state.fairnessReportSource = { name: f.name || 'fairness.json', importedAt: Date.now() };
    renderFairnessPanel();
    const gaps = report.counts.observedGap || 0;
    if (gaps > 0) {
      toast(tr('fairness.toast.gap', { n: gaps }, `已导入公平性评测报告：${gaps} 个维度存在观察差距，仅作描述性警告，不得宣称无偏/通用`), 'err');
    } else {
      toast(tr('fairness.toast.imported', { n: report.warningCount }, `已导入公平性评测报告：${report.warningCount} 条描述性提示（仅内存展示）`));
    }
  } catch (err) {
    // 非法报告不覆盖已加载的有效报告，仅提示错误
    toast(tr('fairness.toast.invalid', {}, '无法识别的公平性评测报告（需为包含 microx-fairness-report 与 dimensions 的 JSON）'), 'err', 'MX-E009');
  } finally {
    fairnessFile.value = '';
  }
});

btnFairnessClear?.addEventListener('click', () => {
  const had = !!state.fairnessReport;
  state.fairnessReport = null;
  state.fairnessReportSource = null;
  renderFairnessPanel();
  if (had) toast(tr('fairness.toast.cleared', {}, '已清除公平性评测报告（仅内存）'));
});
btnWipeAll?.addEventListener('click', async () => {
  if (!confirm(tr('confirm.wipeAll', {}, '确定删除全部本地数据（所有档案、保存的会话、缩略图、显示/语言偏好与视线基线）？此操作不可恢复。'))) return;
  try {
    // REV-07：清空全部数据前先停止会话、校准与回放
    if (state.running || state.mode !== 'idle') stopSession();
    stopReplay({ clear: false });
    await clearAllData();
    // REV-19：同步清理 localStorage 中的偏好与视线基线，避免“全部删除”名不副实
    try {
      localStorage.removeItem('microx_a11y');
      localStorage.removeItem('microx_lang');
      localStorage.removeItem('microx_gaze_baseline');
      localStorage.removeItem('microx_gaze_model');
    } catch {}
    state.gazeBaseline = { x: 0, y: 0 };
    state.gazeModel = null;
    state.gazeZone = 'unknown';
    state.gazePos = null;
    state.fairnessReport = null;
    state.fairnessReportSource = null;
    renderFairnessPanel();
    profilesCache = [];
    sessionsCache = [];
    await ensureDefaultProfile();
    state.profileId = 'default';
    state.calibration = null;
    state.detector = createDetector();
    resetAnalysisData({ resetClock: true, clearUI: true });
    reviewState.checked.clear();
    renderProfileOptions();
    await refreshSavedSessions();
    toast(getLang() === 'en' ? 'All local data deleted (thumbnails, sessions, preferences, and gaze baseline)' : '已删除全部本地数据（含缩略图、会话、偏好与视线基线）');
  } catch (err) {
    toast((getLang() === 'en' ? 'Failed to delete local data: ' : '删除本地数据失败：') + (err?.message || (getLang() === 'en' ? 'Unknown error' : '未知错误')), 'err');
  }
});

// ---- 会话回放（EXT-A-03）：只读回放，不修改统计/事件 ----
function stopReplay({ clear = true } = {}) {
  const r = state.replay;
  if (r?.timer) clearInterval(r.timer);
  if (r) { r.active = false; r.playing = false; r.timer = 0; r.idx = 0; r.frames = []; r.events = []; r.title = ''; }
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
  const dec = decodeEmotionsRuntime(f.au, {});
  radar.draw(valuesOf(dec.rows), null, 0.1);
  if (replayTime) replayTime.textContent = `${fmtClock(f.t)} / ${fmtClock(r.frames[r.frames.length - 1].t)}`;
}
function replayStep() {
  const r = state.replay;
  if (!r.active) return;
  if (document.hidden) return;
  if (r.playing) {
    const sp = Number(replaySpeed?.value) || 1;
    r.idx += Math.max(1, Math.round(sp * 2));
    if (r.idx >= r.frames.length - 1) {
      r.idx = r.frames.length - 1;
      r.playing = false;
      if (btnReplayPlay) btnReplayPlay.textContent = tr('replay.play', {}, '播放');
    }
  }
  renderReplayFrame();
}
function startReplay(session) {
  const en = getLang() === 'en';
  const frames = session.replayFrames || [];
  if (!frames.length) { toast(tr('replay.noFramesToast', {}, '该会话没有可回放的逐帧数据'), 'err'); return; }
  if (state.running || state.mode !== 'idle') stopSession();
  stopReplay({ clear: false });
  resetSessionRuntime(state);
  resetAnalysisUI();
  state.replay = {
    active: true, playing: true, frames, idx: 0, timer: 0,
    speed: Number(replaySpeed?.value) || 1,
    title: session.name || tr('replay.title', {}, '会话回放'),
    events: session.events || [],
  };
  if (replayPanel) replayPanel.hidden = false;
  if (replayTitle) replayTitle.textContent = `${session.name || tr('replay.title', {}, '会话回放')} · ${frames.length} ${en ? 'frames' : '帧'}`;
  if (btnReplayPlay) btnReplayPlay.textContent = tr('replay.pause', {}, '暂停');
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
  if (!target) { toast(dir > 0 ? tr('replay.last', {}, '已经是最后一个事件') : tr('replay.first', {}, '已经是第一个事件')); return; }
  const want = Math.max(0, target.tStart - 2);
  let idx = 0;
  for (let i = 0; i < r.frames.length; i++) { if (r.frames[i].t >= want) { idx = i; break; } }
  r.idx = idx;
  r.playing = false;
  if (btnReplayPlay) btnReplayPlay.textContent = tr('replay.play', {}, '播放');
  renderReplayFrame();
}
btnReplayPlay?.addEventListener('click', () => {
  const r = state.replay;
  if (!r?.active) return;
  if (!r.playing && r.idx >= r.frames.length - 1) r.idx = 0;
  r.playing = !r.playing;
  btnReplayPlay.textContent = r.playing ? tr('replay.pause', {}, '暂停') : tr('replay.play', {}, '播放');
});
btnReplayPrev?.addEventListener('click', () => jumpReplayEvent(-1));
btnReplayNext?.addEventListener('click', () => jumpReplayEvent(1));
btnReplayClose?.addEventListener('click', () => stopReplay());

// ---- 紧急清除（EXT-G-05）：立即清空内存中的事件、缩略图与原始帧 ----
function emergencyClear() {
  nextSessionToken();
  cancelCalibration(false);
  cancelProbe(false);
  cancelGazeCalib();
  clearPendingGroups();
  try { clipRecorder.stop(); } catch {}
  state.clipClips = new Map();
  stopReplay({ clear: false });
  if (state.mode !== 'idle' || state.running) stopSession();
  resetAnalysisData({ resetClock: true, clearUI: true });
  for (const d of [eventDialog, reportDialog, probeDialog, helpDialog, reviewDialog]) { try { if (d.open) d.close(); } catch {} }
  videoWrap.querySelectorAll('.flash-pill').forEach((p) => p.remove());
  toast(tr('panic.doneToast', {}, '已紧急清除当前会话、事件与画面缓存（不可恢复）'));
}
btnPanic?.addEventListener('click', emergencyClear);
document.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
  if (e.key !== 'x' && e.key !== 'X') return;
  // REV-22：弹窗打开时不响应 X，避免在报告/事件详情内误触紧急清除
  if (document.querySelector('dialog[open]')) return;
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
    qualityIssues: { last: state.imgIssues || null, counts: state.qualityIssueCounts || null },
    worker: { enabled: !!state.workerEnabled, failed: !!state.workerFailed, applied: state.workerApplied || 0, dropped: state.workerDropped || 0, latencyMs: latencySummary({ inference: state.workerLatencySamples }).inferenceMs },
    gaze: { calibration: state.gazeModel?.ok ? '5-point-affine' : 'center-baseline', zone: state.gazeZone || 'unknown', pos: state.gazePos || null, model: state.gazeModel || null },
    // EXT-C-08：端到端延迟（推理 / 呈现→渲染 / 采集→呈现）与时间戳漂移
    worker: state.workerEnabled ? { failed: !!state.workerFailed, applied: state.workerApplied || 0, dropped: state.workerDropped || 0, latencyMs: latencySummary({ inference: state.workerLatencySamples }).inferenceMs } : null,
    latency: latencySummary({
      inference: state.latencySamples,
      presentToRender: state.e2eSamples,
      captureLag: state.captureLagSamples,
      timestampDriftMs: { current: state.lastTimestampDriftMs, maxAbs: state.maxTimestampDriftMs },
    }),
    errorLog: (state.errorLog || []).slice(-20),
    sensitivity: state.sensitivity,
    preset: state.preset,
    thresholds: state.detector.thresholds,
    config: { detector: DETECTOR_CONFIG, metricWeights: METRIC_WEIGHTS, timing: TIMING_CONFIG },
    calibration: state.calibration ? {
      samples: state.calibration.samples,
      duration: state.calibration.duration,
      capturedAt: state.calibration.capturedAt,
    } : null,
    calibrationDrift: calibrationDriftExport(),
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
    memory: {
      degraded: !!state.memoryDegraded,
      snapshotsDisabled: !!state.snapshotsDisabled,
      rawFramesLength: state.rawFrames.length,
      rawFramesCapacity: state.rawFrames.capacity,
      decimations: state.rawFrames.decimations || 0,
      heap: (typeof performance !== 'undefined' && performance.memory)
        ? { used: performance.memory.usedJSHeapSize, total: performance.memory.totalJSHeapSize, limit: performance.memory.jsHeapSizeLimit }
        : null,
    },
    consent: consentGranted(),
    displayMode: a11yLabel(a11yMode),
  };
  download(`microx-diagnostics-${fmtDateTime()}.json`, JSON.stringify(pack, null, 2), 'application/json;charset=utf-8');
  toast(tr('diag.exportedToast', {}, '诊断包已导出（不含人脸画面、缩略图与逐帧 AU 原始数据）'));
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
  toast(tr('review.markSavedToast', {}, '已记录标注'));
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
  if (!events.length) { toast(tr('review.noAnnotationsToast', {}, '暂无标注：请先在事件详情中标记“真/假/不确定”或填写备注'), 'err'); return; }
  const enCsv = getLang() === 'en';
  const header = enCsv
    ? ['Event ID', 'Time (s)', 'Type', 'Dominant Emotion', 'Peak', 'Artifact', 'Annotation', 'Note', 'Annotated At']
    : ['事件ID', '时间(秒)', '类型', '主导情绪', '峰值', '伪迹', '标注', '备注', '标注时间'];
  const rows = events.map((e) => {
    const a = state.annotations[e.id];
    return [e.id, e.tStart.toFixed(2), e.type, e.neutral ? '' : (localizedEmotionLabel(e.emotion, getLang()) || e.emotion.label), e.peak.toFixed(3), e.artifact || '', a.label || '', a.note || '', a.at || ''];
  });
  const csv = [header, ...rows].map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\r\n');
  download(`microx-annotations-${fmtDateTime()}.csv`, '\uFEFF' + csv, 'text/csv;charset=utf-8');
  toast(tr('review.exportedCountToast', { n: events.length }, `已导出 ${events.length} 条事件标注`));
});

/* ---- 前后摄像头切换（EXT-F-05）：切换 facingMode 并重新打开摄像头，清空 deviceId 选择 ---- */
btnFlipCam?.addEventListener('click', async () => {
  state.facingMode = state.facingMode === 'environment' ? 'user' : 'environment';
  if (camSelect) camSelect.value = '';
  toast(tr(state.facingMode === 'environment' ? 'cam.rearToast' : 'cam.frontToast', {}, state.facingMode === 'environment' ? '已切换到后置摄像头' : '已切换到前置摄像头'));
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
    ? tr('onboard.tipPermission', {}, '检测到摄像头权限被拒绝：请点击地址栏左侧站点图标 → 摄像头 → 允许，然后点下方「重新尝试启动摄像头」。')
    : name === 'NotFoundError' || name === 'DevicesNotFoundError'
      ? tr('onboard.tipNotFound', {}, '没有找到可用摄像头：请连接摄像头，或先使用演示模式体验。')
      : name === 'NotReadableError' || name === 'AbortError'
        ? tr('onboard.tipBusy', {}, '摄像头可能被其他程序占用：请关闭占用程序后重试。')
        : tr('onboard.tipGeneric', {}, '启动摄像头失败：请检查设备与浏览器权限后重试，或使用演示模式。');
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
  const en = getLang() === 'en';
  const list = reviewFilteredEvents();
  if (!list.length) return `<div class="review-empty">${en ? 'No events match the current filters. Run an analysis/demo first, or adjust the search and filters.' : '没有符合条件的事件。请先运行分析/演示，或调整搜索与筛选条件。'}</div>`;
  const labels = en ? { true: 'True', false: 'False', unsure: 'Unsure' } : { true: '真', false: '假', unsure: '不确定' };
  return list.map((e) => {
    const a = state.annotations?.[e.id] || {};
    const kind = e.type === 'micro' ? (en ? 'Micro' : '微表情') : e.type === 'subtle' ? (en ? 'Subtle' : '细微') : (en ? 'Macro' : '宏观');
    const emo = e.neutral ? tr('ev.neutral', {}, '未定') : (e.emotion ? localizedEmotionLabel(e.emotion, getLang()) : '');
    const aus = Object.keys(e.aus || {}).slice(0, 3).join(' ');
    return `<div class="review-row" data-row-id="${e.id}">
      <input type="checkbox" data-review-check="${e.id}" aria-label="${en ? `Select event ${e.id}` : `选择事件 ${e.id}`}" ${reviewState.checked.has(e.id) ? 'checked' : ''} />
      <span class="review-meta">#${e.id} · ${fmtClock(e.tStart)} · ${kind} · ${esc(emo)} · ${en ? 'Peak' : '峰值'} ${Math.round(e.peak * 100)} · ${esc(aus)}${e.artifact ? ` · ${en ? 'artifact' : '伪迹'}:${esc(e.artifact)}` : ''}${e.uncertain ? (en ? ' · uncertain' : ' · 不确定') : ''}</span>
      ${['true', 'false', 'unsure'].map((k) => `<button class="mini-btn${a.label === k ? ' is-on' : ''}" type="button" data-set-label="${k}" data-id="${e.id}">${labels[k]}</button>`).join('')}
      <input class="review-note" type="text" maxlength="140" placeholder="${en ? 'Note' : '备注'}" value="${esc(a.note || '')}" data-review-note="${e.id}" aria-label="${en ? `Note for event ${e.id}` : `事件 ${e.id} 备注`}" />
    </div>`;
  }).join('');
}
function renderReviewList() {
  const list = reviewFilteredEvents();
  const labeled = state.events.filter((e) => state.annotations?.[e.id]?.label).length;
  const listEl = reviewBody.querySelector('#reviewList');
  if (listEl) listEl.innerHTML = reviewRowsHTML();
  const cnt = reviewBody.querySelector('#reviewCount');
  if (cnt) cnt.textContent = getLang() === 'en'
    ? `Showing ${list.length}/${state.events.length} · ${labeled} labeled`
    : `显示 ${list.length}/${state.events.length} 条 · 已标注 ${labeled} 条`;
  const all = reviewBody.querySelector('#reviewAll');
  if (all) all.checked = list.length > 0 && list.every((e) => reviewState.checked.has(e.id));
}
function openReview() {
  const en = getLang() === 'en';
  if (!state.events.length) { toast(en ? 'No events in the current session to review; run an analysis or demo first' : '当前会话暂无事件可审核，请先运行分析或演示模式', 'err'); return; }
  reviewBody.innerHTML = `
    <h2><i class="tick"></i>${en ? 'Event Review Workbench' : '事件审核工作台'}</h2>
    <p class="report-note" style="margin-top:0">${en
      ? 'Filter, search, batch-label, and annotate events in the current session. Annotations persist with the saved session and can be exported as evaluation CSV/JSON. A single event is only a behavioral cue, not emotion or proof of lying.'
      : '对当前会话事件进行筛选、搜索、批量标注与备注；标注随会话保存一起持久化，并可导出评估集 CSV/JSON。单次事件只是行为线索，不等于情绪或说谎。'}</p>
    <div class="review-toolbar">
      <input id="reviewSearch" type="search" placeholder="${en ? 'Search emotion / AU / note / type…' : '搜索情绪 / AU / 备注 / 类型…'}" value="${esc(reviewState.search)}" aria-label="${en ? 'Search events' : '搜索事件'}" />
      <select id="reviewFilter" aria-label="${en ? 'Filter by annotation status' : '筛选标注状态'}">
        <option value="all">${en ? 'All events' : '全部事件'}</option><option value="labeled">${en ? 'Labeled / has note' : '已标注/有备注'}</option><option value="unlabeled">${en ? 'Unlabeled' : '未标注'}</option>
        <option value="true">${en ? 'Label: True' : '标注：真'}</option><option value="false">${en ? 'Label: False' : '标注：假'}</option><option value="unsure">${en ? 'Label: Unsure' : '标注：不确定'}</option>
      </select>
      <select id="reviewSort" aria-label="${en ? 'Sort order' : '排序方式'}">
        <option value="new">${en ? 'Time: new → old' : '时间：新→旧'}</option><option value="old">${en ? 'Time: old → new' : '时间：旧→新'}</option><option value="peak">${en ? 'Peak: high → low' : '峰值：高→低'}</option>
      </select>
      <span id="reviewCount" class="help-note"></span>
    </div>
    <div class="review-batch">
      <label><input type="checkbox" id="reviewAll" /> ${en ? 'Select all in current list' : '全选当前列表'}</label>
      <button class="mini-btn" type="button" data-batch="true">${en ? 'Batch: True' : '批量：真'}</button>
      <button class="mini-btn" type="button" data-batch="false">${en ? 'Batch: False' : '批量：假'}</button>
      <button class="mini-btn" type="button" data-batch="unsure">${en ? 'Batch: Unsure' : '批量：不确定'}</button>
      <button class="mini-btn" type="button" data-batch="clear">${en ? 'Batch: Clear labels' : '批量：清除标注'}</button>
      <button class="mini-btn" type="button" data-review-action="export-csv">${en ? 'Export Evaluation CSV' : '导出评估集 CSV'}</button>
      <button class="mini-btn" type="button" data-review-action="export-json">${en ? 'Export Evaluation JSON' : '导出评估集 JSON'}</button>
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
    if (!reviewState.checked.size) { toast(getLang() === 'en' ? 'Select events to batch-label first' : '请先勾选要批量标注的事件', 'err'); return; }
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
  const lang = getLang();
  const en = lang === 'en';
  const rows = state.events.filter((e) => state.annotations?.[e.id]?.label || state.annotations?.[e.id]?.note || state.annotations?.[e.id]?.at)
    .map((e) => ({
      id: e.id, startSec: Number(e.tStart.toFixed(2)), durationMs: Math.round(e.dur * 1000), type: e.type,
      au: Object.keys(e.aus || {}), activation: e.aus || {}, peak: Number(e.peak.toFixed(3)),
      emotion: e.neutral ? null : (e.emotion ? localizedEmotionLabel(e.emotion, lang) : null),
      emotionKey: e.neutral ? null : e.emotion?.key || null,
      artifact: e.artifact || null,
      annotation: state.annotations?.[e.id] || null,
    }));
  if (!rows.length) { toast(en ? 'No annotations to export' : '暂无标注可导出', 'err'); return; }
  const pack = {
    app: 'MICRO-X', exportVersion: 1, generatedAt: new Date().toISOString(), language: lang, profileId: state.profileId,
    sessionSummary: { wallSec: Number(sessionWallSec().toFixed(1)), events: state.events.length, labeled: rows.length },
    events: rows,
    note: en
      ? 'The annotation set is for evaluation/review only; a single event is not conclusive evidence of emotion or lying.'
      : '标注集仅用于评估/复核；单次事件不是情绪或说谎的确定证据。',
  };
  download(`microx-annotation-set-${fmtDateTime()}.json`, JSON.stringify(pack, null, 2), 'application/json;charset=utf-8');
  toast(en ? `Exported ${rows.length} annotated events (JSON)` : `已导出 ${rows.length} 条标注事件（JSON）`);
}

/* ---- 会话前后对比（EXT-A-05）：仅描述差异，不作诊断 ---- */
btnCompareSessions?.addEventListener('click', () => {
  const en = getLang() === 'en';
  if (!sessionsCache.length) { toast(en ? 'This profile has no saved sessions yet' : '当前档案还没有保存的会话', 'err'); return; }
  if (sessionsCache.length < 2) { toast(en ? 'Save at least two sessions before comparing' : '至少保存两条会话后才能对比', 'err'); return; }
  const pickA = compareA?.value || sessionsCache[1].id;
  const pickB = compareB?.value || sessionsCache[0].id;
  if (pickA === pickB) { toast(en ? 'Choose two different sessions to compare' : '请选择两条不同的会话进行对比', 'err'); return; }
  const b = sessionsCache.find((s) => s.id === pickA) || sessionsCache[1]; // 较旧/基线
  const a = sessionsCache.find((s) => s.id === pickB) || sessionsCache[0]; // 较新/对比
  const d = (k) => Math.round(((a.summary?.[k] || 0) - (b.summary?.[k] || 0)) * 10) / 10;
  const sign = (v) => (v > 0 ? `+${v}` : `${v}`);
  const locale = en ? 'en-US' : 'zh-CN';
  const text = en
    ? `Comparing "${b.name}" (${new Date(b.savedAt).toLocaleString(locale)}) → "${a.name}": effective analysis time ${sign(d('analysisSec'))}s, events ${sign(d('events'))}, micro-expressions ${sign(d('micro'))}, artifacts ${sign(d('artifacts'))}. With small samples, differences may come from lighting, posture, or topic; treat trends as self-observation only, not diagnosis or psychological assessment.`
    : `对比「${b.name}」（${new Date(b.savedAt).toLocaleString(locale)}）→「${a.name}」：有效分析时长 ${sign(d('analysisSec'))}s，事件数 ${sign(d('events'))}，微表情 ${sign(d('micro'))}，伪迹 ${sign(d('artifacts'))}。样本量较小时差异可能来自光线/姿态/话题；趋势仅作自我观察参考，不构成诊断或心理评估。`;
  if (compareResultEl) compareResultEl.textContent = text;
  toast(en ? 'Session difference summary generated' : '已生成所选两次会话的差异摘要');
});

/* ---- 低端设备降级（EXT-D-06） ---- */
const lowEndDevice = (navigator.deviceMemory && navigator.deviceMemory <= 4) || (navigator.hardwareConcurrency && navigator.hardwareConcurrency <= 4);
if (lowEndDevice) {
  document.documentElement.dataset.lowend = '1';
  if (!Number(window.MICROX_DPR_CAP)) window.MICROX_DPR_CAP = 1.5;
}
state.lowEndDevice = !!lowEndDevice;

/* ---- 展台 / 无人值守（EXT-A-06 / EXT-H-06）：?kiosk=1 吸引屏 + 自动演示 + 定时/空闲清零 + 异常自恢复 ----
 * URL 参数：?kiosk=1&accept=1[&resetSec=300][&idleSec=120][&attractSec=3]
 *  - resetSec：强制清零重启周期（默认 300s，最小 30s）；
 *  - idleSec：无人交互自动清零（默认 120s，最小 20s；0 关闭）；
 *  - attractSec：吸引屏停留后自动开始演示（默认 3s，最小 0）。
 * 每次清零都会停止会话、清空内存中的事件/缩略图/逐帧缓存/标注，再重新进入演示，访客之间不串数据。
 */
const kioskCfg = (() => {
  if (!URL_PARAMS.has('kiosk')) return null;
  const num = (key, dflt, min) => {
    const v = Number(URL_PARAMS.get(key));
    return Number.isFinite(v) && URL_PARAMS.get(key) !== null && URL_PARAMS.get(key) !== '' ? Math.max(min, v) : dflt;
  };
  const rawIdle = URL_PARAMS.get('idleSec');
  const idleNum = Number(rawIdle);
  const idleSec = rawIdle !== null && rawIdle !== '' && Number.isFinite(idleNum)
    ? (idleNum <= 0 ? 0 : Math.max(20, idleNum))
    : 120;
  return {
    resetSec: num('resetSec', 300, 30),
    idleSec,
    attractSec: num('attractSec', 3, 0),
  };
})();
if (kioskCfg) {
  document.documentElement.dataset.kiosk = '1';
  const kioskAttract = $('#kioskAttract');
  const kioskDesc = $('#kioskDesc');
  const kioskStart = $('#kioskStart');
  const kiosk = { resetTimer: 0, idleTimer: 0, attractTimer: 0, resetCount: 0, lastResetAt: null, recovering: false };
  state.kiosk = kiosk;

  const kioskClearTimers = () => {
    clearTimeout(kiosk.resetTimer); kiosk.resetTimer = 0;
    clearTimeout(kiosk.idleTimer); kiosk.idleTimer = 0;
    clearTimeout(kiosk.attractTimer); kiosk.attractTimer = 0;
  };
  const kioskShowAttract = (desc) => {
    if (!kioskAttract) return;
    if (desc && kioskDesc) kioskDesc.textContent = desc;
    kioskAttract.hidden = false;
  };
  const kioskHideAttract = () => { if (kioskAttract) kioskAttract.hidden = true; };
  const kioskScheduleReset = () => {
    clearTimeout(kiosk.resetTimer);
    kiosk.resetTimer = setTimeout(() => kioskReset('timer'), kioskCfg.resetSec * 1000);
  };
  function kioskArmIdle() {
    clearTimeout(kiosk.idleTimer);
    if (!kioskCfg.idleSec) return;
    kiosk.idleTimer = setTimeout(() => kioskReset('idle'), kioskCfg.idleSec * 1000);
  }
  function kioskReset(reason, opts = {}) {
    if (kiosk.recovering) return;
    kioskClearTimers();
    try { stopSession(); } catch {}
    try { stopReplay({ clear: false }); } catch {}
    try { resetAnalysisData({ resetClock: true, clearUI: true }); } catch {}
    // 访客隔离：同时丢弃标注与当前会话错误日志以外的临时数据（内存中已由 resetSessionRuntime 清理）
    state.annotations = {};
    kiosk.resetCount += 1;
    kiosk.lastResetAt = new Date().toISOString();
    const delay = opts.attractSec != null ? opts.attractSec : kioskCfg.attractSec;
    kioskShowAttract(tr('kiosk.desc', {}, '演示即将自动开始：仅分析画面主体（最大人脸），不输出旁观者数据，不上传、不保存访客数据。'));
    kiosk.attractTimer = setTimeout(() => {
      kiosk.attractTimer = 0;
      kioskHideAttract();
      startDemo();
      kioskScheduleReset();
      kioskArmIdle();
    }, Math.max(0, delay) * 1000);
    if (reason === 'boot') {
      // 首次进入同样走吸引屏 + 自动开始
    }
  }
  const kioskOnActivity = () => {
    if (kiosk.recovering) return;
    kioskArmIdle();
  };
  window.addEventListener('pointerdown', kioskOnActivity, { passive: true });
  window.addEventListener('keydown', kioskOnActivity);
  kioskStart?.addEventListener('click', (e) => {
    e.stopPropagation();
    clearTimeout(kiosk.attractTimer); kiosk.attractTimer = 0;
    kioskHideAttract();
    if (!state.running) startDemo();
    kioskScheduleReset();
    kioskArmIdle();
  });
  window.addEventListener('error', () => {
    if (kiosk.recovering) return;
    kiosk.recovering = true;
    kioskClearTimers();
    kioskShowAttract(tr('kiosk.recovering', {}, '检测到运行异常，正在自动恢复，请稍候…'));
    setTimeout(() => location.reload(), 1500);
  });
  window.addEventListener('unhandledrejection', () => {
    if (kiosk.recovering) return;
    kiosk.recovering = true;
    kioskClearTimers();
    kioskShowAttract(tr('kiosk.recovering', {}, '检测到运行异常，正在自动恢复，请稍候…'));
    setTimeout(() => location.reload(), 1500);
  });
  // 启动：先展示吸引屏，attractSec 后自动进入演示（同意弹窗若未确认会由 REV-13 的 pending 机制在同意后继续）
  kioskShowAttract();
  kioskReset('boot');
  kioskArmIdle();
  if (DEBUG_HOOKS) window.__MX_KIOSK = { cfg: kioskCfg, state: kiosk, reset: (opts) => kioskReset('manual', opts) };
}

/* ---- 图形上下文丢失/恢复（EXT-D-10） ---- */
document.addEventListener('webglcontextlost', (e) => {
  try { e.preventDefault(); } catch {}
  state.inferenceError = true;
  setStatus('error', '图形上下文丢失');
  toast(tr('gl.lostToast', {}, '图形上下文丢失，正在尝试恢复…'), 'err', 'MX-E015');
}, true);
document.addEventListener('webglcontextrestored', () => {
  state.inferenceError = false;
  if (state.mode === 'live' && state.running) setStatus('live', '实时分析中');
  else if (state.mode === 'idle') setStatus(state.engine && !state.engineError ? 'ready' : 'idle', state.engine && !state.engineError ? '模型就绪' : '系统待机');
  toast(tr('gl.restoredToast', {}, '图形上下文已恢复'));
}, true);

/* ---- 可选时序模型切换（EXT-C-02） ---- */
temporalSelect?.addEventListener('change', () => {
  const mode = temporalSelect.value === 'model' ? 'model' : 'rule';
  state.temporalMode = mode;
  state.detector.setTemporalMode(mode);
  toast(tr(mode === 'model' ? 'temporal.modelToast' : 'temporal.ruleToast', {}, mode === 'model' ? '已切换：轻量 HMM 时序模型（证据仍可导出 modelScore）' : '已切换：规则模式（可解释默认）'));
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
    if (!stream || typeof MediaRecorder === 'undefined') { toast(tr('clip.unsupported', {}, '当前浏览器不支持本地片段录制'), 'err', 'MX-E011'); return false; }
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
      if (btnClipRec) btnClipRec.textContent = tr('clip.stopBtn', {}, '关闭本地片段录制');
      return true;
    } catch (err) {
      console.warn('[MICRO-X] 片段录制启动失败', err);
      toast(tr('clip.startFailed', {}, '片段录制启动失败'), 'err', 'MX-E011');
      return false;
    }
  },
  stop() {
    try { this.recorder?.stop(); } catch {}
    this.recorder = null;
    this.active = false;
    this.chunks = [];
    if (clipBadge) clipBadge.hidden = true;
    if (btnClipRec) btnClipRec.textContent = tr('clip.startBtn', {}, '开启本地片段录制');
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
  if (clipRecorder.active) { clipRecorder.stop(); toast(tr('clip.stoppedToast', {}, '已关闭本地片段录制，内存缓冲已清空')); return; }
  if (state.mode !== 'live' || !state.running || !state.stream) { toast(tr('clip.needCamera', {}, '请先启动摄像头（本地片段录制仅支持实时摄像头）'), 'err'); return; }
  if (!confirm(tr('confirm.clipStart', {}, '开启本地片段录制？开启后仅在浏览器内存保留最近数秒画面，用于手动保存事件附近片段；不会上传，关闭/停止/清除后即消失。'))) return;
  if (clipRecorder.start(state.stream)) toast(tr('clip.startedToast', {}, '已开启本地片段录制（仅本机内存，默认不落盘）'));
});
eventBody.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-clip-id]');
  if (!btn) return;
  const id = Number(btn.dataset.clipId);
  const blob = state.clipClips?.get?.(id);
  if (!blob) { toast(tr('clip.missingToast', {}, '该事件的本地片段已不存在'), 'err'); return; }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `microx-clip-event-${id}.${String(clipRecorder.mime).includes('mp4') ? 'mp4' : 'webm'}`;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
  toast(tr('clip.savedToast', {}, '事件附近片段已保存到本地'));
});

/* ---- 多人脸：点击画面手动指定分析主体（EXT-B-11）/ 固定多人脸主读焦点（EXT-A-01） ---- */
function pinMultiFaceTrack(id) {
  const t = (state.multiFaceTracks || []).find((x) => x.id === id && x.visible && !x.excluded);
  if (!t) {
    toast(tr('mf.pinErr', {}, '该人脸当前不在画面中，无法设为主读焦点'), 'err');
    return false;
  }
  state.multiFacePrimaryId = t.id;
  state.multiFacePrimaryManual = true;
  state.lastMultiFaceUiAt = -99;
  renderMultiFaceUI();
  toast(tr('mf.pinToast', { id: t.id }, `已固定主读焦点 ${t.id}：其余人脸仍独立分析；该人脸离开画面后自动重新选择`));
  return true;
}
/** 暂停/恢复单张人脸的分析（仅分析明确同意者；撤回同意或未同意者可暂停，其余人脸不受影响） */
function toggleMultiFaceExcluded(id, excluded) {
  const ok = state.multiFace?.setExcluded(id, excluded);
  if (!ok) {
    toast(tr('mf.toggleErr', {}, '无法切换该人脸的分析状态'), 'err');
    return false;
  }
  state.lastMultiFaceUiAt = -99;
  renderMultiFaceUI();
  toast(excluded
    ? tr('mf.pausedToast', { id }, `已暂停 ${id} 的分析：不输出该人脸的 AU/事件/判读（撤回同意/未同意者）`)
    : tr('mf.resumedToast', { id }, `已恢复 ${id} 的独立分析：将以新的自适应基线重新开始`));
  return true;
}
multiFaceList?.addEventListener('click', (e) => {
  const tgl = e.target.closest?.('[data-mf-toggle]');
  if (tgl) {
    e.stopPropagation();
    const cur = (state.multiFaceTracks || []).find((x) => x.id === tgl.dataset.mfToggle);
    if (cur) toggleMultiFaceExcluded(cur.id, !cur.excluded);
    return;
  }
  const btn = e.target.closest?.('[data-mf-track]');
  if (!btn) return;
  e.stopPropagation();
  pinMultiFaceTrack(btn.dataset.mfTrack);
});
videoWrap?.addEventListener('click', (e) => {
  if (e.target.closest?.('button, input, select, a, dialog')) return;
  if (state.mode !== 'live' || !state.running || state.paused) return;
  if (!MULTI_FACE_MODE && state.faceCount <= 1) return;
  const rect = overlay.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  // EXT-D-02：画布移交 Worker 后主线程不依赖 HTMLCanvasElement.width 的同步语义，使用已知像素布局
  const ovW = layerClient?.lastOverlayLayout?.width || overlay.width || Math.round(rect.width * dprCap());
  const ovH = layerClient?.lastOverlayLayout?.height || overlay.height || Math.round(rect.height * dprCap());
  const cx = (e.clientX - rect.left) * (ovW / rect.width);
  const cy = (e.clientY - rect.top) * (ovH / rect.height);
  const vw = video.videoWidth || 1280;
  const vh = video.videoHeight || 720;
  const scale = Math.max(ovW / vw, ovH / vh);
  const dw = vw * scale, dh = vh * scale;
  const ox = (ovW - dw) / 2, oy = (ovH - dh) / 2;
  let fx = (cx - ox) / dw;
  const fy = (cy - oy) / dh;
  if (state.mirror) fx = 1 - fx;
  if (!(fx >= 0 && fx <= 1 && fy >= 0 && fy <= 1)) return;
  // EXT-A-01：多人脸模式点击人脸包围盒 = 固定主读焦点（不改变其他脸的独立分析）
  if (MULTI_FACE_MODE && state.multiFace) {
    const boxes = (state.multiFaceTracks || []).filter((t) => t.visible && !t.excluded && t.bbox);
    if (!boxes.length) return;
    let target = boxes.find((t) => fx >= t.bbox.minX && fx <= t.bbox.maxX && fy >= t.bbox.minY && fy <= t.bbox.maxY) || null;
    if (!target) {
      let bd = Infinity;
      for (const t of boxes) {
        const d = Math.hypot(fx - t.bbox.cx, fy - t.bbox.cy);
        if (d < bd) { bd = d; target = t; }
      }
      if (bd > Math.max(0.08, (target?.bbox?.w || 0.1) * 0.8)) target = null;
    }
    if (!target) { toast(tr('mf.clickHint', {}, '请点击某张已跟踪人脸的包围盒以固定主读焦点'), 'err'); return; }
    pinMultiFaceTrack(target.id);
    return;
  }
  // 若点击落在某张人脸包围盒内则精确取该点；否则取离点击点最近的已检测人脸中心
  const boxes = state.faceBoxes || [];
  const inside = boxes.findIndex((b) => b && fx >= b.minX && fx <= b.maxX && fy >= b.minY && fy <= b.maxY);
  if (inside >= 0) {
    state.subjectPick = { x: fx, y: fy };
  } else if (boxes.length > 1) {
    let best = -1, bestD = Infinity;
    boxes.forEach((b, i) => {
      if (!b) return;
      const d = Math.hypot(fx - b.cx, fy - b.cy);
      if (d < bestD) { bestD = d; best = i; }
    });
    state.subjectPick = best >= 0 ? { x: boxes[best].cx, y: boxes[best].cy } : { x: fx, y: fy };
  } else {
    state.subjectPick = { x: fx, y: fy };
  }
  state.subjectTrack = null;
  state.subjectSelectionManual = true;
  toast(tr('subject.manualToast', {}, '已手动指定分析主体：仅输出所选人脸的 AU/事件，其余人脸将被遮罩'));
});

/* ---- 视线校准（EXT-C-04）：5 点屏幕注视区校准（中心/左/右/上/下）→ 仿射映射 → 注视区域 ----
 * 每个目标点注视约 1 秒，取后 85% 样本的中位数作为该点的虹膜偏移；
 * 5 点完成后最小二乘拟合「虹膜偏移 → 屏幕 0..1 坐标」，残差过大/样本不足则保留旧模型并提示重试。
 * 未完成 5 点校准时仍沿用单点中心基线（视线归零/旧版 localStorage microx_gaze_baseline）。 */
const GAZE_TICKS_PER_TARGET = 20; // 20 × 50ms = 1s/点
const gazeMedian = (arr) => {
  const a = arr.filter(Number.isFinite).slice().sort((x, y) => x - y);
  if (!a.length) return 0;
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
};
function cancelGazeCalib() {
  if (state.gazeCalibTimer) {
    clearInterval(state.gazeCalibTimer);
    state.gazeCalibTimer = 0;
  }
  if (state.gazeCalib) {
    state.gazeCalib.active = false;
    state.gazeCalib.samples = [];
  }
  if (gazeOverlay) gazeOverlay.hidden = true;
  if (btnGazeCalib) btnGazeCalib.disabled = false;
}
const GAZE_LABEL_KEYS = {
  center: ['gaze.labelCenter', '中心'], left: ['gaze.labelLeft', '左'], right: ['gaze.labelRight', '右'],
  up: ['gaze.labelUp', '上'], down: ['gaze.labelDown', '下'],
};
function gazeLabel(target) {
  const def = GAZE_LABEL_KEYS[target?.key];
  return def ? tr(def[0], {}, def[1]) : (target?.label || '');
}
function positionGazeDot(target, index) {
  if (gazeDot) {
    gazeDot.style.left = `${(target.x * 100).toFixed(1)}%`;
    gazeDot.style.top = `${(target.y * 100).toFixed(1)}%`;
  }
  if (gazeHint) gazeHint.textContent = tr('gaze.step', { i: index + 1, n: GAZE_TARGETS.length, label: gazeLabel(target) }, `5 点视线校准 ${index + 1}/${GAZE_TARGETS.length}：请注视${target.label}的圆点保持约 1 秒`);
}
btnGazeCalib?.addEventListener('click', () => {
  if (state.mode !== 'live' || !state.running) { toast(tr('gaze.needCamera', {}, '视线校准需要先启动摄像头'), 'err'); return; }
  cancelGazeCalib();
  const gc = state.gazeCalib = { active: true, index: 0, tick: 0, samples: [], points: [] };
  btnGazeCalib.disabled = true;
  if (gazeOverlay) gazeOverlay.hidden = false;
  positionGazeDot(GAZE_TARGETS[0], 0);
  toast(tr('gaze.startToast', {}, '5 点视线校准开始：请依次注视画面中的 5 个圆点（约 5 秒）'));
  state.gazeCalibTimer = setInterval(() => {
    // REV-20：会话结束/暂停/重置换档/紧急清除/页面隐藏后立即停止并丢弃结果
    if (!gc.active || state.mode !== 'live' || !state.running || state.paused) {
      cancelGazeCalib();
      return;
    }
    const target = GAZE_TARGETS[gc.index];
    if (!target) { cancelGazeCalib(); return; }
    gc.tick += 1;
    // 跳过前 ~150ms 让注视稳定
    if (gc.tick > 3) gc.samples.push({ x: state.gaze?.x || 0, y: state.gaze?.y || 0 });
    if (gc.tick >= GAZE_TICKS_PER_TARGET) {
      if (gc.samples.length >= 3) {
        gc.points.push({
          gx: gazeMedian(gc.samples.map((s) => s.x)),
          gy: gazeMedian(gc.samples.map((s) => s.y)),
          tx: target.x, ty: target.y,
        });
      }
      gc.index += 1;
      gc.tick = 0;
      gc.samples = [];
      if (gc.index >= GAZE_TARGETS.length) {
        const points = gc.points.slice();
        cancelGazeCalib();
        const model = fitGazeModel(points);
        if (model && model.ok) {
          state.gazeModel = model;
          try { localStorage.setItem('microx_gaze_model', JSON.stringify(model)); } catch {}
          toast(tr('gaze.doneToast', { residual: (model.residual * 100).toFixed(1) }, `5 点视线校准完成：已建立注视区域映射（残差 ${(model.residual * 100).toFixed(1)}%）；转头与眼动分开判定`));
        } else {
          toast(tr('gaze.failedToast', { reason: points.length < 4 ? tr('gaze.reasonFewSamples', {}, '有效样本不足') : tr('gaze.reasonUnstable', {}, '注视变化不足或样本不稳定') }, `5 点视线校准失败：${points.length < 4 ? '有效样本不足' : '注视变化不足或样本不稳定'}，请正对镜头、增大眼球移动后重试`), 'err');
        }
      } else {
        positionGazeDot(GAZE_TARGETS[gc.index], gc.index);
      }
    }
  }, 50);
});
(function initGazeBaseline() {
  try {
    const raw = localStorage.getItem('microx_gaze_baseline');
    if (raw) { const b = JSON.parse(raw); if (Number.isFinite(b.x) && Number.isFinite(b.y)) state.gazeBaseline = { x: b.x, y: b.y }; }
    const rawModel = localStorage.getItem('microx_gaze_model');
    if (rawModel) {
      const m = JSON.parse(rawModel);
      if (m && m.ok && ['a', 'b', 'c', 'd', 'e', 'f'].every((k) => Number.isFinite(m[k]))) state.gazeModel = m;
    }
  } catch {}
})();

/** EXT-F-02（第四十六批）：按当前解读区阶段重译叙事/置信/表层/强度/事件计数/图表与摄像头标签（不刷新页面） */
function refreshReadoutLanguage(lang) {
  const en = lang === 'en';
  const phase = state.uiPhase || 'waiting';
  if (phase === 'reading' && state.lastReadingCtx && state.reading) {
    state.reading = calibrateReadingConfidence(buildReading(state.lastReadingCtx), state.confidenceCalibration);
    renderReading();
  } else if (phase === 'stopped') {
    narrative.textContent = tr('readout.stoppedNarrative', {}, '分析已结束。事件与报告仍可查看；点击「生成报告」导出本次会话。');
    confTag.textContent = tr('readout.confTagIdle', {}, '置信度 --');
    innerEmo.textContent = '—';
    innerIntensity.textContent = '';
    surfaceEmo.textContent = '—';
    surfaceSub.textContent = tr('readout.noLiveSignal', {}, '无实时信号');
  } else if (phase === 'noFace') {
    narrative.textContent = tr('readout.noFaceNarrative', {}, '画面中未检测到清晰人脸。请调整距离、光线或角度，让面部完整出现在取景框内。');
    confTag.textContent = tr('readout.confTagIdle', {}, '置信度 --');
    innerEmo.textContent = '—';
    innerIntensity.textContent = '';
    surfaceEmo.textContent = '—';
    surfaceSub.textContent = tr('readout.noFaceSignal', {}, '无有效面部信号');
  } else if (phase === 'inferenceError') {
    narrative.textContent = tr('engine.inferenceErrorNarrative', {}, '面部推理出现异常（不是“未检测到人脸”）。请尝试刷新页面或切换浏览器。');
    confTag.textContent = tr('status.inferenceError', {}, '推理异常');
  } else if (phase === 'calibrating') {
    narrative.textContent = tr('calib.narrative', {}, '正在采集中性基线，请保持放松并看向镜头…');
    confTag.textContent = tr('calib.tag', {}, '校准中');
    innerEmo.textContent = '—';
    innerIntensity.textContent = '';
    if (calibSamples) {
      const n = state.calib?.samples?.length || 0;
      calibSamples.textContent = n ? tr('calib.samples', { n }, `有效样本 ${n} 帧`) : tr('calib.waitingFace', {}, '等待清晰人脸…');
    }
  } else if (phase === 'calibCancelled') {
    narrative.textContent = tr('calib.cancelledNarrative', {}, '校准已取消，继续分析。');
    confTag.textContent = tr('readout.confTagIdle', {}, '置信度 --');
    innerEmo.textContent = '—';
    innerIntensity.textContent = '';
  } else if (phase !== 'reading') {
    narrative.textContent = tr('readout.waitingNarrative', {}, '系统正在等待第一个可用的面部信号。检测开始后，这里会显示对当下心理状态的推断。');
    confTag.textContent = tr('readout.confTagIdle', {}, '置信度 --');
    innerEmo.textContent = '—';
    innerIntensity.textContent = tr('readout.noLeak', {}, '无显著泄漏');
    surfaceEmo.textContent = tr('readout.neutralEmo', {}, '平静');
    surfaceSub.textContent = tr('readout.waitingStable', {}, '等待稳定读数');
  }
  // 运行期衍生标签：按当前状态重算（暂停/停止时保持可读）
  updateEventCount();
  if (phase === 'reading' || state.running) {
    if (state.leakStrength > 0.1) {
      innerIntensity.textContent = tr('readout.peakLeak', { v: Math.round(state.leakStrength * 100) }, `峰值 ${Math.round(state.leakStrength * 100)}`);
    } else if (phase === 'reading') {
      innerIntensity.textContent = tr('readout.noLeak', {}, '无显著泄漏');
    }
    if (state.surfaceDecoded?.top) {
      const top = state.surfaceDecoded.top;
      surfaceEmo.textContent = localizedEmotionLabel(top, lang) || top.label || '—';
      surfaceSub.textContent = state.surfaceDecoded.neutral
        ? tr('readout.surfaceNeutral', {}, '慢速基线 · 接近中性')
        : tr('readout.surfaceStrength', { v: Math.round((top.score || 0) * 100) }, `慢速基线 · 强度 ${Math.round((top.score || 0) * 100)}`);
    }
  }
  if (state.mode === 'demo') camTag.textContent = tr('cam.synthetic', {}, '合成信号');
  else if (state.mode === 'live' && state.capture) camTag.textContent = `${state.capture.height}p${state.capture.fps ? ` · ${Math.round(state.capture.fps)}fps` : ''}`;
  else if (state.mode === 'live' && !state.stream) camTag.textContent = tr('cam.disconnected', {}, '未连接');
  else if (state.mode === 'idle') camTag.textContent = tr('cam.disconnected', {}, '未连接');
  if (!chartClient && curve) {
    curve.draw(state.curve || [], (state.markers || []).slice(-60), state.lastCurveNow || 0, { waitingText: tr('chart.waiting', {}, '等待数据流…') });
  }
}

/** EXT-F-02：语言切换后恢复动态按钮/状态文案，并刷新多人脸徽标/清单（不需刷新页面） */
function refreshDynamicLabels() {
  if (state.mode === 'idle') btnStart.textContent = i18nT('#btnStart', '启动摄像头');
  else if (state.paused) btnStart.textContent = tr('btn.resume', {}, '继续分析');
  else btnStart.textContent = tr('btn.stop', {}, '结束分析');
  btnDemo.textContent = state.mode === 'demo'
    ? tr('btn.demoExit', {}, '退出演示')
    : i18nT('#btnDemo', '演示模式');
  const lang = getLang();
  const en = lang === 'en';
  if (MULTI_FACE_MODE) {
    if (btnCalib) btnCalib.title = tr('mf.calibTitle', {}, '多人脸模式：每张脸独立自适应基线，全局中性校准已停用');
    state.lastMultiFaceUiAt = -99;
    if (state.multiFaceTracks?.length) renderMultiFaceUI();
  }
  // EXT-F-02：状态栏文字随语言刷新（保留最近一次状态原文）；摄像头默认项与档案选项同步
  if (state.statusText) statusText.textContent = statusLabel(state.statusText);
  if (!state.events.length) eventList.innerHTML = emptyHintHtml();
  // 已渲染的事件卡片：峰值标签与提示随语言更新（不重建卡片，保留已加载缩略图）
  for (const chip of eventList.querySelectorAll('.event-chip')) {
    const ev = state.events.find((e) => String(e.id) === chip.dataset.id);
    const pk = chip.querySelector('.ev-peak');
    if (ev && pk) pk.textContent = tr('ev.peak', { v: (ev.peak * 100).toFixed(0) }, `峰值 ${(ev.peak * 100).toFixed(0)}`);
  }
  if (btnReplayPlay) btnReplayPlay.textContent = state.replay?.playing ? tr('replay.pause', {}, '暂停') : tr('replay.play', {}, '播放');
  if (state.replay?.active && replayTitle) replayTitle.textContent = `${state.replay.title || tr('replay.title', {}, '会话回放')} · ${state.replay.frames.length} ${en ? 'frames' : '帧'}`;
  if (state.probe?.active && state.probe.index >= 0) {
    const curKey = state.probe.current?.key || state.probe.planKeys?.[state.probe.index] || LEGACY_PROBE_IDS[state.probe.index];
    const pstep = probeStepFor(curKey);
    if (pstep) {
      const loc = probeStepText(pstep);
      const total = probeTotalSteps();
      probeStep.textContent = tr('probe.step', { i: state.probe.index + 1, total }, `第 ${state.probe.index + 1} / ${total} 段`);
      probeTitle.textContent = loc.title;
      probePrompt.textContent = loc.prompt;
      probeHint.textContent = loc.hint;
    }
  }
  if (savedSessionsEl) {
    if (hasIDB()) refreshSavedSessions();
    else savedSessionsEl.innerHTML = `<p class="help-note">${esc(tr('storage.unsupported', {}, '当前环境不支持 IndexedDB，本地持久化不可用（实时分析不受影响）。'))}</p>`;
  }
  if (btnA11y) btnA11y.title = tr('a11y.title', { mode: a11yLabel(a11yMode) }, `显示模式：${a11yLabel(a11yMode)}（点击切换 标准/大字/高对比）`);
  if (btnCalib && !MULTI_FACE_MODE) btnCalib.title = tr('calib.recalibTitle', {}, '重新校准中性基线');
  const camDef = camSelect?.querySelector('option[value=""]');
  if (camDef) camDef.textContent = tr('cam.default', {}, '默认设备');
  if (typeof profilesCache !== 'undefined' && profilesCache.length) renderProfileOptions();
  // EXT-D-02：图表 Worker 语言/标签同步（雷达图情绪标签与“等待数据流”提示）；主线程图表直接更新标签数组
  chartClient?.setLang?.(getLang());
  layerClient?.setLang?.(getLang());
  if (!chartClient && radar) {
    radar.labels = EMOTIONS.map((e) => `${e.glyph || ''}${en ? (e.labelEn || e.short) : e.short}`);
    radar.draw?.();
  }
  // EXT-F-02：AU 网格 / 情绪列表 / 判读正文按当前语言即时重绘（无需刷新）
  for (const def of AU_DEFS) {
    const el = auEls[def.key];
    const nm = el?.root?.querySelector('.au-name');
    if (nm) nm.textContent = auDisplayName(def);
    if (el?.root) el.root.title = auTitle(def);
  }
  for (const e of EMOTIONS) {
    const el = emoEls[e.key];
    const nameEl = el?.row?.querySelector('.name');
    if (nameEl) {
      nameEl.innerHTML = `<span class="emo-glyph" aria-hidden="true">${e.glyph || '•'}</span>${esc(localizedEmotionLabel(e, lang) || e.short)}`;
    }
  }
  renderFairnessPanel();
  refreshReadoutLanguage(lang);
}
window.addEventListener('microx-langchange', refreshDynamicLabels);

// 启动初始化
initConsent();
initA11y();
initI18n(btnLang);
refreshDynamicLabels();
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
  window.__MX_REVIEW = reviewState;
  window.__MX_BOOT = Date.now();
  window.__MX_API = {
    startDemo,
    startLive,
    stopSession,
    togglePause,
    resetSession,
    now: () => perfNow() - state.sessionStart,
    simulateMemoryPressure: (source) => handleMemoryPressure(source || 'test'),
    handleDrift: (ratio, t) => handleDriftRatio(ratio, Number.isFinite(t) ? t : (perfNow() - state.sessionStart)),
    activeProbe: {
      mode: () => (state.probe?.active ? state.probe.mode : PROBE_MODE),
      tasks: () => PROBE_STEPS.map((s) => s.key),
      selectNext: (posterior, usedTaskIds) => selectNextProbeTask(posterior, {
        states: PROBE_STATES, outcomes: PROBE_OUTCOMES, tasks: PROBE_TASK_IDS,
        usedTaskIds: Array.isArray(usedTaskIds) ? usedTaskIds : [],
      }),
      analysis: () => state.probe?.analysis || null,
      timeline: () => state.probe?.timeline || null,
      exportObject: () => activeProbeExportObject(),
    },
  };
  // EXT-A-01：多人脸模式的确定性合成帧注入（仅 DEBUG_HOOKS 且 ?multiface=1 时存在）
  if (MULTI_FACE_MODE) {
    const debugSyntheticFace = (spec = {}) => {
      const cx = Number.isFinite(spec.cx) ? spec.cx : 0.5;
      const cy = Number.isFinite(spec.cy) ? spec.cy : 0.5;
      const w = Number.isFinite(spec.w) ? spec.w : 0.24;
      const h = Number.isFinite(spec.h) ? spec.h : 0.42;
      const landmarks = [];
      for (let i = 0; i < 478; i++) {
        const ax = ((i * 37) % 101) / 100 - 0.5;
        const ay = ((i * 53) % 97) / 96 - 0.5;
        landmarks.push({ x: cx + ax * w, y: cy + ay * h, z: 0 });
      }
      const setP = (i, dx, dy) => { landmarks[i] = { x: cx + dx * w, y: cy + dy * h, z: 0 }; };
      setP(0, 0, 0.20); setP(17, 0, 0.30); setP(1, 0, -0.04);
      setP(33, -0.22, -0.18); setP(133, -0.28, -0.18); setP(145, -0.24, -0.13); setP(159, -0.22, -0.23); setP(173, -0.18, -0.18);
      setP(263, 0.22, -0.18); setP(362, 0.28, -0.18); setP(374, 0.24, -0.13); setP(386, 0.22, -0.23); setP(398, 0.18, -0.18);
      setP(61, -0.16, 0.16); setP(291, 0.16, 0.16); setP(13, 0, 0.13); setP(14, 0, 0.17);
      setP(105, -0.16, -0.30); setP(334, 0.16, -0.30); setP(70, -0.28, -0.30); setP(300, 0.28, -0.30);
      setP(234, -0.5, 0); setP(454, 0.5, 0); setP(152, 0, 0.5);
      for (const [idx, ex, ey] of [
        [468, -0.22, -0.18], [469, -0.22, -0.18], [470, -0.22, -0.18], [471, -0.22, -0.18], [472, -0.22, -0.18],
        [473, 0.22, -0.18], [474, 0.22, -0.18], [475, 0.22, -0.18], [476, 0.22, -0.18], [477, 0.22, -0.18],
      ]) setP(idx, ex, ey);
      const blendshapes = Object.entries(spec.shapes || {}).map(([categoryName, score]) => ({ categoryName, score }));
      const matrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
      return {
        landmarks, blendshapes, matrix,
        bbox: { minX: cx - w / 2, minY: cy - h / 2, maxX: cx + w / 2, maxY: cy + h / 2, w, h, area: w * h, cx, cy },
      };
    };
    window.__MX_API.multiFace = {
      limits: MULTIFACE_LIMITS,
      clock: () => liveNow(),
      holdLive: (on = true) => { state.multiFaceHoldLive = !!on; return state.multiFaceHoldLive; },
      inject(frames, t, opts = {}) {
        const list = Array.isArray(frames) ? frames : [frames];
        const out = [];
        for (const item of list) {
          const specs = Array.isArray(item) ? item : (item?.faces || []);
          const faces = specs.map(debugSyntheticFace);
          const at = Number.isFinite(item?.t) ? item.t : (Number.isFinite(t) ? t : liveNow());
          const res = processMultiFaceFrame(faces, at, { synthetic: true, noFace: opts.noFace !== false });
          out.push({ t: at, assignments: res?.assignments || [], visibleCount: res?.visibleCount || 0, dropped: res?.dropped || 0 });
        }
        return out;
      },
      pin: (id) => pinMultiFaceTrack(id),
      setExcluded: (id, excluded = true) => {
        const ok = state.multiFace?.setExcluded(id, excluded);
        if (ok) { state.lastMultiFaceUiAt = -99; renderMultiFaceUI(); }
        return !!ok;
      },
      snapshot: () => ({
        primaryId: state.multiFacePrimaryId,
        manual: state.multiFacePrimaryManual,
        tracks: summarizeMultiFace(state.multiFaceTracks || [], {
          enabled: true, maxFaces: state.multiFace?.maxFaces, dropped: state.multiFaceDropped, primaryTrackId: state.multiFacePrimaryId,
        }).tracks,
        events: state.events.map((e) => ({
          id: e.id, faceId: e.faceId || e.trackId || null, type: e.type,
          au: Object.keys(e.aus || {})[0] || null, peak: e.peak,
          emotion: e.neutral ? null : (e.emotion?.label || null), artifact: e.artifact || null,
        })),
        dropped: state.multiFaceDropped,
        maxSeen: state.multiFaceMaxSeen,
        stats: { events: state.stats.events, artifacts: state.stats.artifacts, frames: state.stats.frames },
      }),
    };
  }
}
