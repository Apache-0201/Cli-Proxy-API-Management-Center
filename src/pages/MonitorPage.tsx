import { useState, useEffect, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Chart as ChartJS,
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  BarElement,
  BarController,
  LineController,
  ArcElement,
  Title,
  Tooltip,
  Legend,
  Filler,
} from 'chart.js';
import { Button } from '@/components/ui/Button';
import { LoadingSpinner } from '@/components/ui/LoadingSpinner';
import { useHeaderRefresh } from '@/hooks/useHeaderRefresh';
import {
  buildAuthBindingOptions,
  getRoutingBindingConfig,
  type ApiKeyConfigInfo,
} from '@/hooks/useVisualConfig';
import { useThemeStore } from '@/stores';
import { apiKeysApi, providersApi, authFilesApi, configFileApi } from '@/services/api';
import { KpiCards } from '@/components/monitor/KpiCards';
import { HourlyPerformanceChart } from '@/components/monitor/HourlyPerformanceChart';
import { HourlyTokenChart } from '@/components/monitor/HourlyTokenChart';
import { RequestLogs } from '@/components/monitor/RequestLogs';
import { ServiceHealthCard } from '@/components/monitor/ServiceHealthCard';
import { KeyTokenStats } from '@/components/monitor/KeyTokenStats';
import type { AuthBindingOption, VisualConfigValues } from '@/types/visualConfig';
import styles from './MonitorPage.module.scss';

// 注册 Chart.js 组件
ChartJS.register(
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  BarElement,
  BarController,
  LineController,
  ArcElement,
  Title,
  Tooltip,
  Legend,
  Filler
);

// 时间范围选项
export type TimeRange = 'yesterday' | 'dayBeforeYesterday' | 1 | 7 | 14 | 30;
const DEFAULT_TIME_RANGE: TimeRange = 1;

function extractStringField(record: Record<string, unknown>, ...keys: string[]): string {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (trimmed) return trimmed;
    }
  }
  return '';
}

function buildAuthIndexDisplayMap(authFiles: ReadonlyArray<Record<string, unknown>>): Record<string, string> {
  const map: Record<string, string> = {};

  authFiles.forEach((authFile) => {
    const authIndex = extractStringField(authFile, 'auth_index', 'authIndex');
    if (!authIndex) return;

    const display =
      extractStringField(authFile, 'note') ||
      extractStringField(authFile, 'email') ||
      authIndex;

    map[authIndex] = display;
  });

  return map;
}

function buildAuthSourceDisplayMap(authFiles: ReadonlyArray<Record<string, unknown>>): Record<string, string> {
  const map: Record<string, string> = {};

  authFiles.forEach((authFile) => {
    const display =
      extractStringField(authFile, 'note') ||
      extractStringField(authFile, 'account') ||
      extractStringField(authFile, 'email') ||
      extractStringField(authFile, 'name');
    if (!display) return;

    const keys = [
      extractStringField(authFile, 'account'),
      extractStringField(authFile, 'name'),
      extractStringField(authFile, 'email'),
      extractStringField(authFile, 'label'),
    ];

    keys.forEach((key) => {
      if (!key) return;
      map[key] = display;
    });
  });

  return map;
}

export function MonitorPage() {
  const { t } = useTranslation();
  const resolvedTheme = useThemeStore((state) => state.resolvedTheme);
  const isDark = resolvedTheme === 'dark';

  // 状态
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [timeRange, setTimeRange] = useState<TimeRange>(DEFAULT_TIME_RANGE);
  const [apiFilter, setApiFilter] = useState('');
  const [refreshKey, setRefreshKey] = useState(0);
  const [providerMap, setProviderMap] = useState<Record<string, string>>({});
  const [providerTypeMap, setProviderTypeMap] = useState<Record<string, string>>({});
  const [apiKeyNameMap, setApiKeyNameMap] = useState<Record<string, string>>({});
  const [apiKeyConfigMap, setApiKeyConfigMap] = useState<Record<string, ApiKeyConfigInfo>>({});
  const [authIndexDisplayMap, setAuthIndexDisplayMap] = useState<Record<string, string>>({});
  const [authSourceDisplayMap, setAuthSourceDisplayMap] = useState<Record<string, string>>({});
  const [authBindingOptions, setAuthBindingOptions] = useState<AuthBindingOption[]>([]);
  const [routingStrategy, setRoutingStrategy] =
    useState<VisualConfigValues['routingStrategy']>('round-robin');
  const [defaultModelAccount, setDefaultModelAccount] = useState('');

  // 加载渠道名称映射（支持所有提供商类型）
  const loadProviderMap = useCallback(async () => {
    try {
      const map: Record<string, string> = {};
      const typeMap: Record<string, string> = {};

      // 并行加载所有提供商配置
      const [
        openaiProviders,
        geminiKeys,
        claudeConfigs,
        codexConfigs,
        vertexConfigs,
        authFilesRes,
        configYaml,
        apiKeyRecords,
      ] = await Promise.all([
        providersApi.getOpenAIProviders().catch(() => []),
        providersApi.getGeminiKeys().catch(() => []),
        providersApi.getClaudeConfigs().catch(() => []),
        providersApi.getCodexConfigs().catch(() => []),
        providersApi.getVertexConfigs().catch(() => []),
        authFilesApi.list().catch(() => ({ files: [] })),
        configFileApi.fetchConfigYaml().catch(() => ''),
        apiKeysApi.listRecords().catch(() => []),
      ]);

      // 处理 OpenAI 兼容提供商
      openaiProviders.forEach((provider) => {
        const providerName = provider.headers?.['X-Provider'] || provider.name || 'unknown';
        const apiKeyEntries = provider.apiKeyEntries || [];
        apiKeyEntries.forEach((entry) => {
          const apiKey = entry.apiKey;
          if (apiKey) {
            map[apiKey] = providerName;
            typeMap[apiKey] = 'OpenAI';
          }
        });
        if (provider.name) {
          map[provider.name] = providerName;
          typeMap[provider.name] = 'OpenAI';
        }
      });

      // 处理 Gemini 提供商
      geminiKeys.forEach((config) => {
        const apiKey = config.apiKey;
        if (apiKey) {
          const providerName = config.prefix?.trim() || 'Gemini';
          map[apiKey] = providerName;
          typeMap[apiKey] = 'Gemini';
        }
      });

      // 处理 Claude 提供商
      claudeConfigs.forEach((config) => {
        const apiKey = config.apiKey;
        if (apiKey) {
          const providerName = config.prefix?.trim() || 'Claude';
          map[apiKey] = providerName;
          typeMap[apiKey] = 'Claude';
        }
      });

      // 处理 Codex 提供商
      codexConfigs.forEach((config) => {
        const apiKey = config.apiKey;
        if (apiKey) {
          const providerName = config.prefix?.trim() || 'Codex';
          map[apiKey] = providerName;
          typeMap[apiKey] = 'Codex';
        }
      });

      // 处理 Vertex 提供商
      vertexConfigs.forEach((config) => {
        const apiKey = config.apiKey;
        if (apiKey) {
          const providerName = config.prefix?.trim() || 'Vertex';
          map[apiKey] = providerName;
          typeMap[apiKey] = 'Vertex';
        }
      });

      // 处理 OAuth 认证文件
      const authTypeToProvider: Record<string, string> = {
        claude: 'Claude',
        gemini: 'Gemini',
        'gemini-cli': 'Gemini',
        codex: 'Codex',
        vertex: 'Vertex',
        aistudio: 'AI Studio',
        qwen: 'Qwen',
        antigravity: 'Antigravity',
        iflow: 'iFlow',
      };
      const authFiles = authFilesRes?.files || [];
      authFiles.forEach((file) => {
        const name = file.name;
        if (!name) return;
        const fileType = file.type || 'unknown';
        const providerName = authTypeToProvider[fileType] || fileType;
        map[name] = providerName;
        typeMap[name] = providerName;
      });

      setProviderMap(map);
      setProviderTypeMap(typeMap);
      setApiKeyNameMap(
        Object.fromEntries(
          apiKeyRecords
            .map((record) => [record['api-key'], record.name?.trim() ?? ''] as const)
            .filter(([, name]) => name.length > 0)
        )
      );
      setApiKeyConfigMap(
        Object.fromEntries(
          apiKeyRecords.map((record) => [
            record['api-key'],
            {
              name: record.name ?? '',
              ...(record.auth_identity ? { authIdentity: record.auth_identity } : {}),
            } satisfies ApiKeyConfigInfo,
          ])
        )
      );
      setAuthBindingOptions(buildAuthBindingOptions(authFiles as Record<string, unknown>[]));
      setAuthIndexDisplayMap(buildAuthIndexDisplayMap(authFiles as Record<string, unknown>[]));
      setAuthSourceDisplayMap(buildAuthSourceDisplayMap(authFiles as Record<string, unknown>[]));
      const bindingConfig = getRoutingBindingConfig(configYaml);
      setRoutingStrategy(bindingConfig.routingStrategy);
      setDefaultModelAccount(bindingConfig.defaultModelAccount);
    } catch (err) {
      console.warn('Monitor: Failed to load provider map:', err);
    }
  }, []);

  // 加载数据
  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      await loadProviderMap();
      setRefreshKey((k) => k + 1);
    } catch (err) {
      const message = err instanceof Error ? err.message : t('common.unknown_error');
      console.error('Monitor: Error loading data:', err);
      setError(message);
    } finally {
      setLoading(false);
    }
  }, [t, loadProviderMap]);

  // 初始加载
  useEffect(() => {
    loadData();
  }, [loadData]);

  // 响应头部刷新
  useHeaderRefresh(loadData);

  // 处理时间范围变化
  const handleTimeRangeChange = (range: TimeRange) => {
    setTimeRange(range);
  };

  // 处理 API 过滤应用（触发数据刷新）
  const handleApiFilterApply = () => {
    setRefreshKey((k) => k + 1);
  };

  return (
    <div className={styles.container}>
      {loading && refreshKey === 0 && (
        <div className={styles.loadingOverlay} aria-busy="true">
          <div className={styles.loadingOverlayContent}>
            <LoadingSpinner size={28} className={styles.loadingOverlaySpinner} />
            <span className={styles.loadingOverlayText}>{t('common.loading')}</span>
          </div>
        </div>
      )}

      {/* 页面标题 */}
      <div className={styles.header}>
        <h1 className={styles.pageTitle}>{t('monitor.title')}</h1>
        <div className={styles.headerActions}>
          <Button variant="secondary" size="sm" onClick={loadData} disabled={loading}>
            {loading ? t('common.loading') : t('common.refresh')}
          </Button>
        </div>
      </div>

      {/* 错误提示 */}
      {error && <div className={styles.errorBox}>{error}</div>}

      {/* 时间范围和 API 过滤 */}
      <div className={styles.filters}>
        <div className={styles.filterGroup}>
          <span className={styles.filterLabel}>{t('monitor.time_range')}</span>
          <div className={styles.timeButtons}>
            <button
              className={`${styles.timeButton} ${timeRange === 'dayBeforeYesterday' ? styles.active : ''}`}
              onClick={() => handleTimeRangeChange('dayBeforeYesterday')}
            >
              {t('monitor.day_before_yesterday')}
            </button>
            <button
              className={`${styles.timeButton} ${timeRange === 'yesterday' ? styles.active : ''}`}
              onClick={() => handleTimeRangeChange('yesterday')}
            >
              {t('monitor.yesterday')}
            </button>
            {([1, 7, 14, 30] as TimeRange[]).map((range) => (
              <button
                key={range}
                className={`${styles.timeButton} ${timeRange === range ? styles.active : ''}`}
                onClick={() => handleTimeRangeChange(range)}
              >
                {range === 1 ? t('monitor.today') : t('monitor.last_n_days', { n: range })}
              </button>
            ))}
          </div>
        </div>
        <div className={styles.filterGroup}>
          <span className={styles.filterLabel}>{t('monitor.api_filter')}</span>
          <input
            type="text"
            className={styles.filterInput}
            placeholder={t('monitor.api_filter_placeholder')}
            value={apiFilter}
            onChange={(e) => setApiFilter(e.target.value)}
          />
          <Button variant="secondary" size="sm" onClick={handleApiFilterApply}>
            {t('monitor.apply')}
          </Button>
        </div>
      </div>

      {/* KPI 卡片 */}
      <KpiCards timeRange={timeRange} apiFilter={apiFilter} />

      <KeyTokenStats
        refreshKey={refreshKey}
        loading={loading}
        syncedTimeRange={timeRange}
        apiFilter={apiFilter}
        isDark={isDark}
        apiKeyConfigMap={apiKeyConfigMap}
        providerMap={providerMap}
        authSourceDisplayMap={authSourceDisplayMap}
        authBindingOptions={authBindingOptions}
        isAccountBind={routingStrategy === 'account-bind'}
        defaultModelAccount={defaultModelAccount}
        onConfigChanged={loadData}
      />

      {/* 小时级图表 */}
      <HourlyPerformanceChart
        apiFilter={apiFilter}
        isDark={isDark}
        providerMap={providerMap}
        authSourceDisplayMap={authSourceDisplayMap}
      />

      <HourlyTokenChart apiFilter={apiFilter} isDark={isDark} />

      <ServiceHealthCard />

      <RequestLogs
        refreshKey={refreshKey}
        loading={loading}
        syncedTimeRange={timeRange}
        providerMap={providerMap}
        providerTypeMap={providerTypeMap}
        apiFilter={apiFilter}
        apiKeyNameMap={apiKeyNameMap}
        authIndexDisplayMap={authIndexDisplayMap}
        authSourceDisplayMap={authSourceDisplayMap}
      />
    </div>
  );
}
