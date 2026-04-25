import { useState, useEffect, useRef, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { useVirtualizer } from '@tanstack/react-virtual';
import { Card } from '@/components/ui/Card';
import { monitorApi, type MonitorRequestLogItem } from '@/services/api';
import { useDisableModel } from '@/hooks';
import { TimeRangeSelector, formatTimeRangeCaption, type TimeRange } from './TimeRangeSelector';
import { DisableModelModal } from './DisableModelModal';
import { UnsupportedDisableModal } from './UnsupportedDisableModal';
import {
  maskSecret,
  formatProviderDisplay,
  formatTimestamp,
  getProviderDisplayParts,
  buildMonitorTimeRangeParams,
  formatCompactTokenNumber,
  type DateRange,
} from '@/utils/monitor';
import styles from '@/pages/MonitorPage.module.scss';

interface RequestLogsProps {
  refreshKey: number;
  loading: boolean;
  providerMap: Record<string, string>;
  providerTypeMap: Record<string, string>;
  apiFilter: string;
  apiKeyNameMap?: Record<string, string>;
  authIndexDisplayMap?: Record<string, string>;
  authSourceDisplayMap?: Record<string, string>;
}

interface LogEntry {
  id: string;
  timestamp: string;
  timestampMs: number;
  apiKey: string;
  model: string;
  source: string;
  providerName: string | null;
  maskedKey: string;
  failed: boolean;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  firstTokenLatencyMs: number;
  tokensPerSecond: number;
  authIndex: string;
}

const ROW_HEIGHT = 40;
const LATENCY_BAR_COUNT = 6;

export function RequestLogs({
  refreshKey,
  loading,
  providerMap,
  providerTypeMap,
  apiFilter,
  apiKeyNameMap = {},
  authIndexDisplayMap = {},
  authSourceDisplayMap = {},
}: RequestLogsProps) {
  const { t } = useTranslation();
  const [filterApi, setFilterApi] = useState('');
  const [filterModel, setFilterModel] = useState('');
  const [filterSource, setFilterSource] = useState('');
  const [filterStatus, setFilterStatus] = useState<'' | 'success' | 'failed'>('');
  const [autoRefresh, setAutoRefresh] = useState(10);
  const [countdown, setCountdown] = useState(0);
  const countdownRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const fetchLogDataRef = useRef<() => Promise<void>>(() => Promise.resolve());

  const tableContainerRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLDivElement>(null);

  const [timeRange, setTimeRange] = useState<TimeRange>(1);
  const [customRange, setCustomRange] = useState<DateRange | undefined>();

  const [logEntries, setLogEntries] = useState<LogEntry[]>([]);
  const [logLoading, setLogLoading] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(0);
  const [filterOptions, setFilterOptions] = useState<{
    apis: string[];
    models: string[];
    sources: string[];
  }>({
    apis: [],
    models: [],
    sources: [],
  });

  // 使用禁用模型 Hook
  const {
    disableState,
    unsupportedState,
    disabling,
    isModelDisabled,
    handleDisableClick,
    handleConfirmDisable,
    handleCancelDisable,
    handleCloseUnsupported,
  } = useDisableModel({ providerMap, providerTypeMap });

  const handleScroll = useCallback(() => {
    if (tableContainerRef.current && headerRef.current) {
      headerRef.current.scrollLeft = tableContainerRef.current.scrollLeft;
    }
  }, []);

  const handleTimeRangeChange = useCallback((range: TimeRange, custom?: DateRange) => {
    setTimeRange(range);
    setCustomRange(custom);
    setPage(1);
  }, []);

  const toLogEntry = useCallback(
    (item: MonitorRequestLogItem, index: number): LogEntry => {
      const source = item.source || 'unknown';
      const { provider, masked } = getProviderDisplayParts(source, providerMap);
      const timestampMs = item.timestamp ? new Date(item.timestamp).getTime() : 0;
      return {
        id: `${item.timestamp}-${item.api_key}-${item.model}-${index}`,
        timestamp: item.timestamp,
        timestampMs,
        apiKey: item.api_key,
        model: item.model,
        source,
        providerName: provider,
        maskedKey: masked,
        failed: item.failed,
        inputTokens: item.input_tokens || 0,
        outputTokens: item.output_tokens || 0,
        cachedTokens: item.cached_tokens || 0,
        firstTokenLatencyMs: item.first_token_latency_ms || 0,
        tokensPerSecond: item.tokens_per_second || 0,
        authIndex: item.auth_index || '',
      };
    },
    [providerMap]
  );

  // 独立获取日志数据
  const fetchLogData = useCallback(async () => {
    setLogLoading(true);
    try {
      const params = {
        page,
        page_size: pageSize,
        api: filterApi || undefined,
        api_filter: apiFilter || undefined,
        model: filterModel || undefined,
        source: filterSource || undefined,
        status: filterStatus || undefined,
        ...buildMonitorTimeRangeParams(timeRange, customRange),
      };

      const response = await monitorApi.getRequestLogs(params);
      const items = (response.items || []).map(toLogEntry);
      setLogEntries(items);
      setTotal(response.total || 0);
      setTotalPages(response.total_pages || 0);
      setFilterOptions((prev) => ({
        apis: filterApi ? prev.apis : (response.filters?.apis || []),
        models: filterModel ? prev.models : (response.filters?.models || []),
        sources: filterSource ? prev.sources : (response.filters?.sources || []),
      }));

      const safePage = response.page || page;
      if (safePage !== page) {
        setPage(safePage);
      }
    } catch (err) {
      console.error('日志刷新失败：', err);
      setLogEntries([]);
      setTotal(0);
      setTotalPages(0);
    } finally {
      setLogLoading(false);
    }
  }, [
    page,
    pageSize,
    filterApi,
    apiFilter,
    filterModel,
    filterSource,
    filterStatus,
    timeRange,
    customRange,
    toLogEntry,
  ]);

  useEffect(() => {
    fetchLogDataRef.current = fetchLogData;
  }, [fetchLogData]);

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
          fetchLogDataRef.current();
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

  useEffect(() => {
    fetchLogData();
  }, [fetchLogData, refreshKey]);

  const rowVirtualizer = useVirtualizer({
    count: logEntries.length,
    getScrollElement: () => tableContainerRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 10,
  });

  const showLoading = (logLoading || loading) && logEntries.length === 0;

  const getCountdownText = () => {
    if (logLoading) {
      return t('monitor.logs.refreshing');
    }
    if (autoRefresh === 0) {
      return t('monitor.logs.manual_refresh');
    }
    if (countdown > 0) {
      return t('monitor.logs.refresh_in_seconds', { seconds: countdown });
    }
    return t('monitor.logs.refreshing');
  };

  const formatNumber = (num: number) => num.toLocaleString('zh-CN');

  const formatDuration = (ms: number) => {
    if (!ms || ms <= 0) return '-';
    const seconds = ms / 1000;
    if (seconds >= 60) {
      const minutes = Math.floor(seconds / 60);
      const remainSec = seconds - minutes * 60;
      return `${minutes}m${remainSec.toFixed(1)}s`;
    }
    return `${seconds.toFixed(1)}s`;
  };

  const formatTokPerSec = (tps: number) => {
    if (!tps || tps <= 0) return '-';
    return tps.toFixed(1);
  };

  const formatCacheHitRate = (cached: number, input: number) => {
    if (!input || input <= 0) return '-';
    return `${((cached / input) * 100).toFixed(1)}%`;
  };

  const getLatencyLevel = (ms: number): 'unknown' | 'good' | 'warning' | 'danger' => {
    if (!ms || ms <= 0) return 'unknown';
    const seconds = ms / 1000;
    if (seconds <= 10) return 'good';
    if (seconds <= 30) return 'warning';
    return 'danger';
  };

  const getLatencyFilledBars = (level: ReturnType<typeof getLatencyLevel>) => {
    switch (level) {
      case 'good':
        return 2;
      case 'warning':
        return 4;
      case 'danger':
        return LATENCY_BAR_COUNT;
      default:
        return 0;
    }
  };

  const renderFirstTokenLatency = (ms: number) => {
    const level = getLatencyLevel(ms);
    const filledBars = getLatencyFilledBars(level);
    const value = formatDuration(ms);

    return (
      <div className={styles.latencySignal} title={ms > 0 ? `${ms} ms` : '-'}>
        <div className={styles.latencyBars} aria-hidden="true">
          {Array.from({ length: LATENCY_BAR_COUNT }, (_, index) => (
            <span
              key={index}
              className={`${styles.latencyBar} ${
                index < filledBars ? styles[`latency${level[0].toUpperCase()}${level.slice(1)}`] : ''
              }`}
            />
          ))}
        </div>
        <span className={`${styles.latencyValue} ${level !== 'unknown' ? styles[`latency${level[0].toUpperCase()}${level.slice(1)}`] : ''}`}>
          {value}
        </span>
      </div>
    );
  };

  const formatAPIKeyDisplay = useCallback(
    (apiKey: string) => {
      const name = apiKeyNameMap[apiKey];
      return name ? `${name} (${apiKey})` : apiKey;
    },
    [apiKeyNameMap]
  );

  const formatSourceDisplay = useCallback(
    (source: string, authIndex?: string) => {
      const trimmedSource = source.trim();
      if (trimmedSource && authSourceDisplayMap[trimmedSource]) {
        return authSourceDisplayMap[trimmedSource];
      }
      if (authIndex && authIndexDisplayMap[authIndex]) {
        return authIndexDisplayMap[authIndex];
      }
      return formatProviderDisplay(source, providerMap);
    },
    [authIndexDisplayMap, authSourceDisplayMap, providerMap]
  );

  const goToPage = (nextPage: number) => {
    if (nextPage < 1) return;
    if (totalPages > 0 && nextPage > totalPages) return;
    setPage(nextPage);
  };

  const renderRow = (entry: LogEntry) => {
    const disabled = isModelDisabled(entry.source, entry.model);
    const authDisplayName = entry.authIndex || '-';
    const channelDisplayName = formatSourceDisplay(entry.source, entry.authIndex);

    const apiKeyName = apiKeyNameMap[entry.apiKey];

    return (
      <>
        <td title={authDisplayName}>{authDisplayName}</td>
        <td title={entry.apiKey}>
          {apiKeyName ? (
            <>
              <span className={styles.channelName}>{apiKeyName}</span>
              <span className={styles.channelSecret}> ({maskSecret(entry.apiKey)})</span>
            </>
          ) : (
            maskSecret(entry.apiKey)
          )}
        </td>
        <td title={entry.model}>{entry.model}</td>
        <td title={channelDisplayName}>
          <span className={styles.channelName}>{channelDisplayName}</span>
        </td>
        <td>
          <span className={`${styles.statusPill} ${entry.failed ? styles.failed : styles.success}`}>
            {entry.failed ? t('monitor.logs.failed') : t('monitor.logs.success')}
          </span>
        </td>
        <td>{renderFirstTokenLatency(entry.firstTokenLatencyMs)}</td>
        <td className={styles.tokenCell} title={formatNumber(entry.inputTokens)}>
          {formatCompactTokenNumber(entry.inputTokens)}
        </td>
        <td className={styles.tokenCell} title={formatNumber(entry.outputTokens)}>
          {formatCompactTokenNumber(entry.outputTokens)}
        </td>
        <td
          className={styles.tokenCell}
          title={`${formatNumber(entry.cachedTokens)} / ${formatNumber(entry.inputTokens)}`}
        >
          {formatCompactTokenNumber(entry.cachedTokens)} ({formatCacheHitRate(entry.cachedTokens, entry.inputTokens)})
        </td>
        <td>{formatTokPerSec(entry.tokensPerSecond)}</td>
        <td>{formatTimestamp(entry.timestamp)}</td>
        <td>
          {entry.source && entry.source !== '-' && entry.source !== 'unknown' ? (
            disabled ? (
              <span className={styles.disabledLabel}>{t('monitor.logs.disabled')}</span>
            ) : (
              <button
                className={styles.disableBtn}
                title={t('monitor.logs.disable_model')}
                onClick={() => handleDisableClick(entry.source, entry.model)}
              >
                {t('monitor.logs.disable')}
              </button>
            )
          ) : (
            '-'
          )}
        </td>
      </>
    );
  };

  const pageStart = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const pageEnd = total === 0 ? 0 : Math.min(page * pageSize, total);

  return (
    <>
      <Card
        title={t('monitor.logs.title')}
        subtitle={
          <span>
            {formatTimeRangeCaption(timeRange, customRange, t)} ·{' '}
            {t('monitor.logs.showing', { start: pageStart, end: pageEnd, total })}
            <span style={{ color: 'var(--text-tertiary)' }}>
              {' '}
              · {t('monitor.logs.scroll_hint')}
            </span>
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
        <div className={styles.logFilters}>
          <select
            className={styles.logSelect}
            value={filterApi}
            onChange={(e) => {
              setFilterApi(e.target.value);
              setPage(1);
            }}
          >
            <option value="">{t('monitor.logs.all_apis')}</option>
            {filterOptions.apis.map((api) => (
              <option key={api} value={api}>
                {formatAPIKeyDisplay(api)}
              </option>
            ))}
          </select>
          <select
            className={styles.logSelect}
            value={filterModel}
            onChange={(e) => {
              setFilterModel(e.target.value);
              setPage(1);
            }}
          >
            <option value="">{t('monitor.logs.all_models')}</option>
            {filterOptions.models.map((model) => (
              <option key={model} value={model}>
                {model}
              </option>
            ))}
          </select>
          <select
            className={styles.logSelect}
            value={filterSource}
            onChange={(e) => {
              setFilterSource(e.target.value);
              setPage(1);
            }}
          >
            <option value="">{t('monitor.logs.all_sources')}</option>
            {filterOptions.sources.map((source) => (
              <option key={source} value={source}>
                {formatSourceDisplay(source)}
              </option>
            ))}
          </select>
          <select
            className={styles.logSelect}
            value={filterStatus}
            onChange={(e) => {
              setFilterStatus(e.target.value as '' | 'success' | 'failed');
              setPage(1);
            }}
          >
            <option value="">{t('monitor.logs.all_status')}</option>
            <option value="success">{t('monitor.logs.success')}</option>
            <option value="failed">{t('monitor.logs.failed')}</option>
          </select>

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
            <option value="60">{t('monitor.logs.refresh_60s')}</option>
          </select>

          <select
            className={styles.logSelect}
            value={pageSize}
            onChange={(e) => {
              setPageSize(Number(e.target.value));
              setPage(1);
            }}
          >
            <option value="20">{t('monitor.logs.page_size_20')}</option>
            <option value="50">{t('monitor.logs.page_size_50')}</option>
            <option value="100">{t('monitor.logs.page_size_100')}</option>
          </select>
        </div>

        <div className={styles.tableWrapper}>
          {showLoading ? (
            <div className={styles.emptyState}>{t('common.loading')}</div>
          ) : logEntries.length === 0 ? (
            <div className={styles.emptyState}>{t('monitor.no_data')}</div>
          ) : (
            <>
              <div ref={headerRef} className={styles.stickyHeader}>
                <table className={`${styles.table} ${styles.virtualTable}`}>
                  <thead>
                    <tr>
                      <th>{t('monitor.logs.header_auth')}</th>
                      <th>{t('monitor.logs.header_api')}</th>
                      <th>{t('monitor.logs.header_model')}</th>
                      <th>{t('monitor.logs.header_source')}</th>
                      <th>{t('monitor.logs.header_status')}</th>
                      <th>{t('monitor.logs.header_first_token_latency')}</th>
                      <th>{t('monitor.logs.header_input')}</th>
                      <th>{t('monitor.logs.header_output')}</th>
                      <th>{t('monitor.logs.header_cache')}</th>
                      <th>{t('monitor.logs.header_response_speed')}</th>
                      <th>{t('monitor.logs.header_time')}</th>
                      <th>{t('monitor.logs.header_actions')}</th>
                    </tr>
                  </thead>
                </table>
              </div>

              <div
                ref={tableContainerRef}
                className={styles.virtualScrollContainer}
                style={{
                  height: 'calc(100vh - 420px)',
                  minHeight: '360px',
                  overflow: 'auto',
                }}
                onScroll={handleScroll}
              >
                <div
                  style={{
                    height: `${rowVirtualizer.getTotalSize()}px`,
                    width: '100%',
                    position: 'relative',
                  }}
                >
                  <table className={`${styles.table} ${styles.virtualTable}`}>
                    <tbody>
                      {rowVirtualizer.getVirtualItems().map((virtualRow) => {
                        const entry = logEntries[virtualRow.index];
                        return (
                          <tr
                            key={entry.id}
                            style={{
                              position: 'absolute',
                              top: 0,
                              left: 0,
                              width: '100%',
                              height: `${virtualRow.size}px`,
                              transform: `translateY(${virtualRow.start}px)`,
                              display: 'table',
                              tableLayout: 'fixed',
                            }}
                          >
                            {renderRow(entry)}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}
        </div>

        {totalPages > 0 && (
          <div className={styles.pagination}>
            <button className={styles.pageBtn} onClick={() => goToPage(1)} disabled={page <= 1}>
              {t('monitor.logs.first_page')}
            </button>
            <button
              className={styles.pageBtn}
              onClick={() => goToPage(page - 1)}
              disabled={page <= 1}
            >
              {t('monitor.logs.prev_page')}
            </button>
            <span className={styles.pageBtn}>
              {t('monitor.logs.page_info', { current: page, total: totalPages })}
            </span>
            <button
              className={styles.pageBtn}
              onClick={() => goToPage(page + 1)}
              disabled={page >= totalPages}
            >
              {t('monitor.logs.next_page')}
            </button>
            <button
              className={styles.pageBtn}
              onClick={() => goToPage(totalPages)}
              disabled={page >= totalPages}
            >
              {t('monitor.logs.last_page')}
            </button>
          </div>
        )}

        {logEntries.length > 0 && (
          <div
            style={{
              textAlign: 'center',
              fontSize: 12,
              color: 'var(--text-tertiary)',
              marginTop: 8,
            }}
          >
            {t('monitor.logs.total_count', { count: total })}
          </div>
        )}
      </Card>

      <DisableModelModal
        disableState={disableState}
        disabling={disabling}
        onConfirm={handleConfirmDisable}
        onCancel={handleCancelDisable}
      />

      <UnsupportedDisableModal state={unsupportedState} onClose={handleCloseUnsupported} />
    </>
  );
}
