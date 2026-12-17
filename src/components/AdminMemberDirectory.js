import { readAdminResponse } from './adminResponse';
import React, { useCallback, useEffect, useState } from 'react';
import { FaDownload, FaRedoAlt, FaSearch } from 'react-icons/fa';
import AdminMemberEditor from './AdminMemberEditor';

const number = (value) => new Intl.NumberFormat('en-KE').format(Number(value || 0));
const safeCell = (value) => `"${String(value ?? '').replace(/^[\s]*[=+@-]/, "'$&").replace(/"/g, '""')}"`;

export default function AdminMemberDirectory({ permissions = [] }) {
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState(null);
  const [notice, setNotice] = useState('');
  const canEdit = permissions.includes('admin:members:write');

  useEffect(() => { const timer = window.setTimeout(() => { setQuery(search.trim()); setPage(1); }, 250); return () => window.clearTimeout(timer); }, [search]);
  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const token = localStorage.getItem('proxyAuthToken');
      const params = new URLSearchParams({ search: query, page: String(page), pageSize: '25' });
      const response = await fetch(`/api/v1/admin/members?${params}`, { headers: { Accept: 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, credentials: 'include' });
      const result = await readAdminResponse(response);
      if (!response.ok) throw new Error(result.message || 'The member register could not be loaded.');
      setData(result);
    } catch (reason) { setError(reason.message || 'The member register could not be loaded.'); setData(null); }
    finally { setLoading(false); }
  }, [page, query]);
  useEffect(() => { load(); }, [load]);

  const exportAll = async () => {
    setExporting(true); setError('');
    try {
      const token = localStorage.getItem('proxyAuthToken');
      const rows = [];
      let current = 1;
      let total = 0;
      do {
        const params = new URLSearchParams({ search: query, page: String(current), pageSize: '100' });
        const response = await fetch(`/api/v1/admin/members?${params}`, { headers: { Accept: 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, credentials: 'include' });
        const result = await readAdminResponse(response);
        if (!response.ok) throw new Error(result.message || 'The register export could not be prepared.');
        if (!Array.isArray(result.rows) || !Number.isInteger(result.total) || (result.rows.length === 0 && rows.length < result.total)) {
          throw new Error('The register changed while the export was being prepared. Please try again.');
        }
        rows.push(...result.rows); total = result.total; current += 1;
        if (current > 10000 && rows.length < total) throw new Error('The register is too large to export. Narrow your search and try again.');
      } while (rows.length < total);
      const columns = ['member_no', 'name', 'register_status', 'closed', 'portal_registered', 'email', 'mobile', 'registered_on'];
      const csv = [columns.join(','), ...rows.map((row) => columns.map((column) => safeCell(row[column])).join(','))].join('\r\n');
      const url = URL.createObjectURL(new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }));
      const link = document.createElement('a'); link.href = url; link.download = 'sacco-member-register.csv'; link.click(); URL.revokeObjectURL(url);
    } catch (reason) { setError(reason.message || 'The register export could not be prepared.'); }
    finally { setExporting(false); }
  };

  const totalPages = Math.max(1, Math.ceil(Number(data?.total || 0) / Number(data?.pageSize || 25)));
  if (editing) return <AdminMemberEditor memberNo={editing} onClose={() => setEditing(null)} onSaved={(message) => { setEditing(null); setNotice(message); load(); }} />;
  return <section className="sacco-admin-page" aria-labelledby="admin-members-title">
    <div className="sacco-admin-page-heading"><div><p className="sacco-admin-eyebrow">Live data · SACCO register</p><h1 id="admin-members-title">Member register</h1><p>Review account status and portal registration using the current register.</p></div><div className="sacco-admin-actions"><button type="button" className="sacco-admin-button" onClick={load} disabled={loading}><FaRedoAlt aria-hidden="true" />{loading ? 'Refreshing…' : 'Refresh'}</button><button type="button" className="sacco-admin-button primary" onClick={exportAll} disabled={exporting || !data?.total}><FaDownload aria-hidden="true" />{exporting ? 'Preparing…' : 'Download CSV'}</button></div></div>
    {notice && <div className="sacco-admin-notice" role="status">{notice}</div>}{error && <div className="sacco-admin-alert" role="alert"><strong>Register needs attention</strong><span>{error}</span></div>}
    <div className="sacco-admin-toolbar"><label className="sacco-admin-search"><FaSearch aria-hidden="true" /><span className="sacco-admin-visually-hidden">Search members</span><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search name or member number" /></label><span>{data ? `${number(data.total)} accounts` : 'Loading records…'}</span></div>
    <section className="sacco-admin-table-card" aria-label="Shareholder member accounts"><p className="sacco-admin-scroll-hint">Scroll horizontally to view all columns.</p><div className="sacco-admin-table-wrap" tabIndex={0} role="region" aria-label="Scrollable records"><table><thead><tr><th>Member</th><th>Register status</th><th>Account</th><th>Portal</th><th>Contact</th><th>Registered</th>{canEdit && <th>Actions</th>}</tr></thead><tbody>
      {loading && !data ? <tr><td colSpan={canEdit ? 7 : 6} className="sacco-admin-table-state">Loading the current member register…</td></tr> : data?.rows?.length ? data.rows.map((row) => <tr key={row.member_no}><td><strong>{row.name}</strong><small>Member {row.member_no}</small></td><td>{row.register_status}</td><td><span className={`sacco-admin-badge ${row.closed === true ? 'muted' : row.closed === false ? 'positive' : 'warning'}`}>{row.closed === true ? 'Closed' : row.closed === false ? 'Open' : 'Not confirmed'}</span></td><td><span className={`sacco-admin-badge ${row.portal_registered ? 'positive' : 'muted'}`}>{row.portal_registered ? 'Registered' : 'Not registered'}</span></td><td><span>{row.email || 'Email not recorded'}</span><small>{row.mobile || 'Mobile not recorded'}</small></td><td>{row.registered_on ? new Date(row.registered_on).toLocaleDateString('en-KE', { timeZone: 'UTC' }) : 'Not recorded'}</td>{canEdit && <td><button type="button" className="sacco-admin-button" onClick={() => { setNotice(''); setEditing(row.member_no); }}>Edit record</button></td>}</tr>) : <tr><td colSpan={canEdit ? 7 : 6} className="sacco-admin-table-state">No matching member records were found.</td></tr>}
    </tbody></table></div><div className="sacco-admin-pagination"><span>Page {Math.min(page, totalPages)} of {totalPages}</span><div><button type="button" className="sacco-admin-button" onClick={() => setPage((value) => Math.max(1, value - 1))} disabled={page <= 1 || loading}>Previous</button><button type="button" className="sacco-admin-button" onClick={() => setPage((value) => Math.min(totalPages, value + 1))} disabled={page >= totalPages || loading}>Next</button></div></div></section>
  </section>;
}
