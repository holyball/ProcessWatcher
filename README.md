# ProcessWatcher

一款基于 **Electron + React + TypeScript + Tailwind CSS** 的跨平台桌面进程监控与卡顿诊断应用（支持 **macOS / Windows / Linux**）。

它不依赖单一瞬时 CPU 或内存排序，而是通过**历史滑动时间窗口 + 四维动态加权卡顿评分 + 多级进程树子树聚合 + 系统原生孤儿进程检测**，帮你快速定位真正导致电脑卡顿的罪魁祸首，并提供状态栏快捷面板、一键重启应用与一键清理孤儿进程能力。

---

## 核心特性

### 1. 四维动态加权「卡顿影响分数」（0–100）
| 维度 | 默认权重 | macOS 采集来源 | Windows 采集来源 | Linux 采集来源 |
| :--- | :---: | :--- | :--- | :--- |
| **CPU 争用** | 45% | `os.cpus()` + `ps` | `os.cpus()` + `Win32_PerfFormattedData_PerfProc_Process` | `/proc/stat` + `/proc/<pid>/stat` |
| **内存与压力** | 30% | `top` 物理足迹 + `vm_stat` + `kern.memorystatus_vm_pressure_level` + `vm.swapusage` | `WorkingSetPrivate` + `Win32_PageFileUsage` | `/proc/meminfo` + `/proc/<pid>/status` + `/proc/pressure/memory` (PSI) |
| **磁盘 I/O 阻塞** | 15% | `top` Disks 吞吐 + `ps` `U` 状态 | `IOReadBytesPersec` + `IOWriteBytesPersec` | `/proc/<pid>/io` (`read_bytes`/`write_bytes`) + `D` 状态 |
| **唤醒与线程开销** | 10% | `top` `IDLEW` 空闲唤醒增量 + `TH` 线程数 | `PageFaultsPersec` + `ThreadCount` | `voluntary/nonvoluntary_ctxt_switches` + `Threads` |

- **非线性指数归一化**：各维度通过 $S_i = 100 \cdot (1 - e^{-x/k})$ 映射到 `0–100`，避免单一极端值压扁量程。
- **系统内存压力感知**：内存充裕时乘以 `0.70` 降低误报；当系统内存压力达到警告/危急或 Swap 攀升时动态放大至 `1.35× ~ 1.70×`。
- **加权均值 + 短板放大**：
  $$\text{ImpactScore} = 0.65 \times \sum w_i S_i + 0.35 \times \max_i(S_i)$$
  防止单维度极端卡顿（如 CPU 400% 但内存极小）被加权平均稀释。
- **多种预设与实时自定义**：内置 **智能自适应 / 均衡模式 / CPU 敏感 / 内存紧张 / 磁盘密集 / 自定义滑块**。

### 2. 历史滑动窗口平滑（告别瞬时抖动误报）
- 主进程自动保留最近 **3 分钟**原始采样环形缓冲，支持在 **`实时` / `15秒` / `30秒`（默认）/ `1分钟` / `3分钟`** 之间无等待即时切换。
- **CPU / 磁盘 I/O / 唤醒**：采用 **75% 指数时间衰减均值 + 25% P90 高分位**，既过滤单帧瞬时毛刺，又保留持续高负载与周期性微卡顿。
- **内存与内存压力**：采用时间衰减均值平滑计算，并在右侧详情面板同时展示**窗口平滑值**与**当前瞬时值**。

### 3. 多级进程树 & 子树聚合
- 基于 `ppid` 构建完整多级父子进程树，带清晰的树形连接线、展开/折叠与子进程数量徽章（`+N`）。
- 每个父进程同时计算 **仅当前进程** 与 **整棵子树汇总（自身 + 所有子孙进程）**，精准识破浏览器 / Electron / IDE 等「主进程很轻、子进程吃满资源」的多进程家族。
- macOS 下通过读取并缓存 `.app/Contents/Info.plist` 的 `CFBundleDisplayName` / `CFBundleName` 展示真实应用名称（避免 Electron 类应用全部显示为 `Electron`）。
- 支持展平顶层系统根（macOS `launchd` / Linux `systemd` / Windows `System`），搜索时自动保留并展开祖先路径。

### 4. 系统原生孤儿进程识别 & 一键批量清理
- **无硬编码进程名列表**，基于操作系统原生服务托管信号判定孤儿进程：
  - **macOS**：并发读取 `launchctl list` 托管 PID 表；当前用户进程挂载在 `PID 1` (`launchd`) 下但不在 `launchctl` 托管表中（且非 `.xpc`/`.appex` 扩展）即判定为被收养的孤儿进程。
  - **Linux**：检查 `/proc/<pid>/cgroup`，识别挂载在 `PID 1` 下但不属于 systemd `.service` 单元的孤立用户进程。
  - **Windows**：检测 `ppid > 1` 且父 PID 已不在内核活跃进程表中的孤立进程。
- 支持一键筛选 **`孤儿 (N)`**，并提供 **「一键清理孤儿」** 弹窗（可自由勾选、展示预计释放内存与 CPU、支持正常 `SIGTERM` 与强制 `SIGKILL` 清理）。

### 5. 状态栏快捷操作面板 & 安全重启应用
- 原生 Retina 状态栏/托盘图标实时显示设备卡顿指数，左键点击弹出悬浮快捷操作面板，展示影响最严重的 **Top 5 / 6 / 8 / 10** 应用。
- 主窗口详情面板与状态栏快捷面板均支持 **定位进程、正常退出、强制结束、重启应用（正常重启 / 强制重启）**：
  - macOS `.app` 应用等待旧进程安全退出后，通过 `/usr/bin/open` 交由 LaunchServices 干净拉起新实例。
  - Windows / Linux 及独立进程以 `detached` 模式重新启动，自动保护关键系统进程与监控程序自身。

### 6. 权限自检与授权引导
- 启动时与手动点击 **「权限引导」** 时自动探测当前平台的真实权限状态（基础采集、深度指标、macOS 完全磁盘访问、管理员控制权限）。
- macOS 提供一键直达 **「完全磁盘访问权限」**、**「隐私与安全性」** 与 **「登录项」** 的系统设置跳转按钮，操作受限时联动提示引导。

---

## 快速开始

环境要求：**Node.js 20+**。

```bash
# 克隆仓库
git clone git@github.com:holyball/ProcessWatcher.git
cd ProcessWatcher

# 安装依赖
npm install

# 生产构建并启动桌面应用
npm start

# 开发模式（Vite 热更新 + Electron）
npm run dev
```

## 测试、类型检查与打包

```bash
# 运行 Vitest 单元测试
npm test

# TypeScript 类型检查（渲染进程 + Electron 主进程）
npm run typecheck

# 打包各平台安装包（基于 electron-builder）
npm run dist:mac     # macOS (.dmg / .zip)
npm run dist:win     # Windows (.exe NSIS / portable)
npm run dist:linux   # Linux (.AppImage / .deb)
```

## GitHub Actions 自动打包与发布

项目已内置两套 GitHub Actions 工作流：
- **CI 检查**（`.github/workflows/ci.yml`）：推送到 `main` 或 PR 时自动执行类型检查、单元测试与构建。
- **三端自动打包发布**（`.github/workflows/release.yml`）：支持手动点击 **Run workflow** 试跑，或推送 `v*` 标签自动并行构建 **macOS (arm64 / x64)、Windows (x64)、Linux (x64)** 并发布到 GitHub Releases：

```bash
# 方式一：基于当前版本直接打首个发布标签
git tag v1.0.0
git push origin v1.0.0

# 方式二：自动递增版本号并推送标签
npm version patch
git push origin main --tags
```

> 如需在 macOS / Windows 启用正式代码签名，只需在 GitHub 仓库 `Settings → Secrets and variables → Actions` 中添加 `CSC_LINK` 与 `CSC_KEY_PASSWORD` 即可自动生效。

## 项目结构

```text
src/
├── shared/                   # 主进程、渲染进程与单测共享的核心逻辑
│   ├── types.ts              # 统一跨平台数据模型
│   ├── scoring.ts            # 四维动态加权卡顿评分引擎
│   ├── historyAggregator.ts  # 滑动时间窗口平滑与 P90 融合聚合器
│   ├── processTree.ts        # 多级进程树构建、子树聚合与诊断生成
│   ├── orphan.ts             # 系统原生孤儿进程检测逻辑
│   └── format.ts             # 字节/速率/CPU 格式化工具
├── main/                     # Electron 主进程
│   ├── index.ts              # 窗口管理、Retina 托盘、悬浮快捷面板与 IPC
│   ├── processControl.ts     # 跨平台安全重启与批量孤儿清理
│   ├── permissions.ts        # 跨平台真实权限探测与系统设置跳转
│   └── collectors/           # OS 采集适配器 (darwin.ts / win32.ts / linux.ts)
├── preload/                  # 安全 contextBridge 桥接层
└── renderer/                 # React + Tailwind 前端界面
    ├── App.tsx               # 主监控窗口
    ├── TrayPopoverApp.tsx    # 状态栏快捷操作面板
    └── components/           # 仪表盘、进程树、诊断详情、设置/清理/权限弹窗
tests/
└── core.test.ts              # Vitest 单元测试
```

## License

[MIT](./LICENSE)
