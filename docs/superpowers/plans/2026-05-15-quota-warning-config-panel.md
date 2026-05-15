# Quota Warning Config Panel Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the configuration panel expose only the valid quota warning settings and verify threshold changes immediately dispatch matching Token Pulse WeCom notifications.

**Architecture:** The frontend visual config editor owns YAML read/write for `quota-warning` and removes stale `quota-exceeded` on save. The backend `CLIProxyAPI` owns quota lookup, threshold comparison, dedupe, and WeCom markdown dispatch. Implementation should reuse existing contracts and avoid introducing a notification framework.

**Tech Stack:** React 19, TypeScript, YAML AST updates via `yaml`, Vite build; Go management handlers and existing quota warning tests in `CLIProxyAPI`.

---

### Task 1: Verify Frontend Panel Contract

**Files:**
- Inspect: `src/components/config/VisualConfigEditor.tsx`
- Inspect: `src/hooks/useVisualConfig.ts`
- Inspect: `src/i18n/locales/zh-CN.json`
- Inspect: `src/i18n/locales/en.json`

- [ ] **Step 1: Confirm the quota panel fields**

Run:

```bash
rg -n "sections\\.quota|quotaWarningWebhookUrl|quotaWarningThreshold|额度预警|预警配额|推送地址" src/components/config src/hooks src/i18n/locales
```

Expected:

```text
src/components/config/VisualConfigEditor.tsx has one quota section with Push URL and Warning Quota inputs.
src/hooks/useVisualConfig.ts reads and writes quota-warning.webhook-url and quota-warning.threshold.
src/i18n/locales/zh-CN.json contains title 额度预警, 推送地址, 预警配额.
```

- [ ] **Step 2: Confirm stale quota rollback config is not exposed**

Run:

```bash
rg -n "配额退回|额度退回|quota-exceeded|quotaExceeded|switch-project|switch-preview-model|antigravity-credits" src
```

Expected:

```text
Only src/hooks/useVisualConfig.ts may reference quota-exceeded, and only to delete it during YAML save.
No UI label or card exposes 配额退回, switch-project, switch-preview-model, or antigravity-credits.
```

- [ ] **Step 3: Patch only if the expected state is false**

If Step 1 or Step 2 fails, make the minimal patch:

```tsx
<ConfigSection
  title={t('config_management.visual.sections.quota.title')}
  description={t('config_management.visual.sections.quota.description')}
>
  <SectionGrid>
    <Input
      label={t('config_management.visual.sections.quota.webhook_url')}
      type="url"
      placeholder="https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=..."
      value={values.quotaWarningWebhookUrl}
      onChange={(e) => onChange({ quotaWarningWebhookUrl: e.target.value })}
      disabled={disabled}
      hint={t('config_management.visual.sections.quota.webhook_url_hint')}
    />
    <Input
      label={t('config_management.visual.sections.quota.threshold')}
      type="number"
      min={0}
      max={100}
      placeholder="20"
      value={values.quotaWarningThreshold}
      onChange={(e) => onChange({ quotaWarningThreshold: e.target.value })}
      disabled={disabled}
      error={quotaWarningThresholdError}
      hint={t('config_management.visual.sections.quota.threshold_hint')}
    />
  </SectionGrid>
</ConfigSection>
```

### Task 2: Verify YAML Read/Write and Validation

**Files:**
- Inspect or modify: `src/hooks/useVisualConfig.ts`
- Inspect or modify: `src/types/visualConfig.ts`

- [ ] **Step 1: Confirm threshold validation is integer percent**

Run:

```bash
rg -n "function getPercentageError|quotaWarningThreshold: getPercentageError|quotaWarningWebhookUrl|quotaWarningThreshold" src/hooks/useVisualConfig.ts src/types/visualConfig.ts
```

Expected:

```text
getPercentageError accepts only integer strings in range 0 through 100.
VisualConfigValues contains quotaWarningWebhookUrl and quotaWarningThreshold.
DEFAULT_VISUAL_VALUES initializes both fields to empty strings.
```

- [ ] **Step 2: Confirm YAML save removes quota-exceeded**

Run:

```bash
sed -n '930,970p' src/hooks/useVisualConfig.ts
```

Expected:

```text
The save path deletes quota-exceeded if present.
The save path writes quota-warning.webhook-url and quota-warning.threshold.
The save path deletes quota-warning when the map is empty.
```

- [ ] **Step 3: Patch only if the expected state is false**

If Step 1 or Step 2 fails, the YAML write block must have this behavior:

```ts
if (docHas(doc, ['quota-exceeded'])) {
  doc.deleteIn(['quota-exceeded']);
}

if (
  docHas(doc, ['quota-warning']) ||
  values.quotaWarningWebhookUrl.trim() ||
  values.quotaWarningThreshold.trim()
) {
  ensureMapInDoc(doc, ['quota-warning']);
  setStringInDoc(doc, ['quota-warning', 'webhook-url'], values.quotaWarningWebhookUrl);
  setIntFromStringInDoc(doc, ['quota-warning', 'threshold'], values.quotaWarningThreshold);
  deleteIfMapEmpty(doc, ['quota-warning']);
}
```

### Task 3: Verify Backend Immediate Dispatch and Message Template

**Files:**
- Inspect or modify: `../CLIProxyAPI/internal/api/handlers/management/quota_warning.go`
- Inspect or modify: `../CLIProxyAPI/internal/api/handlers/management/config_basic.go`
- Inspect or modify: `../CLIProxyAPI/internal/api/handlers/management/handler.go`
- Test: `../CLIProxyAPI/internal/api/handlers/management/quota_warning_test.go`
- Test: `../CLIProxyAPI/internal/api/handlers/management/config_basic_test.go`

- [ ] **Step 1: Confirm config changes trigger quota dispatch**

Run from `/Users/apache/codex/project-gitlab/CLIProxyAPI`:

```bash
rg -n "shouldDispatchQuotaWarningsAfterConfigChange|dispatchQuotaWarningsForCurrentCodexAuths|PutConfigYAML|SetConfig" internal/api/handlers/management
```

Expected:

```text
PutConfigYAML calls shouldDispatchQuotaWarningsAfterConfigChange after reloading config.
SetConfig calls shouldDispatchQuotaWarningsAfterConfigChange after replacing config.
When dispatch is true, dispatchQuotaWarningsForCurrentCodexAuths runs asynchronously.
```

- [ ] **Step 2: Confirm message template**

Run from `/Users/apache/codex/project-gitlab/CLIProxyAPI`:

```bash
sed -n '258,266p' internal/api/handlers/management/quota_warning.go
```

Expected:

```go
return strings.Join([]string{
	"### Token Pulse 额度预警",
	fmt.Sprintf("> 凭证名称: %s", quotaWarningAuthLabel(auth)),
	fmt.Sprintf("> %s限额: %s", window.Period, formatQuotaWarningPercent(window.Remaining)),
	fmt.Sprintf("> 重置时间: %s", emptyAsDash(window.Reset)),
}, "\n")
```

- [ ] **Step 3: Patch only if the expected state is false**

If Step 1 or Step 2 fails, patch the backend to preserve this behavior:

```go
dispatchQuotaWarnings := h.shouldDispatchQuotaWarningsAfterConfigChange(oldCfg, newCfg)
if dispatchQuotaWarnings {
	go h.dispatchQuotaWarningsForCurrentCodexAuths(context.Background())
}
```

and:

```go
func buildQuotaWarningContent(auth *coreauth.Auth, window quotaWarningWindow, threshold int) string {
	return strings.Join([]string{
		"### Token Pulse 额度预警",
		fmt.Sprintf("> 凭证名称: %s", quotaWarningAuthLabel(auth)),
		fmt.Sprintf("> %s限额: %s", window.Period, formatQuotaWarningPercent(window.Remaining)),
		fmt.Sprintf("> 重置时间: %s", emptyAsDash(window.Reset)),
	}, "\n")
}
```

### Task 4: Run Verification

**Files:**
- Verify frontend repo: `/Users/apache/codex/project-gitlab/Cli-Proxy-API-Management-Center`
- Verify backend repo: `/Users/apache/codex/project-gitlab/CLIProxyAPI`

- [ ] **Step 1: Run backend quota warning tests**

Run from `/Users/apache/codex/project-gitlab/CLIProxyAPI`:

```bash
env GOCACHE=/tmp/cliproxy-quota-warning-go-cache GOMODCACHE=/tmp/cliproxy-quota-warning-go-mod-cache go test ./internal/api/handlers/management -run 'QuotaWarning|PutConfigYAMLDispatchesQuotaWarningsOnThresholdChange' -count=1
```

Expected:

```text
ok  	github.com/router-for-me/CLIProxyAPI/v6/internal/api/handlers/management
```

- [ ] **Step 2: Run frontend type-check**

Run from `/Users/apache/codex/project-gitlab/Cli-Proxy-API-Management-Center`:

```bash
npm run type-check
```

Expected:

```text
tsc --noEmit
```

and exit code `0`.

- [ ] **Step 3: Run frontend build**

Run from `/Users/apache/codex/project-gitlab/Cli-Proxy-API-Management-Center`:

```bash
npm run build
```

Expected:

```text
vite ... building for production...
✓ built
```

- [ ] **Step 4: Review final diff**

Run:

```bash
git -C /Users/apache/codex/project-gitlab/Cli-Proxy-API-Management-Center status --short
git -C /Users/apache/codex/project-gitlab/CLIProxyAPI status --short
```

Expected:

```text
Only the plan file is new if all implementation was already present.
If patches were needed, only files listed in this plan are modified.
```
