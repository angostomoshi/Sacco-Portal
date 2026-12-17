import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import AdminOperations from './AdminOperations';

test('payment page distinguishes provider status from ledger posting and searches', async () => {
  global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ rows: [{ id: 1, member_no: 'MS1', amount: 100, status: 'success', ledger_posted: false }], hasMore: false }) });
  render(<AdminOperations kind="payments" />);
  expect(await screen.findByText('success')).toBeInTheDocument();
  expect(screen.getByText('Posted to ledger')).toBeInTheDocument();
  expect(screen.getByText('No')).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Search member, account or M-Pesa receipt'), { target: { value: 'MS1' } });
  fireEvent.click(screen.getByRole('button', { name: 'Search' }));
  expect(await screen.findByText('MS1')).toBeInTheDocument();
});
