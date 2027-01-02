# N-FIX-TOAST-POSITION-AND-DENIED-NOTICE-REPEAT

3143c2bd061ca811 [①] visual,flow,storage,test,measure

> 1. 全局 ToastContainer（src/renderer/components/Toast.tsx）与同类浮层通知（含会议提醒回落通知、SaaSConnectorFeedback 等）统一迁移到合理的视口/内容区安全角落，不再用 fixed bottom-32 left-1/2 悬在自动化等非聊天页的主内容区中下方，也不遮挡聊天输入框、底部决策卡或列表操作。2. 「系统通知已被关闭，任务提醒不会弹出」（src/renderer/utils/osNotification.ts deniedNotice）改为持久化静默：用户关闭或点击「去开启」后跨重载/重启不再反复弹出，仅在权限先恢复为 granted 后再次被关闭时才重新提示一次；不长期用 duration:0 常驻红框堵在页面中下方。3. 当系统通知提示与会议相关通知同时存在时，组件布局与堆叠顺序合理，不出现会议通知尴尬挂在红框下方且悬停在页面中下部的情况。4. 补齐单测与真浏览器截图证据（含自动化页与聊天页 before/after 对比，以及关闭 deniedNotice 后重载不再复弹的实证）。

## 合并后的验收基准

合并提交 `71a12ac8332c48ba66ac73d07103583e564559d0` 保留主线 #5512 的独立会议槽、可关闭的环境状态条、设置红点和短反馈区。原同栈方案的结果仅适用于合并前的版本。每轮完整原始数据与最终被测提交以同工单的队列证据为准。

- 连接器在应用内把回执送到右上角。中英文各测回执出现和消退两个阶段，刷新配置、添加服务器、添加连接共 12 个中心命中，重叠面积均为零。见 `logs/r6-connector-{en,zh}.jsonl` 第 4–12 行。
- 点击关闭或去开启后，`notificationEnvFaultStore` 将 `neo.notificationDeniedBannerDismissed.v1` 写为 1。四个独立配置分别重载、重启，8 次新会议仍出现，权限状态条新增 0 次。见 `logs/r6-close-en.jsonl`、`logs/r6b-close-zh.jsonl` 第 10–24 行和 `logs/r6-turnon-{zh,en}.jsonl` 第 4–18 行。主线同时保留投递成功后复位的行为。
- 禁用该 store 初始化读回时，`osNotification.test.ts` 的 P2-1 失败。备份还原后该用例通过。见 `logs/r6-mutation-red.log` 第 12–13 行与 `logs/r6-green.vitest.json`。
- `logs/r6b-preview-{zh,en}.jsonl` 仅测到返回对话按钮，不能证明窄窗的三种模式可切换。后续验收需在会议卡显示期间点击源码、编辑、预览和返回对话，逐一记录选中状态、命中和交叠面积。对应回归在 `toastPlacement.test.tsx`。
