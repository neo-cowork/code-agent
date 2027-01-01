# N-QA26-02-EXCEL-BLIND

Excel 题库中的盲测题面去除当前工作簿的答案、可直接照填的公式和随数据或日期变化的输出示例。任务目标、数据范围、题号及其私档配对沿用原定义。SKU 题说明如何在输入表内按编码查找单位，以保留原来的容量映射。原例题收录在 [Excel 示例练习](../../benchmarks/excel-benchmark/training-examples.md)。

59196 离线回归从实际题库 loader 获取题面。两种盲测模式都使用同一题号，每种模式将同一指令分别发给三个独立的本地测试模型实例。模型目录初始只有一份工作簿，目标区已清空，提交文件名为 `result.xlsx`。结果模式接受直接填写，公式模式要求目标区每格使用随输入重算的 Excel 公式。

离线回归通过锁定版本的 Node 公式引擎计算工作簿。

```sh
npx vitest run tests/unit/testing/excel59196.test.ts
```

## Rework r1 (2026-12-26)

题库原先固定复制第 1 份原表，模型打开文件即可看到 H3 的已填值。现在 `excel-bench-59196` 的 `excel-59196-blind` setup 让 TestRunner 依次载入三份输入，清空 Sheet1!H3:H5，再将副本写入各自的空目录。模型看到的文件名始终为 `test-59196.xlsx`。题号、配对和训练示例不变。

常规请求沿用 YAML 的求解说明，追加与离线判题一致的提交要求。默认模式追加「H3:H5 可以填写计算结果。将完成的工作簿另存为 result.xlsx。」。Excel 入口指定 `--formulas` 时追加「H3:H5 每格必须使用能随输入重算的 Excel 公式。将完成的工作簿另存为 result.xlsx。」。同一模式的三次请求使用完全相同的文本。

`tests/unit/testing/excel59196.runner.test.ts` 通过真实题库加载和 TestRunner.runAll，在本地适配器的 sendMessage 入口检查请求、文件清单和单元格。

## 三个入口的盲测请求

自动测试钩子和通用实测脚本此前在发出第一条请求前就因缺少隔离工厂退出。现在这两个入口与 Excel 专用脚本共用 `createStandaloneTestRunner`，每份输入都交给新目录中的独立适配器。三个入口沿用原题面和结果模式，专用脚本保留 `--formulas`。入口回归见 `tests/unit/testing/autoTestHook.excel59196.test.ts`。
