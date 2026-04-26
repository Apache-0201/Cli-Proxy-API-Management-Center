import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import type { TooltipItem } from 'chart.js';
import { Doughnut } from 'react-chartjs-2';
import { useVirtualizer } from '@tanstack/react-virtual';
import { Card } from '@/components/ui/Card';
import { Select } from '@/components/ui/Select';
import { monitorApi, configFileApi, type MonitorKeyTokenStatsItem } from '@/services/api';
import {
  buildMonitorTimeRangeParams,
  formatCompactTokenNumber,
  formatProviderDisplay,
  maskSecret,
  type DateRange,
} from '@/utils/monitor';
import { updateApiKeyAuthBindingInYaml, type ApiKeyConfigInfo } from '@/hooks/useVisualConfig';
import type { AuthBindingOption } from '@/types/visualConfig';
import { useNotificationStore } from '@/stores';
import { TimeRangeSelector, formatTimeRangeCaption, type TimeRange } from './TimeRangeSelector';
import styles from '@/pages/MonitorPage.module.scss';

type KeyStatsView = 'table' | 'donut' | 'ranking';
type KeyStatsSortField =
  | 'api_key'
  | 'binding'
  | 'total_tokens'
  | 'account_token_share'
  | 'total_token_share';
type SortDirection = 'asc' | 'desc';

interface KeyTokenStatsProps {
  refreshKey: number;
  loading: boolean;
  syncedTimeRange: SyncedTimeRange;
  apiFilter: string;
  isDark: boolean;
  apiKeyConfigMap: Record<string, ApiKeyConfigInfo>;
  providerMap: Record<string, string>;
  authSourceDisplayMap: Record<string, string>;
  authBindingOptions: AuthBindingOption[];
  isAccountBind: boolean;
  defaultModelAccount: string;
  onConfigChanged: () => Promise<void>;
}

type SyncedTimeRange = Exclude<TimeRange, 'custom'>;

interface TimeSelection {
  range: TimeRange;
  customRange?: DateRange;
  syncedTimeRange: SyncedTimeRange;
}

type KeyTokenRow = MonitorKeyTokenStatsItem & {
  displayName: string;
  bindingValue: string;
  bindingLabel: string;
  bindingAuthIndex: string;
  bindingSourceKeys: string[];
  boundKeyTokens: number;
  effectiveAccountTokens: number;
  effectiveAccountShare: number;
  effectiveTotalShare: number;
};

type SourceScope = {
  id: string;
  label: string;
  sources: string[];
};

type KeyTokenDonutSlice = {
  id: string;
  label: string;
  title: string;
  value: number;
  percent: number;
  color: string;
  placeholder?: boolean;
};

type KeyTokenDonutSection = {
  id: string;
  title: string;
  subtitle: string;
  totalTokens: number;
  shareLabel: string;
  slices: KeyTokenDonutSlice[];
};

const COLORS = [
  '#3b82f6',
  '#22c55e',
  '#f97316',
  '#8b5cf6',
  '#ec4899',
  '#06b6d4',
  '#eab308',
  '#ef4444',
];
const OTHER_COLOR = 'rgba(148, 163, 184, 0.42)';
const EMPTY_COLOR = 'rgba(148, 163, 184, 0.18)';
const DONUT_TOP_LIMIT = 8;
const HOURLY_REFRESH_MS = 60 * 60 * 1000;
const KEY_STATS_TABLE_ROW_HEIGHT = 40;
const KEY_STATS_RANKING_ROW_HEIGHT = 40;

function calcShare(part: number, total: number): number {
  if (!Number.isFinite(part) || !Number.isFinite(total) || total <= 0) return 0;
  return Math.round((part * 1000) / total) / 10;
}

function formatPercent(value: number): string {
  return `${value.toFixed(1)}%`;
}

function resolveBindingOption(
  value: string,
  options: AuthBindingOption[]
): AuthBindingOption | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return options.find((item) => item.value === trimmed || item.authIdentity === trimmed);
}

function selectedBindingPayload(
  value: string,
  options: AuthBindingOption[]
): Pick<ApiKeyConfigInfo, 'authIdentity'> {
  const trimmed = value.trim();
  if (!trimmed) return {};
  const option = resolveBindingOption(trimmed, options);
  if (option) {
    return {
      ...(option.authIdentity ? { authIdentity: option.authIdentity } : {}),
    };
  }
  return { authIdentity: trimmed };
}

function getActualSourceScopeTokens(
  item: Pick<MonitorKeyTokenStatsItem, 'source_tokens'>,
  source: string
): number {
  const trimmed = source.trim();
  if (!trimmed) return 0;
  const sourceTokens = item.source_tokens?.[trimmed];
  if (typeof sourceTokens === 'number' && Number.isFinite(sourceTokens) && sourceTokens > 0) {
    return sourceTokens;
  }
  return 0;
}

function getSourceScopeTokens(
  item: Pick<MonitorKeyTokenStatsItem, 'source_tokens'>,
  sources: readonly string[]
): number {
  return sources.reduce((sum, source) => sum + getActualSourceScopeTokens(item, source), 0);
}

function compareRows(
  a: KeyTokenRow,
  b: KeyTokenRow,
  sortBy: KeyStatsSortField,
  direction: SortDirection
) {
  const dir = direction === 'asc' ? 1 : -1;
  const stringCompare = (left: string, right: string) => left.localeCompare(right) * dir;

  switch (sortBy) {
    case 'api_key':
      return stringCompare(a.displayName || a.api_key, b.displayName || b.api_key);
    case 'binding':
      return stringCompare(
        a.bindingLabel || a.bindingAuthIndex,
        b.bindingLabel || b.bindingAuthIndex
      );
    case 'account_token_share':
      return (
        (a.effectiveAccountShare - b.effectiveAccountShare) * dir ||
        stringCompare(a.api_key, b.api_key)
      );
    case 'total_token_share':
      return (
        (a.effectiveTotalShare - b.effectiveTotalShare) * dir || stringCompare(a.api_key, b.api_key)
      );
    case 'total_tokens':
    default:
      return (a.total_tokens - b.total_tokens) * dir || stringCompare(a.api_key, b.api_key);
  }
}

function buildDonutSlices(
  rows: KeyTokenRow[],
  totalValue: number,
  valueSelector: (row: KeyTokenRow) => number,
  t: TFunction
): KeyTokenDonutSlice[] {
  const ranked = rows
    .map((row) => ({ row, value: Math.max(0, valueSelector(row)) }))
    .filter((item) => item.value > 0)
    .sort((left, right) => {
      if (left.value === right.value) {
        return left.row.api_key.localeCompare(right.row.api_key);
      }
      return right.value - left.value;
    });

  if (ranked.length === 0 || totalValue <= 0) {
    return [
      {
        id: 'empty',
        label: t('monitor.key_stats.donut_no_usage'),
        title: t('monitor.key_stats.donut_no_usage'),
        value: 1,
        percent: 0,
        color: EMPTY_COLOR,
        placeholder: true,
      },
    ];
  }

  const topRows = ranked.slice(0, DONUT_TOP_LIMIT);
  const slices = topRows.map(({ row, value }, index) => ({
    id: row.api_key,
    label: row.displayName,
    title: row.api_key,
    value,
    percent: calcShare(value, totalValue),
    color: COLORS[index % COLORS.length],
  }));

  const topValue = topRows.reduce((sum, item) => sum + item.value, 0);
  const otherValue = Math.max(0, totalValue - topValue);
  if (otherValue > 0) {
    slices.push({
      id: 'other',
      label: t('monitor.key_stats.donut_other_keys'),
      title: t('monitor.key_stats.donut_other_keys'),
      value: otherValue,
      percent: calcShare(otherValue, totalValue),
      color: OTHER_COLOR,
    });
  }

  return slices;
}

export function KeyTokenStats({
  refreshKey,
  loading,
  syncedTimeRange,
  apiFilter,
  isDark,
  apiKeyConfigMap,
  providerMap,
  authSourceDisplayMap,
  authBindingOptions,
  isAccountBind,
  defaultModelAccount,
  onConfigChanged,
}: KeyTokenStatsProps) {
  const { t } = useTranslation();
  const showNotification = useNotificationStore((state) => state.showNotification);
  const fetchDataRef = useRef<() => Promise<void>>(() => Promise.resolve());
  const hourlyRefreshRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const tableScrollRef = useRef<HTMLDivElement | null>(null);
  const rankingScrollRef = useRef<HTMLDivElement | null>(null);

  const [viewMode, setViewMode] = useState<KeyStatsView>('table');
  const [timeSelection, setTimeSelection] = useState<TimeSelection>({
    range: syncedTimeRange,
    syncedTimeRange,
  });
  const isSyncedTimeCurrent = timeSelection.syncedTimeRange === syncedTimeRange;
  const timeRange = isSyncedTimeCurrent ? timeSelection.range : syncedTimeRange;
  const customRange = isSyncedTimeCurrent ? timeSelection.customRange : undefined;
  const [items, setItems] = useState<MonitorKeyTokenStatsItem[]>([]);
  const [totalTokens, setTotalTokens] = useState(0);
  const [accountTotals, setAccountTotals] = useState<Record<string, number>>({});
  const [statsLoading, setStatsLoading] = useState(false);
  const [savingKey, setSavingKey] = useState('');
  const [sortBy, setSortBy] = useState<KeyStatsSortField>('total_tokens');
  const [sortDirection, setSortDirection] = useState<SortDirection>('desc');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [rankingAnimationSeed, setRankingAnimationSeed] = useState(0);

  const fetchStats = useCallback(async () => {
    setStatsLoading(true);
    try {
      const response = await monitorApi.getKeyTokenStats({
        ...buildMonitorTimeRangeParams(timeRange, customRange),
        ...(apiFilter ? { api_filter: apiFilter } : {}),
      });
      setItems(response.items || []);
      setTotalTokens(response.total_tokens || 0);
      setAccountTotals(response.account_totals || {});
    } catch (err) {
      console.error('Key token stats load failed:', err);
      setItems([]);
      setTotalTokens(0);
      setAccountTotals({});
    } finally {
      setStatsLoading(false);
    }
  }, [apiFilter, customRange, timeRange]);

  useEffect(() => {
    fetchDataRef.current = fetchStats;
  }, [fetchStats]);

  useEffect(() => {
    void fetchStats();
  }, [fetchStats, refreshKey]);

  useEffect(() => {
    if (hourlyRefreshRef.current) {
      clearInterval(hourlyRefreshRef.current);
      hourlyRefreshRef.current = null;
    }

    hourlyRefreshRef.current = setInterval(() => {
      void fetchDataRef.current();
    }, HOURLY_REFRESH_MS);

    return () => {
      if (hourlyRefreshRef.current) {
        clearInterval(hourlyRefreshRef.current);
        hourlyRefreshRef.current = null;
      }
    };
  }, []);

  const selectOptions = useMemo(() => {
    const options: AuthBindingOption[] = [
      {
        value: '',
        label: t('monitor.key_stats.binding_unset'),
      },
    ];

    const seen = new Set<string>(['']);
    authBindingOptions.forEach((option) => {
      const value = option.value.trim();
      if (!value || seen.has(value)) return;
      options.push({
        ...option,
        value,
        label: option.label || value,
        ...(option.authIndex?.trim() ? { authIndex: option.authIndex.trim() } : {}),
        ...(option.authIdentity?.trim() ? { authIdentity: option.authIdentity.trim() } : {}),
        ...(option.sourceKeys?.length ? { sourceKeys: option.sourceKeys } : {}),
      });
      seen.add(value);
    });

    return options;
  }, [authBindingOptions, t]);

  const sourceTokenTotals = useMemo<Record<string, number>>(() => {
    const totals: Record<string, number> = {};
    items.forEach((item) => {
      Object.entries(item.source_tokens || {}).forEach(([source, tokens]) => {
        if (!source.trim()) return;
        totals[source] = (totals[source] || 0) + (Number.isFinite(tokens) ? tokens : 0);
      });
    });
    return totals;
  }, [items]);

  const rows = useMemo<KeyTokenRow[]>(() => {
    return items.map((item) => {
      const config = apiKeyConfigMap[item.api_key];
      const configuredBinding = config?.authIdentity?.trim() || defaultModelAccount.trim();
      const option = resolveBindingOption(configuredBinding, authBindingOptions);
      const bindingValue = option?.value ?? '';
      const bindingAuthIndex = option?.authIndex ?? '';
      const bindingSourceKeys = Array.from(
        new Set((option?.sourceKeys || []).map((value) => value.trim()).filter(Boolean))
      );
      const bindingLabel =
        option?.label ??
        (configuredBinding
          ? t('monitor.key_stats.binding_missing')
          : t('monitor.key_stats.binding_unset'));
      const scopedAccountTokens = bindingSourceKeys.reduce(
        (sum, source) => sum + (sourceTokenTotals[source] ?? 0),
        0
      );
      const scopedBoundKeyTokens = getSourceScopeTokens(item, bindingSourceKeys);
      const fallbackAccountTokens = bindingAuthIndex
        ? (accountTotals[bindingAuthIndex] ?? item.account_tokens ?? 0)
        : (item.account_tokens ?? 0);
      const fallbackBoundKeyTokens =
        item.auth_tokens?.[bindingAuthIndex] ??
        (bindingAuthIndex === item.auth_index ? item.total_tokens : 0);
      const useSourceScopedStats =
        bindingSourceKeys.length > 0 && (scopedAccountTokens > 0 || scopedBoundKeyTokens > 0);
      const effectiveAccountTokens = useSourceScopedStats
        ? scopedAccountTokens
        : fallbackAccountTokens;
      const boundKeyTokens = useSourceScopedStats ? scopedBoundKeyTokens : fallbackBoundKeyTokens;

      return {
        ...item,
        displayName: config?.name?.trim() || maskSecret(item.api_key),
        bindingValue,
        bindingLabel,
        bindingAuthIndex,
        bindingSourceKeys,
        boundKeyTokens,
        effectiveAccountTokens,
        effectiveAccountShare: calcShare(boundKeyTokens, effectiveAccountTokens),
        effectiveTotalShare: calcShare(item.total_tokens, totalTokens),
      };
    });
  }, [
    accountTotals,
    apiKeyConfigMap,
    authBindingOptions,
    defaultModelAccount,
    items,
    sourceTokenTotals,
    t,
    totalTokens,
  ]);

  const sourceScopes = useMemo<SourceScope[]>(() => {
    const groupedSources = new Map<string, Set<string>>();
    const orderedLabels: string[] = [];

    const addScope = (source: string) => {
      const trimmed = source.trim();
      if (!trimmed) return;

      const label = authSourceDisplayMap[trimmed] || formatProviderDisplay(trimmed, providerMap);
      let group = groupedSources.get(label);
      if (!group) {
        group = new Set<string>();
        groupedSources.set(label, group);
        orderedLabels.push(label);
      }
      group.add(trimmed);
    };

    rows.forEach((row) => {
      Object.keys(row.source_tokens || {}).forEach((source) => {
        addScope(source);
      });
    });

    return orderedLabels.map((label) => ({
      id: label,
      label,
      sources: Array.from(groupedSources.get(label) || []),
    }));
  }, [authSourceDisplayMap, providerMap, rows]);

  const sortedRows = useMemo(() => {
    return [...rows].sort((a, b) => compareRows(a, b, sortBy, sortDirection));
  }, [rows, sortBy, sortDirection]);

  const rankingRows = useMemo(
    () =>
      [...rows]
        .filter((item) => item.total_tokens > 0)
        .sort((a, b) => b.total_tokens - a.total_tokens),
    [rows]
  );

  const activeRowCount = viewMode === 'ranking' ? rankingRows.length : sortedRows.length;
  const totalPages = Math.max(1, Math.ceil(activeRowCount / pageSize));
  const safePage = Math.min(page, totalPages);
  const pageStart = activeRowCount === 0 ? 0 : (safePage - 1) * pageSize + 1;
  const pageEnd = activeRowCount === 0 ? 0 : Math.min(safePage * pageSize, activeRowCount);
  const pagedRows = sortedRows.slice((safePage - 1) * pageSize, safePage * pageSize);
  const pagedRankingRows = rankingRows.slice((safePage - 1) * pageSize, safePage * pageSize);
  const tableVirtualizer = useVirtualizer({
    count: pagedRows.length,
    getScrollElement: () => tableScrollRef.current,
    estimateSize: () => KEY_STATS_TABLE_ROW_HEIGHT,
    overscan: 6,
  });
  const rankingVirtualizer = useVirtualizer({
    count: pagedRankingRows.length,
    getScrollElement: () => rankingScrollRef.current,
    estimateSize: () => KEY_STATS_RANKING_ROW_HEIGHT,
    overscan: 8,
  });

  const donutSections = useMemo<KeyTokenDonutSection[]>(() => {
    const sections: KeyTokenDonutSection[] = [];

    sections.push({
      id: 'all',
      title: t('monitor.key_stats.donut_scope_all'),
      subtitle: t('monitor.key_stats.donut_scope_all_hint'),
      totalTokens,
      shareLabel: t('monitor.key_stats.donut_total_share'),
      slices: buildDonutSlices(rows, totalTokens, (row) => row.total_tokens, t),
    });

    sourceScopes.forEach((scope) => {
      const scopeRows = rows.filter((row) => getSourceScopeTokens(row, scope.sources) > 0);
      const scopeTotal = scopeRows.reduce(
        (sum, row) => sum + getSourceScopeTokens(row, scope.sources),
        0
      );

      sections.push({
        id: scope.id,
        title: scope.label,
        subtitle: t('monitor.key_stats.donut_scope_account_hint'),
        totalTokens: scopeTotal,
        shareLabel: t('monitor.key_stats.donut_account_share'),
        slices: buildDonutSlices(
          scopeRows,
          scopeTotal,
          (row) => getSourceScopeTokens(row, scope.sources),
          t
        ),
      });
    });

    return sections;
  }, [rows, sourceScopes, t, totalTokens]);

  useEffect(() => {
    setPage(1);
  }, [apiFilter, customRange, pageSize, sortBy, sortDirection, timeRange]);

  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages]);

  useEffect(() => {
    tableScrollRef.current?.scrollTo({ top: 0 });
    rankingScrollRef.current?.scrollTo({ top: 0 });
  }, [customRange, pageSize, safePage, sortBy, sortDirection, timeRange, viewMode]);

  const handleTimeRangeChange = useCallback(
    (range: TimeRange, custom?: DateRange) => {
      setTimeSelection({ range, customRange: custom, syncedTimeRange });
      setPage(1);
    },
    [syncedTimeRange]
  );

  const handleSort = (field: KeyStatsSortField) => {
    if (sortBy === field) {
      setSortDirection((prev) => (prev === 'asc' ? 'desc' : 'asc'));
      return;
    }
    setSortBy(field);
    setSortDirection(field === 'api_key' || field === 'binding' ? 'asc' : 'desc');
  };

  const handleViewModeChange = (nextView: KeyStatsView) => {
    if (nextView === 'ranking') {
      setRankingAnimationSeed((prev) => prev + 1);
    }
    setViewMode(nextView);
  };

  const handleBindingChange = async (apiKey: string, nextValue: string) => {
    if (!isAccountBind) return;
    setSavingKey(apiKey);
    try {
      const snapshot = await configFileApi.fetchConfigYamlSnapshot();
      const latestYaml = snapshot.content;
      const nextYaml = updateApiKeyAuthBindingInYaml(
        latestYaml,
        apiKey,
        selectedBindingPayload(nextValue, authBindingOptions)
      );
      if (nextYaml === latestYaml) {
        throw new Error(t('monitor.key_stats.binding_no_change'));
      }
      await configFileApi.saveConfigYaml(nextYaml, snapshot.hash);
      showNotification(t('monitor.key_stats.binding_saved'), 'success');
      await onConfigChanged();
    } catch (err) {
      const message = err instanceof Error ? err.message : t('common.unknown_error');
      showNotification(`${t('monitor.key_stats.binding_save_failed')}: ${message}`, 'error');
    } finally {
      setSavingKey('');
    }
  };

  const getRefreshText = () => {
    if (statsLoading) return t('monitor.logs.refreshing');
    return t('monitor.key_stats.refresh_hourly');
  };

  const goToPage = (nextPage: number) => {
    if (nextPage < 1 || nextPage > totalPages) return;
    setPage(nextPage);
  };

  const sortMark = (field: KeyStatsSortField) => {
    if (sortBy !== field) return '';
    return sortDirection === 'asc' ? ' ↑' : ' ↓';
  };

  const renderSortHeader = (field: KeyStatsSortField, label: string) => (
    <button className={styles.sortHeaderBtn} type="button" onClick={() => handleSort(field)}>
      {label}
      {sortMark(field)}
    </button>
  );

  const showLoading = (statsLoading || loading) && rows.length === 0 && viewMode !== 'donut';

  const cardSubtitle = useMemo(() => {
    const prefix = formatTimeRangeCaption(timeRange, customRange, t);
    if (viewMode === 'table') {
      return (
        <span>
          {prefix} ·{' '}
          {t('monitor.logs.showing', { start: pageStart, end: pageEnd, total: sortedRows.length })}
        </span>
      );
    }
    if (viewMode === 'donut') {
      return (
        <span>
          {prefix} · {t('monitor.key_stats.charts_summary', { count: donutSections.length })}
        </span>
      );
    }
    return (
      <span>
        {prefix} ·{' '}
        {t('monitor.logs.showing', { start: pageStart, end: pageEnd, total: rankingRows.length })}
      </span>
    );
  }, [
    customRange,
    donutSections.length,
    pageEnd,
    pageStart,
    rankingRows.length,
    sortedRows.length,
    t,
    timeRange,
    viewMode,
  ]);

  const buildChartOptions = (section: KeyTokenDonutSection) => ({
    responsive: true,
    maintainAspectRatio: false,
    cutout: 0,
    plugins: {
      legend: { display: false },
      tooltip: {
        backgroundColor: isDark ? '#374151' : '#ffffff',
        titleColor: isDark ? '#f3f4f6' : '#111827',
        bodyColor: isDark ? '#d1d5db' : '#4b5563',
        borderColor: isDark ? '#4b5563' : '#e5e7eb',
        borderWidth: 1,
        padding: 12,
        callbacks: {
          label: (context: TooltipItem<'doughnut'>) => {
            const slice = section.slices[context.dataIndex];
            if (!slice || slice.placeholder) {
              return t('monitor.key_stats.donut_no_usage');
            }
            const value = typeof context.raw === 'number' ? context.raw : Number(context.raw) || 0;
            return `${value.toLocaleString('zh-CN')} Token`;
          },
          afterLabel: (context: TooltipItem<'doughnut'>) => {
            const slice = section.slices[context.dataIndex];
            if (!slice || slice.placeholder) return [];
            return [`${section.shareLabel}: ${formatPercent(slice.percent)}`];
          },
        },
      },
    },
  });

  return (
    <Card
      title={t('monitor.key_stats.title')}
      subtitle={cardSubtitle}
      extra={
        <TimeRangeSelector
          value={timeRange}
          onChange={handleTimeRangeChange}
          customRange={customRange}
        />
      }
    >
      <div className={styles.keyStatsToolbar}>
        <div className={styles.chartControls}>
          <button
            className={`${styles.chartControlBtn} ${viewMode === 'table' ? styles.active : ''}`}
            onClick={() => handleViewModeChange('table')}
            type="button"
          >
            {t('monitor.key_stats.view_table')}
          </button>
          <button
            className={`${styles.chartControlBtn} ${viewMode === 'donut' ? styles.active : ''}`}
            onClick={() => handleViewModeChange('donut')}
            type="button"
          >
            {t('monitor.key_stats.view_donut')}
          </button>
          <button
            className={`${styles.chartControlBtn} ${viewMode === 'ranking' ? styles.active : ''}`}
            onClick={() => handleViewModeChange('ranking')}
            type="button"
          >
            {t('monitor.key_stats.view_ranking')}
          </button>
        </div>

        <span className={styles.logLastUpdate}>{getRefreshText()}</span>

        {viewMode !== 'donut' && (
          <select
            className={styles.logSelect}
            value={pageSize}
            onChange={(e) => setPageSize(Number(e.target.value))}
          >
            <option value="20">{t('monitor.logs.page_size_20')}</option>
            <option value="50">{t('monitor.logs.page_size_50')}</option>
            <option value="100">{t('monitor.logs.page_size_100')}</option>
          </select>
        )}
      </div>

      {!isAccountBind && (
        <div className={styles.keyStatsNotice}>{t('monitor.key_stats.account_bind_only')}</div>
      )}

      {showLoading ? (
        <div className={styles.emptyState}>{t('common.loading')}</div>
      ) : viewMode === 'donut' ? (
        <div className={styles.keyStatsDonutGrid}>
          {donutSections.map((section) => (
            <section key={section.id} className={styles.keyStatsDonutSection}>
              <div className={styles.keyStatsDonutHeader}>
                <div className={styles.keyStatsDonutHeaderText}>
                  <h3 className={styles.keyStatsDonutTitle}>{section.title}</h3>
                  <p className={styles.keyStatsDonutSubtitle}>{section.subtitle}</p>
                </div>
                <div className={styles.keyStatsDonutTotal}>
                  <span className={styles.keyStatsDonutTotalLabel}>
                    {t('monitor.key_stats.donut_total_tokens_heading')}
                  </span>
                  <span className={styles.keyStatsDonutTotalValue}>
                    {formatCompactTokenNumber(section.totalTokens)}
                  </span>
                </div>
              </div>

              <div className={styles.keyStatsVisual}>
                <div className={styles.donutWrapper}>
                  <Doughnut
                    data={{
                      labels: section.slices.map((slice) => slice.label),
                      datasets: [
                        {
                          data: section.slices.map((slice) => slice.value),
                          backgroundColor: section.slices.map((slice) => slice.color),
                          borderColor: isDark ? '#202020' : '#ffffff',
                          borderWidth: 2,
                        },
                      ],
                    }}
                    options={buildChartOptions(section)}
                  />
                </div>

                <div className={styles.legendList}>
                  {section.slices.map((slice) => (
                    <div key={`${section.id}-${slice.id}`} className={styles.legendItem}>
                      <span className={styles.legendDot} style={{ backgroundColor: slice.color }} />
                      <span className={styles.legendName} title={slice.title}>
                        {slice.label}
                      </span>
                      <div className={styles.legendValueGroup}>
                        <span className={styles.legendValue}>
                          {slice.placeholder ? '--' : formatCompactTokenNumber(slice.value)}
                        </span>
                        <div className={styles.legendPercentList}>
                          <span className={styles.legendPercentItem}>
                            {section.shareLabel}:{' '}
                            {slice.placeholder ? '--' : formatPercent(slice.percent)}
                          </span>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </section>
          ))}
        </div>
      ) : rows.length === 0 ? (
        <div className={styles.emptyState}>{t('monitor.no_data')}</div>
      ) : viewMode === 'ranking' ? (
        <>
          <div
            ref={rankingScrollRef}
            className={`${styles.tableWrapper} ${styles.keyStatsTableWrapper}`}
          >
            <div
              className={styles.keyRankingList}
              style={{ height: `${rankingVirtualizer.getTotalSize() + 8}px` }}
            >
              {rankingVirtualizer.getVirtualItems().map((virtualRow) => {
                const item = pagedRankingRows[virtualRow.index];
                if (!item) return null;
                const maxTokens = rankingRows[0]?.total_tokens || 1;
                const width = Math.max(4, (item.total_tokens / maxTokens) * 100);
                const rank = (safePage - 1) * pageSize + virtualRow.index + 1;
                return (
                  <div
                    key={item.api_key}
                    className={`${styles.keyRankingRow} ${styles.keyRankingVirtualRow}`}
                    style={{
                      height: `${virtualRow.size}px`,
                      transform: `translateY(${virtualRow.start + 4}px)`,
                    }}
                  >
                    <span className={styles.keyRankingIndex}>#{rank}</span>
                    <span className={styles.keyRankingNameGroup}>
                      {rank === 1 && (
                        <span className={styles.keyRankingCrown} aria-hidden="true">
                          👑
                        </span>
                      )}
                      <span className={styles.keyRankingName} title={item.api_key}>
                        {item.displayName}
                      </span>
                    </span>
                    <div className={styles.keyRankingTrack}>
                      <span
                        key={`${item.api_key}-${rankingAnimationSeed}`}
                        className={`${styles.keyRankingBar} ${styles.keyRankingBarAnimated}`}
                        style={{ width: `${width}%` }}
                      />
                    </div>
                    <span className={styles.keyRankingValue}>
                      {formatCompactTokenNumber(item.total_tokens)}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>

          {totalPages > 0 && (
            <div className={styles.pagination}>
              <button
                className={styles.pageBtn}
                onClick={() => goToPage(1)}
                disabled={safePage <= 1}
              >
                {t('monitor.logs.first_page')}
              </button>
              <button
                className={styles.pageBtn}
                onClick={() => goToPage(safePage - 1)}
                disabled={safePage <= 1}
              >
                {t('monitor.logs.prev_page')}
              </button>
              <span className={styles.pageBtn}>
                {t('monitor.logs.page_info', { current: safePage, total: totalPages })}
              </span>
              <button
                className={styles.pageBtn}
                onClick={() => goToPage(safePage + 1)}
                disabled={safePage >= totalPages}
              >
                {t('monitor.logs.next_page')}
              </button>
              <button
                className={styles.pageBtn}
                onClick={() => goToPage(totalPages)}
                disabled={safePage >= totalPages}
              >
                {t('monitor.logs.last_page')}
              </button>
            </div>
          )}
        </>
      ) : (
        <>
          <div
            ref={tableScrollRef}
            className={`${styles.tableWrapper} ${styles.keyStatsTableWrapper}`}
          >
            <div className={styles.keyStatsGridTable}>
              <div className={`${styles.keyStatsGridRow} ${styles.keyStatsGridHeader}`}>
                <div className={styles.keyStatsGridCell}>
                  {renderSortHeader('api_key', t('monitor.key_stats.header_key'))}
                </div>
                <div className={styles.keyStatsGridCell}>
                  {renderSortHeader('binding', t('monitor.key_stats.header_binding'))}
                </div>
                <div className={`${styles.keyStatsGridCell} ${styles.keyStatsGridNumericCell}`}>
                  {renderSortHeader('total_tokens', t('monitor.key_stats.header_tokens'))}
                </div>
                <div className={`${styles.keyStatsGridCell} ${styles.keyStatsGridNumericCell}`}>
                  {renderSortHeader(
                    'account_token_share',
                    t('monitor.key_stats.header_account_share')
                  )}
                </div>
                <div className={`${styles.keyStatsGridCell} ${styles.keyStatsGridNumericCell}`}>
                  {renderSortHeader('total_token_share', t('monitor.key_stats.header_total_share'))}
                </div>
              </div>

              <div
                className={styles.keyStatsVirtualBody}
                style={{ height: `${tableVirtualizer.getTotalSize()}px` }}
              >
                {tableVirtualizer.getVirtualItems().map((virtualRow) => {
                  const item = pagedRows[virtualRow.index];
                  if (!item) return null;
                  return (
                    <div
                      key={item.api_key}
                      className={styles.keyStatsGridRow}
                      style={{
                        height: `${virtualRow.size}px`,
                        transform: `translateY(${virtualRow.start}px)`,
                      }}
                    >
                      <div className={styles.keyStatsGridCell} title={item.api_key}>
                        <span className={styles.channelName}>{item.displayName}</span>
                        {item.displayName !== item.api_key && (
                          <span className={styles.channelSecret}>
                            {' '}
                            ({maskSecret(item.api_key)})
                          </span>
                        )}
                      </div>
                      <div className={styles.keyStatsGridCell}>
                        <div className={styles.keyBindingCell}>
                          <Select
                            value={item.bindingValue}
                            options={selectOptions}
                            onChange={(nextValue) =>
                              void handleBindingChange(item.api_key, nextValue)
                            }
                            placeholder={item.bindingLabel}
                            disabled={!isAccountBind || savingKey === item.api_key}
                            ariaLabel={t('monitor.key_stats.header_binding')}
                            className={styles.keyBindingSelect}
                          />
                        </div>
                      </div>
                      <div
                        className={`${styles.keyStatsGridCell} ${styles.keyStatsGridNumericCell} ${styles.tokenCell}`}
                        title={item.total_tokens.toLocaleString('zh-CN')}
                      >
                        {formatCompactTokenNumber(item.total_tokens)}
                      </div>
                      <div
                        className={`${styles.keyStatsGridCell} ${styles.keyStatsGridNumericCell} ${styles.tokenCell}`}
                        title={`${formatCompactTokenNumber(item.boundKeyTokens)} / ${formatCompactTokenNumber(item.effectiveAccountTokens)}`}
                      >
                        {formatPercent(item.effectiveAccountShare)}
                      </div>
                      <div
                        className={`${styles.keyStatsGridCell} ${styles.keyStatsGridNumericCell} ${styles.tokenCell}`}
                      >
                        {formatPercent(item.effectiveTotalShare)}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {totalPages > 0 && (
            <div className={styles.pagination}>
              <button
                className={styles.pageBtn}
                onClick={() => goToPage(1)}
                disabled={safePage <= 1}
              >
                {t('monitor.logs.first_page')}
              </button>
              <button
                className={styles.pageBtn}
                onClick={() => goToPage(safePage - 1)}
                disabled={safePage <= 1}
              >
                {t('monitor.logs.prev_page')}
              </button>
              <span className={styles.pageBtn}>
                {t('monitor.logs.page_info', { current: safePage, total: totalPages })}
              </span>
              <button
                className={styles.pageBtn}
                onClick={() => goToPage(safePage + 1)}
                disabled={safePage >= totalPages}
              >
                {t('monitor.logs.next_page')}
              </button>
              <button
                className={styles.pageBtn}
                onClick={() => goToPage(totalPages)}
                disabled={safePage >= totalPages}
              >
                {t('monitor.logs.last_page')}
              </button>
            </div>
          )}
        </>
      )}
    </Card>
  );
}
