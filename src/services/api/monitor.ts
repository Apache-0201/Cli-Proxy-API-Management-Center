/**
 * 监控中心相关 API
 */

import axios from 'axios';
import type { ApiError, CodexUsagePayload } from '@/types';
import { computeApiUrl, detectApiBaseFromLocation } from '@/utils/connection';
import { apiClient } from './client';

const MONITOR_TIMEOUT_MS = 60 * 1000;
const PUBLIC_MONITOR_PREFIX = '/public/custom/monitor';

type PublicMonitorRequestOptions = {
  timeoutMs?: number;
  timeoutMessage?: string;
};

export interface MonitorTimeRangeQuery {
  time_range?: string;
  start_time?: string;
  end_time?: string;
  api_key?: string;
  api_filter?: string;
}

export interface MonitorFilterOptions {
  apis?: string[];
  models?: string[];
  sources?: string[];
}

export interface MonitorRecentRequest {
  failed: boolean;
  timestamp: string;
}

export interface MonitorRequestLogsQuery extends MonitorTimeRangeQuery {
  page?: number;
  page_size?: number;
  api?: string;
  api_key?: string;
  api_filter?: string;
  model?: string;
  source?: string;
  channel?: string;
  status?: '' | 'success' | 'failed';
}

export interface MonitorRequestLogItem {
  timestamp: string;
  api_key: string;
  model: string;
  source: string;
  auth_index: string;
  failed: boolean;
  input_tokens: number;
  output_tokens: number;
  reasoning_tokens: number;
  cached_tokens: number;
  total_tokens: number;
  request_count: number;
  success_rate: number;
  first_token_latency_ms: number;
  total_duration_ms: number;
  recent_requests: MonitorRecentRequest[];
}

export interface MonitorRequestLogsResponse {
  items: MonitorRequestLogItem[];
  page: number;
  page_size: number;
  total: number;
  total_pages: number;
  total_limited?: boolean;
  total_limit?: number;
  has_prev: boolean;
  has_next: boolean;
  filters?: MonitorFilterOptions;
  time_range?: {
    start_time?: string;
    end_time?: string;
  };
}

export interface MonitorStatsQuery extends MonitorTimeRangeQuery {
  limit?: number;
  api?: string;
  api_key?: string;
  api_filter?: string;
  model?: string;
  source?: string;
  channel?: string;
  status?: '' | 'success' | 'failed';
}

export interface MonitorModelStatsItem {
  model: string;
  requests: number;
  success: number;
  failed: number;
  success_rate: number;
  last_request_at?: string;
  recent_requests: MonitorRecentRequest[];
}

export interface MonitorChannelStatsItem {
  source: string;
  total_requests: number;
  success_requests: number;
  failed_requests: number;
  success_rate: number;
  last_request_at?: string;
  recent_requests: MonitorRecentRequest[];
  models: MonitorModelStatsItem[];
}

export interface MonitorChannelStatsResponse {
  items: MonitorChannelStatsItem[];
  total: number;
  limit: number;
  filters?: MonitorFilterOptions;
  time_range?: {
    start_time?: string;
    end_time?: string;
  };
}

export interface MonitorFailureStatsItem {
  source: string;
  failed_count: number;
  last_failed_at?: string;
  models: MonitorModelStatsItem[];
}

export interface MonitorFailureAnalysisResponse {
  items: MonitorFailureStatsItem[];
  total: number;
  limit: number;
  filters?: MonitorFilterOptions;
  time_range?: {
    start_time?: string;
    end_time?: string;
  };
}

export interface MonitorKpiData {
  total_requests: number;
  success_requests: number;
  failed_requests: number;
  success_rate: number;
  total_tokens: number;
  input_tokens: number;
  output_tokens: number;
  reasoning_tokens: number;
  cached_tokens: number;
  avg_tpm: number;
  avg_rpm: number;
  avg_rpd: number;
}

export interface MonitorModelDistributionItem {
  model: string;
  requests: number;
  tokens: number;
  input_tokens?: number;
  output_tokens?: number;
  reasoning_tokens?: number;
  cached_tokens?: number;
}

export interface MonitorDailyTrendItem {
  date: string;
  requests: number;
  success_requests: number;
  failed_requests: number;
  input_tokens: number;
  output_tokens: number;
  reasoning_tokens: number;
  cached_tokens: number;
}

export interface MonitorHourlyModelsData {
  hours: string[];
  models: string[];
  model_data: Record<string, number[]>;
  success_rates: number[];
}

export interface MonitorHourlyTokensData {
  hours: string[];
  total_tokens: number[];
  input_tokens: number[];
  output_tokens: number[];
  reasoning_tokens: number[];
  cached_tokens: number[];
}

export type MonitorCodexQuotaResponse = CodexUsagePayload;

export interface MonitorHourlyPerformanceData {
  slots: string[];
  avg_rpm: number[];
  avg_first_token_latency_ms: number[];
  granularity: 'hour' | 'minute';
  time_range?: {
    start_time?: string;
    end_time?: string;
  };
}

export interface MonitorServiceHealthBlock {
  success: number;
  failure: number;
}

export interface MonitorServiceHealthData {
  rows: number;
  cols: number;
  block_duration_ms: number;
  blocks: MonitorServiceHealthBlock[];
  total_success: number;
  total_failure: number;
  success_rate: number;
}

export interface MonitorKeyStatsEntry {
  success: number;
  failure: number;
  blocks: Array<{ success: number; failure: number }>;
}

export interface MonitorKeyStatsResponse {
  by_source: Record<string, MonitorKeyStatsEntry>;
  by_auth_index: Record<string, MonitorKeyStatsEntry>;
  block_config: {
    count: number;
    duration_ms: number;
    window_start_ms: number;
  };
}

export interface MonitorKeyTokenStatsItem {
  api_key: string;
  api_key_name?: string;
  display_name?: string;
  is_current_key?: boolean;
  auth_index: string;
  auth_note?: string;
  requests: number;
  total_tokens: number;
  account_tokens: number;
  account_token_share: number;
  total_token_share: number;
  auth_tokens?: Record<string, number>;
  source_tokens?: Record<string, number>;
}

export interface MonitorKeyTokenStatsResponse {
  items: MonitorKeyTokenStatsItem[];
  total: number;
  total_tokens: number;
  account_totals: Record<string, number>;
  panel_title?: string;
  current_key?: {
    api_key: string;
    api_key_name?: string;
    display_name?: string;
  };
  time_range?: {
    start_time?: string;
    end_time?: string;
  };
}

export interface MonitorRequestDetailItem {
  timestamp: string;
  method: string;
  path: string;
  model: string;
  source: string;
  auth_index: string;
  failed: boolean;
}

export interface MonitorRequestDetailsResponse {
  items: MonitorRequestDetailItem[];
}

export interface MonitorRequestDetailsQuery {
  timestamp?: string;
  window_seconds?: number;
  method?: string;
  path?: string;
  limit?: number;
}

function getPublicMonitorBase(): string {
  return computeApiUrl(detectApiBaseFromLocation());
}

function isTimeoutError(error: unknown): boolean {
  if (!axios.isAxiosError(error)) return false;
  const message = error.message.toLowerCase();
  return (
    error.code === 'ECONNABORTED' ||
    error.code === 'ERR_CANCELED' ||
    message.includes('timeout') ||
    message.includes('aborted')
  );
}

function extractPublicMonitorError(error: unknown, timeoutMessage?: string): ApiError {
  const isRecord = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === 'object';

  if (axios.isAxiosError(error)) {
    const responseData: unknown = error.response?.data;
    const responseRecord = isRecord(responseData) ? responseData : null;
    const timeout = isTimeoutError(error);
    const message = timeout
      ? timeoutMessage || '请求超时，请检查网络或稍后重试。'
      : typeof responseRecord?.error === 'string'
        ? responseRecord.error
        : typeof responseRecord?.message === 'string'
          ? responseRecord.message
          : error.message || 'Request failed';
    const apiError = new Error(message) as ApiError;
    apiError.name = 'ApiError';
    apiError.status = error.response?.status;
    apiError.code = timeout ? 'ETIMEDOUT' : error.code;
    apiError.details = responseData;
    apiError.data = responseData;
    return apiError;
  }

  const message = error instanceof Error ? error.message : 'Request failed';
  const apiError = new Error(message) as ApiError;
  apiError.name = 'ApiError';
  return apiError;
}

async function getPublicMonitor<T>(
  path: string,
  params?: object,
  options: PublicMonitorRequestOptions = {}
): Promise<T> {
  const timeoutMs = options.timeoutMs ?? MONITOR_TIMEOUT_MS;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await axios.get<T>(
      `${getPublicMonitorBase()}${PUBLIC_MONITOR_PREFIX}${path}`,
      {
        params,
        timeout: timeoutMs,
        signal: controller.signal,
      }
    );
    return response.data;
  } catch (error) {
    throw extractPublicMonitorError(error, options.timeoutMessage);
  } finally {
    clearTimeout(timeoutId);
  }
}

export const monitorApi = {
  getRequestLogs: (params: MonitorRequestLogsQuery = {}) =>
    apiClient.get<MonitorRequestLogsResponse>('/custom/monitor/request-logs', {
      params,
      timeout: MONITOR_TIMEOUT_MS,
    }),

  getChannelStats: (params: MonitorStatsQuery = {}) =>
    apiClient.get<MonitorChannelStatsResponse>('/custom/monitor/channel-stats', {
      params,
      timeout: MONITOR_TIMEOUT_MS,
    }),

  getFailureAnalysis: (params: MonitorStatsQuery = {}) =>
    apiClient.get<MonitorFailureAnalysisResponse>('/custom/monitor/failure-analysis', {
      params,
      timeout: MONITOR_TIMEOUT_MS,
    }),

  getKpi: (params: MonitorTimeRangeQuery = {}) =>
    apiClient.get<MonitorKpiData>('/custom/monitor/kpi', { params, timeout: MONITOR_TIMEOUT_MS }),

  getModelDistribution: (
    params: MonitorTimeRangeQuery & { sort?: 'requests' | 'tokens'; limit?: number } = {}
  ) =>
    apiClient.get<{ items: MonitorModelDistributionItem[] }>('/custom/monitor/model-distribution', {
      params,
      timeout: MONITOR_TIMEOUT_MS,
    }),

  getDailyTrend: (params: MonitorTimeRangeQuery = {}) =>
    apiClient.get<{ items: MonitorDailyTrendItem[] }>('/custom/monitor/daily-trend', {
      params,
      timeout: MONITOR_TIMEOUT_MS,
    }),

  getHourlyModels: (params: MonitorTimeRangeQuery & { hours?: number; limit?: number } = {}) =>
    apiClient.get<MonitorHourlyModelsData>('/custom/monitor/hourly-models', {
      params,
      timeout: MONITOR_TIMEOUT_MS,
    }),

  getHourlyTokens: (params: MonitorTimeRangeQuery & { hours?: number } = {}) =>
    apiClient.get<MonitorHourlyTokensData>('/custom/monitor/hourly-tokens', {
      params,
      timeout: MONITOR_TIMEOUT_MS,
    }),

  getHourlyPerformance: (
    params: MonitorTimeRangeQuery & {
      hours?: 6 | 12 | 24 | 168;
      granularity?: 'hour' | 'minute';
      source?: string;
      channel?: string;
    } = {}
  ) =>
    apiClient.get<MonitorHourlyPerformanceData>('/custom/monitor/hourly-performance', {
      params,
      timeout: MONITOR_TIMEOUT_MS,
    }),

  getServiceHealth: () =>
    apiClient.get<MonitorServiceHealthData>('/custom/monitor/service-health', {
      timeout: MONITOR_TIMEOUT_MS,
    }),

  getKeyStats: () =>
    apiClient.get<MonitorKeyStatsResponse>('/custom/monitor/key-stats', {
      timeout: MONITOR_TIMEOUT_MS,
    }),

  getKeyTokenStats: (params: MonitorTimeRangeQuery = {}) =>
    apiClient.get<MonitorKeyTokenStatsResponse>('/custom/monitor/key-token-stats', {
      params,
      timeout: MONITOR_TIMEOUT_MS,
    }),

  getRequestDetails: (params: MonitorRequestDetailsQuery = {}) =>
    apiClient.get<MonitorRequestDetailsResponse>('/custom/monitor/request-details', {
      params,
      timeout: MONITOR_TIMEOUT_MS,
    }),
};

export const publicMonitorApi = {
  getRequestLogs: (params: MonitorRequestLogsQuery = {}) =>
    getPublicMonitor<MonitorRequestLogsResponse>('/request-logs', params),

  getKpi: (params: MonitorTimeRangeQuery = {}, options?: PublicMonitorRequestOptions) =>
    getPublicMonitor<MonitorKpiData>('/kpi', params, options),

  getModelDistribution: (
    params: MonitorTimeRangeQuery & { sort?: 'requests' | 'tokens'; limit?: number } = {}
  ) => getPublicMonitor<{ items: MonitorModelDistributionItem[] }>('/model-distribution', params),

  getQuota: (params: MonitorTimeRangeQuery = {}, options?: PublicMonitorRequestOptions) =>
    getPublicMonitor<MonitorCodexQuotaResponse>('/quota', params, options),

  getDailyTrend: (params: MonitorTimeRangeQuery = {}) =>
    getPublicMonitor<{ items: MonitorDailyTrendItem[] }>('/daily-trend', params),

  getHourlyTokens: (params: MonitorTimeRangeQuery & { hours?: number } = {}) =>
    getPublicMonitor<MonitorHourlyTokensData>('/hourly-tokens', params),

  getKeyTokenStats: (params: MonitorTimeRangeQuery = {}) =>
    getPublicMonitor<MonitorKeyTokenStatsResponse>('/key-token-stats', params),
};
