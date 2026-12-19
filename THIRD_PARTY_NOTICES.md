# 第三方组件与许可说明

本项目自身代码为私有项目（`package.json` 中标记 `"license": "UNLICENSED"`），未授予对外分发或商用许可；如需开源或分发，请先由项目所有者补充正式的 `LICENSE` 文件。

项目内置/依赖的第三方组件如下，均随仓库本地化，不通过网络 CDN 加载：

| 组件 | 位置 | 说明 |
|---|---|---|
| MediaPipe Tasks Vision（`vision_bundle.js`、`wasm/vision_wasm_*`） | `vendor/tasks-vision/` | Google MediaPipe 的浏览器推理运行时。上游以 Apache License 2.0 发布；再分发时请保留上游版权与许可声明，具体以 [MediaPipe 仓库](https://github.com/google-ai-edge/mediapipe) 为准。 |
| Face Landmarker 模型（`face_landmarker.task`） | `models/face_landmarker.task` | Google MediaPipe 提供的预训练面部关键点/混合形状模型，使用与再分发须遵守其上游模型卡与许可条款。 |
| 界面字体 | 不随项目分发 | 仅引用操作系统本地字体（PingFang SC / Microsoft YaHei / system-ui 等），不打包字体文件，也不发起字体网络请求。 |

测试脚本仅使用 Node.js 内置模块与本机 Microsoft Edge 的 DevTools 协议，不引入 npm 第三方依赖。

如后续新增任何第三方代码、模型、字体或素材，请同步更新本文件。
