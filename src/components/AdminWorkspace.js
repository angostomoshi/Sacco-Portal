import { readAdminResponse } from './adminResponse';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { FaChartPie, FaClipboardList, FaFileAlt, FaHistory, FaSignOutAlt, FaShieldAlt, FaUserShield } from 'react-icons/fa';
import useSidebarState from '../hooks/useSidebarState';
import SidebarToggle from './SidebarToggle';
import AdminOverview from './AdminOverview';
import AdminMemberDirectory from './AdminMemberDirectory';
import AdminReports from './AdminReports';
import AdminAudit from './AdminAudit';
import AdminStaff from './AdminStaff';
import AdminOperations from './AdminOperations';
import logo from '../log.png';

const roleLabels = { ADMIN: 'Administrator', SUPER_ADMIN: 'Super administrator', LOANS_OFFICER: 'Loans officer', FINANCE_OFFICER: 'Finance officer', COMMUNICATIONS: 'Communications officer', AUDITOR: 'Auditor' };
const pages = [
  { to: '/admin/overview', label: 'Overview', icon: FaChartPie, permission: 'admin:overview:read', Component: AdminOverview },
  { to: '/admin/members', label: 'Member register', icon: FaClipboardList, permission: 'admin:members:read', Component: AdminMemberDirectory },
  { to: '/admin/loans', label: 'Loan applications', icon: FaClipboardList, permission: 'admin:loans:read', Component: () => <AdminOperations kind="loans" /> },
  { to: '/admin/payments', label: 'Member payments', icon: FaFileAlt, permission: 'admin:finance:read', Component: () => <AdminOperations kind="payments" /> },
  { to: '/admin/disbursements', label: 'Disbursements', icon: FaFileAlt, permission: 'admin:finance:read', Component: () => <AdminOperations kind="disbursements" /> },
  { to: '/admin/reports', label: 'Reports', icon: FaFileAlt, permission: 'admin:members:read', Component: AdminReports },
  { to: '/admin/audit', label: 'Audit history', icon: FaHistory, permission: 'admin:audit:read', Component: AdminAudit },
  { to: '/admin/staff', label: 'Staff and roles', icon: FaUserShield, permission: 'admin:roles:manage', Component: AdminStaff },
];

export default function AdminWorkspace({ onLogout }) {
  const location = useLocation();
  useEffect(() => { document.body.classList.add('sacco-admin-mode'); return () => document.body.classList.remove('sacco-admin-mode'); }, []);
  const [open, setOpen] = useSidebarState('sacco-admin-sidebar', '.sacco-admin-topbar .sacco-sidebar-toggle');
  const [context, setContext] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const navRef = useRef(null);
  const loadContext = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const token = localStorage.getItem('proxyAuthToken');
      const response = await fetch('/api/v1/admin/context', { headers: { Accept: 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, credentials: 'include' });
      const data = await readAdminResponse(response);
      if (!response.ok) throw new Error(data.message || 'Administration access could not be verified.');
      if (!Array.isArray(data.permissions) || !data.name) throw new Error('Administration access could not be verified.');
      setContext(data);
      localStorage.setItem('portalRole', data.role);
    } catch (reason) { setContext(null); setError(reason.message || 'Administration access could not be verified.'); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { loadContext(); }, [loadContext, location.pathname]);
  useEffect(() => { if (navRef.current) navRef.current.inert = !open; }, [open, context]);

  if (loading && !context) return <main className="sacco-admin-access-state" role="status">Checking your administration access…</main>;
  if (error || !context) return <main className="sacco-admin-access-state"><div className="sacco-admin-access-card"><h1>Administration access needs attention</h1><p role="alert">{error || 'Your access could not be verified.'}</p><div className="sacco-admin-actions"><button className="sacco-admin-button primary" type="button" onClick={loadContext}>Try again</button><button className="sacco-admin-button" type="button" onClick={onLogout}>Sign out</button></div></div></main>;

  const visible = pages.filter((page) => context.permissions.includes(page.permission));
  const current = pages.find((page) => page.to === location.pathname);
  const title = current?.label || 'Administration';
  const name = context.name;
  const roleLabel = roleLabels[context.role] || 'Staff';

  return <div className={`sacco-admin-shell ${open ? 'sacco-admin-nav-open' : ''}`}>
    <a className="sacco-admin-skip" href="#sacco-admin-content">Skip to administration content</a>
    {open && <button className="sacco-admin-overlay" type="button" aria-label="Close administration navigation" onClick={() => setOpen(false)} />}
    <aside ref={navRef} id="sacco-admin-navigation" className="sacco-admin-sidebar" aria-label="Administration navigation">
      <div className="sacco-admin-brand"><SidebarToggle open={open} controls="sacco-admin-navigation" onClick={() => setOpen(false)} className="sacco-admin-close" /><img src={logo} alt="Metropolitan Hospital Sacco" /><span>ADMINISTRATION</span></div>
      <nav aria-label="Administration pages">{visible.map(({ to, label, icon: Icon }) => <Link key={to} to={to} className={location.pathname === to ? 'selected' : ''} aria-current={location.pathname === to ? 'page' : undefined} onClick={() => { if (window.innerWidth <= 1000) setOpen(false); }}><Icon aria-hidden="true" /><span>{label}</span></Link>)}</nav>
      <div className="sacco-admin-sidebar-footer"><div className="sacco-admin-role"><FaShieldAlt aria-hidden="true" /><span>{roleLabel}</span></div><button type="button" onClick={onLogout}><FaSignOutAlt aria-hidden="true" />Sign out</button></div>
    </aside>
    <div className="sacco-admin-main"><header className="sacco-admin-topbar"><div className="sacco-admin-topbar-title"><SidebarToggle open={open} controls="sacco-admin-navigation" onClick={() => setOpen(!open)} /><div><span>Metropolitan Hospital Sacco</span><strong>{title}</strong></div></div><div className="sacco-admin-identity"><span className="sacco-admin-avatar" aria-hidden="true">{name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]).join('').toUpperCase()}</span><div><strong>{name}</strong><small>{roleLabel}</small></div></div></header>
      <main id="sacco-admin-content" tabIndex={-1} className="sacco-admin-content"><Routes>
        <Route path="/admin" element={<Navigate to="/admin/overview" replace />} />
        {pages.map(({ to, permission, Component }) => <Route key={to} path={to} element={context.permissions.includes(permission) ? <Component permissions={context.permissions} /> : <section className="sacco-admin-access-card"><h1>Access restricted</h1><p>Your staff role does not have access to this page.</p><Link to="/admin/overview">Return to overview</Link></section>} />)}
        <Route path="*" element={<Navigate to="/admin/overview" replace />} />
      </Routes></main>
    </div>
  </div>;
}
