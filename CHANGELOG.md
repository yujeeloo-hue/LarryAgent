# Changelog

JellyBot（对外品牌 Larry Agent）— 基于 Git 提交历史整理的项目建设 Change Log。
格式参照 Keep a Changelog；按版本节点划分，0.x 时代按里程碑归组。

---

## v1.7.8 — 2026-12-15

### New Features

- Computer-use adds a status HUD near the pointer that shows live tool status, plus capture observations with expanded computer-use tooling, guides, and prompts.
- Computer-use shortcuts can be captured, compiled, and replayed, with AX telemetry, an OCR cache, new FSM nodes to collect and run shortcuts, and a computer acceleration setting.
- Object storage adds Azure Blob and Google Cloud Storage backends alongside S3, with updated storage settings layout and usage display.
- The conversation gains a resizable third pane for session artifacts: mentioned files, checkpoint changes, and demo cards, with inline previews, checkpoint diffs, and demo submission.
- Demo preview cards support annotations: pick an element or region in a local HTML preview, add a comment, and attach the annotated screenshot to the prompt, with thumbnails, a lightbox, and an Open in browser action.
- Hooks gain modular command, prompt, HTTP, and agent runners managed from a new Hooks settings view.
- An Anthropic LLM adapter adds dedicated wire and HTTP layers, with extended provider API options and reasoning capability handling.
- A Profile panel in the title bar adds dev mode workspace sessions.

### Improvements

- Secondary screens share one horizontal rhythm and a single screen title header across CoCo, Tools, Skills, Graphs, Settings, and File Reader, with fluid panels instead of centered max-widths.
- The Tools screen reworks its navigation and tool stats styling, including option-diff highlighting.
- Navigation highlights use translucent tints and layered inset shadows in dark and light themes, with refreshed color icons and wider three-letter language badges.
- Build Problems warning counts use a gold fill in the light theme.
- Batch search runs grep and symbol queries concurrently with shared caches, bounded concurrency, and cancellation while preserving output order.
- The Relay console, site, and client views update the DOM incrementally instead of full re-renders.
- The dev mode status pill and conversation hint view are reorganized, replacing the context pill with an editor status pill.

### Fixes

- Closing the hook JSON dialog no longer throws when dropdown elements are missing.
- The third pane segmented control stays at a fixed 24px height to align with adjacent actions.

## v1.7.7 — 2026-12-12

### New Features

- The FSM graph editor gains an AI assistant: an AI bar and trace overlay let you describe edits to a graph, run them, and watch each step as nodes and edges are rewritten.
- Workflow checkpoints: saving a graph records a checkpoint you can roll back to, and a new inject-user-prompt node action feeds a prompt straight into the conversation.
- Turn checkpoints: a turn's file edits are recorded so the turn can be applied or reverted later, with a conflict dialog that settles files changed on disk before an overwrite.
- Keyboard shortcuts are configurable: a dedicated Settings view stores your bindings and applies them across the app.
- Skip-asserts debugging lets a session continue past failing asserts and reports how many were skipped.
- Remote workflow uploads are saved back to the device, and composer attachments keep their client ordering in the Relay console.
- Unreal debugging ships an in-app knowledge base covering breakpoints, crash triage, and log reading.

### Improvements

- Vertical navigation selection is unified across the desktop app and the Relay console, using the same elevated surface states in both.
- Conversation, CoCo composer, ask-user panel, scroll-to-bottom button, and run rail share one set of surface tokens, so glass and elevation render consistently.
- Split diff headers and panes now share a single grid, so the center divider lines up and both columns stay equal width.
- The scroll-to-bottom chevron fills its button at the intended visual scale.
- The CoCo phone header now uses the same surface as the session list.

### Fixes

- Long placeholders in team chat no longer overflow the composer.
- Relay console deferred-prompt queue and file panel colors use theme tokens, so the light theme no longer shows dark hex surfaces.
- Relay Web accepts Responses content parts without type errors.
- Stray shell-redirect artifacts were removed from the repository root.

## v1.7.6 — 2026-12-09

### 新功能

- 新增 Gemini 供应商接入，可像其他厂商一样配置密钥、端点与思考档位。
- 新增 S3 Hub：按设备维护对象存储档案（端点、桶、密钥），桌面端与 Relay 控制台都能把配置下发到设备。
- 新增 Image Gen Hub：集中管理图像生成服务，`generate_image` 按所选服务生成图片。
- 新增 Decision Hub：为设备单独指定决策模型（端点 + 模型 ID + 密钥），配置可从 Relay 控制台同步下发。
- 图片附件支持从剪贴板直接粘贴并预览；按不同厂商的接口预处理图片，并按模型探测视觉能力，会话存档不再携带内联 base64。
- 思考档位改由各厂商能力表驱动：档位数量与名称跟随厂商定义，不可关闭思考的模型回落到自身最低档，不再套用统一档位与夹逼特例。
- 新增 LLM 用量账本，按请求记录 token 与费用；用量浮层新增 MiniMax。
- 会话视图新增提问导轨，长对话里可以直接跳到更早的某一次提问。
- CoCo 页面新增队员活动视图，查看每位队员正在执行与近期完成的任务。
- Dev Mode 状态栏在缺少 clangd 时提供一键安装。
- 安装与运维更省事：agentd 新增 `install.sh`（安装发行版、切换 `current`、启用更新与重启守护），relay 安装器支持交互／非交互／dry-run 流程并生成 Caddy 或 nginx 配置与 0600 的 `relay.env`，Windows 安装器新增可选开发组件页。

### 优化

- 依赖安装页改版：检测到的工具标记为已安装且默认不勾选，探测覆盖用户级与 32 位安装位置。
- 手机端样式刷新：会话文件按钮、composer 胶囊与语言徽标统一，返回滑动手势期间不再误选文本。
- Relay Manage 改为响应式导航，可就地查看 Memory 概览，设备以行式列表呈现。
- Relay 会话列表持续下滚时自动加载更早的消息，重绘后保留滚动位置。
- 思考档位分段控件与 composer 控件在桌面端、Relay 控制台间对齐，浮层宽度随档位数自适应。
- 统一主题 token：链接色、成功／警告／危险色、开关尺寸与边框色在桌面端、Relay 与设计文档中对齐，语言徽标收敛到共享样式表。

### Bug Fixes

- 修复 Relay 会话窗口同步时会话缓存丢失更早消息的问题。
- 修复 composer spinner 在连续探测失败后仍然门控输入的问题。
- 修复手机端 CoCo 队员编辑弹层布局错位。
- 修复四段版本号（如 1.7.5.1）无法通过桌面构建的问题，构建改走 electron-builder 包装入口。

## v1.7.5.1 — 2026-12-06

### 新功能

- Relay 打开会话时先加载最近的若干轮对话，向上滚动再分页补上更早的消息，长会话在手机上也能快速打开。
- Shell 命令审批会说明命令将要做什么、为什么需要授权，再让你决定是否允许。
- 设置里的 LLM Providers 卡片改成左侧配置列表加右侧完整编辑器，切换和编辑服务商不必再滚动长页面。
- CoCo 与队员可以在资料页和队员选择器里选用肖像头像。
- 主侧栏可拖到 64px 的 rail 再拖回来，并记住上次的宽度。
- Relay 手机版新增新建任务圆盘，CoCo 移动端导航支持滑动手势与工作区图标。

### 优化

- Relay 会话改为原地增量更新，不再每次刷新整屏重绘；会话头部在数据到达前先渲染，控制台不再闪白。
- CoCo 团队对话不再卡顿：会话按增量写入，取代每轮重写整条记录。
- 输入区图标与开关在移动端保持正确比例，CoCo 标签图标改为内联矢量绘制，移动 WebView 不再放大位图导致发糊。
- CoCo 每日 token 预算显示已用与上限，并提供接近上限与已达上限的状态提示。
- 小屏上成员列表头像与消息头像尺寸一致，维护卡里的设备离线提示补上了间距。
- Relay 管理详情面板去掉空闲时的「无变更」提示。

### Bug Fixes

- 修复移动端滑动行的红色底层溢出到行分隔边框的问题。

## v1.7.5 — 2026-12-05

### 新功能

- CoCo 团队资料可编辑：队员的职责、内置头像、MEMORY.md 和 AGENT.md 都能修改，也可以随时启用或停用；CoCo 自己的资料与长期记忆（COCO_MEMORY.md）同样可在界面里编辑。没有合适人选且任务具有通用性时，CoCo 会自行招募新队员并直接派活。
- 新增 CoCo 报告日历，按天查看报告和已完成任务，支持复制、保存和下载报告；桌面端与 Relay 网页端都可使用。
- 新增设备互联：开启 Remote Relay 后，同一中继上的设备以短 ID 互相发现，显示在线状态，可逐台允许或屏蔽通信，也能 @ 设备发消息并收到回复。CoCo 的 Network 页集中管理这些设备。
- 设置中可逐项控制 CoCo 的自动唤起事件：任务状态变化、项目增删、项目记忆与工作日志更新、版本库变化、技能库变化、空闲问候，以及打开 CoCo 页面。
- 队员在执行中提出的问题与工具授权默认由 CoCo 决定，只有涉及人身安全、金钱或不可逆破坏时才转给用户。
- Dev Mode 解决方案视图新增文件夹历史窗口，可查看提交记录、变更路径和差异预览，支持翻页，也能把文件夹连同内容移到废纸篓。

### 优化

- 队员可单独选择模型，未设置时跟随 CoCo 默认模型；当前模型不可用时按配置回退。
- CoCo 和队员可选内置头像（动物与不同肤色的男孩、女孩），头像上用转圈和脉冲提示正在执行任务。
- 聊天区、调试面板、文档大纲、构建问题、统一面板，以及主窗口侧栏与抽屉，统一使用同一套拖拽手柄调整大小。
- 团队对话支持排队消息：CoCo 忙碌时可以先写好排队发送，也能把消息插到队首；CoCo 尚未就绪时草稿会保留。
- Unreal 蓝图引用结果超限时提示已显示条数与截断情况；索引不可用或仍在建立时，也会说明结果可能不完整。

### Bug Fixes

- 修复任务已被用户设为优先后，「优先处理」按钮仍可重复点击的问题；桌面端与 Relay 网页端改为显示「已优先处理」并置灰。
- 修复 Windows 上使用指南与快捷键页面的等宽字体回退问题。

## v1.7.4 — 2026-12-03

### 新功能

- CoCo 支持多人协作：可以添加队员，写明职责和 AGENT.md 执行指令，CoCo 按职责自动派活，也可以直接 @ 队员询问进展。团队会话会显示队员头像与发言。
- CoCo 支持定时任务，按几分钟、每天、每周或指定日期运行提示词，每次运行都会成为一个带循环标记的任务。关闭应用后由后台调度器继续执行。
- 设置中新增规则，可分别维护全局规则和当前项目的规则。启用后注入系统提示词，并在上下文用量里单独统计占用。
- 界面语言可在设置中切换 中文 / English，切换后立即生效，重启后保持。
- 技能支持工作流：TypeScript 工作流在沙箱内运行，Agent 通过 `runSkillWorkflow` 调用，技能界面可查看和编辑工作流代码。
- 工具说明支持自优化：按失败情况聚类后改写工具描述，可在 Tool Stats 面板查看优化快照、手动运行和回滚。
- Dev Mode 新增命令面板（Ctrl/Cmd+Shift+P），命令与文件在同一处检索；编辑器补上新建、重命名、删除等文件操作。
- Dev Mode 语法配色改为可选调色板：暖纸浅色、冷雾浅色、午夜蓝、森林深色，随深色 / 浅色主题分别取默认值。
- 新增「我使用鼠标时暂停」选项，开启后你用鼠标时会暂停 Computer Use 的光标接管。虚拟光标闲置 30 秒后以传送门动画休眠，再次操作先唤醒再执行。
- LLM 请求头可配置（含 User-Agent），混元接口限流时自动退避。
- 决策模型审批可设严格度，并支持自动审批；确认与提示都在应用内完成。

### 优化

- 截图操作里的点击和拖拽统一借用物理光标：先悬停，再按下与抬起，动作结束后还原指针。结果会报告目标窗口与激活状态。
- 连续成功的 Patch / Write File 卡片合并成一张「N 个文件变更」堆叠卡，中间的 Thinking 合并为一个推理视图；运行中断或展开时还原为单卡。
- Plan 执行（v3）支持执行中插入新要求，取消步骤时自动收尾计划，并收紧各规划角色可用的工具范围。
- 上下文用量提示条与 CoCo 预算条共用同一套渐变，提示条按分段连续渐变展示。
- Dev Mode 编辑器、对比视图和协作画布的主题改由应用 token 驱动；解决方案、文档、协作大纲统一使用滚动渐隐。
- macOS 应用外壳与 Dev Mode 面板使用同一套半透明底色，窗口材质可以透出，浅色与深色各自一致。
- CoCo 执行排队更稳：向用户提问时让出执行位，同一项目的任务保持串行，并新增忙碌守卫避免重复执行。
- CoCo 支持在任务执行中插入补充信息：新到的信息或修正会作为 steer 立即送进正在运行的回合，不必排到下一轮。
- CoCo 团队会话和消息通知会自动过滤模型泄漏出来的工具调用标记，不再把原始标记文本显示到对话里。
- 模型不返回用量时按内容估算 token，预算条与用量统计在未上报的回合里也保持连续。

### Bug Fixes

- 修复重启后侧栏没有高亮在上次所在视图的问题。
- 修复开始新一次构建时 Build 面板仍保留上一次日志的问题。
- 移除解决方案视图标题栏重复的新增文件按钮，文件创建统一走行内右键菜单。

## v1.7.3 — 2026-11-27

### 新功能

- `.lua` 文件按 Lua 高亮，并接入 Lua 语言服务，提供补全、悬停、签名提示和 F12 跳转。安装包内置 `emmylua_ls` 0.25.1（Windows x64 / macOS arm64），只使用这份内置版本，不回退到 PATH 或其他服务器。Unreal 绑定类型来自工程里绑定插件导出的注解（如 UnLua IntelliSense）。语言服务的根目录取离文件最近的 `.emmyrc.json` / `.luarc.json`，没有则用工作区根目录。
- JS / TS（`.ts` `.tsx` `.mts` `.cts` `.js` `.jsx` `.mjs` `.cjs`）接入 TypeScript 语言服务，按工程的 `tsconfig.json` 提供补全（含自动 import）、悬停、签名提示、F12 跳转（包括未打开的文件）及 Find Usages（Shift+F12）。Windows x64 和 macOS arm64 安装包使用内置的 TypeScript 7.0.2 原生语言服务。
- C++、Lua 和 JavaScript / TypeScript 支持用 F2 跨文件重命名符号。解决方案视图会显示包含 Lua 脚本的目录，包括 vcxproj 未收录的脚本目录。可右键挂载或卸载文件夹，设置按工作区保存。
- 连接 Unreal Editor 后，Dev Mode 可以查找引用 C++ 符号的 Blueprint 资产。单击结果可在编辑器中选中资产，双击打开。Agent 也可以查找引用、选择和打开资产。
- 设置中新增知识库，支持浏览内置指南和管理自定义条目。Agent 可在任务中搜索、读取和更新这些知识。
- CoCo 新增 Shell 严格排除选项，在无法执行排除规则时停止命令。

### 优化

- Lua 和 TypeScript 共用状态栏的语言服务进度显示，包括启动计时、工作区加载和检查进度。启动失败时保留失败状态，直到下次重试。
- Lua 刚打开时提供语法高亮，包括函数声明与调用、`self`、`UE` 类型及 `---@` 注解。语言服务就绪后，用语义高亮精确标出类、方法、属性和参数。
- 并排文件对比视图新增变更标记，便于在长文件中定位改动。
- 构建控制与已连接的 Unreal Editor 状态联动。
- CoCo 使用与普通对话一致的界面。确认和提示使用应用内对话框，工具、设置和 CoCo 页面也采用一致的滚动渐隐。
- MCP 连接失败后会自动重试，并接收服务器发出的更新通知。

### Bug Fixes

- 修复 JavaScript 和 TypeScript 正常 import 被误报的问题。关闭编辑器内置的单文件诊断，保留大纲、高亮配对和格式化。
- 修复 Unreal 生成的 C++ 文件混入查找用法结果的问题。

## v1.7.2 — 2026-11-26

### Dev Mode 搜索与 C++ 导航

- Quick Open 可搜索工作区文件和正文。正文搜索由内置 ripgrep 驱动，结果边搜边显示，可随时取消。
- C++ 查找用法使用 clangd 引用与符号索引。编译数据库重新生成失败时，会保留上一次可用的数据并提示结果可能过时。

### 构建与 Unreal 编辑器

- 独立的 Build Output 和 Problems 面板分别展示构建日志与诊断。长列表滚动更流畅，点击诊断可跳转到对应源码。
- 支持在构建前运行自定义命令，并可在 Unreal 编辑器运行时从 Debug 面板触发 Live Coding。设置中新增编辑器偏好和快捷键速查。

### Computer Use

- 可选的决策模型协助理解屏幕状态。设置中可查看和删除已保存的登录记录。
- 长文本和网址默认输入更快。等待操作可在画面稳定后提早返回，后台点击会在实际接收点击的窗口验证结果。

### 工作区与 Relay

- Agent 可以创建或重命名工作区，Relay 也支持重命名工作区。
- 重启后恢复上次打开的模式、会话和工作区。对话与侧栏通过边缘渐隐提示还有内容可滚动。

## v1.7.1 — 2026-11-22

### macOS 和 Windows 上的 Computer Use

- Agent 可以通过截图、OCR 和无障碍树读取桌面，使用鼠标和键盘操作，并定位到目标窗口。
- macOS 在主进程中运行原生后端，并保留辅助程序作为备用。

### 虚拟光标与交接

- Agent 移动屏幕上的虚拟光标时，实体鼠标指针会留在原位。点击、拖拽和滚动时会短暂借用它，操作结束后立即移回原位。
- 交接提示、登录状态保留、批量执行和声音反馈让无人值守的任务更容易跟进。

### Git 和 SVN 面板

- Commit 和 Pull 各有独立面板。Git 合并冲突可逐项解决，SVN Update 有专门的视图查看更新日志和处理冲突。
- 提交成功后，通知会显示版本控制类型、短哈希和提交标题，面板随即关闭。Pull 成功时自动关闭，遇到错误时保持打开。

### Dev Mode 与调试

- 拖动编辑器标签即可重排。Quick Open、最近文件、符号搜索和跳转定义会过滤 UHT 生成的文件。
- 启动调试和命中断点时会唤醒发起调试的会话。过时的 Unreal 项目文件会被检测并重新生成。

### 会话与上下文

- 展开上下文用量指示器即可查看 token 明细。MCP 工具显示配置中的服务器名称。
- 改进 Responses 恢复、提示词队列动画和主界面切换。

---

## v1.7.0 — 2026-11-18

根据 1.6.9 发布后至 1.7.0 的 30 条提交整理（`59119d99..83e12a09`）。

### 两个分支，一个工作区

- 在 Dev Mode 打开第二个分支。工作区里的 Git、SVN 仓库和嵌套仓库可以各自选择协同分支。
- 浏览分支，按需检出文件。把同一个文件的两个版本并排打开，两边都能编辑。
- 为每个分支选择要提交的更改，根据选中的差异生成提交说明。各分支的结果在同一个对话框里查看。
- 让 Agent 读取协同分支的文件，用本地分支已提交的更改生成合并预览。审阅后即可应用。

### 轻巧的 Dev Mode，编辑、构建和调试都顺手

- 从构建错误直接跳到出问题的代码行。可调整大小的 Problems 面板会列出错误和警告，进度条里就能查看阶段和指标，或停止构建。
- 调试时让 Agent 搭把手。它可以启动或停止调试、设置断点、单步执行，还能查看调用栈、变量和表达式的值。
- Electron 或 Web 应用新开页面时，调试器会自动发现。遇到已知无害的异常停顿时，调试器可以自动继续。
- 在 Unreal C++ 里跳转和查找引用时，clangd 使用完整的编译数据库，覆盖引擎、生成代码和第三方源码。索引并发随可用内存和 CPU 调整，空闲文档会释放。
- 输入 C++ 时即可看到常用类型、宏和 Unreal 反射限定符。可以从补全或 Add Include for Symbol 添加头文件，还能生成 RPC、RepNotify 和复制注册代码。
- 从编辑器标签把文件路径直接带到 Agent 输入框。Quick Open 和差异导航也有改进，后台有构建输出时，工作区切换菜单会保持打开。
- 收起聊天、底部面板或 Outline 时，内容布局保持稳定。Dev Mode 也会跟随系统的减少动态效果设置。

### 让 Agent 沿着清晰的计划工作

- 每轮从一份仓库快照开始。已安装的 Skills 列表和稳定的工作流指令可复用提示词缓存。
- 在同一个会话里开始无关的新任务时，New Task 分隔线会标出模型从哪里开始使用新的上下文。
- 一次完成连续的计划步骤。如果某一步验证失败，后续的完成标记会回退。压缩会话上下文时会保留当前计划原文。
- 让 Agent 在可恢复的草稿里编写工作流。可以撤销编辑、检查修订，在提交前从 Graph Editor 查看验证错误和警告。
- 确认发送的演示内容会在会话里显示为摘要卡片，排队时也能看懂标签。
- 移除了 Turn Handoff 输入框选项和工具，原功能用于在另一张 Graph 上自动发起后续轮次。

### CoCo、Skills 与工具统计

- CoCo 按需读取较早的工作和会话，实时变更放在可缓存的提示词之外。可以单独提交规则，也可以直接调整已有计划。
- 定时任务交给桌面端后，CoCo 会等会话完成。如果超时，它会请求取消会话。
- 修改工具描述后，可以查看各个修订版的每日成功率。没有调用的日期会在图上留空。
- 在更新后的界面里审阅 Skills。技能补丁可以单独更新元数据，也能识别正文中的空白差异。

### 稳定性与诊断

- 切换工作区或关闭标签、面板时，会取消已经过期的编辑器操作。终端输出和文件存在性缓存也加上了大小限制。
- 对话框里的下拉菜单会显示在遮罩上方。Graph Editor 里的下拉框也会与相邻字段对齐。
- 从日志抽屉保存主进程或单个窗口的 V8 堆快照。

---

## v1.6.9 — 2026-11-14

### 新增与改进
- **Skills 项目归属**：区分通用与项目技能，搜索、创建、更新和自动策展遵循项目范围；桌面端和 Relay 技能库同步显示归属
- **Skills 界面重构**：项目二级导航、Installed / Suggestions 页签、斑马纹列表、可展开详情与管理操作；名称行显示使用次数和成功率，支持 Light / Dark
- **Dev Mode 布局精修**：展开的底部面板与 Outline 使用独立圆角卡片；文档符号按类型着色，精简筛选和计数，优化详情抽屉、时间线及工具栏
- 编辑器支持内联代码补全，可通过 Escape 和右键菜单控制；统一各界面的下拉选择器
- **macOS Unreal**：自动识别 Epic 安装的引擎、选择平台构建脚本，支持系统 / Xcode lldb-dap；已安装的纯内容项目可直接启动
- 桌面端和 Relay 演示卡片支持最大化与 Escape 退出，内嵌示例同步响应退出操作

### 修复
- CoCo 在整个连续运行期间保持防休眠；发送消息时仅在新消息不可见时滚动到可读区域
- 完善技能目录提示、项目范围匹配与维护建议；改进 Outline 横向拖动、活动标签对比度和调试代码等宽字体

### 发布
- 版本统一至 1.6.9：macOS Apple Silicon DMG / ZIP、Windows x64、Linux arm64 agentd 与 Relay
- 官网 Skills、Dev Mode 交互示例复用最新客户端界面，补齐项目归属、使用统计、管理弹窗与独立面板布局；断点演示支持继续、单步、调用栈切换和变量展开

---

## v1.6.8 — 2026-11-11

### 新增
- **Unreal 多构建工作区**：选择构建目标与配置、识别引擎和进程、协调构建与调试活动
- 支持 .NET / CoreCLR 调试启动；跨工作区保留调试会话并提示会话所属工作区
- 编辑器新增独立断点栏；Dev Mode 面板改为带间距的圆角卡片，优化工具栏、标签与语言状态菜单
- 新增 `glob` 工具与工作区文件匹配；为 agent 提供仓库快照上下文
- Git / SVN 页脚显示待拉取提交或可用更新

### 修复
- clangd 按 UTF-8 字节解析消息，完善 C/C++ 签名帮助与补全
- 构建期间的调试取消与面板重入行为
- Windows 调试器升级至 23.1.1-larry.5，修正调试图标和等宽字体回退

### 发布
- 发布 macOS Apple Silicon DMG / ZIP 和 Windows x64 安装包；官网下载与两处客户端更新源同步至 1.6.8
- 官网 Dev Mode 演示复用完整客户端控制器，补齐工作区标题、胶囊、Composer、Outline 与 Quick Open
- GitHub Releases 下载完成全量校验，下载源与官网共 47 项在线检查通过

---

## v1.6.7 — 2026-11-09

### 新增
- **Skill 自我改进体系**：turn-end reflect gate v2、skill 工具（merge/deprecate/install）、使用量台账与策展流程
- Git bar 新增 Pull：合并冲突由 LLM 解决
- `run_dev_task` 工具接入 dev task runner；工具分类新增 development 图标
- Windows 调试器升级 23.1.1-larry.3，lldb-dap zip 打包 VC++ 运行时
- 文件树揭示 F12 / Ctrl+click 落点；CoCo 工作简报要求自然英文
- 根 CHANGELOG.md、官网 curated changelog 页、GitHub Releases 下载托管

### 修复
- CoCo turn-window 压缩；Git Pull 状态刷新
- relay web 控制台补 `deprecate_skill` 的 archive 图标

### 发布
- mac/win/relay 三平台构建 + web 部署；公开快照 v1.6.7

---

## v1.6.6 — 2026-11-06

### 新增
- **clangd 语义引擎集成**：C/C++ find-references、工作区符号接入 Quick Open、可取消的 go-to-definition
- C/C++ 补全链路：compile flags、索引符号、文本补全兜底
- CoCo 会话监督（supervision）与 hand-over 流程；新增 `coco_balance` 工具

### 修复
- 工作区删除时停止并清理隐藏的 `coco_internal` 会话
- relay web 客户端连接状态展示、品牌化刷新；安全卡片图标
- 官网首页/banner Windows 等宽字体栈修复（font audit R1/R2）

### 发布
- mac/win/relay 三平台构建 + web 部署

---

## v1.6.5 — 2026-11-04

### 新增
- 公开快照发布器（LarryAgent 仓库，含导出 manifest）
- 官网 About 页、relay demo、安全卡片图标
- FileReaderView 换用 Lucide 原始线性图标；图标页与 NewTask demo

### 修复
- 发布管线控制台文案英文化（chinese-text-watch run 5）
- 官网排除出公开快照；downloads manifest 跟踪 1.6.5
- 陈旧本地 manifest 时跳过 downloads-verify 单测

### 发布
- 三平台发布、relay 重部署、官网刷新

---

## v1.6.4 — 2026-11-03

### 新增
- CoCo 上下文压缩（compaction）
- EDG FSM action 节点 + 内置图谱（含测试）
- plan_execute 轮次效率收紧；新增 `plan_done` 节点支持 composer 退出
- Relay Web CoCo：协议镜像、设备桥、三栏 UI 对齐客户端；手机端层级（底栏 Tab + 全屏聊天页）；CoCo 磁贴严格跟随当前选中设备

### 修复
- coco web composer 发送在真实 DOM 下的崩溃
- 768px 以下 CoCo 空白面板；console web 部署不构建的发布坑

---

## v1.6.3 — 2026-11-03

### 修复
- 手机端 CoCo 磁贴严格跟随当前选中设备

---

## v1.6.2 — 2026-11-02

### 新增
- CoCo 工作结果（work results）、prompt 队列视图、共享 ask-user 面板
- 账本（ledger）驱动的自主唤醒，取代 check-in 机制
- v1.6.2 图标标识共享填充插画；FSM prompt-token 基线（ask-user schema）
- downloads manifest agentd 推进至 1.6.2；下载卡显示发布日期

---

## v1.6.1 — 2026-10-30

### 修复
- verify 分支闭包窄化适配 `exactOptionalPropertyTypes`

### 发布
- mac/win 安装包上线、console 静态刷新、docs write-back

---

## v1.6.0 — 2026-10-28

### 新增
- **CoCo 自动化套件**（自动化规则、运行界面、overview 排序）
- 设置页更新卡（Update card）+ 手动原地升级管线

### 修复
- 流式 reasoning 块可展开状态检测

---

## v1.5.x — 2026-10-20 ~ 2026-10-27（v1.5.0 ~ v1.5.10）

### 新增
- v1.5.0：**MCP Hub**（relay 端点 + Web UI + MCP 同步）；OpenAI Responses API 支持 + 合并工具行 UI；LLM 层重构为 adapter 架构 + apiDispatch；reasoning 范围绑定（防跨 Provider CoT 重放）；请求边界工具策略与工具执行检查点
- v1.5.1：字号缩放（fontScale）双端同步；PWA 图标 / standalone 缩放；客户端能力门控的桌面维护动作；细粒度更新进度（agentd 1.4.1 + console stepper）
- v1.5.2：会话加载失败视图的 Retry 按钮；免打扰修复等移动端体验
- v1.5.3：Windows 独立构建；`upload_files` Windows scp 回退；agentd 原子写 temp 目录修复
- v1.5.4：对话滚动视口 + 移动端布局重构；Windows rsync 打包；工具卡体虚拟化；Maintenance 按设备平台通道解析
- v1.5.5：**Skill Hub**（relay hub 端点/存储、zip 打包、桌面同步）；共享 SVG 图标系统（功能/工具双目录）；发布管线 + relay web 维护自动检查
- v1.5.6：移动端对话排版统一 13px
- v1.5.7：滚动自动跟随修复；`userPromptEdit` 重构为 `userPromptReclaim`
- v1.5.8：Thought 块排序修复；交互式 demo 卡片与可靠确认流（参数 popover 化）；会话自动打开最近交互；E2EE 等待 streamKey 修复
- v1.5.9：Dev Mode 图编辑器暗岛主题；Build 图标重绘
- v1.5.10：Tools 二级导航；Auto V2 demo-first 图谱；Dev Mode Deploy 按钮 + Safe Mode 审批卡

### 其他
- 移除 graphite 主题（仅 Dark/Light，旧 id 迁移）；截断 Thinking 短文本折叠；GLM 风格 reasoning 提取与 `reasoning_text.delta` 流

---

## v1.4.x — 2026-10-10 ~ 2026-10-19（v1.4.0 ~ v1.4.2）

### 新增
- **E2EE v1** 中继流加密；relay 运行条纹动画、终端镜像动画、plan 审批面板
- agentd 无头节点（远程维护）；OpenRouter / Qwen Code 用量适配器；托盘用量弹窗（含常驻模式与焦点模型重构）
- 多语言符号索引工具（symbols tool）
- 模型品牌图标扩充（Gemini、NVIDIA、MiniMax、Mistral 等）；设备执行沙箱（deviceExec sandbox）
- Token Provider Hub 同步（v1.3.6）；动作按钮色板与 token hub 重排；文件阅读器自定义 Windows 标题栏
- Subagents 独立窗口与 dev-mode 可执行启动；顶部渐隐、临时 Patch 失败行、子代理标签条

### 修复
- Responses 有状态默认值统一（显式落 false）；Windows 托盘右键双击；Responses Provider Stop 前内容回滚
- relay web 维护进度 tick 全量重绘；孤 workspace 会话按 raw-id 打开；跨设备 session not found

---

## v1.3.x — 2026-10-14 ~ 2026-10-15（v1.3.0 ~ v1.3.6）

### 新增
- VCS 凭证提示流（git push / svn）；SSH key 回退；SVN commit 支持
- Dev Mode 任务面板、Build/Run/Commit/Push 动作、VCS 元数据 watch、git gutter 标记、blame 注释、逐路径 commit 与 diff 编辑器
- 加密设置备份导出/导入；并排 diff 视图；Shell Safe Mode 设置移入 Settings

---

## v1.2.x — 2026-10-10 ~ 2026-10-12（v1.2.0 ~ v1.2.1）

### 新增
- relay 演示页清理；v1.2.1 为版本号纠错发布（由误标的 1.4.1 修正）

---

## v1.1.x — 2026-10-08 ~ 2026-10-09（v1.1.0 ~ v1.1.4）

### 新增
- **删除即总结**：session 删除时归档并 LLM 总结进 work history
- 自有通知系统 + `notify` 工具、菜单栏骨头图标；归档时设备快照
- memory 双端同步（relay v1.4.0 服务端 + 客户端归档同步）
- 内置 `loops` 工具（LLM 全量管理 Loops）；round_interrupted 流封口、通知提示音、狗头菜单栏图标

### 修复
- Stop 后重复 prompt 与打断插入边界；Agent→Plan 文档交接（revision 感知采纳）

---

## v1.0.x — 2026-10-04 ~ 2026-10-05（v1.0.0 ~ v1.0.2）

### 新增
- **首个公开发布线**：统一落地页（下载、星云背景）
- 高亮色设置；UBT 构建进度追踪（UE 构建 4h 超时）；DMG 双行标题
- Relay web 嵌入缩略图图片工具卡

---

## 0.x 时代 — 2026-07-21 ~ 2026-09-20（里程碑归组）

### 0.0.x / 0.1（07-21 ~ 08-02）项目奠基
- Bootstrap：Electron macOS agent shell；Session/Message 领域类型、工具注册表、流事件契约
- Agent 主循环接入桌面外壳；流式会话 + SQLite 持久化
- 多 Provider LLM 配置、`ask_user` 交互工具、权限分级（Level-1/2 内联审批卡）
- Projects 侧边栏工作区；图像附件 + vision 设置；Dev Terminal
- Plan 模式与 plan-and-execute 策略；MCP 服务器 + 每工具权限
- 上下文压缩：Hot/Warm/Cold 桶策略、Round Protect（后更名 iterationProtect）
- 子代理异步派发 / 批量 join / 优先级队列；PDF 工具与 Mermaid 渲染
- 设置自动保存；PROJECT.md 项目记忆；发布 0.0.2 ~ 0.0.4

### 0.2 ~ 0.4（08-07 ~ 08-19）FSM 工作流成型
- Turn 级 StateGraph → **FSM 成为默认工作流**（Neon 主题、图编辑器、pin 路由）
- plan_execute v2/v3、plan 文档门控、Socratic 评审轮、analyser 角色
- Skills 管理完整化（完整技能包 zip 安装、NodeActionPreferSkills 技能预检）
- `generate_image` 工具 + 独立 ImageGen Provider；多档 ImageGen profile（图生图 / 水印）
- **Loops**：daemon 定时后台 agent 运行、app-handoff、mid-turn prompt 编辑
- `turn_handoff` 工具；FIFO prompt 队列取代单槽 steer；自定义 FSM 图作为运行模式
- Hermes 风格 patch 工具取代 edit_file/append_file；S3/COS 对象存储附件
- 加密密钥存储；Shell Safe Mode；语音输入（push-to-talk）；注意力提示音

### 0.5 ~ 0.9（08-20 ~ 09-20）跨平台与 Dev Mode
- **Windows v1 支持**：平台门控、exec_command shell、自定义标题栏、托盘常驻
- **Dev Mode 工作台**（09-15 起）：Monaco 编辑器 + 文件树 + VCS 状态、任务面板、workspace 标签入标题栏、一键 commit
- **LLDB-DAP 调试集成**（09-19）：捆绑 lldb-dap 23.1.1-larry.2、UE 支持、惰性变量树、hover 求值、调用栈帧标记
- Electron CDP 调试；Node + Chrome web 调试配方；Unreal C++ 语言包（符号索引 / F12）
- Find Usages（Shift+F12）；双击 tab 切换 .h/.cpp；任务面板与终端合并为统一底部面板
- **Relay 远程 Web 控制台**（09-09 起）：远程设备/会话管理、渐进加载、live stream 渲染、移动端 UI 大规模适配、PWA、验证码 + 持久 IP 封禁
- Loops 调度器 in-app 化并跨平台启用
- 版本推进至 0.9.9（进入 1.0 公开发布）
