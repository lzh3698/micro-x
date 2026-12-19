/**
 * scripts/make-samples.mjs — 生成可复现示例数据包（EXT-A-10 / EXT-H-05）
 * 用法：node scripts/make-samples.mjs
 * 产物：samples/demo-session.json（合成会话导出样例）、samples/sample-backup.json（可导入备份）、samples/README.md
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { demoFrame } from '../assets/js/demo.js';
import { MicroDetector } from '../assets/js/detector.js';
import { APP_VERSION } from '../assets/js/version.js';
import { DETECTOR_CONFIG } from '../assets/js/config.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(ROOT, 'samples');
mkdirSync(outDir, { recursive: true });

const det = new MicroDetector({ sensitivity: 1 });
const frames = [];
const events = [];
for (let i = 0; i < 30 * 30; i++) {
  const t = i / 30;
  const f = demoFrame(t);
  frames.push({ t: Number(t.toFixed(3)), au: { ...f.au }, eyesClosed: f.eyesClosed, stability: f.stability, quality: f.quality });
  const res = det.push({ t, au: f.au, eyesClosed: f.eyesClosed, stability: f.stability, quality: f.quality });
  for (const e of res.events) {
    if (e.type === 'macro' || e.artifact) continue;
    events.push({
      id: events.length + 1, startSec: Number(e.tStart.toFixed(2)), durationMs: Math.round(e.dur * 1000),
      type: e.type, peak: Number(e.activation.toFixed(3)), au: e.au, onset: Number(e.onset.toFixed(3)),
      offset: Number(e.offset.toFixed(3)), uncertain: !!e.uncertain, interval: e.interval,
    });
  }
}

const session = {
  app: 'MICRO-X',
  version: APP_VERSION,
  generatedAt: new Date().toISOString(),
  mode: 'demo',
  synthetic: true,
  disclaimer: '合成示例数据，仅用于演示/测试，不代表任何真实个人。',
  meta: { preset: 'balanced', sensitivity: 1, config: { detector: DETECTOR_CONFIG }, source: 'scripts/make-samples.mjs' },
  summary: { durationSec: 30, frames: frames.length, events: events.length, synthetic: true },
  events,
};
writeFileSync(path.join(outDir, 'demo-session.json'), JSON.stringify(session, null, 2), 'utf8');

const backup = {
  app: 'MICRO-X',
  exportVersion: 1,
  exportedAt: new Date().toISOString(),
  profiles: [{ id: 'default', name: '示例档案（合成数据）', createdAt: new Date().toISOString(), calibration: null }],
  sessions: [{
    id: 's_sample_demo',
    profileId: 'default',
    name: '示例：合成演示会话（30s）',
    savedAt: new Date().toISOString(),
    mode: 'demo',
    summary: { wallSec: 30, analysisSec: 30, events: events.length, micro: events.filter((e) => e.type === 'micro').length, subtle: events.filter((e) => e.type === 'subtle').length, artifacts: 0 },
    events: events.map((e) => ({ ...e, tStart: e.startSec, aus: { [e.au]: e.peak }, emotion: { label: '示例', color: '#35e6d0' }, neutral: true, surface: null, incongruence: 0, confidence: 0, reading: { title: '示例事件', body: '合成数据示例', tags: [] }, thumb: null })),
    curve: frames.filter((_, i) => i % 5 === 0).map((f) => ({ t: f.t, leak: 0, stress: 0 })),
    markers: [],
    replayFrames: frames.filter((_, i) => i % 3 === 0).map((f) => ({ t: f.t, au: f.au })),
    config: { sensitivity: 1, preset: 'balanced' },
  }],
};
writeFileSync(path.join(outDir, 'sample-backup.json'), JSON.stringify(backup, null, 2), 'utf8');

writeFileSync(path.join(outDir, 'README.md'), `# 示例数据包（EXT-A-10 / EXT-H-05）

本目录由 \`node scripts/make-samples.mjs\` 生成，数据来源于 \`assets/js/demo.js\` 的确定性合成信号（\`demoFrame\`），**不包含任何真实人脸或个人信息**，可自由用于演示与测试。

| 文件 | 用途 |
|---|---|
| \`demo-session.json\` | 合成会话导出样例（符合 \`assets/js/schema.js\` 会话格式，30 秒、${events.length} 个事件） |
| \`sample-backup.json\` | 可在应用帮助面板「导入备份」中直接导入的示例档案 + 可回放会话 |

复现：运行 \`node scripts/make-samples.mjs\`（结果确定性可复现；时间戳字段除外）。
`, 'utf8');
console.log(`已生成 samples/：${events.length} 个事件，${frames.length} 帧`);
