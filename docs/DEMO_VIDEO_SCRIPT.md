# 《CircuitGuard》新版参赛演示脚本与录屏分镜（M5 源码 `b894c1d`）

> **当前基线**：M5 源码提交 **`b894c1d`** ｜ 严格格式验证 `npm run verify:strict`：**8 工程 / 24 个原生源文件，`0` 错误、`19` 警告**
> **可执行脚本**：[`scripts/demo-walkthrough.mjs`](../scripts/demo-walkthrough.mjs)（`--dry-run` 离线预检；默认交互 / `--auto` 真机录屏）
> **b894c1d 同版重测**：**12 厂商 × 7 用例**，10 家首轮全过，70/84，未进行额外复测，如实记录 Google Gemini 与 Alibaba Qwen 的 HTTP `403` 阻断；最终统计实时读取 [`benchmarks/b894c1d/README.md`](../benchmarks/b894c1d/README.md) 与 `node scripts/check-release-evidence.mjs` 输出 JSON（`revision`、`expected`、`firstPass`、`passed`、`total`、`complete`、`results`）。
>
> **旧版历史视频存档**：[Bilibili 旧版演示视频 (`BV1NwCbz2EjN` · 02:18 · 1080p 30fps)](https://www.bilibili.com/video/BV1NwCbz2EjN/)
> ⚠️ **历史说明**：该视频录制于早期版本 **`8b3455d`**（旧版 6 用例体系与原始 `Case-01` 自动换料画面），仅作开发演进留档，不代表当前 `b894c1d` 安全修订版的修复边界与评测数据。
>
> **参赛话题（视频简介必含）**：`#嘉立创EDA AI生态热身赛` ｜ `#嘉立创EDA CLI API AI硬件开发工具生态热身赛`
> **评审 4 要素核对**：① 痛点场景与目标；② 真实输入 / 真机操作 / 可核验结果；③ 异常与边界处理（`Case-01` 保留 `100µF` 人工复核、`Case-01B` 独立调反馈五关、`Case-05A` 真实 DRC/飞线 + 字节回滚、`Case-05B` `UNKNOWN`）；④ 目标完成情况、已知限制与一键复现方法。

---

## 成片与复现

本地候选包内的 `CircuitGuard-0.2.4.mp4` 为 03:12、1080p、30 fps，使用中文合成旁白和内嵌字幕。另附 SRT、完整终端事件记录和[视频简介](VIDEO_DESCRIPTION.txt)。未公开上传。

| 时间 | 画面及讲解 | 来源 |
| --- | --- | --- |
| 00:00 | 从打样前的供电风险切入 | 本次 Case-01 PCB |
| 00:12 | 启动真机脚本，检查八套工程、24 个源文件，对照正常板 | 启动记录与第一幕 |
| 00:36 | 原理图五处高亮，输出 4.8128 V 超过负载上限 | 本次原理图 PNG |
| 00:49 | PCB 五处定位，输入电容耐压不足，保留原件 | 第二幕与本次图文审查报告 |
| 01:04 | MiMo 先审查、再规划、最后调用事务修复 | [本次工具轨迹](../benchmarks/b894c1d/first/xiaomi.json) 的 Case-01B，视频回放此次实测 |
| 01:17 | 独立反馈案例调至 3.3273 V，五项检查通过 | 第二幕 |
| 01:32 | 0.2.4 小窗实拍，依次展示原理图与 PCB 飞镜、询价、临时副本五关和 DeepSeek 只读审计 | [Case-01B 真机截图](PANEL_VERIFICATION.md) |
| 02:07 | 45 mil 回滚与未知规格降级 | 第三、四幕 |
| 02:31 | 12 家厂商与实测型号，10 家首轮全过 | 本次日志生成的成绩表 |
| 02:46 | 70/84，展示两家接口拒绝的记录 | 第五幕 |
| 02:59 | 安装、运行、复核和局限 | 第六幕预检详见完整记录 |

在 Git 工作区安装 Node.js 24，执行 `npm ci`，启动嘉立创 EDA 专业版并确认器件库可用。执行 `node scripts/demo-walkthrough.mjs --auto` 重跑六幕，或用 `--dry-run` 仅检查样本与归档。真机脚本的终端事件按时间记录，成片重新排版并压缩等待时间。小窗段由本次真机操作截图配音，每张停留 7 秒。终端回放单独保留，不含小窗画面。原理图和 PCB 均使用[本次导出的实图](M5_VERIFICATION.md)，高亮由 EDA 原生接口生成。

八套样例全部做了格式检查。Case-01C、02、03 的完整修复流程需另行执行 `npm run verify-cases`，见[0780eaf 八例归档](reports/cases-0780eaf.json)。这些流程未在成片中演示。
