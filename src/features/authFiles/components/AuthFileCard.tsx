import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { Button } from '@/components/ui/Button';
import { LoadingSpinner } from '@/components/ui/LoadingSpinner';
import { SelectionCheckbox } from '@/components/ui/SelectionCheckbox';
import { ToggleSwitch } from '@/components/ui/ToggleSwitch';
import {
  IconBot,
  IconCode,
  IconDownload,
  IconInfo,
  IconTrash2,
  IconTriangleAlert,
} from '@/components/ui/icons';
import { ProviderStatusBar } from '@/components/providers/ProviderStatusBar';
import type { AuthFileItem } from '@/types';
import { resolveAuthProvider } from '@/utils/quota';
import { EMPTY_STATUS_BAR, normalizeAuthIndex, type KeyStats } from '@/utils/usage';
import { formatFileSize } from '@/utils/format';
import {
  QUOTA_PROVIDER_TYPES,
  formatModified,
  getAuthFileStatusMessage,
  getTypeColor,
  getTypeLabel,
  isRuntimeOnlyAuthFile,
  parsePriorityValue,
  resolveAuthFileStats,
  type QuotaProviderType,
  type ResolvedTheme,
} from '@/features/authFiles/constants';
import type { AuthFileStatusBarData } from '@/features/authFiles/hooks/useAuthFilesStatusBarCache';
import { AuthFileQuotaSection } from '@/features/authFiles/components/AuthFileQuotaSection';
import styles from '@/pages/AuthFilesPage.module.scss';

const HEALTHY_STATUS_MESSAGES = new Set(['ok', 'healthy', 'ready', 'success', 'available']);

export type AuthFileCardProps = {
  file: AuthFileItem;
  boundKeyLabels?: string[];
  selected: boolean;
  resolvedTheme: ResolvedTheme;
  disableControls: boolean;
  deleting: string | null;
  statusUpdating: Record<string, boolean>;
  keyStats: KeyStats;
  statusBarCache: Map<string, AuthFileStatusBarData>;
  onShowModels: (file: AuthFileItem) => void;
  onShowDetails: (file: AuthFileItem) => void;
  onDownload: (name: string) => void;
  onOpenPrefixProxyEditor: (file: AuthFileItem) => void;
  onDelete: (name: string) => void;
  onToggleStatus: (file: AuthFileItem, enabled: boolean) => void;
  onToggleSelect: (name: string) => void;
};

const MAX_BOUND_KEY_TAGS = 4;

const STATUS_HINT_KEYS: Record<string, string> = {
  unauthorized: 'auth_files.status_warning_hint_unauthorized',
  payment_required: 'auth_files.status_warning_hint_payment_required',
  not_found: 'auth_files.status_warning_hint_not_found',
  'quota exhausted': 'auth_files.status_warning_hint_quota',
  quota: 'auth_files.status_warning_hint_quota',
  'transient upstream error': 'auth_files.status_warning_hint_transient',
  'request failed': 'auth_files.status_warning_hint_request_failed',
  'context canceled': 'auth_files.status_warning_hint_context_canceled',
};

const readRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const readText = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

const readNumber = (value: unknown): number | null => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
};

const readBoolean = (value: unknown): boolean | null => (typeof value === 'boolean' ? value : null);

const formatStatusTime = (value: unknown): string => {
  if (value === undefined || value === null || value === '') return '';
  const date =
    typeof value === 'number'
      ? new Date(value < 1e12 ? value * 1000 : value)
      : new Date(String(value));
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString();
};

const addStatusLine = (lines: string[], line: string) => {
  const trimmed = line.trim();
  if (!trimmed || lines.includes(trimmed)) return;
  lines.push(trimmed);
};

const resolveStatusHint = (statusMessage: string, code: string, t: TFunction): string => {
  const candidates = [statusMessage, code]
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);
  for (const value of candidates) {
    const key = STATUS_HINT_KEYS[value];
    if (key) return t(key);
  }
  return '';
};

const buildStatusWarningLines = (
  file: AuthFileItem,
  statusMessage: string,
  t: TFunction
): string[] => {
  const lines: string[] = [];
  const lastError = readRecord(file['last_error'] ?? file.lastError);
  const status = readText(file.status);
  const code = readText(lastError?.code);
  const errorMessage = readText(lastError?.message);
  const httpStatus = readNumber(lastError?.http_status ?? lastError?.httpStatus);
  const retryable = readBoolean(lastError?.retryable);
  const nextRetryAfter = formatStatusTime(file['next_retry_after'] ?? file.nextRetryAfter);
  const unavailable = file.unavailable === true;

  addStatusLine(lines, `${t('auth_files.status_warning_message')}: ${statusMessage}`);
  if (status || unavailable) {
    addStatusLine(
      lines,
      `${t('auth_files.status_warning_state')}: ${[status || '', unavailable ? 'unavailable' : '']
        .filter(Boolean)
        .join(' / ')}`
    );
  }
  if (code || httpStatus !== null) {
    addStatusLine(
      lines,
      `${t('auth_files.status_warning_error')}: ${[
        code || '',
        httpStatus !== null ? `HTTP ${httpStatus}` : '',
      ]
        .filter(Boolean)
        .join(' / ')}`
    );
  }
  if (errorMessage && errorMessage !== statusMessage) {
    addStatusLine(lines, `${t('auth_files.status_warning_detail')}: ${errorMessage}`);
  }
  const hint = resolveStatusHint(statusMessage, code, t);
  if (hint) {
    addStatusLine(lines, `${t('auth_files.status_warning_possible_reason')}: ${hint}`);
  }
  if (retryable !== null) {
    addStatusLine(
      lines,
      `${t('auth_files.status_warning_retryable')}: ${retryable ? t('common.yes') : t('common.no')}`
    );
  }
  if (nextRetryAfter) {
    addStatusLine(lines, `${t('auth_files.status_warning_next_retry')}: ${nextRetryAfter}`);
  }

  return lines.length > 0 ? lines : [statusMessage];
};

const resolveQuotaType = (file: AuthFileItem): QuotaProviderType | null => {
  const provider = resolveAuthProvider(file);
  if (!QUOTA_PROVIDER_TYPES.has(provider as QuotaProviderType)) return null;
  return provider as QuotaProviderType;
};

export function AuthFileCard(props: AuthFileCardProps) {
  const { t } = useTranslation();
  const {
    file,
    boundKeyLabels = [],
    selected,
    resolvedTheme,
    disableControls,
    deleting,
    statusUpdating,
    keyStats,
    statusBarCache,
    onShowModels,
    onShowDetails,
    onDownload,
    onOpenPrefixProxyEditor,
    onDelete,
    onToggleStatus,
    onToggleSelect,
  } = props;

  const fileStats = resolveAuthFileStats(file, keyStats);
  const isRuntimeOnly = isRuntimeOnlyAuthFile(file);
  const isAistudio = (file.type || '').toLowerCase() === 'aistudio';
  const showModelsButton = !isRuntimeOnly || isAistudio;
  const typeColor = getTypeColor(file.type || 'unknown', resolvedTheme);

  const quotaType = resolveQuotaType(file);

  const showQuotaLayout = Boolean(quotaType) && !isRuntimeOnly;

  const providerCardClass =
    quotaType === 'antigravity'
      ? styles.antigravityCard
      : quotaType === 'claude'
        ? styles.claudeCard
        : quotaType === 'codex'
          ? styles.codexCard
          : quotaType === 'kiro'
            ? styles.kiroCard
            : quotaType === 'gemini-cli'
              ? styles.geminiCliCard
              : quotaType === 'kimi'
                ? styles.kimiCard
                : '';

  const rawAuthIndex = file['auth_index'] ?? file.authIndex;
  const authIndexKey = normalizeAuthIndex(rawAuthIndex);
  const statusData = (authIndexKey && statusBarCache.get(authIndexKey)) || EMPTY_STATUS_BAR;
  const rawStatusMessage = getAuthFileStatusMessage(file);
  const hasStatusWarning =
    Boolean(rawStatusMessage) && !HEALTHY_STATUS_MESSAGES.has(rawStatusMessage.toLowerCase());
  const statusWarningLines = hasStatusWarning
    ? buildStatusWarningLines(file, rawStatusMessage, t)
    : [];

  const priorityValue = parsePriorityValue(file.priority ?? file['priority']);
  const noteValue = typeof file.note === 'string' ? file.note.trim() : '';
  const costCenterValue =
    typeof file.costCenter === 'string'
      ? file.costCenter.trim()
      : typeof file['cost_center'] === 'string'
        ? file['cost_center'].trim()
        : '';
  const visibleBoundKeyLabels = boundKeyLabels.slice(0, MAX_BOUND_KEY_TAGS);
  const hiddenBoundKeyCount = Math.max(boundKeyLabels.length - visibleBoundKeyLabels.length, 0);
  const hiddenBoundKeyLabels = hiddenBoundKeyCount
    ? boundKeyLabels.slice(MAX_BOUND_KEY_TAGS).join(' / ')
    : '';

  return (
    <div
      className={`${styles.fileCard} ${providerCardClass} ${selected ? styles.fileCardSelected : ''} ${file.disabled ? styles.fileCardDisabled : ''}`}
    >
      <div className={styles.fileCardLayout}>
        <div className={styles.fileCardMain}>
          <div className={styles.cardHeader}>
            {!isRuntimeOnly && (
              <SelectionCheckbox
                checked={selected}
                onChange={() => onToggleSelect(file.name)}
                aria-label={
                  selected ? t('auth_files.batch_deselect') : t('auth_files.batch_select_all')
                }
                title={selected ? t('auth_files.batch_deselect') : t('auth_files.batch_select_all')}
              />
            )}
            <span
              className={styles.typeBadge}
              style={{
                backgroundColor: typeColor.bg,
                color: typeColor.text,
                ...(typeColor.border ? { border: typeColor.border } : {}),
              }}
            >
              {getTypeLabel(t, file.type || 'unknown')}
            </span>
            <span className={styles.fileName}>{file.name}</span>
          </div>

          <div className={styles.cardMeta}>
            <span>
              {t('auth_files.file_size')}: {file.size ? formatFileSize(file.size) : '-'}
            </span>
            <span>
              {t('auth_files.file_modified')}: {formatModified(file)}
            </span>
            {priorityValue !== undefined && (
              <span className={styles.priorityBadge}>
                {t('auth_files.priority_display')}:{' '}
                <span className={styles.priorityValue}>{priorityValue}</span>
              </span>
            )}
            {costCenterValue && (
              <span>
                {t('auth_files.cost_center_display')}: {costCenterValue}
              </span>
            )}
          </div>

          {noteValue && (
            <div className={styles.noteText} title={noteValue}>
              <span className={styles.noteLabel}>{t('auth_files.note_display')}: </span>
              {noteValue}
            </div>
          )}

          {boundKeyLabels.length > 0 && (
            <div className={styles.boundKeysSection}>
              <span className={styles.boundKeysLabel}>
                {t('auth_files.bound_keys_label', { defaultValue: '绑定 Key' })}
              </span>
              <div className={styles.boundKeysList} title={boundKeyLabels.join(' / ')}>
                {visibleBoundKeyLabels.map((label, index) => (
                  <span
                    key={`${file.name}-bound-key-${index}`}
                    className={`${styles.statPill} ${styles.boundKeyPill}`}
                    title={label}
                  >
                    {label}
                  </span>
                ))}
                {hiddenBoundKeyCount > 0 && (
                  <span
                    className={`${styles.statPill} ${styles.boundKeyOverflowPill}`}
                    title={hiddenBoundKeyLabels}
                  >
                    +{hiddenBoundKeyCount}
                  </span>
                )}
              </div>
            </div>
          )}

          <div className={styles.cardStats}>
            <span className={`${styles.statPill} ${styles.statSuccess}`}>
              {t('stats.success')}: {fileStats.success}
            </span>
            <span className={`${styles.statPill} ${styles.statFailure}`}>
              {t('stats.failure')}: {fileStats.failure}
            </span>
          </div>

          <ProviderStatusBar statusData={statusData} styles={styles} />

          {showQuotaLayout && quotaType && (
            <AuthFileQuotaSection
              file={file}
              quotaType={quotaType}
              disableControls={disableControls}
            />
          )}

          <div className={styles.cardActions}>
            {hasStatusWarning && (
              <span
                className={styles.healthStatusIcon}
                aria-label={t('auth_files.status_warning_label', {
                  defaultValue: '认证文件异常提示',
                })}
                tabIndex={0}
              >
                <IconTriangleAlert className={styles.actionIcon} size={16} />
                <span className={styles.healthStatusBubble}>
                  {statusWarningLines.map((line) => (
                    <span key={line} className={styles.healthStatusBubbleLine}>
                      {line}
                    </span>
                  ))}
                </span>
              </span>
            )}
            {showModelsButton && (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => onShowModels(file)}
                className={styles.iconButton}
                title={t('auth_files.models_button', { defaultValue: '模型' })}
                disabled={disableControls}
              >
                <IconBot className={styles.actionIcon} size={16} />
              </Button>
            )}
            {!isRuntimeOnly && (
              <>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => onShowDetails(file)}
                  className={styles.iconButton}
                  title={t('common.info', { defaultValue: '关于' })}
                  disabled={disableControls}
                >
                  <IconInfo className={styles.actionIcon} size={16} />
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => onDownload(file.name)}
                  className={styles.iconButton}
                  title={t('auth_files.download_button')}
                  disabled={disableControls}
                >
                  <IconDownload className={styles.actionIcon} size={16} />
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => onOpenPrefixProxyEditor(file)}
                  className={styles.iconButton}
                  title={t('auth_files.prefix_proxy_button')}
                  disabled={disableControls}
                >
                  <IconCode className={styles.actionIcon} size={16} />
                </Button>
                <Button
                  variant="danger"
                  size="sm"
                  onClick={() => onDelete(file.name)}
                  className={styles.iconButton}
                  title={t('auth_files.delete_button')}
                  disabled={disableControls || deleting === file.name}
                >
                  {deleting === file.name ? (
                    <LoadingSpinner size={14} />
                  ) : (
                    <IconTrash2 className={styles.actionIcon} size={16} />
                  )}
                </Button>
              </>
            )}
            {!isRuntimeOnly && (
              <div className={styles.statusToggle}>
                <ToggleSwitch
                  ariaLabel={t('auth_files.status_toggle_label')}
                  checked={!file.disabled}
                  disabled={disableControls || statusUpdating[file.name] === true}
                  onChange={(value) => onToggleStatus(file, value)}
                />
              </div>
            )}
            {isRuntimeOnly && (
              <div className={styles.virtualBadge}>
                {t('auth_files.type_virtual') || '虚拟认证文件'}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
