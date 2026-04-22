import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import type { TooltipItem } from 'chart.js';
import { Doughnut } from 'react-chartjs-2';
import { Card } from '@/components/ui/Card';
import { Select } from '@/components/ui/Select';
import { CODEX_CONFIG } from '@/components/quota';
import { monitorApi, configFileApi, type MonitorKeyTokenStatsItem } from '@/services/api';
import type { AuthFileItem } from '@/types/authFile';
import type { CodexQuotaState, CodexQuotaWindow } from '@/types/quota';
import {
  buildMonitorTimeRangeParams,
  formatCompactTokenNumber,
  maskSecret,
  type DateRange,
} from '@/utils/monitor';
import { updateApiKeyAuthBindingInYaml, type ApiKeyConfigInfo } from '@/hooks/useVisualConfig';
import type { AuthBindingOption } from '@/types/visualConfig';
import { useNotificationStore } from '@/stores';
import { getStatusFromError } from '@/utils/quota';
import { normalizeAuthIndex } from '@/utils/usage';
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
  authFiles: AuthFileItem[];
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

type AccountScope = {
  authIndex: string;
  label: string;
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
  totalLabel: string;
  shareLabel: string;
  quotaRemainingLabel: string;
  quotaResetLabel: string;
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

function resolveFiveHourWindow(quota?: CodexQuotaState): CodexQuotaWindow | null {
  if (!quota || quota.status !== 'success') return null;
  return quota.windows.find((window) => window.id === 'five-hour') ?? null;
}

function resolveQuotaRemainingLabel(window: CodexQuotaWindow | null): string {
  if (!window) return '--';
  if (window.remainingAmount !== null && window.remainingAmount !== undefined) {
    return formatCompactTokenNumber(Math.max(0, window.remainingAmount));
  }
  if (window.usedPercent === null || window.usedPercent === undefined) {
    return '--';
  }
  return formatPercent(Math.max(0, Math.min(100, 100 - window.usedPercent)));
}

function resolveEarliestResetLabel(windows: CodexQuotaWindow[]): string {
  if (windows.length === 0) return '-';
  const timed = windows
    .filter((window) => window.resetAtMs !== null && window.resetAtMs !== undefined)
    .sort((left, right) => (left.resetAtMs ?? 0) - (right.resetAtMs ?? 0));
  if (timed.length > 0) {
    return timed[0].resetLabel;
  }
  return windows.map((window) => window.resetLabel).find((label) => label && label !== '-') || '-';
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
  apiFilter,
  isDark,
  apiKeyConfigMap,
  authFiles,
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
  const [quotaStates, setQuotaStates] = useState<Record<string, CodexQuotaState>>({});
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
    void fetchStats();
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

  const authFilesByIndex = useMemo(() => {
    const mapping = new Map<string, AuthFileItem>();
    authFiles.forEach((file) => {
      const authIndex = normalizeAuthIndex(file['auth_index'] ?? file.authIndex);
      if (authIndex && !mapping.has(authIndex)) {
        mapping.set(authIndex, file);
      }
    });
    return mapping;
  }, [authFiles]);

  const accountScopes = useMemo<AccountScope[]>(() => {
    const scopes: AccountScope[] = [];
    const seen = new Set<string>();

    authBindingOptions.forEach((option) => {
      const authIndex = option.authIndex?.trim();
      if (!authIndex || seen.has(authIndex)) return;
      scopes.push({ authIndex, label: option.label || authIndex });
      seen.add(authIndex);
    });

    rows.forEach((row) => {
      const authIndex = row.bindingAuthIndex.trim();
      if (!authIndex || seen.has(authIndex)) return;
      scopes.push({ authIndex, label: row.bindingLabel || authIndex });
      seen.add(authIndex);
    });

    return scopes;
  }, [authBindingOptions, rows]);

  const fetchQuotaStates = useCallback(async () => {
    if (accountScopes.length === 0) {
      setQuotaStates({});
      return;
    }

    const targetFiles = accountScopes
      .map((scope) => authFilesByIndex.get(scope.authIndex))
      .filter((file): file is AuthFileItem => Boolean(file));

    if (targetFiles.length === 0) {
      setQuotaStates({});
      return;
    }

    const uniqueFiles = Array.from(
      new Map(
        targetFiles
          .map((file) => [normalizeAuthIndex(file['auth_index'] ?? file.authIndex), file] as const)
          .filter(([authIndex]) => Boolean(authIndex))
      ).values()
    );

    setQuotaStates((prev) => {
      const next = { ...prev };
      uniqueFiles.forEach((file) => {
        const authIndex = normalizeAuthIndex(file['auth_index'] ?? file.authIndex);
        if (!authIndex || !CODEX_CONFIG.filterFn(file)) return;
        next[authIndex] = { status: 'loading', windows: prev[authIndex]?.windows ?? [] };
      });
      return next;
    });

    const results = await Promise.allSettled(
      uniqueFiles.map(async (file) => {
        const authIndex = normalizeAuthIndex(file['auth_index'] ?? file.authIndex);
        if (!authIndex) return null;
        if (!CODEX_CONFIG.filterFn(file)) {
          return [authIndex, { status: 'idle', windows: [] } satisfies CodexQuotaState] as const;
        }
        const data = await CODEX_CONFIG.fetchQuota(file, t);
        return [authIndex, CODEX_CONFIG.buildSuccessState(data)] as const;
      })
    );

    setQuotaStates((prev) => {
      const next = { ...prev };
      results.forEach((result, index) => {
        const file = uniqueFiles[index];
        const authIndex = normalizeAuthIndex(file['auth_index'] ?? file.authIndex);
        if (!authIndex) return;
        if (result.status === 'fulfilled') {
          const entry = result.value;
          if (!entry) return;
          next[entry[0]] = entry[1];
          return;
        }
        const error = result.reason;
        const message = error instanceof Error ? error.message : t('common.unknown_error');
        next[authIndex] = CODEX_CONFIG.buildErrorState(message, getStatusFromError(error));
      });
      return next;
    });
  }, [accountScopes, authFilesByIndex, t]);

  useEffect(() => {
    if (viewMode !== 'donut') return;
    void fetchQuotaStates();
  }, [fetchQuotaStates, refreshKey, viewMode]);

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

  const donutSections = useMemo<KeyTokenDonutSection[]>(() => {
    const sections: KeyTokenDonutSection[] = [];
    const quotaWindows = accountScopes
      .map((scope) => resolveFiveHourWindow(quotaStates[scope.authIndex]))
      .filter((window): window is CodexQuotaWindow => Boolean(window));
    const overallRemainingLabel =
      quotaWindows.length === 0
        ? accountScopes.some((scope) => quotaStates[scope.authIndex]?.status === 'loading')
          ? t('common.loading')
          : t('monitor.key_stats.quota_unavailable')
        : quotaWindows.every(
              (window) => window.remainingAmount !== null && window.remainingAmount !== undefined
            )
          ? formatCompactTokenNumber(
              quotaWindows.reduce((sum, window) => sum + Math.max(0, window.remainingAmount ?? 0), 0)
            )
          : quotaWindows.length === 1
            ? resolveQuotaRemainingLabel(quotaWindows[0])
            : t('monitor.key_stats.quota_per_account');

    sections.push({
      id: 'all',
      title: t('monitor.key_stats.donut_scope_all'),
      subtitle: t('monitor.key_stats.donut_scope_all_hint'),
      totalTokens,
      totalLabel: t('monitor.key_stats.donut_total_tokens'),
      shareLabel: t('monitor.key_stats.donut_total_share'),
      quotaRemainingLabel: overallRemainingLabel,
      quotaResetLabel: resolveEarliestResetLabel(quotaWindows),
      slices: buildDonutSlices(rows, totalTokens, (row) => row.total_tokens, t),
    });

    accountScopes.forEach((scope) => {
      const scopeRows = rows.filter((row) => row.bindingAuthIndex === scope.authIndex);
      const scopeTotal = Math.max(0, accountTotals[scope.authIndex] ?? 0);
      const quotaState = quotaStates[scope.authIndex];
      const quotaWindow = resolveFiveHourWindow(quotaState);
      const quotaRemainingLabel =
        quotaState?.status === 'loading'
          ? t('common.loading')
          : quotaWindow
            ? resolveQuotaRemainingLabel(quotaWindow)
            : t('monitor.key_stats.quota_unavailable');
      const quotaResetLabel =
        quotaState?.status === 'loading'
          ? t('common.loading')
          : quotaWindow?.resetLabel || '-';

      sections.push({
        id: scope.authIndex,
        title: scope.label,
        subtitle: t('monitor.key_stats.donut_scope_account_hint'),
        totalTokens: scopeTotal,
        totalLabel: t('monitor.key_stats.donut_total_tokens'),
        shareLabel: t('monitor.key_stats.donut_account_share'),
        quotaRemainingLabel,
        quotaResetLabel,
        slices: buildDonutSlices(scopeRows, scopeTotal, (row) => row.boundKeyTokens, t),
      });
    });

    return sections;
  }, [accountScopes, accountTotals, quotaStates, rows, t, totalTokens]);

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

  const showLoading = (statsLoading || loading) && rows.length === 0 && viewMode !== 'donut';

  const cardSubtitle = useMemo(() => {
    const prefix = formatTimeRangeCaption(timeRange, customRange, t);
    if (viewMode === 'table') {
      return (
        <span>
          {prefix} · {t('monitor.logs.showing', { start: pageStart, end: pageEnd, total: sortedRows.length })}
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
        {prefix} · {t('monitor.logs.showing', { start: chartRows.length > 0 ? 1 : 0, end: chartRows.length, total: chartRows.length })}
      </span>
    );
  }, [chartRows.length, customRange, donutSections.length, pageEnd, pageStart, sortedRows.length, t, timeRange, viewMode]);

  const buildChartOptions = (section: KeyTokenDonutSection) => ({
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
            const slice = section.slices[context.dataIndex];
            if (!slice || slice.placeholder) {
              return t('monitor.key_stats.donut_no_usage');
            }
            const value =
              typeof context.raw === 'number' ? context.raw : Number(context.raw) || 0;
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

        {viewMode === 'table' && (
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
          {donutSections.map((section, sectionIndex) => (
            <section
              key={section.id}
              className={`${styles.keyStatsDonutSection} ${sectionIndex === 0 ? styles.keyStatsDonutSectionWide : ''}`}
            >
              <div className={styles.keyStatsDonutHeader}>
                <div className={styles.keyStatsDonutHeaderText}>
                  <h3 className={styles.keyStatsDonutTitle}>{section.title}</h3>
                  <p className={styles.keyStatsDonutSubtitle}>{section.subtitle}</p>
                </div>
                <div className={styles.keyStatsQuotaMeta}>
                  <div className={styles.keyStatsQuotaItem}>
                    <span className={styles.keyStatsQuotaLabel}>
                      {t('monitor.key_stats.quota_remaining')}
                    </span>
                    <span className={styles.keyStatsQuotaValue}>{section.quotaRemainingLabel}</span>
                  </div>
                  <div className={styles.keyStatsQuotaItem}>
                    <span className={styles.keyStatsQuotaLabel}>
                      {t('monitor.key_stats.quota_reset')}
                    </span>
                    <span className={styles.keyStatsQuotaValue}>{section.quotaResetLabel}</span>
                  </div>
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
                  <div className={styles.donutCenter}>
                    <div className={styles.donutCenterValue}>
                      {formatCompactTokenNumber(section.totalTokens)}
                    </div>
                    <div className={styles.donutLabel}>{section.totalLabel}</div>
                  </div>
                </div>

                <div className={styles.legendList}>
                  {section.slices.map((slice) => (
                    <div key={`${section.id}-${slice.id}`} className={styles.legendItem}>
                      <span
                        className={styles.legendDot}
                        style={{ backgroundColor: slice.color }}
                      />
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
