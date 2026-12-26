
# vivo 轻连（vivo-connect-v1） — v1.3.0

基于 vivo 办公套件（`pcsuite` v7.0.6 / v7.2.1）协议研究实现的轻量桌面客户端：**Electron + 本地 Node.js HTTP/WS 服务**，支持多台手机 / 平板与通用 Android ADB 设备并发互联，把投屏、手机端电脑模式、扩展屏、共享摄像头、键鼠协同、任务接力、剪贴板、文件互传、独立相册、云端跨网远程互联、虚拟磁盘（VDFS + WebDAV `V:\`）与原子笔记 / 日历 / 录音同步集中在一个 Material You 风格的磨砂玻璃界面里。相比官方套件，不再强制后台常驻与开机自启，实现了双端分设备剪贴板同步、ADB 低延迟并发投屏、LCD 熄屏背光恢复、手机屏幕扩展、v7.2.1 系统服务鉴权兼容与跨网远程互联。

- 本文件：应用的使用与开发说明。
- 协议分析、端口与报文格式的完整记录见 [`docs/protocol.md`](docs/protocol.md)。

> 本项目仅用于协议研究与个人学习，与 vivo、OPPO、一加、realme、华为、荣耀、小米等厂商官方无关。
> 本项目仍处于持续完善阶段，可作为 vivo 办公套件跨端互联协议与桌面端实现的参考。

---

## v1.3.0 更新亮点

- **全新「灵动轨环 V」淡色流体图标与启动动画**：
  - 统一生成矢量源稿 [`public/icon.svg`](public/icon.svg)、高清 [`public/icon.png`](public/icon.png) 及 16–256px 七档多尺寸 [`assets/icon.ico`](assets/icon.ico)，覆盖窗口/任务栏、系统托盘、桌面通知、左上角标题栏、关于页、网页 favicon 与打包 `.exe` / 安装程序；
  - 新增与新图标联动的开屏启动动画（柔光扩散、弹性落位、星轨描边绘制、节点沿轨滑行与字标微光扫过），首屏就绪后平滑虚化退场，支持点击/`Esc` 立即跳过，自动适配暗/亮主题、独立笔记窗口与「性能设置 → 关闭软件动画」。
- **顶部「音乐显示」与动态舞台歌词**：
  - 接入 **Android 16+ AppFunctions**（优先读取歌词/封面/进度/控制）+ **通用 ADB MediaSession** 兜底 + **Windows 本机媒体（SMTC）**，支持多设备/智能源切换与实时播放控制；
  - 支持「详细 / 简洁」两种横条形态与「歌词 / 歌名」显示切换，展开面板提供专辑信息、超长标题滚动、实时音乐可视化波浪、径向渐晕遮罩及底部**双槽交替舞台歌词**（渐显放大、主题辉光、单次定时速流星轨迹，可自定义开关/字号/靠近 X & Y 轴程度/单行或多行）；
  - 顶部横条宽度、展开面板全局缩放均可自定义，打开全局搜索时横条平滑收起为小椭圆。
- **动态取色体系与界面视觉升级**：
  - 全局取色新增「以音乐封面取色」与「Windows 强调色取色」，音乐显示区域支持独立跟随软件或封面取色并带过渡动画；
  - 无自定义壁纸时启用柔和氛围光球并无缝蔓延至标题栏；全界面按钮、横条、列表与表格支持主题色触摸光效，消除标题栏窗口按钮点击残留焦点框；
  - 设置「通用与窗口行为」新增「自定义标题栏功能」（独立开关全局搜索、AI 助手、音乐横条），「外观与主题」支持对称缩放全局搜索栏宽度；
  - 侧边栏、全局搜索、日历视图与笔记本列表统一接入平滑滑动指示器；修复浅色模式当前歌词对比度、行内 `<code>` / 等宽字体中文未跟随自定义字体等问题。
- **设置二级分类重构与「性能」设置**：
  - 设置页升级为分类卡片二级进入结构并配过渡动画；
  - 新增「性能」类别：支持开关软件动画、开关触摸光效、以及禁用 GPU 硬件加速（重启生效）。
- **AI 助手增强与全局 `/` 快捷命令**：
  - AI 助手独立窗口默认贴靠主窗口右侧并排不重叠，支持 SSE 流式输出、随时中断、多会话本地持久化与快捷工作流；
  - 全局搜索栏输入 `/` 进入命令模式：`/debug on|off`、`/restart`、`/restart all`、`/disconnect`、`/factory reset`（确认后保留已传输文件）、`/update`。
- **桌面体验与稳定性修复**：
  - 常驻 Windows 系统托盘实时汇总手机/平板/耳机电量，支持低电量与耳机充满桌面提醒（通知署名统一为 `vivo 轻连`）；
  - 启动自动预连接改为多设备 3 轮轮询策略（单设备失败后先尝试其他设备），记住并恢复主窗口大小与最大化状态，退出时自动断开无线 ADB；
  - 修复任务接力弹窗多条通知并发时未逐条计时消失的问题，并新增应用过滤与勿扰时段设置；
  - 修复键鼠协同 `SHADOW_LIKE` 握手丢失登录账号信息（`getPublicAccount()`）的问题，并在未连接 `8904` 通道时给出明确超时原因；
  - **版本升级**：应用版本号由 `v1.2.5` 升级至 `v1.3.0`，回归测试扩充至 **99 项**。

---

## v1.2.5 更新亮点

- **顶部标题栏全局搜索**：在标题栏中央集成搜索框，聚合检索 **快捷功能 + 原子笔记 + 云端文档 + 已连接手机/平板文件 + 日历日程 + 录音机 + 设备相册**。
- **原子笔记云端「文档」模块**：新增独立「文档」入口，接入官方云端同步文档接口，支持 **全部 / PDF / Word / Excel / PPT / TXT** 分类。
- **vivo 云盘/查找设备/远控 PC**：增加到更多云服务类别中，**远控pc因为占储存太多不进行移植，故检测到了有安装软件才会显示**。
- **AI功能**：新增ai功能，需自己接api。(感觉没什么用)
- **侧边栏自定义排序**：设置中可以调整顺序和选择显示哪些功能。
- **字体与字号修改**：支持自定义软件字体和字号。
- **自定义壁纸预设持久化**：关闭自定义壁纸时自动保存当前壁纸状态，切回手动主题色，重新开启或重启应用后完整恢复。
- **启动时自动检测更新**：新增「启动时自动检测更新」开关。
- **界面显示优化**：首页设备信息精简，支持adb下电量显示，并修复总存储容量换算显示。
- **版本升级**：应用版本号由 `v1.2.0` 升级至 `v1.2.5`。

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
| 全局搜索 | 顶部标题栏居中胶囊搜索框（`Ctrl+K`），聚合快捷功能、笔记、文档、已连接手机/平板文件（含「跳转到」/「进入」/「下载」）、日历、录音与相册 |
| 日历同步 | 年/月/周/日程列表四视图、中国农历/节日/二十四节气、日历源颜色筛选、侧边详情抽屉、云端双向新建/编辑/删除及 `.ics` 导出 |
| 录音机同步 | 整合 vivo 云端录音（含转写/纪要）与已连接设备 `/Recordings/Record` 直读扫描，支持 HTTP `206 Range` 在线试听与删除 |
| 音乐显示 | 顶部居中左侧集成跨端音乐胶囊与展开面板（Android 16+ AppFunctions / ADB MediaSession / Windows 本机 SMTC），支持封面/歌名/歌手/专辑/实时歌词/进度/红心/循环模式、详细/简洁切换、歌名/歌词切换、实时可视化波浪、径向渐晕与底部双槽交替舞台歌词（定时速流星轨迹） |
| AI 助手与 `/` 命令 | 独立窗口默认贴靠主窗口右侧，兼容 OpenAI 接口，支持 SSE 流式输出、随时中断、多会话持久化、快捷工作流与敏感操作人工确认；全局搜索栏输入 `/` 可直接执行 `/debug`、`/restart`、`/disconnect`、`/factory reset`、`/update` |
| 外观、壁纸与性能设置 | vivo 账号登录与昵称/头像展示、深/浅色模式 + 手动/壁纸/封面/Windows 强调色取色 + **自定义背景壁纸预设持久化**、本地字体导入与字号缩放、无壁纸氛围光球与触摸光效、二级分类设置页、**性能开关（软件动画 / 触摸光效 / 禁用 GPU 加速）**、自定义标题栏与侧边栏显示及排序、常驻系统托盘与低电量/耳机充满提醒、记住窗口大小、启动自动检测更新与 `v1.3.0` 关于页 |

---

## 架构与端口

```text
Electron 主进程 (electron/main.js)
  ├─ 主窗口     ──► http://127.0.0.1:18380          首页 / 相册 / 连接中心 / 文件 / 笔记 / 日历 / 录音 / 共享摄像头 / 耳机专区 / 设置 / 日志
  ├─ 投屏窗口   ──► http://127.0.0.1:18380/mirror.html?slot=... (+ mirror-topbar.html / mirror-navbar.html 独立悬浮顶底栏)
  ├─ 接力弹窗   ──► http://127.0.0.1:18380/relay-popup.html
  ├─ Web 扩展屏 ──► http://127.0.0.1:18380/ext-client.html
  ├─ 独立笔记窗 ──► 独立原子笔记编辑窗口
  ├─ 系统托盘   ──► 关闭主面板可选最小化至右下角托盘图标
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
├─ assets/
│  └─ icon.ico                 应用多尺寸 Windows 图标（16–256px）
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
│  ├─ icon.svg                 「灵动轨环 V」主矢量图标源稿
│  ├─ icon.png                 512×512 高清透明圆角图标
│  ├─ index.html               主界面（含开屏启动动画、音乐显示与舞台歌词、独立相册、悬浮胶囊侧边栏、壁纸/字体/性能设置、全部业务页）
│  ├─ ai-assistant.html        独立 AI 助手窗口（流式对话、多会话、快捷工作流、确认卡片）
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
│  ├─ adb-music.js             Android 16+ AppFunctions / MediaSession 音乐识别与控制
│  ├─ adb-music-visualizer.js  实时音乐可视化频谱分析
│  ├─ pc-music.js              Windows 本机媒体（SMTC）识别与控制
│  ├─ ai-assistant.js          独立 AI 助手（流式输出、中断、多会话持久化、工具确认与快捷工作流）
│  ├─ battery-monitor.js       设备/耳机电量监控、低电量与充满提醒
│  ├─ global-search.js         全局搜索聚合引擎（本地缓存检索 + 多设备文件并发搜索与超时降级）
│  ├─ remote-pc.js             vivo 远控 PC 零 PowerShell 检测、合规启动与 `:9199` `/remoteControl` IPC 优雅关闭
│  ├─ app-prefs.js             桌面偏好持久化（托盘/退出、壁纸与预设快照、手动主题色、侧边栏显示与排序、>5 GB 提醒、自动检测更新）
│  ├─ app-updater.js           版本比较与 GitHub Releases 更新检测
│  └─ ws-client.js             轻量原生 WS 客户端（含 HTTP CONNECT 代理隧道与 ALPN http/1.1）
├─ scripts/
│  ├─ build-exe.js             打包脚本（组装 Electron、嵌入 icon.ico、精简原生组件与可选 vdfs，含占用重试提示）
│  ├─ generate-icons.js        矢量 SVG → PNG / 多尺寸 ICO 自动生成与 resedit 校验脚本
│  ├─ build-bt-helper.js       Windows 蓝牙控制辅助程序编译脚本
│  ├─ pack-release.js          GitHub 公开无官方二进制版 / 完整版 Release .zip 一键打包脚本
│  ├─ pack-installer.js        Inno Setup 6 单文件安装程序打包脚本（LZMA2 固实压缩，自动绑定 icon.ico）
│  └─ bt-helper/               自研零依赖 C# Windows 蓝牙 P/Invoke 桥接源码（vivo-bt-helper.exe）
├─ test/protocol.test.js       协议与模块回归测试（99 项）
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
| 笔记 / 文档 / 日历 / 录音 | `GET|POST /api/notes/*`、`GET|POST /api/docs/*`、`GET|POST /api/calendar/*`、`GET|POST /api/recorder/*` |
| 远控 PC 联动 | `GET /api/remote-pc/status`、`POST /api/remote-pc/launch` |
| ADB | `POST /api/adb/connect`、`/wireless-connect`、`/wireless-disconnect`、`/wireless-pair`、`/tcpip`、`/transport` |
| 账号与云服务 SSO | `GET /api/account`、`POST /api/account/login`、`/logout`、`/cloud-sso-url`、`POST /api/qr/create`、`/cancel` |
| 音乐显示 | `GET /api/adb/music/state`、`/cover`、`/app-icon`、`/spectrum`、`POST /api/adb/music/refresh`、`/device`、`/control` |
| AI 助手与 `/` 命令 | `GET|POST /api/ai/config`、`GET|POST /api/ai/sessions`、`PATCH|DELETE /api/ai/sessions/:id`、`POST /api/ai/chat`、`/chat/stream`、`/chat/abort`、`/action/decide`、`/open-window`、`POST /api/app/command/disconnect-all`、`/restart`、`/factory-reset` |
| 应用、字体、壁纸与更新 | `GET /api/app/info`、`GET|POST /api/app/prefs`、`GET|POST|DELETE /api/app/font`、`GET|POST|DELETE /api/app/wallpaper`、`GET /api/app/check-update` |
| 调试 | `POST /api/ws/send`、`POST /api/http/probe` |

---

## 测试与打包

```bash
# 回归测试（99 项：连接握手、v7.2.1 鉴权、云端 Protobuf 跨网与代理回退、VDFS IPC 与 WebDAV 盘符挂载、云盘/查找设备 SSO、原子笔记云端文档、远控 PC 检测与优雅关闭握手、全局搜索与 `/` 命令、音乐显示与舞台歌词、AI 流式输出与多会话、字体导入与性能设置、图标资源/启动动画与打包脚本、投屏/多应用子窗、ADB 熄屏 EvdevGrab 与多品牌适配、独立相册与无限传输、电脑模式、扩展屏、任务接力与勿扰、键鼠协同、共享摄像头、三品牌耳机含 TWS 5 Hi-Fi 至臻大师音效、原子笔记/日历/录音、壁纸预设持久化与更新检测、自定义标题栏/侧边栏与排序等）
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
npm run pack:release -- --skip-build --tag=v1.3.0
npm run pack:release:full -- --skip-build --tag=v1.3.0
npm run pack:installer -- --skip-build --tag=v1.3.0
npm run pack:installer:full -- --skip-build --tag=v1.3.0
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
