import React, { createContext, useContext, useState, useEffect } from "react";
import { getApiBaseUrl } from "@/constants/oauth";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { readApiJson } from "@/lib/api-response";
import {
  clearLocalSession,
  getLocalSessionId,
  persistLocalSessionForUser,
  USER_STORAGE_KEY,
} from "@/lib/local-session";

export interface User {
  id: number;
  name: string;
  username: string;
  email: string;
  phone?: string | null;
  position?: string | null;
  department?: string | null;
  role: "user" | "admin" | "manager" | "supervisor";
  isActive: number;
  allowedSections?: string[] | null;
  toolPermissions?: Record<string, boolean> | null;
  createdAt?: string | null;
}

interface AuthContextType {
  user: User | null;
  isLoading: boolean;
  isSignedIn: boolean;
  login: (username: string, password: string) => Promise<void>;
  register: (name: string, username: string, email: string, phone: string, position: string, department: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  signUp: (name: string, username: string, email: string, phone: string, position: string, department: string, password: string) => Promise<void>;
  updateProfile: (data: { name?: string; username?: string; phone?: string; position?: string }) => Promise<void>;
  refreshUser: () => Promise<void>;
  error: string | null;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

async function apiCall(endpoint: string, body: any, method: "query" | "mutation" = "mutation") {
  const baseUrl = getApiBaseUrl();
  const sessionId = await getLocalSessionId();
  
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (sessionId) {
    headers["x-session-id"] = sessionId;
  }

  let url = `${baseUrl}/api/trpc/${endpoint}`;
  let options: RequestInit;

  if (method === "query") {
    // For superjson queries, wrap input in {json: ...}
    if (body !== undefined) {
      const input = encodeURIComponent(JSON.stringify({ json: body }));
      url += `?input=${input}`;
    }
    options = { method: "GET", headers };
  } else {
    // For superjson mutations, wrap body in {json: ...}
    options = {
      method: "POST",
      headers,
      body: JSON.stringify({ json: body }),
    };
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 12000);
  let response: Response;
  let data: any;
  try {
    // Web serves the app and API from different subdomains. Keep the cookie
    // issued by auth.login; x-session-id remains the mobile fallback.
    try {
      response = await fetch(url, { ...options, credentials: "include", signal: controller.signal });
    } catch {
      if (controller.signal.aborted) throw new Error("انتهت مهلة الاتصال بالخادم. تحقق من الاتصال بالإنترنت وحاول مرة أخرى.");
      throw new Error("تعذر الاتصال بالخادم. حاول مرة أخرى.");
    }
    data = await readApiJson(response);
  } catch (requestError) {
    if (controller.signal.aborted) {
      throw new Error("انتهت مهلة الاتصال بالخادم. تحقق من الاتصال بالإنترنت وحاول مرة أخرى.");
    }
    throw requestError;
  } finally {
    clearTimeout(timeoutId);
  }

  if (data.error) {
    const rawMessage = data.error?.json?.message || data.error?.message || "حدث خطأ";
    const hasSensitiveDatabaseDetails = /failed query|insert into|select .* from|update .* set|delete from|mysql|sql/i.test(rawMessage);
    const errMsg = hasSensitiveDatabaseDetails
      ? "تعذر تنفيذ العملية حالياً. يرجى المحاولة مرة أخرى أو التواصل مع المدير."
      : rawMessage;
    throw new Error(errMsg);
  }
  
  // superjson wraps response in {result: {data: {json: ...}}}
  const rpcData = data.result?.data;
  if (!rpcData || typeof rpcData !== "object" || !("json" in rpcData)) throw new Error("استجابة غير مكتملة من الخادم. حاول مجددًا.");
  return rpcData.json;
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Incremented whenever the local session is replaced or cleared. A delayed
  // auth.me response from an earlier session must never restore a logged-out
  // account, especially on the web where requests can complete out of order.
  const sessionGeneration = React.useRef(0);

  useEffect(() => {
    bootstrapAsync();
  }, []);

  const bootstrapAsync = async () => {
    const generationAtRequest = sessionGeneration.current;
    try {
      const sessionId = await getLocalSessionId();
      if (generationAtRequest !== sessionGeneration.current) return;
      if (!sessionId) {
        // Old cached profiles/numeric ids cannot authenticate an employee.
        await clearLocalSession();
        return;
      }
      const result = await apiCall("auth.me", undefined, "query");
      if (generationAtRequest !== sessionGeneration.current) return;
      if (result) {
        await AsyncStorage.setItem(USER_STORAGE_KEY, JSON.stringify(result));
        if (generationAtRequest === sessionGeneration.current) setUser(result);
      } else {
        await clearLocalSession();
      }
    } catch {
      // Do not treat an unverifiable cached profile as a signed-in session.
      console.warn("Unable to verify the saved employee session.");
    } finally {
      if (generationAtRequest === sessionGeneration.current) setIsLoading(false);
    }
  };

  const login = async (username: string, password: string) => {
    const generationAtRequest = ++sessionGeneration.current;
    // Global loading guards only bootstrap. The form owns submission loading;
    // unmounting it here would discard credentials and the server error.
    setError(null);
    try {
      const result = await apiCall("auth.login", { username, password });
      if (generationAtRequest !== sessionGeneration.current) return;
      if (!result?.user || !result?.sessionId) {
        throw new Error("تعذر إنشاء جلسة آمنة. يرجى تسجيل الدخول مجدداً.");
      }
      const sessionId = await persistLocalSessionForUser(result.user, result.sessionId);
      if (generationAtRequest !== sessionGeneration.current) return;
      if (!sessionId) throw new Error("تعذر إنشاء جلسة آمنة. يرجى تسجيل الدخول مجدداً.");
      await AsyncStorage.setItem(USER_STORAGE_KEY, JSON.stringify(result.user));
      if (generationAtRequest === sessionGeneration.current) setUser(result.user);
    } catch (err) {
      const message = err instanceof Error ? err.message : "فشل تسجيل الدخول";
      if (generationAtRequest === sessionGeneration.current) setError(message);
      throw err;
    } finally {
      if (generationAtRequest === sessionGeneration.current) setIsLoading(false);
    }
  };

  const register = async (
    name: string,
    username: string,
    email: string,
    phone: string,
    position: string,
    department: string,
    password: string
  ) => {
    // Keep the registration form mounted while its own submit state is pending.
    setError(null);
    try {
      await apiCall("auth.register", { name, username, email, phone, position, department, password });
      // لا يتم تسجيل الدخول تلقائياً - الحساب يحتاج تفعيل من الأدمن
    } catch (err) {
      const message = err instanceof Error ? err.message : "فشل التسجيل";
      setError(message);
      throw err;
    } finally {
      setIsLoading(false);
    }
  };

  const signUp = register;

  const logout = async () => {
    setIsLoading(true);
    setError(null);
    // Invalidate already running refreshUser calls before clearing state.
    sessionGeneration.current += 1;
    setUser(null);
    try {
      // This also expires the HTTP-only session cookie used by the web app.
      // The local cleanup in finally remains authoritative for mobile and for
      // offline/logout requests whose server call cannot complete.
      await apiCall("auth.logout", undefined);
    } catch (err) {
      // Logging out locally must still succeed when the server is unreachable.
      console.warn("Server session could not be cleared during logout.");
    } finally {
      await clearLocalSession();
      setIsLoading(false);
    }
  };

  const updateProfile = async (data: { name?: string; username?: string; phone?: string; position?: string }) => {
    // For now, update locally
    if (user) {
      const updated = { ...user, ...data };
      setUser(updated);
      await AsyncStorage.setItem(USER_STORAGE_KEY, JSON.stringify(updated));
    }
  };

  const refreshUser = async () => {
    const generationAtRequest = sessionGeneration.current;
    try {
      const sessionId = await getLocalSessionId();
      if (generationAtRequest !== sessionGeneration.current) return;
      if (!sessionId) {
        setUser(null);
        await clearLocalSession();
        return;
      }
      const result = await apiCall("auth.me", undefined, "query");
      if (result && generationAtRequest === sessionGeneration.current) {
        await AsyncStorage.setItem(USER_STORAGE_KEY, JSON.stringify(result));
        if (generationAtRequest === sessionGeneration.current) setUser(result);
      } else if (generationAtRequest === sessionGeneration.current) {
        setUser(null);
        await clearLocalSession();
      }
    } catch {
      if (generationAtRequest !== sessionGeneration.current) return;
      // A transient network failure may retain the already verified current
      // user, but must never restore an account from an untrusted profile.
    }
  };

  const value: AuthContextType = {
    user,
    isLoading,
    isSignedIn: !!user,
    login,
    register,
    logout,
    signUp,
    updateProfile,
    refreshUser,
    error,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error("useAuth يجب أن يكون مستخدماً داخل AuthProvider");
  }
  return context;
}
