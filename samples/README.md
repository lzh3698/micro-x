# 示例数据包（EXT-A-10 / EXT-H-05）

本目录由 `node scripts/make-samples.mjs` 生成，数据来源于 `assets/js/demo.js` 的确定性合成信号（`demoFrame`），**不包含任何真实人脸或个人信息**，可自由用于演示与测试。

| 文件 | 用途 |
|---|---|
| `demo-session.json` | 合成会话导出样例（符合 `assets/js/schema.js` 会话格式，30 秒、22 个事件） |
| `sample-backup.json` | 可在应用帮助面板「导入备份」中直接导入的示例档案 + 可回放会话 |

复现：运行 `node scripts/make-samples.mjs`（结果确定性可复现；时间戳字段除外）。
