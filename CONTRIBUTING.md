# 贡献指南

感谢愿意改进 MICRO-X。请先阅读 `README.md` 的「边界与伦理」以及 `docs/研究伦理与知情同意模板.md`。

## 开发约束
- 不使用构建步骤与第三方前端依赖；保持原生 ES Modules。
- 不引入云上传、遥测、外部 CDN 或在线字体。
- 不添加任何“测谎”“读心”“准确率 xx%”式宣传或隐藏分析入口。
- 涉及阈值、权重、时间常数的修改请集中到 `assets/js/config.js`，并在 JSON 导出中保持可复现。

## 本地检查
```bash
node tests/selftest.mjs     # 纯算法自检（无需浏览器）
node tests/run-all.mjs      # 全部测试（需要 Node 22+ 与 Edge/Chrome）
```
- 修改 `assets/js/*`、`index.html`、`assets/css/*` 后请同步递增 `sw.js` 中的 `CACHE` 版本号。
- 修改测试脚本请复用 `tests/cdp.mjs`，不要新增固定调试端口或关键路径固定 sleep。

## 提交规范
- 提交信息使用 `fix:` / `feat:` / `docs:` / `test:` / `refactor:` 前缀。
- 涉及隐私、导出字段、算法语义的变更必须同步更新 `README.md`、`CHANGELOG.md` 与 `docs/待办-缺陷与优化清单.md`。
- 新功能请附带至少一项可在 `selftest.mjs` 或浏览器测试中断言的验证。

## 问题反馈
请使用 `.github/ISSUE_TEMPLATE/` 中的模板，并提供诊断包（帮助面板 →「导出诊断包」，不含人脸数据）。
