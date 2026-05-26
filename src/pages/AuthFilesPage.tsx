import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router-dom';
import { animate } from 'motion/mini';
import type { AnimationPlaybackControlsWithThen } from 'motion-dom';
import { useInterval } from '@/hooks/useInterval';
import { useHeaderRefresh } from '@/hooks/useHeaderRefresh';
import { getRoutingBindingConfig } from '@/hooks/useVisualConfig';
import { usePageTransitionLayer } from '@/components/common/PageTransitionLayer';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { copyToClipboard } from '@/utils/clipboard';
import { isRuntimeOnlyAuthFile, type ResolvedTheme } from '@/features/authFiles/constants';
import { AuthFileCard } from '@/features/authFiles/components/AuthFileCard';
import { AvailableModelsCard } from '@/features/authFiles/components/AvailableModelsCard';
import { AuthFileDetailModal } from '@/features/authFiles/components/AuthFileDetailModal';
import { AuthFileModelsModal } from '@/features/authFiles/components/AuthFileModelsModal';
import { AuthFilesPrefixProxyEditorModal } from '@/features/authFiles/components/AuthFilesPrefixProxyEditorModal';
import { ModelPricingCard } from '@/features/authFiles/components/ModelPricingCard';
import { OAuthExcludedCard } from '@/features/authFiles/components/OAuthExcludedCard';
import { OAuthModelAliasCard } from '@/features/authFiles/components/OAuthModelAliasCard';
import { useAuthFilesData } from '@/features/authFiles/hooks/useAuthFilesData';
import { useAuthFilesModels } from '@/features/authFiles/hooks/useAuthFilesModels';
import { useAuthFilesOauth } from '@/features/authFiles/hooks/useAuthFilesOauth';
import { useAuthFilesPrefixProxyEditor } from '@/features/authFiles/hooks/useAuthFilesPrefixProxyEditor';
import { useAuthFilesStats } from '@/features/authFiles/hooks/useAuthFilesStats';
import { useAuthFilesStatusBarCache } from '@/features/authFiles/hooks/useAuthFilesStatusBarCache';
import { refreshAuthFilesQuota } from '@/features/authFiles/quota';
import { apiKeysApi, configFileApi } from '@/services/api';
import { useAuthStore, useNotificationStore, useThemeStore } from '@/stores';
import type { AuthFileItem } from '@/types';
import { maskApiKey } from '@/utils/format';
import styles from './AuthFilesPage.module.scss';

const easePower3Out = (progress: number) => 1 - (1 - progress) ** 4;
const easePower2In = (progress: number) => progress ** 3;
const easeSmoothScroll = (progress: number) =>
  progress < 0.5 ? 4 * progress ** 3 : 1 - (-2 * progress + 2) ** 3 / 2;
const BATCH_BAR_BASE_TRANSFORM = 'translateX(-50%)';
const BATCH_BAR_HIDDEN_TRANSFORM = 'translateX(-50%) translateY(56px)';
const NOTE_DATE_PATTERN = /\/\s*(\d{4}-\d{2}-\d{2})/;
type AuthFilesConfigPanel = 'excluded' | 'pricing' | 'alias';

const AUTH_FILES_CONFIG_TABS: Array<{
  id: AuthFilesConfigPanel;
  label: string;
  description: string;
}> = [
  { id: 'excluded', label: 'OAuth 模型禁用', description: '按提供商维护 OAuth 禁用模型' },
  { id: 'pricing', label: '模型价格', description: '维护监控成本计算价格' },
  { id: 'alias', label: 'OAuth 模型别名', description: '维护 OAuth 模型映射关系' },
];

const resolveAuthIdentity = (file: AuthFileItem): string => {
  const identity = file['auth_identity'] ?? file.authIdentity;
  return typeof identity === 'string' ? identity.trim() : '';
};

const resolveApiKeyDisplayLabel = (name: string, clientKey: string): string => {
  const trimmedName = name.trim();
  if (trimmedName) return trimmedName;
  return maskApiKey(clientKey);
};

const resolveCostCenter = (file: AuthFileItem): string => {
  const value = file.costCenter ?? file['cost_center'];
  return typeof value === 'string' ? value.trim() : '';
};

const resolveNoteDateTime = (file: AuthFileItem): number | null => {
  const note = typeof file.note === 'string' ? file.note : '';
  const match = note.match(NOTE_DATE_PATTERN);
  if (!match) return null;
  const timestamp = new Date(`${match[1]}T00:00:00`).getTime();
  return Number.isNaN(timestamp) ? null : timestamp;
};

export function AuthFilesPage() {
  const { t } = useTranslation();
  const showNotification = useNotificationStore((state) => state.showNotification);
  const connectionStatus = useAuthStore((state) => state.connectionStatus);
  const resolvedTheme: ResolvedTheme = useThemeStore((state) => state.resolvedTheme);
  const location = useLocation();
  const pageTransitionLayer = usePageTransitionLayer();
  const isCurrentLayer = pageTransitionLayer ? pageTransitionLayer.status === 'current' : true;
  const navigate = useNavigate();

  const [detailModalOpen, setDetailModalOpen] = useState(false);
  const [selectedFile, setSelectedFile] = useState<AuthFileItem | null>(null);
  const [viewMode, setViewMode] = useState<'diagram' | 'list'>('list');
  const [activeConfigPanel, setActiveConfigPanel] = useState<AuthFilesConfigPanel>('excluded');
  const [batchActionBarVisible, setBatchActionBarVisible] = useState(false);
  const [boundKeyLabelsByIdentity, setBoundKeyLabelsByIdentity] = useState<
    Record<string, string[]>
  >({});
  const floatingBatchActionsRef = useRef<HTMLDivElement>(null);
  const batchActionAnimationRef = useRef<AnimationPlaybackControlsWithThen | null>(null);
  const availableModelsRef = useRef<HTMLDivElement | null>(null);
  const availableModelsScrollAnimationRef = useRef<number | null>(null);
  const previousSelectionCountRef = useRef(0);
  const selectionCountRef = useRef(0);

  const { keyStats, statusBarByAuthIndex, loadKeyStats, refreshKeyStats } = useAuthFilesStats();
  const {
    files,
    selectedFiles,
    selectionCount,
    loading,
    error,
    uploading,
    deleting,
    deletingAll,
    statusUpdating,
    fileInputRef,
    loadFiles,
    handleUploadClick,
    handleFileChange,
    handleDelete,
    handleDeleteAll,
    handleDownload,
    handleStatusToggle,
    toggleSelect,
    selectAllVisible,
    deselectAll,
    batchSetStatus,
    batchDelete,
  } = useAuthFilesData({ refreshKeyStats });

  const statusBarCache = useAuthFilesStatusBarCache(files, statusBarByAuthIndex);

  const {
    excluded,
    excludedError,
    modelAlias,
    modelAliasError,
    allProviderModels,
    loadExcluded,
    loadModelAlias,
    deleteExcluded,
    deleteModelAlias,
    handleMappingUpdate,
    handleDeleteLink,
    handleToggleFork,
    handleRenameAlias,
    handleDeleteAlias,
  } = useAuthFilesOauth({ viewMode, files });

  const {
    modelsModalOpen,
    modelsLoading,
    modelsList,
    modelsFileName,
    modelsFileType,
    modelsError,
    showModels,
    closeModelsModal,
  } = useAuthFilesModels();

  const {
    prefixProxyEditor,
    prefixProxyUpdatedText,
    prefixProxyDirty,
    openPrefixProxyEditor,
    closePrefixProxyEditor,
    handlePrefixProxyChange,
    handlePrefixProxySave,
  } = useAuthFilesPrefixProxyEditor({
    disableControls: connectionStatus !== 'connected',
    loadFiles,
    loadKeyStats: refreshKeyStats,
  });

  const disableControls = connectionStatus !== 'connected';

  const loadBoundKeyLabels = useCallback(async () => {
    try {
      const [configYaml, apiKeyRecords] = await Promise.all([
        configFileApi.fetchConfigYaml(),
        apiKeysApi.listRecords().catch(() => []),
      ]);
      const routingBindingConfig = configYaml
        ? getRoutingBindingConfig(configYaml)
        : { routingStrategy: 'round-robin', defaultModelAccount: '' };
      const defaultBindingIdentity =
        routingBindingConfig.routingStrategy === 'account-bind'
          ? routingBindingConfig.defaultModelAccount.trim()
          : '';
      const next: Record<string, string[]> = {};

      apiKeyRecords.forEach((record) => {
        const clientKey = record['api-key'];
        const authIdentity = record.auth_identity?.trim() || defaultBindingIdentity;
        if (!authIdentity) return;

        const label = resolveApiKeyDisplayLabel(record.name ?? '', clientKey);
        if (!label) return;

        const current = next[authIdentity] ?? [];
        if (!current.includes(label)) {
          current.push(label);
        }
        next[authIdentity] = current;
      });

      setBoundKeyLabelsByIdentity(next);
    } catch {
      setBoundKeyLabelsByIdentity({});
    }
  }, []);

  const handleHeaderRefresh = useCallback(async () => {
    const latestFiles = await loadFiles();
    await Promise.all([
      refreshKeyStats(),
      loadExcluded(),
      loadModelAlias(),
      loadBoundKeyLabels(),
      refreshAuthFilesQuota(latestFiles, t),
    ]);
  }, [loadFiles, refreshKeyStats, loadExcluded, loadModelAlias, loadBoundKeyLabels, t]);

  useHeaderRefresh(handleHeaderRefresh);

  const scrollToAvailableModelsAnchor = useCallback((behavior: ScrollBehavior = 'smooth') => {
    const target = availableModelsRef.current;
    if (!target) return;

    const scrollContainer = target.closest('.content') as HTMLElement | null;
    if (!scrollContainer) {
      target.scrollIntoView({ behavior, block: 'start' });
      return;
    }

    const containerRect = scrollContainer.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    const nextTop = scrollContainer.scrollTop + (targetRect.top - containerRect.top) - 8;
    const clampedTop = Math.max(0, nextTop);

    if (availableModelsScrollAnimationRef.current !== null) {
      cancelAnimationFrame(availableModelsScrollAnimationRef.current);
      availableModelsScrollAnimationRef.current = null;
    }

    if (behavior !== 'smooth') {
      scrollContainer.scrollTo({ top: clampedTop, behavior: 'auto' });
      return;
    }

    const fromTop = scrollContainer.scrollTop;
    const distance = clampedTop - fromTop;
    if (Math.abs(distance) < 1) {
      scrollContainer.scrollTo({ top: clampedTop, behavior: 'auto' });
      return;
    }

    const duration = Math.min(980, Math.max(520, Math.abs(distance) * 0.9));
    const startAt = performance.now();

    const animateScroll = (timestamp: number) => {
      const elapsed = timestamp - startAt;
      const progress = Math.min(1, elapsed / duration);
      const eased = easeSmoothScroll(progress);
      scrollContainer.scrollTo({
        top: fromTop + distance * eased,
        behavior: 'auto',
      });

      if (progress < 1) {
        availableModelsScrollAnimationRef.current = requestAnimationFrame(animateScroll);
        return;
      }

      availableModelsScrollAnimationRef.current = null;
    };

    availableModelsScrollAnimationRef.current = requestAnimationFrame(animateScroll);
  }, []);

  useEffect(() => {
    if (!isCurrentLayer) return;
    loadFiles();
    void loadKeyStats().catch(() => {});
    loadExcluded();
    loadModelAlias();
    const boundLabelsFrame = requestAnimationFrame(() => {
      void loadBoundKeyLabels();
    });
    return () => cancelAnimationFrame(boundLabelsFrame);
  }, [isCurrentLayer, loadFiles, loadKeyStats, loadExcluded, loadModelAlias, loadBoundKeyLabels]);

  useInterval(
    () => {
      void refreshKeyStats().catch(() => {});
    },
    isCurrentLayer ? 240_000 : null
  );

  useEffect(() => {
    if (!isCurrentLayer) return;
    const params = new URLSearchParams(location.search);
    if (params.get('anchor') !== 'available-models') return;
    if (loading) return;

    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        scrollToAvailableModelsAnchor('smooth');
      });
    });
  }, [isCurrentLayer, loading, location.search, scrollToAvailableModelsAnchor]);

  const groupedAuthFiles = useMemo(() => {
    const groups = new Map<string, AuthFileItem[]>();
    files.forEach((file) => {
      const costCenter = resolveCostCenter(file);
      const list = groups.get(costCenter) ?? [];
      list.push(file);
      groups.set(costCenter, list);
    });

    return Array.from(groups.entries())
      .map(([costCenter, groupFiles]) => {
        const sortedFiles = [...groupFiles].sort((a, b) => {
          const leftDate = resolveNoteDateTime(a);
          const rightDate = resolveNoteDateTime(b);
          if (leftDate !== null && rightDate !== null && leftDate !== rightDate) {
            return leftDate - rightDate;
          }
          if (leftDate !== null && rightDate === null) return -1;
          if (leftDate === null && rightDate !== null) return 1;
          return a.name.localeCompare(b.name);
        });
        const validDates = sortedFiles
          .map(resolveNoteDateTime)
          .filter((value): value is number => value !== null);
        const firstDate = validDates.length > 0 ? Math.min(...validDates) : null;
        return {
          costCenter,
          label: costCenter || t('auth_files.cost_center_ungrouped'),
          firstDate,
          files: sortedFiles,
        };
      })
      .sort((a, b) => {
        if (!a.costCenter && b.costCenter) return 1;
        if (a.costCenter && !b.costCenter) return -1;
        if (a.firstDate !== null && b.firstDate !== null && a.firstDate !== b.firstDate) {
          return a.firstDate - b.firstDate;
        }
        if (a.firstDate !== null && b.firstDate === null) return -1;
        if (a.firstDate === null && b.firstDate !== null) return 1;
        return a.label.localeCompare(b.label);
      });
  }, [files, t]);

  const visibleItems = useMemo(
    () => groupedAuthFiles.flatMap((group) => group.files),
    [groupedAuthFiles]
  );
  const selectableVisibleItems = useMemo(
    () => visibleItems.filter((file) => !isRuntimeOnlyAuthFile(file)),
    [visibleItems]
  );
  const selectedNames = useMemo(() => Array.from(selectedFiles), [selectedFiles]);
  const boundKeyLabelsByFileName = useMemo(() => {
    const next = new Map<string, string[]>();
    files.forEach((file) => {
      const authIdentity = resolveAuthIdentity(file);
      if (!authIdentity) return;

      const labels = boundKeyLabelsByIdentity[authIdentity];
      if (!labels?.length) return;
      next.set(file.name, labels);
    });
    return next;
  }, [files, boundKeyLabelsByIdentity]);

  const showDetails = (file: AuthFileItem) => {
    setSelectedFile(file);
    setDetailModalOpen(true);
  };

  const copyTextWithNotification = useCallback(
    async (text: string) => {
      const copied = await copyToClipboard(text);
      showNotification(
        copied
          ? t('notification.link_copied', { defaultValue: 'Copied to clipboard' })
          : t('notification.copy_failed', { defaultValue: 'Copy failed' }),
        copied ? 'success' : 'error'
      );
    },
    [showNotification, t]
  );

  const openExcludedEditor = useCallback(
    (provider?: string) => {
      const providerValue = (provider || '').trim();
      const params = new URLSearchParams();
      if (providerValue) {
        params.set('provider', providerValue);
      }
      const nextSearch = params.toString();
      navigate(`/auth-files/oauth-excluded${nextSearch ? `?${nextSearch}` : ''}`, {
        state: { fromAuthFiles: true },
      });
    },
    [navigate]
  );

  const openModelAliasEditor = useCallback(
    (provider?: string) => {
      const providerValue = (provider || '').trim();
      const params = new URLSearchParams();
      if (providerValue) {
        params.set('provider', providerValue);
      }
      const nextSearch = params.toString();
      navigate(`/auth-files/oauth-model-alias${nextSearch ? `?${nextSearch}` : ''}`, {
        state: { fromAuthFiles: true },
      });
    },
    [navigate]
  );

  useLayoutEffect(() => {
    if (typeof window === 'undefined') return;

    const actionsEl = floatingBatchActionsRef.current;
    if (!actionsEl) {
      document.documentElement.style.removeProperty('--auth-files-action-bar-height');
      return;
    }

    const updatePadding = () => {
      const height = actionsEl.getBoundingClientRect().height;
      document.documentElement.style.setProperty('--auth-files-action-bar-height', `${height}px`);
    };

    updatePadding();
    window.addEventListener('resize', updatePadding);

    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(updatePadding);
    ro?.observe(actionsEl);

    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', updatePadding);
      document.documentElement.style.removeProperty('--auth-files-action-bar-height');
    };
  }, [batchActionBarVisible, selectionCount]);

  useEffect(() => {
    selectionCountRef.current = selectionCount;
    if (selectionCount > 0) {
      const frame = requestAnimationFrame(() => setBatchActionBarVisible(true));
      return () => cancelAnimationFrame(frame);
    }
    return undefined;
  }, [selectionCount]);

  useLayoutEffect(() => {
    if (!batchActionBarVisible) return;
    const currentCount = selectionCount;
    const previousCount = previousSelectionCountRef.current;
    const actionsEl = floatingBatchActionsRef.current;
    if (!actionsEl) return;

    batchActionAnimationRef.current?.stop();
    batchActionAnimationRef.current = null;

    if (currentCount > 0 && previousCount === 0) {
      batchActionAnimationRef.current = animate(
        actionsEl,
        {
          transform: [BATCH_BAR_HIDDEN_TRANSFORM, BATCH_BAR_BASE_TRANSFORM],
          opacity: [0, 1],
        },
        {
          duration: 0.28,
          ease: easePower3Out,
          onComplete: () => {
            actionsEl.style.transform = BATCH_BAR_BASE_TRANSFORM;
            actionsEl.style.opacity = '1';
          },
        }
      );
    } else if (currentCount === 0 && previousCount > 0) {
      batchActionAnimationRef.current = animate(
        actionsEl,
        {
          transform: [BATCH_BAR_BASE_TRANSFORM, BATCH_BAR_HIDDEN_TRANSFORM],
          opacity: [1, 0],
        },
        {
          duration: 0.22,
          ease: easePower2In,
          onComplete: () => {
            if (selectionCountRef.current === 0) {
              setBatchActionBarVisible(false);
            }
          },
        }
      );
    }

    previousSelectionCountRef.current = currentCount;
  }, [batchActionBarVisible, selectionCount]);

  useEffect(
    () => () => {
      if (availableModelsScrollAnimationRef.current !== null) {
        cancelAnimationFrame(availableModelsScrollAnimationRef.current);
        availableModelsScrollAnimationRef.current = null;
      }
      batchActionAnimationRef.current?.stop();
      batchActionAnimationRef.current = null;
    },
    []
  );

  const titleNode = (
    <div className={styles.titleWrapper}>
      <span>{t('auth_files.title_section')}</span>
      {files.length > 0 && <span className={styles.countBadge}>{files.length}</span>}
    </div>
  );

  return (
    <div className={styles.container}>
      <div className={styles.pageHeader}>
        <h1 className={styles.pageTitle}>{t('auth_files.title')}</h1>
        <p className={styles.description}>{t('auth_files.description')}</p>
      </div>

      <Card
        title={titleNode}
        extra={
          <div className={styles.headerActions}>
            <Button variant="secondary" size="sm" onClick={handleHeaderRefresh} disabled={loading}>
              {t('common.refresh')}
            </Button>
            <Button
              size="sm"
              onClick={handleUploadClick}
              disabled={disableControls || uploading}
              loading={uploading}
            >
              {t('auth_files.upload_button')}
            </Button>
            <Button
              variant="danger"
              size="sm"
              onClick={() =>
                handleDeleteAll({
                  filter: 'all',
                  onResetFilterToAll: () => {},
                })
              }
              disabled={disableControls || loading || deletingAll}
              loading={deletingAll}
            >
              {t('auth_files.delete_all_button')}
            </Button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              multiple
              style={{ display: 'none' }}
              onChange={handleFileChange}
            />
          </div>
        }
      >
        {error && <div className={styles.errorBox}>{error}</div>}

        {loading ? (
          <div className={styles.hint}>{t('common.loading')}</div>
        ) : visibleItems.length === 0 ? (
          <EmptyState
            title={t('auth_files.search_empty_title')}
            description={t('auth_files.search_empty_desc')}
          />
        ) : (
          <div className={styles.costCenterGroups}>
            {groupedAuthFiles.map((group) => (
              <section key={group.costCenter || '__ungrouped__'} className={styles.costCenterGroup}>
                <div className={styles.costCenterHeader}>
                  <span>{group.label}</span>
                  <small>{t('auth_files.cost_center_count', { count: group.files.length })}</small>
                </div>
                <div className={styles.fileGrid}>
                  {group.files.map((file) => (
                    <AuthFileCard
                      key={file.name}
                      file={file}
                      boundKeyLabels={boundKeyLabelsByFileName.get(file.name) ?? []}
                      selected={selectedFiles.has(file.name)}
                      resolvedTheme={resolvedTheme}
                      disableControls={disableControls}
                      deleting={deleting}
                      statusUpdating={statusUpdating}
                      keyStats={keyStats}
                      statusBarCache={statusBarCache}
                      onShowModels={showModels}
                      onShowDetails={showDetails}
                      onDownload={handleDownload}
                      onOpenPrefixProxyEditor={openPrefixProxyEditor}
                      onDelete={handleDelete}
                      onToggleStatus={handleStatusToggle}
                      onToggleSelect={toggleSelect}
                    />
                  ))}
                </div>
              </section>
            ))}
          </div>
        )}
      </Card>

      <section className={styles.configPanelSection} aria-label="认证文件配置">
        <div className={styles.configPanelTabs}>
          {AUTH_FILES_CONFIG_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              className={`${styles.configPanelTab} ${
                activeConfigPanel === tab.id ? styles.configPanelTabActive : ''
              }`}
              onClick={() => setActiveConfigPanel(tab.id)}
            >
              <span>{tab.label}</span>
              <small>{tab.description}</small>
            </button>
          ))}
        </div>

        {activeConfigPanel === 'pricing' ? <ModelPricingCard /> : null}

        {activeConfigPanel === 'excluded' ? (
          <OAuthExcludedCard
            disableControls={disableControls}
            excludedError={excludedError}
            excluded={excluded}
            onAdd={() => openExcludedEditor()}
            onEdit={openExcludedEditor}
            onDelete={deleteExcluded}
          />
        ) : null}

        {activeConfigPanel === 'alias' ? (
          <OAuthModelAliasCard
            disableControls={disableControls}
            viewMode={viewMode}
            onViewModeChange={setViewMode}
            onAdd={() => openModelAliasEditor()}
            onEditProvider={openModelAliasEditor}
            onDeleteProvider={deleteModelAlias}
            modelAliasError={modelAliasError}
            modelAlias={modelAlias}
            allProviderModels={allProviderModels}
            onUpdate={handleMappingUpdate}
            onDeleteLink={handleDeleteLink}
            onToggleFork={handleToggleFork}
            onRenameAlias={handleRenameAlias}
            onDeleteAlias={handleDeleteAlias}
          />
        ) : null}
      </section>

      <div ref={availableModelsRef}>
        <AvailableModelsCard sectionId="available-models" />
      </div>

      <AuthFileDetailModal
        open={detailModalOpen}
        file={selectedFile}
        onClose={() => setDetailModalOpen(false)}
        onCopyText={copyTextWithNotification}
      />

      <AuthFileModelsModal
        open={modelsModalOpen}
        fileName={modelsFileName}
        fileType={modelsFileType}
        loading={modelsLoading}
        error={modelsError}
        models={modelsList}
        excluded={excluded}
        onClose={closeModelsModal}
        onCopyText={copyTextWithNotification}
      />

      <AuthFilesPrefixProxyEditorModal
        disableControls={disableControls}
        editor={prefixProxyEditor}
        updatedText={prefixProxyUpdatedText}
        dirty={prefixProxyDirty}
        onClose={closePrefixProxyEditor}
        onSave={handlePrefixProxySave}
        onChange={handlePrefixProxyChange}
      />

      {batchActionBarVisible && typeof document !== 'undefined'
        ? createPortal(
            <div className={styles.batchActionContainer} ref={floatingBatchActionsRef}>
              <div className={styles.batchActionBar}>
                <div className={styles.batchActionLeft}>
                  <span className={styles.batchSelectionText}>
                    {t('auth_files.batch_selected', { count: selectionCount })}
                  </span>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => selectAllVisible(visibleItems)}
                    disabled={selectableVisibleItems.length === 0}
                  >
                    {t('auth_files.batch_select_all')}
                  </Button>
                  <Button variant="ghost" size="sm" onClick={deselectAll}>
                    {t('auth_files.batch_deselect')}
                  </Button>
                </div>
                <div className={styles.batchActionRight}>
                  <Button
                    size="sm"
                    onClick={() => batchSetStatus(selectedNames, true)}
                    disabled={disableControls || selectedNames.length === 0}
                  >
                    {t('auth_files.batch_enable')}
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => batchSetStatus(selectedNames, false)}
                    disabled={disableControls || selectedNames.length === 0}
                  >
                    {t('auth_files.batch_disable')}
                  </Button>
                  <Button
                    variant="danger"
                    size="sm"
                    onClick={() => batchDelete(selectedNames)}
                    disabled={disableControls || selectedNames.length === 0}
                  >
                    {t('common.delete')}
                  </Button>
                </div>
              </div>
            </div>,
            document.body
          )
        : null}
    </div>
  );
}
