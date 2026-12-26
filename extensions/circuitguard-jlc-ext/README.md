# CircuitGuard AI 防烧板助手（嘉立创 EDA 专业版扩展 `v0.2.5`）

> **获取 v0.2.5**
> - [GitHub Release v0.2.5](https://github.com/IUaena-CC/circuitguard-eda/releases/tag/v0.2.5)
> - [下载 circuitguard-eda-assistant-0.2.5.eext](https://github.com/IUaena-CC/circuitguard-eda/releases/download/v0.2.5/circuitguard-eda-assistant-0.2.5.eext)
> - [下载同版源码 ZIP](https://github.com/IUaena-CC/circuitguard-eda/archive/refs/tags/v0.2.5.zip)（Sidecar 需要与扩展同版本的源码）
> - Release 只附带 `.eext`，`04:27` 实录视频未随发布提供。[v0.2.3](https://github.com/IUaena-CC/circuitguard-eda/releases/tag/v0.2.3) 仅属历史版本。

本扩展将 CircuitGuard 的 **跨手册防烧板体检 · 原理图/PCB 双向飞镜定位 · AI 对话与五重门禁事务修图 · 嘉立创开放平台实时报价/SMT 库存核验** 直接嵌入嘉立创 EDA 专业版悬浮小窗中。

默认开启隔离试修，使用已保存的工程文件。先在编辑器保存所需变更。多板、多图页或关联缺失的工程仅供审查。`MANUAL_REVIEW_REQUIRED` 表示仍需人工决定，`ROLLBACK_SAFE` 表示本次修改已撤回。请让安装的扩展包与启动 Sidecar 的源码保持同一版本。

## 快速上手（3 步）

1. **启动本机 Sidecar 服务**
   - 推荐安装 Node.js 24。解压同版源码 ZIP，进入含 `package.json` 的目录，首次安装运行 `npm ci`。
   - 双击根目录下的 `start-circuitguard-sidecar.cmd`，或运行以下命令并保持终端打开。
     ```bash
     npm run serve
     ```
   - 默认监听 `http://127.0.0.1:18432`（WebSocket：`ws://127.0.0.1:18432/ws`；支持本地浏览器访问 `http://127.0.0.1:18432/preview` 独立预览）。
   - 大模型 API Key 与嘉立创开放平台 `JLC_OPEN_SECRET_KEY` 仅留在本地 `.env` 中，绝不会打包进 `.eext` 前端插件。

2. **导入扩展包（嘉立创 EDA 专业版 4.1.123）**：
   - **直接下载（推荐）**：从 [GitHub Release `v0.2.5`](https://github.com/IUaena-CC/circuitguard-eda/releases/tag/v0.2.5) 下载 [`circuitguard-eda-assistant-0.2.5.eext`](https://github.com/IUaena-CC/circuitguard-eda/releases/download/v0.2.5/circuitguard-eda-assistant-0.2.5.eext)（`v0.2.3` 仅属历史版本）。
   - **源码本地构建**：在仓库根目录运行 `npm run build:ext`（产物位于 `extensions/circuitguard-jlc-ext/build/circuitguard-eda-assistant-0.2.5.eext`）。
   - 在嘉立创 EDA 专业版顶部点击 **高级 → 扩展管理器 → 导入**，选择上述 `.eext` 文件。

3. **开启「允许外部交互」并打开小窗**：
   - 在扩展管理器中进入 **已安装 → CircuitGuard AI 防烧板助手 → 配置 → 允许外部交互**；
   - 打开 `.eprj3` 工程并**打开任意原理图或 PCB 图页**后，顶部菜单栏会出现 **CircuitGuard** 菜单，点击 **CircuitGuard → 打开 AI 防烧板助手小窗** 即可使用（图页菜单下还提供 **一键语义体检 + 红框高亮**、**清除画布红框**、**关于与连接诊断**）；
   - 如从旧版升级后小窗顶部状态一直卡在 `检测中`（升级后可能出现，原因未确认），先保存当前工程，再**重新打开工程窗口**即可恢复。

## 0.2.5 最简真机复现步骤（Case01B 副本）

以下步骤仅用于按流程在嘉立创 EDA 专业版 `4.1.123` 实机复核 `0.2.5` 扩展交互，使用 `tmp` 下的独立工程副本，避免改动仓库内的原始示例目录。

1. **准备工程副本与打开图页**：
   - 确认本机 Sidecar 已运行（`npm run serve`），且已在扩展管理器中完成 `0.2.5` 导入并开启 **允许外部交互**。
   - 在仓库根目录将 Case01B（`examples/01b_feedback_only`）复制到 `tmp` 下的新空目录（若目标目录已存在则立即停止并另选空目录，不得覆盖已有工程）：
     ```powershell
     $dst = "tmp/case01b-repro"
     if (Test-Path -LiteralPath $dst) { throw "目标目录已存在，请另选空目录，不得覆盖已有工程：$dst" }
     New-Item -ItemType Directory -Force -Path tmp | Out-Null
     Copy-Item -Recurse -LiteralPath examples/01b_feedback_only -Destination $dst
     ```
   - 在嘉立创 EDA 专业版中打开 `tmp/case01b-repro/case01b-feedback.eprj3`，再打开其中的原理图或 PCB 图页，使顶部菜单栏出现 **CircuitGuard** 菜单。
   - 点击 **CircuitGuard → 打开 AI 防烧板助手小窗**；若升级后状态栏停留在 `检测中`（升级后可能出现，原因未确认），先保存工程并重新打开工程窗口后再呼出小窗。
   - 核对小窗右上角状态变为 `引擎+EDA就绪` 或 `引擎就绪`，并确认顶部工程下拉框指向 `tmp/case01b-repro`（如未自动选中，点击 **「路径」** 输入该副本路径后点击 **「应用」**）。

2. **核对体检与飞镜定位**：
   - 在 **「缺陷体检」** 页签点击 **「立即语义体检」**。
   - 在检出卡片中分别点击 **「飞镜 SCH」** 和 **「飞镜 PCB」**，核对原理图与 PCB 画布能切换到对应图页并缩放定位（另可按需验证 **「画布红框高亮」** / **「清除红框」**，或点击位号标签后在快查面板点击 **「在原理图定位」** / **「在 PCB 定位」**）。

3. **核对临时副本试修**：
   - 点击小窗右上角 **「设置」**，核对 **「在临时副本中试修（读取上次保存的内容）。关闭后将直接修改原工程。」** 已勾选（升级会保留已有配置，执行前务必核对），再点 **「保存并重新检测」** 或 **「收起」**。
   - 切换到 **「AI 对话修图」** 页签，可先点击 **「预览修复方案 (Dry-Run)」**，再点击 **「一键事务修图 + 五门禁」**。
   - 自动切到 **「门禁与快照」** 页签后，核对 **「实际处理目录」** 为隔离临时副本目录而非原工程路径、事件时间线提示结果保存在副本目录且当前画布仍为原工程，并检查五重门禁状态与 SHA-256 摘要记录。

4. **核对只读 AI 审计（注意可能收费）**：
   - 回到 **「AI 对话修图」** 页签，核对底部模式下拉框保持为 **「只读审计对话 (安全零改图)」**，选择已配置的模型路由。
   - 点击快捷按钮 **「全面诊断烧板风险」**，或输入问题后点击 **「发送给 AI Agent」**。
   - **费用与安全提示**：只读审计不会修改工程文件，但会向所选在线大模型厂商或网关发起真实 API 调用，**可能产生模型 Token 费用**。

5. **核对实时询价与库存（严格只读不下单）**：
   - 切换到 **「实时报价/库存」** 页签，确认打样片数、阻焊颜色与层数后，点击 **「实时查价 & SMT 库存核验」**。
   - **只读边界提示**：该操作仅通过嘉立创开放平台查询 PCB 实付预估与 BOM 贴片实时库存，**只询价、不自动下单**（若本机 `.env` 未配置嘉立创开放平台密钥，界面会提示尚未配置）。

## 常见排查

| 小窗状态 | 原因 | 解决方法 |
| --- | --- | --- |
| 卡在 `检测中` | 升级后可能出现，原因未确认 | 先保存当前工程，**重新打开工程窗口**，打开图页后从顶部 **CircuitGuard** 菜单重新打开小窗 |
| `PERMISSION_DENIED` | 未开启扩展外部交互权限 | **高级 → 扩展管理器 → 已安装 → CircuitGuard AI 防烧板助手 → 配置 → 允许外部交互**，再点击小窗内 **「重新检测权限与连接」**（或 **「刷新」**） |
| `SIDECAR_OFFLINE` | 本地 Sidecar 服务未启动 | 运行 `npm run serve` 或双击 `start-circuitguard-sidecar.cmd`，再点击小窗内 **「重新连接」** |
| `AUTH_MISMATCH` | 本地启用了 `CIRCUITGUARD_SIDECAR_TOKEN` | 点击小窗右上角 **「设置」**，填入一致的访问令牌后点 **「保存并重新检测」**（或横幅内 **「重新检测」**） |

### 模型路由与副本

首次使用默认勾选 **「在临时副本中试修（读取上次保存的内容）。关闭后将直接修改原工程。」**。升级会保留已有设置，执行前请核对勾选状态。小窗按健康检查显示直连或 OpenRouter、SiliconFlow 网关，实际任务使用所选路由。只向本地服务发送路由名，密钥由本机服务读取。

## 0.2.5 稳定性说明

- 冷启动/关窗重开：首次启动或关闭小窗后重新打开，应重新检测权限与 Sidecar 连接；状态仍卡在“检测中”时，先保存工程并重新打开工程窗口。
- 普通 PCB 点击联动：在普通 PCB 图页点击器件，可联动到小窗对应位号。
- 报价与库存：先使用本地规格，再查询实时库存；仅供参考，不自动下单。
- AI 工具进度与取消：显示工具调用进度；取消仅针对只读审计，不会改动工程。
- ERC：在隔离副本中运行，不修改原工程。
- 安装：从 [GitHub Release `v0.2.5`](https://github.com/IUaena-CC/circuitguard-eda/releases/tag/v0.2.5) 下载 [`circuitguard-eda-assistant-0.2.5.eext`](https://github.com/IUaena-CC/circuitguard-eda/releases/download/v0.2.5/circuitguard-eda-assistant-0.2.5.eext) 或运行 `npm run build:ext` 本地构建后，菜单 **高级 → 扩展管理器 → 导入**。

[0.2.5 真机验收](../../docs/STABILITY_025.md)。


本机 Sidecar 默认绑定回环地址。若经非回环地址使用，或由 file/null 等不透明浏览器来源访问，请配置 `CIRCUITGUARD_SIDECAR_TOKEN`，在小窗设置中填同一令牌，并重启服务后刷新。本机原生 EDA 通常无需令牌。不要向公网暴露未经保护的服务。
