/**
 * overlay-render.js — 实时画面叠加层 Canvas 2D 绘制核心（主线程与 OffscreenCanvas Worker 共用）
 *
 * 只依赖传入的纯数据载荷与配置，不访问 DOM / video / 全局 state：
 *  - main.js 在主线程渲染回退路径中直接调用；
 *  - layer-worker.js 在 OffscreenCanvas Worker 中调用同一绘制函数。
 * 连接线/虹膜点集由主线程用 FaceLandmarker 常量构建一次后随 init 发送，避免 Worker 引入推理运行时。
 */
import { AU_DEFS, clamp01 } from './au.js';
import { EMOTION_MAP, localizedEmotionLabel } from './psych.js';
import { tr, getLang } from './i18n.js';

export function buildOverlayConfig(FaceLandmarker) {
  const FL = FaceLandmarker || {};
  const groups = [
    [FL.FACE_LANDMARKS_FACE_OVAL, 'rgba(53,230,208,0.38)', 1.1],
    [FL.FACE_LANDMARKS_LEFT_EYEBROW, 'rgba(53,230,208,0.5)', 1],
    [FL.FACE_LANDMARKS_RIGHT_EYEBROW, 'rgba(53,230,208,0.5)', 1],
    [FL.FACE_LANDMARKS_LEFT_EYE, 'rgba(120,245,232,0.55)', 1],
    [FL.FACE_LANDMARKS_RIGHT_EYE, 'rgba(120,245,232,0.55)', 1],
    [FL.FACE_LANDMARKS_LIPS, 'rgba(120,245,232,0.45)', 1],
  ]
    .filter(([conns]) => Array.isArray(conns) && conns.length)
    .map(([connections, color, lw]) => ({
      connections: connections.map((c) => ({ start: c.start, end: c.end })),
      color,
      lw,
    }));
  const irisSets = [FL.FACE_LANDMARKS_LEFT_IRIS, FL.FACE_LANDMARKS_RIGHT_IRIS]
    .filter((set) => Array.isArray(set) && set.length)
    .map((set) => set.map((c) => ({ start: c.start, end: c.end })));
  return { groups, irisSets };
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

function auDisplayName(def) {
  if (!def) return '';
  return getLang() === 'en' ? def.en : def.name;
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

export function paintNoFace(ctx, p = {}) {
  if (!ctx) return;
  const w = Number(p.width) || 0;
  const h = Number(p.height) || 0;
  const text = p.text || tr('overlay.noFace', {}, '未检测到人脸 · 请正对镜头');
  ctx.save();
  ctx.font = '600 12px "PingFang SC", "Microsoft YaHei", sans-serif';
  ctx.fillStyle = 'rgba(255,180,84,0.85)';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, w / 2, h / 2);
  ctx.restore();
}

export function paintOverlay(ctx, p = {}, config = {}) {
  if (!ctx) return;
  const lm = p.landmarks;
  const w = Number(p.width) || 0;
  const h = Number(p.height) || 0;
  if (!lm || !p.engineReady) return;
  const frame = p.frame || {};
  const mirror = !!p.mirror;
  const liveActs = p.liveActs || {};
  const surfaceAU = p.surfaceAU || {};

  const vw = p.videoWidth || 1280;
  const vh = p.videoHeight || 720;
  const scale = Math.max(w / vw, h / vh);
  const dw = vw * scale;
  const dh = vh * scale;
  const ox = (w - dw) / 2;
  const oy = (h - dh) / 2;
  const px = (x) => ox + x * dw;
  const sx = (x) => (mirror ? w - px(x) : px(x));
  const sy = (y) => oy + y * dh;
  const bboxRect = (b) => {
    const xa = sx(b.minX), xb = sx(b.maxX);
    return { x: Math.min(xa, xb), y: sy(b.minY), w: Math.abs(xb - xa), h: sy(b.maxY) - sy(b.minY) };
  };

  // EXT-B-11：多人脸时对非主体区域绘制遮罩（旁观者不显示网格/AU），并标注分析主体
  const subjects = p.subjects;
  if (subjects && Array.isArray(subjects.faces) && subjects.faces.length > 1) {
    const rectOf = (b) => {
      const xa = sx(b.minX), xb = sx(b.maxX);
      return { x: Math.min(xa, xb), y: sy(b.minY), w: Math.abs(xb - xa), h: sy(b.maxY) - sy(b.minY) };
    };
    ctx.save();
    subjects.faces.forEach((f, i) => {
      if (!f.bbox || i === subjects.subjectIndex) return;
      const r = rectOf(f.bbox);
      const pad = Math.max(6, r.w * 0.05);
      const x = Math.max(0, r.x - pad), y = Math.max(0, r.y - pad);
      const rw = Math.min(w - x, r.w + pad * 2), rh = Math.min(h - y, r.h + pad * 2);
      ctx.fillStyle = 'rgba(5, 8, 15, 0.9)';
      ctx.fillRect(x, y, rw, rh);
      ctx.strokeStyle = 'rgba(255, 180, 84, 0.75)';
      ctx.lineWidth = 1.2;
      ctx.setLineDash([5, 4]);
      ctx.strokeRect(x, y, rw, rh);
      ctx.setLineDash([]);
      ctx.font = '600 10px "PingFang SC", "Microsoft YaHei", sans-serif';
      ctx.fillStyle = 'rgba(255, 208, 140, 0.95)';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      if (rw > 96 && rh > 28) ctx.fillText(tr('overlay.bystanderMasked', {}, '旁观者 · 已遮罩'), x + rw / 2, y + rh / 2);
    });
    const sb = subjects.faces[subjects.subjectIndex]?.bbox;
    if (sb) {
      const r = rectOf(sb);
      const pad = Math.max(6, r.w * 0.05);
      ctx.strokeStyle = 'rgba(53, 230, 208, 0.85)';
      ctx.lineWidth = 1.4;
      ctx.setLineDash([7, 4]);
      ctx.strokeRect(Math.max(0, r.x - pad), Math.max(0, r.y - pad), r.w + pad * 2, r.h + pad * 2);
      ctx.setLineDash([]);
      ctx.font = '600 10px "PingFang SC", "Microsoft YaHei", sans-serif';
      ctx.fillStyle = 'rgba(160, 250, 240, 0.95)';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'bottom';
      ctx.fillText(p.subjectSelectionManual ? tr('overlay.subjectManual', {}, '分析主体（已手动指定）') : tr('overlay.subject', {}, '分析主体'), Math.max(2, r.x - pad), Math.max(14, r.y - pad - 3));
    }
    ctx.restore();
  }

  // PERF-02：面部网格每帧数百条线，去掉 shadowBlur（低端设备最大开销之一），
  // 连接线用稍高不透明度保持可见性；只对少量活跃热区保留轻微发光。
  ctx.save();
  ctx.lineCap = 'round';
  for (const g of (config.groups || [])) {
    drawConnections(ctx, lm, g.connections, sx, sy, g.color, g.lw);
  }
  ctx.restore();

  // 瞳孔
  for (const set of (config.irisSets || [])) {
    if (!set) continue;
    for (const c of set) {
      const point = lm[c.start];
      if (!point) continue;
      ctx.beginPath();
      ctx.arc(sx(point.x), sy(point.y), 1.2, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(130,250,240,0.55)';
      ctx.fill();
    }
  }

  // 活跃 AU 热区
  const ranked = AU_DEFS
    .map((d) => ({
      def: d,
      v: frame.au?.[d.key] || 0,
      act: liveActs[d.key] || 0,
      delta: (frame.au?.[d.key] || 0) - (surfaceAU[d.key] || 0),
    }))
    .filter((x) => x.act > 0.1 && x.v > 0.15)
    .sort((a, b) => b.delta - a.delta)
    .slice(0, 3);

  const toneColor = p.readingTone && EMOTION_MAP[p.readingTone]
    ? EMOTION_MAP[p.readingTone].color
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
    const label = `${item.def.key} ${auDisplayName(item.def)} ${Math.round(item.v * 100)}`;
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

  // EXT-A-01：多人脸模式——逐脸包围盒与独立判读标签（每脸独立分析，不做旁观者遮罩；主读焦点高亮）
  if (subjects?.multiFace && Array.isArray(subjects.multiFace.tracks)) {
    const mf = subjects.multiFace;
    const ordered = mf.tracks.slice().sort((a, b) => (a.id === mf.primaryId ? 1 : 0) - (b.id === mf.primaryId ? 1 : 0));
    ctx.save();
    for (const t of ordered) {
      if (!t?.visible || !t.bbox) continue;
      const isPrimary = t.id === mf.primaryId;
      const r = bboxRect(t.bbox);
      const pad = Math.max(4, Math.min(10, r.w * 0.04));
      const x = Math.max(0, r.x - pad), y = Math.max(0, r.y - pad);
      const rw = Math.min(w - x, r.w + pad * 2), rh = Math.min(h - y, r.h + pad * 2);
      const color = t.excluded ? '#ffb454' : (isPrimary ? '#35e6d0' : (t.decode?.neutral ? '#9fb4cc' : (t.decode?.top?.color || '#9fb4cc')));
      ctx.strokeStyle = color;
      ctx.lineWidth = isPrimary ? 1.8 : 1.2;
      ctx.setLineDash(t.excluded ? [3, 3] : (isPrimary ? [8, 4] : [5, 4]));
      ctx.strokeRect(x, y, rw, rh);
      ctx.setLineDash([]);
      const emo = t.excluded ? tr('mf.excluded', {}, '已暂停') : (t.decode?.neutral ? tr('mf.steady', {}, '平稳') : (localizedEmotionLabel(t.decode?.top, getLang()) || '—'));
      const label = tr('mf.overlayLabel', {
        id: t.id, isPrimary, emo, mask: Math.round(t.metrics?.mask || 0), events: t.eventCount || 0,
      }, `${t.id}${isPrimary ? '★主读' : ''} · ${emo} · 掩饰${Math.round(t.metrics?.mask || 0)}% · ${t.eventCount || 0}事件`);
      ctx.font = '600 10px "PingFang SC", "Microsoft YaHei", sans-serif';
      const tw = ctx.measureText(label).width;
      const bw = tw + 12;
      const bx = Math.min(w - bw - 4, Math.max(4, x));
      let by = y - 20;
      if (by < 4) by = Math.min(h - 20, y + rh + 4);
      ctx.beginPath();
      roundRect(ctx, bx, by, bw, 17, 4);
      ctx.fillStyle = 'rgba(4,10,17,0.86)';
      ctx.fill();
      ctx.strokeStyle = color + '99';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = color;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, bx + 6, by + 9);
    }
    ctx.restore();
  }
}
