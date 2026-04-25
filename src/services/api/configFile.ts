/**
 * 配置文件相关 API（/config.yaml）
 */

import { apiClient } from './client';

export type ConfigYamlSnapshot = {
  content: string;
  hash: string;
};

const CONFIG_HASH_HEADER_KEYS = ['x-config-hash', 'etag'];

function normalizeConfigHash(value: unknown): string {
  if (value === undefined || value === null) return '';
  const raw = Array.isArray(value) ? value.find((entry) => String(entry ?? '').trim()) : value;
  if (raw === undefined || raw === null) return '';
  return String(raw).trim().replace(/^W\//, '').replace(/^"|"$/g, '');
}

function readConfigHash(headers: Record<string, unknown> | undefined): string {
  if (!headers) return '';

  const headerGetter = (headers as { get?: (name: string) => unknown }).get;
  if (typeof headerGetter === 'function') {
    for (const key of CONFIG_HASH_HEADER_KEYS) {
      const value = normalizeConfigHash(headerGetter.call(headers, key));
      if (value) return value;
    }
  }

  const entries =
    typeof (headers as { entries?: () => Iterable<[string, unknown]> }).entries === 'function'
      ? Array.from((headers as { entries: () => Iterable<[string, unknown]> }).entries())
      : Object.entries(headers);
  const normalized = Object.fromEntries(entries.map(([key, value]) => [String(key).toLowerCase(), value]));

  for (const key of CONFIG_HASH_HEADER_KEYS) {
    const value = normalizeConfigHash(normalized[key]);
    if (value) return value;
  }
  return '';
}

async function fetchConfigYamlSnapshot(): Promise<ConfigYamlSnapshot> {
  const response = await apiClient.getRaw('/config.yaml', {
    responseType: 'text',
    headers: { Accept: 'application/yaml, text/yaml, text/plain' }
  });
  const data: unknown = response.data;
  const content = typeof data === 'string' ? data : data === undefined || data === null ? '' : String(data);
  return {
    content,
    hash: readConfigHash(response.headers as Record<string, unknown>)
  };
}

export const configFileApi = {
  fetchConfigYamlSnapshot,
  async fetchConfigYaml(): Promise<string> {
    const snapshot = await fetchConfigYamlSnapshot();
    return snapshot.content;
  },

  async saveConfigYaml(content: string, expectedHash: string): Promise<void> {
    const hash = normalizeConfigHash(expectedHash);
    if (!hash) {
      throw new Error('config version is missing; reload before saving');
    }
    await apiClient.put('/config.yaml', content, {
      headers: {
        'Content-Type': 'application/yaml',
        Accept: 'application/json, text/plain, */*',
        'If-Match': `"${hash}"`,
        'X-Config-Hash': hash
      }
    });
  }
};
