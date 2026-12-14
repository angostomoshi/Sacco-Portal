import React from 'react';
import logo from '../log.png';

export default function SaccoAuthLayout({ children, ariaLabel = 'Member portal access' }) {
  return (
    <main className="sacco-auth-page">
      <div className="sacco-auth-card">
        <aside className="sacco-auth-brand-panel" aria-label="Sacco member portal information">
          <div className="sacco-auth-brand">
            <img src={logo} alt="Metropolitan Hospital Sacco" className="sacco-auth-logo" />
            <span>MEMBER PORTAL</span>
          </div>
          <div className="sacco-auth-message">
            <p className="sacco-auth-eyebrow">Welcome to your Sacco</p>
            <h1>Your membership, made easier.</h1>
            <p>Securely access your account information and member services in one place.</p>
            <ul>
              <li>View your share, savings and loan statements</li>
              <li>Check dividends and account balances</li>
              <li>Use member services at your convenience</li>
            </ul>
          </div>
          <p className="sacco-auth-brand-footer">Metropolitan Hospital Sacco</p>
        </aside>
        <section className="sacco-auth-form-panel" aria-label={ariaLabel}>
          {children}
        </section>
      </div>
    </main>
  );
}
