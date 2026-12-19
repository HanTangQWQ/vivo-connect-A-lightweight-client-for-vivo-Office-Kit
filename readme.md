<img width="1315" height="955" alt="屏幕截图 2026-12-19 140152" src="https://github.com/user-attachments/assets/ac51450d-9a3a-435b-9022-b7d5b5aa141a" />

# vivo 轻连（vivo-connect-v1） — v1.1.5

基于 vivo 办公套件（`pcsuite` v7.0.6 / v7.2.1）协议研究实现的轻量桌面客户端：**Electron + 本地 Node.js HTTP/WS 服务**，支持多台手机 / 平板并发互联，把投屏、手机端电脑模式、扩展屏、共享摄像头、键鼠协同、任务接力、剪贴板、文件互传与原子笔记 / 日历 / 录音同步集中在一个 Material You 风格的界面里。相比官方套件，不再启动后台常驻与强制开机自启，实现了双端分设备剪贴板同步、ADB 低延迟平板与手机并发投屏、LCD 熄屏背光恢复、手机屏幕扩展、v7.2.1 系统服务鉴权兼容以及原子笔记 OriginOS 富文本/连续互通。

- 本文件：应用的使用与开发说明。
- 协议分析、端口与报文格式的完整记录见 [`docs/protocol.md`](docs/protocol.md)。

> 本项目仅用于协议研究与个人学习，与 vivo、OPPO、一加、realme、华为、荣耀官方无关。
> 本项目仍处于持续完善阶段，可作为 vivo 办公套件跨端互联协议与桌面端实现的参考。

---

## v1.1.5 更新亮点

- **一设备多应用窗口（WebCodecs + ADB 双引擎）**：投屏顶栏电源键左侧新增纯图标「新建窗口打开」按钮；WebCodecs（`10381`）复用主控制通道结合 `/mirror/app_screens` 与 `BG_CAST:` 一键分窗，ADB 低延迟通过 `scrcpy` `new_display` 与应用列表启动独立虚拟显示窗口，并排弹出且关闭主投屏窗时自动级联关闭子窗。
- **投屏窗口全面焕新（无边框等比锁窗、自动隐藏顶底栏、方向切换与双模式截屏）**：
  - 独立投屏窗升级为无边框铺满画面并严格按画面比例缩放（横竖屏切换消除黑边并记忆各自窗口尺寸）。
  - 顶栏/底栏精简重构（「置顶」移入 `⋮` 更多菜单，顶栏保留新建窗口 / 电源 / 更多，底栏调整为 `音量− | 返回 | 主页 | 任务 | 音量+`），`⋮` 菜单新增「自动隐藏标题栏 / 自动隐藏虚拟导航栏」开关（主进程 OS 光标检测防闪烁，悬停渐现、移开渐隐）。
  - 新增「屏幕方向」切换（默认 / 左横屏 / 右横屏，同步适配画面旋转、窗口比例与触控坐标）以及「电脑截图 / 手机截屏」双模式截屏。
- **ADB 低延迟电源键硬件熄屏保控**：点击投屏电源键立即硬件熄屏并保持电脑流畅控制，同时通过零依赖纯 JS 生成的 DEX 工具 `EvdevGrab`（`EVIOCGRAB`）屏蔽手机物理触控防误触；再次点击电脑电源键或按手机实体电源键即可可靠亮屏并恢复触控。
- **原子笔记 Markdown 双向编辑与多格式导出**：支持富文本 / Markdown 双向转换与实时分栏预览、`# ` / `> ` / `- ` / `[] ` / `---` 快捷输入及本地 `.md` 导入；新增带平滑展开动效的「导出」下拉菜单，零外部依赖支持导出高清 **图片（`.png`）**、**Word（`.docx`，内嵌图片）**、**纯文本（`.txt`）** 与 **Markdown（`.md` / 含附件 `.zip`）**。
- **共享摄像头取消注册驱动**：共享摄像头页面新增「取消注册驱动」按钮，支持停止推流并提权调用 `regsvr32 /u` 卸载虚拟摄像头驱动注册项。
- **版本与更新检测**：应用版本号升级至 `v1.1.5`。

---

## 功能特性

| 模块 | 说明 |
| :--- | --- |
| 多设备连接 | 以 `phone` / `pad` 为主通道，后续同类型设备自动分配 `phone-2` / `pad-2` 等动态槽位，可同时连接多台手机与平板 |
| 连接方式 & v7.2.1 兼容 | 同账号自动预连接、扫码连接、USB（ADB）、局域网 SSDP / BLE 扫描、无线 ADB 配对；内置 `vivoes-auth` 命名管道与签名鉴权，兼容官方 v7.2.1 `vivoesService_x64.exe` |
| ADB 通道 | 自动识别并标注「有线 ADB / 无线 ADB」；同一台设备两条通道同时在线时默认优先有线，可在连接中心手动切换，切换时无缝重启投屏会话 |
| 投屏 | 三种引擎：WebCodecs（`10381` 官方通道，硬解优先，失败自动软解）、ADB 低延迟（`scrcpy-server` v5.0.1 / `screenrecord`）、原生 `vivoScreen.exe`；采用无边框独立窗口，支持**一设备多应用窗口**（WebCodecs `/mirror/app_screens` + `BG_CAST` 一键分窗，ADB `scrcpy` `new_display` + 应用列表启动）、画质 / 帧率 / 音频播放端调节、电源一键控制、窗口最前端置顶固定、**自动隐藏标题栏与虚拟导航栏（悬停渐现/移开渐隐）**、**屏幕方向切换（默认 / 左横屏 / 右横屏，自动适配窗口比例与触控坐标）**，以及**电脑截图 / 手机截屏**双模式 |
| 手机端电脑模式 | 仅限手机端，封装 `PCMode.exe` 与 `pc_mode_authrity` 授权握手，在设置中支持切换声音输出设备（电脑/手机）与文件打开方式（每次询问/优先电脑应用/优先手机打开） |
| 扩展屏 | 调用 `VivoExtScreen.exe` 生成 Windows 虚拟显示器，支持平板及手机扩展；受驱动单实例限制，同一时间仅 1 台设备扩展，切换时自动接管 |
| 任务接力 | 支持来电接力（WebCodecs AAC-ADTS 通话语音）、验证码识别与自动复制、应用通知图标缓存与同账号手机/平板聚合去重、截图与拍照图片接力；提供独立悬浮弹窗、分设备接力开关及单条/批量清空记录 |
| 键鼠协同 | 封装 `vivorelay.exe`（`:8904`）与 `:9199` 全双工 WS，支持平板跨屏键鼠移动、屏幕位置拖拽排列及与 `:10380` 剪贴板的互斥切换（自动隐藏不支持的手机端入口） |
| 共享摄像头 | 封装 `vCamera.exe` 与 DirectShow 虚拟摄像头驱动（`vivo办公套件摄像头`），支持前后置及多镜头、1080P/720P（及 4K）、60/30 FPS、三档码率、水平镜像、暂停/恢复、驱动一键注册与取消注册及客户端实时预览 |
| 耳机专区 | 基于 Windows 原生蓝牙与多品牌协议（vivo / iQOO GAIA RFCOMM 41 款、OPPO / 一加 / realme OPO v1 60 款、华为 / HONOR SPP 21 款），侧边栏实时展示已连接耳机入口，支持电量、降噪/通透及多档强度、音效 EQ、空间音频、低延迟、佩戴检测、查找响铃、双设备连接与演示模式 |
| 快捷组合 | 「全部在线设备同时投屏」「手机投屏 + 平板扩展」「平板投屏 + 手机扩展」，投屏部分自动按 **ADB → WebCodecs → 原生 vivoScreen** 降级 |
| 剪贴板 | 每台设备独立开关、多设备之间跨端转发、手动「推送到设备 / 推送电脑剪贴板」，带防回环去重 |
| 文件管理与互传 | 目录浏览/实时刷新（`UPDATE_STORAGE:` 联动 + 文件夹置顶排序；绑定 ADB 后「全部存储」通过 `stat -L` 直读设备真实文件系统，绕过 `MediaStore` 未索引/第三方新建文件延迟并支持后台触发 `scan_file`）/上传/下载/新建目录/重命名/删除/全局搜索；支持拖拽直接发送到 `/Download/vivo办公套件`，以及监听 `FILE_TRANS_TAG:` 自动接收手机回传文件并反馈 `TRANS_FILE_SUCCESS` |
| 原子笔记 | 支持官方云端分类、OriginOS 富文本渲染与编辑（图标/分隔线/高亮/颜色/涂鸦/手写 `.hdw` 图层预览/`206 Range` 音频试听）、Markdown 模式双向编辑与实时预览（含 `# ` / `> ` / `- ` / `[] ` / `---` 快捷输入与本地 `.md` 导入）、多格式导出（图片 `.png`、Word `.docx`、纯文本 `.txt`、Markdown `.md` / 含附件 `.zip`）、独立窗口编辑、双向保存删除，以及「调用设备」连续互通（拍照插入、文档扫描、手机涂鸦、设备相册） |
| 日历同步 | 提供年视图 / 月视图 / 周视图时间轴 / 日程列表四视图、中国农历/节日/二十四节气、日历源颜色筛选、侧边详情抽屉、云端双向新建/编辑/删除及 `.ics` 导出 |
| 录音机同步 | 同时整合 vivo 云端录音（含转写/纪要）与已连接设备 `/Recordings/Record` 直读扫描，支持 HTTP `206 Range` 在线试听与删除 |
| 外观、设置与更新 | vivo 账号登录与昵称/头像展示、右侧独立设置页（深/浅色模式 + 全局主题色自由更换、关闭主面板可选最小化到任务栏或退出应用、默认隐藏工具栏日志按需打开「显示日志」、投屏默认置顶）、`v1.1.5` 关于页及 GitHub Releases 更新检测 |

---

## 架构与端口

```text
Electron 主进程 (electron/main.js)
  ├─ 主窗口     ──► http://127.0.0.1:18380          首页 / 连接中心 / 文件 / 笔记 / 日历 / 录音 / 共享摄像头 / 耳机专区 / 设置 / 日志
  ├─ 投屏窗口   ──► http://127.0.0.1:18380/mirror.html?slot=...
  ├─ 接力弹窗   ──► http://127.0.0.1:18380/relay-popup.html
  ├─ 独立笔记窗 ──► 独立原子笔记编辑窗口
  └─ 登录窗口   ──► vivo passport 页面（preload 捕获 openId / token）

本地服务 (src/server.js，createAppServer)
  ├─ HTTP + SSE  :18380                         应用 API 与事件推送
  ├─ HTTP + WS   :9199                          官方组件回调（含 Filters.dll 摄像头唤醒）与子进程 WS IPC Hub
  ├─ HTTP + Pipe :9200 / \\.\pipe\vivo_auth_server  v7.2.1 vivoesService 鉴权密钥分发与心跳检测
  ├─ RPC         :9197                          vivoesService（SSDP / BLE 扫描、预连接、账号同步）
  ├─ 设备控制    :10380                         设备侧 HTTPS/WSS 会话（心跳、文件、接力、笔记互通、相机信令、电脑模式授权）
  ├─ 投屏/桌面流 :10381                         设备侧投屏 / 电脑模式 / 共享摄像头视频流通道
  └─ 键鼠协同    :8904 (PC) / :8903 (设备)      vivorelay 键鼠与协同剪贴板通道
```

| 端口 / 管道 | 方向 | 用途 |
| :--- | :--- | :--- |
| `18380` | 本机 | 应用 UI 与 REST / SSE 接口（被占用时自动递增重试） |
| `9199` | 本机 | 官方组件回调服务与 `/api/mirror/stream` WS |
| `9200` / `\\.\pipe\vivo_auth_server` | 本机 | v7.2.1+ `vivoesService` 签名鉴权主机网关与信任管道 |
| `9197` | 本机 | `vivoesService_x64.exe` 的 `<len>#<json>` RPC（v7.2.1 需携带 Bearer HMAC） |
| `10380` | 设备 | 连接会话状态机（版本 / 基础信息 / 心跳 / 业务信令） |
| `10381` | 设备 | 官方投屏、手机端电脑模式与摄像头采集流端口 |
| `8903` / `8904` | 双向 | `vivorelay.exe` 键鼠协同通道 |

---

## 目录结构

```text
vivo-connect-v1/
├─ docs/
│  └─ protocol.md          协议分析、端口/报文格式与排坑记录
├─ electron/
│  ├─ main.js              Electron 主进程：主窗、投屏窗（含置顶控制）、接力弹窗、独立笔记窗、登录窗、退出/最小化策略与清理
│  ├─ main-preload.js      主窗口 preload（窗口控制与退出、外链打开、文件路径）
│  ├─ mirror-preload.js    投屏窗口 preload（置顶、等比锁窗、自动隐藏光标检测、多应用子窗 IPC 桥接）
│  ├─ relay-preload.js     任务接力悬浮弹窗 preload
│  └─ login-preload.js     登录窗口 preload（提取登录态）
├─ public/
│  ├─ index.html           主界面（全部页面、样式与交互）
│  ├─ mirror.html          投屏窗口（WebCodecs / ADB 视频流与触控）
│  └─ relay-popup.html     任务接力悬浮通知 / 来电语音弹窗
├─ src/
│  ├─ server.js            本地 HTTP / WS / SSE 服务与全部 API
│  ├─ device-registry.js   多设备注册表（设备键、复用、身份绑定）
│  ├─ vivo-connector.js    10380 会话状态机
│  ├─ vivoes-auth.js       9200 + 命名管道 v7.2.1 鉴权服务端
│  ├─ vivoes-bridge.js     9197 RPC 客户端（自动签名与 401 刷新重试）
│  ├─ service-manager.js   内置 vivoesService 生命周期管理
│  ├─ callback-server.js   9199 回调与 WS Hub
│  ├─ web-mirror.js        WebCodecs / ADB 投屏调度与会话管理
│  ├─ screen-mirror.js     原生 vivoScreen 投屏封装
│  ├─ pc-mode.js           手机端电脑模式管理器（PCMode.exe + 授权/IPC）
│  ├─ ext-screen.js        原生 VivoExtScreen 扩展屏封装
│  ├─ task-relay.js        任务接力引擎（来电、验证码、通知聚合、图片接力）
│  ├─ keymouse-manager.js  键鼠协同控制器（vivorelay.exe + SHADOW_LIKE）
│  ├─ camera-share.js      共享摄像头管理器（vCamera.exe + Filters.dll 驱动检查）
│  ├─ vivo-tws-protocol.js vivo / iQOO TWS GAIA 协议编解码、41 型号能力表与演示模式
│  ├─ oppo-tws-protocol.js OPPO / 一加 / realme OPO v1 协议编解码与 60 型号能力表
│  ├─ huawei-tws-protocol.js 华为 / HONOR SPP（`0x5A`）协议编解码与 21 型号能力表
│  ├─ vivo-tws-manager.js  耳机专区多品牌蓝牙枚举、RFCOMM/SPP 会话管理与状态同步
│  ├─ clipboard-sync.js    多设备剪贴板同步（含键鼠协同互斥）
│  ├─ file-manager.js      文件管理客户端、目录实时刷新与电脑接收目录
│  ├─ adb-manager.js       ADB 设备发现、无线调试、配对
│  ├─ adb-evdev-grab.js    纯 JS 生成 DEX EvdevGrab 工具（ADB 熄屏期间物理触控屏蔽与实体电源键唤醒）
│  ├─ adb-mirror.js        ADB screenrecord 备选视频流
│  ├─ scrcpy-mirror.js     scrcpy 视频流、控制注入、LCD 背光恢复、熄屏保控与多应用 `new_display`
│  ├─ ssdp-scanner.js      局域网设备发现
│  ├─ qr-connect.js        扫码连接会话
│  ├─ vivo-account.js      账号凭证持久化
│  ├─ note-export.js       原子笔记 Markdown 双向转换与纯 JS 多格式导出（`.txt` / `.md` / `.zip` / `.docx`）
│  ├─ vivo-notes.js        原子笔记云端读写、OriginOS 富文本与连续互通
│  ├─ vivo-calendar.js     日历四视图数据源、云端同步与 ICS 导出
│  ├─ vivo-recorder.js     录音双源同步与在线试听
│  ├─ app-prefs.js         桌面窗口行为偏好持久化（关闭方式、投屏默认置顶）
│  ├─ app-updater.js       版本比较与 GitHub Releases 更新检测
│  └─ ws-client.js         通用 WS 客户端
├─ scripts/
│  ├─ build-exe.js         打包脚本（组装 Electron 与精简原生组件）
│  ├─ build-bt-helper.js   Windows 蓝牙控制辅助程序编译脚本
│  ├─ pack-release.js      GitHub 公开无官方二进制版 / 完整版 Release .zip 一键打包脚本
│  ├─ pack-installer.js    Inno Setup 6 单文件安装程序打包脚本（LZMA2 固实压缩 + 自动同步组件）
│  └─ bt-helper/           自研零依赖 C# Windows 蓝牙 P/Invoke 桥接源码（vivo-bt-helper.exe）
├─ test/protocol.test.js   协议与模块回归测试（52 项）
├─ vendor/adb/             scrcpy-server.jar
└─ start.bat               免安装启动（node src/server.js --open）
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

1. **登录（可选）**：设置或连接页登录 vivo 账号，同账号设备可自动预连接，并同步笔记 / 日历 / 录音。
2. **连接设备**：进入「连接中心」，使用扫码 / 预连接扫描 / USB ADB / 局域网扫描任一方式建立连接。
3. **投屏 / 电脑模式 / 扩展屏**：
   - 在首页卡片或设备行点「投屏」（引擎由下拉框决定）；
   - 手机端可点击「电脑模式」进入桌面体验，并在设置中调整声音输出设备与文件打开方式；
   - 点击「扩展屏」生成 Windows 虚拟显示器，在 `设置 → 系统 → 屏幕` 中调整排列。
4. **键鼠协同 & 任务接力**：平板支持时可在首页开启「键鼠协同」并在「协同设置」拖拽调整屏幕位置；任务接力可在工具栏单独切换各设备的接力开关，来电 / 验证码 / 通知 / 图片会自动弹窗。
5. **共享摄像头**：进入侧边栏「共享摄像头」，首次使用若提示未注册虚拟摄像头可点击安装驱动，随后选择手机与画面参数，即可在腾讯会议 / OBS / 微信等软件中选择「vivo办公套件摄像头」或在客户端内预览。
6. **剪贴板与文件**：在首页「剪贴板」控制各设备同步开关与手动推送，在设置页管理「启动自动预连接」「投屏时熄屏」等全局选项；拖拽文件到设备行或侧边栏设备项固定发往 `/Download/vivo办公套件`，拖拽到「文件管理」列表则上传至当前浏览目录。

### 关于平板投屏与电脑模式

- 平板端 vivo 办公套件没有 `10381` 投屏端口，因此 **WebCodecs 与原生 vivoScreen 不支持平板投屏**，平板走 **ADB 低延迟投屏**（在平板开启「USB 调试」或「无线调试」并在连接中心连接 ADB 后点击「投屏」即可）。
- 平板端固件未实现 `pc_mode_authrity` 电脑模式协议，客户端已自动仅对手机显示「电脑模式」入口。

---

## API 概览

所有接口均挂在 `http://127.0.0.1:18380` 下，返回 JSON（部分流/导出接口除外）。

| 分组 | 接口 |
| :--- | :--- |
| 状态 / 连接 | `GET /api/status`、`GET /api/events`（SSE）、`POST /api/active-slot`、`POST /api/disconnect` |
| 扫描 / 连接 | `GET /api/usb/devices`、`POST /api/usb/connect`、`GET /api/lan/devices`、`POST /api/lan/scan`、`POST /api/lan/connect`、`POST /api/es/*` |
| 投屏 | `POST /api/mirror/start`、`POST /api/mirror/stop`、`POST /api/mirror/reconfigure`、`POST /api/mirror/screen-off`、`GET /api/mirror/apps`、`POST /api/mirror/subwindow/open`、`WS /api/mirror/stream?slot=` |
| 手机端电脑模式 | `GET /api/pcmode/status`、`POST /api/pcmode/start`、`POST /api/pcmode/stop`、`POST /api/pcmode/settings` |
| 扩展屏 | `POST /api/extscreen/start`、`POST /api/extscreen/stop` |
| 键鼠协同 | `GET /api/keymouse/status`、`POST /api/keymouse/start`、`POST /api/keymouse/stop`、`POST /api/keymouse/dialog-select`、`POST /api/keymouse/positions` |
| 共享摄像头 | `GET /api/camera/status`、`POST /api/camera/start`、`POST /api/camera/stop`、`POST /api/camera/config`、`POST /api/camera/state`、`POST /api/camera/enable-phone`、`POST /api/camera/install-driver`、`POST /api/camera/uninstall-driver` |
| 耳机专区 | `GET /api/tws/status`、`POST /api/tws/discover`、`/connect`、`/disconnect`、`/refresh`、`/noise`、`/eq`、`/spatial`、`/game`、`/wear-detection`、`/find`、`/multipoint`、`/local-bt` |
| 任务接力 | `GET /api/relay/status`、`POST /api/relay/config`、`POST /api/relay/device-toggle`、`POST /api/relay/call/action`、`GET /api/relay/call/audio`、`POST /api/relay/history/clear`、`POST /api/relay/history/delete` |
| 剪贴板 | `GET /api/clipboard/status`、`POST /api/clipboard/toggle`、`POST /api/clipboard/push` |
| 文件 | `POST /api/fm/list`、`/upload`、`/download`、`/mkdir`、`/rename`、`/delete`、`/search`、`/auth`、`/drop-send`、`GET|POST /api/fm/receive-config`、`/open-folder` |
| 笔记 / 日历 / 录音 | `GET|POST /api/notes/*`（含 `/open-window`、`/take-action`、`/cancel-action`、`/graffiti-save`、`/cloud-resource`、`/hdw-pages`、`/markdown/convert`、`/export`）、`GET|POST /api/calendar/*`、`GET|POST /api/recorder/*` |
| ADB | `POST /api/adb/wireless-connect`、`/wireless-pair`、`/tcpip`、`/transport` |
| 账号 | `GET /api/account`、`POST /api/account/login`、`POST /api/account/logout`、`POST /api/qr/create`、`POST /api/qr/cancel` |
| 应用与更新 | `GET /api/app/info`、`GET|POST /api/app/prefs`、`GET /api/app/check-update` |
| 调试 | `POST /api/ws/send`、`POST /api/http/probe` |

---

## 测试与打包

```bash
# 回归测试（52 项：连接握手、v7.2.1 鉴权、投屏置顶/自动隐藏/方向/多应用子窗、ADB 熄屏 EvdevGrab、电脑模式、扩展屏、任务接力、键鼠协同、共享摄像头与驱动卸载、耳机专区与三品牌协议、原子笔记 Markdown 与导出、账号昵称刷新、日历年视图、应用偏好与更新检测、语言包裁剪与 Inno Setup 安装脚本生成等）
npm test

# 打包 Windows x64 免安装运行目录
npm run pack

# 打包 GitHub 公开 Release 压缩包（自动清理官方闭源二进制，保留 scrcpy-server.jar 并附带 setup-components.ps1 + .sha256）
npm run pack:release

# 打包包含全部官方组件的完整绿色版压缩包（仅建议用于个人备份或私有分发）
npm run pack:release:full

# 打包 Inno Setup 6 单文件安装程序（LZMA2 固实压缩，自动裁剪无用 Chromium 语言包仅保留中英文）
# 需先安装 Inno Setup 6：winget install --id JRSoftware.InnoSetup --exact --scope user
npm run pack:installer        # 公开版安装程序（安装时可自动检测并同步本机 pcsuite 组件）
npm run pack:installer:full   # 完整版安装程序（自动对重复 DLL 固实去重，仅建议个人备份）

# 可选参数：跳过重新编译直接使用现有 dist/，或自定义发布版本号
npm run pack:release -- --skip-build --tag=v1.1.5
npm run pack:release:full -- --skip-build --tag=v1.1.5
npm run pack:installer -- --skip-build --tag=v1.1.5
npm run pack:installer:full -- --skip-build --tag=v1.1.5
```

产物：

```text
dist/vivo-connect-win32-x64/vivo-connect.exe
release/vivo-connect-<tag>-win32-x64-nobin.zip (+ .sha256)
release/vivo-connect-<tag>-win32-x64-full.zip  (+ .sha256)
release/vivo-connect-<tag>-win32-x64-setup-nobin.exe (+ .sha256)
release/vivo-connect-<tag>-win32-x64-setup-full.exe  (+ .sha256)
```

> `pack:release` / `pack:release:full` 会自动结束占用 `dist/vivo-connect-win32-x64/` 的客户端及辅助进程（以及位于 `dist/` 内的内置 `vivoesService_x64.exe`）后再打包，避免文件锁定错误。

打包脚本会从 `../pcsuite` 复制精简组件到 `resources/`，并校验以下文件存在：

- `resources/vivoesService/vivoesService_x64.exe`
- `resources/adb/adb.exe`、`resources/adb/scrcpy-server.jar`
- `resources/vivoScreen/vivoScreen.exe`、`resources/vivoScreen/PCMode.exe`
- `resources/vivoExtScreen/VivoExtScreen.exe`
- `resources/vivorelay/vivorelay.exe`
- `resources/vivoCamera/vCamera.exe`
- `resources/drivers/camera/x64/Filters.dll`
- `resources/bt/vivo-bt-helper.exe`（自研编译的 Windows 蓝牙控制桥接程序）

> 若打包报 `EBUSY ... rmdir dist/vivo-connect-win32-x64`，说明有进程仍占用该目录（常见是客户端、`adb.exe`、`vCamera.exe`、`PCMode.exe`、`vivorelay.exe` 等）。先结束相关进程并执行 `adb.exe kill-server` 后再打包。

---

## 已知限制

1. **多设备同时扩展屏不可用**：受官方 `VivoExtScreen.exe` / Windows 虚拟显示驱动单实例限制，同一时间只能有 1 台设备扩展（多设备投屏与剪贴板同步不受影响）。
2. **平板功能差异**：平板端没有 `10381` 投屏与电脑模式服务，因此投屏需走 ADB 低延迟引擎，且「电脑模式」与「共享摄像头」仅面向手机开放。
3. **剪贴板仅支持文本**，暂不同步图片或文件。
4. **相册、VDFS 虚拟磁盘与云端跨网远程互联**尚未集成（图片收发可通过「文件管理」与「任务接力」完成）。
5. **依赖官方原生组件**：`vivoesService_x64.exe`、`vivoScreen.exe`、`PCMode.exe`、`VivoExtScreen.exe`、`vivorelay.exe`、`vCamera.exe`、`Filters.dll`、`adb.exe` 以封装方式复用，未完全自研。

---

## 常见问题

- **设备连不上**：确认手机 / 平板与电脑同一局域网、已登录同一 vivo 账号；首次连接需在设备端确认授权。如本机装有官方 `vivo 办公套件 v7.2.1` 且后台运行着系统服务，请勿同时开启官方主界面（`pcsuite.exe`）抢占 `9199`/`9200` 端口。
- **平板投屏失败**：检查平板 ADB 是否在线（设备行应有 `ADB` 标签），必要时在连接中心重新执行无线 ADB 配对。
- **共享摄像头未出现在会议软件**：确认已在「共享摄像头」页面以管理员权限注册 `Filters.dll` 虚拟摄像头驱动；若手机弹窗未确认授权，请在手机端允许共享摄像头请求。
- **扩展屏黑屏**：确认 Windows 已识别新增显示器（`设置 → 系统 → 屏幕`），并在显示设置中选择「扩展」。
- **端口被占用**：应用会自动从 `18380` 起递增重试；`9199` 回调端口或 `9200` 鉴权端口被官方 `pcsuite.exe` 占用时官方组件回调可能异常，建议先退出官方套件主界面。

---

## 致谢与许可（第三方开源与协议参考）

- 本仓库自有源代码以 **MIT** 许可证发布，详见 [`LICENSE`](LICENSE)。
- 耳机专区参考、移植与兼容了以下优秀开源项目的协议逆向成果与型号能力定义（相关多品牌 TWS 协议模块遵循 **GPL-3.0-only**）：
  - **vivotwscontrollerforwin11**（作者：芝士火腿肠拌饭，GPL-3.0-only）—— Windows 端多品牌耳机控制架构、vivo/OPPO/华为能力表与 UI 交互参考
  - **vivo / iQOO GAIA 协议**：**Zhaoyi-ya/TWS-Pods-PC**（GPL-3.0-only）、**FxRayHughes/vivopods-mac**、**FLuoXue/VivoPodsManager**、**HyperEars** 与枫溪博客《给 vivo 耳机写一个 Mac 控制台：VivoPods 与 VivoTWS 协议》
  - **OPPO / 一加 / realme OPO v1 协议**：**TIANLI0/EncoDeck**、**Swastik36/OPPO-Earbuds**、**Zhaoyi-ya/OppoPodsManager**（GPL-3.0）
  - **华为 / HONOR SPP 协议**：[melianmiko/OpenFreebuds](https://github.com/melianmiko/OpenFreebuds)（GPL-3.0）
- [`vendor/adb/scrcpy-server.jar`](vendor/adb/scrcpy-server.jar) 来自 [Genymobile/scrcpy](https://github.com/Genymobile/scrcpy)，遵循 **Apache-2.0** 许可证。
- `vivoesService_x64.exe`、`adb.exe`、`vivoScreen.exe`、`PCMode.exe`、`VivoExtScreen.exe`、`vivorelay.exe`、`vCamera.exe`、`Filters.dll` 等官方 / 第三方二进制**不随公开源码包分发**，需自行从官方 vivo 办公套件获取，相关权利归原厂商所有。
- 本项目仅用于协议研究与个人学习，与 vivo、OPPO、一加、realme、华为、荣耀官方均无关联；使用本项目的风险由使用者自行承担。
