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
- 修改 `quota-warning.threshold` 后，系统立即检查当前 Codex 凭证额度，并对符合新阈值的凭证发送通知。
- 通知内容使用固定 Markdown 模板，和企业微信机器人卡片展示保持一致。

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

阈值变更行为：

- 用户保存配置后，如果 `quota-warning` 从未启用变成启用，或者 `threshold` 发生变化，后端立即扫描当前 Codex 凭证。
- 对每个当前剩余额度低于新 `threshold` 的凭证，立即发送一条企业微信机器人通知。
- 同一轮配置版本、同一凭证、同一额度窗口、同一重置时间、同一阈值只发送一次，避免重复刷屏。
- 只因推送地址变化但阈值不变时，不强制重发历史已发送通知；这保持语义简单，避免把“换 webhook”变成补发系统。

通知模板：

```markdown
### Token Pulse 额度预警
> 凭证名称: {credential_name}
> 5小时限额: {remaining_percent}%
> 重置时间: {reset_time}
```

字段说明：

- `{credential_name}` 优先使用凭证备注 `note`，没有备注时再使用 label、账号、索引、文件名或稳定身份。
- `{remaining_percent}` 使用当前 5 小时窗口剩余额度百分比。
- `{reset_time}` 使用本地时间格式 `YYYY-MM-DD HH:mm`；没有重置时间时显示 `-`。

## 数据流

1. 配置面板从 YAML 读取 `quota-warning.webhook-url` 和 `quota-warning.threshold`。
2. 用户在“额度预警”卡片修改推送地址和百分比阈值。
3. 前端校验 `threshold` 是否为 `0-100` 的整数。
4. 保存视觉配置时，前端写回 `quota-warning`，并删除旧 `quota-exceeded`。
5. 后端加载配置后，判断 `quota-warning` 是否新启用或阈值是否变化。
6. 如果需要触发配置变更检查，后端立即查询当前 Codex 凭证额度。
7. 对低于新阈值的凭证，后端通过企业微信机器人发送固定 Markdown 通知。

## 错误处理

- `预警配额` 为空：不写入阈值，保持配置关闭或不完整状态，由后端现有启用条件决定是否触发。
- `预警配额` 非整数或超出 `0-100`：前端阻止保存并显示校验错误。
- `推送地址` 不是企业微信机器人地址：前端仅提示“仅支持企业微信机器人 Webhook 地址”；强校验由后端现有发送逻辑兜底，避免前端重复维护规则。
- 阈值变更后额度查询失败：记录失败，不阻塞配置保存；后续正常额度检查仍可触发通知。
- 企业微信发送失败：允许后端清理本次去重记录，下一次符合条件时可以重试。

## 测试

前端验证：

- YAML 含 `quota-warning` 时，视觉配置能正确回填推送地址和阈值。
- 修改额度预警后，保存 YAML 正确写入 `quota-warning.webhook-url` 和 `quota-warning.threshold`。
- YAML 含旧 `quota-exceeded` 时，保存后该配置段被删除。
- `threshold` 小于 `0`、大于 `100`、非整数时校验失败。
- 运行 `npm run type-check` 和 `npm run build`。

后端验证：

- 修改 `quota-warning.threshold` 后，后端立即查询当前 Codex 凭证并发送符合新阈值的通知。
- 通知内容匹配固定模板：`Token Pulse 额度预警`、`凭证名称`、`5小时限额`、`重置时间`。
- 同一配置版本内重复检查不会重复发送同一凭证同一窗口的通知。
- 运行 `go test ./internal/api/handlers/management -run 'QuotaWarning|PutConfigYAMLDispatchesQuotaWarningsOnThresholdChange'`。

## 原则

- KISS：一个卡片、两个字段、一个 YAML 配置段。
- YAGNI：不做通用告警中心，不做多渠道通知。
- DRY：复用既有 `quota-warning` 后端契约，不复制告警逻辑。
- SRP：前端负责编辑配置，后端负责判断额度和发送通知。
- 低回归风险：不动凭证调度和请求转发链路，只收口配置入口。
