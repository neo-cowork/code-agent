# N-QA26-02-EXCEL-BLIND

Excel 题库中的盲测题面去除当前工作簿的答案、可直接照填的公式和随数据或日期变化的输出示例。任务目标、数据范围、题号及其私档配对沿用原定义。SKU 题说明如何在输入表内按编码查找单位，以保留原来的容量映射。原例题收录在 [Excel 示例练习](../../benchmarks/excel-benchmark/training-examples.md)。

59196 离线回归从实际题库 loader 获取题面。两种盲测模式都使用同一题号，每种模式将同一指令分别发给三个独立的本地测试模型实例。模型目录初始只有一份工作簿，目标区已清空，提交文件名为 `result.xlsx`。结果模式接受直接填写，公式模式要求目标区每格使用随输入重算的 Excel 公式。

离线回归通过锁定版本的 Node 公式引擎计算工作簿。

```sh
npx vitest run tests/unit/testing/excel59196.test.ts
```
