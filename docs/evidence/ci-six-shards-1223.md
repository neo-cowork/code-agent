# Swarm CI 单元和渲染测试切为六片

## Summary
最近五个成功合并组中，原四片最长执行时间分别约 19.9、15.8、21.0、16.0、20.2 分钟（Actions 51154232967、51159791260、51161347942、51175333363、51163518055）。更新原生 Vitest 矩阵和分母，保留原目录、平台分流、排除清单、35 分钟上限、单次重试、失败记录、独立失败及最终依赖。多出两个 runner 的安装和排队成本，实际收益看合并组总耗时。

## Test plan
npm run typecheck 通过。vitest run tests/scripts/swarmCiTestSelection.test.ts tests/scripts/vitestWithFlakeLedger.test.ts 两文件 15 项通过，0 失败、0 跳过。PR 和 merge_group 均须完成所有原有检查。

## 反向变异
保留四片工作流，只更新契约测试，目标用例失败。
AssertionError: expected [ 1, 2, 3, 4 ] to deeply equal [ 1, 2, 3, 4, 5, 6 ]

## 测试证据
**证据档位**

- [x] static-contract
- [x] hermetic-protocol
- [x] fault-injection
- [ ] real-runtime
