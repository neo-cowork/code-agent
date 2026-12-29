# 维护核心用户路径地图

每个流程只维护一个 `flows/Fxx.json`。文件名和 `id` 必须一致。生成器按 ID 排序，用 `index` 生成索引行，用 `title` 和 `card` 生成流程卡。`card.proof` 可省略，多行列表的写法见 F15。

新增流程时，在 `touched-paths.json` 里关联改动路径，并在 `scripts/e2e-core/flows.ts` 里核对跑批归属和对应测试。路径表保留原有顺序。前言在 `header.md`，评分标准和取舍记录在 `footer.md`。

在仓库根目录运行以下命令，连同源文件一起提交生成的 `docs/e2e/feature-map.md`。

```sh
node scripts/ci/e2e-feature-map-gen.mjs --write
node scripts/ci/e2e-feature-map-gen.mjs --check
```

合并时如生成的 Markdown 有冲突，先合并源文件，再运行上述命令并暂存生成结果。手改生成文件会在下次生成时丢失。
