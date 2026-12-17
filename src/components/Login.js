// src/components/Login.js
import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import Alert from './Alert';
import { FaEye, FaEyeSlash, FaLock, FaUser } from 'react-icons/fa';
import SaccoAuthLayout from './SaccoAuthLayout';

const Login = ({ onLogin, onCreateAccount, onForgotPassword }) => {
  const navigate = useNavigate();
  const [memberNumber, setMemberNumber] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [showPassword, setShowPassword] = useState(false);

  // Use proxy server (relative URL) - this will go to http://localhost:3023 due to package.json proxy
  const API_BASE = '/api/v1';

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    
    if (!memberNumber.trim() || !password.trim()) {
      setError('Please enter your member number and password to continue.');
      return;
    }
    
    setLoading(true);
    localStorage.removeItem('authToken');
    localStorage.removeItem('proxyAuthToken');
    localStorage.setItem('principalType', 'member');
    
    try {
      // Call through proxy server (NOT directly to live server)
      const authResponse = await fetch(`${API_BASE}/auth/authenticate`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json',
        },
        credentials: 'include',
        body: JSON.stringify({
          memberNo: memberNumber.trim(),
          password: password.trim()
        })
      });
      
      const authData = await authResponse.json();
      
      if (authResponse.ok) {
        // Store authentication data
        localStorage.setItem('memberNumber', memberNumber.trim());
        localStorage.setItem('portalRole', String(authData.role || 'USER').trim().toUpperCase().replace(/[ -]+/g, '_'));
        localStorage.setItem('isAuthenticated', 'true');
        localStorage.setItem('loginTimestamp', String(Date.now()));
        
        if (authData.token) {
          localStorage.setItem('authToken', authData.token);
        }
        if (authData.proxyToken) {
          localStorage.setItem('proxyAuthToken', authData.proxyToken);
        }
        
        // Fetch member details through proxy
        try {
          const memberResponse = await fetch(`${API_BASE}/member/${memberNumber.trim()}`, {
            method: 'GET',
            headers: {
              'Content-Type': 'application/json',
              'Accept': 'application/json',
              ...(authData.token && { 'Authorization': `Bearer ${authData.token}` })
            }
          });
          
          if (memberResponse.ok) {
            const memberData = await memberResponse.json();
            
            // Store member details
            localStorage.setItem('memberData', JSON.stringify(memberData));
            
            // Extract name from response
            let userName = '';
            if (memberData.data && memberData.data.holders_name) {
              userName = memberData.data.holders_name;
            } else if (memberData.holders_name) {
              userName = memberData.holders_name;
            } else if (memberData.holdersName) {
              userName = memberData.holdersName;
            }
            
            if (userName) {
              localStorage.setItem('holdersName', userName);
              localStorage.setItem('userName', userName);
            }
            
            // Extract account number
            let accountNo = '';
            if (memberData.data && memberData.data.acc_no) {
              accountNo = memberData.data.acc_no;
            } else if (memberData.acc_no) {
              accountNo = memberData.acc_no;
            } else if (memberData.accNo) {
              accountNo = memberData.accNo;
            }
            
            if (accountNo) {
              localStorage.setItem('accountNo', accountNo);
            } else {
              localStorage.setItem('accountNo', memberNumber.trim());
            }
            
            // Create and store initials
            if (userName) {
              const names = userName.split(' ');
              const initials = names.map(n => n[0]).join('').toUpperCase().substring(0, 2);
              localStorage.setItem('userInitials', initials);
            } else {
              localStorage.setItem('userInitials', memberNumber.trim().substring(0, 2).toUpperCase());
            }
            
            // Store member ID
            let memberId = '';
            if (memberData.data && memberData.data.id_no) {
              memberId = memberData.data.id_no;
            } else if (memberData.id_no) {
              memberId = memberData.id_no;
            } else if (memberData.id) {
              memberId = memberData.id;
            }
            
            if (memberId) {
              localStorage.setItem('memberId', String(memberId));
            }
            
            if (onLogin) {
              onLogin(memberData);
            } else {
              navigate('/');
            }
          } else {
            // If member details fetch fails, still allow login with basic info
            console.warn('Could not fetch member details, using basic info');
            localStorage.setItem('holdersName', `Member ${memberNumber.trim()}`);
            localStorage.setItem('userName', `Member ${memberNumber.trim()}`);
            localStorage.setItem('accountNo', memberNumber.trim());
            localStorage.setItem('userInitials', memberNumber.trim().substring(0, 2).toUpperCase());
            
            if (onLogin) {
              onLogin(authData);
            } else {
              navigate('/');
            }
          }
        } catch (memberError) {
          console.error('Error fetching member details:', memberError);
          // Still allow login even if member details fetch fails
          localStorage.setItem('holdersName', `Member ${memberNumber.trim()}`);
          localStorage.setItem('userName', `Member ${memberNumber.trim()}`);
          localStorage.setItem('accountNo', memberNumber.trim());
          localStorage.setItem('userInitials', memberNumber.trim().substring(0, 2).toUpperCase());
          
          if (onLogin) {
            onLogin(authData);
          } else {
            navigate('/');
          }
        }
      } else {
        setError(authData.message || authData.error || 'We could not sign you in with those details. Please check and try again.');
      }
    } catch (err) {
      console.error('Login error:', err);
      setError('We could not reach the server right now. Please check your connection and try again.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <SaccoAuthLayout ariaLabel="Member sign-in">
          <div className="sacco-auth-form-heading">
            <p className="sacco-auth-eyebrow">Member access</p>
            <h2 id="member-signin-heading">Sign in to your account</h2>
            <p>Enter your member number and password to continue.</p>
          </div>

          {error && (
            <Alert type="error" title="Sign in needs attention" className="auth-alert">
              {error}
            </Alert>
          )}

          <form className="sacco-auth-form" onSubmit={handleSubmit}>
            <div className="sacco-auth-field">
              <label htmlFor="sacco-member-number">Member number</label>
              <div className="sacco-auth-input-wrap">
                <FaUser aria-hidden="true" />
                <input
                  id="sacco-member-number"
                  type="text"
                  autoComplete="username"
                  value={memberNumber}
                  onChange={(e) => setMemberNumber(e.target.value)}
                  placeholder="Enter your member number"
                  autoFocus
                  disabled={loading}
                />
              </div>
            </div>

            <div className="sacco-auth-field">
              <label htmlFor="sacco-password">Password</label>
              <div className="sacco-auth-input-wrap">
                <FaLock aria-hidden="true" />
                <input
                  id="sacco-password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter your password"
                  disabled={loading}
                />
                <button
                  className="sacco-auth-password-toggle"
                  type="button"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  aria-pressed={showPassword}
                  onClick={() => setShowPassword((visible) => !visible)}
                  disabled={loading}
                >
                  {showPassword ? <FaEyeSlash aria-hidden="true" /> : <FaEye aria-hidden="true" />}
                </button>
              </div>
            </div>

            <button className="sacco-auth-submit" type="submit" disabled={loading}>
              {loading ? <><span className="sacco-auth-spinner" aria-hidden="true" />Signing in...</> : 'Sign In'}
            </button>
          </form>

          <div className="sacco-auth-links">
            <button type="button" onClick={onCreateAccount} disabled={loading}>Create an account</button>
            <button type="button" onClick={onForgotPassword} disabled={loading}>Forgot password?</button>
          </div>
    </SaccoAuthLayout>
  );
};

export default Login;

