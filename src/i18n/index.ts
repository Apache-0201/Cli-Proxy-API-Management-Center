/**
 * i18next 国际化配置
 */

import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import zhCN from './locales/zh-CN.json';
import en from './locales/en.json';
import zhCNLocal from './locales/zh-CN-local.json';
import enLocal from './locales/en-local.json';
import { getInitialLanguage } from '@/utils/language';

type LocaleObject = Record<string, unknown>;

const isPlainLocaleObject = (value: unknown): value is LocaleObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const mergeLocale = (base: LocaleObject, overrides: LocaleObject): LocaleObject => {
  const merged: LocaleObject = { ...base };

  for (const [key, overrideValue] of Object.entries(overrides)) {
    const baseValue = merged[key];

    if (isPlainLocaleObject(baseValue) && isPlainLocaleObject(overrideValue)) {
      merged[key] = mergeLocale(baseValue, overrideValue);
      continue;
    }

    merged[key] = overrideValue;
  }

  return merged;
};

i18n.use(initReactI18next).init({
  resources: {
    'zh-CN': { translation: mergeLocale(zhCN, zhCNLocal) },
    en: { translation: mergeLocale(en, enLocal) }
  },
  lng: getInitialLanguage(),
  fallbackLng: 'zh-CN',
  interpolation: {
    escapeValue: false // React 已经转义
  },
  react: {
    useSuspense: false
  }
});

export default i18n;
