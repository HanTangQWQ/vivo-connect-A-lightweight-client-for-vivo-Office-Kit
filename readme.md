<img width="1315" height="955" alt="屏幕截图 2026-12-19 140152" src="https://github.com/user-attachments/assets/ac51450d-9a3a-435b-9022-b7d5b5aa141a" />

# vivo 轻连（vivo-connect-v1） — v1.2.5

基于 vivo 办公套件（`pcsuite` v7.0.6 / v7.2.1）协议研究实现的轻量桌面客户端：**Electron + 本地 Node.js HTTP/WS 服务**，支持多台手机 / 平板与通用 Android ADB 设备并发互联，把投屏、手机端电脑模式、扩展屏、共享摄像头、键鼠协同、任务接力、剪贴板、文件互传、独立相册、云端跨网远程互联、虚拟磁盘（VDFS + WebDAV `V:\`）与原子笔记 / 日历 / 录音同步集中在一个 Material You 风格的磨砂玻璃界面里。相比官方套件，不再强制后台常驻与开机自启，实现了双端分设备剪贴板同步、ADB 低延迟并发投屏、LCD 熄屏背光恢复、手机屏幕扩展、v7.2.1 系统服务鉴权兼容与跨网远程互联。

- 本文件：应用的使用与开发说明。
- 协议分析、端口与报文格式的完整记录见 [`docs/protocol.md`](docs/protocol.md)。

> 本项目仅用于协议研究与个人学习，与 vivo、OPPO、一加、realme、华为、荣耀、小米等厂商官方无关。
> 本项目仍处于持续完善阶段，可作为 vivo 办公套件跨端互联协议与桌面端实现的参考。

---

## 最新增量更新（v1.2.5+）

- **独立窗口 AI 助手（流式输出 + 强制操作确认 + 多会话持久化 + 一键快捷工作流）**：标题栏搜索框右侧独立入口，默认贴靠主窗口右侧并排不重叠，窄屏自适应防止标题栏按钮换行；兼容 OpenAI Chat Completions 接口（内置 DeepSeek / 通义千问 / Kimi / OpenAI / 本地 Ollama 预设），支持 SSE 流式输出与思考过程折叠、随时中断生成（停止按钮 / `Esc`）、多会话本地持久化（`ai-sessions.json`、首条消息自动标题、重命名/删除）及 6 套一键快捷工作流；所有修改 / 删除 / 开关 / 相册上传（默认 `/Download/vivo办公套件`）/ 笔记编辑 / 日程增删操作均强制展示风险确认卡片，经人工确认后才执行。
- **全局搜索栏 `/` 快捷命令**：仅在输入以 `/` 开头时进入命令模式（不混入普通搜索与功能跳转），支持 `↑↓` 选择与回车执行：`/debug on` / `/debug off`（联动开关日志显示与演示模式）、`/restart`（重启软件）、`/restart all`（断开设备并重启 ADB / 本地服务 / 鉴权桥接等依赖后重启软件）、`/disconnect`（断开所有设备并暂时停止自动连接）、`/factory reset`（弹窗确认后恢复默认并清除缓存，完整保留已传输文件）、`/update`（立刻检查一次更新）。
- **全局字体、字号自定义与本地字体导入**：在设置「自定义背景壁纸」正下方新增「字体与字号」，支持系统预设 / 自定义系统字体名、导入本地 `TTF / OTF / WOFF / WOFF2` 字体文件（`/api/app/font` 持久化并同步至 AI 助手窗口）、`12~20 px` 实时缩放与一键恢复默认。
- **常驻系统托盘、实时电量汇总与低电量提醒**：首页设备心跳升级为电量徽章（有 ADB 显示精确电量与充电态，无 ADB 显示 `?` 与悬停提示）；托盘实时汇总手机 / 平板 / 耳机电量并在低电量（含迟滞防抖）或耳机充满时发送桌面通知；修复托盘恢复主面板与关闭按钮行为一致性；任务接力悬浮弹窗新增消失动画。
- **开机自启动、无线 ADB 自动发现与电量修复**：新增「开机自启动」与「开机自启后最小化到托盘（`--autostart-minimized`）」设置；预连接后自动回填设备 IP 并内置纯 Node.js UDP 组播（`224.0.0.251:5353`）mDNS 动态端口发现以自动连接无线 ADB（绕过精简版 `adb.exe` 缺少 Bonjour 限制），修复无线 ADB 电量读取。
- **任务接力精细化与录音云端转写纪要**：任务接力面板右上角提供带过渡动画的「过滤与勿扰设置」弹窗，支持按应用白/黑名单过滤、手动勿扰与跨午夜定时勿扰（可单独放行来电/验证码）；录音机接入官方云端转写与 AI 纪要。
- **远控 PC 生命周期解耦与全局演示模式**：主动拒绝 `:9199/remoteControl` WS 升级，避免关闭本软件后触发 `vivocontrol.exe` 的 `needCallback()` 自动退出；关于与更新页新增全局「演示模式」，隐藏账号、设备具体名称 / ID / 云端 ID / 真实耳机 MAC，并为笔记、文档、相册、日历、录音提供模拟界面。
- **界面与细节打磨**：全局 `[title]` 统一替换为 Material You 悬浮提示；侧边栏自定义支持整类隐藏；优化浅色模式首页设备珍珠铝外观；修复切换页面右侧闪白及点击设置重播平板连接动画；精简冗余说明并统一操作按钮尺寸。

## v1.2.5 更新亮点

- **顶部标题栏居中全局搜索（`Ctrl+K`）**：在标题栏中央集成胶囊搜索框（支持 `Ctrl+K` / `Meta+K` 呼出与 `↑↓`/`Enter`/`Esc` 键盘导航），两段式零延迟聚合检索 **快捷功能 + 原子笔记 + 云端文档 + 已连接手机/平板文件 + 日历日程 + 录音机 + 设备相册**。多设备文件并发搜索带 `4500ms` 超时保护与单机降级；支持关键词高亮 `<mark>`、设备文件行内「跳转到」/「进入」/「下载」按钮，以及空缓存时一键「同步云端索引」。
- **原子笔记云端「文档」模块**：侧边栏「笔记」下方新增独立「文档」入口，接入官方云端同步文档接口（`/document/*` + `/officeOnlineInner/getEditUrl` + `vclouddisk` STS 读写），支持 **全部 / PDF / Word / Excel / PPT / TXT** 分类筛选、搜索、排序、上传、下载、PDF/TXT 内嵌预览、重命名与删除。
- **「更多云服务」（vivo 云盘 / 查找设备 / 远控 PC）**：移至「工具」分类下方。vivo 云盘与查找设备通过官方 SSO `transferToken` 免密内嵌 `persist:vivo-cloud` Webview（自适应缩放、下载与权限桥接，并过滤官方页面无效 STUN 域名 `stun.services.mozilla1.com` 消除 `-105` 报错）；本机检测到 `vivocontrol.exe` 时自动显示「远控 PC」，通过 `shell.openPath`（合规 UAC 提权）与 `:9199` `/remoteControl` WS IPC 心跳及 `close:` 优雅关闭握手联动，消除关闭本软件时的 `ECONNRESET` / `code=1006` 重连风暴。
- **三段式胶囊侧边栏与自定义排序**：顶部账号区独立为横向胶囊（游客态点击登录、已登录点击弹退出确认框），中间卡片新增独立上下留白带与带微动效的 `^`/`v` 滚动提示箭头（避免与功能项重叠），暗色壁纸低不透明度下大幅提亮侧边栏文字与图标对比度；设置中提供独立小窗口自定义显示模块（含「日志」入口）并支持整组拖拽排序与组内项目拖拽排序（禁止跨组拆分）。
- **自定义壁纸预设持久化与启动更新检测**：关闭自定义壁纸时自动保存当前壁纸文件、模糊度、亮度、不透明度、调色板及取色状态至 `wallpaperPreset`，切回手动主题色，重新开启或重启应用后完整恢复；设置中新增「启动时自动检测更新」开关（默认开启）。
- **过渡动画、表格对齐与设备信息精简**：实现双阶段页面切换过渡（含「云盘 ↔ 查找设备」，长卡片 `transform-origin: center top` 防上冲盖入标题框）与弹窗淡出动画；统一 **文档 / 文件管理 / 录音 / 相册列表** 四大表格为 `18px` 圆角满宽固定表头 + `scrollbar-gutter: stable` 独立滚动条；首页设备信息精简为等高 4 格（`设备名称`、`品牌 / 代号 / 系统`、`软件版本号`、`可用 / 总存储`）并修复总存储容量换算显示。
- **零启动 PowerShell 与快速唤醒重连**：启动与设备检测移除 PowerShell（改用 `HKLM\SYSTEM\HardwareConfig\LastConfig` 与 `reg.exe query`），规避杀毒软件「隐藏执行 PowerShell」误报；ES 预连接 `/version` 失败重连收敛为 2 次 × 1s 并提示用户先解锁手机。
- **版本升级**：应用版本号由 `v1.2.0` 升级至 `v1.2.5`。

## v1.2.0 更新亮点

- **云端跨网远程互联（`wss://x-trans.vivo.com`）**：登录同一 vivo 账号后，手机与电脑无需处于同一局域网即可远程建立连接；内置零依赖 Protobuf 3 编解码、Windows 系统代理 `HTTP CONNECT` 隧道与直连容错回退、VPush 冷唤醒 `/version` 多轮重试、局域网/BLE 短 ID 与云端长 ID 自动去重清理，以及跨网文件列表与 `https://x-trans.vivo.com/forward` 文件流式下载。
- **虚拟磁盘双引擎（VDFS Dokan2 + WebDAV `V:\` 可浏览盘符）**：首页设备卡片「电脑模式」旁新增「虚拟磁盘」一键开关；支持官方 `vdfs.exe` / `vdfsServer.exe`（Dokan2）虚拟路径按需直开，同时内置纯 Node.js RFC 4918 WebDAV 本地服务并通过 Windows `WebClient` 挂载为真实可浏览盘符（`V:\` 等），覆盖近场 vivo、通用 Android ADB 与云端跨网设备。文件管理与相册实现三层本机应用直开（`VDFS` → `WebDAV V:\` → 临时缓存）。
- **多品牌 / 通用 Android ADB 生态与投屏交互增强**（融合并重构社区 PR #1）：连接中心将历史常用设备整合进近场发现列表、自动清理并断开离线无线 ADB、去重同机 vivo 与 ADB 通道；支持通用 Android 设备有线/无线 ADB 投屏、剪贴板、任务接力与 Web 扩展屏；自动隐藏顶栏与底部虚拟导航栏统一采用独立伴随窗口（`mirror-topbar.html` / `mirror-navbar.html`）与一致的滑入/滑出淡入淡出动画（零抖动），修复隐藏顶栏时拖拽区拦截画面顶部触控及反向迟滞闪烁问题。
- **独立「相册」视图与原生跨应用拖出**：新增相册分类卡片入口、按需懒加载缩略图与视频封面、灯箱预览与一致动效（打开具体相册时不显示其他相册标签）；文件管理与相册均支持直接拖出文件到 Windows 资源管理器、聊天框或文档中。
- **无限大小文件传输**：取消电脑与手机间文件传输大小上限；超过 5 GB 时弹出确认提醒，可在设置中开关该提醒。
- **vivo TWS 5 Hi-Fi 识别与「至臻大师音效」**：逆向分析 `vivo TWS_9.2.41.10.apk` 补充 GAIA `0x021D` 能力查询位、`EARBUD_FEATURE_ID.HIFI` 识别与音效码 `0x0B`（至臻大师，上音大师联合调音）及 `0x04`（电竞声效）。
- **全新外观、自定义壁纸、系统托盘与服务自启**：支持自定义背景壁纸（模糊度 / 亮度 / 不透明度调节与 Canvas 画面主色提取）、全页面统一的浅/暗双色磨砂玻璃质感（消除实心内嵌块与嵌套双框、优化暗色模式原子笔记悬停态与壁纸设置行对齐）、悬浮长椭圆侧边栏与左下角独立设置按钮、半透明细滚动条、统一侧边栏悬停提示与全局错误 Toast 提示；关闭主面板可选最小化到系统托盘；启动时自动检测/拉起 `vivoesService`（支持 UAC 一键提权设为自启，失败时在首页友好提示）。
- **版本升级**：应用版本号由 `v1.1.5` 升级至 `v1.2.0`。

---

## 功能特性

| 模块 | 说明 |
| :--- | :--- |
| 多设备连接与常用历史 | 以 `phone` / `pad` 为主通道，后续同类型设备自动分配 `phone-2` / `pad-2` 等动态槽位；支持同时连接多台手机、平板及通用 Android ADB 设备；常用设备历史直接整合至连接中心近场发现列表 |
| 连接方式 & v7.2.1 兼容 | 同账号自动预连接、扫码连接、USB（ADB）、局域网 SSDP / BLE 扫描、无线 ADB 配对、**云端跨网远程互联**；内置 `vivoes-auth` 命名管道与签名鉴权，启动自动检测并支持 UAC 提权拉起 `vivoesService_x64.exe` |
| 云端跨网远程互联 | 基于 `wss://x-trans.vivo.com/trans/v2/ws` 与 Protobuf 3 `MessageBase` / `ForwardMessage`，自动适配 Windows 代理（`HTTP CONNECT` + `ALPN http/1.1`）与直连回退，支持 VPush 唤醒、设备信息展示、跨网文件浏览与下载 |
| 虚拟磁盘（VDFS + WebDAV） | 双引擎互补：官方 `vdfs.exe` / `vdfsServer.exe`（Dokan2）支持按需直开路径；内置 RFC 4918 WebDAV 服务（`127.0.0.1:0`）挂载为 Windows 真实盘符 `V:\`，支持资源管理器直接浏览近场 vivo、ADB 与云端设备文件 |
| ADB 通道与多品牌适配 | 自动识别并标注「有线 ADB / 无线 ADB」，同设备双通道在线默认优先有线、同机去重并自动清理离线无线 ADB；为通用 Android 设备提供投屏、双向剪贴板、任务接力与 Web 扩展屏 |
| 投屏 | 三种引擎：WebCodecs（`10381` 官方通道，硬解优先，失败自动软解）、ADB 低延迟（`scrcpy-server` v5.0.1 / `screenrecord`）、原生 `vivoScreen.exe`；无边框等比锁窗、**一设备多应用窗口**（WebCodecs `BG_CAST` + ADB `new_display`）、电源键硬件熄屏保控（`EvdevGrab` 防误触）、自动隐藏顶底栏（贴边唤醒）、屏幕方向切换、双模式截屏与窗口置顶 |
| 手机端电脑模式 | 仅限手机端，封装 `PCMode.exe` 与 `pc_mode_authrity` 授权握手，在设置中支持切换声音输出设备（电脑/手机）与文件打开方式 |
| 扩展屏 | 支持原生 `VivoExtScreen.exe`（单实例虚拟显示器，手机/平板切换自动接管）及面向通用 Android 设备的 Web 扩展屏（`ext-client.html`） |
| 任务接力 | 支持来电接力（WebCodecs AAC-ADTS 通话语音）、验证码识别与自动复制、应用通知图标缓存与同账号多端聚合去重、截图/拍照图片接力，以及 ADB 通用安卓接力适配；提供独立悬浮弹窗与分设备开关 |
| 键鼠协同 | 封装 `vivorelay.exe`（`:8904`）与 `:9199` 全双工 WS，支持平板跨屏键鼠移动、屏幕位置拖拽排列及与 `:10380` 剪贴板的互斥切换（自动隐藏不支持的手机端入口） |
| 共享摄像头 | 封装 `vCamera.exe` 与 DirectShow 虚拟摄像头驱动（`vivo办公套件摄像头`），支持多镜头、1080P/720P（及 4K）、60/30 FPS、三档码率、水平镜像、暂停/恢复、驱动一键注册与取消注册及客户端实时预览 |
| 耳机专区 | 基于 Windows 原生蓝牙与多品牌协议（vivo / iQOO GAIA RFCOMM 41 款含 **vivo TWS 5 Hi-Fi 至臻大师音效**、OPPO / 一加 / realme OPO v1 60 款、华为 / HONOR SPP 21 款），侧边栏实时展示已连接耳机入口 |
| 独立相册 | 独立相册分类卡片入口、按需懒加载缩略图与视频封面、灯箱预览与过渡动效、原生拖出至电脑目录或第三方应用、三层本机应用直开（VDFS → WebDAV → 临时缓存） |
| 剪贴板 | 每台设备独立开关（含 ADB 常驻双向）、多设备之间跨端转发、手动推送，带防回环去重 |
| 文件管理与互传 | 目录浏览/实时刷新（`UPDATE_STORAGE:` + ADB `stat -L` 直读真实文件系统）/上传/下载/新建目录/重命名/删除/全局搜索；**取消文件大小上限**（>5 GB 弹窗确认，设置可关）；支持拖拽双向互传及原生拖出到 Windows 应用；监听 `FILE_TRANS_TAG:` 自动接收并回传 `TRANS_FILE_SUCCESS` |
| 原子笔记与云端文档 | 官方云端分类、OriginOS 富文本渲染与编辑（图标/分隔线/高亮/颜色/涂鸦/手写 `.hdw`/`206 Range` 音频试听）、Markdown 双向编辑与实时预览、多格式导出（`.png`/`.docx`/`.txt`/`.md`/`.zip`）、独立窗口编辑及「调用设备」连续互通；独立「文档」页支持 PDF/Word/Excel/PPT/TXT 云端筛选、上传下载与内嵌预览 |
| 更多云服务与远控联动 | 侧边栏「工具」下方集成 **vivo 云盘** 与 **查找设备**（官方 SSO 免密内嵌 Webview、自适应缩放与 STUN 过滤去噪）；检测到本机安装 `vivocontrol.exe` 时自动显示 **远控 PC**（原生启动 + `:9199` `/remoteControl` 心跳与 `close:` 优雅关闭握手） |
| 全局搜索 & `/` 快捷命令 | 顶部标题栏居中胶囊搜索框（`Ctrl+K`），聚合快捷功能、笔记、文档、已连接手机/平板文件（含「跳转到」/「进入」/「下载」）、日历、录音与相册；输入 `/` 切换命令模式，支持 `/debug on|off`、`/restart [all]`、`/disconnect`、`/factory reset`（需确认且保留传输文件）、`/update` |
| 独立窗口 AI 助手 | 搜索栏右侧独立窗口（默认贴靠主窗口右侧并排不重叠），兼容 OpenAI 接口，支持 SSE 流式输出、思考过程折叠、随时中断（`Esc`）、多会话本地持久化、6 套快捷工作流与强制人工确认卡片 |
| 日历同步 | 年/月/周/日程列表四视图、中国农历/节日/二十四节气、日历源颜色筛选、侧边详情抽屉、云端双向新建/编辑/删除及 `.ics` 导出 |
| 录音机同步 | 整合 vivo 云端录音（含**云端转写与 AI 纪要**）与已连接设备 `/Recordings/Record` 直读扫描，支持 HTTP `206 Range` 在线试听与删除 |
| 外观、壁纸、字体与设置 | vivo 账号登录与昵称/头像展示、深/浅色模式 + 自定义主题色 + **自定义背景壁纸预设持久化** + **全局字体/字号/本地字体导入（`TTF/OTF/WOFF/WOFF2`）与恢复默认**、三段式磨砂玻璃胶囊侧边栏（支持整类隐藏与拖拽排序）、开机自启（含最小化到托盘）、常驻**系统托盘电量汇总与低电量提醒**、全局演示模式、启动自动检测更新与全局错误 Toast |

---

## 架构与端口

```text
Electron 主进程 (electron/main.js)
  ├─ 主窗口     ──► http://127.0.0.1:18380          首页 / 相册 / 连接中心 / 文件 / 笔记 / 日历 / 录音 / 共享摄像头 / 耳机专区 / 设置 / 日志
  ├─ 投屏窗口   ──► http://127.0.0.1:18380/mirror.html?slot=... (+ mirror-topbar.html / mirror-navbar.html 独立悬浮顶底栏)
  ├─ 接力弹窗   ──► http://127.0.0.1:18380/relay-popup.html
  ├─ Web 扩展屏 ──► http://127.0.0.1:18380/ext-client.html
  ├─ 独立笔记窗 ──► 独立原子笔记编辑窗口
  ├─ AI 助手窗  ──► http://127.0.0.1:18380/ai-assistant.html（默认贴靠主窗口右侧并排不重叠）
  ├─ 系统托盘   ──► 常驻托盘实时汇总设备/耳机电量，关闭主面板可选最小化至右下角托盘图标
  └─ 登录窗口   ──► vivo passport 页面（preload 捕获 openId / token）

本地服务 (src/server.js，createAppServer)
  ├─ HTTP + SSE  :18380                            应用 API 与事件推送
  ├─ HTTP + WS   :9199                             官方组件回调与子进程 WS IPC Hub（vivorelay / vCamera / PCMode / vdfsClient 等）
  ├─ HTTP + Pipe :9200 / \\.\pipe\vivo_auth_server v7.2.1 vivoesService 鉴权密钥分发与心跳检测
  ├─ RPC         :9197                             vivoesService（SSDP / BLE 扫描、预连接、账号同步）
  ├─ WebDAV      :127.0.0.1:0 (动态端口)            内置 RFC 4918 虚拟盘符服务（net use 挂载 V:\）
  ├─ 设备控制    :10380                            设备侧 HTTPS/WSS 会话（心跳、文件、接力、笔记互通、相机信令、电脑模式授权）
  ├─ 投屏/桌面流 :10381                            设备侧投屏 / 电脑模式 / 共享摄像头视频流通道
  ├─ VDFS IPC    :5678 / :5679                     官方 vdfs.exe / vdfsServer.exe（Dokan2）虚拟文件系统通道
  ├─ 键鼠协同    :8904 (PC) / :8903 (设备)          vivorelay 键鼠与协同剪贴板通道
  └─ 云端跨网    wss://x-trans.vivo.com/trans/v2/ws Protobuf 3 跨网信令网关 & https://x-trans.vivo.com/forward 文件转发
```

| 端口 / 管道 / 地址 | 方向 | 用途 |
| :--- | :--- | :--- |
| `18380` | 本机 | 应用 UI 与 REST / SSE 接口（被占用时自动递增重试） |
| `9199` | 本机 | 官方组件回调服务、`vdfsClient` IPC 与 `/api/mirror/stream` WS |
| `9200` / `\\.\pipe\vivo_auth_server` | 本机 | v7.2.1+ `vivoesService` 签名鉴权主机网关与信任管道 |
| `9197` | 本机 | `vivoesService_x64.exe` 的 `<len>#<json>` RPC（v7.2.1 需携带 Bearer HMAC） |
| `127.0.0.1:0` | 本机 | 内置 RFC 4918 WebDAV 服务（挂载为 Windows `V:\` 等盘符） |
| `5678` / `5679` | 双向 | VDFS Dokan2 虚拟磁盘客户端/服务端通道 |
| `10380` | 设备 | 连接会话状态机（版本 / 基础信息 / 心跳 / 业务信令） |
| `10381` | 设备 | 官方投屏、手机端电脑模式与摄像头采集流端口 |
| `8903` / `8904` | 双向 | `vivorelay.exe` 键鼠协同通道 |
| `x-trans.vivo.com` | 出站 | 云端跨网远程互联 WSS 信令（`/trans/v2/ws`）与 HTTPS 文件转发（`/forward`） |

---

## 目录结构

```text
vivo-connect-v1/
├─ docs/
│  └─ protocol.md              协议分析、端口/报文格式与排坑记录
├─ electron/
│  ├─ main.js                  Electron 主进程：主窗、系统托盘、投屏窗与悬浮顶底栏、接力弹窗、独立笔记窗、登录窗、拖拽导出与退出清理
│  ├─ main-preload.js          主窗口 preload（窗口控制、托盘/退出、外链打开、文件拖拽）
│  ├─ mirror-preload.js        投屏窗口 preload（置顶、等比锁窗、自动隐藏光标检测、多应用子窗 IPC）
│  ├─ mirror-topbar-preload.js 投屏贴边悬浮顶栏窗口 preload
│  ├─ mirror-navbar-preload.js 投屏贴边悬浮虚拟导航栏窗口 preload
│  ├─ relay-preload.js         任务接力悬浮弹窗 preload
│  ├─ cloud-webview-preload.js 云盘 / 查找设备 Webview preload（`CloudSuiteServer` 桥接、下载与 STUN 过滤）
│  └─ login-preload.js         登录窗口 preload（提取登录态）
├─ public/
│  ├─ index.html               主界面（含全局 `/` 命令、字体与字号设置、独立相册、悬浮长椭圆侧边栏、自定义壁纸与磨砂玻璃 UI、全部业务页）
│  ├─ ai-assistant.html        独立窗口 AI 助手（流式输出、思考过程、随时中断、多会话抽屉、一键快捷工作流与人工确认卡片）
│  ├─ mirror.html              投屏窗口（WebCodecs / ADB 视频流与触控）
│  ├─ mirror-topbar.html       投屏独立贴边悬浮顶栏
│  ├─ mirror-navbar.html       投屏独立贴边悬浮虚拟导航栏（与顶栏统一动画）
│  ├─ ext-client.html          通用 Android Web 扩展屏客户端页面
│  └─ relay-popup.html         任务接力悬浮通知 / 来电语音弹窗
├─ src/
│  ├─ server.js                本地 HTTP / WS / SSE 服务与全部 API
│  ├─ device-registry.js       多设备注册表（设备键、复用、身份绑定、去重）
│  ├─ device-history.js        历史常用设备持久化存储（近场发现列表集成）
│  ├─ vivo-connector.js        10380 会话状态机
│  ├─ cloud-proto.js           零依赖 Protobuf 3 编解码（云端 MessageBase / ForwardMessage）
│  ├─ cloud-connect.js         云端跨网远程互联管理器（代理探测、VPush 唤醒、文件转发）
│  ├─ vdfs-manager.js          官方 VDFS（vdfs.exe / vdfsServer.exe）Dokan2 虚拟磁盘管理器
│  ├─ webdav-drive.js          内置 RFC 4918 WebDAV 服务与 Windows 盘符挂载管理器（V:\）
│  ├─ vivoes-auth.js           9200 + 命名管道 v7.2.1 鉴权服务端
│  ├─ vivoes-bridge.js         9197 RPC 客户端（自动签名与 401 刷新重试）
│  ├─ service-manager.js       vivoesService 生命周期管理与 UAC 提权自启
│  ├─ callback-server.js       9199 回调与 WS Hub
│  ├─ web-mirror.js            WebCodecs / ADB 投屏调度与会话管理
│  ├─ screen-mirror.js         原生 vivoScreen 投屏封装
│  ├─ pc-mode.js               手机端电脑模式管理器（PCMode.exe + 授权/IPC）
│  ├─ ext-screen.js            原生 VivoExtScreen 扩展屏封装
│  ├─ web-ext-screen.js        通用 Android Web 扩展屏管理器
│  ├─ task-relay.js            任务接力引擎（来电、验证码、通知聚合、图片接力）
│  ├─ adb-task-relay.js        通用 Android ADB 通知/接力桥接
│  ├─ keymouse-manager.js      键鼠协同控制器（vivorelay.exe + SHADOW_LIKE）
│  ├─ camera-share.js          共享摄像头管理器（vCamera.exe + Filters.dll 驱动检查）
│  ├─ vivo-tws-protocol.js     vivo / iQOO TWS GAIA 协议（含 TWS 5 Hi-Fi 至臻大师音效）与 41 型号能力表
│  ├─ oppo-tws-protocol.js     OPPO / 一加 / realme OPO v1 协议与 60 型号能力表
│  ├─ huawei-tws-protocol.js   华为 / HONOR SPP（0x5A）协议与 21 型号能力表
│  ├─ vivo-tws-manager.js      耳机专区多品牌蓝牙枚举、RFCOMM/SPP 会话管理与状态同步
│  ├─ clipboard-sync.js        多设备剪贴板同步（含键鼠协同互斥）
│  ├─ adb-clipboard.js         通用 Android ADB 双向剪贴板同步
│  ├─ file-manager.js          文件管理客户端、缩略图、无限大小传输与电脑接收目录
│  ├─ adb-manager.js           ADB 设备发现、无线调试、配对与离线自动清理
│  ├─ adb-evdev-grab.js        纯 JS 生成 DEX EvdevGrab 工具（ADB 熄屏期间物理触控屏蔽）
│  ├─ adb-mirror.js            ADB screenrecord 备选视频流
│  ├─ scrcpy-mirror.js         scrcpy 视频流、控制注入、LCD 背光恢复、熄屏保控与多应用 new_display
│  ├─ ssdp-scanner.js          局域网设备发现
│  ├─ qr-connect.js            扫码连接会话
│  ├─ vivo-account.js          账号凭证持久化
│  ├─ note-export.js           原子笔记 Markdown 双向转换与纯 JS 多格式导出
│  ├─ vivo-notes.js            原子笔记云端读写、OriginOS 富文本与连续互通
│  ├─ vivo-calendar.js         日历四视图数据源、云端同步与 ICS 导出
│  ├─ vivo-recorder.js         录音双源同步与在线试听
│  ├─ global-search.js         全局搜索聚合引擎（本地缓存检索 + 多设备文件并发搜索与超时降级）
│  ├─ ai-assistant.js          AI 助手后端（OpenAI SSE 流式解析、工具调用确认闭环、中断控制与 `ai-sessions.json` 多会话持久化）
│  ├─ battery-monitor.js       设备/耳机低电量与充满提醒状态机（迟滞防抖、演示模式脱敏）及托盘电量汇总文本构建
│  ├─ remote-pc.js             vivo 远控 PC 零 PowerShell 检测、合规脱离控制台启动与独立生命周期解耦
│  ├─ app-prefs.js             桌面偏好持久化（托盘/退出、开机自启、自动无线 ADB、演示模式、壁纸与预设、字体/字号/导入字体、侧边栏显示与排序、>5 GB 提醒、自动检测更新）
│  ├─ app-updater.js           版本比较与 GitHub Releases 更新检测
│  └─ ws-client.js             轻量原生 WS 客户端（含 HTTP CONNECT 代理隧道与 ALPN http/1.1）
├─ scripts/
│  ├─ build-exe.js             打包脚本（组装 Electron、精简原生组件与可选 vdfs，含占用重试提示）
│  ├─ build-bt-helper.js       Windows 蓝牙控制辅助程序编译脚本
│  ├─ pack-release.js          GitHub 公开无官方二进制版 / 完整版 Release .zip 一键打包脚本
│  ├─ pack-installer.js        Inno Setup 6 单文件安装程序打包脚本（LZMA2 固实压缩）
│  └─ bt-helper/               自研零依赖 C# Windows 蓝牙 P/Invoke 桥接源码（vivo-bt-helper.exe）
├─ test/protocol.test.js       协议与模块回归测试（94 项）
├─ vendor/adb/                 scrcpy-server.jar（Apache-2.0）
└─ start.bat                   免安装启动（node src/server.js --open）
```

---

## 环境要求

- Windows 10 / 11 x64
- Node.js（建议 18 及以上）与 npm
- 官方组件（放在与本项目同级的 `../pcsuite/`，打包与运行时会自动查找）：
  - `pcsuite/vivoesService/x64/vivoesService_x64.exe`
  - `pcsuite/adb_41/adb.exe`（或 `pcsuite/adb/adb.exe`）
  - `pcsuite/vivoScreen/vivoScreen.exe` 与 `pcsuite/vivoScreen/PCMode.exe`
  - `pcsuite/vivoExtScreen/VivoExtScreen.exe`
  - `pcsuite/vivorelay/vivorelay.exe`
  - `pcsuite/vivoCamera/vCamera.exe`（及同目录依赖 DLL）
  - `pcsuite/drivers/plugins/x64/camera/Filters.dll`（及 `win32/camera/Filters.dll`）
  - `pcsuite/vdfs/`（可选：`vdfs.exe`、`vdfsServer.exe`、`dokan2.dll`；缺失时仍可使用内置 WebDAV `V:\` 虚拟盘符）
  - `vendor/adb/scrcpy-server.jar`（已内置）

> 本仓库**不包含**上述 vivo 官方二进制、驱动与配套 APK。请从官方 vivo 办公套件安装目录自行复制到 `../pcsuite/` 对应位置；`vendor/adb/scrcpy-server.jar` 已随仓库提供。

---

## 安装与运行

```bash
# 安装依赖
npm install

# 启动 Electron 客户端
npm start

# 或者：只启动本地服务，用 Edge --app 窗口打开界面
npm run serve

# Windows 下也可直接双击
start.bat
```

界面默认地址：`http://127.0.0.1:18380`

---

## 使用流程

1. **登录（可选）**：设置或连接页登录 vivo 账号，同账号设备可自动预连接、使用云端跨网远程互联，并同步笔记 / 日历 / 录音。
2. **连接设备**：进入「连接中心」，通过扫码 / 预连接扫描 / USB 或无线 ADB（含通用 Android）/ 局域网扫描 / 云端跨网互联建立连接；若后台 `vivoesService` 未启动，点击提示横幅可一键 UAC 提权启动。
3. **虚拟磁盘 & 独立相册**：连接设备（包括云端跨网设备）后，在首页卡片点击「虚拟磁盘」一键挂载 Windows 盘符（`V:\`）；在侧边栏进入「相册」按相册分类浏览缩略图与视频封面，支持直接拖出到资源管理器或聊天框。
4. **投屏 / 电脑模式 / 扩展屏**：在首页卡片点击「投屏」（引擎由下拉框决定）；手机端可开启「电脑模式」；「扩展屏」支持原生 `VivoExtScreen` 与通用 Android Web 扩展屏。
5. **键鼠协同 & 任务接力**：平板支持时开启「键鼠协同」并拖拽排列屏幕位置；任务接力可按设备开关，来电 / 验证码 / 通知 / 图片自动弹窗。
6. **共享摄像头**：进入「共享摄像头」注册 `Filters.dll` 驱动后，选择镜头与画质参数即可在会议软件或应用内预览使用。
7. **外观与壁纸**：在左下角「设置」中上传自定义壁纸、调节模糊度 / 亮度 / 不透明度、切换「以自定义背景取色」，并配置关闭行为（最小化到系统托盘 / 退出应用）与大文件（>5 GB）提醒开关。

### 关于平板投屏与电脑模式

- 平板端 vivo 办公套件没有 `10381` 投屏端口，因此 **WebCodecs 与原生 vivoScreen 不支持平板投屏**，平板走 **ADB 低延迟投屏**。
- 平板端固件未实现 `pc_mode_authrity` 电脑模式协议，客户端已自动仅对手机显示「电脑模式」入口。

---

## API 概览

所有接口均挂在 `http://127.0.0.1:18380` 下，返回 JSON（部分流/导出接口除外）。

| 分组 | 接口 |
| :--- | :--- |
| 状态 / 连接 | `GET /api/status`、`GET /api/events`（SSE）、`POST /api/active-slot`、`POST /api/disconnect`、`POST /api/window/focus` |
| 扫描 / 常用设备 | `GET /api/usb/devices`、`POST /api/usb/connect`、`GET /api/lan/devices`、`POST /api/lan/scan`、`POST /api/lan/connect`、`POST /api/es/*`（含 `/start-service`）、`GET /api/devices/saved`、`POST /api/devices/quick-connect`、`/auto-reconnect`、`/saved/update`、`/saved/delete` |
| 云端跨网互联 | `GET /api/cloud/status`、`/devices`、`/traffic`、`POST /api/cloud/connect-ws`、`/disconnect-ws`、`/connect-device`、`/disconnect-device`、`/probe` |
| 虚拟磁盘（VDFS / WebDAV） | `GET /api/vdfs/status`、`POST /api/vdfs/start`、`/stop`、`/open-file`、`/open-folder`、`GET /api/drive/status`、`POST /api/drive/mount`、`/unmount`、`/open` |
| 投屏 | `POST /api/mirror/start`、`/stop`、`/reconfigure`、`/screen-off`、`GET /api/mirror/apps`、`POST /api/mirror/subwindow/open`、`WS /api/mirror/stream?slot=` |
| 手机端电脑模式 | `GET /api/pcmode/status`、`POST /api/pcmode/start`、`/stop`、`/settings` |
| 扩展屏 | `POST /api/extscreen/start`、`/stop`、`GET /api/extscreen/web/status`、`POST /api/extscreen/web/start`、`/stop` |
| 键鼠协同 | `GET /api/keymouse/status`、`POST /api/keymouse/start`、`/stop`、`/dialog-select`、`/positions` |
| 共享摄像头 | `GET /api/camera/status`、`POST /api/camera/start`、`/stop`、`/config`、`/state`、`/enable-phone`、`/install-driver`、`/uninstall-driver` |
| 耳机专区 | `GET /api/tws/status`、`POST /api/tws/discover`、`/connect`、`/disconnect`、`/refresh`、`/noise`、`/eq`、`/spatial`、`/game`、`/wear-detection`、`/find`、`/multipoint`、`/local-bt` |
| 任务接力 | `GET /api/relay/status`、`POST /api/relay/config`、`/device-toggle`、`/call/action`、`GET /api/relay/call/audio`、`POST /api/relay/history/clear`、`/history/delete` |
| 剪贴板 | `GET /api/clipboard/status`、`POST /api/clipboard/toggle`、`/push` |
| 文件与相册 | `POST /api/fm/list`、`/upload`、`/download-batch`、`/save-to-pc`、`/mkdir`、`/rename`、`/delete`、`/auth`、`/drop-send`、`/open-native`、`/prepare-drag`、`/incoming-decision`、`GET /api/fm/download`、`/search`、`/thumb`、`GET|POST /api/fm/receive-config`、`/open-folder` |
| 全局搜索 | `GET /api/search/global?q=&limit=&includeDevices=` |
| AI 助手 | `POST /api/ai/open-window`、`GET|POST /api/ai/config`、`POST /api/ai/test`、`GET /api/ai/session`、`GET|POST /api/ai/sessions`、`PATCH|DELETE /api/ai/sessions/:id`、`POST /api/ai/chat`、`/chat/stream`（SSE）、`/chat/abort`、`POST /api/ai/action/decide`、`/action/decide/stream`（SSE）、`POST /api/ai/session/clear` |
| 笔记 / 文档 / 日历 / 录音 | `GET|POST /api/notes/*`、`GET|POST /api/docs/*`、`GET|POST /api/calendar/*`、`GET|POST /api/recorder/*`（含云端转写与 AI 纪要） |
| 远控 PC 联动 | `GET /api/remote-pc/status`、`POST /api/remote-pc/launch` |
| ADB | `GET /api/adb/mdns`、`POST /api/adb/connect`、`/wireless-connect`、`/wireless-auto`、`/wireless-disconnect`、`/wireless-pair`、`/tcpip`、`/transport` |
| 账号与云服务 SSO | `GET /api/account`、`POST /api/account/login`、`/logout`、`/cloud-sso-url`、`POST /api/qr/create`、`/cancel` |
| 应用、壁纸、字体、命令与更新 | `GET /api/app/info`、`GET|POST /api/app/prefs`、`GET|POST|DELETE /api/app/wallpaper`、`GET|POST|DELETE /api/app/font`、`POST /api/app/command/disconnect-all`、`/restart`、`/factory-reset`、`GET /api/app/check-update` |
| 调试 | `POST /api/ws/send`、`POST /api/http/probe` |

---

## 测试与打包

```bash
# 回归测试（94 项：连接握手、v7.2.1 鉴权、云端 Protobuf 跨网与代理回退、VDFS IPC 与 WebDAV 盘符挂载、云盘/查找设备 SSO、原子笔记云端文档、远控 PC 检测与独立生命周期解耦、全局搜索聚合与 `/` 快捷命令、AI 助手确认闭环/流式输出/中断/多会话持久化、全局字体字号与本地字体导入、托盘电量汇总与低电量提醒、开机自启、纯 Node UDP mDNS 自动无线 ADB 与电量读取、任务接力应用过滤与勿扰时段、投屏/多应用子窗、ADB 熄屏 EvdevGrab 与多品牌适配、独立相册与无限传输、电脑模式、扩展屏、键鼠协同、共享摄像头、三品牌耳机含 TWS 5 Hi-Fi 至臻大师音效、原子笔记/日历/录音云端转写、全局演示模式、壁纸预设持久化与更新检测、自定义侧边栏与排序、安装脚本生成等）
npm test

# 打包 Windows x64 免安装运行目录
npm run pack

# 打包 GitHub 公开 Release 压缩包（自动排除官方闭源组件含 vdfs/，保留 scrcpy-server.jar 并附带 setup-components.ps1 + .sha256）
npm run pack:release

# 打包包含全部官方组件的完整绿色版压缩包（仅建议用于个人备份或私有分发）
npm run pack:release:full

# 打包 Inno Setup 6 单文件安装程序（LZMA2 固实压缩，自动裁剪无用 Chromium 语言包）
npm run pack:installer
npm run pack:installer:full

# 可选参数：跳过重新编译直接使用现有 dist/，或自定义发布版本号
npm run pack:release -- --skip-build --tag=v1.2.5
npm run pack:release:full -- --skip-build --tag=v1.2.5
npm run pack:installer -- --skip-build --tag=v1.2.5
npm run pack:installer:full -- --skip-build --tag=v1.2.5
```

产物：

```text
dist/vivo-connect-win32-x64/vivo-connect.exe
release/vivo-connect-<tag>-win32-x64-nobin.zip (+ .sha256)
release/vivo-connect-<tag>-win32-x64-full.zip  (+ .sha256)
release/vivo-connect-<tag>-win32-x64-setup-nobin.exe (+ .sha256)
release/vivo-connect-<tag>-win32-x64-setup-full.exe  (+ .sha256)
```

> `pack:release` / `pack:release:full` 会自动结束占用 `dist/vivo-connect-win32-x64/` 的客户端及辅助进程（含 `vdfs` / `vdfsServer` 与位于 `dist/` 内的 `vivoesService_x64.exe`）后再打包。若 `npm run pack` 报 `EPERM`/`EBUSY`，请先从系统托盘完全退出客户端并执行 `adb.exe kill-server`。

---

## 已知限制

1. **多设备同时扩展屏不可用**：受官方 `VivoExtScreen.exe` / Windows 虚拟显示驱动单实例限制，同一时间只能有 1 台设备扩展（通用 Android 可另用 Web 扩展屏）。
2. **云端跨网 WebDAV 盘符当前为只读浏览/下载**：支持通过资源管理器浏览与读取/播放手机文件，但暂不支持经云端跨网通道执行 WebDAV `PUT` 写入上传（近场连接支持完整读写）。
3. **Windows 虚拟盘符依赖 `WebClient` 服务**：挂载 `V:\` 需要系统 `WebClient`（`MRxDAV`）服务运行；若服务被禁用，客户端会提示并提供 UAC 一键启动。
4. **平板功能差异**：平板端没有 `10381` 投屏与电脑模式服务，因此投屏需走 ADB 低延迟引擎，且「电脑模式」与「共享摄像头」仅面向手机开放。
5. **剪贴板仅支持文本**，暂不同步图片或文件。
6. **依赖官方原生组件**：`vivoesService_x64.exe`、`vivoScreen.exe`、`PCMode.exe`、`VivoExtScreen.exe`、`vivorelay.exe`、`vCamera.exe`、`Filters.dll`、`adb.exe` 及可选 `vdfs.exe`/`vdfsServer.exe` 以封装方式复用，未完全自研。

---

## 常见问题

- **启动提示 `vivoesService` 未启动**：官方系统服务默认按需启动（`DEMAND_START`）且带管理员清单，点击首页横幅中的「启动服务」并允许 UAC 提权即可自动设为自启并拉起；也可在未启动状态下继续使用 USB/无线 ADB 与云端跨网功能。
- **设备连不上**：确认手机 / 平板与电脑同一局域网、已登录同一 vivo 账号；首次连接需在设备端确认授权。请勿同时开启官方主界面（`pcsuite.exe`）抢占 `9199` / `9200` 端口。
- **云端跨网连接失败**：确认电脑与手机已登录同一 vivo 账号；客户端会自动尝试系统代理、`HTTP CONNECT` 隧道与直连回退；手机后台休眠时会通过 VPush 唤醒（首次握手约需数秒重试）。
- **虚拟磁盘根目录显示为空**：官方 Dokan2 `VDFS` 目录本身设计为按需直开路径（不列举全部文件）；浏览全部文件请打开客户端自动挂载的 WebDAV 真实盘符（如 `V:\`）。
- **平板投屏失败**：检查平板 ADB 是否在线，必要时在连接中心重新执行无线 ADB 配对。
- **共享摄像头未出现在会议软件**：确认已在「共享摄像头」页面以管理员权限注册 `Filters.dll` 虚拟摄像头驱动。

---

## 致谢与许可（第三方开源与协议参考）

- 本仓库自有源代码以 **MIT** 许可证发布，详见 [`LICENSE`](LICENSE)。
- 感谢社区贡献者 **@Douwangz**（[PR #1](https://github.com/HanTangQWQ/vivo-connect-A-lightweight-client-for-vivo-Office-Kit/pull/1)）在多品牌 / 通用 Android ADB 生态适配与投屏稳定性修复方面的贡献。
- 耳机专区参考、移植与兼容了以下优秀开源项目的协议逆向成果与型号能力定义（相关多品牌 TWS 协议模块遵循 **GPL-3.0-only**）：
  - **vivotwscontrollerforwin11**（作者：芝士火腿肠拌饭，GPL-3.0-only）—— Windows 端多品牌耳机控制架构、vivo/OPPO/华为能力表与 UI 交互参考
  - **vivo / iQOO GAIA 协议**：**Zhaoyi-ya/TWS-Pods-PC**（GPL-3.0-only）、**FxRayHughes/vivopods-mac**、**FLuoXue/VivoPodsManager**、**HyperEars** 与枫溪博客《给 vivo 耳机写一个 Mac 控制台：VivoPods 与 VivoTWS 协议》
  - **OPPO / 一加 / realme OPO v1 协议**：**TIANLI0/EncoDeck**、**Swastik36/OPPO-Earbuds**、**Zhaoyi-ya/OppoPodsManager**（GPL-3.0）
  - **华为 / HONOR SPP 协议**：[melianmiko/OpenFreebuds](https://github.com/melianmiko/OpenFreebuds)（GPL-3.0）
- [`vendor/adb/scrcpy-server.jar`](vendor/adb/scrcpy-server.jar) 来自 [Genymobile/scrcpy](https://github.com/Genymobile/scrcpy)，遵循 **Apache-2.0** 许可证。
- `vivoesService_x64.exe`、`adb.exe`、`vivoScreen.exe`、`PCMode.exe`、`VivoExtScreen.exe`、`vivorelay.exe`、`vCamera.exe`、`Filters.dll`、`vdfs.exe`、`vdfsServer.exe` 等官方 / 第三方二进制**不随公开源码包分发**，需自行从官方 vivo 办公套件获取，相关权利归原厂商所有。
- 本项目仅用于协议研究与个人学习，与 vivo、OPPO、一加、realme、华为、荣耀、小米官方均无关联；使用本项目的风险由使用者自行承担。
