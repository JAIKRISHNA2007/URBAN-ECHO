import './messages';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { describe, it, expect, vi } from 'vitest';
import { createMockApiClient, type ApiClient } from '@/shared/api';
import { ApiContext } from '@/shared/api/api-context';
import { AdminShell } from './Admin';
import { Issues } from './Issues';
import { Management } from './Management';
const id = '11111111-1111-4111-8111-111111111111';
function renderAs(role: 'resident' | 'staff' | 'admin', path: string) {
  const inspect = vi.fn();
  const api: ApiClient = createMockApiClient({
    me: (_, request_id) => ({
      ok: true,
      request_id,
      data: {
        user_id: id,
        display_name: 'Test',
        role,
        village_id: id,
        village_name: 'Fictional A',
        language: 'en',
      },
    }),
    admin_issues: (payload, request_id) => {
      inspect(payload);
      return { ok: true, request_id, data: { items: [], next_cursor: null } };
    },
  });
  api.observeSession = (listener) => {
    listener(id);
    return () => {};
  };
  render(
    <ApiContext.Provider value={api}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/admin" element={<AdminShell />}>
            <Route path="issues" element={<Issues />} />
            <Route path="staff" element={<Management />} />
          </Route>
          <Route path="/403" element={<p>Denied</p>} />
        </Routes>
      </MemoryRouter>
    </ApiContext.Provider>,
  );
  return inspect;
}
describe('village administration', () => {
  it('denies residents before requesting the queue', async () => {
    const calls = renderAs('resident', '/admin/issues');
    expect(await screen.findByText('Denied')).toBeVisible();
    expect(calls).not.toHaveBeenCalled();
  });
  it('restricts member management to administrators', async () => {
    renderAs('staff', '/admin/staff');
    expect(await screen.findByText('Denied')).toBeVisible();
  });
  it('requests the selected filter and displays an honest empty state', async () => {
    const calls = renderAs('staff', '/admin/issues');
    expect(await screen.findByText('No matching records')).toBeVisible();
    expect(
      screen.getByRole('link', { name: 'Complaints', current: 'page' }),
    ).toBeVisible();
    await userEvent.selectOptions(screen.getByLabelText('Category'), 'roads');
    await waitFor(() =>
      expect(calls).toHaveBeenCalledWith(
        expect.objectContaining({ category: 'roads' }),
      ),
    );
  });
});
