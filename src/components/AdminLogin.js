import { readAdminResponse } from './adminResponse';
import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { FaEnvelope, FaEye, FaEyeSlash, FaLock, FaUserShield } from 'react-icons/fa';
import Alert from './Alert';
import SaccoAuthLayout from './SaccoAuthLayout';

export default function AdminLogin({ onAuthenticated }) {
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [challengeId, setChallengeId] = useState('');
  const [otp, setOtp] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (event) => {
    event.preventDefault();
    setError('');
    if (!challengeId && (!email.trim() || !password)) {
      setError('Enter your staff email and password to continue.');
      return;
    }

    setLoading(true);
    try {
      const response = await fetch(challengeId ? '/api/v1/admin/authenticate/verify' : '/api/v1/admin/authenticate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        credentials: 'include',
        body: JSON.stringify(challengeId ? { challengeId, otp } : { email: email.trim(), password }),
      });
      const result = await readAdminResponse(response);
      if (!response.ok) throw new Error(result.message || 'Administrator sign-in failed. Check your details or contact your SACCO administrator.');

      if (!challengeId) { setChallengeId(result.challengeId); setPassword(''); return; }
      if (!result.proxyToken) throw new Error('Sign-in could not be verified. Please try again.');
      const role = String(result.role || 'USER').trim().toUpperCase().replace(/[ -]+/g, '_');
      [
        'authToken', 'memberData', 'memberProfile', 'savingsTransactions', 'shareTransactions',
        'dividendTransactions', 'guarantorTransactions', 'withdrawableData', 'dashboardMetrics',
      ].forEach((key) => localStorage.removeItem(key));
      localStorage.setItem('isAuthenticated', 'true');
      localStorage.setItem('loginTimestamp', String(Date.now()));
      localStorage.setItem('memberNumber', result.memberNo);
      localStorage.setItem('accountNo', result.memberNo);
      localStorage.setItem('portalRole', role);
      localStorage.setItem('principalType', 'staff');
      localStorage.setItem('proxyAuthToken', result.proxyToken);
      localStorage.setItem('userName', result.name || result.memberNo);
      localStorage.setItem('holdersName', result.name || '');
      localStorage.setItem('userInitials', (result.name || result.memberNo).split(/\s+/).filter(Boolean).map((part) => part[0]).join('').toUpperCase().slice(0, 2));
      localStorage.setItem('userData', JSON.stringify({ name: result.name, email: result.email, memberNo: result.memberNo, role, principalType: 'staff' }));
      onAuthenticated?.();
      navigate('/admin/overview', { replace: true });
    } catch (signInError) {
      setError(signInError.message || 'We could not reach the server. Check your connection and try again.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <SaccoAuthLayout ariaLabel="Administrator sign-in">
      <div className="sacco-auth-form-heading">
        <p className="sacco-auth-eyebrow">SACCO administration</p>
        <h2 id="admin-signin-heading">Administrator sign-in</h2>
        <p>{challengeId ? 'Enter the verification code sent to your registered staff email.' : 'Use your registered staff email and password.'}</p>
      </div>
      {error && <Alert type="error" title="Sign-in needs attention" className="auth-alert">{error}</Alert>}
      <form className="sacco-auth-form" onSubmit={handleSubmit}>
        {!challengeId && <><div className="sacco-auth-field">
          <label htmlFor="admin-email">Staff email</label>
          <div className="sacco-auth-input-wrap">
            <FaEnvelope aria-hidden="true" />
            <input id="admin-email" type="email" autoComplete="username" autoFocus value={email} onChange={(event) => setEmail(event.target.value)} placeholder="name@example.com" disabled={loading} />
          </div>
        </div>
        <div className="sacco-auth-field">
          <label htmlFor="admin-password">Password</label>
          <div className="sacco-auth-input-wrap">
            <FaLock aria-hidden="true" />
            <input id="admin-password" type={showPassword ? 'text' : 'password'} autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} placeholder="Enter your password" disabled={loading} />
            <button className="sacco-auth-password-toggle" type="button" aria-label={showPassword ? 'Hide password' : 'Show password'} aria-pressed={showPassword} onClick={() => setShowPassword((visible) => !visible)} disabled={loading}>
              {showPassword ? <FaEyeSlash aria-hidden="true" /> : <FaEye aria-hidden="true" />}
            </button>
          </div>
        </div>
        </>}
        {challengeId && <div className="sacco-auth-field"><label htmlFor="admin-otp">Verification code</label><div className="sacco-auth-input-wrap"><FaLock aria-hidden="true" /><input id="admin-otp" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required value={otp} onChange={(event) => setOtp(event.target.value)} disabled={loading} /></div><small>The code expires after 10 minutes.</small></div>}
        <button className="sacco-auth-submit" type="submit" disabled={loading}>
          {loading ? <><span className="sacco-auth-spinner" aria-hidden="true" />Signing in…</> : <><FaUserShield aria-hidden="true" />{challengeId ? 'Verify and sign in' : 'Sign in to administration'}</>}
        </button>
      </form>
      <div className="sacco-auth-links sacco-auth-back-link">
        {challengeId ? <button type="button" onClick={() => { setChallengeId(''); setOtp(''); setError(''); }}>Start again</button> : <button type="button" onClick={() => navigate('/admin/forgot-password')}>Forgot password?</button>}
        <button type="button" onClick={() => navigate('/login')} disabled={loading}>Return to member sign-in</button>
      </div>
    </SaccoAuthLayout>
  );
}
