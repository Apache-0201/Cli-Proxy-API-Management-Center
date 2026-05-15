# 额度预警配置面板设计

日期：2026-05-15

## 背景

Auth 凭证配额不足时，系统需要在剩余额度下降到指定阈值后通知运维人员。后端 `CLIProxyAPI` 已有 `quota-warning` 配置和企业微信机器人通知逻辑；配置面板需要把有效配置暴露清楚，并移除已经无效的“配额退回”卡片。

本次改造只处理配置面板和 YAML 配置写入语义，不扩展通知渠道，不重写后端告警触发链路。

## 目标

- 移除配置面板中的“配额退回”卡片或入口。
- 新增或保留“额度预警”卡片，包含两个配置项：
  - 推送地址：企业微信机器人 Webhook URL。
  - 预警配额：剩余额度百分比，整数范围 `0-100`。
- 写入 YAML 时使用既有后端配置段：

```yaml
quota-warning:
  webhook-url: https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...
  threshold: 20
```

- 保存视觉配置时清理旧的 `quota-exceeded` 配置段，避免继续维护无效配置。

## 非目标

- 不新增飞书、钉钉、邮件等通知渠道。
- 不做多 webhook、多阈值、多 provider 策略。
- 不删除后端 `quota-exceeded` 结构和接口；这会扩大影响面，不是本次面板改造的必要条件。
- 不改变现有凭证选择、请求转发、额度查询和告警发送主流程。

## 设计

配置面板只保留一个有效的配额相关配置卡片：`额度预警`。

卡片字段：

- `推送地址`
  - 类型：URL 文本输入。
  - 占位示例：`https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...`
  - 语义：企业微信机器人 Webhook URL。
  - YAML 路径：`quota-warning.webhook-url`。

- `预警配额`
  - 类型：数字输入。
  - 取值：整数 `0-100`。
  - 语义：剩余额度百分比阈值，例如 `20` 表示低于 `20%` 时预警。
  - YAML 路径：`quota-warning.threshold`。

保存行为：

- 如果用户填写任一额度预警字段，确保 YAML 中存在 `quota-warning` map。
- 空字符串不写入对应字段；如果 `quota-warning` 最终为空，删除该 map。
- 如果 YAML 中存在 `quota-exceeded`，保存时删除该配置段。
- 不把旧的 `quota-exceeded` 字段迁移到 `quota-warning`，两者语义不同，自动迁移会制造错误配置。

## 数据流

1. 配置面板从 YAML 读取 `quota-warning.webhook-url` 和 `quota-warning.threshold`。
2. 用户在“额度预警”卡片修改推送地址和百分比阈值。
3. 前端校验 `threshold` 是否为 `0-100` 的整数。
4. 保存视觉配置时，前端写回 `quota-warning`，并删除旧 `quota-exceeded`。
5. 后端加载配置后，复用现有 `quota-warning` 告警逻辑，在符合阈值时通过企业微信机器人发送通知。

## 错误处理

- `预警配额` 为空：不写入阈值，保持配置关闭或不完整状态，由后端现有启用条件决定是否触发。
- `预警配额` 非整数或超出 `0-100`：前端阻止保存并显示校验错误。
- `推送地址` 不是企业微信机器人地址：前端仅提示“仅支持企业微信机器人 Webhook 地址”；强校验由后端现有发送逻辑兜底，避免前端重复维护规则。

## 测试

前端验证：

- YAML 含 `quota-warning` 时，视觉配置能正确回填推送地址和阈值。
- 修改额度预警后，保存 YAML 正确写入 `quota-warning.webhook-url` 和 `quota-warning.threshold`。
- YAML 含旧 `quota-exceeded` 时，保存后该配置段被删除。
- `threshold` 小于 `0`、大于 `100`、非整数时校验失败。
- 运行 `npm run type-check` 和 `npm run build`。

后端验证：

- 本次不改后端逻辑；如果实现过程中触碰后端配置结构或告警逻辑，需要运行相关 Go 测试，至少覆盖 `internal/api/handlers/management` 下的 quota warning 测试。

## 原则

- KISS：一个卡片、两个字段、一个 YAML 配置段。
- YAGNI：不做通用告警中心，不做多渠道通知。
- DRY：复用既有 `quota-warning` 后端契约，不复制告警逻辑。
- SRP：前端负责编辑配置，后端负责判断额度和发送通知。
- 低回归风险：不动凭证调度和请求转发链路，只收口配置入口。
