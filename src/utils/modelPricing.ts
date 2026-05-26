import { parse as parseYaml, parseDocument } from 'yaml';
import { configFileApi } from '@/services/api/configFile';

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
  price?: ModelPrice;
  inputCost: number;
  outputCost: number;
  cacheCost: number;
}

export const MODEL_PRICE_STORAGE_KEY = 'cli-proxy-model-prices-v2';
export const MODEL_PRICE_YAML_KEY = 'model-prices';
export const TOKENS_PER_PRICE_UNIT = 1_000_000;

function normalizePrice(raw: unknown): ModelPrice | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const mode = record.mode === 'call' ? 'call' : 'token';
  const prompt = Number(record.prompt ?? record.input);
  const completion = Number(record.completion ?? record.output);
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

export function readModelPricesFromYaml(yamlContent: string): Record<string, ModelPrice> {
  try {
    const parsedRaw: unknown = parseYaml(yamlContent) || {};
    if (!parsedRaw || typeof parsedRaw !== 'object' || Array.isArray(parsedRaw)) return {};

    const rawPrices = (parsedRaw as Record<string, unknown>)[MODEL_PRICE_YAML_KEY];
    if (!rawPrices || typeof rawPrices !== 'object' || Array.isArray(rawPrices)) return {};

    const prices: Record<string, ModelPrice> = {};
    Object.entries(rawPrices).forEach(([model, value]) => {
      const modelName = model.trim();
      const normalized = normalizePrice(value);
      if (modelName && normalized) prices[modelName] = normalized;
    });
    return prices;
  } catch {
    return {};
  }
}

function toYamlModelPrices(prices: Record<string, ModelPrice>): Record<string, unknown> {
  const yamlPrices: Record<string, unknown> = {};
  Object.entries(prices).forEach(([model, price]) => {
    const modelName = model.trim();
    if (!modelName) return;
    yamlPrices[modelName] = {
      input: price.prompt,
      output: price.completion,
      cache: price.cache,
    };
  });
  return yamlPrices;
}

export function writeModelPricesToYaml(
  yamlContent: string,
  prices: Record<string, ModelPrice>
): string {
  const document = parseDocument(yamlContent || '{}');
  const yamlPrices = toYamlModelPrices(prices);

  if (Object.keys(yamlPrices).length === 0) {
    document.delete(MODEL_PRICE_YAML_KEY);
  } else {
    document.set(MODEL_PRICE_YAML_KEY, yamlPrices);
  }

  return document.toString();
}

export async function loadModelPricesFromConfigYaml(): Promise<Record<string, ModelPrice>> {
  const yamlContent = await configFileApi.fetchConfigYaml();
  const prices = readModelPricesFromYaml(yamlContent);
  saveModelPrices(prices);
  return prices;
}

export async function saveModelPricesToConfigYaml(
  prices: Record<string, ModelPrice>
): Promise<void> {
  const snapshot = await configFileApi.fetchConfigYamlSnapshot();
  const nextYaml = writeModelPricesToYaml(snapshot.content, prices);
  await configFileApi.saveConfigYaml(nextYaml, snapshot.hash);
  saveModelPrices(prices);
}

function calculateModelCostParts(
  usage: ModelTokenUsage,
  prices: Record<string, ModelPrice>
): Pick<ModelCostItem, 'cost' | 'inputCost' | 'outputCost' | 'cacheCost'> {
  const price = prices[usage.model];
  if (!price) {
    return {
      cost: 0,
      inputCost: 0,
      outputCost: 0,
      cacheCost: 0,
    };
  }

  if (price.mode === 'call') {
    const perCall = Number(price.perCall);
    const requests = Number(usage.requests);
    const cost =
      Number.isFinite(perCall) && Number.isFinite(requests)
        ? Math.max(0, perCall) * Math.max(0, requests)
        : 0;
    return {
      cost,
      inputCost: 0,
      outputCost: 0,
      cacheCost: 0,
    };
  }

  const inputTokens = Math.max(0, Number(usage.input_tokens) || 0);
  const outputTokens = Math.max(0, Number(usage.output_tokens) || 0);
  const cachedTokens = Math.max(0, Number(usage.cached_tokens) || 0);
  const promptTokens = Math.max(inputTokens - cachedTokens, 0);
  const inputCost = (promptTokens / TOKENS_PER_PRICE_UNIT) * (Number(price.prompt) || 0);
  const cacheCost = (cachedTokens / TOKENS_PER_PRICE_UNIT) * (Number(price.cache) || 0);
  const outputCost = (outputTokens / TOKENS_PER_PRICE_UNIT) * (Number(price.completion) || 0);
  const cost = inputCost + cacheCost + outputCost;

  return {
    cost: Number.isFinite(cost) && cost > 0 ? cost : 0,
    inputCost: Number.isFinite(inputCost) && inputCost > 0 ? inputCost : 0,
    outputCost: Number.isFinite(outputCost) && outputCost > 0 ? outputCost : 0,
    cacheCost: Number.isFinite(cacheCost) && cacheCost > 0 ? cacheCost : 0,
  };
}

export function calculateModelCost(
  usage: ModelTokenUsage,
  prices: Record<string, ModelPrice>
): number {
  return calculateModelCostParts(usage, prices).cost;
}

export function buildModelCostItems(
  items: ModelTokenUsage[],
  prices: Record<string, ModelPrice>
): ModelCostItem[] {
  return items
    .map((item) => {
      const costParts = calculateModelCostParts(item, prices);
      return {
        model: item.model,
        requests: Number(item.requests) || 0,
        price: prices[item.model],
        ...costParts,
      };
    })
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
