# Sunny 0.3.0 / iOS build 5 · 规范第 10 章本地验收

产品基线 `3e6a303`（995cbdd 归属、c7657f3 宿主、36392f5 桌面、8c30640 iOS、3e6a303 暂存许可）。双端完整实操通过 0/20。下表的 HTTP、SQLite、WS 和 Go 测试在本机运行，模型及渠道回环使用隔离提供方；截图证明渲染，不能证明跨设备操作。iOS 只核对源码、协议 JSON 与工程 YAML：Swift 6、iOS 26、app.maxmini 及 app.maxmini.widgets，仅嵌入 SunnyWidgetsExtension。Swift 解析、Xcode 编译、模拟器审图、iPhone 操作均未验。

复验目录 `.tmp/check-3e6a303/`（本地保留，不随 Git 分发），独立 clone --no-local 后 detach 到上述产品版本。pnpm install --offline --frozen-lockfile、typecheck、build、compliance、test 均通过（同名 .log；宿主 165/165，中继 3/3）。CGO_ENABLED=0、GOPROXY=off 下两模块 go test -count=1 ./... 通过（desktop.log 9 个有测试包、screen.log 6 个）；MyGo vet、两端 Windows 二进制构建、git diff --check 及克隆清洁检查通过。阶段输出 bg_58518fca-e2ce-49be-aa05-31e65244d2e2。

8c30640 独立暂存因缺少 .tmp 下的 Node 许可失败；3e6a303 改用仓库固定许可，保留 SHA256 校验 537308465103a306d0e3eecf42632b4ff1b48aaaec044e9fc10a78c81fd00b34。stage.log、licenses.log、offline.log 对应 stage-host、八份宿主归属文件及 Node 许可、node scripts/check-staged-host.mjs 的 11 项离线检查（live=false，未调用模型）。

历史网关实测，均非本提交：bg_404ad16f 未指定档位三次 200、工具读写、竞争写一次及重启回读；bg_27e56d34 旧包 low 429；bg_7515432b 唯一补验 group/bunny-chatgpt-auto 发现 31 模型、MCP 发现成功，low 携 18 工具返回 429，执行 0。未重发。

H=Sunny 独立实现；A=MIT 派发改编；C=MIT 空间/台账改编；P=Pi 或 MiniMax 循环与插话移植；M=Magpie 跨语言。宿主路径相对 packages/maxmini-host/src，HTTP 前缀 /api/v1/bunny。

|编号|动作|来源|正式入口与条件|持久化和恢复|宿主测试或 Windows 真窗|iOS 静态定位|未决|
|---|---|---|---|---|---|---|---|
|01|打开工作台|H|workbench-projector、WS|epoch 变化重取快照|workbench 图|WorkbenchView|未知状态金样|
|02|授权与撤销|H|permission-gate、Hook|授权不传分叉|approval 图、策略测试|BunnyOperations|异参高危竞争|
|03|回答问卷|H|questionnaires/:id/reply|重启读待决|questionnaire 图、HTTP|BunnyOperations|三题修改与抢答|
|04|冷启动取消|P/H|live-harness-runtime，live|队列、回合 ID|离线包、202/409|MaxminiClient|真实低档调用|
|05|切模型|M/H|model-catalog-service，setAsPrimary|角色与会话分存|models、picker 图|ModelPickerSheet|五角色实发|
|06|长会话分叉|H/C|sessions/:id/fork|压缩、附件、工具对|31 轮回环、事务中断|SunnyChatView|授权回读|
|07|派发 21 任务|A/H|bunny-orchestrator，20 槽|assignment-store，中断恢复|FIFO、释放测试|BunnyTaskView|双端重连|
|08|追加与接手|A/H|assignments/:id/append，owner|请求 ID 去重|HTTP 派发代际、过期 409、追加去重|BunnyOperations|四种追加及嵌套实操|
|09|收任务报告|A/H|deliverReport，五分钟补扫|503、空 200 待送，重启补发|六次上限、错渠道拒收、重启同键补送、并发重送 200/409，子任务一次|SunnyChatView|原 IM 实发、无 delta 全组合|
|10|核验返工|A/H|reviewer、claim、conclude|旧 claim 失效|claim 与本版 pass 才结案；partial、返工、新 revision、重验；review/conclude/retry 图|BunnyTaskView|双端同时操作|
|11|查看停滞|A/H|assignment-rules，挂起策略|事实与投影分离|编排单测|BunnyTaskView|十分钟、三同错组合|
|12|唤醒插话|P/H|admitQueuedTurn、getSteeringMessages|turn_queue 来源|七源同轮、六种交接及取消异常|SunnyChatView|双端真人并发|
|13|扩展与后台|H|extension-registry，MCP 范围|独立后台库、终态补送|指纹、并发、撤销、MCP 重载、Hook 拒绝、后台恢复|MaxminiClient|OAuth、11 事件、PTC、目标全链|
|14|隔离执行|H|worktree-service，按槽|taskId 复用|锁、脏文件、失败回滚及非 Git 拒绝|BunnyTaskView|跨设备并行冲突|
|15|修改简报台账|C|runtime-bridge，2500/500 token|版本与来源校验|409、重放|BunnySpaceView|双端同步整理|
|16|预览治理|C/H|spaces/governance/preview|版本和 operationId|治理图、五类 after-stage / after-commit 故障注入|BunnySpaceView|真实断电及进程强杀|
|17|撤销交付|H|artifacts、目录边界|快照与读态 CAS|HTTP 授权、版本冲突、撤销 410、CAS|BunnySpaceView|列表版本投影、双端授权撤销与下载|
|18|设置定时|H|cron/jobs，时区开关|任务记录、唤醒队列|HTTP、暂停取消、夏令时、离线及目的地校验|BunnyOperations|真实 IM、记忆|
|19|断线升级|H|handleEventsWs，4096 环|旧 epoch 拒绝|4097 事件、热更新测试|MaxminiClient|旧库升级回滚|
|20|安装配对|H|stage-host、屏幕代理|重启身份稳定|pairing 图、离线包|PairingLink|干净安装、LAN/中继、语音键盘及系统能力|

旧失败对照：test.log 中 v3-background-host、v3-turn-integrity 等覆盖 from-task_report 丢失或重复、工具等待、用户不得静默、cron 可静默、PostCompact 失败不反转提交。插话结果 preempted、merged、waited、preempt_failed、handed_back、turn_ended 分别覆盖取消成功、同一请求合并、工具安全点、取消抛错、不同 effort、轮次结束。取消失败保留原请求；临时 delta 不确认报告。原渠道回执为注册适配器回环，未证明分布式恰好一次。

## 来源、许可及生产调用

固定清单 packages/maxmini-host/src/vendor-upstream/minimax-code/UPSTREAM_MANIFEST.json 记录上游路径、依赖、测试和移植源摘要。MiniMax Code bafeb38276f881d152fbb17848f81f3b063cdc9a，保留 LICENSE、NOTICE、PI-LICENSE、MINIMAX_CHANGES.md；Magpie v0.1.7612 catalog.go:3367–3414，保留 MAGPIE-LICENSE。直接 1、改编 10、独立 7、跨语言 1。下列路径指向生产调用点；不代表整套上游已移植。

- adapted-port · packages/maxmini-host/src/vendor-upstream/minimax-code/event-stream.ts → packages/maxmini-host/src/agent/llm-stream-adapter.ts。Local Pi type import, typing of end sentinel, comments, event branching and formatting.
- adapted-port · packages/maxmini-host/src/vendor-upstream/minimax-code/pi-agent-types.ts → packages/maxmini-host/src/agent/live-harness-runtime.ts。Local stream, message and tool types; optional identity-based discard callback for request-scoped preemption.
- adapted-port · packages/maxmini-host/src/vendor-upstream/minimax-code/pi-agent-loop.ts → packages/maxmini-host/src/agent/live-harness-runtime.ts。Sunny stream conversion, sequential tools, turn limits and safe-point polling. Discard a preempted assistant before executing tool fragments or committing it.
- adapted-port · packages/maxmini-host/src/vendor-upstream/minimax-code/send-to-user-contract.ts → packages/maxmini-host/src/agent/live-harness-runtime.ts。Keep public send/end_turn and visible-segment boundaries. Adapt output ownership and projection to Sunny deliveries.
- independent-implementation · packages/maxmini-host/src/runtime/local-runtime-host-v2.ts → packages/maxmini-host/src/index.ts:startHostDaemon。
- independent-implementation · packages/maxmini-host/src/bunny/bunny-orchestrator.ts → packages/maxmini-host/src/runtime/local-runtime-host-v2.ts + packages/maxmini-host/src/agent/live-harness-runtime.ts。
- independent-implementation · packages/maxmini-host/src/runtime/worktree-service.ts → packages/maxmini-host/src/agent/live-harness-runtime.ts:dispatchAsyncAssignment。
- independent-implementation · packages/maxmini-host/src/runtime/cron-scheduler.ts → packages/maxmini-host/src/runtime/local-runtime-host-v2.ts。
- independent-implementation · packages/maxmini-host/src/runtime/background-subagent.ts → packages/maxmini-host/src/agent/bunny-tools.ts:task_manage。
- independent-implementation · packages/maxmini-host/src/runtime/history-compaction.ts → packages/maxmini-host/src/agent/live-harness-runtime.ts。
- independent-implementation · packages/maxmini-host/src/models/model-catalog-service.ts → packages/maxmini-host/src/runtime/local-runtime-host-v2.ts + packages/maxmini-host/src/http-ws-router.ts。
- direct-port · packages/maxmini-host/src/vendor-upstream/minimax-code/in-flight-calls.ts → packages/maxmini-host/src/agent/live-harness-runtime.ts:dispatchUserTurn, close。None
- adapted-port · packages/maxmini-host/src/governance/space-context.ts → packages/maxmini-host/src/runtime-bridge.ts + packages/maxmini-host/src/governance/spaces.ts。Adapt the parser, revision and conflict details to the Sunny bridge, which serializes file updates and maps HTTP errors.
- adapted-port · packages/maxmini-host/src/governance/ledger-render.ts → packages/maxmini-host/src/governance/ledger.ts + packages/maxmini-host/src/runtime/history-compaction.ts。Adapt token estimation, tiered selection and expiry to the local ledger and prompt format.
- adapted-port · packages/maxmini-host/src/bunny/assignment-rules.ts → packages/maxmini-host/src/bunny/bunny-orchestrator.ts。Map retry, failure and late-result rules onto Sunny assignment facts and completion types.
- cross-language-port · packages/maxmini-host/src/vendor-upstream/magpie/effort.ts → packages/maxmini-host/src/agent/decision-model-service.ts:clampEffort; magpie/magpie-bridge.ts:probe; models/model-catalog-service.ts:fetchProviderModels。Translate EffortRank, EffortLevel and NearestEffort from Go, adapt off/none and parse string or object levels from /v1/models.
- adapted-port · packages/maxmini-host/src/vendor-upstream/minimax-code/turn-wake.ts → packages/maxmini-host/src/agent/live-harness-runtime.ts。Copy ordering, silence rules and preemptionOutcome; adapt provenance, cancellation scopes and durable hand-back to Sunny.
- adapted-port · packages/maxmini-host/src/vendor-upstream/minimax-code/llm-preemption.ts → packages/maxmini-host/src/vendor-upstream/minimax-code/turn-wake.ts。Sunny stream and provider types; signal abort must succeed before resolving the discard sentinel. The fault path retains the live iterator and polls the pending queue at the next safe point.
- adapted-port · packages/maxmini-host/src/vendor-upstream/minimax-code/turn-wake-reasons.ts → packages/maxmini-host/src/vendor-upstream/minimax-code/turn-wake.ts。Use Sunny local typed inputs, transport and stream types.

## .ui-audit-v3/windows/8c30640/ · 1184×791 · SHA256

独立构建显式 --ui-audit-fixture 真窗，17 张均已逐张审阅。任务、返工和待确认的标题与侧栏状态一致；失败页显示六次尝试，重送报告与重新核验分开。3e6a303 未改变窗口代码。

- approval.png b126e38ae3c97e6bd246aa011a878d08a704edce407823b29060f69791595c97
- assist.png a1eb36a8e9ac0f165d65086e5a27f26aec36262ab5f50494b1580b9aa1452ae3
- chat.png 82d8692766085f5e289e7221833010cde2f0cdf5adae581aaebfc7a2de0a0729
- conclude.png a97b128d94da165ca417b27c9ae7bebdb787ebdfeffae511072ff364382bd066
- governance.png 4b0593d02000a97678ccae18988d2bb5c66cc8e00840157307c33d65de63c9d8
- models.png 94343178edeaeb8b88cd5357b2decd596a16c8eae2dc2d3afb36b81b65b5f2ba
- pairing.png 936939595913cb0275a51498b1fac844fb8373db5d64c33970bd84eac1ae883e
- picker.png 4b67eb5f89926822104c3ada1e5d5f73f56fa0ede7193aea21bcf5b65e3e8b28
- questionnaire.png 642bff3124c13c04cbc6ac6731c805e17cf174b242803a6e0b796cd346e331e5
- retry.png e2b16586f47bce70a209b5b8a5ec59589793c96819f6f4deb00e2163831f9cf9
- review.png c887d55899f5be0ac1d503aebfa8ec8dff3229b79ee07261e3574e2dfc77accd
- settings.png 1d4c74f9aa2951baa1903e7b440e5b4863575c561a0b62c8e42809338cee86a9
- task.png 3466d09662238901f04867cb4b78f00551397bcc0e2fe541b6b188c9bf542a8e
- update.png 62a552c1e27bd1d14a23512998ece8a6a7fd7de1990fd710f8d66fa437035906
- usage-light.png 634fecdad2ce8fc26aef31d3fd5da82c1f2e0df0334c2945a190e0b48a911e60
- usage.png aea2a08d58a3469a7bea1ef467d8afdf37b30c888f027a0d691735cdbde90849
- workbench.png c3f70a400f75cb1c50be86bd92ff922b4f6eca07fbf179cf0b856b218d0ead7d

## 独立检出 test.log 成功输出行索引（含套件，计数以各包汇总为准）

- 4 ·  maxmini-relay Layer-1 rejects unauthorized/missing tokens and supports dynamic token sync, revocation, and exact clientId plain routing (88.2213ms)
- 5 ·  maxmini-relay per-IP rate limiting blocks port-scan bursts (7.6272ms)
- 6 ·  maxmini-relay reports host_offline without token_rejected or auth-failure rate-limit penalty when host is offline (6.9993ms)
- 19 ·  CLI config set parses all runtime.* and search.* numeric/boolean keys, persists across restart, and rejects invalid values (2763.6423ms)
- 20 ·  Anthropic & Gemini builders merge consecutive toolResult messages into a single user turn (0.8587ms)
- 21 ·  OpenAI /v1/responses SSE maps item_id -> call_id across function_call_arguments.delta and .done (50.4639ms)
- 22 ·  GET /api/v1/dynamic/modules reflects live PUT /api/v1/runtime/config and PUT /api/v1/search/config updates immediately (489.164ms)
- 23 ·  SSRF guard blocks IPv4-translated, NAT64, IPv4-compatible, and 6to4 private/loopback IPv6 addresses (2.2156ms)
- 24 ·  htmlToMarkdown safely handles out-of-range & surrogate numeric HTML entities without throwing RangeError (1.9639ms)
- 25 ·  BYOK search plugins (Tavily, Brave, Exa) enforce ctx.timeoutMs via AbortSignal (186.5718ms)
- 26 ·  AgentPermissionGate aborts immediately on pre-aborted signal without creating orphan permission cards (95.7473ms)
- 27 ·  trimSessionHistoryToTurnBoundary never splits assistant toolCall from its toolResult (0.399ms)
- 28 ·  updateSpaceContextLatestProgress updates only Latest Progress while preserving Conventions, Decisions, Progress, Open Questions, and Next Steps (0.4033ms)
- 32 ·  discovers multi-source skills & plugins with strict precedence (project > maxmini > minimax-readonly) and NEVER writes to minimaxHome (102.7614ms)
- 33 ·  gracefully degrades malformed skills, corrupt plugins, path traversal, and UI-only hooks without crashing host (79.8159ms)
- 34 ·  read-only smoke check against local ~/.minimax if present does not crash or modify ~/.minimax (55.8118ms)
- 35 ·  runs full live Agent loop with on-demand SKILL.md, stdio + HTTP MCP tools, Plugin Subagent, Command Hooks, REST/Dynamic sync, and CLI/doctor (2980.666ms)
- 36 ·  supports CLI plugins/skills/config commands against isolated dataDir (722.7532ms)
- 37 ·  MiniMax Code Plugin V1 & SKILL.md Native Engine (3942.6865ms)
- 40 ·  host-store sets SQLite PRAGMA synchronous=NORMAL, cache_size=-4000 and checkpoints WAL on close (28.5085ms)
- 41 ·  POST /internal/shutdown enforces loopback + constant-time X-Maxmini-Internal-Token and triggers callback (493.3599ms)
- 42 ·  POST /internal/shutdown returns 403 when internalShutdownToken is not configured (388.5079ms)
- 43 ·  CLI daemon gracefully exits on stdin EOF when --shutdown-on-stdin-eof is set (1754.3113ms)
- 44 ·  0.0.0.0 LAN bind serves /healthz & /api/v1/health on LAN IPv4 while rejecting non-loopback POST /internal/shutdown (659.5196ms)
- 47 ·  Live Agent Harness Full Multi-Step E2E: SSE streaming + MCP web_search + web_fetch + permission.ask pause/resume + ask_user + Bunny delegation + <100ms send_to_user dedup (1017.4149ms)
- 48 ·  Live mode without API key returns actionable guidance (never crashes or fakes AI) and CLI config/doctor stay safe (1406.8664ms)
- 51 ·  Full Windows 11 loopback E2E: direct Sunny APIs, approvals, ask_user, workbench events, /ws/screen epochId, and dual-relay __maxmini_e2e__ handshake (769.1805ms)
- 55 ·  runSetup is idempotent and preserves device identity and pairing secret across runs (1582.784ms)
- 56 ·  refuses protected ~/.minimax directory to enforce strict isolation (0.5295ms)
- 57 ·  runDoctor returns structured checks for Node, Git, isolation, port, relay, utility env, WeChat, and firewall (678.6476ms)
- 58 ·  runConfigGet/Set reads & writes safely and rejects plaintext API keys (649.1784ms)
- 63 ·  runPair generates deep link, ASCII QR, and 6-digit magnet short code (607.8593ms)
- 64 ·  loads canonical AGENT_SETUP_PROMPT.md and executes CLI binary in --json mode (1219.7019ms)
- 65 ·  M2.5 Idempotent JSON CLI & Agent Setup Prompt (4740.0566ms)
- 67 ·  exposes protocol negotiation, releaseTracks, dynamic modules, and single-use short-code redeem (636.2841ms)
- 68 ·  detectLanIpv4Addresses prioritizes physical WLAN/Ethernet over virtual TUN/Tailscale/WSL adapters (0.3343ms)
- 69 ·  M2.5 Decoupled Updates, Dynamic Modules, Short-Code Redeem & mDNS (636.8048ms)
- 72 ·  Two-layer plain-direct relay: Layer-1 admission, Layer-2 device_auth, HTTP/WS/Screen tunnel, and live revocation (747.0324ms)
- 73 ·  CLI maxmini pair --relay alias populates primaryRelayOrigin and pairingUri (60.3717ms)
- 76 ·  MaxminiRealtimeOutlet enforces per-channel ledger, TurnChannelQueue barrier, structural dedup, failure compensation, and typing lifecycle (166.6283ms)
- 77 ·  MaxminiRealtimeOutlet handles endTurn=true immediate typing end and plain-text __final__:0 fallback (34.7184ms)
- 80 ·  ScreenSupervisor spawns Go maxmini-screen, proxies /ws/screen binary JPEG & epoch guard, reports doctor checks, and cleans up (6965.6166ms)
- 83 ·  SearchPluginRegistry: Option 1 local stdio & HTTP MCP (Magpie-style) search + 402/timeout fallback + pi directory plugin (266.5953ms)
- 84 ·  safeWebFetch: blocks SSRF (private/loopback/metadata/redirect) and converts HTML to bounded Markdown (14.6276ms)
- 85 ·  HTTP Search Config, Test & Dynamic Module endpoints work without iOS changes (450.7331ms)
- 88 ·  UtilityModelService: deterministic local fallbacks, verbatim token preservation, feature flags, and secret validation (25.4068ms)
- 89 ·  UtilityModelService + HTTP/WS Router: remote OpenAI-compatible dispatch, translation override, and WS events (639.9466ms)
- 92 ·  V3 attachment upload sanitizes filename, persists in isolated dir, and passes multimodal image + text to LLM (475.3687ms)
- 93 ·  V3 multi-session endpoints create, list, and delete non-primary sessions while protecting primary (460.2091ms)
- 96 ·  05/12/13: HTTP → task_manage → bounded child → owner wake (steer) (635.6499ms)
- 97 ·  05/12/13: HTTP → task_manage → bounded child → owner wake (tokens) (555.1667ms)
- 98 ·  05/12/13: HTTP → task_manage → bounded child → owner wake (steps) (640.8789ms)
- 99 ·  05/12/13: HTTP → task_manage → bounded child → owner wake (stop) (595.978ms)
- 100 ·  12/13/19: exit after durable finish, before notification; start unconfigured, deliver both results once after binding (1137.5533ms)
- 101 ·  12/13/19: a 503 before any output is not delivery; restart retries the owner wake, never the child (534.3233ms)
- 102 ·  06/15: restart repairs history before the first request and projects only today's bounded ledger (488.7305ms)
- 103 ·  06: fork rejects unknown boundaries and preserves complete tool pairs only through the chosen display answer (482.1076ms)
- 104 ·  06/15: compressed source IDs survive restart and a fork through an attachment excludes later data (1001.5039ms)
- 105 ·  19: reconnect beyond 4096 events requires a snapshot; continue from that cursor and reject a stale epoch (791.4035ms)
- 106 ·  09/12: report 503 before output must stay pending, retry on restart without rerunning the worker (506.1674ms)
- 107 ·  12: unconfigured background notification cannot hide interactive setup guidance (254.7978ms)
- 108 ·  12: seven wake sources arriving together keep provenance and exactly one durable consumption each (199.4874ms)
- 109 ·  09/12: empty HTTP 200 report response before output must stay pending, retry on restart without rerunning the worker (476.2531ms)
- 110 ·  12: preemption resends the same root turn with both steers, no duplicated user inputs (300.9453ms)
- 111 ·  09: queued report sweeps do not exhaust the six delivery attempts (218.9708ms)
- 112 ·  09: wrong original channel receipt cannot settle a report; same delivery key survives restart (499.1935ms)
- 115 ·  append retries remain duplicates after the subagent consumes the input (3.0049ms)
- 116 ·  a small token budget aborts immediately and late output cannot change the result (0.4578ms)
- 117 ·  owner checks cover list, query, read, append and stop, including duplicate IDs (0.7463ms)
- 118 ·  incremental reads span chunks and preserve explicit offsets and snapshots (2.9665ms)
- 119 ·  step, summary and invalid budgets cannot bypass limits or publish twice (0.8673ms)
- 120 ·  explicit stop and disposal settle even if the runner does not acknowledge abort (0.4877ms)
- 121 ·  command output, owner and concurrency use the bg namespace independently (567.4461ms)
- 122 ·  a command spawn error followed by close publishes a single terminal record (7.4106ms)
- 123 ·  commands enforce output and time budgets even if close arrives later (1530.5238ms)
- 124 ·  restart interrupts active tasks once and preserves offsets, usage, append receipts and completed results (804.0609ms)
- 125 ·  a process exit without dispose preserves progress and does not invoke the runner again (269.4599ms)
- 126 ·  an abort listener can dispose the manager without losing the terminal checkpoint (45.5456ms)
- 129 ·  03/04/12/18/19: V2 single owner, CLI identity, answer after restart and idempotent wake (1226.2745ms)
- 132 ·  P1 fingerprints cover quoted whitespace, write contents, parameters and workspace (107.5445ms)
- 133 ·  P1 simultaneous requests and duplicate calls only release the approved action (96.019ms)
- 134 ·  P1 synchronous replies, scoped session grants, revocation and stale input (162.9038ms)
- 135 ·  H7 stdio handles cannot resurrect after disable/re-enable, reload, disconnect or disposal (1015.2516ms)
- 136 ·  H6 scoped discovery, collisions, schema and destructive MCP risk (474.994ms)
- 137 ·  H7 dynamic skill, server and Hook switches apply immediately and survive reload (2128.5539ms)
- 138 ·  P1 PermissionRequest allow never waives high risk, exit 2 denies and disable cancels pending grants (539.255ms)
- 141 ·  16 HTTP: preview and malformed governance never mutate, split moves only selected sessions (377.7811ms)
- 142 ·  15 HTTP: preserve CAS conflict shape, truncation and read-only session guard (151.0711ms)
- 143 ·  02/03 HTTP: atomic version and owner checks on permission reply, questionnaire reply and dismissal (221.4016ms)
- 144 ·  10 HTTP: retry and claim use dispatch identity, only a claimed pass can conclude (629.7635ms)
- 145 ·  08 HTTP: append rejects wrong owner and duplicate request does not create another generation (516.3882ms)
- 146 ·  17 HTTP: preview and download share scope, version, role, revocation and read revision (490.7556ms)
- 147 ·  08 HTTP: stale or partial dispatch snapshots cannot stop, cancel, replace or append to another generation (391.2831ms)
- 148 ·  09 HTTP: original report is retried only after six attempts; concurrent resends cannot reset the budget twice (447.5663ms)
- 151 ·  15: numeric revisions cannot overwrite an external edit after restart (101.0151ms)
- 152 ·  15: parsed summary alone drives CAS; stale sections, tidy and size boundaries (221.6207ms)
- 153 ·  16: split, migrate, merge, restore and stale writers keep one session link (306.0213ms)
- 154 ·  16: after-stage rollback or roll forward (154.3059ms)
- 155 ·  16: after-commit rollback or roll forward (207.8566ms)
- 156 ·  16: restore after-stage preserves links and retries once (154.492ms)
- 157 ·  16: restore after-commit preserves links and retries once (179.8582ms)
- 158 ·  16: merge after-stage preserves links and retries once (244.6393ms)
- 159 ·  16: merge after-commit preserves links and retries once (144.8297ms)
- 160 ·  16: migrate after-stage preserves links and retries once (196.4404ms)
- 161 ·  16: migrate after-commit preserves links and retries once (127.4821ms)
- 162 ·  16: split after-stage preserves links and retries once (143.7883ms)
- 163 ·  16: split after-commit preserves links and retries once (207.2318ms)
- 164 ·  02: allowAlways matches exact session and command only; expiration denies a waiting call (74.63ms)
- 165 ·  02: approval batch is atomic, scoped and terminal across restart (71.6037ms)
- 166 ·  03: questionnaire owner, answer validation and once-only task event survive restart (62.8926ms)
- 167 ·  15: compaction replay, provenance, rollback, expiry and tiered budget (68.4018ms)
- 170 ·  06: retry after a crash between the compaction record and history commit reuses the same batch (151.4128ms)
- 171 ·  06: a user quoting a summary header still contributes to coverage and the digest (146.5712ms)
- 172 ·  15: a large question cannot push a more important constraint out of the ledger (101.1545ms)
- 173 ·  06: stable prefix coverage across restart, duplicate checkpoints and another compaction (178.9373ms)
- 174 ·  06: same timestamps do not authorize a changed prefix, short fork, or cross-session summary (155.99ms)
- 175 ·  06: remove orphan, invalid and partial rounds before execution, preserving all complete parallel pairs (108.6048ms)
- 176 ·  06: the cut falls on a user boundary and preserves attachments without embedding their bytes in the digest (69.6444ms)
- 177 ·  15: only linked display rows inside the new range can source a ledger delta, replayed once (104.8874ms)
- 178 ·  15: seven-day cutoff, full 2500-token budget, and 500-token global-only task excerpt (164.4239ms)
- 179 ·  06: only an exact legacy checkpoint is migrated and the next digest never nests prior headers (173.5371ms)
- 180 ·  15: execution reads exclude the archived ledger so the caller can inject current constraints once (86.5515ms)
- 181 ·  06: raw replay and a fresh compact in one pass account for all removed rows (120.7104ms)
- 182 ·  15: exact budgets fit and the next CJK token exceeds the limit (135.355ms)
- 185 ·  18: restart coalesces missed slots using the original time zone, not the legacy one-minute placeholder (78.1358ms)
- 186 ·  18: a cancelled reminder in an earlier tick snapshot is never recreated or woken (48.0852ms)
- 187 ·  14: an exclusive path survives restart and excludes nested paths and duplicate task IDs (888.1382ms)
- 188 ·  14: dirty cleanup retains allocation, source edits and isolated subdirectory diff (3674.0656ms)
- 189 ·  14: a failed switch rolls back only the new checkout; non-Git and escaped paths are rejected (1880.2097ms)
- 190 ·  18: unconfirmed destinations fail closed, failed reminders remain consumed and history survives deletion (19.2089ms)
- 191 ·  18: manual requests deduplicate across restart, preserve original address and obey pause (24.3614ms)
- 192 ·  18: calendar skips missing spring hours and supports sparse annual schedules (6.6736ms)
- 195 ·  Magpie Model Catalog: quotas.json email sanitization, os-vault masking, DFS cycle rejection, 429 failover, and role/session switching (564.7844ms)
- 196 ·  Bunny Alignment Scenarios 01-03: P1 cross-session approval isolation + atomic CAS, P2 strict multi-step questionnaire validation, Workbench projection (497.0072ms)
- 197 ·  Bunny Alignment Scenarios 06-17: durable history reload, 21-task FIFO queue, VerdictGate, stall, steering, SHA-256 context conflict, governance, cron & memory (786.7209ms)
- 200 ·  05: Magpie object levels stay selectable and control the wire effort (64.2958ms)
- 201 ·  05: sync preserves opt-outs, marks removed choices and keeps the last good offline catalog (46.5567ms)
- 202 ·  04: discovery never overwrites an explicit keyless local endpoint (47.952ms)
- 203 ·  13: model availability alone never grants a search binding, even with force (85.807ms)
- 204 ·  13: bind only the dedicated Magpie web_search schema, no calls or inherited headers (53.5635ms)
- 207 ·  V3 Magpie read-only bridge discovers gateway, binds models/MCP, and strips emails/secrets from quota pools (1298.8865ms)
- 208 ·  V3 DecisionModelService clamping, 3-tier auto decision, heuristic fallback, and 4-protocol effort injection (31.612ms)
- 209 ·  V3 End-to-End Host Server: zero presets, Magpie probe, effort_decided + thinking_delta + usage_events + terminal/exec (808.8721ms)
- 212 ·  bridge only reads metadata, anonymizes distinct accounts, ignores unsafe ids and clears stale status (36.3538ms)
- 213 ·  unsafe endpoints, reserved bridge auth, invalid env, missing credentials and unavailable models fail closed (13.4248ms)
- 214 ·  primary, subtask, utility Responses and Decision Gemini use separate models and channel credentials (17.2833ms)
- 215 ·  nested groups expand enabled members only, clamp per model, preserve auto and reject cycles (11.4007ms)
- 216 ·  advertised binary and explicitly empty effort tables take precedence over family guesses (0.2672ms)
- 217 ·  JSON and SSE usage normalize cache and reasoning without double counting across four protocols (12.6738ms)
- 218 ·  gateway errors stay retryable without exposing response bytes or manufacturing successful empty replies (3.3388ms)
- 221 ·  10: a child cannot close its own assignment even with a structured pass (97.5078ms)
- 222 ·  07: a duplicate request after restart does not replay a completed side effect (92.5946ms)
- 223 ·  07: slot released for a question, re-admitted FIFO, crash fails started work and only runs queued input (141.0452ms)
- 224 ·  08: preemption waits for old runner, next_turn keeps input and generation, cancellation is final (169.1288ms)
- 225 ·  09: source, async questions, background deferral, archive, channel, six attempts and durable manual resend (209.1536ms)
- 226 ·  10: fresh claim required, partial never passes, rework invalidates old review (152.208ms)
- 227 ·  10: ordinary review retries twice, manual retry and user stop persist; only automatic may reopen (113.439ms)
- 228 ·  11: exact idle boundary, tool errors, real work exemption, exceptional release, stale view (120.0635ms)
- 231 ·  06: failed final write rolls back the compressed prefix, assistant row and archive together (502.1013ms)
- 232 ·  04: cancellation is scoped to one running turn, stale requests never abort its successor (337.0621ms)
- 233 ·  12: human steering discards one unfinished response, resends seven sources in one turn and commits each input once (323.1719ms)
- 234 ·  12: steering during permission wait leaves the original tool alive and joins its next safe point (319.1239ms)
- 235 ·  12: silent send_to_user closure respects user provenance (262.2645ms)
- 236 ·  12: silent send_to_user closure respects cron provenance (253.6948ms)
- 237 ·  06: PostCompact failure cannot turn a durable answer into a failed turn (290.8191ms)
- 238 ·  12: failed provider abort keeps the original call live and consumes the steer at the next safe point (730.6648ms)
- 239 ·  12: simultaneous preempted + merged inputs reuse one request; incompatible effort is handed_back once (338.0226ms)
- 240 ·  12: turn_ended while cancellation unwinds releases the next human input to exactly one successor (247.8654ms)
- 243 ·  WechatFallbackOutlet enforces per-chatId FIFO ordering, CDN AbortController timeout+retry, image+text merge, and sanitized error passthrough (291.179ms)
- 244 ·  WechatFallbackOutlet outbound adapter integrates with MaxminiRealtimeOutlet with dedup (48.7159ms)
- 247 ·  bunny.sqlite initializes all 15 contract tables in isolated dir and WorkbenchProjector handles bilingual context.md (244.602ms)
