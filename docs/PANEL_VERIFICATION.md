# 扩展 0.2.4 小窗真机验收

2026-12-19 · Windows · 嘉立创 EDA 专业版 `4.1.123` · `HALF_OFFLINE` · 主分支 `6c404d1` 封版包 · `Case01B` 副本

## 实测表

| 项目 | 实测结果 | 截屏 |
| --- | --- | --- |
| 升级安装 | 已安装 `0.2.2` 升级 `0.2.4`，已勾选允许外部交互；升级后检测中重开工程恢复 | [install.png](assets/v024/install.png) |
| 审查与评分 | `1 Critical`、`1 Info`，`4.8128V > 3.6V`；8 项工艺评分 `55.18`（`C`） | [audit.png](assets/v024/audit.png) |
| 飞镜与标记 | SCH、PCB 均见 `U2` 圆圈；批量标记与清除正常 | [sch.png](assets/v024/sch.png) / [pcb.png](assets/v024/pcb.png) |
| 位号快查 | 点 `U3` 位号快查 `STM32G030K6T6` | [lookup.png](assets/v024/lookup.png) |
| 估价与库存 | 5 片绿油两层 PCB `22` 元，单板 BOM 11.64 元、批量 BOM 58.22 元，`C20504437`（`J1`）零库存，未下单 | [quote.png](assets/v024/quote.png) |
| 试修预演 | `WILL_APPLY_AND_VERIFY` | [plan.png](assets/v024/plan.png) |
| 副本试修 | 临时副本 `FIXED_VERIFIED`、五关 `PASS`、`Pin-Net` 变化 `0`；试修前后，打开的工程中 6 个文件的 SHA-256 均未变化 | [gates.png](assets/v024/gates.png) |
| DeepSeek | `deepseek-chat` 审计 2 轮 `run_electrical_audit`，`AUDIT_COMPLETE`，`ByteIdentical=true` | [agent.png](assets/v024/agent.png) |
| 智谱 GLM | `glm-5.4` 6 轮，用时约 4 分钟 `AUDIT_COMPLETE`，`ByteIdentical=true`；但 `verify_five_gates` 原理图 ERC 打开失败（原因未确认） | [glm.png](assets/v024/glm.png) |

## 限制与成片

- 本次升级后重新打开工程恢复连接。报价和库存仅反映查询当时的结果。门禁图中的本机用户名已遮挡。
- 点击小窗内的 U3 位号可查规格和库存。PCB 交叉选择切换到原理图后，小窗消失，未验证自动快查。
- 两模型虽均 `ByteIdentical=true`，但 `glm-5.4` 存在 `verify_five_gates` 原理图 ERC 打开失败（原因未确认），不等于模型全过。
- 新版视频总时长 `03:12`，于 `01:31.800` 插入 35 秒小窗实拍（静帧配音）。

## 截屏（`assets/v024/`）

![install](assets/v024/install.png)
![audit](assets/v024/audit.png)
![sch](assets/v024/sch.png)
![pcb](assets/v024/pcb.png)
![quote](assets/v024/quote.png)
![lookup](assets/v024/lookup.png)
![plan](assets/v024/plan.png)
![gates](assets/v024/gates.png)
![agent](assets/v024/agent.png)
![glm](assets/v024/glm.png)
