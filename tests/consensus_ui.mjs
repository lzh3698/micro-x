/**
 * tests/consensus_ui.mjs — 多源一致性与不确定标记浏览器回归（路线图批次 82 / 第八十四批）
 *
 * 验证（演示模式合成信号，不代表真实准确率）：
 *  - 事件对象带 consensus（schema/level/needsReview/weakened/factors/supports/conflicts/evidence）；合法等级；
 *    冲突/证据不足事件判读被弱化（confidence ≤ 0.49、confidenceLevel 为 low/insufficient、selectiveDecision=abstain、reading.consensusWeakened=true）；
 *  - 报告弹窗新增「多源一致性与不确定标记」区块（data-consensus/表格行/统计文案），切换英文即时重绘且无中文残留；
 *  - JSON 导出：events[].consensus（含离线精修后的 evidence）+ meta.consensusSummary（计数与事件重算一致）+ meta.config.consensus，
 *    meta.exportSelfCheck.ok === true，无 NaN；
 *  - 事件详情弹窗显示一致性 chip；
 *  - 无未捕获异常。
 */
import { launchBrowser } from './cdp.mjs';

const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail });
const { send, evaluate, waitFor, exceptions, consoleErrors, close } = await launchBrowser({ prefix: 'microx-consensus', windowSize: '1280,860' });
const BASE = 'http://localhost:8765/index.html';
const waitDemo = () => waitFor(`!!window.__MX && window.__MX.mode === 'demo' && window.__MX.running === true`, Boolean, 15000, 150);

try {
  // ---------- 1) 演示会话事件带 consensus + 弱化语义 ----------
  await send('Page.navigate', { url: `${BASE}?accept=1&demo=1` });
  await waitDemo();
  await waitFor(`window.__MX.events.some((e) => e.consensus && !e.artifact)`, Boolean, 20000, 200);
  const evInfo = await evaluate(`(() => {
    const s = window.__MX;
    const evs = s.events.filter((e) => !e.artifact);
    const levels = ['agree', 'partial', 'conflict', 'insufficient'];
    const bad = [];
    for (const e of evs) {
      const c = e.consensus;
      if (!c || c.schema !== 'microx-consensus' || !levels.includes(c.level) || typeof c.needsReview !== 'boolean' || typeof c.weakened !== 'boolean') { bad.push({ id: e.id, c }); continue; }
      if (!Array.isArray(c.factors) || !c.evidence || typeof c.evidence !== 'object') bad.push({ id: e.id, why: 'factors/evidence' });
      if (c.weakened) {
        const lv = e.reading && e.reading.confidenceLevel;
        if (!(e.confidence <= 0.4900001) || !['low', 'insufficient'].includes(lv) || (e.reading && e.reading.selectiveDecision !== 'abstain') || !(e.reading && e.reading.consensusWeakened === true)) bad.push({ id: e.id, why: 'weaken', conf: e.confidence, lv, sd: e.reading && e.reading.selectiveDecision });
      }
      if (!c.weakened && c.needsReview) bad.push({ id: e.id, why: 'inconsistent flags' });
    }
    const byLevel = { agree: 0, partial: 0, conflict: 0, insufficient: 0 };
    for (const e of evs) byLevel[e.consensus.level] += 1;
    return { n: evs.length, byLevel, bad, sample: evs.slice(-3).map((e) => ({ id: e.id, level: e.consensus.level, factors: e.consensus.factors, needsReview: e.consensus.needsReview, weakened: e.consensus.weakened, conf: e.confidence, lv: e.reading?.confidenceLevel, sd: e.reading?.selectiveDecision })) };
  })()`);
  check('演示事件均带合法 consensus（schema/level/needsReview/weakened/factors/evidence）；弱化事件 confidence≤0.49 且 confidenceLevel=low/insufficient、selectiveDecision=abstain、consensusWeakened=true；needsReview 与 weakened 一致',
    evInfo.n >= 1 && evInfo.bad.length === 0 && evInfo.sample.length >= 1,
    JSON.stringify(evInfo));

  // ---------- 2) 报告弹窗：多源一致性区块 + 中英即时重绘 ----------
  await evaluate(`(async () => { document.querySelector('#btnReport').click(); await new Promise((r) => setTimeout(r, 250)); return true; })()`);
  const zhSec = await evaluate(`(() => {
    const sec = document.querySelector('#reportBody [data-consensus="1"]');
    if (!sec) return null;
    const rows = [...sec.querySelectorAll('table[data-consensus-table] tbody tr')];
    return {
      title: sec.querySelector('h3')?.textContent?.trim() || '',
      text: sec.textContent || '',
      rows: rows.length,
      levels: rows.map((r) => r.getAttribute('data-consensus-level')),
      hasCaveat: /不代表真实准确率/.test(sec.textContent || ''),
    };
  })()`);
  const zhOk = zhSec && zhSec.title === '多源一致性与不确定标记' && zhSec.rows >= 1 && zhSec.rows <= 10
    && zhSec.levels.every((l) => ['agree', 'partial', 'conflict', 'insufficient'].includes(l))
    && new RegExp(`已评估 \\d+ 条事件：一致 \\d+ · 部分一致 \\d+ · 冲突 \\d+ · 证据不足 \\d+`).test(zhSec.text)
    && zhSec.hasCaveat;
  await evaluate(`(async () => { document.querySelector('#btnLang').click(); await new Promise((r) => setTimeout(r, 250)); return true; })()`);
  const enSec = await evaluate(`(() => {
    const sec = document.querySelector('#reportBody [data-consensus="1"]');
    if (!sec) return null;
    return { title: sec.querySelector('h3')?.textContent?.trim() || '', text: sec.textContent || '', hasChinese: /[\\u4e00-\\u9fff]/.test(sec.textContent || ''), rows: sec.querySelectorAll('table[data-consensus-table] tbody tr').length };
  })()`);
  await evaluate(`(async () => { document.querySelector('#btnLang').click(); await new Promise((r) => setTimeout(r, 200)); return true; })()`);
  const enOk = enSec && enSec.title === 'Multi-source Consensus & Uncertainty Flags' && enSec.rows >= 1
    && /Evaluated \d+ events: agree \d+ · partial \d+ · conflict \d+ · insufficient \d+/.test(enSec.text) && !enSec.hasChinese;
  check('报告弹窗 data-consensus 区块：中文标题/统计文案/1–10 行表格（等级合法）/免责声明；切换英文即时重绘为英文标题与统计且区块无中文残留',
    !!zhOk && !!enOk, JSON.stringify({ zhSec, enSec }));

  // ---------- 3) JSON 导出：events[].consensus + meta.consensusSummary + exportSelfCheck ----------
  const exp = await evaluate(`(async () => {
    const captured = [];
    const origCreate = URL.createObjectURL.bind(URL);
    const origClick = HTMLAnchorElement.prototype.click;
    URL.createObjectURL = (blob) => { captured.push(blob); return origCreate(blob); };
    HTMLAnchorElement.prototype.click = function () {};
    try {
      document.querySelector('#reportBody [data-export="json"]').click();
      await new Promise((r) => setTimeout(r, 250));
    } finally {
      URL.createObjectURL = origCreate;
      HTMLAnchorElement.prototype.click = origClick;
    }
    const texts = await Promise.all(captured.map((b) => b.text()));
    let json = null;
    try { json = JSON.parse(texts[0] || ''); } catch {}
    if (!json) return null;
    const levels = ['agree', 'partial', 'conflict', 'insufficient'];
    const evs = json.events || [];
    const counts = { agree: 0, partial: 0, conflict: 0, insufficient: 0 };
    let withConsensus = 0; let needsReview = 0; let weakened = 0; const factorCounts = {};
    let bad = 0;
    for (const e of evs) {
      const c = e.consensus;
      if (!c || !levels.includes(c.level) || typeof c.needsReview !== 'boolean' || typeof c.weakened !== 'boolean' || !Array.isArray(c.factors) || !c.evidence) { bad += 1; continue; }
      withConsensus += 1; counts[c.level] += 1;
      if (c.needsReview) needsReview += 1;
      if (c.weakened) weakened += 1;
      for (const f of c.factors) factorCounts[f] = (factorCounts[f] || 0) + 1;
    }
    return {
      selfCheck: json.meta?.exportSelfCheck,
      configConsensus: json.meta?.config?.consensus || null,
      summary: json.meta?.consensusSummary || null,
      events: evs.length, withConsensus, needsReview, weakened, counts, factorCounts, bad,
      refineSupport: evs.filter((e) => e.consensus?.evidence?.refine === 'support').length,
      refineOppose: evs.filter((e) => e.consensus?.evidence?.refine === 'oppose' && e.consensus?.factors?.includes('refine-removed')).length,
      jsonHasNaN: /NaN/.test(JSON.stringify(json.events.map((e) => e.consensus))),
      sample: evs.slice(-2).map((e) => e.consensus),
    };
  })()`);
  const sum = exp?.summary;
  const sumOk = sum && sum.schema === 'microx-consensus-summary' && sum.events === exp.events && sum.withConsensus === exp.withConsensus
    && ['agree', 'partial', 'conflict', 'insufficient'].every((k) => sum.byLevel[k] === exp.counts[k])
    && sum.needsReview === exp.needsReview && sum.weakened === exp.weakened
    && sum.factors.length === Object.keys(exp.factorCounts).length
    && sum.factors.every((f) => exp.factorCounts[f.factor] === f.count);
  check('JSON 导出：events[].consensus 全部合法（无 NaN）；meta.consensusSummary 与事件重算完全一致；meta.config.consensus 阈值；exportSelfCheck.ok；离线精修结果已参与（refine support/oppose 证据）',
    !!exp && exp.selfCheck && exp.selfCheck.ok === true && exp.bad === 0 && exp.withConsensus >= 1 && !exp.jsonHasNaN
    && exp.configConsensus && exp.configConsensus.hmmSupportMin === 0.55 && exp.configConsensus.weakenedConfidenceCap === 0.49
    && sumOk && (exp.refineSupport + exp.refineOppose >= 1),
    JSON.stringify({ exp: exp && { ...exp, sample: undefined }, sumOk }));

  // ---------- 4) 事件详情弹窗显示一致性 chip ----------
  const detail = await evaluate(`(async () => {
    const chip = document.querySelector('#eventList .event-chip');
    if (!chip) return { ok: false, why: 'no-event-chip' };
    chip.click();
    await new Promise((r) => setTimeout(r, 250));
    const dlg = document.querySelector('#eventDialog');
    const body = document.querySelector('#eventBody');
    const open = !!dlg && dlg.open === true && !!body;
    const text = body ? body.textContent || '' : '';
    const hasConsensusText = /(一致|部分一致|冲突|证据不足)/.test(text);
    const hasReview = /建议复核/.test(text);
    const ev = window.__MX.events.find((e) => !e.artifact && e.consensus);
    if (dlg && dlg.open) { const c = dlg.querySelector('.close-btn, button[data-close], .dialog-close'); if (c) c.click(); else dlg.close(); }
    return { ok: open, hasConsensusText, hasReview, len: text.length, evLevel: ev && ev.consensus.level, evNeeds: ev && ev.consensus.needsReview };
  })()`);
  check('事件详情弹窗显示多源一致性 chip（一致/部分一致/冲突/证据不足，需复核事件显示建议复核）',
    !!detail && detail.ok && detail.hasConsensusText && (detail.evNeeds ? detail.hasReview : true),
    JSON.stringify(detail));

  check('浏览器无未捕获异常且无 console 错误',
    exceptions.length === 0 && consoleErrors.length === 0,
    JSON.stringify({ exceptions: exceptions.slice(0, 3), consoleErrors: consoleErrors.slice(0, 3) }));
} catch (err) {
  check('consensus_ui 运行异常', false, String(err?.message || err));
} finally {
  try { await close(); } catch {}
}

console.log('\n===== 多源一致性与不确定标记浏览器回归（路线图批次 82） =====');
let pass = 0;
for (const c of checks) {
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : '  →  ' + c.detail}`);
  if (c.ok) pass += 1;
}
console.log(`\n结果：${pass}/${checks.length} ${pass === checks.length ? 'ALL PASS' : 'FAILED'}`);
process.exit(pass === checks.length ? 0 : 1);
