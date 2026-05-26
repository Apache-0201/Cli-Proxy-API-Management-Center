/**
 * API 密钥管理
 */

import { apiClient } from './client';

export type ApiKeyRecord = {
  id?: number;
  'api-key': string;
  name?: string;
  auth_identity?: string;
  tags?: string[];
  created_time?: string;
  updated_time?: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeTags(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const tags = value
    .map((tag) => (typeof tag === 'string' ? tag.trim() : ''))
    .filter((tag) => tag.length > 0);
  return tags.length > 0 ? tags : undefined;
}

function toApiKeyRecord(value: unknown): ApiKeyRecord | null {
  if (typeof value === 'string') {
    const key = value.trim();
    return key ? { 'api-key': key } : null;
  }
  if (!isRecord(value)) return null;

  const keyValue = value['api-key'] ?? value.apiKey ?? value.key;
  const key = typeof keyValue === 'string' ? keyValue.trim() : '';
  if (!key) return null;

  const id = typeof value.id === 'number' && Number.isFinite(value.id) ? value.id : undefined;
  const name = typeof value.name === 'string' ? value.name.trim() : '';
  const authIdentityValue = value.auth_identity ?? value.authIdentity ?? value['auth-identity'];
  const authIdentity = typeof authIdentityValue === 'string' ? authIdentityValue.trim() : '';
  const tags = normalizeTags(value.tags);
  const createdTime = typeof value.created_time === 'string' ? value.created_time : undefined;
  const updatedTime = typeof value.updated_time === 'string' ? value.updated_time : undefined;

  return {
    ...(id !== undefined ? { id } : {}),
    'api-key': key,
    ...(name ? { name } : {}),
    ...(authIdentity ? { auth_identity: authIdentity } : {}),
    ...(tags ? { tags } : {}),
    ...(createdTime ? { created_time: createdTime } : {}),
    ...(updatedTime ? { updated_time: updatedTime } : {}),
  };
}

function extractApiKeyRecords(data: unknown): ApiKeyRecord[] {
  const source = isRecord(data) ? data['api-keys'] ?? data.apiKeys ?? data.items ?? data.value : data;
  if (!Array.isArray(source)) return [];
  return source.map(toApiKeyRecord).filter((record): record is ApiKeyRecord => record !== null);
}

export const apiKeysApi = {
  async list(): Promise<string[]> {
    const records = await this.listRecords();
    return records.map((record) => record['api-key']);
  },

  async listRecords(): Promise<ApiKeyRecord[]> {
    const data = await apiClient.get<unknown>('/api-keys');
    return extractApiKeyRecords(data);
  },

  replace: (keys: string[]) => apiClient.put('/api-keys', keys),

  async replaceRecords(records: ApiKeyRecord[]): Promise<ApiKeyRecord[]> {
    const data = await apiClient.put<unknown>('/api-keys', records);
    return extractApiKeyRecords(data);
  },

  async createRecord(record: ApiKeyRecord): Promise<ApiKeyRecord[]> {
    const data = await apiClient.patch<unknown>('/api-keys', record);
    return extractApiKeyRecords(data);
  },

  async updateRecord(index: number, record: ApiKeyRecord): Promise<ApiKeyRecord[]> {
    const data = await apiClient.patch<unknown>('/api-keys', { index, ...record });
    return extractApiKeyRecords(data);
  },

  async deleteRecord(record: ApiKeyRecord, index: number): Promise<ApiKeyRecord[]> {
    const query = record.id !== undefined
      ? `id=${encodeURIComponent(String(record.id))}`
      : record['api-key']
        ? `value=${encodeURIComponent(record['api-key'])}`
        : `index=${encodeURIComponent(String(index))}`;
    const data = await apiClient.delete<unknown>(`/api-keys?${query}`);
    return extractApiKeyRecords(data);
  },

  update: (index: number, value: string) => apiClient.patch('/api-keys', { index, value }),

  delete: (index: number) => apiClient.delete(`/api-keys?index=${index}`)
};
