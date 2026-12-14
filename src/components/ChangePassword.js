import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { FaEye, FaEyeSlash } from 'react-icons/fa';
import Alert from './Alert';
import SaccoAuthLayout from './SaccoAuthLayout';

const ChangePassword = () => {
  const navigate = useNavigate();
  const [formData, setFormData] = useState({
    memberNo: '',
    otp: '',
    password: '',
    confirmPassword: ''
  });
  
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [loading, setLoading] = useState(false);
  const [otpSent, setOtpSent] = useState(false);
  const [countdown, setCountdown] = useState(0);
  const [showPassword, setShowPassword] = useState(false);

  // Auto-clear messages
  useEffect(() => {
    if (success) {
      const timer = setTimeout(() => setSuccess(''), 5000);
      return () => clearTimeout(timer);
    }
  }, [success]);

  const handleChange = (e) => {
    setFormData({
      ...formData,
      [e.target.name]: e.target.value
    });
    if (error) setError('');
  };

  // Send OTP
  const handleSendOtp = async () => {
    if (!formData.memberNo.trim()) {
      setError('Please enter Member Number');
      return;
    }
    
    if (formData.memberNo.trim().length < 3) {
      setError('Please enter a valid Member Number');
      return;
    }
    
    setLoading(true);
    setError('');
    
    try {
      const response = await fetch('/api/v1/auth/registerOtp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          memberNo: formData.memberNo.trim()
        })
      });
      
      const data = await response.json();
      
      if (response.ok) {
        setOtpSent(true);
        setSuccess(data.message || 'OTP sent successfully. Please check your email or phone number for the code.');
        
        // Start countdown for resend
        setCountdown(60);
        const timer = setInterval(() => {
          setCountdown(prev => {
            if (prev <= 1) {
              clearInterval(timer);
              return 0;
            }
            return prev - 1;
          });
        }, 1000);
        
      } else {
        setError(data.message || 'Failed to send OTP. Please try again.');
      }
    } catch (err) {
      console.error('Error sending OTP:', err);
      setError('Unable to connect to server. Please check your connection.');
    }
    
    setLoading(false);
  };

  // Change password
  const handleChangePassword = async (e) => {
    e.preventDefault();
    setError('');
    
    // Validation
    if (!formData.memberNo.trim()) {
      setError('Please enter Member Number');
      return;
    }
    
    if (!formData.otp.trim()) {
      setError('Please enter OTP');
      return;
    }
    
    if (formData.otp.trim().length < 4) {
      setError('OTP must be at least 4 digits');
      return;
    }
    
    if (!formData.password.trim()) {
      setError('Please enter new password');
      return;
    }
    
    if (formData.password.length < 4) {
      setError('Password must be at least 4 characters long');
      return;
    }
    
    if (formData.password !== formData.confirmPassword) {
      setError('Passwords do not match');
      return;
    }
    
    setLoading(true);
    
    try {
      const response = await fetch('/api/v1/auth/change-password', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          memberNo: formData.memberNo.trim(),
          otp: formData.otp.trim(),
          newPassword: formData.password,
          confirmPassword: formData.confirmPassword
        })
      });
      
      const data = await response.json();
      
      if (response.ok) {
        setSuccess(data.message || 'Password changed successfully! Redirecting to login...');
        
        // Clear form
        setFormData({
          memberNo: '',
          otp: '',
          password: '',
          confirmPassword: ''
        });
        
        // Redirect to login after 2 seconds
        setTimeout(() => {
          navigate('/login');
        }, 2000);
      } else {
        setError(data.message || 'Failed to change password. Please check your OTP and try again.');
      }
    } catch (err) {
      console.error('Error changing password:', err);
      setError('Unable to connect to server. Please try again.');
    }
    
    setLoading(false);
  };

  return (
    <SaccoAuthLayout ariaLabel="Reset member password">
      <div className="sacco-auth-form-heading">
        <p className="sacco-auth-eyebrow">Account recovery</p>
        <h2>Forgot your password?</h2>
        <p>Verify your member number, then use the code sent to your registered contact details to set a new password.</p>
      </div>

      {error && <Alert type="error" title="Password reset needs attention" className="auth-alert">{error}</Alert>}
      {success && <Alert type="success" title="Password reset update" className="auth-alert">{success}</Alert>}

      <form className="sacco-auth-form" onSubmit={handleChangePassword}>
        <div className="sacco-auth-field">
          <label htmlFor="recovery-member-number">Member number</label>
          <input id="recovery-member-number" className="sacco-auth-control" type="text" name="memberNo" autoComplete="username" value={formData.memberNo} onChange={handleChange} placeholder="Enter your member number" disabled={loading} autoFocus />
        </div>

        <div className="sacco-auth-field">
          <label htmlFor="recovery-otp">Verification code</label>
          <input id="recovery-otp" className="sacco-auth-control" type="text" name="otp" autoComplete="one-time-code" inputMode="numeric" value={formData.otp} onChange={handleChange} placeholder="Enter the code sent to you" disabled={loading} />
        </div>

        <button
          type="button"
          className="sacco-auth-secondary"
          onClick={handleSendOtp}
          disabled={loading || countdown > 0}
        >
          {loading ? 'Sending verification code...' : countdown > 0 ? `Resend code in ${countdown}s` : (otpSent ? 'Resend verification code' : 'Send verification code')}
        </button>

        <div className="sacco-auth-field">
          <label htmlFor="recovery-password">New password</label>
          <div className="sacco-auth-input-wrap sacco-auth-password-wrap">
            <input id="recovery-password" className="sacco-auth-control" type={showPassword ? 'text' : 'password'} name="password" autoComplete="new-password" value={formData.password} onChange={handleChange} placeholder="At least 4 characters" disabled={loading} />
            <button className="sacco-auth-password-toggle" type="button" aria-label={showPassword ? 'Hide passwords' : 'Show passwords'} aria-pressed={showPassword} onClick={() => setShowPassword((visible) => !visible)} disabled={loading}>
              {showPassword ? <FaEyeSlash aria-hidden="true" /> : <FaEye aria-hidden="true" />}
            </button>
          </div>
          <small className="sacco-auth-hint">Use at least four characters.</small>
        </div>

        <div className="sacco-auth-field">
          <label htmlFor="recovery-confirm-password">Confirm new password</label>
          <input id="recovery-confirm-password" className="sacco-auth-control" type={showPassword ? 'text' : 'password'} name="confirmPassword" autoComplete="new-password" value={formData.confirmPassword} onChange={handleChange} placeholder="Enter the new password again" disabled={loading} />
        </div>

        <button className="sacco-auth-submit" type="submit" disabled={loading}>
          {loading ? 'Updating password...' : 'Reset password'}
        </button>
      </form>

      <div className="sacco-auth-links sacco-auth-back-link">
        <button type="button" onClick={() => navigate('/login')} disabled={loading}>Back to sign-in</button>
      </div>
    </SaccoAuthLayout>
  );
};

export default ChangePassword;
