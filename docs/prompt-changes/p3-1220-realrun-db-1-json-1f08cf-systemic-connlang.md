# 连接器断连指引跟随本轮请求语言

前台调用连接器时，Host 从用户本轮请求中识别中文或英文。模型收到的断连、访问授权和平台限制说明使用该语言。无法识别时沿用界面语言。工具卡片、状态回执和预览继续使用界面语言。

例如，中文界面下用英文询问未连接的日历时，模型收到的答复是单句 “Calendar is disconnected, so I cannot see your events until you connect it in Capability Hub > Connectors.” 指引仍禁止把无法读取日历说成没有日程。

回归测试见 `tests/unit/agent/hostConnectorCopy.test.ts`，覆盖英文请求、中文请求和缺少请求语言时的回退。
