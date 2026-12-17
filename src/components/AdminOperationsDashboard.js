import { readAdminResponse } from './adminResponse';
import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { FaMoneyBillWave, FaFileInvoiceDollar } from 'react-icons/fa';

const count = value => value === null || value === undefined || !Number.isFinite(Number(value)) ? '—' : new Intl.NumberFormat('en-KE').format(Number(value));
export default function AdminOperationsDashboard({ permissions = [] }) {
  const [data, setData] = useState({});
  const [errors, setErrors] = useState({});
  const [loading, setLoading] = useState(true);
  const loans = permissions.includes('admin:loans:read');
  const finance = permissions.includes('admin:finance:read');
  const load = useCallback(async () => {
    setLoading(true); setErrors({});
    const types = [...(loans ? ['loans'] : []), ...(finance ? ['finance'] : [])];
    const results = await Promise.all(types.map(async type => {
      try {
        const token = localStorage.getItem('proxyAuthToken');
        const response = await fetch(`/api/v1/admin/metrics/${type}`, { headers: { Accept: 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, credentials: 'include' });
        const result = await readAdminResponse(response);
        if (!response.ok) throw new Error(result.message || 'Statistics are unavailable.');
        return { type, result };
      } catch (error) { return { type, error: error.message || 'Statistics are unavailable.' }; }
    }));
    const next = {}; const failures = {};
    results.forEach(item => { if (item.error) failures[item.type] = item.error; else next[item.type] = item.result; });
    setData(next); setErrors(failures); setLoading(false);
  }, [loans, finance]);
  useEffect(() => { load(); }, [load]);
  if (!loans && !finance) return null;
  const cards = [
    ...(loans ? [{ key: 'loans', title: 'Loan applications', icon: FaFileInvoiceDollar, link: '/admin/loans', rows: [['Applications recorded', 'total'], ['Marked approved', 'approved'], ['Approval not recorded', 'approval_unrecorded']], note: 'Approval reflects the value recorded on the application.' }] : []),
    ...(finance ? [{ key: 'finance', title: 'Portal M-Pesa activity', icon: FaMoneyBillWave, link: '/admin/payments', rows: [['Member payments', 'payments'], ['Payments posted to ledger', 'payments_posted'], ['Disbursements', 'disbursements'], ['Disbursements posted to ledger', 'disbursements_posted']], note: 'Counts cover portal transactions only; they are not SACCO-wide accounting balances.' }] : []),
  ];
  return <section className="admin-operations-section" aria-labelledby="admin-operations-heading"><div className="admin-operations-section-heading"><div><p className="admin-overview-eyebrow">Operations</p><h2 id="admin-operations-heading">SACCO activity</h2><p>Current records available to your role.</p></div><button className="sacco-admin-button" type="button" onClick={load} disabled={loading}>Refresh activity</button></div><div className="admin-operations-cards">{cards.map(({ key, title, icon: Icon, link, rows, note }) => <article className="admin-operations-card" key={key}><div className="admin-operations-card-header"><span className="admin-operations-card-icon"><Icon aria-hidden="true" /></span><h3>{title}</h3><Link to={link}>View records</Link></div>{loading ? <p role="status">Loading activity…</p> : errors[key] ? <p role="alert">{errors[key]}</p> : <div className="admin-operations-stats">{rows.map(([label, field]) => <div key={field}><span>{label}</span><strong>{count(data[key]?.[field])}</strong></div>)}</div>}<p className="admin-operations-note">{note}</p></article>)}</div></section>;
}
