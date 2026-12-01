# dsh-remote-lan 设计文档

> 局域网远程控制 DSH 的双端个人插件。状态：**设计与实现已完成，待评审/联调**（v0.1.0）。
> 用户部署说明见 [README.md](./README.md)；本文面向设计与评审。

## 1. 目标与场景

远端电脑跑桌面版 DSH（Windows/macOS/Linux），鸿蒙设备跑 DSHM。DSHM 通过局域网 HTTP 遥控远端 DSH：

1. 查看远端会话/任务列表与实时进度（流式更新）
2. 取消正在运行的任务
3. 新建任务、向已有会话发消息/追问
4. 在远端开新会话直接对话

## 2. 关键核实结论（API 从哪来）

按团队规范先核实再写码，全部对照两个来源，未凭记忆编造：

- **官方文档**（llms.txt 索引 → 原文 md，网络可用）：`api-gateway`、`web-server`、`jobs`、`session-query`、`credentials`、`client-modules`、`slots`、`web-client` 八篇。
- **本机 DSHM 0.2.3-alpha.2 运行时**（`/data/storage/el2/base/haps/entry/files/dsh/cores/0.2.3-alpha.2+dshm.1/`）：cordis_inspect 逐个查 `sessionController` / `jobController` / `jobs` / `tools` 的 live Service 契约（含全部 wire 类型，如 `SessionPromptRequest`、`JobListFrame`、`PromptContentPart`）；用 grep/read 核对 `dsh-cordis-client-runner`（动态 client half 的闭包符号）、`ds-bot` 参考包（静态 client bundle 协议实例）。

**要不要复用桌面版自带 HTTP API？** 不要，理由：
- 桌面版确实有 `/api/<namespace>/<method>` RPC 面（`ctx.remote.session.*`、`ctx.remote.job.*`），但按 `api-gateway`/`web-server` 文档，它绑定 Web GUI 的 Connection 认证体系：浏览器会话 cookie（`authorizeIndex` 换取）、Host/Origin 栅栏（`--trusted-host` 白名单）、流方法走 `/api/remote.mux` WebSocket。
- 该体系为自家浏览器前端设计，外部非浏览器调用方无公开的凭据发放路径；跨版本还可能变动。
- DSH 插件运行在宿主进程内，**进程内直调服务**（`ctx.sessionController` / `ctx.jobs`）等价且更稳：server 侧只需"自有端口 + 鉴权 + 进程内网关"一层薄壳，不依赖 GUI 认证体系。

进度获取路径：任务进度 = `ctx.jobs`（registry：`list/get/readAt/kill`，`JobView.progress` 为实时进度行，输出环按字节偏移非消耗读取）；会话进度 = `ctx.sessionController`（`list` 带 `running` 标志、`state`、`events` 分页、`prompt`/`cancel`、`wait` 有限等待）。两种 NDJSON 流均由 server 内部定时采集后推送，不依赖宿主内部事件协议，跨版本更稳。

## 3. 架构

```
┌────────────── 鸿蒙 DSHM（client/）──────────┐        LAN，明文 HTTP + Bearer        ┌──────── 桌面 DSH（server/）────────┐
│ dsh-remote-lan                              │                                       │ dsh-remote-lan-server              │
│ ├ agent 工具 remote_lan_*（host half）        │  ── GET/POST /api、/stream ─────────► │ ├ node:http 单地址绑定（禁通配）      │
│ ├ GUI 面板（静态 client bundle）              │                                       │ ├ Bearer 鉴权（凭据 seam 每请求解析） │
│ │   └ 同源代理路由 /dsh-remote-lan/*          │  ◄── NDJSON 快照/输出流 ───────────── │ ├ 写操作 confirm:true 闸门           │
│ └ token 只在 host half，面板/工具不持有       │                                       │ └ 进程内直调 sessionController/jobs  │
└─────────────────────────────────────────────┘                                       └────────────────────────────────────┘
```

**为什么面板走 webServer 代理路由而不是 `host.call`**：`harness.handle`/`host.call` 是 DSHM **动态插件**（会话内即时生成的页面）的专用通道，闭包符号只存在于动态求值器；本插件是**静态安装插件**，静态 client bundle 无 `host` 闭包，故用 `ctx.webServer.register` 挂同源路由（协议与席位均已核实）。token 不出 host half。

## 4. 接口清单

### 4.1 server 对外（全部需 Bearer；`GET /` 除外，只回 `{name,auth}` 不泄露信息）

| 方法 | 路径 | 语义（底层调用） |
|---|---|---|
| GET | `/status` | 主机概况（`process` + 各服务能力探测） |
| GET | `/sessions` | 会话列表，活跃序（`sessionController.list({})`） |
| POST | `/sessions/create` | 新建会话 `{cwd?, agentPreset?, sessionId?, confirm:true}`（`create`） |
| GET | `/sessions/:id/state` | 被动状态（`state({sessionId})`） |
| GET | `/sessions/:id/events` | 事件页 `?beforeSeq=&maxMessages=`（`events({address,...})`） |
| POST | `/sessions/:id/prompt` | 发消息 `{text, mode:'queue'\|'steer', waitMs?, maxMessages?, confirm:true}`（`prompt`；waitMs>0 时再调 `wait` 带回限量输出） |
| POST | `/sessions/:id/cancel` | 取消回合（`cancel({sessionId})`） |
| GET | `/jobs` | roster = 无主任务 + 各活会话（`ctx.agents.list()`）可见集聚合去重（`jobs.list(caller)`） |
| GET | `/jobs/:id` | 单任务投影（`jobs.get`） |
| GET | `/jobs/:id/output?from=N` | 输出环非消耗读（`jobs.readAt(id, from, owner)`） |
| POST | `/jobs/:id/kill` | 终止，caller=任务 owner（`jobs.kill(id, owner, reason)`） |
| GET | `/stream/overview` | NDJSON：会话+任务整集快照，`overviewIntervalMs`(默认1s) |
| GET | `/stream/jobs/:id?from=N` | NDJSON：`out`/`status` 帧，结算后 `end` 帧并关流 |

错误统一 `{"error":{code,message}}`；无/错 token → 401；凭据引用未配置 → 503 `token-unset`；写缺 `confirm:true` → 400 `confirm-required`；`session/not-found` 类 → 404；上游超时 → 504。

### 4.2 DSHM agent 工具（10 个，前缀 `remote_lan_`）

读：`status` / `sessions` / `session_state` / `session_events` / `jobs` / `job_output`
写（工具描述强制先向用户确认，`confirm=true` 才执行，缺省直接拒绝并在结果里说明）：`session_create` / `session_prompt` / `session_cancel` / `job_kill`

### 4.3 DSHM GUI 面板

`sidebar.panellist` id=`dsh-remote-lan` 图标入口 + `main` key=`dsh-remote-lan` 内容面板（新 key，不遮蔽会话/插件/定时三席）。面板经同源代理路由取数：会话/任务两页签、行内详情（会话：状态徽标+事件尾+发消息+取消回合；任务：输出尾流+终止）、NDJSON 流断线 3s 起步指数退避重连（上限 15s）、写操作"二次点击确认"。

## 5. 鉴权方案

- 共享 token，**两侧都只存引用不存值**：配置 `tokenRef`（默认 `DSH_REMOTE_LAN_TOKEN`）指向 DSH 凭据 seam 的引用（环境变量名）；每请求/每操作 `ctx.credentials.resolve(tokenRef)` 重新解析——热轮换下一次请求即生效，值不落盘、不缓存、不进日志。
- 部署：电脑侧设环境变量或凭据存储；手机侧在 DSHM 凭据设置保存同名同值（DS Bot 会话内可走 `request_secret` 落 Secrets 后注入环境）。
- 绑定：`host` 默认 `127.0.0.1`；`0.0.0.0`/`::` 等通配地址加载即抛错（`isWildcardHost`），远程使用需显式配置电脑局域网 IP。
- 代理路由三道闸：Host 必须回环或与 `webServer.getOrigin()` 绑定一致（防 DNS rebinding）；Origin 头存在时必须同源（防跨站）；写操作必须带自定义头 `x-dsh-remote-lan-ui`（跨站无法携带，防 CSRF）。
- token 比较先 SHA-256 再 `timingSafeEqual`（消除长度差时序）；传输为明文 HTTP，仅限可信局域网（README 有声明）。

## 6. 规范符合项

peerDependencies 仅声明用到的 `"@deepseek-ai/cordis": "*"`、`"@deepseek-ai/schemastery": "*"`（optional peer，动态 import + 兜底，DSHM core 已确认存在该包）；插件 id `dsh-remote-lan(-server)` 不占用 `bot` / `local-*` / `local-acp-*`；全程只按 `sessionId` 键控，不碰 botId；未触碰运行中的 cordis.patch.yml / package.json / bot/state.json；client bundle 为手写源码（非 ds-bot 构建产物，不受"禁手改 bundle"约束，协议对照 ds-bot 实例核实）；日志只写 stderr；UI 样式 `var(--bt-*, var(--dsw-*))` 兜底（DSHM 现场用 cordis_inspect Theme.listTokens 核实为 `--dsw-alias-*`）。

## 7. 验证状态（如实）

**已核实**：所有跨服务调用签名与 wire 类型（见 §2）；client bundle `ModuleLoader.load` 协议与 `require('react')` 平台模块（ds-bot client.js 实例比对）；slots 双席位与注册项（cordis_inspect Slots live 树：`sidebar.panellist` list + `main` keyed，occupants 为 plugins/schedules/conversation 同款组合）；schemastery 在 DSHM core 的存在性（glob 确认 `@deepseek-ai/schemastery` 包在）。

**待核实 / 未验证**：
1. 本机无独立 node 可执行 → `node --test test/`（23 用例：鉴权拒绝、confirm 闸门、roster 去重、流帧、通配拒绝、jobs 栅栏 owner 索引回归、404/400 错误映射等）需评审在有 node≥18 的机器运行。
2. 双端真机联调（电脑装 server、手机装 client、面板连通）未做。
3. 桌面版 DSH 具体版本兼容面未实测（GitHub dsh-v* tag 逐版本比对未做；缓解：gateway 对缺失服务 503 降级 + 每操作超时与错误归一，但 `prompt`/`wait` 在旧版本的字段兼容未验证）。
4. 面板在 DSHM webview 的实际渲染（slots 注入、NDJSON 流）未验证。
5. token 在 DSHM 侧的具体落位路径（凭据设置 UI / .env / 环境注入）需发布工程师按现场确认。

## 8. 修订记录

- **v0.1.1（评审 W4 修复）**：
  - **jobs 栅栏修复（必修）**：`gateway` 维护 jobId→owner 索引（roster 聚合时随 `JobView.owner` 刷新；单任务操作 miss 时按需扫描补建），`jobView`/`jobOutput`/`killJob` 均以索引到的 owner 作为 fence caller——有主任务（bash/workflow 常态）的单任务读、输出流、终止不再被 `JOB_FOREIGN_SESSION` 打成 404/500。测试侧 jobs mock 已按 dsh-jobs-local 栅栏建模（无 caller 只见无主任务）作回归。
  - **HTTP 错误映射（必修）**：`handle` 拆出 `routeRequest` 并按 `GatewayError`（status/code 原样）与错误对象 `status` 字段（readJsonBody 400/413）映射应答，外层仅兜底真意外 500；DESIGN §4.1 错误表自本版起成立。
  - 面板"发送"改 TwoTapButton 二次确认（与取消/终止一致），失败显示 `发送失败：<原因>`。
  - 代理路由 JSON 解析错误 400（原 502）。
  - 移除 gateway 全部方法的死参数 `ctx`；移除空配置 `uiEnabled`（client bundle 无法同步读取 host 配置，保留会误导；面板随路由常驻）。
  - 测试增至 23（13+10），README 同步。

## 9. 目录

```
plugins/dsh-remote-lan/
├── DESIGN.md            # 本文
├── README.md            # 部署/使用/已知限制
├── server/              # 桌面侧 dsh-remote-lan-server（plugin.js 懒入口；src/{index,httpd,gateway,config,util}.js）
├── client/              # DSHM 侧 dsh-remote-lan（plugin.js + client.js bundle；src/{index,remote,route,tools,config,util}.js）
└── test/                # node:test 用例（httpd.test.js / gateway.test.js），无 DSH 依赖，mock 服务 + 真 HTTP 面
```
