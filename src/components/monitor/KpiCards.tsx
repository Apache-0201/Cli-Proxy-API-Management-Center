import { useState, useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { TimeRange } from '@/pages/MonitorPage';
import { monitorApi, type MonitorKpiData } from '@/services/api/monitor';
import {
  buildModelCostItems,
  formatCurrency,
  loadModelPrices,
  loadModelPricesFromConfigYaml,
  type ModelCostItem,
} from '@/utils/modelPricing';
import { buildMonitorTimeRangeParams } from '@/utils/monitor';
import styles from '@/pages/MonitorPage.module.scss';

interface KpiCardsProps {
  timeRange: TimeRange;
  apiFilter: string;
  isDark?: boolean;
}

// 格式化数字
function formatNumber(num: number): string {
  if (num >= 1000000000) {
    return (num / 1000000000).toFixed(2) + 'B';
  }
  if (num >= 1000000) {
    return (num / 1000000).toFixed(2) + 'M';
  }
  if (num >= 1000) {
    return (num / 1000).toFixed(2) + 'K';
  }
  return num.toLocaleString();
}

export function KpiCards({ timeRange, apiFilter }: KpiCardsProps) {
  const { t } = useTranslation();
  const [kpiData, setKpiData] = useState<MonitorKpiData | null>(null);
  const [modelCosts, setModelCosts] = useState<ModelCostItem[]>([]);
  const [priceVersion, setPriceVersion] = useState(0);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const requestKey = useMemo(
    () => JSON.stringify([timeRange, apiFilter, priceVersion]),
    [timeRange, apiFilter, priceVersion]
  );
  const loading = loadedKey !== requestKey;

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
    let cancelled = false;

    const params = {
      ...buildMonitorTimeRangeParams(timeRange),
      ...(apiFilter ? { api_filter: apiFilter } : {}),
    };

    Promise.all([
      monitorApi.getKpi(params),
      monitorApi.getModelDistribution({ ...params, sort: 'tokens', limit: 100 }),
      loadModelPricesFromConfigYaml().catch(() => loadModelPrices()),
    ])
      .then(([data, distribution, prices]) => {
        if (!cancelled) {
          setKpiData(data);
          setModelCosts(buildModelCostItems(distribution.items || [], prices));
          setLoadedKey(requestKey);
        }
      })
      .catch((err) => {
        console.error('KPI data load failed:', err);
        if (!cancelled) {
          setKpiData(null);
          setModelCosts([]);
          setLoadedKey(requestKey);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [timeRange, apiFilter, requestKey]);

  const timeRangeLabel = (() => {
    if (timeRange === 'yesterday') return t('monitor.yesterday');
    if (timeRange === 'dayBeforeYesterday') return t('monitor.day_before_yesterday');
    if (timeRange === 1) return t('monitor.today');
    return t('monitor.last_n_days', { n: timeRange });
  })();

  const stats = kpiData ?? {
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
  const totalCost = modelCosts.reduce((sum, item) => sum + item.cost, 0);
  const hasModelPriceConfig = modelCosts.some((item) => item.price);
  const totalInputCost = modelCosts.reduce((sum, item) => sum + item.inputCost, 0);
  const totalOutputCost = modelCosts.reduce((sum, item) => sum + item.outputCost, 0);
  const totalCacheCost = modelCosts.reduce((sum, item) => sum + item.cacheCost, 0);

  return (
    <div className={styles.kpiGrid}>
      {/* 请求数 */}
      <div className={styles.kpiCard}>
        <div className={styles.kpiTitle}>
          <span className={styles.kpiLabel}>{t('monitor.kpi.requests')}</span>
          <span className={styles.kpiTag}>{timeRangeLabel}</span>
        </div>
        <div className={styles.kpiValue}>{loading ? '--' : formatNumber(stats.total_requests)}</div>
        <div className={styles.kpiMeta}>
          <span className={styles.kpiSuccess}>
            {t('monitor.kpi.success')}: {loading ? '--' : stats.success_requests.toLocaleString()}
          </span>
          <span className={styles.kpiFailure}>
            {t('monitor.kpi.failed')}: {loading ? '--' : stats.failed_requests.toLocaleString()}
          </span>
          <span>
            {t('monitor.kpi.rate')}: {loading ? '--' : stats.success_rate.toFixed(1)}%
          </span>
        </div>
      </div>

      {/* Tokens */}
      <div className={`${styles.kpiCard} ${styles.green}`}>
        <div className={styles.kpiTitle}>
          <span className={styles.kpiLabel}>{t('monitor.kpi.tokens')}</span>
          <span className={styles.kpiTag}>{timeRangeLabel}</span>
        </div>
        <div className={styles.kpiValue}>{loading ? '--' : formatNumber(stats.total_tokens)}</div>
        <div className={styles.kpiMeta}>
          <span>
            {t('monitor.kpi.input')}: {loading ? '--' : formatNumber(stats.input_tokens)}
          </span>
          <span>
            {t('monitor.kpi.output')}: {loading ? '--' : formatNumber(stats.output_tokens)}
          </span>
        </div>
      </div>

      {/* 平均 TPM */}
      <div className={`${styles.kpiCard} ${styles.purple}`}>
        <div className={styles.kpiTitle}>
          <span className={styles.kpiLabel}>{t('monitor.kpi.avg_tpm')}</span>
          <span className={styles.kpiTag}>{timeRangeLabel}</span>
        </div>
        <div className={styles.kpiValue}>{loading ? '--' : formatNumber(stats.avg_tpm)}</div>
        <div className={styles.kpiMeta}>
          <span>{t('monitor.kpi.tokens_per_minute')}</span>
        </div>
      </div>

      {/* 平均 RPM */}
      <div className={`${styles.kpiCard} ${styles.orange}`}>
        <div className={styles.kpiTitle}>
          <span className={styles.kpiLabel}>{t('monitor.kpi.avg_rpm')}</span>
          <span className={styles.kpiTag}>{timeRangeLabel}</span>
        </div>
        <div className={styles.kpiValue}>{loading ? '--' : stats.avg_rpm.toFixed(1)}</div>
        <div className={styles.kpiMeta}>
          <span>{t('monitor.kpi.requests_per_minute')}</span>
        </div>
      </div>

      {/* 成本 */}
      <div className={`${styles.kpiCard} ${styles.cyan}`}>
        <div className={styles.kpiTitle}>
          <span className={styles.kpiLabel}>成本</span>
          <span className={styles.kpiTag}>{timeRangeLabel}</span>
        </div>
        <div className={styles.kpiValue}>{loading ? '--' : formatCurrency(totalCost)}</div>
        <div className={`${styles.kpiMeta} ${styles.costMeta}`}>
          {loading ? (
            <span>加载中</span>
          ) : hasModelPriceConfig ? (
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
      </div>
    </div>
  );
}
