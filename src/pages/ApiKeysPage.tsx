import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { ApiKeysCardEditor } from '@/components/config/VisualConfigEditorBlocks';
import {
  buildAuthBindingOptions,
  updateApiKeyEntriesInYaml,
  useVisualConfig,
} from '@/hooks/useVisualConfig';
import { authFilesApi, configFileApi } from '@/services/api';
import { useAuthStore, useNotificationStore } from '@/stores';
import type { AuthFileItem } from '@/types/authFile';
import type { AuthBindingOption, ProxyApiKeyEntry } from '@/types/visualConfig';
import styles from './ApiKeysPage.module.scss';

const API_KEY_FILTER_STORAGE_KEY = 'api-keys:auth-binding-filter';

const CONFIG_SAVE_ERROR_TRANSLATIONS: Record<string, string> = {
  config_conflict: 'notification.config_conflict',
  'config version is missing; reload before saving': 'notification.config_version_missing',
};

export function ApiKeysPage() {
  const { t } = useTranslation();
  const showNotification = useNotificationStore((state) => state.showNotification);
  const connectionStatus = useAuthStore((state) => state.connectionStatus);
  const {
    visualValues,
    visualDirty,
    loadVisualValuesFromYaml,
    setVisualValues,
  } = useVisualConfig();

  const [authFiles, setAuthFiles] = useState<AuthFileItem[]>([]);
  const [serverYaml, setServerYaml] = useState('');
  const [configHash, setConfigHash] = useState('');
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
      const [snapshot, authFilesResponse] = await Promise.all([
        configFileApi.fetchConfigYamlSnapshot(),
        authFilesApi.list(),
      ]);
      const loadResult = loadVisualValuesFromYaml(snapshot.content);
      if (!loadResult.ok) {
        throw new Error(loadResult.error);
      }
      setServerYaml(snapshot.content);
      setConfigHash(snapshot.hash);
      setAuthFiles(authFilesResponse.files ?? []);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : t('api_keys.load_failed');
      setError(message);
      showNotification(`${t('api_keys.load_failed')}: ${message}`, 'error');
    } finally {
      setLoading(false);
    }
  }, [loadVisualValuesFromYaml, showNotification, t]);

  useEffect(() => {
    loadPageData();
  }, [loadPageData]);

  const handleApiKeyEntriesChange = (apiKeyEntries: ProxyApiKeyEntry[]) => {
    setVisualValues({ apiKeyEntries });
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const nextYaml = updateApiKeyEntriesInYaml(
        serverYaml,
        visualValues.apiKeyEntries,
        isAccountBind
      );

      if (nextYaml === serverYaml) {
        loadVisualValuesFromYaml(serverYaml);
        showNotification(t('config_management.diff.no_changes'), 'info');
        return;
      }

      await configFileApi.saveConfigYaml(nextYaml, configHash);
      const refreshedSnapshot = await configFileApi.fetchConfigYamlSnapshot();
      setServerYaml(refreshedSnapshot.content);
      setConfigHash(refreshedSnapshot.hash);
      loadVisualValuesFromYaml(refreshedSnapshot.content);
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
        <div className={styles.pageTitleGroup}>
          <h1 className={styles.pageTitle}>{t('api_keys.title')}</h1>
          <p className={styles.description}>{t('api_keys.description')}</p>
        </div>
        <div className={styles.headerActions}>
          <Button variant="secondary" size="sm" onClick={loadPageData} disabled={loading || saving}>
            {t('common.refresh')}
          </Button>
          <Button
            size="sm"
            onClick={handleSave}
            disabled={disableControls || !visualDirty}
            loading={saving}
          >
            {t('config_management.save')}
          </Button>
        </div>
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
