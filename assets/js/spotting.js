/**
 * spotting.js — EXT-B-02：微表情 spotting 帧级指标（UF1 / UAR，纯函数，无 DOM/外部依赖）
 *
 * 定义（与 MEGC 类微表情 spotting 评测口径一致，按给定帧时间点逐帧二值化）：
 *  - 真实正样本：该帧时间落在任一标注区间 [tStart, tEnd] 内（含端点；tEnd 缺失视为 tStart）；
 *  - 预测正样本：该帧时间落在任一（非伪迹/非宏观）预测区间 [tStart, tEnd] 内（AU 不参与，
 *    衡量整体 spotting 覆盖；按 AU 的 event-level 指标仍由 benchmark 的 perAU 提供）；
 *  - TP/FP/FN/TN 为帧数；UF1 = 2·TP / (2·TP + FP + FN)；
 *  - UAR = (Recall + Specificity) / 2，Recall = TP/(TP+FN)，Specificity = TN/(TN+FP)；
 *  - 分母为 0 时对应比率为 0（空/无正例数据集不产生 NaN）。
 */
const ratio = (a, b) => (b > 0 ? a / b : 0);

function intervalOf(iv) {
  const start = Number(iv?.tStart);
  if (!Number.isFinite(start)) return null;
  const endRaw = Number(iv?.tEnd);
  const end = Number.isFinite(endRaw) ? Math.max(start, endRaw) : start;
  return [start, end];
}

function covers(intervals, t) {
  for (const [lo, hi] of intervals) {
    if (t >= lo && t <= hi) return true;
  }
  return false;
}

/**
 * @param {number[]} times 帧时间点（秒）
 * @param {Array<{tStart:number,tEnd?:number}>} labels 标注事件区间
 * @param {Array<{tStart:number,tEnd?:number}>} preds 预测事件区间
 * @returns {{total:number,positives:number,negatives:number,predicted:number,TP:number,FP:number,FN:number,TN:number,precision:number,recall:number,specificity:number,uf1:number,uar:number}}
 */
export function spottingMetrics(times, labels = [], preds = []) {
  const ts = (times || []).map(Number).filter(Number.isFinite);
  const labelIvs = (labels || []).map(intervalOf).filter(Boolean);
  const predIvs = (preds || []).map(intervalOf).filter(Boolean);
  let positives = 0, negatives = 0, predicted = 0, TP = 0, FP = 0, FN = 0, TN = 0;
  for (const t of ts) {
    const pos = covers(labelIvs, t);
    const pred = covers(predIvs, t);
    if (pos) positives += 1;
    else negatives += 1;
    if (pred) predicted += 1;
    if (pos && pred) TP += 1;
    else if (!pos && pred) FP += 1;
    else if (pos && !pred) FN += 1;
    else TN += 1;
  }
  const precision = ratio(TP, TP + FP);
  const recall = ratio(TP, TP + FN);
  const specificity = ratio(TN, TN + FP);
  return {
    total: ts.length,
    positives,
    negatives,
    predicted,
    TP, FP, FN, TN,
    precision,
    recall,
    specificity,
    uf1: ratio(2 * TP, 2 * TP + FP + FN),
    uar: (recall + specificity) / 2,
  };
}
