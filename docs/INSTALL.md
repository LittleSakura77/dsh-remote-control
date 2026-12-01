# dsh-remote-lan 安装说明（v0.1.1，2026-12-01 发布）

双端插件：本文件只讲**怎么装、怎么配 token、怎么验证**。接口、架构、鉴权设计见 [README](../README.md)，设计依据见 [DESIGN](../DESIGN.md)。

## 远端电脑侧（server，桌面版 DSH：Windows/macOS/Linux）

1. **安装**：`dsh plugin --profile <profile> add ./dsh-remote-lan-server/`（或打包后的等价方式），重启 DSH 使其挂载。详见 [README · 安装与配置](../README.md#安装与配置) 第 1 条。
2. **配 token**：设置环境变量 `DSH_REMOTE_LAN_TOKEN`（≥24 字符随机串），或写入桌面版 DSH 的凭据存储。值不落代码、不入库。
3. **改监听地址**：插件配置 `host` 默认 `127.0.0.1`（仅本机），远程使用必须改成电脑的局域网 IP（如 `192.168.1.20`）；端口默认见 `server/src/config.js`。配置走 cordis 配置面（Settings → Plugins），不要手改运行中的 cordis.patch.yml。
4. **验证**：同网段任意机器 `curl http://<电脑IP>:<端口>/` 应返回 `{"name":…,"auth":…}`（无鉴权探测，不泄露主机信息）。

## 本机侧（client，鸿蒙 DSHM）

1. **安装**：DSHM 端侧安装通道——设置 → 插件 页「安装插件」输入框，或 `pnpm add <spec>`（假壳转安装队列）。**装完必须重启 DSHM 应用才挂载生效**（重启前 pluginInventory 里看不到，不是失败）。
2. **配 token（评审结论，按这个来）**：在 DSHM 设置里**凭据行**写入，落到 `$DSH_HOME/.credentials.yaml`；或写 `$DSH_HOME/.env`。凭据名与电脑侧相同：`DSH_REMOTE_LAN_TOKEN`。
   - ⚠️ 不要走会话内 `request_secret`（`$DSH_SECRET_*` 不进宿主 seam，插件解析不到）。
3. **配远端地址**：插件配置 `remoteUrl` 指向电脑，如 `http://192.168.1.20:8387`。
4. **验证**：对话里用 `remote_lan_status` 工具，或开侧栏「远程 DSH」面板看连通状态。

## 遗留验证项（发布时未在本机完成）

- `test/` 下 23 个 node:test 用例（13+10）：本机无独立 node，需在远端桌面机（node ≥18）跑 `node --test test/`。
- 真机联调重点：面板 slots 渲染、NDJSON 流、发消息/取消/终止三个二次确认、**有主任务（bash 跑着的）的输出流与终止**（v0.1.1 栅栏修复的回归点）。
