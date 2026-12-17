import React from 'react';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import AdminOperationsDashboard from './AdminOperationsDashboard';

test('shows only permitted live statistics', async () => {
  const old = global.fetch;
  global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ total: 18, approved: 9, approval_unrecorded: 2 }) }));
  try {
    render(<MemoryRouter><AdminOperationsDashboard permissions={['admin:loans:read']} /></MemoryRouter>);
    expect(await screen.findByText('18')).toBeInTheDocument();
    expect(screen.getByText('Marked approved')).toBeInTheDocument();
    expect(screen.queryByText('Portal M-Pesa activity')).not.toBeInTheDocument();
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(global.fetch.mock.calls[0][0]).toContain('/metrics/loans');
  } finally { global.fetch = old; }
});
