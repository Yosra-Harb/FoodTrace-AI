import React, { createContext, useContext, useEffect } from 'react';
import type { Language } from '../types';

interface I18nContextValue {
  language: Language;
  isRtl: boolean;
  t: (ar: string, en: string) => string;
}

const I18nContext = createContext<I18nContextValue>({
  language: 'ar',
  isRtl: true,
  t: (ar) => ar,
});

export const I18nProvider: React.FC<{
  language: Language;
  children: React.ReactNode;
}> = ({ language, children }) => {
  const isRtl = language === 'ar';

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.lang = language;
      document.documentElement.dir = isRtl ? 'rtl' : 'ltr';
    }
  }, [language, isRtl]);

  const t = (ar: string, en: string) => (language === 'ar' ? ar : en);

  return (
    <I18nContext.Provider value={{ language, isRtl, t }}>
      {children}
    </I18nContext.Provider>
  );
};

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}
