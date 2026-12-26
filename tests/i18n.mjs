/**
 * tests/i18n.mjs — EXT-F-02：中英双语切换、报告/导出跟随语言与持久化（浏览器回归）
 *
 * 验证：
 *  - 点击语言按钮无需刷新即可切换静态标签（data-i18n / aria / title）与动态按钮文案；
 *  - 报告弹窗按当前语言渲染；弹窗打开时切换语言立即重绘；
 *  - 导出 JSON（meta.language/disclaimer/exportSelfCheck）、事件 CSV 表头与情绪名、精修事件 CSV 表头跟随语言；
 *  - 语言选择写入 localStorage，重载后保持；
 *  - 无未捕获异常。
 */
import { launchBrowser, sleep } from './cdp.mjs';

const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail });
const { send, evaluate, waitFor, exceptions, consoleErrors, close } = await launchBrowser({ prefix: 'microx-i18n', windowSize: '1280,860' });
const URL = 'http://localhost:8765/index.html?accept=1&demo=1&debug=1';

try {
  await send('Page.navigate', { url: URL });
  await waitFor(`!!window.__MX_API && window.__MX && window.__MX.mode === 'demo' && window.__MX.running === true`, Boolean, 20000, 150);

  // ---------- 1) 默认中文 ----------
  const zh = await evaluate(`(() => {
    const q = (s) => document.querySelector(s);
    return {
      lang: document.documentElement.lang,
      title: document.title,
      btnReport: q('#btnReport').textContent.trim(),
      btnStart: q('#btnStart').textContent.trim(),
      readoutHead: q('.readout .card-head h2').textContent.trim(),
      consentTitle: q('#consentDialog h2').textContent.trim(),
      stored: localStorage.getItem('microx_lang'),
    };
  })()`);
  check('默认中文界面：声明语言/标题/静态与动态按钮文案为中文',
    zh.lang === 'zh-CN' && zh.title.includes('微表情实时分析仪') && zh.btnReport === '生成报告'
    && zh.btnStart === '结束分析' && zh.readoutHead === '心理活动解读' && zh.consentTitle === '使用前请确认' && zh.stored === 'zh',
    JSON.stringify(zh));

  // ---------- 2) 点击 EN 切换（无刷新） ----------
  const switched = await evaluate(`(() => {
    window.__mxNoReloadMarker = 12345;
    document.querySelector('#btnLang').click();
    const q = (s) => document.querySelector(s);
    const radio = q('#radar');
    return {
      marker: window.__mxNoReloadMarker,
      lang: document.documentElement.lang,
      title: document.title,
      stored: localStorage.getItem('microx_lang'),
      btnReport: q('#btnReport').textContent.trim(),
      btnStart: q('#btnStart').textContent.trim(),
      btnDemo: q('#btnDemo').textContent.trim(),
      btnReset: q('#btnReset').textContent.trim(),
      btnLangText: q('#btnLang').textContent.trim(),
      readoutHead: q('.readout .card-head h2').textContent.trim(),
      metricFace: q('.metrics .metric:nth-child(2) span').textContent.trim(),
      preset: q('#presetSelect option[value="balanced"]').textContent.trim(),
      surfaceLabel: q('.surface-row .label').textContent.trim(),
      hudLeak: q('.hud-item span').textContent.trim(),
      calibSkip: q('#btnSkipCalib').textContent.trim(),
      readoutDisclaimer: q('.readout .disclaimer').textContent.trim(),
      radarAria: radio.getAttribute('aria-label'),
      langTitle: q('#btnLang').getAttribute('title'),
      consentTitle: q('#consentDialog h2').textContent.trim(),
      consentAccept: q('#btnConsentAccept').textContent.trim(),
      consentP1Tag: q('#consentDialog .help-note b')?.textContent.trim(),
      auName: q('.au-item[data-au="AU12"] .au-name')?.textContent.trim(),
      emoName: q('#emotionList .emo-row .name')?.textContent.trim(),
      helpTitle: q('#helpDialog .help-body > h2')?.textContent.trim(),
      helpHeads: [...document.querySelectorAll('#helpDialog .help-body > h2')].map((h) => h.textContent.trim()),
      helpFirstLiB: q('#helpDialog .help-list li b')?.textContent.trim(),
      helpSummary: q('#helpDialog summary')?.textContent.trim(),
      helpSelfTest: q('#btnSelfTest')?.textContent.trim(),
      helpReadMore: q('#helpDialog .help-body > p.help-note[data-i18n-html="help.readMoreHtml"]')?.textContent.trim() || '',
      helpShortcuts: q('#helpDialog .help-foot')?.textContent.trim() || '',
      helpWithdraw: q('#btnConsentWithdraw')?.textContent.trim(),
      helpWithdrawTitle: q('#btnConsentWithdraw')?.getAttribute('title') || '',
      closeAria: q('#helpDialog .dialog-close-form button')?.getAttribute('aria-label'),
      newProfilePh: q('#newProfileName')?.getAttribute('placeholder'),
      sessionPh: q('#sessionName')?.getAttribute('placeholder'),
      temporalRule: q('#temporalSelect option[value="rule"]')?.textContent.trim(),
      onboardTitle: q('#onboardDialog h2')?.textContent.trim(),
      onboardFirstLiB: q('#onboardDialog .help-list li b')?.textContent.trim(),
      onboardRetry: q('#btnOnboardRetry')?.textContent.trim(),
      onboardDemo: q('#btnOnboardDemo')?.textContent.trim(),
      kioskTitle: q('#kioskAttract h2')?.textContent.trim(),
      kioskStart: q('#kioskStart')?.textContent.trim(),
      kioskAria: q('#kioskAttract')?.getAttribute('aria-label'),
      probeStep: q('#probeStep')?.textContent.trim(),
      probeTitle: q('#probeTitle')?.textContent.trim(),
      probePrompt: q('#probePrompt')?.textContent.trim(),
      probeHint: q('#probeHint')?.textContent.trim(),
      probeEnd: q('#btnProbeStop')?.textContent.trim(),
      probeSkip: q('#btnProbeNext')?.textContent.trim(),
      probeSeconds: q('#probeOverlay .probe-ring span')?.textContent.trim(),
      radarLabel: q('#radar')?.getAttribute('aria-label'),
    };
  })()`);
  check('点击语言按钮无需刷新即可切换为英文（DOM 静态标签 + 动态按钮 + aria/title 同步）',
    switched.marker === 12345 && switched.lang === 'en' && switched.stored === 'en'
    && switched.title.includes('Real-time Micro-Expression Analyzer')
    && switched.btnReport === 'Report' && switched.btnStart === 'Stop Analysis' && switched.btnDemo === 'Exit Demo'
    && switched.btnReset === 'Reset Session' && switched.btnLangText === '中文'
    && switched.readoutHead === 'Psychological Readout' && switched.metricFace === 'FACE LOCK'
    && switched.preset === 'Balanced (1.00×)' && switched.surfaceLabel === 'Surface Expression'
    && switched.hudLeak === 'Emotional Leak' && switched.calibSkip === 'Skip Calibration, Use Adaptive Baseline'
    && switched.readoutDisclaimer.startsWith('Statistical inference from facial action units')
    && switched.radarAria.startsWith('Emotion radar chart') && switched.langTitle.startsWith('Switch interface language')
    && switched.consentTitle === 'Before You Start' && switched.consentAccept === 'I Understand and Agree'
    && switched.consentP1Tag === 'probabilistic behavioral cues'
    && switched.auName === 'Lip Corner Puller' && /Joy/.test(switched.emoName || ''),
    JSON.stringify(switched));

  // ---------- 2b) 第四十六批：静态控件 title/aria/文案与动态 toast 补全（英文） ----------
  const staticEn = await evaluate(`(() => {
    const q = (s) => document.querySelector(s);
    const out = {
      brand: q('.brand-text p [data-i18n="brand.subtitle"]')?.textContent.trim() || '',
      stageTitle: q('.stage .card-head h2 [data-i18n="stage.title"]')?.textContent.trim() || '',
      btnHelpTitle: q('#btnHelp')?.title || '',
      btnHelpAria: q('#btnHelp')?.getAttribute('aria-label') || '',
      btnA11yTitle: q('#btnA11y')?.title || '',
      btnA11yAria: q('#btnA11y')?.getAttribute('aria-label') || '',
      gazeTitle: q('#btnGazeCalib')?.title || '',
      flipBtn: q('#btnFlipCam')?.textContent.trim() || '',
      flipTitle: q('#btnFlipCam')?.title || '',
      mirrorTitle: q('#btnMirror')?.title || '',
      snapTitle: q('#btnSnap')?.title || '',
      panicTitle: q('#btnPanic')?.title || '',
      clipBadge: q('#clipBadge')?.textContent.trim() || '',
      gazeHint: q('#gazeHint')?.textContent.trim() || '',
      hudTitle: q('.hud-item:nth-child(3)')?.title || '',
      confTitle: q('#confTag')?.title || '',
      multiAria: q('#multiFaceList')?.getAttribute('aria-label') || '',
      langTitle: q('#btnLang')?.title || '',
      camTag: q('#camTag')?.textContent.trim() || '',
      auTitle: q('.au-item[data-au="AU12"]')?.title || '',
      calibSamples: q('#calibSamples')?.textContent.trim() || '',
    };
    out.zhLeft = Object.entries(out).filter(([, v]) => /[\\u4e00-\\u9fff]/.test(v)).map(([k]) => k);
    return out;
  })()`);
  check('英文静态控件与提示（补全）：品牌/画面标题/帮助/无障碍/视线/翻转/镜像截取/紧急清除/片段徽标/一致性说明/置信度 title/多人脸 aria/AU title 均为英文且无中文',
    staticEn.brand === 'Real-time Micro-Expression Analyzer' && staticEn.stageTitle === 'Live View'
    && staticEn.btnHelpTitle === 'User guide and boundary statement' && staticEn.btnHelpAria === 'User guide'
    && /^Display mode:/.test(staticEn.btnA11yTitle) && staticEn.btnA11yAria === 'Switch large-text and high-contrast modes'
    && /^5-point gaze calibration/.test(staticEn.gazeTitle)
    && staticEn.flipBtn === 'Flip Cam' && staticEn.flipTitle === 'Switch front/rear camera (mobile)'
    && staticEn.mirrorTitle === 'Mirror the image (M)' && staticEn.snapTitle === 'Save the current frame (S)'
    && /^Emergency clear/.test(staticEn.panicTitle) && /^● Local clip recording/.test(staticEn.clipBadge)
    && staticEn.gazeHint === 'Look at the dots on screen in order'
    && /^Instant congruence:/.test(staticEn.hudTitle) && /^Evidence sufficiency:/.test(staticEn.confTitle)
    && staticEn.multiAria === 'Multi-face track list'
    && staticEn.langTitle === 'Switch interface language (Chinese / English)'
    && staticEn.camTag === 'Synthetic signal' && staticEn.auTitle === 'AU12 · Lip Corner Puller'
    && staticEn.calibSamples === 'Waiting for a clear face…' && staticEn.zhLeft.length === 0,
    JSON.stringify(staticEn));

  const dynamicToastEn = await evaluate(`(() => {
    const q = (s) => document.querySelector(s);
    const toasts = [];
    q('#btnA11y').click(); toasts.push(q('#toast').textContent.trim());
    q('#btnA11y').click(); toasts.push(q('#toast').textContent.trim());
    q('#btnA11y').click(); toasts.push(q('#toast').textContent.trim());
    const sel = q('#presetSelect');
    sel.value = 'high'; sel.dispatchEvent(new Event('change', { bubbles: true })); toasts.push(q('#toast').textContent.trim());
    sel.value = 'balanced'; sel.dispatchEvent(new Event('change', { bubbles: true }));
    return { toasts, a11y: document.documentElement.dataset.a11y || '', sens: q('#sensVal')?.textContent.trim() || '', preset: sel.value, zhLeft: toasts.filter((t) => /[\\u4e00-\\u9fff]/.test(t)) };
  })()`);
  check('英文动态提示（toast）：无障碍模式循环与预设切换提示为英文，循环后恢复标准模式/预设',
    dynamicToastEn.toasts[0] === 'Display mode: Large text' && dynamicToastEn.toasts[1] === 'Display mode: High contrast'
    && dynamicToastEn.toasts[2] === 'Display mode: Standard'
    && dynamicToastEn.toasts[3] === 'Preset switched: High sensitivity (1.50×)'
    && dynamicToastEn.a11y === '' && dynamicToastEn.sens === '1.00×' && dynamicToastEn.preset === 'balanced'
    && dynamicToastEn.zhLeft.length === 0,
    JSON.stringify(dynamicToastEn));

  const demoWatermark = await evaluate(`(async () => {
    const orig = CanvasRenderingContext2D.prototype.fillText;
    const seen = [];
    CanvasRenderingContext2D.prototype.fillText = function (t, ...rest) {
      seen.push(String(t));
      return orig.call(this, t, ...rest);
    };
    try { await new Promise((r) => setTimeout(r, 260)); }
    finally { CanvasRenderingContext2D.prototype.fillText = orig; }
    return {
      count: seen.length,
      hasEn: seen.includes('SYNTHETIC SIGNAL · DEMO MODE'),
      hasZh: seen.some((t) => /[\\u4e00-\\u9fff]/.test(t)),
      sample: seen.filter((t) => t.includes('SYNTHETIC')).slice(0, 3),
    };
  })()`);
  check('英文演示画布水印：fillText 输出 SYNTHETIC SIGNAL · DEMO MODE，不再含中文（演示渲染跟随语言）',
    demoWatermark.count > 0 && demoWatermark.hasEn && demoWatermark.hasZh === false,
    JSON.stringify(demoWatermark));

  check('帮助面板/首次向导/展台吸引屏静态文案与占位符/aria/title 随语言切换为英文',
    switched.helpTitle === 'How to Use' && switched.helpHeads.includes('Using a Phone as Camera') && switched.helpHeads.includes('Interpretation Limits')
    && switched.helpFirstLiB === 'Start the camera' && /^Local Data & Profiles/.test(switched.helpSummary || '')
    && switched.helpSelfTest === 'Run Self-Test' && /Further reading:.*Model Card/.test(switched.helpReadMore)
    && switched.helpShortcuts.startsWith('Shortcuts:') && switched.helpWithdraw === 'Withdraw Consent'
    && switched.helpWithdrawTitle.startsWith('Withdraw consent:') && switched.closeAria === 'Close'
    && switched.newProfilePh === 'New profile name' && switched.sessionPh === 'Session name (optional)'
    && switched.temporalRule === 'Rule (default)'
    && switched.onboardTitle === 'First-Time Guide' && switched.onboardFirstLiB === 'Start the camera'
    && switched.onboardRetry === 'Try Starting Camera Again' && switched.onboardDemo === 'Use Demo Mode'
    && switched.kioskTitle === 'MICRO-X Real-time Micro-Expression Demo' && switched.kioskStart === 'Start Demo Now'
    && switched.kioskAria === 'MICRO-X Kiosk Demo'
    && switched.probeStep === 'Segment 1 / 4' && switched.probeTitle === 'Natural Baseline'
    && switched.probePrompt === 'Relax and chat briefly about what you did today.'
    && switched.probeHint === 'Try to stay natural; do not deliberately control your expression'
    && switched.probeEnd === 'End' && switched.probeSkip === 'Skip Segment' && switched.probeSeconds === 's',
    JSON.stringify({ helpTitle: switched.helpTitle, helpHeads: switched.helpHeads, helpSummary: switched.helpSummary, helpSelfTest: switched.helpSelfTest, helpShortcuts: switched.helpShortcuts, onboardTitle: switched.onboardTitle, onboardRetry: switched.onboardRetry, kioskTitle: switched.kioskTitle, kioskStart: switched.kioskStart, closeAria: switched.closeAria, newProfilePh: switched.newProfilePh, temporalRule: switched.temporalRule, probeStep: switched.probeStep, probeTitle: switched.probeTitle, probeEnd: switched.probeEnd, probeSkip: switched.probeSkip, probeSeconds: switched.probeSeconds }));

  // ---------- 3) 等待演示事件产生后打开英文报告 ----------
  const hasEvents = await waitFor(`window.__MX.events.length > 0 && window.__MX.stats.events > 0`, Boolean, 12000, 150);
  if (!hasEvents) throw new Error('演示模式未在超时内产生事件');
  // EXT-F-02：判读叙事（buildReading）与置信分档/叙述在英文界面下应为英文
  await waitFor(`(() => { const r = window.__MX.reading; const t = document.querySelector('#narrative').textContent; return !!(r && t.includes('hypothesis based on limited facial movement cues') && !t.includes('以下只是基于有限面部动作线索')); })()`, Boolean, 8000, 120);
  const readingEn = await evaluate(`(() => {
    const s = window.__MX, r = s.reading;
    const EN_TITLES = ['Smile With Eye Involvement (Spontaneous-Smile Cue)', 'Smile With Low Eye Involvement (Social-Smile Cue)', 'Suppressed-Anger Cue (Anger vs Restraint)', 'Visible-Anger Cue', 'Contempt Cue (Asymmetric Mouth)', 'Disgust Cue (Nose Wrinkle)', 'Alert-Vigilance Cue', 'Sadness Cue (Inner Brow Raise + Mouth Corner Lowering)', 'Surprise-and-Reappraisal Cue', 'Worry-and-Weighing Cue', 'Surface–Inner Mismatch Cue', 'Restraint-Under-Pressure Cue', 'Emotionally Steady', 'Mild Movement Fluctuation'];
    return {
      title: r && r.title,
      titleEnglish: !!(r && EN_TITLES.includes(r.title)),
      confLabel: r && r.confidenceLabel,
      bodyHead: r && r.body.slice(0, 70),
      narrative: document.querySelector('#narrative').textContent,
      confTag: document.querySelector('#confTag').textContent.trim(),
      innerEmo: document.querySelector('#innerEmo').textContent.trim(),
      hasChineseInNarrative: /[\\u4e00-\\u9fff]/.test(document.querySelector('#narrative').textContent || ''),
      hasChineseInConfTag: /[\\u4e00-\\u9fff]/.test(document.querySelector('#confTag').textContent || ''),
    };
  })()`);
  check('英文判读叙事：buildReading 标题/正文/建议与置信分档为英文，narrative/confTag/innerEmo 无中文残留',
    readingEn.titleEnglish === true && !/[\u4e00-\u9fff]/.test(readingEn.title || '')
    && /hypothesis based on limited facial movement/.test(readingEn.bodyHead || '')
    && !readingEn.hasChineseInNarrative && !readingEn.hasChineseInConfTag && readingEn.confTag.length > 3
    && /^[A-Za-z]/.test(readingEn.confLabel || '') && !/[\u4e00-\u9fff]/.test(readingEn.innerEmo || ''),
    JSON.stringify(readingEn));

  // 事件详情弹窗（英文）：点击事件卡片打开，检查框架文案/标注按钮/占位符/辅助提示为英文
  const eventEn = await evaluate(`(async () => {
    const chip = document.querySelector('#eventList .event-chip');
    if (!chip) return { opened: false, reason: 'no-chip' };
    chip.click();
    await new Promise((r) => setTimeout(r, 120));
    const body = document.querySelector('#eventBody');
    const text = body.textContent || '';
    const heads = [...body.querySelectorAll('h3')].map((h) => h.textContent.trim());
    const annBtns = [...body.querySelectorAll('[data-ann]')].map((b) => b.textContent.trim());
    const note = body.querySelector('.ann-note');
    const out = {
      opened: document.querySelector('#eventDialog')?.open === true,
      heads,
      annBtns,
      notePlaceholder: note?.getAttribute('placeholder') || '',
      hasPeakActivation: text.includes('Peak activation'),
      hasMaskingIndex: text.includes('Event masking index') || text.includes('Event masking index'),
      hasAnnotationLabel: text.includes('Event annotation:'),
      hasCaveat: text.includes('A single micro-expression only shows'),
      hasZh: ['AU 组合 · ACTION UNITS', '情绪原型匹配', '事件标注：', '行为倾向', '判读'].filter((h) => text.includes(h)),
    };
    document.querySelector('#eventDialog')?.close();
    return out;
  })()`);
  check('英文事件详情弹窗：标题/面板/标注按钮/备注占位符/辅助提示为英文且无中文框架文案',
    eventEn.opened === true && eventEn.heads.includes('AU Combination · ACTION UNITS') && eventEn.heads.includes('Emotion Prototype Match') && eventEn.heads.includes('Reading')
    && eventEn.annBtns.join(',') === 'True,False,Unsure' && /Note \(optional, stored locally\)/.test(eventEn.notePlaceholder || '')
    && eventEn.hasPeakActivation && eventEn.hasMaskingIndex && eventEn.hasAnnotationLabel && eventEn.hasCaveat
    && eventEn.hasZh.length === 0,
    JSON.stringify(eventEn));

  const chipEn = await evaluate(`(() => {
    const chip = document.querySelector('#eventList .event-chip');
    const pk = chip?.querySelector('.ev-peak');
    return {
      peak: pk?.textContent.trim() || '',
      hasZh: /[\\u4e00-\\u9fff]/.test(pk?.textContent || ''),
      auTitle: document.querySelector('.au-item[data-au="AU4"]')?.title || '',
      auTitleZh: /[\\u4e00-\\u9fff]/.test(document.querySelector('.au-item[data-au="AU4"]')?.title || ''),
    };
  })()`);
  check('英文事件卡片与 AU 提示：峰值标签为 Peak 数字、AU title 仅英文且无中文',
    /^Peak \d+$/.test(chipEn.peak) && chipEn.hasZh === false && chipEn.auTitle === 'AU4 · Brow Lowerer' && chipEn.auTitleZh === false,
    JSON.stringify(chipEn));

  // 引导观察（英文）：启动后跳过各段直到结果弹窗打开，检查运行时提示与结果面板为英文
  await evaluate(`document.querySelector('#btnProbe').click()`);
  const probeStarted = await waitFor(`window.__MX.probe && window.__MX.probe.active === true && document.querySelector('#probeOverlay').hidden === false`, Boolean, 3000, 80);
  const probeRunEn = await evaluate(`(async () => {
    const q = (s) => document.querySelector(s);
    const first = { step: q('#probeStep')?.textContent.trim(), title: q('#probeTitle')?.textContent.trim(), prompt: q('#probePrompt')?.textContent.trim(), hint: q('#probeHint')?.textContent.trim() };
    for (let i = 0; i < 4; i++) {
      q('#btnProbeNext')?.click();
      await new Promise((r) => setTimeout(r, 650));
    }
    await new Promise((r) => setTimeout(r, 250));
    const body = q('#probeBody');
    const text = body?.textContent || '';
    const out = {
      first,
      dialogOpen: q('#probeDialog')?.open === true,
      headings: [...(body?.querySelectorAll('h2,h3') || [])].map((h) => h.textContent.trim()),
      buttons: [...(body?.querySelectorAll('button') || [])].map((b) => b.textContent.trim()),
      hasRunAgain: text.includes('Guided Probe Results') && text.includes('Changes Relative to the Natural Baseline') && text.includes('Observations (Conservative)'),
      hasSkippedNote: text.includes('No valid natural baseline'),
      hasFooter: text.includes('not mind-reading'),
      zhLeft: ['引导观察结果', '相对自然基线的变化', '观察结论（保守）', '再来一次', '没有有效的自然基线'].filter((h) => text.includes(h)),
    };
    q('#probeDialog')?.close();
    return out;
  })()`);
  check('英文引导观察：开始提示（Segment 1 / 4、Natural Baseline）与结果弹窗标题/说明/按钮/建议均为英文',
    probeStarted === true && probeRunEn.first.step === 'Segment 1 / 4' && probeRunEn.first.title === 'Natural Baseline'
    && /^Recall|^Relax|chat briefly/.test(probeRunEn.first.prompt || '') && /No need to control your expression/.test(probeRunEn.first.hint || '')
    && probeRunEn.dialogOpen === true && probeRunEn.headings.includes('Guided Probe Results') && probeRunEn.headings.includes('Observations (Conservative)')
    && probeRunEn.buttons.includes('Run Again') && probeRunEn.buttons.includes('Close')
    && probeRunEn.hasRunAgain && probeRunEn.hasSkippedNote && probeRunEn.hasFooter && probeRunEn.zhLeft.length === 0,
    JSON.stringify(probeRunEn));

  // 审核工作台（英文）：标题/搜索占位/筛选排序/批量与导出按钮/空选提示/行标注按钮与备注占位符均为英文
  const reviewEn = await evaluate(`(async () => {
    const q = (s) => document.querySelector(s);
    q('#btnReview').click();
    await new Promise((r) => setTimeout(r, 120));
    const body = q('#reviewBody');
    const out = {
      open: q('#reviewDialog')?.open === true,
      title: body.querySelector('h2')?.textContent.trim() || '',
      searchPh: body.querySelector('#reviewSearch')?.getAttribute('placeholder') || '',
      filters: [...body.querySelectorAll('#reviewFilter option')].map((o) => o.textContent.trim()),
      sorts: [...body.querySelectorAll('#reviewSort option')].map((o) => o.textContent.trim()),
      batchBtns: [...body.querySelectorAll('[data-batch]')].map((b) => b.textContent.trim()),
      exportBtns: [...body.querySelectorAll('[data-review-action]')].map((b) => b.textContent.trim()),
      selectAll: body.querySelector('.review-batch label')?.textContent.trim() || '',
      rowCount: body.querySelectorAll('.review-row').length,
    };
    body.querySelector('[data-batch="true"]').click();
    await new Promise((r) => setTimeout(r, 60));
    out.emptyBatchToast = q('#toast')?.textContent.trim() || '';
    const all = body.querySelector('#reviewAll');
    all.checked = true;
    all.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 60));
    body.querySelector('[data-batch="true"]').click();
    await new Promise((r) => setTimeout(r, 80));
    out.rowBtnLabels = [...body.querySelectorAll('.review-row:first-child [data-set-label]')].map((b) => b.textContent.trim());
    out.rowActive = body.querySelector('.review-row:first-child [data-set-label].is-on')?.textContent.trim() || '';
    out.notePh = body.querySelector('.review-row .review-note')?.getAttribute('placeholder') || '';
    out.checkAria = body.querySelector('.review-row [data-review-check]')?.getAttribute('aria-label') || '';
    out.countAfter = body.querySelector('#reviewCount')?.textContent.trim() || '';
    const note = body.querySelector('.review-row .review-note');
    note.value = 'review-en-note';
    note.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 60));
    out.meta = body.querySelector('.review-row .review-meta')?.textContent.trim() || '';
    out.zhLeft = ['事件审核工作台', '全选当前列表', '批量：真', '导出评估集 CSV', '备注'].filter((t) => body.textContent.includes(t));
    return out;
  })()`);
  check('英文审核工作台：标题/搜索占位/筛选排序/批量与导出按钮/空选提示/行标注按钮与备注占位符均为英文',
    reviewEn.open === true && reviewEn.title === 'Event Review Workbench'
    && reviewEn.searchPh === 'Search emotion / AU / note / type…'
    && reviewEn.filters.includes('All events') && reviewEn.filters.includes('Label: Unsure') && reviewEn.sorts.includes('Peak: high → low')
    && reviewEn.batchBtns.includes('Batch: True') && reviewEn.batchBtns.includes('Batch: Clear labels')
    && reviewEn.exportBtns.join(',') === 'Export Evaluation CSV,Export Evaluation JSON'
    && reviewEn.selectAll === 'Select all in current list' && reviewEn.rowCount > 0
    && reviewEn.emptyBatchToast.startsWith('Select events to batch-label first')
    && reviewEn.rowBtnLabels.join(',') === 'True,False,Unsure' && reviewEn.rowActive === 'True'
    && reviewEn.notePh === 'Note' && /^Select event \d+$/.test(reviewEn.checkAria)
    && /^Showing \d+\/\d+ · \d+ labeled$/.test(reviewEn.countAfter)
    && / · (Micro|Subtle|Macro) · /.test(reviewEn.meta) && reviewEn.meta.includes(' · Peak ')
    && reviewEn.zhLeft.length === 0,
    JSON.stringify(reviewEn));

  // 导出标注集 JSON（英文）：language=en、note 英文、保留 emotionKey 与英文情绪名，toast 英文
  const annEn = await evaluate(`(async () => {
    const captured = [];
    const origCreate = URL.createObjectURL.bind(URL);
    const origClick = HTMLAnchorElement.prototype.click;
    URL.createObjectURL = (blob) => { captured.push(blob); return origCreate(blob); };
    HTMLAnchorElement.prototype.click = function () {};
    try {
      document.querySelector('#reviewBody [data-review-action="export-json"]').click();
      await new Promise((r) => setTimeout(r, 200));
    } finally {
      URL.createObjectURL = origCreate;
      HTMLAnchorElement.prototype.click = origClick;
    }
    let json = null;
    try { json = JSON.parse(await captured[0].text()); } catch {}
    const toastText = document.querySelector('#toast')?.textContent.trim() || '';
    document.querySelector('#reviewDialog')?.close();
    return {
      count: captured.length, toastText,
      language: json?.language || null,
      note: json?.note || '',
      events: json?.events?.length || 0,
      hasEmotionKey: !!json?.events?.every((e) => e.emotionKey === null || typeof e.emotionKey === 'string'),
      hasEnglishEmotion: !!json?.events?.every((e) => e.emotion === null || !/[\\u4e00-\\u9fff]/.test(e.emotion)),
      hasNote: !!json?.events?.some((e) => e.annotation?.note === 'review-en-note' && e.annotation?.label === 'true'),
    };
  })()`);
  check('英文导出标注集 JSON：language=en、note 英文、保留 emotionKey 与英文情绪名，toast 英文',
    annEn.count === 1 && annEn.language === 'en' && /for evaluation\/review only/.test(annEn.note)
    && annEn.events > 0 && annEn.hasEmotionKey && annEn.hasEnglishEmotion && annEn.hasNote
    && /^Exported \d+ annotated events \(JSON\)$/.test(annEn.toastText),
    JSON.stringify(annEn));

  const annCsvEn = await evaluate(`(async () => {
    const captured = [];
    const origCreate = URL.createObjectURL.bind(URL);
    const origClick = HTMLAnchorElement.prototype.click;
    URL.createObjectURL = (blob) => { captured.push(blob); return origCreate(blob); };
    HTMLAnchorElement.prototype.click = function () {};
    try {
      document.querySelector('#btnExportAnnotations').click();
      await new Promise((r) => setTimeout(r, 200));
    } finally {
      URL.createObjectURL = origCreate;
      HTMLAnchorElement.prototype.click = origClick;
    }
    let text = '';
    try { text = (await captured[0].text()).replace(/^\\uFEFF/, ''); } catch {}
    const lines = text.split('\\r\\n');
    return {
      count: captured.length, header: lines[0] || '', row: lines[1] || '',
      toast: document.querySelector('#toast')?.textContent.trim() || '',
      rowHasNote: (lines[1] || '').includes('review-en-note'),
      zhInCsv: /[\\u4e00-\\u9fff]/.test(text),
    };
  })()`);
  check('英文标注集 CSV：表头全英文（Event ID/Time/Peak/Annotation…）、行内标注与英文备注、toast 英文且无中文',
    annCsvEn.count === 1
    && annCsvEn.header === '"Event ID","Time (s)","Type","Dominant Emotion","Peak","Artifact","Annotation","Note","Annotated At"'
    && annCsvEn.row.includes('"true"') && annCsvEn.rowHasNote
    && /^Exported \d+ annotated events$/.test(annCsvEn.toast) && annCsvEn.zhInCsv === false,
    JSON.stringify(annCsvEn));

  const selfTestEn = await evaluate(`(async () => {
    document.querySelector('#btnSelfTest').click();
    await new Promise((r) => setTimeout(r, 150));
    const t = document.querySelector('#selfTestOut')?.textContent || '';
    return {
      hasEnHead: t.includes('[Algorithm self-test]'), hasEnResult: t.includes('Result'),
      hasEnPass: t.includes('Detection pipeline works') || t.includes('Check thresholds or model'),
      zhLeft: ['[算法自检]', '漏检', '检出', '结论', '误报'].filter((x) => t.includes(x)),
      textHead: t.split('\\n').slice(0, 3).join(' | '),
    };
  })()`);
  check('英文算法自检：点击自检按钮输出英文诊断行（Algorithm self-test / Result），不再出现中文自检文案',
    selfTestEn.hasEnHead && selfTestEn.hasEnResult && selfTestEn.hasEnPass && selfTestEn.zhLeft.length === 0,
    JSON.stringify(selfTestEn));

  await evaluate(`document.querySelector('#btnReport').click()`);
  await waitFor(`document.querySelector('#reportDialog')?.open === true && document.querySelector('#reportBody').textContent.length > 200`, Boolean, 4000, 100);
  const reportEn = await evaluate(`(() => {
    const body = document.querySelector('#reportBody');
    const text = body.textContent || '';
    const heads = [...body.querySelectorAll('h3')].map((h) => h.textContent.trim());
    const buttons = [...body.querySelectorAll('[data-export]')].map((b) => b.textContent.trim());
    return {
      open: document.querySelector('#reportDialog').open,
      title: body.querySelector('h2')?.textContent.trim() || '',
      text,
      heads, buttons,
      hasZhHeadings: ['情绪分布', '事件明细（仅显示最近 10 条）', '数据质量', '个体校准与检测阈值', '两遍式回溯精修（离线）', '指标概览'].filter((h) => heads.includes(h)),
      hasZhButtons: buttons.filter((b) => /导出|打印/.test(b)),
      disclaimer: body.querySelector('.report-note:last-of-type')?.textContent.trim() || '',
    };
  })()`);
  check('英文报告弹窗：标题/全部区块标题/导出按钮/免责声明为英文，且无中文区块标题或按钮',
    reportEn.open === true && reportEn.title.includes('Session Analysis Report')
    && reportEn.heads.includes('Emotion Distribution') && reportEn.heads.includes('Data Quality')
    && reportEn.heads.includes('Individual Calibration & Detection Thresholds') && reportEn.heads.includes('Metrics Overview')
    && reportEn.heads.some((h) => h.startsWith('Event Details')) && reportEn.heads.some((h) => h.startsWith('Two-pass Retrospective Refinement'))
    && reportEn.buttons.includes('Export JSON') && reportEn.buttons.includes('Export CSV')
    && reportEn.buttons.includes('Export Raw AU') && reportEn.buttons.includes('Print / Save as PDF')
    && reportEn.hasZhHeadings.length === 0 && reportEn.hasZhButtons.length === 0
    && reportEn.text.includes('Mean face-frame quality') && reportEn.text.includes('This report is generated from statistical inference')
    && !reportEn.text.includes('会话分析报告') && !reportEn.text.includes('本报告由面部动作单元的统计推断生成'),
    JSON.stringify({ heads: reportEn.heads, buttons: reportEn.buttons, zhHeads: reportEn.hasZhHeadings, zhButtons: reportEn.hasZhButtons, title: reportEn.title }));

  // ---------- 4) 英文导出：JSON meta.language/disclaimer、事件 CSV/精修 CSV 表头与情绪名 ----------
  const captureExports = async () => evaluate(`(async () => {
    const captured = [];
    const origCreate = URL.createObjectURL.bind(URL);
    const origClick = HTMLAnchorElement.prototype.click;
    URL.createObjectURL = (blob) => { captured.push(blob); return origCreate(blob); };
    HTMLAnchorElement.prototype.click = function () {};
    try {
      for (const sel of ['[data-export="json"]', '[data-export="csv"]', '[data-export="raw"]', '[data-export="refined-csv"]']) {
        const btn = document.querySelector('#reportBody ' + sel);
        if (btn) btn.click();
      }
      await new Promise((r) => setTimeout(r, 250));
    } finally {
      URL.createObjectURL = origCreate;
      HTMLAnchorElement.prototype.click = origClick;
    }
    const texts = await Promise.all(captured.map((b) => b.text()));
    let json = null;
    try { json = JSON.parse(texts[0] || ''); } catch {}
    return {
      count: texts.length,
      jsonMeta: json ? { language: json.meta && json.meta.language, selfCheck: json.meta && json.meta.exportSelfCheck, disclaimer: json.disclaimer, eventCount: json.events && json.events.length } : null,
      jsonHasEmotionKey: !!(json && json.events && json.events.every((e) => e.emotion === null || typeof e.emotionKey === 'string')),
      jsonEmotions: json && json.events ? json.events.map((e) => e.emotion).filter(Boolean) : [],
      csvHeader: (texts[1] || '').replace(/^\\uFEFF/, '').split('\\r\\n')[0] || '',
      csvBody: (texts[1] || '').replace(/^\\uFEFF/, ''),
      refinedHeader: (texts[3] || '').replace(/^\\uFEFF/, '').split('\\r\\n')[0] || '',
      rawHeader: (texts[2] || '').replace(/^\\uFEFF/, '').split('\\r\\n')[0] || '',
    };
  })()`);
  const enExp = await captureExports();
  const enHead = enExp.csvHeader || '';
  check('英文导出：JSON meta.language=en、免责声明英文且 schema 自检通过，事件带 emotionKey',
    enExp.count === 4 && enExp.jsonMeta && enExp.jsonMeta.language === 'en'
    && /not a psychological diagnosis/i.test(enExp.jsonMeta.disclaimer || '')
    && enExp.jsonMeta.selfCheck && enExp.jsonMeta.selfCheck.ok === true
    && enExp.jsonMeta.eventCount > 0 && enExp.jsonHasEmotionKey === true,
    JSON.stringify({ count: enExp.count, meta: enExp.jsonMeta, hasKey: enExp.jsonHasEmotionKey }));
  check('英文导出：事件 CSV 表头与情绪名切换为英文，且不再包含中文表头',
    enHead.startsWith('"Time (s)","Type","Duration (ms)","Peak (0-1)","Dominant Emotion","Surface Emotion"')
    && enHead.includes('"AU_activation(0-1)"') && enHead.includes('"Artifact","Is Artifact","Quality","Valid","Face","Track"')
    && !enHead.includes('时间') && !enHead.includes('伪迹')
    && (enExp.jsonEmotions.length === 0 || /Joy|Sadness|Anger|Fear|Surprise|Disgust|Contempt|Anxiety/.test(enExp.csvBody)),
    JSON.stringify({ head: enExp.csvHeader.slice(0, 220), jsonEmotions: enExp.jsonEmotions.slice(0, 3) }));
  check('英文导出：精修事件 CSV 表头英文、逐帧 AU CSV 列代码保持稳定',
    enExp.refinedHeader.startsWith('"Time (s)","Type","Duration (ms)","Peak (0-1)","AU","Shape Match"')
    && enExp.rawHeader.startsWith('time_s,valid,AU1,'),
    JSON.stringify({ refined: enExp.refinedHeader.slice(0, 120), raw: enExp.rawHeader.slice(0, 60) }));

  // ---------- 5) 报告弹窗打开时切回中文：立即重绘；再次导出 JSON 为 zh ----------
  const backZh = await evaluate(`(() => {
    document.querySelector('#btnLang').click();
    const q = (s) => document.querySelector(s);
    return {
      lang: document.documentElement.lang,
      stored: localStorage.getItem('microx_lang'),
      title: q('#reportBody h2')?.textContent.trim() || '',
      heads: [...document.querySelectorAll('#reportBody h3')].map((h) => h.textContent.trim()),
      buttons: [...document.querySelectorAll('#reportBody [data-export]')].map((b) => b.textContent.trim()),
      btnReport: q('#btnReport').textContent.trim(),
      btnStart: q('#btnStart').textContent.trim(),
      btnDemo: q('#btnDemo').textContent.trim(),
      metricFace: q('.metrics .metric:nth-child(2) span').textContent.trim(),
      auName: q('.au-item[data-au="AU12"] .au-name')?.textContent.trim(),
      emoName: q('#emotionList .emo-row .name')?.textContent.trim(),
      narrative: q('#narrative').textContent,
      confTag: q('#confTag').textContent.trim(),
      innerEmo: q('#innerEmo').textContent.trim(),
      helpTitle: q('#helpDialog .help-body > h2')?.textContent.trim(),
      helpSelfTest: q('#btnSelfTest')?.textContent.trim(),
      helpShortcuts: q('#helpDialog .help-foot')?.textContent.trim() || '',
      onboardTitle: q('#onboardDialog h2')?.textContent.trim(),
      kioskTitle: q('#kioskAttract h2')?.textContent.trim(),
      kioskStart: q('#kioskStart')?.textContent.trim(),
      newProfilePh: q('#newProfileName')?.getAttribute('placeholder'),
      closeAria: q('#helpDialog .dialog-close-form button')?.getAttribute('aria-label'),
      probeStep: q('#probeStep')?.textContent.trim(),
      probeTitle: q('#probeTitle')?.textContent.trim(),
      probeEnd: q('#btnProbeStop')?.textContent.trim(),
      probeSkip: q('#btnProbeNext')?.textContent.trim(),
      probeSeconds: q('#probeOverlay .probe-ring span')?.textContent.trim(),
    };
  })()`);
  check('报告弹窗打开时切回中文：弹窗内容/按钮/动态按钮即时重绘（无需关闭或刷新）',
    backZh.lang === 'zh-CN' && backZh.stored === 'zh' && backZh.title.includes('会话分析报告')
    && backZh.heads.includes('情绪分布') && backZh.heads.includes('数据质量')
    && backZh.buttons.includes('导出 JSON') && backZh.buttons.includes('打印 / 存为 PDF')
    && backZh.btnReport === '生成报告' && backZh.btnStart === '结束分析' && backZh.btnDemo === '退出演示'
    && backZh.metricFace === '面部锁定',
    JSON.stringify(backZh));
  check('切回中文后判读叙事/AU 名称/情绪列表恢复中文（无需刷新或等待新事件）',
    backZh.auName === '嘴角上扬' && /愉悦/.test(backZh.emoName || '')
    && backZh.narrative.includes('以下只是基于有限面部动作线索') && !backZh.narrative.includes('hypothesis based on limited facial movement cues')
    && /证据充分度|证据不足|置信/.test(backZh.confTag) && !/evidence sufficiency|Insufficient evidence/i.test(backZh.confTag)
    && /[一-龥]/.test(backZh.innerEmo || ''),
    JSON.stringify({ auName: backZh.auName, emoName: backZh.emoName, narrative: backZh.narrative.slice(0, 70), confTag: backZh.confTag, innerEmo: backZh.innerEmo }));
  check('切回中文后帮助面板/首次向导/展台文案恢复中文（含占位符与 aria）',
    backZh.helpTitle === '使用说明' && backZh.helpSelfTest === '运行自检' && backZh.helpShortcuts.startsWith('快捷键：')
    && backZh.onboardTitle === '首次使用向导' && backZh.kioskTitle === 'MICRO-X 微表情实时分析演示'
    && backZh.kioskStart === '立即开始演示' && backZh.newProfilePh === '新档案名称' && backZh.closeAria === '关闭',
    JSON.stringify({ helpTitle: backZh.helpTitle, helpSelfTest: backZh.helpSelfTest, onboardTitle: backZh.onboardTitle, kioskTitle: backZh.kioskTitle, kioskStart: backZh.kioskStart, newProfilePh: backZh.newProfilePh, closeAria: backZh.closeAria }));
  check('切回中文后引导观察静态提示恢复中文（段标题/轮次/按钮/提示）',
    backZh.probeStep === '第 1 / 4 段' && backZh.probeTitle === '自然基线' && backZh.probeEnd === '结束' && backZh.probeSkip === '跳过本段' && backZh.probeSeconds === '秒',
    JSON.stringify({ probeStep: backZh.probeStep, probeTitle: backZh.probeTitle, probeEnd: backZh.probeEnd, probeSkip: backZh.probeSkip, probeSeconds: backZh.probeSeconds }));
  const zhExp = await captureExports();
  const zhHead = zhExp.csvHeader || '';
  check('切回中文后导出：JSON meta.language=zh、免责声明中文，CSV 表头恢复中文',
    zhExp.jsonMeta && zhExp.jsonMeta.language === 'zh'
    && /不构成心理诊断/.test(zhExp.jsonMeta.disclaimer || '')
    && zhHead.startsWith('"时间(秒)","类型","持续(ms)","峰值(0-1)","主导情绪","表层情绪"')
    && zhHead.includes('"伪迹","是否伪迹","质量","有效","人脸","轨道"')
    && zhExp.refinedHeader.startsWith('"时间(秒)","类型","持续(ms)","峰值(0-1)","AU","形态匹配"'),
    JSON.stringify({ meta: zhExp.jsonMeta, head: zhExp.csvHeader.slice(0, 160), refined: zhExp.refinedHeader.slice(0, 100) }));

  // ---------- 5b) 第四十六批：已结束/待机阶段切换语言即时重译（叙事/置信/表层/事件计数/峰值/摄像头） ----------
  const readoutSnap = `(() => {
    const q = (s) => document.querySelector(s);
    const out = {
      phase: window.__MX.uiPhase,
      narrative: q('#narrative').textContent.trim(),
      confTag: q('#confTag').textContent.trim(),
      innerIntensity: q('#innerIntensity').textContent.trim(),
      surfaceEmo: q('#surfaceEmo').textContent.trim(),
      surfaceSub: q('#surfaceSub').textContent.trim(),
      camTag: q('#camTag').textContent.trim(),
      eventCount: q('#eventCount').textContent.trim(),
      peak: q('#eventList .event-chip .ev-peak')?.textContent.trim() || '',
    };
    out.zhLeft = Object.entries(out).filter(([k, v]) => k !== 'phase' && /[\\u4e00-\\u9fff]/.test(v)).map(([k]) => k);
    return out;
  })()`;
  await evaluate(`document.querySelector('#btnStart').click()`);
  await sleep(250);
  const stoppedZh = await evaluate(readoutSnap);
  check('中文已结束状态：叙事/置信标签/无实时信号/未连接/事件计数与事件峰值均为中文',
    stoppedZh.phase === 'stopped' && stoppedZh.narrative.startsWith('分析已结束。')
    && stoppedZh.confTag === '置信度 --' && stoppedZh.surfaceEmo === '—' && stoppedZh.surfaceSub === '无实时信号'
    && stoppedZh.camTag === '未连接' && /^\d+ 个事件( · \d+ 伪迹)?$/.test(stoppedZh.eventCount)
    && /^峰值 \d+$/.test(stoppedZh.peak),
    JSON.stringify(stoppedZh));

  await evaluate(`document.querySelector('#btnLang').click()`);
  await sleep(150);
  const stoppedEn = await evaluate(readoutSnap);
  check('英文已结束状态（切换语言即时重译）：stopped 叙事/Confidence --/No live signal/Not connected/事件计数/Peak 标签为英文且无中文',
    stoppedEn.phase === 'stopped' && stoppedEn.narrative.startsWith('Analysis stopped.')
    && stoppedEn.confTag === 'Confidence --' && stoppedEn.surfaceEmo === '—' && stoppedEn.surfaceSub === 'No live signal'
    && stoppedEn.camTag === 'Not connected' && /^\d+ events( · \d+ artifacts)?$/.test(stoppedEn.eventCount)
    && /^Peak \d+$/.test(stoppedEn.peak) && stoppedEn.zhLeft.length === 0,
    JSON.stringify(stoppedEn));

  // 重置会话回到待机相位（当前英文）：检查 waiting 相位文案，再切回中文验证恢复
  await evaluate(`window.__MX_API.resetSession()`);
  await sleep(150);
  const idleEn = await evaluate(readoutSnap);
  check('英文待机状态（重置后）：waiting 叙事/Confidence --/No significant leakage/Calm/Waiting for a stable reading/0 events 为英文且无中文',
    idleEn.phase === 'waiting' && idleEn.narrative.startsWith('Waiting for the first usable facial signal.')
    && idleEn.confTag === 'Confidence --' && idleEn.innerIntensity === 'No significant leakage'
    && idleEn.surfaceEmo === 'Calm' && idleEn.surfaceSub === 'Waiting for a stable reading'
    && idleEn.camTag === 'Not connected' && idleEn.eventCount === '0 events' && idleEn.zhLeft.length === 0,
    JSON.stringify(idleEn));

  await evaluate(`document.querySelector('#btnLang').click()`);
  await sleep(150);
  const idleZh = await evaluate(readoutSnap);
  check('切回中文待机状态：waiting 叙事/置信度 --/无显著泄漏/平静/等待稳定读数/未连接/0 个事件 恢复中文',
    idleZh.phase === 'waiting' && idleZh.narrative.startsWith('系统正在等待第一个可用的面部信号。')
    && idleZh.confTag === '置信度 --' && idleZh.innerIntensity === '无显著泄漏'
    && idleZh.surfaceEmo === '平静' && idleZh.surfaceSub === '等待稳定读数'
    && idleZh.camTag === '未连接' && idleZh.eventCount === '0 个事件',
    JSON.stringify(idleZh));

  // ---------- 6) 切到英文后重载页面：语言持久化 ----------
  await evaluate(`document.querySelector('#btnLang').click()`);
  await sleep(150);
  await send('Page.navigate', { url: URL });
  await waitFor(`!!window.__MX_API && window.__MX && window.__MX.mode === 'demo' && window.__MX.running === true`, Boolean, 20000, 150);
  const reloaded = await evaluate(`(() => {
    const q = (s) => document.querySelector(s);
    return {
      lang: document.documentElement.lang, stored: localStorage.getItem('microx_lang'),
      title: document.title, btnReport: q('#btnReport').textContent.trim(),
      readoutHead: q('.readout .card-head h2').textContent.trim(),
      btnStart: q('#btnStart').textContent.trim(),
      status: q('#statusText').textContent.trim(),
      metricTime: q('.metrics .metric:nth-child(3) span').textContent.trim(),
      consentAccept: q('#btnConsentAccept').textContent.trim(),
      helpTitle: q('#helpDialog .help-body > h2')?.textContent.trim(),
      onboardTitle: q('#onboardDialog h2')?.textContent.trim(),
      kioskStart: q('#kioskStart')?.textContent.trim(),
    };
  })()`);
  check('语言选择持久化：重载后保持英文（静态标签/动态按钮/状态栏/帮助/向导/展台/同意弹窗文案均为英文）',
    reloaded.lang === 'en' && reloaded.stored === 'en' && reloaded.title.includes('Real-time Micro-Expression Analyzer')
    && reloaded.btnReport === 'Report' && reloaded.readoutHead === 'Psychological Readout'
    && reloaded.btnStart === 'Stop Analysis' && reloaded.status === 'Demo running' && reloaded.metricTime === 'ELAPSED'
    && reloaded.consentAccept === 'I Understand and Agree'
    && reloaded.helpTitle === 'How to Use' && reloaded.onboardTitle === 'First-Time Guide' && reloaded.kioskStart === 'Start Demo Now',
    JSON.stringify(reloaded));

  // 会话保存与回放面板（英文）：保存提示、会话元信息与按钮、回放标题/帧数/播放暂停按钮/倍速 aria 英文
  const sessionEn = await evaluate(`(async () => {
    const q = (s) => document.querySelector(s);
    q('#btnSaveSession').click();
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 100));
      if (q('#savedSessions [data-replay]')) break;
    }
    const savedToast = q('#toast')?.textContent.trim() || '';
    const item = q('#savedSessions .saved-session');
    const out = {
      savedToast,
      replayBtn: item?.querySelector('[data-replay]')?.textContent.trim() || '',
      delBtn: item?.querySelector('[data-del-session]')?.textContent.trim() || '',
      sessionMeta: item?.querySelectorAll('span')[1]?.textContent.trim() || '',
    };
    q('#replaySpeed').value = '0.5';
    // 同一任务内启动→读取→暂停→读取，避免回放帧数很少时定时器先跑完导致标签断言不稳定
    item?.querySelector('[data-replay]')?.click();
    out.panelHidden = q('#replayPanel')?.hidden;
    out.title = q('#replayTitle')?.textContent.trim() || '';
    out.playBtn = q('#btnReplayPlay')?.textContent.trim() || '';
    out.speedAria = q('#replaySpeed')?.getAttribute('aria-label') || '';
    out.active = window.__MX?.replay?.active === true;
    q('#btnReplayPlay')?.click();
    out.pausedBtn = q('#btnReplayPlay')?.textContent.trim() || '';
    q('#btnReplayClose')?.click();
    await new Promise((r) => setTimeout(r, 80));
    out.closed = q('#replayPanel')?.hidden === true;
    return out;
  })()`);
  check('英文会话保存与回放面板：保存提示/回放删除按钮/事件与帧元信息/回放标题帧数/播放暂停按钮为英文',
    /^Session saved locally: /.test(sessionEn.savedToast)
    && sessionEn.replayBtn === 'Replay' && sessionEn.delBtn === 'Delete'
    && /\d+ events · \d+ replay frames$/.test(sessionEn.sessionMeta)
    && sessionEn.active === true && sessionEn.panelHidden === false
    && /^Session .* · \d+ frames$/.test(sessionEn.title)
    && sessionEn.playBtn === 'Pause' && sessionEn.pausedBtn === 'Play'
    && sessionEn.speedAria === 'Replay speed' && sessionEn.closed === true,
    JSON.stringify(sessionEn));

  // 第四十六批：英文内存压力降级 toast（debug 钩子；置于末尾避免抽稀逐帧缓存影响前面回放/导出）
  const mpEn = await evaluate(`(() => {
    window.__MX.lastMemoryPressureAt = -99;
    window.__MX_API.simulateMemoryPressure('lang-test');
    const t = document.querySelector('#toast')?.textContent.trim() || '';
    return { text: t, zh: /[\\u4e00-\\u9fff]/.test(t), degraded: window.__MX.memoryDegraded === true };
  })()`);
  check('英文内存压力降级提示：toast 为英文并包含来源与实际压缩行数，降级状态生效',
    mpEn.degraded === true && mpEn.zh === false
    && /^High memory pressure \(lang-test\): thumbnails disabled and per-frame cache compressed to \d+ rows; analysis continues \[MX-E013\]$/.test(mpEn.text),
    JSON.stringify(mpEn));

  // 收尾：弹窗保持安静；还原中文偏好
  await evaluate(`localStorage.setItem('microx_lang', 'zh')`);
  // MediaPipe/TFLite 在 CPU 委托初始化时会以 console.error 输出一条 INFO 日志，不属于应用错误
  const consoleErrs = consoleErrors.filter((c) => !/^INFO: Created TensorFlow Lite XNNPACK delegate/.test(c));
  check('无未捕获异常', exceptions.length === 0 && consoleErrs.length === 0, [...exceptions, ...consoleErrs].join(' | '));
} catch (err) {
  check('i18n 浏览器回归执行无异常', false, String(err?.stack || err));
} finally {
  close();
}

console.log('\n===== 中英双语与导出跟随语言回归（EXT-F-02） =====');
let pass = 0;
for (const c of checks) {
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : '  → ' + c.detail}`);
  if (c.ok) pass += 1;
}
console.log(`\n结果：${pass}/${checks.length} ${pass === checks.length ? 'ALL PASS' : 'FAILED'}`);
process.exit(pass === checks.length ? 0 : 1);
