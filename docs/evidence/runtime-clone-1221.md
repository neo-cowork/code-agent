# macOS 工作树运行时写时复制

每次初始化都会复制可写的构建输入。macOS 使用系统 cp -cR，支持 clonefile 的同卷文件共享初始数据块，写入时分离。跨卷或文件系统不支持时由系统 cp 回退普通复制。其他平台仍走 cp -R。保留目标已存在时跳过、软链拆除及复制失败退出行为。

## 实测

在 mini 的 APFS 同卷临时目录连续复制五份约 117 MiB 的 bundled-node。普通复制耗时 1.59 秒，空闲量减少约 585.5 MiB。写时复制耗时 0.03 秒，空闲量减少约 0.1 MiB。两组都改写第一份副本并核实源文件和第二份首字节不变。数据来自共享机器上的一次对照，后续重建仍会分配新块。

## 反向变异

在原始普通复制实现上先运行新增回归，1 failed，8 passed。
AssertionError: expected '+ set -euo pipefail\n+++ dirname /Use…' to contain '/bin/cp -cR'
改用写时复制后运行 tests/scripts/worktreeBootstrap.test.ts 及 tests/scripts/swiftHelperRebuild.test.ts，两文件 11 项通过，0 失败、0 跳过。

证据档位：fault-injection + real-runtime
