# vivo 轻连（vivo-connect-v1）—— vivo 办公套件逆向分析与轻量化重制总结

本项目旨在对官方 **vivo 办公套件（`pcsuite` v7.0.6）** 进行协议逆向分析，并重制一套更轻量化、支持手机/平板双设备并发互联的桌面客户端原型（`vivo-connect-v1`）。

---

## 目录结构

> 本仓库只包含 `vivo-connect-v1` 源码与文档，不包含官方 `pcsuite` 二进制、配套 APK 或打包产物。运行 / 打包前请自行准备 `../pcsuite/`（见应用说明中的“环境要求”）。

| 路径 | 说明 |
| :--- | :--- |
| `readme.md` | 应用说明：安装、运行、功能与常见问题 |
| `docs/protocol.md` | 本文档：官方互联机制逆向结论、架构功能、实机排坑记录与构建指南 |
| `src/`、`electron/`、`public/` | 轻量化重制版 Electron + Node.js 桌面客户端源码 |
| `../pcsuite/` | 官方 `pcsuite`（v7.0.6）运行目录，仅作静态逆向参考；**不随本仓库分发** |
| 配套 APK | `多设备互联_3.1.4.6.apk`、`连接中心_*.apk` 等；**不随本仓库分发** |

---

## 一、官方 vivo 办公套件（pcsuite v7.0.6）互联机制逆向结论

本文档基于对 `pcsuite`（v7.0.6）Electron 主/渲染进程（`pcsuite/resources/app.asar`）、本地原生服务与 SDK（`vivoesService_x64.exe`、`PcsuiteConnectSDK.dll`、`VivoMtpUtil.dll`、`VivoCastSDK.dll`、`vivorelay.exe`、`vdfsServer.exe`、`vivoSyncService.exe`）以及 Android 端组件（`connbase.apk`、`pcsuite.apk`）的静态逆向与实机联调验证整理。

### 1. 整体架构：分层解耦 + 多进程微服务

官方套件采用“**底层发现/建链服务 + Electron 业务编排中枢 + 独立原生功能子进程**”的三层架构，与 Android 端两个系统级组件一一对应：

```text
[PC 端]                                                    [手机 / 平板端]
┌────────────────────────────────────┐                     ┌──────────────────────────────┐
│ vivoesService_x64.exe (Win 服务)   │◄── SSDP / BLE / ───►│ connbase.apk                 │
│ 监听 127.0.0.1:9197                │    RFCOMM / WFD /   │ (com.vivo.connbase)          │
│ 回调 Electron 127.0.0.1:9199       │    SoftAP / MTP /   │ 负责近场发现、P2P/BLE建链    │
└────────────────┬───────────────────┘    NFC              └──────────────┬───────────────┘
                 │ 本地 HTTP ("len#json")                                 │ 本地联动
┌────────────────▼───────────────────┐                                    ▼
│ pcsuite.exe (Electron + Vue 2)     │◄── HTTPS/WSS :10380 ──────────────►┌───────────────┐
│ · 监听 127.0.0.1:9198 / 9199 (WS)  │    (USB走adb forward，LAN/P2P直连) │ pcsuite.apk   │
│ · ADB 管理 (@vivo/adbkit)          │                                    │ (com.vivo.    │
│ · 云端互联 (wss://x-trans.vivo.com)│◄── Protobuf over WSS / DataChannel►│  pcsuite)     │
└────┬──────────┬──────────┬─────────┘                                    │ 业务服务端    │
     │ (本地 WS :9199 via PcsuiteConnectSDK.dll)                          └───┬───┬───┬───┘
     ├─► vivoScreen.exe / PCMode.exe ◄──── 投屏/反控 TCP/HTTP :10381 ─────────┘   │   │
     ├─► vdfs.exe / vdfsServer.exe   ◄──── 虚拟磁盘(Dokan2) :5678 / :5679 ────────┘   │
     ├─► vivorelay.exe               ◄──── 键鼠协同/剪贴板/拖拽 :8903 / :8904 ────────┘
     ├─► VivoExtScreen.exe           (扩展屏)
     ├─► vCamera.exe                 (共享摄像头，复用 VivoCastSDK)
     ├─► vivoControl/vivocontrol.exe (独立 Electron + vivo_rtc.dll / eXosip.dll 远控)
     └─► vivoSyncService.exe         (MQTT + VPush 云同步：笔记/相册/日历/待办)
```

### 2. 核心端口与本地通信协议表

| 端口 | 所属端 | 协议 / 作用 | 证据来源 |
| :--- | :--- | :--- | :--- |
| **`9197`** | PC (`vivoesService`) | 本地 HTTP RPC，请求体格式为 `<字节长度>#<JSON>`（如 `47#{"event":"startSSDPScan","app":"pcsuite","args":[]}`） | `app-connection.js`、`vivoesService_x64.exe` |
| **`9198` / `9199`** | PC (`pcsuite.exe`) | 本地 HTTP/WS Hub：`vivoesService` 回调通知（`/connectDevice`、`/reportWifip2pStatus`、`/checkAuthStatus`、`/buryPoint`、`/nfcConection` 等）；原生子进程通过 `PcsuiteConnectSDK.dll` 连入 `ws://127.0.0.1:9199` 收发 `command:` / `forward:` | `main.js`、`PcsuiteConnectSDK.dll`、实机联调 |
| **`10380`** | 手机/平板 (`pcsuite.apk`) | **核心控制与数据 HTTPS/WSS 服务**（`/version`、`/base-info`、`/ws/heart-beat`、`/pc_file_manager/*`、`/upload/*`、`/download/*` 等） | `app-connection.js`、`pcsuite.apk` |
| **`10381`** | 手机/平板 (`pcsuite.apk`) | **屏幕镜像与反控服务**（`/mirror/screen`、`/mirror/control`、H.264/H.265 编码流） | `VivoCastSDK.dll`、`MirrorSDK.dll`、`pcsuite.apk` |
| **`5678` / `5679`** | 手机 `5678` / PC `5679` | **VDFS 分布式文件系统**（配合 `dokan2.dll` 将手机存储挂载为 Windows 盘符） | `main.js`、`vdfsServer.exe` |
| **`8903` / `8904`** | 手机 `8903` / PC `8904` | **Relay 键鼠协同 / 剪贴板 / 跨屏文件拖拽** | `main.js`、`vivorelay.exe` |
| **`2200` (UDP)** | 局域网组播 `239.255.255.250` | **私有 SSDP 设备发现**（非标准 1900 端口，`NT:vivo_connect`，`USN:00000837-0000-1000-8000-00805F9B34FB`） | `connbase.apk`、`vivoesService_x64.exe` |

### 3. 五种互联建链方式

`CONNECT_MODE = { USB, SCAN, BLE, WLAN, QCLOUD("CLOUD") }` 中，**所有近场方式的目标都是获取设备可达 IP 并拉起手机/平板端 `10380` 服务，随后统一进入 `connect_device2()` 三步握手**：

1. **USB 有线互联（ADB + MTP 快速建链）**：通过 `adb forward` 将 PC 本地端口转发至手机 `10380` / `10381` / `5678` / `8903`，反向转发 `5679` / `8904`，并拉起 `com.vivo.pcsuite/.service.AdbPortalService`。
2. **局域网发现与直连（WLAN / SSDP）**：`vivoesService`（或原生 UDP `2200` 组播）发送 `M-SEARCH` 携带 `openId:` 头；`connectSSDP` 负责唤醒休眠的 `10380` 服务并返回局域网 IP。
3. **蓝牙发现 + Wi-Fi Direct / SoftAP 无网直连（BLE / PreConnect）**：通过 `preconnect_startScan` 扫描同账号设备，调用 `preconnect_connect` 经历 `PFD`（查找）→ `BCW`（创建 Wi-Fi Direct P2P）→ `BSW`（蓝牙下发 P2P 凭证）→ `BRR`（等待蓝牙回执）→ `BPR`（解析回执）→ `BGW`（获取 P2P IP，如 `192.168.137.x`），无需路由器即可高速互联。
4. **扫码连接（SCAN / QRCode）**：PC 向云端申请 `/scan/sid` 生成二维码并长轮询 `/scan/getPhone`，支持登录态与免登录游客模式。
5. **跨网远程互联（CLOUD / WAN）**：通过 `token` / `openId` / `deviceId` 连入 `wss://x-trans.vivo.com/trans/v2/ws`，基于 Protobuf `MessageBase` + `ForwardMessage` 与 VPush 唤醒实现跨网传输。

### 4. Port 10380 统一握手与实机验证细节

1. **Token 与 TLS**：生成 `connectToken = SHA256(pcIp[0] + randomStr(4))`；连接 `https://<ip>:10380` 与 `wss://<ip>:10380` 时忽略自签证书（`rejectUnauthorized: false`），必要时降级 HTTP。
2. **三步建链**：
   - `POST /version`：校验 `pcSuiteVersionCode`、`connBaseVersionCode`；
   - `POST /base-info`（Header 携带 `newToken`、`X-ES-HTTP-VERSION: 1`）：交换 `pcDeviceId`、`pcBleId`、`openid`，获取手机型号、屏幕分辨率、`innerRoot`、Wi-Fi/P2P 频段等；
   - `WSS /ws/heart-beat`（子协议 `["v1.hc.vivo.com.cn", connectToken]`）：每 5 秒发送心跳 `{"state":"normal"}` 并承载各类业务信令。
3. **实机联调补充发现**：
   - **本地 `9199` 回调强依赖**：`vivoesService` 在执行 `preconnect_connect` 过程中会向 `http://127.0.0.1:9199` 回调 `/reportWifip2pStatus`、`/checkAuthStatus`、`/connectDevice`、`/buryPoint` 等接口；无 `9199` 监听时建链会被取消或异常。
   - **扫码返回 IP 格式**：`/scan/getPhone` 返回的 IP 字符串可能附带尾部逗号（如 `"192.168.6.215,"`），必须清洗后再建链。
   - **文件管理路径不对称**：`/pc_file_manager/channel`（`REQUEST_POSTS_FILELIST`）查询根目录时 `data` 必须为 `"/"`，查询子目录才传完整路径（如 `"/storage/emulated/0/DCIM"`）；而新建文件夹与上传则必须使用物理根路径 `innerRoot`（`"/storage/emulated/0"`）。
   - **`scrcpy-server` 硬件熄屏与 LCD/OLED 差异**：`SET_DISPLAY_POWER(false)` 直接操作 SurfaceFlinger `POWER_MODE_OFF`，绕过 `DisplayManagerService`。OLED 手机切回 `POWER_MODE_NORMAL` 可直接恢复，但 **LCD 平板** 会因此关闭背光 PWM 供电且系统不会主动重开，需通过 `cmd display power-off 0` → `power-reset 0` → `input keyevent 224` 重新触发背光唤醒。

---

## 二、`vivo-connect-v1` 轻量化桌面客户端架构与功能

`vivo-connect-v1` 将原版 365 MB `app.asar` + 8 个重型子进程精简为 **Electron + 原生 Node.js HTTP/WS 服务**，打包产物仅依赖精简版 `vivoesService_x64.exe`、`adb.exe`、`scrcpy-server.jar` 以及可选的 `vivoScreen.exe` / `VivoExtScreen.exe`。

### 1. 模块清单与职责

| 模块文件 | 职责 |
| :--- | :--- |
| `electron/main.js` | Electron 主进程：启动本地服务、创建主窗口、独立的设备投屏窗口（`mirror.html`）与 vivo 账号登录窗口 |
| `electron/main-preload.js` | 主窗口预加载脚本：桥接无边框窗口控制（`vivoWin`）与 Electron `webUtils.getPathForFile`（`vivoFiles`） |
| `electron/login-preload.js` | 登录窗口预加载脚本：自动捕获并提取 vivo 账号登录态（`openId` / `token` / `userId`） |
| `src/device-registry.js` | 多设备动态槽位注册表（支持同时接入多台手机与多台平板，动态分配 `phone-2`/`pad-2` 等通道并保持主槽兼容） |
| `src/vivo-notes.js` | 原子笔记同步与连续互通（实现官方 `NoteMaodunCipher` RSA+AES 协议、`psuite.vivo.com.cn/vbusiness/note-api/*`、WS `NOTE_VIEW_DETAIL` 接力及 `takePhoto`/`takeDoc`/`takeGraffiti`/`takeAlbum` 调用） |
| `src/vivo-calendar.js` | vivo 日历云端双向同步（`calendar-api/suite/web/calendar/*`、`buildCalendarContentHash` MD5 与 `.ics` 导出） |
| `src/vivo-recorder.js` | 录音机双源同步（vivo 云端 `/recorder-api/suite/web/record/*` 含转写/纪要 + 10380 设备 `/Recordings/Record{,/Call,/App}` 直读与在线试听） |
| `src/server.js` | 本地控制 API 与静态资源 HTTP/WS 服务（调度多设备连接、投屏、扩展屏、剪贴板、文件管理、拖拽进度传输、笔记/日历/录音模块） |
| `src/vivo-connector.js` | `10380` 端口核心会话状态机（`/version` → `/base-info` → `wss/ws /ws/heart-beat` 心跳与信令分发） |
| `src/vivoes-bridge.js` | `127.0.0.1:9197` `<len>#<json>` RPC 客户端（SSDP/BLE 扫描、PreConnect 建链、账号同步） |
| `src/service-manager.js` | 精简内置 `vivoesService_x64.exe` 生命周期管理（检测外部已有服务时直接复用，不误杀） |
| `src/callback-server.js` | `127.0.0.1:9199` 本地 HTTP + WS Hub（承接 `vivoesService` 回调与 `vivoScreen`/`VivoExtScreen` 通信） |
| `src/vivo-account.js` | 本地账号凭证持久化管理与向 `vivoesService` 同步账号信息 |
| `src/qr-connect.js` | 扫码建链会话管理（支持登录态与免登录游客模式，支持 `/scan/sid` 与 `/scan/getPhone` 轮询） |
| `src/ssdp-scanner.js` | 原生 UDP `239.255.255.250:2200` 多网卡 `vivo_connect` SSDP 广播扫描 |
| `src/adb-manager.js` | USB ADB 与无线 ADB 管理（设备枚举、端口转发、无线连接/配对、`AdbPortalService` 拉起） |
| `src/web-mirror.js` | 网页/Electron 内嵌低延迟投屏调度器（统一协调 `10381` 与 `scrcpy-server` 引擎、画质/FPS、H.264 WS 推流、触控/按键注入） |
| `src/scrcpy-mirror.js` | `scrcpy-server` v5.0.1 会话驱动（Annex-B H.264 解析、触控/按键/文本输入、OLED/LCD 兼容硬件熄屏与背光恢复） |
| `src/adb-mirror.js` | ADB `screenrecord` 备选投屏流切分与唤醒恢复逻辑 |
| `src/screen-mirror.js` | 原生 `vivoScreen.exe` 投屏封装与独立进程控制 |
| `src/ext-screen.js` | 原生 `VivoExtScreen.exe` 扩展屏封装（支持平板及突破限制的手机扩展屏） |
| `src/clipboard-sync.js` | 双设备独立开关的双向剪贴板同步（PC ↔ 手机 / PC ↔ 平板，带防回环去重） |
| `src/file-manager.js` | `/pc_file_manager/*` 全功能客户端（路径规范化、列表/分类/全局搜索、单/多文件 USTAR TAR 进度流式上传、Range 在线音频流下载、新建文件夹、删除） |
| `src/ws-client.js` | 轻量原生 WebSocket 客户端实现（支持 `Sec-WebSocket-Protocol` 子协议与自签 TLS） |
| `public/index.html` | Material You 主控制面板 UI（多设备动态槽位、全区域拖拽文件发送与悬浮进度队列、原子笔记/日历/录音工作区） |
| `public/mirror.html` | 独立投屏播放器窗口（WebCodecs 解码、画质/帧率实时切换、硬件熄屏开关、导航按键与截屏） |
| `scripts/build-exe.js` | Electron 打包脚本（集成 `vivoesService`、`adb`、`scrcpy-server.jar`、`vivoScreen`、`VivoExtScreen`） |
| `test/protocol.test.js` | 全套协议与模块回归测试集（30 项测试） |

### 2. 核心功能亮点

- **多设备动态并发互联与开机自动预连接**：通过 `DeviceRegistry` 支持同时接入多台 vivo 手机与多台平板（自动分配 `phone`、`phone-2`、`pad`、`pad-2` 等通道），侧边栏设备列表、Hero 切换器、剪贴板开关、投屏控制行均动态适配；软件启动后自动扫描同账号在线预连接设备并发起 `preconnect_connect`。
- **任意文件拖拽直发与手机向电脑回传接收**：
  - 支持从电脑拖拽单个或多个文件到左侧设备、首页拖放区或功能设备行发送到 `/Download/vivo办公套件`，拖拽到「文件管理」列表则直接上传至当前浏览目录；
  - 监听手机端通过 `10380` WS 推送的 `FILE_TRANS_TAG:` / `SHARE_TRANS_FILE:`，自动调用 `/pc_file_manager/download_info` + `/pc_file_manager/download` 解包 TAR 流并保存至官方 `pcsuite/config.json` 配置目录（或默认 `Downloads/vivo办公套件`），全程在右下角悬浮队列实时展示进度。
- **原子笔记连续互通、日历同步、录音机同步**：
  - **原子笔记**：逆向复现官方正式环境 `5224` (`keyVersion: 1`) `MaodunCipher` 与 `/vbusiness/*` 云端接口（遵循 `deleted === 1` 在用记录过滤），结合 `10380` WS 实时接收手机端 `NOTE_VIEW_DETAIL` 接力横幅，支持在 PC 笔记编辑框直接调用手机端拍照 (`takePhoto`)、文档扫描 (`takeDoc`)、涂鸦 (`takeGraffiti`)、相册选取 (`takeAlbum`) 并回传插图/文本。
  - **日历同步**：对接 vivo 云端 `/vcalendar/suite/web/calendar/*` 与 MD5 内容签名校验，提供月视图网格、日历源筛选、新建/编辑/删除及标准 `.ics` 导出。
  - **录音机同步**：同时整合 vivo 云端 `recorder-api`（解包 `mAudioBean` / `mRecognizeItemInfoBean` / `mTextArrangementItemInfoBean`）和已连接设备的 `/Recordings/Record`（录音机 / 通话录音 / 应用录音）直读扫描，支持基于 HTTP `206 Range` 的内嵌播放器在线试听、进度下载与删减。
- **独立封装，免装官方套件即可运行**：内置精简 `vivoesService_x64.exe`、`adb.exe` 与账号登录器，支持登录 vivo 账号（自动获取 `openId` / `token` / `userId`）或免登录游客扫码连接。
- **双引擎低延迟投屏（支持手机 + 平板同时投屏）**：
  - 支持 **ADB / 无线 ADB (`scrcpy-server` v5.0.1)** 与 **官方 `10381` 通道**，突破官方客户端没有平板投屏选项的限制；
  - 支持 **高清/标清/超清画质与 30/60 FPS 实时调节**、横竖屏自适应渲染比例修正、导航栏快捷按键与一键截屏；
  - 支持 **硬件熄屏控制（屏幕关闭仍可正常触控与实时投屏）**，并针对 LCD 平板实现背光唤醒恢复。
- **手机/平板屏幕扩展**：封装 `VivoExtScreen.exe`，不仅支持平板作为电脑副屏，也可直接对手机发起屏幕扩展。
- **双端分离的剪贴板同步**：手机与平板可分别独立开启/关闭双向剪贴板同步，内置防回环抑制避免剪贴板内容震荡。
- **轻量化文件管理**：支持全部存储目录浏览、最近文件/图片/视频/文档/音频分类查看、全局搜索、单文件流式下载、TAR 流式上传、新建文件夹、删除及一键回到根目录。

---

## 三、关键问题排查与解决记录

| 现象 | 根因分析 | 解决方案 |
| :--- | :--- | :--- |
| 发起预连接后日志卡在 `BRR:-90` / `CANCEL` 或 `10380` 拒连 | 本地缺少 `127.0.0.1:9199` 回调服务，`vivoesService` 无法上报 `/reportWifip2pStatus`、`/checkAuthStatus`、`/connectDevice` | 实现 `callback-server.js` 完整承接 `9199` 回调与子进程 WS 转发，建链成功率恢复正常 |
| 扫码连接报错 `getaddrinfo ENOTFOUND 192.168.6.215,` | 云端 `/scan/getPhone` 返回的 IP 末尾带有逗号 `,` | 在扫码响应解析与连接入口清洗 IP 列表中的空白与多余逗号 |
| 平板投屏窗口画面被压缩、横竖屏比例不对，且官方不支持平板投屏 | 原生 `10381` 通道受限于官方设备策略，且固定竖屏容器未按平板动态分辨率更新宽高比 | 集成 `scrcpy-server` v5.0.1 低延迟引擎，同时解析会话分辨率变更包动态调整投屏窗口与画布比例 |
| 平板 LCD 屏幕开启熄屏控制后，点击「恢复亮屏」或关闭窗口仍黑屏 | `scrcpy-server` `SET_DISPLAY_POWER(false)` 直接操作 SurfaceFlinger 切断背光 PWM，未经过 `DisplayManagerService`，LCD 面板切回 `POWER_MODE_NORMAL` 不会重新点亮背光 | 在 `scrcpy-mirror.js` 中增加亮屏恢复前状态保存与 `cmd display power-off 0` → `power-reset 0` → `input keyevent 224` 背光复位流程；OLED 手机亮度正常时自动跳过以避免闪屏 |
| 文件管理首次打开根目录正常，进入子目录后返回 `/storage/emulated/0` 显示为空 | 官方 `/pc_file_manager/channel` 查询内部存储根目录必须传 `data: "/"`，传入 `"/storage/emulated/0"` 会返回空；而新建目录、上传和子目录 `/Download/...` 需补全 `innerRoot` 且分页上限需提升至 500 | 在 `file-manager.js` 中统一通过 `normalizeListPath`、`resolvePhysicalDir` 与多页拉取处理边界路径，上传/建目录后自动刷新目录并接入流式下载进度 |
| 原子笔记同步为 0、日历同步为 0、云端录音显示为默认占位名 | 笔记盾密钥误用测试环境 `5222`、`vbusiness` 多了 `/note-api` 前缀且 `deleted === 1` 才是有效记录；日历实际走 `/vcalendar/suite/web/calendar/*`；云端录音元数据嵌套在 `mAudioBean` 中 | 按官方客户端抓包与 `app.asar` 校准正式环境 `5224` 公钥、真实网关路径、`deleted === 1` 过滤与 `mAudioBean` 字段解包 |
| 手机向电脑发送文件推送 `FILE_TRANS_TAG:` 后电脑未保存 | 原实现仅在 WS 日志透传 `FILE_TRANS_TAG:`，未联动 `/pc_file_manager/download_info` 与 `/pc_file_manager/download` 解包 TAR 流 | 在 `server.js` 与 `file-manager.js` 新增自动接收流水线，优先读取 `%APPDATA%/pcsuite/config.json` 的接收目录并默认落盘至 `Downloads/vivo办公套件` |

---

## 四、运行、测试与打包指南

所有命令均在仓库根目录执行（Windows PowerShell 5.1 环境请使用 `;` 分隔命令）：

```powershell
cd vivo-connect-v1

# 1. 安装依赖（首次）
npm install

# 2. 运行全部单元测试（30 项）
npm test

# 3. 启动 Electron 桌面端开发模式
npm start

# 4. 或仅启动本地 Web 服务并在浏览器打开
npm run serve

# 5. 打包生成独立 Windows 可执行程序
Stop-Process -Name "vivo-connect" -Force -ErrorAction SilentlyContinue
npm run pack
```

打包输出路径：`dist/vivo-connect-win32-x64/vivo-connect.exe`

> **与官方 `pcsuite.exe` 共存提示**：
> - `127.0.0.1:9199` 本地回调端口在系统中只能由一个主程序监听。请勿同时运行官方 `pcsuite.exe` 和 `vivo-connect.exe`，否则后启动方会因端口占用或回调被抢占导致手机连接异常。
> - 若系统后台已有官方 `vivoesService_x64.exe` 在运行，`vivo-connect-v1` 会自动复用该服务并在自身退出时保留它，不会误杀外部服务。

---

## 五、验证边界与后续演进方向

### 当前验证范围
- **静态逆向已验证**：官方 `app.asar`（含 `app-connection.js`、`app-modules.js`、`app-modules-note.js` 等）业务编排、`9197/9199/10380/10381/2200` 协议栈、`NoteMaodunCipher` 加解密头部格式、日历与录音云端接口、文件拖拽 TAR 传输协议与 Android APK 对应接口均已核实。
- **自动化测试已验证**：`npm test` 全部 **30/30** 项协议与模块回归测试通过（`test/protocol.test.js`，包含多设备槽位/剪贴板接力、`/Download/vivo办公套件` 拖拽传输进度、原子笔记 `MaodunCipher` 与 `takePhoto` WS 接力、日历同步与 `.ics` 导出、录音机云+本地双源同步与 Range 在线播放等，均为本地 Mock 服务/Mock 网关验证）。
- **实机联调状态**：
  - 已在 `vivo X300 Pro` + `iQOO Pad5 Pro` 上验证通过的基础链路：自动预连接发现与建链、双设备并发连接、投屏（含平板比例修正、画质/FPS 调节、LCD 熄屏/恢复亮屏）、屏幕扩展、剪贴板同步、文件管理读写。
  - **待用户真机实测的新增功能**（当前仅通过本地 Mock 测试，尚未连接真机与真实 `psuite.vivo.com.cn` 线上云接口验证）：3 台及以上多设备同时并发连接、任意文件拖拽发送 `/Download/vivo办公套件` 与真机进度条表现、原子笔记线上云接口加解密同步与 WS 连续互通采集、vivo 账号在线日历与云端/设备录音同步。

### 尚未覆盖 / 后续可演进方向
1. **双设备同时屏幕扩展**：受限于官方 `VivoExtScreen.exe` / 底层服务单实例机制，当前一次仅可对单台设备开启扩展屏。
2. **VDFS 虚拟磁盘（`5678`/`5679`）与云端跨网远程互联（`wss://x-trans.vivo.com`）**：协议已逆向定位，尚未集成到 `vivo-connect-v1` 客户端。
3. **原生组件完全自研**：`vivoesService_x64.exe`（BLE/WFD 建链）、`vivoScreen.exe`（10381 官方投屏）和 `VivoExtScreen.exe`（扩展屏）目前以精简封装方式复用，后续如需彻底脱离官方二进制，可基于已逆向的 TLV/投屏帧协议使用 Rust/C++ 重写替代。
