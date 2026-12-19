/**
 * i18n.js — 中英双语界面基础（EXT-F-02）
 * 通过选择器字典切换主要控件/标题文案；缺失 key 自动回退中文；导出报告暂保持中文（见 README 说明）。
 */
const DICT = {
  zh: {
    '#btnStart': '启动摄像头', '#btnDemo': '演示模式', '#btnProbe': '引导观察', '#btnReport': '生成报告',
    '#btnReset': '重置会话', '#btnPanic': '紧急清除', '#btnCalib': '校准', '#btnMirror': '镜像', '#btnSnap': '截取',
    '#btnGazeCalib': '视线归零', '#btnHelp': '?', '#btnA11y': 'A', '#btnLang': 'EN',
    '#stageEmpty h3': '等待画面输入', '#confTag': '置信度 --',
    '.readout .card-head h2': '心理活动解读', '.radar-card .card-head h2': '情绪频谱',
    '.au-card .card-head h2': '面部动作单元', '.timeline-card .card-head h2': '微表情事件流',
  },
  en: {
    '#btnStart': 'Start Camera', '#btnDemo': 'Demo Mode', '#btnProbe': 'Guided Probe', '#btnReport': 'Report',
    '#btnReset': 'Reset Session', '#btnPanic': 'Emergency Clear', '#btnCalib': 'Calibrate', '#btnMirror': 'Mirror', '#btnSnap': 'Snapshot',
    '#btnGazeCalib': 'Zero Gaze', '#btnHelp': '?', '#btnA11y': 'A', '#btnLang': '中文',
    '#stageEmpty h3': 'Waiting for video input', '#confTag': 'Evidence --',
    '.readout .card-head h2': 'Psychological Readout', '.radar-card .card-head h2': 'Emotion Spectrum',
    '.au-card .card-head h2': 'Action Units', '.timeline-card .card-head h2': 'Micro-Expression Stream',
  },
};
const LANG_KEY = 'microx_lang';
let currentLang = 'zh';

export function getLang() { return currentLang; }
export function t(key, fallback = key) { return DICT[currentLang]?.[key] ?? DICT.zh?.[key] ?? fallback; }

export function applyLang(lang) {
  currentLang = lang === 'en' ? 'en' : 'zh';
  document.documentElement.lang = currentLang === 'en' ? 'en' : 'zh-CN';
  const dict = DICT[currentLang];
  for (const [sel, text] of Object.entries(dict)) {
    const el = document.querySelector(sel);
    if (el) el.textContent = text;
  }
  try { localStorage.setItem(LANG_KEY, currentLang); } catch {}
  window.dispatchEvent(new CustomEvent('microx-langchange', { detail: currentLang }));
  return currentLang;
}

export function initI18n(button) {
  let saved = 'zh';
  try { saved = localStorage.getItem(LANG_KEY) || 'zh'; } catch {}
  applyLang(saved);
  button?.addEventListener('click', () => applyLang(currentLang === 'en' ? 'zh' : 'en'));
}
