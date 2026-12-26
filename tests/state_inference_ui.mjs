/**
 * tests/state_inference_ui.mjs — P0-3 运行时后验推断灰度浏览器回归（?inference=1）
 *
 * 覆盖：
 *  1) ?inference=1 演示模式下 stateInference 可用（syntheticOnly/noAccuracyClaim/evidenceLevel、机制后验归一、
 *     4 维潜状态、演示用保形预测集、OOD 状态），UI 显示“后验·灰度演示”标签（title 注明 ?inference=1 与不参与主判读）；
 *  2) 演示事件带 stateInference 快照（statePosterior/predictionSet/oodStatus/syntheticOnly/noAccuracyClaim）；
 *  3) 报告弹窗含 data-state-inference 区块（4 行潜状态表/预测集/OOD/合成声明）；会话 JSON 导出 meta.stateInference
 *     enabled=true、latest 快照与事件 stateInference 合法且 exportSelfCheck.ok=true、无 NaN/Infinity；
 *  4) 默认不带 ?inference=1 时完全关闭：stateInference/inference 为空、标签隐藏、事件无快照、报告无区块、
 *     导出 meta.stateInference.enabled=false；
 *  5) 浏览器无未捕获异常/无 console 错误。
 * 说明：全部为合成演示信号与演示用合成保真校准（syntheticOnly=true）；不代表真实读心、真实准确率或覆盖保证。
 */
import { launchBrowser, sleep } from './cdp.mjs';

const BASE = 'http://localhost:8765/index.html';
const URL_ON = `${BASE}?accept=1&demo=1&inference=1&regress=1`;
const URL_OFF = `${BASE}?accept=1&demo=1&regress=1`;
const { send, evaluate, waitFor, exceptions, close } = await launchBrowser({ prefix: 'microx-state-inference-ui', url: URL_ON, windowSize: '1280,860' });

const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail });
const OOD_OK = ['in-distribution', 'ood', 'unavailable', 'insufficient'];
const READ_EXPORT = `(async () => {
  const captured = [];
  const origCreate = URL.createObjectURL.bind(URL);
  const origClick = HTMLAnchorElement.prototype.click;
  URL.createObjectURL = (blob) => { captured.push(blob); return origCreate(blob); };
  HTMLAnchorElement.prototype.click = function () {};
  try {
    document.querySelector('[data-export="json"]')?.click();
    await new Promise((r) => setTimeout(r, 350));
  } finally {
    URL.createObjectURL = origCreate;
    HTMLAnchorElement.prototype.click = origClick;
  }
  let text = '';
  try { text = await captured[0].text(); } catch {}
  let data = null;
  try { data = JSON.parse(text); } catch {}
  return { count: captured.length, text, data };
})()`;
const openReport = async () => {
  await evaluate(`document.querySelector('#btnReport')?.click()`);
  const ok = await waitFor(`document.querySelector('#reportDialog')?.open === true && document.querySelector('#reportBody')?.textContent.length > 200`, Boolean, 8000, 100);
  if (!ok) throw new Error('报告弹窗未打开');
  await sleep(200);
};

try {
  const ready = await waitFor(`window.__MX?.mode === 'demo' && window.__MX?.running === true && window.__MX_API?.now() > 1.2`, Boolean, 30000, 150);
  if (!ready) throw new Error('演示会话未就绪：' + JSON.stringify(await evaluate(`({ hasMX: !!window.__MX, mode: window.__MX?.mode, running: window.__MX?.running })`)));

  // 1) 等 stateInference 可用 + 至少 1 条带快照的事件（演示首次事件约 6s）
  const inferReady = await waitFor(`!!(window.__MX?.stateInference && window.__MX.stateInference.available === true)`, Boolean, 15000, 150);
  const evReady = await waitFor(`window.__MX?.events?.some((e) => e && e.stateInference && !e.artifact)`, Boolean, 30000, 200);
  await sleep(250);
  const info = await evaluate(`(() => {
    const s = window.__MX, o = s.stateInference;
    const ev = s.events.find((e) => e && e.stateInference && !e.artifact) || s.events.find((e) => e && e.stateInference) || null;
    const chip = document.querySelector('#inferChip');
    const post = o ? (o.mechanism && o.mechanism.posterior) || {} : {};
    const evsWithSnap = s.events.filter((e) => e && e.stateInference).length;
    return {
      hasState: !!o, available: o?.available === true, syntheticOnly: o?.syntheticOnly === true, noAccuracyClaim: o?.noAccuracyClaim === true,
      evidenceLevel: o?.evidenceLevel, step: o?.step || 0,
      map: o?.mechanism?.map || null, postSum: Object.values(post).reduce((a, b) => a + Number(b || 0), 0),
      latentKeys: o?.latent ? Object.keys(o.latent) : [],
      latentFinite: o?.latent ? Object.values(o.latent).every((d) => d && Number.isFinite(d.mean) && Number.isFinite(d.sd) && Array.isArray(d.ci95) && d.ci95.length === 2) : false,
      pred: o?.predictionSet ? { available: o.predictionSet.available === true, classes: o.predictionSet.classes, size: o.predictionSet.size, alpha: o.predictionSet.alpha, coverage: o.predictionSet.targetCoverage, syntheticOnly: o.predictionSet.syntheticOnly === true } : null,
      ood: o?.ood ? { available: !!o.ood.available, status: o.ood.status, alarm: !!o.ood.alarm, reasons: o.ood.reasons || [], referenceSamples: o.ood.referenceSamples ?? null, windowSamples: o.ood.windowSamples ?? null, syntheticOnly: o.ood.syntheticOnly === true } : null,
      chip: chip ? { hidden: chip.hidden, text: chip.textContent.trim(), title: chip.title || '' } : null,
      events: s.events.length, evsWithSnap,
      snap: ev && ev.stateInference ? {
        schema: ev.stateInference.schema, version: ev.stateInference.version,
        syntheticOnly: ev.stateInference.syntheticOnly === true, noAccuracyClaim: ev.stateInference.noAccuracyClaim === true,
        oodStatus: ev.stateInference.oodStatus, oodAlarm: ev.stateInference.oodAlarm === true,
        hasLatent: !!(ev.stateInference.statePosterior && ev.stateInference.statePosterior.latent && Object.keys(ev.stateInference.statePosterior.latent).length === 4),
        hasMech: !!(ev.stateInference.statePosterior && ev.stateInference.statePosterior.mechanism && Array.isArray(ev.stateInference.predictionSet?.classes)),
        predSynthetic: ev.stateInference.predictionSet?.syntheticOnly === true,
        hasCaveat: typeof ev.stateInference.caveat === 'string' && ev.stateInference.caveat.length > 20,
      } : null,
    };
  })()`);
  const okInfo = inferReady && evReady && info.hasState && info.available && info.syntheticOnly && info.noAccuracyClaim && info.evidenceLevel === 'synthetic_or_toolchain_only'
    && info.step > 0 && ['calm', 'engaged', 'stressed'].includes(info.map) && Math.abs(info.postSum - 1) < 1e-4
    && info.latentKeys.length === 4 && ['valence', 'arousal', 'load', 'engagement'].every((k) => info.latentKeys.includes(k)) && info.latentFinite
    && info.pred && info.pred.available === true && info.pred.classes.length >= 1 && info.pred.syntheticOnly === true && Number.isFinite(info.pred.alpha)
    && info.ood && OOD_OK.includes(info.ood.status) && info.ood.syntheticOnly === true
    && info.chip && info.chip.hidden === false && /后验/.test(info.chip.text) && /\?inference=1/.test(info.chip.title) && /不代表真实读心/.test(info.chip.title)
    && info.evsWithSnap >= 1 && info.snap && info.snap.syntheticOnly && info.snap.noAccuracyClaim && OOD_OK.includes(info.snap.oodStatus) && info.snap.hasLatent && info.snap.hasMech && info.snap.predSynthetic && info.snap.hasCaveat;
  check('?inference=1 灰度后验可用：stateInference 合成声明/机制后验/4 维潜状态/演示预测集/OOD、UI 标签“后验·灰度演示”可见且 title 注明不参与主判读；演示事件带合法 stateInference 快照', okInfo, JSON.stringify(info));

  // 2) 报告弹窗区块
  await openReport();
  const rep = await evaluate(`(() => {
    const r = document.querySelector('#reportBody [data-state-inference]');
    const text = r ? r.textContent : '';
    return {
      hasSection: !!r, oodStatus: r ? r.getAttribute('data-ood-status') : null,
      rows: r ? r.querySelectorAll('[data-infer-dim]').length : 0,
      hasTable: !!(r && r.querySelector('[data-infer-table]')),
      hasPred: !!(r && r.querySelector('[data-infer-prediction-set]')),
      hasTitle: /运行时后验推断/.test(text), hasSetText: /保形预测集/.test(text), hasCaveat: /不代表真实读心/.test(text), hasSyn: /syntheticOnly|合成/.test(text),
      bodyHasZhInference: /运行时后验推断/.test(document.querySelector('#reportBody')?.textContent || ''),
    };
  })()`);
  const okRep = rep.hasSection && OOD_OK.includes(rep.oodStatus) && rep.rows === 4 && rep.hasTable && rep.hasPred && rep.hasTitle && rep.hasSetText && rep.hasCaveat && rep.hasSyn;
  check('报告弹窗 data-state-inference 区块：标题/4 行潜状态表/预测集/OOD 状态/合成声明与 caveat 完整', okRep, JSON.stringify(rep));

  // 3) 会话 JSON 导出（ON）
  const onExport = await evaluate(READ_EXPORT);
  const dOn = onExport.data || {};
  const si = dOn.meta?.stateInference || {};
  const evsOn = Array.isArray(dOn.events) ? dOn.events : [];
  const snapOn = evsOn.filter((e) => e && e.stateInference).map((e) => e.stateInference);
  const offSnap = evsOn.slice(0, 6).map((e) => e.startSec);
  const okOnExport = onExport.count === 1 && onExport.text.length > 500 && !/:\s*(NaN|Infinity|-Infinity)\b/.test(onExport.text)
    && dOn.app === 'MICRO-X' && dOn.meta?.exportSelfCheck?.ok === true && (dOn.meta.exportSelfCheck.errors || []).length === 0
    && si.enabled === true && si.syntheticOnly === true && si.noAccuracyClaim === true && si.evidenceLevel === 'synthetic_or_toolchain_only'
    && si.latest && OOD_OK.includes(si.latest.oodStatus) && si.latest.syntheticOnly === true && si.latest.noAccuracyClaim === true
    && si.latest.predictionSet && si.latest.predictionSet.available === true && si.latest.predictionSet.syntheticOnly === true
    && si.latest.statePosterior && si.latest.statePosterior.latent && ['valence', 'arousal', 'load', 'engagement'].every((k) => si.latest.statePosterior.latent[k])
    && typeof si.caveat === 'string' && /不代表真实读心/.test(si.caveat)
    && snapOn.length >= 1 && snapOn.every((s) => s.syntheticOnly === true && s.noAccuracyClaim === true && OOD_OK.includes(s.oodStatus) && s.predictionSet && s.predictionSet.syntheticOnly === true && s.statePosterior && s.statePosterior.mechanism)
    && offSnap.length >= 1;
  check('会话 JSON 导出（?inference=1）：meta.stateInference enabled=true、latest 快照与 caveat、事件 stateInference 快照齐全；exportSelfCheck.ok=true、无 NaN/Infinity', okOnExport,
    JSON.stringify({ count: onExport.count, len: onExport.text.length, self: dOn.meta?.exportSelfCheck, si: { enabled: si.enabled, syn: si.syntheticOnly, latest: si.latest && { ood: si.latest.oodStatus, pred: si.latest.predictionSet?.available } }, snapN: snapOn.length, snap0: snapOn[0] }));

  // 4) 默认关闭（不带 ?inference=1）：重新加载页面
  await send('Page.navigate', { url: URL_OFF });
  const offReady = await waitFor(`window.__MX?.mode === 'demo' && window.__MX?.running === true && window.__MX_API?.now() > 1.5`, Boolean, 30000, 150);
  const offEv = await waitFor(`window.__MX?.events?.length >= 1`, Boolean, 30000, 200);
  await sleep(400);
  const off = await evaluate(`(() => {
    const s = window.__MX;
    const chip = document.querySelector('#inferChip');
    return {
      hasMX: !!s, running: s?.running === true, stateNull: s?.stateInference == null, engineNull: s?.inference == null,
      events: s?.events?.length || 0, evSnap: (s?.events || []).filter((e) => e && e.stateInference).length,
      chipHidden: chip ? chip.hidden === true : null,
      reportSection: !!document.querySelector('#reportBody [data-state-inference]'),
    };
  })()`);
  await openReport();
  const offRep = await evaluate(`(() => ({ section: !!document.querySelector('#reportBody [data-state-inference]'), hasText: /运行时后验推断/.test(document.querySelector('#reportBody')?.textContent || '') }))()`);
  const offExport = await evaluate(READ_EXPORT);
  const dOff = offExport.data || {};
  const offSi = dOff.meta?.stateInference || {};
  const evsOff = Array.isArray(dOff.events) ? dOff.events : [];
  const okOff = offReady && offEv && off.hasMX && off.running && off.stateNull && off.engineNull && off.events >= 1 && off.evSnap === 0 && off.chipHidden === true
    && offRep.section === false && offRep.hasText === false
    && offExport.count === 1 && !/:\s*(NaN|Infinity|-Infinity)\b/.test(offExport.text) && dOff.meta?.exportSelfCheck?.ok === true
    && offSi.enabled === false && offSi.syntheticOnly === true && offSi.noAccuracyClaim === true && (offSi.latest == null)
    && evsOff.every((e) => e.stateInference == null);
  check('默认不带 ?inference=1：stateInference/inference 为空、UI 标签隐藏、事件无快照、报告无区块、导出 meta.stateInference.enabled=false 且 exportSelfCheck.ok=true', okOff,
    JSON.stringify({ offReady, offEv, off, offRep, offSi, evSnapCount: evsOff.filter((e) => e && e.stateInference).length }));

  // 5) 无未捕获异常
  check('浏览器无未捕获异常', exceptions.length === 0, exceptions.join(' | '));
} catch (err) {
  check('灰度后验浏览器回归执行无异常', false, String(err?.stack || err));
} finally {
  try { close(); } catch {}
}

console.log('\n===== 运行时后验推断灰度浏览器回归（?inference=1，P0-3） =====');
let pass = 0;
for (const c of checks) {
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : '  →  ' + c.detail}`);
  if (c.ok) pass += 1;
}
console.log(`\n结果：${pass}/${checks.length} ${pass === checks.length ? 'ALL PASS' : 'FAILED'}`);
process.exit(pass === checks.length ? 0 : 1);
