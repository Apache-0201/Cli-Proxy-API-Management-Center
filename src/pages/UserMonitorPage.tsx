import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArcElement,
  BarController,
  BarElement,
  CategoryScale,
  Chart as ChartJS,
  Filler,
  Legend,
  LineController,
  LineElement,
  LinearScale,
  PointElement,
  Title,
  Tooltip,
  type ActiveElement,
  type ChartData,
  type ChartEvent,
  type ChartOptions,
  type TooltipItem,
} from 'chart.js';
import { Chart } from 'react-chartjs-2';
import { Button } from '@/components/ui/Button';
import { UserKeyShareDonut } from '@/components/monitor/UserKeyShareDonut';
import {
  IconActivity,
  IconChartLine,
  IconCheck,
  IconRefreshCw,
  IconTimer,
  IconTrendingUp,
} from '@/components/ui/icons';
import {
  type MonitorDailyTrendItem,
  type MonitorHourlyTokensData,
  type MonitorKpiData,
  type MonitorRequestLogItem,
  publicMonitorApi,
} from '@/services/api';
import { useNotificationStore, useThemeStore } from '@/stores';
import type { CodexRateLimitInfo, CodexUsagePayload, CodexUsageWindow, Theme } from '@/types';
import { computeApiUrl, detectApiBaseFromLocation } from '@/utils/connection';
import {
  buildModelCostItems,
  formatCurrency,
  loadModelPrices,
  loadModelPricesFromConfigYaml,
  type ModelCostItem,
} from '@/utils/modelPricing';
import {
  formatCompactTokenNumber,
  formatMonitorLatencySeconds,
  resolveMonitorLogLatencyMetrics,
} from '@/utils/monitor';
import { formatCodexResetLabel, normalizeNumberValue, normalizePlanType } from '@/utils/quota';
import styles from './UserMonitorPage.module.scss';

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

type PortalRange = 'dayBeforeYesterday' | 'yesterday' | 1 | 7 | 30;
type ChartMode = 'daily' | 'intraday';
const DEFAULT_CHART_RANGE: PortalRange = 1;
const DEFAULT_CHART_MODE: ChartMode = 'intraday';
const DEFAULT_LOG_RANGE: PortalRange = 1;
const DEFAULT_KEY_SHARE_RANGE: PortalRange = 1;
const PORTAL_RANGE_OPTIONS: readonly PortalRange[] = ['dayBeforeYesterday', 'yesterday', 1, 7, 30];
const USER_MONITOR_DOC_URL = 'https://wiki.dxy.net/pages/viewpage.action?pageId=367939510';

type DateWindow = {
  start: Date;
  end: Date;
};

type SummaryCard = {
  id: string;
  title: string;
  accent: 'blue' | 'green' | 'orange' | 'slate';
  value: number;
  label: string;
  format?: 'tokens' | 'currency';
  costItems?: ModelCostItem[];
};

type ChartPoint = {
  key: string;
  label: string;
  title: string;
  input: number;
  output: number;
  reasoning: number;
  cached: number;
  total: number;
  requests?: number;
  failed?: number;
};

type TokenChartDatum = number | [number, number];

type PortalLogRow = {
  id: string;
  timestamp: string;
  model: string;
  failed: boolean;
  input: number;
  output: number;
  cached: number;
  totalDurationMs: number;
  firstTokenLatencyMs: number;
};

type PortalQuotaWindow = {
  id: 'five-hour' | 'weekly';
  label: string;
  remainingPercent: number | null;
  resetLabel: string;
};

type PortalQuotaLevel = 'high' | 'medium' | 'low' | 'unknown';

type PortalQuota = {
  planLabel: string | null;
  windows: PortalQuotaWindow[];
};

const STORAGE_KEY = 'token-pulse-user-monitor-api-key';
const LOG_PAGE_SIZE = 10;
const AUTO_REFRESH_MS = 30 * 60 * 1000;
const BIND_TIMEOUT_MS = 10 * 1000;
const FIVE_HOUR_SECONDS = 18000;
const WEEK_SECONDS = 604800;
const CHART_LEGEND_ORDER = new Map([
  ['总 Token', 0],
  ['缓存', 1],
  ['输入', 2],
  ['输出', 3],
]);

const CC_SWITCH_CODEX_PROVIDER = 'jobmd';
const CC_SWITCH_CODEX_ENDPOINT_PATH = '/v1';
const CC_SWITCH_CODEX_MODEL = 'gpt-5.4';
const CC_SWITCH_CODEX_REASONING_EFFORT = 'high';

const EMPTY_KPI: MonitorKpiData = {
  total_requests: 0,
  success_requests: 0,
  failed_requests: 0,
  success_rate: 0,
  total_tokens: 0,
  input_tokens: 0,
  output_tokens: 0,
  reasoning_tokens: 0,
  cached_tokens: 0,
  avg_tpm: 0,
  avg_rpm: 0,
  avg_rpd: 0,
};

function formatQuotaPlanLabel(value: unknown): string | null {
  const normalized = normalizePlanType(value);
  if (!normalized) return null;
  const planLabels: Record<string, string> = {
    pro: 'Pro 20x',
    plus: 'Plus',
    team: 'Team',
    free: 'Free',
  };
  return planLabels[normalized] ?? normalized.slice(0, 1).toUpperCase() + normalized.slice(1);
}

function getCodexWindowSeconds(window?: CodexUsageWindow | null): number | null {
  if (!window) return null;
  return normalizeNumberValue(window.limit_window_seconds ?? window.limitWindowSeconds);
}

function pickCodexQuotaWindows(limitInfo?: CodexRateLimitInfo | null): {
  fiveHourWindow: CodexUsageWindow | null;
  weeklyWindow: CodexUsageWindow | null;
} {
  const primaryWindow = limitInfo?.primary_window ?? limitInfo?.primaryWindow ?? null;
  const secondaryWindow = limitInfo?.secondary_window ?? limitInfo?.secondaryWindow ?? null;
  const rawWindows = [primaryWindow, secondaryWindow];

  let fiveHourWindow: CodexUsageWindow | null = null;
  let weeklyWindow: CodexUsageWindow | null = null;

  for (const window of rawWindows) {
    const seconds = getCodexWindowSeconds(window);
    if (seconds === FIVE_HOUR_SECONDS && !fiveHourWindow) {
      fiveHourWindow = window;
    } else if (seconds === WEEK_SECONDS && !weeklyWindow) {
      weeklyWindow = window;
    }
  }

  if (!fiveHourWindow && primaryWindow && primaryWindow !== weeklyWindow) {
    fiveHourWindow = primaryWindow;
  }
  if (!weeklyWindow && secondaryWindow && secondaryWindow !== fiveHourWindow) {
    weeklyWindow = secondaryWindow;
  }

  return { fiveHourWindow, weeklyWindow };
}

function buildPortalQuotaWindow(
  id: PortalQuotaWindow['id'],
  label: string,
  window: CodexUsageWindow | null,
  limitReached: boolean
): PortalQuotaWindow | null {
  if (!window) return null;

  const resetLabel = formatCodexResetLabel(window);
  const usedPercentRaw = normalizeNumberValue(window.used_percent ?? window.usedPercent);
  const usedPercent = usedPercentRaw ?? (limitReached && resetLabel !== '-' ? 100 : null);
  const remainingPercent =
    usedPercent === null ? null : Math.max(0, Math.min(100, 100 - usedPercent));

  return {
    id,
    label,
    remainingPercent,
    resetLabel,
  };
}

function buildPortalQuota(payload: CodexUsagePayload): PortalQuota | null {
  const rateLimit = payload.rate_limit ?? payload.rateLimit ?? null;
  const planLabel = formatQuotaPlanLabel(payload.plan_type ?? payload.planType);
  const { fiveHourWindow, weeklyWindow } = pickCodexQuotaWindows(rateLimit);
  const limitReached =
    Boolean(rateLimit?.limit_reached ?? rateLimit?.limitReached) || rateLimit?.allowed === false;

  const windows = [
    buildPortalQuotaWindow('five-hour', '5 小时限额', fiveHourWindow, limitReached),
    buildPortalQuotaWindow('weekly', '周限额', weeklyWindow, limitReached),
  ].filter((window): window is PortalQuotaWindow => Boolean(window));

  if (!planLabel && windows.length === 0) return null;
  return { planLabel, windows };
}

function formatQuotaPercent(value: number | null): string {
  return value === null ? '--' : `${Math.round(value)}%`;
}

function getQuotaLevel(value: number | null): PortalQuotaLevel {
  if (value === null) return 'unknown';
  if (value >= 80) return 'high';
  if (value >= 50) return 'medium';
  return 'low';
}

function normalizePortalKeyInput(value: string): string {
  return value.replace(/[\s\u200B-\u200D\uFEFF]/g, '');
}

function startOfDay(date: Date): Date {
  const value = new Date(date);
  value.setHours(0, 0, 0, 0);
  return value;
}

function endOfDay(date: Date): Date {
  const value = new Date(date);
  value.setHours(23, 59, 59, 999);
  return value;
}

function addDays(date: Date, days: number): Date {
  const value = new Date(date);
  value.setDate(value.getDate() + days);
  return value;
}

function getRangeWindow(range: PortalRange): DateWindow {
  const now = new Date();
  if (range === 'dayBeforeYesterday') {
    const day = addDays(now, -2);
    return { start: startOfDay(day), end: endOfDay(day) };
  }
  if (range === 'yesterday') {
    const day = addDays(now, -1);
    return { start: startOfDay(day), end: endOfDay(day) };
  }
  if (range === 1) {
    return { start: startOfDay(now), end: now };
  }
  return { start: startOfDay(addDays(now, -(range - 1))), end: now };
}

function getYearWindow(): DateWindow {
  const now = new Date();
  return { start: startOfDay(addDays(now, -364)), end: now };
}

function getDateWindow(dateKey: string): DateWindow {
  const date = new Date(`${dateKey}T00:00:00`);
  return { start: startOfDay(date), end: endOfDay(date) };
}

function toMonitorWindowParams(window: DateWindow) {
  return {
    start_time: window.start.toISOString(),
    end_time: window.end.toISOString(),
  };
}

function formatDate(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${month}-${day}`;
}

function formatDateTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '-';
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  const hour = String(date.getHours()).padStart(2, '0');
  const minute = String(date.getMinutes()).padStart(2, '0');
  const second = String(date.getSeconds()).padStart(2, '0');
  return `${year}-${month}-${day} ${hour}:${minute}:${second}`;
}

function formatDateRange(window: DateWindow): string {
  return `${formatDate(window.start)} ~ ${formatDate(window.end)}`;
}

function formatFullDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function formatFullDateRange(window: DateWindow): string {
  return `${formatFullDate(window.start)} ~ ${formatFullDate(window.end)}`;
}

function formatRangeLabel(range: PortalRange): string {
  if (range === 'dayBeforeYesterday') return '前天';
  if (range === 'yesterday') return '昨天';
  if (range === 1) return '今天';
  return `${range}天`;
}

function formatFullRangeLabel(range: PortalRange): string {
  if (range === 1) return '今日';
  if (range === 'yesterday') return '昨日';
  if (range === 'dayBeforeYesterday') return '前日';
  return `${range}日`;
}

function resolvePortalBaseUrl(): string {
  return computeApiUrl(detectApiBaseFromLocation()).replace(/\/+$/, '');
}

function resolveCurrentOrigin(): string {
  return window.location.origin.replace(/\/+$/, '') || resolvePortalBaseUrl();
}

function joinCcSwitchEndpoint(baseUrl: string, endpointPath: string): string {
  const normalizedPath = endpointPath.trim().replace(/\/+$/, '');
  if (!normalizedPath) return baseUrl;
  return baseUrl.toLowerCase().endsWith(normalizedPath.toLowerCase())
    ? baseUrl
    : `${baseUrl}${normalizedPath}`;
}

function encodeBase64(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = '';
  bytes.forEach((byte) => {
    binary += String.fromCharCode(byte);
  });
  return window.btoa(binary);
}

function buildCcSwitchCodexConfig(endpoint: string): string {
  return `model = "${CC_SWITCH_CODEX_MODEL}"
model_reasoning_effort = "${CC_SWITCH_CODEX_REASONING_EFFORT}"
model_provider = "${CC_SWITCH_CODEX_PROVIDER}"

[model_providers.${CC_SWITCH_CODEX_PROVIDER}]
base_url = "${endpoint}"
name = "${CC_SWITCH_CODEX_PROVIDER}"
requires_openai_auth = true
wire_api = "responses"
supports_websockets = true

[features]
multi_agent = true
unified_exec = true
`;
}

function buildCcSwitchCodexSettings(apiKey: string, endpoint: string): string {
  return JSON.stringify(
    {
      auth: {
        auth_mode: 'apikey',
        OPENAI_API_KEY: apiKey.trim(),
      },
      config: buildCcSwitchCodexConfig(endpoint),
    },
    null,
    2
  );
}

function buildCcSwitchUsageScript(): string {
  return `({
  request: {
    url: "{{baseUrl}}/v0/management/public/custom/monitor/kpi?api_key={{apiKey}}",
    method: "GET"
  },
  extractor: function(response) {
    var requests = Number(response && response.total_requests || 0) || 0;
    var tokens = Number(response && response.total_tokens || 0) || 0;
    return {
      planName: "CliProxy",
      isValid: true,
      used: requests,
      remaining: null,
      unit: "requests",
      extra: String(tokens) + " tokens"
    };
  }
})`;
}

function buildCcSwitchImportUrl(input: { apiKey: string; providerName: string }): string {
  const baseUrl = resolveCurrentOrigin();
  const endpoint = joinCcSwitchEndpoint(baseUrl, CC_SWITCH_CODEX_ENDPOINT_PATH);
  const params = new URLSearchParams({
    resource: 'provider',
    app: 'codex',
    name: input.providerName,
    homepage: baseUrl,
    endpoint,
    apiKey: input.apiKey.trim(),
    icon: 'codex',
    model: CC_SWITCH_CODEX_MODEL,
    configFormat: 'json',
    config: encodeBase64(buildCcSwitchCodexSettings(input.apiKey, endpoint)),
    enabled: 'true',
    usageEnabled: 'true',
    usageBaseUrl: baseUrl,
    usageScript: window.btoa(buildCcSwitchUsageScript()),
    usageAutoInterval: '30',
  });

  return `ccswitch://v1/import?${params.toString()}`;
}

function formatHourLabel(value: string, includeDate: boolean): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const hour = String(date.getHours()).padStart(2, '0');
  if (!includeDate) return `${hour}:00`;
  return `${formatDate(date)} ${hour}:00`;
}

function maskPortalKey(key: string): string {
  const trimmed = key.trim();
  if (!trimmed) return '';
  if (trimmed.length <= 10) return `${trimmed.slice(0, 2)}******${trimmed.slice(-2)}`;
  const prefixLength = trimmed.startsWith('sk-') ? 3 : 4;
  return `${trimmed.slice(0, prefixLength)}*****-${trimmed.slice(-4)}`;
}

function visibleTokenTotal(point: Pick<ChartPoint, 'input' | 'output'>): number {
  return point.input + point.output;
}

function visibleInputTokens(point: Pick<ChartPoint, 'input' | 'cached'>): number {
  return Math.max(point.input - point.cached, 0);
}

function formatCacheHitRate(cached: number, input: number): string {
  if (input <= 0) return '--';
  return `${((cached / input) * 100).toFixed(1)}%`;
}

function makeDailyPoints(items: MonitorDailyTrendItem[], window: DateWindow): ChartPoint[] {
  const byDate = new Map(items.map((item) => [item.date, item]));
  const points: ChartPoint[] = [];

  for (let day = startOfDay(window.start); day <= window.end; day = addDays(day, 1)) {
    const dateKey = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
    const item = byDate.get(dateKey);
    const input = item?.input_tokens || 0;
    const output = item?.output_tokens || 0;
    const cached = item?.cached_tokens || 0;
    const total = input + output;
    points.push({
      key: dateKey,
      label: formatDate(day),
      title: dateKey,
      input,
      output,
      reasoning: item?.reasoning_tokens || 0,
      cached,
      total,
      requests: item?.requests || 0,
      failed: item?.failed_requests || 0,
    });
  }

  return points;
}

function makeHourlyPoints(hoursData: MonitorHourlyTokensData, includeDate: boolean): ChartPoint[] {
  return (hoursData.hours || []).map((hour, index) => ({
    key: hour,
    label: formatHourLabel(hour, includeDate),
    title: formatHourLabel(hour, true),
    input: hoursData.input_tokens[index] || 0,
    output: hoursData.output_tokens[index] || 0,
    reasoning: hoursData.reasoning_tokens[index] || 0,
    cached: hoursData.cached_tokens[index] || 0,
    total:
      hoursData.total_tokens[index] ||
      (hoursData.input_tokens[index] || 0) + (hoursData.output_tokens[index] || 0),
  }));
}

function toLogRow(item: MonitorRequestLogItem, index: number): PortalLogRow {
  const latency = resolveMonitorLogLatencyMetrics(item);
  return {
    id: `${item.timestamp}-${item.model}-${index}`,
    timestamp: item.timestamp,
    model: item.model || '-',
    failed: item.failed,
    input: item.input_tokens || 0,
    output: item.output_tokens || 0,
    cached: item.cached_tokens || 0,
    totalDurationMs: latency.totalDurationMs,
    firstTokenLatencyMs: latency.firstTokenLatencyMs,
  };
}

function renderSummaryIcon(cardId: string) {
  if (cardId === 'today') return <IconTimer size={14} />;
  if (cardId === 'seven') return <IconChartLine size={14} />;
  if (cardId === 'thirty') return <IconTrendingUp size={14} />;
  return <IconActivity size={14} />;
}

function IconSun({ size = 18 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2" />
      <path d="M12 20v2" />
      <path d="m4.93 4.93 1.41 1.41" />
      <path d="m17.66 17.66 1.41 1.41" />
      <path d="M2 12h2" />
      <path d="M20 12h2" />
      <path d="m6.34 17.66-1.41 1.41" />
      <path d="m19.07 4.93-1.41 1.41" />
    </svg>
  );
}

const THEME_OPTIONS: Array<{ value: Theme; label: string }> = [
  { value: 'auto', label: '跟随系统' },
  { value: 'light', label: '浅色' },
  { value: 'white', label: '纯白' },
  { value: 'dark', label: '深色' },
];

export function UserMonitorPage() {
  const theme = useThemeStore((state) => state.theme);
  const resolvedTheme = useThemeStore((state) => state.resolvedTheme);
  const setTheme = useThemeStore((state) => state.setTheme);
  const isDark = resolvedTheme === 'dark';
  const showNotification = useNotificationStore((state) => state.showNotification);
  const themeMenuRef = useRef<HTMLDivElement | null>(null);

  const [inputKey, setInputKey] = useState('');
  const [boundKey, setBoundKey] = useState(() => localStorage.getItem(STORAGE_KEY) || '');
  const [currentKeyName, setCurrentKeyName] = useState('');
  const [portalError, setPortalError] = useState('');
  const [bindingLoading, setBindingLoading] = useState(false);
  const [refreshSeed, setRefreshSeed] = useState(0);
  const [themeMenuOpen, setThemeMenuOpen] = useState(false);
  const [quotaLoading, setQuotaLoading] = useState(false);
  const [quota, setQuota] = useState<PortalQuota | null>(null);
  const [quotaUnavailable, setQuotaUnavailable] = useState('');
  const [priceVersion, setPriceVersion] = useState(0);

  const [summaryLoading, setSummaryLoading] = useState(false);
  const [summaryCards, setSummaryCards] = useState<SummaryCard[]>([]);

  const [chartRange, setChartRange] = useState<PortalRange>(DEFAULT_CHART_RANGE);
  const [chartMode, setChartMode] = useState<ChartMode>(DEFAULT_CHART_MODE);
  const [intradayDate, setIntradayDate] = useState<string | null>(null);
  const [chartLoading, setChartLoading] = useState(false);
  const [chartPoints, setChartPoints] = useState<ChartPoint[]>([]);
  const [keyShareRange, setKeyShareRange] = useState<PortalRange>(DEFAULT_KEY_SHARE_RANGE);

  const [logRange, setLogRange] = useState<PortalRange>(DEFAULT_LOG_RANGE);
  const [logPage, setLogPage] = useState(1);
  const [logsLoading, setLogsLoading] = useState(false);
  const [logRows, setLogRows] = useState<PortalLogRow[]>([]);
  const [logTotal, setLogTotal] = useState(0);
  const [logTotalPages, setLogTotalPages] = useState(0);
  const [logKpi, setLogKpi] = useState<MonitorKpiData>(EMPTY_KPI);

  const currentKeyLabel = currentKeyName
    ? `${currentKeyName} (${maskPortalKey(boundKey)})`
    : maskPortalKey(boundKey);

  const handleCcSwitchImport = () => {
    if (!boundKey) {
      setPortalError('请先绑定 API key。');
      return;
    }
    window.open(
      buildCcSwitchImportUrl({
        apiKey: boundKey,
        providerName: CC_SWITCH_CODEX_PROVIDER,
      }),
      '_self'
    );
  };

  const resetData = useCallback(() => {
    setSummaryCards([]);
    setChartPoints([]);
    setLogRows([]);
    setLogTotal(0);
    setLogTotalPages(0);
    setLogKpi(EMPTY_KPI);
    setQuota(null);
    setQuotaUnavailable('');
    setCurrentKeyName('');
  }, []);

  const clearInvalidBoundKey = useCallback(() => {
    localStorage.removeItem(STORAGE_KEY);
    setBoundKey('');
    resetData();
  }, [resetData]);

  const handleBind = async () => {
    const nextKey = normalizePortalKeyInput(inputKey);
    if (!nextKey) {
      setPortalError('请输入 API key。');
      return;
    }

    setBindingLoading(true);
    setPortalError('');
    try {
      await publicMonitorApi.getKpi(
        {
          ...toMonitorWindowParams(getRangeWindow(1)),
          api_key: nextKey,
        },
        {
          timeoutMs: BIND_TIMEOUT_MS,
          timeoutMessage: '绑定超时：10 秒内未收到服务器响应，请检查网络后重试。',
        }
      );
      localStorage.setItem(STORAGE_KEY, nextKey);
      setBoundKey(nextKey);
      setInputKey('');
      setRefreshSeed((value) => value + 1);
      showNotification('key 绑定成功，数据已刷新。', 'success');
    } catch (err) {
      const status = (err as { status?: number }).status;
      const code = (err as { code?: string }).code;
      const message =
        status === 404
          ? 'key 不存在，请确认输入的是已分配 key。'
          : code === 'ETIMEDOUT'
            ? err instanceof Error
              ? err.message
              : '绑定超时：10 秒内未收到服务器响应，请检查网络后重试。'
            : err instanceof Error
              ? err.message
              : '绑定失败';
      setPortalError(message);
      showNotification(`绑定失败：${message}`, 'error');
    } finally {
      setBindingLoading(false);
    }
  };

  const handleUnbind = () => {
    localStorage.removeItem(STORAGE_KEY);
    setBoundKey('');
    setPortalError('');
    resetData();
    showNotification('已解绑当前 key。', 'success');
  };

  const handleRefresh = () => {
    if (!boundKey) {
      setPortalError('请先绑定 API key。');
      return;
    }
    setRefreshSeed((value) => value + 1);
  };

  const handleThemeSelect = (nextTheme: Theme) => {
    setTheme(nextTheme);
    setThemeMenuOpen(false);
  };

  useEffect(() => {
    if (!boundKey) return undefined;

    const refreshTimer = window.setInterval(() => {
      setRefreshSeed((value) => value + 1);
    }, AUTO_REFRESH_MS);

    return () => window.clearInterval(refreshTimer);
  }, [boundKey]);

  useEffect(() => {
    const handleModelPricesUpdated = () => setPriceVersion((value) => value + 1);
    window.addEventListener('model-prices-updated', handleModelPricesUpdated);
    window.addEventListener('storage', handleModelPricesUpdated);
    return () => {
      window.removeEventListener('model-prices-updated', handleModelPricesUpdated);
      window.removeEventListener('storage', handleModelPricesUpdated);
    };
  }, []);

  useEffect(() => {
    if (!boundKey) {
      setCurrentKeyName('');
      return;
    }

    let cancelled = false;
    publicMonitorApi
      .getKeyTokenStats({
        ...toMonitorWindowParams(getRangeWindow(DEFAULT_KEY_SHARE_RANGE)),
        api_key: boundKey,
      })
      .then((payload) => {
        if (cancelled) return;
        setCurrentKeyName(payload.current_key?.api_key_name?.trim() || '');
      })
      .catch(() => {
        if (!cancelled) setCurrentKeyName('');
      });

    return () => {
      cancelled = true;
    };
  }, [boundKey, refreshSeed]);

  useEffect(() => {
    if (!themeMenuOpen) return;

    const handlePointerDown = (event: MouseEvent) => {
      if (!themeMenuRef.current?.contains(event.target as Node)) {
        setThemeMenuOpen(false);
      }
    };

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setThemeMenuOpen(false);
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleEscape);

    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [themeMenuOpen]);

  useEffect(() => {
    if (!boundKey) {
      setQuota(null);
      setQuotaUnavailable('');
      return;
    }

    let cancelled = false;
    setQuotaLoading(true);
    setQuotaUnavailable('');

    publicMonitorApi
      .getQuota(
        { api_key: boundKey },
        {
          timeoutMs: BIND_TIMEOUT_MS,
          timeoutMessage: '额度数据加载超时：10 秒内未收到服务器响应。',
        }
      )
      .then((payload) => {
        if (cancelled) return;
        const nextQuota = buildPortalQuota(payload);
        setQuota(nextQuota);
        setQuotaUnavailable(nextQuota ? '' : '暂无额度信息');
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const status = (err as { status?: number }).status;
        const message =
          status === 404
            ? '当前 key 暂无绑定凭证额度'
            : err instanceof Error
              ? err.message
              : '额度信息加载失败';
        setQuota(null);
        setQuotaUnavailable(message);
      })
      .finally(() => {
        if (!cancelled) setQuotaLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [boundKey, refreshSeed]);

  useEffect(() => {
    if (!boundKey) {
      resetData();
      return;
    }

    let cancelled = false;
    setSummaryLoading(true);

    const today = getRangeWindow(1);
    const sevenDays = getRangeWindow(7);
    const thirtyDays = getRangeWindow(30);
    const year = getYearWindow();

    Promise.all([
      publicMonitorApi.getKpi({ ...toMonitorWindowParams(today), api_key: boundKey }),
      publicMonitorApi.getKpi({ ...toMonitorWindowParams(sevenDays), api_key: boundKey }),
      publicMonitorApi.getKpi({ ...toMonitorWindowParams(thirtyDays), api_key: boundKey }),
      publicMonitorApi.getKpi({ ...toMonitorWindowParams(year), api_key: boundKey }),
      publicMonitorApi.getModelDistribution({
        ...toMonitorWindowParams(year),
        api_key: boundKey,
        sort: 'tokens',
        limit: 100,
      }),
      loadModelPricesFromConfigYaml().catch(() => loadModelPrices()),
    ])
      .then(([todayKpi, sevenKpi, thirtyKpi, yearKpi, yearDistribution, prices]) => {
        if (cancelled) return;
        const yearCosts = buildModelCostItems(yearDistribution.items || [], prices);
        const yearTotalCost = yearCosts.reduce((sum, item) => sum + item.cost, 0);
        setSummaryCards([
          {
            id: 'today',
            title: '今日消耗',
            accent: 'blue',
            value: todayKpi.total_tokens,
            label: formatDateRange(today),
          },
          {
            id: 'seven',
            title: '近 7 天消耗',
            accent: 'green',
            value: sevenKpi.total_tokens,
            label: formatDateRange(sevenDays),
          },
          {
            id: 'thirty',
            title: '近 30 天消耗',
            accent: 'orange',
            value: thirtyKpi.total_tokens,
            label: formatDateRange(thirtyDays),
          },
          {
            id: 'year',
            title: '成本（近一年）',
            accent: 'slate',
            value: yearTotalCost,
            label: yearKpi.total_tokens > 0 ? formatFullDateRange(year) : '暂无消耗',
            format: 'currency',
            costItems: yearCosts,
          },
        ]);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const status = (err as { status?: number }).status;
        const message =
          status === 404
            ? '当前绑定 key 不存在或已被移除，请重新绑定。'
            : err instanceof Error
              ? err.message
              : '汇总数据加载失败';
        if (status === 404) clearInvalidBoundKey();
        setPortalError(message);
        setSummaryCards([]);
      })
      .finally(() => {
        if (!cancelled) setSummaryLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [boundKey, clearInvalidBoundKey, priceVersion, refreshSeed, resetData]);

  useEffect(() => {
    if (!boundKey) {
      setChartPoints([]);
      return;
    }

    let cancelled = false;
    setChartLoading(true);

    const loadChart = async () => {
      const activeChartWindow = getRangeWindow(chartRange);
      if (chartMode === 'daily' || chartRange === 30) {
        const response = await publicMonitorApi.getDailyTrend({
          ...toMonitorWindowParams(activeChartWindow),
          api_key: boundKey,
        });
        return makeDailyPoints(response.items || [], activeChartWindow);
      }

      const intradayWindow = intradayDate ? getDateWindow(intradayDate) : activeChartWindow;
      const hours = chartRange === 7 && !intradayDate ? 168 : 24;
      const response = await publicMonitorApi.getHourlyTokens({
        ...toMonitorWindowParams(intradayWindow),
        hours,
        api_key: boundKey,
      });
      return makeHourlyPoints(response, chartRange === 7 && !intradayDate);
    };

    loadChart()
      .then((points) => {
        if (!cancelled) setChartPoints(points);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const status = (err as { status?: number }).status;
        const message =
          status === 404
            ? '当前绑定 key 不存在或已被移除，请重新绑定。'
            : err instanceof Error
              ? err.message
              : '历史消耗加载失败';
        if (status === 404) clearInvalidBoundKey();
        setPortalError(message);
        setChartPoints([]);
      })
      .finally(() => {
        if (!cancelled) setChartLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [boundKey, chartMode, chartRange, clearInvalidBoundKey, intradayDate, refreshSeed]);

  useEffect(() => {
    if (!boundKey) {
      setLogRows([]);
      setLogTotal(0);
      setLogTotalPages(0);
      setLogKpi(EMPTY_KPI);
      return;
    }

    let cancelled = false;
    setLogsLoading(true);
    const activeLogWindow = getRangeWindow(logRange);

    Promise.all([
      publicMonitorApi.getRequestLogs({
        ...toMonitorWindowParams(activeLogWindow),
        api_key: boundKey,
        page: logPage,
        page_size: LOG_PAGE_SIZE,
      }),
      publicMonitorApi.getKpi({ ...toMonitorWindowParams(activeLogWindow), api_key: boundKey }),
    ])
      .then(([logsResp, kpiResp]) => {
        if (cancelled) return;
        setLogRows((logsResp.items || []).map(toLogRow));
        setLogTotal(logsResp.total || 0);
        setLogTotalPages(logsResp.total_pages || 0);
        setLogKpi(kpiResp);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const status = (err as { status?: number }).status;
        const message =
          status === 404
            ? '当前绑定 key 不存在或已被移除，请重新绑定。'
            : err instanceof Error
              ? err.message
              : '请求日志加载失败';
        if (status === 404) clearInvalidBoundKey();
        setPortalError(message);
        setLogRows([]);
        setLogTotal(0);
        setLogTotalPages(0);
        setLogKpi(EMPTY_KPI);
      })
      .finally(() => {
        if (!cancelled) setLogsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [boundKey, clearInvalidBoundKey, logPage, logRange, refreshSeed]);

  const chartData = useMemo<ChartData<'bar' | 'line', TokenChartDatum[], string>>(
    () => ({
      labels: chartPoints.map((point) => point.label),
      datasets: [
        {
          type: 'line' as const,
          label: '总 Token',
          data: chartPoints.map((point) => point.total),
          borderColor: '#1479ff',
          backgroundColor: '#ffffff',
          borderWidth: 2,
          tension: 0.36,
          pointRadius: 4,
          pointHoverRadius: 6,
          pointBorderColor: '#1479ff',
          pointBackgroundColor: '#ffffff',
          pointBorderWidth: 2,
          yAxisID: 'yTotal',
          order: 0,
        },
        {
          type: 'bar' as const,
          label: '输入',
          data: chartPoints.map(visibleInputTokens),
          backgroundColor: '#1d7af3',
          borderColor: '#1d7af3',
          borderWidth: 0,
          borderRadius: 4,
          barPercentage: 0.62,
          categoryPercentage: 0.72,
          stack: 'tokens',
          yAxisID: 'y',
          order: 1,
        },
        {
          type: 'bar' as const,
          label: '缓存',
          data: chartPoints.map((point) => point.cached),
          backgroundColor: '#ff832b',
          borderColor: '#ff832b',
          borderWidth: 0,
          borderRadius: 4,
          barPercentage: 0.62,
          categoryPercentage: 0.72,
          stack: 'tokens',
          yAxisID: 'y',
          order: 1,
        },
        {
          type: 'bar' as const,
          label: '输出',
          data: chartPoints.map((point) => point.output),
          backgroundColor: '#18a765',
          borderColor: '#18a765',
          borderWidth: 0,
          borderRadius: 4,
          barPercentage: 0.62,
          categoryPercentage: 0.72,
          stack: 'tokens',
          yAxisID: 'y',
          order: 1,
        },
      ],
    }),
    [chartPoints]
  );

  const chartSuggestedMax = useMemo(() => {
    const maxValue = Math.max(
      0,
      ...chartPoints.map((point) => point.total || visibleTokenTotal(point))
    );
    return maxValue > 0 ? maxValue * 1.12 : undefined;
  }, [chartPoints]);

  const chartCacheHitRate = useMemo(() => {
    const input = chartPoints.reduce((sum, point) => sum + point.input, 0);
    const cached = chartPoints.reduce((sum, point) => sum + point.cached, 0);
    return formatCacheHitRate(cached, input);
  }, [chartPoints]);

  const keyShareParams = useMemo(
    () => toMonitorWindowParams(getRangeWindow(keyShareRange)),
    [keyShareRange]
  );

  const chartOptions = useMemo<ChartOptions<'bar' | 'line'>>(
    () => ({
      responsive: true,
      maintainAspectRatio: false,
      interaction: {
        mode: 'index',
        intersect: false,
      },
      onClick: (_event: ChartEvent, elements: ActiveElement[]) => {
        if (chartMode !== 'daily' || elements.length === 0) return;
        const point = chartPoints[elements[0].index];
        if (!point) return;
        setIntradayDate(point.key);
        setChartMode('intraday');
      },
      plugins: {
        legend: {
          display: true,
          position: 'bottom',
          labels: {
            color: isDark ? '#a7b1c2' : '#667085',
            usePointStyle: true,
            boxWidth: 9,
            boxHeight: 9,
            padding: 18,
            sort: (a, b) =>
              (CHART_LEGEND_ORDER.get(a.text) ?? 99) - (CHART_LEGEND_ORDER.get(b.text) ?? 99),
          },
        },
        tooltip: {
          backgroundColor: isDark ? '#202938' : '#ffffff',
          titleColor: isDark ? '#f8fafc' : '#101828',
          bodyColor: isDark ? '#d7deea' : '#344054',
          borderColor: isDark ? '#3b4657' : '#d9e2ef',
          borderWidth: 1,
          padding: 12,
          callbacks: {
            title: (items: TooltipItem<'bar' | 'line'>[]) => {
              const point = chartPoints[items[0]?.dataIndex ?? 0];
              return point?.title || '';
            },
            label: (context: TooltipItem<'bar' | 'line'>) => {
              const label = context.dataset.label || '';
              const point = chartPoints[context.dataIndex];
              const value =
                label === '总 Token'
                  ? point?.total || 0
                  : label === '输入'
                    ? visibleInputTokens(point || { input: 0, cached: 0 })
                    : label === '输出'
                      ? point?.output || 0
                      : point?.cached || 0;
              return `${label}: ${formatCompactTokenNumber(value)}`;
            },
          },
        },
      },
      scales: {
        x: {
          stacked: true,
          grid: {
            display: false,
          },
          ticks: {
            color: isDark ? '#a7b1c2' : '#667085',
            maxRotation:
              chartRange === 30 || (chartMode === 'intraday' && chartRange === 7) ? 48 : 0,
            autoSkip: true,
            maxTicksLimit:
              chartRange === 30 || (chartMode === 'intraday' && chartRange === 7) ? 12 : 16,
          },
        },
        y: {
          stacked: true,
          beginAtZero: true,
          suggestedMax: chartSuggestedMax,
          grid: {
            color: isDark ? 'rgba(167, 177, 194, 0.14)' : 'rgba(102, 112, 133, 0.18)',
          },
          ticks: {
            color: isDark ? '#a7b1c2' : '#667085',
            callback: (value) => formatCompactTokenNumber(Number(value)),
          },
          title: {
            display: true,
            text: 'Token 数量',
            color: isDark ? '#a7b1c2' : '#667085',
          },
        },
        yTotal: {
          stacked: false,
          display: false,
          beginAtZero: true,
          suggestedMax: chartSuggestedMax,
          grid: {
            drawOnChartArea: false,
          },
        },
      },
    }),
    [chartMode, chartPoints, chartRange, chartSuggestedMax, isDark]
  );

  const chartSubtitle = useMemo(() => {
    if (!boundKey) return '绑定 key 后展示按输入、输出与缓存命中的 Token 消耗。';
    if (chartMode === 'intraday') {
      if (intradayDate) return `${intradayDate} · Intraday`;
      return `${formatFullRangeLabel(chartRange)} · Intraday`;
    }
    return `${formatFullRangeLabel(chartRange)} · Daily`;
  }, [boundKey, chartMode, chartRange, intradayDate]);

  const pageNumbers = useMemo(() => {
    if (logTotalPages <= 0) return [];
    const start = Math.max(1, logPage - 1);
    const end = Math.min(logTotalPages, start + 2);
    return Array.from({ length: end - start + 1 }, (_, index) => start + index);
  }, [logPage, logTotalPages]);

  const canUseIntraday = chartRange !== 30;
  const busy = bindingLoading || quotaLoading || summaryLoading || chartLoading || logsLoading;
  const showLogLoadingRow = logsLoading && logRows.length === 0;
  const showLogEmptyRow = !logsLoading && logRows.length === 0;
  const showLogLoadingOverlay = logsLoading && logRows.length > 0;

  return (
    <div className={styles.page}>
      <div className={styles.header}>
        <div className={styles.titleBlock}>
          <h1 className={styles.pageTitle}>Token 监控台</h1>
          <p className={styles.pageSubtitle}>
            <span>实时追踪代理 Token 消耗</span>
            <a
              className={styles.subtitleDocLink}
              href={USER_MONITOR_DOC_URL}
              target="_blank"
              rel="noopener noreferrer"
            >
              配置文档
            </a>
          </p>
        </div>
        <div className={styles.headerActions}>
          <span className={styles.autoRefreshNote}>30分钟自动刷新</span>
          <Button
            className={styles.portalIconButton}
            variant="ghost"
            size="sm"
            onClick={handleRefresh}
            disabled={!boundKey || busy}
            title="刷新数据"
            aria-label="刷新数据"
          >
            <IconRefreshCw size={18} />
          </Button>
          <div className={styles.themeMenu} ref={themeMenuRef}>
            <Button
              className={styles.portalIconButton}
              variant="ghost"
              size="sm"
              onClick={() => setThemeMenuOpen((value) => !value)}
              title="切换主题"
              aria-label="切换主题"
              aria-haspopup="menu"
              aria-expanded={themeMenuOpen}
            >
              <IconSun />
            </Button>
            {themeMenuOpen ? (
              <div className={styles.themePopover} role="menu" aria-label="切换主题">
                {THEME_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    className={`${styles.themeOption} ${
                      theme === option.value ? styles.activeThemeOption : ''
                    }`}
                    onClick={() => handleThemeSelect(option.value)}
                    role="menuitemradio"
                    aria-checked={theme === option.value}
                  >
                    <span>{option.label}</span>
                    {theme === option.value ? <span>✓</span> : null}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        </div>
      </div>

      <section className={styles.filters}>
        <div className={styles.filterGroup}>
          <span className={styles.filterLabel}>丁香园 Token key</span>
          {boundKey ? (
            <div className={styles.boundKeyControls}>
              <div className={styles.currentKey}>
                <span className={styles.statusIcon}>
                  <IconCheck size={16} />
                </span>
                <span title={boundKey}>当前 key: {currentKeyLabel}</span>
              </div>
              <Button
                className={styles.portalButton}
                variant="secondary"
                onClick={handleUnbind}
                disabled={bindingLoading}
              >
                解绑
              </Button>
              <button
                className={styles.ccSwitchImportButton}
                type="button"
                onClick={handleCcSwitchImport}
                title="导入 CC-Switch"
              >
                导入CC-Switch
              </button>
            </div>
          ) : (
            <div className={styles.bindControls}>
              <input
                className={styles.keyInput}
                type="text"
                placeholder="请输入 API key"
                value={inputKey}
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                onChange={(event) => setInputKey(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') void handleBind();
                }}
              />
              <Button className={styles.portalButton} onClick={handleBind} loading={bindingLoading}>
                绑定
              </Button>
            </div>
          )}
        </div>
        {boundKey ? (
          <div className={styles.quotaPanel} aria-busy={quotaLoading}>
            {quota?.planLabel ? (
              <div className={styles.quotaPlan}>
                <div className={styles.quotaPlanHeader}>
                  <span className={styles.quotaPlanLabel}>套餐</span>
                  <strong className={styles.quotaPlanBadge}>{quota.planLabel}</strong>
                </div>
                <small className={styles.quotaPlanHint}>剩余额度</small>
              </div>
            ) : null}

            {quota?.windows.length ? (
              <div className={styles.quotaRows} data-quota-count={quota.windows.length}>
                {quota.windows.map((window) => (
                  <div
                    className={styles.quotaRow}
                    data-quota-level={getQuotaLevel(window.remainingPercent)}
                    key={window.id}
                  >
                    <div className={styles.quotaRowHeader}>
                      <span className={styles.quotaName}>{window.label}</span>
                      <span className={styles.quotaMeta}>
                        <strong>{formatQuotaPercent(window.remainingPercent)}</strong>
                        <span>{window.resetLabel}</span>
                      </span>
                    </div>
                    <div className={styles.quotaTrack} aria-hidden="true">
                      <span
                        className={styles.quotaFill}
                        style={{ width: `${window.remainingPercent ?? 0}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className={styles.quotaMessage}>
                {quotaLoading ? '额度加载中...' : quotaUnavailable || '暂无额度信息'}
              </div>
            )}
          </div>
        ) : null}
      </section>

      {portalError && <div className={styles.errorBox}>{portalError}</div>}

      <section className={styles.summaryGrid}>
        {(summaryCards.length > 0
          ? summaryCards
          : [
              {
                id: 'today',
                title: '今日消耗',
                accent: 'blue' as const,
                value: 0,
                label: formatDateRange(getRangeWindow(1)),
              },
              {
                id: 'seven',
                title: '近 7 天消耗',
                accent: 'green' as const,
                value: 0,
                label: formatDateRange(getRangeWindow(7)),
              },
              {
                id: 'thirty',
                title: '近 30 天消耗',
                accent: 'orange' as const,
                value: 0,
                label: formatDateRange(getRangeWindow(30)),
              },
              {
                id: 'year',
                title: '成本（近一年）',
                accent: 'slate' as const,
                value: 0,
                label: '未配置模型价格',
                format: 'currency' as const,
                costItems: [],
              },
            ]
        ).map((card) => {
          const costItems = card.costItems || [];
          const hasModelPriceConfig = costItems.some((item) => item.price);
          const totalInputCost = costItems.reduce((sum, item) => sum + item.inputCost, 0);
          const totalOutputCost = costItems.reduce((sum, item) => sum + item.outputCost, 0);
          const totalCacheCost = costItems.reduce((sum, item) => sum + item.cacheCost, 0);

          return (
            <article
              className={`${styles.summaryCard} ${styles[card.accent]} ${summaryLoading ? styles.loading : ''}`}
              key={card.id}
            >
              <div className={styles.summaryCardTop}>
                <span>{card.title}</span>
                <span className={styles.summaryIcon}>{renderSummaryIcon(card.id)}</span>
              </div>
              <strong>
                {summaryLoading
                  ? '--'
                  : card.format === 'currency'
                    ? formatCurrency(card.value)
                    : formatCompactTokenNumber(card.value)}
              </strong>
              {card.format === 'currency' ? (
                <div className={styles.summaryCostBreakdown}>
                  {hasModelPriceConfig ? (
                    <>
                      <span className={`${styles.costBreakdownRow} ${styles.inputCost}`}>
                        输入:{formatCurrency(totalInputCost)}
                      </span>
                      <span className={`${styles.costBreakdownRow} ${styles.outputCost}`}>
                        输出:{formatCurrency(totalOutputCost)}
                      </span>
                      <span className={`${styles.costBreakdownRow} ${styles.cacheCost}`}>
                        缓存:{formatCurrency(totalCacheCost)}
                      </span>
                    </>
                  ) : (
                    <span>未配置模型价格</span>
                  )}
                </div>
              ) : null}
              <small>{card.label}</small>
            </article>
          );
        })}
      </section>

      {boundKey ? (
        <UserKeyShareDonut
          apiKey={boundKey}
          params={keyShareParams}
          refreshKey={refreshSeed}
          isDark={isDark}
          activeRange={keyShareRange}
          rangeOptions={PORTAL_RANGE_OPTIONS.map((range) => ({
            value: range,
            label: formatRangeLabel(range),
          }))}
          onRangeChange={(range) => setKeyShareRange(range as PortalRange)}
        />
      ) : null}

      <section className={styles.panel}>
        <div className={styles.panelHeader}>
          <div>
            <h2>历史 Token 消耗</h2>
            <p>{chartSubtitle}</p>
            <p className={styles.chartCacheRate}>
              缓存命中率 <strong>{chartCacheHitRate}</strong>
            </p>
          </div>
          <div className={styles.segmentGroups}>
            <div className={styles.segment}>
              {PORTAL_RANGE_OPTIONS.map((range) => (
                <button
                  key={String(range)}
                  type="button"
                  className={chartRange === range ? styles.active : ''}
                  onClick={() => {
                    setChartRange(range);
                    setIntradayDate(null);
                    if (range === 30) setChartMode('daily');
                  }}
                >
                  {formatRangeLabel(range)}
                </button>
              ))}
            </div>
            <div className={styles.segment}>
              <button
                type="button"
                className={chartMode === 'daily' ? styles.active : ''}
                onClick={() => {
                  setIntradayDate(null);
                  setChartMode('daily');
                }}
              >
                Daily
              </button>
              <button
                type="button"
                className={chartMode === 'intraday' ? styles.active : ''}
                disabled={!canUseIntraday}
                onClick={() => setChartMode('intraday')}
              >
                IntraDaily
              </button>
            </div>
          </div>
        </div>

        <div className={styles.chartWrap}>
          {chartLoading ? (
            <div className={styles.emptyState}>加载中...</div>
          ) : chartPoints.length === 0 ||
            chartPoints.every((point) => visibleTokenTotal(point) === 0) ? (
            <div className={styles.emptyState}>
              {boundKey ? '暂无消耗数据' : '请先绑定 API key'}
            </div>
          ) : (
            <Chart type="bar" data={chartData} options={chartOptions} />
          )}
        </div>
      </section>

      <section className={styles.panel}>
        <div className={styles.panelHeader}>
          <div>
            <h2>请求日志</h2>
            <p>
              {formatRangeLabel(logRange)} · {logTotal.toLocaleString('zh-CN')}条请求 ·{' '}
              {formatCompactTokenNumber(logKpi.input_tokens)}输入 ·{' '}
              {formatCompactTokenNumber(logKpi.output_tokens)}输出 ·{' '}
              {formatCompactTokenNumber(logKpi.cached_tokens)}缓存命中
            </p>
          </div>
          <div className={styles.segment}>
            {(['dayBeforeYesterday', 'yesterday', 1, 7] as PortalRange[]).map((range) => (
              <button
                key={String(range)}
                type="button"
                className={logRange === range ? styles.active : ''}
                onClick={() => {
                  setLogRange(range);
                  setLogPage(1);
                }}
              >
                {formatRangeLabel(range)}
              </button>
            ))}
          </div>
        </div>

        <div
          className={`${styles.tableScroller} ${showLogLoadingOverlay ? styles.loading : ''}`}
          aria-busy={logsLoading}
        >
          <table className={styles.logTable}>
            <thead>
              <tr>
                <th>请求时间</th>
                <th>模型</th>
                <th>状态</th>
                <th>输入</th>
                <th>输出</th>
                <th>缓存</th>
                <th>总/首字耗时</th>
              </tr>
            </thead>
            <tbody>
              {showLogLoadingRow ? (
                <tr>
                  <td colSpan={7} className={styles.tableEmpty}>
                    加载中...
                  </td>
                </tr>
              ) : showLogEmptyRow ? (
                <tr>
                  <td colSpan={7} className={styles.tableEmpty}>
                    {boundKey ? '暂无请求日志' : '请先绑定 API key'}
                  </td>
                </tr>
              ) : (
                logRows.map((row) => {
                  const totalDuration = formatMonitorLatencySeconds(row.totalDurationMs);
                  const firstTokenLatency = formatMonitorLatencySeconds(row.firstTokenLatencyMs);
                  return (
                    <tr key={row.id}>
                      <td>{formatDateTime(row.timestamp)}</td>
                      <td title={row.model}>{row.model}</td>
                      <td>
                        <span
                          className={`${styles.statusPill} ${row.failed ? styles.failed : styles.success}`}
                        >
                          {row.failed ? '失败' : '成功'}
                        </span>
                      </td>
                      <td>{formatCompactTokenNumber(row.input)}</td>
                      <td>{formatCompactTokenNumber(row.output)}</td>
                      <td>{formatCompactTokenNumber(row.cached)}</td>
                      <td title={`总耗时: ${totalDuration}; 首字耗时: ${firstTokenLatency}`}>
                        {totalDuration} / {firstTokenLatency}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
          {showLogLoadingOverlay && <div className={styles.tableLoadingOverlay}>加载中...</div>}
        </div>

        {logTotalPages > 0 && (
          <div className={styles.pagination}>
            <button type="button" disabled={logPage <= 1} onClick={() => setLogPage(1)}>
              首页
            </button>
            <button
              type="button"
              disabled={logPage <= 1}
              onClick={() => setLogPage((value) => Math.max(1, value - 1))}
            >
              上一页
            </button>
            {pageNumbers[0] > 1 && <span>...</span>}
            {pageNumbers.map((page) => (
              <button
                key={page}
                type="button"
                className={page === logPage ? styles.active : ''}
                onClick={() => setLogPage(page)}
              >
                {page}
              </button>
            ))}
            {pageNumbers[pageNumbers.length - 1] < logTotalPages && <span>...</span>}
            <button
              type="button"
              disabled={logPage >= logTotalPages}
              onClick={() => setLogPage((value) => Math.min(logTotalPages, value + 1))}
            >
              下一页
            </button>
            <button
              type="button"
              disabled={logPage >= logTotalPages}
              onClick={() => setLogPage(logTotalPages)}
            >
              末页
            </button>
            <span className={styles.pageMeta}>
              共 {logTotalPages.toLocaleString('zh-CN')} 页，{logTotal.toLocaleString('zh-CN')} 条
            </span>
          </div>
        )}
      </section>
    </div>
  );
}
