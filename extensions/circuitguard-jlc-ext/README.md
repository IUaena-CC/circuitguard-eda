# CircuitGuard AI 防烧板助手（嘉立创 EDA 专业版扩展）

本扩展将 CircuitGuard 的 **跨手册防烧板体检 · 原理图/PCB 双向飞镜定位 · AI 对话与五重门禁事务修图 · 嘉立创开放平台实时报价/SMT 库存核验** 直接嵌入嘉立创 EDA 专业版悬浮小窗中。

## 快速上手（3 步）

1. **启动本机 Sidecar 服务**（在 `circuitguard-eda` 仓库根目录）：
   - 双击根目录下的 `start-circuitguard-sidecar.cmd`，或在终端运行：
     ```bash
     npm run serve
     ```
   - 默认监听 `http://127.0.0.1:18432`（WebSocket：`ws://127.0.0.1:18432/ws`；支持本地浏览器访问 `http://127.0.0.1:18432/preview` 独立预览）。
   - 大模型 API Key 与嘉立创开放平台 `JLC_OPEN_SECRET_KEY` 仅留在本地 `.env` 中，绝不会打包进 `.eext` 前端插件。

2. **导入扩展包**：
   - 构建 `.eext`：在仓库根目录运行 `npm run build:ext`（产物位于 `extensions/circuitguard-jlc-ext/build/circuitguard-eda-assistant-0.2.0.eext`）。
   - 打开 **嘉立创 EDA 专业版 → 设置 → 扩展 → 扩展管理器 → 导入扩展**，选择上述 `.eext` 文件。

3. **开启「外部交互权限」（必须勾选）**：
   - 在扩展管理器中找到 **「CircuitGuard AI 防烧板助手」**，勾选允许 **外部交互权限**；
   - 打开任意 `.eprj3` 工程，点击顶部菜单栏 **CircuitGuard → 打开 AI 防烧板助手小窗** 即可使用。

## 常见排查

| 小窗状态 | 原因 | 解决方法 |
| --- | --- | --- |
| `PERMISSION_DENIED` | 未开启扩展外部交互权限 | 扩展管理器 → 勾选「允许外部交互权限」→ 点击小窗内「重新检测」 |
| `SIDECAR_OFFLINE` | 本地 Sidecar 服务未启动 | 运行 `npm run serve` 或双击 `start-circuitguard-sidecar.cmd` |
| `AUTH_MISMATCH` | 本地启用了 `CIRCUITGUARD_SIDECAR_TOKEN` | 点击小窗右上角「设置」，填入一致的访问令牌 |
