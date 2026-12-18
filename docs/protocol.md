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

---

## 二、`vivo-connect-v1` 轻量化桌面客户端架构与功能

`vivo-connect-v1` 将原版庞大 `app.asar` 与云控杂项精简为 **Electron + 原生 Node.js HTTP/WS 服务**，打包产物仅按需集成精简版原生组件，彻底剥离无关开机自启/后台强制常驻逻辑。

### 1. 模块清单与职责

| 模块文件 | 职责 |
| :--- | :--- |
| `vivo-connect-v1/electron/main.js` | Electron 主进程：启动本地服务、创建自适应默认尺寸主窗口（处理最小化到任务栏/退出策略）、独立设备投屏窗口（含最前端置顶控制）、任务接力悬浮弹窗、独立笔记编辑窗口及 vivo 账号登录窗口，退出时清理各子进程 |
| `vivo-connect-v1/electron/main-preload.js` | 主窗口预加载脚本：桥接无边框窗口控制（含最小化/最大化/关闭/立即退出及外部链接打开 `vivoWin`）与 Electron `webUtils.getPathForFile`（`vivoFiles`） |
| `vivo-connect-v1/electron/mirror-preload.js` | 投屏窗口预加载脚本：向 `mirror.html` 暴露最前端置顶开关与状态同步 IPC（`vivoMirrorWin`） |
| `vivo-connect-v1/electron/relay-preload.js` | 任务接力独立悬浮弹窗预加载脚本：接收主进程转发的来电/验证码/通知/拍照接力卡片并回传操作事件 |
| `vivo-connect-v1/electron/login-preload.js` | 登录窗口预加载脚本：自动捕获并提取 vivo 账号登录态（`openId` / `token` / `userId`） |
| `vivo-connect-v1/src/device-registry.js` | 多设备动态槽位注册表（支持同时接入多台手机与多台平板，动态分配 `phone-2`/`pad-2` 等通道并保持主槽兼容） |
| `vivo-connect-v1/src/vivo-notes.js` | 原子笔记同步与连续互通（`5224` `NoteMaodunCipher`、`/sync/getSyncState` 冲突消解、文件夹列表与统计、云盘 STS 资源代理 + 魔数识别 + `206 Range`、`.hdw` ZIP 手写页解包、WS `NOTE_VIEW_DETAIL` 与整数 `requestCode` `takePhoto`/`takeDoc`/`takeGraffiti`/`takeAlbum`/取消） |
| `vivo-connect-v1/src/vivo-calendar.js` | vivo 日历云端双向同步（`/vcalendar/suite/web/calendar/*`、Snowflake 字符串 ID 保真、`buildCalendarContentHash` MD5、`moduleData` 合并、16 色调色板与中文化日历映射、`.ics` 导出） |
| `vivo-connect-v1/src/vivo-recorder.js` | 录音机双源同步（vivo 云端 `/recorder-api/suite/web/record/*` 含转写/纪要 + 10380 设备 `/Recordings/Record{,/Call,/App}` 直读与在线试听） |
| `vivo-connect-v1/src/task-relay.js` | 任务接力引擎（`10380` WS `TELECOM_EVENT`/验证码/通知图标缓存与跨设备去重聚合/相机拍照与截图延迟拉取、分设备开关与历史增删） |
| `vivo-connect-v1/src/keymouse-manager.js` | 键鼠协同控制器（驱动 `vivorelay.exe`、处理 `SHADOW_LIKE:startup/ready` 与 `bizAction`、屏幕相对位置同步、协同剪贴板互斥及 `anywhere_control` 能力探测） |
| `vivo-connect-v1/src/camera-share.js` | 共享摄像头管理器（驱动 `vCamera.exe`、DirectShow `Filters.dll` 注册检测与提权安装、`10380` 相机信令、`:9199` `/shareCamera` IPC、参数配置与暂停恢复） |
| `vivo-connect-v1/src/pc-mode.js` | 手机端电脑模式管理器（仅限手机端，`pc_mode_authrity` 授权握手、冲突码映射、驱动 `PCMode.exe`、`:9199` `/PCMode` IPC、声音输出与文件打开方式配置持久化） |
| `vivo-connect-v1/src/vivo-tws-protocol.js` | vivo / iQOO 蓝牙耳机 GAIA 帧编解码、41 款型号能力矩阵、7 档降噪文案映射与 `DemoTwsTransport` 演示回环 |
| `vivo-connect-v1/src/oppo-tws-protocol.js` | OPPO / 一加 / realme OPO v1（`0xAA` varint）编解码、60 款型号能力表与 `DemoOppoTransport` 演示回环 |
| `vivo-connect-v1/src/huawei-tws-protocol.js` | 华为 / HONOR SPP（`0x5A` CRC16-XMODEM）编解码、21 款型号能力矩阵与 `DemoHuaweiTransport` 演示回环 |
| `vivo-connect-v1/src/vivo-tws-manager.js` | 多品牌耳机专区统一会话与 Windows 蓝牙管理（品牌自动识别、驱动 `vivo-bt-helper.exe` RFCOMM/SPP 建链与状态同步） |
| `vivo-connect-v1/src/server.js` | 本地控制 API 与静态资源 HTTP/WS/SSE 服务（调度多设备连接、投屏、电脑模式、扩展屏、共享摄像头、任务接力、键鼠协同、剪贴板、文件管理与云端资源代理） |
| `vivo-connect-v1/src/vivo-connector.js` | `10380` 端口核心会话状态机（`/version` → `/base-info` → `wss/ws /ws/heart-beat` 心跳与信令分发，含 `UPDATE_STORAGE:` / `NOTIFY_SCREEN_SHOT_SYNC:` 转发） |
| `vivo-connect-v1/src/vivoes-auth.js` | `9197` 本地认证服务与命名管道（实现 `127.0.0.1:9200` `/health`、`/token/create` 与 `\\.\pipe\vivo_auth_server`，生成 HMAC-SHA256 Bearer 凭证适配 v7.2.1+ `vivoesService`） |
| `vivo-connect-v1/src/vivoes-bridge.js` | `127.0.0.1:9197` `<len>#<json>` RPC 客户端（SSDP/BLE 扫描、PreConnect 建链、`startVivoRelay`/`stopVivoRelay`、账号同步、自动签名鉴权与 `401` 触发 `updateAuthStatus` 刷新重试） |
| `vivo-connect-v1/src/service-manager.js` | 精简内置 `vivoesService_x64.exe` 生命周期管理（检测外部服务在线——含 v7.2.1 `401` 鉴权态——时直接复用不误杀，不重复抢占 `9197`） |
| `vivo-connect-v1/src/callback-server.js` | `127.0.0.1:9199` 本地 HTTP + 全双工 RFC 6455 `CallbackWsPeer` Hub（承接 `vivoesService` 回调、`Filters.dll` 摄像头唤醒回调、`vivorelay`/`vCamera`/`PCMode`/`vivoScreen`/`VivoExtScreen` WS 通信，带 `ECONNRESET` 安全防护） |
| `vivo-connect-v1/src/vivo-account.js` | 本地账号凭证持久化管理、`openId`+`token` 头拉取 `getUserInfo` 昵称/头像、设备 `base-info` 回填与向 `vivoesService` 同步 |
| `vivo-connect-v1/src/qr-connect.js` | 扫码建链会话管理（支持登录态与免登录游客模式，支持 `/scan/sid` 与 `/scan/getPhone` 轮询） |
| `vivo-connect-v1/src/ssdp-scanner.js` | 原生 UDP `239.255.255.250:2200` 多网卡 `vivo_connect` SSDP 广播扫描 |
| `vivo-connect-v1/src/adb-manager.js` | USB ADB 与无线 ADB 管理（设备枚举、端口转发、无线连接/配对、`AdbPortalService` 拉起） |
| `vivo-connect-v1/src/web-mirror.js` | 网页/Electron 内嵌低延迟投屏调度器（统一协调 `10381` 与 `scrcpy-server` 引擎、画质/FPS、H.264 WS 推流、触控/按键注入） |
| `vivo-connect-v1/src/scrcpy-mirror.js` | `scrcpy-server` v5.0.1 会话驱动（Annex-B H.264 解析、触控/按键/文本输入、OLED/LCD 兼容硬件熄屏与背光恢复） |
| `vivo-connect-v1/src/adb-mirror.js` | ADB `screenrecord` 备选投屏流切分与唤醒恢复逻辑 |
| `vivo-connect-v1/src/screen-mirror.js` | 原生 `vivoScreen.exe` 投屏封装与独立进程控制 |
| `vivo-connect-v1/src/ext-screen.js` | 原生 `VivoExtScreen.exe` 扩展屏封装（支持平板及突破限制的手机扩展屏） |
| `vivo-connect-v1/src/clipboard-sync.js` | 双设备独立开关的双向剪贴板同步（PC ↔ 手机 / PC ↔ 平板，含防回环去重及与键鼠协同 `:8904` 的暂停互斥） |
| `vivo-connect-v1/src/file-manager.js` | `/pc_file_manager/*` 全功能客户端（路径规范化、`totalCount: 0` 分页兼容、目录列表/分类/全局搜索、上传后延迟刷新、`UPDATE_STORAGE:` 实时联动、TAR 进度流式上传、Range 音频流与电脑接收目录） |
| `vivo-connect-v1/src/app-prefs.js` | 桌面偏好配置持久化存储（`closeBehavior` 退出或最小化到任务栏、`mirrorAlwaysOnTop` 投屏默认置顶） |
| `vivo-connect-v1/src/app-updater.js` | Semver 语义版本比较与 GitHub Releases/Tags 更新检测器（对应仓库 `HanTangQWQ/vivo-connect-A-lightweight-client-for-vivo-Office-Kit`） |
| `vivo-connect-v1/src/ws-client.js` | 轻量原生 WebSocket 客户端实现（支持 `Sec-WebSocket-Protocol` 子协议、自签 TLS 与 `error` 监听器计数防护） |
| `vivo-connect-v1/public/index.html` | Material You 主控制面板 UI（可滚动侧边栏与悬停全名提示、右侧独立设置页与自由主题色配色、默认隐藏日志开关、启动与页面切换逐卡片弹簧飞入过冲动效、自动预连接 3 次重试引导、年/月/周/列表四视图日历与农历节气、v1.1.0 关于与检测更新、多设备动态槽位及工具专区） |
| `vivo-connect-v1/public/relay-popup.html` | 任务接力独立悬浮通知/来电弹窗页（含 WebCodecs AAC-ADTS 通话语音播放） |
| `vivo-connect-v1/public/mirror.html` | 独立投屏播放器窗口（WebCodecs 解码、📌 最前端置顶按钮、音量/电源快捷控制、更多菜单画质/帧率/音频切换、导航按键与截屏） |
| `vivo-connect-v1/scripts/build-exe.js` | Electron 打包脚本（集成 `vivoesService`、`vivorelay`、`adb`、`scrcpy-server.jar`、`vivoScreen`/`PCMode`、`VivoExtScreen`、`vivoCamera`、`Filters.dll` 与 `vivo-bt-helper.exe`） |
| `vivo-connect-v1/test/protocol.test.js` | 全套协议与模块回归测试集（47 项测试，覆盖连接握手、v7.2.1 `9197` 鉴权、投屏置顶/扩展屏/电脑模式、任务接力、键鼠协同、共享摄像头、三品牌耳机、文件传输、笔记/日历年视图/录音、v1.1.0 偏好与更新检测） |

### 2. 核心功能亮点

- **多设备动态并发互联、v7.2.1 服务兼容与开机自动预连接**：通过 `DeviceRegistry` 支持同时接入多台 vivo 手机与多台平板（`phone`、`phone-2`、`pad`、`pad-2`），内置 `VivoEsAuthServer` 自动兼容官方 v7.2.1 `vivoesService_x64.exe` 签名鉴权，软件启动后自动扫描同账号在线预连接设备并为每台设备最多自动重试 3 次 `preconnect_connect`（全部失败后弹窗引导前往连接中心）。
- **任意文件拖拽直发、实时目录刷新与手机回传接收**：
  - 支持从电脑拖拽单个或多个文件发送到 `/Download/vivo办公套件`，拖拽到「文件管理」列表则上传至当前目录；修复 `totalCount: 0` 分页截断与上传后延迟索引刷新，联动 `10380` WS `UPDATE_STORAGE:` / `NOTIFY_SCREEN_SHOT_SYNC:` 实时同步目录与文件排序（文件夹置顶）；
  - 监听手机端推送的 `FILE_TRANS_TAG:` / `SHARE_TRANS_FILE:`，自动拉取并解包 TAR 流落盘，并回传 `TRANS_FILE_SUCCESS:` 防止手机端卡在 99%。
- **任务接力与键鼠协同**：
  - **任务接力**：支持来电接力（WebCodecs AAC-ADTS 语音流）、短信验证码识别自动复制、应用通知图标延迟缓存与同账号多端去重聚合、截图/相机拍照延迟图传，提供独立 Electron 悬浮弹窗（`relay-popup.html`）、分设备开关与单条/批量清空记录。
  - **键鼠协同**：封装 `vivorelay.exe` 与 `:9199` 全双工 WS Hub，完整复现 `SHADOW_LIKE` 启动协商、USB 端口重映射、`on_position_info_changed` 屏位同步及与 `10380` 剪贴板的 `RELAY_CONNECT_STATUS` 互斥防重；按设备能力自动仅对支持的平板显示入口。
- **共享摄像头（`vCamera` + 虚拟摄像头驱动）**：
  - 封装 `vivoCamera/vCamera.exe` 与 DirectShow 虚拟摄像头驱动 `Filters.dll`（`vivo办公套件摄像头`，内置驱动状态检测与管理员提权安装）；支持前后置及多镜头切换、`1080P` / `720P`（及 4K 自适应）、`60` / `30` FPS、低/中/高三档码率、画面水平镜像、暂停/恢复、手机端授权管理以及应用内 `getUserMedia` 实时预览。
- **手机端电脑模式**：
  - 封装 `vivoScreen/PCMode.exe`，支持仅手机端的 `pc_mode_authrity` 授权与桌面模式投屏，冲突显示会话自动互斥释放，并在设置中支持「声音输出设备（电脑/手机）」与「文件打开方式（每次询问/优先电脑应用/优先手机打开）」实时切换。
- **原子笔记连续互通、日历三视图同步、录音机同步**：
  - **原子笔记**：支持 `5224` `MaodunCipher`、文件夹分类统计、云盘 STS 附件代理与 `fLaC` 等音频 `206 Range` 试听、`.hdw` 手写分层预览、OriginOS 富文本无损编辑与独立窗口编辑、编辑器图片下方光标精确定位修复，以及 `10380` WS 连续互通（拍照插入 / 文档扫描 / 手机涂鸦保存 / 设备相册）。
  - **日历同步**：提供**月视图 / 周视图时间轴 / 日程列表**三视图切换、中国农历/传统节日/二十四节气标注、侧边详情抽屉、16 色官方色板与中文化日历筛选、双向云端增删改及 `.ics` 导出。
  - **录音机同步**：整合 vivo 云端转写/纪要与设备 `/Recordings/Record` 直读扫描，支持 HTTP `206 Range` 在线试听与删除。
- **双引擎低延迟投屏（手机 + 平板同时投屏）与屏幕扩展**：
  - 支持 **ADB / 无线 ADB (`scrcpy-server` v5.0.1)** 与 **官方 `10381` 通道**，支持画质/FPS 实时调节、硬件熄屏与 LCD 背光唤醒恢复；封装 `VivoExtScreen.exe` 支持平板与手机屏幕扩展。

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

---

## 四、运行、测试与打包指南

所有命令均在 `vivo-connect-v1/` 目录下执行（Windows PowerShell 5.1 环境请使用 `;` 分隔命令）：

```powershell
Set-Location "vivo-connect-v1"

# 1. 安装依赖（首次）
npm install

# 2. 运行全部单元测试（47 项）
npm test

# 3. 启动 Electron 桌面端开发模式
npm start

# 4. 或仅启动本地 Web 服务并在浏览器打开
npm run serve

# 5. 打包生成独立 Windows 可执行程序
foreach ($p in @('vivo-connect','vivo-bt-helper','vCamera','PCMode','vivoScreen','VivoExtScreen','vivorelay')) { Stop-Process -Name $p -Force -ErrorAction SilentlyContinue }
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
- **自动化测试已验证**：`npm test` 全部 **47/47** 项协议与模块回归测试通过（`test/protocol.test.js`，包含多设备槽位/剪贴板接力、任务接力与去重聚合、键鼠协同端到端状态机与 `:9199` 容错、v7.2.1 `9197` HMAC 鉴权与 `\\.\pipe\vivo_auth_server` 握手、文件管理上传下载/`totalCount: 0` 分页/接收回执/ADB 实时文件系统直读、原子笔记 `MaodunCipher`/STS 资源/手写 `.hdw` 与连续互通整数 `requestCode` 协议、共享摄像头状态/回调/配置、耳机专区三品牌（vivo GAIA / OPPO OPO v1 / 华为 SPP）协议编解码/122 型号能力表与演示模式闭环、账号 `openId`+`token` 昵称拉取、v1.1.0 应用偏好持久化/GitHub Releases 更新检测/日历年视图与设置页/弹簧飞入动效与 3 次预连接重试/置顶与窗口尺寸 UI 守卫及内联脚本沙箱执行校验等，均为本地 Mock 服务/Mock 网关验证），并通过打包产物验证。
- **实机联调状态**：
  - 已在 vivo 旗舰手机与平板及真实账号接口、真实 `v7.2.1` 系统服务 `vivoesService_x64.exe` 上完成联调验证：v7.2.1 管道鉴权与扫描恢复、自动预连接与双设备并发连接、投屏（含平板比例修正、画质/FPS 调节、LCD 熄屏/恢复亮屏）、屏幕扩展（退出无 `ECONNRESET` 异常）、手机端电脑模式（及平板端实测确认不支持并拦截）、任务接力（来电/验证码/通知聚合/拍照及截图接力、分设备开关与悬浮弹窗）、键鼠协同（平板跨屏与剪贴板互斥）、共享摄像头（驱动注册、前后置/分辨率/帧率/码率/镜像及预览）、剪贴板同步、文件管理读写/实时刷新/排序、原子笔记云端读写/分类/手写与音频预览/独立窗与编辑光标/连续互通调用设备、日历三视图/农历节气/双向云端同步、云端及设备录音同步播放。

### 尚未覆盖 / 后续可演进方向
1. **双设备同时屏幕扩展**：受限于官方 `VivoExtScreen.exe` 与 Windows 虚拟显示驱动单实例机制，当前一次仅可对单台设备开启扩展屏。
2. **相册独立同步页**：尚未移植官方桌面相册独立浏览视图（当前可通过「文件管理」及任务接力查看与收发图片）。
3. **VDFS 虚拟磁盘与云端跨网远程互联**：VDFS（`5678`/`5679` + Dokan2）与跨网互联（`wss://x-trans.vivo.com`）已定位协议边界，待后续按需集成。
4. **原生组件完全自研替换**：`vivoesService_x64.exe`、`vivoScreen.exe`、`PCMode.exe`、`VivoExtScreen.exe`、`vivorelay.exe`、`vCamera.exe`、`Filters.dll` 与 `adb.exe` 当前仍以精简封装方式复用，尚未以纯自研代码替代。
