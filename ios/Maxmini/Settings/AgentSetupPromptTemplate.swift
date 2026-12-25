import Foundation

/// Canonical AI Agent One-Click Setup Prompt (kept in sync with docs/AGENT_SETUP_PROMPT.md).
/// Designed for Claude Code, Codex, Cursor, MiniMax Code, Gemini CLI, and other desktop AI agents.
enum AgentSetupPromptTemplate {
    static let version = "2.5"

    static let canonicalPrompt: String = """
请帮我在当前电脑上全自动、幂等地安装并启动 Sunny 宿主机服务（包名 maxmini-host），然后输出给 iPhone Sunny App 配对用的二维码与 6 位磁吸短码。请严格遵循以下步骤与安全边界：

【一、安全与隔离红线（必须严格遵守）】
1. 仅在独立工作目录（例如 ~/maxmini 或当前仓库）与独立宿主机数据目录（默认 ~/.maxmini-host）操作；严禁读取、修改、移动或删除 ~/.minimax 或其他与 Sunny 宿主机无关的项目文件。
2. 严禁读取、打印、日志输出或向配置文件写入任何明文 API Key / Token / 密钥。工具模型等配置仅允许写入环境变量名（例如 MAXMINI_UTILITY_API_KEY），绝不写入真实密钥值。
3. 全程使用非交互命令与 --json 输出解析结果，避免卡在交互确认提示上。

【二、自动环境检测与安装】
1. 先检测当前操作系统（Windows PowerShell / macOS / Linux），并检查 node (>= 22)、git 与 pnpm 是否可用。
   - 若缺少 pnpm，使用 `corepack enable && corepack prepare pnpm@latest --activate` 或 `npm install -g pnpm`。
2. 若当前目录不是 Sunny 宿主机仓库（BeiZi6/maxmini），则克隆或更新到 `~/maxmini`：
   `git clone https://github.com/BeiZi6/maxmini.git ~/maxmini`（若目录已存在则执行 `git pull --ff-only`）。
3. 在仓库根目录执行依赖安装与编译：
   `pnpm install && pnpm --filter @maxmini/host run build`

【三、幂等初始化与环境自检】
1. 执行幂等初始化（重复运行安全，会保留已有设备配对密钥）：
   `pnpm --filter @maxmini/host exec node dist/packages/maxmini-host/src/cli.js setup --non-interactive --json`
2. 执行诊断自检并阅读 JSON 结果中的 checks：
   `pnpm --filter @maxmini/host exec node dist/packages/maxmini-host/src/cli.js doctor --json`
   - 若发现默认端口 18788 被占用，请使用 `config set port 18798 --json` 切换到空闲端口并重跑 `doctor --json`。
   - 若存在防火墙提醒（例如 Windows Defender 局域网入站），请把具体提示告知我，不要在未经我允许的情况下静默关闭防火墙。

【四、启动宿主机并生成配对二维码与 6 位磁吸短码】
1. 在后台启动宿主机监听（允许局域网发现 `_maxmini._tcp` 与本机回环）：
   `pnpm --filter @maxmini/host exec node dist/packages/maxmini-host/src/cli.js start --host 0.0.0.0`
2. 生成配对信息（包含深链、终端 ASCII 二维码与 6 位磁吸短码）：
   `pnpm --filter @maxmini/host exec node dist/packages/maxmini-host/src/cli.js pair --qr --json`
3. 向我清晰展示以下 4 项结果，以便我在 iPhone Sunny App 中一键完成「双星引力对接」：
   - 终端 ASCII 二维码（直接原样放进等宽代码块）
   - 6 位磁吸短码（格式 XXX-XXX）与有效期
   - 局域网直连地址（例如 http://<LAN-IP>:18788）
   - `maxmini://connect?...` 配对深链（提醒我妥善保管，勿公开分享）
"""
}
