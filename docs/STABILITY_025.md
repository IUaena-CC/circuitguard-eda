# 0.2.5 稳定性真机验收

## 6fae197 封版覆盖安装后的在线补验

2026-12-25（北京时间）在 Windows 上，从 `CircuitGuard-6fae197-RC.zip` 覆盖安装 0.2.5 后，于嘉立创 EDA 专业版 4.1.123 冷启动会话打开 Case-01 隔离副本。Sidecar 使用 `6fae197` 源码和本机现有 API 配置。

| 项目 | 真机结果 |
| --- | --- |
| 小窗 AI 在线对话 | 框内选择 **只读审计对话**与 **DeepSeek (direct)**，实际启动 `deepseek-chat`。3 轮完成 `inspect_project_hsg`、`run_electrical_audit`、`query_lcsc_specs`、`plan_auto_fixes` 四项调用，并显示最终回复。识别两项 Critical（`PWR_FB_OVER_VOLTAGE`、`CAP_DERATING_VIOLATION`），预演为 `MANUAL_REVIEW_REQUIRED`。小窗显示 `ByteIdentical=true`。 |
| 嘉立创实时询价及 SMT 库存 | 小窗查询 5 片绿色 PCB，自动推断为 2 层、约 5.33 × 3.05 cm。开放平台返回 PCB 预估 **¥22.00**、单板 BOM **¥11.76**、5 片批量 BOM **¥58.81**。10 个唯一料号中，`C20504437`（J1）显示库存不足或无库存。金额和库存为实测当时的返回值。 |
| 工程完整性 | 独立核对查询前后 4 个工程文件的 SHA-256，全部一致。仅发起只读审计与询价，未下单。 |

白色阻焊对照复测仅改变颜色，报价详情显示白色、2 层、5 片，PCB 预估仍为 ¥22.00，BOM 金额和缺料结果一致。本次未复现白色阻焊计价错误。小窗与开放平台专项回归 26/26 通过。

## 2026-12-19 稳定性实测

2026-12-19 · Windows · 嘉立创 EDA 专业版 4.1.123 · 0.2.5 · Case-01B 独立工程副本

| 项目 | 实测结果 |
| --- | --- |
| 升级和连接 | 0.2.5 最终包导入后就绪，关闭面板再次打开亦就绪。5 次独立工程窗口冷启动通过，期间一次 EDA 更新弹窗干扰自动点击，取消后重新执行该次。[五次截图](assets/v025/cold-starts.png)。新版加入超时重试与存活握手。 |
| 智谱只读 ERC | 旧版在原工程已打开时重现 Schematic failed to open for ERC；隔离副本后智谱 2 轮、33 秒返回，ERC 0 错误、1 警告。该缺陷板语义检查仍失败（过压）。 |
| PCB 点击 | 点击 U3 自动显示 STM32G030K6T6、供电范围及实时库存；本地规格先显示，库存失败时保留本地卡片。 |
| AI 进度 | DeepSeek 2 轮调用 run_electrical_audit，返回 AUDIT_COMPLETE；实时显示工具、用时。智谱长任务已验证只读取消。 |
| 询价 | 5 片 PCB 预估 22 元，单板 BOM 11.64 元，J1 库存为零；未下单。 |
| 事务修复 | 36 秒返回 FIXED_VERIFIED，五关全过，Pin-Net 变化 0；打开的工程 6 个文件哈希与初始记录一致。 |

[安装](assets/v025/finalinstall.png) · [连接](assets/v025/reopen.png) · [体检](assets/v025/audit.png) · [原理图](assets/v025/sch.png) · [PCB](assets/v025/pcb.png) · [点击联动](assets/v025/lookup.png) · [报价](assets/v025/quote.png) · [智谱 ERC](assets/v025/glm2.png) · [取消](assets/v025/cancel.png) · [DeepSeek](assets/v025/deep.png) · [五关](assets/v025/gates.png)

模型接口与 ERC 使用已保存的工程。只读取消需要已开始的 EDA 操作结束并清理，事务修复需要等待完成或回滚。演示截图和视频中遮盖了本机账户名。12 家模型的引擎复测源码为 8a63201，最终候选版后续只更新了扩展前端、证据与文档。

全量回归 126/126。离线回归 115/115（另在独立系统临时目录解压 ZIP，无 `.git`/`.env`，`npm ci`、类型检查、3 例离线审计、离线 115、严格 24/24 通过；预检已支持 ZIP 并在独立解压目录通过）。严格格式校验 8 个工程 24 个文件，0 错误、19 警告。

后续独立解包评审修订新增预检、Sidecar 安全和无模型提示测试，141/141 全量、130/130 离线通过，详见 [JUDGE_REVIEW.md](JUDGE_REVIEW.md)；2026-12-20/22 独立量化（M1–M4）、A1 多宿主闭环与录像基线 `93d9f89` 实测（阶段性全量 191/191、离线 180/180）见 [`benchmarks/93d9f89/README.md`](../benchmarks/93d9f89/README.md)；2026-12-23 最新有界原生布线加固版本 `89387b4` 的 12 家模型实测、严格校验（[`strict-89387b4.json`](reports/strict-89387b4.json)）、最终回归（全量 199/199、独立源码 ZIP 离线 188/188、归档工具 31/31）及可复现扩展说明见 [ACCEPTANCE.md](ACCEPTANCE.md)、[FINAL_JUDGE_ACCEPTANCE.md](FINAL_JUDGE_ACCEPTANCE.md) 与 [`benchmarks/89387b4/README.md`](../benchmarks/89387b4/README.md)。
