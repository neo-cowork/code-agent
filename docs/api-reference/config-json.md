# 设置文件 config.json

Neo 的设置存在数据目录的 `config.json`（默认 `~/.code-agent/config.json`）。改设置有三条路，除了注明「下次启动生效」的项和权限模式，改完都不用重启：

1. 设置页。
2. 在对话里让 Neo 改：它用 `view_settings` 查看、`change_setting` 修改，改完可以让它撤销。
3. 直接编辑 `config.json`，适合熟悉配置文件的用户或外部工具。

Neo 自己的 agent 不能悄悄直接写这个文件：任何权限模式下都会先弹确认。

## 直接编辑时的检查

检查只在 Neo 运行时对改动生效；启动时读取文件不做这项检查。

- 文件不是合法 JSON，或字段的类型不对：这次改动整份不采用，继续用改动前的设置，界面会提示是哪个字段。此时在 Neo 里再改任何设置，会用当前生效的设置覆盖这份文件。
- 顶层或 `ui` 下有不认识的字段：忽略该字段并提示，其余照常生效。
- 检查只覆盖有出厂默认值的字段的类型，不检查取值范围；下表的可选值以 `change_setting` 的校验为准。

## 对话里可以改的设置

| 设置 | 说明 | 可选值 |
|---|---|---|
| `ui.theme` | 主题 | `light` `dark` `system` `high-contrast-light` `high-contrast-dark` |
| `ui.fontSize` | 字号 | `13`（小）`14`（中）`16`（大） |
| `ui.language` | 界面语言 | `zh` `en` |
| `ui.disclosureLevel` | 界面详细程度 | `simple` `standard` `advanced` `expert` |
| `models.default` | 新对话的默认模型 | 对话里写 `服务商/模型`，只能选已接好的。文件里是两处：`models.default` 填服务商，`models.providers.<服务商>.model` 填模型 |
| `design.defaultImageModelId` | 设计画布出图的默认模型（聊天里直接画图不看这一项） | 已接好的内置生图模型 id，空字符串为内置默认 |
| `design.defaultVideoModelId` | 设计画布生视频的默认模型；不支持当前生成方式时改用支持的内置模型 | 已接好的内置生视频模型 id，空字符串为内置默认 |
| `search.disabledSources` | 关掉的搜索源 | 搜索源 id 数组，至少留一个开着 |
| `search.sourceOrder` | 搜索源优先顺序 | 搜索源 id 数组 |
| `voice.live.speechRate` | 通话语速 | `slow` `normal` `fast` |
| `voice.live.interrupt` | 通话断句方式 | `server_vad`（自动）`manual`（点按说话）。直接改文件时要同时改 `voice.turnDetection` |
| `voice.live.vadSensitivity` | 通话收音灵敏度 | `low` `medium` `high`。直接改文件时要同时改 `voice.turnDetection` |
| `voice.vocabulary` | 专名词表 | 字符串数组，整份替换 |
| `appshots.targetSession` | 截图发到哪个会话 | `current` `new` |
| `keybindings.<动作>` | 快捷键 | 如 `Cmd+Shift+K`，`null` 为关闭。文件里写在 `keybindings.bindings` 下 |

## 对话里不能改的

权限模式、放行与拦截规则、确认策略、安全校验、API Key、服务商与云端地址、各类授权同意、第三方界面插件总开关、评测钩子命令、启动目录、预算、隐私与数据上传等，都要用户自己在设置页改。
