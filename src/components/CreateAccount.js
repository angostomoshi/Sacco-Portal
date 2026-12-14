// CreateAccount.js
import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import SaccoAuthLayout from './SaccoAuthLayout';
import { FaEye, FaEyeSlash } from 'react-icons/fa';
import Alert from './Alert';

const CreateAccount = () => {
  const navigate = useNavigate();
  const [formData, setFormData] = useState({
    memberNo: '',
    mobileNo: '',
    email: '',
    password: '',
    confirmPassword: '',
    otp: ''
  });
  
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [loading, setLoading] = useState(false);
  const [showOtpField, setShowOtpField] = useState(false);
  const [showPasswords, setShowPasswords] = useState(false);

  const handleChange = (e) => {
    setFormData({
      ...formData,
      [e.target.name]: e.target.value
    });
  };

  const handleSendOtp = async () => {
    if (!formData.memberNo.trim()) {
      setError('Please enter your member number first.');
      return;
    }
    if (!formData.mobileNo.trim()) {
      setError('Please enter the mobile number linked to your membership.');
      return;
    }
    if (!formData.email.trim()) {
      setError('Please enter your email address.');
      return;
    }
    
    setLoading(true);
    setError('');
    setSuccess('');
    
    try {
      const response = await fetch('/api/v1/auth/registerOtp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          memberNo: formData.memberNo.trim(),
          mobileNo: formData.mobileNo.trim(),
          email: formData.email.trim(),
          purpose: 'create-account'
        })
      });

      const data = await response.json().catch(() => ({}));

      if (!response.ok) {
        throw new Error(data.message || 'We could not send the OTP right now.');
      }

      setShowOtpField(true);
      setSuccess(data.message || 'OTP sent successfully. Please check your email or phone number for the code.');
      
      setTimeout(() => setSuccess(''), 3000);
    } catch (err) {
      setError(err.message || 'We could not send the OTP right now.');
    } finally {
      setLoading(false);
    }
  };

  const handleSignUp = async (e) => {
    e.preventDefault();
    setError('');
    
    if (!formData.memberNo.trim()) {
      setError('Please enter your member number first.');
      return;
    }
    
    if (!formData.mobileNo.trim()) {
      setError('Please enter the mobile number linked to your membership.');
      return;
    }
    
    if (!formData.email.trim()) {
      setError('Please enter your email address.');
      return;
    }
    
    if (!formData.otp.trim()) {
      setError('Please enter the OTP sent to your email.');
      return;
    }
    
    if (!formData.password.trim()) {
      setError('Please create a password.');
      return;
    }
    
    if (formData.password.length < 4) {
      setError('Your password should be at least 4 characters.');
      return;
    }
    
    if (formData.password !== formData.confirmPassword) {
      setError('The two passwords do not match yet.');
      return;
    }
    
    setLoading(true);
    setSuccess('');
    
    try {
      const response = await fetch('/api/v1/auth/register', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          memberNo: formData.memberNo.trim(),
          mobileNo: formData.mobileNo.trim(),
          email: formData.email.trim(),
          password: formData.password,
          otp: formData.otp.trim()
        })
      });

      const data = await response.json().catch(() => ({}));

      if (!response.ok) {
        throw new Error(data.message || data.error || 'We could not create the account right now.');
      }

      setSuccess('Account created successfully. Taking you back to login...');
      
      setTimeout(() => {
        navigate('/login');
      }, 2000);
    } catch (err) {
      setError(err.message || 'We could not create the account right now.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <SaccoAuthLayout ariaLabel="Create member account">
      <div className="sacco-auth-form-heading">
        <p className="sacco-auth-eyebrow">Member registration</p>
        <h2>Create an account</h2>
        <p>Use your member number and registered contact details to verify your account.</p>
      </div>

      {error && <Alert type="error" title="Account setup needs attention" className="auth-alert">{error}</Alert>}
      {success && <Alert type="success" title="Account setup update" className="auth-alert">{success}</Alert>}

      <form className="sacco-auth-form" onSubmit={handleSignUp}>
        <div className="sacco-auth-field">
          <label htmlFor="register-member-number">Member number</label>
          <input id="register-member-number" className="sacco-auth-control" type="text" name="memberNo" autoComplete="username" value={formData.memberNo} onChange={handleChange} placeholder="Enter your member number" disabled={showOtpField || loading} />
        </div>
        <div className="sacco-auth-field">
          <label htmlFor="register-mobile">Mobile number</label>
          <input id="register-mobile" className="sacco-auth-control" type="tel" name="mobileNo" autoComplete="tel" value={formData.mobileNo} onChange={handleChange} placeholder="Enter your registered mobile number" disabled={showOtpField || loading} />
        </div>
        <div className="sacco-auth-field">
          <label htmlFor="register-email">Email address</label>
          <input id="register-email" className="sacco-auth-control" type="email" name="email" autoComplete="email" value={formData.email} onChange={handleChange} placeholder="Enter your registered email address" disabled={showOtpField || loading} />
        </div>

        {!showOtpField ? (
          <button type="button" onClick={handleSendOtp} className="sacco-auth-submit" disabled={loading}>
            {loading ? 'Sending verification code...' : 'Send verification code'}
          </button>
        ) : (
          <>
            <div className="sacco-auth-field">
              <label htmlFor="register-otp">Verification code</label>
              <input id="register-otp" className="sacco-auth-control" type="text" name="otp" autoComplete="one-time-code" inputMode="numeric" value={formData.otp} onChange={handleChange} placeholder="Enter the code sent to you" disabled={loading} />
            </div>
            <div className="sacco-auth-field">
              <label htmlFor="register-password">Create password</label>
              <div className="sacco-auth-input-wrap sacco-auth-password-wrap">
                <input id="register-password" className="sacco-auth-control" type={showPasswords ? 'text' : 'password'} name="password" autoComplete="new-password" value={formData.password} onChange={handleChange} placeholder="Create a password" disabled={loading} />
                <button className="sacco-auth-password-toggle" type="button" aria-label={showPasswords ? 'Hide passwords' : 'Show passwords'} aria-pressed={showPasswords} onClick={() => setShowPasswords((visible) => !visible)} disabled={loading}>
                  {showPasswords ? <FaEyeSlash aria-hidden="true" /> : <FaEye aria-hidden="true" />}
                </button>
              </div>
            </div>
            <div className="sacco-auth-field">
              <label htmlFor="register-confirm-password">Confirm password</label>
              <input id="register-confirm-password" className="sacco-auth-control" type={showPasswords ? 'text' : 'password'} name="confirmPassword" autoComplete="new-password" value={formData.confirmPassword} onChange={handleChange} placeholder="Enter your password again" disabled={loading} />
            </div>
            <button type="submit" className="sacco-auth-submit" disabled={loading}>
              {loading ? 'Creating your account...' : 'Create account'}
            </button>
          </>
        )}
      </form>

      <div className="sacco-auth-links sacco-auth-back-link">
        <button type="button" onClick={() => navigate('/login')} disabled={loading}>Back to sign-in</button>
      </div>
    </SaccoAuthLayout>
  );
};

export default CreateAccount;
