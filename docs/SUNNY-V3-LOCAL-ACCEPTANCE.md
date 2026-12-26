# Sunny 0.3.0 · iOS build 5 本地验收

唯一候选产品：`4ee60f2affabfd2b239c53273370465adac217b2`。分支 feat/v3-magpie-models-token-tab。验收提交仅改本文，构建取其父。独立检出通过本地门槛；20 组均有未完成的双端或外部验收，不能签发完整移植结论。

证据根 `.tmp/check-4ee60f2/`，T=test.log，D=desktop.log，数字为本次行号，文末保留原用例名。H 宿主、A 派发、P 协议、C 上下文、M 模型。场景列为测试输入，结果按用例覆盖范围理解。V2 为真实宿主，模型、时钟、错误回执、用户目录及测试任务为隔离输入，HTTP/WS 走本机回环。截图名来自 `.ui-audit-v3/windows/4ee60f2/`，显式审计数据，不代表线上状态。iOS 列为源码入口和待验项。

|组|正式入口|场景及模拟|本地观察|证据|iOS / 未测|
|---|---|---|---|---|---|
|01|H 工作台 `bootstrap`、`workbench`、`workbench-projector.ts`|V2 六任务：运行、停滞、失败、接管、待审批、未知；两交付一证据；Go 解码、重新同步、展开已结束|总数 6，运行/停滞/失败/待处理各 1，已结束 2；两条建议，最新 `latest.txt`，未知显示待同步；游标 20|T190、241；D78–89；stale、workbench|`ProtocolModels.swift:385–606`、`WorkbenchView.swift:127,512,650`；用留存报文复放 Swift，含“已接手”与 Windows“已接管”的同义映射|
|02|H `permissions/reply`、permission-gate、`governance/interactions.ts`|同首词异参、工作区/内容指纹、单次批准、拒绝、会话持续及撤销、Hook allow/exit 2；两个 HTTP 客户端竞争|高危不持续，不同指纹批量拒绝；200/409 单胜，未批动作不释放，过期及旧版本拒绝，重启保留终态|T26、166、206、241；approval|`BunnyOperations`；待两台物理设备竞争及 Face ID|
|03|H `questionnaires/:id/reply`、dismiss、Windows `requests.go`|控件深色改浅色、漏答、自由文本 `revised`、多选会话和用量；HTTP 无效 ID、两种答案并发、重启续答|不完整不提交；竞争 200/409，胜者重复返回 alreadyAnswered，一条 user_answer；再 bootstrap 无待办；异步问卷不挡运行|T241、270；D78–89；questionnaire|`BunnyOperations`；物理断网续答、双端操作未验|
|04|P/H `local-runtime-host-v2` → `live-harness-runtime`、回合取消|CLI 单所有者、模拟 SSE 生成和工具、无配置提示、按 session 与 turn 取消；合同模式不计|取消需匹配回执，旧取消不影响继任；未提交流可丢弃，已提交答复保留|T51、279；offline.log|`MaxminiClient`；新 SHA 真实 H1 供应商工具调用与取消未执行，历史 low 429|
|05|M/H `model-catalog-service`、Magpie bridge、Decision、会话选模|模拟模型目录、组回退、对象档位、主/任务/工具/决策分路及四协议请求；Windows 快捷选择、设置中心|保留用户禁用和最后可用目录；拒绝循环、无效渠道，按目标模型限制档位，缓存与推理量不重复|T96、246–263；picker、models、usage|`ModelPickerSheet`；五角色含插件建议的实际供应商回执、运行中变更未齐|
|06|H/C `runtime/history-compaction`、`sessions/:id/fork`|长历史、并行工具对、附件和约定；中断、重复压缩、分叉到指定展示答案|前缀去重，按边界保留完整工具对和来源 ID；写失败回滚，PostCompact 失败不反转已提交结果，拒绝跨会话摘要|T216–226；见索引 fork|`SunnyChatView`；实体设备分叉后完整授权回读尚未覆盖|
|07|A/H `bunny-orchestrator.dispatchAsync`、assignment-store|20 槽派发 21 项；另用单槽可控 runner 测问卷释放、排队和重启|第 21 项排队；FIFO 补位，重复 requestId 不重做副作用，已启动任务记中断，只跑未启动输入|T242、267–268|`BunnyTaskView`；实际 21 路模型长任务、启动失败与根会话双端同时交互未齐|
|08|A/H `assignments/:id/append`、stop、cancel、takeover|rework、supplement、decision、next_turn；嵌套、错误 owner、未退出前任、无效继任、旧/不完整代际|前任退出后只启一代，next_turn 不抢断，重复 requestId 无并跑；旧代 409，已取消/接管不可重开|T180、182、269、275；task|`BunnyOperations`；物理两端接手、继任进程真实启动失败演练未验|
|09|A/H `deliverReport`、`sweepReports`、`retry-report`|用户轮和派发轮、异步问卷、后台延迟、归档、队列、503、空 200、错渠道，模拟五分钟补扫|user_round 不因迟到结果重开；未收到匹配回执仍待送，重启沿用同键，六次封顶；并发手动重送 200/409，子任务不重跑|T76、106–112、270；retry|`SunnyChatView`；真实原 IM 回执和所有无 delta 组合未验，不保证分布式恰好一次|
|10|A/H reviewer、claim、conclude 与返工|闸门、子任务自报、旧 verdict、partial、仅 claim、返工后新版本、连续失败、手动中止|本版 pass 且有效 claim 才可确认，旧 claim 失效；普通复核重试上限 2，用户停止后不自动重试，只有普通自动通过可自动重开|T145、179、266、271–272；review、conclude|`BunnyTaskView`；真实独立核验模型和两端并行结案未验|
|11|A/H `assignment-rules`、`sweepStalledTasks`、`readSnapshot`|可控钟 599999/600000 ms、同工具三同错、成功清零、审批及后台 24 小时、挂起开关 0/1、3599999/3600000 ms；投影异常和异步超时|异常释放 1、核验通过 0；旧快照保留 asOfSeq/asOfMs 并标 stale，冷读 partial；事件订阅游标单列|T190、273–274；stale|`AppStore.swift:752–770,853`；同步阻塞的 SQLite/文件 IO 不保证可在 200 ms 抢占|
|12|P/H `admitQueuedTurn`、`getSteeringMessages`、`turn_queue`|七源同轮、生成时插话、权限等待、取消抛错和轮次结束；本地模型流|preempted、merged、waited、preempt_failed、handed_back、turn_ended；来源不丢、每条持久消费一次，用户不可静默，cron 可静默|T96–111、279–287|`SunnyChatView`；两台设备与真实供应商同时插话未验|
|13|H extension-registry、plugin-mcp-manager、task_manage、agent.thread_goal、PTC|本机插件/技能、stdio 与 HTTP MCP、逐个运行 11 类 Hook；模拟 HTTP 401/403；后台命令及子代理、PTC 嵌套与预算；只读目标核验；本版另测会话目标执行、退回续跑、限额和结案|禁用/重载后旧句柄失效，重新发现；增量偏移、停止、重启补送；pass/fail/unread/malformed 四路，只有实读指定证据且通过、证据非空、无未核项才通过|T31–37、113–160、171；D38–57；goal|`MaxminiClient`；第三方 OAuth 真实续期及生产插件全集未验。受限核验、派发复核、子代理、命令各自独立，不等同完整上游 GoalManager|
|14|H `runtime/worktree-service`、`dispatchAsyncAssignment`|隔离 Git 子目录、路径嵌套、重复任务、脏文件、切换失败和非 Git 路径|占用锁重启保留，隔离差异可见，不覆盖原修改；失败仅回滚新建资源|T144、232–234|`BunnyTaskView`；多设备真实冲突处理未验|
|15|C `spaces/:id/context`、`space-context`、`ledger-render`|外部改写、重启、过时分段、超长截断、整理、压缩增量、撤回、过期和中英文预算|12 位简报版本，过期写 409、只读会话 403；32000 截断标志；台账来源可追，七日、2500/500 token 边界|T177、193–194、209、217、222–227|`BunnySpaceView`；两端真人同时改同段和不同段、整理回读未验|
|16|C/H `spaces/governance/preview` → `spaces/:id/govern`|归档、恢复、迁移、合并、拆分 × 暂存后/提交后；隔离子进程在生产事务回调内仅强制终止自己；另测异常注入|重开数据库、按原 operationId 重试；提交后去重，唯一会话关系、附件字节和归属保持，暂存表清空；旧版本 409|T176、196–205、210–211；governance|`BunnySpaceView`；未切断整机供电、未强杀完整 V2 进程验证 PID 锁|
|17|H `artifacts`、`artifact-links/:grantId`、`runtime-bridge`|同名替换、旧版证据、越界、过期、撤销链接和整件撤回；V2 直连和本机中继 220000 字节非 UTF-8 两段；Windows 预览、下载、按授权取件|不可变快照、version/readVersion，读态 CAS 200/409；越界 403、旧版本 409；撤销链接 410 而所有者仍可直接读取；整件撤回或被替换后 410，旧列表隐藏|T181、186；D58–77；artifacts、preview|`SunnyArtifactRow`、`MaxminiClient:660`；实体文件选择、Quick Look、导出、公网和缺文件旧库全部变体未验|
|18|H `cron/jobs`、`cron/runs`、`memory/review`、`bunny-tools`|时区与夏令时、离线重启、手动去重及暂停、提醒取消、未知目的地；本机中继和 V2 审阅；同事项兄弟会话、关闭中途读写|历史保留，取消不复活，目的地未确认不投；提议 201 待审，批准前不可检索，旧 revision 409；关闭禁读写且可人工撤回；重启保留策略|T231、235–237；D58–77；memory|`SunnyMemoryView`、`MaxminiClient:646`；真实原 IM、跨设备管理刷新未验，不宣称记忆自动 WS 推送|
|19|H `handleEventsWs`、数据库升级、Windows hotupdate|跨 4096 事件、换 epoch、旧库重复关系、待审与旧授权、未确认通知、篡改和新旧外壳名回滚|快照后继续订阅，旧 epoch 拒绝；重复升级不增加归属，补送不重跑，篡改拒绝、跨名失败回滚|T105、212；D 见下；update|`MaxminiClient`、`AppStore`；实际已安装旧程序原地升级、手机重连后无幽灵待办未验|
|20|H `stage-host`、setup/pair、屏幕代理、relay|离线暂存、设备身份、短码、真实本机 relay 与代理和隔离契约宿主、HTTP/WS/屏幕通路、撤销、桌面采集|双层设备校验，重启身份稳定及新 epoch；本地屏幕代理需鉴权，离线 11 项通过；冷启动风险见下|T4–6、51、66；screen.log、offline.log；pairing|`PairingLink`；干净机器安装、iPhone 真配对、LAN/东京公网切换、Workers、系统能力及脱离开发机长期运行未验|

## 第 13 组：实际执行边界

`packages/maxmini-host/src/cli.ts:297` → `index.ts:78` → `runtime/local-runtime-host-v2.ts:189–233,427` 构造隔离工作树、后台、统筹和 live runtime 并恢复目标。`agent/live-harness-runtime.ts:343,615,628,705,748,853,971,1705,1757,1792,1821,1851` 覆盖目标、路由、证据、派发、任务和复核循环、收尾。流适配器创建事件流；barrel 导出、类型和旧同步路径不单算运行能力。

- `thread-goal.ts` 与 `goal-ledger.ts` 在请求前预扣，work/grace/decision/child/assignment/review/verifier 共用用户硬限额。grace 是禁工具收尾，不追加上游预算关闭后的请求。净输入、缓存读写、输出分列，推理属于输出；未知投递记 unknown，总量无法归类部分记 unattributed，缺报不冒充零。明细和原答不公开。压缩为本地算法。
- 主目标以 goalId:turnId 绑定子工作，审批照常，停止清理，结果不触发另一个普通会话轮。失败暂停，人工闸门需 claim 再 conclude。跨工作树只接受本目标复核过的精确文件，核对 Git、分支、路径、链接，每批十件，全部通过才结束。T144–146 覆盖隔离文件两次实读、人工结案和换路由。普通任务不创建空 goalOwner；历史反例 `.tmp/check-36d4e00/test.log:315,341` 为 JSON 丢弃 undefined，修正后原断言 T158、160 通过。
- 可信 MiniMax 直连及可信候选或显式 SUNNY_GOAL_VERIFICATION=subagent 走只读核验。其他渠道暂停保存原答，用户 verify 后再核验；resume 不能绕过同意，换路由同意失效。没有采用宽松自证。目标编辑按 goalId/revision 比较，省略资料保留、空数组解绑，保留计量，清理旧核验。专用资料按会话和 SHA256 校验；拒绝替换和跨会话复用。Windows goal.go、iOS SunnyGoalView.swift 与 MaxminiClient.swift 对接。
- 本地限制：目标轮不开放 schedule_cron 或模型 takeover；历史普通附件不能直接复用，未接纳上传延迟 24 小时回收；双端未单列 unattributed 数值。旧绑定任务失败后工作台重试、人工接管的全组合继承及所有路径展示未穷验。不要归入云构建能解决的问题。

## 来源和闭包

公开 MiniMax Code v0.8.5 `bafeb38276f881d152fbb17848f81f3b063cdc9a`，MIT Copyright (c) 2026 MiniMax Code。UPSTREAM_MANIFEST.json 共 28 项：直接 6、改编 12、独立 9、跨语言 1。目标策略改编类型导入，账本为 Sunny 独立实现。独立实现不自动等价于私有前门。未从安装制品取源码。

`.tmp/closure-4ee60f2.json` 与复核结果同哈希。并行快照只读比对有漂移，未覆盖。五项均在 sunny：cliValueGraph 源/产物 67/67 → 76/76，仅 ws@8.23.4；missingAdapterMetadata 四类 3/7/11/8 → 空；adapterAnchors V2 226/210 → 233/216，注册表五处、runAgentLoop 五变六；manifestClaimsOnly 改编/直接/独立 10/1/6 → 12/6/6（路径过滤只算 24 项）；exactDeclaredDirectFiles 在 in-flight-calls 外增加 types、objective-digest、reply-fingerprint、final-reply、continuation。六件字节一致，归属与分发清单按 LF 相符。

fullPort 仍 blocked。上游 12 模块及 23 条件服务未逐项证明等价；computer-use、bunny-shadow 公开为空实现，频道与 Mini App 有条件装配。公开图 2962 路径、8 计算引用、33 动态导入、558 资源点；锁与许可差 123，Windows 可选项 5 待核；QuickJS/WASM、工具制品及运行资源未闭合。此为上游移植差距，不等于本版验包缺件。Mediabunny MPL 隔离，保留 Pi 许可。

## 构建、画面与外部验收

Windows 11 x64，Node 24.13.0、pnpm 11.21.0、桌面 Go 1.27.3、屏幕 Go 1.26.5。独立 detached 检出，离线冻结依赖，typecheck/build/compliance（零违规）、stage、helper、MyGo vet、桌面测试、屏幕测试及构建、静态、离线检查、pnpm run test、git diff --check 与最终 clean 通过。共享树 Go 缓存误报留在 `.tmp/goal-review-compliance.log`，未放宽规则。验证脚本曾因日志相对路径和解压目录中断，同一检出从对应阶段续跑。总日志 `.tmp/verify-4ee60f2affabfd2b239c53273370465adac217b2.log`。T9–10 中继 3/3，T299–300 宿主 214/214。MyGo -skip-installer 验证 ZIP SHA256 `0150B7475E374817F04EF64A88113122E67CA53FC03DB43C4ABEC2BCE493F451`，factory.log 离线首启/重启 793.1568/355.3087 ms，慢探测 439.8322/355.8565 ms。单次样本，不能归因所有历史超时。离线检查未调用供应商。

D57、77、89 三组原生控件共 39 次标签点击，含键入滚动；资料走共享上传函数，未点系统选框。22 张 1184×791 PNG 拼版目审，14 张与已审图同哈希，另复看 8 张。chat 多标签和附件可见，picker、models 弹层分明，settings 下部需滚动，usage 深浅图布局一致；goal 原图分类、资料、上轮缺项与三个限额未截断。memory 区分待审和已保存，artifacts、preview 区分版本，预览有悬停提示；approval 位于输入框上方，questionnaire 下部需滚动。workbench、stale、task、review、conclude、retry 区分过期、返工、确认与重试；governance 显示阻断原因；pairing 码与设备分区，assist 双列，update 显示未检查。未覆盖全部 DPI、动态效果和无障碍。

`.github/workflows/sunny-v3-candidate.yml`：专用分支 `sunny-candidate/4ee60f2affabfd2b239c53273370465adac217b2`，或默认分支注册后 dispatch，product_sha 必须等于所选 ref 的 GITHUB_SHA。复用 ios-ui-visual-audit.yml 与 sunny-sidestore-artifact.yml。未推送或触发。ci.log/static.log 仅工程、协议、源码引用、18 图约定与归属静态检查。仅 app.maxmini、app.maxmini.widgets，嵌入 SunnyWidgetsExtension。Swift 解析、Xcode 26 编译、iOS 26 模拟器 18 图、签名侧载、iPhone 键盘/语音、实时活动、翻译、触觉和耗电均未验。真实 low 历史 429，未重发。NSIS 安装、干净机升级回滚与公网未验。后续目标 dist-ipa/Sunny-v3-polished.ipa、.ui-audit-v3/、dist-win-v3/，本次无发行包。

## 本版通过用例索引

```text
T4 maxmini-relay Layer-1 rejects unauthorized/missing tokens and supports dynamic token sync, revocation, and exact clientId plain routing
T5 maxmini-relay per-IP rate limiting blocks port-scan bursts
T6 maxmini-relay reports host_offline without token_rejected or auth-failure rate-limit penalty when host is offline
T19 CLI config set parses all runtime.* and search.* numeric/boolean keys, persists across restart, and rejects invalid values
T20 Anthropic & Gemini builders merge consecutive toolResult messages into a single user turn
T21 OpenAI /v1/responses SSE maps item_id -> call_id across function_call_arguments.delta and .done
T22 GET /api/v1/dynamic/modules reflects live PUT /api/v1/runtime/config and PUT /api/v1/search/config updates immediately
T23 SSRF guard blocks IPv4-translated, NAT64, IPv4-compatible, and 6to4 private/loopback IPv6 addresses
T24 htmlToMarkdown safely handles out-of-range & surrogate numeric HTML entities without throwing RangeError
T25 BYOK search plugins (Tavily, Brave, Exa) enforce ctx.timeoutMs via AbortSignal
T26 AgentPermissionGate aborts immediately on pre-aborted signal without creating orphan permission cards
T27 trimSessionHistoryToTurnBoundary never splits assistant toolCall from its toolResult
T28 updateSpaceContextLatestProgress updates only Latest Progress while preserving Conventions, Decisions, Progress, Open Questions, and Next Steps
T32 discovers multi-source skills & plugins with strict precedence (project > maxmini > minimax-readonly) and NEVER writes to minimaxHome
T33 gracefully degrades malformed skills, corrupt plugins, path traversal, and UI-only hooks without crashing host
T34 read-only smoke check against local ~/.minimax if present does not crash or modify ~/.minimax
T35 runs full live Agent loop with on-demand SKILL.md, stdio + HTTP MCP tools, Plugin Subagent, Command Hooks, REST/Dynamic sync, and CLI/doctor
T36 supports CLI plugins/skills/config commands against isolated dataDir
T37 MiniMax Code Plugin V1 & SKILL.md Native Engine
T40 host-store sets SQLite PRAGMA synchronous=NORMAL, cache_size=-4000 and checkpoints WAL on close
T41 POST /internal/shutdown enforces loopback + constant-time X-Maxmini-Internal-Token and triggers callback
T42 POST /internal/shutdown returns 403 when internalShutdownToken is not configured
T43 CLI daemon gracefully exits on stdin EOF when --shutdown-on-stdin-eof is set
T44 0.0.0.0 LAN bind serves /healthz & /api/v1/health on LAN IPv4 while rejecting non-loopback POST /internal/shutdown
T47 Live Agent Harness Full Multi-Step E2E: SSE streaming + MCP web_search + web_fetch + permission.ask pause/resume + ask_user + Bunny delegation + <100ms send_to_user dedup
T48 Live mode without API key returns actionable guidance (never crashes or fakes AI) and CLI config/doctor stay safe
T51 Full Windows 11 loopback E2E: direct Sunny APIs, approvals, ask_user, workbench events, /ws/screen epochId, and dual-relay __maxmini_e2e__ handshake
T55 runSetup is idempotent and preserves device identity and pairing secret across runs
T56 refuses protected ~/.minimax directory to enforce strict isolation
T57 runDoctor returns structured checks for Node, Git, isolation, port, relay, utility env, WeChat, and firewall
T58 runConfigGet/Set reads & writes safely and rejects plaintext API keys
T63 runPair generates deep link, ASCII QR, and 6-digit magnet short code
T64 loads canonical AGENT_SETUP_PROMPT.md and executes CLI binary in --json mode
T65 M2.5 Idempotent JSON CLI & Agent Setup Prompt
T67 exposes protocol negotiation, releaseTracks, dynamic modules, and single-use short-code redeem
T68 detectLanIpv4Addresses prioritizes physical WLAN/Ethernet over virtual TUN/Tailscale/WSL adapters
T69 M2.5 Decoupled Updates, Dynamic Modules, Short-Code Redeem & mDNS
T72 Two-layer plain-direct relay: Layer-1 admission, Layer-2 device_auth, HTTP/WS/Screen tunnel, and live revocation
T73 CLI maxmini pair --relay alias populates primaryRelayOrigin and pairingUri
T76 MaxminiRealtimeOutlet enforces per-channel ledger, TurnChannelQueue barrier, structural dedup, failure compensation, and typing lifecycle
T77 MaxminiRealtimeOutlet handles endTurn=true immediate typing end and plain-text __final__:0 fallback
T80 ScreenSupervisor spawns Go maxmini-screen, proxies /ws/screen binary JPEG & epoch guard, reports doctor checks, and cleans up
T83 SearchPluginRegistry: Option 1 local stdio & HTTP MCP (Magpie-style) search + 402/timeout fallback + pi directory plugin
T84 safeWebFetch: blocks SSRF (private/loopback/metadata/redirect) and converts HTML to bounded Markdown
T85 HTTP Search Config, Test & Dynamic Module endpoints work without iOS changes
T88 UtilityModelService: deterministic local fallbacks, verbatim token preservation, feature flags, and secret validation
T89 UtilityModelService + HTTP/WS Router: remote OpenAI-compatible dispatch, translation override, and WS events
T92 V3 attachment upload sanitizes filename, persists in isolated dir, and passes multimodal image + text to LLM
T93 V3 multi-session endpoints create, list, and delete non-primary sessions while protecting primary
T96 05/12/13: HTTP → task_manage → bounded child → owner wake (steer)
T97 05/12/13: HTTP → task_manage → bounded child → owner wake (tokens)
T98 05/12/13: HTTP → task_manage → bounded child → owner wake (steps)
T99 05/12/13: HTTP → task_manage → bounded child → owner wake (stop)
T100 12/13/19: exit after durable finish, before notification; start unconfigured, deliver both results once after binding
T101 12/13/19: a 503 before any output is not delivery; restart retries the owner wake, never the child
T102 06/15: restart repairs history before the first request and projects only today's bounded ledger
T103 06: fork rejects unknown boundaries and preserves complete tool pairs only through the chosen display answer
T104 06/15: compressed source IDs survive restart and a fork through an attachment excludes later data
T105 19: reconnect beyond 4096 events requires a snapshot; continue from that cursor and reject a stale epoch
T106 09/12: report 503 before output must stay pending, retry on restart without rerunning the worker
T107 12: unconfigured background notification cannot hide interactive setup guidance
T108 12: seven wake sources arriving together keep provenance and exactly one durable consumption each
T109 09/12: empty HTTP 200 report response before output must stay pending, retry on restart without rerunning the worker
T110 12: preemption resends the same root turn with both steers, no duplicated user inputs
T111 09: queued report sweeps do not exhaust the six delivery attempts
T112 09: wrong original channel receipt cannot settle a report; same delivery key survives restart
T113 13: verify_goal read-only evidence gate (pass)
T114 13: verify_goal read-only evidence gate (fail)
T115 13: verify_goal read-only evidence gate (unread)
T116 13: verify_goal read-only evidence gate (malformed)
T117 13: session goal → main → rejected verification → continuation → verified settlement and restart
T118 13: session goal requestLimit cap, guarded rearm, pause, restart and stop
T119 13: session goal tokenBudget cap, guarded rearm, pause, restart and stop
T120 13: session goal activeSecondsLimit cap, guarded rearm, pause, restart and stop
T121 13: session goal blocked threshold and quota pause
T122 13: session goal requires a reply after proposing; retry once, never verify stale text
T123 13: session goal rejects changing blockers and pauses after no new work
T124 13: session goal running limit change is atomic, pause discards a late verdict
T125 13: session goal request cap prevents starting an unfunded verifier
T126 13: session goal includes earlier registered files even when the proposal omits them
T127 13: session goal deletes with secondary chat, including a pending question
T128 13: session goal reads before setting objective caps, leaves user limits intact
T129 13: session goal interrupted review is paused across host restart
T130 13: session goal session-owned asset editing, stale revision, restart and ledger
T131 13: session goal inherits child usage and results without an extra chat wake
T132 13: session goal → assignment → independent review → goal continuation
T133 13: session goal batches 13 evidence files and reads every batch
T134 13: session goal configured channel pauses before verifier, only user confirmation releases review
T135 13: session goal interrupted request stays charged exactly once after restart
T136 13: session goal background command needs permission; denial creates no process task
T137 13: session goal approved command joins once, elapsed work charged, no unbound wake
T138 13: session goal disjoint cache, input and output survive durable projection
T139 13: session goal boundary: missing cache data and unattributed totals are not reported as input
T140 13: session goal boundary: confirmed verification holds the session and queues ordinary input
T141 13: session goal boundary: same-size resource substitution is refused and detached bytes are retired
T142 13: session goal boundary: failed assignment review cannot become a successful goal
T143 13: session goal boundary: final media declaration is not proof of a missing file
T144 13: session goal handoff: approved isolated worktree evidence is read in both reviews
T145 13: session goal handoff: gated assignment needs claim and conclusion before resume
T146 13: session goal handoff: route changes invalidate pending consent
T149 append retries remain duplicates after the subagent consumes the input
T150 a small token budget aborts immediately and late output cannot change the result
T151 owner checks cover list, query, read, append and stop, including duplicate IDs
T152 incremental reads span chunks and preserve explicit offsets and snapshots
T153 step, summary and invalid budgets cannot bypass limits or publish twice
T154 explicit stop and disposal settle even if the runner does not acknowledge abort
T155 command output, owner and concurrency use the bg namespace independently
T156 a command spawn error followed by close publishes a single terminal record
T157 commands enforce output and time budgets even if close arrives later
T158 restart interrupts active tasks once and preserves offsets, usage, append receipts and completed results
T159 a process exit without dispose preserves progress and does not invoke the runner again
T160 an abort listener can dispose the manager without losing the terminal checkpoint
T163 03/04/12/18/19: V2 single owner, CLI identity, answer after restart and idempotent wake
T166 P1 fingerprints cover quoted whitespace, write contents, parameters and workspace
T167 P1 simultaneous requests and duplicate calls only release the approved action
T168 P1 synchronous replies, scoped session grants, revocation and stale input
T169 H7 stdio handles cannot resurrect after disable/re-enable, reload, disconnect or disposal
T170 H6 scoped discovery, collisions, schema and destructive MCP risk
T171 H7 dynamic skill, server and Hook switches apply immediately and survive reload
T172 P1 PermissionRequest allow never waives high risk, exit 2 denies and disable cancels pending grants
T173 13: expired MCP authorization invalidates the handle and never repeats the failed call
T176 16 HTTP: preview and malformed governance never mutate, split moves only selected sessions
T177 15 HTTP: preserve CAS conflict shape, truncation and read-only session guard
T178 02/03 HTTP: atomic version and owner checks on permission reply, questionnaire reply and dismissal
T179 10 HTTP: retry and claim use dispatch identity, only a claimed pass can conclude
T180 08 HTTP: append rejects wrong owner and duplicate request does not create another generation
T181 17 HTTP: preview and download share scope, version, role, revocation and read revision
T182 08 HTTP: stale or partial dispatch snapshots cannot stop, cancel, replace or append to another generation
T183 09 HTTP: original report is retried only after six attempts; concurrent resends cannot reset the budget twice
T184 17: separate clients see grant, replacement tombstone, expiry and irreversible withdrawal
T185 02/03: independent clients race on high risk scopes and edited three-step answers
T186 17: JSON relay parts validate version and link on every read, including after revoke
T187 18: scoped memory does not leak across sibling sessions or spaces
T188 18: review is durable, explicit, scoped, single-winner and reversible while disabled
T189 18: restart preserves pending review and disabled policy without publishing a rejected proposal
T190 01/11 HTTP: unavailable workbench is partial on cold read and preserves the last good cursor on refresh
T193 15: numeric revisions cannot overwrite an external edit after restart
T194 15: parsed summary alone drives CAS; stale sections, tidy and size boundaries
T195 16: split, migrate, merge, restore and stale writers keep one session link
T196 16: after-stage rollback or roll forward
T197 16: after-commit rollback or roll forward
T198 16: restore after-stage preserves links and retries once
T199 16: restore after-commit preserves links and retries once
T200 16: merge after-stage preserves links and retries once
T201 16: merge after-commit preserves links and retries once
T202 16: migrate after-stage preserves links and retries once
T203 16: migrate after-commit preserves links and retries once
T204 16: split after-stage preserves links and retries once
T205 16: split after-commit preserves links and retries once
T206 02: allowAlways matches exact session and command only; expiration denies a waiting call
T207 02: approval batch is atomic, scoped and terminal across restart
T208 03: questionnaire owner, answer validation and once-only task event survive restart
T209 15: compaction replay, provenance, rollback, expiry and tiered budget
T210 16 SIGKILL: all five operations after-stage
T211 16 SIGKILL: all five operations after-commit
T212 19: repeated upgrade reconciles duplicate links, pending decisions and obsolete grants
T215 06: retry after a crash between the compaction record and history commit reuses the same batch
T216 06: a user quoting a summary header still contributes to coverage and the digest
T217 15: a large question cannot push a more important constraint out of the ledger
T218 06: stable prefix coverage across restart, duplicate checkpoints and another compaction
T219 06: same timestamps do not authorize a changed prefix, short fork, or cross-session summary
T220 06: remove orphan, invalid and partial rounds before execution, preserving all complete parallel pairs
T221 06: the cut falls on a user boundary and preserves attachments without embedding their bytes in the digest
T222 15: only linked display rows inside the new range can source a ledger delta, replayed once
T223 15: seven-day cutoff, full 2500-token budget, and 500-token global-only task excerpt
T224 06: only an exact legacy checkpoint is migrated and the next digest never nests prior headers
T225 15: execution reads exclude the archived ledger so the caller can inject current constraints once
T226 06: raw replay and a fresh compact in one pass account for all removed rows
T227 15: exact budgets fit and the next CJK token exceeds the limit
T230 18: restart coalesces missed slots using the original time zone, not the legacy one-minute placeholder
T231 18: a cancelled reminder in an earlier tick snapshot is never recreated or woken
T232 14: an exclusive path survives restart and excludes nested paths and duplicate task IDs
T233 14: dirty cleanup retains allocation, source edits and isolated subdirectory diff
T234 14: a failed switch rolls back only the new checkout; non-Git and escaped paths are rejected
T235 18: unconfirmed destinations fail closed, failed reminders remain consumed and history survives deletion
T236 18: manual requests deduplicate across restart, preserve original address and obey pause
T237 18: calendar skips missing spring hours and supports sparse annual schedules
T240 Magpie Model Catalog: quotas.json email sanitization, os-vault masking, DFS cycle rejection, 429 failover, and role/session switching
T241 Bunny Alignment Scenarios 01-03: P1 cross-session approval isolation + atomic CAS, P2 strict multi-step questionnaire validation, Workbench projection
T242 Bunny Alignment Scenarios 06-17: durable history reload, 21-task FIFO queue, VerdictGate, stall, steering, SHA-256 context conflict, governance, cron & memory
T245 05: Magpie object levels stay selectable and control the wire effort
T246 05: sync preserves opt-outs, marks removed choices and keeps the last good offline catalog
T247 04: discovery never overwrites an explicit keyless local endpoint
T248 13: model availability alone never grants a search binding, even with force
T249 13: bind only the dedicated Magpie web_search schema, no calls or inherited headers
T252 V3 Magpie read-only bridge discovers gateway, binds models/MCP, and strips emails/secrets from quota pools
T253 V3 DecisionModelService clamping, 3-tier auto decision, heuristic fallback, and 4-protocol effort injection
T254 V3 End-to-End Host Server: zero presets, Magpie probe, effort_decided + thinking_delta + usage_events + terminal/exec
T257 bridge only reads metadata, anonymizes distinct accounts, ignores unsafe ids and clears stale status
T258 unsafe endpoints, reserved bridge auth, invalid env, missing credentials and unavailable models fail closed
T259 primary, subtask, utility Responses and Decision Gemini use separate models and channel credentials
T260 nested groups expand enabled members only, clamp per model, preserve auto and reject cycles
T261 advertised binary and explicitly empty effort tables take precedence over family guesses
T262 JSON and SSE usage normalize cache and reasoning without double counting across four protocols
T263 gateway errors stay retryable without exposing response bytes or manufacturing successful empty replies
T266 10: a child cannot close its own assignment even with a structured pass
T267 07: a duplicate request after restart does not replay a completed side effect
T268 07: slot released for a question, re-admitted FIFO, crash fails started work and only runs queued input
T269 08: preemption waits for old runner, next_turn keeps input and generation, cancellation is final
T270 09: source, async questions, background deferral, archive, channel, six attempts and durable manual resend
T271 10: fresh claim required, partial never passes, rework invalidates old review
T272 10: ordinary review retries twice, manual retry and user stop persist; only automatic may reopen
T273 11: pending approvals and long background work are not idle; hanging release is opt-in
T274 11: exact idle boundary, tool errors, real work exemption, exceptional release, stale view
T275 08: four append reasons wait for the predecessor and never overlap or replay a receipt
T278 06: failed final write rolls back the compressed prefix, assistant row and archive together
T279 04: cancellation is scoped to one running turn, stale requests never abort its successor
T280 12: human steering discards one unfinished response, resends seven sources in one turn and commits each input once
T281 12: steering during permission wait leaves the original tool alive and joins its next safe point
T282 12: silent send_to_user closure respects user provenance
T283 12: silent send_to_user closure respects cron provenance
T284 06: PostCompact failure cannot turn a durable answer into a failed turn
T285 12: failed provider abort keeps the original call live and consumes the steer at the next safe point
T286 12: simultaneous preempted + merged inputs reuse one request; incompatible effort is handed_back once
T287 12: turn_ended while cancellation unwinds releases the next human input to exactly one successor
T288 13: live harness PTC enforces per-call permission, nesting and batch budget
T289 18: production memory tool proposes instead of publishing and honors disable mid-turn
T292 WechatFallbackOutlet enforces per-chatId FIFO ordering, CDN AbortController timeout+retry, image+text merge, and sanitized error passthrough
T293 WechatFallbackOutlet outbound adapter integrates with MaxminiRealtimeOutlet with dedup
T296 bunny.sqlite initializes all 15 contract tables in isolated dir and WorkbenchProjector handles bilingual context.md
D8 TestRuntimeInputsAndWhitelist
D9 TestRuntimeInputsAndWhitelist/malformed
D10 TestRuntimeInputsAndWhitelist/impostor
D11 TestRuntimeInputsAndWhitelist/wrong_version
D13 TestNodeLicenseRejectsLookalike
D17 TestWorkbenchChatSmartScrollApprovalsDynamicModulesAndCursorRestore
D19 TestFullMarkdownIconOnlyOptimizeAndDeviceRevocationUI
D21 TestSunnyBrandingInDesktopUI
D23 TestChatComposerCtrlVDispatchesNativeMarkdownPaste
D25 TestResolveDisplayLanLabelPrefersRealLanOverLoopbackAndWildcard
D27 TestV3ZeroPresetUsagePopoverAndAutoEffortUI
D29 TestV3MultiChatTabsUnifiedSettingsAndDraftAttachments
D31 TestV3MagpieModelCenterUsageTabAppearanceAndQuestionnaire
D33 TestGovernanceDependencies
D35 TestConvertHTMLToMarkdownFullFormat
D37 TestResolveClipboardMarkdownPreservesPlainMarkdownLosslessly
D57 TestNativeV2GoalControls
D77 TestNativeV2MemoryAndArtifactControls
D89 TestNativeV2WorkbenchAndQuestionnaire
D91 TestTaskStatusReflectsReviewAndDelivery
D93 TestDiscardOnlyUncommittedTurnStream
D95 TestStopGenerationFollowsCurrentSessionTurn
D97 TestStopGenerationClickSendsOnceForLiveTurn
D99 TestStopGenerationWaitsForMatchingEnd
D101 TestTurnCommitIdentityAcrossTurns
D103 TestStopGenerationRefreshKeepsDeliveredAndNewerTurns
D107 TestArtifactVersionBindingAndRevocation
D116 TestCancelTurnRequiresExactAcceptedReceipt
D117 TestCancelTurnRequiresExactAcceptedReceipt/accepted
D118 TestCancelTurnRequiresExactAcceptedReceipt/wrong-status
D119 TestCancelTurnRequiresExactAcceptedReceipt/wrong-session
D120 TestCancelTurnRequiresExactAcceptedReceipt/wrong-turn
D121 TestCancelTurnRequiresExactAcceptedReceipt/rejected
D122 TestCancelTurnRequiresExactAcceptedReceipt/stale
D123 TestCancelTurnRequiresExactAcceptedReceipt/malformed
D125 TestDynamicModuleForwardCompatibilityWithUnknownFields
D127 TestCanonicalHostWorkbenchAndQuestionnaireDecoding
D129 TestGovernancePreviewNeverFallsBack
D131 TestGovernanceVersions
D133 TestReviewIdentityAndGate
D137 TestLayer1HostHotUpdateSuccessTamperRejectAndAutoRollback
D139 TestLayer2ShellSwapSunnyToSunnyCommitAndCrashWatchdogRollback
D141 TestLayer2ShellSwapLegacyMaxminiToSunnyCrossNameUpgradeAndRollback
D143 TestLayer2ShellSwapLegacyZipFallbackToMaxminiExe
D147 TestGuardDualModeAndBitmapLRU
D151 TestEncodePairingURIAndRenderImage
D155 TestEmbeddedScreenServerAndBackgroundPark
D159 TestSecDeskPipeSDDLAndReadOnlyStatus
D166 TestValidateIsolatedDataDirRejectsDotMinimax
D168 TestSupervisorStartGracefulStopAndJobContainment
D170 TestSupervisorDefaultLanBindMapsControlOriginToLoopback
```
