# Relay Changelog

Larry Agent Relay（网页控制台 + 中继服务端）的独立变更日志。格式参照 Keep a Changelog。

从 v1.7.6 起 Relay 单独发版：只改 `relay/src/hub.ts` 的 `RELAY_VERSION`，不再跟随桌面客户端版本；`/api/health` 返回的 `version` 与控制台 Manage 底部的 `relay vX.Y.Z` 都以它为准。

## v1.7.6 — 2026-12-07

### 新功能

- Manage 改为响应式分区导航：Resources / Access / Server 分组的左侧导航配右侧详情，窄屏折叠成单列表，切换页面保留滚动位置。
- Manage 里直接显示 Memory 总览：跨设备记忆条数、全局写入序号和当前 relay 版本。
- 会话标题可点开任务浮层：显示正在执行的计划；还没有计划时显示这轮任务的完整 prompt 和涉及的文件。
- 会话卡片改成与桌面端共用一套实现：`patch` / `write_file` 折叠成堆叠卡，流式写入按半截 JSON 实时补全预览。
- 手机端 Files 面板改为页面式转场，操作区收成胶囊分段按钮，语言选择改成平铺磁贴。
- 手机端返回手势重做：横向拖动期间禁用文本选择，返回按页面栈逐级回退，Manage 页面同样支持。
- 自托管安装脚本加入引导式安装（安装目录 / 监听端口与占用检测 / 域名与反代方式 / 管理员账号），凭据写入 `relay.env`（0600）由 systemd `EnvironmentFile` 载入。

### 优化

- CoCo 头像预设更新，设备与同伴头像渲染统一。
- CoCo Team Chat 的运行态去掉「CoCo is working…」文字行，改成对话末尾旋转的 CoCo 头像，与桌面端一致；自定义肖像不能旋转时改用头像角上的 spinner。
- Composer 胶囊标签改为中性灰，不再和主操作抢注意力。
- 手机端会话头统一使用纯色底，去掉渐变与模糊。
- Manage 与其他列表项的下拉、按钮 hover 效果收进 `@media (hover: hover)`，触屏不再留残影。

### Bug Fixes

- 修复打开长会话时更早的消息丢失（会话缓存与窗口同步）。
- 修复 CoCo 成员编辑浮层在窄屏上被裁切。
- 修复 composer 能力探测多次失败后会话一直停在 “Loading composer…”。
