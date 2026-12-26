/**
 * report.js — 会话报告 HTML 与 JSON / CSV / 逐帧 CSV 导出（CODE-01 从 main.js 拆分）
 *
 * 依赖通过 createReportModule(ctx) 注入（state、LIMITS、EMOTIONS、AU_KEYS、TRIGGER_AUS、
 * 格式化工具、toast、reportDialog/reportBody DOM 引用），模块本身不直接访问 main.js 的全局变量。
 * 报告指标口径：会话时长（墙钟，与界面计时一致）、有效分析时长、平均值分母 = 有效分析时长。
 */
import { runHook } from './plugins.js';
import { validateSessionExport } from './schema.js';
import { refineSession, compareRefinement } from './refine.js';
import { COACTIVATION_PAIRS, CONSENSUS_CONFIG } from './config.js';
import { updateConsensusWithRefinement, compactConsensus, summarizeSessionConsensus } from './consensus.js';
import { GEOMETRY_FUSION_WEIGHTS, GEOMETRY_KEYS } from './geometry.js';
import { latencySummary, reliabilityDiagramSVG } from './reliability.js';
import { buildCalibrationDriftExport } from './calibration-drift.js';
import { buildActiveProbeAnalysis } from './active-probe.js';
import { buildInferenceMeta, compactInferenceSnapshot } from './state-inference.js';
// compactInferenceSnapshot 用于报告区块（state.stateInference 为完整输出；事件上的 stateInference 已是压缩快照）
import { renderFairnessReportHTML } from './fairness-ui.js';
import { getLang, tr } from './i18n.js';
import { localizedEmotionLabel, localizedEmotionByLabel } from './psych.js';

export function createReportModule(ctx) {
  const {
    state, LIMITS, EMOTIONS, AU_KEYS, TRIGGER_AUS,
    esc, fmtClock, fmtMs, fmtDateTime, perfNow, toast, reportDialog, reportBody,
    APP_VERSION, APP_VERSION_LABEL, DETECTOR_CONFIG, METRIC_WEIGHTS, TIMING_CONFIG,
    multiFaceSummary,
  } = ctx;
  const T = (key, vars, fallback) => tr(key, vars, fallback);
  const emoText = (emotion) => localizedEmotionLabel(emotion, getLang());

/**
 * 会话墙钟时长（秒，不含暂停与后台时间），与界面计时器、事件时间戳同一时间基。
 * 停止分析后冻结在停止时刻。
 */
function sessionElapsedSec() {
  if (state.paused) return Math.max(0, (state.pauseAt || state.sessionStart) - state.sessionStart);
  if (state.mode === 'idle') return state.stopAt ? Math.max(0, state.stopAt - state.sessionStart) : 0;
  return Math.max(0, perfNow() - state.sessionStart);
}

/** 个体校准对应的实际检测阈值（与 detector 内部公式保持一致），用于报告与导出复核 */
function thresholdFormulaText() {
  // REV-28：阈值公式从 config.js 生成，避免报告硬编码与检测器配置漂移
  const c = DETECTOR_CONFIG;
  return `start=max(start,min(${c.noiseStartCap},MAD×${c.noiseStartK})); minPeak=max(minPeak,min(${c.noisePeakCap},MAD×${c.noisePeakK}))`;
}

function calibrationThresholdRows(cal) {
  if (!cal?.au) return [];
  const th = state.detector.thresholds;
  const c = DETECTOR_CONFIG;
  const rows = [];
  for (const key of TRIGGER_AUS) {
    const entry = cal.au[key];
    if (!entry) continue;
    rows.push({
      au: key,
      median: entry.median,
      mad: entry.mad,
      start: Math.max(th.start, Math.min(c.noiseStartCap, (entry.mad || 0) * c.noiseStartK)),
      minPeak: Math.max(th.minPeak, Math.min(c.noisePeakCap, (entry.mad || 0) * c.noisePeakK)),
    });
  }
  return rows;
}

function percentileSummary(samples) {
  const arr = (samples || []).filter((v) => Number.isFinite(v)).slice().sort((a, b) => a - b);
  if (!arr.length) return { n: 0, p50: 0, p95: 0 };
  const q = (p) => arr[Math.min(arr.length - 1, Math.max(0, Math.ceil(arr.length * p) - 1))];
  return { n: arr.length, p50: q(0.5), p95: q(0.95) };
}

function hasTruncation() {
  return Object.values(state.truncated).some(Boolean);
}

/** EXT-C-06：画质套件（镜片反光 / 口鼻遮挡 / 人脸过小）触发次数摘要 */
function qualityIssueText() {
  const c = state.qualityIssueCounts;
  if (!c) return '';
  const total = (c.glare || 0) + (c.occlusion || 0) + (c.faceTooSmall || 0);
  if (!total) return '';
  return T('report.quality.issues', { glare: c.glare || 0, occlusion: c.occlusion || 0, small: c.faceTooSmall || 0 });
}

/**
 * ACC-14：生成/缓存离线精修结果（不修改 state.events；保留实时 provisional 事件）。
 * 缓存键包含逐帧长度、最后一帧时间、实时事件数与灵敏度，数据变化后自动重算。
 */
function getRefinement() {
  const raw = state.rawFrames;
  const lastT = raw.length ? raw.t[raw.length - 1] : 0;
  const key = `${raw.length}:${lastT}:${state.events.length}:${state.stats.events}:${state.sensitivity}`;
  if (state.refinementCache?.key === key) return state.refinementCache;
  let result;
  try {
    result = refineSession(raw, { sensitivity: state.sensitivity });
  } catch (err) {
    console.warn('[MICRO-X] 离线精修失败', err);
    result = { events: [], stats: { faceFrames: 0, candidates: 0, rejectedSingleWeak: 0, artifacts: 0, durationSec: 0 } };
  }
  const summary = compareRefinement(state.events, result.events);
  const cache = { key, events: result.events, stats: result.stats, summary };
  state.refinementCache = cache;
  return cache;
}

/**
 * 批次 82：多源一致性——离线精修可用时按“是否保留该事件”更新 refine 来源；
 * 多人脸事件跳过精修（全局精修不区分人脸，避免误判）；无 consensus 的旧事件返回 null（向后兼容）。
 */
function refinementUsableForConsensus(refinement) {
  return !!(refinement && refinement.stats && Number(refinement.stats.faceFrames) >= 6
    && state.rawFrames && state.rawFrames.length >= 6);
}
function consensusForEvent(ev, refinement) {
  if (!ev || typeof ev !== 'object' || !ev.consensus) return null;
  if (ev.faceId || ev.trackId) return ev.consensus;
  if (!refinementUsableForConsensus(refinement)) return updateConsensusWithRefinement(ev.consensus, null);
  const primary = ev.consensus.primaryAu || (typeof ev.au === 'string' ? ev.au : null)
    || (ev.aus && typeof ev.aus === 'object' ? Object.keys(ev.aus).sort((a, b) => (Number(ev.aus[b]) || 0) - (Number(ev.aus[a]) || 0))[0] : null);
  if (!primary) return updateConsensusWithRefinement(ev.consensus, null);
  const kept = (refinement.events || []).some((r) => r && r.au === primary && Math.abs(Number(r.tStart) - Number(ev.tStart)) <= 0.35);
  return updateConsensusWithRefinement(ev.consensus, kept);
}
function consensusCompactMap(events, refinement) {
  return (Array.isArray(events) ? events : []).map((e) => ({ e, c: compactConsensus(consensusForEvent(e, refinement)) }));
}

function truncationSummary() {
  const parts = [];
  if (state.truncated.events) parts.push(T('report.trunc.events', { n: LIMITS.events }));
  if (state.truncated.rawFrames) parts.push(T('report.trunc.raw', { n: LIMITS.rawFrames, dec: state.rawFrames.decimations || 0 }));
  if (state.truncated.snapshots) parts.push(T('report.trunc.snapshots', { n: LIMITS.snapshots }));
  if (state.truncated.curve) parts.push(T('report.trunc.curve', { n: LIMITS.curve }));
  return parts.join(T('report.listSep'));
}

/* ============================================================
   报告
   ============================================================ */
function buildReportHTML() {
  const s = state.stats;
  const wall = sessionElapsedSec();
  const dur = s.dt;
  const gap = Math.max(0, wall - dur);
  // 平均值分母为“有效分析时长”（有脸且未校准的帧时间）；无脸/校准/暂停不计入
  const avgStress = dur > 0.5 ? s.stressSum / dur : 0;
  const avgCong = dur > 0.5 ? s.congSum / dur : 100;
  const avgLeak = dur > 0.5 ? s.leakSum / dur : 0;
  const microRate = s.events ? (s.micro / s.events) * 100 : 0;
  const raw = state.rawFrames;
  const rawCount = raw.length;
  // REV-27：直接用列级统计，避免为 30000 行逐行创建对象
  const rawCounts = raw.countByValid();
  const faceRawCount = rawCounts.face;
  const noFaceRawCount = rawCounts.noFace;
  const calRawCount = rawCounts.calibration;
  const avgQuality = raw.meanQuality();
  const ac = s.artifactCounts || { blink: 0, motion: 0, quality: 0 };
  const lat = percentileSummary(state.latencySamples || []);
  const latAll = latencySummary({
    inference: state.latencySamples,
    presentToRender: state.e2eSamples,
    captureLag: state.captureLagSamples,
    timestampDriftMs: { current: state.lastTimestampDriftMs, maxAbs: state.maxTimestampDriftMs },
  });
  const e2e = latAll.presentToRenderMs;
  const capLag = latAll.captureLagMs;
  const latText = lat.n
    ? T('report.quality.lat', {
      n: lat.n,
      p50: lat.p50.toFixed(1),
      p95: lat.p95.toFixed(1),
      e2e: e2e.n ? T('report.quality.latE2e', { p50: e2e.p50.toFixed(1), p95: e2e.p95.toFixed(1) }) : '',
      cap: capLag.n ? T('report.quality.latCap', { p50: capLag.p50.toFixed(1), p95: capLag.p95.toFixed(1) }) : '',
      drift: latAll.timestampDriftMs.current.toFixed(0),
      driftMax: latAll.timestampDriftMs.maxAbs.toFixed(0),
    })
    : '';
  const cal = state.calibration;
  const refinement = getRefinement();
  const refSummary = refinement.summary;
  // 批次 82：多源一致性与不确定标记汇总/最近 10 条（仅展示带 consensus 的事件；英文无中文残留）
  const consensusPairs = consensusCompactMap(state.events, refinement);
  const consensusSummary = summarizeSessionConsensus(consensusPairs.map((x) => ({ consensus: x.c })));
  const consensusRecent = consensusPairs.filter((x) => x.c).slice(-10).reverse();
  const consensusFactorSep = getLang() === 'en' ? ', ' : '、';
  const consensusRows = consensusRecent.map(({ e, c }) => `
      <tr data-consensus-level="${esc(c.level)}">
        <td>${fmtClock(e.tStart)}</td>
        <td>${esc((e.aus ? Object.keys(e.aus)[0] : '') || c.primaryAu || '—')} · ${esc(e.type || '')}</td>
        <td>${T('consensus.level.' + c.level)}</td>
        <td>${c.factors.length ? c.factors.map((f) => T('consensus.factor.' + f)).join(consensusFactorSep) : '—'}</td>
        <td>${c.needsReview ? T('report.consensus.review.yes') : T('report.consensus.review.no')}</td>
      </tr>`).join('');
  const consensusSection = `
    <div class="report-section" data-consensus="1">
      <h3>${T('report.consensus.title')}</h3>
      <p class="report-note" style="margin-top:0">${T('report.consensus.note', {
        n: consensusSummary.withConsensus, agree: consensusSummary.byLevel.agree, partial: consensusSummary.byLevel.partial,
        conflict: consensusSummary.byLevel.conflict, insufficient: consensusSummary.byLevel.insufficient,
        review: consensusSummary.needsReview, weakened: consensusSummary.weakened,
      })}</p>
      ${consensusRecent.length
        ? `<table class="report-table" data-consensus-table="1"><thead><tr><th>${T('report.consensus.col.time')}</th><th>${T('report.consensus.col.event')}</th><th>${T('report.consensus.col.level')}</th><th>${T('report.consensus.col.factors')}</th><th>${T('report.consensus.col.review')}</th></tr></thead><tbody>${consensusRows}</tbody></table>`
        : `<p class="report-note" style="margin-top:0">${T('report.consensus.empty')}</p>`}
      <p class="report-note" style="margin-top:0">${T('report.consensus.caveat')}</p>
    </div>`;
  const typeLabel = (type) => T(type === 'micro' ? 'type.micro' : type === 'subtle' ? 'type.subtle' : 'type.macro');
  const refinedRecent = refinement.events.slice(-10).reverse().map((e) => `
      <tr>
        <td>${fmtClock(e.tStart)}</td>
        <td>${e.au}</td>
        <td>${typeLabel(e.type)}</td>
        <td>${Math.round(e.dur * 1000)}ms</td>
        <td>${(e.peak * 100).toFixed(0)}</td>
        <td>${Math.round((e.matchScore || 0) * 100)}%</td>
        <td>${e.jointCount || 1}</td>
      </tr>`).join('');
  const calRows = calibrationThresholdRows(cal);
  const calTable = calRows.map((r) => `
      <tr>
        <td>${esc(r.au)}</td>
        <td>${r.median.toFixed(3)}</td>
        <td>${r.mad.toFixed(3)}</td>
        <td>${r.start.toFixed(3)}</td>
        <td>${r.minPeak.toFixed(3)}</td>
      </tr>`).join('');

  // ACC-08：情绪分布百分比分母统一为“非中性有效事件”，并单列中性事件数
  const neutralEvents = s.neutralEvents || 0;
  const emotionDen = Math.max(0, s.events - neutralEvents);
  const emoRows = Object.entries(s.emotionCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([label, n]) => {
      const e = EMOTIONS.find((x) => x.label === label);
      const display = e ? localizedEmotionLabel(e, getLang()) : localizedEmotionByLabel(label, getLang());
      return `<tr><td style="color:${e?.color || '#b3c4de'}">${esc(display)}</td><td>${n}</td><td>${emotionDen ? Math.round((n / emotionDen) * 100) : 0}%</td></tr>`;
    })
    .join('');

  // EXT-A-01：多人脸模式摘要（启用时报告单列每张脸的独立轨道统计）
  const multiFace = typeof multiFaceSummary === 'function' ? multiFaceSummary() : { enabled: false };
  const mfTracks = multiFace?.enabled ? (multiFace.tracks || []) : [];
  const mfSection = multiFace?.enabled ? `
    <div class="report-section">
      <h3>${T('report.mf.title')}</h3>
      <p class="report-note" style="margin-top:0">${T('report.mf.note', {
        maxFaces: multiFace.maxFaces,
        visible: multiFace.visibleCount,
        tracks: multiFace.trackCount,
        dropped: multiFace.droppedFaces || 0,
        primary: multiFace.primaryTrackId ? esc(multiFace.primaryTrackId) : '',
      })}</p>
      ${mfTracks.length
        ? `<table class="report-table"><thead><tr><th>${T('report.mf.colFace')}</th><th>${T('report.mf.colState')}</th><th>${T('report.mf.colEmotion')}</th><th>${T('report.mf.colEvents')}</th><th>${T('report.mf.colArtifacts')}</th><th>${T('report.mf.colMaxLeak')}</th><th>${T('report.mf.colMask')}</th><th>${T('report.mf.colReading')}</th></tr></thead><tbody>${mfTracks.map((t) => {
          const stateText = t.excluded ? T('mf.state.paused') : (t.visible ? T('mf.state.visible') : T('mf.state.away'));
          const emoText = t.emotion ? localizedEmotionByLabel(t.emotion, getLang()) : T('mf.steady');
          return `<tr><td>${esc(t.id)}</td><td>${esc(stateText)}</td><td>${esc(emoText)}</td><td>${t.events} (${t.micro}/${t.subtle})</td><td>${t.artifacts}</td><td>${t.maxLeak}</td><td>${Math.round((t.incongruence || 0) * 100)}%</td><td>${esc(t.reading || '—')}</td></tr>`;
        }).join('')}</tbody></table>`
        : `<p class="report-note">${T('report.mf.empty')}</p>`}
    </div>` : '';
  const recentFaceHead = multiFace?.enabled ? `<th>${T('report.col.face')}</th>` : '';
  const recentFaceCell = (e) => (multiFace?.enabled ? `<td>${esc(e.faceId || e.trackId || '—')}</td>` : '');

  const recent = state.events
    .filter((e) => !e.artifact)
    .slice(-10)
    .reverse()
    .map((e) => `
      <tr>
        <td>${fmtClock(e.tStart)}</td>
        ${recentFaceCell(e)}
        <td>${typeLabel(e.type)}</td>
        <td style="color:${e.emotion.color}">${esc(emoText(e.emotion))}</td>
        <td>${fmtMs(e.dur)}</td>
        <td>${(e.peak * 100).toFixed(0)}</td>
        <td>${Math.round(e.incongruence * 100)}%</td>
      </tr>`)
    .join('');

  const maxFaceNote = state.maxFaceCount > 1
    ? T(state.subjectSelectionManual ? 'report.quality.maxFaceManual' : 'report.quality.maxFaceDefault')
    : '';
  const truncRaw = state.truncated.rawFrames ? T('report.quality.truncRaw', { n: state.rawFrames.decimations || 0 }) : '';
  const lowRaw = !state.truncated.rawFrames && faceRawCount < s.frames ? T('report.quality.lowRaw') : '';
  const memNote = state.memoryDegraded ? T('report.quality.memNote') : '';
  const qualityText = T('report.quality.text', {
    frames: s.frames, rawCount, face: faceRawCount, noFace: noFaceRawCount, cal: calRawCount,
    avgQuality: (avgQuality * 100).toFixed(0), gap: fmtClock(gap),
    blink: ac.blink || 0, motion: ac.motion || 0, q: ac.quality || 0, oral: ac.oral || 0,
    droppedFrames: state.droppedFrames || 0, duplicateFrames: state.duplicateFrames || 0,
    maxFace: state.maxFaceCount || 1, maxFaceNote,
    qualityIssues: qualityIssueText(), truncRaw, lowRaw, latText, memNote,
  });

  const calNote = calRows.length
    ? T('report.cal.used', {
      samples: cal.samples, duration: cal.duration, capturedAt: esc(cal.capturedAt || ''),
      sensitivity: Number(state.sensitivity).toFixed(2), formula: esc(thresholdFormulaText()),
      layers: cal.layers?.buckets && Object.keys(cal.layers.buckets).length
        ? T('report.cal.layers', { layers: Object.entries(cal.layers.buckets).map(([k, v]) => T('report.cal.layerItem', { key: esc(k), samples: v.samples })).join(' / ') })
        : '',
      geometry: cal.geometry?.features
        ? T('report.cal.geometry', { samples: cal.geometry.samples, count: Object.keys(cal.geometry.features).length })
        : T('report.cal.geometryNone'),
    })
    : T('report.cal.none');

  const refNote = T('report.refine.note', {
    faceFrames: refinement.stats.faceFrames,
    live: refSummary.liveCount, refined: refSummary.refinedCount, matched: refSummary.matched,
    onlyLive: refSummary.onlyLive, onlyRefined: refSummary.onlyRefined,
    livePrec: (refSummary.livePrecisionAgainstRefined * 100).toFixed(0),
    liveRec: (refSummary.liveRecallAgainstRefined * 100).toFixed(0),
    startMs: refSummary.meanAbsStartShiftMs, endMs: refSummary.meanAbsEndShiftMs, startP95: refSummary.p95AbsStartShiftMs,
    weak: refinement.stats.rejectedSingleWeak, artifacts: refinement.stats.artifacts,
  });

  const metricsNote = T('report.metrics.note', {
    avgLeak: Math.round(avgLeak), maxLeak: Math.round(s.maxLeak), artifacts: s.artifacts,
    capture: state.capture ? `${state.capture.height}p@${Math.round(state.capture.fps || 0)}fps` : T('report.metrics.captureNone'),
    calText: cal ? T('report.metrics.cal', { samples: cal.samples }) : T('report.metrics.calNone'),
  });

  // EXT-B-09（第五十六批）：报告弹窗展示校准漂移策略/样本摘要/重校准提示（仅在存在样本或提示时）
  const driftPack = buildCalibrationDriftExport(state.driftSamples || [], state.driftWarnings || []);
  const driftSum = driftPack.summary;
  const driftWarnings = (driftPack.warnings || []).slice(-10).reverse();
  const driftRows = driftWarnings.map((w) => `
      <tr>
        <td>${Number(w.t).toFixed(1)}</td>
        <td>${w.ratio != null ? Number(w.ratio).toFixed(2) : '—'}</td>
      </tr>`).join('');
  const driftSection = (driftSum.n > 0 || driftWarnings.length > 0) ? `
    <div class="report-section" data-calibration-drift="1">
      <h3>${T('report.drift.title')}</h3>
      <p class="report-note" style="margin-top:0">${T('report.drift.note', {
        threshold: driftSum.policy.ratioThreshold, strikes: driftSum.policy.warnStrikes, cooldown: driftSum.policy.warnCooldownSec,
        n: driftSum.n, dur: driftSum.durationSec, mean: driftSum.ratio.mean, p95: driftSum.ratio.p95, max: driftSum.ratio.max,
        above: driftSum.aboveThresholdSamples, fraction: Math.round(driftSum.aboveThresholdFraction * 100),
        run: driftSum.longestAboveThresholdRun, recorded: driftPack.warnings.length, simulated: driftSum.simulatedWarningCount,
      })}</p>
      ${driftWarnings.length
        ? `<p class="report-note" style="margin-top:0">${T('report.drift.warnings', { n: driftWarnings.length })}</p>
           <table class="report-table" data-drift-warnings="1"><thead><tr><th>${T('report.drift.col.time')}</th><th>${T('report.drift.col.ratio')}</th></tr></thead><tbody>${driftRows}</tbody></table>`
        : `<p class="report-note" style="margin-top:0">${T('report.drift.noWarnings')}</p>`}
    </div>` : '';

  // ACC-11 / EXT-B-05（第四十九批）：已加载校准包时展示 Platt 参数/ECE·Brier、可靠性图与分箱表
  const confInfo = state.confidenceCalibrationInfo;
  const confPack = state.confidenceCalibration;
  let confSection = '';
  if (!confInfo?.loaded) {
    // P0-2（F-03）：未加载校准包时也要在报告里显式声明：当前百分比/分档是未校准启发式，不是概率
    confSection = `
    <div class="report-section" data-confidence-calibration="1" data-calibration-status="none">
      <h3>${T('report.conf.title')}</h3>
      <p class="report-note" style="margin-top:0">${T('report.conf.uncalibrated')}</p>
    </div>`;
  } else {
    const rel = confPack?.reliability || {};
    const beforeBins = Array.isArray(rel.before?.bins) ? rel.before.bins : [];
    const afterBins = Array.isArray(rel.after?.bins) ? rel.after.bins : [];
    const statusText = confInfo.calibrated
      ? T('report.conf.status.on')
      : (confInfo.degenerate ? T('report.conf.status.degenerate') : T('report.conf.status.off'));
    const confNote = T('report.conf.note', {
      status: statusText,
      a: confInfo.a ?? confPack?.platt?.a ?? '—',
      b: confInfo.b ?? confPack?.platt?.b ?? '—',
      n: confInfo.n ?? rel.n ?? 0,
      eceBefore: confInfo.eceBefore ?? rel.eceBefore ?? '—',
      eceAfter: confInfo.eceAfter ?? rel.eceAfter ?? '—',
      brierBefore: confInfo.brierBefore ?? rel.brierBefore ?? '—',
      brierAfter: confInfo.brierAfter ?? rel.brierAfter ?? '—',
      target: confInfo.target || confPack?.target || 'event-validity',
      synthetic: confInfo.syntheticOnly ? T('report.conf.synthetic') : '',
    });
    const binRow = (stageKey, b) => `
      <tr data-conf-stage="${stageKey}">
        <td>${T(stageKey === 'before' ? 'report.conf.stage.before' : 'report.conf.stage.after')}</td>
        <td>${Math.round((Number(b.lo) || 0) * 100)}–${Math.round((Number(b.hi) || 0) * 100)}%</td>
        <td>${Number(b.count) || 0}</td>
        <td>${(Number(b.meanConfidence) || 0).toFixed(3)}</td>
        <td>${(Number(b.accuracy) || 0).toFixed(3)}</td>
        <td>${((Number(b.calibrationGap) || 0) >= 0 ? '+' : '') + (Number(b.calibrationGap) || 0).toFixed(3)}</td>
      </tr>`;
    const binRows = beforeBins.map((b) => binRow('before', b)).join('') + afterBins.map((b) => binRow('after', b)).join('');
    const svg = confPack ? reliabilityDiagramSVG(confPack, { lang: getLang() }) : '';
    // 批次 81：风险-覆盖/受控拒识（校准包含 riskCoverage/selective 时展示；旧校准包无该区块）
    const rc = confPack?.riskCoverage;
    const sel = confPack?.selective;
    let selectiveHtml = '';
    if (rc?.available || sel) {
      const selConfidencePct = Math.round((Number(sel?.confidence) || 0.95) * 100);
      const selText = sel?.feasible === true && Number.isFinite(Number(sel.threshold))
        ? T('report.conf.selective.feasible', {
          threshold: Number(sel.threshold).toFixed(3), coverage: Number(sel.coverage).toFixed(3),
          errorRate: Number(sel.errorRate ?? 0).toFixed(3), confidencePct: selConfidencePct,
          errorUpperBound: Number(sel.errorUpperBound ?? 0).toFixed(3), targetRisk: Number(sel.targetRisk).toFixed(3),
        })
        : T('report.conf.selective.infeasible', {
          targetRisk: Number(sel?.targetRisk ?? 0.05).toFixed(3), minCoverage: Number(sel?.minCoverage ?? 0.2).toFixed(2),
          confidencePct: Math.round((Number(sel?.confidence) || 0.95) * 100),
        });
      const riskRows = Object.entries(rc?.riskAtCoverage && typeof rc.riskAtCoverage === 'object' ? rc.riskAtCoverage : {})
        .map(([cov, v]) => `<tr data-conf-risk-coverage="${esc(cov)}"><td>${Math.round(Number(cov) * 100)}%</td><td>${Number(v?.accepted) || 0}</td><td>${Number(v?.errors) || 0}</td><td>${(Number(v?.errorRate) || 0).toFixed(3)}</td><td>${(Number(v?.threshold) || 0).toFixed(3)}</td></tr>`)
        .join('');
      selectiveHtml = `
      <div class="report-subsection" data-conf-selective="1" data-selective-feasible="${sel?.feasible === true ? '1' : '0'}">
        <h4>${T('report.conf.selective.title')}</h4>
        <p class="report-note" style="margin-top:0">${esc(selText)}</p>
        ${rc?.available ? `<p class="report-note" style="margin-top:0">${esc(T('report.conf.selective.aurc', { aurc: Number(rc.aurc ?? 0).toFixed(4), optimal: Number(rc.optimalAurc ?? 0).toFixed(4), eaurc: Number(rc.eaurc ?? 0).toFixed(4) }))}</p>` : ''}
        ${riskRows ? `<table class="report-table" data-conf-risk-table="1"><thead><tr><th>${T('report.conf.selective.col.coverage')}</th><th>${T('report.conf.selective.col.accepted')}</th><th>${T('report.conf.selective.col.errors')}</th><th>${T('report.conf.selective.col.risk')}</th><th>${T('report.conf.selective.col.threshold')}</th></tr></thead><tbody>${riskRows}</tbody></table>` : ''}
        <p class="report-note" style="margin-top:0">${T('report.conf.selective.note')}</p>
      </div>`;
    }
    const statusKey = confInfo.calibrationStatus || (confInfo.calibrated ? (confInfo.syntheticOnly ? 'synthetic' : 'real') : 'none');
    confSection = `
    <div class="report-section" data-confidence-calibration="1" data-calibration-status="${statusKey}">
      <h3>${T('report.conf.title')}</h3>
      <p class="report-note" style="margin-top:0">${esc(confNote)}</p>
      ${confInfo.syntheticOnly ? `<p class="report-note" style="margin-top:0" data-conf-synthetic-banner="1">${esc(T('report.conf.syntheticBanner'))}</p>` : ''}
      ${svg ? `<div class="report-diagram">${svg}</div>` : ''}
      ${binRows
        ? `<table class="report-table" data-conf-bins="1"><thead><tr><th>${T('report.conf.col.stage')}</th><th>${T('report.conf.col.range')}</th><th>${T('report.conf.col.count')}</th><th>${T('report.conf.col.meanConf')}</th><th>${T('report.conf.col.acc')}</th><th>${T('report.conf.col.gap')}</th></tr></thead><tbody>${binRows}</tbody></table>`
        : `<p class="report-note" style="margin-top:0">${T('report.conf.empty')}</p>`}
      ${selectiveHtml}
      <div class="report-actions"><button class="ghost-btn" data-export="reliability-svg">${T('report.btn.reliabilitySvg')}</button></div>
    </div>`;
  }

  // P0-3（F-04）：?inference=1 灰度运行时后验推断区块（连续潜状态后验/机制后验/预测集/OOD；合成工具链演示）
  const inferSnap = compactInferenceSnapshot(state.stateInference);
  const inferenceSection = inferSnap ? (() => {
    const lat = inferSnap.statePosterior.latent || {};
    const mech = inferSnap.statePosterior.mechanism || {};
    const post = mech.posterior || {};
    const latRows = ['valence', 'arousal', 'load', 'engagement'].map((k) => {
      const s = lat[k];
      if (!s) return '';
      return `<tr data-infer-dim="${k}"><td>${k}</td><td>${Number(s.mean).toFixed(3)}</td><td>${Number(s.sd).toFixed(3)}</td><td>[${(s.ci95 || []).map((v) => Number(v).toFixed(3)).join(', ')}]</td></tr>`;
    }).join('');
    const mechText = Object.entries(post).map(([k, v]) => `${k} ${(Number(v) * 100).toFixed(1)}%`).join(' · ');
    const ps = inferSnap.predictionSet || {};
    return `
    <div class="report-section" data-state-inference="1" data-ood-status="${esc(inferSnap.oodStatus)}">
      <h3>${T('report.inference.title')}</h3>
      <p class="report-note" style="margin-top:0">${esc(T('report.inference.note', { map: mech.map || '—', mech: mechText || '—', ood: inferSnap.oodStatus || 'unavailable', alarm: inferSnap.oodAlarm ? '1' : '0' }))}</p>
      <p class="report-note" style="margin-top:0" data-infer-prediction-set="1">${esc(T('report.inference.predictionSet', { classes: (ps.classes || []).join(', ') || '—', size: ps.size ?? 0, alpha: ps.alpha ?? '—', coverage: ps.targetCoverage ?? '—' }))}</p>
      ${latRows ? `<table class="report-table" data-infer-table="1"><thead><tr><th>${T('report.inference.col.dim')}</th><th>${T('report.inference.col.mean')}</th><th>${T('report.inference.col.sd')}</th><th>${T('report.inference.col.ci95')}</th></tr></thead><tbody>${latRows}</tbody></table>` : ''}
      <p class="report-note" style="margin-top:0">${esc(inferSnap.caveat || T('report.inference.caveat'))}</p>
    </div>`;
  })() : '';

  // EXT-B-06（第六十三批）：帮助面板导入的公平性评测报告同步展示在会话报告弹窗（独立标注为数据集评测，非当前会话结果）
  const fairnessSection = state.fairnessReport ? `
    <div class="report-section fairness-report-section" data-report-fairness="1">
      <h3>${T('report.fairness.title')}</h3>
      <p class="report-note" style="margin-top:0">${T('report.fairness.note')}</p>
      ${renderFairnessReportHTML(state.fairnessReport, getLang())}
    </div>` : '';

  const locale = getLang() === 'en' ? 'en-US' : 'zh-CN';
  return `
    <h2><i class="tick"></i>${T('report.title')}</h2>
    <p class="report-note" style="margin-top:0">${T('report.meta', { now: new Date().toLocaleString(locale), wall: fmtClock(wall), dur: fmtClock(dur), gap: fmtClock(gap), frames: s.frames })}</p>
    <p class="report-note" style="margin-top:0">${T('report.typeNote')}</p>

    <div class="report-grid">
      <div class="report-stat"><span>${T('report.stat.events')}</span><b>${s.events}<small>${T('report.stat.unitEvents')}</small></b></div>
      <div class="report-stat"><span>${T('report.stat.microRate')}</span><b>${Math.round(microRate)}<small>%</small></b></div>
      <div class="report-stat"><span>${T('report.stat.avgStress')}</span><b>${Math.round(avgStress)}<small>/100</small></b></div>
      <div class="report-stat"><span>${T('report.stat.avgCong')}</span><b>${Math.round(avgCong)}<small>%</small></b></div>
    </div>
    <p class="report-note" style="margin-top:0">${T('report.avgNote')}</p>

    <div class="report-section">
      <h3>${T('report.emoDist.title')}</h3>
      ${emoRows ? `<table class="report-table"><thead><tr><th>${T('report.emoDist.colEmotion')}</th><th>${T('report.emoDist.colCount')}</th><th>${T('report.emoDist.colShare')}</th></tr></thead><tbody>${emoRows}</tbody></table><p class="report-note" style="margin-top:4px">${T('report.emoDist.note', { events: s.events, neutral: neutralEvents, den: emotionDen })}</p>` : `<p class="report-note">${T('report.emoDist.empty')}</p>`}
    </div>

    <div class="report-section">
      <h3>${T('report.recent.title')}</h3>
      <p class="report-note" style="margin-top:0">${T('report.recent.note')}</p>
      ${recent ? `<table class="report-table"><thead><tr><th>${T('report.col.time')}</th>${recentFaceHead}<th>${T('report.col.type')}</th><th>${T('report.col.emotion')}</th><th>${T('report.col.duration')}</th><th>${T('report.col.peak')}</th><th>${T('report.col.mask')}</th></tr></thead><tbody>${recent}</tbody></table>` : `<p class="report-note">${T('report.recent.empty')}</p>`}
    </div>

    ${consensusSection}

    <div class="report-section">
      <h3>${T('report.quality.title')}</h3>
      <p class="report-note">${qualityText}</p>
    </div>

    ${mfSection}

    <div class="report-section">
      <h3>${T('report.cal.title')}</h3>
      ${calRows.length
        ? `<p class="report-note" style="margin-top:0">${calNote}</p>
           <table class="report-table"><thead><tr><th>${T('report.cal.colAU')}</th><th>${T('report.cal.colMedian')}</th><th>${T('report.cal.colMad')}</th><th>${T('report.cal.colStart')}</th><th>${T('report.cal.colMinPeak')}</th></tr></thead><tbody>${calTable}</tbody></table>`
        : `<p class="report-note" style="margin-top:0">${calNote}</p>`}
    </div>

    ${driftSection}

    <div class="report-section">
      <h3>${T('report.refine.title')}</h3>
      <p class="report-note" style="margin-top:0">${refNote}</p>
      ${refinedRecent
        ? `<p class="report-note" style="margin-top:0">${T('report.refine.recent', { n: Math.min(10, refinement.events.length) })}</p>
           <table class="report-table"><thead><tr><th>${T('report.col.time')}</th><th>AU</th><th>${T('report.col.type')}</th><th>${T('report.col.duration')}</th><th>${T('report.col.peak')}</th><th>${T('report.col.match')}</th><th>${T('report.col.joint')}</th></tr></thead><tbody>${refinedRecent}</tbody></table>`
        : `<p class="report-note" style="margin-top:0">${T('report.refine.empty')}</p>`}
      <div class="report-actions"><button class="ghost-btn" data-export="refined-csv">${T('report.btn.refinedCsv')}</button></div>
    </div>

    ${confSection}
    ${inferenceSection}

    ${fairnessSection}

    <div class="report-section">
      <h3>${T('report.metrics.title')}</h3>
      <p class="report-note">${metricsNote}</p>
      ${hasTruncation() ? `<p class="report-note" style="color:var(--amber)">${T('report.trunc.warn', { summary: esc(truncationSummary()) })}</p>` : ''}
    </div>

    <div class="report-actions">
      <button class="primary-btn" data-export="json">${T('report.btn.json')}</button>
      <button class="ghost-btn" data-export="csv">${T('report.btn.csv')}</button>
      <button class="ghost-btn" data-export="raw">${T('report.btn.raw')}</button>
      <button class="ghost-btn" data-export="print">${T('report.btn.print')}</button>
    </div>
    ${runHook('reportSection', state, '')}
    <p class="report-note">${T('report.disclaimer')}</p>`;
}

function openReport() {
  reportBody.innerHTML = buildReportHTML();
  if (!reportDialog.open) reportDialog.showModal();
}

function download(filename, content, mime) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  // 大文件（逐帧 CSV）在慢机器上可能尚未开始下载，延迟回收避免中断
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

/**
 * 可导出事件：校验事件时间戳与会话墙钟同一时间基，丢弃超出会话时长的异常记录，
 * 避免 JSON 的 durationSec 与 events[].startSec 互相矛盾。
 */
function exportableEvents() {
  const wall = sessionElapsedSec();
  const events = state.events.filter((e) => Number.isFinite(e.tStart) && e.tStart >= 0 && e.tStart <= wall + 0.05);
  return { wall, events, dropped: state.events.length - events.length };
}

function exportJSON() {
  const s = state.stats;
  const { wall, events: validEvents, dropped } = exportableEvents();
  // 批次 82：导出前用离线精修结果更新每条事件的多源一致性，并写入 events[].consensus 与 meta.consensusSummary
  const consensusRefinement = getRefinement();
  const consensusPairs = consensusCompactMap(validEvents, consensusRefinement);
  const consensusByEvent = new Map(consensusPairs.map(({ e, c }) => [e, c]));
  const consensusSummary = summarizeSessionConsensus(consensusPairs.map(({ c }) => ({ consensus: c })));
  const dur = s.dt;
  // ACC-08：情绪分布分母统一为非中性有效事件
  const neutralEvents = s.neutralEvents || 0;
  const emotionDen = Math.max(0, s.events - neutralEvents);
  const avg = (sum) => (dur > 0.5 ? Number((sum / dur).toFixed(1)) : 0);
  const lat = percentileSummary(state.latencySamples || []);
  const fullLatency = latencySummary({
    inference: state.latencySamples,
    presentToRender: state.e2eSamples,
    captureLag: state.captureLagSamples,
    timestampDriftMs: { current: state.lastTimestampDriftMs, maxAbs: state.maxTimestampDriftMs },
  });
  const cal = state.calibration;
  // 候选批次 90：主动探测分析包（含原始步骤日志，可被 scripts/active_probe_eval.mjs analyze 离线复算；未运行则为 null）
  const finNum = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
  const probe = state.probe;
  const activeProbeExport = (() => {
    if (!probe || typeof probe !== 'object') return null;
    const log = Array.isArray(probe.log) ? probe.log : [];
    const results = Array.isArray(probe.results) ? probe.results : [];
    if (!log.length && !results.length) return null;
    const analysis = log.length
      ? buildActiveProbeAnalysis({ design: probe.mode || 'fixed', seed: probe.seed ?? null, prior: probe.prior ?? null, steps: log })
      : null;
    return {
      schema: 'microx-active-probe-export', version: 1,
      design: probe.mode || 'fixed',
      seed: finNum(probe.seed),
      prior: probe.prior || null,
      posterior: probe.posterior || null,
      log,
      results: results.map((r) => ({
        taskId: r.key ?? r.taskId ?? null, samples: finNum(r.samples), elapsed: finNum(r.elapsed),
        stress: finNum(r.stress), load: finNum(r.load), arousal: finNum(r.arousal), maxLeak: finNum(r.maxLeak),
        skipped: !!r.skipped, invalid: !!r.invalid, partial: !!r.partial,
        outcome: r.outcome ?? null, responseScore: finNum(r.responseScore),
        eigBefore: finNum(r.eigBefore), infoGain: finNum(r.infoGain),
        tStart: finNum(r.tStart), tEnd: finNum(r.tEnd),
      })),
      analysis,
      evidenceLevel: 'synthetic_or_toolchain_only', noAccuracyClaim: true,
      caveat: '主动探测分析包仅重放任务选择/离散观测/后验更新并校验可复算性；似然表与观测量化均为合成/启发式设定，不代表真实读心、真实准确率、临床诊断或测谎结论；真实数据验证仍待 ACC-02。',
    };
  })();
  let data = {
    app: 'MICRO-X',
    version: APP_VERSION,
    generatedAt: new Date().toISOString(),
    mode: state.mode,
    meta: {
      sensitivity: state.sensitivity,
      preset: state.preset || 'balanced',
      temporalMode: state.detector.temporalMode || 'rule',
      emotionModel: state.emotionModelInfo || { type: 'heuristic-prototypes' },
      thresholds: state.detector.thresholds,
      thresholdFormula: thresholdFormulaText(),
      config: { detector: DETECTOR_CONFIG, metricWeights: METRIC_WEIGHTS, timing: TIMING_CONFIG, coactivationPairs: COACTIVATION_PAIRS, geometryFusion: { keys: GEOMETRY_KEYS, weights: GEOMETRY_FUSION_WEIGHTS }, consensus: CONSENSUS_CONFIG },
      mirror: state.mirror,
      capture: state.capture,
      userAgent: navigator.userAgent,
      language: navigator.language,
      dpr: window.devicePixelRatio || 1,
      delegate: state.engine?.delegate || null,
      appVersion: APP_VERSION,
      appVersionLabel: APP_VERSION_LABEL,
      model: {
        asset: state.engine?.modelAsset || 'models/face_landmarker.task',
        hash: state.engine?.modelHash || null,
        manifestVersion: state.engine?.modelVersion || null,
        expectedHash: state.engine?.modelExpectedHash || null,
        integrity: state.engine?.modelIntegrity || 'unknown',
        runtime: 'tasks-vision (vendored)',
        // EXT-D-02：推理后端偏好/回退与 WebGPU 能力探测（仅评估记录；GPU 仍为 WebGL 后端）
        delegateRequested: state.engine?.delegateRequested || null,
        delegateFallback: !!state.engine?.delegateFallback,
        delegateForcedCpu: !!state.engine?.delegateForcedCpu,
        webgpu: state.engine?.webgpu || null,
      },
      // EXT-D-02：图表渲染路径（?render=worker 时雷达图/曲线在 OffscreenCanvas Worker 绘制）
      rendering: {
        requested: state.chartRenderRequested || 'main',
        charts: state.chartRendering || 'main',
        fallback: state.chartRenderFallback || null,
        workerFailed: !!state.chartRenderFailed,
        error: state.chartRenderError || null,
        stats: state.chartStats || null,
        // EXT-D-02（第六十一批）：叠加层 / 演示人脸在 OffscreenCanvas Worker 的渲染路径与统计
        layers: {
          requested: state.layerRenderRequested || 'main',
          rendering: state.layerRendering || 'main',
          fallback: state.layerRenderFallback || null,
          workerFailed: !!state.layerRenderFailed,
          error: state.layerRenderError || null,
          stats: state.layerStats || null,
        },
      },
      rawFrames: state.rawFrames.length,
      rawFrameStorage: {
        type: 'columnar-typed-arrays',
        capacity: state.rawFrames.capacity,
        bytes: state.rawFrames.byteLength,
        decimations: state.rawFrames.decimations || 0,
        decimated: !!state.truncated.rawFrames,
        policy: 'when full: keep every 2nd existing row (+last) then continue appending; full time span preserved, older rows sparser',
      },
      artifactCounts: s.artifactCounts,
      // EXT-C-06：画质套件问题触发次数（反光/遮挡/人脸过小）
      qualityIssueCounts: state.qualityIssueCounts || { glare: 0, occlusion: 0, faceTooSmall: 0 },
      // EXT-D-01：可选 Web Worker 后处理（?worker=1）运行统计
      worker: {
        enabled: !!state.workerEnabled,
        failed: !!state.workerFailed,
        applied: state.workerApplied || 0,
        dropped: state.workerDropped || 0,
        latencyMs: percentileSummary(state.workerLatencySamples || []),
      },
      droppedFrames: state.droppedFrames || 0,
      duplicateFrames: state.duplicateFrames || 0,
      maxFaceCount: state.maxFaceCount || 1,
      // EXT-B-11：多人脸时是否手动指定分析主体（其余人脸遮罩，不输出 AU/事件）
      subjectSelection: { manual: !!state.subjectSelectionManual, pick: state.subjectPick || null },
      // EXT-A-01：可选多人脸独立分析（?multiface=1）——每张脸的轨道摘要/事件隔离
      multiFace: multiFaceSummary ? multiFaceSummary() : { enabled: false },
      // ACC-11 / EXT-B-05：可选置信度校准（?confidenceCalib=）的加载状态、Platt 参数与校准前后 ECE/Brier
      confidenceCalibration: state.confidenceCalibrationInfo || { loaded: false, calibrated: false, calibrationStatus: 'none' },
      // P0-3（F-04）：?inference=1 灰度运行时后验推断（默认关闭 → enabled:false；合成/启发式工具链演示）
      stateInference: buildInferenceMeta(state.stateInference),
      // EXT-F-02：导出时的界面语言（HTML 报告/CSV 表头与情绪名跟随语言；JSON 结构字段保持英文键）
      language: getLang(),
      // EXT-C-04：视线校准方式（5 点仿射映射 / 单点中心基线）与仿射系数
      gazeCalibration: {
        type: state.gazeModel?.ok ? '5-point-affine' : 'center-baseline',
        model: state.gazeModel || null,
        baseline: state.gazeBaseline || null,
      },
      csvUnits: {
        AU_activation: 'detector activation (fast - base), 0-1',
        AU_intensity: 'raw peak AU value at event apex, 0-1',
      },
      calibration: cal ? {
        samples: cal.samples,
        duration: cal.duration,
        capturedAt: cal.capturedAt,
        au: cal.au,
        // ACC-16：校准期拟合的“头姿 → 左右不对称偏置”线性模型（收到非回环部署仍保持可复现）
        asymModel: cal.asymModel || null,
        // ACC-06：分层中性基线（闭口/微张 × 注视居中/偏移），仅导出达到最小样本数的层
        layers: cal.layers || null,
        // ACC-03/19：几何特征中性基线（中位数/MAD）
        geometry: cal.geometry || null,
        // 与 detector.applyCalibration 相同的输入，可直接重建当时每个触发 AU 的阈值
        effectiveThresholds: calibrationThresholdRows(cal),
      } : null,
      // EXT-B-09（第五十五批）：校准漂移检查样本、重校准提示与离线重放摘要（无漂移时为空数组/n=0）
      calibrationDrift: buildCalibrationDriftExport(state.driftSamples || [], state.driftWarnings || []),
      // 批次 82：多源一致性与不确定标记汇总（agree/partial/conflict/insufficient 与因子计数；旧会话可缺省）
      consensusSummary,
    },
    summary: {
      // 与 events[].startSec 同为“会话开始后的秒数”（不含暂停/后台）；停止分析后冻结
      durationSec: Number(wall.toFixed(1)),
      timeBase: 'seconds since session start (excludes paused/hidden time); same base as events[].startSec',
      sessionDurationSec: Number(wall.toFixed(1)),
      analysisDurationSec: Number(dur.toFixed(1)),
      unanalyzedSec: Number(Math.max(0, wall - dur).toFixed(1)),
      frames: s.frames,
      events: s.events,
      neutralEvents,
      emotionEvents: emotionDen,
      exportedEvents: validEvents.length,
      outOfRangeEvents: dropped,
      micro: s.micro,
      subtle: s.subtle,
      artifacts: s.artifacts,
      averagesBasis: 'analysisDurationSec',
      avgStress: avg(s.stressSum),
      avgCongruence: dur > 0.5 ? Number((s.congSum / dur).toFixed(1)) : 100,
      avgLeak: avg(s.leakSum),
      maxLeak: Number(s.maxLeak.toFixed(1)),
      inferenceLatencyMs: lat,
      // EXT-C-08：端到端延迟（推理 / 呈现→结算 / 采集→呈现）与时间戳漂移
      latency: fullLatency,
      memoryDegraded: !!state.memoryDegraded,
      errorCount: (state.errorLog || []).length,
      emotionCounts: s.emotionCounts,
      limits: LIMITS,
      truncated: state.truncated,
    },
    events: validEvents.map((e) => ({
      id: e.id,
      // EXT-A-01：多人脸模式的事件归属轨道/人脸 ID（单脸模式为 null）
      faceId: e.faceId || e.trackId || null,
      trackId: e.trackId || e.faceId || null,
      startSec: Number(e.tStart.toFixed(2)),
      durationMs: Math.round(e.dur * 1000),
      type: e.type,
      peak: Number(e.peak.toFixed(3)),
      interval: Array.isArray(e.interval) ? e.interval : null,
      uncertain: !!e.uncertain,
      modelScore: e.modelScore ?? null,
      matchScore: e.matchScore ?? null,
      jointCount: e.jointCount ?? 1,
      jointAus: e.jointAus || [],
      annotation: e.annotation || state.annotations?.[e.id] || null,
      aus: e.aus,
      asym: e.asym || {},
      sides: e.sides || {},
      emotion: e.neutral ? null : e.emotion.label,
      emotionKey: e.neutral ? null : (e.emotion.key || null),
      emotionScores: Object.fromEntries((e.rows || []).map((r) => [r.key, Number(r.score.toFixed(3))])),
      values: e.values,
      surfaceEmotion: e.surface?.top?.label || null,
      surfaceScores: Object.fromEntries((e.surface?.rows || []).map((r) => [r.key, Number(r.score.toFixed(3))])),
      incongruence: Number(e.incongruence.toFixed(3)),
      // ACC-11 / EXT-B-05：未校准时 confidence === confidenceRaw；加载并启用 ?confidenceCalib= 后 confidence 为校准值
      confidence: Number(e.confidence.toFixed(3)),
      confidenceRaw: Number((e.reading?.confidenceRaw ?? e.confidence ?? 0).toFixed(3)),
      confidenceCalibrated: !!e.reading?.calibrated,
      // P0-2（F-03）：none=未校准启发式；synthetic=合成样例校准（仅演示）；real=非合成校准包
      calibrationStatus: e.reading?.calibrationStatus || 'none',
      confidenceSemantics: e.reading?.calibrated ? 'calibrated-probability' : 'uncalibrated-heuristic',
      // P0-3（F-04）：?inference=1 时事件附带后验/预测集/OOD 快照（默认关闭为 null）
      stateInference: e.stateInference || null,
      // 批次 81：加载带受控拒识阈值的校准包时记录 accept/abstain 决策与阈值（未启用时 null）
      selectiveDecision: e.reading?.selectiveDecision || null,
      selectiveThreshold: Number.isFinite(Number(e.reading?.selectiveThreshold)) ? Number(e.reading.selectiveThreshold) : null,
      reading: {
        title: e.reading.title,
        body: e.reading.body,
        tags: e.reading.tags,
        tendency: e.reading.tendency || null,
        evidence: e.reading.evidence || '',
      },
      artifact: e.artifact,
      // 批次 82：多源一致性（等级/是否需复核/是否弱化/建议拒识/因子/各来源状态；旧会话无该字段）
      consensus: consensusByEvent.get(e) || null,
      hasSnapshot: Boolean(e.thumb),
    })),
    // ACC-14：保留实时事件（events 字段），同时附带离线精修结果与对照摘要
    refinement: (() => {
      const r = getRefinement();
      return { summary: r.summary, stats: r.stats, events: r.events };
    })(),
    // 候选批次 90：主动探测分析包（任务选择/后验更新/任务时间轴，可离线复算；未运行探测时为 null）
    activeProbe: activeProbeExport,
    disclaimer: T('report.disclaimer'),
  };
  const hooked = runHook('transformExport', data, data);
  if (hooked && typeof hooked === 'object') data = hooked;
  // REV-24：导出前用运行时 schema 自检，结果写入 meta.exportSelfCheck，异常时提示用户
  let selfCheck = { ok: true, errors: [] };
  try { selfCheck = validateSessionExport(data, getLang()); } catch (err) { selfCheck = { ok: false, errors: [String(err?.message || err)] }; }
  data.meta = { ...(data.meta || {}), exportSelfCheck: selfCheck };
  download(`microx-session-${fmtDateTime()}.json`, JSON.stringify(data, null, 2), 'application/json;charset=utf-8');
  if (!selfCheck.ok) toast(T('export.json.selfCheck', { errors: selfCheck.errors.slice(0, 2).join(T('report.listSep')) }), 'err');
  else if (dropped > 0) toast(T('export.json.dropped', { n: dropped }), 'err');
  else toast(hasTruncation() ? T('export.json.trunc') : T('export.json.ok'));
}

function csvHeaderEvents() {
  if (getLang() === 'en') {
    return [
      'Time (s)', 'Type', 'Duration (ms)', 'Peak (0-1)', 'Dominant Emotion', 'Surface Emotion', 'Masking Index', 'Confidence',
      'AU_activation(0-1)', 'AU_intensity(raw AU peak at apex,0-1)', 'Artifact', 'Is Artifact', 'Quality', 'Valid',
      'Face', 'Track',
    ];
  }
  return [
    '时间(秒)', '类型', '持续(ms)', '峰值(0-1)', '主导情绪', '表层情绪', '掩饰指数', '置信度',
    'AU_activation(0-1)', 'AU_intensity(原始AU峰值,0-1)', '伪迹', '是否伪迹', '质量', '有效',
    '人脸', '轨道',
  ];
}

function exportCSV() {
  const { events, dropped } = exportableEvents();
  const header = csvHeaderEvents();
  const rows = events.map((e) => [
    e.tStart.toFixed(2),
    e.type,
    Math.round(e.dur * 1000),
    e.peak.toFixed(3),
    e.neutral ? '' : emoText(e.emotion),
    e.surface?.top ? emoText(e.surface.top) : '',
    Math.round(e.incongruence * 100) + '%',
    Math.round(e.confidence * 100) + '%',
    // activation = detector 的 fast - base 激活量；intensity = 事件峰值时的原始 AU 强度
    Object.entries(e.aus).map(([k, v]) => `${k}:${Number(v).toFixed(3)}`).join(' '),
    Object.entries(e.values || {}).map(([k, v]) => `${k}:${Number(v).toFixed(3)}`).join(' '),
    e.artifact || '',
    e.artifact ? '1' : '0',
    Number(e.quality || 0).toFixed(3),
    e.artifact ? '0' : '1',
    // EXT-A-01：多人脸模式的事件归属人脸/轨道 ID（单脸模式留空）
    e.faceId || e.trackId || '',
    e.trackId || e.faceId || '',
  ]);
  const csv = [header, ...rows]
    .map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(','))
    .join('\r\n');
  download(`microx-events-${fmtDateTime()}.csv`, '\uFEFF' + csv, 'text/csv;charset=utf-8');
  const notes = [];
  if (state.truncated.events) notes.push(T('export.csv.trunc', { n: LIMITS.events }));
  if (dropped > 0) notes.push(T('export.csv.dropped', { n: dropped }));
  toast(notes.length ? T('export.csv.notes', { notes: notes.join(T('export.sep')) }) : T('export.csv.ok'));
}

function exportRefinedCSV() {
  const r = getRefinement();
  const events = r.events;
  if (!events.length) {
    toast(T('export.refined.empty'), 'err');
    return;
  }
  const header = getLang() === 'en'
    ? ['Time (s)', 'Type', 'Duration (ms)', 'Peak (0-1)', 'AU', 'Shape Match', 'Joint AU Count', 'Joint AUs', 'Quality', 'Stability', 'Stage']
    : ['时间(秒)', '类型', '持续(ms)', '峰值(0-1)', 'AU', '形态匹配', '协同AU数', '协同AU', '质量', '稳定度', '阶段'];
  const rows = events.map((e) => [
    Number(e.tStart).toFixed(2),
    e.type,
    Math.round(e.dur * 1000),
    Number(e.peak).toFixed(3),
    e.au,
    Number(e.matchScore || 0).toFixed(3),
    String(e.jointCount || 1),
    (e.jointAus || []).join(' '),
    Number(e.quality || 0).toFixed(3),
    Number(e.stability || 0).toFixed(3),
    'refined',
  ]);
  const csv = [header, ...rows]
    .map((row) => row.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(','))
    .join('\r\n');
  download(`microx-refined-events-${fmtDateTime()}.csv`, '\uFEFF' + csv, 'text/csv;charset=utf-8');
  toast(T('export.refined.done', { n: events.length }));
}

function exportReliabilitySVG() {
  const pack = state.confidenceCalibration;
  if (!pack) {
    toast(T('export.reliability.empty'), 'err');
    return;
  }
  const svg = reliabilityDiagramSVG(pack, { lang: getLang() });
  download(`microx-reliability-diagram-${fmtDateTime()}.svg`, svg, 'image/svg+xml');
  toast(T('export.reliability.done'));
}

function exportRawCSV() {
  const frames = state.rawFrames;
  if (!frames.length) {
    toast(T('export.raw.empty'), 'err');
    return;
  }
  // valid 列：face=有效人脸帧；no-face=无人脸/推理异常间隙占位（AU 为 0，每 0.25s 一行）；calibration=校准采样
  const header = ['time_s', 'valid', ...AU_KEYS, 'quality', 'stability', 'yaw', 'pitch', 'roll', 'gaze_x', 'gaze_y', 'blink'];
  const lines = [header.join(',')];
  // REV-27：直接按列遍历，避免逐行 at(i) 物化对象
  const VALID_CODES = ['face', 'no-face', 'calibration'];
  const q = frames.meta.quality, st = frames.meta.stability;
  const yaw = frames.meta.yaw, pitch = frames.meta.pitch, roll = frames.meta.roll;
  const gx = frames.meta.gazeX, gy = frames.meta.gazeY, bl = frames.meta.blink;
  const tCol = frames.t, vCol = frames.validCodes;
  for (let i = 0; i < frames.length; i++) {
    const row = [tCol[i].toFixed(3), VALID_CODES[vCol[i]] || 'face'];
    for (const k of AU_KEYS) row.push((frames.au[k][i] || 0).toFixed(4));
    row.push(
      q[i].toFixed(3),
      st[i].toFixed(3),
      yaw[i].toFixed(2),
      pitch[i].toFixed(2),
      roll[i].toFixed(2),
      gx[i].toFixed(3),
      gy[i].toFixed(3),
      bl[i].toFixed(3),
    );
    lines.push(row.join(','));
  }
  download(`microx-raw-au-${fmtDateTime()}.csv`, '\uFEFF' + lines.join('\r\n'), 'text/csv;charset=utf-8');
  toast(state.truncated.rawFrames
    ? T('export.raw.doneTrunc', { n: frames.length, dec: frames.decimations || 0 })
    : T('export.raw.done', { n: frames.length }));
}

  // EXT-F-02：界面语言切换后，若报告弹窗打开则立即按新语言重绘（无需刷新）
  if (typeof window !== 'undefined') {
    window.addEventListener('microx-langchange', () => {
      if (reportDialog?.open) reportBody.innerHTML = buildReportHTML();
    });
  }

  return { buildReportHTML, openReport, exportJSON, exportCSV, exportRawCSV, exportRefinedCSV, exportReliabilitySVG, download, exportableEvents, getRefinement };
}
