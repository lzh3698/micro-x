# ACC-02 送审材料草案包（v0.1，待填写）

> 用途：把 `docs/ACC02_真实数据采集与伦理材料清单.md` 第 2 节“2 周行动表”落成可直接修改的草案文件。所有文件均为**草案**，方括号 `[填写…]` 处必须由研究团队按实际机构/合作方/法规填写，不得保留占位符提交伦理或写入接入清单。
> 边界：不构成法律/伦理意见，不构成真实数据验证或准确率声明；正式提交前须经所在机构 IRB/伦理委员会与法务审核。

## 文件索引

| 文件 | 对应材料 | 对应门禁 / 任务 |
|---|---|---|
| `01-研究方案草案.md` | 研究方案 / 协议 | P1-0、P1-1；`manifest-identity`、`ethics-approval` |
| `02-知情同意书草案.md` | 知情同意书（版本化） | P1-0；`consent` |
| `03-招募材料与筛选问卷草案.md` | 招募文案、筛选问卷、补偿说明 | P1-0、P1-2 |
| `04-数据管理计划与DPIA草案.md` | DMP + 隐私影响评估 | P1-0；`data-license`、`retention`、`deidentification` |
| `05-预注册与冻结计划草案.md` | 预注册、盲测协议、冻结划分 | P1-1、P1-6；`preregistration`、`frozen-split` |
| `06-现场采集SOP与标注培训方案.md` | 采集 SOP、标注员培训与试标 | P1-2、P1-3；`dataset-provenance`、`annotation-package` |
| `07-数据治理复核签署表.md` | 人工复核签署、剔除记录纪律 | P1-4、P1-6；`governance-review`、`exclusions-discipline` |
| `acc02-intake.template.json` | 接入清单空白模板（脚本生成） | 14 道门禁汇总 |

## 使用顺序

1. 先定 `studyId`（如 `MICROX-PILOT-2027-01`）与 `protocolVersion`（如 `v1.0`），所有文件统一使用。
2. 逐份填写草案 → 内部评审 → 由 PI/伦理联络人送审 IRB。
3. 获批后把批件号/日期/同意书版本写入 `acc02-intake.json`（可从 `acc02-intake.template.json` 复制填写）。
4. 采集前完成 `05-预注册与冻结计划草案.md` 冻结并计算文件 SHA-256。
5. 采集完成后按 `docs/ACC02_真实数据采集与伦理材料清单.md` 阶段 4 命令打包与预检。
6. 运行 `node scripts/acc02_readiness.mjs audit <填写后的清单> --require-ready`，`14/14` 后提交人工治理复核（`07-数据治理复核签署表.md`）。

## 版本与留痕

- 所有草案文件首行记录版本号与日期；修改保留 `CHANGELOG` 或在文件底部追加修订记录。
- 送审版、获批版、分析期修订版分别归档，**不得覆盖历史版本**。
- 哈希命令示例（PowerShell）：`Get-FileHash -Algorithm SHA256 <file>`；macOS/Linux：`shasum -a 256 <file>`。