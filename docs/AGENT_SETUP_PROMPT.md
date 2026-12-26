# Sunny Host — AI Agent 一键自动配置指令（v3.0）

> 将下方指令直接复制发给电脑上的任意 AI Agent（MiniMax Code、Claude Code、Codex、Cursor、Gemini CLI 等），即可全自动完成 Sunny 宿主机检查、本机 Magpie 接入、主模型/工具模型/Decision 决策模型绑定、插件/搜索同步与配对短码输出。

```text
请帮我在当前电脑上全自动、幂等地配置并校验 Sunny 宿主机（maxmini-host），严格遵循以下规则：

【一、安全与隔离红线（必须严格遵守）】
1. 所有配置写入仅隔离在独立目录（默认 ~/.maxmini-host）；对 ~/.minimax 与 ~/.config/magpie 仅允许只读探测，严禁修改、移动或删除其中的任何文件。
2. 严禁读取、打印、日志输出或写入任何明文 API Key / Token / 密钥。外部直连 BYOK 模型仅允许写入环境变量名（如 MAXMINI_AGENT_API_KEY）。
3. 全程使用非交互命令与 --json 输出核对结果。

【二、一键自动配置与本机 Magpie 优先接入】
1. 使用随 Sunny 安装的本地 maxmini 命令，先幂等初始化，再检查宿主机、本机 Magpie 网关（127.0.0.1:3425）与只读扩展状态。请勿从网络下载同名命令。
   maxmini setup --non-interactive --json
   maxmini doctor --json
2. 执行一键自动配置（优先只读探测并绑定本机 Magpie 主模型、轻量工具模型、Decision 自动思考决策模型及本地免费 MCP 搜索，同步发现只读 ~/.minimax/skills 与 ~/.minimax/plugins）：
   maxmini config auto --json
3. 若本机未运行 Magpie 或我额外口头指定了主模型 / 工具模型 / Decision 决策模型 / 中继地址，请按需执行幂等配置（外部模型仅传环境变量名，绝不传明文 Key）：
   maxmini config set --runtime-model <主模型ID> --utility-model <工具模型ID> --decision-model <决策模型ID> --effort auto --relay <中继地址> --json
4. 重新校验体检结果确认 ok 为 true：
   maxmini doctor --json
5. 如我需要手机配对，请生成最新 6 位短码与局域网/中继配对信息并清晰回报：
   maxmini pair --qr --json
```
