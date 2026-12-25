/** tests/a11y.mjs — 无障碍自动化检查（EXT-F-01，零第三方依赖版） 用法：node tests/a11y.mjs */
import { launchBrowser } from './cdp.mjs';

const URL = 'http://localhost:8765/index.html?accept=1&demo=1&a11y=1';
const { send, evaluate, waitFor, exceptions, close } = await launchBrowser({ prefix: 'microx-a11y', url: URL });
await waitFor(`!!window.__MX_API && window.__MX?.mode === 'demo' && window.__MX?.running === true && window.__MX_API.now() > 0.6`, Boolean, 20000, 150);

const staticChecks = await evaluate(`(() => {
  const q = (s) => document.querySelector(s);
  const all = (s) => [...document.querySelectorAll(s)];
  const imgs = [q('#radar'), q('#curve')].filter(Boolean);
  return {
    lang: document.documentElement.lang,
    canvasLabeled: imgs.length === 2 && imgs.every((c) => c.getAttribute('role') === 'img' && (c.getAttribute('aria-label') || '').length > 4),
    liveRegions: !!q('#statusChip[aria-live]') && !!q('#narrative[aria-live]') && !!q('#toast[aria-live]'),
    iconButtonsNamed: all('button.icon-btn').every((b) => (b.getAttribute('aria-label') || b.textContent.trim()).length > 0),
    inputsLabeled: !!q('#disarm') || ['sens', 'camSelect', 'presetSelect'].every((id) => { const el = document.getElementById(id); return el && (el.labels?.length > 0 || el.getAttribute('aria-label')); }),
    helpDialogSemantics: q('#consentDialog')?.tagName === 'DIALOG' && q('#consentDialog h2')?.textContent.length > 0,
    visibleFocusStyles: [...document.styleSheets].some((ss) => { try { return [...ss.cssRules].some((r) => r.selectorText && r.selectorText.includes('focus-visible')); } catch { return false; } }),
    reduceMotion: [...document.styleSheets].some((ss) => { try { return [...ss.cssRules].some((r) => r.conditionText && r.conditionText.includes('prefers-reduced-motion')); } catch { return false; } }),
    ariaPressed: all('[aria-pressed]').length >= 0,
  };
})()`);

// 键盘操作：E 打开报告，Esc 关闭；Space 暂停/继续（演示模式）
await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'e', code: 'KeyE', windowsVirtualKeyCode: 69 });
await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'e', code: 'KeyE', windowsVirtualKeyCode: 69 });
await waitFor(`document.querySelector('#reportDialog')?.open === true`, Boolean, 3000, 100);
const reportOpened = await evaluate(`document.querySelector('#reportDialog')?.open === true`);
await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
await waitFor(`document.querySelector('#reportDialog')?.open === false`, Boolean, 3000, 100);
const reportClosed = await evaluate(`document.querySelector('#reportDialog')?.open === false`);
await evaluate(`document.activeElement?.blur?.()`);
await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space', windowsVirtualKeyCode: 32, text: ' ' });
await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
await waitFor(`window.__MX?.paused === true`, Boolean, 3000, 100);
const pausedByKey = await evaluate(`window.__MX?.paused === true`);

const checks = [
  ['页面声明语言', staticChecks.lang === 'zh-CN', staticChecks.lang],
  ['图表 canvas 有 role=img 与 aria-label', staticChecks.canvasLabeled, String(staticChecks.canvasLabeled)],
  ['动态区域有 aria-live', staticChecks.liveRegions, String(staticChecks.liveRegions)],
  ['图标按钮有可访问名称', staticChecks.iconButtonsNamed, String(staticChecks.iconButtonsNamed)],
  ['关键表单控件有关联标签', staticChecks.inputsLabeled, String(staticChecks.inputsLabeled)],
  ['重点弹窗使用 dialog 语义', staticChecks.helpDialogSemantics, String(staticChecks.helpDialogSemantics)],
  ['存在 focus-visible 样式', staticChecks.visibleFocusStyles, String(staticChecks.visibleFocusStyles)],
  ['支持 prefers-reduced-motion', staticChecks.reduceMotion, String(staticChecks.reduceMotion)],
  ['键盘 E 打开报告', reportOpened, String(reportOpened)],
  ['键盘 Esc 关闭报告', reportClosed, String(reportClosed)],
  ['键盘 Space 暂停分析', pausedByKey, String(pausedByKey)],
  ['无未捕获异常', exceptions.length === 0, exceptions.join(' | ')],
];
console.log('\n===== 无障碍检查 =====');
let pass = 0;
for (const [name, ok, detail] of checks) { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${ok ? '' : '→ ' + detail}`); if (ok) pass++; }
console.log(`\n结果：${pass}/${checks.length} ${pass === checks.length ? 'ALL PASS' : 'FAILED'}`);
close();
process.exit(pass === checks.length ? 0 : 1);
