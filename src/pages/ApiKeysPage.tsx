import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Card } from '@/components/ui/Card';
import { ApiKeysCardEditor } from '@/components/config/VisualConfigEditorBlocks';
import { refreshAuthFilesQuota } from '@/features/authFiles/quota';
import {
  buildAuthBindingOptions,
  resolveAuthBindingIdentity,
  useVisualConfig,
} from '@/hooks/useVisualConfig';
import { apiKeysApi, authFilesApi, configFileApi } from '@/services/api';
import { useAuthStore, useNotificationStore, useQuotaStore } from '@/stores';
import type { ApiKeyRecord } from '@/services/api';
import type { AuthFileItem, CodexQuotaState, CodexQuotaWindow } from '@/types';
import type { AuthBindingOption, ProxyApiKeyEntry } from '@/types/visualConfig';
import { makeClientId } from '@/types/visualConfig';
import styles from './ApiKeysPage.module.scss';

const CONFIG_SAVE_ERROR_TRANSLATIONS: Record<string, string> = {
  config_conflict: 'notification.config_conflict',
  'config version is missing; reload before saving': 'notification.config_version_missing',
};

function toApiKeyEntries(records: ApiKeyRecord[]): ProxyApiKeyEntry[] {
  return records.map((record) => ({
    id: makeClientId(),
    ...(record.id !== undefined ? { recordId: record.id } : {}),
    key: record['api-key'],
    name: record.name ?? '',
    ...(record.auth_identity ? { authIdentity: record.auth_identity } : {}),
    ...(record.tags?.length ? { tags: record.tags } : {}),
  }));
}

function normalizeTags(tags?: string[]): string[] {
  return (tags ?? []).map((tag) => tag.trim()).filter(Boolean);
}

function sameStringArray(left?: string[], right?: string[]): boolean {
  const normalizedLeft = normalizeTags(left);
  const normalizedRight = normalizeTags(right);
  return (
    normalizedLeft.length === normalizedRight.length &&
    normalizedLeft.every((value, index) => value === normalizedRight[index])
  );
}

function isSameApiKeyEntry(left: ProxyApiKeyEntry, right: ProxyApiKeyEntry): boolean {
  return (
    left.key === right.key &&
    left.name === right.name &&
    (left.authIdentity ?? '') === (right.authIdentity ?? '') &&
    sameStringArray(left.tags, right.tags)
  );
}

function extractAuthFileIdentity(file: AuthFileItem): string {
  return resolveAuthBindingIdentity(file as Record<string, unknown>);
}

function resolveQuotaWindowPeriod(
  window: CodexQuotaWindow
): NonNullable<AuthBindingOption['quotaWindows']>[number]['period'] {
  const labelKey = window.labelKey ?? '';
  const id = window.id.toLowerCase();
  if (id.includes('weekly') || labelKey.includes('secondary_window')) {
    return 'weekly';
  }
  if (id.includes('five-hour') || labelKey.includes('primary_window')) {
    return 'five-hour';
  }
  return 'unknown';
}

function toAuthBindingQuotaWindows(
  quota?: CodexQuotaState
): NonNullable<AuthBindingOption['quotaWindows']> {
  if (quota?.status !== 'success') return [];

  return quota.windows
    .filter((window) => window.id === 'five-hour' || window.id === 'weekly')
    .map((window) => {
      const period = resolveQuotaWindowPeriod(window);
      const usedPercent = window.usedPercent;
      const remainingPercent =
        usedPercent === null ? null : Math.round(Math.max(0, Math.min(100, 100 - usedPercent)));
      const resetLabel = window.resetLabel && window.resetLabel !== '-' ? window.resetLabel : '';
      if (remainingPercent === null && !resetLabel) return null;

      return {
        id: window.id,
        period,
        remainingPercent,
        ...(resetLabel ? { resetLabel } : {}),
      };
    })
    .filter((window): window is NonNullable<AuthBindingOption['quotaWindows']>[number] =>
      Boolean(window)
    );
}

export function ApiKeysPage() {
  const { t } = useTranslation();
  const showNotification = useNotificationStore((state) => state.showNotification);
  const connectionStatus = useAuthStore((state) => state.connectionStatus);
  const codexQuota = useQuotaStore((state) => state.codexQuota);
  const { visualValues, loadVisualValuesFromYaml, setVisualValues } = useVisualConfig();

  const [authFiles, setAuthFiles] = useState<AuthFileItem[]>([]);
  const [apiKeyRecords, setApiKeyRecords] = useState<ApiKeyRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const disableControls = connectionStatus !== 'connected' || loading || saving;
  const isAccountBind = visualValues.routingStrategy === 'account-bind';
  const authBindingOptions = useMemo<AuthBindingOption[]>(() => {
    const fileByIdentity = new Map(
      authFiles
        .map((file) => [extractAuthFileIdentity(file), file] as const)
        .filter(([identity]) => identity)
    );
    return buildAuthBindingOptions(authFiles).map((option) => {
      const authFile = fileByIdentity.get(option.authIdentity ?? option.value);
      const quotaWindows = authFile ? toAuthBindingQuotaWindows(codexQuota[authFile.name]) : [];
      return quotaWindows.length > 0 ? { ...option, quotaWindows } : option;
    });
  }, [authFiles, codexQuota]);

  const getConfigSaveErrorMessage = useCallback(
    (err: unknown): string => {
      const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
      const translationKey = CONFIG_SAVE_ERROR_TRANSLATIONS[raw];
      return translationKey ? t(translationKey) : raw;
    },
    [t]
  );

  const loadPageData = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [snapshot, authFilesResponse, apiKeyRecordsResponse] = await Promise.all([
        configFileApi.fetchConfigYamlSnapshot(),
        authFilesApi.list(),
        apiKeysApi.listRecords(),
      ]);
      const loadResult = loadVisualValuesFromYaml(snapshot.content);
      if (!loadResult.ok) {
        throw new Error(loadResult.error);
      }
      setApiKeyRecords(apiKeyRecordsResponse);
      setVisualValues({ apiKeyEntries: toApiKeyEntries(apiKeyRecordsResponse) });
      setAuthFiles(authFilesResponse.files ?? []);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : t('api_keys.load_failed');
      setError(message);
      showNotification(`${t('api_keys.load_failed')}: ${message}`, 'error');
    } finally {
      setLoading(false);
    }
  }, [loadVisualValuesFromYaml, setVisualValues, showNotification, t]);

  useEffect(() => {
    loadPageData();
  }, [loadPageData]);

  useEffect(() => {
    if (loading || connectionStatus !== 'connected' || authFiles.length === 0) return;
    void refreshAuthFilesQuota(authFiles, t);
  }, [authFiles, connectionStatus, loading, t]);

  const handleApiKeyEntriesChange = async (apiKeyEntries: ProxyApiKeyEntry[]) => {
    const previousEntries = visualValues.apiKeyEntries;
    setVisualValues({ apiKeyEntries });
    setSaving(true);
    try {
      const existingRecordsByKey = new Map(
        apiKeyRecords.map((record) => [record['api-key'], record])
      );
      const previousById = new Map(previousEntries.map((entry, index) => [entry.id, { entry, index }]));
      const toRecord = (
        { recordId, key, name, authIdentity, tags }: ProxyApiKeyEntry,
        previous?: ProxyApiKeyEntry
      ): ApiKeyRecord => {
        const existing = existingRecordsByKey.get(key);
        const normalizedTags = normalizeTags(tags ?? existing?.tags ?? previous?.tags);
        return {
          ...(recordId !== undefined ? { id: recordId } : {}),
          'api-key': key,
          ...(name.trim() ? { name: name.trim() } : {}),
          ...(isAccountBind && authIdentity?.trim() ? { auth_identity: authIdentity.trim() } : {}),
          ...(normalizedTags.length ? { tags: normalizedTags } : {}),
        };
      };
      const nextIds = new Set(apiKeyEntries.map((entry) => entry.id));
      const deletedItems = previousEntries
        .map((entry, index) => ({ entry, index }))
        .filter(({ entry }) => !nextIds.has(entry.id))
        .sort((left, right) => right.index - left.index);
      const upsertItems = apiKeyEntries
        .map((entry, index) => {
          const previous = previousById.get(entry.id);
          if (previous && isSameApiKeyEntry(previous.entry, entry)) return null;
          return { entry, index };
        })
        .filter((item): item is { entry: ProxyApiKeyEntry; index: number } => Boolean(item));

      let savedRecords: ApiKeyRecord[] = apiKeyRecords;
      for (const { entry, index } of deletedItems) {
        savedRecords = await apiKeysApi.deleteRecord(toRecord(entry, entry), index);
      }
      for (const { entry, index } of upsertItems) {
        const previous = previousById.get(entry.id);
        if (previous && previous.entry.key !== entry.key && entry.recordId === undefined) {
          savedRecords = await apiKeysApi.deleteRecord(
            toRecord(previous.entry, previous.entry),
            previous.index
          );
        }
        const record = toRecord(entry, previous?.entry);
        savedRecords = previous
          ? await apiKeysApi.updateRecord(index, record)
          : await apiKeysApi.createRecord(record);
      }
      setApiKeyRecords(savedRecords);
      setVisualValues({ apiKeyEntries: toApiKeyEntries(savedRecords) });
      showNotification(t('config_management.save_success'), 'success');
    } catch (err: unknown) {
      const message = getConfigSaveErrorMessage(err);
      showNotification(
        message ? `${t('notification.save_failed')}: ${message}` : t('notification.save_failed'),
        'error'
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className={styles.container}>
      <div className={styles.pageHeader}>
        <h1 className={styles.pageTitle}>{t('api_keys.title')}</h1>
        <p className={styles.description}>{t('api_keys.description')}</p>
      </div>

      {error && <div className={styles.errorBox}>{error}</div>}

      <Card>
        {loading ? (
          <div className={styles.loadingBox}>{t('config_management.status_loading')}</div>
        ) : (
          <ApiKeysCardEditor
            value={visualValues.apiKeyEntries}
            disabled={disableControls}
            onChange={handleApiKeyEntriesChange}
            isAccountBind={isAccountBind}
            authBindingOptions={authBindingOptions}
            defaultModelAccount={visualValues.defaultModelAccount}
            enableAuthBindingFilter
          />
        )}
      </Card>
    </div>
  );
}
