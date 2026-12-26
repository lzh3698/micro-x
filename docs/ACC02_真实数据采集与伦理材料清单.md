# ACC-02 真实数据采集与伦理材料清单（可执行版）

> 版本：2026-12-26 起草。适用范围：准备 **P1 真实数据 pilot** 并让数据包通过 `scripts/acc02_readiness.mjs` 的 14 道接入门禁。
> 边界：本清单是材料准备与流程核对清单，**不构成法律/伦理意见，也不能替代 IRB/伦理委员会审查**。`intakeReady=true` 只表示材料齐备可提交人工复核；`realDataVerified` 恒为 `false`，直到独立人工复核与预注册分析完成。禁止用合成/夹具数据冒充真实数据。
> 配套文档：`docs/研究伦理与知情同意模板.md`、`docs/研究验证方案.md`、`docs/标注规范.md`、`docs/评测治理模板.md`、`docs/隐私与合规.md`、`docs/模型卡.md`。
> 可填写的送审草案包：`docs/ACC02-送审材料草案/`（研究方案、知情同意书、招募材料、DMP+DPIA、预注册、现场 SOP 与标注培训、治理复核签署表、接入清单模板）。
> 配套工具：`scripts/acc02_readiness.mjs`、`scripts/acc02_dryrun.mjs`、`scripts/import_dataset.mjs`、`scripts/build_dataset.mjs`、`scripts/split_dataset.mjs`、`scripts/annotation_agreement.mjs`、`scripts/validation_pipeline.mjs`、`scripts/calibrate_confidence.mjs`、`scripts/validate_au.mjs`、`scripts/blind_eval_protocol.mjs`。

---

## 一、阶段 0：先跑一遍干跑，确认流程与缺口

```bash
# 当前基线：预期 1/14 通过、13 项缺口（这是正常的“未开始”状态）
node scripts/acc02_dryrun.mjs --out acc02-dryrun-out/
node scripts/acc02_readiness.mjs template --study-id MY-STUDY-001 --out acc02-intake.json
node scripts/acc02_readiness.mjs audit acc02-intake.json --out acc02-readiness-report.json
node scripts/acc02_readiness.mjs markdown acc02-intake.json --out acc02-readiness-report.md
```

干跑产物包含：合成会话、合成标注集、合成多模态流、空白接入清单、预检报告、缺口清单；全部标注 `syntheticOnly=true`。用它可以先核对“采集→标注→打包→预检”每一步的字段要求。

---

## 二、阶段 1：伦理与治理材料包（送审前逐项打勾）

> 对应门禁：`consent`、`ethics-approval`、`data-license`、`retention`、`governance-review`。模板见 `docs/研究伦理与知情同意模板.md`。

| ☐ | 材料 | 要点 | 落盘建议 |
|---|---|---|---|
| ☐ | 研究方案 / 协议（含版本号） | 目的、假设、主要/次要终点、样本量依据、流程与时长、刺激材料、纳入/排除标准、风险最小化、停止规则 | `protocol/study-protocol-v1.0.pdf` + 版本号写入 `protocolVersion` |
| ☐ | 伦理审查申请与批件 | 提交 IRB/伦理委员会；获批后记录批件号与批准日期（`ethicsApprovalId`/`ethicsApprovedAt`） | `protocol/ethics-approval.pdf` |
| ☐ | 知情同意书（版本化） | 说明摄像头画面仅本地处理、可选保存/导出、研究用途与禁止用途、数据内容与保留期、撤回/删除渠道、不适与退出权、联系人、同意声明与签名/日期 | `protocol/consent-v1.0.docx`；版本号写入 `consentVersion` |
| ☐ | 招募材料 | 招募文案、筛选问卷（仅收集必要信息）、补偿说明、弱势群体排除 | `protocol/recruitment/` |
| ☐ | 数据管理计划（DMP） | 采集字段、存储位置与加密、访问权限、去标识方案、备份、保留期限（门禁上限 3650 天）、到期销毁流程与执行记录 | `protocol/dmp-v1.0.md` |
| ☐ | 隐私影响评估（DPIA / 个人信息保护影响评估） | 按个保法/GDPR 评估敏感个人信息（人脸/情绪）处理目的、必要性、风险与缓解；明确数据处理者/控制者 | `protocol/dpia-v1.0.md` |
| ☐ | 数据许可与使用范围 | 写明 `license` 与 `dataUseScope`（仅研究/教学、不用于测谎/招聘/诊断等）；若用公开数据集附其许可与申请批准 | `protocol/data-license.md` |
| ☐ | 去标识与原始帧策略 | 受试者编码（P01…）、去掉姓名/人脸缩略图/原始视频；**门禁要求 `rawFaceFramesRetained=false`**（仅保留特征/标签/必要帧级元数据） | `protocol/deidentification.md` |
| ☐ | 利益冲突声明与结果发布边界 | 不得对外宣称读心/测谎/诊断或真实准确率；阴性/未达结果同样记录与发布 | `protocol/coi-publication.md` |
| ☐ | 数据治理人工复核签署 | 指定复核人/角色/日期（`review.reviewedBy/reviewerRole/reviewedAt`）；复核人不得同时是唯一分析执行者 | `protocol/governance-review.md` |
| ☐ | 预注册（采集前冻结） | 终点、排除标准、分析脚本哈希、盲测预算；记录 `registrationId`/`hash`/`frozenAt` | `protocol/preregistration-v1.0.md` + 哈希 |
| ☐ | 受试者元数据采集方案 | 分层维度：肤色（Fitzpatrick）、眼镜/遮挡、胡须、年龄段、性别表达、神经多样性；自愿填写、可拒答、单独存储 | `protocol/subject-meta-schema.json` |

**送审前自检**：以上材料中的占位符（`TBD/TODO/待定/未知/待补` 等）会被门禁判为无效；日期必须可解析；哈希必须是 64 位十六进制 SHA-256（可带 `sha256:` 前缀）。

---

## 三、阶段 2：研究设计与采集 SOP

> 对应门禁：`sample-size`、`dataset-provenance`、`real-data-source`、`frozen-split`、`exclusions-discipline`。

### 2.1 样本与流程（起点建议，须由统计师按功效分析确认）

- 受试者：**≥30 人**（建议 40–60，为分层留余量）；成年、自愿、书面同意；按 6 个元数据维度尽量均衡。
- 会话：每人 **2 次**，间隔 ≥1 周（用于重测信度/ICC）。
- 任务：每次会话 4 个 block，每 block ≥3 trials：
  1. 中性基线（静息/自然对话）；
  2. 认知负荷（N-back 或连续减 7；记录正确率/反应时为金标准）；
  3. 情绪诱发（标准视频或自传体回忆；block 前后自报效价-唤醒-压力）；
  4. 社会决策（信任/最后通牒博弈；记录出价/接受/拒绝/RT）。
- 自报：每 block 前后结构化 EMA（效价、唤醒、压力、负荷、投入；7 点或 0–100）。
- 音频（可选）：仅提取本地韵律特征（基频/能量/停顿），不保留可识别语音内容。

### 2.2 现场 SOP 检查项

| ☐ | 检查项 |
|---|---|
| ☐ | 设备与浏览器固定并记录（型号/OS/浏览器版本/摄像头分辨率与帧率/光线条件） |
| ☐ | 采集前 8 秒中性校准按流程完成；画面质量、正脸、遮挡、脸大小检查 |
| ☐ | 帧率 ≥40fps（30fps 会漏短事件）；记录实际采集帧率 |
| ☐ | 受试者 ID 编码表单独加密保存，数据文件只出现 `S01…` 等编码 |
| ☐ | 旁观者不入镜或已获同意；不采集未同意者数据 |
| ☐ | 每次会话记录：开始/结束时间、有效分析时长、无信号间隙、干预/异常事件 |
| ☐ | 退出/撤回：受试者可随时终止；撤回后按预案删除其全部数据并记录 |
| ☐ | 原始视频不长期保留；导出仅保留逐帧 AU CSV / 会话 JSON / 标注集（去缩略图） |

### 2.3 数据目录建议

```
study-MY-STUDY-001/
  protocol/                 # 方案、批件、同意书、DMP、DPIA、预注册、复核签署
  raw-capture/              # 临时原始导出（按 DMP 到期销毁；不入库）
  session-exports/          # microx-session-*.json / microx-raw-au-*.csv
  annotations/
    raterA.csv  raterB.csv  agreement-report.json  adjudicated.csv
  dataset/
    frames.csv  labels.csv  dataset.json
    split/ (train.json val.json test.json manifest.json)
  intake/
    acc02-intake.json
    acc02-readiness-report.json / .md
  analysis/
    au-report.json  benchmark-test.json  subject-eval-test.json
    confidence-calibration.json  validation-run/
  logs/
    destruction-log.md  access-log.md  deviation-log.md
```

---

## 四、阶段 3：14 道接入门禁逐项对照（`microx-acc02-intake` v1）

> 门禁定义见 `assets/js/acc02-readiness.js`。下表“字段路径”即 `acc02-intake.json` 中需要填写的位置；“未通过原因码”用于对照 `audit` 输出的 `blockers`。

| # | 门禁 ID | 门槛/条件 | 字段路径 | 未通过原因码（节选） |
|---|---|---|---|---|
| 1 | `manifest-identity` | `schema="microx-acc02-intake"`、`version=1`、`studyId`/`protocolVersion` 非空且非占位符 | 顶层 `schema/version/studyId/protocolVersion` | `schema-mismatch`、`missing-study-id`、`missing-protocol-version` |
| 2 | `consent` | 已获同意、同意书版本非空、同意日期可解析 | `dataUse.consentObtained=true`、`consentVersion`、`consentObtainedAt` | `consent-not-obtained`、`invalid-consent-date` |
| 3 | `ethics-approval` | 已获伦理批准、批件号非空、批准日期合法（如填） | `dataUse.ethicsApproved=true`、`ethicsApprovalId`、`ethicsApprovedAt` | `ethics-not-approved`、`missing-ethics-approval-id` |
| 4 | `deidentification` | 已去标识，**未保留原始人脸帧** | `dataUse.deidentified=true`、`rawFaceFramesRetained=false` | `not-deidentified`、`raw-face-frames-retained` |
| 5 | `data-license` | 许可与使用范围非空非占位 | `dataUse.license`、`dataUse.dataUseScope` | `missing-data-license`、`missing-data-use-scope` |
| 6 | `retention` | 留存天数为整数且 0–3650 | `dataUse.retentionDays` | `invalid-retention-days`、`retention-out-of-range` |
| 7 | `real-data-source` | **显式** `syntheticOnly=false`、`fixtureOnly≠true`、数据集 SHA-256 合法 | `dataset.syntheticOnly=false`、`fixtureOnly=false`、`dataset.sha256` | `synthetic-data-not-acc02`、`fixture-data-not-acc02`、`invalid-dataset-sha256` |
| 8 | `dataset-provenance` | 数据集名非空；frames/labels/subjects 为正整数；`subjectIds` 如填写须非空、唯一且数量等于 subjects | `dataset.name/frames/labels/subjects/subjectIds` | `invalid-frame-count`、`subject-count-mismatch`、`duplicate-subject-id` |
| 9 | `sample-size` | `subjects≥30`；**每个** `auPositiveEvents` 值 ≥100；**每个** `emotionCounts` 值 ≥30 | `dataset.subjects`、`dataset.auPositiveEvents{...}`、`dataset.emotionCounts{...}` | `too-few-subjects(<30)`、`au-positive-events-below-100`、`emotion-class-below-30` |
| 10 | `annotation-package` | ≥2 名标注者、ID 非空且唯一、全部 `independent=true`；条目 ≥20；一致性报告哈希合法；已仲裁且方法非空 | `annotations.raters[]`、`items`、`agreementReportSha256`、`adjudicated=true`、`adjudicationMethod` | `too-few-raters(<2)`、`raters-not-independent`、`missing-agreement-report`、`adjudication-not-complete` |
| 11 | `preregistration` | 预注册 ID 非空、哈希合法、冻结日期可解析 | `preregistration.registrationId/hash/frozenAt` | `missing-registration-id`、`invalid-preregistration-hash` |
| 12 | `frozen-split` | 划分清单哈希合法、seed 非空、`frozen=true`、parts 含 train/val/test、受试者不跨集、测试冻结日期合法 | `split.manifestSha256/seed/frozen/parts/subjectDisjoint/testFrozenAt` | `split-not-frozen`、`split-subjects-not-disjoint`、`missing-split-parts` |
| 13 | `exclusions-discipline` | 每条剔除有 subject+reason；冻结后剔除须 `beforeFreeze=false` 且 `documentedAfterFreeze=true`（会产生告警但可通过） | `exclusions[]`：`subject/reason/beforeFreeze/documentedAfterFreeze` | `undocumented-post-freeze-exclusion`、`invalid-exclusion-entry` |
| 14 | `governance-review` | 复核人、角色非空，复核日期可解析（人工签署，不替代伦理审查） | `review.reviewedBy/reviewerRole/reviewedAt` | `missing-reviewer`、`missing-reviewer-role`、`invalid-review-date` |

> 提示：门禁阈值可通过 CLI 覆盖（`--min-subjects` 等），但会写入 `warnings` 的 `threshold-overridden:*`，预注册应说明理由；默认门槛为 30 / 100 / 30 / 2 / 20。

---

## 五、阶段 4：从原始导出到可审计数据包（命令顺序）

```bash
# 1) 逐帧/标注导出 → 统一数据集 JSON
#    frames.csv: subject,time,AU4,AU12...（或 OpenFace 列名）；labels.csv: subject,au,start,end[,emotion]
node scripts/import_dataset.mjs frames.csv labels.csv --out dataset/dataset.json --fps 30

# 2) 标注一致性（≥2 标注者；可加 --truth 输出 Dawid–Skene 软真值/上限估计，仅描述性）
node scripts/annotation_agreement.mjs annotations/raterA.csv annotations/raterB.csv \
  --bootstrap 300 --alpha 0.05 --seed 42 --out annotations/agreement-report.json --truth

# 3) 受试者级固定划分并冻结测试集；随后立即校验
node scripts/split_dataset.mjs dataset/dataset.json --out-dir dataset/split/ --seed 42 --ratios 0.6,0.2,0.2
node scripts/split_dataset.mjs --verify dataset/split/manifest.json --dataset dataset/dataset.json

# 4) 记录数据集与划分清单的 SHA-256（写入 acc02-intake.json 的 dataset.sha256 / split.manifestSha256）
#    Windows: Get-FileHash -Algorithm SHA256 dataset/dataset.json
#    macOS/Linux: shasum -a 256 dataset/dataset.json dataset/split/manifest.json

# 5) 填写接入清单：模板 → 填写 → 审计 → Markdown
node scripts/acc02_readiness.mjs template --study-id MY-STUDY-001 --out intake/acc02-intake.json
#   （按第四节逐项填写；占位符无效）
node scripts/acc02_readiness.mjs audit intake/acc02-intake.json --out intake/acc02-readiness-report.json
node scripts/acc02_readiness.mjs audit intake/acc02-intake.json --require-ready   # 未就绪退出 1
node scripts/acc02_readiness.mjs markdown intake/acc02-intake.json --out intake/acc02-readiness-report.md

# 6) 冻结 test 上的基线评测与复现（仅评测，禁止在 test 上调参）
node scripts/validation_pipeline.mjs dataset/dataset.json --out-dir analysis/validation-run/ --seed 42
node scripts/validate_au.mjs analysis/pred-au.csv analysis/ref-au.csv --au auto --out analysis/au-report.json
node scripts/calibrate_confidence.mjs session.json annotation-set.json --out analysis/confidence-calibration.json
node scripts/blind_eval_protocol.mjs init manifest.json --salt "$SALT" --out analysis/protocol.json
```

> 注意：`dataset.sha256` 应对应最终冻结数据集文件（`dataset.json`）的字节哈希；`split.manifestSha256` 对应 `dataset/split/manifest.json` 的字节哈希。如果重新导入或修改原始表后再划分，必须重新计算并更新清单。

---

## 六、阶段 5：验收与红线

**通过验收的最小条件**

- `node scripts/acc02_readiness.mjs audit intake/acc02-intake.json --require-ready` 退出 0，`14/14`，`status="ready-for-human-review"`；
- 人工治理复核签署（复核人不是唯一分析执行者）；
- 预注册哈希与冻结时间早于解盲/主终点分析；
- 冻结 test 只用于最终评测，调参只用 train/val（`tune_params --split-part test` 会被拒绝）；
- 所有主终点报告带受试者级 CI 与失败样例；未达门槛如实写入 `docs/模型卡.md` 与模型数据卡。

**红线（任一项即停止）**

1. 用合成/夹具数据或占位符冒充真实数据（`syntheticOnly` 必须显式为 `false`）；
2. 保留/外传可识别人脸原始帧（门禁要求 `rawFaceFramesRetained=false`）；
3. 未获伦理批准或未取得有效知情同意即采集；
4. 在冻结测试集上调参、筛选结果或反复解盲；
5. 对外宣称读心/测谎/诊断/真实准确率，或把 `intakeReady=true` 写成“真实验证完成”；
6. 超出同意书/许可范围使用数据（包括未同意的旁观者）。

**当前真实状态（2026-12-26）**：`real_data_unverified`，0 真实受试者 / 0 真实标注；`acc02_dryrun` 干跑 readiness 1/14（预期未就绪）。本清单用于从 0 启动 P1，不代表任何真实验证结果。
