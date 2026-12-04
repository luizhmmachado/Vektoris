import { requireOptionalNativeModule } from 'expo-modules-core';

type VektorisNotificationsNative = {
  start(wsUrl: string, workspaceName: string): Promise<void>;
  stop(): Promise<void>;
  setAppVisible(visible: boolean): void;
};

const native = requireOptionalNativeModule<VektorisNotificationsNative>('VektorisNotifications');

export const notificationsAvailable = native !== null;

export async function startNotificationService(
  wsUrl: string,
  workspaceName: string,
): Promise<boolean> {
  if (!native) return false;
  await native.start(wsUrl, workspaceName);
  return true;
}

export async function stopNotificationService(): Promise<void> {
  if (!native) return;
  await native.stop();
}

export function setAppVisible(visible: boolean): void {
  native?.setAppVisible(visible);
}
