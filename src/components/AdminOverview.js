import { readAdminResponse } from './adminResponse';
import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { FaArrowRight, FaChartPie, FaClipboardList, FaFileAlt, FaHistory, FaRedoAlt, FaRegClock, FaUserCheck, FaUserClock, FaUsers } from 'react-icons/fa';
import AdminOperationsDashboard from './AdminOperationsDashboard';

const number = value => value == null || !Number.isFinite(Number(value)) ? '—' : new Intl.NumberFormat('en-KE').format(Number(value));
const asOf = value => {
  if (!value || Number.isNaN(new Date(value).getTime())) return 'Not available';
  return `${new Intl.DateTimeFormat('en-KE', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Nairobi' }).format(new Date(value))} EAT`;
};
const quickLinks = [
  { permission: 'admin:members:read', to: '/admin/members', title: 'Member register', text: 'Find and review member records', icon: FaClipboardList },
  { permission: 'admin:members:read', to: '/admin/reports', title: 'Member reports', text: 'Review registration and contacts', icon: FaFileAlt },
  { permission: 'admin:loans:read', to: '/admin/loans', title: 'Loan applications', text: 'Review recorded applications', icon: FaChartPie },
  { permission: 'admin:finance:read', to: '/admin/payments', title: 'Member payments', text: 'Check payment and posting status', icon: FaFileAlt },
  { permission: 'admin:audit:read', to: '/admin/audit', title: 'Audit history', text: 'Review administrator activity', icon: FaHistory },
];

export default function AdminOverview({ permissions = [] }) {
  const [overview, setOverview] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const token = localStorage.getItem('proxyAuthToken');
      const response = await fetch('/api/v1/admin/overview', { headers: { Accept: 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, credentials: 'include' });
      const result = await readAdminResponse(response);
      if (!response.ok) throw new Error(result.message || 'The administration overview could not be loaded.');
      if (!result.totals) throw new Error('The administration overview is incomplete. Please try again.');
      setOverview(result);
    } catch (reason) { setError(reason.message || 'The administration overview could not be loaded.'); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const totals = overview?.totals;
  const accounts = Number(totals?.shareholderAccounts) || 0;
  const coverage = Math.min(100, Math.max(0, Number(totals?.registrationRate) || 0));
  const metrics = [
    { label: 'Register accounts', value: totals?.shareholderAccounts, hint: 'Accounts in the member register', icon: FaUsers, tone: 'navy' },
    { label: 'Portal registered', value: totals?.portalAccounts, hint: 'Accounts with a portal login', icon: FaUserCheck, tone: 'green' },
    { label: 'Not registered', value: totals?.notRegistered, hint: 'Accounts without a portal login', icon: FaUserClock, tone: 'amber' },
    { label: 'Registration coverage', value: totals ? `${coverage.toLocaleString('en-KE')}%` : null, hint: 'Of all register accounts', icon: FaChartPie, tone: 'blue' },
  ];
  const links = quickLinks.filter(item => permissions.includes(item.permission));

  return <section className="admin-overview" aria-labelledby="admin-overview-title">
    <header className="admin-overview-heading">
      <div><p className="admin-overview-eyebrow">Administration</p><h1 id="admin-overview-title">SACCO overview</h1><p className="admin-overview-description">A clear view of your member register and portal activity.</p></div>
      <div className="admin-overview-heading-actions">{overview && <span className="admin-overview-updated"><FaRegClock aria-hidden="true" /> Updated {asOf(overview.asOf)}</span>}<button className="admin-refresh-button" type="button" onClick={load} disabled={loading}><FaRedoAlt aria-hidden="true" />{loading ? 'Refreshing…' : 'Refresh overview'}</button></div>
    </header>
    {error && <div className="admin-overview-alert" role="alert"><strong>Overview unavailable</strong><span>{error}{overview ? ' The figures below are from the last successful refresh.' : ''}</span></div>}
    {!overview && loading ? <div className="admin-overview-loading" role="status">Loading the latest register summary…</div> : overview && <>
      <section className="admin-overview-summary" aria-labelledby="admin-summary-title"><div className="admin-overview-section-heading"><div><p className="admin-overview-eyebrow">At a glance</p><h2 id="admin-summary-title">Member register</h2></div><span>Includes open and closed accounts</span></div>
        <div className="admin-metric-grid" aria-live="polite">{metrics.map(({ label, value, hint, icon: Icon, tone }) => <article className={`admin-metric-card admin-metric-${tone}`} key={label}><div className="admin-metric-top"><span className="admin-metric-label">{label}</span><span className="admin-metric-icon"><Icon aria-hidden="true" /></span></div><strong>{typeof value === 'string' ? value : number(value)}</strong><small>{hint}</small></article>)}</div>
      </section>
      <div className="admin-dashboard-grid">
        <section className="admin-status-panel admin-dashboard-registration" aria-labelledby="admin-registration-title"><div className="admin-panel-heading"><div><p className="admin-overview-eyebrow">Portal access</p><h2 id="admin-registration-title">Registration overview</h2></div>{permissions.includes('admin:members:read') && <Link to="/admin/reports" className="sacco-admin-text-link">View report <FaArrowRight aria-hidden="true" /></Link>}</div>
          <div className="admin-registration-body"><div className="admin-registration-donut" role="img" aria-label={`${coverage}% of register accounts have a portal login`} style={{ '--coverage': `${coverage}%` }}><div><strong>{coverage.toLocaleString('en-KE')}%</strong><span>registered</span></div></div><div className="admin-registration-legend"><div><span className="admin-legend-dot registered" /><span>Registered</span><strong>{number(totals.portalAccounts)}</strong></div><div><span className="admin-legend-dot unregistered" /><span>Not registered</span><strong>{number(totals.notRegistered)}</strong></div><p>Counts include open and closed register accounts.</p></div></div>
        </section>
        <section className="admin-status-panel" aria-labelledby="account-status-title"><div className="admin-panel-heading"><div><p className="admin-overview-eyebrow">Register breakdown</p><h2 id="account-status-title">Recorded member status</h2></div><span className="admin-panel-total">{number(accounts)} accounts</span></div>{overview.accountStatuses?.length ? <div className="admin-status-list">{overview.accountStatuses.map(item => { const count = Number(item.accounts) || 0; return <div className="admin-status-row" key={item.status}><div className="admin-status-row-label"><span>{item.status}</span><strong>{number(count)}</strong></div><div className="admin-status-track" role="img" aria-label={`${item.status}: ${number(count)} accounts`}><span style={{ width: `${accounts ? Math.min(100, Math.max(0, count / accounts * 100)) : 0}%` }} /></div></div>; })}</div> : <p className="admin-empty-state">No account status records were returned.</p>}<p className="admin-panel-note">Status labels are shown as recorded in the SACCO register.</p></section>
      </div>
      <AdminOperationsDashboard permissions={permissions} />
      {links.length > 0 && <section className="admin-quick-section" aria-labelledby="admin-actions-title"><div className="admin-overview-section-heading"><div><p className="admin-overview-eyebrow">Your workspace</p><h2 id="admin-actions-title">Quick access</h2></div></div><div className="admin-quick-links">{links.map(({ to, title, text, icon: Icon }) => <Link to={to} key={to}><span className="admin-quick-icon"><Icon aria-hidden="true" /></span><span><strong>{title}</strong><small>{text}</small></span><FaArrowRight className="admin-quick-arrow" aria-hidden="true" /></Link>)}</div></section>}
    </>}
  </section>;
}
