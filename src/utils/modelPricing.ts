export type ModelBillingMode = 'token' | 'call';

export interface ModelPrice {
  mode?: ModelBillingMode;
  prompt: number;
  completion: number;
  cache: number;
  perCall?: number;
}

export interface ModelTokenUsage {
  model: string;
  requests?: number;
  input_tokens?: number;
  output_tokens?: number;
  cached_tokens?: number;
}

export interface ModelCostItem {
  model: string;
  cost: number;
  requests: number;
}

export const MODEL_PRICE_STORAGE_KEY = 'cli-proxy-model-prices-v2';
export const TOKENS_PER_PRICE_UNIT = 1_000_000;

function normalizePrice(raw: unknown): ModelPrice | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const mode = record.mode === 'call' ? 'call' : 'token';
  const prompt = Number(record.prompt);
  const completion = Number(record.completion);
  const cache = Number(record.cache);
  const perCall = Number(record.perCall);

  if (
    !Number.isFinite(prompt) &&
    !Number.isFinite(completion) &&
    !Number.isFinite(cache) &&
    !Number.isFinite(perCall)
  ) {
    return null;
  }

  const normalizedPrompt = Number.isFinite(prompt) && prompt >= 0 ? prompt : 0;
  return {
    mode,
    prompt: normalizedPrompt,
    completion: Number.isFinite(completion) && completion >= 0 ? completion : 0,
    cache: Number.isFinite(cache) && cache >= 0 ? cache : normalizedPrompt,
    perCall: Number.isFinite(perCall) && perCall >= 0 ? perCall : 0,
  };
}

export function loadModelPrices(): Record<string, ModelPrice> {
  try {
    const raw = localStorage.getItem(MODEL_PRICE_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};

    const normalized: Record<string, ModelPrice> = {};
    Object.entries(parsed).forEach(([model, price]) => {
      const modelName = model.trim();
      const normalizedPrice = normalizePrice(price);
      if (modelName && normalizedPrice) {
        normalized[modelName] = normalizedPrice;
      }
    });
    return normalized;
  } catch {
    return {};
  }
}

export function saveModelPrices(prices: Record<string, ModelPrice>): void {
  localStorage.setItem(MODEL_PRICE_STORAGE_KEY, JSON.stringify(prices));
}

export function calculateModelCost(
  usage: ModelTokenUsage,
  prices: Record<string, ModelPrice>
): number {
  const price = prices[usage.model];
  if (!price) return 0;

  if (price.mode === 'call') {
    const perCall = Number(price.perCall);
    const requests = Number(usage.requests);
    if (!Number.isFinite(perCall) || !Number.isFinite(requests)) return 0;
    return Math.max(0, perCall) * Math.max(0, requests);
  }

  const inputTokens = Math.max(0, Number(usage.input_tokens) || 0);
  const outputTokens = Math.max(0, Number(usage.output_tokens) || 0);
  const cachedTokens = Math.max(0, Number(usage.cached_tokens) || 0);
  const promptTokens = Math.max(inputTokens - cachedTokens, 0);
  const cost =
    (promptTokens / TOKENS_PER_PRICE_UNIT) * (Number(price.prompt) || 0) +
    (cachedTokens / TOKENS_PER_PRICE_UNIT) * (Number(price.cache) || 0) +
    (outputTokens / TOKENS_PER_PRICE_UNIT) * (Number(price.completion) || 0);

  return Number.isFinite(cost) && cost > 0 ? cost : 0;
}

export function buildModelCostItems(
  items: ModelTokenUsage[],
  prices: Record<string, ModelPrice>
): ModelCostItem[] {
  return items
    .map((item) => ({
      model: item.model,
      requests: Number(item.requests) || 0,
      cost: calculateModelCost(item, prices),
    }))
    .filter((item) => item.model)
    .sort((a, b) => b.cost - a.cost || b.requests - a.requests || a.model.localeCompare(b.model));
}

export function formatCurrency(value: number): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: value >= 100 ? 2 : 4,
    maximumFractionDigits: value >= 100 ? 2 : 4,
  }).format(Number.isFinite(value) ? value : 0);
}
