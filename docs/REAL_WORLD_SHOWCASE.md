# 真实公开嘉立创 `.eprj3` 开源硬件工程实战体检报告

> **核心结论**：CircuitGuard 不仅在自有基准工程上闭环工作，在未经任何针对性调参的 **4 块真实 GitHub 公开 `.eprj3` 工程**（最高 **295 颗器件 / 2,475 条铜皮走线 / 380 个过孔**）上也能以 **100% 零崩溃、单板 HSG 构建 `< 175 ms`、规则审计 `< 11 ms`** 完成端到端语义解析与防幻觉诊断；真实检出 1 处 Type-C `CC2(B5)` 下拉阻值未赋值隐患，同时如实暴露 1 例多协议复用引脚（SPI/I2C 复用 IMU）的规则边界，体现工程透明度。

- 一键复现命令：`node scripts/audit-real-boards.mjs`（纯离线 HSG 解析与矢量 SVG 渲染，不修改源工程，不调用无头 GUI）
- 验证版本：核心引擎 `src/` / `bin/` / `examples/` 保持在已通过 11 厂商真机实测的 [`7ee900d`](https://github.com/IUaena-CC/circuitguard-eda/commit/7ee900d) 不变

---

## 一、总览汇总表（实测原始数据）

| 开源工程 | 仓库来源与子目录 | 工程名 | 规模（器件 / 网络 / 引脚 / 走线 / 过孔） | 板框尺寸 (mm) | HSG 构建 / 审计耗时 | 审计结果 (`C / W / I`) | 实测结论与典型价值 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **USB-Hub-2.0** | `xunjra/USB-Hub-2.0` (`.`) | `USB Hub` | 20 / 28 / 83 / 214 / 7 | `85.6 × 50.5` | `20.04 ms` / `1.07 ms` | **`1 / 0 / 2`** | **真检出**：`USBC1` `CC2(B5)` 所接 `R2` 未填阻值/物料，C-to-C 线反插或 PD 供电失效 |
| **prompt-badge-4layer** | `easyeda/using-easyeda-cli-to-design-pcb-with-ai` (`board/rev3-4layer`) | `prompt-badge-4layer` | 295 / 74 / 717 / 2475 / 380 | `96.52 × 49.53` | `173.70 ms` / `10.39 ms` | **`1 / 0 / 3`** | **高密度 4 层板**：无崩溃解析 2,475 条走线；未收录 `HT16K33A` 降级，并如实发现 SPI 模式下 `LSM6DS3TR-C` 的规则边界 |
| **esp32_s3_central_control** | `UnCrash-ORG/esp32_s3_central_control` (`lceda`) | `Robot` | 80 / 80 / 282 / 543 / 41 | `90 × 68.133` | `85.13 ms` / `3.98 ms` | **`0 / 0 / 5`** | **工业电机/电源控制板**：8 块铺铜、步进驱动与 DCDC 正常过检；`A4988`/`SCT2432STER`/`LS0504EVT233` 严格防幻觉降级 |
| **RA6E2-eprj3** | `easyeda/easyeda-viewer` (`samples/RA6E2-eprj3`) | `RA6E2` | 35 / 52 / 110 / 0 / 0 | `56.515 × 27.051` | `23.96 ms` / `1.23 ms` | **`0 / 0 / 1`** | **瑞萨 MCU 最小系统板**：在无 PCB 走线数据条件下仍可安全完成原理图语义剖析，`R7FA6E2BB3CNE#BA0` 降级 |

---

## 二、逐板实战解析与矢量高亮附图

> 以下深色 PCB 视图均由 `scripts/audit-real-boards.mjs` 从离线构建的 **Hardware Semantic Graph (HSG)** 直接矢量化渲染生成（红色：顶层铜皮，蓝色：底层铜皮，金色：焊盘，洋红靶圈：`critical`，青蓝靶圈：`info`）。

### 1. USB-Hub-2.0（真实检出 Type-C CC2 电阻属性缺失缺陷）

![USB-Hub-2.0 CircuitGuard 离线审计高亮图](./assets/real_usbhub_pcb.svg)

- **项目**：[`xunjra/USB-Hub-2.0`](https://github.com/xunjra/USB-Hub-2.0)（`USB Hub`，20 器件，28 网络，214 条走线，7 个过孔，2 块铺铜）
- **命中的问题**：
  - `[CRITICAL] CG-001 TYPEC_MISSING_CC_PD`：`USBC1`（`TYPE-C-31-M-12`，LCSC `C165948`）未检测到合法 CC 下拉：`CC2(B5)`。
  - `[INFO] CG-002 / CG-003 PART_SPEC_UNKNOWN`：集线器芯片 `U1`（`SL2.1A`，LCSC `C6798314`）与限流开关 `U2`（`SY6280AAC`，LCSC `C55136`）未收录于离线器件库，自动降级为 `UNKNOWN (Confidence: Low)`。
- **HSG 引脚与拓扑实证（为什么这是真隐患）**：
  - `USBC1.A5 (CC1)` 连接网络 `$NET_R1_2`，对应接地电阻 `R1` 属性完整（`MPN=0603WAF5101T5E`，`Value=5.1kΩ`，`LCSC=C23186`）。
  - `USBC1.B5 (CC2)` 连接网络 `$NET_R2_2`，对应接地电阻 `R2` 虽然在图面画出了接脚，但 **`mpn=null`、`value=null`、`lcscPart=null`** —— 这是一处真实的 BOM / 阻值漏填缺陷，若直接导出 BOM 或发单 SMT 贴片将导致 `R2` 空贴或错贴，使 Type-C 反插 C-to-C 线缆无法触发 PD/5V 供电握手。

---

### 2. prompt-badge-4layer（高密度 4 层板吞吐验证 + 诚实规则边界复盘）

![prompt-badge-4layer CircuitGuard 离线审计高亮图](./assets/real_badge_pcb.svg)

- **项目**：[`easyeda/using-easyeda-cli-to-design-pcb-with-ai`](https://github.com/easyeda/using-easyeda-cli-to-design-pcb-with-ai) (`board/rev3-4layer`，295 器件，74 网络，717 个原理图引脚，2,475 条走线，380 个过孔，4 块铺铜)
- **性能与反幻觉表现**：
  - 近 300 颗器件与 2,475 条走线的 4 层板仅用 **`173.70 ms`** 完成全图 HSG 构建，**`10.39 ms`** 完成 15 条确定性规则计算。
  - 点阵驱动芯片 `U2`/`U3`（`HT16K33A-28SOP`，LCSC `C5444737`）与未标注元件 `U6` 被准确拦截并标记为 `CG-002~004 PART_SPEC_UNKNOWN`，拒绝编造供电区间或 I2C 耐压参数。
- **诚实工程边界复盘（`CG-001 I2C_MISSING_PULLUP` on `U5`）**：
  - `U5`（`LSM6DS3TR-C`，LCSC `C967633`）同时支持 I2C 与 SPI 两种接口，器件封装库把第 13/14 脚命名为 `SCL`/`SDA`。
  - 查验其原理图网络分配可见：`Pin 12 (CS) -> IMU_CS`，`Pin 13 (SCL) -> IMU_SCK`，`Pin 14 (SDA) -> IMU_MOSI`，`Pin 1 (SDO/SA0) -> IMU_MISO` —— **作者实际采用了四线 SPI 模式驱动该 IMU**，并非遗漏 I2C 上拉电阻。
  - 当前规则引擎基于“引脚命名包含 `SCL`/`SDA` 配对且未检测到 `1kΩ–22kΩ` 上拉电阻”触发了 `CG-001`。**这是我们主动在 README 局限性中披露的已知边界**：后续可在 I2C 规则前增加 `CS` 非浮空且网络名匹配 `SCK`/`MOSI`/`MISO` 时识别为 SPI 模式并降噪的判定条件，同时保持核心版本 [`7ee900d`](https://github.com/IUaena-CC/circuitguard-eda/commit/7ee900d) 与 11 厂商评测基准的一致性。

---

### 3. esp32_s3_central_control（机器人主控板零误报 & 完整防幻觉降级）

![esp32_s3_central_control CircuitGuard 离线审计高亮图](./assets/real_esp32_pcb.svg)

- **项目**：[`UnCrash-ORG/esp32_s3_central_control`](https://github.com/UnCrash-ORG/esp32_s3_central_control) (`lceda`，工程名 `Robot`，80 器件，80 网络，543 条走线，41 个过孔，8 块铺铜)
- **实测结果**：**`0 CRITICAL · 0 WARNING · 5 INFO`**（总耗时 `89.11 ms`）。
- **工程亮点**：
  - 板载电机驱动、同步降压 DCDC 与多个网络域在没有虚高告警噪音的前提下顺利过检。
  - 未入库的高压/功率器件 `U3/U4`（`A4988`，`C9900168373`）、`U5/U7`（`SCT2432STER`，`C509398`）、`U6`（`LS0504EVT233`，`C5788606`）全部安全降级为 `PART_SPEC_UNKNOWN (Confidence: Low)`，绝不凭器件型号字符串“猜”出一个 3.3V/5V/24V 耐压值去胡乱触发过压修复。

---

### 4. RA6E2-eprj3（无走线阶段早期原理图同样可审）

- **项目**：[`easyeda/easyeda-viewer`](https://github.com/easyeda/easyeda-viewer) (`samples/RA6E2-eprj3`，工程名 `RA6E2`，35 器件，52 网络，110 个原理图引脚，0 条走线)
- **实测结果**：**`0 CRITICAL · 0 WARNING · 1 INFO`**（总耗时 `25.19 ms`）。
- **工程亮点**：验证了工程师**尚未开始 PCB 布线**时（`pcbTrackCount=0`），CircuitGuard 依然能够稳定读取 `.eprj3` 工程并识别核心 MCU `U1`（`R7FA6E2BB3CNE#BA0`，`C20353637`）的缺失规格边界。
