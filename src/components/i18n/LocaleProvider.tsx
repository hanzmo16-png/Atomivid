"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import type { AppLocale } from "@/lib/i18n";
import { getMessages, type AppMessages } from "@/lib/i18n/messages";

type LocaleContextValue = {
  locale: AppLocale;
  setLocale: (next: AppLocale) => void;
  t: AppMessages;
};

const LocaleContext = createContext<LocaleContextValue | null>(null);

export function LocaleProvider({
  initialLocale,
  children,
}: {
  initialLocale: AppLocale;
  children: ReactNode;
}) {
  const [locale, setLocale] = useState<AppLocale>(initialLocale);
  return (
    <LocaleContext.Provider value={{ locale, setLocale, t: getMessages(locale) }}>
      {children}
    </LocaleContext.Provider>
  );
}

export function useAppLocale(): LocaleContextValue {
  const ctx = useContext(LocaleContext);
  if (!ctx) {
    return { locale: "es", setLocale: () => {}, t: getMessages("es") };
  }
  return ctx;
}
