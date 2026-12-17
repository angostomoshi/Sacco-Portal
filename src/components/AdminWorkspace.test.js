import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import AdminWorkspace from './AdminWorkspace';

test('navigation and pages use permissions returned by the server', async () => {
  const oldFetch = global.fetch;
  localStorage.setItem('portalRole', 'ADMIN');
  localStorage.setItem('proxyAuthToken', 'test-token');
  global.fetch = jest.fn(async (url) => ({ ok: true, json: async () => url.endsWith('/context')
    ? { name: 'Test auditor', role: 'AUDITOR', permissions: ['admin:overview:read', 'admin:audit:read'] }
    : { asOf: '2026-12-15T00:00:00Z', totals: { shareholderAccounts: 0, portalAccounts: 0, notRegistered: 0, registrationRate: 0 }, accountStatuses: [] } }));
  try {
    render(<MemoryRouter initialEntries={['/admin/staff']}><AdminWorkspace onLogout={() => {}} /></MemoryRouter>);
    expect(await screen.findByRole('heading', { name: 'Access restricted' })).toBeInTheDocument();
    const nav = screen.getByRole('navigation', { name: 'Administration pages' });
    expect(nav).toHaveTextContent('Audit history');
    expect(nav).not.toHaveTextContent('Staff and roles');
    expect(nav).not.toHaveTextContent('Member register');
    await waitFor(() => expect(localStorage.getItem('portalRole')).toBe('AUDITOR'));
  } finally { global.fetch = oldFetch; localStorage.clear(); }
});

test('administrator viewport styling is removed when leaving administration', () => {
  const oldFetch = global.fetch;
  global.fetch = jest.fn(() => new Promise(() => {}));
  const view = render(<MemoryRouter initialEntries={['/admin/overview']}><AdminWorkspace onLogout={() => {}} /></MemoryRouter>);
  try {
    expect(document.body).toHaveClass('sacco-admin-mode');
    view.unmount();
    expect(document.body).not.toHaveClass('sacco-admin-mode');
  } finally { view.unmount(); global.fetch = oldFetch; }
});
