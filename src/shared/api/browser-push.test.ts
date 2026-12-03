import { describe, it, expect, vi } from 'vitest';
import { createPushPreferences } from './browser-push';
import { createMockApiClient } from './client';
describe('browser push preferences', () => {
  const registration = {} as ServiceWorkerRegistration;
  it('keeps denied permission from creating any subscription', async () => {
    const getToken = vi.fn();
    const preferences = createPushPreferences(createMockApiClient(), {
      isSupported: async () => true,
      getToken,
      deleteToken: async () => true,
    });
    expect(
      await preferences.enable(
        registration,
        'public-fixture',
        async () => 'denied',
      ),
    ).toBe('denied');
    expect(getToken).not.toHaveBeenCalled();
  });
  it('passes the existing worker registration and unregisters before device revocation', async () => {
    const calls: string[] = [];
    const client = createMockApiClient({
      push_register: (_, request_id) => ({
        ok: true,
        request_id,
        data: { enabled: true },
      }),
      push_unregister: (_, request_id) => {
        calls.push('unregister');
        return { ok: true, request_id, data: { enabled: false } };
      },
    });
    const getToken = vi.fn(async () => 'fictional-token');
    const preferences = createPushPreferences(client, {
      isSupported: async () => true,
      getToken,
      deleteToken: async () => {
        calls.push('revoke');
        return true;
      },
    });
    expect(
      await preferences.enable(
        registration,
        'public-fixture',
        async () => 'granted',
      ),
    ).toBe('enabled');
    expect(getToken).toHaveBeenCalledWith({
      vapidKey: 'public-fixture',
      serviceWorkerRegistration: registration,
    });
    await preferences.disable('fictional-token');
    expect(calls).toEqual(['unregister', 'revoke']);
  });
});
