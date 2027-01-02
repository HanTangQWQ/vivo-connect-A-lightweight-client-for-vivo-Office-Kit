# vivo 轻连（vivo-connect-v1）—— vivo 办公套件逆向分析与轻量化重制总结

本项目旨在对官方 **vivo 办公套件（`pcsuite` v7.0.6 / v7.2.1）** 进行协议逆向分析，并重制一套更轻量化、支持手机/平板双设备并发互联的桌面客户端（`vivo-connect-v1`）。

---

## 目录结构

| 路径 | 说明 |
| :--- | :--- |
| `docs/protocol.md`（同步至工作区根目录 `逆向结论.md`） | 本文档：官方互联机制逆向结论、`vivo-connect-v1` 架构功能、实机排坑记录与构建指南 |
| `pcsuite/` | 官方 `pcsuite` 原版运行目录（仅作静态逆向与原生组件提取参考，未做修改） |
| `vivo-connect-v1/` | 轻量化重制版 Electron + Node.js 桌面客户端源码、测试与打包输出目录 |
| `多设备互联_3.1.4.6.apk` / `连接中心_*.apk` 等 | 从设备提取的配套 Android 系统组件安装包（辅助协议定位） |

---

## 一、官方 vivo 办公套件（pcsuite v7.0.6 / v7.2.1）互联机制逆向结论

本文档基于对 `pcsuite` Electron 主/渲染进程（`pcsuite/resources/app.asar`）、本地原生服务与 SDK（`vivoesService_x64.exe`、`PcsuiteConnectSDK.dll`、`VivoMtpUtil.dll`、`VivoCastSDK.dll`、`vivorelay.exe`、`vCamera.exe`、`Filters.dll`、`PCMode.exe`、`vivoScreen.exe`、`VivoExtScreen.exe`、`vdfsServer.exe`、`vivoSyncService.exe`）以及 Android 端组件（`connbase.apk`、`pcsuite.apk` 等）的静态逆向与实机联调验证整理。

### 1. 整体架构：分层解耦 + 多进程微服务

官方套件采用“**底层发现/建链服务 + Electron 业务编排中枢 + 独立原生功能子进程**”的三层架构，与 Android 端两个系统级组件一一对应：

```text
[PC 端]                                                    [手机 / 平板端]
┌────────────────────────────────────┐                     ┌──────────────────────────────┐
│ vivoesService_x64.exe (Win 服务)   │◄── SSDP / BLE / ───►│ connbase.apk                 │
│ 监听 127.0.0.1:9197                │    RFCOMM / WFD /   │ (com.vivo.connbase)          │
│ v7.2.1+ 管道鉴权 \\.\pipe\vivo_auth│    SoftAP / MTP /   │ 负责近场发现、P2P/BLE建链    │
│ 回调 Electron 127.0.0.1:9199       │    NFC              └──────────────┬───────────────┘
└────────────────┬───────────────────┘                                    │ 本地联动
                 │ 本地 HTTP ("len#json" + Bearer HMAC)                   ▼
┌────────────────▼───────────────────┐                     ┌──────────────────────────────┐
│ pcsuite.exe (Electron + Vue 2)     │◄── HTTPS/WSS :10380►│ pcsuite.apk                  │
│ · 监听 127.0.0.1:9198 / 9199 / 9200│    (USB走adb forward│ (com.vivo.pcsuite)           │
│ · ADB 管理 (@vivo/adbkit)          │     LAN/P2P直连)    │ 业务服务端                   │
│ · 云端互联 (wss://x-trans.vivo.com)│◄── Protobuf/WSS ───►└───┬──────┬──────┬──────┬───────┘
└────┬──────────┬──────────┬─────────┘                         │      │      │      │
     │ (本地 WS :9199 via PcsuiteConnectSDK.dll)               │      │      │      │
     ├─► vivoScreen.exe / PCMode.exe ◄── 投屏/电脑模式 :10381 ─┘      │      │      │
     ├─► vCamera.exe + Filters.dll   ◄── 共享摄像头 /shareCamera ─────┘      │      │
     ├─► vivorelay.exe               ◄── 键鼠协同/拖拽 :8903 / :8904 ────────┘      │
     ├─► vdfs.exe / vdfsServer.exe   ◄── 虚拟磁盘(Dokan2) :5678 / :5679 ────────────┘
     ├─► VivoExtScreen.exe           (扩展屏)
     ├─► vivoControl/vivocontrol.exe (独立 Electron + vivo_rtc.dll / eXosip.dll 远控)
     └─► vivoSyncService.exe         (MQTT + VPush 云同步：笔记/相册/日历/待办)
```

### 2. 核心端口与本地通信协议表

| 端口 / 管道 | 所属端 | 协议 / 作用 | 证据来源 |
| :--- | :--- | :--- | :--- |
| **`9197`** | PC (`vivoesService`) | 本地 HTTP RPC，请求体格式为 `<字节长度>#<JSON>`（如 `47#{"event":"startSSDPScan","app":"pcsuite","args":[]}`）；**v7.2.1 起默认启用 `VivoesAuthMiddleware`**：请求头需附带 `Authorization: Bearer <timestampMs>.<nonce16BHex>.<hmacSha256Hex>` | `app-connection.js`、v7.2.1 `vivoesService_x64.exe` |
| **`9200` / `\\.\pipe\vivo_auth_server`** | PC (`pcsuite.exe` / `VClawHttpServer`) | **v7.2.1 新增本地认证网关与命名管道**：管道向受信任客户端下发 `1.1.0:trusted:<masterKey>:<port>:===ack===`；`9200` HTTP 提供 `/health`（含 `masterKeyHash` 供 `vivoesService` 检测宿主重启）与 `/token/create` | v7.2.1 `app-connection.js`、`main.js`、`vivoesService_x64.exe` |
| **`9198` / `9199`** | PC (`pcsuite.exe`) | 本地 HTTP/WS Hub：`vivoesService` 回调通知（`/connectDevice`、`/reportWifip2pStatus`、`/checkAuthStatus`、`/buryPoint`、`/nfcConection` 等）及虚拟摄像头 `Filters.dll` 回调（`/invokeShareCamera`、`/updateShareCameraUsers`）；原生子进程通过 `PcsuiteConnectSDK.dll` 连入 `ws://127.0.0.1:9199` 收发 `command:` / `msg:` / `receipt:` / `heartbeat:` / `close:` | `main.js`、`PcsuiteConnectSDK.dll`、实机联调 |
| **`10380`** | 手机/平板 (`pcsuite.apk`) | **核心控制与数据 HTTPS/WSS 服务**（`/version`、`/base-info`、`/ws/heart-beat`、`/pc_file_manager/*`、`/upload/*`、`/download/*` 等） | `app-connection.js`、`pcsuite.apk` |
| **`10381`** | 手机/平板 (`pcsuite.apk`) | **屏幕镜像、反控、电脑模式与摄像头采集流服务**（`/mirror/screen`、`/mirror/control`、H.264/H.265 编码流等） | `VivoCastSDK.dll`、`MirrorSDK.dll`、`pcsuite.apk` |
| **`5678` / `5679`** | 手机 `5678` / PC `5679` | **VDFS 分布式文件系统**（配合 `dokan2.dll` 将手机存储挂载为 Windows 盘符） | `main.js`、`vdfsServer.exe` |
| **`8903` / `8904`** | 手机 `8903` / PC `8904` | **Relay 键鼠协同 / 剪贴板 / 跨屏文件拖拽** | `main.js`、`vivorelay.exe` |
| **`2200` (UDP)** | 局域网组播 `239.255.255.250` | **私有 SSDP 设备发现**（非标准 1900 端口，`NT:vivo_connect`，`USN:00000837-0000-1000-8000-00805F9B34FB`） | `connbase.apk`、`vivoesService_x64.exe` |

### 3. 五种互联建链方式

`CONNECT_MODE = { USB, SCAN, BLE, WLAN, QCLOUD("CLOUD") }` 中，**所有近场方式的目标都是获取设备可达 IP 并拉起手机/平板端 `10380` 服务，随后统一进入 `connect_device2()` 三步握手**：

1. **USB 有线互联（ADB + MTP 快速建链）**：通过 `adb forward` 将 PC 本地端口转发至手机 `10380` / `10381` / `5678` / `8903`，反向转发 `5679` / `8904`，并拉起 `com.vivo.pcsuite/.service.AdbPortalService`。
2. **局域网发现与直连（WLAN / SSDP）**：`vivoesService`（或原生 UDP `2200` 组播）发送 `M-SEARCH` 携带 `openId:` 头；`connectSSDP` 负责唤醒休眠的 `10380` 服务并返回局域网 IP。
3. **蓝牙发现 + Wi-Fi Direct / SoftAP 无网直连（BLE / PreConnect）**：通过 `preconnect_startScan` 扫描同账号设备，调用 `preconnect_connect` 经历 `PFD`（查找）→ `BCW`（创建 Wi-Fi Direct P2P）→ `BSW`（蓝牙下发 P2P 凭证）→ `BRR`（等待蓝牙回执）→ `BPR`（解析回执）→ `BGW`（获取 P2P IP），无需路由器即可高速互联。
4. **扫码连接（SCAN / QRCode）**：PC 向云端申请 `/scan/sid` 生成二维码并长轮询 `/scan/getPhone`，支持登录态与免登录游客模式。
5. **跨网远程互联（CLOUD / WAN）**：通过 `token` / `openId` / `deviceId` 连入 `wss://x-trans.vivo.com/trans/v2/ws`，基于 Protobuf `MessageBase` + `ForwardMessage` 与 VPush 唤醒实现跨网传输。

### 4. Port 10380 统一握手与实机验证细节

1. **Token 与 TLS**：生成 `connectToken = SHA256(pcIp[0] + randomStr(4))`；连接 `https://<ip>:10380` 与 `wss://<ip>:10380` 时忽略自签证书（`rejectUnauthorized: false`），必要时降级 HTTP。
2. **三步建链**：
   - `POST /version`：校验 `pcSuiteVersionCode`、`connBaseVersionCode`；
   - `POST /base-info`（Header 携带 `newToken`、`X-ES-HTTP-VERSION: 1`）：交换 `pcDeviceId`、`pcBleId`、`openid`，获取手机型号、屏幕分辨率、`innerRoot`、Wi-Fi/P2P 频段、`isSupportPCMode` 等；
   - `WSS /ws/heart-beat`（子协议 `["v1.hc.vivo.com.cn", connectToken]`）：每 5 秒发送心跳 `{"state":"normal"}` 并承载各类业务信令。
3. **实机联调补充发现**：
   - **v7.2.1 `9197` 鉴权升级（`VivoesAuthMiddleware` + `PcsuiteAuth` + `VClawHttpServer`）**：
     - 升级到官方 `v7.2.1` 后，系统服务 `vivoesService_x64.exe` 默认启用 `VivoesAuthMiddleware::verify`，无有效凭证直接拒绝并返回 `{"code":401,"error":"no-credential"}` / `invalid-hmac` / `masterkey-unavailable` / `timestamp-expired`。
     - 认证链路：`vivoesService` 通过命名管道 `\\.\pipe\vivo_auth_server` 连接宿主获取 `1.1.0:trusted:${masterKey}:${authPort}:===ack===`，并通过 `GET http://127.0.0.1:${authPort}/health` 的 `masterKeyHash`（`sha256(masterKey).slice(-10)`）感知宿主重启；宿主每次调用 `9197` 需附带 `Authorization: Bearer ${tsMs}.${nonce16BHex}.${HMAC_SHA256(masterKey, tsMs + "." + nonce16BHex)}`。
     - 当外部 `vivoesService_x64.exe` 已在线但返回 `401` 时，宿主可通过无鉴权头的 `updateAuthStatus` 事件通知服务重连管道刷新 `masterKey`（切勿重复拉起第二个内置 `vivoesService` 进程抢占 `9197` 端口）。
   - **本地 `9199` 回调强依赖**：`vivoesService` 在执行 `preconnect_connect` 过程中会向 `http://127.0.0.1:9199` 回调 `/reportWifip2pStatus`、`/checkAuthStatus`、`/connectDevice`、`/buryPoint` 等接口；无 `9199` 监听时建链会被取消或异常。
   - **扫码返回 IP 格式**：`/scan/getPhone` 返回的 IP 字符串可能附带尾部逗号（如 `"192.168.6.215,"`），必须清洗后再建链。
   - **文件管理路径不对称、分页与实时刷新**：
     - `/pc_file_manager/channel`（`REQUEST_POSTS_FILELIST`）查询根目录时 `data` 必须为 `"/"`，查询子目录才传完整路径（如 `"/storage/emulated/0/DCIM"`）；而新建文件夹与上传则必须使用物理根路径 `innerRoot`（`"/storage/emulated/0"`），分页单页上限 500。
     - 设备端部分子目录会返回 `totalCount: 0` 但 `dataList` 非空，分页退出判断必须基于 `batch.length < perPage` 或 `totalCount > 0 && allItems.length >= totalCount`（不能见 `totalCount === 0` 就提前截断）。
     - `10380` WS 实时推送 `UPDATE_STORAGE:` 与 `NOTIFY_SCREEN_SHOT_SYNC:` 通知目录变更；向手机上传/新建文件后 Android `MediaStore` 存在短暂索引延迟，需对受影响目录做延迟/重试刷新以保证界面即时可见。
     - **「全部存储」MediaStore-only 根因与 ADB 实时直读**：实机反编译 `com.vivo.pcsuite` (`LX2/c;` / `FileHandler`) 确认，手机端 `REQUEST_POSTS_FILELIST` 并不调用 `File.listFiles()`，而是查询 `MediaStore.Files.getContentUri("external")`（按 `relative_path like ...` 过滤）；而 `DownloadFileController`（`/download/down_files`）直接通过 `new File(path)` 读取磁盘。因此，第三方应用（如 MT 管理器）写入的文件、`.apk`/`.apks` 或含 `.nomedia` 目录在未触发媒体库扫描时会返回 `{"dataList":[],"totalCount":0}`。当目标设备槽位已绑定在线 ADB 时，客户端对 `REQUEST_POSTS_FILELIST` 通过 `adb shell stat -L -c '%F\t%s\t%Y\t%n'` 直读真实文件系统（失败时自动回退 `:10380` 媒体库），并在手动刷新时后台触发 `adb shell content call --uri content://media --method scan_file --arg <dir>` 同步更新手机 `MediaStore`。
   - **`scrcpy-server` 硬件熄屏与 LCD/OLED 差异**：`SET_DISPLAY_POWER(false)` 直接操作 SurfaceFlinger `POWER_MODE_OFF`，绕过 `DisplayManagerService`。OLED 手机切回 `POWER_MODE_NORMAL` 可直接恢复，但 **LCD 平板** 会因此关闭背光 PWM 供电且系统不会主动重开，需通过 `cmd display power-off 0` → `power-reset 0` → `input keyevent 224` 重新触发背光唤醒。
   - **投屏隐私保护（`:10381` 隐藏通知 / 来电 / 通知栏 / 控制中心 / 状态栏）**：逆向 `pcsuite` v7.2.1 `VivoCastSDK.dll`（`0x100274a7`）与 `KeyMouse.dll`（`KeyMouse::ProcessPrivacyEvent`，`0x100198c9..0x10019957`）确认两处报文类型不同：
     - 初始握手 `/mirror/screen` `SCREEN_START:{...}`：`"screenPrivacy": true | false`（JSON **布尔值**）；
     - 投屏中实时切换 `/mirror/control`：`PC_MIRROR_CONFIG:{"screenPrivacy":"true"|"false","sessionId":<sid>}`（JSON **字符串** `"true"`/`"false"`，`sessionId` 为整数）；
     - 原生 `vivoScreen.exe` 启动参数：`screenPrivacy:1` / `screenPrivacy:0`；
     - 仅 OriginOS `:10381` 引擎原生支持图层过滤（不改动手机本机显示），ADB `scrcpy` 通道直接镜像 `display_id=0` 不具备该能力。
   - **投屏电脑音频播放（`:10381` AAC-ADTS 复用流 + WebCodecs `AudioDecoder`）**：反汇编 `pcsuite` v7.2.1 `VivoCastSDK.dll`（`0x10022323..0x10022463`、`0x100273a6..0x100273c6`、`0x10025b99..0x10025bfd`）、`KeyMouse.dll`（`KeyMouse::ProcessAudioEvent`，`0x10017400..0x10017605`）与 `AudioDecoder.dll` 确认：
     - **复用通道**：音频帧直接复用既有 `/mirror/screen` WebSocket（无独立音频 WS 路径）；
     - **帧格式**：`"FRAME:"`（6B）+ 8 字节时间戳 + 2 字节元数据 = 16 字节包头，其后紧跟 AAC-ADTS 帧（`0xFF 0xF0..0xF9`，如 `0xFF 0xF9` / `0xFF 0xF1`）；视频帧在偏移 16 处为 H.264 Annex-B 起始码 `00 00 00 01`（服务端必须**先**识别 ADTS 再解析 H.264，避免把音频包误送视频解码器）；
     - **初始握手 `/mirror/screen` `SCREEN_START:{...}`**：`"no_audio": false`（电脑播放）或 `true`（手机播放），为 JSON **布尔值**；应用子窗口 `/mirror/app_screens` 保持 `no_audio: true` 防重复发声；
     - **投屏中实时切换 `/mirror/control`**：`PC_MIRROR_CONFIG:{"sessionId":<sid>,"no_audio":"false"|"true","update_place":"no_audio"}`（注意 `"no_audio"` 为 JSON **字符串** `"false"`/`"true"`，且必须附带 `"update_place":"no_audio"`，可无缝切换无需重建视频流）；
     - **浏览器/Electron 解码播放**：代理以二进制帧类型 `pktType = 3` 下发 ADTS 载荷，`mirror.html` 使用 WebCodecs `AudioDecoder`（`mp4a.40.2` + 2 字节 AudioSpecificConfig）解码为 PCM 并经 `AudioContext` 调度播放（Electron 启动时附加 `autoplay-policy=no-user-gesture-required` 确保预选电脑音频即开即响）。
   - **投屏帧率边界（`:10381` 锁 60 FPS vs ADB `scrcpy` 高刷 90/120 FPS）**：反汇编 `VivoCastSDK.dll`（`0x10027564`：`push 0x3c`）确认官方 `:10381` 写死 `refresh_rate: 60` 且无动态帧率控制指令，故 WebCodecs `:10381` 在前后端统一锁定为 `30/60 FPS` 并禁用 `90/120` 选项给出提示；ADB `scrcpy-server` v5.0.1（`SurfaceEncoder.createFormat` 硬编码 `frame-rate=60`）通过补充 `video_codec_options=frame-rate:int=<fps>,operating-rate:int=<fps>` 及按帧率提升码率（90 FPS ×1.15 / 120 FPS ×1.25，失败自动回退）支持高刷，实测 vivo `V2502DA`（Android 17，`c2.mtk.avc.encoder`）无线 ADB 达 **126 FPS（2K `1152×2560`, 20 Mbps）** / **89 FPS（1080P `864×1920`, 16 Mbps）**。
   - **无线调试未发现弹窗次数上限**：`app-prefs.json` 持久化 `wirelessAdbNotFoundHintCount`（上限 `MAX_WIRELESS_ADB_NOT_FOUND_HINTS = 2`）；`not-found` 弹窗累计提示 2 次后自动静音（仅写静默日志），不影响 `unpaired` 配对提示；一旦无线 ADB 成功连接或用户手动重开 `autoWirelessAdb` 开关即清零重置。
   - **手机向电脑发送文件（`FILE_TRANS_TAG:` / `SHARE_TRANS_FILE:`）完整闭环**：手机通过 `10380` WS 推送文件元数据数组后，PC 端依次执行 `POST /pc_file_manager/download_info?id=<uuid>` 与 `GET /pc_file_manager/download?id=<uuid>` 流式接收并解包 USTAR/PAX TAR；**落盘完成后必须通过 `10380` WS 回传同 `id` 的 `TRANS_FILE_SUCCESS:{"successCount":N,"id":"<uuid>"}`**（失败则回传 `TRANS_FILE_FAIL:`），否则手机端进度会一直卡在 `99%`。
   - **云端业务接口与连续互通**：
     - **原子笔记**：`https://psuite.vivo.com.cn/vbusiness/*`（无 `/note-api` 前缀）；盾加密需使用正式环境 `5224` 公钥头（`keyVersion: 1`，而非测试环境 `5222`）；笔记记录中 `deleted === 1` 为正常有效笔记（`0` 为回收站，`-1` 为彻底删除）；`/note/getContent/v2` 返回纯 HTML 字符串，需与列表缓存合并标题等元数据。
       - **写入同步序列与回收站**：写入前需调用明文 `POST /sync/getSyncState`（`{ type: 0 }`）获取账号最新 `updateCount` 作为 `lastUpdateCount`（否则报 `50000: 服务器同步存在冲突`）；HTML 内 `syncProtocolVersion` 须设为 `0`（`200` 仅用于 `/note/getAllNote/v2` 等拉取接口）；`/note/expunge` 通过参数区分入回收站（`remove`）与永久删除（`delete`）。
       - **文件夹分类与统计**：`POST /noteBook/getList` 传 `beforeUsn: 0` 会返回 `[]`，省略 `beforeUsn` 仅传 `{ maxEntries: 100000 }` 才返回完整笔记本目录，配合 `POST /statistics/note` 获取全部/未分类/已加锁与各文件夹笔记计数。
       - **云盘 STS 附件、音频与手写 `.hdw`**：附件需先通过 `/note/getIncludeItem/v2` 获取 `resourceKey` 与 `domainAddr`，再调用 `POST /vclouddisk/api/suite/web/meta/getStsToken.do`（`{ tokenType: 1 }`，请求头仅携带 `openId` 和 `token`，**不能携带含 `cloudChecksum=null` 的 `Cookie`**，否则触发 `20005: 登录验证失败`）拿 `stsToken`，最后直连 `${domainAddr}/api/file/webdisk/source/${resourceKey}?stsToken=...`。实机 `<vnote-audio2>` 音频实为 `fLaC` 无损流却被 CDN 标为 `audio/x-mpeg`/`.mp3`，服务端需先按文件头魔数识别真实 MIME 并提供 HTTP `206 Range` 播放；手写笔记（`type === 100`）`.hdw` 附件实为 Store/Deflate ZIP，内含 `info.json` 与 `thumbnails/*.webp` 底图及多图层笔迹。
       - **OriginOS 富文本标签**：笔记正文中空行表现为 `<p style="text-align:left;"><span style="font-size:16px;"></span></p>`，并含 `span[vcolor]`、`vnote-mark[type="0|1"]`（斜切/圆角高亮）、`vnote-underline`、`vnote-font[position="0|1"]`（`border`/`slash`/`angle`/`quote`）、`vnote-symbol`（按类型独立计数、`slash`/`angle` 小写 `a..z`）、`vnote-divider`（`smile` 单弧连双环、`xxoo`/`line`/`dotted`）、`<vnote-todo>/<todo-item>`、`vnote-layout`（需隐藏 `<layout_height>` 占位块）、`vnote-image`（含 `type="tuya"` 涂鸦）及 `vnote-audio2`。
       - **调用设备连续互通（`app-modules-note.js`）**：`requestCode` 必须为整数枚举 `ACTION_CODE = { CANCEL: 0, FIRE: 1, ISSAVE: 2, RESUME: 3 }`（传时间戳字符串会被手机忽略）；手机端回包为纯 JSON（匹配 `SMART_VISION = '"cmd":"'`），会先推送中间状态 `resultCode: 4`（`CALL_SUCCESS`，已拉起手机相机/涂鸦/相册）或 `3`（`LOCK_SCREEN`），不能提前结束 Pending 状态，需持续等待直至 `resultCode: 0`（`SUCCESS`）或 `1`（`CANCEL_SUCC`）；`takeGraffiti` 从 `data.savePath` 拉图且支持发 `requestCode: 2, isSave: true` 结束涂鸦；`takeAlbum` 返回 `[{ filePath, mimeType }]` 并按 `srctype=<mimeType>` 下载。
     - **日历**：实际网关路径为 `/vcalendar/suite/web/calendar/*`（非 `/calendar-api/...`）；`guid`/`cloudVersion`/`cloudMaxVersion` 均为 18–19 位 64 位 Snowflake 字符串（超出 JS `Number.MAX_SAFE_INTEGER`），强转 `Number()` 会丢失末位精度并触发 `HTTP 404: 云端找不到对应数据`；`dtStart` 需对齐整秒后再算 `buildCalendarContentHash` MD5，更新时需保留原 `moduleData` 扩展字段并按 `(displayName, color)` 映射 `calendarId`；色值采用官方 16 色调色板（`colorIndex` 1–16）及有符号 32 位 ARGB 整数转换，并支持日历账户名中文化（`local calendar`/`local account` → 个人、`vivo default`/`vivo work` → 工作等）。
   - **任务接力、键鼠协同、共享摄像头与电脑模式协议补充**：
     - **任务接力（`10380` WS）**：通过 `TELECOM_EVENT` / `HANDOFF_PC_ACTION` 接收来电接力并由 WebCodecs 解码 AAC-ADTS 语音流；识别验证码并自动写入剪贴板（带防回环）；通知消息携带图标延迟拉取并按同账号手机/平板 `aggregateKey` 去重聚合；截图与相机拍照触发 `IMAGE_RELAY` 后延迟拉取缩略图。
     - **键鼠协同（`vivorelay.exe` `:8904` + `PcsuiteConnectSDK` `:9199` 全双工 WS）**：建链遵循 `SHADOW_LIKE:startup` → `on_mobile_device_connected`（USB 通道 `anywhere_control`/`super_clipboard` 重映射至 `basePort+3`，`vdfs` 为 `basePort+2`）→ `SHADOW_LIKE:ready` → `bizAction` (`open`)；`on_startup_paraments`/`getPcState` 必须提供 `vdfsPath`（`%APPDATA%\pcsuite\VDFS`），开启或状态变更后必须下发 `msg:` `on_position_info_changed` 光标方能跨屏；通过 `RELAY_CONNECT_STATUS:1/0` 在协同接管 `:8904` 剪贴板时暂停 `10380` 通道防重复；实测手机端（OriginOS 7）上报 `anywhere_control.isSupported: false` 不支持键鼠协同，平板端为 `true (version: 20704)`。
     - **共享摄像头（`vCamera.exe` + DirectShow `Filters.dll` + `:9199` `/shareCamera` WS）**：
       - DirectShow 驱动（`HKLM\...\CLSID\{860BB310-...}\Instance\{8E14549A-DB61-4309-AFA1-3578E927E933}`，FriendlyName `vivo办公套件摄像头`）在第三方会议/直播软件（OBS、腾讯会议、微信或 Electron `getUserMedia`）调用摄像头时向 `127.0.0.1:9199` 发送 `POST /invokeShareCamera` 和 `POST /updateShareCameraUsers`。
       - PC 与手机通过 `10380` WS 交互 `PC_GET_CAMERA_STATUS:`、`PC_GET_CAMERA_CONFIG:`、`PC_GET_CAMERA_CAPABILITY:`（可上报多摄如 `Master`/`Wide`/`Tele3P5x` 与 4K 支持）、`PC_REQUEST_CAMERA_AUTH:`、`PC_RESPONSE_CAMERA_AUTH:`、`PC_UPDATE_CAMERA_PARA:`、`PC_ENABLE_CAMERA_AUTH:`、`PC_THIRD_PARTY_APP:`、`PC_THIRD_PARTY_APP_EMPTY:` 与 `PHONE_TO_PC_CAMERA_RUN_STATE:`；同时宿主与 `vCamera.exe` 通过 `:9199` `/shareCamera?hashId=shareCamera` WS 互通 `pc_set_vcam_option`、`pc_set_vcam_state`、`pc_vcam_start`、`phone_set_vcam_state`。
     - **手机端电脑模式（`vivoScreen/PCMode.exe` + `:10381` + `:9199` `/PCMode` WS）**：
       - 开启前先向手机发送 `10380` WS `pc_mode_authrity:{"source":"4"}`，收到 `pc_mode_authrity:{"auth":1}` 后以 `moudleName:PCMode`、`mirror_type:1`、`is_support_pc_mode:true`、`from:4`、`no_audio:0|1` 启动 `PCMode.exe` 连接手机 `:10381`（并映射儿童模式/低电量/分屏/无线投屏/扩展屏/键鼠协同等 `auth=0,2..27` 冲突码）。
       - `PCMode.exe` 连入 `:9199` `/PCMode?hashId=PCMode` WS 后，宿主需回复 `heartbeat:`、处理 `command:`（`get_app_state` / `close_app_action`）并返回 `receipt:`，接收 `msg:` `on_first_frame_data_from_mirror` 与 `exit_and_show_dialog`，并可运行时同步 `no_audio`（声音输出设备：0 电脑 / 1 手机）与 `openFileMethod`（0 询问 / 1 电脑 / 2 手机）。
       - **实机设备边界**：已实机验证平板端固件不响应 `pc_mode_authrity:{"source":"4"}`（10 秒超时无回包）且无 `10381` 服务，故客户端限定电脑模式仅对手机开放。
     - **三品牌蓝牙耳机协同协议（vivo / iQOO、OPPO / 一加 / realme、华为 / HONOR）**：
       - **Windows 蓝牙辅助程序（`vivo-bt-helper.exe`）**：通过 `ws2_32.dll` (`AF_BTH` / `BTHPROTO_RFCOMM`) + `bthprops.cpl` 完成已配对设备枚举、本机 A2DP/HFP/AVRCP 服务切换及 RFCOMM/SPP 透传，支持显式指定 `[uuid|-]`（`Guid.Empty`）与 `[port]`（频道号 `1`/`15`/`0` SDP 查询）。
       - **vivo / iQOO GAIA RFCOMM（`00000837-d102-11e1-9b23-00025b00a5a5`）**：参考 `vivotwscontrollerforwin11` / `Zhaoyi-ya/TWS-Pods-PC`（GPL-3.0-only）、`HyperEars` 与 `FLuoXue/VivoPodsManager`，采用 GAIA 帧 `0xFF [ver] [flags] [len] [vendor] [cmd] [payload]`，覆盖 41 款型号（v3/v4 协议族），支持电量（`0x0207`/`0x8207`）、降噪与 7 档强度（`0x0130`/`0x0230`）、DeepX EQ（`0x0118`）、佩戴（`0x020D`）、查找响铃（`0x0120`）、固件（`0x021C`）、时间同步应答（`0x8509`→`0x0509`）、空间音频（`0x0139`）、低延迟（`0x0151`）与双连管理（`0x0249`/`0x014A`）。
       - **OPPO / 一加 / realme OPO v1（`0000079a-0000-1000-8000-00805f9b34fb` 等多 UUID + channel `15` 回退）**：参考 `TIANLI0/EncoDeck` / `Swastik36/OPPO-Earbuds` / `Zhaoyi-ya/OppoPodsManager`，使用 `0xAA` 起始字节 + base-128 varint 长度帧，覆盖 60 款型号；适配降噪叶子位差异（Enco X4 / Free4 使用自适应叶子位 `11`，Air4 Pro 等使用 `7`）与空间音频 V2→V1 回退。
       - **华为 / HONOR SPP（`Guid.Empty` + 固定 RFCOMM channel `1`）**：参考 `melianmiko/OpenFreebuds`（GPL-3.0），使用 `0x5A` 起始头 + TLV 参数 + CRC16-XMODEM 帧格式，覆盖 21 款型号，支持按型号映射 EQ 预设 ID、FreeClip 2 专属佩戴命令 `0x2B25`、低延迟 `0x2B6C` 与双设备连接枚举/切换 `0x2B31`/`0x2B33`/`0x2B36`。
     - **vivo 账号昵称与头像拉取鉴权实证**：
       - `POST https://psuite.vivo.com.cn/vbusiness/account/getUserInfo` 仅携带部分浏览器 Cookie 时会返回 HTTP `401`（`无效的登录凭证`），必须在请求头中同时附带 `openId` 与 `token` 才能返回 `{ nickName, smallAvatar, phone, userId }`；另可由设备 `10380` `/base-info` 回传同名账号 `nickName` 回填。
     - **云端跨网远程互联（`wss://x-trans.vivo.com/trans/v2/ws` + `https://x-trans.vivo.com/forward`）**：
       - `/trans/v2/ws` 在 WebSocket Upgrade URL 查询参数（`token`、`openId`、`deviceId`、`app`、`version` 等）中完成鉴权与上线，连接建立后无需再等待额外 `REGISTER_REQUEST` 回包；消息体采用 Protobuf 3 编码的 `MessageBase` 与 `ForwardMessage` 透传业务信令。
       - 部分代理 / TLS 环境下直接连接 `x-trans.vivo.com` 会触发 `Client network socket disconnected before secure TLS connection was established`，客户端需自动检测 Windows WinINet / `HTTPS_PROXY` 代理配置，支持 `HTTP CONNECT` 隧道与 `ALPNProtocols: ['http/1.1']`，并按 `system-proxy` → `direct` → `direct-retry` 顺序容错回退。
       - 实机验证确认精确 `CLOUD_MODULES` 路由名：`HandShake_Request` 目标必须为 `com.vivo.vdfs`，而 `/version`、`/base-info`、`/pc_file_manager/channel` 等业务请求目标必须为 `com.vivo.pcsuite`（PC 侧文件模块标识为 `com.vivo.pcsuite.fileManager`）；发错模块名会导致手机端静默丢弃并超时。
       - 手机端 `pcsuite` 处于后台休眠时，云端握手携带 `isLaunchByPush: 1` 经 VPush 冷唤醒，需对 `/version` 执行多轮重试（最多 6 × 2.5s）待进程就绪后再发送 `/base-info`（可从 `totalStorage` GB 文本推算 `totalByte`）及 `/pc_file_manager/channel`（传 `category: ''`、`fileCount: 0`、`pageIndex: 0`、`data: normalizeListPath(...)`）；大文件跨网下载走 `https://x-trans.vivo.com/forward` 流式转发。
     - **VDFS 分布式虚拟磁盘（`vdfs.exe` / `vdfsServer.exe` + Dokan2）与 WebDAV 虚拟盘符**：
       - `vdfs.exe`（`--des %APPDATA%\pcsuite\VDFS --port 5678 --appID vdfsClient`）与 `vdfsServer.exe`（`--appID vdfsServer`）通过 `:9199` WS IPC（`/vdfsClient?hashId=vdfsClient`）与宿主通信；宿主必须按官方时序下发 `msg:on_startup_paraments`（含 6 字符 `pcDeviceId`、32 字节 `key`、16 字节 `iv`、`farway`），否则 `vdfs.exe` 约 3 秒后主动断开（`ECONNRESET`）。
       - 连接状态通过 `msg:notifyConnectionState` 下发，`connectFlag` 须为字符串 `'USB'` / `'WLAN'` / `'CLOUD'`；云端仅连场景不发送近场 `on_mobile_device_connected`；宿主对 `command:` 的 `receipt:` 须包裹官方信封 `{ error: '', errCode: 0, data }`（否则 `vdfs.exe` 报 `[E] responseData excluding data.`）；云端转发报文事件名为 `msg:recvCloudForward`。
       - 命名空间注册走 `globalSearch$-$globalSearch` 的 `on_pc_vdfs_module_function_registration`（注意 `resp.data` 为 JSON 字符串，解析后得到 `com.vivo.pcsuite.globalSearch_drag`）。官方 Dokan2 虚拟目录设计为**按需直开路径**（`VDFS\<regName>\<mobileDeviceId>\<filePath>`），根目录本身为空、不支持枚举全部文件。
       - 为在 Windows 资源管理器中提供真实可浏览盘符，客户端内置纯 Node.js RFC 4918 WebDAV 服务（`127.0.0.1:0`，实现 `OPTIONS` / `PROPFIND` / `PROPPATCH` / `LOCK` / `UNLOCK` / `HEAD` / `GET` / `PUT` / `MKCOL` / `DELETE` / `MOVE`，对 `Desktop.ini` 等 Windows Shell 探测文件短路返回 `404` 并对同目录并发 `PROPFIND` 去重），通过 `net use <盘符> http://127.0.0.1:<port>/<slot>` 挂载为 `V:\` 等盘符（依赖系统 `WebClient` / `MRxDAV` 服务，支持 UAC 一键启动）；挂载成功后自动写入 `HKCU\Software\Microsoft\Windows\CurrentVersion\Explorer\MountPoints2\##127.0.0.1@<port>#DavWWWRoot#<slot>` 的 `_LabelFromReg` 并通过 `Shell.Application` 刷新卷标为对应设备名称，卸载时清理该临时注册表项。
     - **vivo TWS 5 Hi-Fi 与「至臻大师音效」**：
       - 逆向 `vivo TWS_9.2.41.10.apk` 确认新增 GAIA 能力查询命令 `0x021D` / `0x821D`（`EARBUD_FEATURE_ID.HIFI = 15` 等）、按型号配置的 `AUDIO_EFFECT_BIT` 掩码（`MASTER_SOUND = 16`）、音效码 `0x0B`（至臻大师，上音大师联合调音）与 `0x04`（电竞声效）。
     - **原子笔记云端文档协议（`app-modules-note.js` 模块 `1339` / `999` / `957`）**：
       - 与原子笔记共用 `https://psuite.vivo.com.cn/vbusiness` 网关及 `openId` / `token` 请求头，同步类型枚举 `SyncType.Doc = 2`。
       - 明文接口包括 `/sync/getSyncState`、`/document/getTotalNum`、`/document/getList`、`/document/get`、`/document/create`、`/document/update`、`/document/expunge` 以及在线编辑 URL `/officeOnlineInner/getEditUrl`（`excel: 's'`、`word: 'w'`、`txt: 'w'`、`ppt: 'p'`、`pdf: 'f'`）。
       - 文件本体读写走 `vclouddisk` STS 接口（`preUpload.do` / `upload.do` / `confirmUpload.do` 与 `download.do` / `source/<metaId>`）。
     - **vivo 云盘与查找设备官方 SSO 内嵌（`CloudSuiteServer` + Webview）**：
       - 通过 `transferToken` 生成免密跳转链接加载 `yun.vivo.com.cn/clouddisk/all` 与 `yun.vivo.com.cn/findphone/bound`，使用独立 `persist:vivo-cloud` 分区并授权 `*.vivo.com.cn` 的 `geolocation` / `notifications` / `clipboard-read` / `clipboard-sanitized-write` 权限。
       - 查找设备网页脚本本身存在拼写错误的 STUN 地址 `stun.services.mozilla1.com`，会持续触发 Chromium `-105` 错误日志；通过在 `electron/cloud-webview-preload.js` 使用 `webFrame.executeJavaScript`（`document_start`）拦截包装 `RTCPeerConnection` 过滤 `mozilla1.com`，并结合 `webview` `setWebRTCIPHandlingPolicy('disable_non_proxied_udp')` 彻底消除报错。
     - **vivo 远控 PC（`vivocontrol.exe`）启动权限与独立生命周期（解耦 `:9199` `/remoteControl` IPC）**：
       - `vivocontrol.exe` PE 清单嵌入 `<requestedExecutionLevel level="requireAdministrator" />`，普通进程直接 `spawn` 会抛出 `EACCES`；通过独立控制台 `cmd.exe /d /c start "" "<exePath>"`（`detached: true, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true`，失败时回退 Electron `shell.openPath`）可无 PowerShell 合规拉起 UAC 提权，且彻底切断 stdout/stderr 继承，避免其 3 秒重试日志刷屏宿主控制台。
       - 逆向 `vivoControl/resources/app.asar`（`APPWSCommunication` 模块 `471`/`518`/`304`）确认：一旦连上 `ws://127.0.0.1:9199/remoteControl?hashId=remoteControl` 并触发 `connected`，客户端会置位 `needCallback()`（`s = true`）；后续无论优雅发送 `close:{"msgId":"..."}` + `code=1000` 还是异常断开，只要触发 `disconnected`，`vivocontrol` 就会在 1 秒后执行 `TASKLIST /FI "imagename eq pcsuite.exe"`，因本程序名为 `vivo-connect.exe` 判定宿主不存在并调用 `hideMainWindow()` 自动隐藏/退出。
       - 因此 `callback-server.js` 主动在 HTTP 升级阶段对 `/remoteControl` 返回 `403 Forbidden`，使 `vivocontrol` 永远不进入 `needCallback` 状态，关闭 `vivo-connect` 后远控 PC 保持独立运行；重复点击远控 PC 则由其内置 Electron `second-instance` 直接前置窗口，且 `remotePcDetector.close()` 不再发送 `close:` 关机消息。
     - **零 PowerShell 机器标识与卸载表检测、`/base-info` 边界**：
       - 注册表 `HKLM\SYSTEM\HardwareConfig\LastConfig`（转大写）与 `(Get-CimInstance Win32_ComputerSystemProduct).UUID` 字节完全一致，且在移除 `wmic` 的 Windows 11 24H2 上同样可用，配合原生 `reg.exe query` 检测卸载表可彻底消除启动阶段 PowerShell 触发火绒「隐藏执行PowerShell」警报。
       - 设备型号（`mobileDeviceName` / `product` / `mobileBrand`）与软件版本（`systemVersionName` / `osVersion` / `androidVersion`）均由 `:10380 POST /base-info` 直接返回，无需 ADB；总存储需兼容 `totalStorage` 字符串换算至 `totalByte`（必要时由 ADB 补齐）；精确电量百分比不在 `/base-info` 内（WS `PHONE_UPLOAD_POWER_STATUS:` 仅上报 `{ isLowBattery: 0|1 }`），实时百分比仍需依赖 ADB。
     - **全局搜索聚合与实机文件字段兼容**：
       - 顶部标题栏居中全局搜索聚合本地内存缓存（笔记/文档/日历/录音）与多设备并发 `/pc_file_manager/global_search`（带单设备 `4500ms` 超时保护）。
       - vivo 实机搜索返回 `{ fileName, savePath, fileType: 1|0, fileSize, date }`（区别于部分通用/ADB 格式 `{ name, path, isDir, size, mtime }`），统一归一化后方可正确识别文件夹并提取 `dirPath` 完成精准路径跳转。
     - **官方 `pcsuite` 进程安全边界：`vivoesService` Windows 服务启动权限边界**：
       - 官方安装的 `vivoesService` Windows 服务默认启动类型为 `DEMAND_START`，且可执行文件嵌入 `requireAdministrator` 清单，非管理员权限直接 `spawn` 会返回 `EACCES`；客户端检测失败后通过合规 UAC 提权执行 `sc config vivoesService start= auto & sc start vivoesService`。
     - **Android 11+ 无线调试动态端口与纯 Node.js UDP mDNS 发现**：
       - 实测设备开启「无线调试」后由系统分配随机高位端口（非固定 `5555`）并通过 `_adb-tls-connect._tcp.local` 广播；官方精简版 `pcsuite/adb_41/adb.exe` 未编译 Bonjour 客户端，导致 Windows 下 `adb mdns services` 失败。
       - 在 `src/adb-manager.js` 实现纯 Node.js UDP 组播（`224.0.0.251:5353`）PTR 探测与 SRV/A 记录解析，实机局域网可稳定发现动态端口（如 `192.168.6.240:38125`）；结合预连接自动回填设备 IP 实现自动无线 ADB 连接，并对 mDNS `._adb-tls-connect._tcp` 传输类型与 `sysfs` 电量读取做了兼容兜底。
     - **`原子随身听_17.0.12.2.apk` 静态逆向结论**：
       - 通过只读分析 ZIP / AXML / DEX 确认该应用未开启本地 TCP/UDP/HTTP/WS 监听端口，不支持免 ADB 局域网直连读取播放信息或切歌；仅声明 Android 16+ AppFunctions 媒体控制/播放状态/歌词接口（需经 `adb shell cmd app_function` 调用）。
     - **官方 `:10380` 协议 PC → 手机通知能力边界**：
       - 扫描 `pcsuite/resources/app.asar` 中全部 WS 消息前缀确认：所有 `NOTIFY_*`（`NOTIFY_CLIENT_RECEIVED_NOTIFICATION:`、`NOTIFY_RECEIVED_SMS_CODE:`、`NOTIFY_PHONE_CALL:` 等）均为**手机 → PC 单向推送**；PC → 手机仅包含 `CLIPBOARD_TEXT:`、`PC_CONFIG:`、`PC_CLICK_NOTIFICATION:`、通话控制与文件传输，无官方 PC 推自定义通知到手机通知栏的接口。
     - **录音机云端音频播放/下载与转写边界**：
       - 逆向 `pcsuite` 模块 `802` 确认：云端录音音频通过 `metaList[].metaId` 定位，缺失 `domain` 时调用 `POST /vclouddisk/api/suite/web/meta/fileDomain.do`（`{ metaIds: [metaId] }`）获取域名，再以 `openId` + `token`（**不带 `Cookie`**）调用 `POST /vclouddisk/api/suite/web/meta/getStsToken.do`（`{ tokenType: 2 }`），最后携带 `x-yun-ststoken`、`x-yun-openid`、`x-yun-metaid` 流式请求 `GET ${domain}/api/file/webdisk/download.do?asMedia=true`（支持 HTTP `206 Range` 播放与附件下载，401/403 自动刷新 STS 重试）。
       - 录音转写原文与 AI 纪要仅由 vivo 云端录音接口提供；本地设备直读的 `/Recordings/Record` 音频文件不走云端转写接口。
     - **手写笔设备信息与电量读取可行性（`设备电量_2.1.3.0.apk` + `手写笔_5.1.2.5.apk` 静态逆向结论）**：
       - **官方读取链**：`设备电量`（`com.vivo.devicepower` v2.1.3.0）通过 `vivoPencilHelper`（`Lf4/n;`）绑定 `com.vivo.penwrite`（`手写笔` v5.1.2.5，`sharedUserId=android.uid.system`）的 `com.vivo.bluetoothpen.service.BluetoothPenService`（Binder 接口 `IBluetoothPenCallback` / 实现类 `Lvg;`），调用 `getConnectedPen()`、`getBatteryLevel()`、`getChargeState()`、`registerPenBatteryListener()` 获取实时电量、充电状态、设备名与 MAC；同时 `com.vivo.devicepower.mananger.b.e()` 会把名称含 `vivo Pencil` / `iQOO Pencil` / `dfu` 的设备从通用蓝牙列表中过滤掉，交由 `vivoPencilHelper` 独占管理。
       - **官方 `:10380` 协议边界**：核查 `多设备互联_3.1.4.8.apk` 确认其仅存在触控笔输入标记（`isTypeStylus` / `com.vivo.penwrite`），**不通过 `:10380` 透传手写笔电量或设备信息**。
       - **可直接经 ADB 读取的系统状态与属性（最可行方案）**：`手写笔` 会将核心信息写入 `Settings.Global`（定义于 `Lze;`）与系统属性（`Lmp1;->m` 调用 `SystemProperties.set`）：
         - `adb shell settings get global`：`vivo_stylus_name`（支持 `vivo Pencil` / `2` / `2s` / `air` / `Pencil3` / `Pencil4` / `iQOO Pencil`）、`vivo_stylus_address`（MAC）、`stylus_connect_state`（连接状态）、`has_vivo_stylus_connected`、`stylus_type_id`（型号 ID）、`stylus_software_version`（固件/软件版本）、`pen_daily_min_battery`（当日最低电量）；
         - `adb shell getprop`：`sys.pan.bat_level`（`Lju;->f` 写入的实时电量整数，注意官方属性名拼写确为 `pan` 而非 `pen`）、`sys.pan.bat_info`（`Lop2;->a` 写入的充电/电池状态）、`sys.pad.tx_en`（平板磁吸反充开关）。（**已实机验证**：`iQOO Pad5 Pro` / `iPA2575` 连接 `iQOO Pencil 2s` 经无线 ADB `shell` 均可直接读取且无 SELinux 拒绝：`vivo_stylus_name=iQOO Pencil 2s`、`vivo_stylus_address=47:9B`、`stylus_connect_state=5`、`has_vivo_stylus_connected=1`、`stylus_type_id=4113`、`stylus_software_version=v1.0.18`、`pen_daily_min_battery=94`、`sys.pan.bat_level=94`、`sys.pad.tx_en=0`，`sys.pan.bat_info` 当前为空字符串；`/sys/class/power_supply/pencil/` 与 `pencil_cps4041/` 对 ADB `shell` 均返回 `Permission denied`，且 `dumpsys bluetooth_manager` 无笔电量条目，确认生产方案应走 `settings get global` + `getprop sys.pan.bat_level`。）
       - **BLE GATT 协议参考（`Lz51;` 完整 UUID 表 + Windows 直连实机验证）**：标准 Battery Service `0000180f-...`（`00002a19-...` Battery Level，支持 Read + Notify 实时电量推送）、Device Information `0000180a-...`（`2a24` 型号、`2a25` 序列号、`2a26` 固件版本、`2a27` 硬件版本、`2a29` 厂商）、vivo 私有 Pen Service `165b0001-b5a3-f393-e0a9-e50e24dcca9e`（Notify/Write `165b0002-...` 控制通道、`165b0003-...` Charge State、`165b0004-...` Button/Capacitive、`165b0005-...` Pressure、`165b0006-...` Shake/Motion）、Nordic UART `6e400001-...`（`6e400003-...` 文本调试/遥测：`c:<pct>,v:<mv>,t:<temp>`、`btn1/btn2 send:<hex>`、`btn release:20`）、IMU Service `165b0100-...`（`165b0101`/`165b0102`）。
         - **实机验证（Windows WinRT BLE 免系统配对直连 `iQOO Pencil 2s`，MAC `1C:11:2F:9B:47:9B`，FW `1.0.18`，厂商 `Maxeye`）**：当手写笔脱离平板蓝牙时，Windows 可通过 `BluetoothLEDevice.FromBluetoothAddressAsync` 直接连接并订阅全部特征（无需系统蓝牙配对，`00001812` HID 在未配对下返回 `AccessDenied`）；广播厂商 ID 为 `0x0837`（Payload 以 `03000001` 开头）；控制通道写入 `55 03 01`（查询充电态）与 `55 03 02`（查询固件版本）正常响应，`55 04 30 00` / `55 04 16 01` 在 `iQOO Pencil 2s` 返回 `55-04-EE-03`；实测抓获的 `165b0004` 按键编码（均由笔端固件完成单击/双击/长按防抖识别）：
           - 主按键（靠近笔尖）：单击 `0x21` (33)、双击 `0x23` (35)、长按 `0x25` (37)
           - 副按键（远离笔尖）：单击 `0x22` (34)、双击 `0x24` (36)、长按 `0x26` (38)
           - 任意按键松开：`0x20` (32)
           - `165b0006`（拿起/静置状态）：`0x21`（拿起/移动）、`0x20`（静置）
         - **PC 端双通道实现**：`vivo-connect-v1` 同时保留平板 ADB 轮询（连接平板时零侵入显示电量与信息）与自研零依赖 WinRT BLE 助手 `vendor/bt/vivo-stylus-helper.exe`（`src/vivo-stylus-manager.js`，支持自动扫描及 `--all` 全设备发现、直连/断开/退避重连、实时电量/电压/温度上报、6 手势预设及任意单/多键快捷键录制注入、前台窗口自动切换预设 `FG_WATCH ON/OFF`、透明穿透屏幕激光红点/聚光灯/演讲计时器与高阶型号 IMU `165b0102` `[0x01, dx, dy]` 隔空指针、型号自适应线性马达 `55 04 0A`/`55 04 14` 与压感捏合 `165b0005`/`55 04 19`、自助按键学习模式 `LEARN ON/OFF` + `SUBSCRIBE <uuid>` 原始 `raw-notify` 捕获与特征/载荷屏蔽、自定义手势与规则 JSON 导入导出，以及聚焦投屏窗口时联动 `mirror-stylus-action` 上下/左右滑动或翻页键）。
     - **「小V建议」推送内容与通知读取可行性（`小V建议_13.1.2.1.apk` 静态逆向结论）**：
       - **内部卡片/数据接口全部锁死，不可直接跨端调用**：`com.vivo.assistant`（v13.1.2.1，`sharedUserId=android.uid.system`）未开启本地 TCP/UDP/HTTP/WS 端口，也无 `Service.dump()`；核心推荐流服务 `CombWdRemoteService`（`onTransactOuter`）硬编码包名白名单仅允许 `com.vivo.hiboard` 与 `com.bbk.launcher2`；`OrderDataShareProvider`、`AwareEventProvider`、`SwitchStateProvider` 均实施严格调用方包名白名单 + 签名/SHA-256 校验；业务库 Provider（`Express`/`Travel`/`ParkingCommute`/`Misc` 等）全部 `exported="false"`；`AppFunctions`（`assets/app_functions.xml`）仅暴露 `DeviceStateFunctions` 开关/亮度/音量状态，不含建议卡片；`AssistantStateProvider` 仅含通勤地址与上下班时间等静态配置。
       - **可行读取路径（针对通知、实况提醒与原子岛/SuperX 胶囊）**：逆向 `NotificationFactory`（`Lcom/vivo/cardplugin/obfuscated/i93;`）、`NotificationUtils`（`Lr93;->q`）及 `NewSuperX`（`ThirdPartySceneTransfer`、`StatusBarFlightSuperXUI`、`ParkSuperXService`、`PerformanceSceneTransfer`）确认，小V建议的航班、快递、取件码、打车、停车、抢票等实况推送均通过标准 `NotificationManager.notify(tag, id, notification)` 发布（渠道 `com.vivo.assistant.HIGH` / `com.vivo.assistant.LOW`），并将结构化卡片与原子岛胶囊字段写入 `Notification.extras`（含 `android.title`、`android.text`、`notification.superx.scene`、`notification.superx.operation`、`notification.superx.template`、`notification.superx.baseInfos.title/content/subText`、`notification.superx.infos.describe/coreInfo`、`notification.superx.capsule.content/state/showTime`、`notification.superx.customSuperx`、`notification.superx.keepDuration`）。
       - **两条获取路径与能力边界**：（1）免 ADB 现有 `:10380` 通道（`NOTIFY_CLIENT_RECEIVED_NOTIFICATION:`）仅能收到小V建议的**普通非常驻通知**标题/正文，逆向 `多设备互联_3.1.4.8.apk`（`APNSMsgManager$3.onNotificationPosted`）确认带 `FLAG_ONGOING_EVENT` 的实况/原子岛胶囊通知会被显式跳过（`"这是一个ongoing通知 不流转"`），且不携带 `notification.superx.*` 扩展字段；（2）已连 ADB 设备执行 `adb shell dumpsys notification --noredact` 可完整提取 `pkg=com.vivo.assistant` 全部活跃通知（含 `ongoing` 实况与原子岛胶囊）及 `notification.superx.*` 结构化文案；但仅在桌面/负一屏展示、未发成系统通知的纯推荐卡片无法读取。（**已实机核验**：`iQOO Pad5 Pro` 上 `dumpsys notification --noredact` 当前无 `com.vivo.assistant` 活跃通知，但可明文输出其它活跃通知的 `android.title` / `android.text` 及 `com.vivo.pcsuite` `VIVO_SUPERX_TAG` 顶层字段 `notification.superx.scene`、`notification.superx.islandNotify`、`SUPERX_VALUE` 等；注意 `notification.superx.island` 内的二级嵌套 `Bundle` 为未解包形态 `Bundle[mParcelledData.dataSize=...]`，仅顶层标量/字符串 extras 可直接解析。）
     - **跨品牌手机直传电脑可行性（`vivo互传_5.1.10100.2.apk` 互传联盟协议静态逆向结论）**：
       - **现状确认（尚未原生支持跨品牌互传联盟 PC 接收）**：检索官方 `pcsuite/` 与 `vivo-connect-v1/src/` 确认均未实现互传联盟（`UnionShare`）协议；`com.vivo.share`（v5.1.10100.2）内置的 `PcSuiteService` 仅绑定自家 `com.vivo.pcsuite`，`com.vivo.easyshare.web` 仅限 vivo 互传扫码网页传；但其完整实现了**跨品牌「互传联盟（UnionShare）」标准协议**（覆盖 OPPO/小米/vivo/iQOO/荣耀/魅族/三星/realme/一加/黑鲨/华硕/ROG/中兴/海信/努比亚/坚果及联盟 PC/大屏设备 `ic_brand_pc`/`seewo`/`maxhub`、`ChunkedCompressFilesPC`），因此**协议层可行：Windows 电脑模拟一台 UnionShare 接收端，即可被多品牌手机系统分享菜单直接发现并免装 App 高速直传**。
       - **三阶段完整协议链**：
         1. **BLE 广播发现（PC 任 Peripheral）**：AdvertiseData 携带 `UnionShare` 服务 UUID `00003331-0000-1000-8000-008123456789`（`j$a.a`；vivo 私有扩展为 `98ea3c4b-8100-40a3-ada7-f19e7593e1ed` `j$b.a`）及 ServiceData（16-byte UUID 嵌入品牌段 `Lu8/c` 如 `10..20`/`20..30`/`30..40` 等 + 5G/加密标志位，负载为 6 字节设备 ID 前缀）；ScanResponse 为 27 字节 ServiceData（6 字节 ID 后缀 + 4 字节扩展 + 16 字节 UTF-8 设备名，截断补 `\t`→`…` + 1 字节标志）。
         2. **BLE GATT 握手与 ECDH 加密（PC 任 GATT Server）**：提供服务 `00009955-0000-1000-8000-00805f9b34fb`（`j$a.b`）及两个特征——发送方手机先读 `00009954-...`（`j$a.c`，获取接收方 JSON `{ state, band, mac, key(接收方ECDH公钥), https, d_port, dName }`），在手机侧创建 Wi-Fi Direct GO/SoftAP 与 HTTP/HTTPS 服务端，用 ECDH 派生密钥 + `AES/CTR/NoPadding`（`ble/a`）加密 `ssid`/`psk`/`mac` 后写入 `00009953-...`（`j$a.d`，载荷 `{ id, name, ssid, psk, mac, freq, count, port, key(发送方ECDH公钥), https, v_f }`）。
         3. **Wi-Fi 直连与 HTTP/HTTPS 拉取（PC 任 Wi-Fi Client + HTTP Client）**：PC 解密后连入手机创建的 Wi-Fi 热点/P2P GO，请求手机端 Netty 服务（默认端口 `10113` 或动态 `port`，`OptionalSslHandler` 自动适配 HTTP/HTTPS，`b1$b` 支持公钥 SHA-256 Base64 校验）：`GET /status`、`GET /thumb`、`POST /task`（或 `/sharetask` 同意/拒绝）、`GET /file_download`（多文件以 `ChunkedCompressFilesUnionShare` / `ChunkedCompressFilesPC` 流式 ZIP 下发）及 `/ws` 版本协商。
       - **Windows 工程落地难点与前置验证**：利好在于是**手机建热点、PC 当 Wi-Fi Client 连接**（无需 PC 充当 Wi-Fi Direct GO，双网卡/有线 PC 体验最佳，单无线网卡 PC 传输期间会短暂切换 Wi-Fi）；核心卡点在于（1）必须另写 WinRT C++/C# 辅助进程充当 BLE Peripheral + GATT Server，且 **Windows WinRT `BluetoothLEAdvertisementPublisher` 对非标准 `ServiceData (0x16)` 与 27B ScanResponse 的驱动支持存在严格限制**，需先在目标蓝牙网卡实测能否被手机搜到；（2）不同品牌手机（小米/OPPO/vivo/荣耀）在 V1 明文 vs V2 ECDH/HTTPS 证书校验与 Wi-Fi Direct WPS 流程上可能存在细微兼容差异，需按品牌实机逐一联调验证。

---

## 二、`vivo-connect-v1` 轻量化桌面客户端架构与功能

`vivo-connect-v1` 将原版庞大 `app.asar` 与云控杂项精简为 **Electron + 原生 Node.js HTTP/WS 服务**，打包产物仅按需集成精简版原生组件，彻底剥离无关开机自启/后台强制常驻逻辑。

### 1. 模块清单与职责

| 模块文件 | 职责 |
| :--- | :--- |
| `vivo-connect-v1/electron/main.js` | Electron 主进程：启动本地服务、创建自适应主窗口、常驻系统托盘与电量汇总、开机自启动（`--autostart-minimized`）、独立投屏/顶底栏/接力弹窗/笔记窗/AI 助手窗（右侧并排不重叠定位）、重启与恢复出厂生命周期钩子 |
| `vivo-connect-v1/electron/main-preload.js` | 主窗口预加载脚本：桥接无边框窗口控制（含最小化/最大化/关闭/退出/外链打开 `vivoWin`）与 Electron 文件路径及原生拖出（`vivoFiles`） |
| `vivo-connect-v1/electron/mirror-preload.js` | 投屏窗口预加载脚本：向 `mirror.html` 暴露最前端置顶、等比锁窗、自动隐藏光标检测及多应用子窗 IPC（`vivoMirrorWin`） |
| `vivo-connect-v1/electron/mirror-topbar-preload.js` | 投屏独立贴边悬浮顶栏窗口预加载脚本 |
| `vivo-connect-v1/electron/mirror-navbar-preload.js` | 投屏独立贴边悬浮虚拟导航栏窗口预加载脚本 |
| `vivo-connect-v1/electron/relay-preload.js` | 任务接力独立悬浮弹窗预加载脚本：接收主进程转发的来电/验证码/通知/拍照接力卡片并回传操作事件 |
| `vivo-connect-v1/electron/cloud-webview-preload.js` | 云盘 / 查找设备 Webview 预加载脚本：`CloudSuiteServer` 桥接、下载/外链 IPC 与 `document_start` STUN 过滤 |
| `vivo-connect-v1/electron/login-preload.js` | 登录窗口预加载脚本：自动捕获并提取 vivo 账号登录态（`openId` / `token` / `userId`） |
| `vivo-connect-v1/src/device-registry.js` | 多设备动态槽位注册表（支持同时接入多台手机/平板/通用 Android ADB 设备，动态分配 `phone-2`/`pad-2` 等通道并去重） |
| `vivo-connect-v1/src/device-history.js` | 常用设备历史持久化存储（整合至连接中心近场发现列表） |
| `vivo-connect-v1/src/cloud-proto.js` | 零依赖 Protobuf 3 编解码器（`MessageBase`、`ForwardMessage` 等跨网信令） |
| `vivo-connect-v1/src/cloud-connect.js` | 云端跨网远程互联管理器（`wss://x-trans.vivo.com/trans/v2/ws`、代理探测与回退、VPush 冷唤醒 `/version` 重试、精确 `CLOUD_MODULES` 路由与 `/forward` 文件下载） |
| `vivo-connect-v1/src/vdfs-manager.js` | 官方 VDFS（`vdfs.exe` / `vdfsServer.exe` + Dokan2）管理器（`on_startup_paraments`、`notifyConnectionState`、`{ error, errCode, data }` 回执与按需路径直开） |
| `vivo-connect-v1/src/webdav-drive.js` | 内置 RFC 4918 WebDAV 服务与 Windows `net use` 真实盘符挂载管理器（`V:\` 等，支持近场/ADB/云端设备、`Desktop.ini` 404 短路与 `WebClient` 提权） |
| `vivo-connect-v1/src/vivo-notes.js` | 原子笔记同步与连续互通（`5224` `NoteMaodunCipher`、`/sync/getSyncState` 冲突消解、文件夹列表与统计、云盘 STS 资源代理 + 魔数识别 + `206 Range`、`.hdw` ZIP 手写页解包、WS `NOTE_VIEW_DETAIL` 与整数 `requestCode` `takePhoto`/`takeDoc`/`takeGraffiti`/`takeAlbum`/取消） |
| `vivo-connect-v1/src/note-export.js` | 原子笔记 Markdown 双向转换与纯 JS 多格式导出（`.txt` / `.md` / `.zip` / `.docx`） |
| `vivo-connect-v1/src/vivo-calendar.js` | vivo 日历云端双向同步（`/vcalendar/suite/web/calendar/*`、Snowflake 字符串 ID 保真、`buildCalendarContentHash` MD5、`moduleData` 合并、16 色调色板与中文化日历映射、`.ics` 导出） |
| `vivo-connect-v1/src/vivo-recorder.js` | 录音机双源同步（vivo 云端 `/recorder-api/suite/web/record/*` 含**云端转写原文与 AI 纪要** + 10380 设备 `/Recordings/Record{,/Call,/App}` 直读与在线试听） |
| `vivo-connect-v1/src/task-relay.js` | 任务接力引擎（`10380` WS `TELECOM_EVENT`/验证码/通知图标缓存与跨设备去重聚合/拍照与截图延迟拉取、分设备开关、**应用白/黑名单过滤、手动与跨午夜定时勿扰**及历史增删） |
| `vivo-connect-v1/src/adb-task-relay.js` | 通用 Android ADB 通知/任务接力桥接适配 |
| `vivo-connect-v1/src/keymouse-manager.js` | 键鼠协同控制器（驱动 `vivorelay.exe`、处理 `SHADOW_LIKE:startup/ready` 与 `bizAction`、屏幕相对位置同步、协同剪贴板互斥及 `anywhere_control` 能力探测） |
| `vivo-connect-v1/src/camera-share.js` | 共享摄像头管理器（驱动 `vCamera.exe`、DirectShow `Filters.dll` 注册检测与提权安装/卸载、`10380` 相机信令、`:9199` `/shareCamera` IPC、参数配置与暂停恢复） |
| `vivo-connect-v1/src/pc-mode.js` | 手机端电脑模式管理器（仅限手机端，`pc_mode_authrity` 授权握手、冲突码映射、驱动 `PCMode.exe`、`:9199` `/PCMode` IPC、声音输出与文件打开方式配置持久化） |
| `vivo-connect-v1/src/vivo-tws-protocol.js` | vivo / iQOO 蓝牙耳机 GAIA 帧编解码、41 款型号能力矩阵（含 TWS 5 Hi-Fi 至臻大师音效 `0x021D` / `0x0B`）、7 档降噪文案映射与 `DemoTwsTransport` 演示回环 |
| `vivo-connect-v1/src/oppo-tws-protocol.js` | OPPO / 一加 / realme OPO v1（`0xAA` varint）编解码、60 款型号能力表与 `DemoOppoTransport` 演示回环 |
| `vivo-connect-v1/src/huawei-tws-protocol.js` | 华为 / HONOR SPP（`0x5A` CRC16-XMODEM）编解码、21 款型号能力矩阵与 `DemoHuaweiTransport` 演示回环 |
| `vivo-connect-v1/src/vivo-tws-manager.js` | 多品牌耳机专区统一会话与 Windows 蓝牙管理（品牌自动识别、驱动 `vivo-bt-helper.exe` RFCOMM/SPP 建链与状态同步） |
| `vivo-connect-v1/src/server.js` | 本地控制 API 与静态资源 HTTP/WS/SSE 服务（调度多设备连接、云端跨网、VDFS/WebDAV、投屏、电脑模式、扩展屏、共享摄像头、任务接力、键鼠协同、剪贴板、文件管理与独立相册） |
| `vivo-connect-v1/src/vivo-connector.js` | `10380` 端口核心会话状态机（`/version` → `/base-info` → `wss/ws /ws/heart-beat` 心跳与信令分发，含 `UPDATE_STORAGE:` / `NOTIFY_SCREEN_SHOT_SYNC:` 转发） |
| `vivo-connect-v1/src/vivoes-auth.js` | `9197` 本地认证服务与命名管道（实现 `127.0.0.1:9200` `/health`、`/token/create` 与 `\\.\pipe\vivo_auth_server`，生成 HMAC-SHA256 Bearer 凭证适配 v7.2.1+ `vivoesService`） |
| `vivo-connect-v1/src/vivoes-bridge.js` | `127.0.0.1:9197` `<len>#<json>` RPC 客户端（SSDP/BLE 扫描、PreConnect 建链、`startVivoRelay`/`stopVivoRelay`、账号同步、自动签名鉴权与 `401` 触发 `updateAuthStatus` 刷新重试） |
| `vivo-connect-v1/src/service-manager.js` | `vivoesService_x64.exe` 生命周期管理（复用外部服务、启动时自动检测拉起及 UAC 一键提权设为自启） |
| `vivo-connect-v1/src/callback-server.js` | `127.0.0.1:9199` 本地 HTTP + 全双工 RFC 6455 `CallbackWsPeer` Hub（承接 `vivoesService` 回调、`Filters.dll` 摄像头唤醒回调、`vivorelay`/`vCamera`/`PCMode`/`vivoScreen`/`VivoExtScreen`/`vdfsClient` WS 通信，带 `ECONNRESET` 安全防护） |
| `vivo-connect-v1/src/vivo-account.js` | 本地账号凭证持久化管理、`openId`+`token` 头拉取 `getUserInfo` 昵称/头像、设备 `base-info` 回填与向 `vivoesService` 同步 |
| `vivo-connect-v1/src/qr-connect.js` | 扫码建链会话管理（支持登录态与免登录游客模式，支持 `/scan/sid` 与 `/scan/getPhone` 轮询） |
| `vivo-connect-v1/src/ssdp-scanner.js` | 原生 UDP `239.255.255.250:2200` 多网卡 `vivo_connect` SSDP 广播扫描 |
| `vivo-connect-v1/src/adb-manager.js` | USB ADB 与无线 ADB 管理（设备枚举、端口转发、无线连接/配对、离线无线设备自动清理、**纯 Node.js UDP 组播 mDNS 动态端口发现**、mDNS 传输识别与 `sysfs` 电量兜底读取） |
| `vivo-connect-v1/src/adb-evdev-grab.js` | 纯 JS 生成 DEX `EvdevGrab` 工具（ADB 硬件熄屏期间屏蔽物理触控防误触与实体电源键唤醒） |
| `vivo-connect-v1/src/web-mirror.js` | 网页/Electron 内嵌低延迟投屏调度器（统一协调 `10381` 与 `scrcpy-server` 引擎、画质/FPS、H.264 视频与 AAC-ADTS/PCM 音频 WS 推流、触控/按键注入、投屏隐私保护与音频输出实时切换、多应用子窗） |
| `vivo-connect-v1/src/scrcpy-mirror.js` | `scrcpy-server` v5.0.1 会话驱动（Annex-B H.264 解析、触控/按键/文本输入、OLED/LCD 兼容硬件熄屏与背光恢复、多应用 `new_display`） |
| `vivo-connect-v1/src/adb-mirror.js` | ADB `screenrecord` 备选投屏流切分与唤醒恢复逻辑 |
| `vivo-connect-v1/src/screen-mirror.js` | 原生 `vivoScreen.exe` 投屏封装与独立进程控制 |
| `vivo-connect-v1/src/ext-screen.js` | 原生 `VivoExtScreen.exe` 扩展屏封装（支持平板及手机扩展屏） |
| `vivo-connect-v1/src/web-ext-screen.js` | 通用 Android Web 扩展屏推流与触控管理 |
| `vivo-connect-v1/src/clipboard-sync.js` | 双设备独立开关的双向剪贴板同步（PC ↔ 手机 / PC ↔ 平板，含防回环去重及与键鼠协同 `:8904` 的暂停互斥） |
| `vivo-connect-v1/src/adb-clipboard.js` | 通用 Android ADB 常驻双向剪贴板同步 |
| `vivo-connect-v1/src/file-manager.js` | `/pc_file_manager/*` 全功能客户端（路径规范化、`totalCount: 0` 分页兼容、缩略图、无限大小传输、上传后延迟刷新、`UPDATE_STORAGE:` 实时联动、TAR 进度流式上传、Range 音频流与电脑接收目录） |
| `vivo-connect-v1/src/global-search.js` | 全局搜索聚合引擎（多关键词分词与打分、笔记/文档/日历/录音内存检索、多设备并发文件搜索与单机超时降级、vivo 实机字段兼容） |
| `vivo-connect-v1/src/ai-assistant.js` | AI 助手后端服务（OpenAI 兼容 SSE 流式输出、思考过程与增量 `tool_calls` 拼接、`AbortController` 随时中断、多会话持久化 `ai-sessions.json`、强制人工确认工具与演示模式拦截、`resetAll()`） |
| `vivo-connect-v1/src/battery-monitor.js` | 设备/耳机低电量与充满提醒追踪器（迟滞防抖、演示模式脱敏）与 Windows 托盘实时电量汇总 |
| `vivo-connect-v1/src/remote-pc.js` | vivo 远控 PC 零 PowerShell 检测（`fs.existsSync` + `reg.exe query`）、脱离控制台合规启动与独立生命周期解耦 |
| `vivo-connect-v1/src/app-prefs.js` | 桌面偏好配置持久化存储（托盘/退出、开机自启、自动无线 ADB、演示模式、自定义壁纸与预设、全局字体/字号/导入字体、侧边栏显示/排序、>5 GB 大文件提醒、自动检测更新、`reset()`） |
| `vivo-connect-v1/src/app-updater.js` | Semver 语义版本比较与 GitHub Releases/Tags 更新检测器（对应仓库 `HanTangQWQ/vivo-connect-A-lightweight-client-for-vivo-Office-Kit`） |
| `vivo-connect-v1/src/ws-client.js` | 轻量原生 WebSocket 客户端实现（支持子协议、HTTP `CONNECT` 代理隧道、`ALPNProtocols: ['http/1.1']`、自签 TLS 与 `error` 监听器计数防护） |
| `vivo-connect-v1/public/index.html` | Material You 主控制面板 UI（全局 `/` 命令模式、字体字号与本地字体导入、统一悬浮提示、侧边栏整类隐藏与排序、自定义壁纸、独立相册、首页电量徽章、全局演示模式与全部业务页） |
| `vivo-connect-v1/public/ai-assistant.html` | 独立窗口 AI 助手 UI（响应式防换行标题栏、SSE 流式输出、可折叠思考过程、停止按钮/`Esc` 中断、多会话抽屉、6 套一键快捷工作流与风险确认卡片） |
| `vivo-connect-v1/public/relay-popup.html` | 任务接力独立悬浮通知/来电弹窗页（含 WebCodecs AAC-ADTS 通话语音播放与消失退场动画） |
| `vivo-connect-v1/public/mirror.html` | 独立投屏播放器窗口（WebCodecs / ADB 解码、等比锁窗、自动隐藏顶底栏、方向切换与双模式截屏） |
| `vivo-connect-v1/public/mirror-topbar.html` | 投屏独立贴边悬浮顶栏页（滑入/滑出淡入淡出） |
| `vivo-connect-v1/public/mirror-navbar.html` | 投屏独立贴边悬浮虚拟导航栏页（与顶栏对称动画、零抖动） |
| `vivo-connect-v1/public/ext-client.html` | 通用 Android Web 扩展屏客户端页 |
| `vivo-connect-v1/scripts/build-exe.js` | Electron 打包脚本（集成 `vivoesService`、`vivorelay`、`adb`、`scrcpy-server.jar`、`vivoScreen`/`PCMode`、`VivoExtScreen`、`vivoCamera`、`Filters.dll`、可选 `vdfs` 与 `vivo-bt-helper.exe`） |
| `vivo-connect-v1/test/protocol.test.js` | 全套协议与模块回归测试集（94 项测试，覆盖连接握手、v7.2.1 鉴权、云端跨网与代理回退、VDFS/WebDAV、云盘/查找设备 SSO、原子笔记云端文档、远控 PC 独立生命周期解耦、全局搜索与 `/` 快捷命令、AI 助手确认闭环/流式/中断/多会话持久化、全局字体字号与导入字体、托盘电量与低电量提醒、开机自启、纯 Node UDP mDNS 自动无线 ADB 与电量读取、任务接力过滤与勿扰、录音云端转写、全局演示模式、投屏/多应用子窗、ADB 熄屏与多品牌适配、相册与无限传输、电脑模式、扩展屏、键鼠协同、共享摄像头、三品牌耳机含 TWS 5 Hi-Fi 至臻大师音效、壁纸预设持久化与更新检测、自定义侧边栏排序与动画、安装脚本生成等） |

### 2. 核心功能亮点（v1.2.5）

- **标题栏居中全局搜索（`Ctrl+K`）**：零延迟聚合快捷功能、原子笔记、云端文档、已连接手机/平板文件（并发检索 + 超时降级 + 「跳转到」/「进入」/「下载」）、日历、录音与相册。
- **原子笔记云端「文档」模块**：接入官方 `/document/*` 与 `vclouddisk` STS，支持全部 / PDF / Word / Excel / PPT / TXT 筛选、上传下载、PDF/TXT 内嵌预览、重命名与删除。
- **更多云服务（vivo 云盘 / 查找设备 / 远控 PC）**：SSO 免密内嵌 Webview（STUN 过滤消除 `-105` 日志、自适应缩放）；自动检测并原生联动本机 `vivocontrol.exe`（心跳与 `close:` 优雅关闭握手）。
- **三段式胶囊侧边栏与自定义排序**：顶部独立账号胶囊、独立留白带微动效 `^`/`v` 滚动箭头、暗色低透明度高对比度文字、独立小窗口自定义显示模块（含日志）与组/组内拖拽排序。
- **自定义壁纸预设持久化与自动更新检测**：关闭壁纸自动保存完整预设快照并切回手动主题色，重开/重启完整恢复；启动时默认自动检测更新。
- **过渡动画、四大表格对齐、设备信息精简与零启动 PowerShell**：双阶段页面切换（含「云盘 ↔ 查找设备」，`transform-origin: center top`）、弹窗淡出动画；文档/文件管理/录音/相册统一 18px 圆角满宽表头与独立滚动条；首页设备信息精简为等高 4 格；ES `/version` 2 次快速重试与解锁提示。
- **独立 AI 助手、全局 `/` 命令、字体自定义与系统体验升级（v1.2.5+）**：独立 AI 助手窗口默认贴靠主窗口右侧并排不重叠，支持 SSE 流式输出、随时中断、多会话持久化、6 套快捷工作流与人工确认闭环；全局搜索栏输入 `/` 进入命令模式（`/debug on|off`、`/restart [all]`、`/disconnect`、`/factory reset`、`/update`）；设置支持自定义字体/字号与导入本地 `TTF/OTF/WOFF/WOFF2` 并同步 AI 窗口；常驻系统托盘汇总电量与低电量/充满提醒；开机自启与静默最小化；预连接自动回填 IP + 纯 Node UDP mDNS 自动无线 ADB；任务接力应用过滤与定时勿扰；录音云端转写纪要；全局演示模式与统一悬浮提示。

### 3. 核心功能亮点（v1.2.0）

- **云端跨网远程互联与双引擎虚拟磁盘（VDFS + WebDAV `V:\`）**：
  - **云端跨网**：通过 `wss://x-trans.vivo.com/trans/v2/ws` + Protobuf 3 + VPush 冷唤醒跨网连接手机，支持代理自动探测回退与 `/forward` 文件下载。
  - **虚拟磁盘**：首页卡片一键挂载，结合官方 `vdfs.exe`（Dokan2 按需直开）与内置 RFC 4918 WebDAV 服务（Windows `V:\` 可浏览真实盘符），同时覆盖近场 vivo、通用 Android ADB 与云端跨网设备；文件管理与相册实现 `VDFS` → `WebDAV` → 临时缓存三层本机应用直开。
- **多品牌 / 通用 Android ADB 与投屏交互增强**（融合并重构 PR #1）：常用设备整合至近场发现列表、离线无线 ADB 自动清理、同机 vivo/ADB 去重；支持通用 Android 投屏、双向剪贴板、任务接力与 Web 扩展屏；修复投屏自动隐藏顶底栏的贴边唤醒区域及窗口交互冲突。
- **独立「相册」、原生拖出与无限大小传输**：相册分类卡片入口、按需懒加载缩略图与视频封面、灯箱预览与过渡动效；文件管理与相册均支持拖出到 Windows 资源管理器/聊天框；取消文件传输大小上限（>5 GB 弹窗确认，设置可关）。
- **多设备动态并发互联、v7.2.1 服务兼容与 `vivoesService` 自启**：支持同时接入多台 vivo 手机与平板（`phone`、`phone-2`、`pad`、`pad-2`），内置 `VivoEsAuthServer` 自动兼容官方 v7.2.1 `vivoesService_x64.exe` 签名鉴权，启动自动检测并支持 UAC 一键提权拉起服务。
- **自定义壁纸、磨砂玻璃悬浮侧边栏与系统托盘**：支持自定义背景壁纸（模糊/亮度/不透明度调节与 Canvas 主色提取）、悬浮长椭圆侧边栏与左下角独立设置按钮、半透明细滚动条、统一悬停提示、全局错误 Toast 与关闭最小化到系统托盘。
- **任务接力、键鼠协同、共享摄像头与手机端电脑模式**：完整保留并增强来电/验证码/通知聚合/图片接力、`vivorelay.exe` 平板键鼠协同、`vCamera.exe` + `Filters.dll` 共享摄像头（支持安装/卸载驱动）、仅手机端 `PCMode.exe` 电脑模式。
- **三品牌蓝牙耳机（含 vivo TWS 5 Hi-Fi 至臻大师音效）**：覆盖 vivo/iQOO（41 款，新增 `0x021D` Hi-Fi 能力位与 `0x0B` 至臻大师音效）、OPPO/一加/realme（60 款）、华为/HONOR（21 款）。
- **原子笔记 Markdown/多格式导出、日历四视图与录音机同步**：保持与官方云端双向同步及连续互通。

---

## 三、关键问题排查与解决记录

| 现象 | 根因分析 | 解决方案 |
| :--- | :--- | :--- |
| 发起预连接后日志卡在 `BRR:-90` / `CANCEL` 或 `10380` 拒连 | 本地缺少 `127.0.0.1:9199` 回调服务，`vivoesService` 无法上报 `/reportWifip2pStatus`、`/checkAuthStatus`、`/connectDevice` | 实现 `callback-server.js` 完整承接 `9199` 回调与子进程 WS 转发，建链成功率恢复正常 |
| 官方套件升级至 `v7.2.1` 后扫描不到设备，日志报 `{"code":401,"error":"no-credential"}` | 系统服务 `vivoesService_x64.exe`（v7.2.1）启用了 `VivoesAuthMiddleware`，要求请求携带由 `\\.\pipe\vivo_auth_server` 交换的 `masterKey` 签名的 HMAC-SHA256 Bearer 凭证 | 新增 `vivoes-auth.js` 托管 `9200` HTTP（`/health`、`/token/create`）与 `\\.\pipe\vivo_auth_server`；在 `VivoEsBridge` 自动签名并支持 `401` 下发 `updateAuthStatus` 刷新密钥重试 |
| 扫码连接报错 `getaddrinfo ENOTFOUND 192.168.x.x,` | 云端 `/scan/getPhone` 返回的 IP 末尾带有逗号 `,` | 在扫码响应解析与连接入口清洗 IP 列表中的空白与多余逗号 |
| 平板 LCD 屏幕开启熄屏控制后，点击「恢复亮屏」或关闭窗口仍黑屏 | `scrcpy-server` `SET_DISPLAY_POWER(false)` 直接操作 SurfaceFlinger 切断背光 PWM，未经过 `DisplayManagerService`，LCD 面板切回 `POWER_MODE_NORMAL` 不会重新点亮背光 | 在 `scrcpy-mirror.js` 中增加亮屏恢复前状态保存与 `cmd display power-off 0` → `power-reset 0` → `input keyevent 224` 背光复位流程；OLED 手机亮度正常时自动跳过 |
| 文件管理返回根目录为空、新上传文件或设备变更不刷新列表 | `/pc_file_manager/channel` 查根目录必传 `"/"`；部分子目录返回 `totalCount: 0` 导致分页误判停止；设备端 `MediaStore` 索引存在延迟且未联动 `UPDATE_STORAGE:` WS 通知 | 统一路径规范化与 `totalCount: 0` 分页边界条件，上传后增加延迟/重试刷新，接入 `UPDATE_STORAGE:` / `NOTIFY_SCREEN_SHOT_SYNC:` 事件实时刷新并默认文件夹置顶排序 |
| 手机向电脑发送文件已收齐但手机端卡在 `99%`，且日志出现两次 `download_info` | 缺少 `10380` WS `TRANS_FILE_SUCCESS:` 回执；同时重复调用 `attachConnectorListeners` 导致监听绑定两次 | 解包完成后回传同 `id` 的 `TRANS_FILE_SUCCESS:`；在 `server.js` 使用 `WeakSet` 保证监听仅绑定一次 |
| 开启后关闭扩展屏弹出主进程未捕获异常 `Error: read ECONNRESET` | `VivoExtScreen.exe` 退出时对 `:9199` 本地连接发送 TCP RST，未绑定 `error` 监听器的底层 Socket/WS 直接向外抛出异常 | 在 `callback-server.js` 与 `ws-client.js` 为所有 TCP/WS 会话补齐容错关闭，且 `ws-client.js` 仅在 `listenerCount('error') > 0` 时发射 `error` |
| 键鼠协同显示已开启但鼠标无法跨屏；手机端能力判断异常 | `vivorelay.exe` 未收到带 `vdfsPath` 的 PC 状态及 `msg: on_position_info_changed` 屏幕拓扑；部分手机自身 `anywhere_control.isSupported` 为 `false` | 补齐 `%APPDATA%\pcsuite\VDFS` 目录、启动/变更时主动同步屏位与 `RELAY_CONNECT_STATUS` 互斥，并对不支持的设备隐藏首页协同入口 |
| 原子笔记保存报 `50000` 冲突；STS 报 `20005`；音频播放卡死 | 固定 `lastUpdateCount: 0` 与拉取版本 `200`；`beforeUsn: 0` 返回空笔记本；`getStsToken.do` 误带含 `cloudChecksum=null` 的 `Cookie`；`fLaC` 音频被标为 `.mp3` | 写入前调 `/sync/getSyncState` 取最新 `updateCount` 并设 `syncProtocolVersion: 0`；STS 请求仅带 `openId`/`token` 头；按文件头魔数识别 MIME 并提供 `206 Range` 分段流 |
| 原子笔记「调用设备」拍照/涂鸦/相册无反应或中途失败；编辑器图片下方点不到光标 | 发送了时间戳 `requestCode` 而非整数枚举 `0..3`；将纯 JSON `CALL_SUCCESS(4)` / `LOCK_SCREEN(3)` 当成错误或终态提前结束；前端页面存在重复 `#noteContSlotSelect` ID 导致设备列表为空；编辑器图片样式与尾部不可编辑块阻碍落点 | `requestCode` 改为 `NOTE_ACTION_CODE` 整数，保留 `3`/`4` 中间态继续等待直至 `0`/`1`，支持 `takeGraffiti.savePath` 与 `takeAlbum.srctype`；移除重复 DOM ID；将编辑器图片设为 `inline-block` + 尾部无损哨兵段落与点击/方向键辅助定位 |
| 日历保存或删除报 `HTTP 404: 云端找不到对应数据` | `guid`/`cloudVersion`/`cloudMaxVersion` 为 18–19 位 Snowflake 整数，使用 `Number()` 解析丢失低位精度且 `dtStart` 未整秒对齐 | 全链路保留 Snowflake 字符串 ID，对齐 `dtStart` 整秒计算 MD5，更新保留原 `moduleData` 并按 `(displayName, color)` 映射 `calendarId` |
| 尝试向平板发起手机端电脑模式总是 10 秒超时 | 平板端固件未实现 `10380` WS `pc_mode_authrity:` 处理及 `:10381` 电脑模式服务（实机测试无任何回包） | 明确将电脑模式限定为仅手机可用，对平板端请求直接拦截提示并隐藏平板 UI 入口 |
| 云端跨网连接报 `Client network socket disconnected before secure TLS connection was established` | 直连 `x-trans.vivo.com` 受本地代理/TLS ALPN 策略影响断开 | 在 `ws-client.js` 新增 `HTTP CONNECT` 代理隧道与 `ALPNProtocols: ['http/1.1']`；在 `cloud-connect.js` 自动读取 WinINet/`HTTPS_PROXY` 并按 `system-proxy` → `direct` → `direct-retry` 容错回退 |
| 云端跨网 `/pc_file_manager/channel` 始终超时 | `CLOUD_MODULES` 目标模块名错误及手机后台休眠需要 VPush 冷唤醒 | 修正 `HANDSHAKE_MOBILE: 'com.vivo.vdfs'`、`CONNECT_MOBILE: 'com.vivo.pcsuite'`、`FM_PC: 'com.vivo.pcsuite.fileManager'`；增加 `/version` 6×2.5s 唤醒重试轮询，修正云端 `category: ''`/`fileCount: 0`/`pageIndex: 0` 参数并短路 Windows `Desktop.ini` 探测 |
| `vdfs.exe` 启动约 3 秒后报错 `read ECONNRESET`，回执报 `[E] responseData excluding data.`，命名空间为空 | 未按时序发送 `msg:on_startup_paraments`、使用了数字 `connectFlag`、回执未包 `{ error, errCode, data }` 且 `resp.data` 为 JSON 字符串 | 对齐 `--appID vdfsClient`/`vdfsServer`、补齐 `on_startup_paraments`（含 `pcDeviceId`/`key`/`iv`/`farway`）、`connectFlag` 改用 `'USB'|'WLAN'|'CLOUD'`、回执包裹官方信封、事件名改为 `recvCloudForward` 并解析字符串化 `resp.data` |
| VDFS 已挂载但打开 `VDFS` 文件夹显示为空 | 官方 Dokan2 `VDFS` 根目录设计为按需直开路径（不枚举全量文件） | 保留官方 `VDFS` 直开通道，同时内置 RFC 4918 WebDAV 服务（`127.0.0.1:0`）挂载真实可浏览盘符 `V:\`，支持资源管理器浏览近场/ADB/云端设备并实现三层本机直开 |
| 普通权限启动时 `spawn vivoesService_x64.exe EACCES` | 系统服务默认为 `DEMAND_START` 且 exe 内嵌 `requireAdministrator` 清单 | 启动失败时在首页给出友好提示并提供合规 UAC 一键提权（`sc config vivoesService start= auto & sc start vivoesService`） |
| 通用 Android ADB 与已连接 vivo 设备槽位重复，且无线 ADB 掉线仍残留 | 无线 ADB 与 vivo 主通道按不同设备键注册，且未自动清理 `offline` 无线连接 | 在设备注册表与连接中心完成同机身份去重，自动断开并移除 `offline` 无线 ADB 记录，精简已连接 ADB 卡片按钮 |
| 投屏自动隐藏顶底栏后鼠标移到手机顶部状态栏无法触控、下移时顶栏反复闪烁且底栏动画不一致 | `.topbar-drag-zone` 的 `-webkit-app-region: drag` 溢出拦截顶部触控；`startMirrorHoverWatch` 存在反向迟滞（收起 `36px` > 展开 `24px`）；底栏未分离为独立窗口 | 自动隐藏/分离时强制禁用 `.topbar-drag-zone`（`no-drag` + `pointer-events: none`）；隐藏伴随窗口时立即 `setIgnoreMouseEvents(true)`；收紧边缘触发深度并保证正向迟滞（`topKeepDepth`/`botKeepDepth > innerDepth`）；新增 `mirror-navbar.html` 与 `mirror-navbar-preload.js` 统一为对称独立悬浮窗动画 |
| 局域网连接手机后云端跨网设备列表出现重复项（如 6 位 `1cb13e` / `f8f744` 与 64 位长 ID 并存） | 局域网建链与 `es-devices` / `scan-preconnect` 把 `phoneBleId` / `deviceId` 短 ID 误作 `cloudDeviceId` 写入 `cloud-devices.json` | 仅使用真实 `cloudDeviceId` 注册；在 `CloudConnectManager` 中拒绝 6 位十六进制及 6–10 位纯数字短 ID，启动加载时自动清理历史短 ID 重复项并回写持久化文件 |
| 启动软件触发火绒「隐藏执行 PowerShell」警报 | `remote-pc.js` 与 `vivo-connector.js` 启动阶段调用了 `powershell.exe`，且提权辅助脚本包含 `-WindowStyle Hidden` | 改用 `fs.existsSync` + `reg.exe query` 及 `HKLM\SYSTEM\HardwareConfig\LastConfig` 获取机器 UUID；移除显式 UAC 脚本的 `-WindowStyle Hidden` |
| 查找设备持续输出 `stun.services.mozilla1.com` `-105` 错误日志 | 官方页面脚本内含失效/拼写错误的 STUN 域名 | 在 `cloud-webview-preload.js` 的 `document_start` 阶段拦截包装 `RTCPeerConnection` 过滤 `mozilla1.com`，并设置 `setWebRTCIPHandlingPolicy('disable_non_proxied_udp')` |
| 点击远控 PC 报 `spawn EACCES`；关闭本软件后远控 PC 自动隐藏/退出，控制台循环刷 `code=1006` 重连日志 | `vivocontrol.exe` 含 `requireAdministrator` 清单；一旦连上 `:9199` `/remoteControl` 即触发 `needCallback()`，断开后（含发送 `close:` + `1000`）会检测 `TASKLIST pcsuite.exe` 并调用 `hideMainWindow()`；直接 `shell.openPath` 在开发控制台下会继承 stdout | 改用 `cmd.exe /d /c start` 脱离控制台启动（`detached: true, stdio: 'ignore', windowsHide: true`，失败回退 `shell.openPath`）；`callback-server.js` 拒绝 `/remoteControl` WS 升级（`403`）且 `remotePcDetector.close()` 不再发送 `close:`，使远控 PC 生命周期完全独立 |
| 关闭再开启自定义背景壁纸后预览变空、参数与取色丢失 | `setWallpaperEnabled()` 未解包 `updateAppPrefs()` 返回的 `{ ok, prefs }`，直接把外层对象传入 `applyWallpaperUi()`；后端缺少预设快照与手动色记录 | 在 `app-prefs.js` 新增 `wallpaperPreset` 与 `manualAccent`，开关时自动保存/恢复完整壁纸预设与主题色来源，修复前端解包 |
| 全局搜索结果「下载」文字偏移，且设备文件夹/文件点击无法跳到对应路径 | `.gs-quick-btn` 在 `<a>` 标签下缺少 `inline-flex` 居中；未兼容 vivo 实机 `savePath`/`fileType`/`fileSize`/`date` 字段；`switchActiveSlot()` 默认把 `#fmPathInput` 重置为 `'/'` | `.gs-quick-btn` 设为 `inline-flex` 居中并增加「跳转到」/「进入」按钮；统一兼容实机字段并新增 `switchActiveSlot(slot, { skipFmLoad: true })` |
| 文档/文件管理/录音/相册表格右上角表头与滚动条之间出现双圆角/缺口 | 外层容器同时开启 `border-radius: 18px` 与 `overflow: auto`，8px 垂直滚动条把 `<table>` 左挤且 `th:last-child` 重复收圆角 | 拆分为满宽固定表头容器 `.docs-table-head`/`.fm-table-head` + 独立滚动体 `.docs-table-scroll`/`.fm-table-scroll`（共享 `<colgroup>` 与 `scrollbar-gutter: stable`） |
| 暗色壁纸低不透明度下侧边栏文字模糊难辨，滚动小箭头与功能项重叠，长卡片切换上冲盖入标题框 | 暗色壁纸未单独提亮侧边栏文字；箭头为 `absolute` 覆盖且继承按钮底框；高卡片 `scale()` 按中心缩放并受 `linear()` 超调影响 | 为暗色壁纸增加亮白文字 + 阴影；将 `^`/`v` 箭头改为 `.drawer-card` 独立上下 `26px` 透明 Flex 带子；`.spring-card-in`/`.spring-card-out` 增加 `transform-origin: center top` 并收敛起跳幅度 |
| 无线 ADB 连接后不读取电量，且平板无线调试端口每次随机变化并非 `5555`；`adb mdns services` 报错 | `classifyTransport` 未识别 `._adb-tls-connect._tcp` mDNS 序列号；官方精简版 `adb.exe` 缺少 Bonjour 客户端；部分系统 `dumpsys battery` 返回异常需回退 `sysfs` | 在 `adb-manager.js` 增加 mDNS 传输识别、`sysfs` 电量回退及纯 Node.js UDP 组播（`224.0.0.251:5353`）PTR/SRV/A 解析发现，联动预连接 IP 自动完成无线 ADB 建链与即时电量轮询 |
| 点击系统托盘图标无法恢复主面板，且与设置里关闭主面板按钮行为不一致 | `window-all-closed` 与托盘恢复逻辑分散，`mainWindow` 被关闭后未正确重建或退出 | 提取 `createMainWindow()`，`win.on('closed')` 在非退出态触发 `app.quit()`，`window-all-closed` 仅在最小化到托盘且主窗存活时保持常驻，`showMainWindowFromTray()` 统一执行恢复/置顶/聚焦与重建兜底 |
| 侧边栏切换页面右侧出现短暂白闪；点击「设置」时左侧已连接平板重播连接成功动画 | 滚动容器缺少 `color-scheme` / `scrollbar-gutter: stable` 与背景色铺底；`applySidebarOrder()` 无条件重新 `appendChild` 导致 DOM 重排重触发 CSS 动画 | 增加 `color-scheme: dark/light`、`html { background: var(--md-surface); }`、`scrollbar-gutter: stable`、`contain: layout style`；新增 `_syncChildOrder()` 仅在顺序变化时调整节点并及时清理 `.nav-just-connected` |
| 独立 AI 助手窗口窄屏下标题栏按钮竖排换行，且打开时重叠主窗口 | 标题栏按钮缺少 `white-space: nowrap` / `flex-shrink: 0` 与窄屏断点；创建窗口时未参考主窗口 bounds 避让 | 默认宽/最小宽提升至 `620`/`460` 并加窄屏响应式断点；新增 `computeAiAssistantWindowBounds()` 按右侧优先、左移双窗并排、副屏与左侧避让顺序实现右侧不重叠定位 |

---

## 四、运行、测试与打包指南

所有命令均在 `vivo-connect-v1/` 目录下执行（Windows PowerShell 5.1 环境请使用 `;` 分隔命令）：

```powershell
Set-Location "vivo-connect-v1"

# 1. 安装依赖（首次）
npm install

# 2. 运行全部单元测试（94 项）
npm test

# 3. 启动 Electron 桌面端开发模式
npm start

# 4. 或仅启动本地 Web 服务并在浏览器打开
npm run serve

# 5. 打包生成独立 Windows 可执行程序
foreach ($p in @('vivo-connect','vivo-bt-helper','vCamera','PCMode','vivoScreen','VivoExtScreen','vivorelay','vdfs','vdfsServer')) { Stop-Process -Name $p -Force -ErrorAction SilentlyContinue }
npm run pack
```

打包输出路径：`vivo-connect-v1/dist/vivo-connect-win32-x64/vivo-connect.exe`

> **与官方 `pcsuite.exe` 共存提示**：
> - `127.0.0.1:9199` 本地回调端口（以及 v7.2.1 `127.0.0.1:9200` / `\\.\pipe\vivo_auth_server`）在系统中只能由一个主程序监听。请勿同时运行官方 `pcsuite.exe` 和 `vivo-connect.exe`，否则后启动方会因端口或管道冲突导致手机连接、摄像头唤醒或组件回调异常。
> - 若系统后台已有官方 `vivoesService_x64.exe` 在运行，`vivo-connect-v1` 会自动复用该服务（含 v7.2.1 管道鉴权握手）并在自身退出时保留它，不会误杀外部服务。

---

## 五、验证边界与后续演进方向

### 当前验证范围
- **静态逆向已验证**：官方 `app.asar`（含 `app-connection.js`、`app-modules.js`、`app-modules-note.js` 等）业务编排、`9197/9199/9200/10380/10381/2200` 与 `\\.\pipe\vivo_auth_server` 协议栈、`NoteMaodunCipher` 加解密头部格式、日历与录音云端接口、共享摄像头/电脑模式/键鼠协同/任务接力 IPC 与文件传输协议均已核实。
- **自动化测试已验证**：`npm test` 全部 **94/94** 项协议与模块回归测试通过（`test/protocol.test.js`，覆盖云端 Protobuf 3 编解码与 `HTTP CONNECT` 代理回退、`CLOUD_MODULES` 与 VPush 唤醒、VDFS IPC 时序与回执信封、RFC 4918 WebDAV 服务与 `Desktop.ini` 短路、云盘/查找设备 SSO 与 STUN 过滤、原子笔记云端文档、远控 PC 独立生命周期解耦、全局搜索聚合与 `/` 快捷命令、AI 助手确认闭环/流式输出/中断/多会话持久化、全局字体字号与导入字体、托盘电量汇总与低电量提醒、开机自启、纯 Node UDP mDNS 自动无线 ADB 与电量读取、任务接力过滤与勿扰、录音云端转写、全局演示模式、多品牌 ADB 适配与离线清理、独立相册与无限传输、vivo TWS 5 Hi-Fi 至臻大师音效、壁纸预设持久化与 `v1.2.5` 更新检测、自定义侧边栏与排序、Inno Setup 安装脚本生成等，均为本地 Mock 验证）。
- **实机联调状态**：
  - 已在 vivo X300 Pro、iQOO Pad5 Pro 等真机、真实账号接口及真实 `v7.2.1` 系统服务 `vivoesService_x64.exe` 上完成联调验证：v7.2.1 管道鉴权与 UAC 自启、**云端跨网远程互联（实机读取 35 个目录返回 `HTTP 207`）**、**VDFS 实机挂载（0 `[E]` 错误）与 WebDAV `V:\` 真实盘符浏览**、**纯 Node.js UDP mDNS 局域网无线 ADB 动态端口发现（`192.168.6.240:38125`）**、**vivo TWS 5 Hi-Fi 识别与至臻大师音效**、多品牌 ADB 适配与投屏贴边唤醒、独立相册缩略图/视频封面与原生拖出、无限大小文件传输、自定义壁纸与悬浮侧边栏、系统托盘最小化，以及原有投屏/扩展屏/电脑模式/任务接力/键鼠协同/共享摄像头/剪贴板/文件管理/笔记/日历/录音全部功能；`原子随身听_17.0.12.2.apk` 已完成只读静态逆向分析（0 监听端口）。
  - 注：AI 助手真实 LLM API 对接、Electron 多屏右侧并排定位及 `app.relaunch()` / `/factory reset` 实机重启流程目前仅通过自动化 Mock 与静态代码检查验证，尚未做全量人工 GUI 验收。

### 尚未覆盖 / 后续可演进方向
1. **双设备同时屏幕扩展**：受限于官方 `VivoExtScreen.exe` 与 Windows 虚拟显示驱动单实例机制，当前一次仅可对单台原生扩展屏设备生效（通用 Android 可另用 Web 扩展屏）。
2. **云端跨网 WebDAV 写入（`PUT`）**：当前云端跨网盘符支持浏览与读取/播放，暂未开放经云端通道写入上传。
3. **原生组件完全自研替换**：`vivoesService_x64.exe`、`vivoScreen.exe`、`PCMode.exe`、`VivoExtScreen.exe`、`vivorelay.exe`、`vCamera.exe`、`Filters.dll`、`adb.exe` 与可选 `vdfs.exe`/`vdfsServer.exe` 当前仍以精简封装方式复用，尚未以纯自研代码替代。
