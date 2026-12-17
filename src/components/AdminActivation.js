import { readAdminResponse } from './adminResponse';
import React, { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { FaEye, FaEyeSlash, FaLock, FaUserShield } from 'react-icons/fa';
import Alert from './Alert';
import SaccoAuthLayout from './SaccoAuthLayout';

export default function AdminActivation() {
  const navigate = useNavigate();
  const token = useMemo(() => window.location.hash.replace(/^#/, ''), []);
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (event) => {
    event.preventDefault();
    setError('');
    if (!token) return setError('This invitation link is missing its secure token. Open the complete link from your invitation email.');
    if (password.length < 12) return setError('Choose a password with at least 12 characters.');
    if (password !== confirmPassword) return setError('The passwords do not match. Check them and try again.');

    setLoading(true);
    try {
      const response = await fetch('/api/v1/admin/activate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ token, password }),
      });
      const result = await readAdminResponse(response);
      if (!response.ok) throw new Error(result.message || 'We could not activate this invitation.');
      setDone(true);
      window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
    } catch (activationError) {
      setError(activationError.message || 'We could not reach the server. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <SaccoAuthLayout ariaLabel="Set administrator password">
      <div className="sacco-auth-form-heading">
        <p className="sacco-auth-eyebrow">SACCO administration</p>
        <h2 id="admin-activation-heading">Set your staff password</h2>
        <p>This password is separate from your member portal password.</p>
      </div>
      {error && <Alert type="error" title="Invitation needs attention" className="auth-alert">{error}</Alert>}
      {done ? (
        <div className="admin-activation-success" role="status">
          <Alert type="success" title="Staff account activated">Your password is set. You can now sign in to the administration portal.</Alert>
          <button className="sacco-auth-submit" type="button" onClick={() => navigate('/admin', { replace: true })}><FaUserShield aria-hidden="true" />Continue to administrator sign-in</button>
        </div>
      ) : (
        <form className="sacco-auth-form" onSubmit={handleSubmit}>
          <div className="sacco-auth-field">
            <label htmlFor="admin-new-password">New password</label>
            <div className="sacco-auth-input-wrap">
              <FaLock aria-hidden="true" />
              <input id="admin-new-password" type={showPassword ? 'text' : 'password'} autoComplete="new-password" value={password} onChange={(event) => setPassword(event.target.value)} minLength={12} required disabled={loading} />
              <button className="sacco-auth-password-toggle" type="button" aria-label={showPassword ? 'Hide password' : 'Show password'} aria-pressed={showPassword} onClick={() => setShowPassword((visible) => !visible)} disabled={loading}>
                {showPassword ? <FaEyeSlash aria-hidden="true" /> : <FaEye aria-hidden="true" />}
              </button>
            </div>
            <small>Use at least 12 characters.</small>
          </div>
          <div className="sacco-auth-field">
            <label htmlFor="admin-confirm-password">Confirm password</label>
            <div className="sacco-auth-input-wrap">
              <FaLock aria-hidden="true" />
              <input id="admin-confirm-password" type={showPassword ? 'text' : 'password'} autoComplete="new-password" value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} minLength={12} required disabled={loading} />
            </div>
          </div>
          <button className="sacco-auth-submit" type="submit" disabled={loading}>
            {loading ? <><span className="sacco-auth-spinner" aria-hidden="true" />Setting password…</> : <><FaUserShield aria-hidden="true" />Activate staff account</>}
          </button>
        </form>
      )}
      <div className="sacco-auth-links sacco-auth-back-link"><Link to="/admin">Return to administrator sign-in</Link></div>
    </SaccoAuthLayout>
  );
}
