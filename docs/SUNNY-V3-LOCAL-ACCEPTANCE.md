# Sunny 0.3.0 / iOS build 5 · 规范第 10 章本地验收

88e15cd 加共享工作树变更。双端完整通过 0/20；以下为分项证据。Windows PNG 为显式隔离夹具真窗。iOS 仅静态核查，Xcode 编译、iOS 26 模拟器截图、iPhone 操作均未测；发布只嵌入 SunnyWidgetsExtension。

pnpm run typecheck、build、compliance 通过；修正空响应测试预期后 pnpm run test 宿主 152/152、中继 3/3。此前隔离 go test -count=1 ./... 桌面 9、屏幕 6 个有测试包通过。曾有 sidecar 就绪超时、扩展目录清理 EPERM，复跑通过，稳定性待观察。新暂存 confirm-170a5dcc244f45a7a07f60c8f9bd7962 内 Node 24.13.0，scripts/check-staged-host.mjs 离线 11 项通过：提示词、屏幕鉴权、未配置指导、工作区和库隔离、认证代理、工作台、EOF、身份与 epoch、快照通知、内部关闭、平稳退出。

网关：用户转述旧包未指定档位三次 200、竞争写一次、重启仍可见；旧包第二次 low 429；本轮 group/bunny-chatgpt-auto 发现 31 模型，完成 MCP 发现，单次 low 携 18 工具返回 429，执行 0。回环模型不能替代真实账号。

H=Sunny 独立实现；A=MIT 派发改编；C=MIT 空间/台账改编；P=Pi MIT 循环改编；M=Magpie MIT 跨语言。清单直接 1、改编 7、独立 7、跨语言 1。简化与未验证按子项标注，不按文件推算覆盖。宿主入口相对 packages/maxmini-host/src，HTTP 前缀 /api/v1/bunny。

|编号|动作|来源|正式入口与条件|持久化和恢复|Windows 证据|iOS 静态定位|未决|
|---|---|---|---|---|---|---|---|
|01|打开工作台|H|workbench-projector、WS|epoch 变化重取快照|workbench 图|WorkbenchView|未知状态金样|
|02|授权与撤销|H|permission-gate、Hook|授权不传分叉|approval 图、策略测试|BunnyOperations|异参高危竞争|
|03|回答问卷|H|questionnaires/:id/reply|重启读待决|questionnaire 图、HTTP|BunnyOperations|三题修改与抢答|
|04|冷启动取消|P/H|live-harness-runtime，live|队列、回合 ID|离线包、202/409|MaxminiClient|真实低档调用|
|05|切模型|M/H|model-catalog-service，setAsPrimary|角色与会话分存|models、picker 图|ModelPickerSheet|五角色实发|
|06|长会话分叉|H/C|sessions/:id/fork|压缩、附件、工具对|31 轮回环、事务中断|SunnyChatView|授权回读|
|07|派发 21 任务|A/H|bunny-orchestrator，20 槽|assignment-store，中断恢复|FIFO、释放测试|BunnyTaskView|双端重连|
|08|追加与接手|A/H|assignments/:id/append，owner|请求 ID 去重|HTTP、迟到规则|BunnyOperations|四种追加及嵌套|
|09|收任务报告|A/H|deliverReport，五分钟补扫|503、空 200 待送，重启补发|回环子任务只跑一次|SunnyChatView|六次上限、原 IM、无 delta 有效响应|
|10|核验返工|A/H|reviewer、claim、conclude|旧 claim 失效|HTTP、两次重试、task 图|BunnyTaskView|桌面操作身份链|
|11|查看停滞|A/H|assignment-rules，挂起策略|事实与投影分离|编排单测|BunnyTaskView|十分钟、三同错组合|
|12|唤醒插话|H|admitQueuedTurn，串行简化|turn_queue 来源|七来源各一次|SunnyChatView|七源同轮、六种插话|
|13|扩展与后台|H|extension-registry，MCP 范围|独立后台库、终态补送|策略与恢复测试|MaxminiClient|OAuth、11 事件、PTC、目标全链|
|14|隔离执行|H|worktree-service，按槽|taskId 复用|isolation-runtime|BunnyTaskView|脏文件冲突回滚|
|15|修改简报台账|C|runtime-bridge，2500/500 token|版本与来源校验|409、重放|BunnySpaceView|双端同步整理|
|16|预览治理|C/H|spaces/governance/preview|版本和 operationId|governance 图、HTTP|BunnySpaceView|五类断电、跨进程|
|17|撤销交付|H|artifacts、目录边界|快照与读态 CAS|200/409、410|BunnySpaceView|外部授权链接|
|18|设置定时|H|cron/jobs，时区开关|任务记录、唤醒队列|HTTP 创建|BunnyOperations|离线补跑、原 IM、记忆|
|19|断线升级|H|handleEventsWs，4096 环|旧 epoch 拒绝|4097 事件、热更新测试|MaxminiClient|旧库升级回滚|
|20|安装配对|H|stage-host、屏幕代理|重启身份稳定|pairing 图、离线包|PairingLink|干净安装、LAN/中继、语音键盘及系统能力|

## 来源、许可及生产调用

- adapted-port · MIT (Copyright (c) 2025 Mario Zechner) · third_party/pi-mono/packages/ai/src/utils/event-stream.ts → packages/maxmini-host/src/vendor-upstream/minimax-code/event-stream.ts；packages/maxmini-host/src/agent/llm-stream-adapter.ts
- adapted-port · MIT (Copyright (c) 2025 Mario Zechner) · third_party/pi-mono/packages/agent/src/types.ts → packages/maxmini-host/src/vendor-upstream/minimax-code/pi-agent-types.ts；packages/maxmini-host/src/agent/live-harness-runtime.ts
- adapted-port · MIT (Copyright (c) 2025 Mario Zechner) · third_party/pi-mono/packages/agent/src/agent-loop.ts → packages/maxmini-host/src/vendor-upstream/minimax-code/pi-agent-loop.ts；packages/maxmini-host/src/agent/live-harness-runtime.ts
- adapted-port · MIT (Copyright (c) 2026 MiniMax Code) · packages/agent-tools/src/send-to-user/index.ts + packages/harness/src/agent-host/runner/output/send-to-user-display-projection.ts → packages/maxmini-host/src/vendor-upstream/minimax-code/send-to-user-contract.ts；packages/maxmini-host/src/agent/live-harness-runtime.ts
- independent-implementation · MIT · packages/tui/src/runtime/embedded-host.ts + packages/local-runtime-v2/src/runtime.ts + packages/harness/src/engine/create-harness.ts → packages/maxmini-host/src/runtime/local-runtime-host-v2.ts；packages/maxmini-host/src/index.ts:startHostDaemon
- independent-implementation · MIT · packages/local-runtime-v2/src/service/assignment/{orchestration,verdict,state} → packages/maxmini-host/src/bunny/bunny-orchestrator.ts；packages/maxmini-host/src/runtime/local-runtime-host-v2.ts + packages/maxmini-host/src/agent/live-harness-runtime.ts
- independent-implementation · MIT · packages/local-runtime-v2/src/service/assignment/orchestration/execution-location.ts → packages/maxmini-host/src/runtime/worktree-service.ts；packages/maxmini-host/src/agent/live-harness-runtime.ts:dispatchAsyncAssignment
- independent-implementation · MIT · packages/local-runtime/src/cron → packages/maxmini-host/src/runtime/cron-scheduler.ts；packages/maxmini-host/src/runtime/local-runtime-host-v2.ts
- independent-implementation · MIT · packages/agent-modules/background-task + packages/local-runtime-v2/src/service/turn-system/execution/subagent-concurrency-admission.ts → packages/maxmini-host/src/runtime/background-subagent.ts；packages/maxmini-host/src/agent/bunny-tools.ts:task_manage
- independent-implementation · MIT · packages/harness/src/agent-host/{history,compaction} + packages/local-runtime-v2/src/service/working-state/working-state.service.ts → packages/maxmini-host/src/runtime/history-compaction.ts；packages/maxmini-host/src/agent/live-harness-runtime.ts
- independent-implementation · MIT (Copyright (c) 2026 yetone) · yetone/magpie (MIT) provider/model sheet + group failover routing → packages/maxmini-host/src/models/model-catalog-service.ts；packages/maxmini-host/src/runtime/local-runtime-host-v2.ts + packages/maxmini-host/src/http-ws-router.ts
- direct-port · MIT (Copyright (c) 2026 MiniMax Code) · packages/harness/src/engine/kernel/in-flight-calls.ts → packages/maxmini-host/src/vendor-upstream/minimax-code/in-flight-calls.ts；packages/maxmini-host/src/agent/live-harness-runtime.ts:dispatchUserTurn, close
- adapted-port · MIT (Copyright (c) 2026 MiniMax Code) · packages/local-runtime-v2/src/service/session-system/files/library/space-context.ts → packages/maxmini-host/src/governance/space-context.ts；packages/maxmini-host/src/runtime-bridge.ts + packages/maxmini-host/src/governance/spaces.ts
- adapted-port · MIT (Copyright (c) 2026 MiniMax Code) · packages/local-runtime-v2/src/service/working-state/render.ts + packages/agent-modules/context-manager/src/count-tokens-body.ts → packages/maxmini-host/src/governance/ledger-render.ts；packages/maxmini-host/src/governance/ledger.ts + packages/maxmini-host/src/runtime/history-compaction.ts
- adapted-port · MIT (Copyright (c) 2026 MiniMax Code) · packages/local-runtime-v2/src/service/assignment/{state/origin-routing.ts,verdict/review-give-up.ts,closed-task-background.service.ts} → packages/maxmini-host/src/bunny/assignment-rules.ts；packages/maxmini-host/src/bunny/bunny-orchestrator.ts
- cross-language-port · MIT (Copyright (c) 2026 yetone) · internal/catalog/catalog.go:3367-3414 → packages/maxmini-host/src/vendor-upstream/magpie/effort.ts；packages/maxmini-host/src/agent/decision-model-service.ts:clampEffort; magpie/magpie-bridge.ts:probe; models/model-catalog-service.ts:fetchProviderModels

## .ui-audit-v3/windows/final/ · 1184×791 · SHA256

```text
approval.png B126E38AE3C97E6BD246AA011A878D08A704EDCE407823B29060F69791595C97
assist.png A1EB36A8E9AC0F165D65086E5A27F26AEC36262AB5F50494B1580B9AA1452AE3
chat.png 82D8692766085F5E289E7221833010CDE2F0CDF5ADAE581AAEBFC7A2DE0A0729
governance.png 4B0593D02000A97678CCAE18988D2BB5C66CC8E00840157307C33D65DE63C9D8
models.png 94343178EDEAEB8B88CD5357B2DECD596A16C8EAE2DC2D3AFB36B81B65B5F2BA
pairing.png BF3396739C1BB91C036C63BAFA6996CCC5D07F3473D12386AE5DB704A3D682DC
picker.png 4B67EB5F89926822104C3ADA1E5D5F73F56FA0EDE7193AEA21BCF5B65E3E8B28
questionnaire.png 642BFF3124C13C04CBC6AC6731C805E17CF174B242803A6E0B796CD346E331E5
settings.png 1D4C74F9AA2951BAA1903E7B440E5B4863575C561A0B62C8E42809338CEE86A9
task.png 3466D09662238901F04867CB4B78F00551397BCC0E2FE541B6B188C9BF542A8E
update.png 62A552C1E27BD1D14A23512998ECE8A6A7FD7DE1990FD710F8D66FA437035906
usage-light.png 634FECDAD2CE8FC26AEF31D3FD5DA82C1F2E0DF0334C2945A190E0B48A911E60
usage.png AEA2A08D58A3469A7BEA1EF467D8AFDF37B30C888F027A0D691735CDBDE90849
workbench.png C3F70A400F75CB1C50BE86BD92FF922B4F6ECA07FBF179CF0B856B218D0EAD7D
```

## 本地用例定位（packages/maxmini-host/test）

- .\v3-magpie-preservation.test.ts:26 — test('05: Magpie object levels stay selectable and control the wire effort',async t=>{
- .\v3-magpie-preservation.test.ts:36 — test('05: sync preserves opt-outs, marks removed choices and keeps the last good offline catalog',async t=>{
- .\v3-magpie-preservation.test.ts:55 — test('04: discovery never overwrites an explicit keyless local endpoint',async t=>{
- .\v3-magpie-preservation.test.ts:64 — test('13: model availability alone never grants a search binding, even with force', async t => {
- .\v3-magpie-preservation.test.ts:75 — test('13: bind only the dedicated Magpie web_search schema, no calls or inherited headers', async t => {
- .\v3-model-path.test.ts:60 — bridge only reads metadata, anonymizes distinct accounts, ignores unsafe ids and clears stale status
- .\v3-model-path.test.ts:80 — unsafe endpoints, reserved bridge auth, invalid env, missing credentials and unavailable models fail closed
- .\v3-model-path.test.ts:99 — primary, subtask, utility Responses and Decision Gemini use separate models and channel credentials
- .\v3-model-path.test.ts:132 — nested groups expand enabled members only, clamp per model, preserve auto and reject cycles
- .\v3-model-path.test.ts:151 — advertised binary and explicitly empty effort tables take precedence over family guesses
- .\v3-model-path.test.ts:157 — JSON and SSE usage normalize cache and reasoning without double counting across four protocols
- .\v3-model-path.test.ts:180 — gateway errors stay retryable without exposing response bytes or manufacturing successful empty replies
- .\v3-background-recovery.test.ts:30 — append retries remain duplicates after the subagent consumes the input
- .\v3-background-recovery.test.ts:45 — a small token budget aborts immediately and late output cannot change the result
- .\v3-background-recovery.test.ts:75 — owner checks cover list, query, read, append and stop, including duplicate IDs
- .\v3-background-recovery.test.ts:98 — incremental reads span chunks and preserve explicit offsets and snapshots
- .\v3-background-recovery.test.ts:118 — step, summary and invalid budgets cannot bypass limits or publish twice
- .\v3-background-recovery.test.ts:141 — explicit stop and disposal settle even if the runner does not acknowledge abort
- .\v3-background-recovery.test.ts:172 — command output, owner and concurrency use the bg namespace independently
- .\v3-background-recovery.test.ts:188 — a command spawn error followed by close publishes a single terminal record
- .\v3-background-recovery.test.ts:198 — commands enforce output and time budgets even if close arrives later
- .\v3-background-recovery.test.ts:212 — restart interrupts active tasks once and preserves offsets, usage, append receipts and completed results
- .\v3-background-recovery.test.ts:257 — a process exit without dispose preserves progress and does not invoke the runner again
- .\v3-background-recovery.test.ts:290 — an abort listener can dispose the manager without losing the terminal checkpoint
- .\v3-governance.test.ts:28 — 15: numeric revisions cannot overwrite an external edit after restart
- .\v3-governance.test.ts:42 — 15: parsed summary alone drives CAS; stale sections, tidy and size boundaries
- .\v3-governance.test.ts:67 — 16: split, migrate, merge, restore and stale writers keep one session link
- .\v3-governance.test.ts:132 — 02: allowAlways matches exact session and command only; expiration denies a waiting call
- .\v3-governance.test.ts:146 — 02: approval batch is atomic, scoped and terminal across restart
- .\v3-governance.test.ts:165 — 03: questionnaire owner, answer validation and once-only task event survive restart
- .\v3-governance.test.ts:187 — 15: compaction replay, provenance, rollback, expiry and tiered budget
- .\v3-magpie-models-bunny-alignment.test.ts:74 — Magpie Model Catalog: quotas.json email sanitization, os-vault masking, DFS cycle rejection, 429 failover, and role/session switching
- .\v3-magpie-models-bunny-alignment.test.ts:226 — Bunny Alignment Scenarios 01-03: P1 cross-session approval isolation + atomic CAS, P2 strict multi-step questionnaire validation, Workbench projection
- .\v3-magpie-models-bunny-alignment.test.ts:335 — Bunny Alignment Scenarios 06-17: durable history reload, 21-task FIFO queue, VerdictGate, stall, steering, SHA-256 context conflict, governance, cron & memory
- .\v3-history-recovery.test.ts:46 — 06: retry after a crash between the compaction record and history commit reuses the same batch
- .\v3-history-recovery.test.ts:60 — 06: a user quoting a summary header still contributes to coverage and the digest
- .\v3-history-recovery.test.ts:69 — 15: a large question cannot push a more important constraint out of the ledger
- .\v3-history-recovery.test.ts:91 — 06: stable prefix coverage across restart, duplicate checkpoints and another compaction
- .\v3-history-recovery.test.ts:123 — 06: same timestamps do not authorize a changed prefix, short fork, or cross-session summary
- .\v3-history-recovery.test.ts:140 — 06: remove orphan, invalid and partial rounds before execution, preserving all complete parallel pairs
- .\v3-history-recovery.test.ts:157 — 06: the cut falls on a user boundary and preserves attachments without embedding their bytes in the digest
- .\v3-history-recovery.test.ts:173 — 15: only linked display rows inside the new range can source a ledger delta, replayed once
- .\v3-history-recovery.test.ts:192 — 15: seven-day cutoff, full 2500-token budget, and 500-token global-only task excerpt
- .\v3-history-recovery.test.ts:212 — 06: only an exact legacy checkpoint is migrated and the next digest never nests prior headers
- .\v3-history-recovery.test.ts:232 — 15: execution reads exclude the archived ledger so the caller can inject current constraints once
- .\v3-history-recovery.test.ts:245 — 06: raw replay and a fresh compact in one pass account for all removed rows
- .\v3-history-recovery.test.ts:255 — 15: exact budgets fit and the next CJK token exceeds the limit
- .\v3-cold-start.test.ts:10 — 03/04/12/18/19: V2 single owner, CLI identity, answer after restart and idempotent wake
- .\v3-background-host.test.ts:133 — 12/13/19: exit after durable finish, before notification; start unconfigured, deliver both results once after binding
- .\v3-background-host.test.ts:179 — 12/13/19: a 503 before any output is not delivery; restart retries the owner wake, never the child
- .\v3-background-host.test.ts:213 — 06/15: restart repairs history before the first request and projects only today's bounded ledger
- .\v3-background-host.test.ts:245 — 06: fork rejects unknown boundaries and preserves complete tool pairs only through the chosen display answer
- .\v3-background-host.test.ts:277 — 06/15: compressed source IDs survive restart and a fork through an attachment excludes later data
- .\v3-background-host.test.ts:312 — 19: reconnect beyond 4096 events requires a snapshot; continue from that cursor and reject a stale epoch
- .\v3-background-host.test.ts:337 — 09/12: report 503 before output must stay pending, retry on restart without rerunning the worker
- .\v3-background-host.test.ts:360 — 12: unconfigured background notification cannot hide interactive setup guidance
- .\v3-background-host.test.ts:371 — 12: seven wake sources arriving together keep provenance and exactly one durable consumption each
- .\v3-background-host.test.ts:387 — 09/12: empty HTTP 200 report response before output must stay pending, retry on restart without rerunning the worker
- .\v3-extension-policy.test.ts:62 — P1 fingerprints cover quoted whitespace, write contents, parameters and workspace
- .\v3-extension-policy.test.ts:71 — P1 simultaneous requests and duplicate calls only release the approved action
- .\v3-extension-policy.test.ts:95 — P1 synchronous replies, scoped session grants, revocation and stale input
- .\v3-extension-policy.test.ts:157 — H7 stdio handles cannot resurrect after disable/re-enable, reload, disconnect or disposal
- .\v3-extension-policy.test.ts:184 — H6 scoped discovery, collisions, schema and destructive MCP risk
- .\v3-extension-policy.test.ts:211 — H7 dynamic skill, server and Hook switches apply immediately and survive reload
- .\v3-extension-policy.test.ts:243 — P1 PermissionRequest allow never waives high risk, exit 2 denies and disable cancels pending grants
- .\v3-isolation-runtime.test.ts:40 — 18: restart coalesces missed slots using the original time zone, not the legacy one-minute placeholder
- .\v3-isolation-runtime.test.ts:55 — 18: a cancelled reminder in an earlier tick snapshot is never recreated or woken
- .\v3-isolation-runtime.test.ts:69 — 14: an exclusive path survives restart and excludes nested paths and duplicate task IDs
- .\v3-isolation-runtime.test.ts:106 — 14: dirty cleanup retains allocation, source edits and isolated subdirectory diff
- .\v3-isolation-runtime.test.ts:130 — 14: a failed switch rolls back only the new checkout; non-Git and escaped paths are rejected
- .\v3-isolation-runtime.test.ts:145 — 18: unconfirmed destinations fail closed, failed reminders remain consumed and history survives deletion
- .\v3-isolation-runtime.test.ts:165 — 18: manual requests deduplicate across restart, preserve original address and obey pause
- .\v3-isolation-runtime.test.ts:186 — 18: calendar skips missing spring hours and supports sparse annual schedules
- .\v3-governance-http.test.ts:48 — 16 HTTP: preview and malformed governance never mutate, split moves only selected sessions
- .\v3-governance-http.test.ts:89 — 15 HTTP: preserve CAS conflict shape, truncation and read-only session guard
- .\v3-governance-http.test.ts:112 — 02/03 HTTP: atomic version and owner checks on permission reply, questionnaire reply and dismissal
- .\v3-governance-http.test.ts:145 — 10 HTTP: retry and claim use dispatch identity, only a claimed pass can conclude
- .\v3-governance-http.test.ts:178 — 08 HTTP: append rejects wrong owner and duplicate request does not create another generation
- .\v3-governance-http.test.ts:194 — 17 HTTP: preview and download share scope, version, role, revocation and read revision
- .\v3-magpie-usage-decision.test.ts:140 — V3 Magpie read-only bridge discovers gateway, binds models/MCP, and strips emails/secrets from quota pools
- .\v3-magpie-usage-decision.test.ts:214 — V3 DecisionModelService clamping, 3-tier auto decision, heuristic fallback, and 4-protocol effort injection
- .\v3-magpie-usage-decision.test.ts:323 — V3 End-to-End Host Server: zero presets, Magpie probe, effort_decided + thinking_delta + usage_events + terminal/exec
- .\v3-attachments-sessions.test.ts:71 — V3 attachment upload sanitizes filename, persists in isolated dir, and passes multimodal image + text to LLM
- .\v3-attachments-sessions.test.ts:168 — V3 multi-session endpoints create, list, and delete non-primary sessions while protecting primary
- .\v3-orchestration.test.ts:43 — 10: a child cannot close its own assignment even with a structured pass
- .\v3-orchestration.test.ts:51 — 07: a duplicate request after restart does not replay a completed side effect
- .\v3-orchestration.test.ts:66 — 07: slot released for a question, re-admitted FIFO, crash fails started work and only runs queued input
- .\v3-orchestration.test.ts:89 — 08: preemption waits for old runner, next_turn keeps input and generation, cancellation is final
- .\v3-orchestration.test.ts:118 — 09: source, async questions, background deferral, archive, channel, six attempts and durable manual resend
- .\v3-orchestration.test.ts:146 — 10: fresh claim required, partial never passes, rework invalidates old review
- .\v3-orchestration.test.ts:176 — 10: ordinary review retries twice, manual retry and user stop persist; only automatic may reopen
- .\v3-orchestration.test.ts:202 — 11: exact idle boundary, tool errors, real work exemption, exceptional release, stale view
- .\v3-turn-integrity.test.ts:51 — test('06: failed final write rolls back the compressed prefix, assistant row and archive together',async t=>{
- .\v3-turn-integrity.test.ts:70 — test('04: cancellation is scoped to one running turn, stale requests never abort its successor',async t=>{
