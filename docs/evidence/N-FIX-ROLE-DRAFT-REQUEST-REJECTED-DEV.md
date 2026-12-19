# 建专家请求被拒的回归测试与安装包复核

## 验收①
父会话首轮在 create-role 命中后报参数拒绝，rawMsgShapes 为 system, user, system, system。旧包缺少 #4954。该形状与 NeoHorse 重复 system 兼容问题一致。上游拒绝原因尚未通过修复包实跑确认。

## 验收②
提交 6f1cf5ea5497ba5846462ef63e8c082293e35e28 在 tests/unit/model/aiSdkAdapterVendorBody.test.ts 经 buildVendorCompatSettings 覆盖原句和用户输入后的两条 system。停用 withSingleSystemMessageCompat 后断言失败，恢复后通过。前轮指定子集 1256 通过，0 失败，0 跳过。本轮仅更新证据。

## 验收③
历史槽 Dev 8 复核及候选槽 Dev 1 只读检查如下。

~~~text
Dev 8
  "commit": "6c925d1bda70425355dc768369da3268da703854",
  "dirty": false,
git merge-base --is-ancestor 751b481764 6c925d1bda70425355dc768369da3268da703854 exit=1
git merge-base --is-ancestor 0eeb16a7d1 6c925d1bda70425355dc768369da3268da703854 exit=0
models.default = xiaomi
Dev 1
  "commit": "9aa43191f6747ccd1014b55f9862c37989134a7a",
  "dirty": false,
git merge-base --is-ancestor 751b481764 9aa43191f6747ccd1014b55f9862c37989134a7a exit=0
git merge-base --is-ancestor 0eeb16a7d1 9aa43191f6747ccd1014b55f9862c37989134a7a exit=0
models.default = xiaomi
~~~

Dev 8 缺少 #4954。按续单顺序检查的首个候选 Dev 1 满足全部构建和默认提供商条件，因此未继续检查 2、3。续单末尾仍明令仅可启动 Dev 8，实际租约也仅为 8。未自行切槽或更改配置。

## 验收④
未在候选包执行 preflight 或发送原句，无新会话日志。

## 验收⑤
无新会话，未取得 propose_role 行或 schedule_task 计数。

## 验收⑥
未获得草稿卡截图及回复文案。未创建专家。

## 验收⑦
未开启自动批准，未操作审批。发送后的审批情况未知。

## 验收⑧
目标模型为 xiaomi / neohorse-1.5-flash-preview。候选包仅核对了默认提供商，尚未确认实际推理模型或首发成功。首次醒来单暂无可复用成功记录。
