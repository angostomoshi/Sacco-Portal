import { readAdminResponse } from './adminResponse';
import React, { useCallback, useEffect, useState } from 'react';
import { FaRedoAlt } from 'react-icons/fa';

const date = (value) => value ? new Date(value).toLocaleString('en-KE', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Nairobi' }) : 'Not recorded';
const label = (value) => String(value || 'Activity').replace(/[._-]+/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());
const detail = (value) => Object.entries(value || {}).map(([key, item]) => key === 'changes' && item && typeof item === 'object' ? 'Changed: ' + Object.keys(item).map(label).join(', ') : typeof item === 'object' ? label(key) : label(key) + ': ' + String(item)).join(' · ');
export default function AdminAudit() {
  const [page, setPage] = useState(1); const [hasMore, setHasMore] = useState(false);
  const [rows, setRows] = useState([]); const [loading, setLoading] = useState(true); const [error, setError] = useState('');
  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const token = localStorage.getItem('proxyAuthToken');
      const response = await fetch(`/api/v1/admin/audit?limit=50&page=${page}`, { headers: { Accept: 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, credentials: 'include' });
      const result = await readAdminResponse(response); if (!response.ok) throw new Error(result.message || 'Audit history could not be loaded.'); setRows(result.rows || []); setHasMore(Boolean(result.hasMore));
    } catch (reason) { setError(reason.message || 'Audit history could not be loaded.'); setRows([]); }
    finally { setLoading(false); }
  }, [page]);
  useEffect(() => { load(); }, [load]);
  return <section className="sacco-admin-page" aria-labelledby="admin-audit-title">
    <div className="sacco-admin-page-heading"><div><p className="sacco-admin-eyebrow">Administration record</p><h1 id="admin-audit-title">Audit history</h1><p>Recent administration actions recorded by the portal.</p></div><button type="button" className="sacco-admin-button" onClick={load} disabled={loading}><FaRedoAlt aria-hidden="true" />{loading ? 'Refreshing…' : 'Refresh'}</button></div>
    {error && <div className="sacco-admin-alert" role="alert"><strong>Audit history needs attention</strong><span>{error}</span></div>}
    <section className="sacco-admin-table-card"><p className="sacco-admin-scroll-hint">Scroll horizontally to view all columns.</p><div className="sacco-admin-table-wrap" tabIndex={0} role="region" aria-label="Scrollable records"><table><thead><tr><th>Date and time</th><th>Staff member</th><th>Action</th><th>Member number</th><th>Details</th></tr></thead><tbody>{loading ? <tr><td colSpan="5" className="sacco-admin-table-state">Loading audit history…</td></tr> : rows.length ? rows.map((row) => <tr key={row.id}><td>{date(row.created_at)}</td><td><strong>{row.actor_name}</strong><small>{row.actor_email || 'System event'}</small></td><td>{label(row.action)}</td><td>{row.subject_member_no || '—'}</td><td>{row.details && Object.keys(row.details).length ? detail(row.details) : '—'}</td></tr>) : <tr><td colSpan="5" className="sacco-admin-table-state">No administration activity has been recorded yet.</td></tr>}</tbody></table></div><div className="sacco-admin-pagination"><span>Page {page}</span><div><button className="sacco-admin-button" type="button" onClick={() => setPage(page - 1)} disabled={loading || page <= 1}>Previous</button><button className="sacco-admin-button" type="button" onClick={() => setPage(page + 1)} disabled={loading || !hasMore}>Next</button></div></div></section>
  </section>;
}
