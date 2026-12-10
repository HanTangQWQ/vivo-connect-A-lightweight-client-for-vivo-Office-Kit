# vivo 轻连（vivo-connect-v1）

基于 vivo 办公套件（`pcsuite` v7.0.6）协议研究实现的轻量桌面客户端原型：**Electron + 本地 Node.js HTTP/WS 服务**，支持多台手机 / 平板并发互联，把投屏、扩展屏、剪贴板、文件互传、笔记 / 日历 / 录音同步集中在一个 Material You 风格的界面里。借助AI，实现了分设备剪贴板同步；打开软件不再自动开启wifi蓝牙；实现了adb低延迟的手机和平板端投屏；支持双设备同时投屏与息屏操作；投屏画质帧率调整，实现了手机端调用原生接口进行屏幕拓展，同时保留了官方的投屏拓展模式。

- 本文件：应用的使用与开发说明。
- 协议分析、端口与报文格式的完整记录见 [`docs/protocol.md`](docs/protocol.md)。

> 本项目仅用于协议研究与个人学习，与 vivo 官方无关。
> 本项目目前非常不完善，仅适用于作为vivo 办公套件中实现电脑手机端互联的资料参考...

---

## 功能特性

| 模块 | 说明 |
| :--- | --- |
| 多设备连接 | 以 `phone` / `pad` 为主通道，后续同类型设备自动分配 `phone_N` / `pad_N` 设备键，可同时连接任意多台设备 |
| 连接方式 | 同账号自动预连接、扫码连接、USB（ADB）、局域网 SSDP / BLE 扫描、无线 ADB 配对 |
| ADB 通道 | 自动识别并标注「有线 ADB / 无线 ADB」；同一台设备两条通道同时在线时默认优先有线，可在连接中心手动切换，切换时无缝重启投屏会话 |
| 投屏 | 三种引擎：WebCodecs（`10381` 官方通道，硬解优先，失败自动软解）、ADB 低延迟（scrcpy / screenrecord）、原生 `vivoScreen.exe`；支持画质 / 帧率调节、投屏熄屏，每台设备独立窗口 |
| 快捷组合 | 「全部在线设备同时投屏」「手机投屏 + 平板扩展」「平板投屏 + 手机扩展」，投屏部分自动按 **ADB → WebCodecs → 原生 vivoScreen** 降级 |
| 扩展屏 | 调用 `VivoExtScreen.exe` 生成 Windows 虚拟显示器；受驱动单实例限制，同一时间仅 1 台设备扩展，切换时自动接管 |
| 剪贴板 | 每台设备独立开关、多设备之间跨端转发、手动「推送到设备 / 推送电脑剪贴板」，带防回环去重，成功时绿色提示 |
| 文件管理 | 列表 / 上传 / 下载 / 新建目录 / 重命名 / 删除 / 搜索，支持拖拽文件到设备行或导航项直接发送到 `/Download/vivo办公套件`，带传输进度 |
| 电脑接收文件 | 手机 → 电脑的文件接收目录与进度推送 |
| 笔记 / 日历 / 录音 | 与原「原子笔记」等设备端应用同步，日历支持导出 `.ics`，录音支持双来源同步与内联播放 |
| 账号 | vivo 账号登录（内嵌登录窗口自动捕获登录态） |
| 其他 | 深 / 浅色主题、实时协议日志页、显示设置快捷入口（打开 Windows 设置 → 系统 → 屏幕） |

---

## 架构与端口

```
Electron 主进程 (electron/main.js)
  ├─ 主窗口  ──► http://127.0.0.1:18380        首页 / 连接中心 / 文件 / 笔记 / 日历 / 录音 / 日志
  ├─ 投屏窗口 ─► http://127.0.0.1:18380/mirror.html?slot=...
  └─ 登录窗口 ─► vivo passport 页面（preload 捕获 openId / token）

本地服务 (src/server.js，createAppServer)
  ├─ HTTP + SSE  :18380  应用 API 与事件推送
  ├─ HTTP + WS   :9199   官方组件回调 / vivoScreen / VivoExtScreen 通信
  ├─ RPC         :9197   vivoesService（扫描、预连接、账号同步）
  ├─ 设备控制     :10380  设备侧 HTTP/WSS 会话
  └─ 投屏流       :10381  设备侧投屏端口（WebCodecs）
```

| 端口 | 方向 | 用途 |
| :--- | :--- | :--- |
| `18380` | 本机 | 应用 UI 与 REST / SSE 接口（被占用时自动递增重试） |
| `9199` | 本机 | 官方组件回调服务，`/api/mirror/stream` 的 WS 也由应用服务承载 |
| `9197` | 本机 | `vivoesService_x64.exe` 的 `<len>#<json>` RPC |
| `10380` | 设备 | 连接会话状态机（版本 / 基础信息 / 心跳 / 信令） |
| `10381` | 设备 | 官方投屏通道（WebCodecs 使用） |

---

## 目录结构

```
vivo-connect-v1/
├─ electron/
│  ├─ main.js              Electron 主进程：窗口、投屏窗口、登录窗口、退出清理
│  ├─ main-preload.js      主窗口 preload（窗口控制、文件路径、外部链接）
│  └─ login-preload.js     登录窗口 preload（提取登录态）
├─ public/
│  ├─ index.html           主界面（全部页面、样式与交互）
│  └─ mirror.html          投屏窗口（WebCodecs / ADB 视频流与触控）
├─ src/
│  ├─ server.js            本地 HTTP / WS 服务与全部 API
│  ├─ device-registry.js   多设备注册表（设备键、复用、身份绑定）
│  ├─ vivo-connector.js    10380 会话状态机
│  ├─ vivoes-bridge.js     9197 RPC 客户端
│  ├─ service-manager.js   内置 vivoesService 生命周期管理
│  ├─ callback-server.js   9199 回调与 WS Hub
│  ├─ web-mirror.js        WebCodecs / ADB 投屏调度与会话管理
│  ├─ screen-mirror.js     原生 vivoScreen 投屏封装
│  ├─ ext-screen.js        原生 VivoExtScreen 扩展屏封装
│  ├─ clipboard-sync.js    多设备剪贴板同步
│  ├─ file-manager.js      文件管理客户端与电脑接收目录
│  ├─ adb-manager.js       ADB 设备发现、无线调试、配对
│  ├─ adb-mirror.js        ADB screenrecord 备选视频流
│  ├─ scrcpy-mirror.js     scrcpy 视频流与控制注入
│  ├─ ssdp-scanner.js      局域网设备发现
│  ├─ qr-connect.js        扫码连接会话
│  ├─ vivo-account.js      账号凭证持久化
│  ├─ vivo-notes.js        笔记同步
│  ├─ vivo-calendar.js     日历同步与 ICS 导出
│  ├─ vivo-recorder.js     录音同步
│  └─ ws-client.js         通用 WS 客户端
├─ scripts/build-exe.js    打包脚本（@electron/packager）
├─ test/protocol.test.js   协议与模块回归测试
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
  - `pcsuite/vivoScreen/vivoScreen.exe`
  - `pcsuite/vivoExtScreen/VivoExtScreen.exe`
  - `vendor/adb/scrcpy-server.jar`（已内置）

> 本仓库**不包含**上述 vivo 官方二进制与配套 APK。请从官方 vivo 办公套件安装目录自行复制到 `../pcsuite/` 对应位置；`vendor/adb/scrcpy-server.jar` 已随仓库提供。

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

1. **登录（可选）**：设置或连接页登录 vivo 账号，同账号设备可自动预连接。
2. **连接设备**：进入「连接中心」，使用扫码 / 预连接扫描 / USB ADB / 局域网扫描任一方式建立连接。
3. **投屏**：在首页「多设备投屏与拓展」的设备行点「投屏」，或使用「ADB直投」；引擎由右上角下拉框决定。
4. **扩展屏**：点「扩展屏」生成 Windows 虚拟显示器，在 `设置 → 系统 → 屏幕` 中调整排列（卡片标题旁的「显示设置」可直接打开）。
5. **剪贴板**：在「剪贴板与选项」中打开对应设备开关，即可双向自动同步；也可手动「推送到设备 / 推送电脑剪贴板」。
6. **文件**：点「发文件」或直接拖拽文件到设备行 / 左侧设备导航，文件会发送到设备 `/Download/vivo办公套件`。

### 关于平板投屏

平板端 vivo 办公套件没有投屏端口，因此 **WebCodecs 与原生 vivoScreen 不支持平板投屏**。平板只能走 ADB 低延迟投屏：

1. 在平板上手动开启「USB 调试」或「无线调试」；
2. 在「连接中心」完成平板 ADB 连接；
3. 再点平板行的「投屏」。

（界面中投屏引擎左侧的 `?` 按钮悬浮可查看同一说明。）

---

## API 概览

所有接口均挂在 `http://127.0.0.1:18380` 下，返回 JSON。

| 分组 | 接口 |
| :--- | :--- |
| 状态 / 连接 | `GET /api/status`、`GET /api/events`（SSE）、`POST /api/active-slot`、`POST /api/disconnect` |
| 扫描 / 连接 | `GET /api/usb/devices`、`POST /api/usb/connect`、`GET /api/lan/devices`、`POST /api/lan/scan`、`POST /api/lan/connect`、`POST /api/es/*` |
| 投屏 | `POST /api/mirror/start`、`POST /api/mirror/stop`、`POST /api/mirror/reconfigure`、`POST /api/mirror/screen-off`、`WS /api/mirror/stream?slot=` |
| 扩展屏 | `POST /api/extscreen/start`、`POST /api/extscreen/stop` |
| 剪贴板 | `GET /api/clipboard/status`、`POST /api/clipboard/toggle`、`POST /api/clipboard/push` |
| 文件 | `POST /api/fm/list`、`/upload`、`/download`、`/mkdir`、`/rename`、`/delete`、`/search`、`/auth`、`/drop-send`、`/receive-config`、`/open-folder` |
| 笔记 / 日历 / 录音 | `POST /api/notes/*`、`POST /api/calendar/*`、`GET|POST /api/recorder/*` |
| ADB | `POST /api/adb/wireless-connect`、`/wireless-pair`、`/tcpip`、`/transport` |
| 账号 | `GET /api/account`、`POST /api/account/login`、`POST /api/account/logout`、`POST /api/qr/create`、`POST /api/qr/cancel` |
| 调试 | `POST /api/ws/send`、`POST /api/http/probe` |

---

## 测试与打包

```bash
# 回归测试（协议握手、回调、投屏、扩展屏、剪贴板、文件、笔记、日历、录音等）
npm test

# 打包 Windows x64 免安装版本
npm run pack
```

产物：

```
dist/vivo-connect-win32-x64/vivo-connect.exe
```

打包脚本会从 `../pcsuite` 复制精简组件到 `resources/`，并校验以下文件存在：

- `resources/vivoesService/vivoesService_x64.exe`
- `resources/adb/adb.exe`、`resources/adb/scrcpy-server.jar`
- `resources/vivoScreen/vivoScreen.exe`
- `resources/vivoExtScreen/VivoExtScreen.exe`

> 若打包报 `EBUSY ... rmdir dist/vivo-connect-win32-x64`，说明有进程仍占用该目录（常见是应用自带的 `adb.exe`）。先执行 `dist/vivo-connect-win32-x64/resources/adb/adb.exe kill-server` 或关闭正在运行的客户端后再打包。

---

## 已知限制

1. **多设备同时扩展屏不可用**：受官方 `VivoExtScreen.exe` / Windows 虚拟显示驱动单实例限制，同一时间只能有 1 台设备扩展（多设备投屏与剪贴板同步不受影响）。
2. **平板仅支持 ADB 投屏**：平板端没有 10381 投屏端口，需手动开启调试并在连接中心连接 ADB。
3. **剪贴板仅支持文本**，暂不同步图片或文件。
4. **依赖官方二进制**：`vivoesService_x64.exe`、`vivoScreen.exe`、`VivoExtScreen.exe`、`adb.exe` 以封装方式复用，未完全自研。
5. **VDFS 虚拟磁盘与云端跨网远程互联**尚未集成。

---

## 常见问题

- **设备连不上**：确认手机 / 平板与电脑同一局域网、已登录同一 vivo 账号；首次连接需在设备端确认授权。
- **平板投屏失败**：检查平板 ADB 是否在线（设备行应有 `ADB` 标签），必要时在连接中心重新执行无线 ADB 配对。
- **扩展屏黑屏**：确认 Windows 已识别新增显示器（`设置 → 系统 → 屏幕`），并在显示设置中选择「扩展」。
- **端口被占用**：应用会自动从 `18380` 起递增重试；`9199` 回调端口被占用时服务仍会启动，但官方组件回调与扩展屏通信可能异常，建议先退出占用该端口的程序（如官方办公套件）。

---

## 已知BUG和未来方向
- 任务接力没有移植
- 摄像头共享没移植
- 文件管理目录不知道为啥刷新不了，但下载可用
- 原子笔记分类，笔记保存上传不了，其他功能不求能移植
- 相册没做，不求能移植
- 日历显示反人类，日程编辑上传不了，现在仅能查看
- 设置能调的太单一
- 多设备同时拓展屏幕

---

## 许可证与第三方组件

- 本仓库源代码以 **MIT** 许可证发布，详见 [`LICENSE`](LICENSE)。
- [`vendor/adb/scrcpy-server.jar`](vendor/adb/scrcpy-server.jar) 来自 [Genymobile/scrcpy](https://github.com/Genymobile/scrcpy)，遵循 Apache-2.0 许可证。
- `vivoesService_x64.exe`、`adb.exe`、`vivoScreen.exe`、`VivoExtScreen.exe` 等官方 / 第三方二进制**不随本仓库分发**，需自行从官方 vivo 办公套件获取，相关权利归原厂商所有。
- 本项目仅用于协议研究与个人学习，与 vivo 官方无关；使用本项目的风险由使用者自行承担。