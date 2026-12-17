import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import AdminLogin from './AdminLogin';
import AdminForgotPassword from './AdminForgotPassword';

afterEach(() => { jest.restoreAllMocks(); localStorage.clear(); });

test('administrator sign-in asks for a code before saving a session', async () => {
  global.fetch = jest.fn().mockResolvedValueOnce({ ok: true, json: async () => ({ challengeId: 'challenge' }) });
  render(<MemoryRouter><AdminLogin /></MemoryRouter>);
  fireEvent.change(screen.getByLabelText('Staff email'), { target: { value: 'admin@example.com' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'password' } });
  fireEvent.click(screen.getByRole('button', { name: 'Sign in to administration' }));
  expect(await screen.findByLabelText('Verification code')).toBeInTheDocument();
  expect(localStorage.getItem('proxyAuthToken')).toBeNull();
});

test('password recovery asks for the code and new password after requesting it', async () => {
  global.fetch = jest.fn().mockResolvedValueOnce({ ok: true, json: async () => ({ challengeId: 'challenge' }) });
  render(<MemoryRouter><AdminForgotPassword /></MemoryRouter>);
  fireEvent.change(screen.getByLabelText('Staff email'), { target: { value: 'admin@example.com' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send verification code' }));
  await waitFor(() => expect(screen.getByLabelText('Verification code')).toBeInTheDocument());
  expect(screen.getByLabelText('New password')).toBeInTheDocument();
});
