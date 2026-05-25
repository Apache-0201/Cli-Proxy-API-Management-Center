import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import {
  loadModelPrices,
  saveModelPrices,
  type ModelBillingMode,
  type ModelPrice,
} from '@/utils/modelPricing';
import styles from '@/pages/AuthFilesPage.module.scss';

type PriceRow = {
  id: string;
  model: string;
  mode: ModelBillingMode;
  prompt: string;
  completion: string;
  cache: string;
  perCall: string;
};

function createPriceRow(model = '', price?: ModelPrice): PriceRow {
  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
    model,
    mode: price?.mode === 'call' ? 'call' : 'token',
    prompt: String(price?.prompt ?? ''),
    completion: String(price?.completion ?? ''),
    cache: String(price?.cache ?? ''),
    perCall: String(price?.perCall ?? ''),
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
        mode: row.mode,
        prompt: toNumber(row.prompt),
        completion: toNumber(row.completion),
        cache: toNumber(row.cache || row.prompt),
        perCall: toNumber(row.perCall),
      };
    }
    saveModelPrices(prices);
    window.dispatchEvent(new Event('model-prices-updated'));
    setError('');
    setSaved(true);
  };

  return (
    <Card
      title="模型价格配置"
      extra={
        <div className={styles.pricingActions}>
          <Button variant="secondary" size="sm" onClick={handleAdd}>
            添加模型
          </Button>
          <Button size="sm" onClick={handleSave}>
            保存价格
          </Button>
        </div>
      }
    >
      <div className={styles.pricingHint}>
        每 100 万 token 的美元价格。缓存价格留空时按输入价格计算。
      </div>
      {error ? <div className={styles.errorBox}>{error}</div> : null}
      {saved ? (
        <div className={styles.pricingSaved}>已保存 {configuredCount} 个模型价格。</div>
      ) : null}
      {rows.length === 0 ? (
        <div className={styles.pricingEmpty}>暂无价格配置，添加模型后成本卡片才会有数值。</div>
      ) : (
        <div className={styles.pricingTableWrap}>
          <table className={styles.pricingTable}>
            <thead>
              <tr>
                <th>模型</th>
                <th>模式</th>
                <th>输入</th>
                <th>输出</th>
                <th>缓存</th>
                <th>每次调用</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <td>
                    <input
                      value={row.model}
                      placeholder="gpt-5-codex"
                      onChange={(event) => updateRow(row.id, { model: event.target.value })}
                    />
                  </td>
                  <td>
                    <select
                      value={row.mode}
                      onChange={(event) =>
                        updateRow(row.id, { mode: event.target.value as ModelBillingMode })
                      }
                    >
                      <option value="token">Token</option>
                      <option value="call">调用</option>
                    </select>
                  </td>
                  <td>
                    <input
                      type="number"
                      min="0"
                      step="0.0001"
                      value={row.prompt}
                      onChange={(event) => updateRow(row.id, { prompt: event.target.value })}
                    />
                  </td>
                  <td>
                    <input
                      type="number"
                      min="0"
                      step="0.0001"
                      value={row.completion}
                      onChange={(event) => updateRow(row.id, { completion: event.target.value })}
                    />
                  </td>
                  <td>
                    <input
                      type="number"
                      min="0"
                      step="0.0001"
                      value={row.cache}
                      onChange={(event) => updateRow(row.id, { cache: event.target.value })}
                    />
                  </td>
                  <td>
                    <input
                      type="number"
                      min="0"
                      step="0.0001"
                      value={row.perCall}
                      disabled={row.mode !== 'call'}
                      onChange={(event) => updateRow(row.id, { perCall: event.target.value })}
                    />
                  </td>
                  <td>
                    <button type="button" onClick={() => removeRow(row.id)}>
                      删除
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
