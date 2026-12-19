# Changelog

本项目遵循语义化版本（当前 `1.0.0`，版本号唯一来源见 `assets/js/version.js` 与 `package.json`）。

## [1.0.0] - 2026-12-19

### 新增
- 本地优先 PWA：`manifest.webmanifest`、`sw.js`（network-first + 离线回退缓存）、应用图标。
- 会话与档案持久化（IndexedDB）：多档案独立校准基线、保存/回放/删除会话、导出/导入全部数据、一键删除全部本地数据。
- 会话回放面板：倍速、上一/下一事件跳转（事件前 2 秒），回放不写入统计。
- 首次使用同意弹窗（本地记录，可撤回）、紧急清除（按钮 / `X` 键）、诊断包导出（不含人脸画面）。
- 检测预设（平衡 / 高灵敏 / 低误报 / 研究 / 自定义），导出记录 `meta.preset`。
- 大字 / 高对比显示模式（`A` 按钮，持久化）。
- 算法自检逐 AU 输出、60fps 短脉冲、眨眼伪迹、onset/apex/offset、10fps 低帧率用例（CLI 共 13 项）。
- 共享浏览器测试脚手架 `tests/cdp.mjs`（动态端口、waitFor、自动探测 Edge/Chrome）与一键 `tests/run-all.mjs`。

### 改进
- 全部 P0/P1 缺陷与缺陷优化清单 179 项完成：时间基/状态重置统一入口（`state.js`）、校准基线、伪迹语义、导出字段与时长口径、报告数据质量与校准阈值区块。
- 算法：检测器 fast 时间常数按 dt 自适应、启动仅看相对激活量、泄漏多 AU 饱和累加、onset/apex/offset 结构判定、微表情 vs 细微 vs 宏观分级、L2 范数情绪归一化、AU17/ AU25 信号校正、像素级画质采样。
- 性能：逐帧数据列式 TypedArray 存储（约 3–4MB 固定占用）、overlay 去 shadowBlur、demo 渐变/Path2D 缓存、DPR 可配置（上限 3）、缩略图异步编码。
- 测试：e2e/camera/calibration/regress/diag/shot 全部迁移至 `cdp.mjs`，消除固定端口与关键路径固定 sleep。
- 文档：README、帮助面板、模型卡、伦理模板、API 文档、隐私合规说明、培训指南、SaaS 基线说明。

### 已知限制
- 真实摄像头下 AU 映射精度、AU25 三维补偿与 `quality` 像素采样参数仍需现场实测校准。
- 单人脸模式（`numFaces: 1`）；未提供云端后端、SLA、WAF 等托管服务能力。

## 回滚说明
- 应用回滚：恢复上一版本目录并递增 `sw.js` 中的 `CACHE` 版本号，避免 Service Worker 提供旧缓存。
- 数据回滚：IndexedDB 数据库 `microx-db` 版本为 1；如 schema 变更需在 `storage.js` 中增加迁移逻辑。备份文件可通过“导入备份”恢复。
- 模型回滚：`models/face_landmarker.task` 的 SHA-256 记录在导出 JSON 的 `meta.model.hash`，回滚时比对 hash。
