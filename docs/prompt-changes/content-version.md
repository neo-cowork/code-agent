## Summary

13 单同时撞到版本历史与最新评测报告。构建和评测统一使用提示词输入散列生成版本。模型可见改动在 docs/prompt-changes 下各写一份新说明。旧历史归档，原报告仍可从 Git 历史查阅。

mini 跑 npm run eval:prompt-gate，提交 docs/eval/prompt-receipts 内相应输入和评测代码的小回执。CI 在候选合并树验证匹配的回执并按 SHA 上传，发布流程也从已验证的回执导出兼容文件。旧回执缺失或不匹配就重跑，不选时间最新的文件。合并后的提示词组合有变化需重新评测。无新增凭据。未打包源码的版本显示 sys-source，正式 host 在构建时注入版本。

## Test plan

mini 上跑 npm run typecheck、四组提示词门测试 30/30、真实 eval:prompt-gate（扫描 5 组、回放 1 项、实测 7 项）和 --export-current。运行版本 sys-88d68629c75ffc1c。

## 测试证据

- [x] static-contract
- [x] hermetic-protocol
- [x] fault-injection
- [x] real-runtime

## 反向变异

相同源树副本先通过门。只在副本的 scripts/prompt-stale-scan.ts 增加一行注释，保留旧回执，重跑检查得到红行。

    Prompt gate evidence gate failed:
    - missing evidence file: docs/eval/prompt-receipts/5f5d428312cfcfd3c894298893dcfb89aee09fc2499b3632af7d22a499a83cbc.json

原树复核通过，另有测试覆盖把旧回执复制到新路径必须失败。


## ship 回执
✓ gates:fast passed required local preflight. schema=2 head=22617bb8adc76af0f82050d1bb73fd23b5709e83 base=5138aea6aca3a8d41ab8b41cd08a0d29295fdb32 receipt=cc6515b9-df9e-45fe-b699-66bbfc6e8def

## 初审修正

评测中心单独构建 host 时也注入版本，CLI 对比的生产臂名称、系统提示词差异和运行戳使用同一来源。Web 与评测插件两个真实产物均查到 sys-88d68629c75ffc1c。三组相关测试 22 项通过。回执键补入实际评测入口、回放入口和冒烟用例，重新运行三步生成当前回执。允许在分支上继续更新新说明，主线已有说明不满足新增要求。
