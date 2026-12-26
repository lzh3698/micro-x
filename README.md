# MICRO-X · 微表情实时分析仪

一个**完全在浏览器本地运行**的微表情 / 面部动作单元（AU）分析工具。它用摄像头追踪面部肌肉的快速变化，捕捉持续时间很短的表情"泄漏"，并把结果转译成可读的心理活动线索与表里一致性指标。

> ⚠️ 这不是读心术，也不是测谎仪。输出是概率性行为线索，不能用于心理诊断、审讯、招聘筛选或任何对他人不利的决策。详见文末「边界与伦理」。

---

## 一、快速开始

### 方式 A：双击脚本（推荐）

双击 `start.bat`，脚本会自动选择 Python 或 Node.js 启动本地服务器，并打开：

```
http://localhost:8765/
```

### 方式 B：手动启动

```bash
# Python 3
python -m http.server 8765

# 或 Node.js
node server.js 8765
```

然后浏览器访问 `http://localhost:8765/`。

> 必须通过 `http://localhost` 或 HTTPS 打开。直接用 `file://` 双击 `index.html` 时，浏览器会因安全策略拒绝摄像头与 ES Module 加载。

> `start.bat` 优先使用 Node.js 18+ 启动 `server.js`（带 COOP/COEP、正确 MIME、ETag/304 缓存校验与 gzip/br 压缩），没有 Node 时才回退 Python；启动前会检查端口占用，并等待服务器就绪后再打开浏览器。服务器只监听 `127.0.0.1`（本机 `localhost`），不接受局域网其他设备访问；用手机当摄像头请走文末的 USB / 虚拟摄像头方案，不要依赖局域网直连。可用 `start.bat 8766` 指定其他端口。

### 首次使用

1. 点击「启动摄像头」，允许权限；首次使用会在本地加载模型 + 推理运行时（约 23MB，1–3 秒）。
2. 状态变为「实时分析中」后，正对镜头，让整张脸进入取景框；光线均匀、不要遮挡。
3. 首次进入会做一次 **8 秒中性基线校准**：放松面部，不要刻意笑或皱眉。也可以跳过，系统会改用自适应基线。
4. 观察右侧「心理活动解读」与底部事件流；点「校准」可以随时重新采集基线。
5. 想体验“刺激—反应”式演示，点「引导观察」，按 4 段提示词回忆不同情境，结束后会对比各段的面部变化。
6. 没有摄像头？点击「演示模式」，用合成面部信号完整体验分析链路；引导观察也支持演示模式。
7. 帮助面板中可「撤回同意」或「删除全部本地数据」（同时清除显示/语言偏好与视线中心基线）。

> 展厅 / 无人值守场景可打开 `http://localhost:8765/index.html?demo=1`：页面会先显示使用边界确认框，同意后自动进入演示模式。`?kiosk=1&accept=1` 提供全屏吸引屏、自动演示、可配置定时/空闲清零（`resetSec/idleSec/attractSec`）、异常自动恢复与访客数据隔离，详见 `docs/展台部署.md`。第七十八批新增展台短时稳定性巡检：先启动 `node server.js 8765`，再运行 `node scripts/soak_kiosk.mjs --seconds 60 --reset-every 20 --out soak-report.json`（或 `npm run soak:kiosk -- ...`；无头浏览器 + 合成演示信号，周期采样运行率/重置恢复/标注隔离/异常/JS 堆并输出 `microx-kiosk-soak` 报告；**不替代真实展台 10 分钟/24 小时现场长稳验证**）。
>
> 顶栏 `EN / 中文` 按钮可即时切换中英文（无需刷新并记住选择）：主界面静态标签/title/aria、动态按钮、状态栏、多人脸清单、判读叙事（已结束/待机/无脸/异常/校准等相位即时重译）、运行时 toast 与确认提示、报告/审核/回放/引导观察/事件详情文案随语言更新；JSON `meta.language`、事件 CSV/精修 CSV/标注集 CSV 表头及情绪名跟随当前语言；schema 校验/备份导入/置信度校验错误、错误码英文描述、IndexedDB/Worker/FaceLandmarker/插件运行错误、图表等待文案与演示画布水印（`SYNTHETIC SIGNAL · DEMO MODE`）也已英译，仅开发者控制台日志/离线训练说明等内部文本保留中文。
>
> 高级开关：`?delegate=cpu` 可强制使用 CPU 推理（`?delegate=gpu` 优先 GPU（MediaPipe WebGL 后端），不可用时自动回退 CPU 并提示；默认 `auto` 先 GPU 后 CPU）；`?render=worker` 把雷达图、时间曲线、实时叠加层与演示模式合成人脸移交 OffscreenCanvas Worker 绘制（不支持的环境自动回退主线程，不影响分析链路）；`?confidenceCalib=./models/confidence-calibration.json` 加载由会话 JSON + 审核标注集在本地拟合的置信度校准（`npm run calibrate:confidence -- session.json annotation-set.json --out ...`），启用后判读/事件显示「校准命中概率」并导出 `confidenceRaw`（`models/confidence-calibration.sample.json` 仅为合成冒烟夹具）。导出 JSON 的 `meta.model` / `meta.rendering` / `meta.confidenceCalibration` 分别记录后端偏好、WebGPU 能力探测与图表/叠加层渲染路径及统计（`rendering.charts` / `rendering.layers`）、置信度校准状态与 ECE/Brier。
>
> 多人同框且已获得所有在场者同意时，可打开 `?multiface=1`（或 `?multiface=2`~`5` 指定上限；`0` 关闭）启用**多人脸独立分析**：最多跟踪 5 张脸，每张脸拥有独立的检测器、自适应基线、门控、事件与判读（`F1…F5`），右上角显示人数徽标与轨道清单，点击画面人脸包围盒或点击清单轨道行可固定主读焦点（不影响其他脸的独立分析），每行右侧“暂停/恢复”按钮可暂停未同意/撤回同意者的分析（暂停期间不输出该脸的 AU/事件/判读，恢复后以新基线重新开始）；全局 8 秒中性校准在该模式下停用，`?worker=1` 也会被忽略。默认（不带 `?multiface`）仍只分析最大人脸主体，其余人脸遮罩不输出 AU/事件。

**快捷键**：`Space` 启停/继续 · `M` 镜像 · `S` 截屏 · `E` 报告 · `D` 演示 · `Esc` 关闭弹窗

### 用手机当摄像头

- **最稳：USB / 虚拟摄像头**。手机装 DroidCam、IRIUN 等，电脑浏览器会把手机识别成普通摄像头，帧率和曝光更可控。
- **手机直接开网页**：必须 HTTPS。同一 Wi-Fi 下用 `http://192.168.x.x` 打开，浏览器会拒绝摄像头权限。
- **60fps**：Android Chrome 支持较好；iPhone Safari 对高帧率支持有限。光线要足，避免运动模糊。

---

## 二、它到底在测什么

### 1. 面部追踪

- 模型：MediaPipe **FaceLandmarker**（本地 `models/face_landmarker.task`）
- 输出：478 个三维关键点 + 52 组面部混合形状（blendshapes）+ 头部姿态矩阵
- 频率：实时模式向浏览器请求 60fps，实际采集帧率显示在画面右上角；演示模式约 30fps。普通 30fps 摄像头会漏掉更短的微表情，界面会给出提示。
- 时间基（ACC-09）：实时推理由 `requestVideoFrameCallback` 驱动（不支持时回退 rAF + `video.currentTime`），帧时间戳以视频帧 `mediaTime/currentTime` 对齐、会话重置/暂停/后台切换时同步平移基准；显式跳过重复帧并统计丢帧（报告/JSON 的 `droppedFrames/duplicateFrames`）。实测 fps 持续低于 40 时每个会话提示一次。`node scripts/fps_compare.mjs` 可量化 30fps 与 60fps 对同一脉冲的召回/延迟差异（当前合成场景：F1 0.96→1.00，召回 +7.7%，p95 判定延迟 −16.6ms）。

### 2. 映射为 16 个动作单元（AU）

| AU | 名称 | 主要信号 |
|----|------|----------|
| AU1 | 内眉上扬 | `browInnerUp` |
| AU2 | 外眉上扬 | `browOuterUpLeft/Right` |
| AU4 | 眉间下压 | `browDownLeft/Right` |
| AU5 | 上睑提肌 | `eyeWideLeft/Right` |
| AU6 | 颧部收紧 | `cheekSquintLeft/Right` |
| AU7 | 眼睑收紧 | `eyeSquintLeft/Right` |
| AU9 | 鼻梁皱起 | `noseSneerLeft/Right` |
| AU10 | 上唇上提 | `mouthUpperUpLeft/Right` |
| AU12 | 嘴角上扬 | `mouthSmileLeft/Right` |
| AU14 | 酒窝收紧 | `mouthDimpleLeft/Right` |
| AU15 | 嘴角下压 | `mouthFrownLeft/Right` |
| AU17 | 下巴上提 | `mouthShrugLower`（仅下唇/下巴上推；`mouthShrugUpper` 偏上唇/鼻翼，不计入） |
| AU20 | 嘴唇拉伸 | `mouthStretchLeft/Right` |
| AU23 | 嘴唇收紧 | `mouthPressLeft/Right` |
| AU25 | 双唇分开 | 上下唇几何距离 / 嘴宽 |
| AU26 | 下颌下垂 | `jawOpen` + 几何校正 |

同时计算：左右不对称度（单侧微笑 / 轻蔑）、虹膜视线偏移、头部偏航/俯仰、眨眼事件、画面质量。

**关键点几何特征与融合（ACC-03/19）**：`assets/js/geometry.js` 从 478 个关键点计算 10 项以两眼外角距离（IOD）归一化、按 yaw/pitch 余弦做透视补偿的几何量（眼裂开度、内/外眉-眼距离、嘴宽、唇缝、唇厚、嘴角相对唇线高度、下颌位移、鼻翼宽、颊部间距）；校准阶段在中性样本上建立几何基线（中位数/MAD），实时按相对变化估计 AU1/2/4/6/7/9/10/12/14/15/20/23/25/26，并以 **0.10–0.20 的保守权重**融入 blendshape AU；未校准或无几何基线时完全不参与，原始 `geometry` 特征随帧输出并在 JSON `meta.calibration.geometry`、`meta.config.geometryFusion` 中可复现。真实摄像头下几何阈值仍需按 FACS/OpenFace 伪标签验证（`scripts/validate_au.mjs`）。

### 2.5 个体中性校准

首次启动会采集 8 秒中性表情，计算每个 AU 的中位数与 MAD（稳健噪声），作为个人基线：

- 基线用于调整检测的触发阈值，并在情绪解码前从 AU 中扣除个人中性水平，缓解“有人天生嘴角高、有人习惯皱眉”造成的偏差；情绪分数仍会受静态面部特征与校准质量影响；
- MAD 用于抬高该用户的触发阈值，减少自然抖动造成的误报（阈值有上限，噪声很大时灵敏度会受限）；
- 校准可跳过，系统会退回自适应基线（有旧基线时沿用旧基线）；点**实时画面卡片右上角的「校准」**可随时重做；已有档案基线时新会话直接沿用，不再强制重新校准；
- 校准还会在合格样本上拟合左右不对称的头姿偏置模型（`asymModel`），用于扣除歪头/侧脸对轻蔑判定造成的系统偏差；样本中头姿变化不足时只保留中性截距，不拟合斜率；
- 校准采样带质量门控（正脸、闭眼/眨眼、明显笑容、画质不达标会被剔除并记录原因；允许轻微/自然微张口）；校准后检测器有约 0.35s 预热期避免首帧假事件；若静息抖动相对校准 MAD 持续显著升高（>1.5×，即 >50%），界面会提示重新校准；
- 分层中性基线：校准样本按「口部状态（闭口 / 微张）× 注视（居中 / 偏移）」分桶，达到 30 帧的桶保存各自 AU 中位数/MAD；实时解码按当前状态选用对应层，样本不足时回退全局基线；分层信息随 JSON `meta.calibration.layers` 导出；档案基线在每次会话开始自动重放（已修正 REV-01/02）。

### 3. 微表情检测（`assets/js/detector.js`）

对每个触发型 AU 维护两条包络：

- **fast**：约 65ms 时间常数，跟随肌肉的快速起落
- **base**：Holt 双指数平滑（level + trend），吸收缓慢的表情变化，避免“慢慢变大的微笑”被误判为微表情

在进入检测器之前，`assets/js/gating.js` 会先做**伪迹门控前置化**：眨眼期间（及约 0.12s 恢复窗）把易受眨眼串扰的 AU（AU5/6/7/12/14/20/23/25/26）拉回眨眼前基线；用 AU25/AU26 与口部 AU 的共变计算 oral 活动度，说话/咀嚼时抬高口部触发 AU 的启动阈值并加强 oral 伪迹判定；头动（stability）与画质（quality）用滑动 EMA 联合门控，低信任帧把 AU 拉回基线；仅在可靠帧上缓慢更新基线。

当 `fast − base` 越过阈值，开启一次 **excursion（偏移）**；回落后结算：

- 峰值 ≥ 阈值、持续 ≥ 50ms 才记为事件
- 持续时间 **≤ 500ms → 微表情（micro）**
- ≤ 950ms → 细微表情（subtle）
- 更长 → 宏观表情（不进入微表情事件流）
- 眨眼、头部晃动、画质过低 → 标记为伪迹：不进入事件统计、不写实时判读（眨眼事件直接丢弃；头动/画质伪迹仍保留在事件列表与导出中并带“伪迹/是否伪迹”标记，可自行筛选）
- 噪声自适应除校准 MAD 外，还维护每个 AU 静息残差的**滑动 MAD**（稳健分位数），以对偶发尖峰不敏感的方式抬高阈值；检测器同时维护**慢包络**（τ=0.12s，多尺度捕捉较慢/持续的低幅变化）与**CUSUM 累积量**（漂移 `k=0.5×startTh`、阈值 `h=2.4×startTh`），快包络、CUSUM 与慢包络任一满足条件且稳定性达标即可开启偏移；结算时记录**模板匹配分**（快升慢降模板）、`cusumPeak`、`slowPeak` 与**协同 AU 证据**：单 AU 且形态不够快时要求峰值 ≥ 1.35×minPeak，否则拒绝为 `rejectedSingleWeak`，多 AU 联合激活则可放行慢弱事件；相关阈值集中在 `DETECTOR_CONFIG`，仍待真实标注集学习

检测器只依赖 AU 时间序列，所以演示模式和自检可以复用同一条链路。

### 4. 情绪解码（`assets/js/psych.js`）

用 8 个情绪原型做加权匹配：愉悦、悲伤、愤怒、恐惧、惊讶、厌恶、轻蔑、焦虑。

- 每个原型是一组 AU 权重（例如愉悦 = AU6×0.9 + AU12×1.0 + AU25×0.3）
- 输出的是 **0–100 的相对强度**，不是概率
- 轻蔑额外依赖**相对不对称**（`|L−R|/(L+R+ε)` 超过阈值才计入，并对 yaw/roll 轻微差异与颧部收紧做负证据抑制）；校准阶段会在中性样本上拟合“头姿（yaw/roll）→ 左右不对称偏置”的线性模型，实时扣除歪头造成的系统偏差（`assets/js/asym.js`，模型随校准写入 JSON `meta.calibration.asymModel`）；实时检测器对成对 AU 的左右通道分别做 fast/base 包络与偏移检测，事件携带 `sides` 证据（`bilateral` 双侧 / `left` 左侧主导 / `right` 右侧主导），详情弹窗与 JSON 导出可见，单侧弱激活不会被双侧平均抹掉
- 嘴角上扬但 AU6 缺失时，愉悦强度只做平滑降权（不再腰斩）→ 闭口笑/礼貌笑仍输出“愉悦/社交微笑”
- 厌恶加入负证据：嘴角明显上扬（正在笑，如露齿笑带动上唇/鼻翼）时抑制厌恶；仅 AU10 上提不会单独触发厌恶
- **数据驱动情绪模型（ACC-07，实验性可选）**：默认仍用上述可解释原型；可用 `?emotionModel=./models/emotion-model.sample.json` 显式加载离线训练的轻量 MLP（`assets/js/emotion-model.js`，16 AU → 标准化 → 12 隐层 tanh → 8 类 softmax + 温度缩放 + 拒识）。`models/emotion-model.sample.json` 仅由合成原型-噪声数据训练用于验证管线（不得当真实模型）；真实数据用 `scripts/train_emotion_model.mjs emotion_dataset.json --out models/emotion-model.json` 训练并按受试者留出验证，输出验证准确率/ECE/NLL。模型置信度低于 0.35 或前两名分差 <0.05 时拒识为“平静/未定”，加载信息写入 JSON `meta.emotionModel`
- **共激活冗余去重（ACC-08）**：高度相关的 AU 对同时活跃时按冗余系数扣除重复量（AU6↔AU7 0.35、AU12↔AU14 0.25、AU25↔AU26 0.50），原型匹配与实时泄漏累加都去重；事件分组合并窗口统一读取 `TIMING_CONFIG.mergeWindowSec=0.32s`、确认延迟 `groupWindowSec=0.42s`；情绪分布百分比分母统一为非中性有效事件，并单列中性事件数
- 分数低于 0.075 拒识为“平静”；前两名分差过小时标记 `ambiguous`（难以区分），避免硬下结论

### 5. 表里一致性与心理判读

- **表层表情**：AU 的 1.8s 慢速均值 → 社会面具 / 持续表情
- **内在泄漏**：微表情事件的 AU 组合
- 两者做余弦相似度比较 → **事件掩饰指数 / 表里一致度**
- 再结合压力、唤醒度、认知负荷、眨眼频率，套用可解释规则生成文字判读

> 指标口径说明：HUD 上的「瞬时一致性」是当前全脸情绪解码与 1.8 秒表层均值的瞬时一致程度；事件详情里的「事件掩饰指数」是该事件 AU 组合与表层表情的比较，二者不是同一个量。「证据充分度」由泄漏强度、激活 AU 数量、画质与稳定性启发式计算（0–90%），不是概率；没有任何泄漏证据时显示「证据不足」，并按数值给出「低置信（<35%）/ 中等置信 / 高置信」分档，低置信判读会附带“证据较弱，请勿据此下结论”的弱化提示。`assets/js/reliability.js` 提供离线可靠性分箱、ECE/Brier 与 Platt 缩放工具；外部数据集带情绪标签时 `benchmark.mjs` 会输出情绪校准曲线与 Platt 参数，但当前运行时置信度仍是未校准的启发式值。表层的 1.8 秒慢速均值使用扣除个人校准基线后的 AU，因此校准后平静状态不会因天生嘴角高而被判为愉悦。

示例判读：

> **表面配合，内里抵触** — 表层维持着笑意，但瞬间泄漏出愤怒信号（AU4 眉间下压 · AU7 眼睑收紧）。说明对当前内容并不认同，只是不愿直接冲突。

---

## 三、界面说明

| 区域 | 内容 |
|------|------|
| 实时画面 | 面部轮廓、活跃 AU 热区、微表情闪现提示 |
| 心理活动解读 | 表层表情、内在泄漏、文字判读、行为倾向、置信度 |
| 情绪频谱 | 雷达图（实线=内在，虚线=表层）+ 八类情绪强度 |
| 面部动作单元 | 16 个 AU 的实时强度与近 5 秒峰值 |
| 微表情事件流 | 最近 60 秒泄漏/压力曲线（会话早期自适应时间窗口）+ 可点击的事件卡片（最多保留 300 张，与事件缓存上限一致，不限于 60 秒窗口） |
| 底部控制台 | 启停、演示、引导观察、灵敏度、摄像头选择、报告、重置 |

点击任意事件卡片，可以查看该次微表情的 AU 组合、情绪原型匹配、表层表情、掩饰指数与截图。

「生成报告」支持（报告正文会同时列出会话时长、有效分析时长、无信号间隙与个体校准/阈值表）：

- **导出 JSON**：`summary`（会话时长 `durationSec` 与事件 `startSec` 同一时间基，另给 `analysisDurationSec` 与平均值口径）+ 全部缓存事件 + 每类情绪分数 + `meta`（灵敏度、触发阈值、校准值及其换算出的有效阈值、模型 hash、采集参数、CSV 单位说明）
- **导出 CSV**：事件表（Excel 可直接打开），含 `伪迹`、`是否伪迹`、`有效` 列；`AU_activation(0-1)` 是检测器激活量（fast − base），`AU_intensity(原始AU峰值,0-1)` 是峰值时的原始 AU 强度，二者语义不同
- **导出逐帧 AU**：每行含 `valid` 列（`face` 有效人脸帧 / `no-face` 无人脸或推理异常间隙占位，AU 为 0、每 0.25 秒一行 / `calibration` 校准采样），另有 16 个 AU、质量、头姿、视线、眨眼，便于研究复核时间轴空洞
- **两遍式回溯精修（离线）**：生成报告/导出时对缓存的逐帧数据做第二遍非因果分析（零相位平滑、双向基线、完整未来上下文联合判定与边界修正），事件标记 `refined/provisional`；报告展示实时事件与精修事件的一致率与边界偏移对照，可单独「导出精修事件 CSV」，JSON 的 `refinement` 字段同时保留实时事件（`events`）与精修事件（`refinement.events`）
- **打印 / 存为 PDF**

受浏览器内存限制，导出保留的是**缓存中的数据**：事件最多保留最近 300 条、逐帧数据缓存上限 30000 行、缩略图 18 张、曲线 600 点。逐帧缓存写满后不再停止记录，而是把已有行按每 2 行保留 1 行（并保留最后一行）原地抽稀后继续追加：**完整会话时间轴保留，越早的帧越稀疏**，报告/JSON 的 `meta.rawFrameStorage.decimations` 与 `summary.truncated.rawFrames` 会记录抽稀次数；事件/缩略图/曲线超限仍会明确提示截断。所有导出都在本地生成，不会上传。

### 引导观察（刺激—反应演示）

点底部「引导观察」，按 4 段提示词进行：

1. **自然基线**：放松，随便聊几句。
2. **压力回忆**：回忆一件让你有压力的事，不用说出来。
3. **愉悦回忆**：回忆一件真心开心的事。
4. **克制观察**：想一件不太想让别人知道的小事，但保持表情平静。

每段 10–12 秒，结束后会把各段的压力、负荷、AU 变化与自然基线对比，生成一份保守结论；结果弹窗同时显示「主动探测分析包（合成工具链）」区块（有效步骤/MAP/平均 EIG/熵下降/离线复算一致性/任务时间轴），并可用「导出分析包」下载 `microx-active-probe-export` JSON（含任务日志与可离线复算的后验分析，可交 `node scripts/active_probe_eval.mjs analyze` 复算）。

它演示的是**刺激—反应**分析：同一个人的不同情境下，面部反应会变化。这不是读心，也不能判断对方是否说谎。

可选探测模式（URL 查询参数；默认仍是上面的固定四段，既有文案与行为不变）：

- `?probe=adaptive`：在 8 项任务电池（自然基线/压力回忆/愉悦回忆/克制观察 + 认知负荷·倒减/双任务 + 问答·开放题 + 博弈·分配决策）中按后验期望信息增益（EIG）自适应选择最多 6 段，每段结束按贝叶斯更新后验并选择下一任务。
- `?probe=randomized`：完整 8 任务电池的确定性随机化区组顺序（同 `?probeSeed=N` 可复现，默认 42）。
- 会话 JSON 导出的顶层 `activeProbe` 在有探测日志/结果时附带同一分析包（未运行探测时为 `null`），可直接离线复算。

探测任务电池、合成似然表、响应量化与合成被试模拟均为合成/启发式工具链验证，不代表真实读心、真实准确率、真实被试效应、临床诊断或测谎结论（真实数据仍待 ACC-02）。

---

## 四、灵敏度

底部滑块范围 `0.5× – 2.0×`：

- 调高：更容易捕捉微小、短暂的变化，但误报也会增加
- 调低：只保留幅度较大的事件，适合光线较差或面部距离较远

默认 `1.0×`。阈值公式：

```
start = max(0.048, 0.085 / 灵敏度)
minPeak = max(0.085, 0.145 / 灵敏度)
```

---

## 五、算法自检

帮助面板（右上角 `?`）→「运行自检」。

它向检测器注入 3 组、共 7 个已知 AU 脉冲（AU4/AU7/AU23、AU9/AU10、AU12/AU6），检查：

- 检出率（要求 ≥ 80%）
- 平均判定延迟
- 注入区间外的误报数

这是验证"整条链路是否正常"的最快方式，不依赖摄像头（自检输出会逐 AU 列出检出/延迟与误报类型）。命令行可运行更完整的 44 项模块自检：`node tests/selftest.mjs`（额外覆盖 60fps 短脉冲、眨眼伪迹标记、onset/apex/offset 快慢结构判定、10fps 低帧率检出、轻量 HMM 时序模型、ACC-13 笑容误判 8 组回归、reset 保留校准/预热期不误报、闭眼未睁开时 blink 伪迹、ACC-16 头姿归一化不对称与左右通道独立检测、ACC-04 伪迹门控前置化、ACC-05 滚动 MAD、联合证据、CUSUM 与多尺度峰值、ACC-14 两遍式回溯精修、ACC-11 置信度校准工具与低置信拒识提示、ACC-08 共激活去重与分组口径、ACC-07 数据驱动情绪模型推理、ACC-03/19 关键点几何特征与融合、REV-30 逐帧缓存自适应抽稀、EXT-E-04 错误码与诊断日志、EXT-C-08 延迟分位数与端到端摘要、EXT-A-01 多人脸独立分析（事件不串人/独立检测器与判读、稳定 ID/TTL/重新编号、超限丢弃最小脸、每脸自适应基线与暂停/恢复、主读选择/resetStreams/摘要）、EXT-F-02 i18n 消息本地化/占位符/缺失回退/情绪名本地化/判读叙事与 AU 名称双语、EXT-D-02 推理后端偏好/尝试顺序/回退标记、ACC-11/EXT-B-05 置信度校准拟合/ECE·Brier 改善/无证据与退化保护/多人脸接线；不依赖浏览器、服务器或 Edge）。

### 开发测试（可选）

仓库内附了以下自动化冒烟/回归测试，不需要 `npm install`（无第三方依赖），但运行环境要求：

- **Node.js 22 或更高**（脚本使用内置 `WebSocket` 与 `fetch`）；
- 本机安装 **Microsoft Edge**（默认路径 `C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`）；如安装在其他位置，设置环境变量 `MICROX_EDGE` 指向浏览器可执行文件即可，无需改代码；
- 浏览器测试需先启动本地服务器（`node server.js 8765` 或 `python -m http.server 8765`），或直接运行 `node tests/run-all.mjs`（8765 未启动时会自动拉起并在结束时关闭）；
- 脚本通过 Edge 无头模式与 DevTools 协议驱动页面，调试端口动态分配，不占用固定端口；`tests/server.mjs` 仅用 Node `http`，不需要浏览器。

```bash
# 1. 纯算法自检（无需服务器/浏览器）：44 项模块断言，失败时退出码非 0
node tests/selftest.mjs
# 核心 ESM 统一出口与本地核心包元数据（EXT-D-08 / EXT-E-09，纯 Node）：无 DOM 导入/出口面/纯模块链路/private 包清单
node tests/core_api.mjs
# 可复现包脚本回归（EXT-B-10，纯 Node）：一致复算 / 篡改检测 / 缺文件报错
node tests/reproduce.mjs
# 同一组断言的浏览器版本（可选）：
# http://localhost:8765/tests/selftest.html
# 服务端回归（无需浏览器）：畸形 Cookie 存活 / token 重定向保留 query / .md Content-Type / 受限目录拦截
node tests/server.mjs
# 诊断脚本（需要服务器 + Edge）：演示会话逐秒观测 + 6 项断言
node tests/diag.mjs

# 2. UI 端到端：演示模式 → 事件 → 详情弹窗 → 报告
node tests/e2e.mjs

# 3. 摄像头链路：fake device → 启停 / 暂停 / 无人脸降级 / 设备断开
node tests/camera.mjs

# 4. 关键回归：镜像初态 / 暂停→重置→继续 / Ctrl+D / 演示引导观察 / 报告 / 导出
node tests/regress.mjs

# 5. 校准回归：完成（注入样本）/ 跳过沿用旧基线 / headHistory 清空
node tests/calibration.mjs

# 6. 2026-12-20 复核项回归：基线跨会话保持、跨会话隔离、回放互斥、时序模式、X/Space 快捷键、?demo=1 同意后自动演示、撤回同意、内存压力降级、错误码、kiosk 清零隔离
node tests/rev.mjs

# 6b. 视觉回归基线（需要服务器 + Edge）：演示脸 4 个确定性时刻 160×90 RGB 差分（确认变更后用 --update 更新）
node tests/visual.mjs

# 6c. Web Worker 后处理回归（EXT-D-01）：?demo=1&worker=1 下 Worker 应用/事件/暂停/恢复
node tests/worker.mjs

# 6d. 多人脸独立分析回归（EXT-A-01）：?multiface=1 下假摄像头实时会话 + 调试合成帧注入，
#     验证每脸独立事件/基线/判读、点击固定主读、点击清单暂停/恢复单脸、徽标/清单、JSON/CSV/报告导出与 schema 自检
node tests/multiface.mjs

# 6e. 中英双语与导出跟随语言回归（EXT-F-02）：静态/动态文案无刷新切换、报告英文与弹窗重绘、
#     JSON/CSV/精修 CSV 导出语言、schema 自检/英文校验与导入错误、演示画布英文水印、语言持久化
node tests/i18n.mjs

# 6f. 推理后端与 OffscreenCanvas 渲染回归（EXT-D-02）：?delegate=cpu/gpu/auto 切换/回退与 WebGPU 探测、
#     ?render=worker 雷达图/曲线/实时叠加层/合成演示人脸 Worker 绘制统计、OffscreenCanvas 不可用时回退主线程
node tests/render.mjs

# 6g. 置信度校准工具（ACC-11 / EXT-B-05）：会话 JSON + 标注集 → Platt + 可靠性分箱/ECE/Brier；
#     --diagram 输出自包含可靠性图 SVG（--lang en 英文标签）；纯 Node 回归
node scripts/calibrate_confidence.mjs microx-session-*.json microx-annotation-set-*.json --out models/confidence-calibration.json --diagram reliability.svg
node scripts/calibrate_confidence.mjs microx-session-*.json microx-annotation-set-*.json --diagram reliability-en.svg --lang en
node tests/calibration_tools.mjs

# 6h. 运行时置信度校准浏览器回归（ACC-11 / EXT-B-05）：?confidenceCalib= 加载/应用/导出、未加载不变、404/结构非法回退；
#     报告弹窗置信度校准区块（Platt/ECE·Brier、可靠性图 SVG、分箱表、导出 SVG）与英文即时重绘
node tests/confidence.mjs

# 6i. 情绪模型训练与 LOSO 交叉验证工具（ACC-07 / ACC-12 / ACC-18，纯 Node）：
#     按受试者留一交叉验证输出每折/汇总 accuracy、balanced accuracy、NLL、ECE、Brier 与最差受试者
node scripts/loso_eval.mjs --synthetic --epochs 20 --hidden 8
node scripts/loso_eval.mjs emotion_dataset.json --out loso-report.json
node tests/loso_tools.mjs

# 6j. 合成压力回归（ACC-04 / ACC-05 / ACC-13 / ACC-14，纯 Node）：
#     说话/咀嚼口部共变门控、30s 漂移/噪声与低帧率断流、204 组合笑容矩阵、长会话精修弱证据/伪迹剔除
node tests/stress.mjs

# 6k. 公平性分层审计帮助面板与报告弹窗 UI 警告（EXT-B-06）：导入合成 subject_eval JSON → 描述性差距警告/分层指标表/
#     禁止泛化提示、报告弹窗独立「导入的数据集评测」区块、切英文即时重绘无中文残留、非法报告保留有效报告；浏览器回归
node tests/fairness_ui.mjs

# 7. 参数调优/消融（ACC-10）：灵敏度网格 + per-AU 指标 + 实时/精修对照；可传入外部标注数据集
#    --ablate 运行 5 个特征消融（cusum/multiscale/jointEvidence/singleWeakReject/rollingNoise），
#    --ablate-features 限定子集，--out 写入可复现配置报告；纯 Node 回归 tests/tune_tools.mjs
node scripts/tune_params.mjs
node scripts/tune_params.mjs dataset.json --sens 0.75,1,1.25,1.5,2 --ablate --out tune-report.json
node tests/tune_tools.mjs

# 8. 验证闭环（ACC-12）：审核标注 → 评测数据集 → benchmark / tune；双人标注一致性（Cohen's κ）
#    benchmark 输出事件级指标 + 帧级 spotting UF1/UAR + model 版本/sha256 + 外部 dataset.sha256 与精确预测区间 tStart/tEnd；纯 Node 回归
node scripts/build_dataset.mjs raw.csv annotation-set.json --subject S01 > dataset.json
node tests/benchmark.mjs dataset.json
node tests/benchmark_tools.mjs
node scripts/annotation_agreement.mjs raterA.csv raterB.csv

# 8a-0. 评测数据集质量门禁（ACC-02 / ACC-12 / ACC-18，第七十五批）：检查数据集 JSON 的结构错误
#       （非法帧/标签/AU 值）与样本量风险（缺 subject、非单调/重复时间、断流、AU 越界、标签越界/重复、
#       受试者/按 AU 正例/情绪类别不足、subjectMeta 缺失、syntheticOnly），输出 microx-dataset-quality 报告与 readiness；
#       --strict 存在 error 退出 1，--fail-on-warn 存在 error/warning 退出 1；纯 Node 回归 tests/lint_tools.mjs 6/6
node scripts/lint_dataset.mjs dataset.json --out lint-report.json
node scripts/lint_dataset.mjs dataset.json --require-subjects --strict --min-subjects 30 --min-au-positives 100
npm run lint:dataset -- dataset.json --fail-on-warn

# 8a. 标注一致性统计升级（EXT-B-01 / ACC-12，第七十三批）：支持 ≥2 名标注者（CSV 中/英文表头、
#     分号/制表符、BOM，JSON 评估集/数组/映射）；两两 Cohen κ + 条目级 bootstrap 95% CI、多人 Fleiss κ、
#     共识/并列计数、小样本/κ 悖论疑似/并列需仲裁提示；仅 2 人时顶层保留旧字段（n/cohensKappa 等）。
#     仅描述标注者间一致性，不是识别准确率；合成夹具回归 tests/annotation_tools.mjs 7/7
node scripts/annotation_agreement.mjs raterA.csv raterB.csv --bootstrap 300 --alpha 0.05 --seed 42 --out agreement-report.json
node scripts/annotation_agreement.mjs raterA-set.json raterB.csv raterC.json
npm run agreement -- raterA.csv raterB.csv

# 8a-2. 一键离线验证流水线（ACC-12 / ACC-18，第七十四批）：split（受试者级划分+冻结 test）
#       → evaluate（冻结 test 的 subject_eval + 公平性）→ benchmark（冻结 test 的事件级/UF1/UAR 指标）
#       → tune（仅 train 灵敏度网格/推荐配置，禁止 test 调参）；产物与 pipeline-report.json 溯源全部写入 --out-dir；
#       合成夹具回归 tests/pipeline_tools.mjs 5/5（不代表真实准确率；真实数据仍待 ACC-02）
node scripts/validation_pipeline.mjs dataset.json --out-dir validation-run/ --seed 42 --ratios 0.6,0.2,0.2 --meta fairness.json --sens 0.75,1,1.25
node scripts/validation_pipeline.mjs dataset.json --out-dir validation-run-fast/ --skip-tune
npm run pipeline -- dataset.json --out-dir validation-run/

# 8b. AU 映射对照（EXT-B-03）：多 AU/auto 自动匹配 OpenFace 列名（AU04_r 等），输出 Pearson r+CI、
#     ICC(2,1)+bootstrap CI、MAE/RMSE/偏差/阈值 F1、Bland–Altman 一致性界限（第七十七批：bias/SD/95% LoA/
#     LoA 内比例/bias CI/比例偏倚 slope）与 usable/limited/unusable/insufficient-data 分级；纯 Node 回归 tests/au_tools.mjs 7/7
node scripts/validate_au.mjs predicted.csv reference.csv --au auto --tol 0.05 --min-samples 30 --out au-report.json
node tests/au_tools.mjs

# 8c. 情绪模型/指标验证分析（EXT-B-04）：结构化 records/participants → 重测信度 ICC(2,1)/Pearson/MAE/
#     bias 与已知组均值差/Cohen's d（仅描述性、不计算 p 值、不构成准确率或诊断声明）；纯 Node 回归
node scripts/validate_emotion.mjs emotion_validation_dataset.json --out emotion-validation-report.json
node tests/emotion_tools.mjs

# 8d. 校准漂移离线分析（EXT-B-09）：读取会话导出 meta.calibrationDrift / 诊断包 calibrationDrift / 漂移日志，
#     按阈值 1.5、连续 3 次、冷却 60s 重放并对比记录的重校准提示；合成/注入回归 tests/drift_tools.mjs
node scripts/analyze_calibration_drift.mjs microx-session-*.json --out calibration-drift-report.json
node scripts/analyze_calibration_drift.mjs microx-diagnostics-*.json --threshold 1.5 --strikes 3 --cooldown 60
# 报告弹窗在有漂移样本时显示「校准漂移监控」区块（策略/样本/比值摘要与最近提示表，中英即时重绘）

# 8d-2. 校准漂移策略灵敏度扫描（EXT-B-09，第七十二批）：--sweep 在 阈值×连续次数×冷却时间 网格（默认 48 组）
#       上重放同一样本，输出各策略模拟提示数/轴边际 min-max-mean/零提示策略数/基线对比；仅描述当前样本
#       对策略参数的敏感性，不判定最优策略、不代表真实阈值验证（真实用户分布仍待 ACC-02）；
#       --thresholds/--strikes-grid/--cooldowns 可自定义网格（逗号分隔，单轴 ≤12、组合 ≤400）
node scripts/analyze_calibration_drift.mjs microx-session-*.json --sweep --out drift-sweep-report.json
node scripts/analyze_calibration_drift.mjs log.json --thresholds 1.25,1.5,1.75 --strikes-grid 2,3 --cooldowns 30,60
node tests/drift_tools.mjs               # 8/8（含策略扫描纯函数与 CLI 回归）

# 8e. 便捷 npm 入口（第五十八批）与 CI 自检
npm run benchmark                      # 合成基准（UF1/UAR/延迟/模型版本）
npm run validate:au -- pred.csv ref.csv --au auto
npm run validate:emotion -- dataset.json --out report.json
npm run analyze:drift -- session.json --out drift-report.json
npm run fairness -- dataset.json --meta fairness.json
npm run test:core                      # 核心 ESM 统一出口与本地核心包元数据自检（node tests/core_api.mjs，9/9）
npm run check:ci                       # 校验 package 脚本目标、run-all 清单与 CI 覆盖一致
npm run mutation -- --quick --out mutation-report.json   # 变异测试 quick 门禁（14 目标显式变异；--full 记录完整基线）
npm run ab:compare -- baseline.json candidate.json --out ab.json   # A/B 受试者级配对统计比较（批次 83）
npm run error:report -- dataset.json --predictions preds.json --out error-report.json   # 错误画像与最小复现（批次 84）

# 9. 情绪模型训练（ACC-07）：合成冒烟（输出示例模型）/ 真实 AU-情绪标注数据集（按受试者留出验证）
npm run train:emotion
node scripts/train_emotion_model.mjs emotion_dataset.json --out models/emotion-model.json --epochs 200 --hidden 12

# 9b. 情绪样本受试者级固定划分与冻结测试集（ACC-07 / ACC-18，第六十九批）：
#     每条 samples[] 需带非空 subject 且至少 3 人；按 sha256(seed:subject) 排序确定性分配（--ratios 默认 0.6,0.2,0.2，
#     每个 split 至少 1 人，同受试者不跨集合）；输出 train/val/test.json + manifest.json（schema microx-emotion-split，
#     原始数据/split 文件 sha256、assignments、各 split samples/classCounts、冻结测试指纹与样本量/合成警告）；
#     --verify 重算确定性划分并校验原始数据 sha256、文件哈希与内容子集（失败退出 2）；
#     train.json 可被 train_emotion_model 读取训练、test.json 可被 loso_eval 读取；纯 Node 回归 tests/emotion_split_tools.mjs 8/8（合成夹具）
node scripts/split_emotion_dataset.mjs emotion_dataset.json --out-dir split_emotion/ --seed 42 --ratios 0.6,0.2,0.2
node scripts/split_emotion_dataset.mjs --verify split_emotion/manifest.json --dataset emotion_dataset.json
npm run split:emotion -- emotion_dataset.json --out-dir split_emotion/

# 9c. 情绪冻结划分消费校验与训练防泄漏守卫（ACC-07 / ACC-18，第七十批）：
#     train_emotion_model 仅允许 --split-part train|val（模型写入 frozenSplit 与 trainedOn.dataSplit）；
#     --split-part test 直接退出 2 且不写 --out（防测试集泄漏）；loso_eval 三个 part 均可校验评测，
#     报告 dataset.frozenSplit 记录 manifest/sha256/seed/ratios/原始数据 sha256/split 指纹/samples/subjects/classCounts；
#     校验文件字节 sha256/bytes、split 元数据、样本数、受试者集合、assignments 归属并重算 classCounts
node scripts/train_emotion_model.mjs split_emotion/train.json --out models/emotion-model.json --split-manifest split_emotion/manifest.json --split-part train
node scripts/loso_eval.mjs split_emotion/test.json --out loso-report.json --split-manifest split_emotion/manifest.json --split-part test

# 10. 外部真实数据接入与按受试者评测（ACC-02，第六十/六十五/六十六/六十七/六十八批）：OpenFace/AU CSV/TSV + 事件标签 CSV/TSV → 数据集 → 分受试者指标
#     labels 支持 OnsetFrame/OffsetFrame/ApexFrame 帧编号（--labels-fps/--frame-base，--labels-frames 强制无后缀 onset/apex/offset 按帧）、
#     缺 subject 按唯一 session 回退、AU 多写法、情绪同义词归一化（保留 emotionRaw）；
#     第六十五批新增 --adapter adapter.json（schema microx-import-adapter / version 1）：声明 frames/labels 分隔符与
#     表头列映射、frames.timeUnit=sec|ms、显式 frames.auColumns、labels.startUnit/endUnit/apexUnit=sec|ms|frame、
#     labels.emotionMap 自定义情绪归一化；未知字段/类型错误/缺失引用列/未知 AU/非法或冲突情绪目标均退出 2，
#     source.adapter 记录名称/schema/version/sha256；纯 Node 回归 tests/dataset_tools.mjs 16/16（均为合成夹具）
#     adapter 示例：{"schema":"microx-import-adapter","version":1,
#       "frames":{"delimiter":";","timeUnit":"ms","columns":{"subject":"part","time":"ms"},"auColumns":{"AU12":"mouth_lift"}},
#       "labels":{"delimiter":";","columns":{"start":"begin_ms","end":"finish_ms","au":"codes","emotion":"mood"},"startUnit":"ms","endUnit":"ms","emotionMap":{"Smug":"contempt"}}}
node scripts/import_dataset.mjs frames.csv labels.csv --out dataset.json --fps 30
node scripts/import_dataset.mjs frames.csv labels.csv --adapter adapter.json --out dataset.json
node scripts/import_dataset.mjs frames.tsv labels.tsv --out dataset.json --fps 30 --labels-fps 30 --frame-base 0
node scripts/subject_eval.mjs dataset.json
#     第六十六批新增受试者级固定划分与冻结测试集（ACC-18）：每条 frames/labels 需带非空 subject 且至少 3 人；
#     按 sha256(seed:subject) 排序确定性分配（--ratios 默认 0.6,0.2,0.2，每个 split 至少 1 人，同受试者不跨集合），
#     输出 train/val/test.json + manifest.json（原始数据/split 文件 sha256、assignments、各 split 统计与样本量/合成警告）；
#     --verify 重算确定性划分并校验原始数据 sha256、文件哈希与内容子集，检测数据漂移/篡改/改派/跨集合泄漏（失败退出 2）；
#     冻结后的 test.json 可直接传给 benchmark；纯 Node 回归 tests/split_tools.mjs 6/6（均为合成夹具）
node scripts/split_dataset.mjs dataset.json --out-dir split/ --seed 42 --ratios 0.6,0.2,0.2
node scripts/split_dataset.mjs --verify split/manifest.json --dataset dataset.json
#     第六十七批新增冻结清单消费端校验与调参防泄漏（ACC-18）：benchmark / tune_params 通过
#     --split-manifest split/manifest.json --split-part train|val|test 校验文件字节 sha256、split 元数据/计数/受试者归属，
#     并在报告 dataset.frozenSplit 写入清单/原始数据/子集 sha256、seed、part 与 subjects 溯源；
#     tune_params 只允许 train|val；--split-part test 直接退出 2、不输出报告且不写 --out（冻结测试集禁止调参/消融）；
#     纯 Node 回归 tests/frozen_split_tools.mjs 7/7（均为合成夹具；第六十七批 5 项 + 第六十八批 2 项）
node tests/benchmark.mjs split/test.json --split-manifest split/manifest.json --split-part test
node scripts/tune_params.mjs split/val.json --split-manifest split/manifest.json --split-part val --sens 0.75,1,1.25,1.5,2 --ablate --out tune-report.json
node scripts/tune_params.mjs split/test.json --split-manifest split/manifest.json --split-part test   # 预期退出 2（防泄漏守卫）
npm run check:frozen                   # node tests/frozen_split_tools.mjs，7/7
#     第六十八批同步 subject_eval 冻结消费与严格 CLI（ACC-02）：仅单个外部数据集可用 --split-manifest/--split-part；
#     校验通过后报告顶层 frozenSplit 写入同一溯源且受试者名单对齐；评测本身不训练，train/val/test 均可评测；
#     --dir/多文件/缺值/不匹配/篡改/未知参数均退出 2，无参数行为不变
node scripts/subject_eval.mjs split/test.json --split-manifest split/manifest.json --split-part test

# 10a-1. 受试者级 cluster bootstrap 不确定区间（ACC-18 / ACC-02，第七十六批）：以受试者为重采样单位
#       输出 micro precision/recall/F1、macro F1、FAR/min 的百分位区间（默认关闭；--subject-ci 或任一 --ci-* 选项开启；
#       与公平性 --inference/--bootstrap 互不干扰）；仅探索性，受试者<20 提示区间不稳；纯 Node 回归 tests/subject_ci_tools.mjs 5/5
node scripts/subject_eval.mjs dataset.json --subject-ci --ci-bootstrap 300 --ci-alpha 0.05 --ci-seed 42
node scripts/subject_eval.mjs dataset.json --ci-bootstrap 300 --ci-seed 42
node tests/subject_ci_tools.mjs

# 10b. 公平性分层（EXT-B-06）：数据集 subjectMeta 或 --meta 文件（肤色/眼镜/胡须/年龄段/性别表达/神经多样性），
#      输出分组 micro 指标、小样本/缺失元数据/观察差距警告与禁止泛化提示（仅描述性）；纯 Node 回归
node scripts/subject_eval.mjs dataset.json --meta fairness.json --min-group-size 5

# 10c. 公平性探索性统计推断（EXT-B-06，第七十一批）：可比较维度附加各组 F1 受试者级 bootstrap 百分位 CI
#      与最差/最佳组双侧受试者标签置换检验 p 值；仅探索性提示、未做多重比较校正、不等于确证性统计显著；
#      --inference 开启（或 --bootstrap/--permutations/--inference-seed/--alpha 任一自动开启），默认不输出 inference
node scripts/subject_eval.mjs dataset.json --meta fairness.json --min-group-size 5 --inference --bootstrap 300 --permutations 1000 --inference-seed 42 --alpha 0.05
node tests/fairness_tools.mjs          # 12/12（工具链、探索性推断与展示层纯函数）
# 帮助面板（?）→「公平性分层审计」可导入 subject_eval 输出 JSON 查看中英描述性警告与分层表（仅内存，不上传/不写盘），
# 打开会话报告时同步显示「导入的数据集评测」独立区块（非当前会话结果，不写入会话 JSON）；
# 浏览器回归（合成夹具，仅验证 UI 警告与工具链）：
node tests/fairness_ui.mjs             # 11/11（导入/报告弹窗同步/探索性推断区块中英重绘/非法报告不覆盖/XSS 转义/清除）

# 11. 可复现包一键复算（EXT-B-10）：会话 JSON + 逐帧 AU CSV → 复算离线精修并逐项比对（一致退出 0，差异退出 2）
node scripts/reproduce.mjs microx-session-*.json --raw microx-raw-au-*.csv --out reproduce-report.json

# 12. 视觉回归基线（EXT-E-02）：演示脸 4 个确定性时刻 160×90 RGB 差分（确认视觉变更后用 --update 更新基线）
node tests/visual.mjs
node tests/visual.mjs --update

# 13. 批次 79：检测内核对抗/模糊/确定性矩阵（纯 Node，零静默错误契约）：
#     - adversarial.mjs 5/5：null/NaN/±Infinity/越界/坏时间戳/异常左右通道/非法几何与门控等对抗输入不抛错、无 NaN/Infinity；
#       detector 坏帧不毒化后续、NaN 稳定性/画质 fail-closed（不得 artifact=null+NaN quality）、Infinity AU 不产生 Infinity 事件字段
#     - fuzz_core.mjs 5/5：固定种子随机对抗流（2×2500 帧）/干净多脉冲流/随机几何云/HMM/RawFrameStore 抽稀，两次运行逐字节确定
#     - parity.mjs 4/4：mock self 加载 core-worker.js 与主线程等价路径逐帧一致；features 开关一致性；reset 重放确定性
node tests/adversarial.mjs
node tests/fuzz_core.mjs
node tests/parity.mjs

# 14. 批次 81（第八十批）：选择性预测——风险-覆盖曲线、AURC/E-AURC 与受控拒识阈值（ACC-11 / EXT-B-05）：
#     riskCoverageCurve / binomialUpperBound(Clopper–Pearson 单侧上界) / fitSelectiveThreshold；校准包新增 riskCoverage/selective；
#     运行时 reading.selectiveDecision=accept|abstain；报告弹窗新增「选择性预测与受控拒识」区块（risk@50/80/90% 表、AURC）
#     合成样例：models/selective-calibration.sample.json（可行阈值 0.980006/覆盖 0.8333/上界 0.0616≤0.08）；仅验证管线
node scripts/calibrate_confidence.mjs session.json annotation-set.json --out calib.json --target-risk 0.05 --min-coverage 0.2 --select-confidence 0.95
node tests/calibration_tools.mjs   # 9/9（含批次 81 纯函数/CLI/样例）
node tests/schema_selftest.mjs     # 8/8（含 selective 字段中英校验）
node tests/confidence.mjs          # 10/10（浏览器：可行/不可行阈值报告区块与运行时 accept/abstain）

# 15. 批次 80（第八十一批）：变异测试门禁（证明测试能抓住核心逻辑被改错；零 npm 依赖）：
#     临时目录复制源码→生成确定性变异体（显式高价值变异 + 比较符翻转/小数常量 ±15~18%/Math.max↔Math.min）
#     → node --check 排除语法非法 → 运行对应 Node 回归；原版基线必须全绿（否则退出 2）；未达标退出 1
#     41 个目标：旧 14 核心模块（detector/psych/gating/refine/geometry/asym/reliability/temporal/au-validation/subject-metrics/annotation-agreement/fairness/calibration-drift/config）
#     + 第一百零二批扩容的 17 个纯函数模块（validation-stats/consensus/error-profile/annotation-truth/ood/conformal/multimodal/active-probe/
#     individualize/latent-state/eval-governance/information/fusion/inquiry/behavior-sim/avatar-audit/identifiability，explicitOnly 各 3 个显式变异）
#     + 第一百零四批扩容二期的 10 个纯函数模块（acc02-readiness/au/spotting/delegate/errors/plugins/emotion-validation/subject/raw-store/schema，explicitOnly 各 3 个显式变异）
#     quick（默认，CI 门禁，每文件 1 个显式变异，门槛 0.8 实测 41/41=1.0）；full（本地完整基线，第一百零二批起默认门槛 0.85）
#     完整基线（2026-12-25，第一百零四批扩容二期后）：41 目标、246 个候选、killed 222 / survived 24 / invalid 0，score=0.9024 ≥ 0.85 默认门槛 PASS；
#     显式高价值变异 128/128 全杀（沿革：批次 80 初始 14 目标 165 候选 86/79/0.5212 → 第一百零一批补测试 141/24/0.8545 → 第一百零二批门槛 0.85 + 17 模块 192/24/0.8889 → 第一百零四批 +10 模块 222/24/0.9024）；
#     剩余 24 个存活项为边界等值比较符/端点常量/仅内部未输出常量等等价或不可达项（逐条归档 docs/变异等价项说明.md），如实保留在 survivors 清单；
#     仅检验测试有效性，不代表真实准确率
node scripts/mutation_test.mjs --quick --out mutation-report.json   # 或 npm run mutation -- --quick
node scripts/mutation_test.mjs --full --out mutation-full.json      # 本地完整基线（约 5 分钟）
node tests/mutation_runner.mjs      # 5/5（CLI 自检：--help/非法参数退出 2/schema/确定性/--out/exit 1·2 契约）

# 16. 批次 83（第八十二批）：算法改动 A/B 受试者级配对统计门禁（防止“指标噪声当改进”）：
#     assets/js/validation-stats.js：pairedBootstrapCI / pairedPermutationTest（n≤12 精确符号翻转 2^n，n>12 确定性 MC）
#     / pairedStatisticTest / adjustPValues（Holm 默认、BH 可选）/ pairSubjectsByKey / comparePairedMetrics
#     scripts/compare_runs.mjs 读取同一冻结 part 的 subject_eval 或 loso_eval 报告（benchmark 聚合报告不支持配对并退出 2）：
#     subject_eval 指标 microF1（合并 TP/FP/FN）、macroF1（受试者 f1 均值）、FAR/min（合并 FP/时长）；loso 指标 balancedAccuracy/accuracy/ece/brier/nll
#     冻结指纹 part/manifestSha256/originalDatasetSha256/splitSha256 不一致退出 2；缺失冻结默认警告（--require-frozen 退出 2）
#     --gate no-regression（regressed 退出 1）/ --gate improved（非 improved 退出 1）；全部为合成夹具，仅探索性统计，不代表真实准确率
node scripts/subject_eval.mjs frozen-test.json --split-manifest split-manifest.json --split-part test > baseline.json
node scripts/subject_eval.mjs frozen-test.json --split-manifest split-manifest.json --split-part test > candidate.json   # 两次评测同一冻结 part
node scripts/compare_runs.mjs baseline.json candidate.json --bootstrap 1000 --permutations 2000 --seed 42 --adjust holm --out ab.json
node scripts/compare_runs.mjs baseline.json candidate.json --gate no-regression   # CI 门禁：退化退出 1，其余 0
node tests/ab_compare_tools.mjs     # 12/12（纯函数手算 + CLI subject_eval/loso 夹具 + 冻结/参数/门禁负例）

# 17. 批次 84（第八十三批）：错误画像与最小复现流水线（把每次失败变成可回归资产）：
#     assets/js/error-profile.js：matchEventErrors / summarizeWindowStats / classifyError（10 类：label-outside-frames、
#     single-au-weak-reject、missed-weak-activation、blink-crosstalk、head-motion、low-quality、low-fps、boundary-shift、
#     false-alarm-other、missed-other）/ buildMinimalRepro（microx-error-repro 可回放窗口）/ buildErrorReport（microx-error-report）
#     scripts/error_report.mjs dataset.json [--predictions p.json | --from-report benchmark.json | --from-pipeline pipeline-report.json]
#     --from-pipeline 自动校验 pipeline.dataset.sha256 与同目录 benchmark-test.json 的 artifactSha256（篡改/错配退出 2）
#     输出 summary/profiles（bySubject/byAU/byEmotion/byEventType/byQuality/byHeadPose/byFps/byDuration/byCategory/byKind）
#     /topK 最差受试者与事件/errors[]（期望·实际·边界·窗口统计·分类·严重度·最小复现）；--repro-dir 逐条写 E*.json
#     合成注入夹具验证定位与最小复现，分类为启发式，不代表真实数据结论或真实准确率
node scripts/error_report.mjs dataset.json --predictions predictions.json --out error-report.json --repro-dir repro/
node scripts/error_report.mjs dataset.json --from-pipeline validation-run/pipeline-report.json --out error-report.json
node scripts/error_report.mjs dataset.json --predictions predictions.json --max-repro 2 --top-k 2
node tests/error_report_tools.mjs   # 10/10（纯函数 + CLI 6 类注入错误/检测器模式/pipeline 校验/30 类非法参数）

# 18. 批次 82（第八十四批）：多源一致性与不确定标记（冲突/证据不足时不硬给结论）：
#     assets/js/config.js CONSENSUS_CONFIG：HMM 支持/反对 0.55/0.35、几何 0.25/0.35/0.08、情绪 0.35、单 AU 弱证据因子 1.35、
#     弱化置信度上限 0.49、等级权重 agree 1 / partial 0.9 / conflict 0.5 / insufficient 0.6
#     assets/js/consensus.js：computeEventConsensus（规则 + HMM + 离线精修 + 几何 + 情绪原型·MLP + 联合 AU）
#     等级 agree / partial / conflict / insufficient；conflict/insufficient → needsReview、weakened、建议 abstain
#     运行时：事件 consensus 写入 JSON 导出（events[].consensus + meta.consensusSummary + meta.config.consensus）；
#     冲突/证据不足时判读 confidence ≤0.49、降档、selectiveDecision=abstain；报告弹窗新增「多源一致性与不确定标记」区块
#     （中英即时重绘）；事件详情弹窗显示一致性 chip；schema 校验事件 consensus 与 meta.consensusSummary（旧导出兼容）
node tests/consensus_tools.mjs      # 6/6（纯函数全场景/updateCompactSummary/schema 中英/接线与 i18n）
node tests/consensus_ui.mjs         # 5/5（浏览器：演示事件 consensus/弱化语义/报告区块中英/JSON 导出/事件详情）

# 19. 批次 85（第八十五批）：多人脸跟踪与遮挡对抗合成回归（先评估贪心 vs 匈牙利，再默认匈牙利全局匹配）：
#     assets/js/multiface.js：默认 matchAlgorithm='hungarian'（全局最小代价匹配；保留 'greedy' 仅作对照/诊断）；门控/代价不变
#     评估：同尺寸贴近移动场景贪心会串人（稳定率 0.333），匈牙利全程保持 A→F1/B→F2（1.0）；交叉换位两者均 1.0
#     对抗回归：交叉换位+输入顺序逐帧交替+不同 AU 不串人、遮挡 0.6s/1.8s ID 保留、TTL 精确边界 1.9s/2.0s/2.0+1/30s、
#     暂停/恢复 setExcluded、超限淘汰（保留大中脸/最小脸丢弃不串入/释放名额后新编号）、主读轨道切换与摘要
#     全部为合成夹具；真实多人现场性能/遮挡/交叉换位仍待验证（不代表真实多人现场结论）
node tests/multiface_adversarial.mjs   # 8/8（纯 Node 合成对抗回归）

# 20. 批次 86（第八十六批）：『精度契约』与 CI 汇总门禁（docs/精度契约.md + scripts/accuracy_contract.mjs）：
#     统一记分卡 microx-accuracy-contract：四条契约 = 零静默错误 / 受控选择性风险 / 确定性与可回归 / 真实数据闭环
#     syntheticOverall = synthetic_pass | synthetic_fail；realDataStatus 始终 real_data_unverified（真实数据未验证）
#     mutationGate：报告 score ≥ minScore、passed=true、invalid=0、显式高价值变异全杀死；0.85 长期目标由 targetMet 如实标记（当前 full 0.9024、默认 minScore 0.85 已达；未达时为 false）
#     selectiveRisk：校验 selective/confidence 两份合成样例（syntheticOnly=true）及真实风险-覆盖目标位占位 unverified
#     可选汇总 --ab-report / --error-report / --pipeline-report；合成契约违约退出 1（输出 violations），参数/schema 错误退出 2
#     CI：变异 quick 门禁后运行并上传 accuracy-scorecard.json；禁止把 synthetic_pass 表述为真实准确率（详见 docs/精度契约.md 禁止事项）
node scripts/accuracy_contract.mjs --out accuracy-scorecard.json   # 或 npm run accuracy:contract
node scripts/accuracy_contract.mjs --mutation-report mutation-report.json --ab-report ab.json --error-report error-report.json --pipeline-report validation-run/pipeline-report.json --out accuracy-scorecard.json
node tests/accuracy_contract_tools.mjs   # 7/7（默认基线/确定性/变异报告门禁/schema 篡改/可选报告汇总/参数/文档静态契约）

# 21. 候选批次 88（第八十七批）：标注真值建模与上限估计（Dawid–Skene 软真值/标注者偏差/不可分冲突清单/模型化上限）：
#     assets/js/annotation-truth.js：ANNOTATION_TRUTH_DEFAULTS / normalizeTruthAnnotations / dawidSkene
#     输出 softTruth[]（概率/硬标签/最大后验/边际/熵/冲突理由）、annotatorProfiles[]（accuracy/labelBias/confusion）、
#     conflicts[]（按最大后验升序）、ceiling（estimatedCeiling=平均最大后验、separableCeiling、disputedFraction、多数票对照）
#     退化保护：无观测/条目<5/标注者<2/单一类别观测/单类别选项 → available:false + reason；warnings（未收敛/标注者<3/条目<20/冲突>25%/截断）
#     scripts/annotation_agreement.mjs --truth：报告追加 truthModel（microx-annotation-truth-model），默认输出不变
#     全部为合成标注夹具；estimatedCeiling 是拟合模型估计，不是真实准确率或实证 human ceiling（真实上限需 ACC-02）
node scripts/annotation_agreement.mjs raterA.csv raterB.csv raterC.csv --truth --out agreement.json
node tests/annotation_truth_tools.mjs   # 8/8（合成标注者恢复/偏差标注者/完美与多数票·Cohen κ 对照/退化保护/CLI --truth）

# 22. 候选批次 91（第八十八批）：OOD / 分布漂移检测（马氏距离+自助阈值、能量距离置换、缺失通道、分层告警、与校准漂移合并）：
#     assets/js/ood.js：OOD_DEFAULTS / fitOodReference / bootstrapOodThreshold / evaluateOod / evaluateOodStratified / combineOodAndDrift
#     status=in-distribution|ood|unavailable；reasons=sample-outliers|energy-distance|feature-shift|missing-channels
#     分层 --strata-key 支持样本字段或 sample.meta[key]（层内<10 条标 insufficient）；--drift 合并校准漂移导出告警
#     scripts/ood_eval.mjs reference.json current.json [--out] [--strata-key device] [--features a,b,c] [--alpha/--bootstrap/--permutations/--seed] [--drift drift.json]
#     参考不足/无参考时明确 available:false+reason（exit 0）；参数/文件/JSON/样本格式错误退出 2
#     全部为合成分布夹具；默认阈值为启发式，不代表真实准确率、OOD 保证或诊断/测谎结论（真实阈值待 ACC-02）
node scripts/ood_eval.mjs reference.json current.json --out ood-report.json
node scripts/ood_eval.mjs reference.json current.json --strata-key device --drift drift-export.json
node tests/ood_tools.mjs   # 8/8（内点误报控制/均值·方差·双峰·缺失检出/退化保护/分层/联合告警/CLI/接线）

# 23. 候选批次 89（第八十九批）：保形预测集与在线覆盖控制（分裂共形 LAC + 自适应共形推断 ACI）：
#     assets/js/conformal.js：CONFORMAL_DEFAULTS / conformalQuantile / fitConformalModel / conformalPredictionSet /
#                             evaluateConformalSets / updateAciAlpha / runAciStream
#     分裂共形 LAC 分数 1−p_true、有限样本分位 ⌈(n+1)(1−α)⌉（k>n 保守取 1）；预测集按概率降序，空集默认回退 top-1（可 keep-empty）
#     ACI：α_{t+1}=clip(α_t+γ(α_target−1{未覆盖}),[minAlpha,maxAlpha])，覆盖→收紧、未覆盖→放宽，α 始终有界
#     scripts/conformal_eval.mjs calibration.json stream.json [--out] [--alpha 0.1] [--classes a,b,c]
#                                [--gamma 0.005] [--min-alpha 0.001] [--max-alpha 0.5] [--min-calibration 20] [--empty-policy top-1|keep-empty]
#     校准不可用（样本不足/类别不足/全部非法）→ exit 0 + available:false/reason；参数/文件/JSON/样本格式错误退出 2
#     全部为合成夹具与注入漂移；有限样本覆盖以可交换性为前提，ACI 仅控制长期平均覆盖，不代表真实准确率或实证覆盖保证
node scripts/conformal_eval.mjs calibration.json stream.json --out conformal-report.json
node scripts/conformal_eval.mjs calibration.json stream.json --alpha 0.1 --gamma 0.003 --min-alpha 0.001 --max-alpha 0.5
node tests/conformal_tools.mjs   # 8/8（分位秩/拟合跳过与截断/预测集与空集保护/交换样本覆盖/ACI 更新与漂移恢复/退化保护/CLI/接线）

# 24. 候选批次 87（第九十批）：多模态同步底座（统一时间轴 schema + 适配 + 时钟偏移 + 网格对齐 + 帧合并 + 合成流）：
#     assets/js/multimodal.js：MULTIMODAL_DEFAULTS / normalizeMultimodalRecords / parseMultimodalTable /
#                               estimateClockOffset / alignMultimodalTimeline / mergeMultimodalWithFrames /
#                               simulateMultimodalStream
#     规范 7 模态：audio(pitch/energy/speechRate/pause)、gaze(gazeX/gazeY/pupil)、head(yaw/pitch/roll)、
#                 eda(eda/scr)、ecg(bpm/hrv)、task(label/level)、ema(valence/arousal/stress)
#     对齐：统一秒网格按 gridRate 取 tolerance 内最近样本；缺失模态显式 null + row.missing（不插值/不填补）
#     时钟偏移：共享 anchor 中位数 median(t_target − t_ref)（正=目标时钟超前，校正 t−offset）；残差/越界如实暴露
#     全部为格式适配/合成夹具验证，不代表真实传感器同步精度、真实准确率或诊断/测谎结论（真实数据待 ACC-02）
node scripts/import_multimodal.mjs session.csv --grid-rate 2 --tolerance 0.12 --out multimodal-report.json
node scripts/import_multimodal.mjs gaze.jsonl --format jsonl --modality gaze --offset 0.2 --frames frames.json
node scripts/import_multimodal.mjs input.json --clock-ref ref.json --apply-clock-offset
node tests/multimodal_tools.mjs   # 8/8（默认值与解析/规范化/时钟偏移/对齐/帧合并/合成流/CLI 正反例/接线）

# 25. 候选批次 90（第九十一批）：主动探测引擎（任务电池 + EIG 自适应选题 + 随机化区组 + 后验更新 + 响应量化 + 合成被试 + 离线复算）：
#     assets/js/active-probe.js：ACTIVE_PROBE_DEFAULTS / ACTIVE_PROBE_TASKS / normalizePosterior / posteriorEntropy /
#       expectedInformationGain / rankProbeTasks / selectNextProbeTask / updateProbePosterior / quantizeProbeResponse /
#       buildRandomizedProbePlan / taskEventsToTimeline / simulateActiveProbe / buildActiveProbeAnalysis
#     8 项任务电池（4 类范式）：baseline/stress/joy/suppress/nback/dual-task/qa-open/trust-game；5 状态×3 结果合成似然表
#     EIG 选题：H(prior) − Σ P(o)·H(posterior|o)，零似然按 likelihoodFloor=0.02 平滑并告警；默认 300 被试 × 4 步合成对照
#     默认固定四段不变；?probe=adaptive（EIG 默认 6 段）/ ?probe=randomized（随机化区组 8 任务）/ ?probeSeed=N
#     scripts/active_probe_eval.mjs plan|simulate|analyze；退化 exit 0 + available:false/reason，45 类参数/文件/JSON 错误 exit 2
#     全部为合成/启发式夹具；EIG 相对随机/固定的合成优势、后验更新与离线复算一致性不代表真实读心、准确率或诊断/测谎结论（真实数据待 ACC-02）
node scripts/active_probe_eval.mjs plan --seed 42 --out probe-plan.json
node scripts/active_probe_eval.mjs simulate --steps 4 --subjects 300 --seed 20261224
node scripts/active_probe_eval.mjs analyze session-export.json --out probe-analysis.json
node tests/active_probe_tools.mjs   # 8/8（任务电池/归一化与熵/EIG 与后验/量化与选题/区组与时间轴/合成被试/离线复算与篡改/CLI/接线）
node tests/active_probe_ui.mjs      # 6/6（需服务器 + Edge：?probe=adaptive&probeSeed=7 启动/首段后验/结果弹窗分析包/导出 JSON/会话 JSON 离线复算）

# 26. 候选批次 92（第九十二批）：分层贝叶斯个体化离线工具（DerSimonian–Laird 先验 + 经验贝叶斯收缩 + LOSO 留出评估 + 配对 bootstrap）：
#     assets/js/individualize.js（11 导出）：INDIVIDUALIZE_DEFAULTS / INDIVIDUALIZE_PARAMS / makeSyntheticIndividualData /
#       summarizeSubjectCalibration / fitHierarchicalPrior / shrinkSubjectParameters / fitIndividualizedParameters /
#       predictIndividualized / bootstrapPairedGain / evaluateIndividualization / simulateIndividualization
#     逐受试者（仅非 test 行）：baseline=校准均值、threshold=两类均值中点、logTemperature=log(clamp(sp²/sep))；受试者内 bootstrap SE 边界保守放大
#     群体先验 DerSimonian–Laird（μ/Q/τ²/I²/SE）；EB 收缩 B=τ²/(τ²+SE²)、posteriorSd 与近似 95% CI、log 温度回变换、先验回退
#     默认合成 16 受试者×15 校准×50 测试（seed=20261224，S10 无分离跳过 → 有效 15）：hierarchical Brier 0.177787 优于 independent 0.185441 与 global 0.1906；
#     配对增益 vs independent 0.007654（CI [0.002083,0.013359]）、vs global 0.012813（CI [-0.004429,0.035266]）
#     scripts/individualize.mjs simulate|fit|eval；退化 exit 0 + available:false/reason；53 类参数/文件/JSON/结构错误 exit 2；--out 与 stdout 一致
#     全部为合成受试者与工具链验证，不代表真实读心、真实个体化增益或真实准确率（真实数据待 ACC-02）
node scripts/individualize.mjs simulate --subjects 16 --calibration 15 --test 50 --seed 20261224 --out indiv-simulation.json
node scripts/individualize.mjs fit samples.json --seed 42 --out indiv-fit.json
node scripts/individualize.mjs eval samples.json --seed 42 --resamples 200 --min-subjects 3 --out indiv-eval.json
node tests/individualize_tools.mjs   # 8/8（默认与合成夹具/手算矩估计与 SE/先验与 EB 收缩/预测与配对 bootstrap/LOSO 与防泄漏/合成模拟/CLI 与接线）

# 27. 候选批次 93（第九十三批）：多尺度潜状态粒子滤波离线工具（4 连续潜状态 + 3 机制切换 + 多时间尺度 AR(1) + 稳健缺失/离群观测 + 合成校准评估）：
#     assets/js/latent-state.js（10 导出）：LATENT_STATE_DEFAULTS / LATENT_STATE_MODEL / normalizeLatentObservations /
#       createLatentStateFilter / stepLatentStateFilter / runLatentStateFilter / scoreLatentStateFilter /
#       simulateLatentState / evaluateLatentStateFilter / buildLatentStateFields
#     潜状态 valence[-1,1] / arousal / load / engagement [0,1]；时间常数 18/6/36/26s；机制 calm/engaged/stressed 驻留 26/22/16s
#     SIR 粒子滤波 300 粒子、ESS 阈值 0.5 系统重采样、Huber 稳健似然（robustZ=5）、越界观测离群跳过、缺失只预测；不支持真实标签
#     默认合成 120 步×1s seed=20261224：切换 8 次（calm35/engaged71/stressed14）、缺测 38 维/离群 8 维
#     默认校准评估 5×120×300：CI50 0.48625 / CI80 0.7825 / CI95 0.928333（容差内 calibrationOk）、MAE 0.07339 / meanPosteriorSd 0.087217、
#       机制准确率 0.603333、平均 ESS 137.056575、重采样率 0.608333；自定义 2×30×150 seed=7（missing 0.1/outlier 0.03）CI95 0.933333
#     scripts/latent_state_eval.mjs simulate|filter|eval；filter 退化 exit 0 + available:false/reason；57 类参数/文件/JSON/结构错误 exit 2；--out 与 stdout 一致
#     全部为合成潜变量/合成观测与启发式状态空间工具链，不代表真实读心、真实情绪/负荷识别或真实准确率（真实数据待 ACC-02）；不新增浏览器 UI
node scripts/latent_state_eval.mjs simulate --steps 120 --dt 1 --seed 20261224 --particles 300 --out latent-sim.json
node scripts/latent_state_eval.mjs filter observations.json --seed 42 --particles 300 --out latent-filter.json
node scripts/latent_state_eval.mjs eval --trials 5 --steps 120 --seed 20261224 --particles 300 --out latent-eval.json
node tests/latent_state_tools.mjs   # 8/8（默认/模拟器/归约/粒子滤波手算/整段滤波/评分与校准评估/字段/CLI 与接线）

# 28. 候选批次 94（第九十四批）：评测防过拟合治理离线工具（盲测协议 + 模型/数据卡登记 + 测量不变性筛查 + 纵向预测效度与决策曲线）：
#     assets/js/eval-governance.js（13 导出）：BLIND_PROTOCOL_DEFAULTS / INVARIANCE_DEFAULTS / VALIDITY_DEFAULTS / DCA_DEFAULTS / sha256Hex /
#       createBlindProtocol / verifyBlindProtocol / recordBlindSubmission / analyzeMeasurementInvariance /
#       evaluatePredictiveValidity / decisionCurveAnalysis / buildModelDataCard / validateModelDataCard
#     盲测协议：加盐 SHA-256 标签承诺（不输出隐藏标签/盐）、模型/配置/数据 SHA-256 登记、maxSubmissions 预算、确定性收据、篡改/缺项 fail-closed
#     模型/数据卡：证据等级/真实数据状态/冻结测试/预注册/审批引用一致性；合成证据不得声称 real_data_verified，真实声明缺审批 exit 2
#     测量不变性（探索性锚回归 + 联合 Wald + Holm）：等价→scalar；截距 DIF（i2）→metric χ²=44.925474；载荷 DIF（i3）→configural χ²=43.340476
#     预测效度：合成 200 条 AUC 0.736463 CI [0.667062,0.802334]、Brier 0.208823、skill 0.163955、ECE 0.08298、重校准截距 -0.126022/斜率 0.952883、horizon 分层
#     决策曲线：最优阈值 0.05/最大净获益 0.458158、treat-all 0.457895、优于 treat-all/零 15 阈值范围 [0.05,0.9]、CI 下界>0 14 个
#     三 CLI：blind_eval_protocol.mjs（init|verify|submit|card|verify-card）、measurement_invariance.mjs、predictive_validity.mjs；合计 61 类非法 exit 2；统计退化 exit 0
#     全部为协议/哈希/登记表与合成夹具/记录统计管线验证；测量不变性非完整多组 CFA；不代表真实读心、真实临床净获益、真实准确率或公平性结论（真实数据待 ACC-02）
node scripts/blind_eval_protocol.mjs init manifest.json --salt S --out protocol.json
node scripts/blind_eval_protocol.mjs verify protocol.json --labels labels.json --salt S --out verify.json
node scripts/blind_eval_protocol.mjs submit protocol.json submission.json --out receipt.json
node scripts/measurement_invariance.mjs invariance-data.json --group-key language --out invariance.json
node scripts/predictive_validity.mjs records.json --horizon-key horizon --bootstrap 200 --seed 42 --out validity-dca.json
node tests/eval_governance_tools.mjs   # 8/8（默认与 SHA-256/盲测协议/模型数据卡/不变性/预测效度/DCA/三 CLI/接线）

# 29. 候选批次 95（第九十五批）：信息论上限仪表盘离线工具（分箱/KSG 互信息与条件熵 + Miller–Madow/置换偏差校正 + 模态消融 bits + 人-人一致性噪声上限 + 仪表盘）：
#     assets/js/information.js（13 导出）：INFORMATION_DEFAULTS / theoreticalMutualInformation / shannonEntropy / digamma / discretizeValues /
#       mutualInformationBinned / conditionalEntropyBinned / mutualInformationKSG / permutationBiasCorrectedMI / modalityAblationBits /
#       estimateNoiseCeiling / simulateJointSamples / buildInformationDashboard
#     分箱 MI：全数值默认等频分位/等宽分箱，字符串/布尔或 --categorical 按类别计数；H(X|Y) 原值/校正、Miller–Madow 偏差与校正（稀疏满表可上调估计）
#     KSG：算法 1（联合 Chebyshev 第 k 近邻半径 r_i，边缘严格小于 r_i 计数，I=ψ(k)−⟨ψ(n_x+1)+ψ(n_y+1)⟩+ψ(N)）；n=4 k=1 手算 1/3 nats；常数 0；离散打结 ties-detected 退化
#     置换偏差校正：打乱 y 的确定性零分布 → 偏差/null 均值与 95 分位/校正 MI=max(0, obs−nullMean)/p/z/显著；binned 或 ksg
#     模态消融：full/solo/LOO MI → uniqueBits=max(0, full−LOO)、share、冗余（Σsolo−full）与协同；缺失模态作为独立类别并告警
#     噪声上限：两两一致率（=准确率上限代理）/Fleiss 式机会一致率/κ/留一共识准确率/留一共识↔单标注者互信息（bits）与占比 + 条目 bootstrap 95% CI
#     实测（合成）：gaussian ρ=0.7 n=600 理论 0.485715 bits，KSG（k=3）0.486218，4 箱分箱原值 0.327856/校正 0.338677；独立 n=500 置换校正 0.001793 bits（p=0.12 不显著）；
#       复制 n=300 校正 0.995285（偏差 0.002662，p=0.01）；完全冗余模态联合 0.997596 bits、Σ单独 1.997596、唯一 0、冗余 1；XOR 协同 0.994591；3×3 人工评分上限一致率 0.555556、信息上限 0.06991 bits、占比 0.07613
#     scripts/information_eval.mjs（package.json info:eval）：simulate | mi | ablate | ceiling | dashboard；退化和成功 exit 0（available:false+reason），参数/结构/写入错误 exit 2，--out 与 stdout 一致
#     全部为合成联合分布/合成样本/合成评分与工具链验证；不代表真实读心、真实准确率、真实信息上限或实证人类上限（真实数据待 ACC-02）
node scripts/information_eval.mjs simulate --type gaussian --rho 0.7 --samples 500 --seed 20261224 --out info-sim.json
node scripts/information_eval.mjs mi records.json --permutations 99 --seed 42 --out info-mi.json
node scripts/information_eval.mjs ablate rows.json --target target --modalities face,voice,noise --out info-ablate.json
node scripts/information_eval.mjs ceiling ratings.json --bootstrap 200 --seed 42 --out info-ceiling.json
node scripts/information_eval.mjs dashboard rows.json --target target --modalities face,voice --ratings ratings.json --out info-dashboard.json
node tests/information_tools.mjs   # 8/8（默认与精确 MI/分箱与离散化/KSG/置换校正/模态消融/噪声上限/合成采样与仪表盘/CLI 与接线）

# 30. 候选批次 96（第九十六批）：多模态概率融合引擎离线工具（晚期 log-linear/线性意见池 + 中期对角高斯似然融合 + 可靠性估计 + JSD/MAP 冲突 + 合成生成器 + 模态消融）：
#     assets/js/fusion.js（10 导出）：FUSION_DEFAULTS / simulateMultimodalFusionData / estimateModalityReliability / fitFusionModels /
#       fuseLate / fuseIntermediate / detectFusionConflict / fusionMetrics / ablateFusionModalities / evaluateFusion
#     晚期融合：各模态后验→缺失跳过/非法排除→β=w/Σw（冲突/线性池）、α=β·使用模态数（对数池，缺失后重标定，单模态 α=1）；log P(s)=log prior+Σα·log(max(p,floor))
#     冲突：逐对 JSD(bits) 加权平均/归一化、MAP 一致率、对融合 MAP 反对权重、low/moderate/high/insufficient 阈值 0.15/0.4
#     可靠性：accuracy/Brier/Brier skill(=reliability)/logLoss/熵/ECE/calibrationGap → suggestedWeight=max(可靠性,0.01)；缺失与非法后验计数
#     中期融合：fitFusionModels 逐模态对角高斯（方差向类内合并方差 10% 收缩+下限）；fuseIntermediate 高斯对数似然 × α + 先验；缺失/模型不符显式排除
#     合成生成器：3 状态 calm/engaged/stressed × 4 模态 face/voice/gaze/behavior（AU/语音/眼动/行为代理），逐模态缺失、类条件高斯特征、名义后验（温度可调）
#     实测（合成 600 行，300 校准/300 评测）：晚期等权 acc 0.693333/Brier 0.404071/ECE 0.027163/gap +0.016311（校准良好），对比单模态最佳 face acc 0.628253/Brier 0.465714；
#       可靠性加权（启发式）acc 0.663333/Brier 0.458226/ECE 0.130104（负结果：过度加权最强模态导致过度自信，默认采用等权策略）；中期高斯等权 acc 0.67/Brier 0.417382/ECE 0.058311；
#       线性池 acc 0.666667/Brier 0.507128/ECE 0.196947；温度 0.6/1.5 的校准差距 +0.06034/−0.097305；全缺失优雅退化 no-valid-records
#     scripts/fusion_eval.mjs（package.json fusion:eval）：simulate | reliability | fuse | eval；成功/退化 exit 0（available:false+reason），参数/结构/写入错误 exit 2，--out 与 stdout 一致
#     全部为合成生成模型/合成样本与工具链验证；不代表真实读心、真实多模态观测分布、真实可靠性排序或真实准确率（真实数据待 ACC-02）
node scripts/fusion_eval.mjs simulate --samples 600 --seed 20261224 --missing-rate 0.1 --out fusion-sim.json
node scripts/fusion_eval.mjs reliability calib.json --out fusion-reliability.json
node scripts/fusion_eval.mjs fuse record.json --mode late --weights face=0.8,voice=0.4 --out fusion-late.json
node scripts/fusion_eval.mjs fuse record.json --mode intermediate --calibration calib.json --out fusion-intermediate.json
node scripts/fusion_eval.mjs eval eval.json --calibration calib.json --weight-policy equal --out fusion-eval.json
node scripts/fusion_eval.mjs eval eval.json --mode intermediate --calibration calib.json --no-ablation
node tests/fusion_tools.mjs   # 8/8（默认与晚期手算/冲突/可靠性/中期/生成器/指标与消融/端到端/CLI 与接线）

# 31. 候选批次 97（第九十七批）：对话式主动探询策略离线工具（10 题冻结问题库 + EIG/UCB bandit/随机/固定顺序选题 + filter/debias 引导偏差控制 + 事件编码/离线复算 + 合成应答者对照 + Guided Probe 桥接）：
#     assets/js/inquiry.js（13 导出）：INQUIRY_DEFAULTS / INQUIRY_QUESTIONS / getInquiryLikelihood / computeQuestionEig / updateInquiryPosterior /
#       recordBanditReward / selectInquiryQuestion / encodeInquiryEvents / replayInquirySession / runInquiryEpisode / simulateInquiryDialogue /
#       buildGuidedProbeBridge / encodeGuidedProbeSession
#     问题库 10 题：直接自报 4（L=0）、确认式 2（L=0.2）、引导式 2（L=0.85）、间接 2（L=0）；5 状态 calm/stress/joy/load/suppressed × 3 应答 no/unsure/yes 合成似然
#     引导偏差控制：none 名义通道；filter 选题剔除 L>0.3；debias 修正通道 L_adj=(1−βL)L_nom+(βL)[0.05,0.10,0.85]（β=assumedBias，仿真实测默认 β=biasStrength）
#     选题：eig（EIG 降序）、bandit（UCB：均值/冷启动 EIG + exploration·sqrt(ln(N+1)/(n+1))，默认可重复 2 次）、random（确定性）、fixed（fixedOrder/题库顺序）
#     事件编码：ask/answer/skip/stop（步骤自动展开 ask+answer；counts/questionCounts/answerCounts/invalidEvents/truncated/droppedAfterStop/warnings）
#     离线复算：从先验重放，重算 EIG/后验/信息增益并与记录值比对（replayOk/mismatches）；Guided Probe 桥接：active-probe 8 任务→probe:<taskId> 问题，low/mid/high→no/unsure/yes
#     实测（合成）：120 受试者×5 步 seed=20261224 无偏 eig acc 0.725/Brier 0.417104 vs bandit 0.708333/0.363169 vs random 0.625/0.501244 vs fixed 0.591667/0.493472；
#       有偏 biasStrength=0.6：none/eig 0.566667/0.613462/ECE 0.13829 → filter/eig 0.625/0.5171/ECE 0.124228、debias/eig 0.625/0.526924/ECE 0.090372（控制增益 acc +0.058333、Brier +0.096362/+0.086538）；bandit/debias 0.641667/0.44685；
#       calm seed=6：无偏判 calm、有偏 none 误判 joy、filter/debias 纠正回 calm；默认 300 受试者趋势一致（无偏 eig 0.70/0.424216、bandit 0.723333/0.366081；有偏 filter/eig 0.65/0.477935、debias/eig 0.63/0.49648）
#     scripts/inquiry_eval.mjs（package.json inquiry:eval）：simulate | questions | ask | replay | bridge；成功/退化 exit 0（available:false+reason），参数/结构/写入错误 exit 2，--out 与 stdout 一致
#     全部为合成问题库/似然表/合成应答者与工具链验证；不代表真实受试者应答行为、真实引导偏差大小、真实读心或真实准确率（真实数据与偏差校准待 ACC-02）
node scripts/inquiry_eval.mjs simulate --subjects 300 --steps 5 --seed 20261224 --out inquiry-sim.json
node scripts/inquiry_eval.mjs questions --bias-control debias --assumed-bias 0.6
node scripts/inquiry_eval.mjs ask posterior.json --strategy eig --answer yes --out inquiry-step.json
node scripts/inquiry_eval.mjs ask --question q_stress_direct --answer yes
node scripts/inquiry_eval.mjs replay transcript.json --out inquiry-replay.json
node scripts/inquiry_eval.mjs bridge probe-session.json --out inquiry-bridge.json
node tests/inquiry_tools.mjs   # 8/8（默认/问题库/似然与 EIG/更新与 bandit/选题/事件与复算/单段与桥接/合成对照/稳健性/CLI 与接线）

# 32. 候选批次 98（第九十八批）：行为预测目标与端侧个性化仿真引擎（合成纵向受试者数据 + L2/proximal logistic 行为模型 + 预测效度协议/DCA + 本地先验适配 + 联邦 DP 训练模拟 + 不可变隐私账本 + 中心化/端到端端侧个性化评估）：
#     assets/js/behavior-sim.js（13 导出）：BEHAVIOR_DEFAULTS / makeSyntheticBehaviorData / fitBehaviorModel / predictBehavior / evaluateBehaviorPredictions /
#       behaviorDecisionCurve / adaptLocalModel / simulateFederatedTraining / createPrivacyLedger / spendPrivacyBudget / privacyMechanismScale /
#       evaluatePersonalization / simulateOnDevicePersonalization
#     合成纵向数据：40 受试者×60 轮=2400 行（每人 calibration 20 / holdout 40；calibration 800、holdout 1600 行；正例 1065，prev 0.44375）；
#       每受试者独立 AR(1) 特征 + 全局权重 + 个体偏移（weightSd 0.8/interceptSd 0.8）+ 线性漂移（driftScale 0.1）；holdout 仅评测、训练一律排除并计数
#     行为模型：L2 正则 logistic Newton–IRLS；全量 2400 行拟合自动排除 1600 holdout → n=800（382 正/418 负）、intercept −0.222959、
#       weights [0.553116,0.459844,0.50424,0.773545,−0.193745,0.170435]、6 次迭代收敛、meanLogLoss 0.563658；仅 cal 拟合 excludedHoldout=0 且参数逐值一致（泄漏守卫）
#     预测效度协议：AUC（平均秩含并列）、Brier/基线/skill、logLoss、ECE 分箱表、准确率@阈值、校准差、点二列相关；手算 6 条 pairs AUC 0.888889/Brier 0.15/skill 0.4/logLoss 0.456817/ECE 0.333333/acc 0.666667/r 0.650945
#     DCA：netBenefit=TP/n−FP/n·pt/(1−pt)、treat-all/treat-none、benefitOverTreatAll、beneficialOverBoth；手算阈值 [0.2,0.4,0.6,0.8] → NB 0.375/0.388889/0.083333/0.333333、beneficial [0.4,0.6,0.8]
#     本地先验适配：S01（20 条 cal）→ intercept −0.195859/weights [0.460851,0.586018,0.809329,0.954185,−0.902433,0.217108]、updateNorm 0.809502；混入 40 条 holdout 被排除且模型逐值不变；样本不足/单类/仅 holdout/空 → 回退先验副本+告警
#     隐私：高斯 σ=sens·sqrt(2 ln(1.25/δ))/ε（sens1/ε1/δ1e-5 → 4.844805）；拉普拉斯 b=sens/ε（2/0.5 → 4）；不可变账本 2/1e-4 支出 1.5/5e-5 → 剩 0.5/5e-5，再支 0.6 拒、δ 超限拒，再支 0.5/5e-5 恰好耗尽
#     联邦训练：客户端本地 proximal 适配 + 裁剪 ||Δ||≤1.5 + 均值聚合 + 高斯 DP 逐轮支出账本；默认 4 轮/每轮 24 客户端 σ_round=0.0757、账本 16/4e-5 用尽；
#       DP globalModel intercept −0.227235/weights [0.504952,0.30381,0.532336,0.703114,−0.222838,0.39461]；noDP → intercept −0.168122/weights [0.527149,0.437369,0.619435,0.819025,−0.273122,0.278861]、ledger=null；
#       客户端混入 3840 条 holdout 被排除且模型/历史逐值不变；预算不足 fail-closed（privacy-budget-exceeded、1 轮、不发布部分模型）
#     中心化个性化面板（LOSO 全局 vs 本地先验适配 vs 从零训练；40 人、每位 40 条 holdout、n=1600）：global AUC 0.774044/Brier 0.190655，local 0.853084/0.155286，scratch 0.802317/0.179407；
#       local−global ΔBrier +0.035369 CI[0.025364,0.043505] improved、ΔAUC +0.069827 CI[0.044758,0.093116]；local−scratch ΔBrier +0.024121 CI[0.016221,0.031282] improved；
#       诚实负结果：global−scratch ΔBrier −0.011248 CI[−0.024422,0.001678] improved=false、ΔAUC −0.043394（个体异质性设定下全局不优于从零训练）；
#       DCA 0.3 净获益 local 0.286964 > scratch 0.260625 > global 0.238036；localLambda 0.5 → local Brier 0.16479
#     端到端端侧仿真（中心化面板与 evaluatePersonalization 同参结果完全一致）：DP 联邦 fedGlobal AUC 0.779744/Brier 0.188437 vs 端侧 fedLocal 0.852514/0.15552，
#       fedLocal−fedGlobal ΔBrier +0.032917 CI[0.02315,0.041483] improved=true、ΔAUC +0.068664 CI[0.044249,0.092576]；账本 16/4e-5 用尽、warningList ['privacy-budget-exhausted']、
#       leakGuard holdoutRowsUsedInTraining=0；noDP → privacy 账本字段 null、无隐私告警、ΔBrier +0.033049 CI[0.023321,0.041734] improved=true
#     scripts/behavior_eval.mjs（package.json behavior:eval）：simulate | fit | evaluate | personalize | federated | ondevice | privacy；成功/退化 exit 0（available:false+reason），参数/结构/写入错误 exit 2，--out 与 stdout 一致
#     全部为合成纵向受试者数据、合成行为标签、合成特征与工具链验证；不代表真实人类行为预测准确率、真实临床或商业净收益、真实个性化效果或真实差分隐私部署保证（真实数据、伦理审批与外部效度待 ACC-02）
node scripts/behavior_eval.mjs simulate --subjects 40 --rounds 60 --calibration-rounds 20 --seed 20261224 --out behavior-sim.json
node scripts/behavior_eval.mjs fit --lambda 1 --out behavior-fit.json
node scripts/behavior_eval.mjs evaluate --thresholds 0.2,0.4,0.6 --out behavior-eval.json
node scripts/behavior_eval.mjs personalize --local-lambda 2 --resamples 200 --out behavior-personalize.json
node scripts/behavior_eval.mjs federated --data-rounds 60 --rounds 4 --clients-per-round 24 --out behavior-federated.json
node scripts/behavior_eval.mjs ondevice --out behavior-ondevice.json
node scripts/behavior_eval.mjs privacy --mechanism gaussian --sensitivity 1 --epsilon 1 --delta 1e-5
node tests/behavior_tools.mjs   # 8/8（默认与合成数据/拟合与预测/评测与 DCA/本地适配/隐私与账本/联邦训练/个性化面板与端到端/CLI 与接线）

# 33. 候选批次 99（第九十九批）：数字人生成器与合成-真实域差审计（可控潜状态→多模态信号合成生成器 + 反事实探针 + 生成器指纹 + KS/SMD/对数方差比/RBF-MMD² 置换域差审计 + 缺失率/标签偏移 + 防“合成自证”六门禁 + 端到端审计报告）：
#     assets/js/avatar-audit.js（13 导出）：AVATAR_DEFAULTS / resolveAvatarProfile / avatarSignalFromLatents / avatarCounterfactualProbe /
#       makeAvatarManifest / simulateAvatarSignals / summarizeAvatarSignals / twoSampleKs / domainMmdTest / auditDomainGap /
#       auditSyntheticClaim / runAvatarAudit / renderAvatarAuditReport
#     数字人生成器：5 原型 calm/joy/stress/load/suppressed + 5 潜状态 valence/arousal/load/engagement/suppression → 确定性线性表达规则
#       （face 6 AU 代理/voice 4/gaze 3/behavior 3，全部 [0,1]）+ 4 画像 neutral/expressive/suppressed/fatigued（表达幅度/噪声/缺失/漂移）；
#       全零潜状态=截距 face [0.12,0.08,0.06,0.1,0.08,0.1]/voice [0.35,0.28,0.4,0.42]/gaze [0.55,0.18,0.3]/behavior [0.72,0.35,0.35]；
#       默认 300 样本 seed=20261224：状态计数 calm 56/joy 61/stress 83/load 55/suppressed 45；row0 suppressed、latents.valence −0.217448、clean AU1 0.330562、features AU1 0.287245；
#       suppressed 200 样本缺失率 .065/.025/.055/.045；missingRate 0.3 → 缺失率 .34/.3/.25/.32；controls 受控样本（无噪声/漂移）；漂移公式逐样本可复算
#     反事实探针：calm 原型扫描 valence [−1,0,1] → level 0 face [0.176,0.2205,0.122,0.222,0.116,0.2185]；deltaFromBaseline 模态均值 face [0.002916,−0.01575,0.030833]；
#       生成器指纹：configHash（FNV-1a，不含 seed/samples）neutral 55cb9b3c、expressive 7472d258，rulesHash 2c98ecf1
#     两样本统计手算：KS 相等 → 0；8×0 vs 8×1 → 1@0 a>b；[1,2,2,3] vs [2,2,2,3] → 0.25@1 a>b；[3,4,5,6,7] vs [1,2,3,4,5] → 0.4@2 b>a；
#       MMD 8×0 vs 8×1：标准化带宽 1.936492、MMD²=2−2e^−0.5=0.786939、p 0.04（置换 49 次、exceed 1）显著；自定义带宽 0.5 → 2−2e^−7.5=1.998894、p 0.05（19 次）；alpha .01 不显著
#     域差审计：同画像不同 seed（300 vs 300）→ pass/low（max|SMD| 0.167261 gaze/gazeAversion、maxKS 0.116667、max|logVarRatio| 0.183593、overall MMD² 0.004901 p 0.58、标签 TV 0.073333/JSD 0.005529）；
#       恒等数据 → 全 0/p 1/pass；expressive 参照 → fail/high（face/AU25 max|SMD| 0.817999、face KS 0.42、MMD² 0.054693 p 0.02；voice moderate 0.170508；告警 mean/shape/distribution/variance/overall 5 项）；
#       noiseScale 2.5 参照 → high 方差偏移（max|logVarRatio| 1.297869）；missingRate 0.3 参照 → high 缺失偏移（gap 0.333333/0.32/0.313333/0.303333）；
#       stateDistribution [1,1,0,0,0] 参照 → critical（标签 TV 0.61/JSD 0.405251、calm 135/joy 165 vs S 56/61）；维数不符/单侧缺失/available=false → no-comparable-modalities + excludedModalities 明细
#     防“合成自证”六门禁：evaluation-real-data / real-data-verified / evaluation-independence / domain-gap-audit / uncertainty / provenance；
#       全通过 → claimable=true/verdict real-data-claimable（告警 verification-caller-declared：真实数据核验为调用方声明）；同源合成评测 → synthetic-only（reasons evaluated-on-synthetic-data/real-data-unverified/same-generator-evaluation）；
#       subject-overlap/preprocess-leakage/same-generator-evaluation/domain-gap-unaudited/domain-gap-unavailable/domain-gap-too-large/gain-uncertain/gain-not-significant/missing-generator-provenance 各自单因失败；
#       缺 configHash 仅告警；requireDomainGap:false 缺域差仅告警 domain-gap-not-required；空声明 → not-claimable
#     端到端 runAvatarAudit：默认 + seed7 中性参照 + 透传 claim → gap pass/low、verdict synthetic-only（provenance 自动注入生成器 id）；无 real → domainGap null/告警 real-sample-missing/4 项失败；
#       expressive 参照 → gap fail/high/domain-gap-too-large；全通过 claim → real-data-claimable；坏 real → gap 不可用告警 domain-gap-unavailable+domain-gap-{reason}
#     报告：renderAvatarAuditReport 接受 audit-report/domain-gap/claim-audit 三 schema → Markdown（audit 44 行、gap-only 21 行、claim-only 20 行；markdown===lines.join('\n')）
#     scripts/avatar_eval.mjs（package.json avatar:eval）：simulate | probe | gap | claim | audit | report；成功/退化 exit 0（available:false+reason 或告警型 claimable:false/gapAudited:false），参数/结构/写入错误 exit 2，--out 与 stdout 一致
#     全部为合成数字人数据、合成/代理参照样本与工具链验证；域差统计只描述样本分布差异而非完整真实域偏移度量或等价性证明，声明门禁只校验声明的来源/独立性/域差证据/不确定性/溯源字段（真实数据核验为调用方声明）不替代真实数据审核；
#       不代表真实人类情绪/负荷识别准确率、真实合成-真实等价、真实临床或商业净收益、真实个性化效果或真实生产部署保证（真实数据、伦理审批与外部效度待 ACC-02）
node scripts/avatar_eval.mjs simulate --samples 120 --seed 20261224 --archetype neutral --out avatar-sim.json
node scripts/avatar_eval.mjs probe --latent valence --levels -1,0,1
node scripts/avatar_eval.mjs gap avatar-sim.json real-cohort.json --permutations 49 --out avatar-gap.json
node scripts/avatar_eval.mjs claim claim.json --out avatar-claim.json
node scripts/avatar_eval.mjs audit real-cohort.json --samples 120 --claim-file claim.json --out avatar-audit.json
node scripts/avatar_eval.mjs report avatar-audit.json --out avatar-audit-report.json
node tests/avatar_tools.mjs   # 8/8（默认/画像/表达规则/探针/指纹/生成器/摘要/KS/MMD/域差快照/结构稳健性/声明门禁/端到端/渲染/CLI 与接线）

# 34. 候选批次 100（第一百批 · 第三版候选收官）：可识别性与社会信号审计（观测-标签冲突 → TV/JS/重叠 → 阈值混淆图等价类 + 冲突质量/熵/MI/经验贝叶斯上限 + 社会信号渠道与策略性表达掩饰博弈 + 策略性识别上限 + 检测基率上限 + 欺骗/掩饰声明审计 + 端到端流水线与 Markdown 报告）：
#     assets/js/identifiability.js（13 导出）：IDENTIFIABILITY_DEFAULTS / observationDivergence / channelMutualInformation / identifiabilityClasses /
#       simulateConflictRecords / auditIdentifiability / signalingChannel / simulateSignalingGame / strategicDetectionBound / deceptionBaseRateCeiling /
#       auditSocialClaim / runSocialSignalAudit / renderSocialSignalReport
#     散度与互信息手算：[.6,.4] vs [.2,.8] → TV .4、JS .124511、overlap .6、BC .912096、Hellinger² .087904；默认 calm/stress 渠道 prior [.6,.4] → H(T) .970951、
#       H(O) 1.570951、H(O|T) 1.295462、H(T|O) .695462、MI .275489 bits（normalized .283731）；均匀先验 MI .285829；退化先验 → MI 0/normalized null 并告警
#     可识别性：P(obs|label) 两两散度 ≤ 阈值（tv .2 或 js .05）建混淆图 → 连通分量=等价类（单元素=可识别、多元素=歧义）；冲突箱/冲突质量/obsBins/熵/MI/经验贝叶斯准确率上限与多数类基线；
#       A/B 同观测 x（各 10）+ C 观测 y（10）手算 → EC1[A,B]/EC2[C]、可识别 [C]、H(label) 1.584963、H(label|obs) .666667、MI .918296（norm .57938）、冲突质量 .666667、EB 上限 .666667/基线 .333333；
#       D 6x4y vs E 2x8y → TV .4/JS .124511，阈值 .2 可识别 / .5 合并（单类 minSep null）；数值分箱 binEdges [0,.5,1] → EC1[P,R]/EC2[Q]、EB .666667、MI .459148；自动等宽/越界夹取/非法 binEdges 回退；
#       默认合成冲突记录（calm/joy/stress/load 各 30、共 120 行 seed=20261224；观测计数 low 51/mid 25/high 44）→ 歧义类 [calm,joy]（TV .133333）/[load,stress]（TV .1）、可识别 []、
#       MI .487941（norm .243971）、冲突质量 1（3 冲突箱）、EB 上限 .441667/误差 .558333/基线 .25
#     社会信号渠道：truthful=本类型；mask=(1−m)q_t+m·neutral；exaggerate=normalize(max(0,(1+g)q_t−g·q_other))；mimic=另一类型；
#       默认 calm mask [.46,.37,.17]/exaggerate [.714286,.285714,0]/mimic [.1,.3,.6]；stress mask [.31,.37,.32]/exaggerate [0,.285714,.714286]/mimic [.6,.3,.1]
#     策略性表达/掩饰博弈：16 纯发送者策略 × 8 纯接收者告警规则；发送者偏好不被告警（P(no alarm)−actionCost），接收者收益=准确率；
#       默认唯一纯均衡 exaggerate/mimic @ 告警 [high]：收益 calm .95/stress .65（期望 .83）、准确率 .64（基线 .6、增益 .04）、TV .114286、leakageBits .056423、pooling false；
#       16 策略快照（truthful/truthful .78/.5/.275489；truthful/mimic 池化 .6@mask0；exaggerate/exaggerate .885714/.714286/.693536；mask/mimic .6@mask0 非池化 TV .14）；
#       高成本变体（mimic 1/mask .9/exaggerate .9）→ 唯一均衡 truthful/truthful@[high]（收益 .9/.4、准确率 .78、增益 .18）
#     策略性识别上限：无成本无约束下可池化 → baseline=Stackelberg=maximin=.6、strategicLeakage 0（告警 pooling-nullifies-detection-advantage）；池化策略 2 个（truthful/mimic、mimic/truthful）；
#       maxBayesAccuracy .885714（exaggerate/exaggerate）；均匀先验全 .5/max .857143；exaggerateGain 0 → maxBayes .78；perRuleWorst 8 条（[]→.6；[low]→.171428；[high]→.28；全告警→.4）
#     基率上限：se .9/sp .9/π .1 → PPV .5、NPV .987805、accuracy .9、alarmRate .18、falseAlarmShare .5、LR+ 9、LR− .111111；π .05 → PPV .321429、NPV .994186、falseAlarmShare .678571；se=sp=1 → PPV 1；se=sp=0 → PPV 0
#     欺骗/掩饰声明审计七门禁（task-scope/cue-scope/real-data-verified/independent-test/pre-registered/signal-audited/uncertainty）：
#       欺骗类全部通过 → support bounded-task-only、claimable=false（始终告警 general-deception-claim-not-supported；永不 real-data-claimable）；非欺骗类全部通过 → real-data-claimable；
#       默认声明（unconstrained-life + face-only）→ not-supportable（reasons 5 项）；单因失败/requireSignalAudit false/face-only-limited/退化 invalid-claim 全测
#     端到端 runSocialSignalAudit：默认 summary（歧义类 2 对、EB 上限 .441667、MI .487941、均衡 exaggerate/mimic@.64 增益 .04、baseline=Stackelberg=maximin .6、leakage 0、PPV .5、support not-supportable）；
#       renderSocialSignalReport → 确定性 Markdown（默认 52 行、自定义 53 行；含等价类表/博弈均衡/识别上限/基率上限/门禁表/综合结论）
#     scripts/identifiability_eval.mjs（package.json identifiability:eval）：simulate | audit | game | bound | base-rate | claim | pipeline | markdown；成功/退化 exit 0（available:false+reason 或告警型结论），参数/结构/写入错误 exit 2，--out 与 stdout 一致；117 类非法 exit 2
#     全部为合成冲突记录/理想化离散信号渠道/玩具博弈枚举与工具链验证；等价类只是给定样本/分箱/阈值下混淆图的连通分量闭包，经验贝叶斯上限只是样本内拟合上限，博弈/识别上限只说明该玩具模型内的策略性表达效应；
#       不构成真实世界可识别性、真实测谎/欺骗检测能力、真实人类情绪/负荷识别准确率、真实读心或临床/商业净收益的证明；真实数据与受控任务采集待 ACC-02
node scripts/identifiability_eval.mjs simulate --per-label 30 --seed 20261224 --out conflict-records.json
node scripts/identifiability_eval.mjs audit conflict-records.json --tv-threshold 0.2 --out identifiability.json
node scripts/identifiability_eval.mjs game --costs truthful=0,mask=0.15,exaggerate=0.05,mimic=0.25
node scripts/identifiability_eval.mjs bound --prior 0.6,0.4
node scripts/identifiability_eval.mjs base-rate --sensitivity 0.9 --specificity 0.9 --prevalence 0.1
node scripts/identifiability_eval.mjs claim claim.json
node scripts/identifiability_eval.mjs pipeline --out social-signal-audit.json
node scripts/identifiability_eval.mjs markdown social-signal-audit.json --out social-signal-report.json
node tests/identifiability_tools.mjs   # 8/8（默认/散度/互信息/等价类/合成冲突记录/可识别性审计/渠道/博弈/识别上限/基率/声明审计/流水线与渲染/CLI 与接线）
```

# 35. 第一百零三批：ACC-02 真实数据接入预检（材料齐备度/格式/阈值预检；不代表真实验证）：
#     assets/js/acc02-readiness.js（9 导出，统一出口 294→303 符号；sw.js 预缓存）：
#     ACC02_READINESS_DEFAULTS（阈值 minSubjects=30/minAuPositiveEvents=100/minPerEmotionClass=30/minRaters=2/minAnnotationItems=20、留存上限 3650 天）、
#     INTAKE_GATE_IDS（14 道）、hashIntakeManifest（规范字段 canonical JSON SHA-256）、normalizeIntakeManifest（白名单归一化/未知字段忽略/不共享引用）、
#     evaluateReadinessGates、auditAcc02Readiness、summarizeReadiness、renderAcc02ReadinessMarkdown、buildIntakeTemplate
#     14 道门禁：manifest-identity、consent、ethics-approval、deidentification、data-license、retention、real-data-source（fail-closed：syntheticOnly 未显式 false 或 fixtureOnly=true 均拒）、
#     dataset-provenance（指纹/规模/受试者 ID 一致性）、sample-size、annotation-package（独立标注者/条目/一致性报告哈希/仲裁）、preregistration、frozen-split（train/val/test 不相交/冻结）、
#     exclusions-discipline（冻结后剔除须 documentedAfterFreeze 并告警）、governance-review（人工复核签署）
#     scripts/acc02_readiness.mjs（package.json `acc02:readiness`）：audit（microx-acc02-readiness JSON）/ markdown（确定性中文）/ template（占位清单模板）；
#     --out 与 stdout 逐字节一致；--require-ready 未就绪退出 1（仍输出报告）；默认退出 0；参数/文件/JSON/顶层类型错误退出 2 且 stdout 为空
#     声明边界：intakeReady=true 仅表示材料齐备、可提交人工伦理/数据治理复核；realDataVerified 恒 false、requiresHumanReview 恒 true、noAccuracyClaim=true；
#     只核对字段/格式/阈值，不验证伦理批件/同意书/数据来源真实性，不代表真实数据验证、真实准确率、风险保证或诊断/测谎结论
node scripts/acc02_readiness.mjs template --study-id MY-STUDY-001 --out acc02-intake.json
node scripts/acc02_readiness.mjs audit acc02-intake.json --out acc02-readiness-report.json
node scripts/acc02_readiness.mjs audit acc02-intake.json --min-subjects 30 --require-ready
node scripts/acc02_readiness.mjs markdown acc02-intake.json --out acc02-readiness-report.md
node tests/acc02_readiness_tools.mjs   # 8/8（默认/模板/完整合成夹具/14 门禁单因失败矩阵/阈值/规范化哈希/摘要与 Markdown/CLI 正负例/接线）

离线动画教程见 `docs/tutorial.html`（3 分钟上手 / 5 分钟研究模式 / 10 分钟开发者接入，无外部资源）。

精度与“读心”能力规划见 `docs/精度与读心能力路线图.md`：把“绝对精确/读心”改写为零静默错误、受控选择性风险、确定性与真实数据闭环四条契约；**已完成路线图代码侧批次 79–86 及候选扩展 87、88、89、90、91、92、93、94、95、96、97、98、99、100（第三版候选 95–100 收官）**：批次 79（对抗/模糊/确定性矩阵）、批次 81（风险-覆盖与受控拒识）、批次 80（变异测试门禁）、批次 83（A/B 受试者级配对统计门禁）、批次 84（错误画像与最小复现流水线）、批次 82（多源一致性与不确定标记）、批次 85（多人脸跟踪与遮挡对抗合成回归，默认匈牙利匹配；真实多人现场待验证）、批次 86（精度契约 `docs/精度契约.md` + `scripts/accuracy_contract.mjs` 记分卡与 CI 汇总门禁，区分 `synthetic_pass` 与 `real_data_unverified`）、候选 88（标注真值建模与上限估计 `annotation-truth.js` + `annotation_agreement.mjs --truth`；估计上限不是真实准确率或实证人类上限）、候选 91（OOD/分布漂移检测 `ood.js` + `scripts/ood_eval.mjs`：马氏距离自助阈值、能量距离置换、缺失通道、分层告警与校准漂移合并；默认阈值为启发式）、候选 89（保形预测集与在线覆盖控制 `conformal.js`：分裂共形 LAC 有限样本分位/预测集空集保护/评估 Wilson CI + ACI 在线 α 有界更新 + `scripts/conformal_eval.mjs`；合成夹具验证，不代表真实覆盖保证）、候选 87（多模态同步底座 `multimodal.js` + `scripts/import_multimodal.mjs`：规范 7 模态时间轴 schema、CSV/JSONL/JSON 适配与字段别名、共享锚点时钟偏移中位数估计、统一网格最近样本对齐并对缺失模态显式 `null`+`missing`（不插值）、既有帧容差合并、确定性合成多模态流与漂移注入；合成夹具验证，不代表真实传感器同步精度或真实多模态精度）、候选 90（主动探测引擎 `active-probe.js` + `scripts/active_probe_eval.mjs`：8 项任务电池（情绪诱发/认知负荷/问答/博弈）、EIG 自适应选题/随机化区组、贝叶斯后验更新与响应量化、任务时间轴、合成被试模拟（EIG 相对随机/固定顺序的合成对照）、离线复算分析包与会话 JSON `activeProbe`；`?probe=adaptive|randomized` 可选，默认固定四段不变；仅合成/工具链验证，不代表真实读心或准确率）、候选 92（分层贝叶斯个体化离线工具 `individualize.js` + `scripts/individualize.mjs`：DerSimonian–Laird 群体先验、经验贝叶斯收缩（baseline/threshold/logTemperature）、受试者内 bootstrap SE、LOSO 留出评估与配对 bootstrap、合成多受试者夹具；默认合成 hierarchical Brier 0.177787 优于 independent 0.185441 与 global 0.1906，配对增益 vs independent 0.007654 CI [0.002083,0.013359]，vs global 点估计 0.012813 但 CI [-0.004429,0.035266] 跨 0；仅合成/工具链验证，不代表真实个体化增益或真实读心）、候选 93（多尺度潜状态粒子滤波离线工具 `latent-state.js` + `scripts/latent_state_eval.mjs`：4 连续潜状态 valence/arousal/load/engagement、3 机制 calm/engaged/stressed、多时间尺度 AR(1) 18/6/36/26s、缺失只预测与越界离群跳过、Huber 稳健似然、SIR 粒子滤波与 ESS 系统重采样、50/80/95% 可信区间/机制后验/MAP、合成校准评估默认 5×120×300 覆盖率 0.48625/0.7825/0.928333 容差内、MAE 0.07339/meanPosteriorSd 0.087217、机制准确率 0.603333、可选 `buildLatentStateFields` 报告/JSON 字段；不新增浏览器 UI；仅合成潜变量/工具链验证，不代表真实读心、真实情绪/负荷识别或真实准确率）、候选 94（评测防过拟合治理 `eval-governance.js` + `scripts/blind_eval_protocol.mjs`/`measurement_invariance.mjs`/`predictive_validity.mjs` + `docs/评测治理模板.md`：加盐隐藏标签承诺与协议缺项/篡改/哈希不匹配/超预算 fail-closed、模型/数据卡登记表防合成证据声称真实数据验证、锚回归探索性测量不变性筛查（合成等价→scalar、截距 DIF i2→metric、载荷 DIF i3→configural）、纵向预测效度（AUC 0.736463 CI [0.667062,0.802334]/Brier 0.208823/ECE 0.08298/重校准/按 horizon 分层）与决策曲线（最优阈值 0.05、最大净获益 0.458158、优于 treat-all/零 15 阈值）；三个 CLI 合计 61 类非法 exit 2；全部为协议/哈希/合成夹具与工具链验证，不代表真实读心、真实临床净获益、真实准确率或公平性结论）；候选 95（信息论上限仪表盘 `information.js` 13 导出 + `scripts/information_eval.mjs` 五子命令：分箱/KSG MI 与条件熵、M-M 与置换偏差校正、模态消融 bits、人-人一致性噪声上限与 bootstrap CI、合成已知联合分布、仪表盘上限差距；合成验证：gaussian ρ=0.7 理论 0.485715 bits vs KSG 0.486218；独立置换校正 0.001793/p=0.12 不显著；3×3 噪声上限 0.06991 bits；92 类 CLI 非法 exit 2；仅合成/工具链，不代表真实信息上限或实证人类上限）；候选 96（多模态概率融合引擎 `fusion.js` 10 导出 + `scripts/fusion_eval.mjs` 四子命令：晚期 log-linear/线性意见池、中期对角高斯似然融合、模态可靠性估计、JSD/MAP 冲突、合成 3 状态×4 模态生成器、融合评测与全模态/单模态/留一消融；合成 300/300 校准-评测：晚期等权 acc 0.693333/Brier 0.404071/ECE 0.027163 校准良好，可靠性加权的过度自信负结果 Brier 0.458226/ECE 0.130104，中期高斯 acc 0.67/Brier 0.417382/ECE 0.058311，缺失模态不崩、全缺失优雅退化；73 类 CLI 非法 exit 2；仅合成生成模型/工具链，不代表真实读心、真实多模态观测分布或真实可靠性排序）；候选 97（对话式主动探询策略 `inquiry.js` 13 导出 + `scripts/inquiry_eval.mjs` 五子命令：10 题冻结问题库、EIG/UCB bandit/随机/固定顺序选题、filter/debias 引导偏差控制、ask/answer/skip/stop 事件编码与离线复算篡改检测、合成应答者对照、Guided Probe 桥接；120 受试者×5 步无偏 EIG acc 0.725/Brier 0.417104 优于随机 0.625/0.501244 与固定 0.591667/0.493472，有偏 naive EIG 0.566667/0.613462 → filter 0.625/0.5171、debias 0.625/0.526924，calm seed6 误判 joy 被 filter/debias 纠正，桥接复算与 active-probe 终态/EIG 一致；65 类 CLI 非法 exit 2；仅合成问题库/似然表/合成应答者与工具链，不代表真实受试者应答行为、真实引导偏差大小或真实读心）；候选 98（行为预测目标与端侧个性化仿真 `behavior-sim.js` 13 导出 + `scripts/behavior_eval.mjs` 七子命令：合成纵向受试者 40×60、L2/proximal logistic 行为模型与 holdout 泄漏守卫、AUC/Brier/DCA 手算校验、联邦裁剪+高斯 DP 不可变账本、LOSO 中心化与端到端端侧个性化；默认面板 local−global ΔBrier +0.035369 CI[0.025364,0.043505]、local−scratch +0.024121 CI[0.016221,0.031282] 均 improved，global−scratch ΔBrier −0.011248 CI[−0.024422,0.001678] 不显著；联邦端侧 ΔBrier +0.032917 CI[0.02315,0.041483] improved、账本 16/4e-5 用尽；87 类 CLI 非法 exit 2；账本/数值不代表真实差分隐私部署保证、真实个性化效果或真实人类行为预测准确率，真实数据待 ACC-02）；候选 99（数字人生成器与合成-真实域差审计 `avatar-audit.js` 13 导出 + `scripts/avatar_eval.mjs` 六子命令：5 原型/5 潜状态/4 画像的确定性多模态数字人（face 6/voice 4/gaze 3/behavior 3）、受控 controls、漂移与缺失、反事实探针、生成器 configHash、KS/SMD/logVarRatio/RBF-MMD² 置换检验与标签 TV/JSD 域差审计（同画像 pass/low；expressive → fail/high face/AU25 SMD 0.817999；noiseScale 2.5 → 方差偏移 high；missingRate 0.3 → 缺失偏移 high；状态偏斜 → critical TV 0.61）、防“合成自证”六门禁（默认同源合成评测 verdict=synthetic-only；全通过需调用方声明真实数据核验并告警 verification-caller-declared）、端到端审计与 Markdown 报告；101 类 CLI 非法 exit 2；域差统计只描述样本分布差异而非完整真实域偏移度量或等价性证明，门禁不替代真实数据审核，真实数据待 ACC-02）；候选 100（可识别性与社会信号审计 `identifiability.js` 13 导出 + `scripts/identifiability_eval.mjs` 八子命令：观测-标签冲突 → P(obs|label) 两两 TV/JS/重叠 → 阈值混淆图连通分量=等价类 + 冲突质量/熵/MI/经验贝叶斯上限；默认合成 120 行 → 歧义类 [calm,joy]（TV .133333）/[load,stress]（TV .1）、可识别 []、MI .487941、EB 上限 .441667；散度手算 TV .4/JS .124511；渠道 4 动作与策略性表达博弈默认唯一纯均衡 exaggerate/mimic@[high]（收益 .95/.65、准确率 .64/增益 .04），高成本变体 truthful/truthful .78/.18；无成本池化 → baseline=Stackelberg=maximin=.6、strategicLeakage 0、池化策略 2 个；基率上限 .9/.9/π .1 → PPV .5/falseAlarmShare .5，π .05 → PPV .321429；欺骗/掩饰声明七门禁：欺骗类最高 bounded-task-only、永不 real-data-claimable，默认声明 not-supportable，非欺骗全通过 → real-data-claimable；端到端流水线与 Markdown 报告；117 类 CLI 非法 exit 2；等价类/经验贝叶斯上限/博弈与识别上限只说明给定样本/分箱/阈值与玩具模型内效应，不构成真实世界可识别性、真实测谎/欺骗检测能力、真实读心或真实人类情绪/负荷识别准确率证明，真实数据与受控任务采集待 ACC-02）；**第一百零一批**变异基线补测（0.5212→0.8545）、**第一百零二批**变异门禁收口与扩容（full 默认门槛 0.85、31 目标 216 候选、score 0.8889、显式 98/98 全杀，24 个等价/不可达存活项归档 `docs/变异等价项说明.md`）、**第一百零三批** ACC-02 真实数据接入预检（`assets/js/acc02-readiness.js` + `scripts/acc02_readiness.mjs`：14 道材料齐备度门禁 + JSON/Markdown/模板 CLI；`intakeReady=true` 仅供人工伦理/数据治理复核、`realDataVerified` 恒 false、`requiresHumanReview` 恒 true；`tests/acc02_readiness_tools.mjs` 8/8，统一出口 303 符号，run-all 66/66）；**代码侧候选扩展 87–100 已全部完成（第三版候选 95–100 收官）；真实数据采集与现场验证（ACC-02）仍阻塞**，长期需多模态传感、合规真实标注、心理测量效度与伦理治理路线。

也可以一条命令跑完全部测试（当前 **66 个脚本：Node 49 + 浏览器 17**；自动运行纯算法自检；若 8765 端口服务器未启动会自动拉起并在结束时关闭）：

```bash
node tests/run-all.mjs     # 或 npm run test:browser；仅纯算法自检用 npm test
```

> 浏览器回归稳定性（第五十七批）：`tests/regress.mjs` 等待演示会话真正满足 `mode=demo && running=true && now()>1.5` 后再操作，并用 `mustWait` 在超时时输出页面状态；`tests/multiface.mjs` 对页面就绪/假摄像头+本地模型冷启动分别使用 40s/60s 等待并在失败时附带状态诊断，减少高负载下偶发超时与级联误报。

`tests/shot.mjs` 用于截图检查（可选），默认输出到 `tests/artifacts/`，该目录已通过 `.gitignore` 排除产物。测试会在系统临时目录创建 Edge 配置目录并在退出时清理；如脚本异常中断留下 `microx-*` 临时目录，可手动删除。

---

## 六、隐私

- 视频帧只在内存中处理，**不写入磁盘、不上传网络**
- 页面不加载任何外部 CDN 或在线字体（运行时与模型均已本地化到 `vendor/` 和 `models/`；界面字体使用系统字体，跨平台字形与视觉会略有差异）
- 只有在主动导出报告/截图时，才生成本地文件
- 关闭页面后内存中的当前会话数据即消失（刷新也会清空当前会话；只有你主动校准/保存的档案基线与会话保存在本机 IndexedDB）
- 本机 localStorage 仅保存：首次同意状态、显示模式、界面语言、视线中心基线；可在帮助面板「撤回同意」或「删除全部本地数据」中撤回/清除

---

## 七、项目结构

```
微表情/
├── index.html
├── start.bat                  # 一键启动
├── server.js                  # 零依赖静态服务器（Node）
├── README.md
├── assets/
│   ├── css/app.css
│   └── js/
│       ├── main.js            # 应用装配、UI、事件流、报告
│       ├── face-engine.js     # MediaPipe 封装
│       ├── au.js              # blendshape → AU / 视线 / 头姿
│       ├── detector.js        # 微表情事件检测
│       ├── psych.js           # 情绪原型 + 心理判读
│       ├── charts.js          # 雷达图 / 时间曲线
│       └── demo.js            # 合成信号、合成人脸、自检
├── tests/                     # 算法自检 + UI/摄像头冒烟测试
├── docs/
│   └── 产品与研究计划.md       # 研究级/商业化路线、验证与合规
├── models/
│   └── face_landmarker.task   # 3.7MB 本地模型
└── vendor/tasks-vision/       # 本地 MediaPipe 运行时（wasm）
```

技术栈：原生 ES Modules + Canvas 2D + MediaPipe Tasks Vision。无构建步骤、无 npm 依赖。`package.json` 仅提供便捷脚本（`npm start` / `npm test` / `npm run test:browser`），应用版本号统一来源于 `assets/js/version.js`（当前 `1.0.0`）。第三方组件与许可说明见 `THIRD_PARTY_NOTICES.md`；本项目自身代码标记为 `UNLICENSED`（私有），正式对外分发前请补充 `LICENSE`。

模块划分（原生 ESM，无打包器）：`main.js` 负责装配与 UI 流程；`state.js` 集中定义全局状态工厂与 `resetSessionRuntime()` 统一重置入口；`config.js` 集中检测阈值/指标权重/时间常数；`report.js` 负责报告 HTML 与 JSON/CSV/逐帧 CSV 导出；`raw-store.js` 是逐帧数据的列式 TypedArray 存储；`multiface.js` 负责多人脸稳定 ID 跟踪与逐脸独立分析（`?multiface=1`，最多 5 张脸）；`au.js`/`detector.js`/`psych.js`/`charts.js`/`demo.js`/`face-engine.js` 分别对应 AU 映射、微表情检测、情绪解码、图表、演示信号与 MediaPipe 封装。

关于运行时体积：`vendor/tasks-vision/wasm/` 同时保留了 SIMD 与 non-SIMD 两套 wasm（磁盘约 19MB），用于兼容不支持 SIMD 的旧浏览器；运行时按浏览器能力只加载其中一套。现代浏览器（Chrome/Edge 91+、Safari 16.4+、Firefox 89+）只需 SIMD 版本，若确定不兼容旧浏览器可自行删除 `*_nosimd_*` 两个文件。

PWA：`manifest.webmanifest` + `sw.js` 在 localhost/HTTPS 下自动注册，采用 network-first（在线总是获取最新资源，失败时回退离线缓存），提供 192/512 PNG 图标与 maskable 图标；`PRECACHE` 逐个 `settled` 预缓存，单个文件缺失不会导致安装失败；`node scripts/make-deploy.mjs` 会自动同步 `deploy/sw.js` 的 `CACHE` 版本号并校验预缓存清单（`CACHE` 版本来源为 `assets/js/version.js`）。画面可用度 `quality` 由几何可用度与像素级采样（亮度、对比度、梯度清晰度）合并而成。

实验性/部分接入：`assets/js/multiface.js`（`?multiface=1` 可选启用多人脸独立分析：最多 5 张脸，每脸独立检测器/门控/自适应基线/事件/判读，稳定 ID+TTL，可点击固定主读或暂停单脸；默认关闭时仍为单主体+旁观者遮罩；全局 8 秒校准与 Worker 在该模式下停用；目前仅有纯算法单测与合成帧浏览器回归证据，真实多人场景的跟踪性能、遮挡/交叉换位稳定性与准确率需现场验证）、`assets/js/emotion-train.js` + `scripts/loso_eval.mjs`（ACC-07 / ACC-12 / ACC-18：情绪 MLP 训练/评估核心纯函数；按受试者留一交叉验证，留出受试者不参与标准化/权重/温度缩放，缺失 subject 直接拒绝，输出每折与汇总指标、最差受试者与 warnings；`models/emotion-model.sample.json` 为合成冒烟模型，真实泛化仍需合规标注集）、`assets/js/reliability.js` + `scripts/calibrate_confidence.mjs`（ACC-11 / EXT-B-05 置信度校准：在「会话 JSON + 审核标注集 JSON」上拟合 Platt 缩放与可靠性分箱/ECE/Brier，`?confidenceCalib=` 加载后仅 `calibrated=true` 时应用于单脸/多人脸判读并保留 `confidenceRaw`，无证据保持 0/「证据不足」，404/非法/退化回退未校准；`models/confidence-calibration.sample.json` 仅为合成冒烟夹具，真实标注集上的命中率对齐仍需 ACC-02 数据）、`assets/js/delegate.js`（`?delegate=cpu|gpu|auto` 推理后端偏好/回退：GPU=MediaPipe 的 WebGL 后端，`cpu` 跳过 GPU，`auto/gpu` 失败回退 CPU 并提示；WebGPU 仅做 `navigator.gpu` 能力探测并记录 `meta.model.webgpu`，vendored tasks-vision 尚无 WebGPU delegate）、`assets/js/chart-worker-client.js` + `render-worker.js` + `layer-worker-client.js` + `overlay-render.js` + `demo-render.js`（`?render=worker` 用 OffscreenCanvas Worker 绘制雷达图/时间曲线、实时叠加层与合成演示人脸并回传统计/`meta.rendering`，不支持或初始化失败时回退主线程；低端/移动设备与真实摄像头下的 FPS 收益需现场测量）、`assets/js/core-worker.js`（`?worker=1` 启用 Web Worker 后处理：检测器/情绪解码/泄漏/漂移比在 Worker 运行，latest-frame 背压、失败自动回退主线程；MediaPipe 人脸检测与关键点→AU 仍在主线程，真实摄像头下需现场复核）、`assets/js/plugins.js`（插件机制：`emotionPrototypes` 已合并接入 `decodeEmotions` 与本地化 `getEmotionCatalog()`，并保留 `reportSection`/`transformExport` 钩子；`assets/js/index.js` 统一出口与本地私有 `microx-core` 包元数据就绪，但独立 npm/包仓库发布尚未执行，需许可证/包名/产品决策）。顶栏 `EN / 中文` 按钮无需刷新即可切换全部界面静态标签/动态文案、状态栏、多人脸轨道清单、判读叙事（`buildReading()` 的 13 类标题/正文/标签/建议）、AU 名称、情绪列表、置信分档文案、报告弹窗、JSON/CSV/精修事件 CSV 导出语言、帮助面板/首次使用向导/展台吸引屏、引导观察步骤与结果弹窗、事件详情弹窗（含标注按钮与占位符）、审核工作台与标注集导出、回放面板、已保存会话列表/保存/对比提示、展台动态提示与 schema/备份/校验错误详情（占位符、`aria-label`、`title` 同步；语言写入 localStorage；报告弹窗打开或判读显示中切换均立即重绘）；应用使用系统字体无需子集，日期按 `locale` 格式化，仅开发者控制台日志与离线训练/工具脚本说明等内部文本保留中文。

---

## 八、边界与伦理

微表情研究本身仍有争议，工程实现也存在明确限制：

1. **AU 不是情绪**。同一个 AU 可以出现在不同情绪、说话、咀嚼、打哈欠中。
2. **个体差异巨大**。有人天生表情少，有人习惯性抬眉；基线（`base`）需要现场适应。
3. **环境敏感**。逆光、眼镜反光、口罩、低帧率、远距离都会显著降低可信度。
4. **不能测谎**。没有任何面部线索被科学界承认为可靠的谎言指标。本工具的「掩饰指数」只表示"快速表情与持续表情不一致"，不等于欺骗。
5. **不要用于对他人不利的决策**。招聘、审讯、保险、医疗筛查等场景均不适合。
6. **文化与神经多样性**。自闭谱系、面瘫、帕金森等会改变面部运动模式，结果不具可比性。

合理用途：自我觉察训练、沟通复盘、人机交互研究、演示与教学。

---

## 九、常见问题

**摄像头打不开？**
确认地址是 `http://localhost:8765/`，浏览器已授予摄像头权限，且没有其他程序占用摄像头。

**一直提示"未检测到人脸"？**
靠近一点、让脸占画面 1/3 以上、避免强逆光；关闭"镜像"不影响检测。

**GPU 模式报错？**
程序会自动回退 CPU。CPU 模式功能可用但 FPS 明显更低；如果帧间隔超过 0.5 秒，检测器会重置包络以避免错误事件，此时微表情可能大量漏检，建议关闭其他占用、降低分辨率或换用支持 GPU 的浏览器。

**可以离线使用吗？**
可以。模型与运行时都在本地，启动服务器后断网也能运行。

**为什么事件有时延迟约半秒才出现？**
检测器需要等 AU 回落后并静默约 90ms 才能结算“持续时间/峰值”，事件分组还要再等约 420ms 合并相邻 AU（两者合计约 0.5 秒）；持续较久的细微表情会更晚结算。这是为了避免把持续表情误判成微表情或拆成多条。实时泄漏指数与 AU 面板没有这个延迟。

## 十、审查修复与灰度功能（2026-12-26，第一百零五批）

独立审查与优化方案见 `docs/读心能力独立审查与优化方案.md`。本批只修复发布阻断项并把离线后验工具灰度接入运行时，不改变“真实数据未闭环”的事实。

- **判读文案去断言化**：13 类判读标题/正文改为“线索 + 竞争假设 + 不能推出什么”，`tendency` 改为核对语境、澄清式提问、自我观察提示，不再输出确定性心理断言或人际操控/试探建议。
- **置信度语义诚实化**：未加载校准包或校准退化时显示“证据充分度（未校准启发式，非概率）”（`calibrationStatus=none`）；`?confidenceCalib=` 加载 `syntheticOnly=true` 合成样例包只标 `synthetic` 并明示仅演示，不当作真实校准；仅非合成校准包加载后才显示“校准命中概率”（`real`）。事件 JSON 带 `calibrationStatus/confidenceSemantics`。
- **主动探针透明度**：导出包与分析输出携带 `likelihoodSource='heuristic-v1'`、`likelihoodVersion`、`likelihoodHash` 与 `likelihoodNote`，明确后验来自手写启发式似然表 + 面部派生观测；每段新增可选用户自报（`selfReport`，仅研究标签，不参与后验更新）。
- **`?inference=1` 运行时后验灰度（默认关闭）**：`assets/js/state-inference.js` 将当前 AU/启发式指标/情绪原型映射为潜状态观测，输出 4 维连续后验 + 机制后验、演示用合成保形预测集与 OOD 状态；结果只写入事件/报告/JSON 的 `stateInference` 快照，不参与主判读与事件置信度，界面显示“后验·灰度演示”标签。全部标注 `syntheticOnly=true`、`evidenceLevel='synthetic_or_toolchain_only'`、`noAccuracyClaim=true`；演示用合成校准集不构成真实覆盖保证。
- **ACC-02 干跑与文案守卫**：`node scripts/acc02_dryrun.mjs [--out DIR]` 用合成会话/标注/多模态流 + 空白接入清单模板走通“导出→标注→打包→14 道门禁审计→缺口清单”（readiness 预期未就绪、`realDataVerified=false`）；`node scripts/claim_guard.mjs` 扫描对外文案的正向断言并校验精度契约不变量（CI 已接入）。
- **仍未改变**：真实数据闭环仍为 `real_data_unverified`（0 真实受试者/0 真实标注）；P1 真实数据 pilot 阻塞于伦理审批与 ACC-02 合规数据。产品口径仍是“行为线索提示器 / 研究工具”，不宣称读心、测谎、诊断或真实准确率。
