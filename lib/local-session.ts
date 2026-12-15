import AsyncStorage from "@react-native-async-storage/async-storage";

export const USER_STORAGE_KEY = "sultan_current_user";
export const SESSION_STORAGE_KEY = "sultan_session_id";

type StoredLocalUser = {
  id?: number | string | null;
  isActive?: number | boolean | null;
  sessionId?: string | null;
};

function isSessionToken(value: unknown): value is string {
  // Shape checking is not authentication: the server verifies the signature,
  // expiration and current DB account. Never derive a token from user.id.
  return typeof value === "string" && value.length <= 4096 &&
    /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(value);
}

/** Old numeric sessions require a fresh password login; profiles are not keys. */
export async function getLocalSessionId(): Promise<string | null> {
  const storedSession = await AsyncStorage.getItem(SESSION_STORAGE_KEY);
  if (isSessionToken(storedSession)) return storedSession;
  if (storedSession !== null) await AsyncStorage.multiRemove([SESSION_STORAGE_KEY]);
  return null;
}

/** Accept auth.login's sessionId explicitly or as a property on the user. */
export async function persistLocalSessionForUser(
  user: StoredLocalUser | null | undefined,
  sessionId?: string | null,
): Promise<string | null> {
  const userId = Number(user?.id);
  const isExplicitlyInactive = user?.isActive === 0 || user?.isActive === false;
  const token = sessionId ?? user?.sessionId;
  if (isExplicitlyInactive || !Number.isSafeInteger(userId) || userId <= 0 || !isSessionToken(token)) {
    await AsyncStorage.multiRemove([SESSION_STORAGE_KEY]);
    return null;
  }
  await AsyncStorage.setItem(SESSION_STORAGE_KEY, token);
  return token;
}

export async function clearLocalSession(): Promise<void> {
  await AsyncStorage.multiRemove([USER_STORAGE_KEY, SESSION_STORAGE_KEY]);
}
