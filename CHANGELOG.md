# 更新日志

## 2.6.2

### 修复

- **Windows 上找不到 Antigravity CLI**：Antigravity CLI 在 Windows 上安装到 `%LOCALAPPDATA%\agy\bin`，安装程序把它加入用户 `PATH`，但已经在运行的 SillyTavern 看不到新的 `PATH`，登录行一直显示“安装 Antigravity CLI”。现在 OMTP 在 Windows 上会额外查找 `%LOCALAPPDATA%\agy\bin`、`%USERPROFILE%\.local\bin`（Claude Code 原生安装）、`%APPDATA%\npm` 和 WinGet 链接目录，`PATH` 中带引号的目录也能识别。注意 Antigravity 桌面应用不提供 `agy`，需要另外安装 Antigravity CLI。更新时需要同时更新服务端插件（重新复制 `server-plugin` 到 `plugins/omtp` 并重启 SillyTavern）。

## 2.6.1

### 修复

- **用量页不显示走官方命令行工具的服务商**：Claude 订阅（走 Claude Code）和 Antigravity CLI 没有 OMTP 保存的凭据，用量页直接跳过了它们。现在由工具自己读取额度：Claude Code 运行 `claude -p /usage`（本地命令，不调用模型），显示当前会话与本周用量及重置时间；Antigravity CLI 运行 `agy usage --json`，显示各模型组的周度与 5 小时额度。
- 额度读取与其他服务商一样缓存 60 秒；工具未安装时该行显示未安装，工具报错时显示工具的输出。更新时需要同时更新扩展和服务端插件（重新复制 `server-plugin` 到 `plugins/omtp` 并重启 SillyTavern），否则用量页仍是旧行为。

## 2.6.0

### 变更

- **Google Antigravity 只能通过官方 Antigravity CLI 使用**：Google 的 [Antigravity 服务条款](https://antigravity.google/terms) 第 6 条禁止在官方程序之外使用 Antigravity 的 OAuth 令牌，只允许以无头模式、ACP 等方式调用未经修改的 Antigravity 程序。原来的 **Google Antigravity** 服务商（直连 Cloud Code Assist、OAuth 登录、项目引导、额度查询）已删除，改为 **Antigravity CLI** 服务商，通过运行 SillyTavern 的机器上的 `agy` 调用，没有直连 OAuth 开关。`agy` 需要自行安装：找不到时登录行会显示 **安装 Antigravity CLI** 链接，网关的错误信息也会给出安装地址。**升级后会删除已保存的 Google Antigravity 与 Gemini CLI 登录凭据**；使用这两个服务商模型的连接配置需要改选 Antigravity CLI 的模型。
- **移除 Gemini CLI 服务商**：Google 已在 2026 年 6 月停止 Gemini CLI 对个人账号的服务，OMP 也已移除该服务商。企业或 API 密钥用户请用 **Google** 服务商填写 Google AI Studio 的 API 密钥。
- **Antigravity CLI 改走官方 ACP 接口，同一段聊天只发送新消息**：OMTP 不再每次请求启动一次 `agy`，而是常驻运行 `agy acp`（Google 为第三方界面提供的接口），系统提示词通过 agy 的会话选项追加。聊天只是往后追加消息时沿用 agy 里的会话，只发送新的用户消息，响应更快、更容易命中提示词缓存；重新生成、滑动换回复、编辑历史、系统提示词变化或续写时新开会话并发送整段对话。推理强度映射到 agy 的思考等级，`agy models` 中按思考等级拆开的模型合并为一个。现在支持内嵌图片。
- **目录更新到 OMP 最新版**：共 116 个服务商、6170 个模型。新增 Antigravity CLI、Kimi Code（Global）、Chutes、Refuseless、Verda、ArkaneCloud、Bifrost（本地网关，默认 `http://localhost:8080/v1`）、Modal，以及 Anthropic 一年期令牌登录（存入 Anthropic）。Kiro（私有协议）、Liquid AI 与 Nace（评测用接口）只列出，不能调用。
- **性格评分更新**：AA-PersonalityBench 2026-12-05 数据，覆盖 80 个模型（原 43 个）。AA 只按推理强度分别评测的模型（如 Grok 4.6 xhigh、Claude Opus 4.6 adaptive）取最强的一档；目录中的预览版模型（如 ERNIE 5.5 Flash Preview）在 AA 只有正式版数据时使用正式版评分。

### 修复

- **无法填写 Anthropic API 密钥**：Anthropic 登录行只有登录按钮（走 Claude Code 时连登录按钮也没有），没有密钥输入框。现在始终可以填写普通 API 密钥，保存后直接调用 Anthropic API；**登录** 按钮只在打开直连 OAuth 开关后显示。

## 2.5.1

### 修复

- **SillyTavern 能直连的服务商，OMTP 登录却超时**：OMTP 不经代理时用的是 Node 内置的 `fetch`，SillyTavern 调用模型用的是 Node 的 `http`/`https` 模块，两者的网络路径不同，`config.yaml` 的 `requestProxy` 也只对后者生效，因此出现酒馆能用、OMTP 换取令牌却 `UND_ERR_CONNECT_TIMEOUT` 的情况。现在 OMTP 不经代理的请求也用 `http`/`https` 模块发送，与 SillyTavern 走同一条路径。连接 OMTP 代理时不再经过 SillyTavern 的全局代理或私有地址过滤。
- **登录失败时看不出是否走了代理**：请求未经代理且失败时，错误信息现在会注明“no proxy”及原因（没有检测到系统代理、系统代理为 PAC 模式、无法读取系统代理设置、已在设置中关闭），不再只有 `fetch failed (UND_ERR_CONNECT_TIMEOUT …)`。
- **Windows 上系统代理偶尔失效**：读取注册表的 `reg.exe` 超过 1.5 秒（常见于杀毒软件扫描新进程时）会被终止，结果被当作“没有代理”并覆盖之前读到的代理。现在只查询一次注册表、最多等 5 秒，读取失败时沿用上一次的结果。
- **系统代理为 PAC 模式时没有提示**：v2rayN、Clash、Shadowsocks 的 PAC 模式只设置自动配置脚本，OMTP 无法使用。“网络代理”现在会显示脚本地址并提示切换到普通系统代理或手动填写；读取系统代理失败时也会单独说明。
- **官方命令行工具不走代理**：通过 `claude`、`gemini`、`agy` 调用的服务商此前只继承 SillyTavern 进程的环境变量，读不到系统代理和“网络代理”中的设置。现在会把当前生效的 HTTP 代理传给工具。

## 2.5.0

### 变更

- **Claude、Gemini CLI、Antigravity 订阅默认改走官方命令行工具**：Google 禁止第三方应用使用 Gemini CLI / Antigravity 的登录凭据并已因此封号，Anthropic 不允许第三方应用用 Claude 账号登录或冒充 Claude Code。这三个服务商现在默认通过运行 SillyTavern 的机器上的 `claude`、`gemini`、`agy` 调用，登录由这些工具完成，OMTP 不再读取订阅凭据。工具中的内置工具、项目记忆、插件和 MCP 都会关闭，聊天的系统提示词替换工具自带的提示词；温度等采样参数无法生效，Gemini CLI 和 Antigravity CLI 只接受文本。工具不在 `PATH` 中时，可以用 `OMTP_CLAUDE_PATH`、`OMTP_GEMINI_PATH`、`OMTP_AGY_PATH` 指定路径。
- **原来的直连 OAuth 方式改为开关**：登录行新增 **改用原来的直连 OAuth 登录（不推荐）**，默认关闭，打开后显示封号风险警告。**升级后，已经用 OAuth 登录的这三个服务商会切换到官方工具**，需要安装并登录对应工具，或者打开此开关。已保存的 OAuth 登录不会被删除，可以用 **删除已保存的 OAuth 登录** 清除。Anthropic 的普通 API 密钥不受影响。

### 修复

- **服务端插件未更新时没有任何提示**：更新扩展不会更新 `plugins/omtp`，复制后也要重启 SillyTavern 才会加载，此前两边版本不一致时界面照常显示，新功能只报 "Not found"（如 2.4.0 的网络代理设置无法保存、测试连接失败）。现在设置顶部和启动时的提示会给出两边的版本和更新方法；服务端插件不支持代理设置时，该分组变为不可用并说明原因。

## 2.4.0

### 新增

- **网络代理设置**：扩展设置新增“网络代理”分组，可选“使用系统代理（自动）”、“手动填写”（`http://`、`https://`、`socks5://`）或“不使用代理”，保存后立即生效，并显示当前实际生效的代理及其来源。读不到系统代理的环境（Windows 的 PAC 模式、KDE、Docker、Termux）可以手动填写。
- **测试连接**：分别经当前代理和直连访问 Google、Anthropic、OpenAI、GitHub 的登录站点，列出每一路的状态码、耗时或错误，并说明问题出在“没有代理”“代理连不上”还是“代理连不到目标站点”。

### 修复

- **打开系统代理后第一次登录仍然失败**：系统代理的读取结果过期后，下一个请求仍按旧结果直连，登录时换取令牌的请求往往正好是这一个。现在该请求会等待重新读取完成。
- **代理地址写法**：带引号的环境变量（cmd 中 `set HTTPS_PROXY="http://…"`）和首尾有空格的地址此前被当成无效代理；IPv6 地址的代理（`http://[::1]:7890`）此前无法连接。
- **错误信息**：令牌刷新日志、网关错误和密钥校验此前只显示 `fetch failed`，现在带上底层原因（如 `UND_ERR_CONNECT_TIMEOUT`）和代理的失败原因。登录因网络失败时，面板会提示到“网络代理”中测试并设置。

## 2.3.0

### 新增

- **火山方舟 Coding Plan / Agent Plan**：新增两个服务商（`/api/coding/v3`、`/api/plan/v3`），内置官方文档列出的模型和 `ark-code-latest`。方舟规定套餐只能在 AI 编程 / Agent 工具中使用，在 SillyTavern 中使用可能导致订阅停用或封号；登录行上会显示这条警告。
- **只发送 max_tokens 开关**：上面两个服务商的登录行新增此开关，默认开启。请求同时带 `max_tokens` 和 `max_completion_tokens` 时（如 MVU 额外模型解析），网关去掉 `max_completion_tokens`，避免方舟返回 400 "cannot be set at the same time"。其他服务商的请求不受影响。

### 修复

- **原生路由识别不到 SillyTavern 已保存的密钥**：SillyTavern 1.19 下凭据探测全部失效，原生模型被标为“无凭据”或改走网关。现直接读取 SillyTavern 的密钥状态。
- **订阅登录过期后无法续期**：此前只有 Claude 订阅和两个 Google 登录会自动刷新令牌，ChatGPT Plus/Pro、Kimi Code、GitLab Duo、Factory 等过期后只能重新登录。现按各服务商的登录策略统一刷新；刷新失败时网关直接返回 401 并给出原因，不再带着过期令牌请求上游。
- **密钥外泄风险**：
  - 刷新或导入的目录不再能把形如 `127.xxx.域名` 的地址当作本机地址，借此把 SillyTavern 中保存的密钥发往外部。
  - 修改服务商的接口地址（换到其他域名）后，旧密钥会被清除，需重新填写；SillyTavern 中保存的密钥和环境变量密钥只发往目录登记的原始域名。
- **TauriTavern 伴随程序**：收到 `GET //` 一类请求时整个进程崩溃，现返回 400。
- **Claude 思考模式**：开启推理后 `max_tokens` 可能超过模型输出上限，导致 Anthropic 返回 400；现按模型上限截断。
- **用量统计**：OpenAI 兼容服务商的流式对话此前不计用量，现请求上游返回用量（不支持时自动去掉该参数重试）。转译型服务商的流式响应带上真实模型名。
- **代理**：代理隧道内 TLS 握手卡住时请求不再永久挂起；读取系统代理不再阻塞服务器。
- **xAI Grok OAuth**：该登录依赖 OMTP 未内置的服务商脚本，现标为不可登录，不再在授权后才失败。
- **界面**：
  - 模型中心里角色绑定状态始终显示“未绑定”。
  - `/switch` 选择器中用输入法确认候选词时按 Enter 会直接切换模型。
  - 禁用扩展后 `/switch` 选择器和登录轮询仍在运行。
  - Connection Profiles 视图内搜索始终无结果。
  - 剩余的英文提示改为可翻译。
- 管理请求增加超时，伴随程序不可达时不再卡住模型切换和面板加载。

### 变更

- 需要 Node.js 18.17 或更高版本。
- 网关先校验令牌再读取请求体；统计面板只接受本机地址访问。
- 大型服务商（如 OpenRouter）的模型列表分批渲染，搜索与切换更快。
- 发布包不再包含 `tests/`、`docs/`、`tools/` 等开发文件，目录文件以压缩格式打包。

## 2.2.1

### 新增

- **Gemini 4 Hydrogen**（Google Antigravity）：在线模型列表把 `gemini-4-hydrogen-low/medium/high/xhigh` 合并为一个 `gemini-4-hydrogen`，模型详情列出这四档；推理强度 **max** 对应 `xhigh`，其余按同名档位发送，未指定时用 `low`。Antigravity 的其他分档模型（如 Claude、GPT-OSS）也改为按在线列表中实际存在的档位发送。

### 变更

- 性格数据更新为 AA-PersonalityBench 2026-11-12 的结果（43 个模型，新增 Claude Fable 5.2）。

## 2.2.0

### 新增

- **手机版适配**：窄屏（不超过 760px）上面板铺满屏幕，服务商改为横向滑动的一行，点击模型后详情覆盖在列表上并提供 **返回列表**；触屏上长按快捷槽位可清空；打开面板不再自动弹出键盘；输入框字号不小于 16px，避免 iOS 聚焦时页面放大；`/switch` 选择器移到屏幕顶部，不被键盘遮挡；顶栏放不下的 token 徽章在窄屏上隐藏。
- **TauriTavern 支持**：
  - **伴随服务**：TauriTavern 无法运行服务端插件，改用 `node server-plugin/standalone.mjs` 在 SillyTavern 之外运行服务端插件的全部功能（网关、登录、用量与统计、目录刷新、OMP 导入）。在 TauriTavern 的 OMTP 设置 **伴随服务（TauriTavern）** 中填写它打印的地址和令牌即可使用；用 `--host 0.0.0.0` 启动可供局域网内的手机使用，`--data SillyTavern/data` 可与 SillyTavern 共用密钥。用法见 README 的 TauriTavern 一节。
  - 未连接伴随服务时只能使用原生模型，网关状态显示“无网关”并说明如何启动伴随服务；伴随服务连不上时提示检查地址与令牌。
  - OAuth 登录直接用系统浏览器打开授权页。
  - TauriTavern 去掉了对话补全以外的接口，文本补全、NovelAI、AI Horde 的模型现标为不可用，不再在切换时等待超时。
  - 开启 TauriTavern 的面板运行时后，未选中的对话补全来源的表单不在页面中，其模型不再被误判为不可用；切换时模型不存在则恢复原来的连接。
  - 恢复连接时保留 TauriTavern Custom 连接的协议（`custom_api_format`，如 Claude Messages）。

### 变更

- 服务端插件的实现移到 `server-plugin/lib/plugin.mjs`，`index.mjs` 只负责接入 SillyTavern，行为不变。更新时照常整个重新复制 `server-plugin` 目录，不要只替换 `index.mjs`。

### 修复

- 面板与 `/switch` 选择器的遮罩改为按视口高度定位。SillyTavern 在手机布局下给 `<html>` 加了 transform，此前遮罩高度为 0，面板在手机上无法正常显示。
- 原生切换在改动接口或来源后失败时，恢复切换前的连接，不再停在半切换状态。

## 2.1.2

### 修复

- **出站代理**：使用 Clash 等代理时，登录、密钥校验和网关转发可能绕过代理直连，表现为 `UND_ERR_CONNECT_TIMEOUT`（例如 Google Antigravity 登录时连接 `oauth2.googleapis.com` 超时）。所有服务商共用这一出站通道，均受影响，现已一并修复：
  - 系统代理不再只在 SillyTavern 启动时读取一次，而是运行中每 10 秒刷新。启动 SillyTavern 后再打开 Clash 的“系统代理”也会生效，无需重启。
  - 支持 SOCKS5 代理（`socks5://`、`socks5h://`、`socks://`，含用户名密码）。此前 SillyTavern `requestProxy` 设置的 `all_proxy=socks5://…`、Windows 代理设置里的 `socks=` 都会被忽略，并导致不再读取系统代理。
  - 代理与直连都失败时，错误信息同时给出代理的失败原因，便于排查。
- 说明：Clash TUN 模式在系统层面接管流量，与插件无关。若开启 TUN 后仍直连超时，说明 TUN 未接管 `node.exe` 或其 DNS；可改为打开系统代理，或以 `HTTPS_PROXY=http://127.0.0.1:<端口>` 启动 SillyTavern。

## 2.1.1

### 修复

- **Claude 订阅（OAuth）**：带系统提示词的请求（SillyTavern 的每条对话都带）被 Anthropic 以 429 `rate_limit_error` "Error" 拒绝。现按 Claude Code 的格式发送系统提示：计费认证块（`x-anthropic-billing-header`，含版本指纹与请求体 `cch` 校验）、身份块、用户提示词。
