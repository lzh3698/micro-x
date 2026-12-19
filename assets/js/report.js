/**
 * report.js — 会话报告 HTML 与 JSON / CSV / 逐帧 CSV 导出（CODE-01 从 main.js 拆分）
 *
 * 依赖通过 createReportModule(ctx) 注入（state、LIMITS、EMOTIONS、AU_KEYS、TRIGGER_AUS、
 * 格式化工具、toast、reportDialog/reportBody DOM 引用），模块本身不直接访问 main.js 的全局变量。
 * 报告指标口径：会话时长（墙钟，与界面计时一致）、有效分析时长、平均值分母 = 有效分析时长。
 */
import { runHook } from './plugins.js';

export function createReportModule(ctx) {
  const {
    state, LIMITS, EMOTIONS, AU_KEYS, TRIGGER_AUS,
    esc, fmtClock, fmtMs, fmtDateTime, perfNow, toast, reportDialog, reportBody,
    APP_VERSION, APP_VERSION_LABEL, DETECTOR_CONFIG, METRIC_WEIGHTS, TIMING_CONFIG,
  } = ctx;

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
function calibrationThresholdRows(cal) {
  if (!cal?.au) return [];
  const th = state.detector.thresholds;
  const rows = [];
  for (const key of TRIGGER_AUS) {
    const c = cal.au[key];
    if (!c) continue;
    rows.push({
      au: key,
      median: c.median,
      mad: c.mad,
      start: Math.max(th.start, Math.min(0.24, (c.mad || 0) * 3.2)),
      minPeak: Math.max(th.minPeak, Math.min(0.4, (c.mad || 0) * 4.2)),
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

function truncationSummary() {
  const parts = [];
  if (state.truncated.events) parts.push(`事件仅保留最近 ${LIMITS.events} 条`);
  if (state.truncated.rawFrames) parts.push(`逐帧数据仅保留前 ${LIMITS.rawFrames} 帧`);
  if (state.truncated.snapshots) parts.push(`缩略图仅保留最近 ${LIMITS.snapshots} 张`);
  if (state.truncated.curve) parts.push(`曲线仅保留最近 ${LIMITS.curve} 点`);
  return parts.join('；');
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
  const faceRawCount = raw.filter((f) => !f.valid || f.valid === 'face').length;
  const noFaceRawCount = raw.filter((f) => f.valid === 'no-face').length;
  const calRawCount = raw.filter((f) => f.valid === 'calibration').length;
  const faceRaw = raw.filter((f) => !f.valid || f.valid === 'face');
  const avgQuality = faceRaw.length ? faceRaw.reduce((a, f) => a + (f.quality || 0), 0) / faceRaw.length : 0;
  const ac = s.artifactCounts || { blink: 0, motion: 0, quality: 0 };
  const lat = percentileSummary(state.latencySamples || []);
  const latText = lat.n ? ` · 推理延迟 p50 ${lat.p50.toFixed(1)}ms / p95 ${lat.p95.toFixed(1)}ms（${lat.n} 帧）` : '';
  const cal = state.calibration;
  const calRows = calibrationThresholdRows(cal);
  const calTable = calRows.map((r) => `
      <tr>
        <td>${esc(r.au)}</td>
        <td>${r.median.toFixed(3)}</td>
        <td>${r.mad.toFixed(3)}</td>
        <td>${r.start.toFixed(3)}</td>
        <td>${r.minPeak.toFixed(3)}</td>
      </tr>`).join('');

  const emoRows = Object.entries(s.emotionCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([label, n]) => {
      const e = EMOTIONS.find((x) => x.label === label);
      return `<tr><td style="color:${e?.color || '#b3c4de'}">${esc(label)}</td><td>${n}</td><td>${s.events ? Math.round((n / s.events) * 100) : 0}%</td></tr>`;
    })
    .join('');

  const recent = state.events
    .filter((e) => !e.artifact)
    .slice(-10)
    .reverse()
    .map((e) => `
      <tr>
        <td>${fmtClock(e.tStart)}</td>
        <td>${e.type === 'micro' ? '微' : e.type === 'subtle' ? '细微' : '宏观'}</td>
        <td style="color:${e.emotion.color}">${esc(e.emotion.label)}</td>
        <td>${fmtMs(e.dur)}</td>
        <td>${(e.peak * 100).toFixed(0)}</td>
        <td>${Math.round(e.incongruence * 100)}%</td>
      </tr>`)
    .join('');

  return `
    <h2><i class="tick"></i>会话分析报告</h2>
    <p class="report-note" style="margin-top:0">${new Date().toLocaleString('zh-CN')} · 会话时长 ${fmtClock(wall)}（不含暂停/后台，与界面计时一致） · 有效分析时长 ${fmtClock(dur)} · 无信号/未处理间隙 ${fmtClock(gap)} · 有效帧 ${s.frames}</p>
    <p class="report-note" style="margin-top:0">事件类型：micro = 微表情（≤500ms），subtle = 细微表情（500–950ms）；更长者不计入事件流。“伪迹”列非空的记录会保留在导出数据中，但不计入事件统计，请自行筛选。</p>

    <div class="report-grid">
      <div class="report-stat"><span>微表情事件</span><b>${s.events}<small>个</small></b></div>
      <div class="report-stat"><span>微表情占比</span><b>${Math.round(microRate)}<small>%</small></b></div>
      <div class="report-stat"><span>平均压力*</span><b>${Math.round(avgStress)}<small>/100</small></b></div>
      <div class="report-stat"><span>表里一致度*</span><b>${Math.round(avgCong)}<small>%</small></b></div>
    </div>
    <p class="report-note" style="margin-top:0">* 平均值按“有效分析时长”（有脸且未校准的帧时间）加权，不含无信号间隙、校准与暂停时间。</p>

    <div class="report-section">
      <h3>情绪分布</h3>
      ${emoRows ? `<table class="report-table"><thead><tr><th>情绪</th><th>次数</th><th>占比</th></tr></thead><tbody>${emoRows}</tbody></table>` : '<p class="report-note">本时段没有记录到明确的情绪事件。</p>'}
    </div>

    <div class="report-section">
      <h3>事件明细（仅显示最近 10 条）</h3>
      <p class="report-note" style="margin-top:0">完整事件请使用“导出 JSON / CSV”。</p>
      ${recent ? `<table class="report-table"><thead><tr><th>时间</th><th>类型</th><th>主导情绪</th><th>持续</th><th>峰值</th><th>掩饰</th></tr></thead><tbody>${recent}</tbody></table>` : '<p class="report-note">暂无事件。</p>'}
    </div>

    <div class="report-section">
      <h3>数据质量</h3>
      <p class="report-note">有效分析帧 ${s.frames} · 逐帧缓存 ${rawCount} 行（人脸 ${faceRawCount} / 无脸占位 ${noFaceRawCount} / 校准 ${calRawCount}）· 人脸帧平均画质 ${(avgQuality * 100).toFixed(0)}/100 · 无信号/未处理间隙 ${fmtClock(gap)} · 伪迹：眨眼 ${ac.blink || 0} / 头动 ${ac.motion || 0} / 画质 ${ac.quality || 0} / 口部运动 ${ac.oral || 0} · 丢帧估计 ${state.droppedFrames || 0} · 最大同框人脸 ${state.maxFaceCount || 1}。${faceRawCount < s.frames ? '人脸逐帧缓存少于有效分析帧，说明存在丢帧或缓存上限。' : ''}${latText}</p>
    </div>

    <div class="report-section">
      <h3>个体校准与检测阈值</h3>
      ${calRows.length
        ? `<p class="report-note" style="margin-top:0">校准采集 ${cal.samples} 帧（${cal.duration}s，${esc(cal.capturedAt || '')}）· 灵敏度 ${Number(state.sensitivity).toFixed(2)}× · 实际开始阈值 = max(start, min(0.24, MAD×3.2))，最小峰值阈值 = max(minPeak, min(0.4, MAD×4.2))。</p>
           <table class="report-table"><thead><tr><th>触发 AU</th><th>中位数</th><th>MAD</th><th>开始阈值</th><th>最小峰值</th></tr></thead><tbody>${calTable}</tbody></table>`
        : '<p class="report-note" style="margin-top:0">未使用个体校准（自适应基线）；完整触发 AU 与阈值见 JSON 的 meta.thresholds。</p>'}
    </div>

    <div class="report-section">
      <h3>指标概览</h3>
      <p class="report-note">平均泄漏强度 ${Math.round(avgLeak)}/100 · 峰值泄漏 ${Math.round(s.maxLeak)}/100 · 眨眼伪迹剔除 ${s.artifacts} 次 · 采集 ${state.capture ? `${state.capture.height}p@${Math.round(state.capture.fps || 0)}fps` : '未记录'} · ${cal ? `个体中性基线 ${cal.samples} 帧` : '自适应基线（未校准）'}。</p>
      ${hasTruncation() ? `<p class="report-note" style="color:var(--amber)">数据上限：${esc(truncationSummary())}。导出文件只包含缓存中的数据，不是完整会话。</p>` : ''}
    </div>

    <div class="report-actions">
      <button class="primary-btn" data-export="json">导出 JSON</button>
      <button class="ghost-btn" data-export="csv">导出 CSV</button>
      <button class="ghost-btn" data-export="raw">导出逐帧 AU</button>
      <button class="ghost-btn" data-export="print">打印 / 存为 PDF</button>
    </div>
    ${runHook('reportSection', state, '')}
    <p class="report-note">本报告由面部动作单元的统计推断生成，不构成心理诊断、测谎结论或任何医学意见。请勿据此对他人做出不利决策。</p>`;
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
  const dur = s.dt;
  const avg = (sum) => (dur > 0.5 ? Number((sum / dur).toFixed(1)) : 0);
  const lat = percentileSummary(state.latencySamples || []);
  const cal = state.calibration;
  let data = {
    app: 'MICRO-X',
    version: APP_VERSION,
    generatedAt: new Date().toISOString(),
    mode: state.mode,
    meta: {
      sensitivity: state.sensitivity,
      preset: state.preset || 'balanced',
      temporalMode: state.detector.temporalMode || 'rule',
      thresholds: state.detector.thresholds,
      thresholdFormula: 'start=max(start,min(0.24,MAD*3.2)); minPeak=max(minPeak,min(0.4,MAD*4.2))',
      config: { detector: DETECTOR_CONFIG, metricWeights: METRIC_WEIGHTS, timing: TIMING_CONFIG },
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
      },
      rawFrames: state.rawFrames.length,
      rawFrameStorage: {
        type: 'columnar-typed-arrays',
        capacity: state.rawFrames.capacity,
        bytes: state.rawFrames.byteLength,
      },
      artifactCounts: s.artifactCounts,
      droppedFrames: state.droppedFrames || 0,
      maxFaceCount: state.maxFaceCount || 1,
      csvUnits: {
        AU_activation: 'detector activation (fast - base), 0-1',
        AU_intensity: 'raw peak AU value at event apex, 0-1',
      },
      calibration: cal ? {
        samples: cal.samples,
        duration: cal.duration,
        capturedAt: cal.capturedAt,
        au: cal.au,
        // 与 detector.applyCalibration 相同的输入，可直接重建当时每个触发 AU 的阈值
        effectiveThresholds: calibrationThresholdRows(cal),
      } : null,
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
      emotionCounts: s.emotionCounts,
      limits: LIMITS,
      truncated: state.truncated,
    },
    events: validEvents.map((e) => ({
      id: e.id,
      startSec: Number(e.tStart.toFixed(2)),
      durationMs: Math.round(e.dur * 1000),
      type: e.type,
      peak: Number(e.peak.toFixed(3)),
      interval: Array.isArray(e.interval) ? e.interval : null,
      uncertain: !!e.uncertain,
      modelScore: e.modelScore ?? null,
      annotation: e.annotation || state.annotations?.[e.id] || null,
      aus: e.aus,
      asym: e.asym || {},
      emotion: e.neutral ? null : e.emotion.label,
      emotionScores: Object.fromEntries((e.rows || []).map((r) => [r.key, Number(r.score.toFixed(3))])),
      values: e.values,
      surfaceEmotion: e.surface?.top?.label || null,
      surfaceScores: Object.fromEntries((e.surface?.rows || []).map((r) => [r.key, Number(r.score.toFixed(3))])),
      incongruence: Number(e.incongruence.toFixed(3)),
      confidence: Number(e.confidence.toFixed(3)),
      reading: {
        title: e.reading.title,
        body: e.reading.body,
        tags: e.reading.tags,
        tendency: e.reading.tendency || null,
        evidence: e.reading.evidence || '',
      },
      artifact: e.artifact,
      hasSnapshot: Boolean(e.thumb),
    })),
    disclaimer: '基于 AU 的统计推断，不构成心理诊断或测谎结论。',
  };
  const hooked = runHook('transformExport', data, data);
  if (hooked && typeof hooked === 'object') data = hooked;
  download(`microx-session-${fmtDateTime()}.json`, JSON.stringify(data, null, 2), 'application/json;charset=utf-8');
  if (dropped > 0) toast(`JSON 报告已导出（${dropped} 条时间戳越界记录已剔除，见 summary.outOfRangeEvents）`, 'err');
  else toast(hasTruncation() ? 'JSON 报告已导出（注意：存在数据截断，详见 summary.truncated）' : 'JSON 报告已导出');
}

function exportCSV() {
  const { events, dropped } = exportableEvents();
  const header = [
    '时间(秒)', '类型', '持续(ms)', '峰值(0-1)', '主导情绪', '表层情绪', '掩饰指数', '置信度',
    'AU_activation(0-1)', 'AU_intensity(原始AU峰值,0-1)', '伪迹', '是否伪迹', '质量', '有效',
  ];
  const rows = events.map((e) => [
    e.tStart.toFixed(2),
    e.type,
    Math.round(e.dur * 1000),
    e.peak.toFixed(3),
    e.neutral ? '' : e.emotion.label,
    e.surface?.top?.label || '',
    Math.round(e.incongruence * 100) + '%',
    Math.round(e.confidence * 100) + '%',
    // activation = detector 的 fast - base 激活量；intensity = 事件峰值时的原始 AU 强度
    Object.entries(e.aus).map(([k, v]) => `${k}:${Number(v).toFixed(3)}`).join(' '),
    Object.entries(e.values || {}).map(([k, v]) => `${k}:${Number(v).toFixed(3)}`).join(' '),
    e.artifact || '',
    e.artifact ? '1' : '0',
    Number(e.quality || 0).toFixed(3),
    e.artifact ? '0' : '1',
  ]);
  const csv = [header, ...rows]
    .map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(','))
    .join('\r\n');
  download(`microx-events-${fmtDateTime()}.csv`, '\uFEFF' + csv, 'text/csv;charset=utf-8');
  const notes = [];
  if (state.truncated.events) notes.push(`仅最近 ${LIMITS.events} 条，已截断`);
  if (dropped > 0) notes.push(`${dropped} 条时间戳越界记录已剔除`);
  toast(notes.length ? `CSV 事件表已导出（${notes.join('；')}）` : 'CSV 事件表已导出');
}

function exportRawCSV() {
  const frames = state.rawFrames;
  if (!frames.length) {
    toast('暂无逐帧数据，请先运行分析', 'err');
    return;
  }
  // valid 列：face=有效人脸帧；no-face=无人脸/推理异常间隙占位（AU 为 0，每 0.25s 一行）；calibration=校准采样
  const header = ['time_s', 'valid', ...AU_KEYS, 'quality', 'stability', 'yaw', 'pitch', 'roll', 'gaze_x', 'gaze_y', 'blink'];
  const lines = [header.join(',')];
  for (const f of frames) {
    const row = [f.t.toFixed(3), f.valid || 'face'];
    for (const k of AU_KEYS) row.push((f.au[k] || 0).toFixed(4));
    row.push(
      f.quality.toFixed(3),
      f.stability.toFixed(3),
      f.yaw.toFixed(2),
      f.pitch.toFixed(2),
      f.roll.toFixed(2),
      f.gazeX.toFixed(3),
      f.gazeY.toFixed(3),
      f.blink.toFixed(3),
    );
    lines.push(row.join(','));
  }
  download(`microx-raw-au-${fmtDateTime()}.csv`, '\uFEFF' + lines.join('\r\n'), 'text/csv;charset=utf-8');
  toast(state.truncated.rawFrames
    ? `逐帧 AU 已导出（仅前 ${LIMITS.rawFrames} 帧，已截断）`
    : `逐帧 AU 已导出（${frames.length} 帧）`);
}

  return { buildReportHTML, openReport, exportJSON, exportCSV, exportRawCSV, download, exportableEvents };
}
