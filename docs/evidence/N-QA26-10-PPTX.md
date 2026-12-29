# N-QA26-10-PPTX — Open canvas decks and verify slide-to-image order after a saved reorder

机械验证，目标 PR 审查。以下每项共用基线 origin/main a14e79c39f262bbb8b60fb77bfc3f436e6c6039b，被测代码提交 7ad966867e8181eb0bb299c194d4087b11193778，后续仅提交本记录。Linux / code-agent 0.35.0 / Node v24.22.3 / Vitest 5.1.2 / pptxgenjs 4.0.1。运行 ID 取本次 mktemp 目录名 tmp.pVPtJHRVKY。原始日志位于临时目录 /tmp/nqa26/，下文按文件名和原行号引用并保留摘录。T 指 tests/integration/designCanvasPptx.test.tsx。

## 验收条件对照

### db7d45e04a385e6f [①] test

“沿用红蓝两图的 imagesToPptx 测试，导出后解析 OOXML 关系并实际打开。再测画布重排后重开。”

> ① Reuse the two 8×6 opaque PNGs generated with sharp, red.png (255,0,0) and blue.png (0,0,255). Export [red, blue] through imagesToPptx as direct.pptx. Parse its OOXML and actually open it. Also export the same two canvas nodes as before.pptx. Use distinct IDs and PNG data URLs. Keep red left of blue and place a discarded green sentinel between them in the node array (same PNG recipe with RGB 0,255,0).
> - Reorder in the store by removing and re-adding the same red node last without changing its identity or XY. Save to the isolated run via toDoc and saveCanvasDoc, clear in-memory state, loadCanvasDoc into loadDoc, check visible [blue, red] IDs and the persisted discarded flag and remount the hook. Export after.pptx. Parse and open both canvas outputs using the local commands below.

通过。T:140–175 复用 tests/unit/services/design/pptxExport.test.ts:11–30 的四通道 alpha=1 配方。red then blue 的独立输入和期望为红蓝，实际一致（green:4–5）。exports visible nodes before and after a saved reorder（T:207–287）用文件名作 ID，三个 PNG data URL 按红绿蓝排列，x=0/10/20，y=20。实际调用 useDesignCanvasExports().exportCanvasPptx，通过 WORKSPACE 原样交给 handleExportCanvasPptx。os.homedir 指向新临时根，断言真实路径父目录等于根下 Downloads。删除红节点再原样加入，toDoc → saveCanvasDoc → 清空 → loadCanvasDoc → loadDoc，复挂 hook。期望及实测重开后绿仍淘汰、蓝红可见，坐标保持，导出红蓝变蓝红（green:10–16，open:1–3）。

### 9bf379b0b4e81671 [②] runtime

“两张幻灯片各包含正确图片，顺序、比例、资源引用一致。按当前全幅图片实现验收。”

> ② Each deck must contain exactly two slides with one correct full-slide picture each. Compare relationship-resolved PNG bytes and decoded dimensions to the independent inputs in expected order. Assert consistent 16:9 slide and full-frame extent, zero origin and no cropping. Record source and display ratios separately. Check both rendered page centers and near-corners for the expected dominant color, reversed only after reopen.

通过。checkDeck（T:24–137）从 _rels/.rels 的 officeDocument 进入 presentation，按 sldIdLst 解析各页和页内 embed。校验命名空间、解析错误、关系类型、各关系表内 ID 唯一、内部目标、Content Types、实际部件、每页唯一图片和原始 PNG 字节。期望与实测三份均为两页，源图经 sharp 解码尺寸 8×6（4:3），显示为 12192000×6858000 EMU（16:9），原点 (0,0)，无裁剪。未推断显示保留 4:3。green:4–5,11–12,15–16 逐页列出入口、ID、关系、部件、字节数与范围。pdf:14–18,34–38,54–58 和 pixels:1–6 记录页数与颜色。

### 484bc30e6564d965 [③] runtime

“换序、重复第一页、缺资源和有 PK 文件头的无效包均失败。”

> ③ Against the fixed original expectation, require the same checker to reject four independent corrupt copies for the intended reason. Swap presentation order only, redirect page two to page one's image, remove a referenced part, and use invalid PK-prefixed bytes longer than 1,000 bytes. Keep the first two valid ZIPs and verify intact controls pass. Never rely on archive enumeration, filenames or a reader's repair alone.

通过。T:177–205 每例先以红蓝期望通过完整 direct 对照，独立构造输入，均满足 PK 和长度 >1000，仍以红蓝调用 checkDeck。前两例重打 ZIP，解析到字节断言。

|用例|输入与预期拒绝点|实际|
|---|---|---|
|rejects swap slide IDs|仅交换列表顺序，第一页应为红|通过，第一页字节错 green:6|
|rejects repeat first image|第二页关系指向第一张图，第二页应为蓝|通过，第二页字节错 green:7|
|rejects remove media|删除第二页所引 PNG，应缺部件|通过，准确命中 image-2-1.png green:8|
|rejects fake PK|PK 加 1024 个零字节，应缺 ZIP 中央目录尾|通过，JSZip 拒绝 green:9|

### f6f2c10d8c1582cb [④] test

“建议在PR验证。记录所测版本、输入、逐项通过或失败证据和未跑项，复用 tests/unit/services/design/pptxExport.test.ts#L20。”

> ④ Target change-review validation. Record revision, exact fixtures, ordered slide IDs, resolved parts, extents, media comparisons, actual open commands, page counts and pixels, per-item pass/fail and unrun checks. Preserve the original suite.

本地记录通过。原套件未修改，unit:41–44 两张图的 Buffer/PK/长度、单图 PK、空数组及空 Buffer 抛错均通过。另见 unit:50–54,67 的渲染与持久化回归。CI 未计入。

> ⑤ Expected gain: a reordered canvas cannot silently deliver swapped, duplicated or missing slides under a passing ZIP check.

通过。T:109–137 固定两页且按关系逐页比较。green:6–9,13–16 显示旧检查可放过的坏包已拒绝，重开后按新顺序通过。

> ⑥ Reverse mutation: name the baseline “red then blue”. Back up the writer outside the tree and temporarily iterate over a same-length array filled with its first buffer. Require the second-slide identity assertion to fail. Paste raw red lines under `## 反向变异`, reference them here, restore the backup in finally, verify zero source diff and rerun green.

通过。见下节 red:26–35 与 green:18–21。

## 反向变异

预期失败单列。被测提交临时修改 src/host/services/design/pptxExport.ts:61 为 `for (const image of Array<Buffer>(images.length).fill(images[0]))`。Python TemporaryDirectory 在树外备份，finally 用 copy2 还原并逐字节比对。运行 `npx vitest run --maxWorkers=2 tests/integration/designCanvasPptx.test.tsx` 返回 1。原始 red:16–22,26–35,93–95 如下。四个负例先在完整对照处失败，画布在 before 失败，均因第二页实际仍为红图（red:27,51,71）。

```
 ❯ tests/integration/designCanvasPptx.test.tsx (6 tests | 6 failed) 212ms
   × red then blue 60ms
   × rejects swap slide IDs 16ms
   × rejects repeat first image 16ms
   × rejects remove media 12ms
   × rejects fake PK 24ms
   × exports visible nodes before and after a saved reorder 49ms
 FAIL  tests/integration/designCanvasPptx.test.tsx > red then blue
AssertionError: slide 2 expected blue.png PNG bytes: expected false to be true // Object.is equality

- Expected
+ Received

- true
+ false

 ❯ checkDeck tests/integration/designCanvasPptx.test.tsx:127:100
 Test Files  1 failed (1)
      Tests  6 failed (6)
   Start at  15:25:34
```

恢复后 `git diff --exit-code HEAD -- src/host/services/design/pptxExport.ts` 和 `git diff --exit-code HEAD -- src` 均为 0。恢复运行 green:1–21 如下。

```

 RUN  v5.1.2 /workspace/code-agent

direct.pptx ppt/presentation.xml 256 rId2 ppt/slides/slide1.xml rId1 ppt/media/image-1-1.png red.png 96 bytes equal, 8x6 at 0,0 12192000x6858000
direct.pptx ppt/presentation.xml 257 rId3 ppt/slides/slide2.xml rId1 ppt/media/image-2-1.png blue.png 95 bytes equal, 8x6 at 0,0 12192000x6858000
swap slide IDs rejected: slide 1 expected red.png PNG bytes
repeat first image rejected: slide 2 expected blue.png PNG bytes
remove media rejected: missing part: ppt/media/image-2-1.png
fake PK rejected: end of central directory
before.pptx Downloads/neo-design-1798557946358.pptx
before.pptx ppt/presentation.xml 256 rId2 ppt/slides/slide1.xml rId1 ppt/media/image-1-1.png red.png 96 bytes equal, 8x6 at 0,0 12192000x6858000
before.pptx ppt/presentation.xml 257 rId3 ppt/slides/slide2.xml rId1 ppt/media/image-2-1.png blue.png 95 bytes equal, 8x6 at 0,0 12192000x6858000
reopened green.png,10,20,true blue.png,20,20,false red.png,0,20,false
after.pptx Downloads/neo-design-1798557946405.pptx
after.pptx ppt/presentation.xml 256 rId2 ppt/slides/slide1.xml rId1 ppt/media/image-1-1.png blue.png 95 bytes equal, 8x6 at 0,0 12192000x6858000
after.pptx ppt/presentation.xml 257 rId3 ppt/slides/slide2.xml rId1 ppt/media/image-2-1.png red.png 96 bytes equal, 8x6 at 0,0 12192000x6858000

 Test Files  1 passed (1)
      Tests  6 passed (6)
   Start at  15:25:40
   Duration  6.10s (transform 37%, import 26%, environment 25%, tests 12%)
```

## 实际打开与像素

同一 shell 使用全新绝对目录，LibreOfficeDev 26.8.0.0.alpha0，三个新 PDF 均非空，无修复提示。命令含恢复后测试与 sharp 断言。下列 d 为日志目录 /tmp/nqa26。

```
out=$(mktemp -d) && PPTX_PROOF_DIR="$out" npx vitest run --maxWorkers=2 tests/integration/designCanvasPptx.test.tsx >$d/green 2>&1
echo "$out" >$d/path
cat $d/green
soffice "-env:UserInstallation=file://$out/profile" --headless --convert-to pdf --outdir "$out" "$out/direct.pptx" "$out/before.pptx" "$out/after.pptx" >$d/open 2>&1
cat $d/open
for n in direct before after; do test -s "$out/$n.pdf"; pdfinfo "$out/$n.pdf"; pdftoppm -png -scale-to 640 "$out/$n.pdf" "$out/$n"; done >$d/pdf
grep -E 'Pages:|Page size:' $d/pdf
node --input-type=module - "$out" >$d/pixels <<'JS'
import sharp from 'sharp'
import assert from 'node:assert/strict'
for(const name of ['direct','before','after']) for(const page of [1,2]){
const file=name+'-'+page+'.png'
const {data,info:{width:w,height:h,channels:c}}=await sharp(process.argv[2]+'/'+file).removeAlpha().raw().toBuffer({resolveWithObject:true})
const expected=(name==='after')===(page===2)?'255,0,0':'0,0,255'
const pts=[[w>>1,h>>1],[5,5],[w-6,5],[5,h-6],[w-6,h-6]]
const pixels=pts.map(([x,y])=>data.subarray((y*w+x)*c,(y*w+x)*c+3).join(','))
console.log(file,w,h,...pixels)
for(const pixel of pixels)assert.equal(pixel,expected)
}
JS
cat $d/pixels
```

open:1–3，pdf 按 direct、before、after 顺序摘录，pixels:1–6 每行依次为中心 (320,180)、左上 (5,5)、右上 (634,5)、左下 (5,354)、右下 (634,354)。30/30 与预期 RGB 完全一致。

```
convert /tmp/tmp.pVPtJHRVKY/direct.pptx as a Impress document -> /tmp/tmp.pVPtJHRVKY/direct.pdf using filter : impress_pdf_Export
convert /tmp/tmp.pVPtJHRVKY/before.pptx as a Impress document -> /tmp/tmp.pVPtJHRVKY/before.pdf using filter : impress_pdf_Export
convert /tmp/tmp.pVPtJHRVKY/after.pptx as a Impress document -> /tmp/tmp.pVPtJHRVKY/after.pdf using filter : impress_pdf_Export
Pages:           2
Page size:       960.009 x 540 pts
File size:       9746 bytes
Pages:           2
Page size:       960.009 x 540 pts
File size:       9746 bytes
Pages:           2
Page size:       960.009 x 540 pts
File size:       9746 bytes
direct-1.png 640 360 255,0,0 255,0,0 255,0,0 255,0,0 255,0,0
direct-2.png 640 360 0,0,255 0,0,255 0,0,255 0,0,255 0,0,255
before-1.png 640 360 255,0,0 255,0,0 255,0,0 255,0,0 255,0,0
before-2.png 640 360 0,0,255 0,0,255 0,0,255 0,0,255 0,0,255
after-1.png 640 360 0,0,255 0,0,255 0,0,255 0,0,255 0,0,255
after-2.png 640 360 255,0,0 255,0,0 255,0,0 255,0,0 255,0,0
```

## Acceptance self-check

- [x] 本地通过 12 文件 62 项，失败 0，跳过 0。恢复运行 6 项加独立回归 56 项，重复和变异不计入。命令 `npx vitest run --reporter=verbose tests/unit/services/design tests/renderer/design/designCanvasPersistence.actor.test.ts tests/renderer/components/livePreviewAndCanvasI18n.test.tsx`，目录已含原 PPTX 套件。
- [x] `npm run typecheck`（根配置覆盖 src）、`npx eslint tests/integration/designCanvasPptx.test.tsx`、`node scripts/host-chinese-error-ratchet.mjs`、`node scripts/attention-budget-ratchet.mjs`。static:1–12，type:2–5，unit:41–44,73–75,81。未提高基线。

```
eslint=0
[host-chinese-error-ratchet] 扫描 602 个 host 源文件
[host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
[host-chinese-error-ratchet] 同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0
[host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
host=0
[attention-budget-ratchet] 扫描 22 个命中文件、114 个 injectSystemMessage/injectAdvisoryTailMessage 调用
[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
[attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
attention=0
287 tests/integration/designCanvasPptx.test.tsx

> code-agent@0.35.0 typecheck
> node node_modules/typescript7/bin/tsc --noEmit

typecheck=0
 ✓ tests/unit/services/design/pptxExport.test.ts > imagesToPptx > packs 2 PNGs into a valid PPTX (ZIP magic PK, non-trivial size) 97ms
 ✓ tests/unit/services/design/pptxExport.test.ts > imagesToPptx > packs a single image as well 16ms
 ✓ tests/unit/services/design/pptxExport.test.ts > imagesToPptx > throws a readable error on empty array 3ms
 ✓ tests/unit/services/design/pptxExport.test.ts > imagesToPptx > throws when an image buffer is empty 8ms
 Test Files  11 passed (11)
      Tests  56 passed (56)
   Start at  15:24:41
regression=0
```

- [x] 原 31 条 grep 均命中，恢复后执行并以 -nH 补定位。

```
grep -rF -e 'async function smallPng(' -- 'tests/unit/services/design/pptxExport.test.ts'
grep -rF -e 'const pptx = await imagesToPptx([a, b])' -- 'tests/unit/services/design/pptxExport.test.ts'
grep -rF -e 'expect(pptx.length).toBeGreaterThan(1000)' -- 'tests/unit/services/design/pptxExport.test.ts'
grep -rF -e 'export async function imagesToPptx(' -- 'src/host/services/design/pptxExport.ts'
grep -rF -e 'LAYOUT_WIDE' -- 'src/host/services/design/pptxExport.ts'
grep -rF -e 'slide.addImage({' -- 'src/host/services/design/pptxExport.ts'
grep -rF -e 'sizing: { type:' -- 'src/host/services/design/pptxExport.ts'
grep -rF -e 'for (const image of images)' -- 'src/host/services/design/pptxExport.ts'
grep -rF -e 'loadDoc: (runDir, doc) =>' -- 'src/renderer/components/design/designCanvasStore.ts'
grep -rF -e 'deleteNode: (id) =>' -- 'src/renderer/components/design/designCanvasStore.ts'
grep -rF -e 'addNode: (node, actor' -- 'src/renderer/components/design/designCanvasStore.ts'
grep -rF -e 'toDoc: () => {' -- 'src/renderer/components/design/designCanvasStore.ts'
grep -rF -e 'export async function saveCanvasDoc(' -- 'src/renderer/components/design/designCanvasPersistence.ts'
grep -rF -e 'export async function loadCanvasDoc(' -- 'src/renderer/components/design/designCanvasPersistence.ts'
grep -rF -e 'export function emptyCanvasDoc()' -- 'src/renderer/components/design/designCanvasTypes.ts'
grep -rF -e 'nodes: doc.nodes, camera: doc.camera' -- 'src/renderer/components/design/designCanvasTypes.ts'
grep -rF -e 'export function useDesignCanvasExports(' -- 'src/renderer/components/design/useDesignCanvasExports.ts'
grep -rF -e 'nodes.filter((n) => !n.discarded)' -- 'src/renderer/components/design/useDesignCanvasExports.ts'
grep -rF -e 'for (const node of visibleNodes)' -- 'src/renderer/components/design/useDesignCanvasExports.ts'
grep -rF -e 'await exportCanvasPptx(images,' -- 'src/renderer/components/design/useDesignCanvasExports.ts'
grep -rF -e 'export async function exportCanvasPptx(' -- 'src/renderer/components/design/designFiles.ts'
grep -rF -e 'return await handleExportCanvasPptx(' -- 'src/host/ipc/workspace.ipc.ts'
grep -rF -e 'export async function handleExportCanvasPptx(' -- 'src/host/ipc/workspaceSlidesExport.ts'
grep -rF -e 'const pptx = await imagesToPptx(buffers)' -- 'src/host/ipc/workspaceSlidesExport.ts'
grep -rF -e 'return handleSaveBinaryToDownloads({ fileName: payload.outputName' -- 'src/host/ipc/workspaceSlidesExport.ts'
grep -rF -e 'export async function handleSaveBinaryToDownloads(' -- 'src/host/ipc/workspaceSaveExport.ts'
grep -rF -e 'path.join(os.homedir(),' -- 'src/host/ipc/workspaceSaveExport.ts'
grep -rF -e 'await api.exportCanvasPptx()' -- 'tests/renderer/components/livePreviewAndCanvasI18n.test.tsx'
grep -rF -e 'const doc = await loadCanvasDoc(' -- 'tests/renderer/design/designCanvasPersistence.actor.test.ts'
grep -rF -e '"pptxgenjs": "4.0.1"' -- 'package.json'
grep -rF -e '"jszip":' -- 'package.json'
```

```
tests/unit/services/design/pptxExport.test.ts:11:async function smallPng(color: { r: number; g: number; b: number }): Promise<Buffer> {
tests/unit/services/design/pptxExport.test.ts:24:    const pptx = await imagesToPptx([a, b]);
tests/unit/services/design/pptxExport.test.ts:30:    expect(pptx.length).toBeGreaterThan(1000);
src/host/services/design/pptxExport.ts:50:export async function imagesToPptx(images: Buffer[]): Promise<Buffer> {
src/host/services/design/pptxExport.ts:12://   - 版面用固定 LAYOUT_WIDE（13.33×7.5 英寸，16:9）——干系人 deck 默认 16:9，
src/host/services/design/pptxExport.ts:57:  pptx.layout = 'LAYOUT_WIDE';
src/host/services/design/pptxExport.ts:67:    slide.addImage({
src/host/services/design/pptxExport.ts:73:      sizing: { type: 'contain', w: '100%', h: '100%' },
src/host/services/design/pptxExport.ts:61:  for (const image of images) {
src/renderer/components/design/designCanvasStore.ts:252:  loadDoc: (runDir, doc) =>
src/renderer/components/design/designCanvasStore.ts:361:  deleteNode: (id) => get().deleteNodes([id]),
src/renderer/components/design/designCanvasStore.ts:341:  addNode: (node, actor = 'user') =>
src/renderer/components/design/designCanvasStore.ts:597:  toDoc: () => {
src/renderer/components/design/designCanvasPersistence.ts:72:export async function saveCanvasDoc(runDir: string, doc: DesignCanvasDoc): Promise<boolean> {
src/renderer/components/design/designCanvasPersistence.ts:42:export async function loadCanvasDoc(runDir: string): Promise<DesignCanvasDoc> {
src/renderer/components/design/designCanvasTypes.ts:95:export function emptyCanvasDoc(): DesignCanvasDoc {
src/renderer/components/design/designCanvasTypes.ts:225:  } = { version: CANVAS_DOC_VERSION, nodes: doc.nodes, camera: doc.camera };
src/renderer/components/design/useDesignCanvasExports.ts:9:export function useDesignCanvasExports(): {
src/renderer/components/design/useDesignCanvasExports.ts:22:  const visibleNodes = useMemo(() => nodes.filter((n) => !n.discarded), [nodes]);
src/renderer/components/design/useDesignCanvasExports.ts:88:      for (const node of visibleNodes) {
src/renderer/components/design/useDesignCanvasExports.ts:100:      const result = await exportCanvasPptx(images, canvasPptxExportName(Date.now()));
src/renderer/components/design/designFiles.ts:66:export async function exportCanvasPptx(
src/host/ipc/workspace.ipc.ts:907:    return await handleExportCanvasPptx(
src/host/ipc/workspaceSlidesExport.ts:20:export async function handleExportCanvasPptx(payload: {
src/host/ipc/workspaceSlidesExport.ts:39:  const pptx = await imagesToPptx(buffers);
src/host/ipc/workspaceSlidesExport.ts:40:  return handleSaveBinaryToDownloads({ fileName: payload.outputName, base64: pptx.toString('base64') });
src/host/ipc/workspaceSaveExport.ts:40:export async function handleSaveBinaryToDownloads(
src/host/ipc/workspaceSaveExport.ts:31:  const dir = path.join(os.homedir(), 'Downloads');
src/host/ipc/workspaceSaveExport.ts:44:  const dir = path.join(os.homedir(), 'Downloads');
tests/renderer/components/livePreviewAndCanvasI18n.test.tsx:408:    await act(async () => { await api.exportCanvasPptx(); });
tests/renderer/components/livePreviewAndCanvasI18n.test.tsx:417:    await act(async () => { await api.exportCanvasPptx(); });
tests/renderer/components/livePreviewAndCanvasI18n.test.tsx:426:    await act(async () => { await api.exportCanvasPptx(); });
tests/renderer/design/designCanvasPersistence.actor.test.ts:20:    const doc = await loadCanvasDoc('/tmp/run-external');
package.json:375:    "pptxgenjs": "4.0.1",
package.json:249:    "jszip": "^3.10.1",
```

## 任务书缺什么、我假设了什么

- 全幅几何按当前锁定版本验收。仅替换 workspace 传输和 home，保留真实存档及写入器。PPTX_PROOF_DIR 采用调用者新建的空绝对目录，独占写入。未提交二进制或变异。
- 已恢复的安装失败：首次 npm ci 在 onnxruntime-node 报 getaddrinfo EAI_AGAIN api.nuget.org，按 .agents/environment.json 对根与 vercel-api 使用 --ignore-scripts --replace-registry-host=always 后 npm run rebuild-native:system 成功。公开检查无遗留失败。
- [ ] NOT_RUN gates:fast / private-inputs / mini。仓根仅探测一次，probe:1 为 MISSING。下游须在交付 HEAD 补全门禁。
- [ ] mini 专属 `python3 -I ~/work/fleet-console/mini/bin/mq-focus.py tests/unit/services/design tests/integration/designCanvasPptx.test.tsx tests/unit/services/design/pptxExport.test.ts tests/renderer/design/designCanvasPersistence.actor.test.ts tests/renderer/components/livePreviewAndCanvasI18n.test.tsx` 未跑，云端直接运行上述 Vitest。
- [ ] 最终 HEAD 的 CI/typecheck 与队列 prompt gate 待验，仅按实际 job 认定。无模型可见改动。npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path 返回 docs/eval/prompt-receipts/85e5648e8ad8f0449e06f19ad3756eb00c366e37cd54d89530427b1acf3c33f2.json，未运行 gate 或修改回执。
- 排除项为全仓测试、Playwright（无 UI、renderer 或交互代码变更）、桌面包及样本交付流程。

## PR #5497 合并复验

从 origin/mq/qa26-10-pptx e18f43f65f9e0d72c5ad7eb05128485f2ec9040b 起步，先合并同名远端（Already up to date），再合并 origin/main 08da4f214e87a4f11c653dff66c24c69e8a043c5。自动合并无冲突，无手工取舍。被测双亲提交 a5d70b932f0ffca5b8a4f7db356402567501d24e，后续只追加本文。运行 ID tmp.o35Yae9QE9，原始日志在 /tmp/tmp.o35Yae9QE9，制品目录 /tmp/tmp.M3PekWMEzK。版本同首段。

与原实测 7ad966867e8181eb0bb299c194d4087b11193778 比较，以下命令退出 0 且无输出。①②⑤ 涉及的画布 UI、存取、导出链路，③⑥ 的写入器和检查器，④ 的原套件均未变化。沿用上文逐条原文、输入、命令与运行证据，并用新制品交叉验证。无独立 UI 截图或模型运行要求。

```
git diff --exit-code 7ad966867 HEAD -- src/host/{services/design/pptxExport.ts,ipc/workspace*.ts} src/renderer/components/design tests/integration/designCanvasPptx.test.tsx tests/unit/services/design tests/renderer/design/designCanvasPersistence.actor.test.ts tests/renderer/components/livePreviewAndCanvasI18n.test.tsx
```

### 通过

- db7d45e04a385e6f ① red then blue 与 exports visible nodes before and after a saved reorder 均通过。green:4–5,10–16 的直接导出、重排前、存档重开后分别符合红蓝、红蓝、蓝红，绿图仍丢弃，坐标不变。
- 9bf379b0b4e81671 ② 通过。green:4–5,11–12,15–16 六页逐字节相等，源 4:3，显示 16:9，零原点、无裁剪。复跑本文 113–133 行命令，open:1–3 未提示修复，pdf:14,34,54 各 2 页，pixels:1–6 中心及四角 30/30 符合预期。
- 484bc30e6564d965 ③ 和 ⑤ 通过。四次原包对照通过，rejects swap slide IDs、repeat first image、remove media、fake PK 均命中指定错误（green:6–9）。
- f6f2c10d8c1582cb ④ 通过。原回归命令见第 161 行，unit:41–44,73–74。⑥ 通过，见下方反向变异。

按 green:4–16、open:1–3、pdf 页数、pixels:1–6 摘录。

```
direct.pptx ppt/presentation.xml 256 rId2 ppt/slides/slide1.xml rId1 ppt/media/image-1-1.png red.png 96 bytes equal, 8x6 at 0,0 12192000x6858000
direct.pptx ppt/presentation.xml 257 rId3 ppt/slides/slide2.xml rId1 ppt/media/image-2-1.png blue.png 95 bytes equal, 8x6 at 0,0 12192000x6858000
swap slide IDs rejected: slide 1 expected red.png PNG bytes
repeat first image rejected: slide 2 expected blue.png PNG bytes
remove media rejected: missing part: ppt/media/image-2-1.png
fake PK rejected: end of central directory
before.pptx Downloads/neo-design-1798568496276.pptx
before.pptx ppt/presentation.xml 256 rId2 ppt/slides/slide1.xml rId1 ppt/media/image-1-1.png red.png 96 bytes equal, 8x6 at 0,0 12192000x6858000
before.pptx ppt/presentation.xml 257 rId3 ppt/slides/slide2.xml rId1 ppt/media/image-2-1.png blue.png 95 bytes equal, 8x6 at 0,0 12192000x6858000
reopened green.png,10,20,true blue.png,20,20,false red.png,0,20,false
after.pptx Downloads/neo-design-1798568496306.pptx
after.pptx ppt/presentation.xml 256 rId2 ppt/slides/slide1.xml rId1 ppt/media/image-1-1.png blue.png 95 bytes equal, 8x6 at 0,0 12192000x6858000
after.pptx ppt/presentation.xml 257 rId3 ppt/slides/slide2.xml rId1 ppt/media/image-2-1.png red.png 96 bytes equal, 8x6 at 0,0 12192000x6858000
convert /tmp/tmp.M3PekWMEzK/direct.pptx as a Impress document -> /tmp/tmp.M3PekWMEzK/direct.pdf using filter : impress_pdf_Export
convert /tmp/tmp.M3PekWMEzK/before.pptx as a Impress document -> /tmp/tmp.M3PekWMEzK/before.pdf using filter : impress_pdf_Export
convert /tmp/tmp.M3PekWMEzK/after.pptx as a Impress document -> /tmp/tmp.M3PekWMEzK/after.pdf using filter : impress_pdf_Export
Pages:           2
Pages:           2
Pages:           2
direct-1.png 640 360 255,0,0 255,0,0 255,0,0 255,0,0 255,0,0
direct-2.png 640 360 0,0,255 0,0,255 0,0,255 0,0,255 0,0,255
before-1.png 640 360 255,0,0 255,0,0 255,0,0 255,0,0 255,0,0
before-2.png 640 360 0,0,255 0,0,255 0,0,255 0,0,255 0,0,255
after-1.png 640 360 0,0,255 0,0,255 0,0,255 0,0,255 0,0,255
after-2.png 640 360 255,0,0 255,0,0 255,0,0 255,0,0 255,0,0
```

### 反向变异复验与失败项

复跑第 57 行命令与同一变异。树外备份，Python finally 还原，字节相同，git diff --exit-code HEAD -- src 返回 0。仅故意变异退出 1，六项均在有效包第二页失败。首次恢复运行因子 shell 未继承日志目录报 bash: line 1: /green: Permission denied，未启动 Vitest。导出目录变量后重跑成功。red:16–22,26–35 与 green:18–19 如下。

```
 ❯ tests/integration/designCanvasPptx.test.tsx (6 tests | 6 failed) 156ms
   × red then blue 37ms
   × rejects swap slide IDs 14ms
   × rejects repeat first image 13ms
   × rejects remove media 12ms
   × rejects fake PK 12ms
   × exports visible nodes before and after a saved reorder 47ms
 FAIL  tests/integration/designCanvasPptx.test.tsx > red then blue
AssertionError: slide 2 expected blue.png PNG bytes: expected false to be true // Object.is equality

- Expected
+ Received

- true
+ false

 ❯ checkDeck tests/integration/designCanvasPptx.test.tsx:127:100
 Test Files  1 passed (1)
      Tests  6 passed (6)
```

### Acceptance self-check 复验

- [x] 恢复后共 12 文件 62 通过，0 失败，0 跳过。上述 31 条 grep 加 -nH 全部命中（grep:1–35）。第 162 行四项公开检查 4/4，另用 --receipt-path 解析新路径，未改回执或版本。摘录 unit:41–44,73–74 与 static:2–16。
```
 ✓ tests/unit/services/design/pptxExport.test.ts > imagesToPptx > packs 2 PNGs into a valid PPTX (ZIP magic PK, non-trivial size) 23ms
 ✓ tests/unit/services/design/pptxExport.test.ts > imagesToPptx > packs a single image as well 5ms
 ✓ tests/unit/services/design/pptxExport.test.ts > imagesToPptx > throws a readable error on empty array 2ms
 ✓ tests/unit/services/design/pptxExport.test.ts > imagesToPptx > throws when an image buffer is empty 1ms
 Test Files  11 passed (11)
      Tests  56 passed (56)
> code-agent@0.35.0 typecheck
> node node_modules/typescript7/bin/tsc --noEmit

typecheck=0
eslint=0
[host-chinese-error-ratchet] 扫描 602 个 host 源文件
[host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
[host-chinese-error-ratchet] 同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0
[host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
[attention-budget-ratchet] 扫描 22 个命中文件、114 个 injectSystemMessage/injectAdvisoryTailMessage 调用
[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
[attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
287 tests/integration/designCanvasPptx.test.tsx
docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json
```

### 未运行与待验

- [ ] NOT_RUN gates:fast / private-inputs / mini。仓根一次探针 probe:1 为 MISSING，交付 HEAD 待下游补验。mini mq-focus 未运行。
- [ ] 交付 HEAD 的 CI/typecheck 与队列 prompt gate 待验，仅按实际 job 范围认定。全仓、Playwright、桌面包和样本交付流程沿用前述排除理由。
