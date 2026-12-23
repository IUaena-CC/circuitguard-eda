# CircuitGuard 本地安全修订与真机验证

2026-12-19 · Windows · Node.js 24.15.0 · 嘉立创 EDA 专业版 4.1.123.e61f456f · HALF_OFFLINE · 测试源码 `0780eaf`

历史 M5 截图、多模型实测和全量测试基于 `b894c1d`。此前八例记录以测试源码 **`0780eaf`** 为基准（承接此前基于 `38b6e23` 的写入保护与电容复核安全修订，并升级五重门禁首关为严格格式校验）。测试使用独立工程副本，不触碰原工程。常规验证命令：`npm run verify:strict`（严格格式校验）、`npm run verify-cases`（8 场景端到端复测，机器可读结果写入 `tmp/verify-cases.json`）、`npm test`（全量测试 `96` 项，纯离线验证用 `npm run test:offline`）。

## 八个场景的结果

[八例机器记录](reports/cases-0780eaf.json) · [严格校验明细](reports/strict-0780eaf.json) · [自动演示记录](reports/demo-0780eaf.txt)

`npm run verify-cases` 从 CLI 启动八个场景，全部符合预期。表中的严重问题数量来自软件规则。电压和距离是设计计算值。

| 示例 | 预期行为与实测结果 | 具体判据 |
| --- | --- | --- |
| 01 | `MANUAL_REVIEW_REQUIRED` | 原始 C1 为 100 µF、6.3 V、1206。没有合适的同容量同封装候选，两个严重问题保留，CLI 退出码 2，文件不变 |
| 01B | `FIXED_VERIFIED` | 独立样例仅调分压，严重问题 1 → 0，计算输出在 3.30 V ±2% 内。C1 初始为 4.7 µF，全程保留，未启动布线器 |
| 01C | `ROLLBACK_SAFE` | 10 µF、0805 的候选电容符号外框不兼容，EDA 返回 `REPLACE_REJECTED`，原始文件逐字节恢复 |
| 02 | `FIXED_VERIFIED` | 增加两颗 CC 下拉和两颗 I²C 上拉，VBUS 最小线宽达到 20.6 mil，严重问题 3 → 0 |
| 03 | `FIXED_VERIFIED` | 增加分压、调整 Q1 源漏连接并移动 C3，距离不超过 4 mm，I²C 两条网络的布线受保护，严重问题 3 → 0 |
| 04 | `NO_CHANGES_NEEDED` | 不执行修改，文件摘要与原始引脚连接均保持一致 |
| 05A | `ROLLBACK_SAFE` | 强制 45 mil 引发布局冲突，有真实 DRC 违例或未连飞线，恢复后文件摘要与引脚连接和原始版本一致 |
| 05B | 只读审查 | 未收录型号保留 `PART_SPEC_UNKNOWN` 提示，严重问题为零，文件不变 |

## 保护范围

- 修图前对照工程清单、`.ecfg`、原理图页、PCB 文件与编辑器 UUID。多板、多图页和关联缺失均转人工。通过真实 EDA 的 `createBoard()` 在临时副本增加第二块板，确认拒绝修复且整个目录的文件摘要不变。离线多板汇总不能替代分板审查。
- 只对计划中的网络操作解锁的线段和过孔，使用 `KEEP` 保留其余布线。遇到共享网络类停止改规则。仅换料时跳过重布。目标网络本身的路径可能改变，包括电源和地。对阻抗、等长、回流和隔离有要求的设计仍需人工复核。
- 五重门禁首关（`Gate 1`）已由 `--lenient true` 切换为**严格 `format validate`**（不启用 `--lenient`）。第五关逐项核对原理图引脚和 PCB 焊盘，并检查器件身份、位置、非目标走线、过孔和锁定图元。未确认覆铜重建、任务未结束、变更越界或缺失结果时禁止报成功。若无法确认写入已停止，则保留独立恢复快照并报告路径。
- 小窗默认操作已保存文件的隔离副本。使用 `--copy-to` 时请指定新的或空的独立目录。示例生成器已移除按名称批量删除工程的逻辑，生成结果放在 `tmp/generated-cases-*`，EDA 中新建的测试工程保留。此次未运行生成器批量重建示例。

## 严格格式校验（`0780eaf`）

- 8 套基准工程源文件已按样例同层已有的 `ALL.display` 补齐 `DRC`、`PROHIBITEDREGION`、`PARTITION` 的 `display` 字段，并补齐现有空串 `preferenceConfig`。
- 运行 `npm run verify:strict` 校验全部 **8 个工程、24 个源文件（`.esch2` / `.epcb2` / `.epan2`）全部通过，总计 `0` 错误、`19` 警告（`16` 信息）**，机器可读证据见 [`docs/reports/strict-0780eaf.json`](reports/strict-0780eaf.json)。
- 剩余 19 条警告构成为：8 份 `.esch2` 与 8 份 `.epan2` 各 1 条 `COMPANION_MISSING`（共 16 条），以及 `04_clean_reference_board/pcb/pcb1_1.epcb2` 的 3 条 `REF_DANGLING`（原 `POURED` 父引用）。此前单独副本验证 `04_clean_reference_board` 五关时，覆铜重建成功、PCB DRC 通过、飞线为 0、跨域连接差异为 0、原理图 ERC 为 0 错误 1 警告。
- [`API_VERIFICATION_REPORT.md`](API_VERIFICATION_REPORT.md) 中 2026-12-05 针对原始 `BREATH-555` 的早期严格模式报错作为历史探针记录保持不变，文末已补充 `0780eaf` 严格校验更新。

## 多模型横向实测（`b894c1d`）

M5 修复后在同一测试源码 `b894c1d` 上重跑 12 家 × 7 例。首轮 70/84，10 家厂商各通过全部 7 例，无需另行复测。Gemini 和 Qwen 各有 7 项 HTTP 403，仍计入分母。

[复现与核验](../benchmarks/b894c1d/README.md) · [上轮归档](../benchmarks/0780eaf/README.md)

## 验证范围与历史边界

历史扩展 0.2.4 与 03:12 视频已本地封装。Case-01 两张画布均已稳定导出，详见[M5 验收](M5_VERIFICATION.md)；主分支 `6c404d1` 封版包 0.2.4 在 Windows EDA 4.1.123（HALF_OFFLINE）由 0.2.2 升级后的 `Case01B` 副本小窗真机实测（试修前后工程 6 个文件哈希一致，两模型均 `ByteIdentical=true`，但 `glm-5.4` 的 `verify_five_gates` 原理图 ERC 打开失败、不等于模型全过）详见[小窗真机验收](PANEL_VERIFICATION.md)。

- 测试基于本机软件和真实器件库，全量测试共 `96` 项；未进行实体制板或通电测试。
- 旧版 `8b3455d` 的 11 厂商 `66/66` 日志（[`benchmarks/multi_model_matrix.md`](../benchmarks/multi_model_matrix.md)）、旧发布包 `v0.2.3 .eext`、旧 B 站演示视频（`BV1NwCbz2EjN`）与原始 Case-01 自动换料截图均属历史版本，**不代表 `0780eaf` 安全修订版，且尚未发布新版 `.eext` 安装包或新演示视频**。
- 立创在线器件库版本变化仍可能影响 `Case-01C` 的具体拒绝原因。


0.2.5 最新结果见 [稳定性真机验收](STABILITY_025.md)、[独立终审记录](FINAL_JUDGE_ACCEPTANCE.md) 与 [12 家模型实测（89387b4）](../benchmarks/89387b4/README.md)（录像基线 `93d9f89` 见 [`benchmarks/93d9f89/README.md`](../benchmarks/93d9f89/README.md)，历史 `8a63201` 单独保留于 [`benchmarks/8a63201/README.md`](../benchmarks/8a63201/README.md)）。
