import { useCallback, useMemo, useState } from 'react';
import { isMap, parse as parseYaml, parseDocument } from 'yaml';
import type {
  AuthBindingOption,
  AuthBindingQuotaWindow,
  ProxyApiKeyEntry,
  PayloadFilterRule,
  PayloadParamEntry,
  PayloadParamValueType,
  PayloadRule,
  VisualConfigValues,
  VisualConfigValidationErrors,
  PayloadParamValidationErrorCode,
} from '@/types/visualConfig';
import { DEFAULT_VISUAL_VALUES, makeClientId } from '@/types/visualConfig';
import {
  getRemoteManagementPanelReleaseURL,
  setRemoteManagementPanelReleaseURLInDoc,
} from './remoteManagementPanel';

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function extractApiKeyValue(raw: unknown): string | null {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    return trimmed ? trimmed : null;
  }

  const record = asRecord(raw);
  if (!record) return null;

  const candidates = [record['api-key'], record.apiKey, record.key, record.Key];
  for (const candidate of candidates) {
    if (typeof candidate === 'string') {
      const trimmed = candidate.trim();
      if (trimmed) return trimmed;
    }
  }

  return null;
}

function extractApiKeyName(raw: unknown): string {
  const record = asRecord(raw);
  if (!record) return '';
  const name = record['name'];
  return typeof name === 'string' ? name.trim() : '';
}

function extractApiKeyAuthIdentity(raw: unknown): string | undefined {
  const record = asRecord(raw);
  if (!record) return undefined;
  const identity = record['auth_identity'] ?? record['authIdentity'] ?? record['auth-identity'];
  if (typeof identity === 'string') {
    const trimmed = identity.trim();
    return trimmed || undefined;
  }
  return undefined;
}

function parseApiKeyEntries(raw: unknown): { key: string; name: string; authIdentity?: string }[] {
  if (!Array.isArray(raw)) return [];

  const entries: { key: string; name: string; authIdentity?: string }[] = [];
  for (const item of raw) {
    const key = extractApiKeyValue(item);
    if (key) {
      const authIdentity = extractApiKeyAuthIdentity(item);
      entries.push({
        key,
        name: extractApiKeyName(item),
        ...(authIdentity ? { authIdentity } : {}),
      });
    }
  }
  return entries;
}

function replaceApiKeyValue(entry: unknown, apiKey: string): unknown {
  const record = asRecord(entry);
  if (!record) return apiKey;

  if ('api-key' in record) return { ...record, 'api-key': apiKey };
  if ('apiKey' in record) return { ...record, apiKey };
  if ('key' in record) return { ...record, key: apiKey };
  if ('Key' in record) return { ...record, Key: apiKey };

  return { ...record, 'api-key': apiKey };
}

function withoutApiKeyAuthBindingFields(record: Record<string, unknown>): Record<string, unknown> {
  const next = { ...record };
  delete next.auth_index;
  delete next.authIndex;
  delete next['auth-index'];
  delete next.auth_identity;
  delete next.authIdentity;
  delete next['auth-identity'];
  return next;
}

function buildApiKeyEntries(
  entries: ProxyApiKeyEntry[],
  metadata: ApiKeysStorageMetadata,
  includeBindings: boolean
): Array<string | Record<string, unknown>> {
  return entries.map(({ key, name, authIdentity }, index) => {
    const originalEntry = metadata.originalEntries[index];
    const nameObj = name.trim() ? { name: name.trim() } : {};
    const authIdentityValue = includeBindings ? authIdentity?.trim() : '';
    const authIdentityObj = authIdentityValue ? { auth_identity: authIdentityValue } : {};
    const hasName = name.trim().length > 0;
    const hasAuthIdentity = Boolean(authIdentityValue);

    if (metadata.entryMode === 'object' || hasName || hasAuthIdentity) {
      const replaced = replaceApiKeyValue(originalEntry, key);
      const base = withoutApiKeyAuthBindingFields(asRecord(replaced) ?? { 'api-key': key });
      return {
        ...base,
        ...nameObj,
        ...authIdentityObj,
      };
    }

    const record = asRecord(originalEntry);
    return record
      ? { ...record, ...(replaceApiKeyValue(record, key) as Record<string, unknown>) }
      : key;
  });
}

function resolveApiKeysStorage(parsed: Record<string, unknown>): {
  entries: { key: string; name: string; authIdentity?: string }[];
  metadata: ApiKeysStorageMetadata;
} {
  const legacyEntries = Array.isArray(parsed['api-keys']) ? parsed['api-keys'] : [];
  const auth = asRecord(parsed.auth);
  const providers = asRecord(auth?.providers);
  const configApiKeyProvider = asRecord(providers?.['config-api-key']);

  if (configApiKeyProvider) {
    const providerEntries = Array.isArray(configApiKeyProvider['api-key-entries'])
      ? configApiKeyProvider['api-key-entries']
      : Array.isArray(configApiKeyProvider['api-keys'])
        ? configApiKeyProvider['api-keys']
        : [];
    const providerListKey = Array.isArray(configApiKeyProvider['api-key-entries'])
      ? 'api-key-entries'
      : 'api-keys';

    return {
      entries: parseApiKeyEntries(providerEntries),
      metadata: {
        source: 'auth-provider',
        providerListKey,
        entryMode:
          providerListKey === 'api-key-entries' ||
          providerEntries.some((entry) => Boolean(asRecord(entry)))
            ? 'object'
            : 'string',
        originalEntries: providerEntries,
        syncLegacy: legacyEntries.length > 0,
      },
    };
  }

  return {
    entries: parseApiKeyEntries(legacyEntries),
    metadata: {
      source: 'legacy',
      entryMode: legacyEntries.some((entry) => Boolean(asRecord(entry))) ? 'object' : 'string',
      originalEntries: legacyEntries,
      syncLegacy: false,
    },
  };
}

/**
 * 从 YAML 字符串中提取 api-key → name 映射，用于监控中心展示姓名
 */
export function buildApiKeyNameMap(yamlContent: string): Record<string, string> {
  try {
    const parsedRaw: unknown = parseYaml(yamlContent) || {};
    const parsed = asRecord(parsedRaw) ?? {};
    const { entries } = resolveApiKeysStorage(parsed);
    const map: Record<string, string> = {};
    for (const { key, name } of entries) {
      if (name) map[key] = name;
    }
    return map;
  } catch {
    return {};
  }
}

type YamlDocument = ReturnType<typeof parseDocument>;
type YamlPath = string[];

type ApiKeysStorageMode = 'legacy' | 'auth-provider';
type ApiKeysEntryMode = 'string' | 'object';

type ApiKeysStorageMetadata = {
  source: ApiKeysStorageMode;
  providerListKey?: 'api-keys' | 'api-key-entries';
  entryMode: ApiKeysEntryMode;
  originalEntries: unknown[];
  syncLegacy: boolean;
};

export type ApiKeyConfigInfo = {
  name: string;
  authIdentity?: string;
};

function recordString(raw: Record<string, unknown>, ...keys: string[]): string {
  for (const key of keys) {
    const value = raw[key];
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (trimmed) return trimmed;
    }
  }
  return '';
}

function basename(value: string): string {
  const normalized = value.trim().replace(/\\/g, '/');
  const parts = normalized.split('/').filter(Boolean);
  return parts[parts.length - 1] ?? '';
}

export function resolveAuthBindingIdentity(raw: Record<string, unknown>): string {
  const identity = recordString(raw, 'auth_identity', 'authIdentity', 'auth-identity');
  if (identity) return identity;

  const provider = recordString(raw, 'provider', 'type').toLowerCase();
  if (!provider) return '';

  const account = recordString(raw, 'email', 'account');
  if (account) return `${provider}:account:${account.toLowerCase()}`;

  const fileName = basename(recordString(raw, 'name', 'fileName', 'path', 'source', 'id'));
  return fileName ? `${provider}:file:${fileName}` : '';
}

function extractAuthBindingIndex(raw: Record<string, unknown>): string {
  const index = raw['auth_index'] ?? raw.authIndex ?? raw['auth-index'];
  return typeof index === 'string' ? index.trim() : '';
}

function extractAuthBindingNote(raw: Record<string, unknown>): string {
  const note = raw.note;
  return typeof note === 'string' ? note.trim() : '';
}

function extractAuthBindingId(raw: Record<string, unknown>): string {
  const authId = raw['auth_id'] ?? raw.authId ?? raw.id;
  return typeof authId === 'string' ? authId.trim() : '';
}

function extractAuthBindingCostCenter(raw: Record<string, unknown>): string {
  const costCenter = raw.costCenter ?? raw.cost_center ?? raw['cost-center'];
  return typeof costCenter === 'string' ? costCenter.trim() : '';
}

function extractAuthBindingSourceKeys(raw: Record<string, unknown>): string[] {
  const candidates = [raw.account, raw.email, raw.name, raw.label];

  const seen = new Set<string>();
  const keys: string[] = [];
  candidates.forEach((candidate) => {
    if (typeof candidate !== 'string') return;
    const trimmed = candidate.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    keys.push(trimmed);
  });
  return keys;
}

function normalizeNumberValue(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function firstRecordValue(
  raw: Record<string, unknown>,
  ...keys: string[]
): Record<string, unknown> | null {
  for (const key of keys) {
    const value = raw[key];
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return value as Record<string, unknown>;
    }
  }
  return null;
}

function firstValue(raw: Record<string, unknown>, ...keys: string[]): unknown {
  for (const key of keys) {
    if (raw[key] !== undefined) return raw[key];
  }
  return undefined;
}

function formatQuotaResetLabel(value: unknown): string | undefined {
  const numeric = normalizeNumberValue(value);
  if (numeric !== null) {
    const timestamp = numeric > 1_000_000_000_000 ? numeric : numeric * 1000;
    const date = new Date(timestamp);
    if (!Number.isNaN(date.getTime())) {
      return date.toLocaleString(undefined, {
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      });
    }
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed || undefined;
  }
  return undefined;
}

function quotaWindowPeriod(raw: Record<string, unknown>): AuthBindingQuotaWindow['period'] {
  const seconds = normalizeNumberValue(
    firstValue(raw, 'limit_window_seconds', 'limitWindowSeconds')
  );
  if (seconds === 18000) return 'five-hour';
  if (seconds === 604800) return 'weekly';
  return 'unknown';
}

function buildAuthBindingQuotaWindow(
  id: string,
  raw: Record<string, unknown> | null
): AuthBindingQuotaWindow | null {
  if (!raw) return null;
  const usedPercent = normalizeNumberValue(firstValue(raw, 'used_percent', 'usedPercent'));
  const remainingPercent =
    usedPercent === null ? null : Math.max(0, Math.min(100, Math.round(100 - usedPercent)));
  return {
    id,
    period: quotaWindowPeriod(raw),
    remainingPercent,
    resetLabel: formatQuotaResetLabel(
      firstValue(raw, 'reset_at', 'resetAt', 'reset_time', 'resetTime')
    ),
  };
}

function extractAuthBindingQuotaWindows(raw: Record<string, unknown>): AuthBindingQuotaWindow[] {
  const rateLimit = firstRecordValue(raw, 'rate_limit', 'rateLimit');
  if (!rateLimit) return [];
  const windows = [
    buildAuthBindingQuotaWindow(
      'primary',
      firstRecordValue(rateLimit, 'primary_window', 'primaryWindow')
    ),
    buildAuthBindingQuotaWindow(
      'secondary',
      firstRecordValue(rateLimit, 'secondary_window', 'secondaryWindow')
    ),
  ].filter((item): item is AuthBindingQuotaWindow => item !== null);
  return windows;
}

export function buildAuthBindingOptions(
  authFiles: ReadonlyArray<Record<string, unknown>>
): AuthBindingOption[] {
  const options: AuthBindingOption[] = [];
  const seen = new Set<string>();

  for (const authFile of authFiles) {
    const authIdentity = resolveAuthBindingIdentity(authFile);
    if (!authIdentity || seen.has(authIdentity)) continue;

    const authId = extractAuthBindingId(authFile);
    const fileName = typeof authFile.name === 'string' ? authFile.name.trim() : '';
    const label = extractAuthBindingNote(authFile) || authId || authIdentity;
    const authIndex = extractAuthBindingIndex(authFile);
    const costCenter = extractAuthBindingCostCenter(authFile);
    const sourceKeys = extractAuthBindingSourceKeys(authFile);
    const quotaWindows = extractAuthBindingQuotaWindows(authFile);
    options.push({
      value: authIdentity,
      label,
      ...(fileName ? { fileName } : {}),
      ...(authId ? { authId } : {}),
      ...(authIndex ? { authIndex } : {}),
      authIdentity,
      ...(costCenter ? { costCenter } : {}),
      ...(sourceKeys.length > 0 ? { sourceKeys } : {}),
      ...(quotaWindows.length > 0 ? { quotaWindows } : {}),
    });
    seen.add(authIdentity);
  }

  return options;
}

export type RoutingBindingConfig = {
  routingStrategy: VisualConfigValues['routingStrategy'];
  defaultModelAccount: string;
};

const DEFAULT_API_KEYS_STORAGE_METADATA: ApiKeysStorageMetadata = {
  source: 'legacy',
  entryMode: 'string',
  originalEntries: [],
  syncLegacy: false,
};

function docHas(doc: YamlDocument, path: YamlPath): boolean {
  return doc.hasIn(path);
}

function ensureMapInDoc(doc: YamlDocument, path: YamlPath): void {
  const existing = doc.getIn(path, true);
  if (isMap(existing)) return;
  doc.setIn(path, doc.createNode({}));
}

function deleteIfMapEmpty(doc: YamlDocument, path: YamlPath): void {
  const value = doc.getIn(path, true);
  if (!isMap(value)) return;
  if (value.items.length === 0) doc.deleteIn(path);
}

function setApiKeyEntriesInDoc(
  doc: YamlDocument,
  entries: ProxyApiKeyEntry[],
  metadata: ApiKeysStorageMetadata,
  includeBindings: boolean
): void {
  const builtEntries = buildApiKeyEntries(entries, metadata, includeBindings);
  const keyCount = entries.length;
  const legacyKeys = entries.map((e) => e.key);

  if (metadata.source === 'auth-provider') {
    ensureMapInDoc(doc, ['auth']);
    ensureMapInDoc(doc, ['auth', 'providers']);
    ensureMapInDoc(doc, ['auth', 'providers', 'config-api-key']);

    const providerListKey = metadata.providerListKey ?? 'api-key-entries';
    const providerPath = ['auth', 'providers', 'config-api-key', providerListKey];

    if (keyCount > 0) {
      doc.setIn(providerPath, builtEntries);
    } else if (docHas(doc, providerPath)) {
      doc.deleteIn(providerPath);
    }

    deleteIfMapEmpty(doc, ['auth', 'providers', 'config-api-key']);
    deleteIfMapEmpty(doc, ['auth', 'providers']);
    deleteIfMapEmpty(doc, ['auth']);

    if (metadata.syncLegacy) {
      if (keyCount > 0) {
        doc.setIn(['api-keys'], legacyKeys);
      } else if (docHas(doc, ['api-keys'])) {
        doc.deleteIn(['api-keys']);
      }
    }
  } else if (keyCount > 0) {
    doc.setIn(['api-keys'], builtEntries);
  } else if (docHas(doc, ['api-keys'])) {
    doc.deleteIn(['api-keys']);
  }
}

export function buildApiKeyConfigMap(yamlContent: string): Record<string, ApiKeyConfigInfo> {
  try {
    const parsedRaw: unknown = parseYaml(yamlContent) || {};
    const parsed = asRecord(parsedRaw) ?? {};
    const { entries } = resolveApiKeysStorage(parsed);
    const map: Record<string, ApiKeyConfigInfo> = {};
    for (const { key, name, authIdentity } of entries) {
      map[key] = {
        name,
        ...(authIdentity ? { authIdentity } : {}),
      };
    }
    return map;
  } catch {
    return {};
  }
}

export function getRoutingBindingConfig(yamlContent: string): RoutingBindingConfig {
  try {
    const parsedRaw: unknown = parseYaml(yamlContent) || {};
    const parsed = asRecord(parsedRaw) ?? {};
    const routing = asRecord(parsed.routing);
    const rawStrategy = typeof routing?.strategy === 'string' ? routing.strategy.trim() : '';
    const routingStrategy: VisualConfigValues['routingStrategy'] =
      rawStrategy === 'fill-first'
        ? 'fill-first'
        : rawStrategy === 'sf' || rawStrategy === 'sequential-fill'
          ? 'sf'
          : rawStrategy === 'account-bind'
            ? 'account-bind'
            : 'round-robin';
    return {
      routingStrategy,
      defaultModelAccount:
        typeof routing?.['default-model-account'] === 'string'
          ? routing['default-model-account'].trim()
          : '',
    };
  } catch {
    return { routingStrategy: 'round-robin', defaultModelAccount: '' };
  }
}

export function updateApiKeyAuthBindingInYaml(
  yamlContent: string,
  apiKey: string,
  binding: Pick<ProxyApiKeyEntry, 'authIdentity'>
): string {
  try {
    const doc = parseDocument(yamlContent);
    if (doc.errors.length > 0) return yamlContent;
    if (!isMap(doc.contents)) {
      doc.contents = doc.createNode({}) as unknown as typeof doc.contents;
    }

    const parsedRaw: unknown = parseYaml(yamlContent) || {};
    const parsed = asRecord(parsedRaw) ?? {};
    const apiKeysStorage = resolveApiKeysStorage(parsed);
    const targetKey = apiKey.trim();
    if (!targetKey) return yamlContent;

    let found = false;
    const entries = apiKeysStorage.entries.map((entry) => {
      if (entry.key !== targetKey) {
        return { ...entry, id: makeClientId() };
      }
      found = true;
      return {
        ...entry,
        id: makeClientId(),
        authIdentity: binding.authIdentity?.trim() || undefined,
      };
    });

    if (!found) return yamlContent;
    setApiKeyEntriesInDoc(doc, entries, apiKeysStorage.metadata, true);
    return doc.toString({ indent: 2, lineWidth: 120, minContentWidth: 0 });
  } catch {
    return yamlContent;
  }
}

export function updateApiKeyEntriesInYaml(
  yamlContent: string,
  entries: ProxyApiKeyEntry[],
  includeBindings: boolean
): string {
  try {
    const doc = parseDocument(yamlContent);
    if (doc.errors.length > 0) return yamlContent;
    if (!isMap(doc.contents)) {
      doc.contents = doc.createNode({}) as unknown as typeof doc.contents;
    }

    const parsedRaw: unknown = parseYaml(yamlContent) || {};
    const parsed = asRecord(parsedRaw) ?? {};
    const apiKeysStorage = resolveApiKeysStorage(parsed);
    setApiKeyEntriesInDoc(doc, entries, apiKeysStorage.metadata, includeBindings);
    return doc.toString({ indent: 2, lineWidth: 120, minContentWidth: 0 });
  } catch {
    return yamlContent;
  }
}

function setBooleanInDoc(doc: YamlDocument, path: YamlPath, value: boolean): void {
  if (value) {
    doc.setIn(path, true);
    return;
  }
  if (docHas(doc, path)) doc.setIn(path, false);
}

function setStringInDoc(doc: YamlDocument, path: YamlPath, value: unknown): void {
  const safe = typeof value === 'string' ? value : '';
  const trimmed = safe.trim();
  if (trimmed !== '') {
    doc.setIn(path, safe);
    return;
  }
  // Preserve existing empty-string keys to avoid dropping template blocks/comments.
  // Only keep the key when it already exists in the YAML.
  if (docHas(doc, path)) {
    doc.setIn(path, '');
  }
}

function setIntFromStringInDoc(doc: YamlDocument, path: YamlPath, value: unknown): void {
  const safe = typeof value === 'string' ? value : '';
  const trimmed = safe.trim();
  if (trimmed === '') {
    if (docHas(doc, path)) doc.deleteIn(path);
    return;
  }

  if (!/^-?\d+$/.test(trimmed)) {
    return;
  }

  const parsed = Number(trimmed);
  if (Number.isFinite(parsed)) {
    doc.setIn(path, parsed);
    return;
  }
}

function getNonNegativeIntegerError(value: string): 'non_negative_integer' | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (!/^-?\d+$/.test(trimmed)) return 'non_negative_integer';
  return Number(trimmed) >= 0 ? undefined : 'non_negative_integer';
}

function getPortError(value: string): 'port_range' | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (!/^\d+$/.test(trimmed)) return 'port_range';
  const parsed = Number(trimmed);
  return parsed >= 1 && parsed <= 65535 ? undefined : 'port_range';
}

function getPercentageError(value: string): 'percentage_range' | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (!/^\d+$/.test(trimmed)) return 'percentage_range';
  const parsed = Number(trimmed);
  return parsed >= 0 && parsed <= 100 ? undefined : 'percentage_range';
}

export function getVisualConfigValidationErrors(
  values: VisualConfigValues
): VisualConfigValidationErrors {
  return {
    port: getPortError(values.port),
    logsMaxTotalSizeMb: getNonNegativeIntegerError(values.logsMaxTotalSizeMb),
    requestRetry: getNonNegativeIntegerError(values.requestRetry),
    maxRetryInterval: getNonNegativeIntegerError(values.maxRetryInterval),
    quotaWarningThreshold: getPercentageError(values.quotaWarningThreshold),
    'streaming.keepaliveSeconds': getNonNegativeIntegerError(values.streaming.keepaliveSeconds),
    'streaming.bootstrapRetries': getNonNegativeIntegerError(values.streaming.bootstrapRetries),
    'streaming.nonstreamKeepaliveInterval': getNonNegativeIntegerError(
      values.streaming.nonstreamKeepaliveInterval
    ),
  };
}

export function getPayloadParamValidationError(
  param: PayloadParamEntry
): PayloadParamValidationErrorCode | undefined {
  const trimmedValue = param.value.trim();

  switch (param.valueType) {
    case 'number': {
      if (!trimmedValue) return 'payload_invalid_number';
      const parsed = Number(trimmedValue);
      return Number.isFinite(parsed) ? undefined : 'payload_invalid_number';
    }
    case 'boolean': {
      const normalized = trimmedValue.toLowerCase();
      return normalized === 'true' || normalized === 'false'
        ? undefined
        : 'payload_invalid_boolean';
    }
    case 'json': {
      if (!trimmedValue) return 'payload_invalid_json';
      try {
        JSON.parse(param.value);
        return undefined;
      } catch {
        return 'payload_invalid_json';
      }
    }
    default:
      return undefined;
  }
}

function hasPayloadParamValidationErrors(rules: PayloadRule[]): boolean {
  return rules.some((rule) =>
    rule.params.some((param) => Boolean(getPayloadParamValidationError(param)))
  );
}

function deepClone<T>(value: T): T {
  if (typeof structuredClone === 'function') return structuredClone(value);
  return JSON.parse(JSON.stringify(value)) as T;
}

function parsePayloadParamValue(raw: unknown): { valueType: PayloadParamValueType; value: string } {
  if (typeof raw === 'number') {
    return { valueType: 'number', value: String(raw) };
  }

  if (typeof raw === 'boolean') {
    return { valueType: 'boolean', value: String(raw) };
  }

  if (raw === null || typeof raw === 'object') {
    try {
      const json = JSON.stringify(raw, null, 2);
      return { valueType: 'json', value: json ?? 'null' };
    } catch {
      return { valueType: 'json', value: String(raw) };
    }
  }

  return { valueType: 'string', value: String(raw ?? '') };
}

const PAYLOAD_PROTOCOL_VALUES = [
  'openai',
  'openai-response',
  'gemini',
  'claude',
  'codex',
  'antigravity',
] as const;
type PayloadProtocol = (typeof PAYLOAD_PROTOCOL_VALUES)[number];

function parsePayloadProtocol(raw: unknown): PayloadProtocol | undefined {
  if (typeof raw !== 'string') return undefined;
  return PAYLOAD_PROTOCOL_VALUES.includes(raw as PayloadProtocol)
    ? (raw as PayloadProtocol)
    : undefined;
}

function parsePayloadRules(rules: unknown): PayloadRule[] {
  if (!Array.isArray(rules)) return [];

  return rules.map((rule, index) => {
    const record = asRecord(rule) ?? {};

    const modelsRaw = record.models;
    const models = Array.isArray(modelsRaw)
      ? modelsRaw.map((model, modelIndex) => {
          const modelRecord = asRecord(model);
          const nameRaw =
            typeof model === 'string' ? model : (modelRecord?.name ?? modelRecord?.id ?? '');
          const name = typeof nameRaw === 'string' ? nameRaw : String(nameRaw ?? '');
          return {
            id: `model-${index}-${modelIndex}`,
            name,
            protocol: parsePayloadProtocol(modelRecord?.protocol),
          };
        })
      : [];

    const paramsRecord = asRecord(record.params);
    const params = paramsRecord
      ? Object.entries(paramsRecord).map(([path, value], pIndex) => {
          const parsedValue = parsePayloadParamValue(value);
          return {
            id: `param-${index}-${pIndex}`,
            path,
            valueType: parsedValue.valueType,
            value: parsedValue.value,
          };
        })
      : [];

    return { id: `payload-rule-${index}`, models, params };
  });
}

function parsePayloadFilterRules(rules: unknown): PayloadFilterRule[] {
  if (!Array.isArray(rules)) return [];

  return rules.map((rule, index) => {
    const record = asRecord(rule) ?? {};

    const modelsRaw = record.models;
    const models = Array.isArray(modelsRaw)
      ? modelsRaw.map((model, modelIndex) => {
          const modelRecord = asRecord(model);
          const nameRaw =
            typeof model === 'string' ? model : (modelRecord?.name ?? modelRecord?.id ?? '');
          const name = typeof nameRaw === 'string' ? nameRaw : String(nameRaw ?? '');
          return {
            id: `filter-model-${index}-${modelIndex}`,
            name,
            protocol: parsePayloadProtocol(modelRecord?.protocol),
          };
        })
      : [];

    const paramsRaw = record.params;
    const params = Array.isArray(paramsRaw) ? paramsRaw.map(String) : [];

    return { id: `payload-filter-rule-${index}`, models, params };
  });
}

function serializePayloadRulesForYaml(rules: PayloadRule[]): Array<Record<string, unknown>> {
  return rules
    .map((rule) => {
      const models = (rule.models || [])
        .filter((m) => m.name?.trim())
        .map((m) => {
          const obj: Record<string, unknown> = { name: m.name.trim() };
          if (m.protocol) obj.protocol = m.protocol;
          return obj;
        });

      const params: Record<string, unknown> = {};
      for (const param of rule.params || []) {
        if (!param.path?.trim()) continue;
        let value: unknown = param.value;
        if (param.valueType === 'number') {
          const num = Number(param.value);
          value = Number.isFinite(num) ? num : param.value;
        } else if (param.valueType === 'boolean') {
          value = param.value === 'true';
        } else if (param.valueType === 'json') {
          try {
            value = JSON.parse(param.value);
          } catch {
            value = param.value;
          }
        }
        params[param.path.trim()] = value;
      }

      return { models, params };
    })
    .filter((rule) => rule.models.length > 0);
}

function serializePayloadFilterRulesForYaml(
  rules: PayloadFilterRule[]
): Array<Record<string, unknown>> {
  return rules
    .map((rule) => {
      const models = (rule.models || [])
        .filter((m) => m.name?.trim())
        .map((m) => {
          const obj: Record<string, unknown> = { name: m.name.trim() };
          if (m.protocol) obj.protocol = m.protocol;
          return obj;
        });

      const params = (Array.isArray(rule.params) ? rule.params : [])
        .map((path) => String(path).trim())
        .filter(Boolean);

      return { models, params };
    })
    .filter((rule) => rule.models.length > 0);
}

export function useVisualConfig() {
  const [visualValues, setVisualValuesState] = useState<VisualConfigValues>({
    ...DEFAULT_VISUAL_VALUES,
  });

  const [baselineValues, setBaselineValues] = useState<VisualConfigValues>({
    ...DEFAULT_VISUAL_VALUES,
  });
  const [visualParseError, setVisualParseError] = useState<string | null>(null);
  const [apiKeysStorageMetadata, setApiKeysStorageMetadata] = useState<ApiKeysStorageMetadata>(
    DEFAULT_API_KEYS_STORAGE_METADATA
  );
  const visualValidationErrors = useMemo(
    () => getVisualConfigValidationErrors(visualValues),
    [visualValues]
  );
  const visualHasPayloadValidationErrors = useMemo(
    () =>
      hasPayloadParamValidationErrors(visualValues.payloadDefaultRules) ||
      hasPayloadParamValidationErrors(visualValues.payloadOverrideRules),
    [visualValues.payloadDefaultRules, visualValues.payloadOverrideRules]
  );

  const visualDirty = useMemo(() => {
    return JSON.stringify(visualValues) !== JSON.stringify(baselineValues);
  }, [baselineValues, visualValues]);

  const loadVisualValuesFromYaml = useCallback((yamlContent: string) => {
    try {
      const document = parseDocument(yamlContent);
      if (document.errors.length > 0) {
        throw new Error(document.errors[0]?.message ?? 'Invalid YAML');
      }

      const parsedRaw: unknown = parseYaml(yamlContent) || {};
      const parsed = asRecord(parsedRaw) ?? {};
      const tls = asRecord(parsed.tls);
      const remoteManagement = asRecord(parsed['remote-management']);
      const quotaWarning = asRecord(parsed['quota-warning']);
      const routing = asRecord(parsed.routing);
      const payload = asRecord(parsed.payload);
      const streaming = asRecord(parsed.streaming);
      const apiKeysStorage = resolveApiKeysStorage(parsed);

      const newValues: VisualConfigValues = {
        host: typeof parsed.host === 'string' ? parsed.host : '',
        port: String(parsed.port ?? ''),

        tlsEnable: Boolean(tls?.enable),
        tlsCert: typeof tls?.cert === 'string' ? tls.cert : '',
        tlsKey: typeof tls?.key === 'string' ? tls.key : '',

        rmAllowRemote: Boolean(remoteManagement?.['allow-remote']),
        rmSecretKey:
          typeof remoteManagement?.['secret-key'] === 'string'
            ? remoteManagement['secret-key']
            : '',
        rmDisableControlPanel: Boolean(remoteManagement?.['disable-control-panel']),
        rmPanelReleaseUrl: getRemoteManagementPanelReleaseURL(remoteManagement),

        authDir: typeof parsed['auth-dir'] === 'string' ? parsed['auth-dir'] : '',
        apiKeyEntries: apiKeysStorage.entries.map((e) => ({ ...e, id: makeClientId() })),

        debug: Boolean(parsed.debug),
        commercialMode: Boolean(parsed['commercial-mode']),
        loggingToFile: Boolean(parsed['logging-to-file']),
        logsMaxTotalSizeMb: String(parsed['logs-max-total-size-mb'] ?? ''),
        usageStatisticsEnabled: Boolean(parsed['usage-statistics-enabled']),

        proxyUrl: typeof parsed['proxy-url'] === 'string' ? parsed['proxy-url'] : '',
        forceModelPrefix: Boolean(parsed['force-model-prefix']),
        requestRetry: String(parsed['request-retry'] ?? ''),
        maxRetryInterval: String(parsed['max-retry-interval'] ?? ''),
        wsAuth: Boolean(parsed['ws-auth']),

        quotaWarningWebhookUrl:
          typeof quotaWarning?.['webhook-url'] === 'string' ? quotaWarning['webhook-url'] : '',
        quotaWarningThreshold: String(quotaWarning?.threshold ?? ''),

        routingStrategy:
          routing?.strategy === 'fill-first'
            ? 'fill-first'
            : routing?.strategy === 'sf' || routing?.strategy === 'sequential-fill'
              ? 'sf'
              : routing?.strategy === 'account-bind'
                ? 'account-bind'
                : 'round-robin',

        defaultModelAccount:
          typeof routing?.['default-model-account'] === 'string'
            ? routing['default-model-account']
            : '',

        payloadDefaultRules: parsePayloadRules(payload?.default),
        payloadOverrideRules: parsePayloadRules(payload?.override),
        payloadFilterRules: parsePayloadFilterRules(payload?.filter),

        streaming: {
          keepaliveSeconds: String(streaming?.['keepalive-seconds'] ?? ''),
          bootstrapRetries: String(streaming?.['bootstrap-retries'] ?? ''),
          nonstreamKeepaliveInterval: String(parsed['nonstream-keepalive-interval'] ?? ''),
        },
      };

      setVisualValuesState(newValues);
      setBaselineValues(deepClone(newValues));
      setApiKeysStorageMetadata(apiKeysStorage.metadata);
      setVisualParseError(null);
      return { ok: true as const };
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Invalid YAML';
      setVisualParseError(message);
      return { ok: false as const, error: message };
    }
  }, []);

  const applyVisualChangesToYaml = useCallback(
    (currentYaml: string): string => {
      try {
        const doc = parseDocument(currentYaml);
        if (doc.errors.length > 0) return currentYaml;
        if (!isMap(doc.contents)) {
          doc.contents = doc.createNode({}) as unknown as typeof doc.contents;
        }
        const values = visualValues;

        setStringInDoc(doc, ['host'], values.host);
        setIntFromStringInDoc(doc, ['port'], values.port);

        if (
          docHas(doc, ['tls']) ||
          values.tlsEnable ||
          values.tlsCert.trim() ||
          values.tlsKey.trim()
        ) {
          ensureMapInDoc(doc, ['tls']);
          setBooleanInDoc(doc, ['tls', 'enable'], values.tlsEnable);
          setStringInDoc(doc, ['tls', 'cert'], values.tlsCert);
          setStringInDoc(doc, ['tls', 'key'], values.tlsKey);
          deleteIfMapEmpty(doc, ['tls']);
        }

        if (
          docHas(doc, ['remote-management']) ||
          values.rmAllowRemote ||
          values.rmSecretKey.trim() ||
          values.rmDisableControlPanel ||
          values.rmPanelReleaseUrl.trim()
        ) {
          ensureMapInDoc(doc, ['remote-management']);
          setBooleanInDoc(doc, ['remote-management', 'allow-remote'], values.rmAllowRemote);
          setStringInDoc(doc, ['remote-management', 'secret-key'], values.rmSecretKey);
          setBooleanInDoc(
            doc,
            ['remote-management', 'disable-control-panel'],
            values.rmDisableControlPanel
          );
          setRemoteManagementPanelReleaseURLInDoc(doc, values.rmPanelReleaseUrl);
          deleteIfMapEmpty(doc, ['remote-management']);
        }

        setStringInDoc(doc, ['auth-dir'], values.authDir);
        const includeApiKeyBindings = values.routingStrategy === 'account-bind';
        const hasApiKeyBindings = values.apiKeyEntries.some(({ authIdentity }) =>
          Boolean(authIdentity?.trim())
        );
        const apiKeyEntriesChanged =
          JSON.stringify(
            values.apiKeyEntries.map(({ key, name, authIdentity }) => ({
              key,
              name,
              authIdentity,
            }))
          ) !==
          JSON.stringify(
            baselineValues.apiKeyEntries.map(({ key, name, authIdentity }) => ({
              key,
              name,
              authIdentity,
            }))
          );
        if (apiKeyEntriesChanged || (!includeApiKeyBindings && hasApiKeyBindings)) {
          setApiKeyEntriesInDoc(
            doc,
            values.apiKeyEntries,
            apiKeysStorageMetadata,
            includeApiKeyBindings
          );
        }

        setBooleanInDoc(doc, ['debug'], values.debug);

        setBooleanInDoc(doc, ['commercial-mode'], values.commercialMode);
        setBooleanInDoc(doc, ['logging-to-file'], values.loggingToFile);
        setIntFromStringInDoc(doc, ['logs-max-total-size-mb'], values.logsMaxTotalSizeMb);
        setBooleanInDoc(doc, ['usage-statistics-enabled'], values.usageStatisticsEnabled);

        setStringInDoc(doc, ['proxy-url'], values.proxyUrl);
        setBooleanInDoc(doc, ['force-model-prefix'], values.forceModelPrefix);
        setIntFromStringInDoc(doc, ['request-retry'], values.requestRetry);
        setIntFromStringInDoc(doc, ['max-retry-interval'], values.maxRetryInterval);
        setBooleanInDoc(doc, ['ws-auth'], values.wsAuth);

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

        if (docHas(doc, ['routing']) || values.routingStrategy !== 'round-robin') {
          ensureMapInDoc(doc, ['routing']);
          doc.setIn(['routing', 'strategy'], values.routingStrategy);
          if (values.routingStrategy === 'account-bind') {
            setStringInDoc(doc, ['routing', 'default-model-account'], values.defaultModelAccount);
          } else if (docHas(doc, ['routing', 'default-model-account'])) {
            doc.deleteIn(['routing', 'default-model-account']);
          }
          deleteIfMapEmpty(doc, ['routing']);
        }

        const keepaliveSeconds =
          typeof values.streaming?.keepaliveSeconds === 'string'
            ? values.streaming.keepaliveSeconds
            : '';
        const bootstrapRetries =
          typeof values.streaming?.bootstrapRetries === 'string'
            ? values.streaming.bootstrapRetries
            : '';
        const nonstreamKeepaliveInterval =
          typeof values.streaming?.nonstreamKeepaliveInterval === 'string'
            ? values.streaming.nonstreamKeepaliveInterval
            : '';

        const streamingDefined =
          docHas(doc, ['streaming']) || keepaliveSeconds.trim() || bootstrapRetries.trim();
        if (streamingDefined) {
          ensureMapInDoc(doc, ['streaming']);
          setIntFromStringInDoc(doc, ['streaming', 'keepalive-seconds'], keepaliveSeconds);
          setIntFromStringInDoc(doc, ['streaming', 'bootstrap-retries'], bootstrapRetries);
          deleteIfMapEmpty(doc, ['streaming']);
        }

        setIntFromStringInDoc(doc, ['nonstream-keepalive-interval'], nonstreamKeepaliveInterval);

        if (
          docHas(doc, ['payload']) ||
          values.payloadDefaultRules.length > 0 ||
          values.payloadOverrideRules.length > 0 ||
          values.payloadFilterRules.length > 0
        ) {
          ensureMapInDoc(doc, ['payload']);
          if (values.payloadDefaultRules.length > 0) {
            doc.setIn(
              ['payload', 'default'],
              serializePayloadRulesForYaml(values.payloadDefaultRules)
            );
          } else if (docHas(doc, ['payload', 'default'])) {
            doc.deleteIn(['payload', 'default']);
          }
          if (values.payloadOverrideRules.length > 0) {
            doc.setIn(
              ['payload', 'override'],
              serializePayloadRulesForYaml(values.payloadOverrideRules)
            );
          } else if (docHas(doc, ['payload', 'override'])) {
            doc.deleteIn(['payload', 'override']);
          }
          if (values.payloadFilterRules.length > 0) {
            doc.setIn(
              ['payload', 'filter'],
              serializePayloadFilterRulesForYaml(values.payloadFilterRules)
            );
          } else if (docHas(doc, ['payload', 'filter'])) {
            doc.deleteIn(['payload', 'filter']);
          }
          deleteIfMapEmpty(doc, ['payload']);
        }

        return doc.toString({ indent: 2, lineWidth: 120, minContentWidth: 0 });
      } catch {
        return currentYaml;
      }
    },
    [apiKeysStorageMetadata, baselineValues, visualValues]
  );

  const setVisualValues = useCallback((newValues: Partial<VisualConfigValues>) => {
    setVisualValuesState((prev) => {
      const next: VisualConfigValues = { ...prev, ...newValues } as VisualConfigValues;
      if (newValues.streaming) {
        next.streaming = { ...prev.streaming, ...newValues.streaming };
      }
      return next;
    });
  }, []);

  return {
    visualValues,
    visualDirty,
    visualParseError,
    visualValidationErrors,
    visualHasPayloadValidationErrors,
    loadVisualValuesFromYaml,
    applyVisualChangesToYaml,
    setVisualValues,
  };
}

export const VISUAL_CONFIG_PROTOCOL_OPTIONS = [
  {
    value: '',
    labelKey: 'config_management.visual.payload_rules.provider_default',
    defaultLabel: 'Default',
  },
  {
    value: 'openai',
    labelKey: 'config_management.visual.payload_rules.provider_openai',
    defaultLabel: 'OpenAI',
  },
  {
    value: 'openai-response',
    labelKey: 'config_management.visual.payload_rules.provider_openai_response',
    defaultLabel: 'OpenAI Response',
  },
  {
    value: 'gemini',
    labelKey: 'config_management.visual.payload_rules.provider_gemini',
    defaultLabel: 'Gemini',
  },
  {
    value: 'claude',
    labelKey: 'config_management.visual.payload_rules.provider_claude',
    defaultLabel: 'Claude',
  },
  {
    value: 'codex',
    labelKey: 'config_management.visual.payload_rules.provider_codex',
    defaultLabel: 'Codex',
  },
  {
    value: 'antigravity',
    labelKey: 'config_management.visual.payload_rules.provider_antigravity',
    defaultLabel: 'Antigravity',
  },
] as const;

export const VISUAL_CONFIG_PAYLOAD_VALUE_TYPE_OPTIONS = [
  {
    value: 'string',
    labelKey: 'config_management.visual.payload_rules.value_type_string',
    defaultLabel: 'String',
  },
  {
    value: 'number',
    labelKey: 'config_management.visual.payload_rules.value_type_number',
    defaultLabel: 'Number',
  },
  {
    value: 'boolean',
    labelKey: 'config_management.visual.payload_rules.value_type_boolean',
    defaultLabel: 'Boolean',
  },
  {
    value: 'json',
    labelKey: 'config_management.visual.payload_rules.value_type_json',
    defaultLabel: 'JSON',
  },
] as const satisfies ReadonlyArray<{
  value: PayloadParamValueType;
  labelKey: string;
  defaultLabel: string;
}>;
