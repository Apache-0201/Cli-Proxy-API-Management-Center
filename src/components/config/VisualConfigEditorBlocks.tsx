import {
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { SelectionCheckbox } from '@/components/ui/SelectionCheckbox';
import { Select } from '@/components/ui/Select';
import { IconCheck, IconChevronDown } from '@/components/ui/icons';
import { useNotificationStore } from '@/stores';
import styles from './VisualConfigEditor.module.scss';
import { copyToClipboard } from '@/utils/clipboard';
import type {
  AuthBindingOption,
  AuthBindingQuotaWindow,
  ProxyApiKeyEntry,
  PayloadFilterRule,
  PayloadModelEntry,
  PayloadParamEntry,
  PayloadParamValidationErrorCode,
  PayloadParamValueType,
  PayloadRule,
} from '@/types/visualConfig';
import { makeClientId } from '@/types/visualConfig';
import {
  getPayloadParamValidationError,
  VISUAL_CONFIG_PAYLOAD_VALUE_TYPE_OPTIONS,
  VISUAL_CONFIG_PROTOCOL_OPTIONS,
} from '@/hooks/useVisualConfig';
import { maskApiKey } from '@/utils/format';
import { isValidApiKeyCharset } from '@/utils/validation';

const UNBOUND_AUTH_FILTER_VALUE = '__unbound_auth__';
const GENERATED_API_KEY_PREFIX = 'sk';

type BulkApiKeyDraft = {
  lineNumber: number;
  name: string;
  key?: string;
  authIdentity?: string;
};

type BulkApiKeyError = {
  lineNumber: number;
  message: string;
};

function normalizeApiKeyTags(input: string | string[] | undefined): string[] {
  const parts = Array.isArray(input) ? input : (input ?? '').split(/[\s,，、\n\r]+/);
  const seen = new Set<string>();
  const tags: string[] = [];

  for (const raw of parts) {
    const tag = raw.trim().replace(/^#+/, '');
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    tags.push(tag);
  }

  return tags;
}

function formatApiKeyTagsInput(tags?: string[]): string {
  return normalizeApiKeyTags(tags)
    .map((tag) => `#${tag}`)
    .join(' ');
}

function getValidationMessage(
  t: ReturnType<typeof useTranslation>['t'],
  errorCode?: PayloadParamValidationErrorCode
) {
  if (!errorCode) return undefined;
  return t(`config_management.visual.validation.${errorCode}`);
}

function generateSecureApiKey(prefix = GENERATED_API_KEY_PREFIX): string {
  const charset = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const array = new Uint8Array(17);
  crypto.getRandomValues(array);
  return `${prefix}-${Array.from(array, (b) => charset[b % charset.length]).join('')}`;
}

function generateUniqueApiKey(existing: Set<string>): string {
  let key = generateSecureApiKey();
  while (existing.has(key)) {
    key = generateSecureApiKey();
  }
  existing.add(key);
  return key;
}

export const ApiKeysCardEditor = memo(function ApiKeysCardEditor({
  value,
  disabled,
  onChange,
  isAccountBind = false,
  authBindingOptions = [],
  defaultModelAccount = '',
  enableAuthBindingFilter = false,
}: {
  value: ProxyApiKeyEntry[];
  disabled?: boolean;
  onChange: (nextValue: ProxyApiKeyEntry[]) => void | Promise<void>;
  isAccountBind?: boolean;
  authBindingOptions?: AuthBindingOption[];
  defaultModelAccount?: string;
  enableAuthBindingFilter?: boolean;
}) {
  const { t } = useTranslation();
  const showNotification = useNotificationStore((state) => state.showNotification);
  const showConfirmation = useNotificationStore((state) => state.showConfirmation);

  const apiKeyInputId = useId();
  const apiKeyHintId = `${apiKeyInputId}-hint`;
  const apiKeyErrorId = `${apiKeyInputId}-error`;
  const nameInputId = `${apiKeyInputId}-name`;
  const authBindingSelectId = `${apiKeyInputId}-auth-binding`;
  const [modalOpen, setModalOpen] = useState(false);
  const [editingEntryId, setEditingEntryId] = useState<string | null>(null);
  const [keyInputValue, setKeyInputValue] = useState('');
  const [nameInputValue, setNameInputValue] = useState('');
  const [tagInputValue, setTagInputValue] = useState('');
  const [tagDraftValue, setTagDraftValue] = useState('');
  const [tagPickerOpen, setTagPickerOpen] = useState(false);
  const [bindingValue, setBindingValue] = useState('');
  const [formError, setFormError] = useState('');
  const [bulkModalOpen, setBulkModalOpen] = useState(false);
  const [bulkInputValue, setBulkInputValue] = useState('');
  const [filterOpen, setFilterOpen] = useState(false);
  const [tagFilterOpen, setTagFilterOpen] = useState(false);
  const [selectedTagFilters, setSelectedTagFilters] = useState<string[]>([]);
  const [selectedEntryIds, setSelectedEntryIds] = useState<string[]>([]);
  const [migrateModalOpen, setMigrateModalOpen] = useState(false);
  const [migrateBindingValue, setMigrateBindingValue] = useState('');
  const [migrateError, setMigrateError] = useState('');
  const [selectedAuthFilters, setSelectedAuthFilters] = useState<string[]>([]);
  const filterWrapRef = useRef<HTMLDivElement | null>(null);
  const tagFilterWrapRef = useRef<HTMLDivElement | null>(null);
  const tagPickerWrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!filterOpen && !tagFilterOpen) return;
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!filterWrapRef.current?.contains(target)) {
        setFilterOpen(false);
      }
      if (!tagFilterWrapRef.current?.contains(target)) {
        setTagFilterOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [filterOpen, tagFilterOpen]);

  const resolveBindingValue = (entry?: ProxyApiKeyEntry) => {
    if (!isAccountBind) return '';
    const configured = entry?.authIdentity?.trim() || defaultModelAccount.trim();
    if (!configured) return '';
    const option = authBindingOptions.find(
      (item) => item.value === configured || item.authIdentity === configured
    );
    return option?.value ?? configured;
  };

  const resolveSelectedBinding = (value: string): Pick<ProxyApiKeyEntry, 'authIdentity'> => {
    const trimmed = value.trim();
    if (!trimmed) return {};
    const option = authBindingOptions.find(
      (item) => item.value === trimmed || item.authIdentity === trimmed
    );
    if (option) {
      return {
        ...(option.authIdentity ? { authIdentity: option.authIdentity } : {}),
      };
    }
    return { authIdentity: trimmed };
  };

  const buildBindingSelectOptions = useCallback(
    (currentValue: string, includePlaceholder = true) => {
      const options: AuthBindingOption[] = [...authBindingOptions];
      const trimmed = currentValue.trim();
      if (
        trimmed &&
        !options.some((item) => item.value === trimmed || item.authIdentity === trimmed)
      ) {
        options.push({ value: trimmed, label: trimmed, authIdentity: trimmed });
      }
      if (!includePlaceholder) return options;
      return [
        { value: '', label: t('config_management.visual.api_keys.auth_index_placeholder') },
        ...options,
      ];
    },
    [authBindingOptions, t]
  );

  const resolveEntryBindingValue = useCallback(
    (entry: ProxyApiKeyEntry) => {
      if (!isAccountBind) return UNBOUND_AUTH_FILTER_VALUE;
      return entry.authIdentity?.trim() || defaultModelAccount.trim() || UNBOUND_AUTH_FILTER_VALUE;
    },
    [defaultModelAccount, isAccountBind]
  );

  const resolveBindingLabel = useCallback(
    (authIdentity: string) => {
      if (authIdentity === UNBOUND_AUTH_FILTER_VALUE) {
        return t('config_management.visual.api_keys.binding_unbound');
      }
      const option = authBindingOptions.find(
        (item) => item.value === authIdentity || item.authIdentity === authIdentity
      );
      return option?.label ?? authIdentity;
    },
    [authBindingOptions, t]
  );

  const bulkParseResult = useMemo(() => {
    const drafts: BulkApiKeyDraft[] = [];
    const errors: BulkApiKeyError[] = [];
    const lines = bulkInputValue.split(/\r?\n/);
    const seenKeys = new Set(value.map((entry) => entry.key));

    lines.forEach((line, index) => {
      const lineNumber = index + 1;
      const trimmed = line.trim();
      if (!trimmed) return;

      if (isAccountBind) {
        const parts = trimmed.split(',').map((part) => part.trim());
        const [name, key, authIdentity] = parts;
        if (parts.length !== 3 || !name || !key || !authIdentity) {
          errors.push({
            lineNumber,
            message: t('config_management.visual.api_keys.bulk_error_missing_auth_identity'),
          });
          return;
        }
        if (!isValidApiKeyCharset(key)) {
          errors.push({
            lineNumber,
            message: t('config_management.visual.api_keys.bulk_error_invalid_key'),
          });
          return;
        }
        if (seenKeys.has(key)) {
          errors.push({
            lineNumber,
            message: t('config_management.visual.api_keys.bulk_error_duplicate_key'),
          });
          return;
        }
        seenKeys.add(key);
        drafts.push({ lineNumber, name, key, authIdentity });
        return;
      }

      if (trimmed.includes(',')) {
        errors.push({
          lineNumber,
          message: t('config_management.visual.api_keys.bulk_error_name_only'),
        });
        return;
      }
      drafts.push({ lineNumber, name: trimmed });
    });

    return { drafts, errors };
  }, [bulkInputValue, isAccountBind, t, value]);

  const bulkImportDisabled =
    disabled || bulkParseResult.drafts.length === 0 || bulkParseResult.errors.length > 0;

  const openAddModal = () => {
    setEditingEntryId(null);
    setKeyInputValue('');
    setNameInputValue('');
    setTagInputValue('');
    setTagDraftValue('');
    setTagPickerOpen(false);
    setBindingValue(resolveBindingValue());
    setFormError('');
    setModalOpen(true);
  };

  const openEditModal = (entryId: string) => {
    const entry = value.find((e) => e.id === entryId);
    setEditingEntryId(entryId);
    setKeyInputValue(entry?.key ?? '');
    setNameInputValue(entry?.name ?? '');
    setTagInputValue(formatApiKeyTagsInput(entry?.tags));
    setTagDraftValue('');
    setTagPickerOpen(false);
    setBindingValue(resolveBindingValue(entry));
    setFormError('');
    setModalOpen(true);
  };

  const closeModal = () => {
    setModalOpen(false);
    setKeyInputValue('');
    setNameInputValue('');
    setTagInputValue('');
    setTagDraftValue('');
    setTagPickerOpen(false);
    setBindingValue('');
    setEditingEntryId(null);
    setFormError('');
  };

  const openBulkModal = () => {
    setBulkInputValue('');
    setBulkModalOpen(true);
  };

  const closeBulkModal = () => {
    setBulkModalOpen(false);
    setBulkInputValue('');
  };

  const handleDelete = (entryId: string) => {
    showConfirmation({
      title: t('common.confirm'),
      message: t('api_keys.delete_confirm'),
      confirmText: t('common.delete'),
      variant: 'danger',
      onConfirm: () => onChange(value.filter((e) => e.id !== entryId)),
    });
  };

  const handleSave = async () => {
    const trimmedKey = keyInputValue.trim();
    if (!trimmedKey) {
      setFormError(t('config_management.visual.api_keys.error_empty'));
      return;
    }
    if (!isValidApiKeyCharset(trimmedKey)) {
      setFormError(t('config_management.visual.api_keys.error_invalid'));
      return;
    }

    const trimmedBindingValue = isAccountBind ? bindingValue.trim() : '';
    if (isAccountBind && !trimmedBindingValue) {
      setFormError(t('config_management.visual.api_keys.error_auth_index_required'));
      return;
    }

    const trimmedName = nameInputValue.trim();
    const tags = normalizeApiKeyTags([...modalSelectedTags, normalizedTagDraft]);
    const selectedBinding = isAccountBind ? resolveSelectedBinding(trimmedBindingValue) : {};
    const newEntry: ProxyApiKeyEntry = {
      id: makeClientId(),
      key: trimmedKey,
      name: trimmedName,
      ...(tags.length ? { tags } : {}),
      ...selectedBinding,
    };

    if (editingEntryId === null) {
      await onChange([...value, newEntry]);
    } else {
      await onChange(
        value.map((e) =>
          e.id === editingEntryId
            ? {
                ...e,
                key: trimmedKey,
                name: trimmedName,
                tags,
                authIdentity: undefined,
                ...selectedBinding,
              }
            : e
        )
      );
    }
    closeModal();
  };

  const handleCopy = async (apiKey: string) => {
    const copied = await copyToClipboard(apiKey);
    showNotification(
      t(copied ? 'notification.link_copied' : 'notification.copy_failed'),
      copied ? 'success' : 'error'
    );
  };

  const handleGenerate = () => {
    setKeyInputValue(generateSecureApiKey(keyInputValue || GENERATED_API_KEY_PREFIX));
    setFormError('');
  };

  const handleBulkImport = async () => {
    if (bulkImportDisabled) return;
    const existingKeys = new Set(value.map((entry) => entry.key));
    const nextEntries = bulkParseResult.drafts.map<ProxyApiKeyEntry>((draft) => ({
      id: makeClientId(),
      key: draft.key ?? generateUniqueApiKey(existingKeys),
      name: draft.name,
      ...(draft.authIdentity ? { authIdentity: draft.authIdentity } : {}),
    }));
    await onChange([...value, ...nextEntries]);
    closeBulkModal();
  };

  const selectOptions = useMemo(
    () => buildBindingSelectOptions(bindingValue),
    [bindingValue, buildBindingSelectOptions]
  );

  const authFilterOptions = useMemo(() => {
    const optionMap = new Map<string, string>();
    for (const option of authBindingOptions) {
      const optionValue = option.authIdentity || option.value;
      if (optionValue.trim()) optionMap.set(optionValue, option.label);
    }
    for (const entry of value) {
      const optionValue = resolveEntryBindingValue(entry);
      optionMap.set(optionValue, resolveBindingLabel(optionValue));
    }
    return Array.from(optionMap.entries()).map(([optionValue, label]) => ({
      value: optionValue,
      label,
    }));
  }, [authBindingOptions, resolveBindingLabel, resolveEntryBindingValue, value]);

  const tagFilterOptions = useMemo(() => {
    const tagSet = new Set<string>();
    for (const entry of value) {
      for (const tag of normalizeApiKeyTags(entry.tags)) {
        tagSet.add(tag);
      }
    }
    return Array.from(tagSet).map((tag) => ({ value: tag, label: `#${tag}` }));
  }, [value]);

  const modalSelectedTags = normalizeApiKeyTags(tagInputValue);
  const availableModalTags = tagFilterOptions
    .map((option) => option.value)
    .filter((tag) => !modalSelectedTags.includes(tag));
  const normalizedTagDraft = tagDraftValue.trim().replace(/^#+/, '');
  const matchingModalTags = availableModalTags.filter((tag) =>
    normalizedTagDraft ? tag.toLowerCase().includes(normalizedTagDraft.toLowerCase()) : true
  );
  const canCreateModalTag =
    normalizedTagDraft !== '' &&
    !modalSelectedTags.some((tag) => tag.toLowerCase() === normalizedTagDraft.toLowerCase()) &&
    !availableModalTags.some((tag) => tag.toLowerCase() === normalizedTagDraft.toLowerCase());

  const activeSelectedAuthFilters = useMemo(() => {
    const optionValues = new Set(authFilterOptions.map((option) => option.value));
    return selectedAuthFilters.filter((filter) => optionValues.has(filter));
  }, [authFilterOptions, selectedAuthFilters]);

  const activeSelectedTagFilters = useMemo(() => {
    const optionValues = new Set(tagFilterOptions.map((option) => option.value));
    return selectedTagFilters.filter((filter) => optionValues.has(filter));
  }, [selectedTagFilters, tagFilterOptions]);

  const visibleEntries = useMemo(() => {
    const selectedAuthSet = new Set(activeSelectedAuthFilters);
    const selectedTagSet = new Set(activeSelectedTagFilters);

    return value.filter((entry) => {
      if (
        enableAuthBindingFilter &&
        isAccountBind &&
        selectedAuthSet.size > 0 &&
        !selectedAuthSet.has(resolveEntryBindingValue(entry))
      ) {
        return false;
      }
      if (selectedTagSet.size === 0) {
        return true;
      }
      const entryTags = normalizeApiKeyTags(entry.tags);
      return entryTags.some((tag) => selectedTagSet.has(tag));
    });
  }, [
    enableAuthBindingFilter,
    isAccountBind,
    resolveEntryBindingValue,
    activeSelectedAuthFilters,
    activeSelectedTagFilters,
    value,
  ]);

  const entryIdSet = useMemo(() => new Set(value.map((entry) => entry.id)), [value]);
  const activeSelectedEntryIds = useMemo(
    () => selectedEntryIds.filter((id) => entryIdSet.has(id)),
    [entryIdSet, selectedEntryIds]
  );
  const selectedEntryIdSet = useMemo(
    () => new Set(activeSelectedEntryIds),
    [activeSelectedEntryIds]
  );
  const visibleEntryIds = useMemo(() => visibleEntries.map((entry) => entry.id), [visibleEntries]);
  const selectedVisibleCount = visibleEntryIds.filter((id) => selectedEntryIdSet.has(id)).length;
  const allVisibleSelected =
    visibleEntryIds.length > 0 && selectedVisibleCount === visibleEntryIds.length;

  const toggleEntrySelection = (entryId: string, checked: boolean) => {
    setSelectedEntryIds((prev) => {
      if (checked) return prev.includes(entryId) ? prev : [...prev, entryId];
      return prev.filter((id) => id !== entryId);
    });
  };

  const toggleVisibleSelection = (checked: boolean) => {
    if (!checked) {
      const visibleSet = new Set(visibleEntryIds);
      setSelectedEntryIds((prev) => prev.filter((id) => !visibleSet.has(id)));
      return;
    }
    setSelectedEntryIds((prev) => Array.from(new Set([...prev, ...visibleEntryIds])));
  };

  const selectedAuthFilterLabels = useMemo(() => {
    const labelMap = new Map(authFilterOptions.map((option) => [option.value, option.label]));
    return activeSelectedAuthFilters.map((filter) => labelMap.get(filter) ?? filter);
  }, [activeSelectedAuthFilters, authFilterOptions]);

  const selectedTagFilterLabels = useMemo(() => {
    const labelMap = new Map(tagFilterOptions.map((option) => [option.value, option.label]));
    return activeSelectedTagFilters.map((filter) => labelMap.get(filter) ?? `#${filter}`);
  }, [activeSelectedTagFilters, tagFilterOptions]);

  const filterButtonLabel =
    activeSelectedAuthFilters.length === 0
      ? t('config_management.visual.api_keys.filter_all')
      : activeSelectedAuthFilters.length === 1
        ? selectedAuthFilterLabels[0]
        : t('config_management.visual.api_keys.filter_selected', {
            count: activeSelectedAuthFilters.length,
          });
  const tagFilterButtonLabel =
    activeSelectedTagFilters.length === 0
      ? t('config_management.visual.api_keys.tag_filter_all')
      : activeSelectedTagFilters.length === 1
        ? selectedTagFilterLabels[0]
        : t('config_management.visual.api_keys.tag_filter_selected', {
            count: activeSelectedTagFilters.length,
          });
  const shouldShowAuthFilter =
    enableAuthBindingFilter && isAccountBind && authFilterOptions.length > 0;
  const shouldShowTagFilter = tagFilterOptions.length > 0;

  const toggleAuthFilter = (optionValue: string) => {
    setSelectedAuthFilters((prev) =>
      prev.includes(optionValue)
        ? prev.filter((item) => item !== optionValue)
        : [...prev, optionValue]
    );
  };

  const toggleTagFilter = (optionValue: string) => {
    setSelectedTagFilters((prev) =>
      prev.includes(optionValue)
        ? prev.filter((item) => item !== optionValue)
        : [...prev, optionValue]
    );
  };

  const updateModalTags = (tags: string[]) => {
    setTagInputValue(formatApiKeyTagsInput(tags));
  };

  const addModalTag = (rawTag: string) => {
    const [tag] = normalizeApiKeyTags(rawTag);
    if (!tag) return;
    updateModalTags([...modalSelectedTags, tag]);
    setTagDraftValue('');
    setTagPickerOpen(true);
  };

  const removeModalTag = (tagToRemove: string) => {
    updateModalTags(modalSelectedTags.filter((tag) => tag !== tagToRemove));
    setTagPickerOpen(true);
  };

  const handleTagDraftKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter' || event.key === ',' || event.key === ' ') {
      if (normalizedTagDraft) {
        event.preventDefault();
        addModalTag(normalizedTagDraft);
      }
      return;
    }
    if (event.key === 'Backspace' && !tagDraftValue && modalSelectedTags.length > 0) {
      event.preventDefault();
      removeModalTag(modalSelectedTags[modalSelectedTags.length - 1]);
    }
  };

  const openMigrateModal = () => {
    setMigrateBindingValue('');
    setMigrateError('');
    setMigrateModalOpen(true);
  };

  const closeMigrateModal = () => {
    setMigrateModalOpen(false);
    setMigrateBindingValue('');
    setMigrateError('');
  };

  const handleMigrateCredential = async () => {
    const trimmedBindingValue = migrateBindingValue.trim();
    if (!trimmedBindingValue) {
      setMigrateError(t('config_management.visual.api_keys.error_auth_index_required'));
      return;
    }
    const selectedBinding = resolveSelectedBinding(trimmedBindingValue);
    const selectedIds = new Set(activeSelectedEntryIds);
    await onChange(
      value.map((entry) =>
        selectedIds.has(entry.id)
          ? {
              ...entry,
              authIdentity: undefined,
              ...selectedBinding,
            }
          : entry
      )
    );
    closeMigrateModal();
  };

  const resolveQuotaWindowLabel = (window: AuthBindingQuotaWindow) => {
    if (window.period === 'five-hour') {
      return t('config_management.visual.api_keys.migrate_quota_five_hour');
    }
    if (window.period === 'weekly') {
      return t('config_management.visual.api_keys.migrate_quota_weekly');
    }
    return t('config_management.visual.api_keys.migrate_quota_unknown');
  };

  const resolveQuotaBarFillClass = (percent: number | null) => {
    if (percent === null) return styles.apiKeyMigrateQuotaBarFillMedium;
    if (percent >= 80) return styles.apiKeyMigrateQuotaBarFillHigh;
    if (percent >= 50) return styles.apiKeyMigrateQuotaBarFillMedium;
    return styles.apiKeyMigrateQuotaBarFillLow;
  };

  const renderMigrateQuotaWindow = (window: AuthBindingQuotaWindow) => {
    const percent = window.remainingPercent;
    const hasPercent = percent !== null;
    const hasResetLabel = Boolean(window.resetLabel);
    return (
      <div key={window.id} className={styles.apiKeyMigrateQuotaRow}>
        <div className={styles.apiKeyMigrateQuotaMeta}>
          <span>{resolveQuotaWindowLabel(window)}</span>
          {hasPercent && <strong>{percent}%</strong>}
          {hasResetLabel && <time>{window.resetLabel}</time>}
        </div>
        <div className={styles.apiKeyMigrateQuotaBar} aria-hidden="true">
          <span
            className={`${styles.apiKeyMigrateQuotaBarFill} ${resolveQuotaBarFillClass(percent)}`}
            style={{ width: `${percent ?? 0}%` }}
          />
        </div>
      </div>
    );
  };

  return (
    <div className={styles.apiKeyManager}>
      <div className={styles.apiKeyToolbar}>
        <div className={styles.apiKeyToolbarLeft}>
          <SelectionCheckbox
            checked={allVisibleSelected}
            onChange={toggleVisibleSelection}
            disabled={disabled || visibleEntries.length === 0}
            label={t('config_management.visual.api_keys.select_all')}
            ariaLabel={t('config_management.visual.api_keys.select_all')}
          />
          {shouldShowAuthFilter ? (
            <div className={styles.apiKeyFilterGroup} ref={filterWrapRef}>
              <button
                type="button"
                className={styles.apiKeyFilterTrigger}
                onClick={() => setFilterOpen((prev) => !prev)}
                disabled={disabled}
                aria-expanded={filterOpen}
              >
                <span>{filterButtonLabel}</span>
                <IconChevronDown size={14} aria-hidden="true" />
              </button>
              {filterOpen && (
                <div className={styles.apiKeyFilterDropdown}>
                  {authFilterOptions.map((option) => {
                    const active = selectedAuthFilters.includes(option.value);
                    return (
                      <button
                        type="button"
                        key={option.value}
                        className={`${styles.apiKeyFilterOption} ${
                          active ? styles.apiKeyFilterOptionActive : ''
                        }`}
                        onClick={() => toggleAuthFilter(option.value)}
                      >
                        <span className={styles.apiKeyFilterCheck}>
                          {active ? <IconCheck size={14} /> : null}
                        </span>
                        <span>{option.label}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          ) : (
            <button type="button" className={styles.apiKeyFilterTrigger} disabled>
              <span>{t('config_management.visual.api_keys.credential_filter')}</span>
              <IconChevronDown size={14} aria-hidden="true" />
            </button>
          )}
          <div className={styles.apiKeyFilterGroup} ref={tagFilterWrapRef}>
            <button
              type="button"
              className={styles.apiKeyFilterTrigger}
              onClick={() => setTagFilterOpen((prev) => !prev)}
              disabled={disabled || !shouldShowTagFilter}
              aria-expanded={tagFilterOpen}
            >
              <span>{tagFilterButtonLabel}</span>
              <IconChevronDown size={14} aria-hidden="true" />
            </button>
            {tagFilterOpen && (
              <div className={`${styles.apiKeyFilterDropdown} ${styles.apiKeyTagFilterDropdown}`}>
                {tagFilterOptions.map((option) => {
                  const active = selectedTagFilters.includes(option.value);
                  return (
                    <button
                      type="button"
                      key={option.value}
                      className={`${styles.apiKeyFilterOption} ${
                        active ? styles.apiKeyFilterOptionActive : ''
                      }`}
                      onClick={() => toggleTagFilter(option.value)}
                    >
                      <span className={styles.apiKeyFilterCheck}>
                        {active ? <IconCheck size={14} /> : null}
                      </span>
                      <span>{option.label}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
          {activeSelectedEntryIds.length > 0 && (
            <span className={styles.apiKeySelectedCount}>
              {t('config_management.visual.api_keys.selected_count', {
                count: activeSelectedEntryIds.length,
              })}
            </span>
          )}
        </div>
        <div className={styles.apiKeyToolbarActions}>
          <Button
            size="sm"
            variant="secondary"
            onClick={openMigrateModal}
            disabled={disabled || !isAccountBind || activeSelectedEntryIds.length === 0}
          >
            {t('config_management.visual.api_keys.migrate_credential')}
          </Button>
          <Button size="sm" variant="secondary" onClick={openBulkModal} disabled={disabled}>
            {t('config_management.visual.api_keys.bulk_add')}
          </Button>
          <Button size="sm" onClick={openAddModal} disabled={disabled}>
            {t('config_management.visual.api_keys.add')}
          </Button>
        </div>
      </div>

      {value.length === 0 ? (
        <div className={styles.apiKeyFilteredEmpty}>
          {t('config_management.visual.api_keys.empty')}
        </div>
      ) : (
        <div className={styles.apiKeyList}>
          {visibleEntries.length === 0 ? (
            <div className={styles.apiKeyFilteredEmpty}>
              {t('config_management.visual.api_keys.empty_filtered')}
            </div>
          ) : (
            visibleEntries.map((entry) => {
              const originalIndex = value.findIndex((item) => item.id === entry.id);
              const bindingValue = resolveEntryBindingValue(entry);
              const tags = normalizeApiKeyTags(entry.tags);
              const checked = selectedEntryIdSet.has(entry.id);
              return (
                <div
                  key={entry.id}
                  className={`${styles.apiKeyRow} ${checked ? styles.apiKeyRowSelected : ''}`}
                >
                  <SelectionCheckbox
                    checked={checked}
                    onChange={(nextChecked) => toggleEntrySelection(entry.id, nextChecked)}
                    disabled={disabled}
                    ariaLabel={t('config_management.visual.api_keys.select_item', {
                      index: originalIndex + 1,
                    })}
                  />
                  <div className={styles.apiKeyRowMeta}>
                    <div className={styles.apiKeyRowTitle}>
                      <span>#{originalIndex + 1}</span>
                      <strong>
                        {entry.name || t('config_management.visual.api_keys.input_label')}
                      </strong>
                      <code>{maskApiKey(entry.key)}</code>
                    </div>
                    <div className={styles.apiKeyMetaLine}>
                      <span>{t('config_management.visual.api_keys.tags_label')}:</span>
                      {tags.length > 0 ? (
                        <span className={styles.apiKeyTagList}>
                          {tags.map((tag) => (
                            <span key={tag} className={styles.apiKeyTag}>
                              #{tag}
                            </span>
                          ))}
                        </span>
                      ) : (
                        <span className={styles.apiKeyMuted}>
                          {t('config_management.visual.api_keys.no_tags')}
                        </span>
                      )}
                    </div>
                    {isAccountBind && (
                      <div className={styles.apiKeyMetaLine}>
                        <span>{t('config_management.visual.api_keys.binding_label')}:</span>
                        <strong>{resolveBindingLabel(bindingValue)}</strong>
                      </div>
                    )}
                  </div>
                  <div className={styles.apiKeyRowActions}>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => handleCopy(entry.key)}
                      disabled={disabled}
                    >
                      {t('common.copy')}
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => openEditModal(entry.id)}
                      disabled={disabled}
                    >
                      {t('config_management.visual.common.edit')}
                    </Button>
                    <Button
                      variant="danger"
                      size="sm"
                      onClick={() => handleDelete(entry.id)}
                      disabled={disabled}
                    >
                      {t('config_management.visual.common.delete')}
                    </Button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      <Modal
        open={modalOpen}
        onClose={closeModal}
        title={
          editingEntryId !== null
            ? t('config_management.visual.api_keys.edit_title')
            : t('config_management.visual.api_keys.add_title')
        }
        footer={
          <>
            <Button variant="secondary" onClick={closeModal} disabled={disabled}>
              {t('config_management.visual.common.cancel')}
            </Button>
            <Button onClick={handleSave} disabled={disabled}>
              {editingEntryId !== null
                ? t('config_management.visual.common.update')
                : t('config_management.visual.common.add')}
            </Button>
          </>
        }
      >
        <div className="form-group">
          <label htmlFor={nameInputId}>{t('config_management.visual.api_keys.name_label')}</label>
          <input
            id={nameInputId}
            className="input"
            placeholder={t('config_management.visual.api_keys.name_placeholder')}
            value={nameInputValue}
            onChange={(e) => setNameInputValue(e.target.value)}
            disabled={disabled}
          />
        </div>
        <div className="form-group">
          <label htmlFor={`${apiKeyInputId}-tags`}>
            {t('config_management.visual.api_keys.tags_label')}
          </label>
          <div
            className={styles.apiKeyTagPicker}
            ref={tagPickerWrapRef}
            onBlur={(event) => {
              if (!tagPickerWrapRef.current?.contains(event.relatedTarget as Node | null)) {
                setTagPickerOpen(false);
              }
            }}
          >
            <div className={styles.apiKeyTagPickerControl}>
              {modalSelectedTags.map((tag) => (
                <span key={tag} className={styles.apiKeyTagPickerChip}>
                  #{tag}
                  <button
                    type="button"
                    onClick={() => removeModalTag(tag)}
                    disabled={disabled}
                    aria-label={`Remove #${tag}`}
                  >
                    x
                  </button>
                </span>
              ))}
              <input
                id={`${apiKeyInputId}-tags`}
                value={tagDraftValue}
                placeholder={
                  modalSelectedTags.length === 0
                    ? t('config_management.visual.api_keys.tags_placeholder')
                    : ''
                }
                onFocus={() => setTagPickerOpen(true)}
                onClick={() => setTagPickerOpen(true)}
                onChange={(event) => {
                  setTagDraftValue(event.target.value);
                  setTagPickerOpen(true);
                }}
                onKeyDown={handleTagDraftKeyDown}
                disabled={disabled}
              />
            </div>
            {tagPickerOpen && !disabled && (matchingModalTags.length > 0 || canCreateModalTag) && (
              <div className={styles.apiKeyTagPickerDropdown}>
                {matchingModalTags.map((tag) => (
                  <button
                    type="button"
                    key={tag}
                    onMouseDown={(event) => {
                      event.preventDefault();
                      addModalTag(tag);
                    }}
                  >
                    #{tag}
                  </button>
                ))}
                {canCreateModalTag && (
                  <button
                    type="button"
                    onMouseDown={(event) => {
                      event.preventDefault();
                      addModalTag(normalizedTagDraft);
                    }}
                  >
                    #{normalizedTagDraft}
                  </button>
                )}
              </div>
            )}
          </div>
          <div className="hint">{t('config_management.visual.api_keys.tags_hint')}</div>
        </div>
        <div className="form-group">
          <label htmlFor={apiKeyInputId}>
            {t('config_management.visual.api_keys.input_label')}
          </label>
          <div className={styles.apiKeyModalInputRow}>
            <input
              id={apiKeyInputId}
              className="input"
              placeholder={t('config_management.visual.api_keys.input_placeholder')}
              value={keyInputValue}
              onChange={(e) => setKeyInputValue(e.target.value)}
              disabled={disabled}
              aria-describedby={formError ? `${apiKeyErrorId} ${apiKeyHintId}` : apiKeyHintId}
              aria-invalid={Boolean(formError)}
            />
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={handleGenerate}
              disabled={disabled}
            >
              {t('config_management.visual.api_keys.generate')}
            </Button>
          </div>
          <div id={apiKeyHintId} className="hint">
            {t('config_management.visual.api_keys.input_hint')}
          </div>
          {formError && (
            <div id={apiKeyErrorId} className="error-box">
              {formError}
            </div>
          )}
        </div>
        {isAccountBind && (
          <div className="form-group">
            <label htmlFor={authBindingSelectId}>
              {t('config_management.visual.api_keys.auth_index_label')}
              <span style={{ color: 'var(--color-danger, #e53e3e)', marginLeft: 2 }}>*</span>
            </label>
            <Select
              id={authBindingSelectId}
              value={bindingValue}
              options={selectOptions}
              disabled={disabled}
              onChange={(v) => setBindingValue(v)}
            />
          </div>
        )}
      </Modal>
      <Modal
        open={migrateModalOpen}
        onClose={closeMigrateModal}
        title={t('config_management.visual.api_keys.migrate_title')}
        footer={
          <>
            <Button variant="secondary" onClick={closeMigrateModal} disabled={disabled}>
              {t('config_management.visual.common.cancel')}
            </Button>
            <Button
              onClick={handleMigrateCredential}
              disabled={disabled || activeSelectedEntryIds.length === 0}
            >
              {t('config_management.visual.api_keys.migrate_confirm')}
            </Button>
          </>
        }
      >
        <div
          id={`${apiKeyInputId}-migrate`}
          className={styles.apiKeyMigrateList}
          role="listbox"
          aria-label={t('config_management.visual.api_keys.migrate_title')}
        >
          {authBindingOptions.length === 0 ? (
            <div className={styles.apiKeyFilteredEmpty}>
              {t('config_management.visual.api_keys.migrate_empty')}
            </div>
          ) : (
            authBindingOptions.map((option) => {
              const selected = migrateBindingValue === option.value;
              const quotaWindows = (option.quotaWindows ?? []).filter(
                (window) => window.remainingPercent !== null || Boolean(window.resetLabel)
              );
              return (
                <button
                  key={option.value}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  className={`${styles.apiKeyMigrateCard} ${
                    selected ? styles.apiKeyMigrateCardSelected : ''
                  }`}
                  disabled={disabled}
                  onClick={() => {
                    setMigrateBindingValue(option.value);
                    setMigrateError('');
                  }}
                >
                  <div className={styles.apiKeyMigrateCardTitle}>
                    {option.costCenter && <span>{option.costCenter}</span>}
                    <strong>{option.label}</strong>
                  </div>
                  {quotaWindows.length > 0 && (
                    <div className={styles.apiKeyMigrateQuotaList}>
                      {quotaWindows.map(renderMigrateQuotaWindow)}
                    </div>
                  )}
                </button>
              );
            })
          )}
        </div>
        {migrateError && <div className="error-box">{migrateError}</div>}
      </Modal>
      <Modal
        open={bulkModalOpen}
        onClose={closeBulkModal}
        title={
          <div className={styles.apiKeyBulkModalTitle}>
            <div>{t('config_management.visual.api_keys.bulk_title')}</div>
            {isAccountBind && (
              <div className={styles.apiKeyBulkTitleHint}>
                {t('config_management.visual.api_keys.bulk_input_label_account_bind')}
              </div>
            )}
          </div>
        }
        footer={
          <>
            <Button variant="secondary" onClick={closeBulkModal} disabled={disabled}>
              {t('config_management.visual.common.cancel')}
            </Button>
            <Button onClick={handleBulkImport} disabled={bulkImportDisabled}>
              {t('config_management.visual.api_keys.bulk_confirm', {
                count: bulkParseResult.drafts.length,
              })}
            </Button>
          </>
        }
      >
        <div className="form-group">
          <textarea
            id={`${apiKeyInputId}-bulk`}
            className={`input ${styles.apiKeyBulkTextarea}`}
            aria-label={t('config_management.visual.api_keys.bulk_input_label')}
            placeholder={t(
              isAccountBind
                ? 'config_management.visual.api_keys.bulk_placeholder_account_bind'
                : 'config_management.visual.api_keys.bulk_placeholder_name_only'
            )}
            value={bulkInputValue}
            onChange={(event) => setBulkInputValue(event.target.value)}
            disabled={disabled}
          />
          {!isAccountBind && (
            <div className="hint">{t('config_management.visual.api_keys.bulk_hint_name_only')}</div>
          )}
        </div>
        <div className={styles.apiKeyBulkSummary}>
          {t('config_management.visual.api_keys.bulk_summary', {
            count: bulkParseResult.drafts.length,
            errors: bulkParseResult.errors.length,
          })}
        </div>
        {bulkParseResult.errors.length > 0 && (
          <div className={styles.apiKeyBulkErrors}>
            {bulkParseResult.errors.slice(0, 8).map((error) => (
              <div key={`${error.lineNumber}-${error.message}`}>
                {t('config_management.visual.api_keys.bulk_error_line', {
                  line: error.lineNumber,
                  message: error.message,
                })}
              </div>
            ))}
            {bulkParseResult.errors.length > 8 && (
              <div>
                {t('config_management.visual.api_keys.bulk_error_more', {
                  count: bulkParseResult.errors.length - 8,
                })}
              </div>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
});

const StringListEditor = memo(function StringListEditor({
  value,
  disabled,
  placeholder,
  inputAriaLabel,
  onChange,
}: {
  value: string[];
  disabled?: boolean;
  placeholder?: string;
  inputAriaLabel?: string;
  onChange: (next: string[]) => void;
}) {
  const { t } = useTranslation();
  const items = value.length ? value : [];
  const [itemIds, setItemIds] = useState(() => items.map(() => makeClientId()));
  const renderItemIds = useMemo(() => {
    if (itemIds.length === items.length) return itemIds;
    if (itemIds.length > items.length) return itemIds.slice(0, items.length);
    return [
      ...itemIds,
      ...Array.from({ length: items.length - itemIds.length }, () => makeClientId()),
    ];
  }, [itemIds, items.length]);

  const updateItem = (index: number, nextValue: string) =>
    onChange(items.map((item, i) => (i === index ? nextValue : item)));
  const addItem = () => {
    setItemIds([...renderItemIds, makeClientId()]);
    onChange([...items, '']);
  };
  const removeItem = (index: number) => {
    setItemIds(renderItemIds.filter((_, i) => i !== index));
    onChange(items.filter((_, i) => i !== index));
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {items.map((item, index) => (
        <div
          key={renderItemIds[index] ?? `item-${index}`}
          style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}
        >
          <input
            className="input"
            placeholder={placeholder}
            aria-label={inputAriaLabel ?? placeholder}
            value={item}
            onChange={(e) => updateItem(index, e.target.value)}
            disabled={disabled}
            style={{ flex: 1 }}
          />
          <Button variant="ghost" size="sm" onClick={() => removeItem(index)} disabled={disabled}>
            {t('config_management.visual.common.delete')}
          </Button>
        </div>
      ))}
      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
        <Button variant="secondary" size="sm" onClick={addItem} disabled={disabled}>
          {t('config_management.visual.common.add')}
        </Button>
      </div>
    </div>
  );
});

export const PayloadRulesEditor = memo(function PayloadRulesEditor({
  value,
  disabled,
  protocolFirst = false,
  onChange,
}: {
  value: PayloadRule[];
  disabled?: boolean;
  protocolFirst?: boolean;
  onChange: (next: PayloadRule[]) => void;
}) {
  const { t } = useTranslation();
  const rules = value.length ? value : [];
  const protocolOptions = useMemo(
    () =>
      VISUAL_CONFIG_PROTOCOL_OPTIONS.map((option) => ({
        value: option.value,
        label: t(option.labelKey, { defaultValue: option.defaultLabel }),
      })),
    [t]
  );
  const payloadValueTypeOptions = useMemo(
    () =>
      VISUAL_CONFIG_PAYLOAD_VALUE_TYPE_OPTIONS.map((option) => ({
        value: option.value,
        label: t(option.labelKey, { defaultValue: option.defaultLabel }),
      })),
    [t]
  );
  const booleanValueOptions = useMemo(
    () => [
      { value: 'true', label: t('config_management.visual.payload_rules.boolean_true') },
      { value: 'false', label: t('config_management.visual.payload_rules.boolean_false') },
    ],
    [t]
  );

  const addRule = () => onChange([...rules, { id: makeClientId(), models: [], params: [] }]);
  const removeRule = (ruleIndex: number) => onChange(rules.filter((_, i) => i !== ruleIndex));

  const updateRule = (ruleIndex: number, patch: Partial<PayloadRule>) =>
    onChange(rules.map((rule, i) => (i === ruleIndex ? { ...rule, ...patch } : rule)));

  const addModel = (ruleIndex: number) => {
    const rule = rules[ruleIndex];
    const nextModel: PayloadModelEntry = { id: makeClientId(), name: '', protocol: undefined };
    updateRule(ruleIndex, { models: [...rule.models, nextModel] });
  };

  const removeModel = (ruleIndex: number, modelIndex: number) => {
    const rule = rules[ruleIndex];
    updateRule(ruleIndex, { models: rule.models.filter((_, i) => i !== modelIndex) });
  };

  const updateModel = (
    ruleIndex: number,
    modelIndex: number,
    patch: Partial<PayloadModelEntry>
  ) => {
    const rule = rules[ruleIndex];
    updateRule(ruleIndex, {
      models: rule.models.map((m, i) => (i === modelIndex ? { ...m, ...patch } : m)),
    });
  };

  const addParam = (ruleIndex: number) => {
    const rule = rules[ruleIndex];
    const nextParam: PayloadParamEntry = {
      id: makeClientId(),
      path: '',
      valueType: 'string',
      value: '',
    };
    updateRule(ruleIndex, { params: [...rule.params, nextParam] });
  };

  const removeParam = (ruleIndex: number, paramIndex: number) => {
    const rule = rules[ruleIndex];
    updateRule(ruleIndex, { params: rule.params.filter((_, i) => i !== paramIndex) });
  };

  const updateParam = (
    ruleIndex: number,
    paramIndex: number,
    patch: Partial<PayloadParamEntry>
  ) => {
    const rule = rules[ruleIndex];
    updateRule(ruleIndex, {
      params: rule.params.map((p, i) => (i === paramIndex ? { ...p, ...patch } : p)),
    });
  };

  const getValuePlaceholder = (valueType: PayloadParamValueType) => {
    switch (valueType) {
      case 'string':
        return t('config_management.visual.payload_rules.value_string');
      case 'number':
        return t('config_management.visual.payload_rules.value_number');
      case 'boolean':
        return t('config_management.visual.payload_rules.value_boolean');
      case 'json':
        return t('config_management.visual.payload_rules.value_json');
      default:
        return t('config_management.visual.payload_rules.value_default');
    }
  };

  const getParamErrorMessage = (param: PayloadParamEntry) => {
    const errorCode = getPayloadParamValidationError(param);
    return getValidationMessage(t, errorCode);
  };

  const renderParamValueEditor = (
    ruleIndex: number,
    paramIndex: number,
    param: PayloadParamEntry
  ) => {
    if (param.valueType === 'boolean') {
      return (
        <Select
          value={
            param.value.toLowerCase() === 'true' || param.value.toLowerCase() === 'false'
              ? param.value.toLowerCase()
              : ''
          }
          options={booleanValueOptions}
          placeholder={t('config_management.visual.payload_rules.value_boolean')}
          disabled={disabled}
          ariaLabel={t('config_management.visual.payload_rules.param_value')}
          onChange={(nextValue) => updateParam(ruleIndex, paramIndex, { value: nextValue })}
        />
      );
    }

    if (param.valueType === 'json') {
      return (
        <textarea
          className={`input ${styles.payloadJsonInput}`}
          placeholder={getValuePlaceholder(param.valueType)}
          aria-label={t('config_management.visual.payload_rules.param_value')}
          value={param.value}
          onChange={(e) => updateParam(ruleIndex, paramIndex, { value: e.target.value })}
          disabled={disabled}
        />
      );
    }

    return (
      <input
        className="input"
        placeholder={getValuePlaceholder(param.valueType)}
        aria-label={t('config_management.visual.payload_rules.param_value')}
        value={param.value}
        onChange={(e) => updateParam(ruleIndex, paramIndex, { value: e.target.value })}
        disabled={disabled}
      />
    );
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {rules.map((rule, ruleIndex) => (
        <div
          key={rule.id}
          style={{
            border: '1px solid var(--border-color)',
            borderRadius: 12,
            padding: 12,
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
          }}
        >
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 12,
              flexWrap: 'wrap',
            }}
          >
            <div style={{ fontWeight: 700, color: 'var(--text-primary)' }}>
              {t('config_management.visual.payload_rules.rule')} {ruleIndex + 1}
            </div>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => removeRule(ruleIndex)}
              disabled={disabled}
            >
              {t('config_management.visual.common.delete')}
            </Button>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)' }}>
              {t('config_management.visual.payload_rules.models')}
            </div>
            {(rule.models.length ? rule.models : []).map((model, modelIndex) => (
              <div
                key={model.id}
                className={[
                  styles.payloadRuleModelRow,
                  protocolFirst ? styles.payloadRuleModelRowProtocolFirst : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
              >
                {protocolFirst ? (
                  <>
                    <Select
                      value={model.protocol ?? ''}
                      options={protocolOptions}
                      disabled={disabled}
                      ariaLabel={t('config_management.visual.payload_rules.provider_type')}
                      onChange={(nextValue) =>
                        updateModel(ruleIndex, modelIndex, {
                          protocol: (nextValue || undefined) as PayloadModelEntry['protocol'],
                        })
                      }
                    />
                    <input
                      className="input"
                      placeholder={t('config_management.visual.payload_rules.model_name')}
                      aria-label={t('config_management.visual.payload_rules.model_name')}
                      value={model.name}
                      onChange={(e) => updateModel(ruleIndex, modelIndex, { name: e.target.value })}
                      disabled={disabled}
                    />
                  </>
                ) : (
                  <>
                    <input
                      className="input"
                      placeholder={t('config_management.visual.payload_rules.model_name')}
                      aria-label={t('config_management.visual.payload_rules.model_name')}
                      value={model.name}
                      onChange={(e) => updateModel(ruleIndex, modelIndex, { name: e.target.value })}
                      disabled={disabled}
                    />
                    <Select
                      value={model.protocol ?? ''}
                      options={protocolOptions}
                      disabled={disabled}
                      ariaLabel={t('config_management.visual.payload_rules.provider_type')}
                      onChange={(nextValue) =>
                        updateModel(ruleIndex, modelIndex, {
                          protocol: (nextValue || undefined) as PayloadModelEntry['protocol'],
                        })
                      }
                    />
                  </>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  className={styles.payloadRowActionButton}
                  onClick={() => removeModel(ruleIndex, modelIndex)}
                  disabled={disabled}
                >
                  {t('config_management.visual.common.delete')}
                </Button>
              </div>
            ))}
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => addModel(ruleIndex)}
                disabled={disabled}
              >
                {t('config_management.visual.payload_rules.add_model')}
              </Button>
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)' }}>
              {t('config_management.visual.payload_rules.params')}
            </div>
            {(rule.params.length ? rule.params : []).map((param, paramIndex) => {
              const paramError = getParamErrorMessage(param);

              return (
                <div key={param.id} className={styles.payloadRuleParamGroup}>
                  <div className={styles.payloadRuleParamRow}>
                    <input
                      className="input"
                      placeholder={t('config_management.visual.payload_rules.json_path')}
                      aria-label={t('config_management.visual.payload_rules.json_path')}
                      value={param.path}
                      onChange={(e) => updateParam(ruleIndex, paramIndex, { path: e.target.value })}
                      disabled={disabled}
                    />
                    <Select
                      value={param.valueType}
                      options={payloadValueTypeOptions}
                      disabled={disabled}
                      ariaLabel={t('config_management.visual.payload_rules.param_type')}
                      onChange={(nextValue) =>
                        updateParam(ruleIndex, paramIndex, {
                          valueType: nextValue as PayloadParamValueType,
                          value:
                            nextValue === 'boolean'
                              ? 'true'
                              : nextValue === 'json' && param.value.trim() === ''
                                ? '{}'
                                : param.value,
                        })
                      }
                    />
                    {renderParamValueEditor(ruleIndex, paramIndex, param)}
                    <Button
                      variant="ghost"
                      size="sm"
                      className={styles.payloadRowActionButton}
                      onClick={() => removeParam(ruleIndex, paramIndex)}
                      disabled={disabled}
                    >
                      {t('config_management.visual.common.delete')}
                    </Button>
                  </div>
                  {paramError && (
                    <div className={`error-box ${styles.payloadParamError}`}>{paramError}</div>
                  )}
                </div>
              );
            })}
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => addParam(ruleIndex)}
                disabled={disabled}
              >
                {t('config_management.visual.payload_rules.add_param')}
              </Button>
            </div>
          </div>
        </div>
      ))}

      {rules.length === 0 && (
        <div
          style={{
            border: '1px dashed var(--border-color)',
            borderRadius: 12,
            padding: 16,
            color: 'var(--text-secondary)',
            textAlign: 'center',
          }}
        >
          {t('config_management.visual.payload_rules.no_rules')}
        </div>
      )}

      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
        <Button variant="secondary" size="sm" onClick={addRule} disabled={disabled}>
          {t('config_management.visual.payload_rules.add_rule')}
        </Button>
      </div>
    </div>
  );
});

export const PayloadFilterRulesEditor = memo(function PayloadFilterRulesEditor({
  value,
  disabled,
  onChange,
}: {
  value: PayloadFilterRule[];
  disabled?: boolean;
  onChange: (next: PayloadFilterRule[]) => void;
}) {
  const { t } = useTranslation();
  const rules = value.length ? value : [];
  const protocolOptions = useMemo(
    () =>
      VISUAL_CONFIG_PROTOCOL_OPTIONS.map((option) => ({
        value: option.value,
        label: t(option.labelKey, { defaultValue: option.defaultLabel }),
      })),
    [t]
  );

  const addRule = () => onChange([...rules, { id: makeClientId(), models: [], params: [] }]);
  const removeRule = (ruleIndex: number) => onChange(rules.filter((_, i) => i !== ruleIndex));

  const updateRule = (ruleIndex: number, patch: Partial<PayloadFilterRule>) =>
    onChange(rules.map((rule, i) => (i === ruleIndex ? { ...rule, ...patch } : rule)));

  const addModel = (ruleIndex: number) => {
    const rule = rules[ruleIndex];
    const nextModel: PayloadModelEntry = { id: makeClientId(), name: '', protocol: undefined };
    updateRule(ruleIndex, { models: [...rule.models, nextModel] });
  };

  const removeModel = (ruleIndex: number, modelIndex: number) => {
    const rule = rules[ruleIndex];
    updateRule(ruleIndex, { models: rule.models.filter((_, i) => i !== modelIndex) });
  };

  const updateModel = (
    ruleIndex: number,
    modelIndex: number,
    patch: Partial<PayloadModelEntry>
  ) => {
    const rule = rules[ruleIndex];
    updateRule(ruleIndex, {
      models: rule.models.map((m, i) => (i === modelIndex ? { ...m, ...patch } : m)),
    });
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {rules.map((rule, ruleIndex) => (
        <div
          key={rule.id}
          style={{
            border: '1px solid var(--border-color)',
            borderRadius: 12,
            padding: 12,
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
          }}
        >
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 12,
              flexWrap: 'wrap',
            }}
          >
            <div style={{ fontWeight: 700, color: 'var(--text-primary)' }}>
              {t('config_management.visual.payload_rules.rule')} {ruleIndex + 1}
            </div>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => removeRule(ruleIndex)}
              disabled={disabled}
            >
              {t('config_management.visual.common.delete')}
            </Button>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)' }}>
              {t('config_management.visual.payload_rules.models')}
            </div>
            {rule.models.map((model, modelIndex) => (
              <div key={model.id} className={styles.payloadFilterModelRow}>
                <input
                  className="input"
                  placeholder={t('config_management.visual.payload_rules.model_name')}
                  aria-label={t('config_management.visual.payload_rules.model_name')}
                  value={model.name}
                  onChange={(e) => updateModel(ruleIndex, modelIndex, { name: e.target.value })}
                  disabled={disabled}
                />
                <Select
                  value={model.protocol ?? ''}
                  options={protocolOptions}
                  disabled={disabled}
                  ariaLabel={t('config_management.visual.payload_rules.provider_type')}
                  onChange={(nextValue) =>
                    updateModel(ruleIndex, modelIndex, {
                      protocol: (nextValue || undefined) as PayloadModelEntry['protocol'],
                    })
                  }
                />
                <Button
                  variant="ghost"
                  size="sm"
                  className={styles.payloadRowActionButton}
                  onClick={() => removeModel(ruleIndex, modelIndex)}
                  disabled={disabled}
                >
                  {t('config_management.visual.common.delete')}
                </Button>
              </div>
            ))}
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => addModel(ruleIndex)}
                disabled={disabled}
              >
                {t('config_management.visual.payload_rules.add_model')}
              </Button>
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)' }}>
              {t('config_management.visual.payload_rules.remove_params')}
            </div>
            <StringListEditor
              value={rule.params}
              disabled={disabled}
              placeholder={t('config_management.visual.payload_rules.json_path_filter')}
              inputAriaLabel={t('config_management.visual.payload_rules.json_path_filter')}
              onChange={(params) => updateRule(ruleIndex, { params })}
            />
          </div>
        </div>
      ))}

      {rules.length === 0 && (
        <div
          style={{
            border: '1px dashed var(--border-color)',
            borderRadius: 12,
            padding: 16,
            color: 'var(--text-secondary)',
            textAlign: 'center',
          }}
        >
          {t('config_management.visual.payload_rules.no_rules')}
        </div>
      )}

      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
        <Button variant="secondary" size="sm" onClick={addRule} disabled={disabled}>
          {t('config_management.visual.payload_rules.add_rule')}
        </Button>
      </div>
    </div>
  );
});
