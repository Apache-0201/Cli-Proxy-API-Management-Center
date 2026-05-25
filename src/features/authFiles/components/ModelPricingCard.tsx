import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { loadModelPrices, saveModelPrices, type ModelPrice } from '@/utils/modelPricing';
import styles from '@/pages/AuthFilesPage.module.scss';

type PriceRow = {
  id: string;
  model: string;
  prompt: string;
  completion: string;
  cache: string;
};

function createPriceRow(model = '', price?: ModelPrice): PriceRow {
  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
    model,
    prompt: String(price?.prompt ?? ''),
    completion: String(price?.completion ?? ''),
    cache: String(price?.cache ?? ''),
  };
}

function toNumber(value: string): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

export function ModelPricingCard() {
  const [rows, setRows] = useState<PriceRow[]>(() => {
    const prices = loadModelPrices();
    const entries = Object.entries(prices);
    return entries.length ? entries.map(([model, price]) => createPriceRow(model, price)) : [];
  });
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);

  const configuredCount = useMemo(() => rows.filter((row) => row.model.trim()).length, [rows]);

  const updateRow = (id: string, patch: Partial<PriceRow>) => {
    setSaved(false);
    setError('');
    setRows((prev) => prev.map((row) => (row.id === id ? { ...row, ...patch } : row)));
  };

  const removeRow = (id: string) => {
    setSaved(false);
    setRows((prev) => prev.filter((row) => row.id !== id));
  };

  const handleAdd = () => {
    setSaved(false);
    setRows((prev) => [...prev, createPriceRow()]);
  };

  const handleSave = () => {
    const prices: Record<string, ModelPrice> = {};
    for (const row of rows) {
      const model = row.model.trim();
      if (!model) continue;
      if (prices[model]) {
        setError(`模型 ${model} 重复，请合并后再保存。`);
        return;
      }
      prices[model] = {
        mode: 'token',
        prompt: toNumber(row.prompt),
        completion: toNumber(row.completion),
        cache: toNumber(row.cache || row.prompt),
      };
    }
    saveModelPrices(prices);
    window.dispatchEvent(new Event('model-prices-updated'));
    setError('');
    setSaved(true);
  };

  return (
    <Card
      className={styles.pricingCard}
      title={
        <div className={styles.pricingTitle}>
          <span>模型价格</span>
          <small>成本计算使用</small>
        </div>
      }
      subtitle="每百万 Token 价格(单位$)"
      extra={
        <div className={styles.pricingActions}>
          <Button variant="secondary" size="sm" onClick={handleAdd}>
            新增
          </Button>
          <Button size="sm" onClick={handleSave}>
            保存
          </Button>
        </div>
      }
    >
      <div className={styles.pricingSummary}>
        <span>
          <strong>{configuredCount}</strong>
          模型
        </span>
        <span>
          <strong>{configuredCount}</strong>
          Token 计费
        </span>
      </div>
      {error ? <div className={styles.errorBox}>{error}</div> : null}
      {saved ? (
        <div className={styles.pricingSaved}>已保存 {configuredCount} 个模型价格。</div>
      ) : null}
      {rows.length === 0 ? (
        <div className={styles.pricingEmpty}>暂无价格配置，添加模型后成本卡片才会有数值。</div>
      ) : (
        <div className={styles.pricingRows}>
          <div className={styles.pricingRowHeader}>
            <span>模型</span>
            <span>输入</span>
            <span>输出</span>
            <span>缓存</span>
            <span />
          </div>
          {rows.map((row) => (
            <div className={styles.pricingRow} key={row.id}>
              <label className={styles.pricingField}>
                <span>模型</span>
                <input
                  value={row.model}
                  placeholder="gpt-5-codex"
                  onChange={(event) => updateRow(row.id, { model: event.target.value })}
                />
              </label>
              <label className={styles.pricingField}>
                <span>输入</span>
                <input
                  type="number"
                  min="0"
                  step="0.0001"
                  value={row.prompt}
                  onChange={(event) => updateRow(row.id, { prompt: event.target.value })}
                />
              </label>
              <label className={styles.pricingField}>
                <span>输出</span>
                <input
                  type="number"
                  min="0"
                  step="0.0001"
                  value={row.completion}
                  onChange={(event) => updateRow(row.id, { completion: event.target.value })}
                />
              </label>
              <label className={styles.pricingField}>
                <span>缓存</span>
                <input
                  type="number"
                  min="0"
                  step="0.0001"
                  value={row.cache}
                  onChange={(event) => updateRow(row.id, { cache: event.target.value })}
                />
              </label>
              <button
                className={styles.pricingDeleteButton}
                type="button"
                onClick={() => removeRow(row.id)}
              >
                删除
              </button>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}
