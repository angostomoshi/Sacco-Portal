import { readAdminResponse } from './adminResponse';
import React, { useCallback, useEffect, useState } from 'react';
import { FaPaperPlane, FaRedoAlt, FaSearch, FaShieldAlt, FaUserCheck, FaUserSlash } from 'react-icons/fa';

const roleName = (role) => role === 'SUPER_ADMIN' ? 'Super administrator' : 'Administrator';
const date = (value) => value ? new Date(value).toLocaleString('en-KE', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Nairobi' }) : 'Not recorded';
const authHeaders = () => {
  const token = localStorage.getItem('proxyAuthToken');
  return { Accept: 'application/json', 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) };
};

export default function AdminStaff() {
  const role = String(localStorage.getItem('portalRole') || '').toUpperCase();
  const currentMemberNo = String(localStorage.getItem('memberNumber') || '').toUpperCase();
  const [staff, setStaff] = useState([]); const [members, setMembers] = useState([]);
  const [search, setSearch] = useState(''); const [selected, setSelected] = useState(null);
  const [inviteRole, setInviteRole] = useState('ADMIN'); const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const response = await fetch('/api/v1/admin/staff', { headers: authHeaders(), credentials: 'include' });
      const result = await readAdminResponse(response); if (!response.ok) throw new Error(result.message || 'Staff access could not be loaded.');
      setStaff(result.rows || []);
    } catch (reason) { setError(reason.message || 'Staff access could not be loaded.'); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    const text = search.trim();
    if (!text) { setMembers([]); setSelected(null); return undefined; }
    let active = true;
    const timer = window.setTimeout(async () => {
      try {
        const params = new URLSearchParams({ search: text, page: '1', pageSize: '25' });
        const response = await fetch(`/api/v1/admin/members?${params}`, { headers: authHeaders(), credentials: 'include' });
        const result = await readAdminResponse(response); if (!response.ok) throw new Error(result.message || 'Member lookup failed.');
        if (active) setMembers((result.rows || []).filter((member) => member.portal_registered && member.email));
      } catch (reason) { if (active) setError(reason.message || 'Member lookup failed.'); }
    }, 250);
    return () => { active = false; window.clearTimeout(timer); };
  }, [search]);

  const invite = async (event) => {
    event.preventDefault(); if (!selected || busy) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const response = await fetch('/api/v1/admin/staff/invite', { method: 'POST', headers: authHeaders(), credentials: 'include', body: JSON.stringify({ memberNo: selected.member_no, role: inviteRole }) });
      const result = await readAdminResponse(response); if (!response.ok) throw new Error(result.message || 'The staff invitation could not be sent.');
      setNotice(result.message || 'Staff invitation sent.'); setSearch(''); setSelected(null); setMembers([]); await load();
    } catch (reason) { setError(reason.message || 'The staff invitation could not be sent.'); }
    finally { setBusy(false); }
  };

  const updateAccess = async (person, changes) => {
    if (busy) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const response = await fetch(`/api/v1/admin/staff/${encodeURIComponent(person.id)}`, { method: 'PATCH', headers: authHeaders(), credentials: 'include', body: JSON.stringify({ role: changes.role || person.role, status: changes.status || person.status }) });
      const result = await readAdminResponse(response); if (!response.ok) throw new Error(result.message || 'Staff access could not be updated.');
      setNotice(result.message || 'Staff access updated.'); await load();
    } catch (reason) { setError(reason.message || 'Staff access could not be updated.'); }
    finally { setBusy(false); }
  };

  return <section className="sacco-admin-page" aria-labelledby="admin-staff-title">
    <div className="sacco-admin-page-heading"><div><p className="sacco-admin-eyebrow">Secure access</p><h1 id="admin-staff-title">Staff and roles</h1><p>Invite staff using their registered member email and review their administration access.</p></div><button type="button" className="sacco-admin-button" onClick={load} disabled={loading}><FaRedoAlt aria-hidden="true" />{loading ? 'Refreshing…' : 'Refresh'}</button></div>
    {error && <div className="sacco-admin-alert" role="alert"><strong>Staff access needs attention</strong><span>{error}</span></div>}
    {notice && <div className="sacco-admin-notice" role="status"><strong>Update complete</strong><span>{notice}</span></div>}
    <div className="sacco-admin-staff-layout">
      <section className="sacco-admin-panel sacco-admin-invite-panel"><div className="sacco-admin-panel-heading"><div><p className="sacco-admin-eyebrow">Add administrator</p><h2>Invite a staff member</h2></div><FaShieldAlt aria-hidden="true" /></div><p className="sacco-admin-note">The invitation goes to the email already registered on the selected member account. The recipient sets their own staff password.</p>
        <form className="sacco-admin-invite-form" onSubmit={invite}><label>Find a member<input value={search} onChange={(event) => { setSearch(event.target.value); setSelected(null); }} placeholder="Search member name or number" autoComplete="off" /></label>
          {search && <div className="sacco-admin-member-options" role="listbox" aria-label="Members with registered portal email">{members.length ? members.map((member) => <button type="button" role="option" aria-selected={selected?.member_no === member.member_no} key={member.member_no} onClick={() => { setSelected(member); setSearch(`${member.name} · ${member.member_no}`); setMembers([]); }}><strong>{member.name}</strong><span>Member {member.member_no} · {member.email}</span></button>) : <p>No registered member email found for this search.</p>}</div>}
          {selected && <div className="sacco-admin-selected-member"><strong>{selected.name}</strong><span>Member {selected.member_no}</span><small>{selected.email}</small></div>}
          <label>Role<select value={inviteRole} onChange={(event) => setInviteRole(event.target.value)}><option value="ADMIN">Administrator</option>{role === 'SUPER_ADMIN' && <option value="SUPER_ADMIN">Super administrator</option>}</select></label>
          {role !== 'SUPER_ADMIN' && <small className="sacco-admin-note">Only a super administrator can grant super administrator access.</small>}
          <button type="submit" className="sacco-admin-button primary" disabled={!selected || busy}><FaPaperPlane aria-hidden="true" />{busy ? 'Sending invitation…' : 'Send invitation'}</button>
        </form>
      </section>
      <section className="sacco-admin-panel sacco-admin-staff-list"><div className="sacco-admin-panel-heading"><div><p className="sacco-admin-eyebrow">Access register</p><h2>Current staff accounts</h2></div><span className="sacco-admin-staff-count">{staff.length}</span></div>
        {loading ? <p className="sacco-admin-table-state">Loading staff accounts…</p> : staff.length ? <div className="sacco-admin-staff-rows">{staff.map((person) => { const self = person.member_no.toUpperCase() === currentMemberNo; return <article key={person.id}><div className="sacco-admin-staff-person"><span className="sacco-admin-avatar" aria-hidden="true">{person.name.split(/\s+/).filter(Boolean).slice(0,2).map((part) => part[0]).join('').toUpperCase()}</span><div><strong>{person.name}</strong><small>Member {person.member_no} · {person.email}</small><small>{roleName(person.role)} · {person.status === 'invited' ? `Invitation expires ${date(person.invitation_expires_at)}` : `Last sign-in ${date(person.last_login_at)}`}</small></div></div><span className={`sacco-admin-badge ${person.status === 'active' ? 'positive' : person.status === 'invited' ? 'warning' : 'muted'}`}>{person.status === 'invited' ? 'Invitation sent' : person.status === 'active' ? 'Active' : 'Suspended'}</span>
          {person.status !== 'invited' && !self && <div className="sacco-admin-staff-actions">{role === 'SUPER_ADMIN' && <select aria-label={`Role for ${person.name}`} value={person.role} onChange={(event) => updateAccess(person, { role: event.target.value })}><option value="ADMIN">Administrator</option><option value="SUPER_ADMIN">Super administrator</option></select>}<button type="button" className="sacco-admin-button" disabled={busy || (person.role === 'SUPER_ADMIN' && role !== 'SUPER_ADMIN')} onClick={() => updateAccess(person, { status: person.status === 'active' ? 'suspended' : 'active' })}>{person.status === 'active' ? <><FaUserSlash aria-hidden="true" />Suspend</> : <><FaUserCheck aria-hidden="true" />Reactivate</>}</button></div>}
          {self && <small className="sacco-admin-self-note">Your account</small>}
        </article>; })}</div> : <p className="sacco-admin-table-state">No staff accounts are recorded.</p>}
      </section>
    </div>
  </section>;
}
