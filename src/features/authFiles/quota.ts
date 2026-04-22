import type { TFunction } from 'i18next';
import { useQuotaStore } from '@/stores';
import { getStatusFromError } from '@/utils/quota';
import {
  ANTIGRAVITY_CONFIG,
  CLAUDE_CONFIG,
  CODEX_CONFIG,
  GEMINI_CLI_CONFIG,
  KIRO_CONFIG,
  KIMI_CONFIG,
} from '@/components/quota';
import type { AuthFileItem } from '@/types';
import {
  isRuntimeOnlyAuthFile,
  type QuotaProviderType,
  QUOTA_PROVIDER_TYPES,
} from './constants';
import { resolveAuthProvider } from '@/utils/quota';

type QuotaConfigLike = {
  fetchQuota: (file: AuthFileItem, t: TFunction) => Promise<unknown>;
  buildLoadingState: () => unknown;
  buildSuccessState: (data: unknown) => unknown;
  buildErrorState: (message: string, status?: number) => unknown;
};

const getQuotaConfig = (type: QuotaProviderType): QuotaConfigLike => {
  if (type === 'antigravity') return ANTIGRAVITY_CONFIG as unknown as QuotaConfigLike;
  if (type === 'claude') return CLAUDE_CONFIG as unknown as QuotaConfigLike;
  if (type === 'codex') return CODEX_CONFIG as unknown as QuotaConfigLike;
  if (type === 'kiro') return KIRO_CONFIG as unknown as QuotaConfigLike;
  if (type === 'kimi') return KIMI_CONFIG as unknown as QuotaConfigLike;
  return GEMINI_CLI_CONFIG as unknown as QuotaConfigLike;
};

const getQuotaStateUpdater = (type: QuotaProviderType) => {
  const state = useQuotaStore.getState();
  if (type === 'antigravity') return state.setAntigravityQuota as unknown as (updater: unknown) => void;
  if (type === 'claude') return state.setClaudeQuota as unknown as (updater: unknown) => void;
  if (type === 'codex') return state.setCodexQuota as unknown as (updater: unknown) => void;
  if (type === 'kiro') return state.setKiroQuota as unknown as (updater: unknown) => void;
  if (type === 'kimi') return state.setKimiQuota as unknown as (updater: unknown) => void;
  return state.setGeminiCliQuota as unknown as (updater: unknown) => void;
};

export const resolveQuotaType = (file: AuthFileItem): QuotaProviderType | null => {
  const provider = resolveAuthProvider(file);
  if (!QUOTA_PROVIDER_TYPES.has(provider as QuotaProviderType)) return null;
  return provider as QuotaProviderType;
};

export async function refreshAuthFileQuota(file: AuthFileItem, t: TFunction): Promise<void> {
  if (isRuntimeOnlyAuthFile(file)) return;

  const quotaType = resolveQuotaType(file);
  if (!quotaType) return;

  const config = getQuotaConfig(quotaType);
  const updateQuotaState = getQuotaStateUpdater(quotaType);

  updateQuotaState((prev: Record<string, unknown>) => ({
    ...prev,
    [file.name]: config.buildLoadingState(),
  }));

  try {
    const data = await config.fetchQuota(file, t);
    updateQuotaState((prev: Record<string, unknown>) => ({
      ...prev,
      [file.name]: config.buildSuccessState(data),
    }));
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : t('common.unknown_error');
    const status = getStatusFromError(err);
    updateQuotaState((prev: Record<string, unknown>) => ({
      ...prev,
      [file.name]: config.buildErrorState(message, status),
    }));
  }
}

export async function refreshAuthFilesQuota(files: AuthFileItem[], t: TFunction): Promise<void> {
  const targets = files.filter((file) => !isRuntimeOnlyAuthFile(file) && resolveQuotaType(file));
  await Promise.allSettled(targets.map((file) => refreshAuthFileQuota(file, t)));
}
