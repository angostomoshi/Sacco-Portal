require('dotenv').config();
const crypto = require('crypto');
const nodemailer = require('nodemailer');
const { Pool } = require('pg');

const memberNo = String(process.argv[2] || '').trim().toUpperCase();
if (!process.argv.includes('--send') || !memberNo) {
  console.log('No invitation sent. Usage: node scripts/invite-first-sacco-admin.js MS1109 --send');
  process.exit(0);
}

const pool = new Pool({
  host: process.env.DB_HOST || '192.168.4.10',
  port: Number(process.env.DB_PORT || 5432),
  database: process.env.DB_NAME || 'metrosacco',
  user: process.env.DB_USER || 'centre',
  password: process.env.DB_PASSWORD,
  ssl: false,
  connectionTimeoutMillis: 10000,
});

const token = crypto.randomBytes(32).toString('hex');
const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
const configuredUrl = process.env.PORTAL_PUBLIC_URL || (process.env.NODE_ENV === 'production' ? '' : 'http://localhost:3000');
if (!configuredUrl) throw new Error('Set PORTAL_PUBLIC_URL to the HTTPS SACCO portal address before sending the first staff invitation.');
const origin = new URL(configuredUrl);
if (process.env.NODE_ENV === 'production' && origin.protocol !== 'https:') throw new Error('PORTAL_PUBLIC_URL must use HTTPS in production.');
const activationUrl = new URL('/admin/activate', origin);
activationUrl.hash = token;

async function sendInvite({ email, name, url }) {
  const settings = (await pool.query(
    `SELECT smtp_host, smpt_port, smtp_username, smtp_password, protocols, require_auth, default_sender
     FROM pb_emailserver_settings
     ORDER BY CASE WHEN lower(coalesce(default_sender, '')) = 'sacco@metro-hospital.com' THEN 0
                   WHEN lower(coalesce(smtp_username, '')) = 'sacco@metro-hospital.com' THEN 1
                   ELSE 2 END, company_id NULLS LAST`
  )).rows;
  if (!settings.length) throw new Error('SACCO email sender settings are not configured.');
  const failures = [];
  for (const config of settings) {
    const port = Number(config.smpt_port || 587);
    const secure = port === 465;
    const transport = nodemailer.createTransport({
      host: config.smtp_host,
      port,
      secure,
      requireTLS: !secure && /TLS|START/i.test(String(config.protocols || '')),
      auth: config.require_auth ? { user: config.smtp_username, pass: config.smtp_password } : undefined,
      connectionTimeout: 15000,
      greetingTimeout: 15000,
      socketTimeout: 20000,
    });
    try {
      await transport.sendMail({
        from: config.default_sender || config.smtp_username,
        to: email,
        subject: 'Your Metropolitan Hospital Sacco administrator invitation',
        text: `Hello ${name},\n\nYou have been invited to the Metropolitan Hospital Sacco administration portal. Open the secure link below within 24 hours to verify this invitation and choose your staff password:\n\n${url}\n\nThis staff password is separate from your member account password. If you were not expecting this invitation, please ignore this message and contact the SACCO office.\n\nMetropolitan Hospital Sacco`,
        html: `<div style="font-family:Arial,sans-serif;color:#203443;line-height:1.6;max-width:600px"><h2 style="color:#123f59">Administrator invitation</h2><p>Hello ${name.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))},</p><p>You have been invited to the Metropolitan Hospital Sacco administration portal. Use the secure link below within <strong>24 hours</strong> to verify the invitation and choose your staff password.</p><p><a href="${url}" style="display:inline-block;background:#123f59;color:#fff;padding:12px 18px;border-radius:8px;text-decoration:none;font-weight:bold">Accept invitation</a></p><p>This staff password is separate from your member account password. If you were not expecting this invitation, ignore this message and contact the SACCO office.</p><p>Metropolitan Hospital Sacco</p></div>`,
      });
      return;
    } catch (error) {
      failures.push(`${config.smtp_host}: ${error.code || error.responseCode || 'send failed'}`);
    }
  }
  throw new Error(`All configured email senders failed: ${failures.join('; ')}`);
}

(async () => {
  const client = await pool.connect();
  let email;
  let name;
  let inviteId;
  let staffId;
  try {
    await client.query('BEGIN');
    const users = await client.query(
      `SELECT u.id, u.member_no, lower(trim(u.email)) AS email,
              COALESCE(NULLIF(trim(r.holders_name), ''), upper(trim(u.member_no))) AS name
       FROM pb_users u
       LEFT JOIN LATERAL (
         SELECT holders_name FROM pb_share_register
         WHERE upper(trim(acc_no)) = upper(trim(u.member_no))
         ORDER BY id DESC NULLS LAST LIMIT 1
       ) r ON true
       WHERE upper(trim(u.member_no)) = $1 AND NULLIF(trim(u.email), '') IS NOT NULL
       FOR UPDATE OF u`, [memberNo]);
    if (users.rowCount !== 1) throw new Error(`Expected one member login row with a registered email; found ${users.rowCount}.`);
    const user = users.rows[0];
    email = user.email;
    name = user.name;
    const active = await client.query("SELECT count(*)::int AS count FROM sacco_admin.staff_accounts WHERE status='active'");
    if (active.rows[0].count > 0) throw new Error('An active staff administrator already exists. Use the admin invite screen instead.');
    const existing = await client.query('SELECT id FROM sacco_admin.staff_accounts WHERE lower(trim(email))=$1 OR upper(trim(member_no))=$2 FOR UPDATE', [email, memberNo]);
    if (existing.rowCount) throw new Error('A staff identity already exists for this email or member number.');
    staffId = crypto.randomUUID();
    inviteId = crypto.randomUUID();
    await client.query("INSERT INTO sacco_admin.staff_accounts(id,member_no,name,email,role,status) VALUES($1,$2,$3,$4,'ADMIN','invited')", [staffId, user.member_no, name, email]);
    await client.query("INSERT INTO sacco_admin.staff_invitations(id,staff_id,token_hash,expires_at) VALUES($1,$2,$3,now()+interval '24 hours')", [inviteId, staffId, tokenHash]);
    await client.query("INSERT INTO sacco_admin.audit_log(actor_id,action,subject_member_no,details) VALUES($1,'staff.invitation.created',$2,'{\"role\":\"ADMIN\",\"source\":\"bootstrap\"}'::jsonb)", [staffId, user.member_no]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }

  try {
    await sendInvite({ email, name, url: activationUrl.href });
  } catch (sendError) {
    const cleanup = await pool.connect();
    try {
      await cleanup.query('BEGIN');
      await cleanup.query('DELETE FROM sacco_admin.audit_log WHERE actor_id = $1::uuid AND action = \'staff.invitation.created\'', [staffId]);
      await cleanup.query('DELETE FROM sacco_admin.staff_invitations WHERE id = $1::uuid', [inviteId]);
      await cleanup.query('DELETE FROM sacco_admin.staff_accounts WHERE id = $1::uuid AND status = \'invited\'', [staffId]);
      await cleanup.query('COMMIT');
    } catch (cleanupError) {
      await cleanup.query('ROLLBACK').catch(() => {});
      throw new Error(`${sendError.message}; failed to clean up the unsent invitation`);
    } finally {
      cleanup.release();
    }
    throw sendError;
  }
  console.log(JSON.stringify({ invitationSent: true, memberNo, expiresInHours: 24, recipient: email }));
})().catch(async (error) => {
  console.error('Initial admin invitation was not completed:', error.message);
  process.exitCode = 1;
}).finally(() => pool.end());
