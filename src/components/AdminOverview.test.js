import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import AdminOverview from './AdminOverview';

const data = { asOf: '2026-12-15T09:00:00Z', totals: { shareholderAccounts: 100, portalAccounts: 45, notRegistered: 55, registrationRate: 45 }, accountStatuses: [{ status: 'Active', accounts: 80 }, { status: 'Other', accounts: 20 }] };
afterEach(() => { jest.restoreAllMocks(); localStorage.clear(); });

test('shows current register figures and links relevant to the staff role', async () => {
  global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => data });
  render(<MemoryRouter><AdminOverview permissions={['admin:members:read']} /></MemoryRouter>);
  expect(await screen.findByRole('heading', { name: 'Registration overview' })).toBeInTheDocument();
  expect(screen.getByRole('img', { name: '45% of register accounts have a portal login' })).toBeInTheDocument();
  expect(screen.getByRole('link', { name: /Member register/ })).toHaveAttribute('href', '/admin/members');
  expect(screen.queryByRole('link', { name: /Audit history/ })).not.toBeInTheDocument();
  expect(screen.getByText('Includes open and closed accounts')).toBeInTheDocument();
});

test('keeps the last successful figures and warns when refresh fails', async () => {
  global.fetch = jest.fn().mockResolvedValueOnce({ ok: true, json: async () => data }).mockRejectedValueOnce(new Error('Connection lost'));
  render(<MemoryRouter><AdminOverview permissions={[]} /></MemoryRouter>);
  await screen.findByRole('heading', { name: 'Registration overview' });
  fireEvent.click(screen.getByRole('button', { name: 'Refresh overview' }));
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('last successful refresh'));
  expect(screen.getByRole('img', { name: '45% of register accounts have a portal login' })).toBeInTheDocument();
});
