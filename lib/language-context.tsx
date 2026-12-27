import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Platform } from "react-native";
import { type Language, type TranslationKeys, getTranslation, isRTL } from "./i18n";
import { applyWebLanguagePresentation } from "./i18n/web-presentation";
import { setDisplayLanguage, setDisplayTransport, type TranslationReply } from "./i18n/display-store";
import { getApiBaseUrl } from "@/constants/oauth";
import { getLocalSessionId } from "./local-session";
import { readApiJson } from "./api-response";

interface LanguageContextType {
  language: Language;
  isRtl: boolean;
  t: (key: TranslationKeys) => string;
  setLanguage: (lang: Language) => Promise<void>;
  toggleLanguage: () => Promise<void>;
}
const LanguageContext = createContext<LanguageContextType | undefined>(undefined);
const LANGUAGE_KEY = "app_language";

async function translateDisplayBatch(texts: string[]): Promise<TranslationReply> {
  const session = await getLocalSessionId();
  if (!session) return { translations: [], unavailable: true };
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 25000);
  try {
    const response = await fetch(`${getApiBaseUrl()}/api/trpc/displayTranslation.translate`, {
      method: "POST", credentials: "include",
      headers: { "Content-Type": "application/json", "x-session-id": session },
      body: JSON.stringify({ json: { texts, target: "en" } }), signal: controller.signal,
    });
    const result = await readApiJson(response);
    if (session !== await getLocalSessionId()) throw new Error("Display account changed");
    if (!response.ok || result.error) return { translations: [], unavailable: true };
    const reply = result.result?.data?.json;
    if (!reply || !Array.isArray(reply.translations)) return { translations: [], unavailable: true };
    return reply as TranslationReply;
  } finally { clearTimeout(timeout); }
}

export function LanguageProvider({ children }: { children: React.ReactNode }) {
  const [language, setLanguageState] = useState<Language>("ar");
  const manuallySelected = useRef(false);
  useEffect(() => {
    let current = true;
    AsyncStorage.getItem(LANGUAGE_KEY).then(saved => {
      if (current && !manuallySelected.current && (saved === "ar" || saved === "en")) { setDisplayLanguage(saved); setLanguageState(saved); }
    }).catch(() => {});
    setDisplayTransport(translateDisplayBatch);
    return () => { current = false; setDisplayTransport(undefined); };
  }, []);
  useEffect(() => {
    if (Platform.OS === "web" && typeof document !== "undefined") return applyWebLanguagePresentation(language);
  }, [language]);
  const setLanguage = useCallback(async (lang: Language) => {
    // Change presentation before storage I/O: a failed preference write never blocks switching.
    manuallySelected.current = true;
    setDisplayLanguage(lang);
    setLanguageState(lang);
    try { await AsyncStorage.setItem(LANGUAGE_KEY, lang); } catch {}
  }, []);
  const toggleLanguage = useCallback(async () => { await setLanguage(language === "ar" ? "en" : "ar"); }, [language, setLanguage]);
  const t = useCallback((key: TranslationKeys) => getTranslation(language, key), [language]);
  return <LanguageContext.Provider value={{ language, isRtl: isRTL(language), t, setLanguage, toggleLanguage }}>{children}</LanguageContext.Provider>;
}
export function useLanguage() {
  const context = useContext(LanguageContext);
  if (!context) throw new Error("useLanguage must be used within a LanguageProvider");
  return context;
}
