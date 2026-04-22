import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TooltipItem } from 'chart.js';
import { Doughnut } from 'react-chartjs-2';
import { Card } from '@/components/ui/Card';
import { Select } from '@/components/ui/Select';
import { monitorApi, configFileApi, type MonitorKeyTokenStatsItem } from '@/services/api';
import {
  buildMonitorTimeRangeParams,
  formatCompactTokenNumber,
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
  apiFilter: string;
  isDark: boolean;
  apiKeyConfigMap: Record<string, ApiKeyConfigInfo>;
  authBindingOptions: AuthBindingOption[];
  isAccountBind: boolean;
  defaultModelAccount: string;
  onConfigChanged: () => Promise<void>;
}

type KeyTokenRow = MonitorKeyTokenStatsItem & {
  displayName: string;
  bindingValue: string;
  bindingLabel: string;
  bindingAuthIndex: string;
  boundKeyTokens: number;
  effectiveAccountTokens: number;
  effectiveAccountShare: number;
  effectiveTotalShare: number;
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
  return options.find(
    (item) => item.value === trimmed || item.authIndex === trimmed || item.authIdentity === trimmed
  );
}

function selectedBindingPayload(
  value: string,
  options: AuthBindingOption[]
): Pick<ApiKeyConfigInfo, 'authIndex' | 'authIdentity'> {
  const trimmed = value.trim();
  if (!trimmed) return {};
  const option = resolveBindingOption(trimmed, options);
  if (option) {
    return {
      ...(option.authIndex ? { authIndex: option.authIndex } : {}),
      ...(option.authIdentity ? { authIdentity: option.authIdentity } : {}),
    };
  }
  if (trimmed.includes(':')) return { authIdentity: trimmed };
  return { authIndex: trimmed };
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

export function KeyTokenStats({
  refreshKey,
  loading,
  apiFilter,
  isDark,
  apiKeyConfigMap,
  authBindingOptions,
  isAccountBind,
  defaultModelAccount,
  onConfigChanged,
}: KeyTokenStatsProps) {
  const { t } = useTranslation();
  const showNotification = useNotificationStore((state) => state.showNotification);
  const fetchDataRef = useRef<() => Promise<void>>(() => Promise.resolve());
  const countdownRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const [viewMode, setViewMode] = useState<KeyStatsView>('table');
  const [timeRange, setTimeRange] = useState<TimeRange>(1);
  const [customRange, setCustomRange] = useState<DateRange | undefined>();
  const [autoRefresh, setAutoRefresh] = useState(10);
  const [countdown, setCountdown] = useState(0);
  const [items, setItems] = useState<MonitorKeyTokenStatsItem[]>([]);
  const [totalTokens, setTotalTokens] = useState(0);
  const [accountTotals, setAccountTotals] = useState<Record<string, number>>({});
  const [statsLoading, setStatsLoading] = useState(false);
  const [savingKey, setSavingKey] = useState('');
  const [sortBy, setSortBy] = useState<KeyStatsSortField>('total_tokens');
  const [sortDirection, setSortDirection] = useState<SortDirection>('desc');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);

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
    fetchStats();
  }, [fetchStats, refreshKey]);

  useEffect(() => {
    if (countdownRef.current) {
      clearInterval(countdownRef.current);
      countdownRef.current = null;
    }

    if (autoRefresh <= 0) {
      setCountdown(0);
      return;
    }

    setCountdown(autoRefresh);
    countdownRef.current = setInterval(() => {
      setCountdown((prev) => {
        if (prev <= 1) {
          void fetchDataRef.current();
          return autoRefresh;
        }
        return prev - 1;
      });
    }, 1000);

    return () => {
      if (countdownRef.current) {
        clearInterval(countdownRef.current);
        countdownRef.current = null;
      }
    };
  }, [autoRefresh]);

  const selectOptions = useMemo(() => {
    const options = [
      {
        value: '',
        label: t('monitor.key_stats.binding_unset'),
      },
      ...authBindingOptions,
    ];

    const seen = new Set(options.map((item) => item.value));
    items.forEach((item) => {
      const value = item.auth_index || '';
      if (value && !seen.has(value)) {
        options.push({ value, label: value, authIndex: value });
        seen.add(value);
      }
    });
    return options;
  }, [authBindingOptions, items, t]);

  const rows = useMemo<KeyTokenRow[]>(() => {
    return items.map((item) => {
      const config = apiKeyConfigMap[item.api_key];
      const configuredBinding =
        config?.authIdentity?.trim() || config?.authIndex?.trim() || defaultModelAccount.trim();
      const option = resolveBindingOption(configuredBinding, authBindingOptions);
      const bindingValue = option?.value ?? configuredBinding;
      const bindingAuthIndex = option?.authIndex ?? config?.authIndex ?? item.auth_index ?? '';
      const bindingLabel =
        (option?.label ?? bindingAuthIndex) ||
        item.auth_index ||
        t('monitor.key_stats.binding_unknown');
      const effectiveAccountTokens = accountTotals[bindingAuthIndex] ?? item.account_tokens ?? 0;
      const boundKeyTokens =
        item.auth_tokens?.[bindingAuthIndex] ??
        (bindingAuthIndex === item.auth_index ? item.total_tokens : 0);

      return {
        ...item,
        displayName: config?.name?.trim() || maskSecret(item.api_key),
        bindingValue,
        bindingLabel,
        bindingAuthIndex,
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
    t,
    totalTokens,
  ]);

  const sortedRows = useMemo(() => {
    return [...rows].sort((a, b) => compareRows(a, b, sortBy, sortDirection));
  }, [rows, sortBy, sortDirection]);

  const totalPages = Math.max(1, Math.ceil(sortedRows.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pageStart = sortedRows.length === 0 ? 0 : (safePage - 1) * pageSize + 1;
  const pageEnd = sortedRows.length === 0 ? 0 : Math.min(safePage * pageSize, sortedRows.length);
  const pagedRows = sortedRows.slice((safePage - 1) * pageSize, safePage * pageSize);

  const chartRows = useMemo(
    () =>
      [...rows]
        .filter((item) => item.total_tokens > 0)
        .sort((a, b) => b.total_tokens - a.total_tokens),
    [rows]
  );
  const donutRows = chartRows.slice(0, 8);

  const chartData = useMemo(
    () => ({
      labels: donutRows.map((item) => item.displayName),
      datasets: [
        {
          data: donutRows.map((item) => item.total_tokens),
          backgroundColor: COLORS.slice(0, donutRows.length),
          borderColor: isDark ? '#202020' : '#ffffff',
          borderWidth: 2,
        },
      ],
    }),
    [donutRows, isDark]
  );

  const chartOptions = useMemo(
    () => ({
      responsive: true,
      maintainAspectRatio: false,
      cutout: '65%',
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
              const value =
                typeof context.raw === 'number' ? context.raw : Number(context.raw) || 0;
              return `${value.toLocaleString('zh-CN')} Token`;
            },
            afterLabel: (context: TooltipItem<'doughnut'>) => {
              const row = donutRows[context.dataIndex];
              if (!row) return [];
              return [
                `${t('monitor.key_stats.donut_total_share')}: ${formatPercent(row.effectiveTotalShare)}`,
                `${t('monitor.key_stats.donut_account_share')}: ${formatPercent(row.effectiveAccountShare)}`,
              ];
            },
          },
        },
      },
    }),
    [donutRows, isDark, t]
  );

  useEffect(() => {
    setPage(1);
  }, [apiFilter, customRange, pageSize, sortBy, sortDirection, timeRange]);

  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages]);

  const handleTimeRangeChange = useCallback((range: TimeRange, custom?: DateRange) => {
    setTimeRange(range);
    setCustomRange(custom);
    setPage(1);
  }, []);

  const handleSort = (field: KeyStatsSortField) => {
    if (sortBy === field) {
      setSortDirection((prev) => (prev === 'asc' ? 'desc' : 'asc'));
      return;
    }
    setSortBy(field);
    setSortDirection(field === 'api_key' || field === 'binding' ? 'asc' : 'desc');
  };

  const handleBindingChange = async (apiKey: string, nextValue: string) => {
    if (!isAccountBind) return;
    setSavingKey(apiKey);
    try {
      const latestYaml = await configFileApi.fetchConfigYaml();
      const nextYaml = updateApiKeyAuthBindingInYaml(
        latestYaml,
        apiKey,
        selectedBindingPayload(nextValue, authBindingOptions)
      );
      if (nextYaml === latestYaml) {
        throw new Error(t('monitor.key_stats.binding_no_change'));
      }
      await configFileApi.saveConfigYaml(nextYaml);
      showNotification(t('monitor.key_stats.binding_saved'), 'success');
      await onConfigChanged();
    } catch (err) {
      const message = err instanceof Error ? err.message : t('common.unknown_error');
      showNotification(`${t('monitor.key_stats.binding_save_failed')}: ${message}`, 'error');
    } finally {
      setSavingKey('');
    }
  };

  const getCountdownText = () => {
    if (statsLoading) return t('monitor.logs.refreshing');
    if (autoRefresh === 0) return t('monitor.logs.manual_refresh');
    if (countdown > 0) return t('monitor.logs.refresh_in_seconds', { seconds: countdown });
    return t('monitor.logs.refreshing');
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

  const showLoading = (statsLoading || loading) && rows.length === 0;

  return (
    <Card
      title={t('monitor.key_stats.title')}
      subtitle={
        <span>
          {formatTimeRangeCaption(timeRange, customRange, t)} ·{' '}
          {t('monitor.logs.showing', { start: pageStart, end: pageEnd, total: sortedRows.length })}
        </span>
      }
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
            onClick={() => setViewMode('table')}
            type="button"
          >
            {t('monitor.key_stats.view_table')}
          </button>
          <button
            className={`${styles.chartControlBtn} ${viewMode === 'donut' ? styles.active : ''}`}
            onClick={() => setViewMode('donut')}
            type="button"
          >
            {t('monitor.key_stats.view_donut')}
          </button>
          <button
            className={`${styles.chartControlBtn} ${viewMode === 'ranking' ? styles.active : ''}`}
            onClick={() => setViewMode('ranking')}
            type="button"
          >
            {t('monitor.key_stats.view_ranking')}
          </button>
        </div>

        <span className={styles.logLastUpdate}>{getCountdownText()}</span>

        <select
          className={styles.logSelect}
          value={autoRefresh}
          onChange={(e) => setAutoRefresh(Number(e.target.value))}
        >
          <option value="0">{t('monitor.logs.manual_refresh')}</option>
          <option value="5">{t('monitor.logs.refresh_5s')}</option>
          <option value="10">{t('monitor.logs.refresh_10s')}</option>
          <option value="15">{t('monitor.logs.refresh_15s')}</option>
          <option value="30">{t('monitor.logs.refresh_30s')}</option>
        </select>

        <select
          className={styles.logSelect}
          value={pageSize}
          onChange={(e) => setPageSize(Number(e.target.value))}
        >
          <option value="20">{t('monitor.logs.page_size_20')}</option>
          <option value="50">{t('monitor.logs.page_size_50')}</option>
          <option value="100">{t('monitor.logs.page_size_100')}</option>
        </select>
      </div>

      {!isAccountBind && (
        <div className={styles.keyStatsNotice}>{t('monitor.key_stats.account_bind_only')}</div>
      )}

      {showLoading ? (
        <div className={styles.emptyState}>{t('common.loading')}</div>
      ) : rows.length === 0 ? (
        <div className={styles.emptyState}>{t('monitor.no_data')}</div>
      ) : viewMode === 'donut' ? (
        <div className={styles.keyStatsVisual}>
          <div className={styles.donutWrapper}>
            <Doughnut data={chartData} options={chartOptions} />
            <div className={styles.donutCenter}>
              <div className={styles.donutLabelStack}>
                <div className={styles.donutLabel}>{t('monitor.key_stats.donut_total_share')}</div>
                <div className={styles.donutLabel}>{t('monitor.key_stats.donut_account_share')}</div>
              </div>
            </div>
          </div>
          <div className={styles.legendList}>
            {donutRows.map((item, index) => (
              <div key={item.api_key} className={styles.legendItem}>
                <span className={styles.legendDot} style={{ backgroundColor: COLORS[index] }} />
                <span className={styles.legendName} title={item.api_key}>
                  {item.displayName}
                </span>
                <div className={styles.legendValueGroup}>
                  <span className={styles.legendValue}>
                    {formatCompactTokenNumber(item.total_tokens)}
                  </span>
                  <div className={styles.legendPercentList}>
                    <span className={styles.legendPercentItem}>
                      {t('monitor.key_stats.donut_total_share')}: {formatPercent(item.effectiveTotalShare)}
                    </span>
                    <span className={styles.legendPercentItem}>
                      {t('monitor.key_stats.donut_account_share')}:{' '}
                      {formatPercent(item.effectiveAccountShare)}
                    </span>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : viewMode === 'ranking' ? (
        <div className={styles.keyRankingList}>
          {chartRows.map((item, index) => {
            const maxTokens = chartRows[0]?.total_tokens || 1;
            const width = Math.max(4, (item.total_tokens / maxTokens) * 100);
            return (
              <div key={item.api_key} className={styles.keyRankingRow}>
                <span className={styles.keyRankingIndex}>#{index + 1}</span>
                <span className={styles.keyRankingName} title={item.api_key}>
                  {item.displayName}
                </span>
                <div className={styles.keyRankingTrack}>
                  <span className={styles.keyRankingBar} style={{ width: `${width}%` }} />
                </div>
                <span className={styles.keyRankingValue}>
                  {formatCompactTokenNumber(item.total_tokens)}
                </span>
              </div>
            );
          })}
        </div>
      ) : (
        <>
          <div className={styles.tableWrapper}>
            <table className={`${styles.table} ${styles.keyStatsTable}`}>
              <thead>
                <tr>
                  <th>{renderSortHeader('api_key', t('monitor.key_stats.header_key'))}</th>
                  <th>{renderSortHeader('binding', t('monitor.key_stats.header_binding'))}</th>
                  <th>{renderSortHeader('total_tokens', t('monitor.key_stats.header_tokens'))}</th>
                  <th>
                    {renderSortHeader(
                      'account_token_share',
                      t('monitor.key_stats.header_account_share')
                    )}
                  </th>
                  <th>
                    {renderSortHeader(
                      'total_token_share',
                      t('monitor.key_stats.header_total_share')
                    )}
                  </th>
                </tr>
              </thead>
              <tbody>
                {pagedRows.map((item) => (
                  <tr key={item.api_key}>
                    <td title={item.api_key}>
                      <span className={styles.channelName}>{item.displayName}</span>
                      {item.displayName !== item.api_key && (
                        <span className={styles.channelSecret}> ({maskSecret(item.api_key)})</span>
                      )}
                    </td>
                    <td>
                      <div className={styles.keyBindingCell}>
                        <Select
                          value={item.bindingValue}
                          options={selectOptions}
                          onChange={(nextValue) =>
                            void handleBindingChange(item.api_key, nextValue)
                          }
                          disabled={!isAccountBind || savingKey === item.api_key}
                          ariaLabel={t('monitor.key_stats.header_binding')}
                        />
                      </div>
                    </td>
                    <td
                      className={styles.tokenCell}
                      title={item.total_tokens.toLocaleString('zh-CN')}
                    >
                      {formatCompactTokenNumber(item.total_tokens)}
                    </td>
                    <td
                      className={styles.tokenCell}
                      title={`${formatCompactTokenNumber(item.boundKeyTokens)} / ${formatCompactTokenNumber(item.effectiveAccountTokens)}`}
                    >
                      {formatPercent(item.effectiveAccountShare)}
                    </td>
                    <td className={styles.tokenCell}>{formatPercent(item.effectiveTotalShare)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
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
