import type { ApiClient } from './client';

// Pass the Firebase modular SDK bound to the existing messaging instance.
// The citizen PWA owns permission prompts, its worker registration and sign-out.
export interface MessagingDevice {
  isSupported(): Promise<boolean>;
  getToken(options: {
    vapidKey: string;
    serviceWorkerRegistration: ServiceWorkerRegistration;
  }): Promise<string>;
  deleteToken(): Promise<boolean>;
}
export function createPushPreferences(api: ApiClient, device: MessagingDevice) {
  return {
    async enable(
      registration: ServiceWorkerRegistration,
      vapidKey: string,
      requestPermission: () => Promise<NotificationPermission>,
    ) {
      if (!(await device.isSupported())) return 'unsupported';
      if ((await requestPermission()) !== 'granted') return 'denied';
      const token = await device.getToken({
        vapidKey,
        serviceWorkerRegistration: registration,
      });
      const registered = await api.invoke('push_register', {
        token_or_fid: token,
      });
      if (!registered.ok) {
        await device.deleteToken();
        throw new Error('push_registration_failed');
      }
      return 'enabled';
    },
    // Call before logout with an existing token from the SDK. Do not generate a
    // replacement token just to unsubscribe. Attempt provider revocation even if the application request fails.
    async disable(existingToken: string) {
      const result = await api
        .invoke('push_unregister', { token_or_fid: existingToken })
        .catch(() => null);
      if (!(await device.deleteToken()))
        throw new Error('push_device_revocation_failed');
      if (!result?.ok) throw new Error('push_unregister_failed');
    },
  };
}
