import {
  isPermissionGranted,
  requestPermission,
  sendNotification,
} from '@tauri-apps/plugin-notification';
import type { ChatMessage } from './types';

let cachedPermission: boolean | null = null;

/** Assistant messages that contain tool calls are intermediate steps, not the final answer. */
export function isFinalAssistantMessage(message: ChatMessage): boolean {
  if (message.role !== 'assistant') return false;
  if (Array.isArray(message.toolCalls) && message.toolCalls.length > 0) return false;
  return Boolean(message.content?.trim());
}

export function notificationPreview(content: string, maximum = 180): string {
  const plain = content
    .replace(/```[\s\S]*?```/g, ' [código] ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[#>*_`~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return plain.length <= maximum ? plain : `${plain.slice(0, maximum - 1).trimEnd()}…`;
}

export async function ensureNotificationPermission(): Promise<boolean> {
  if (typeof window === 'undefined' || !('__TAURI_INTERNALS__' in window)) return false;
  if (cachedPermission !== null) return cachedPermission;
  try {
    cachedPermission = await isPermissionGranted();
    if (!cachedPermission) {
      cachedPermission = (await requestPermission()) === 'granted';
    }
  } catch {
    cachedPermission = false;
  }
  return cachedPermission;
}

export async function notifyAssistantComplete(
  message: ChatMessage,
  providerName?: string,
): Promise<boolean> {
  if (!isFinalAssistantMessage(message) || !(await ensureNotificationPermission())) return false;
  const label = providerName?.trim() || message.providerId || 'Vektoris';
  try {
    sendNotification({
      title: `IA concluiu · ${label}`,
      body: notificationPreview(message.content ?? ''),
    });
    return true;
  } catch {
    return false;
  }
}
