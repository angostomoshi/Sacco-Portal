import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import AdminMemberEditor from './AdminMemberEditor';

test('sends only edited register fields after explicit confirmation', async () => {
  const oldFetch = global.fetch;
  const onSaved = jest.fn();
  global.fetch = jest.fn()
    .mockResolvedValueOnce({ ok: true, json: async () => ({ member: { member_no: 'MS999', name: 'Test member', postal_address: '123', street: 'Main', locality: 'Town', closed: false, version: '42' } }) })
    .mockResolvedValueOnce({ ok: true, json: async () => ({ message: 'Saved' }) });
  try {
    render(<AdminMemberEditor memberNo="MS999" onClose={() => {}} onSaved={onSaved} />);
    const postal = await screen.findByLabelText('Postal address');
    fireEvent.change(postal, { target: { value: '456' } });
    fireEvent.change(screen.getByLabelText('Reason for change'), { target: { value: 'Verified with office' } });
    fireEvent.change(screen.getByLabelText('Your staff password'), { target: { value: 'staff password' } });
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled();
    fireEvent.click(screen.getByLabelText('I have checked the member number and the changes above.'));
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('Saved'));
    const payload = JSON.parse(global.fetch.mock.calls[1][1].body);
    expect(payload.changes).toEqual({ postal_address: '456' });
    expect(payload.version).toBe('42');
  } finally { global.fetch = oldFetch; }
});

test('loads the registered contacts and warns when they are edited', async () => {
  const oldFetch = global.fetch;
  global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ member: { member_no: 'MS999', name: 'Member', email_add: 'old@example.com', tel1: '0712345678', postal_code: '00100', closed: false, version: '42' } }) });
  try {
    render(<AdminMemberEditor memberNo="MS999" onClose={() => {}} onSaved={() => {}} />);
    const email = await screen.findByLabelText('Register email');
    expect(email).toHaveValue('old@example.com');
    expect(screen.getByLabelText('Primary phone')).toHaveValue('0712345678');
    expect(screen.getByLabelText('Postal code')).toHaveValue('00100');
    fireEvent.change(email, { target: { value: 'new@example.com' } });
    expect(screen.getByText(/Existing portal profile contacts are stored separately/)).toBeInTheDocument();
  } finally { global.fetch = oldFetch; }
});
