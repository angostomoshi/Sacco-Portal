import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import App from './App';

test('signed-out members see sign-in fields without payment actions', () => {
  localStorage.clear();
  render(<MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}><App /></MemoryRouter>);
  expect(screen.getByRole('heading', { name: 'Sign in to your account' })).toBeInTheDocument();
  expect(screen.getByPlaceholderText('Enter your member number')).toBeInTheDocument();
  expect(screen.getByPlaceholderText('Enter your password')).toHaveAttribute('type', 'password');
  expect(screen.getByRole('button', { name: 'Sign In' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Show password' }));
  expect(screen.getByPlaceholderText('Enter your password')).toHaveAttribute('type', 'text');
  expect(screen.getByRole('button', { name: 'Hide password' })).toHaveAttribute('aria-pressed', 'true');
  expect(screen.queryByRole('button', { name: 'Deposit via M-Pesa' })).not.toBeInTheDocument();
});

test('the short admin URL opens the separate staff email sign-in', () => {
  localStorage.clear();
  render(<MemoryRouter initialEntries={['/admin']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}><App /></MemoryRouter>);
  expect(screen.getByRole('heading', { name: 'Administrator sign-in' })).toBeInTheDocument();
  expect(screen.getByLabelText('Staff email')).toHaveAttribute('type', 'email');
  expect(screen.getByLabelText('Password')).toHaveAttribute('type', 'password');
  expect(screen.getByRole('button', { name: 'Sign in to administration' })).toBeInTheDocument();
});

test('the invitation activation URL opens staff password setup', () => {
  localStorage.clear();
  window.history.pushState({}, '', '/admin/activate#0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef');
  render(<MemoryRouter initialEntries={['/admin/activate']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}><App /></MemoryRouter>);
  expect(screen.getByRole('heading', { name: 'Set your staff password' })).toBeInTheDocument();
  expect(screen.getByLabelText('New password')).toHaveAttribute('type', 'password');
  expect(screen.getByLabelText('Confirm password')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Activate staff account' })).toBeInTheDocument();
});

test('staff administration opens in its own workspace instead of the member portal shell', async () => {
  localStorage.clear();
  localStorage.setItem('isAuthenticated', 'true');
  localStorage.setItem('portalRole', 'ADMIN');
  localStorage.setItem('principalType', 'staff');
  localStorage.setItem('proxyAuthToken', 'test-staff-token');
  localStorage.setItem('userData', JSON.stringify({ name: 'Test Administrator' }));
  const previousFetch = global.fetch;
  global.fetch = jest.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ name: 'Test Administrator', role: 'ADMIN', permissions: ['admin:overview:read', 'admin:members:read', 'admin:audit:read', 'admin:roles:manage'], asOf: new Date().toISOString(), totals: { shareholderAccounts: 12, portalAccounts: 8, notRegistered: 4, registrationRate: 66.7 }, accountStatuses: [{ status: 'Alive', accounts: 12 }] }),
  });
  try {
    render(<MemoryRouter initialEntries={['/admin/overview']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}><App /></MemoryRouter>);
    await waitFor(() => expect(screen.getByRole('heading', { name: 'SACCO overview' })).toBeInTheDocument());
    expect(screen.getByRole('navigation', { name: 'Administration pages' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Member register/ })).toBeInTheDocument();
    expect(screen.queryByText('Member Portal')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Member Profile' })).not.toBeInTheDocument();
  } finally {
    global.fetch = previousFetch;
  }
});

test('account creation and password recovery use the shared member auth flow', () => {
  localStorage.clear();
  render(<MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}><App /></MemoryRouter>);

  fireEvent.click(screen.getByRole('button', { name: 'Create an account' }));
  expect(screen.getByRole('heading', { name: 'Create an account' })).toBeInTheDocument();
  expect(screen.getByLabelText('Mobile number')).toBeInTheDocument();
  expect(screen.getByLabelText('Email address')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Send verification code' })).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Back to sign-in' }));
  fireEvent.click(screen.getByRole('button', { name: 'Forgot password?' }));
  expect(screen.getByRole('heading', { name: 'Forgot your password?' })).toBeInTheDocument();
  expect(screen.getByLabelText('Verification code')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Send verification code' })).toBeInTheDocument();
});
