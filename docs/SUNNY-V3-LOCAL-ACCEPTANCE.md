# Sunny 0.3.0 / iOS build 5 · 规范第 10 章本地验收

**本次唯一产品 SHA：`b482d44c652870136a2d8179034226563ee95733`**，分支 `feat/v3-magpie-models-token-tab`。`a87e8c32fb20406676b96079b822838193e4ffed` 接入目标、启动修复及候选流程；其独立检出在 `.tmp/check-a87e8c3/compliance.log` 报 IPA 工作流自身五条禁用词。最终版仅将规则文件例外从旧路径迁至新路径，原扫描规则保留。验收表另提交。20 组有本机证据，完整双端安装实操 0/20。

### 本版独立检出

`.tmp/check-b482d44/src` 干净检出，不含四项并行修改；日志在上一级。离线冻结安装、类型检查、构建、合规、stage、helper、MyGo vet、桌面 9 个测试包、MyGo 跳过安装器构建、屏幕服务编译、离线宿主检查均通过。`test.log:9–10,282–283` 中继 3/3、宿主 197/197。屏幕测试沿用下方基线。`static.log` 首次仅等到 6 图；落盘后重跑 `.tmp/sunny-goal-static.py` 通过，核对 8 项归属、Node 许可、公开来源与编译文件。完整图哈希见下。独立检出 diff 检查及最终状态干净。

### 第 13 组增量：会话目标

- 实测：GET/POST `/api/v1/bunny/sessions/:sessionId/goal` → V2 → SQLite → 主循环 `get_goal/update_goal` → 独立只读核验。隔离 SSE 模拟提供方，真实文件和 HTTP。`test.log:117–129` 共 13 项：退回续跑再通过（两轮、9 请求、81 Token）、重启、请求/Token/执行秒上限、变更与过期写保护、暂停继续停止、同阻碍阈值、不同阻碍及无进展、模拟 429、空答重试、迟到核验、漏报已登记文件、删除待答会话、模型只填未设限额、核验中断恢复。四项独立 verify_goal 不计入这 13 项。
- Windows 设置 → 会话目标：`desktop.log:38–52` 原生测试器键入目标与 12，点击启动、暂停、继续、保存、刷新、清除确认，核验读 native.txt；改为 15 由测试写字段。非物理人工操作。Swift `SunnyGoalView`、`MaxminiClient.threadGoal`、设置入口和 XCTest 已实现，仅静态核对；真实模型未补发，旧 low 429。
- 来源：MiniMax Code v0.8.5 `bafeb38276f881d152fbb17848f81f3b063cdc9a`，MIT © 2026 MiniMax Code。`packages/agent-modules/goal/src/` 的 types、objective-digest、reply-fingerprint、final-reply、continuation 五份 TS 逐字节相同；internal-context-fragment 仅改 Pi 类型导入。Sunny `agent/thread-goal.ts` 独立实现。总清单 26：直接 6、改编 11、独立 8、跨语言 1。静态 CLI 可达 74/74，额外快照仍 drift，完整移植 blocked。
- 未完整移植：分类用量账本、子会话继承、分渠道免核验策略、目标资源编辑。Sunny 统一只读核验，最多 12 文件，未登记且仅口头提到的路径依赖核验器；目标轮限制脱离计量的派发和后台命令。不能据此认定完整上游运行时等价。

### 随包首启与候选构建

`.tmp/factory-before.log` 旧慢探测 5.0861138 s 超时；可选探测移至监听之后。`factory.log:3–7` 解压验证 ZIP 后生产 Supervisor、随包 Node、独立用户目录、动态回环端口、真实 SQLite：离线首启/重启 676.9208/355.8426 ms，慢探测 435.4523/352.4402 ms。原 5 s 就绪、8 s 上下文不变。计时只到 ready，非套件总时长；不能唯一归因历史两次超时。

`.github/workflows/sunny-v3-candidate.yml` 支持 `sunny-candidate/<完整产品 SHA>` 或已注册后手动 product_sha，与 GITHUB_SHA 核对。只读复用 ios-ui-visual-audit 和 sunny-sidestore-artifact；Xcode 26、iOS 26、18 图、仅 app.maxmini 和 app.maxmini.widgets、仅嵌入 SunnyWidgetsExtension。Windows Node 24.13.0 x64、pnpm 11.21.0、Go 1.27.3。`ci.log` 为静态检查。未推送或启动云端。Swift 未解析、未编译，无模拟器或 iPhone 验收；LibrariesDev main 仍须解析。`dist-ipa/Sunny-v3-polished.ipa`、`.ui-audit-v3/` 苹果真图、`dist-win-v3/` NSIS 与便携包均待构建、安装及复核，验证 ZIP 不作发行。

### Windows 11 真窗 `.ui-audit-v3/windows/b482d44/`

显式审计夹具。逐格审阅 22 图总览，goal 另看原图：核验反馈、暂停/清除和三项限额可见；设置各页新增导航未见明显遮挡，模型弹层和明暗用量图可辨。长页首屏不代表滚动完成；画面数字不是联网实测。下列为尺寸和 SHA256。

- `approval.png 1184 791 d6c75e2ab18f6492088d40fc4461f343e151a8f8cfab6184fabb957a6fe2a7e0`
- `artifacts.png 1184 791 2dbff23413f8261ce11b1f8def0ef1431e22bc7713136b7d924d07bd8d890421`
- `assist.png 1184 791 4e2287adeddc721c9d2a6ef222a77bb27551b43e985b56cc362cf944fb7de196`
- `chat.png 1184 791 5a7984248482dac8a8e2510e71a2fcc6c9b61aafc80f7756ebec6f57ef4c3210`
- `conclude.png 1184 791 9427e4755e8aa1d2de77706110bd836bb6863d3cbd085cb453ef7caceb3ca03a`
- `goal.png 1184 791 bf52691817cfb8548c25b9dff358905b639665f184eb5d360d0b5a058b8ae323`
- `governance.png 1184 791 62952bc2a3fa754051c5bb83444cfec8d51f9d88d1313dbc66cb86ddac8e896f`
- `memory.png 1184 791 20dd3dd85c9d4ad083a4a030fe0344348e1acfe9a94b83cf67ec7460bbec7ff5`
- `models.png 1184 791 7afa36de5f78f21551980cb333af150a31c3c164dadaa27a12b11e52fc593679`
- `pairing.png 1184 791 af7b2aacd6566a6289dca4357e7d06a90f6a28464200058f27854674b692d65b`
- `picker.png 1184 791 a35d92d2ab97090b6152e12ec99e53a8a4bbaf79451c68926319d1bbcf82de49`
- `preview.png 1184 791 d7e769079aa5ed2485a258500ee2651d07421d0a4644b868c3c24d5f2a837b55`
- `questionnaire.png 1184 791 6412447282d9e11949caaf7fafba0f620bd57e7c5070981721ff5da8431b724f`
- `retry.png 1184 791 1abcc2de0590d1d9e3d8d7d6d3a8331bb4028c17819f6614ee1d7a9373a2ed7f`
- `review.png 1184 791 b19890ebe19f82d43a3cf97d4c28e9c929898457935b7906e23aa55b89eae422`
- `settings.png 1184 791 7146708cd8d1bf40f4675f5fce0d7d8701b2233386ccd544ffe945688f032994`
- `stale.png 1184 791 31020f4f6c82c5c985c6adb6187bc2fda51e32b7f6c2526aaa5ed8695ed145e0`
- `task.png 1184 791 6b20339cf350a6e4707a69df35b38bc397c77ad2d14e2615b291c39882e985b3`
- `update.png 1184 791 db0b4a24faa7a68b50f3c846c723a5afd668fc326f3385d61e7a8e2aa4ee8961`
- `usage-light.png 1184 791 b1b92b8ec4eb5f55258ca3eb7437769eedb4a82cc55aad87f1bd1f53f413ca9d`
- `usage.png 1184 791 f986bbad409c224ed5c7494a2aea210d87cbfe5812728eb617d6aefe6a3563ca`
- `workbench.png 1184 791 fbee2aaf34372398051ec4a7b89fd5334d3573eb2ccfae8b6a6da21571e127e1`

## 历史基线 af12f0e（以下表格 T、截图及行号均属旧版，当前增量以上文为准）

**统一构建的产品提交：`af12f0ef90f498c8d41e7a3231c325ecc8d3c8f6`。** 分支 `feat/v3-magpie-models-token-tab`。本表作为产品之后的单文件文档提交，文档 SHA 由 Git 记录。`49f994e4edc95dc58da83b3c77cc17143270bca9` 接通交付物、记忆审阅、本机中继及受限目标核验；本次再改 15 个文件，补正式快照回退、双端工作台、原生控件回归。`bf38678` 及更早验收仅作历史对照。

**本地回归已跑完，桌面测试出现一次启动超时，原条件复跑通过。20 组都有证据，完整双端安装实操通过 0/20。** 不据此认定整套 MiniMax Code Harness 或所有 Bunny 行为已经等价。未推送、合并、构建云端产物或更新安装。共享树的发布工作流、`.gitignore`、`docs/SUNNY-V3-HARNESS-CLOSURE.json` 和 `scripts/audit-harness-closure.mjs` 属于并行工作，均不在这两次产品提交内；额外闭包快照此前有 drift，未重生成，未当作合规门通过。

## 如何查证

工作树 `D:\Projects\maxmini\.worktrees\feat-v3-magpie-models-token-tab`。以下路径相对该目录；日志、真窗、原始报文和暂存目录仅本机保留，不随文档提交分发。

- `.tmp/check-af12f0e/` 下 `src/` 是 `git clone --no-local --no-tags --single-branch` 后按上述 SHA 独立检出的干净副本，`runtime/` 是验证用暂存。`full.log:1–15` 和 `finish.log:1–17` 合读，后者仅表示从桌面复跑到结尾。Node 24.13.0、pnpm 11.21.0、Windows amd64；桌面模块 Go 1.27.3、本地 MyGo v0.7.4，屏幕模块 Go 1.26.5。`TEMP`、`TMP` 在检查目录，`CGO_ENABLED=0`、`GOPROXY=off`、`SUNNY_NATIVE_V2=1`。
- `pnpm install --offline --frozen-lockfile`、`pnpm run typecheck`、`pnpm run build`、`pnpm run compliance` 通过；`compliance.log:2` 许可、去品牌、密钥和未脱敏 IP 违规均 0。`pnpm run test` 的 **T** = `test.log`，中继 3/3（7–13），宿主 184/184（267–273），无跳过、取消、待做或失败；套件标题不重复计数。
- **D** = `desktop-repeat.log`、**S** = `screen.log`，分别在 `apps/maxmini-desktop` 和 `services/maxmini-screen` 执行 `go test -v -count=1 ./...`，9 和 6 个有测试包全部通过，无跳过。桌面编译、屏幕 `./cmd/maxmini-screen` 编译、`go tool mygo vet .`、`git diff --check 67e8159..HEAD`、克隆 SHA 和清洁检查通过。`S3` 为非安全桌面 1920×1080 非黑帧，未实测 Winlogon/UAC。
- `stage.log:1` 是 `go run ./cmd/stage-host` 用 Node v24.13.0 暂存。`node scripts/check-staged-host.mjs` 指向该 runtime 和新屏幕程序，`offline.log:1` 11/11：随包提示、屏幕鉴权、无配置提示、工作区及 SQLite 隔离、鉴权代理、工作台、EOF 退出、设备稳定与新 epoch、快照通知、内部退出请求、优雅退出。`live=false`、`calls=[]`、`tools=[]`，初态 `live-harness` 未配置且 `ready=false`。`static.log:1–9` 八份随包归属与仓库文件逐一按 LF 归一核对，Node 许可 SHA256 `537308465103a306d0e3eecf42632b4ff1b48aaaec044e9fc10a78c81fd00b34`。旧 `8c30640` 依赖外置许可的失败已由 `3e6a303` 修复。
- Windows 真窗在 `.ui-audit-v3/windows/af12f0e/`。**截图**是 `--ui-audit-fixture` 明确开启的审计样本；**控件**是无窗 MyGo Tester 驱动正式 View、Go HTTP 客户端、隔离 V2、SQLite 和磁盘，测试提供 UI 队列和保存路径，未操纵系统文件框。模型和外部渠道用本机回环提供方，V2、合同模式路由和直接模块用例按各自范围计数。`v3-governance-http.test.ts:14–45` 仅 `fixture(t,true)` 启用完整 V2，未把合同模式算作 H1。

## 01–20：本地证据及缺口

T、D、S 后是上述日志的 1 起算行号。宿主路径相对 `packages/maxmini-host/src/`，HTTP 路径省略 `/api/v1/bunny/`。H 为 Sunny 独立实现，A 为派发规则改编，C 为简报/台账改编，P 为 Pi/回合循环与插话移植，M 为跨语言 effort 移植。最后一列所有 iOS 路径只核对源码；全表均待 Apple 运行和跨端实操。

|组|操作、正式入口与来源|输入及本机执行|存储、恢复或拒绝结果|证据|iOS 定位与其余未验|
|---|---|---|---|---|---|
|01|H 工作台 `bootstrap`、`workbench`、`workbench-projector.ts`|V2 六任务：运行、停滞、失败、接管、待审批、未知；两交付一证据；Go 解码、重新同步、展开已结束|总数 6，运行/停滞/失败/待处理各 1，已结束 2；两条建议，最新 `latest.txt`，未知显示待同步；游标 20|T160、211、266；D58–69、107；stale、workbench；补验见下|`ProtocolModels.swift:385–606`、`WorkbenchView.swift:127,512,650`；用留存报文复放 Swift，含“已接手”与 Windows“已接管”的同义映射|
|02|H `permissions/reply`、permission-gate、`governance/interactions.ts`|同首词异参、工作区/内容指纹、单次批准、拒绝、会话持续及撤销、Hook allow/exit 2；两个 HTTP 客户端竞争|高危不持续，不同指纹批量拒绝；200/409 单胜，未批动作不释放，过期及旧版本拒绝，重启保留终态|T26、136–138、142、148、155、176–177、211；approval|`BunnyOperations`；待两台物理设备竞争及 Face ID|
|03|H `questionnaires/:id/reply`、dismiss、Windows `requests.go`|控件深色改浅色、漏答、自由文本 `revised`、多选会话和用量；HTTP 无效 ID、两种答案并发、重启续答|不完整不提交；竞争 200/409，胜者重复返回 alreadyAnswered，一条 user_answer；再 bootstrap 无待办；异步问卷不挡运行|T133、148、155、178、240；D58–69；questionnaire|`BunnyOperations`；物理断网续答、双端操作未验|
|04|P/H `local-runtime-host-v2` → `live-harness-runtime`、回合取消|CLI 单所有者、模拟 SSE 生成和工具、无配置提示、按 session 与 turn 取消；合同模式不计|取消需匹配回执，旧取消不影响继任；未提交流可丢弃，已提交答复保留|T43、47–48、133、217、224、249；D73–103；offline.log|`MaxminiClient`；新 SHA 真实 H1 供应商工具调用与取消未执行，历史 low 429|
|05|M/H `model-catalog-service`、Magpie bridge、Decision、会话选模|模拟模型目录、组回退、对象档位、主/任务/工具/决策分路及四协议请求；Windows 快捷选择、设置中心|保留用户禁用和最后可用目录；拒绝循环、无效渠道，按目标模型限制档位，缓存与推理量不重复|T88–89、210、215–216、222–233；D27–31；picker、settings、models、usage|`ModelPickerSheet`；五角色含插件建议的实际供应商回执、运行中变更未齐|
|06|H/C `runtime/history-compaction`、`sessions/:id/fork`|长历史、并行工具对、附件和约定；中断、重复压缩、分叉到指定展示答案|前缀去重，按边界保留完整工具对和来源 ID；写失败回滚，PostCompact 失败不反转已提交结果，拒绝跨会话摘要|T27、92–93、102–104、185–196、248、254|`SunnyChatView`；实体设备分叉后完整授权回读尚未覆盖|
|07|A/H `bunny-orchestrator.dispatchAsync`、assignment-store|20 槽派发 21 项；另用单槽可控 runner 测问卷释放、排队和重启|第 21 项排队；FIFO 补位，重复 requestId 不重做副作用，已启动任务记中断，只跑未启动输入|T212、237–238；D71|`BunnyTaskView`；实际 21 路模型长任务、启动失败与根会话双端同时交互未齐|
|08|A/H `assignments/:id/append`、stop、cancel、takeover|rework、supplement、decision、next_turn；嵌套、错误 owner、未退出前任、无效继任、旧/不完整代际|前任退出后只启一代，next_turn 不抢断，重复 requestId 无并跑；旧代 409，已取消/接管不可重开|T150、152、239、245；`v3-orchestration.test.ts:89–116,248–265`；task|`BunnyOperations`；物理两端接手、继任进程真实启动失败演练未验|
|09|A/H `deliverReport`、`sweepReports`、`retry-report`|用户轮和派发轮、异步问卷、后台延迟、归档、队列、503、空 200、错渠道，模拟五分钟补扫|user_round 不因迟到结果重开；未收到匹配回执仍待送，重启沿用同键，六次封顶；并发手动重送 200/409，子任务不重跑|T76–77、106、109、111–112、153、240、262–263；retry|`SunnyChatView`；真实原 IM 回执和所有无 delta 组合未验，不保证分布式恰好一次|
|10|A/H reviewer、claim、conclude 与返工|闸门、子任务自报、旧 verdict、partial、仅 claim、返工后新版本、连续失败、手动中止|本版 pass 且有效 claim 才可确认，旧 claim 失效；普通复核重试上限 2，用户停止后不自动重试，只有普通自动通过可自动重开|T149、212、236、241–242；D71、113；review、conclude、retry|`BunnyTaskView`；真实独立核验模型和两端并行结案未验|
|11|A/H `assignment-rules`、`sweepStalledTasks`、`readSnapshot`|可控钟 599999/600000 ms、同工具三同错、成功清零、审批及后台 24 小时、挂起开关 0/1、3599999/3600000 ms；投影异常和异步超时|异常释放 1、核验通过 0；旧快照保留 asOfSeq/asOfMs 并标 stale，冷读 partial；事件订阅游标单列|T160、243–244；D58–71；stale|`AppStore.swift:752–770,853`；同步阻塞的 SQLite/文件 IO 不保证可在 200 ms 抢占|
|12|P/H `admitQueuedTurn`、`getSteeringMessages`、`turn_queue`|七源同轮、生成时插话、权限等待、取消抛错和轮次结束；本地模型流|preempted、merged、waited、preempt_failed、handed_back、turn_ended；来源不丢、每条持久消费一次，用户不可静默，cron 可静默|T96–110、250–257；D73–83|`SunnyChatView`；两台设备与真实供应商同时插话未验|
|13|H `extension-registry`、`plugin-mcp-manager`、`task_manage.verify_goal`、PTC、`agent.thread_goal`（本版详见上方）|本机插件/技能、stdio 与 HTTP MCP、逐个运行 11 类 Hook；模拟 HTTP 401/403；后台命令及子代理、PTC 嵌套与预算；只读目标核验；本版另测会话目标执行、退回续跑、限额和结案|禁用/重载后旧句柄失效，重新发现；增量偏移、停止、重启补送；pass/fail/unread/malformed 四路，只有实读指定证据且通过、证据非空、无未核项才通过|T32–37、96–101、113–130、139–143、218–219、258；`v3-extension-policy.test.ts:211–240`|`MaxminiClient`；第三方 OAuth 真实续期及生产插件全集未验。受限核验、派发复核、子代理、命令各自独立，不等同完整上游 GoalManager|
|14|H `runtime/worktree-service`、`dispatchAsyncAssignment`|隔离 Git 子目录、路径嵌套、重复任务、脏文件、切换失败和非 Git 路径|占用锁重启保留，隔离差异可见，不覆盖原修改；失败仅回滚新建资源|T202–204|`BunnyTaskView`；多设备真实冲突处理未验|
|15|C `spaces/:id/context`、`space-context`、`ledger-render`|外部改写、重启、过时分段、超长截断、整理、压缩增量、撤回、过期和中英文预算|12 位简报版本，过期写 409、只读会话 403；32000 截断标志；台账来源可追，七日、2500/500 token 边界|T28、102、147、163–164、179、187、192–197；workbench|`BunnySpaceView`；两端真人同时改同段和不同段、整理回读未验|
|16|C/H `spaces/governance/preview` → `spaces/:id/govern`|归档、恢复、迁移、合并、拆分 × 暂存后/提交后；隔离子进程在生产事务回调内仅强制终止自己；另测异常注入|重开数据库、按原 operationId 重试；提交后去重，唯一会话关系、附件字节和归属保持，暂存表清空；旧版本 409|T146、165–175、180–181；D33、109–111；governance；`v3-governance.test.ts:218–256`|`BunnySpaceView`；未切断整机供电、未强杀完整 V2 进程验证 PID 锁|
|17|H `artifacts`、`artifact-links/:grantId`、`runtime-bridge`|同名替换、旧版证据、越界、过期、撤销链接和整件撤回；V2 直连和本机中继 220000 字节非 UTF-8 两段；Windows 预览、下载、按授权取件|不可变快照、version/readVersion，读态 CAS 200/409；越界 403、旧版本 409；撤销链接 410 而所有者仍可直接读取；整件撤回或被替换后 410，旧列表隐藏|T72、151、154、156；D48–57、87；artifacts、preview；`plain-relay-device-auth.test.ts:145–167`|`SunnyArtifactRow`、`MaxminiClient:660`；实体文件选择、Quick Look、导出、公网和缺文件旧库全部变体未验|
|18|H `cron/jobs`、`cron/runs`、`memory/review`、`bunny-tools`|时区与夏令时、离线重启、手动去重及暂停、提醒取消、未知目的地；本机中继和 V2 审阅；同事项兄弟会话、关闭中途读写|历史保留，取消不复活，目的地未确认不投；提议 201 待审，批准前不可检索，旧 revision 409；关闭禁读写且可人工撤回；重启保留策略|T72、133、157–159、200–201、205–207、259；D38–47、57；memory|`SunnyMemoryView`、`MaxminiClient:646`；真实原 IM、跨设备管理刷新未验，不宣称记忆自动 WS 推送|
|19|H `handleEventsWs`、数据库升级、Windows hotupdate|跨 4096 事件、换 epoch、旧库重复关系、待审与旧授权、未确认通知、篡改和新旧外壳名回滚|快照后继续订阅，旧 epoch 拒绝；重复升级不增加归属，补送不重跑，篡改拒绝、跨名失败回滚|T100–105、133、182；D116–123；update|`MaxminiClient`、`AppStore`；实际已安装旧程序原地升级、手机重连后无幽灵待办未验|
|20|H `stage-host`、setup/pair、屏幕代理、relay|离线暂存、设备身份、短码、真实本机 relay 与代理和隔离契约宿主、HTTP/WS/屏幕通路、撤销、桌面采集|双层设备校验，重启身份稳定及新 epoch；本地屏幕代理需鉴权，离线 11 项通过；冷启动风险见下|T4–6、44、51、55–69、72、80；D8–15、127–149；S3–38；pairing、assist|`PairingLink`；干净机器安装、iPhone 真配对、LAN/东京公网切换、Workers、系统能力及脱离开发机长期运行未验|

## 复验反例与后续验证

1. **启动风险保留。** 首轮 `desktop.log:144–151` 的 `TestSupervisorStartGracefulStopAndJobContainment` 在 6.04 s 报动态回环端口 `/healthz` 拒绝连接。`internal/sidecar/supervisor.go:184,284–310` 默认 5 s 就绪窗口；测试外层 8 s。不改产品、不加超时、不跳过：`sidecar-repeat.log:1–8` 单项三次 0.96/0.80/0.80 s；同克隆完整桌面重跑 D145 为 0.79 s。前版 `49f994e` 也有首次同类失败，根因未定，交给干净 Windows 安装冷启复核，不能用复跑宣称已修复。另有一次外层日志使用相对路径，检出后尚未安装即中止；改用绝对路径在同一干净克隆从离线安装开始。
2. **工作台反例与共用报文。** 修复前投影异常直接 500，Windows 结束行只有标题；修复后 T160、D69。`http-ws-router.ts:1371,2419` 在异步读取前捕获事件位置，旧数据使用原 `asOfSeq`。`workbench-projector.ts:260` 默认 200 ms，单测以未完成 Promise 和 1 ms 上限注入超时。另用仅替换测试文件的本地 Go overlay 保存 `workbench-ready.json`（SHA256 `d923179c09a4a0da9d32e7393a2c3776c0d3e2361d40fce5b15326798b7975c0`），供 Apple 侧 `JSONDecoder` 解码为 `WorkbenchSnapshotDTO`。首次在问卷入队前取样，事件位置 19 与入队后 bootstrap 不同，`raw-replay.log` 失败；改在入队后取样，保留相等断言，`raw-replay-ready.log:4–14` 实测 20、6 项、归档预览和事项列表 3 个文件 ID 完全一致，控件提交成功。补验不增加全量测试计数，未改检出源码。
3. **运行与画面区分。** D38–69 为两套独立隔离 V2、共 23 次带标签点击；问卷另有文本定位输入及滚动，提交区域从高度 0 到 16，宿主核对最终三个答案。交付物保存路径由测试给定，先后两次读取落盘的 `abc`；新端按版本、大小和 SHA256 前 8 字节校验，限制 128 MiB， JSON 段长 192 KiB。授权默认 1 小时，不替代配对；旧记录没有快照需重新交付。Windows 内嵌预览文本和常见图片，其他格式下载查看。记忆默认开启，模型默认会话范围，管理页与模型检索分开，关闭仍可人工拒绝或撤回。
4. **真实网关历史记录仅供定位，均非本提交。** `bg_404ad16f` 未指定档位三次 200；`bg_27e56d34` 旧包 low 429；`bg_7515432b` 唯一补验发现 31 个模型和 MCP，`group/bunny-chatgpt-auto` 携 18 个工具的 low 请求 429，执行 0。此次没有重发或运行 `--live`。未接入真实 IM 或公网中继。
5. **Apple 验收待办。** `static.log:10–18` 仅 YAML、协议 JSON 和源码引用检查。`ios/project.yml:14–20,41,65,74,116–122` 为 Swift 6、iOS 26、0.3.0 build 5；发布 ID 只有 `app.maxmini`、`app.maxmini.widgets`，只嵌入 `SunnyWidgetsExtension`。本机没有 Swift 解析工具、XcodeGen、Xcode 或 iOS SDK：Swift 解析未做；Xcode 编译未做；iOS 26 模拟器截图与审图未做；iPhone 未实测。`MaxminiUIVisualAuditTests.swift:34–176` 含 7 个待跑用例，含 `test07_ReviewedMemoryAndArtifactActions`。真机另查未配对直达、双星、翻译含思考、键盘收起和语音不崩溃、触觉/跑马灯起点及开关、点阵离页降耗、原图灰度图标、相册/相机/文件、Face ID、通知、实时活动/灵动岛、StandBy、组件、控制中心、App Intents、Spotlight 和远程输入。云构建后另验 `dist-ipa/Sunny-v3-polished.ipa`、`.ui-audit-v3/` 模拟器真图和 `dist-win-v3/` 安装及便携包；本轮未生成它们。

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

## Windows 真窗逐图审阅 · 1184 × 791

下列文件均在 `.ui-audit-v3/windows/af12f0e/`。逐张读取原图后记录，哈希按 PNG 文件原字节计算。配对码、模型、延迟、用量、账号掩码和会话内容均为显式审计样本，不作为账号连接或真实消耗证据。

|文件|肉眼审阅结果及边界|static.log 行|SHA256|
|---|---|---|---|
|approval.png|读取目标、批准一次、本会话允许与拒绝同屏；低风险样本不能证明高危策略。|19|`d6c75e2ab18f6492088d40fc4461f343e151a8f8cfab6184fabb957a6fe2a7e0`|
|artifacts.png|新件授权到期、按授权取件、链接已撤销、旧版证据及已撤回文件分列，后两者无下载入口。|20|`559412af6d9bc16d3bcb476393773b63e9e96f2cfc6c591370d1a59feeb82667`|
|assist.png|两列十项开关可辨，未据此判断真实模型调用。|21|`d30cd497b3486de438c4f7dc8e78ccdc127ab88ebbc7819e434b54643eeabec5`|
|chat.png|顶栏三标签，侧栏 Sunny 与设置；表格、附件、模型和 Auto 控件可见。|22|`5a7984248482dac8a8e2510e71a2fcc6c9b61aafc80f7756ebec6f57ef4c3210`|
|conclude.png|核验通过第 2 版仍标待确认，显示确认通过并结案。|23|`9427e4755e8aa1d2de77706110bd836bb6863d3cbd085cb453ef7caceb3ca03a`|
|governance.png|活动任务阻塞归档，保留取消预览；审计夹具只填影响文件 1、未填详情列表，故同时显示暂无交付物。正式接口另验 3/3 ID 一致。|24|`62952bc2a3fa754051c5bb83444cfec8d51f9d88d1313dbc66cb86ddac8e896f`|
|memory.png|待审与已保存各一条；来源、允许、拒绝、撤回和关闭可辨。|25|`2de134ad8da65a2e1ec0815fff2f14be83b40a82633e678d7cc7801d537a33c5`|
|models.png|管理弹窗五个已选候选；搜索、清空、拉取、手填和完成均可见。|26|`8598b0361af93e3dd58a39dcf996c2ea8cee8f88e9f61c90da2e0a75c5885dd2`|
|pairing.png|二维码、六位短码和已授权设备分区；是 Windows 设置页，未展示 iOS 双星。|27|`84da919b841bc53fb6cc300e0be2798bf1de237459d9a0ab5d64236d3debf143`|
|picker.png|切换当前对话模型，路由组、筛选、已启用模型和选中标记可见。|28|`a35d92d2ab97090b6152e12ec99e53a8a4bbaf79451c68926319d1bbcf82de49`|
|preview.png|文本内容、已读标记及收起预览同屏，旧件仍不可下载。|29|`71fae1dd1f3d11ab1e3db382d2bd7f17335e9058d4ab9c112afdea8eb5c55992`|
|questionnaire.png|三题可见，提交在首屏下方；D67–69 证实滚动后可点。|30|`6412447282d9e11949caaf7fafba0f620bd57e7c5070981721ff5da8431b724f`|
|retry.png|核验失败、报告尝试六次，重新发送与重新核验是两个操作。|31|`1abcc2de0590d1d9e3d8d7d6d3a8331bb4028c17819f6614ee1d7a9373a2ed7f`|
|review.png|待返工与部分通过一致；领取结论、返工说明和提交可区分。|32|`b19890ebe19f82d43a3cf97d4c28e9c929898457935b7906e23aa55b89eae422`|
|settings.png|跟随系统、明、暗及四个角色卡可见，路由组下半段需滚动。|33|`d68d3a60838559e7e903cd9f1b570c8027e1d182ca34679face31a933324469d`|
|stale.png|上次同步警示、重试、两条建议和三类计数清楚；展开末两行分别为失败、已接管。|34|`31020f4f6c82c5c985c6adb6187bc2fda51e32b7f6c2526aaa5ed8695ed145e0`|
|task.png|任务补充、决定、返工、下一轮与停止/取消可辨；交付物动作同屏。|35|`6b20339cf350a6e4707a69df35b38bc397c77ad2d14e2615b291c39882e985b3`|
|update.png|显示尚未检查和检查更新按钮；未触发在线发布。|36|`b5a0ace65976373ba140b1146de9d7419979a511594ec9f22d27d8017e2b41a4`|
|usage-light.png|浅色明细与深色结构一致，柱图、额度和占位条可读。|37|`e52fad45d2df82b7ae009e2bc5234bfcfae4066543b67525051cea2698cfd6e9`|
|usage.png|深色四项总览、十四日趋势、双额度池、模型排行和任务拆分；仅看布局，不做账目核对。|38|`85be8a9fce76f356ac654ecaa3d5f835b66431c41597d4d6c68ee35ef63dcc75`|
|workbench.png|简报及保存入口、两个任务和交付件可见；未以此图证明写入成功。|39|`fbee2aaf34372398051ec4a7b89fd5334d3573eb2ccfae8b6a6da21571e127e1`|

## 独立检出成功行索引

以下按原始 `test.log` 行号保留所有 ✔，包括套件标题；总数以上述 `ℹ tests`、`ℹ pass` 为准。D、S 见其后。

```text
4  maxmini-relay Layer-1 rejects unauthorized/missing tokens and supports dynamic token sync, revocation, and exact clientId plain routing (87.2448ms)
5  maxmini-relay per-IP rate limiting blocks port-scan bursts (8.4711ms)
6  maxmini-relay reports host_offline without token_rejected or auth-failure rate-limit penalty when host is offline (9.7411ms)
19  CLI config set parses all runtime.* and search.* numeric/boolean keys, persists across restart, and rejects invalid values (2969.851ms)
20  Anthropic & Gemini builders merge consecutive toolResult messages into a single user turn (0.9226ms)
21  OpenAI /v1/responses SSE maps item_id -> call_id across function_call_arguments.delta and .done (49.5094ms)
22  GET /api/v1/dynamic/modules reflects live PUT /api/v1/runtime/config and PUT /api/v1/search/config updates immediately (471.8161ms)
23  SSRF guard blocks IPv4-translated, NAT64, IPv4-compatible, and 6to4 private/loopback IPv6 addresses (2.158ms)
24  htmlToMarkdown safely handles out-of-range & surrogate numeric HTML entities without throwing RangeError (1.109ms)
25  BYOK search plugins (Tavily, Brave, Exa) enforce ctx.timeoutMs via AbortSignal (185.4298ms)
26  AgentPermissionGate aborts immediately on pre-aborted signal without creating orphan permission cards (139.8122ms)
27  trimSessionHistoryToTurnBoundary never splits assistant toolCall from its toolResult (0.3812ms)
28  updateSpaceContextLatestProgress updates only Latest Progress while preserving Conventions, Decisions, Progress, Open Questions, and Next Steps (0.4131ms)
32  discovers multi-source skills & plugins with strict precedence (project > maxmini > minimax-readonly) and NEVER writes to minimaxHome (102.8078ms)
33  gracefully degrades malformed skills, corrupt plugins, path traversal, and UI-only hooks without crashing host (100.9945ms)
34  read-only smoke check against local ~/.minimax if present does not crash or modify ~/.minimax (42.2989ms)
35  runs full live Agent loop with on-demand SKILL.md, stdio + HTTP MCP tools, Plugin Subagent, Command Hooks, REST/Dynamic sync, and CLI/doctor (2627.2749ms)
36  supports CLI plugins/skills/config commands against isolated dataDir (771.98ms)
37  MiniMax Code Plugin V1 & SKILL.md Native Engine (3647.1865ms)
40  host-store sets SQLite PRAGMA synchronous=NORMAL, cache_size=-4000 and checkpoints WAL on close (34.4543ms)
41  POST /internal/shutdown enforces loopback + constant-time X-Maxmini-Internal-Token and triggers callback (712.993ms)
42  POST /internal/shutdown returns 403 when internalShutdownToken is not configured (403.6669ms)
43  CLI daemon gracefully exits on stdin EOF when --shutdown-on-stdin-eof is set (1636.5691ms)
44  0.0.0.0 LAN bind serves /healthz & /api/v1/health on LAN IPv4 while rejecting non-loopback POST /internal/shutdown (635.6224ms)
47  Live Agent Harness Full Multi-Step E2E: SSE streaming + MCP web_search + web_fetch + permission.ask pause/resume + ask_user + Bunny delegation + <100ms send_to_user dedup (1148.3639ms)
48  Live mode without API key returns actionable guidance (never crashes or fakes AI) and CLI config/doctor stay safe (1177.3815ms)
51  Full Windows 11 loopback E2E: direct Sunny APIs, approvals, ask_user, workbench events, /ws/screen epochId, and dual-relay __maxmini_e2e__ handshake (852.7215ms)
55  runSetup is idempotent and preserves device identity and pairing secret across runs (1599.3197ms)
56  refuses protected ~/.minimax directory to enforce strict isolation (0.4514ms)
57  runDoctor returns structured checks for Node, Git, isolation, port, relay, utility env, WeChat, and firewall (587.3685ms)
58  runConfigGet/Set reads & writes safely and rejects plaintext API keys (569.9443ms)
63  runPair generates deep link, ASCII QR, and 6-digit magnet short code (538.6031ms)
64  loads canonical AGENT_SETUP_PROMPT.md and executes CLI binary in --json mode (1350.4156ms)
65  M2.5 Idempotent JSON CLI & Agent Setup Prompt (4647.0675ms)
67  exposes protocol negotiation, releaseTracks, dynamic modules, and single-use short-code redeem (741.65ms)
68  detectLanIpv4Addresses prioritizes physical WLAN/Ethernet over virtual TUN/Tailscale/WSL adapters (0.4203ms)
69  M2.5 Decoupled Updates, Dynamic Modules, Short-Code Redeem & mDNS (742.2517ms)
72  Two-layer plain-direct relay: Layer-1 admission, Layer-2 device_auth, HTTP/WS/Screen tunnel, and live revocation (819.8651ms)
73  CLI maxmini pair --relay alias populates primaryRelayOrigin and pairingUri (68.2836ms)
76  MaxminiRealtimeOutlet enforces per-channel ledger, TurnChannelQueue barrier, structural dedup, failure compensation, and typing lifecycle (165.7743ms)
77  MaxminiRealtimeOutlet handles endTurn=true immediate typing end and plain-text __final__:0 fallback (31.4354ms)
80  ScreenSupervisor spawns Go maxmini-screen, proxies /ws/screen binary JPEG & epoch guard, reports doctor checks, and cleans up (7498.7934ms)
83  SearchPluginRegistry: Option 1 local stdio & HTTP MCP (Magpie-style) search + 402/timeout fallback + pi directory plugin (248.7802ms)
84  safeWebFetch: blocks SSRF (private/loopback/metadata/redirect) and converts HTML to bounded Markdown (9.4143ms)
85  HTTP Search Config, Test & Dynamic Module endpoints work without iOS changes (498.7863ms)
88  UtilityModelService: deterministic local fallbacks, verbatim token preservation, feature flags, and secret validation (43.7224ms)
89  UtilityModelService + HTTP/WS Router: remote OpenAI-compatible dispatch, translation override, and WS events (603.8292ms)
92  V3 attachment upload sanitizes filename, persists in isolated dir, and passes multimodal image + text to LLM (531.9979ms)
93  V3 multi-session endpoints create, list, and delete non-primary sessions while protecting primary (423.2365ms)
96  05/12/13: HTTP → task_manage → bounded child → owner wake (steer) (630.462ms)
97  05/12/13: HTTP → task_manage → bounded child → owner wake (tokens) (478.4707ms)
98  05/12/13: HTTP → task_manage → bounded child → owner wake (steps) (582.0846ms)
99  05/12/13: HTTP → task_manage → bounded child → owner wake (stop) (507.4763ms)
100  12/13/19: exit after durable finish, before notification; start unconfigured, deliver both results once after binding (1220.5499ms)
101  12/13/19: a 503 before any output is not delivery; restart retries the owner wake, never the child (849.9406ms)
102  06/15: restart repairs history before the first request and projects only today's bounded ledger (623.7912ms)
103  06: fork rejects unknown boundaries and preserves complete tool pairs only through the chosen display answer (676.1824ms)
104  06/15: compressed source IDs survive restart and a fork through an attachment excludes later data (1068.1707ms)
105  19: reconnect beyond 4096 events requires a snapshot; continue from that cursor and reject a stale epoch (344.9827ms)
106  09/12: report 503 before output must stay pending, retry on restart without rerunning the worker (479.6314ms)
107  12: unconfigured background notification cannot hide interactive setup guidance (189.9176ms)
108  12: seven wake sources arriving together keep provenance and exactly one durable consumption each (207.3671ms)
109  09/12: empty HTTP 200 report response before output must stay pending, retry on restart without rerunning the worker (464.5699ms)
110  12: preemption resends the same root turn with both steers, no duplicated user inputs (190.0345ms)
111  09: queued report sweeps do not exhaust the six delivery attempts (204.7444ms)
112  09: wrong original channel receipt cannot settle a report; same delivery key survives restart (388.5794ms)
113  13: verify_goal read-only evidence gate (pass) (584.6511ms)
114  13: verify_goal read-only evidence gate (fail) (235.9714ms)
115  13: verify_goal read-only evidence gate (unread) (221.174ms)
116  13: verify_goal read-only evidence gate (malformed) (250.913ms)
119  append retries remain duplicates after the subagent consumes the input (8.1828ms)
120  a small token budget aborts immediately and late output cannot change the result (3.1745ms)
121  owner checks cover list, query, read, append and stop, including duplicate IDs (2.6533ms)
122  incremental reads span chunks and preserve explicit offsets and snapshots (8.946ms)
123  step, summary and invalid budgets cannot bypass limits or publish twice (3.881ms)
124  explicit stop and disposal settle even if the runner does not acknowledge abort (1.3314ms)
125  command output, owner and concurrency use the bg namespace independently (587.6038ms)
126  a command spawn error followed by close publishes a single terminal record (5.3421ms)
127  commands enforce output and time budgets even if close arrives later (1583.3398ms)
128  restart interrupts active tasks once and preserves offsets, usage, append receipts and completed results (801.9692ms)
129  a process exit without dispose preserves progress and does not invoke the runner again (286.6574ms)
130  an abort listener can dispose the manager without losing the terminal checkpoint (52.671ms)
133  03/04/12/18/19: V2 single owner, CLI identity, answer after restart and idempotent wake (1102.4956ms)
136  P1 fingerprints cover quoted whitespace, write contents, parameters and workspace (112.1268ms)
137  P1 simultaneous requests and duplicate calls only release the approved action (127.2975ms)
138  P1 synchronous replies, scoped session grants, revocation and stale input (176.0367ms)
139  H7 stdio handles cannot resurrect after disable/re-enable, reload, disconnect or disposal (850.2024ms)
140  H6 scoped discovery, collisions, schema and destructive MCP risk (372.9305ms)
141  H7 dynamic skill, server and Hook switches apply immediately and survive reload (2271.1379ms)
142  P1 PermissionRequest allow never waives high risk, exit 2 denies and disable cancels pending grants (761.2715ms)
143  13: expired MCP authorization invalidates the handle and never repeats the failed call (94.8631ms)
146  16 HTTP: preview and malformed governance never mutate, split moves only selected sessions (374.6134ms)
147  15 HTTP: preserve CAS conflict shape, truncation and read-only session guard (213.5291ms)
148  02/03 HTTP: atomic version and owner checks on permission reply, questionnaire reply and dismissal (277.3103ms)
149  10 HTTP: retry and claim use dispatch identity, only a claimed pass can conclude (635.35ms)
150  08 HTTP: append rejects wrong owner and duplicate request does not create another generation (453.3389ms)
151  17 HTTP: preview and download share scope, version, role, revocation and read revision (554.2375ms)
152  08 HTTP: stale or partial dispatch snapshots cannot stop, cancel, replace or append to another generation (497.5793ms)
153  09 HTTP: original report is retried only after six attempts; concurrent resends cannot reset the budget twice (468.7263ms)
154  17: separate clients see grant, replacement tombstone, expiry and irreversible withdrawal (452.9719ms)
155  02/03: independent clients race on high risk scopes and edited three-step answers (483.3384ms)
156  17: JSON relay parts validate version and link on every read, including after revoke (312.0791ms)
157  18: scoped memory does not leak across sibling sessions or spaces (22.7157ms)
158  18: review is durable, explicit, scoped, single-winner and reversible while disabled (224.9304ms)
159  18: restart preserves pending review and disabled policy without publishing a rejected proposal (29.3575ms)
160  01/11 HTTP: unavailable workbench is partial on cold read and preserves the last good cursor on refresh (251.3651ms)
163  15: numeric revisions cannot overwrite an external edit after restart (117.4171ms)
164  15: parsed summary alone drives CAS; stale sections, tidy and size boundaries (241.0492ms)
165  16: split, migrate, merge, restore and stale writers keep one session link (291.3627ms)
166  16: after-stage rollback or roll forward (201.9793ms)
167  16: after-commit rollback or roll forward (180.8945ms)
168  16: restore after-stage preserves links and retries once (200.9917ms)
169  16: restore after-commit preserves links and retries once (243.4563ms)
170  16: merge after-stage preserves links and retries once (256.7798ms)
171  16: merge after-commit preserves links and retries once (127.5436ms)
172  16: migrate after-stage preserves links and retries once (208.4847ms)
173  16: migrate after-commit preserves links and retries once (173.8217ms)
174  16: split after-stage preserves links and retries once (147.1127ms)
175  16: split after-commit preserves links and retries once (157.6774ms)
176  02: allowAlways matches exact session and command only; expiration denies a waiting call (100.3852ms)
177  02: approval batch is atomic, scoped and terminal across restart (97.4727ms)
178  03: questionnaire owner, answer validation and once-only task event survive restart (62.8468ms)
179  15: compaction replay, provenance, rollback, expiry and tiered budget (92.6721ms)
180  16 SIGKILL: all five operations after-stage (1795.5018ms)
181  16 SIGKILL: all five operations after-commit (1165.7298ms)
182  19: repeated upgrade reconciles duplicate links, pending decisions and obsolete grants (94.8199ms)
185  06: retry after a crash between the compaction record and history commit reuses the same batch (130.7047ms)
186  06: a user quoting a summary header still contributes to coverage and the digest (112.9425ms)
187  15: a large question cannot push a more important constraint out of the ledger (143.1109ms)
188  06: stable prefix coverage across restart, duplicate checkpoints and another compaction (220.6728ms)
189  06: same timestamps do not authorize a changed prefix, short fork, or cross-session summary (154.0857ms)
190  06: remove orphan, invalid and partial rounds before execution, preserving all complete parallel pairs (140.3548ms)
191  06: the cut falls on a user boundary and preserves attachments without embedding their bytes in the digest (190.3858ms)
192  15: only linked display rows inside the new range can source a ledger delta, replayed once (211.9051ms)
193  15: seven-day cutoff, full 2500-token budget, and 500-token global-only task excerpt (198.6478ms)
194  06: only an exact legacy checkpoint is migrated and the next digest never nests prior headers (78.6467ms)
195  15: execution reads exclude the archived ledger so the caller can inject current constraints once (154.2847ms)
196  06: raw replay and a fresh compact in one pass account for all removed rows (150.2294ms)
197  15: exact budgets fit and the next CJK token exceeds the limit (101.6929ms)
200  18: restart coalesces missed slots using the original time zone, not the legacy one-minute placeholder (95.0321ms)
201  18: a cancelled reminder in an earlier tick snapshot is never recreated or woken (51.0736ms)
202  14: an exclusive path survives restart and excludes nested paths and duplicate task IDs (702.4673ms)
203  14: dirty cleanup retains allocation, source edits and isolated subdirectory diff (3905.4896ms)
204  14: a failed switch rolls back only the new checkout; non-Git and escaped paths are rejected (1900.0633ms)
205  18: unconfirmed destinations fail closed, failed reminders remain consumed and history survives deletion (16.6922ms)
206  18: manual requests deduplicate across restart, preserve original address and obey pause (19.1675ms)
207  18: calendar skips missing spring hours and supports sparse annual schedules (6.8957ms)
210  Magpie Model Catalog: quotas.json email sanitization, os-vault masking, DFS cycle rejection, 429 failover, and role/session switching (594.4862ms)
211  Bunny Alignment Scenarios 01-03: P1 cross-session approval isolation + atomic CAS, P2 strict multi-step questionnaire validation, Workbench projection (445.2751ms)
212  Bunny Alignment Scenarios 06-17: durable history reload, 21-task FIFO queue, VerdictGate, stall, steering, SHA-256 context conflict, governance, cron & memory (867.1771ms)
215  05: Magpie object levels stay selectable and control the wire effort (72.4101ms)
216  05: sync preserves opt-outs, marks removed choices and keeps the last good offline catalog (49.2015ms)
217  04: discovery never overwrites an explicit keyless local endpoint (52.0871ms)
218  13: model availability alone never grants a search binding, even with force (81.5824ms)
219  13: bind only the dedicated Magpie web_search schema, no calls or inherited headers (40.9832ms)
222  V3 Magpie read-only bridge discovers gateway, binds models/MCP, and strips emails/secrets from quota pools (1275.9404ms)
223  V3 DecisionModelService clamping, 3-tier auto decision, heuristic fallback, and 4-protocol effort injection (51.8356ms)
224  V3 End-to-End Host Server: zero presets, Magpie probe, effort_decided + thinking_delta + usage_events + terminal/exec (856.5887ms)
227  bridge only reads metadata, anonymizes distinct accounts, ignores unsafe ids and clears stale status (37.3221ms)
228  unsafe endpoints, reserved bridge auth, invalid env, missing credentials and unavailable models fail closed (9.7141ms)
229  primary, subtask, utility Responses and Decision Gemini use separate models and channel credentials (19.4778ms)
230  nested groups expand enabled members only, clamp per model, preserve auto and reject cycles (10.9935ms)
231  advertised binary and explicitly empty effort tables take precedence over family guesses (0.3372ms)
232  JSON and SSE usage normalize cache and reasoning without double counting across four protocols (11.5087ms)
233  gateway errors stay retryable without exposing response bytes or manufacturing successful empty replies (1.3167ms)
236  10: a child cannot close its own assignment even with a structured pass (214.5883ms)
237  07: a duplicate request after restart does not replay a completed side effect (119.9256ms)
238  07: slot released for a question, re-admitted FIFO, crash fails started work and only runs queued input (109.1885ms)
239  08: preemption waits for old runner, next_turn keeps input and generation, cancellation is final (180.1713ms)
240  09: source, async questions, background deferral, archive, channel, six attempts and durable manual resend (324.1883ms)
241  10: fresh claim required, partial never passes, rework invalidates old review (262.6754ms)
242  10: ordinary review retries twice, manual retry and user stop persist; only automatic may reopen (97.6412ms)
243  11: pending approvals and long background work are not idle; hanging release is opt-in (73.6685ms)
244  11: exact idle boundary, tool errors, real work exemption, exceptional release, stale view (235.5388ms)
245  08: four append reasons wait for the predecessor and never overlap or replay a receipt (153.4759ms)
248  06: failed final write rolls back the compressed prefix, assistant row and archive together (553.1844ms)
249  04: cancellation is scoped to one running turn, stale requests never abort its successor (455.2067ms)
250  12: human steering discards one unfinished response, resends seven sources in one turn and commits each input once (469.6264ms)
251  12: steering during permission wait leaves the original tool alive and joins its next safe point (332.79ms)
252  12: silent send_to_user closure respects user provenance (319.3704ms)
253  12: silent send_to_user closure respects cron provenance (290.7447ms)
254  06: PostCompact failure cannot turn a durable answer into a failed turn (262.5662ms)
255  12: failed provider abort keeps the original call live and consumes the steer at the next safe point (289.0333ms)
256  12: simultaneous preempted + merged inputs reuse one request; incompatible effort is handed_back once (298.2383ms)
257  12: turn_ended while cancellation unwinds releases the next human input to exactly one successor (247.5198ms)
258  13: live harness PTC enforces per-call permission, nesting and batch budget (301.1911ms)
259  18: production memory tool proposes instead of publishing and honors disable mid-turn (279.3602ms)
262  WechatFallbackOutlet enforces per-chatId FIFO ordering, CDN AbortController timeout+retry, image+text merge, and sanitized error passthrough (320.2077ms)
263  WechatFallbackOutlet outbound adapter integrates with MaxminiRealtimeOutlet with dedup (32.1402ms)
266  bunny.sqlite initializes all 15 contract tables in isolated dir and WorkbenchProjector handles bilingual context.md (342.4516ms)
```

### Windows 测试函数与包（不重复列出子测试）

```text
D8  TestRuntimeInputsAndWhitelist (0.66s)
D13  TestNodeLicenseRejectsLookalike (0.00s)
D15  ok   github.com/BeiZi6/maxmini/apps/maxmini-desktop/cmd/stage-host 1.472s
D17  TestWorkbenchChatSmartScrollApprovalsDynamicModulesAndCursorRestore (0.28s)
D19  TestFullMarkdownIconOnlyOptimizeAndDeviceRevocationUI (0.12s)
D21  TestSunnyBrandingInDesktopUI (0.00s)
D23  TestChatComposerCtrlVDispatchesNativeMarkdownPaste (0.01s)
D25  TestResolveDisplayLanLabelPrefersRealLanOverLoopbackAndWildcard (0.00s)
D27  TestV3ZeroPresetUsagePopoverAndAutoEffortUI (0.05s)
D29  TestV3MultiChatTabsUnifiedSettingsAndDraftAttachments (0.00s)
D31  TestV3MagpieModelCenterUsageTabAppearanceAndQuestionnaire (0.04s)
D33  TestGovernanceDependencies (0.00s)
D35  TestConvertHTMLToMarkdownFullFormat (0.00s)
D37  TestResolveClipboardMarkdownPreservesPlainMarkdownLosslessly (0.00s)
D57  TestNativeV2MemoryAndArtifactControls (0.58s)
D69  TestNativeV2WorkbenchAndQuestionnaire (0.54s)
D71  TestTaskStatusReflectsReviewAndDelivery (0.00s)
D73  TestDiscardOnlyUncommittedTurnStream (0.00s)
D75  TestStopGenerationFollowsCurrentSessionTurn (0.01s)
D77  TestStopGenerationClickSendsOnceForLiveTurn (0.00s)
D79  TestStopGenerationWaitsForMatchingEnd (0.00s)
D81  TestTurnCommitIdentityAcrossTurns (0.00s)
D83  TestStopGenerationRefreshKeepsDeliveredAndNewerTurns (0.00s)
D85  ok   github.com/BeiZi6/maxmini/apps/maxmini-desktop/internal/app 2.818s
D87  TestArtifactVersionBindingAndRevocation (0.00s)
D96  TestCancelTurnRequiresExactAcceptedReceipt (0.01s)
D105  TestDynamicModuleForwardCompatibilityWithUnknownFields (0.00s)
D107  TestCanonicalHostWorkbenchAndQuestionnaireDecoding (0.00s)
D109  TestGovernancePreviewNeverFallsBack (0.00s)
D111  TestGovernanceVersions (0.00s)
D113  TestReviewIdentityAndGate (0.00s)
D115  ok   github.com/BeiZi6/maxmini/apps/maxmini-desktop/internal/hostclient 1.181s
D117  TestLayer1HostHotUpdateSuccessTamperRejectAndAutoRollback (0.58s)
D119  TestLayer2ShellSwapSunnyToSunnyCommitAndCrashWatchdogRollback (0.12s)
D121  TestLayer2ShellSwapLegacyMaxminiToSunnyCrossNameUpgradeAndRollback (0.12s)
D123  TestLayer2ShellSwapLegacyZipFallbackToMaxminiExe (0.02s)
D125  ok   github.com/BeiZi6/maxmini/apps/maxmini-desktop/internal/hotupdate 2.029s
D127  TestGuardDualModeAndBitmapLRU (0.00s)
D129  ok   github.com/BeiZi6/maxmini/apps/maxmini-desktop/internal/memguard 1.097s
D131  TestEncodePairingURIAndRenderImage (0.00s)
D133  ok   github.com/BeiZi6/maxmini/apps/maxmini-desktop/internal/qr 1.104s
D135  TestEmbeddedScreenServerAndBackgroundPark (0.23s)
D137  ok   github.com/BeiZi6/maxmini/apps/maxmini-desktop/internal/screen 1.444s
D139  TestSecDeskPipeSDDLAndReadOnlyStatus (0.00s)
D141  ok   github.com/BeiZi6/maxmini/apps/maxmini-desktop/internal/secdesk 1.074s
D143  TestValidateIsolatedDataDirRejectsDotMinimax (0.00s)
D145  TestSupervisorStartGracefulStopAndJobContainment (0.79s)
D147  TestSupervisorDefaultLanBindMapsControlOriginToLoopback (0.00s)
D149  ok   github.com/BeiZi6/maxmini/apps/maxmini-desktop/internal/sidecar 2.016s
S4  TestReadOnlyEnumAndCaptureSingleFrame (0.07s)
S6  ok   github.com/BeiZi6/maxmini/services/maxmini-screen/pkg/capture 12.583s
S8  TestFrameFlowAdaptiveRTTAndWebRTCFallback (0.00s)
S10  ok   github.com/BeiZi6/maxmini/services/maxmini-screen/pkg/frameflow 12.527s
S12  TestNormalizedCoordinateMappingMultiMonitorAndWindow (0.00s)
S14  TestEncodeUnicodeChineseAndEmoji (0.00s)
S16  TestEncodeKeyChords (0.00s)
S18  ok   github.com/BeiZi6/maxmini/services/maxmini-screen/pkg/input 11.877s
S20  TestEpochGuardFullScreenAndSingleWindowRules (0.00s)
S22  TestInputAckLaneOrderingAntiReplayAndTimeout (0.12s)
S24  ok   github.com/BeiZi6/maxmini/services/maxmini-screen/pkg/inputlane 11.983s
S27  TestScreenServerLoopbackEndToEnd (0.09s)
S29  ok   github.com/BeiZi6/maxmini/services/maxmini-screen/pkg/screenserver 1.751s
S31  TestStrictPipeSDDLValidation (0.00s)
S34  TestPrivacyCurtainDisconnectAutoRestoreUnder200ms (0.00s)
S36  TestWindowsNamedPipeLoopbackIPC (0.00s)
S38  ok   github.com/BeiZi6/maxmini/services/maxmini-screen/pkg/secdesk 1.636s
```
