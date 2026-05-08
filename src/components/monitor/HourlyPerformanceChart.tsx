import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Chart } from 'react-chartjs-2';
import type { ChartType, TooltipItem } from 'chart.js';
import { monitorApi, type MonitorHourlyPerformanceData } from '@/services/api/monitor';
import { formatProviderDisplay } from '@/utils/monitor';
import styles from '@/pages/MonitorPage.module.scss';

interface HourlyPerformanceChartProps {
  apiFilter: string;
  isDark: boolean;
  providerMap: Record<string, string>;
  authSourceDisplayMap: Record<string, string>;
}

type HourRange = 6 | 12 | 24 | 168;
type PerformanceGranularity = 'hour' | 'minute';

const EMPTY_DATA: MonitorHourlyPerformanceData = {
  slots: [],
  avg_rpm: [],
  avg_first_token_latency_ms: [],
  avg_local_queue_latency_ms: [],
  avg_upstream_first_token_latency_ms: [],
  granularity: 'hour',
};

export function HourlyPerformanceChart({
  apiFilter,
  isDark,
  providerMap,
  authSourceDisplayMap,
}: HourlyPerformanceChartProps) {
  const { t } = useTranslation();
  const [hourRange, setHourRange] = useState<HourRange>(12);
  const [granularity, setGranularity] = useState<PerformanceGranularity>('hour');
  const [selectedSource, setSelectedSource] = useState('');
  const [sourceOptions, setSourceOptions] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [performanceData, setPerformanceData] = useState<MonitorHourlyPerformanceData>(EMPTY_DATA);
  const minuteGranularityDisabled = hourRange > 24;

  const formatSourceLabel = useMemo(
    () => (source: string) => {
      const trimmed = source.trim();
      if (trimmed && authSourceDisplayMap[trimmed]) {
        return authSourceDisplayMap[trimmed];
      }
      return formatProviderDisplay(source, providerMap);
    },
    [authSourceDisplayMap, providerMap]
  );

  useEffect(() => {
    let cancelled = false;

    const params = {
      hours: hourRange,
      granularity: minuteGranularityDisabled ? 'hour' : granularity,
      ...(apiFilter ? { api_filter: apiFilter } : {}),
      ...(selectedSource ? { source: selectedSource } : {}),
    };

    const sourceParams = {
      page: 1,
      page_size: 1,
      ...(apiFilter ? { api_filter: apiFilter } : {}),
    };

    const loadPerformance = async () => {
      setLoading(true);
      try {
        const [data, logs] = await Promise.all([
          monitorApi.getHourlyPerformance(params),
          monitorApi.getRequestLogs(sourceParams).catch(() => null),
        ]);
        if (cancelled) return;
        setPerformanceData(data);
        if (logs?.filters?.sources) {
          setSourceOptions(logs.filters.sources);
        }
      } catch (err) {
        console.error('Hourly performance load failed:', err);
        if (cancelled) return;
        setPerformanceData({ ...EMPTY_DATA, granularity });
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    };

    void loadPerformance();

    return () => { cancelled = true; };
  }, [apiFilter, hourRange, granularity, minuteGranularityDisabled, selectedSource]);

  const hourRangeLabel = useMemo(() => {
    if (hourRange === 6) return t('monitor.hourly.last_6h');
    if (hourRange === 12) return t('monitor.hourly.last_12h');
    if (hourRange === 168) return t('monitor.hourly.last_7d');
    return t('monitor.hourly.last_24h');
  }, [hourRange, t]);

  const granularityLabel = useMemo(() => {
    return !minuteGranularityDisabled && granularity === 'minute'
      ? t('monitor.hourly.granularity_minute')
      : t('monitor.hourly.granularity_hour');
  }, [granularity, minuteGranularityDisabled, t]);

  const selectedSourceLabel = useMemo(() => {
    return selectedSource ? formatSourceLabel(selectedSource) : '';
  }, [formatSourceLabel, selectedSource]);

  const chartData = useMemo(() => {
    const labels = performanceData.slots.map((slot) => {
      const date = new Date(slot);
      if (!minuteGranularityDisabled && granularity === 'minute') {
        const hours = String(date.getHours()).padStart(2, '0');
        const minutes = String(date.getMinutes()).padStart(2, '0');
        return `${hours}:${minutes}`;
      }
      if (hourRange === 168) {
        return `${date.getMonth() + 1}/${date.getDate()} ${String(date.getHours()).padStart(2, '0')}:00`;
      }
      return `${date.getHours()}:00`;
    });

    return {
      labels,
      datasets: [
        {
          type: 'line' as const,
          label: t('monitor.hourly_performance.avg_rpm'),
          data: performanceData.avg_rpm,
          borderColor: '#3b82f6',
          backgroundColor: '#3b82f6',
          borderWidth: 2.5,
          tension: 0.35,
          yAxisID: 'y',
          pointRadius: 2.5,
          pointHoverRadius: 4,
          pointBackgroundColor: '#3b82f6',
        },
        {
          type: 'line' as const,
          label: t('monitor.hourly_performance.avg_local_queue_latency'),
          data: performanceData.avg_local_queue_latency_ms,
          borderColor: '#f59e0b',
          backgroundColor: '#f59e0b',
          borderWidth: 2.5,
          tension: 0.35,
          yAxisID: 'y1',
          pointRadius: 2.5,
          pointHoverRadius: 4,
          pointBackgroundColor: '#f59e0b',
        },
        {
          type: 'line' as const,
          label: t('monitor.hourly_performance.avg_upstream_first_token_latency'),
          data: performanceData.avg_upstream_first_token_latency_ms,
          borderColor: '#ef4444',
          backgroundColor: '#ef4444',
          borderWidth: 2.5,
          tension: 0.35,
          yAxisID: 'y1',
          pointRadius: 2.5,
          pointHoverRadius: 4,
          pointBackgroundColor: '#ef4444',
        },
      ],
    };
  }, [performanceData, granularity, hourRange, minuteGranularityDisabled, t]);

  const chartOptions = useMemo(() => ({
    responsive: true,
    maintainAspectRatio: false,
    interaction: {
      mode: 'index' as const,
      intersect: false,
    },
    plugins: {
      legend: {
        display: true,
        position: 'bottom' as const,
        labels: {
          color: isDark ? '#9ca3af' : '#6b7280',
          usePointStyle: true,
          padding: 12,
          font: {
            size: 11,
          },
        },
      },
      tooltip: {
        backgroundColor: isDark ? '#374151' : '#ffffff',
        titleColor: isDark ? '#f3f4f6' : '#111827',
        bodyColor: isDark ? '#d1d5db' : '#4b5563',
        borderColor: isDark ? '#4b5563' : '#e5e7eb',
        borderWidth: 1,
        padding: 12,
        callbacks: {
          label: (context: TooltipItem<ChartType>) => {
            const label = context.dataset.label || '';
            const value = Number(context.raw || 0);
            if (context.dataset.yAxisID === 'y1') {
              return `${label}: ${value.toFixed(0)} ms`;
            }
            return `${label}: ${value.toFixed(value >= 10 ? 1 : 2)}`;
          },
        },
      },
    },
    scales: {
      x: {
        grid: {
          color: isDark ? 'rgba(255, 255, 255, 0.06)' : 'rgba(0, 0, 0, 0.06)',
        },
        ticks: {
          color: isDark ? '#9ca3af' : '#6b7280',
          font: {
            size: 11,
          },
          maxTicksLimit:
            !minuteGranularityDisabled && granularity === 'minute'
              ? 12
              : hourRange === 168
                ? 14
                : undefined,
        },
      },
      y: {
        position: 'left' as const,
        grid: {
          color: isDark ? 'rgba(255, 255, 255, 0.06)' : 'rgba(0, 0, 0, 0.06)',
        },
        ticks: {
          color: isDark ? '#9ca3af' : '#6b7280',
          font: {
            size: 11,
          },
          callback: (value: string | number) => Number(value).toFixed(Number(value) >= 10 ? 1 : 2),
        },
        title: {
          display: true,
          text: t('monitor.hourly_performance.rpm_axis'),
          color: isDark ? '#9ca3af' : '#6b7280',
          font: {
            size: 11,
          },
        },
      },
      y1: {
        position: 'right' as const,
        grid: {
          drawOnChartArea: false,
        },
        ticks: {
          color: isDark ? '#9ca3af' : '#6b7280',
          font: {
            size: 11,
          },
          callback: (value: string | number) => `${value} ms`,
        },
        title: {
          display: true,
          text: t('monitor.hourly_performance.latency_axis'),
          color: isDark ? '#9ca3af' : '#6b7280',
          font: {
            size: 11,
          },
        },
      },
    },
  }), [granularity, hourRange, isDark, minuteGranularityDisabled, t]);

  const handleHourRangeChange = (nextRange: HourRange) => {
    setHourRange(nextRange);
    if (nextRange > 24 && granularity === 'minute') {
      setGranularity('hour');
    }
  };

  return (
    <div className={styles.chartCard}>
      <div className={styles.chartHeader}>
        <div>
          <h3 className={styles.chartTitle}>{t('monitor.hourly_performance.title')}</h3>
          <p className={styles.chartSubtitle}>
            {hourRangeLabel} · {granularityLabel}
            {selectedSourceLabel ? ` · ${selectedSourceLabel}` : ''}
          </p>
        </div>
        <div className={styles.segmentedChartControls}>
          <select
            className={styles.chartSelect}
            value={selectedSource}
            onChange={(e) => setSelectedSource(e.target.value)}
            aria-label={t('monitor.logs.all_sources')}
          >
            <option value="">{t('monitor.logs.all_sources')}</option>
            {sourceOptions.map((source) => (
              <option key={source} value={source}>
                {formatSourceLabel(source)}
              </option>
            ))}
          </select>
          <div className={styles.chartControls}>
            <button
              className={`${styles.chartControlBtn} ${hourRange === 6 ? styles.active : ''}`}
              onClick={() => handleHourRangeChange(6)}
            >
              {t('monitor.hourly.last_6h')}
            </button>
            <button
              className={`${styles.chartControlBtn} ${hourRange === 12 ? styles.active : ''}`}
              onClick={() => handleHourRangeChange(12)}
            >
              {t('monitor.hourly.last_12h')}
            </button>
            <button
              className={`${styles.chartControlBtn} ${hourRange === 24 ? styles.active : ''}`}
              onClick={() => handleHourRangeChange(24)}
            >
              {t('monitor.hourly.last_24h')}
            </button>
            <button
              className={`${styles.chartControlBtn} ${hourRange === 168 ? styles.active : ''}`}
              onClick={() => handleHourRangeChange(168)}
            >
              {t('monitor.hourly.last_7d')}
            </button>
          </div>
          <div className={styles.chartControls}>
            <button
              className={`${styles.chartControlBtn} ${granularity === 'hour' || minuteGranularityDisabled ? styles.active : ''}`}
              onClick={() => setGranularity('hour')}
            >
              {t('monitor.hourly.granularity_hour')}
            </button>
            <button
              className={`${styles.chartControlBtn} ${granularity === 'minute' ? styles.active : ''}`}
              onClick={() => setGranularity('minute')}
              disabled={minuteGranularityDisabled}
            >
              {t('monitor.hourly.granularity_minute')}
            </button>
          </div>
        </div>
      </div>

      <div className={styles.chartContent}>
        {loading || performanceData.slots.length === 0 ? (
          <div className={styles.chartEmpty}>
            {loading ? t('common.loading') : t('monitor.no_data')}
          </div>
        ) : (
          <Chart type="line" data={chartData} options={chartOptions} />
        )}
      </div>
    </div>
  );
}
