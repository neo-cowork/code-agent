# macOS 隐藏窗口实验

只在本机验证分支使用。需要登录图形会话和 WindowServer。用一个已退出的专用 Dev 槽，保留原包备份和原数据。安装会替换该槽的应用。验证包的 LSUIElement 为 true，不能当普通包继续使用。退出后恢复原包或用正常配置重建。

本分支的 macOS Dev 包在收到 NEO_VERIFY_NO_FOREGROUND=1 时保留隐藏窗口，不响应聚焦、托盘和快捷键注册。只有下列额外构建开关才加入截图功能、关闭后台限速并设置 LSUIElement。普通用户包不参与实验。

```sh
# SLOT 指向空闲测试槽。目录不复用正常用户目录。
isolate=$(mktemp -d)
probe="$isolate/.code-agent-dev/wk-probe"
mkdir -p "$probe"
NEO_WK_PROBE=1 bash scripts/run-dev-slot.sh "${SLOT:?}" --background --isolated-home="$isolate"
touch "$probe/ready"
# 等 ready.json 和 ready.tiff 写完再继续
touch "$probe/check"
```

每个操作只认固定文件名。前约 15 分钟内轮询，输出同名 JSON 和 TIFF，重复操作前先移走同名输出。JSON 记录执行动作时的 Tauri 窗口状态，result 是序列化的页面状态。截图约晚 900 毫秒，异步动作完成后需另做 check。ready 触发版本查询和动画帧请求，下一次 check 核对返回值。search 和 escape 发送页面键盘事件。禁止用有私人内容的会话截图。

在隔离测试库用正常会话接口准备 R2 WEB-02 和 R2 PPT-03 两段对话，回复内分别含 signup.html 和 venue.pptx 的本地打开链接。chat、file 打开报名页，deck、ppt 打开演示稿，bottom 验证滚动。anchor、ticket 只向测试 iframe 发送固定消息，需要配套网页样本监听。不要给普通网页添加监听或放宽沙盒。

先查未干预的画面。如果隐藏时没有动画帧，tick 会重载并使用定时器模拟帧，pump 在当前页面启动同样的辅助。两者都会快进有限动画，结果只能用于静态排版排查。新一轮原生对照需要冷启动。真实键鼠、焦点、拖放、系统弹窗、动画和播放器仍要在普通包的可见窗口复核。
