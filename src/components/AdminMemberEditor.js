import { readAdminResponse } from './adminResponse';
import React, { useEffect, useState } from 'react';

const headers = () => ({ 'Content-Type': 'application/json', Accept: 'application/json', Authorization: `Bearer ${localStorage.getItem('proxyAuthToken') || ''}` });
const labels = { email_add: 'Register email', tel1: 'Primary phone', tel2: 'Other phone', postal_address: 'Postal address', postal_code: 'Postal code', street: 'Street', locality: 'Locality' };
const limits = { email_add: 100, tel1: 40, tel2: 40, postal_address: 100, postal_code: 50, street: 15, locality: 18 };

export default function AdminMemberEditor({ memberNo, onClose, onSaved }) {
  const [member, setMember] = useState(null);
  const [form, setForm] = useState({});
  const [reason, setReason] = useState('');
  const [password, setPassword] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    fetch(`/api/v1/admin/members/${encodeURIComponent(memberNo)}`, { headers: headers(), credentials: 'include' })
      .then(async (response) => { const result = await readAdminResponse(response); if (!response.ok) throw new Error(result.message); return result.member; })
      .then((record) => { if (active) { setMember(record); setForm({ ...Object.fromEntries(Object.keys(labels).map(key => [key, record[key] || ''])), closed: record.closed == null ? '' : String(record.closed) }); } })
      .catch((failure) => { if (active) setError(failure.message || 'Unable to load this member.'); });
    return () => { active = false; };
  }, [memberNo]);

  const changes = {};
  if (member) {
    Object.keys(labels).forEach((key) => { if ((form[key] || '').trim() !== (member[key] || '')) changes[key] = (form[key] || '').trim(); });
    if (form.closed !== '' && String(member.closed) !== form.closed) changes.closed = form.closed === 'true';
  }
  const save = async (event) => {
    event.preventDefault();
    if (busy || !member || !Object.keys(changes).length || !confirmed) return;
    setBusy(true); setError('');
    try {
      const response = await fetch(`/api/v1/admin/members/${encodeURIComponent(memberNo)}`, { method: 'PATCH', headers: headers(), credentials: 'include', body: JSON.stringify({ changes, reason, password, version: member.version }) });
      const result = await readAdminResponse(response);
      if (!response.ok) throw new Error(result.message || 'Could not update this record.');
      setPassword(''); onSaved(result.message);
    } catch (failure) { setError(failure.message || 'Could not update this record.'); }
    finally { setBusy(false); }
  };
  return <div className="sacco-admin-page sacco-edit-page">
    <section className="sacco-edit-panel" aria-labelledby="sacco-edit-title">
      <div className="sacco-edit-heading"><div><p className="sacco-admin-eyebrow">Member register</p><h2 id="sacco-edit-title">Update member record</h2><p>{member ? `${member.name || 'Member'} · ${member.member_no}` : `Member ${memberNo}`}</p></div><button type="button" className="sacco-admin-button" onClick={onClose} disabled={busy}>Back to member register</button></div>
      {error && <div className="sacco-admin-alert" role="alert">{error}</div>}
      {!member && !error && <p role="status">Loading member record…</p>}
      {member && <form onSubmit={save} className="sacco-edit-form">
        <div className="sacco-edit-summary"><article><span>Member number</span><strong>{member.member_no}</strong></article><article><span>Account status</span><strong>{member.closed === true ? 'Closed' : member.closed === false ? 'Open' : 'Not confirmed'}</strong></article><article><span>Unsaved changes</span><strong>{Object.keys(changes).length}</strong></article></div>
        {[
          { title: 'Contact details', description: 'Details recorded in the SACCO register.', keys: ['email_add', 'tel1', 'tel2'] },
          { title: 'Address', description: 'Update the address supplied by the member.', keys: ['postal_address', 'postal_code', 'street', 'locality'] },
        ].map(group => <fieldset className="sacco-edit-section" key={group.title}><legend>{group.title}</legend><p>{group.description}</p><div className="sacco-edit-grid">{group.keys.map(key => <label key={key}>{labels[key]}<input value={form[key]} maxLength={limits[key]} type={key === 'email_add' ? 'email' : key.startsWith('tel') ? 'tel' : 'text'} onChange={(event) => { setConfirmed(false); setForm({ ...form, [key]: event.target.value }); }} /></label>)}</div></fieldset>)}
        {['email_add', 'tel1', 'tel2'].some(key => key in changes) && <p className="sacco-edit-warning"><strong>Check contact details with the member.</strong> The register email and primary phone are used for verification. Existing portal profile contacts are stored separately and are not updated here.</p>}
        <label>Register account status<select value={form.closed} onChange={(event) => { setConfirmed(false); setForm({ ...form, closed: event.target.value }); }}><option value="">Not confirmed</option><option value="false">Open</option><option value="true">Closed</option></select></label>
        {'closed' in changes && <p className="sacco-edit-warning"><strong>Check the office record first.</strong> This changes the SACCO register status. It does not close a portal login or transfer money or shares.</p>}
        <label>Reason for change<textarea minLength={10} maxLength={100} required value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Explain why the record needs to change" /></label>
        <label>Your staff password<input type="password" autoComplete="current-password" required value={password} onChange={(event) => setPassword(event.target.value)} /></label>
        <label className="sacco-edit-confirm"><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} required />I have checked the member number and the changes above.</label>
        <p className="sacco-admin-note">Changes are recorded in the administration audit history. Register contact changes can affect verification. Existing portal profile contacts are not changed here.</p>
        <button className="sacco-admin-button primary" disabled={busy || !Object.keys(changes).length || !confirmed} type="submit">{busy ? 'Saving…' : 'Save changes'}</button>
      </form>}
    </section>
  </div>;
}
