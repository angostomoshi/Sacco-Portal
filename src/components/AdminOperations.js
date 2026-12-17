import { readAdminResponse } from './adminResponse';
import React, { useCallback, useEffect, useState } from 'react';
import { FaRedoAlt, FaSearch } from 'react-icons/fa';

const configurations = {
  loans: { title: 'Loan applications', endpoint: '/api/v1/admin/loans', description: 'Review recorded applications. Approval and disbursement are handled through the office.', search: 'Search member, name or application number' },
  payments: { title: 'Member payments', endpoint: '/api/v1/admin/finance/payments', description: 'Review portal payment records and their accounting status.', search: 'Search member, account or M-Pesa receipt' },
  disbursements: { title: 'M-Pesa disbursements', endpoint: '/api/v1/admin/finance/disbursements', description: 'Review portal disbursement records and their accounting status.', search: 'Search member, loan or M-Pesa transaction' },
};
const text = value => value === null || value === undefined || value === '' ? 'Not recorded' : String(value);
const date = value => value ? String(value).slice(0, 10) : 'Not recorded';
const yesno = value => value === true ? 'Yes' : value === false ? 'No' : 'Not recorded';
const money = value => { const n = Number(value); return value !== null && value !== undefined && value !== '' && Number.isFinite(n) ? `KES ${n.toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : text(value); };

export default function AdminOperations({ kind }) {
  const config = configurations[kind];
  const [search, setSearch] = useState(''); const [query, setQuery] = useState(''); const [page, setPage] = useState(1);
  const [data, setData] = useState(null); const [error, setError] = useState(''); const [loading, setLoading] = useState(true);
  useEffect(() => { setSearch(''); setQuery(''); setPage(1); setData(null); }, [kind]);
  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const token = localStorage.getItem('proxyAuthToken');
      const params = new URLSearchParams({ search: query, page: String(page) });
      const response = await fetch(`${config.endpoint}?${params}`, { headers: { Accept: 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, credentials: 'include' });
      const result = await readAdminResponse(response);
      if (!response.ok) throw new Error(result.message || 'Records could not be loaded.');
      setData(result);
    } catch (err) { setData(null); setError(err.message || 'Records could not be loaded.'); }
    finally { setLoading(false); }
  }, [config.endpoint, page, query]);
  useEffect(() => { load(); }, [load]);
  const cols = kind === 'loans' ? ['Application', 'Member', 'Loan type', 'Requested', 'Date', 'Recorded status', 'Approved', 'Paid'] : ['Date', 'Member', kind === 'payments' ? 'Purpose / account' : 'Loan', 'Amount', 'Provider status', 'Reference', 'Posted to ledger'];
  return <section className="sacco-admin-page" aria-labelledby="operations-title">
    <div className="sacco-admin-page-heading"><div><p className="sacco-admin-eyebrow">SACCO administration</p><h1 id="operations-title">{config.title}</h1><p>{config.description}</p></div><button type="button" className="sacco-admin-button" onClick={load} disabled={loading}><FaRedoAlt aria-hidden="true" /> Refresh</button></div>
    {error && <div className="sacco-admin-alert" role="alert"><strong>Records need attention</strong><span>{error}</span></div>}
    <form className="sacco-admin-toolbar" onSubmit={e => { e.preventDefault(); setPage(1); setQuery(search.trim()); }}><label className="sacco-admin-search"><FaSearch aria-hidden="true" /><span className="sacco-admin-visually-hidden">{config.search}</span><input value={search} onChange={e => setSearch(e.target.value)} placeholder={config.search} /></label><button type="submit" className="sacco-admin-button">Search</button></form>
    <section className="sacco-admin-table-card"><p className="sacco-admin-scroll-hint">Scroll horizontally to view all columns.</p><div className="sacco-admin-table-wrap" tabIndex={0} role="region" aria-label="Scrollable records"><table><thead><tr>{cols.map(column => <th key={column} scope="col">{column}</th>)}</tr></thead><tbody>
      {loading ? <tr><td colSpan={cols.length} className="sacco-admin-table-state">Loading records…</td></tr> : data?.rows?.length ? data.rows.map(row => <tr key={row.id}>{kind === 'loans' ? <><td>{text(row.id)}</td><td><strong>{text(row.member_name)}</strong><small>{text(row.member_no)}</small></td><td>{text(row.loan_type)}</td><td>{money(row.requested_amount)}</td><td>{date(row.application_date)}</td><td>{text(row.loan_status)}</td><td>{yesno(row.approved)}</td><td>{yesno(row.paid)}</td></> : <><td>{date(row.created_at)}</td><td>{text(row.member_no)}</td><td>{kind === 'payments' ? <>{text(row.purpose)}<small>{text(row.account_reference)}</small></> : text(row.loan_no)}</td><td>{money(row.amount)}</td><td>{text(row.status)}{row.result_desc && <small>{row.result_desc}</small>}</td><td>{text(kind === 'payments' ? row.mpesa_receipt_no : row.transaction_id)}</td><td>{yesno(row.ledger_posted)}</td></>}</tr>) : <tr><td colSpan={cols.length} className="sacco-admin-table-state">{error ? 'Records are unavailable.' : 'No matching records found.'}</td></tr>}
    </tbody></table></div><div className="sacco-admin-pagination"><span>Page {page}</span><div><button type="button" className="sacco-admin-button" onClick={() => setPage(page - 1)} disabled={loading || page === 1}>Previous</button><button type="button" className="sacco-admin-button" onClick={() => setPage(page + 1)} disabled={loading || !data?.hasMore}>Next</button></div></div></section>
    {kind !== 'loans' && <p className="sacco-admin-note">Provider status and ledger posting are separate. A provider response does not by itself confirm that an accounting entry was posted.</p>}
  </section>;
}
