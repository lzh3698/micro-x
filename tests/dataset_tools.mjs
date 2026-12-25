/**
 * tests/dataset_tools.mjs — 数据接入/导入/按受试者评测工具回归（ACC-02 / ACC-12，纯 Node 无浏览器）
 * 覆盖 scripts/import_dataset.mjs：
 *  - OpenFace 风格列名、多受试者 session 偏移、AU 拆分与秒制标签；
 *  - TSV / 大小写与空格不敏感表头、仅 frame 列（--fps/--frame-base）换算；
 *  - 帧编号标签（OnsetFrame/OffsetFrame/ApexFrame、--labels-fps）、Apex 回退；
 *  - 无 subject 标签表按唯一 session 回退；AU 列表多写法（+ / ; / 裸编号）；
 *  - 情绪同义词归一化（保留 emotionRaw）与未知情绪原文保留；非法行跳过计数；
 *  - --labels-frames 强制无后缀 onset/apex/offset 按帧解释；--help。
 *  - --adapter 声明式适配器（自定义表头/分隔符/ms 或 frame 单位/显式 AU 列/emotionMap/sha256 溯源）与非法配置拒绝。
 * 以及 scripts/subject_eval.mjs（按受试者独立初始化检测器、micro/macro 汇总）。
 * 说明：全部为合成夹具，仅验证格式适配工具链，不代表任何真实数据集评测结论。
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts/import_dataset.mjs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'microx-ds-'));
const checks = [];
const check = (name, ok, detail = '') => checks.push({ name, ok: !!ok, detail });
const near = (a, b, eps = 0.002) => Math.abs(a - b) <= eps;

try {
  /* ---------- 1. OpenFace 风格列名 + 多受试者/多 session + subject_eval ---------- */
  const frameLines = ['subject,video,frame,timestamp,AU04_r,AU12_r,blink,quality,stability'];
  const labelLines = ['subject,video,au,start,end,emotion'];
  for (const si of [0, 1]) {
    const sub = si === 0 ? 'S01' : 'S02';
    const vid = 'V1';
    for (let i = 0; i < 180; i++) {
      const t = i / 30;
      const g1 = Math.exp(-((t - 2.0) ** 2) / (2 * 0.07 * 0.07));
      const g2 = Math.exp(-((t - 5.0) ** 2) / (2 * 0.07 * 0.07));
      frameLines.push([sub, vid, i, t.toFixed(4), (0.62 * g1).toFixed(4), (0.62 * g2).toFixed(4), '0', '0.9', '1'].join(','));
    }
    labelLines.push(`${sub},${vid},AU4,2.0,2.3,anger`);
    labelLines.push(`${sub},${vid},AU12,5.0,5.3,joy`);
  }
  const ff = path.join(tmp, 'frames.csv');
  const lf = path.join(tmp, 'labels.csv');
  const df = path.join(tmp, 'imported.json');
  fs.writeFileSync(ff, frameLines.join('\n'), 'utf8');
  fs.writeFileSync(lf, labelLines.join('\n'), 'utf8');
  execFileSync(process.execPath, [SCRIPT, ff, lf, '--out', df, '--name', 'synthetic-import-check'], { cwd: ROOT, stdio: 'pipe' });
  const d = JSON.parse(fs.readFileSync(df, 'utf8'));
  check('import_dataset 输出帧/标签/受试者', d.frames.length === 360 && d.labels.length === 4 && Array.isArray(d.subject) && d.subject.length === 2, `frames=${d.frames.length} labels=${d.labels.length}`);
  check('import_dataset OpenFace 列映射与 AU 拆分', Math.abs(d.frames[0].au.AU4) < 1e-6 && d.labels.every((l) => /^AU\d+$/.test(l.au) && l.subject && l.emotion), JSON.stringify(d.labels[0]));
  const lastT = d.frames[d.frames.length - 1].t;
  const lastLabel = d.labels[d.labels.length - 1];
  check('多受试者/多 session 时间轴自动偏移', lastT > 10 && lastLabel.tStart > 5 && lastLabel.subject === 'S02', `lastT=${lastT} lastLabelT=${lastLabel.tStart}`);
  const out = execFileSync(process.execPath, [path.join(ROOT, 'scripts/subject_eval.mjs'), df, '--json'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 5e6 });
  const r = JSON.parse(out);
  check('subject_eval 按受试者独立评测', r.subjectCount === 2 && r.subjects.length === 2 && r.subjects.every((s) => s.subject === 'S01' || s.subject === 'S02'), JSON.stringify({ subjectCount: r.subjectCount }));
  check('subject_eval micro/macro 指标完整', r.micro.TP === 4 && r.micro.FN === 0 && r.micro.f1 >= 0.8 && r.macro.f1 >= 0.8 && r.worstSubject, JSON.stringify({ micro: r.micro, macro: r.macro }));

  /* ---------- 2. TSV + 大小写/空格不敏感表头 + 仅 frame 列（--fps / --frame-base） ---------- */
  const tsvFrames = ['Participant ID\tClip\tFrame\tAU04_r\tAU12\tBlink\tQuality\tStability'];
  for (let f = 1; f <= 31; f++) tsvFrames.push(['S09', 'clipA', f, (f === 16 ? '0.7' : '0'), (f === 16 ? '0.4' : '0'), '0', '0.95', '1'].join('\t'));
  const tsvLabels = ['clip\tonset\tend\tau\temotion'];
  tsvLabels.push('clipA\t0.5\t0.6\tAU4 AU12\tSurprised');
  const tf = path.join(tmp, 'frames.tsv');
  const tl = path.join(tmp, 'labels.tsv');
  const td = path.join(tmp, 'tsv-imported.json');
  fs.writeFileSync(tf, tsvFrames.join('\n'), 'utf8');
  fs.writeFileSync(tl, tsvLabels.join('\n'), 'utf8');
  const tsvErr = execFileSync(process.execPath, [SCRIPT, tf, tl, '--out', td, '--fps', '30', '--frame-base', '1'], { cwd: ROOT, stdio: 'pipe', encoding: 'utf8' });
  const dt = JSON.parse(fs.readFileSync(td, 'utf8'));
  check(
    'TSV/表头规范化/仅 frame 列按 --fps 与 --frame-base 换算',
    dt.frames.length === 31 && near(dt.frames[0].t, 0) && near(dt.frames[30].t, 1.0) && near(dt.frames[15].au.AU4, 0.7) && dt.labels.length === 2
      && dt.source.frameDelimiter === 'tab' && dt.source.labelDelimiter === 'tab'
      && dt.labels[0].subject === 'S09' && dt.labels[0].emotion === 'surprise' && dt.source.labelParsing.emotionNormalizedRows === 1,
    JSON.stringify({ frames: dt.frames.length, t0: dt.frames[0].t, t30: dt.frames[30].t, labels: dt.labels, src: dt.source }),
  );
  void tsvErr;

  /* ---------- 3. 帧编号标签（OnsetFrame/OffsetFrame/ApexFrame）+ 会话回退 + 情绪归一化 + 跳过计数 ---------- */
  const f3 = ['subject\tvideo\tframe\tAU04_r\tAU06_r\tAU12_r'];
  for (let f = 0; f < 90; f++) f3.push(['S01', 'V1', f, '0.2', '0.1', '0.1'].join('\t'));
  const l3 = ['clip\tOnsetFrame\tOffsetFrame\tApexFrame\tau\temotion'];
  l3.push('V1\t30\t36\t33\tAU4+AU12\tHappiness');      // → 2 条标签，情绪 joy / emotionRaw Happiness
  l3.push('V1\t60\t\t62\t4;6\tRepression');             // → 无 OffsetFrame，回退 ApexFrame=62；未知情绪保留原文 → 2 条
  l3.push('V1\t10\t12\t\tAU4\t');                      // → 1 条，无情绪
  l3.push('V1\t20\t24\t\t\tAnger');                     // → 无 AU，跳过 noAu
  l3.push('V1\tbad\t25\t\tAU4\tFear');                  // → 起始时间非法，跳过 invalidStart
  const f3p = path.join(tmp, 'frames3.tsv');
  const l3p = path.join(tmp, 'labels3.tsv');
  const d3p = path.join(tmp, 'imported3.json');
  fs.writeFileSync(f3p, f3.join('\n'), 'utf8');
  fs.writeFileSync(l3p, l3.join('\n'), 'utf8');
  // --labels-fps 与 frames 不同（frames 默认 30，标签 10fps）以验证独立换算
  execFileSync(process.execPath, [SCRIPT, f3p, l3p, '--out', d3p, '--labels-fps', '10', '--fps', '30'], { cwd: ROOT, stdio: 'pipe' });
  const d3 = JSON.parse(fs.readFileSync(d3p, 'utf8'));
  const lp3 = d3.source.labelParsing;
  const l3a = d3.labels[0];
  const l3b = d3.labels[1];
  const l3apex = d3.labels.find((l) => l.au === 'AU4' && near(l.tStart, 6.0));
  check(
    '帧编号标签按 --labels-fps 换算且缺失 subject 时按唯一 session 回退',
    d3.frames.length === 90 && near(d3.frames[89].t, 89 / 30) && d3.labels.length === 5
      && l3a.subject === 'S01' && l3a.session === 'V1' && near(l3a.tStart, 3.0) && near(l3a.tEnd, 3.6)
      && l3b.au === 'AU12' && near(l3b.tStart, 3.0)
      && lp3.startColumn === 'OnsetFrame' && lp3.startUnit === 'frame' && lp3.endColumn === 'OffsetFrame' && lp3.apexColumn === 'ApexFrame',
    JSON.stringify({ labels: d3.labels, parsing: lp3 }),
  );
  check(
    'ApexFrame 回退 / 多写法 AU 列表 / 跳过原因计数',
    !!l3apex && near(l3apex.tEnd, 6.2)
      && d3.labels.filter((l) => near(l.tStart, 6.0)).map((l) => l.au).sort().join(',') === 'AU4,AU6'
      && lp3.apexFallbackRows === 1 && d3.source.skippedLabels === 2
      && d3.source.skippedReasons.invalidStart === 1 && d3.source.skippedReasons.noAu === 1,
    JSON.stringify({ apex: l3apex, parsing: lp3, skipped: d3.source.skippedLabels, reasons: d3.source.skippedReasons }),
  );
  check(
    '情绪同义词归一化保留原文，未知情绪不臆改',
    l3a.emotion === 'joy' && l3a.emotionRaw === 'Happiness'
      && l3b.emotion === 'joy' && l3b.emotionRaw === 'Happiness'
      && !!l3apex && l3apex.emotion === 'Repression' && l3apex.emotionRaw === undefined
      && lp3.emotionNormalizedRows === 1
      && d3.labels.some((l) => near(l.tStart, 1.0) && !l.emotion && l.emotionRaw === undefined),
    JSON.stringify(d3.labels.map((l) => ({ au: l.au, t: l.tStart, e: l.emotion, raw: l.emotionRaw }))),
  );

  /* ---------- 4. --labels-frames 强制无后缀 onset/apex/offset 按帧解释 ---------- */
  const f4 = ['subject,time,AU4,AU12'];
  for (let i = 0; i < 60; i++) f4.push(['S02', (i / 20).toFixed(3), '0.3', '0.3'].join(','));
  const l4 = ['subject,onset,apex,offset,au,emotion'];
  l4.push('S02,20,24,30,AU4,Astonishment'); // 20fps：1.0s → 1.5s；apex 24 不应作为结束
  const f4p = path.join(tmp, 'frames4.csv');
  const l4p = path.join(tmp, 'labels4.csv');
  const d4p = path.join(tmp, 'imported4.json');
  fs.writeFileSync(f4p, f4.join('\n'), 'utf8');
  fs.writeFileSync(l4p, l4.join('\n'), 'utf8');
  execFileSync(process.execPath, [SCRIPT, f4p, l4p, '--out', d4p, '--fps', '20', '--labels-frames'], { cwd: ROOT, stdio: 'pipe' });
  const d4 = JSON.parse(fs.readFileSync(d4p, 'utf8'));
  const l4r = d4.labels[0];
  check(
    '--labels-frames 将无后缀 onset/apex/offset 按帧解释',
    d4.labels.length === 1 && near(l4r.tStart, 1.0) && near(l4r.tEnd, 1.5)
      && d4.source.labelParsing.startColumn === 'onset' && d4.source.labelParsing.startUnit === 'frame'
      && d4.source.labelParsing.labelsFrames === true && l4r.emotion === 'surprise' && l4r.emotionRaw === 'Astonishment',
    JSON.stringify({ label: l4r, parsing: d4.source.labelParsing }),
  );

  /* ---------- 5. --adapter：自定义分隔符/表头/毫秒/显式 AU 列/emotionMap/溯源 ---------- */
  const f5 = ['part;clip;ms;mouth_lift;cheek_raise;drowsy;sharp;calm'];
  for (let i = 0; i < 31; i++) {
    f5.push(['S07', 'V9', (i * 1000 / 30).toFixed(2), (i === 15 ? '0.75' : '0'), (i === 15 ? '0.5' : '0'), '0', '0.9', '0.95'].join(';'));
  }
  const l5 = ['who;vid;begin_ms;finish_ms;peak_ms;codes;mood'];
  l5.push('S07;V9;500;800;650;AU12;Smug');
  l5.push('S07;V9;500;800;650;AU6;Rage');
  const adapter5 = {
    schema: 'microx-import-adapter', version: 1, name: 'custom-semicolon-ms',
    frames: {
      delimiter: ';', timeUnit: 'ms',
      columns: { subject: 'part', session: 'clip', time: 'ms', eyesClosed: 'drowsy', quality: 'sharp', stability: 'calm' },
      auColumns: { AU12: 'mouth_lift', AU6: 'cheek_raise' },
    },
    labels: {
      delimiter: ';',
      columns: { subject: 'who', session: 'vid', start: 'begin_ms', end: 'finish_ms', apex: 'peak_ms', au: 'codes', emotion: 'mood' },
      startUnit: 'ms', endUnit: 'ms', apexUnit: 'ms', emotionMap: { Smug: 'contempt', Rage: 'anger' },
    },
  };
  const f5p = path.join(tmp, 'frames5.csv');
  const l5p = path.join(tmp, 'labels5.csv');
  const a5p = path.join(tmp, 'adapter5.json');
  const d5p = path.join(tmp, 'imported5.json');
  const a5text = JSON.stringify(adapter5, null, 2);
  fs.writeFileSync(f5p, f5.join('\n'), 'utf8');
  fs.writeFileSync(l5p, l5.join('\n'), 'utf8');
  fs.writeFileSync(a5p, a5text, 'utf8');
  execFileSync(process.execPath, [SCRIPT, f5p, l5p, '--adapter', a5p, '--out', d5p], { cwd: ROOT, stdio: 'pipe' });
  const d5 = JSON.parse(fs.readFileSync(d5p, 'utf8'));
  const a5sha = createHash('sha256').update(Buffer.from(a5text, 'utf8')).digest('hex');
  const lp5 = d5.source.labelParsing;
  const l5a = d5.labels.find((l) => l.au === 'AU12');
  const l5b = d5.labels.find((l) => l.au === 'AU6');
  check(
    '--adapter 自定义分隔符/表头/毫秒/显式 AU 列/emotionMap',
    d5.frames.length === 31 && d5.labels.length === 2
      && near(d5.frames[0].t, 0) && near(d5.frames[15].t, 0.5) && near(d5.frames[30].t, 1.0)
      && near(d5.frames[15].au.AU12, 0.75) && near(d5.frames[15].au.AU6, 0.5)
      && d5.frames[15].eyesClosed === 0 && near(d5.frames[15].quality, 0.9) && near(d5.frames[15].stability, 0.95)
      && !!l5a && !!l5b && near(l5a.tStart, 0.5) && near(l5a.tEnd, 0.8) && l5a.subject === 'S07' && l5a.session === 'V9'
      && l5a.emotion === 'contempt' && l5a.emotionRaw === 'Smug'
      && l5b.emotion === 'anger' && l5b.emotionRaw === 'Rage'
      && lp5.startColumn === 'begin_ms' && lp5.startUnit === 'ms' && lp5.endUnit === 'ms' && lp5.apexUnit === 'ms'
      && lp5.emotionNormalizedRows === 2 && lp5.sessionFallbackRows === 0,
    JSON.stringify({ frame15: d5.frames[15], labels: d5.labels, parsing: lp5 }),
  );
  check(
    '--adapter source 记录适配器名称/schema/version/sha256 与解析来源',
    d5.source.frameDelimiter === ';' && d5.source.labelDelimiter === ';'
      && d5.source.adapter?.schema === 'microx-import-adapter' && d5.source.adapter?.version === 1
      && d5.source.adapter?.name === 'custom-semicolon-ms' && d5.source.adapter?.sha256 === a5sha
      && d5.source.frameParsing.timeColumn === 'ms' && d5.source.frameParsing.timeUnit === 'ms'
      && d5.source.frameParsing.frameColumn === null && d5.source.frameParsing.auSource === 'adapter'
      && d5.source.auColumns.AU12 === 'mouth_lift' && d5.source.auColumns.AU6 === 'cheek_raise',
    JSON.stringify({ adapter: d5.source.adapter, expected: a5sha, frameParsing: d5.source.frameParsing, auColumns: d5.source.auColumns }),
  );

  /* ---------- 6. --adapter：frame 单位、别名列与 Apex 帧回退、缺省 name ---------- */
  const f6 = ['P,Take,tick,AU4,AU12'];
  for (let tick = 1; tick <= 60; tick++) f6.push(['P', 'Take', tick, (tick === 21 ? '0.6' : '0.1'), (tick === 21 ? '0.4' : '0')].join(','));
  const l6 = ['moodclip,onset,apex,offset,au,emotion'];
  l6.push('Take,20,24,30,AU4,Calm');
  l6.push('Take,40,44,,AU12,joy');
  const adapter6 = {
    schema: 'microx-import-adapter', version: 1,
    frames: { columns: { subject: 'P', session: 'Take', frame: 'tick' } },
    labels: { columns: { session: 'moodclip' }, startUnit: 'frame', endUnit: 'frame', apexUnit: 'frame' },
  };
  const f6p = path.join(tmp, 'frames6.csv');
  const l6p = path.join(tmp, 'labels6.csv');
  const a6p = path.join(tmp, 'adapter-frames.json');
  const d6p = path.join(tmp, 'imported6.json');
  fs.writeFileSync(f6p, f6.join('\n'), 'utf8');
  fs.writeFileSync(l6p, l6.join('\n'), 'utf8');
  fs.writeFileSync(a6p, JSON.stringify(adapter6), 'utf8');
  execFileSync(process.execPath, [SCRIPT, f6p, l6p, '--adapter', a6p, '--out', d6p, '--fps', '20', '--frame-base', '1'], { cwd: ROOT, stdio: 'pipe' });
  const d6 = JSON.parse(fs.readFileSync(d6p, 'utf8'));
  const l6a = d6.labels[0];
  const l6b = d6.labels[1];
  const lp6 = d6.source.labelParsing;
  check(
    '--adapter frame 单位/别名列/Apex 回退/缺省 name',
    d6.frames.length === 60 && near(d6.frames[0].t, 0) && near(d6.frames[59].t, 2.95)
      && d6.labels.length === 2
      && l6a.subject === 'P' && l6a.session === 'Take' && near(l6a.tStart, 0.95) && near(l6a.tEnd, 1.45)
      && l6a.emotion === 'neutral' && l6a.emotionRaw === 'Calm'
      && l6b.au === 'AU12' && near(l6b.tStart, 1.95) && near(l6b.tEnd, 2.15) && l6b.emotion === 'joy' && l6b.emotionRaw === undefined
      && lp6.startColumn === 'onset' && lp6.startUnit === 'frame' && lp6.endColumn === 'offset' && lp6.endUnit === 'frame'
      && lp6.apexColumn === 'apex' && lp6.apexUnit === 'frame' && lp6.apexFallbackRows === 1 && lp6.labelsFrames === false
      && d6.source.frameParsing.frameColumn === 'tick' && d6.source.frameParsing.timeColumn === null
      && d6.source.frameParsing.timeUnit === 'sec' && d6.source.frameParsing.auSource === 'auto'
      && d6.source.adapter?.name === 'adapter-frames.json' && d6.source.adapter?.sha256 === createHash('sha256').update(Buffer.from(JSON.stringify(adapter6), 'utf8')).digest('hex'),
    JSON.stringify({ frames: [d6.frames[0], d6.frames[59]], labels: d6.labels, parsing: lp6, adapter: d6.source.adapter }),
  );

  /* ---------- 7. --adapter 非法配置结构/枚举/未知字段拒绝（退出 2） ---------- */
  const writeAdapter = (name, content) => {
    const p = path.join(tmp, name);
    fs.writeFileSync(p, typeof content === 'string' ? content : JSON.stringify(content), 'utf8');
    return p;
  };
  const badAdapterCases = [
    ['不存在的适配器文件', path.join(tmp, 'missing-adapter.json'), /无法读取文件/],
    ['非法 JSON', writeAdapter('bad-json.json', '{bad'), /不是有效 JSON/],
    ['顶层数组', writeAdapter('bad-array.json', []), /必须是 JSON 对象/],
    ['schema 错误', writeAdapter('bad-schema.json', { schema: 'other', version: 1 }), /schema 必须为 microx-import-adapter/],
    ['version 错误', writeAdapter('bad-version.json', { schema: 'microx-import-adapter', version: 2 }), /version 必须为 1/],
    ['name 非字符串', writeAdapter('bad-name.json', { schema: 'microx-import-adapter', version: 1, name: 123 }), /name 必须是字符串/],
    ['name 空字符串', writeAdapter('empty-name.json', { schema: 'microx-import-adapter', version: 1, name: '   ' }), /name 不能为空/],
    ['未知顶层字段', writeAdapter('bad-top.json', { schema: 'microx-import-adapter', version: 1, foo: 1 }), /未知顶层字段 foo/],
    ['未知 frames 字段', writeAdapter('bad-frames-key.json', { schema: 'microx-import-adapter', version: 1, frames: { foo: 1 } }), /frames 未知字段 foo/],
    ['未知 labels 字段', writeAdapter('bad-labels-key.json', { schema: 'microx-import-adapter', version: 1, labels: { foo: 1 } }), /labels 未知字段 foo/],
    ['frames 非对象', writeAdapter('bad-frames-type.json', { schema: 'microx-import-adapter', version: 1, frames: [] }), /frames 必须是对象/],
    ['frames.delimiter 非法', writeAdapter('bad-fdelim.json', { schema: 'microx-import-adapter', version: 1, frames: { delimiter: '|' } }), /frames\.delimiter/],
    ['labels.delimiter 非法', writeAdapter('bad-ldelim.json', { schema: 'microx-import-adapter', version: 1, labels: { delimiter: '|' } }), /labels\.delimiter/],
    ['frames.timeUnit 非法', writeAdapter('bad-tunit.json', { schema: 'microx-import-adapter', version: 1, frames: { timeUnit: 'min' } }), /frames\.timeUnit/],
    ['labels.startUnit 非法', writeAdapter('bad-sunit.json', { schema: 'microx-import-adapter', version: 1, labels: { startUnit: 'hour' } }), /labels\.startUnit/],
    ['labels.apexUnit 非法', writeAdapter('bad-aunit.json', { schema: 'microx-import-adapter', version: 1, labels: { apexUnit: 'seconds' } }), /labels\.apexUnit/],
    ['未知 frames.columns 键', writeAdapter('bad-fcol-key.json', { schema: 'microx-import-adapter', version: 1, frames: { columns: { foo: 'bar' } } }), /frames\.columns\.foo/],
    ['未知 labels.columns 键', writeAdapter('bad-lcol-key.json', { schema: 'microx-import-adapter', version: 1, labels: { columns: { foo: 'bar' } } }), /labels\.columns\.foo/],
    ['空列名', writeAdapter('bad-col-empty.json', { schema: 'microx-import-adapter', version: 1, frames: { columns: { time: '  ' } } }), /必须是非空列名/],
    ['未知 AU 键', writeAdapter('bad-au-key.json', { schema: 'microx-import-adapter', version: 1, frames: { auColumns: { AU99: 'x' } } }), /frames\.auColumns\.AU99/],
  ];
  const badStruct = [];
  for (const [label, file, re] of badAdapterCases) {
    const res = spawnSync(process.execPath, [SCRIPT, f4p, l4p, '--adapter', file], { cwd: ROOT, encoding: 'utf8' });
    if (res.status !== 2 || !re.test(res.stderr || '')) badStruct.push({ label, status: res.status, stderr: (res.stderr || '').slice(0, 140) });
  }
  const missingVal = spawnSync(process.execPath, [SCRIPT, f4p, l4p, '--adapter'], { cwd: ROOT, encoding: 'utf8' });
  if (missingVal.status !== 2 || !/需要参数值/.test(missingVal.stderr || '')) badStruct.push({ label: '--adapter 缺值', status: missingVal.status, stderr: (missingVal.stderr || '').slice(0, 140) });
  check(
    '--adapter 非法结构与枚举拒绝（退出 2）',
    badStruct.length === 0,
    JSON.stringify(badStruct),
  );

  /* ---------- 8. --adapter 引用缺失列/未知情绪目标/映射冲突拒绝（退出 2） ---------- */
  const baseAdapter = (patch) => ({ schema: 'microx-import-adapter', version: 1, ...patch });
  const badRefCases = [
    ['frames.time 缺失列', baseAdapter({ frames: { columns: { time: 'MissingTime' } } }), /frames\.columns\.time 指向的列 "MissingTime" 不存在/],
    ['frames.subject 缺失列', baseAdapter({ frames: { columns: { subject: 'NoSuchSubject' } } }), /frames\.columns\.subject 指向的列/],
    ['frames.auColumns 缺失列', baseAdapter({ frames: { auColumns: { AU4: 'NoSuchAU' } } }), /frames\.auColumns\.AU4 指向的列/],
    ['labels.start 缺失列', baseAdapter({ labels: { columns: { start: 'NoStart' } } }), /labels\.columns\.start 指向的列/],
    ['labels.end 缺失列', baseAdapter({ labels: { columns: { end: 'NoEnd' } } }), /labels\.columns\.end 指向的列/],
    ['labels.apex 缺失列', baseAdapter({ labels: { columns: { apex: 'NoApex' } } }), /labels\.columns\.apex 指向的列/],
    ['labels.au 缺失列', baseAdapter({ labels: { columns: { au: 'NoAU' } } }), /labels\.columns\.au 指向的列/],
    ['labels.emotion 缺失列', baseAdapter({ labels: { columns: { emotion: 'NoEmotion' } } }), /labels\.columns\.emotion 指向的列/],
    ['emotionMap 目标非情绪 key', baseAdapter({ labels: { emotionMap: { Smug: 'happy' } } }), /目标必须是已知情绪 key/],
    ['emotionMap 归一化键冲突', baseAdapter({ labels: { emotionMap: { Smug: 'contempt', 's m u g': 'anger' } } }), /emotionMap 键冲突/],
    ['emotionMap 空键', baseAdapter({ labels: { emotionMap: { '___': 'contempt' } } }), /emotionMap 含空键/],
  ];
  const badRefs = [];
  for (let i = 0; i < badRefCases.length; i++) {
    const [label, cfg, re] = badRefCases[i];
    const file = writeAdapter(`bad-ref-${i}.json`, cfg);
    const res = spawnSync(process.execPath, [SCRIPT, f4p, l4p, '--adapter', file], { cwd: ROOT, encoding: 'utf8' });
    if (res.status !== 2 || !re.test(res.stderr || '')) badRefs.push({ label, status: res.status, stderr: (res.stderr || '').slice(0, 160) });
  }
  check('--adapter 引用缺失列/情绪目标非法/映射冲突拒绝（退出 2）', badRefs.length === 0, JSON.stringify(badRefs));

  /* ---------- 9. --help 与缺参保护 ---------- */
  const help = spawnSync(process.execPath, [SCRIPT, '--help'], { cwd: ROOT, encoding: 'utf8' });
  const noarg = spawnSync(process.execPath, [SCRIPT], { cwd: ROOT, encoding: 'utf8' });
  check(
    '--help 退出 0 输出用法；缺参退出 2',
    help.status === 0 && /--labels-frames/.test(help.stdout) && /OnsetFrame/.test(help.stdout) && /--adapter/.test(help.stdout) && noarg.status === 2,
    JSON.stringify({ helpStatus: help.status, noargStatus: noarg.status, stderr: noarg.stderr }),
  );
} catch (err) {
  check('数据工具执行无异常', false, String(err?.message || err));
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
}

console.log('\n===== 数据接入工具回归 =====');
let pass = 0;
for (const c of checks) {
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : '  → ' + c.detail}`);
  if (c.ok) pass += 1;
}
console.log(`\n结果：${pass}/${checks.length} ${pass === checks.length ? 'ALL PASS' : 'FAILED'}`);
process.exit(pass === checks.length ? 0 : 1);
