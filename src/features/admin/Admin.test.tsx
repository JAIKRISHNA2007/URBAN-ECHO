import './messages';
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { describe, it, expect, vi } from 'vitest';
import { createMockApiClient, type ApiClient } from '@/shared/api';
import { ApiContext } from '@/shared/api/api-context';
import { AdminShell } from './Admin';
import { Analytics } from './Analytics';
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
    admin_analytics: (_, request_id) => ({
      ok: true,
      request_id,
      data: {
        total: 3,
        open: 3,
        resolved: 0,
        overdue: 0,
        median_ack_hours: null,
        median_resolution_hours: null,
        by_category: [{ category: 'roads', count: 3 }],
        by_status: [],
        hotspots: [],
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
            <Route index element={<Analytics />} />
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
  it('exposes chart counts as text and explains an invalid reporting window', async () => {
    renderAs('admin', '/admin');
    const counts = await screen.findByRole('list', { name: 'Category' });
    expect(within(counts).getByText(/3/)).toBeVisible();
    const end = screen.getByLabelText('Until (exclusive)');
    fireEvent.change(end, { target: { value: '2000-01-01' } });
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Choose an end date after the start date.',
    );
    fireEvent.change(end, { target: { value: '2040-01-01' } });
    expect(await screen.findByRole('list', { name: 'Category' })).toBeVisible();
  });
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
