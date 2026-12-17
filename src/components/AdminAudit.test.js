import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import AdminAudit from './AdminAudit';

test('audit history loads older pages and prevents going past the last page', async () => {
  global.fetch = jest.fn()
    .mockResolvedValueOnce({ ok: true, json: async () => ({ rows: [{ id: 2, action: 'staff.login.succeeded', actor_name: 'Admin', details: {} }], hasMore: true }) })
    .mockResolvedValueOnce({ ok: true, json: async () => ({ rows: [{ id: 1, action: 'member.register.updated', actor_name: 'Admin', details: {} }], hasMore: false }) });
  render(<AdminAudit />);
  expect(await screen.findByText('Staff Login Succeeded')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Next' }));
  expect(await screen.findByText('Member Register Updated')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled();
  expect(global.fetch.mock.calls[1][0]).toContain('page=2');
});
