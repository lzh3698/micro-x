# 核心 ESM API 文档（EXT-E-09 / EXT-D-08）

MICRO-X 的算法核心不依赖 DOM，可直接在浏览器、Web Worker 或 Node.js 22+ 中以原生 ES Modules 导入（`assets/js/` 下已有 `package.json` 声明 `"type": "module"`）。

## 模块一览
| 模块 | 说明 | DOM 依赖 |
|---|---|---|
| `assets/js/au.js` | `computeAU(landmarks, blendshapes, matrix, frameSize)`、`AU_DEFS`、`AU_KEYS`、`TRIGGER_AUS`、`auLabel` | 无 |
| `assets/js/detector.js` | `new MicroDetector({ sensitivity })`、`push(frame)`、`currentLeak(now)`、`applyCalibration(cal)`、`thresholds` | 无 |
| `assets/js/psych.js` | `decodeEmotions(au, asym)`、`buildReading(ctx)`、`incongruenceBetween(a,b,s)`、`computeStress/Arousal/Load`、`EMOTIONS` | 无 |
| `assets/js/config.js` | `DETECTOR_CONFIG`、`METRIC_WEIGHTS`、`TIMING_CONFIG` | 无 |
| `assets/js/raw-store.js` | `RawFrameStore` 列式 TypedArray 帧存储 | 无 |
| `assets/js/demo.js` | `demoFrame(t)`、`runSelfTest()`、`DemoSource`、`drawDemoFace`（仅绘制函数需要 Canvas） | 部分 |
| `assets/js/storage.js` | IndexedDB 档案/会话持久化 | 浏览器 |
| `assets/js/report.js` | `createReportModule(ctx)` 报告与导出 | 浏览器 |

## 最小示例（Node.js）
```js
import { MicroDetector } from './assets/js/detector.js';
import { decodeEmotions, buildReading } from './assets/js/psych.js';

const det = new MicroDetector({ sensitivity: 1 });
for (let i = 0; i < 60; i++) {
  const t = i / 30;
  const au = { AU4: 0.1 + 0.5 * Math.exp(-((t - 1) ** 2) / (2 * 0.06 * 0.06)) };
  const { events, live } = det.push({ t, au, eyesClosed: 0, stability: 1, quality: 1 });
  for (const ev of events) {
    if (ev.artifact || ev.type === 'macro') continue;
    const emo = decodeEmotions({ AU4: ev.activation });
    const reading = buildReading({
      leakAU: { AU4: ev.activation }, leakEmotion: emo, surfaceEmotion: decodeEmotions({}),
      incongruence: 0.2, leakStrength: ev.activation, metrics: { stress: 30 }, quality: 1, stability: 1,
    });
    console.log(ev.type, ev.onset, ev.offset, emo.top.label, reading.title);
  }
}
```

## 事件对象字段（`push().events[]`）
`id, au, activation, value, tStart, tEnd, dur, peakT, onset, offset, riseRate, type('micro'|'subtle'|'macro'), artifact('blink'|'quality'|'motion'|null), quality, metrics, asym`

## 兼容策略
- 导出/导入数据格式通过 `exportVersion` / `version` 字段标识；破坏性字段变更需在 `storage.js`/`research` 导入处增加迁移。
- 核心模块均为纯函数/类，不读取全局 `state`；`config.js` 控制算法口径，修改后在报告 `meta.config` 中可追踪。
- 浏览器扩展可参考 `tests/selftest.mjs` 中的最小调用链；完整文档见 `docs/模型卡.md` 与 `README.md`。
