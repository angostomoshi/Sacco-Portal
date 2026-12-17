import { readAdminResponse } from './adminResponse';
import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { FaEye, FaEyeSlash, FaLock, FaEnvelope } from 'react-icons/fa';
import Alert from './Alert';
import SaccoAuthLayout from './SaccoAuthLayout';

export default function AdminForgotPassword() {
  const [email, setEmail] = useState('');
  const [challengeId, setChallengeId] = useState('');
  const [otp, setOtp] = useState('');
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const submit = async (event) => {
    event.preventDefault(); setError('');
    if (challengeId && (password.length < 12 || password !== confirmation)) return setError('Use at least 12 characters and make sure the passwords match.');
    setBusy(true);
    try {
      const response = await fetch(challengeId ? '/api/v1/admin/password-reset/confirm' : '/api/v1/admin/password-reset/request', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(challengeId ? { challengeId, otp, password } : { email: email.trim() }),
      });
      const result = await readAdminResponse(response);
      if (!response.ok) throw new Error(result.message || 'We could not process your request.');
      if (challengeId) { setPassword(''); setConfirmation(''); setOtp(''); setDone(true); } else setChallengeId(result.challengeId);
    } catch (err) { setError(err.message || 'Please check your connection and try again.'); }
    finally { setBusy(false); }
  };
  return <SaccoAuthLayout ariaLabel="Administrator password recovery">
    <div className="sacco-auth-form-heading"><p className="sacco-auth-eyebrow">SACCO administration</p><h2>Reset staff password</h2><p>{challengeId ? 'If an active staff account exists, a code has been sent to its registered email.' : 'Enter your registered staff email to request a verification code.'}</p></div>
    {error && <Alert type="error" title="Password reset needs attention">{error}</Alert>}
    {done ? <Alert type="success" title="Password updated">Your staff password has been changed. You can now sign in.</Alert> : <form className="sacco-auth-form" onSubmit={submit}>
      {!challengeId ? <div className="sacco-auth-field"><label htmlFor="recovery-email">Staff email</label><div className="sacco-auth-input-wrap"><FaEnvelope aria-hidden="true" /><input id="recovery-email" type="email" autoComplete="username" value={email} onChange={e => setEmail(e.target.value)} required disabled={busy} /></div></div> : <>
        <div className="sacco-auth-field"><label htmlFor="recovery-otp">Verification code</label><div className="sacco-auth-input-wrap"><FaLock aria-hidden="true" /><input id="recovery-otp" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} value={otp} onChange={e => setOtp(e.target.value)} required disabled={busy} /></div></div>
        <div className="sacco-auth-field"><label htmlFor="recovery-password">New password</label><div className="sacco-auth-input-wrap"><FaLock aria-hidden="true" /><input id="recovery-password" type={showPassword ? 'text' : 'password'} autoComplete="new-password" minLength={12} maxLength={256} value={password} onChange={e => setPassword(e.target.value)} required disabled={busy} /><button className="sacco-auth-password-toggle" type="button" aria-label={showPassword ? 'Hide password' : 'Show password'} aria-pressed={showPassword} onClick={() => setShowPassword(!showPassword)}>{showPassword ? <FaEyeSlash /> : <FaEye />}</button></div><small>Use at least 12 characters.</small></div>
        <div className="sacco-auth-field"><label htmlFor="recovery-confirm">Confirm password</label><div className="sacco-auth-input-wrap"><FaLock aria-hidden="true" /><input id="recovery-confirm" type={showPassword ? 'text' : 'password'} autoComplete="new-password" value={confirmation} onChange={e => setConfirmation(e.target.value)} required disabled={busy} /></div></div>
      </>}
      <button className="sacco-auth-submit" disabled={busy} type="submit">{busy ? 'Please wait…' : challengeId ? 'Change password' : 'Send verification code'}</button>
      {challengeId && <button type="button" disabled={busy} onClick={() => { setChallengeId(''); setOtp(''); setError(''); }}>Request another code</button>}
    </form>}
    <div className="sacco-auth-links sacco-auth-back-link"><Link to="/admin">Return to administrator sign-in</Link></div>
  </SaccoAuthLayout>;
}
