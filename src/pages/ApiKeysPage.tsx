import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Card } from '@/components/ui/Card';
import { ApiKeysCardEditor } from '@/components/config/VisualConfigEditorBlocks';
import {
  buildAuthBindingOptions,
  useVisualConfig,
} from '@/hooks/useVisualConfig';
import { apiKeysApi, authFilesApi, configFileApi } from '@/services/api';
import { useAuthStore, useNotificationStore } from '@/stores';
import type { ApiKeyRecord } from '@/services/api';
import type { AuthFileItem } from '@/types/authFile';
import type { AuthBindingOption, ProxyApiKeyEntry } from '@/types/visualConfig';
import { makeClientId } from '@/types/visualConfig';
import styles from './ApiKeysPage.module.scss';

const API_KEY_FILTER_STORAGE_KEY = 'api-keys:auth-binding-filter';

const CONFIG_SAVE_ERROR_TRANSLATIONS: Record<string, string> = {
  config_conflict: 'notification.config_conflict',
  'config version is missing; reload before saving': 'notification.config_version_missing',
};

function toApiKeyEntries(records: ApiKeyRecord[]): ProxyApiKeyEntry[] {
  return records.map((record) => ({
    id: makeClientId(),
    key: record['api-key'],
    name: record.name ?? '',
    ...(record.auth_identity ? { authIdentity: record.auth_identity } : {}),
  }));
}

export function ApiKeysPage() {
  const { t } = useTranslation();
  const showNotification = useNotificationStore((state) => state.showNotification);
  const connectionStatus = useAuthStore((state) => state.connectionStatus);
  const {
    visualValues,
    loadVisualValuesFromYaml,
    setVisualValues,
  } = useVisualConfig();

  const [authFiles, setAuthFiles] = useState<AuthFileItem[]>([]);
  const [apiKeyRecords, setApiKeyRecords] = useState<ApiKeyRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const disableControls = connectionStatus !== 'connected' || loading || saving;
  const isAccountBind = visualValues.routingStrategy === 'account-bind';
  const authBindingOptions = useMemo<AuthBindingOption[]>(
    () => buildAuthBindingOptions(authFiles),
    [authFiles]
  );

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

  const handleApiKeyEntriesChange = async (apiKeyEntries: ProxyApiKeyEntry[]) => {
    setVisualValues({ apiKeyEntries });
    setSaving(true);
    try {
      const existingRecordsByKey = new Map(
        apiKeyRecords.map((record) => [record['api-key'], record])
      );
      const records = apiKeyEntries.map<ApiKeyRecord>(({ key, name, authIdentity }) => {
        const existing = existingRecordsByKey.get(key);
        return {
          'api-key': key,
          ...(name.trim() ? { name: name.trim() } : {}),
          ...(isAccountBind && authIdentity?.trim()
            ? { auth_identity: authIdentity.trim() }
            : {}),
          ...(existing?.tags ? { tags: existing.tags } : {}),
        };
      });
      const savedRecords = await apiKeysApi.replaceRecords(records);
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
            authBindingFilterStorageKey={API_KEY_FILTER_STORAGE_KEY}
          />
        )}
      </Card>
    </div>
  );
}
