# ADR-101：Windows 原生沙盒、Linux 严格档对等与可选容器/MicroVM 运行时

- 状态：**已接受**（2027-01-02 拍板：D1=B, D2=B, D3=B, D4=A, D5=B, D6=A，全按推荐）
- 单号：`N-WIN-SANDBOX-CONTAINER-ADR`（只定合同，不改执行代码）
- 基线：`origin/main@3553dabe`
- 相关：[ADR-066](./ADR-066-egress-domain-allowlist-and-secret-sentinel.md)（出网白名单与凭据哨兵，待拍板）、[ADR-076](./ADR-076-sandbox-tool-layer.md)（文件工具层沙盒写边界，待拍板）、[ADR-081](./ADR-081-execution-environment.md)（执行环境一等对象，已接受）、[ADR-087](./ADR-087-cloud-run-ledger.md)（云端 run 账本，已接受）、ADR-095（PTC 脚本运行时生产化，Wave 1A PR #5589 已接受）

## 决策记录（2027-01-02 拍板）

- **D1 = B（按推荐）**：Windows Tier-1 先灰度环境变量 opt-in 跑一版，验证通过后转默认启用。
- **D2 = B（按推荐）**：默认 Restricted Token + Job Object + 目录 ACL 写围栏，`allowNetwork=false` 或 `confined` 时升 AppContainer。
- **D3 = B（按推荐）**：本机可选容器后端自动按优先级探测 Docker / Podman / OrbStack / Colima。
- **D4 = A（按推荐）**：云端 Worker 强隔离底座近期落地 Docker + gVisor (`runsc`)，预留 Firecracker / Kata 接口。
- **D5 = B（按推荐）**：macOS Seatbelt 读隔离 v2 仅对 `confined` / 无人值守档收紧，交互档维持黑名单。
- **D6 = A（按推荐）**：PTC `processKernel.ts` 在 Windows 上须等 Windows Tier-1 探针通过后再放开 `run_script`，维持 fail-closed 红线。

---

## 1. 背景与现状锚点

Agent Neo 在 macOS 上已具备较完整的 Seatbelt OS 沙盒与 `confined` 严格档，但在 **Windows 平台、Linux 严格档对等、以及不可信脚本/云端多租户容器隔离** 三个维度落后 2026–2027 同类产品（Manus 2.0 独立沙箱容器、Claude Cowork 隔离 VM、Codex Cloud 容器执行）至少 1 个代际。

以下现状均已在 `origin/main@3553dabe` 源码中逐行核实：

| # | 现状事实 | 代码锚点 |
|---|---|---|
| 1 | `SandboxManager.detectPlatform()` 仅识别 `linux` / `darwin`，Windows 直接返回 `'unsupported'`，`isAvailable()` 恒为 `false` | `src/host/sandbox/manager.ts:196-201`、`:236-245` |
| 2 | 非 `strictRequired` 场景下，当 `sandboxAvailable === false` 时 `osSandboxPolicy` 走 `DEGRADED_UNAVAILABLE` 裸跑降级；Windows 用户在 `auto` / `acceptEdits` / `bypassPermissions` 等档位实质无 OS 写围栏 | `src/host/sandbox/osSandboxPolicy.ts:182-192` |
| 3 | `isOsWriteFenceAvailable()` 直接委托 `manager.isAvailable() && manager.isEnabled()`，Windows 恒为 `false`，导致项目内写命令无法走 skip-confirm 围栏、只能频繁弹审批或无围栏执行 | `src/host/sandbox/writeFence.ts:260-269` |
| 4 | PTC / 动态脚本运行时 `processKernel.ts` 在开启 OS 沙盒时直接拒绝 `darwin`/`linux` 以外平台，Windows 上 `run_script` 无法在沙盒下运行 | `src/host/agent/scriptRuntime/processKernel.ts:87-89` |
| 5 | Linux `Bubblewrap` 缺少 `confined` 严格档，且 `supportsNewFileWriteGrant()` 仅在 `darwin` 为 `true`（`bwrap` 只能 bind 已存在文件） | `src/host/sandbox/manager.ts:118-120`、`:258-260` |
| 6 | macOS Seatbelt 使用 `(allow default)` + 敏感路径黑名单拒绝读，再收紧写与网络；未对不可信代码提供文件系统/进程命名空间级根隔离 | `src/host/sandbox/seatbelt.ts:162-185` |
| 7 | `src/host/sandbox/` 下尚无 OCI 容器（Docker/Podman）或 MicroVM（Firecracker/gVisor/Kata）适配器；云端执行体（ADR-081/087）若直接共享宿主机进程边界，难以隔离不受信任的 Python/Node/构建脚本与多租户资源 | `src/host/sandbox/manager.ts:173-182` |

---

## 2. 目标与架构图

目标是在**不破坏 Neo 本地优先、非程序员零配置开箱即用**定位的前提下，建立分层隔离体系：

1. **三平台本机 OS 沙盒闭环**：补齐 Windows 原生 OS 沙盒（摆脱 `'unsupported'` 裸跑），补齐 Linux `bwrap` 的 `confined` 档与新文件写授权对等。
2. **可选强隔离运行时（Container / MicroVM）**：为高风险场景（不可信三方脚本/依赖安装、PTC 生产脚本、全栈应用构建预览、以及 ADR-081/087 云端 worker）提供统一的 `IsolationBackend` 契约——本机按需启用 OCI 容器，云端强制 MicroVM/gVisor 强隔离。
3. **不放松任何既有红线**：`getShellSafetyMode()` 全平台维持 `strict` 默认（`AGENTS.md` §5.3）；`OS_SANDBOX_ENABLED=false` 仍仅作显式紧急刹车；审批边界与 `ADR-076` 工具层写围栏只收紧不放宽。

```mermaid
flowchart TD
  Caller["ToolExecutor / Bash / ScriptRuntime / CloudWorker"] --> Policy["OsSandboxPolicy + WriteFence (ADR-076)"]
  Policy --> Router["IsolationBackendRouter"]
  Router -->|"macOS 本机默认"| Seatbelt["Seatbelt (darwin, confined + read-deny v2)"]
  Router -->|"Linux 本机默认"| Bwrap["Bubblewrap (linux, confined 对等 + pre-touch 授权)"]
  Router -->|"Windows 本机 Tier-1"| WinNative["Windows Native Sandbox (Restricted Token + Job Object + AppContainer)"]
  Router -->|"本机高风险可选 / 全栈预览"| LocalOci["OCI Container Backend (Docker / Podman / WSL2)"]
  Router -->|"云端 Worker 强制 (ADR-081/087)"| CloudVm["Cloud MicroVM / gVisor Backend (per-run rootfs + egress proxy ADR-066)"]
```

---

## 3. 方案对比

### 3.1 Windows 本机 OS 沙盒方案

| 维度 | 方案 A：原生 Windows Helper（Restricted Token + Job Object + AppContainer） | 方案 B：强制要求 Windows 用户安装 WSL2 / Docker Desktop | 方案 C（推荐）：双层渐进——Tier-1 原生 Helper + Tier-2 可选容器/WSL2 |
|---|---|---|---|
| 非程序员开箱体验 | 无需额外安装，随安装包自带 Rust helper | 极差（普通办公用户无 WSL2/Hyper-V 权限） | 开箱即有 Tier-1 沙盒；进阶/企业用户可选启 Tier-2 |
| 文件写围栏能力 | AppContainer ACL + 工具层写围栏（ADR-076）可拦截工作区外写入与敏感目录读取 | 完整 Linux namespace | Tier-1 覆盖日常办公与 `isOsWriteFenceAvailable()`；Tier-2 覆盖不可信代码构建 |
| 进程/资源回收 | Job Object `KILL_ON_JOB_CLOSE` 杜绝孤儿进程，胜过单纯 `taskkill` | 依赖 WSL2 VM 生命周期 | Job Object 保证本机进程树干净回收 |
| 网络隔离 | AppContainer 无 `internetClient` capability 即可阻断出网 | 完整 netns | 与 `allowNetwork: false` 语义一致 |
| 工程复杂度 | 中（`src-tauri` 侧 Rust helper 约 400–600 行 + Node 桥接） | 低（但产品不可接受） | 中，且与 `SandboxManager` 抽象天然契合 |

**推荐理由**：Agent Neo 的目标用户是非程序员（`AGENTS.md` §1），绝不能要求 Windows 用户安装 Docker Desktop 才能获得基本安全围栏。采用 **方案 C**：Tier-1 原生 Windows Helper（Rust 实现，优先 Restricted Token + Job Object + Low Integrity / AppContainer）让 Windows 退出 `'unsupported'`，同时保留 Tier-2 可选容器后端。

### 3.2 强隔离容器 / MicroVM 运行时方案

| 维度 | 方案 A：仅保留进程级 OS 沙盒（Seatbelt/bwrap/WinNative） | 方案 B：本机强制所有命令进 Docker | 方案 C（推荐）：统一 `IsolationBackend` 接口——本机进程沙盒默认 + 容器按需，云端强制 MicroVM/gVisor |
|---|---|---|---|
| 启动延迟 | 10–50ms | 500ms–3s（破坏日常文件操作体验） | 本机命令保持 <50ms；不可信构建/PTC/全栈预览按需复用 warm 容器 |
| 云端多租户安全 | 不达标（共享内核/宿主机文件系统风险高） | 宿主机 Docker socket 权限过宽 | 云端 worker 强制 MicroVM（Firecracker / Kata）或 gVisor + ADR-066 出网代理 |
| 与 ADR-081/087 衔接 | 无法支撑云端不可信工作区隔离 | 本地离线体验被破坏 | `TurnEnvironmentSelection` 显式携带隔离档位，云端 run 结束即按保留期销毁 |

**推荐理由**：选 **方案 C**。本机日常办公保持毫秒级进程沙盒；高风险/多租户场景走 `IsolationBackend` 容器/MicroVM 适配层，与 ADR-081/087 的 `environmentId` 与工作区生命周期对齐。

---

## 4. 核心不变量与合同设计

### 4.1 `IsolationBackend` 统一抽象

在 `src/host/sandbox/` 引入后端接口（不破坏既有 `SandboxManager` 外部调用方）：

```ts
export type SandboxPlatform = 'darwin' | 'linux' | 'win32' | 'container' | 'unsupported';

export interface IsolationCapabilities {
  readonly writeFence: boolean;
  readonly networkIsolation: boolean;
  readonly confinedMode: boolean;
  readonly newFileWriteGrant: boolean;
  readonly processTreeKill: boolean;
  readonly readDenySensitivePaths: boolean;
}
```

### 4.2 五条安全不变量

1. **Fail-Closed 不降级**：`strictRequired === true`（包括无人值守、云端执行、PTC 脚本）下若目标后端不可用，必须返回稳定拒绝码 `SANDBOX_UNAVAILABLE`，严禁静默裸跑。
2. **Linux `bwrap` `confined` 对等**：
   - `confined: true` 时强制 `--unshare-net`（除非 `allowNetwork: true` 且经出网代理）、`--unshare-pid`、`--die-with-parent`、`--ro-bind / /`，仅对 `readWriteRoots` 做 `--bind`，对 `deniedReadRoots` 与敏感路径做 `--tmpfs` 遮蔽。
   - `supportsNewFileWriteGrant()`：对尚不存在的目标文件，先在宿主校验父目录 containment + 无符号链接穿越（复用 `ADR-076` `resolveToolWriteTarget`），原子创建 `0o600` 占位文件后再 `--bind` 进 `bwrap`，失败/未写入时回滚清理。
3. **Windows Tier-1 合同**：
   - 通过独立原生 helper（`neo-win-sandbox.exe`）启动子进程：强制绑定 `Job Object`（`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` + 内存/进程数上限）、降权 Token（移除高权限 SID 与 `SeDebugPrivilege`）、目录 ACL 仅授予 `readWriteRoots` 写权限；当 `allowNetwork === false` 时通过 AppContainer（无 `internetClient` / `privateNetworkClientServer`）阻断网络。
   - 在 `win32` 上，`isOsWriteFenceAvailable()` 仅当 `neo-win-sandbox.exe` 探针通过且 `verifySelfTest()` 成功才返回 `true`；探针失败时明确回退为 `ask`（不放行 skip-confirm），绝不假报可用。
4. **工具层与 OS 层双保险**：Windows/Linux/macOS 全部继续执行 `ADR-076` 工具层 `resolveToolWriteTarget` 检查，保证 Node 进程内文件工具与子进程 Shell 共享同一套 `readWriteRoots` / `deniedReadRoots` / `sensitivePaths` 真源。
5. **云端 Worker 强隔离与出网哨兵联动**：云端执行体（ADR-081/087）必须运行在 per-run 临时 rootfs（容器/MicroVM）内，挂载只读凭证占位并经 `ADR-066` 宿主出网代理转发，禁止云端容器直连元数据服务（`169.254.169.254` 等）或宿主机内网。

---

## 5. 待拍板决策（Decision Needed）

| 编号 | 决策点 | 选项 | 推荐 | 影响面 |
|---|---|---|---|---|
| D1 | Windows Tier-1 默认启用策略 | A：探针通过默认启用，探针失败回退 `ask`（非裸跑 skip-confirm）；B：灰度环境变量 opt-in 先跑一版 | **B 先灰度一版 → 验证通过转 A** | 避免 Windows 域控/杀软误杀导致首版大面积不可用 |
| D2 | Windows AppContainer 对常用 CLI（git/node/python）兼容边界 | A：全命令走 AppContainer；B：默认 Restricted Token + Job Object + 目录 ACL 写围栏，`allowNetwork=false` 或 `confined` 时升 AppContainer | **B** | AppContainer 对全局 PATH/注册表读限制极严，B 平衡兼容性与隔离度 |
| D3 | 本机可选容器后端默认探测引擎 | A：仅 Docker；B：自动探测 Docker / Podman / OrbStack / Colima（按优先级） | **B** | 降低桌面用户授权与许可门槛 |
| D4 | 云端 Worker 强隔离底座选型（部署侧） | A：Docker + gVisor (`runsc`)；B：Firecracker MicroVM；C：Kata Containers | **A 近期落地，预留 B/C 接口** | gVisor 与现有 Linux 容器镜像 100% 兼容、冷启动快 |
| D5 | macOS Seatbelt 读隔离 v2 时机 | A：本波次顺带收紧非工作区读（可能触发 dyld/工具链回归）；B：仅对 `confined` / 无人值守档收紧，交互档维持黑名单 | **B** | 规避 `seatbelt.ts:151-154` 已实测的 `/bin/sh` SIGABRT 风险 |
| D6 | PTC `processKernel.ts` 在 Windows 上的前置要求 | A：等 Windows Tier-1 探针通过后再放开 `run_script`；B：允许仅靠 Node `--permission` 运行 | **A（严格遵守不放宽默认）** | 维持 `processKernel.ts:87-89` fail-closed 红线 |

---

## 6. 施工刀切分（Wave 3B，待本 ADR 拍板后派单）

| 单号 | 内容 | 推荐施工方（黄金分工） | 依赖 |
|---|---|---|---|
| `N-WIN-SANDBOX-1` | 抽象 `IsolationBackend` 接口与 `IsolationCapabilities`，补齐 Linux `bwrap` 的 `confined` 档与 `newFileWriteGrant`（含完整单测 + Linux 实机 `bwrap` 测试） | **云端 Linux 沙箱** | 本 ADR 拍板 |
| `N-WIN-SANDBOX-2` | 实现 Windows 原生沙盒 helper（`src-tauri` 侧 Rust crate：Job Object + Restricted Token + AppContainer + 自检探针）与 `src/host/sandbox/windowsSandbox.ts` | **本机 / Windows 实机** | `N-WIN-SANDBOX-1` |
| `N-WIN-SANDBOX-3` | 接入 `SandboxManager` / `writeFence.ts` / `processKernel.ts` 的 `win32` 适配与 Windows 灰度开关 | **云端编码 + Windows 实机验收** | `N-WIN-SANDBOX-2` |
| `N-WIN-SANDBOX-4` | 实现本机可选 OCI 容器后端（`src/host/sandbox/containerBackend.ts`：Docker/Podman 探测、warm pool、workspace bind、ro/rw/net 隔离、超时回收） | **云端 Linux 沙箱** | `N-WIN-SANDBOX-1` |
| `N-WIN-SANDBOX-5` | 云端 Worker 强隔离接入（对接 ADR-081/087 执行体 + ADR-066 出网代理 + gVisor 镜像与安全逃逸红线测试） | **本机 + 部署侧集群** | `N-WIN-SANDBOX-4`、ADR-066、ADR-081 |

---

## 7. 风险与回滚

- **杀软误报风险**：Windows 原生 helper 涉及 Token 降权与 Job Object API，需走正式代码签名（与 `src-tauri` 发布签名一致），未签名开发版仅在灰度开关下启用。
- **Linux 容器/CI 嵌套限制**：部分云容器内无 `CAP_SYS_ADMIN` 导致 `bwrap` 不可用；测试需明确区分 `bwrap` 可用与不可用两套断言，禁止因环境缺失把断言改弱（`AGENTS.md` §5.5）。
- **回滚**：每把刀均独立开关受控，Windows 沙盒异常时仅需关闭灰度开关即回退至现有「需审批（`ask`）」路径，不引入裸跑放行。
