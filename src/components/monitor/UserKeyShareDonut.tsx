import { useEffect, useMemo, useState } from 'react';
import {
  ArcElement,
  Chart as ChartJS,
  Tooltip,
  type ChartOptions,
  type TooltipItem,
} from 'chart.js';
import { Doughnut } from 'react-chartjs-2';
import {
  publicMonitorApi,
  type MonitorKeyTokenStatsItem,
  type MonitorKeyTokenStatsResponse,
  type MonitorTimeRangeQuery,
} from '@/services/api/monitor';
import { formatCompactTokenNumber } from '@/utils/monitor';
import styles from './UserKeyShareDonut.module.scss';

ChartJS.register(ArcElement, Tooltip);

export interface UserKeyShareDonutProps {
  apiKey?: string;
  params?: MonitorTimeRangeQuery;
  data?: MonitorKeyTokenStatsResponse | null;
  loading?: boolean;
  refreshKey?: number;
  isDark?: boolean;
  className?: string;
  rangeOptions?: Array<{ value: string | number; label: string }>;
  activeRange?: string | number;
  onRangeChange?: (range: string | number) => void;
}

type KeyShareSlice = {
  id: string;
  apiKey: string;
  label: string;
  title: string;
  value: number;
  chartValue?: number;
  percent: number;
  color: string;
  current?: boolean;
  other?: boolean;
};

const MAX_VISIBLE_SLICES = 10;
const CURRENT_COLOR = '#0f766e';
const OTHER_COLOR = 'rgba(148, 163, 184, 0.46)';
const EMPTY_COLOR = 'rgba(148, 163, 184, 0.18)';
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

function calcPercent(value: number, total: number): number {
  if (!Number.isFinite(value) || !Number.isFinite(total) || total <= 0) return 0;
  return Math.round((value * 1000) / total) / 10;
}

function formatPercent(value: number): string {
  return `${value.toFixed(1)}%`;
}

function normalizeToken(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function getItemLabel(item: MonitorKeyTokenStatsItem): string {
  return item.display_name?.trim() || item.api_key_name?.trim() || item.api_key;
}

function sameKey(left: string, right: string): boolean {
  return left.trim() !== '' && left.trim() === right.trim();
}

function getCurrentKey(data: MonitorKeyTokenStatsResponse | null, apiKey: string): string {
  return data?.current_key?.api_key?.trim() || apiKey.trim();
}

function getCurrentKeyLabel(data: MonitorKeyTokenStatsResponse | null, apiKey: string): string {
  const currentKey = getCurrentKey(data, apiKey);
  const currentName =
    data?.current_key?.display_name?.trim() || data?.current_key?.api_key_name?.trim();
  if (currentName) return currentName;
  const currentItem = (data?.items || []).find((item) => sameKey(item.api_key, currentKey));
  return currentItem ? getItemLabel(currentItem) : currentKey;
}

function buildSlices(
  data: MonitorKeyTokenStatsResponse | null,
  apiKey: string
): { slices: KeyShareSlice[]; totalTokens: number } {
  const currentKey = getCurrentKey(data, apiKey);
  const items = data?.items || [];
  const totalTokens =
    normalizeToken(data?.total_tokens ?? 0) ||
    items.reduce((sum, item) => sum + normalizeToken(item.total_tokens), 0);

  if (!data) {
    return {
      totalTokens: 0,
      slices: [
        {
          id: 'empty',
          apiKey: '',
          label: '暂无数据',
          title: '暂无数据',
          value: 1,
          percent: 0,
          color: EMPTY_COLOR,
        },
      ],
    };
  }

  if (totalTokens <= 0) {
    const currentItem = items.find((item) => sameKey(item.api_key, currentKey));
    const label = currentItem ? getItemLabel(currentItem) : getCurrentKeyLabel(data, apiKey);
    return {
      totalTokens: 0,
      slices: [
        {
          id: currentKey || 'current',
          apiKey: currentKey,
          label: label || '当前 Key',
          title: currentKey,
          value: 0,
          chartValue: 1,
          percent: 0,
          color: CURRENT_COLOR,
          current: true,
        },
      ],
    };
  }

  const ranked = items
    .map((item) => ({ item, value: normalizeToken(item.total_tokens) }))
    .filter(({ item, value }) => value > 0 || sameKey(item.api_key, currentKey))
    .sort((left, right) => {
      if (left.value === right.value) {
        return left.item.api_key.localeCompare(right.item.api_key);
      }
      return right.value - left.value;
    });

  const currentItem = items.find((item) => sameKey(item.api_key, currentKey));
  const currentEntry = currentItem
    ? { item: currentItem, value: normalizeToken(currentItem.total_tokens) }
    : null;
  const maxSelected = MAX_VISIBLE_SLICES - 1;
  const selected = new Map<string, { item: MonitorKeyTokenStatsItem; value: number }>();
  for (const entry of ranked.slice(0, maxSelected)) {
    selected.set(entry.item.api_key, entry);
  }

  if (currentEntry && !selected.has(currentEntry.item.api_key)) {
    if (selected.size >= maxSelected) {
      const lastNonCurrent = Array.from(selected.values())
        .reverse()
        .find((entry) => !sameKey(entry.item.api_key, currentKey));
      if (lastNonCurrent) selected.delete(lastNonCurrent.item.api_key);
    }
    selected.set(currentEntry.item.api_key, currentEntry);
  }

  const selectedEntries = Array.from(selected.values()).sort((left, right) => {
    const leftCurrent = sameKey(left.item.api_key, currentKey);
    const rightCurrent = sameKey(right.item.api_key, currentKey);
    if (leftCurrent !== rightCurrent) return leftCurrent ? -1 : 1;
    if (left.value === right.value) {
      return left.item.api_key.localeCompare(right.item.api_key);
    }
    return right.value - left.value;
  });

  let colorIndex = 0;
  const slices: KeyShareSlice[] = selectedEntries.map(({ item, value }) => {
    const current = sameKey(item.api_key, currentKey);
    const color = current ? CURRENT_COLOR : COLORS[colorIndex++ % COLORS.length];
    return {
      id: item.api_key,
      apiKey: item.api_key,
      label: getItemLabel(item),
      title: item.api_key,
      value,
      chartValue: current && value === 0 ? Math.max(totalTokens * 0.004, 1) : value,
      percent: calcPercent(value, totalTokens),
      color,
      current,
    };
  });

  const selectedTotal = selectedEntries.reduce((sum, entry) => sum + entry.value, 0);
  const otherValue = Math.max(0, totalTokens - selectedTotal);
  if (otherValue > 0) {
    slices.push({
      id: 'other',
      apiKey: '',
      label: '其他 Key',
      title: '其他 Key',
      value: otherValue,
      percent: calcPercent(otherValue, totalTokens),
      color: OTHER_COLOR,
      other: true,
    });
  }

  return { slices, totalTokens };
}

export function UserKeyShareDonut({
  apiKey = '',
  params,
  data,
  loading = false,
  refreshKey = 0,
  isDark = false,
  className,
  rangeOptions,
  activeRange,
  onRangeChange,
}: UserKeyShareDonutProps) {
  const [remoteData, setRemoteData] = useState<MonitorKeyTokenStatsResponse | null>(null);
  const [remoteLoading, setRemoteLoading] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (data !== undefined || !apiKey.trim()) return undefined;

    let cancelled = false;

    const load = async () => {
      setRemoteLoading(true);
      setFailed(false);
      try {
        const response = await publicMonitorApi.getKeyTokenStats({
          ...(params || {}),
          api_key: apiKey,
        });
        if (!cancelled) setRemoteData(response);
      } catch (err) {
        console.error('User key share load failed:', err);
        if (!cancelled) {
          setRemoteData(null);
          setFailed(true);
        }
      } finally {
        if (!cancelled) setRemoteLoading(false);
      }
    };

    void load();

    return () => {
      cancelled = true;
    };
  }, [apiKey, data, params, refreshKey]);

  const activeData = data !== undefined ? data : remoteData;
  const activeLoading = loading || remoteLoading;
  const title =
    activeData?.panel_title?.trim() || getCurrentKeyLabel(activeData, apiKey) || '当前凭证';
  const { slices, totalTokens } = useMemo(
    () => buildSlices(activeData, apiKey),
    [activeData, apiKey]
  );
  const hasRealData = Boolean(activeData) && !activeLoading && !failed;

  const chartOptions = useMemo<ChartOptions<'doughnut'>>(
    () => ({
      responsive: true,
      maintainAspectRatio: false,
      cutout: '61%',
      plugins: {
        legend: { display: false },
        tooltip: {
          enabled: hasRealData,
          backgroundColor: isDark ? '#1f2937' : '#ffffff',
          titleColor: isDark ? '#f9fafb' : '#111827',
          bodyColor: isDark ? '#d1d5db' : '#4b5563',
          borderColor: isDark ? '#374151' : '#e5e7eb',
          borderWidth: 1,
          padding: 10,
          callbacks: {
            label: (context: TooltipItem<'doughnut'>) => {
              const slice = slices[context.dataIndex];
              if (!slice) return '';
              return `${formatCompactTokenNumber(slice.value)} tokens (${formatPercent(slice.percent)})`;
            },
          },
        },
      },
    }),
    [hasRealData, isDark, slices]
  );

  const content = activeLoading ? (
    <div className={styles.emptyState}>加载中...</div>
  ) : failed ? (
    <div className={styles.emptyState}>暂无 Key 占比数据</div>
  ) : (
    <div className={styles.body}>
      <div className={styles.chartWrap} role="img" aria-label="Top 10 Key 占比空心图">
        <Doughnut
          data={{
            labels: slices.map((slice) => slice.label),
            datasets: [
              {
                data: slices.map((slice) => slice.chartValue ?? slice.value),
                backgroundColor: slices.map((slice) => slice.color),
                borderColor: isDark ? '#15181e' : '#ffffff',
                borderWidth: hasRealData ? 3 : 0,
                spacing: hasRealData ? 2 : 0,
              },
            ],
          }}
          options={chartOptions}
        />
        <div className={styles.center}>
          <span>token总消耗量</span>
          <strong>{formatCompactTokenNumber(totalTokens)}</strong>
        </div>
      </div>

      <div className={styles.list}>
        {slices.map((slice) => (
          <div key={slice.id} className={`${styles.row} ${slice.current ? styles.currentRow : ''}`}>
            <div className={styles.name}>
              <span className={styles.dot} style={{ backgroundColor: slice.color }} />
              <span className={styles.label} title={slice.title}>
                {slice.label}
              </span>
              {slice.current && <span className={styles.currentBadge}>当前</span>}
            </div>
            <div className={styles.value}>
              <strong>
                {slice.other || hasRealData ? formatCompactTokenNumber(slice.value) : '--'}
              </strong>
              <small>占比: {hasRealData ? formatPercent(slice.percent) : '--'}</small>
            </div>
          </div>
        ))}
      </div>
    </div>
  );

  return (
    <section className={`${styles.panel} ${className || ''}`} aria-label="Top 10 Key 占比">
      <div className={styles.header}>
        <div className={styles.title}>
          <h3>{title}</h3>
          <p>Top 10 Key / 占比</p>
        </div>
        {rangeOptions?.length ? (
          <div className={styles.rangeSegment} aria-label="Key 占比时间筛选">
            {rangeOptions.map((option) => {
              const active = String(option.value) === String(activeRange);
              return (
                <button
                  key={String(option.value)}
                  type="button"
                  className={active ? styles.active : ''}
                  onClick={() => onRangeChange?.(option.value)}
                  aria-pressed={active}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
        ) : null}
      </div>
      {content}
    </section>
  );
}
