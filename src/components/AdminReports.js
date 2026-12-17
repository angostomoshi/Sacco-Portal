import { readAdminResponse } from './adminResponse';
import React, { useCallback, useEffect, useState } from 'react';
import { FaDownload, FaRedoAlt } from 'react-icons/fa';
import { buildMemberSummaryCsv } from './adminReportExport';

const count = (value) => new Intl.NumberFormat('en-KE').format(Number(value || 0));
const reportCards = [
  ['All register accounts', 'total_accounts', 'Includes open, closed, and unconfirmed records.'],
  ['Open accounts', 'open_accounts', 'Accounts marked open in the register.'],
  ['Closed accounts', 'closed_accounts', 'Accounts marked closed in the register.'],
  ['Status unconfirmed', 'status_unconfirmed', 'The register does not record open or closed.'],
];

export default function AdminReports() {
  const [data, setData] = useState(null); const [loading, setLoading] = useState(true); const [error, setError] = useState('');
  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const token = localStorage.getItem('proxyAuthToken');
      const response = await fetch('/api/v1/admin/reports', { headers: { Accept: 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, credentials: 'include' });
      const result = await readAdminResponse(response); if (!response.ok) throw new Error(result.message || 'The member report could not be loaded.'); setData(result);
    } catch (reason) { setError(reason.message || 'The member report could not be loaded.'); setData(null); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);
  const download = () => {
    if (!data) return;
    const url = URL.createObjectURL(new Blob(['\uFEFF', buildMemberSummaryCsv(data)], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a'); link.href = url; link.download = 'sacco-member-summary.csv'; link.click(); URL.revokeObjectURL(url);
  };
  const asOf = data?.asOf ? new Date(data.asOf).toLocaleString('en-KE', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Nairobi' }) : 'Not available';
  return <section className="sacco-admin-page" aria-labelledby="admin-reports-title">
    <div className="sacco-admin-page-heading"><div><p className="sacco-admin-eyebrow">Live register summary</p><h1 id="admin-reports-title">Member reports</h1><p>Account and portal-registration figures, separated so the totals can be checked.</p></div><div className="sacco-admin-actions"><button type="button" className="sacco-admin-button" onClick={load} disabled={loading}><FaRedoAlt aria-hidden="true" />{loading ? 'Refreshing…' : 'Refresh report'}</button><button type="button" className="sacco-admin-button primary" onClick={download} disabled={!data || loading}><FaDownload aria-hidden="true" />Download CSV</button></div></div>
    {error && <div className="sacco-admin-alert" role="alert"><strong>Report needs attention</strong><span>{error}</span></div>}
    {loading && !data ? <div className="sacco-admin-panel" role="status">Loading the live report…</div> : data && <>
      <div className="sacco-admin-report-grid">{reportCards.map(([label, key, hint]) => <article className="sacco-admin-report-card" key={key}><span>{label}</span><strong>{count(data[key])}</strong><small>{hint}</small></article>)}</div>
      <section className="sacco-admin-panel"><div className="sacco-admin-panel-heading"><div><p className="sacco-admin-eyebrow">Portal access</p><h2>Registration by account status</h2></div></div><p className="sacco-admin-scroll-hint">Scroll horizontally to view all columns.</p><div className="sacco-admin-report-table-wrap" tabIndex={0} role="region" aria-label="Scrollable report"><table><thead><tr><th>Account group</th><th>Portal registered</th><th>Not registered</th><th>Total</th></tr></thead><tbody><tr><th>Open accounts</th><td>{count(data.open_registered)}</td><td>{count(data.open_not_registered)}</td><td>{count(data.open_accounts)}</td></tr><tr><th>Closed accounts</th><td>{count(data.closed_registered)}</td><td>{count(data.closed_not_registered)}</td><td>{count(data.closed_accounts)}</td></tr><tr><th>Status unconfirmed</th><td>{count(data.unconfirmed_registered)}</td><td>{count(data.unconfirmed_not_registered)}</td><td>{count(data.status_unconfirmed)}</td></tr><tr className="total"><th>All accounts</th><td>{count(Number(data.open_registered) + Number(data.closed_registered) + Number(data.unconfirmed_registered))}</td><td>{count(Number(data.open_not_registered) + Number(data.closed_not_registered) + Number(data.unconfirmed_not_registered))}</td><td>{count(data.total_accounts)}</td></tr></tbody></table></div><p className="sacco-admin-note">Account-status groups are mutually exclusive. The totals include every unique account in the register.</p></section>
      <section className="sacco-admin-panel"><div className="sacco-admin-panel-heading"><div><p className="sacco-admin-eyebrow">Contact details</p><h2>Open accounts needing contact review</h2></div></div><div className="sacco-admin-contact-grid"><article><span>Missing email</span><strong>{count(data.open_missing_email)}</strong></article><article><span>Missing mobile number</span><strong>{count(data.open_missing_mobile)}</strong></article><article><span>Missing both</span><strong>{count(data.open_missing_both)}</strong></article></div><p className="sacco-admin-note">Contact gaps are counted separately and may overlap. The shareholder register remains the source of record.</p></section>
      <p className="sacco-admin-report-asof">Live database figures · Updated {asOf} EAT</p>
    </>}
  </section>;
}
