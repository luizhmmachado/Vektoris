// Storage that works on the phone and in the browser.
//
// The APK keeps its cache and pairing in AsyncStorage (a native SQLite-backed
// store). A browser has no such module, so the web build uses `localStorage`
// behind the same calls the app already makes: multiGet, setItem and
// multiRemove. Anything stored here stays on this device.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';

const isWeb = Platform.OS === 'web';

function read(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

export async function multiGet(keys: string[]): Promise<[string, string | null][]> {
  if (!isWeb) return [...(await AsyncStorage.multiGet(keys))];
  return keys.map((key) => [key, read(key)]);
}

export async function setItem(key: string, value: string): Promise<void> {
  if (!isWeb) return AsyncStorage.setItem(key, value);
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Quota or private mode: the in-memory state still works for this visit.
  }
}

export async function multiRemove(keys: string[]): Promise<void> {
  if (!isWeb) return AsyncStorage.multiRemove(keys);
  for (const key of keys) {
    try {
      window.localStorage.removeItem(key);
    } catch {
      // Nothing to do: the key was never readable in the first place.
    }
  }
}
