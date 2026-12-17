require('dotenv').config({
  path: require('path').join(__dirname, '.env'),
  override: true,
});
const { getMpesaRuntime, describeMpesaRequest } = require('./lib/mpesa-runtime');
const express = require('express');
const cors = require('cors');
const axios = require('axios');
const { Pool } = require('pg');
const PDFDocument = require('pdfkit');
const nodemailer = require('nodemailer');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const { resolveInstantLoanPaymentSplit } = require('./lib/instant-loan-payment-split');
const { calculateInstantLoanRepayment } = require('./src/lib/instant-loan-calculation');
const { calculateSharedInstantFacility, INSTANT_FACILITY_MAX_AMOUNT } = require('./lib/instant-facility-limit');
const { normalizePortalRole, hasPortalPermission, ROLE_PERMISSIONS } = require('./lib/admin-rbac');
const { phoneMatches, emailMatches } = require('./lib/auth-contact');
const INSTANT_LOAN_MAX_AMOUNT = INSTANT_FACILITY_MAX_AMOUNT;
const INSTANT_LOAN_APPLICATION_MODE = 'M-Pesa B2C';

const app = express();
const port = 3023;

// CORS configuration
app.use(cors({
  origin: 'http://localhost:3000',
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'Accept', 'Cookie', 'X-Requested-With']
}));

app.use(express.json());

// Disable caching
app.use('/api/v1', (req, res, next) => {
  res.header('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.header('Pragma', 'no-cache');
  res.header('Expires', '0');
  next();
});
app.disable('etag');

// Logging middleware
function maskSensitiveBody(body) {
  if (!body || typeof body !== 'object') {
    return body;
  }

  const masked = { ...body };
  for (const key of Object.keys(masked)) {
    if (/password|token|secret|otp/i.test(key)) {
      masked[key] = '[REDACTED]';
    }
  }
  return masked;
}

app.use((req, res, next) => {
  console.log(`\n?? ${req.method} ${req.url}`);
  if (req.body && Object.keys(req.body).length > 0) {
    console.log(`   Body:`, req.url.startsWith('/api/v1/admin/members/') ? '[REDACTED]' : maskSensitiveBody(req.body));
  }
  next();
});

// Database connection
if (!process.env.DB_PASSWORD) {
  throw new Error('DB_PASSWORD environment variable is required.');
}
const dbPool = new Pool({
  host: process.env.DB_HOST || '192.168.4.10',
  port: process.env.DB_PORT || 5432,
  database: process.env.DB_NAME || 'metrosacco',
  user: process.env.DB_USER || 'centre',
  password: process.env.DB_PASSWORD,
  ssl: false,
  connectionTimeoutMillis: 10000,
});

dbPool.connect((err) => {
  if (err) {
    console.error('? Database connection failed:', err.message);
  } else {
    console.log('? Database connected successfully');
  }
});

const LIVE_API_BASE = process.env.LIVE_API_BASE || 'http://192.168.4.10:8080/api/v1';
const SPRING_API_BASE = process.env.SPRING_API_BASE || 'http://192.168.4.10:8080/api/v1';
const PROXY_JWT_SECRET = process.env.JWT_SECRET;
if (!PROXY_JWT_SECRET) {
  throw new Error('JWT_SECRET environment variable is required.');
}

function isProxyIssuedAuthorization(authHeader) {
  if (!authHeader) return false;
  const match = String(authHeader).match(/^Bearer\s+(.+)$/i);
  if (!match) return false;

  try {
    jwt.verify(match[1], PROXY_JWT_SECRET);
    return true;
  } catch (error) {
    return false;
  }
}

// Real logins are frequently authenticated against the upstream Spring Boot
// service (see /auth/authenticate), which issues its own JWT rather than one
// signed with PROXY_JWT_SECRET. No endpoint in this app verifies that token's
// signature server-side — they all trust the member number supplied in the
// request. requireAuth matches that existing posture: it only requires a
// Bearer token to be present, then trusts the memberNo passed in the request
// body/params rather than a locally-verified claim.
function requireAuth(req, res, next) {
  const authHeader = req.headers.authorization;
  const match = authHeader && String(authHeader).match(/^Bearer\s+(.+)$/i);
  if (!match) {
    return res.status(401).json({ message: 'Authentication required.' });
  }

  const memberNo = normalizeAuthMemberNo(req.body?.memberNo || req.params?.memberNo);
  req.auth = { memberNo };
  return next();
}

function createProxyAuthToken({ memberNo, role = 'USER', userId = null, staffId = null, principalType = 'member', sessionVersion = null }) {
  const normalizedMemberNo = normalizeAuthMemberNo(memberNo);
  return jwt.sign(
    {
      sub: normalizedMemberNo,
      memberNo: normalizedMemberNo,
      role: String(role || 'USER').toUpperCase(),
      userId,
      staffId,
      principalType,
      sessionVersion,
      proxyIssued: true,
    },
    PROXY_JWT_SECRET,
    { expiresIn: '12h' }
  );
}

function requireVerifiedProxyAuth(req, res, next) {
  const authHeader = req.headers.authorization;
  const match = authHeader && String(authHeader).match(/^Bearer\s+(.+)$/i);
  if (!match) {
    return res.status(401).json({ message: 'Authentication required.' });
  }

  try {
    const decoded = jwt.verify(match[1], PROXY_JWT_SECRET);
    const memberNo = normalizeAuthMemberNo(decoded.memberNo || decoded.sub);
    if (!memberNo) {
      return res.status(401).json({ message: 'Invalid authentication token.' });
    }
    req.auth = {
      memberNo,
      role: String(decoded.role || 'USER').toUpperCase(),
      userId: decoded.userId || null,
      staffId: decoded.staffId || null,
      principalType: decoded.principalType || 'member',
      sessionVersion: decoded.sessionVersion,
    };
    return next();
  } catch (error) {
    return res.status(401).json({ message: 'Invalid or expired authentication token.' });
  }
}

function requireAdminPermission(permission) {
  return async (req, res, next) => {
    const staffId = req.auth?.principalType === 'staff' ? req.auth.staffId : null;
    if (!staffId) {
      return res.status(403).json({ message: 'An assigned staff account is required.' });
    }

    try {
      const result = await dbPool.query(
        `SELECT role, session_version
         FROM sacco_admin.staff_accounts
         WHERE id = $1::uuid
           AND upper(trim(member_no)) = $2
           AND status = 'active'
         LIMIT 1`,
        [staffId, req.auth.memberNo]
      );
      if (!result.rows[0]) return res.status(403).json({ message: 'This staff account is inactive or no longer assigned.' });
      if (!Number.isInteger(req.auth.sessionVersion) || req.auth.sessionVersion !== result.rows[0].session_version) return res.status(401).json({ message: 'Your staff session has ended. Please sign in again.' });
      const currentRole = normalizePortalRole(result.rows[0]?.role);
      if (!hasPortalPermission(currentRole, permission)) {
        return res.status(403).json({ message: 'You do not have permission to access this administration area.' });
      }
      req.auth.role = currentRole;
      return next();
    } catch (error) {
      console.error('Unable to verify administration permission:', error.message);
      return res.status(503).json({ message: 'Staff access could not be verified. Please try again.' });
    }
  };
}

function addForwardedAuthorization(forwardHeaders, authHeader) {
  if (!authHeader) return;

  if (isProxyIssuedAuthorization(authHeader)) {
    console.log('   Skipping proxy-issued auth token for upstream request');
    return;
  }

  forwardHeaders['Authorization'] = authHeader;
}

// ============================================
// UTILITY FUNCTIONS
// ============================================
// Convert DD/MM/YYYY format to YYYY-MM-DD for PostgreSQL
function convertDateFormat(dateStr) {
  if (!dateStr) return null;
  
  // Handle multiple formats
  if (dateStr.includes('/')) {
    // DD/MM/YYYY format
    const [day, month, year] = dateStr.split('/');
    return `${year}-${month}-${day}`;
  } else if (dateStr.includes('-') && dateStr.length === 10) {
    // Already in YYYY-MM-DD or DD-MM-YYYY format - check if it's already correct
    const parts = dateStr.split('-');
    if (parts[0].length === 4) {
      // Already YYYY-MM-DD
      return dateStr;
    } else {
      // DD-MM-YYYY format
      const [day, month, year] = parts;
      return `${year}-${month}-${day}`;
    }
  }
  
  return dateStr;
}

function normalizePhoneNumber(phoneNumber) {
  const rawValue = String(phoneNumber || '').trim();
  if (!rawValue) return '';

  const digits = rawValue.replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('254')) return digits;
  if (digits.startsWith('0') && digits.length === 10) return `254${digits.slice(1)}`;
  if (digits.length === 9) return `254${digits}`;
  return digits;
}

// ============================================
// M-PESA (DARAJA) HELPERS
// ============================================
const mpesaRuntime = getMpesaRuntime(process.env);
process.env.MPESA_ENV = mpesaRuntime.environment;
const MPESA_BASE_URL = mpesaRuntime.baseUrl;
console.log('[MPESA] Runtime:', {
  ...mpesaRuntime,
  pid: process.pid,
  stkShortcode: process.env.MPESA_SHORTCODE,
  b2cShortcode: process.env.MPESA_B2C_SHORTCODE,
});

const mpesaTokenCache = new Map();

async function getMpesaAccessToken(options = {}) {
  const cacheKey = options.cacheKey || 'default';
  const cached = mpesaTokenCache.get(cacheKey);
  if (cached?.token && Date.now() < cached.expiresAt - 60000) {
    return cached.token;
  }

  const consumerKey = options.consumerKey || process.env.MPESA_CONSUMER_KEY;
  const consumerSecret = options.consumerSecret || process.env.MPESA_CONSUMER_SECRET;
  if (!consumerKey || !consumerSecret) {
    throw new Error(`${cacheKey === 'b2c' ? 'MPESA_B2C_CONSUMER_KEY / MPESA_B2C_CONSUMER_SECRET' : 'MPESA_CONSUMER_KEY / MPESA_CONSUMER_SECRET'} are not configured.`);
  }

  const auth = Buffer.from(`${consumerKey}:${consumerSecret}`).toString('base64');
  const response = await axios.get(`${MPESA_BASE_URL}/oauth/v1/generate?grant_type=client_credentials`, {
    headers: { Authorization: `Basic ${auth}` },
    timeout: 15000,
  });

  const { access_token: token, expires_in: expiresIn } = response.data;
  mpesaTokenCache.set(cacheKey, {
    token,
    expiresAt: Date.now() + (Number(expiresIn || 3600) * 1000),
  });

  return token;
}

function buildMpesaTimestamp() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return (
    now.getFullYear().toString() +
    pad(now.getMonth() + 1) +
    pad(now.getDate()) +
    pad(now.getHours()) +
    pad(now.getMinutes()) +
    pad(now.getSeconds())
  );
}

function buildMpesaPassword(timestamp) {
  const shortcode = process.env.MPESA_SHORTCODE;
  const passkey = process.env.MPESA_PASSKEY;
  if (!shortcode || !passkey) {
    throw new Error('MPESA_SHORTCODE / MPESA_PASSKEY are not configured.');
  }
  return Buffer.from(`${shortcode}${passkey}${timestamp}`).toString('base64');
}

async function initiateStkPush({ phoneNo, amount, accountReference, transactionDesc }) {
  const shortcode = process.env.MPESA_SHORTCODE;
  const callbackUrl = process.env.MPESA_CALLBACK_URL;
  if (!callbackUrl) {
    throw new Error('MPESA_CALLBACK_URL is not configured.');
  }
  console.log('[MPESA] Request:', describeMpesaRequest(mpesaRuntime, 'STK', shortcode, callbackUrl));

  const accessToken = await getMpesaAccessToken();
  const timestamp = buildMpesaTimestamp();
  const password = buildMpesaPassword(timestamp);
  const callbackSecret = process.env.MPESA_CALLBACK_SECRET;
  const isPortalCallback = /\/api\/v1\/mpesa\/callback\/?$/.test(new URL(callbackUrl).pathname);
  const callbackUrlWithSecret = callbackSecret && isPortalCallback
    ? `${callbackUrl}${callbackUrl.includes('?') ? '&' : '?'}key=${encodeURIComponent(callbackSecret)}`
    : callbackUrl;

  const response = await axios.post(
    `${MPESA_BASE_URL}/mpesa/stkpush/v1/processrequest`,
    {
      BusinessShortCode: shortcode,
      Password: password,
      Timestamp: timestamp,
      TransactionType: 'CustomerPayBillOnline',
      Amount: Math.round(Number(amount)),
      PartyA: phoneNo,
      PartyB: shortcode,
      PhoneNumber: phoneNo,
      CallBackURL: callbackUrlWithSecret,
      AccountReference: String(accountReference).slice(0, 12),
      TransactionDesc: String(transactionDesc || 'Metro Sacco Payment').slice(0, 13),
    },
    {
      headers: { Authorization: `Bearer ${accessToken}` },
      timeout: 20000,
    }
  );

  return response.data;
}

function getB2CConfig() {
  const mpesaCallbackBaseUrl = /\/api\/v1\/mpesa\/callback\/?$/i.test(process.env.MPESA_CALLBACK_URL || '')
    ? process.env.MPESA_CALLBACK_URL.replace(/\/api\/v1\/mpesa\/callback\/?$/i, '')
    : '';
  const resultUrl = process.env.MPESA_B2C_RESULT_URL || (mpesaCallbackBaseUrl ? `${mpesaCallbackBaseUrl}/api/v1/mpesa/b2c/result` : '');
  const timeoutUrl = process.env.MPESA_B2C_TIMEOUT_URL || (mpesaCallbackBaseUrl ? `${mpesaCallbackBaseUrl}/api/v1/mpesa/b2c/timeout` : '');
  const initiatorName = process.env.MPESA_B2C_INITIATOR_NAME;
  const securityCredential = process.env.MPESA_B2C_SECURITY_CREDENTIAL;
  const shortcode = process.env.MPESA_B2C_SHORTCODE || process.env.MPESA_SHORTCODE;
  const consumerKey = process.env.MPESA_B2C_CONSUMER_KEY || process.env.MPESA_CONSUMER_KEY;
  const consumerSecret = process.env.MPESA_B2C_CONSUMER_SECRET || process.env.MPESA_CONSUMER_SECRET;

  return {
    enabled: Boolean(resultUrl && timeoutUrl && initiatorName && securityCredential && shortcode && consumerKey && consumerSecret),
    shortcode,
    initiatorName,
    securityCredential,
    consumerKey,
    consumerSecret,
    resultUrl,
    timeoutUrl,
    commandId: process.env.MPESA_B2C_COMMAND_ID || 'BusinessPayment',
  };
}

async function initiateB2CPayment({ originatorConversationId, phoneNo, amount, remarks, occasion }) {
  const config = getB2CConfig();
  if (!config.enabled) {
    throw new Error('M-Pesa B2C is not fully configured.');
  }
  describeMpesaRequest(mpesaRuntime, 'B2C timeout', config.shortcode, config.timeoutUrl);
  console.log('[MPESA] Request:', describeMpesaRequest(mpesaRuntime, 'B2C', config.shortcode, config.resultUrl));

  const accessToken = await getMpesaAccessToken({
    cacheKey: 'b2c',
    consumerKey: config.consumerKey,
    consumerSecret: config.consumerSecret,
  });
  const response = await axios.post(
    `${MPESA_BASE_URL}/mpesa/b2c/v3/paymentrequest`,
    {
      OriginatorConversationID: originatorConversationId,
      InitiatorName: config.initiatorName,
      SecurityCredential: config.securityCredential,
      CommandID: config.commandId,
      Amount: Math.round(Number(amount)),
      PartyA: config.shortcode,
      PartyB: phoneNo,
      Remarks: String(remarks || 'Emergency Advance').slice(0, 100),
      QueueTimeOutURL: config.timeoutUrl,
      ResultURL: config.resultUrl,
      Occassion: String(occasion || 'Emergency Advance').slice(0, 100),
    },
    {
      headers: { Authorization: `Bearer ${accessToken}` },
      timeout: 20000,
    }
  );

  return response.data;
}

function normalizeProtocol(protocols) {
  return String(protocols || '').trim().toUpperCase();
}

async function getEmailServerSettingsList() {
  const result = await dbPool.query(
    `SELECT smtp_host,
            smpt_port,
            smtp_username,
            smtp_password,
            protocols,
            require_auth,
            smtp_debug,
            default_sender,
            company_id,
            sender_type
     FROM pb_emailserver_settings
     ORDER BY
       CASE
         WHEN lower(coalesce(default_sender, '')) = 'sacco@metro-hospital.com' THEN 0
         WHEN lower(coalesce(smtp_username, '')) = 'sacco@metro-hospital.com' THEN 1
         WHEN lower(coalesce(sender_type, '')) = 'general' THEN 2
         ELSE 3
       END,
       company_id NULLS LAST`
  );

  if (result.rows.length === 0) {
    throw new Error('SMTP settings not configured');
  }

  return result.rows;
}

function formatNairobiDate(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;

  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Nairobi',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);

  const partMap = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${partMap.year}-${partMap.month}-${partMap.day}`;
}

function getMpesaPurposeLabel(purpose) {
  switch (purpose) {
    case 'loan_repayment':
      return 'Loan Repayment';
    case 'withdrawable_deposit':
    case 'savings':
      return 'Withdrawable Deposit';
    case 'member_deposit':
      return 'Savings Deposit';
    default:
      return 'M-Pesa Payment';
  }
}

async function getEmailServerSettings() {
  const settings = await getEmailServerSettingsList();
  return settings[0];
}

function createEmailTransport(emailSettings) {
  const protocol = normalizeProtocol(emailSettings.protocols);
  const port = Number(emailSettings.smpt_port || 587);
  const secure = port === 465;

  return nodemailer.createTransport({
    host: emailSettings.smtp_host,
    port,
    secure,
    requireTLS: !secure && (protocol.includes('TLS') || protocol.includes('START')),
    auth: emailSettings.require_auth ? {
      user: emailSettings.smtp_username,
      pass: emailSettings.smtp_password,
    } : undefined,
    logger: Boolean(emailSettings.smtp_debug),
    debug: Boolean(emailSettings.smtp_debug),
    connectionTimeout: 20000,
    greetingTimeout: 20000,
    socketTimeout: 30000,
  });
}

async function sendWithSmtpFallback(mailOptions) {
  const settingsList = await getEmailServerSettingsList();
  const failures = [];

  for (const emailSettings of settingsList) {
    const sender = emailSettings.default_sender || emailSettings.smtp_username;
    const transport = createEmailTransport(emailSettings);

    try {
      const result = await transport.sendMail({
        ...mailOptions,
        from: sender,
      });
      console.log(`Email sent via ${emailSettings.smtp_host} as ${sender}`);
      return result;
    } catch (error) {
      const safeFailure = `${emailSettings.smtp_host}/${emailSettings.smtp_username}: ${error.code || ''} ${error.responseCode || ''} ${error.message}`.trim();
      failures.push(safeFailure);
      console.error(`Email send failed via ${safeFailure}`);
    }
  }

  throw new Error(`All SMTP senders failed: ${failures.join(' | ')}`);
}

async function sendOtpEmail({ recipientEmail, recipientName, memberNo, otpCode, purpose }) {
  const name = recipientName || 'Member';
  const isCreateAccount = purpose === 'create-account';
  const subject = isCreateAccount ? 'Metro Sacco Account Setup OTP' : 'Metro Sacco Password Reset OTP';
  const actionText = isCreateAccount ? 'create your Metro Sacco portal account' : 'change your Metro Sacco portal password';

  return sendWithSmtpFallback({
    to: recipientEmail,
    subject,
    text: `Hello ${name}

Your Metro Sacco OTP is ${otpCode}.
Use this code to ${actionText} for member number ${memberNo}.

If you did not request this OTP, please ignore this email.

Metro Sacco`,
    html: `
      <div style="font-family: Arial, sans-serif; color: #1f2937; line-height: 1.5;">
        <p>Hello ${name},</p>
        <p>Your Metro Sacco OTP is:</p>
        <p style="font-size: 24px; font-weight: 700; letter-spacing: 4px;">${otpCode}</p>
        <p>Use this code to ${actionText} for member number <strong>${memberNo}</strong>.</p>
        <p>If you did not request this OTP, you can ignore this email.</p>
        <p>Metro Sacco</p>
      </div>
    `,
  });
}

// ============================================
// LOAN APPLICATION EMAIL NOTIFICATIONS
// ============================================
async function sendLoanApplicationEmails({ memberNo, memberName, loanNo, amount, period, repayment, total, payMode, exp = 0, pincome = 0, applicationMode = INSTANT_LOAN_APPLICATION_MODE }) {
  console.log(`\n?? [LOAN EMAIL] Sending loan application notifications for: ${memberNo}`);

  try {
    // 1. Fetch applicant's email from the member register
    const memberResult = await dbPool.query(
      `SELECT COALESCE(NULLIF(m.email_add, ''), '') AS email,
              COALESCE(NULLIF(m.holders_name, ''), $2) AS member_name
       FROM pb_share_register m
       WHERE m.acc_no = $1`,
      [memberNo, memberName]
    );

    const applicantEmail = memberResult.rows[0]?.email || null;
    const applicantName  = memberResult.rows[0]?.member_name || memberName || 'Member';

    // 2. Fetch SMTP settings
    const emailSettings = await getEmailServerSettings();
    const smtpPort  = Number(emailSettings.smpt_port || 587);
    const secure    = smtpPort === 465;
    const protocol  = normalizeProtocol(emailSettings.protocols);
    const sender    = emailSettings.default_sender || emailSettings.smtp_username;

    const transport = nodemailer.createTransport({
      host: emailSettings.smtp_host,
      port: smtpPort,
      secure,
      requireTLS: !secure && (protocol.includes('TLS') || protocol.includes('START')),
      auth: emailSettings.require_auth ? {
        user: emailSettings.smtp_username,
        pass: emailSettings.smtp_password,
      } : undefined,
      logger: Boolean(emailSettings.smtp_debug),
      debug:  Boolean(emailSettings.smtp_debug),
    });

    const appliedDate  = new Date().toLocaleDateString('en-GB', { day: '2-digit', month: 'long', year: 'numeric' });
    const formatKES = (val) => Number(val).toLocaleString('en-KE', { minimumFractionDigits: 2 });

    // -- Applicant confirmation email --------------------------------------
    if (applicantEmail) {
      await transport.sendMail({
        from: sender,
        to: applicantEmail,
        subject: `Metro Sacco – Instant Loan Application Received (${loanNo})`,
        text: [
          `Dear ${applicantName},`,
          ``,
          `Your instant loan application has been received and is pending approval.`,
          ``,
          `LOAN APPLICATION SUMMARY`,
          `---------------------------------`,
          `Loan Number   : ${loanNo}`,
          `Member No     : ${memberNo}`,
          `Pay Mode      : ${payMode || 'N/A'}`,
          `Application Mode: ${applicationMode}`,
          `Monthly Check-off: KES ${formatKES(exp)}`,
          `Monthly Offline : KES ${formatKES(pincome)}`,
          `Amount Applied: KES ${formatKES(amount)}`,
          `Period        : ${period} Month(s)`,
          `Monthly Rep.  : KES ${formatKES(repayment)}`,
          `Total Repay.  : KES ${formatKES(total)}`,
          `Date Applied  : ${appliedDate}`,
          `Status        : Pending Approval`,
          `---------------------------------`,
          ``,
          `You will be notified once the loan has been reviewed. For any queries, please contact the Sacco office.`,
          ``,
          `Metropolitan Hospital Sacco Ltd`,
        ].join('\n'),
        html: `
          <div style="font-family:Arial,sans-serif;color:#1f2937;line-height:1.6;max-width:600px;margin:0 auto">
            <div style="background:#00a3b5;padding:24px 32px;border-radius:8px 8px 0 0">
              <h2 style="color:#ffffff;margin:0;font-size:18px">Metropolitan Hospital Sacco Ltd</h2>
              <p style="color:#e0f7fa;margin:4px 0 0;font-size:13px">Loan Application Received</p>
            </div>
            <div style="background:#ffffff;padding:28px 32px;border:1px solid #e5e7eb;border-top:none">
              <p>Dear <strong>${applicantName}</strong>,</p>
              <p>Your instant loan application has been received and is currently <strong>pending approval</strong>.</p>

              <table style="width:100%;border-collapse:collapse;margin:20px 0;font-size:14px">
                <thead>
                  <tr style="background:#f3f4f6">
                    <th colspan="2" style="text-align:left;padding:10px 14px;border:1px solid #e5e7eb;color:#374151">Loan Application Summary</th>
                  </tr>
                </thead>
                <tbody>
                  <tr><td style="padding:8px 14px;border:1px solid #e5e7eb;color:#6b7280">Loan Number</td>   <td style="padding:8px 14px;border:1px solid #e5e7eb;font-weight:600">${loanNo}</td></tr>
                  <tr style="background:#f9fafb"><td style="padding:8px 14px;border:1px solid #e5e7eb;color:#6b7280">Member No</td>     <td style="padding:8px 14px;border:1px solid #e5e7eb;font-weight:600">${memberNo}</td></tr>
                  <tr><td style="padding:8px 14px;border:1px solid #e5e7eb;color:#6b7280">Pay Mode</td><td style="padding:8px 14px;border:1px solid #e5e7eb;font-weight:600">${payMode || 'N/A'}</td></tr>
                  <tr><td style="padding:8px 14px;border:1px solid #e5e7eb;color:#6b7280">Application Mode</td><td style="padding:8px 14px;border:1px solid #e5e7eb;font-weight:600">${applicationMode}</td></tr>
                  <tr style="background:#f9fafb"><td style="padding:8px 14px;border:1px solid #e5e7eb;color:#6b7280">Monthly Check-off</td><td style="padding:8px 14px;border:1px solid #e5e7eb;font-weight:600">KES ${formatKES(exp)}</td></tr>
                  <tr><td style="padding:8px 14px;border:1px solid #e5e7eb;color:#6b7280">Monthly Offline</td><td style="padding:8px 14px;border:1px solid #e5e7eb;font-weight:600">KES ${formatKES(pincome)}</td></tr>
                  <tr><td style="padding:8px 14px;border:1px solid #e5e7eb;color:#6b7280">Amount Applied</td><td style="padding:8px 14px;border:1px solid #e5e7eb;font-weight:600">KES ${formatKES(amount)}</td></tr>
                  <tr style="background:#f9fafb"><td style="padding:8px 14px;border:1px solid #e5e7eb;color:#6b7280">Period</td>        <td style="padding:8px 14px;border:1px solid #e5e7eb;font-weight:600">${period} Month(s)</td></tr>
                  <tr><td style="padding:8px 14px;border:1px solid #e5e7eb;color:#6b7280">Monthly Repay.</td><td style="padding:8px 14px;border:1px solid #e5e7eb;font-weight:600">KES ${formatKES(repayment)}</td></tr>
                  <tr style="background:#f9fafb"><td style="padding:8px 14px;border:1px solid #e5e7eb;color:#6b7280">Total Repay.</td>  <td style="padding:8px 14px;border:1px solid #e5e7eb;font-weight:600">KES ${formatKES(total)}</td></tr>
                  <tr><td style="padding:8px 14px;border:1px solid #e5e7eb;color:#6b7280">Date Applied</td>  <td style="padding:8px 14px;border:1px solid #e5e7eb">${appliedDate}</td></tr>
                  <tr style="background:#fff7ed"><td style="padding:8px 14px;border:1px solid #e5e7eb;color:#6b7280">Status</td>        <td style="padding:8px 14px;border:1px solid #e5e7eb;font-weight:600;color:#d97706">? Pending Approval</td></tr>
                </tbody>
              </table>

              <p style="font-size:13px;color:#6b7280">You will be notified once the loan has been reviewed. For any queries, please contact the Sacco office.</p>
            </div>
            <div style="background:#f9fafb;padding:14px 32px;border:1px solid #e5e7eb;border-top:none;border-radius:0 0 8px 8px;text-align:center">
              <p style="margin:0;font-size:12px;color:#9ca3af">Metropolitan Hospital Sacco Ltd &mdash; Automated Notification</p>
            </div>
          </div>`,
      });
      console.log(`   ??  Applicant confirmation sent to ${applicantEmail}`);
    } else {
      console.warn(`   ??  No email address found for member ${memberNo} – skipping applicant email`);
    }

    // -- Admin notification email ------------------------------------------
    const ADMIN_EMAILS = ['sacco@metro-hospital.com', 'pwawerun@gmail.com'];
    await transport.sendMail({
      from: sender,
      to: ADMIN_EMAILS.join(', '),
      subject: `[ACTION REQUIRED] New Instant Loan Application – ${memberNo} (${loanNo})`,
      text: [
        `Dear Sacco Administrator,`,
        ``,
        `A new instant loan application has been submitted and requires your approval.`,
        ``,
        `LOAN APPLICATION SUMMARY`,
        `---------------------------------`,
        `Loan Number   : ${loanNo}`,
        `Member No     : ${memberNo}`,
        `Member Name   : ${applicantName}`,
        `Pay Mode      : ${payMode || 'N/A'}`,
        `Application Mode: ${applicationMode}`,
        `Monthly Check-off: KES ${formatKES(exp)}`,
        `Monthly Offline : KES ${formatKES(pincome)}`,
        `Amount Applied: KES ${formatKES(amount)}`,
        `Period        : ${period} Month(s)`,
        `Monthly Rep.  : KES ${formatKES(repayment)}`,
        `Total Repay.  : KES ${formatKES(total)}`,
        `Date Applied  : ${appliedDate}`,
        `Status        : Pending Approval`,
        `---------------------------------`,
        ``,
        `Please log in to the Sacco administration system to review and approve or decline this application.`,
        ``,
        `Metropolitan Hospital Sacco Ltd`,
      ].join('\n'),
      html: `
        <div style="font-family:Arial,sans-serif;color:#1f2937;line-height:1.6;max-width:600px;margin:0 auto">
          <div style="background:#b91c1c;padding:24px 32px;border-radius:8px 8px 0 0">
            <h2 style="color:#ffffff;margin:0;font-size:18px">Metropolitan Hospital Sacco Ltd</h2>
            <p style="color:#fecaca;margin:4px 0 0;font-size:13px">?? Action Required – New Loan Application</p>
          </div>
          <div style="background:#ffffff;padding:28px 32px;border:1px solid #e5e7eb;border-top:none">
            <p>Dear Sacco Administrator,</p>
            <p>A new instant loan application has been submitted and is awaiting your approval:</p>

            <table style="width:100%;border-collapse:collapse;margin:20px 0;font-size:14px">
              <thead>
                <tr style="background:#f3f4f6">
                  <th colspan="2" style="text-align:left;padding:10px 14px;border:1px solid #e5e7eb;color:#374151">Loan Application Summary</th>
                </tr>
              </thead>
              <tbody>
                <tr><td style="padding:8px 14px;border:1px solid #e5e7eb;color:#6b7280">Loan Number</td>   <td style="padding:8px 14px;border:1px solid #e5e7eb;font-weight:600">${loanNo}</td></tr>
                <tr style="background:#f9fafb"><td style="padding:8px 14px;border:1px solid #e5e7eb;color:#6b7280">Member No</td>     <td style="padding:8px 14px;border:1px solid #e5e7eb;font-weight:600">${memberNo}</td></tr>
                <tr><td style="padding:8px 14px;border:1px solid #e5e7eb;color:#6b7280">Member Name</td>   <td style="padding:8px 14px;border:1px solid #e5e7eb;font-weight:600">${applicantName}</td></tr>
                <tr><td style="padding:8px 14px;border:1px solid #e5e7eb;color:#6b7280">Pay Mode</td><td style="padding:8px 14px;border:1px solid #e5e7eb;font-weight:600">${payMode || 'N/A'}</td></tr>
                <tr><td style="padding:8px 14px;border:1px solid #e5e7eb;color:#6b7280">Application Mode</td><td style="padding:8px 14px;border:1px solid #e5e7eb;font-weight:600">${applicationMode}</td></tr>
                <tr style="background:#f9fafb"><td style="padding:8px 14px;border:1px solid #e5e7eb;color:#6b7280">Monthly Check-off</td><td style="padding:8px 14px;border:1px solid #e5e7eb;font-weight:600">KES ${formatKES(exp)}</td></tr>
                <tr><td style="padding:8px 14px;border:1px solid #e5e7eb;color:#6b7280">Monthly Offline</td><td style="padding:8px 14px;border:1px solid #e5e7eb;font-weight:600">KES ${formatKES(pincome)}</td></tr>
                <tr style="background:#f9fafb"><td style="padding:8px 14px;border:1px solid #e5e7eb;color:#6b7280">Amount Applied</td><td style="padding:8px 14px;border:1px solid #e5e7eb;font-weight:600">KES ${formatKES(amount)}</td></tr>
                <tr><td style="padding:8px 14px;border:1px solid #e5e7eb;color:#6b7280">Period</td>        <td style="padding:8px 14px;border:1px solid #e5e7eb;font-weight:600">${period} Month(s)</td></tr>
                <tr style="background:#f9fafb"><td style="padding:8px 14px;border:1px solid #e5e7eb;color:#6b7280">Monthly Repay.</td><td style="padding:8px 14px;border:1px solid #e5e7eb;font-weight:600">KES ${formatKES(repayment)}</td></tr>
                <tr><td style="padding:8px 14px;border:1px solid #e5e7eb;color:#6b7280">Total Repay.</td>  <td style="padding:8px 14px;border:1px solid #e5e7eb;font-weight:600">KES ${formatKES(total)}</td></tr>
                <tr style="background:#f9fafb"><td style="padding:8px 14px;border:1px solid #e5e7eb;color:#6b7280">Date Applied</td>  <td style="padding:8px 14px;border:1px solid #e5e7eb">${appliedDate}</td></tr>
                <tr style="background:#fff7ed"><td style="padding:8px 14px;border:1px solid #e5e7eb;color:#6b7280">Status</td>        <td style="padding:8px 14px;border:1px solid #e5e7eb;font-weight:600;color:#d97706">? Pending Approval</td></tr>
              </tbody>
            </table>

            <p style="font-size:13px">Please log in to the Sacco administration system to review and process this application.</p>
          </div>
          <div style="background:#f9fafb;padding:14px 32px;border:1px solid #e5e7eb;border-top:none;border-radius:0 0 8px 8px;text-align:center">
            <p style="margin:0;font-size:12px;color:#9ca3af">Metropolitan Hospital Sacco Ltd &mdash; Automated Notification</p>
          </div>
        </div>`,
    });
    console.log(`   ??  Admin notification sent to ${ADMIN_EMAILS.join(', ')}`);

  } catch (emailErr) {
    // Email failure must never crash the loan registration flow
    console.error('   ? [LOAN EMAIL] Failed to send loan application emails:', emailErr.message);
  }
}

// ============================================
// M-PESA PAYMENT RECEIPT (PDF + EMAIL)
// ============================================
async function generatePaymentReceiptPdfBuffer({
  organisationName, memberName, memberNo, purpose, accountReference,
  amount, mpesaReceiptNo, saccoReceiptNo, transactionDate, newBalance,
}) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 50, size: 'A4' });
    const chunks = [];
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const formatKES = (val) => Number(val || 0).toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const purposeLabel = getMpesaPurposeLabel(purpose);

    doc.font('Helvetica-Bold').fontSize(14).text(organisationName, { align: 'center' });
    doc.moveDown(0.3);
    doc.font('Helvetica-Bold').fontSize(12).fillColor('#00a3b5').text('M-PESA PAYMENT RECEIPT', { align: 'center' });
    doc.moveDown(1);

    const rows = [
      ['Member Name', memberName || 'N/A'],
      ['Member No', memberNo],
      ['Payment For', purposeLabel],
      ['Account Reference', accountReference],
      ...(saccoReceiptNo ? [['Sacco Receipt No', saccoReceiptNo]] : []),
      ['M-Pesa Receipt No', mpesaReceiptNo || 'N/A'],
      ['Date/Time', transactionDate ? new Date(transactionDate).toLocaleString('en-GB') : new Date().toLocaleString('en-GB')],
      ['Amount Paid (KES)', formatKES(amount)],
    ];
    if (newBalance !== null && newBalance !== undefined) {
      rows.push(['New Balance (KES)', formatKES(newBalance)]);
    }

    doc.font('Helvetica').fontSize(10).fillColor('#111827');
    rows.forEach(([label, value]) => {
      doc.font('Helvetica-Bold').text(`${label}:`, { continued: true, width: 200 });
      doc.font('Helvetica').text(`  ${value}`);
      doc.moveDown(0.4);
    });

    doc.moveDown(1);
    doc.fontSize(8).fillColor('#6b7280').text('This is a computer-generated receipt and does not require a signature.', { align: 'center' });

    doc.end();
  });
}

async function sendPaymentReceiptEmail({ recipientEmail, recipientName, memberNo, purpose, accountReference, amount, mpesaReceiptNo, saccoReceiptNo, pdfBuffer }) {
  const formatKES = (val) => Number(val || 0).toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const purposeLabel = getMpesaPurposeLabel(purpose).toLowerCase();

  return sendWithSmtpFallback({
    to: recipientEmail,
    subject: `Metro Sacco – M-Pesa Payment Receipt (${saccoReceiptNo || mpesaReceiptNo || accountReference})`,
    text: `Dear ${recipientName || 'Member'},\n\nWe have received your M-Pesa ${purposeLabel} of KES ${formatKES(amount)}.${saccoReceiptNo ? ` Sacco receipt: ${saccoReceiptNo}.` : ''} M-Pesa reference: ${mpesaReceiptNo || 'N/A'}. A copy of your receipt is attached.\n\nMetro Sacco`,
    html: `
      <div style="font-family: Arial, sans-serif; color: #1f2937; line-height: 1.5;">
        <p>Dear ${recipientName || 'Member'},</p>
        <p>We have received your M-Pesa ${purposeLabel} of <strong>KES ${formatKES(amount)}</strong>.</p>
        ${saccoReceiptNo ? `<p>Sacco receipt: <strong>${saccoReceiptNo}</strong><br/>M-Pesa reference: <strong>${mpesaReceiptNo || 'N/A'}</strong></p>` : `<p>M-Pesa receipt: <strong>${mpesaReceiptNo || 'N/A'}</strong></p>`}
        <p>A copy of your receipt is attached to this email.</p>
        <p>Metro Sacco</p>
      </div>
    `,
    attachments: [{ filename: `receipt-${mpesaReceiptNo || accountReference}.pdf`, content: pdfBuffer }],
  });
}

async function sendPaymentReceipt({ checkoutRequestId }) {
  const txnResult = await dbPool.query(
    `SELECT * FROM pb_mpesa_transactions WHERE checkout_request_id = $1`,
    [checkoutRequestId]
  );
  const txn = txnResult.rows[0];
  if (!txn || txn.status !== 'success') return;

  const memberResult = await dbPool.query(
    `SELECT holders_name, email_add FROM pb_share_register WHERE acc_no = $1`,
    [txn.member_no]
  );
  const member = memberResult.rows[0] || {};

  const headerResult = await dbPool.query('SELECT header_name FROM pb_header LIMIT 1');
  const organisationName = headerResult.rows[0]?.header_name || 'METROPOLITAN HOSPITAL SACCO LTD';

  let newBalance = null;
  if (txn.purpose === 'withdrawable_deposit' || txn.purpose === 'savings') {
    const balResult = await dbPool.query(
      `SELECT COALESCE(SUM(credit - debit), 0) AS balance FROM ac_wdeposit_payable WHERE account_no = $1`,
      [txn.account_reference]
    );
    newBalance = Number(balResult.rows[0]?.balance || 0);
  } else if (txn.purpose === 'member_deposit') {
    const balResult = await dbPool.query(
      `SELECT COALESCE(SUM(credit - debit), 0) AS balance FROM ac_wdeposit_payable WHERE account_no = $1`,
      [txn.member_no]
    );
    newBalance = Number(balResult.rows[0]?.balance || 0);
  } else {
    const balResult = await dbPool.query(
      `SELECT COALESCE(SUM(balance - credit_bal), 0) AS balance FROM ac_debtors WHERE account_no = $1 AND invoice_no = $2`,
      [txn.member_no, txn.account_reference]
    );
    newBalance = Number(balResult.rows[0]?.balance || 0);
  }

  const pdfBuffer = await generatePaymentReceiptPdfBuffer({
    organisationName,
    memberName: member.holders_name,
    memberNo: txn.member_no,
    purpose: txn.purpose,
    accountReference: txn.account_reference,
    amount: txn.amount,
    mpesaReceiptNo: txn.mpesa_receipt_no,
    saccoReceiptNo: txn.receipt_no && txn.receipt_no !== 'N/A' ? txn.receipt_no : null,
    transactionDate: txn.transaction_date,
    newBalance,
  });

  if (member.email_add) {
    await sendPaymentReceiptEmail({
      recipientEmail: member.email_add,
      recipientName: member.holders_name,
      memberNo: txn.member_no,
      purpose: txn.purpose,
      accountReference: txn.account_reference,
      amount: txn.amount,
      mpesaReceiptNo: txn.mpesa_receipt_no,
      saccoReceiptNo: txn.receipt_no && txn.receipt_no !== 'N/A' ? txn.receipt_no : null,
      pdfBuffer,
    });
  }

  await dbPool.query(
    `UPDATE pb_mpesa_transactions SET receipt_emailed = true, updated_at = now() WHERE id = $1`,
    [txn.id]
  );
}

async function generateEmergencyAdvanceReceiptPdfBuffer({
  organisationName, productName = 'Emergency Advance', memberName, memberNo, loanNo, amount, periodDays,
  periodLabel, chargeLabel = 'Advance Charge', charge, totalRepayable, mpesaReceiptNo, transactionDate,
}) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 50, size: 'A4' });
    const chunks = [];
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const formatKES = (val) => Number(val || 0).toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

    doc.font('Helvetica-Bold').fontSize(14).text(organisationName, { align: 'center' });
    doc.moveDown(0.3);
    doc.font('Helvetica-Bold').fontSize(12).fillColor('#00a3b5').text(`M-PESA ${productName.toUpperCase()} RECEIPT`, { align: 'center' });
    doc.moveDown(1);

    const rows = [
      ['Member Name', memberName || 'N/A'],
      ['Member No', memberNo],
      ['Loan Number', loanNo],
      ['M-Pesa Receipt No', mpesaReceiptNo || 'N/A'],
      ['Date/Time', transactionDate ? new Date(transactionDate).toLocaleString('en-GB') : new Date().toLocaleString('en-GB')],
      ['Amount Disbursed (KES)', formatKES(amount)],
      ['Repayment Period', periodLabel || `${periodDays} day(s)`],
      [`${chargeLabel} (KES)`, formatKES(charge)],
      ['Total Repayable (KES)', formatKES(totalRepayable)],
    ];

    doc.font('Helvetica').fontSize(10).fillColor('#111827');
    rows.forEach(([label, value]) => {
      doc.font('Helvetica-Bold').text(`${label}:`, { continued: true, width: 200 });
      doc.font('Helvetica').text(`  ${value}`);
      doc.moveDown(0.4);
    });

    doc.moveDown(1);
    doc.fontSize(8).fillColor('#6b7280').text('This is a computer-generated receipt and does not require a signature.', { align: 'center' });
    doc.end();
  });
}

async function sendEmergencyAdvanceReceipt({ b2cTransactionId }) {
  const txnResult = await dbPool.query(
    `SELECT id, loan_no, member_no, phone_no, amount, period_days, period_months, product_type, charge, total_repayable,
            transaction_id, ledger_posted_at, receipt_emailed
     FROM pb_mpesa_b2c_transactions
     WHERE id = $1 AND status = 'success'`,
    [b2cTransactionId]
  );
  const txn = txnResult.rows[0];
  if (!txn || txn.receipt_emailed) return;
  const isInstantLoan = txn.product_type === 'instant_loan';
  const productName = isInstantLoan ? 'Instant Loan' : 'Emergency Advance';
  const periodLabel = isInstantLoan ? `${txn.period_months || Math.round(Number(txn.period_days || 0) / 30)} month(s)` : `${txn.period_days} day(s)`;
  const chargeLabel = isInstantLoan ? 'Interest' : 'Advance Charge';

  const memberResult = await dbPool.query(
    `SELECT holders_name, email_add FROM pb_share_register WHERE acc_no = $1`,
    [txn.member_no]
  );
  const member = memberResult.rows[0] || {};
  if (!member.email_add) {
    console.warn(`No email address found for ${txn.member_no}; skipping ${productName} receipt email.`);
    return;
  }

  const headerResult = await dbPool.query('SELECT header_name FROM pb_header LIMIT 1');
  const organisationName = headerResult.rows[0]?.header_name || 'METROPOLITAN HOSPITAL SACCO LTD';
  const formatKES = (val) => Number(val || 0).toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  const pdfBuffer = await generateEmergencyAdvanceReceiptPdfBuffer({
    organisationName,
    productName,
    memberName: member.holders_name,
    memberNo: txn.member_no,
    loanNo: txn.loan_no,
    amount: txn.amount,
    periodDays: txn.period_days,
    periodLabel,
    chargeLabel,
    charge: txn.charge,
    totalRepayable: txn.total_repayable,
    mpesaReceiptNo: txn.transaction_id,
    transactionDate: txn.ledger_posted_at,
  });

  await sendWithSmtpFallback({
    to: member.email_add,
    subject: `Metro Sacco - ${productName} Disbursed (${txn.transaction_id || txn.loan_no})`,
    text: [
      `Dear ${member.holders_name || 'Member'},`,
      ``,
      `Your ${productName} has been disbursed to your registered M-Pesa number.`,
      ``,
      `Loan Number       : ${txn.loan_no}`,
      `Member No         : ${txn.member_no}`,
      `M-Pesa Receipt No : ${txn.transaction_id || 'N/A'}`,
      `Amount Disbursed  : KES ${formatKES(txn.amount)}`,
      `Period            : ${periodLabel}`,
      `${chargeLabel.padEnd(18)}: KES ${formatKES(txn.charge)}`,
      `Total Repayable   : KES ${formatKES(txn.total_repayable)}`,
      ``,
      `A copy of your receipt is attached.`,
      ``,
      `Metro Sacco`,
    ].join('\n'),
    html: `
      <div style="font-family: Arial, sans-serif; color: #1f2937; line-height: 1.5;">
        <p>Dear ${member.holders_name || 'Member'},</p>
        <p>Your <strong>${productName}</strong> has been disbursed to your registered M-Pesa number.</p>
        <table style="width:100%;border-collapse:collapse;margin:18px 0;font-size:14px">
          <tbody>
            <tr><td style="padding:8px;border:1px solid #e5e7eb;color:#6b7280">Loan Number</td><td style="padding:8px;border:1px solid #e5e7eb;font-weight:600">${txn.loan_no}</td></tr>
            <tr><td style="padding:8px;border:1px solid #e5e7eb;color:#6b7280">M-Pesa Receipt No</td><td style="padding:8px;border:1px solid #e5e7eb;font-weight:600">${txn.transaction_id || 'N/A'}</td></tr>
            <tr><td style="padding:8px;border:1px solid #e5e7eb;color:#6b7280">Amount Disbursed</td><td style="padding:8px;border:1px solid #e5e7eb;font-weight:600">KES ${formatKES(txn.amount)}</td></tr>
            <tr><td style="padding:8px;border:1px solid #e5e7eb;color:#6b7280">Period</td><td style="padding:8px;border:1px solid #e5e7eb;font-weight:600">${periodLabel}</td></tr>
            <tr><td style="padding:8px;border:1px solid #e5e7eb;color:#6b7280">${chargeLabel}</td><td style="padding:8px;border:1px solid #e5e7eb;font-weight:600">KES ${formatKES(txn.charge)}</td></tr>
            <tr><td style="padding:8px;border:1px solid #e5e7eb;color:#6b7280">Total Repayable</td><td style="padding:8px;border:1px solid #e5e7eb;font-weight:700">KES ${formatKES(txn.total_repayable)}</td></tr>
          </tbody>
        </table>
        <p>A copy of your receipt is attached to this email.</p>
        <p>Metro Sacco</p>
      </div>
    `,
    attachments: [{ filename: `${isInstantLoan ? 'instant-loan' : 'emergency-advance'}-${txn.transaction_id || txn.loan_no}.pdf`, content: pdfBuffer }],
  });

  await dbPool.query(
    `UPDATE pb_mpesa_b2c_transactions SET receipt_emailed = true, updated_at = now() WHERE id = $1`,
    [txn.id]
  );
}

// ============================================
// DEBUG: Clear all OTPs for a member
// ============================================
// Endpoints handled by THIS proxy server locally (PDF generation etc.)
const LOCAL_ENDPOINTS = [
  '/test',
  '/admin/authenticate',
  '/admin/activate',
  '/auth/registerOtp',
  '/auth/change-password',
  '/auth/register',
  '/auth/authenticate',
  '/loan/eligibility',
  '/loan/apply',
  '/loan/dry-run',
  '/emergency-advance/quote',
  '/emergency-advance/apply',
  '/mpesa/b2c/status',
  '/mpesa/b2c/result',
  '/mpesa/b2c/timeout',
  '/loan-statement-direct',
  '/withdrawable-statement-direct',
  '/mpesa/stkpush',
  '/mpesa/callback',
];

const LOCAL_ENDPOINT_PREFIXES = [
  '/instant/',
  '/loan-applications/',
  '/mpesa/status/',
  '/mpesa/b2c/status/',
  '/savings/',
];

// Endpoints that must go to the Spring Boot backend (port 8080)
const SPRING_ENDPOINTS = [
];

// ============================================
// MIDDLEWARE: Route requests
// ============================================
app.use('/api/v1', async (req, res, next) => {
  console.log(`\n?? Checking path: ${req.path}`);

  // Check if this is a locally-handled endpoint (PDF etc.)
  const isLocalEndpoint =
    LOCAL_ENDPOINTS.some(endpoint => req.path === endpoint) ||
    req.path.startsWith('/admin/') ||
    /^\/member\/[^/]+$/.test(req.path) ||
    LOCAL_ENDPOINT_PREFIXES.some(prefix => req.path.startsWith(prefix));

  if (isLocalEndpoint) {
    console.log(`   ? Handling locally: ${req.path}`);
    return next();
  }

  // Check if this should go to the Spring Boot backend
  const isSpringEndpoint = SPRING_ENDPOINTS.some(endpoint => req.path.startsWith(endpoint));

  if (isSpringEndpoint) {
    console.log(`   ?? FORWARDING to Spring Boot: ${req.path}`);
    try {
      // Map proxy paths to Spring Boot paths
      let springPath = req.path;
      if (req.path === '/auth/change-password') {
        // Frontend POSTs to /auth/change-password, Spring Boot expects PUT /auth/changePassword
        springPath = '/auth/changePassword';
      } else if (req.path === '/loan/apply') {
        springPath = '/instant/register';
      }

      const springUrl = `${SPRING_API_BASE}${springPath}`;
      console.log(`   ?? Spring URL: ${springUrl}`);

      // Map request body fields to Spring Boot's ChangePasswordRequest
      let springBody = req.body;
      if (req.path === '/auth/change-password') {
        springBody = {
          memberNo: req.body.memberNo,
          otp: parseInt(req.body.otp, 10),
          password: req.body.newPassword || req.body.password,
        };
        console.log(`   ?? Mapped body for Spring Boot:`, maskSensitiveBody(springBody));
      }

      // Snapshot original frontend loan fields BEFORE remapping
      let originalLoanBody = req.path === '/loan/apply' ? { ...req.body } : null;

      if (req.path === '/loan/apply') {
        const amount = Number(req.body.loanAmount || 0);
        const period = Number(req.body.periodMonths || 0);
        if (!amount || amount <= 0 || !Number.isInteger(period) || period < 1 || period > 6) {
          return res.status(400).json({ message: 'Enter a valid loan amount and a repayment period from 1 to 6 months.' });
        }
        const calculation = calculateInstantLoanRepayment(amount, period, 4.5);
        const paymentSplit = resolveInstantLoanPaymentSplit(
          req.body.wstation || req.body.payMode || 'N/A',
          calculation.monthlyRepayment,
          req.body.exp,
          req.body.pincome
        );
        if (!paymentSplit.valid) {
          return res.status(400).json({ message: paymentSplit.message, code: 'INVALID_INSTANT_LOAN_PAYMENT_SPLIT' });
        }
        originalLoanBody = {
          ...originalLoanBody,
          interestAmount: calculation.totalInterest,
          totalAmount: calculation.totalAmount,
          monthlyDeduction: calculation.monthlyRepayment,
          exp: paymentSplit.exp,
          pincome: paymentSplit.pincome,
        };
        springBody = {
          memNo: req.body.memberNo,
          memberName: req.body.memberName,
          amount,
          period,
          repayment: calculation.monthlyRepayment,
          total: calculation.totalAmount,
          interest: calculation.totalInterest,
          wstation: paymentSplit.payMode,
          exp: paymentSplit.exp,
          pincome: paymentSplit.pincome,
          applMode: req.body.applicationMode || INSTANT_LOAN_APPLICATION_MODE,
          loanType: 'METRO SACCO INSTANT LOAN',
          loanPurpose: 'METRO SACCO INSTANT LOAN',
          purpose: 'METRO SACCO INSTANT LOAN',
          lpurpose: 'METRO SACCO INSTANT LOAN',
        };
        console.log(`   Mapped loan application body for Spring Boot:`, springBody);
      }

      const forwardHeaders = {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
      };
      addForwardedAuthorization(forwardHeaders, req.headers.authorization);

      // Spring Boot expects PUT for changePassword
      const springMethod = req.path === '/auth/change-password' ? 'PUT' : req.method;

      const response = await axios({
        method: springMethod,
        url: springUrl,
        data: springBody,
        params: req.query,
        headers: forwardHeaders,
        timeout: 30000,
      });

      console.log(`   ? Spring Boot response: ${response.status}`);

      // -- Fire-and-forget email notifications for successful loan application --
      if (req.path === '/loan/apply' && response.status === 201 && originalLoanBody) {
        const createdLoan = response.data || {};
        setImmediate(() => {
          sendLoanApplicationEmails({
            memberNo:  originalLoanBody.memberNo,
            memberName: originalLoanBody.memberName,
            loanNo:    createdLoan.loanNo || createdLoan.loan_no || 'N/A',
            amount:    originalLoanBody.loanAmount,
            period:    originalLoanBody.periodMonths,
            repayment: originalLoanBody.monthlyDeduction,
            total:     originalLoanBody.totalAmount,
            payMode:   originalLoanBody.wstation || originalLoanBody.payMode,
            exp:       originalLoanBody.exp,
            pincome:   originalLoanBody.pincome,
            applicationMode: originalLoanBody.applicationMode || INSTANT_LOAN_APPLICATION_MODE,
          });
        });
        console.log(`   ?? Email notifications queued for loan application`);
      }

      return res.status(response.status).json(response.data);
    } catch (error) {
      console.error(`   ? Spring Boot error:`, error.message);
      if (error.response) {
        return res.status(error.response.status).json(error.response.data);
      }
      return res.status(500).json({ error: 'Spring Boot backend unavailable', message: error.message });
    }
  }

  // Default: Forward to live remote server
  console.log(`   ?? FORWARDING to live server: ${req.path}`);
  try {
    const liveUrl = `${LIVE_API_BASE}${req.path}`;
    console.log(`   ?? Forwarding to: ${liveUrl}`);

    const forwardHeaders = {
      'Content-Type': 'application/json',
      'Accept': 'application/json',
    };
    addForwardedAuthorization(forwardHeaders, req.headers.authorization);
    if (req.headers.cookie) {
      forwardHeaders['Cookie'] = req.headers.cookie;
    }
    if (req.headers['x-xsrf-token']) {
      forwardHeaders['X-XSRF-TOKEN'] = req.headers['x-xsrf-token'];
    }

    const response = await axios({
      method: req.method,
      url: liveUrl,
      data: req.body,
      params: req.query,
      headers: forwardHeaders,
      timeout: 30000,
      withCredentials: true,
    });

    console.log(`   ? Response: ${response.status}`);
    if (response.headers['set-cookie']) {
      res.setHeader('Set-Cookie', response.headers['set-cookie']);
    }
    res.status(response.status).json(response.data);
  } catch (error) {
    console.error('Forwarding error:', error.message);
    if (error.response) {
      res.status(error.response.status).json(error.response.data);
    } else {
      res.status(500).json({ error: 'Failed to connect to live server', message: error.message });
    }
  }
});


// ============================================
// LOCAL AUTH HELPERS
// ============================================
const BCRYPT_ROUNDS = Number(process.env.BCRYPT_ROUNDS || 10);

function normalizeAuthMemberNo(value) {
  return String(value || '').trim().toUpperCase();
}


function getOtpLoggedInFlag(purpose) {
  return String(purpose || '').trim().toLowerCase() === 'create-account' ? false : true;
}

async function getLatestUnusedOtp(memberNo, loggedInFlag = true) {
  const result = await dbPool.query(
    `SELECT id, pass_key, email, cdate
     FROM pb_sacco_passkey
     WHERE member_no = $1
       AND COALESCE(key_used, false) = false
       AND COALESCE(logged_in, loged_in, true) = $2
     ORDER BY cdate DESC NULLS LAST, id DESC
     LIMIT 1`,
    [memberNo, loggedInFlag]
  );

  return result.rows[0] || null;
}

async function verifyLatestOtp({ memberNo, otp, email, loggedInFlag = true }) {
  const normalizedOtp = Number(String(otp || '').trim());
  if (!Number.isFinite(normalizedOtp)) {
    return { ok: false, status: 400, message: 'Invalid OTP. Please check the code sent to your email.' };
  }

  const result = await dbPool.query(
    `SELECT id, pass_key, email, cdate
     FROM pb_sacco_passkey
     WHERE member_no = $1
       AND pass_key = $2
       AND COALESCE(key_used, false) = false
       AND COALESCE(logged_in, loged_in, true) = $3
       AND cdate >= NOW() - INTERVAL '30 minutes'
     ORDER BY cdate DESC NULLS LAST, id DESC
     LIMIT 1`,
    [memberNo, normalizedOtp, loggedInFlag]
  );

  const otpRecord = result.rows[0];
  if (!otpRecord) {
    return { ok: false, status: 400, message: 'Invalid OTP. Please check the latest code sent to your email.' };
  }

  if (email && otpRecord.email && String(otpRecord.email).trim().toLowerCase() !== String(email).trim().toLowerCase()) {
    return { ok: false, status: 400, message: 'This OTP was issued for a different email address. Please request a new OTP.' };
  }

  return { ok: true, otpRecord };
}
async function markMemberOtpsUsed(memberNo) {
  await dbPool.query(
    `UPDATE pb_sacco_passkey
     SET key_used = true
     WHERE member_no = $1
       AND COALESCE(key_used, false) = false`,
    [memberNo]
  );
}

// ============================================
// LOCAL ENDPOINT: AUTHENTICATE
// ============================================
app.post('/api/v1/auth/authenticate', async (req, res) => {
  const memberNo = normalizeAuthMemberNo(req.body?.memberNo || req.body?.username);
  const password = String(req.body?.password || '').trim();

  console.log(`\n?? [LOCAL] Authenticating: ${memberNo}`);

  if (!memberNo || !password) {
    return res.status(400).json({ message: 'Member number and password are required.' });
  }

  try {
    try {
      const springResponse = await axios({
        method: 'POST',
        url: `${SPRING_API_BASE}/auth/authenticate`,
        data: { memberNo, password },
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json',
        },
        timeout: 30000,
      });

      console.log(`   Spring authentication succeeded for ${memberNo}`);
      const body = springResponse.data && typeof springResponse.data === 'object'
        ? springResponse.data
        : { data: springResponse.data };
      // Member credentials never grant staff privileges. Staff use their separate
      // invitation-created identity and password through /admin/authenticate.
      const role = 'USER';
      return res.status(springResponse.status).json({
        ...body,
        role,
        proxyToken: createProxyAuthToken({ memberNo, role, principalType: 'member' }),
      });
    } catch (springError) {
      const status = springError.response?.status;
      const body = springError.response?.data;
      const springMessage = typeof body === 'string'
        ? body
        : body?.message || body?.error || springError.message || '';

      if (status && status < 500 && !/unique result/i.test(springMessage)) {
        return res.status(status).json(body || { message: springMessage || 'Invalid member number or password.' });
      }

      console.warn(`   Spring authentication failed for ${memberNo}; using local duplicate-safe fallback: ${springMessage}`);
    }

    const userResult = await dbPool.query(
      `SELECT id, member_no, email, mobile_no, password, COALESCE(role, 'USER') AS role, input_date
       FROM pb_users
       WHERE upper(trim(member_no)) = $1
       ORDER BY id DESC`,
      [memberNo]
    );

    if (userResult.rows.length === 0) {
      return res.status(401).json({ message: 'Invalid member number or password.' });
    }

    let matchedUser = null;
    for (const user of userResult.rows) {
      if (!user.password) continue;
      try {
        const matches = await bcrypt.compare(password, user.password);
        if (matches) {
          matchedUser = user;
          break;
        }
      } catch (compareError) {
        console.error(`Password compare failed for ${memberNo} row ${user.id}:`, compareError.message);
      }
    }

    if (!matchedUser) {
      return res.status(401).json({ message: 'Invalid member number or password.' });
    }

    const memberResult = await dbPool.query(
      `SELECT acc_no, holders_name, id_no, email_add, tel1
       FROM pb_share_register
       WHERE upper(trim(acc_no)) = $1
       ORDER BY acc_no
       LIMIT 1`,
      [memberNo]
    );

    const member = memberResult.rows[0] || {};
    const role = 'USER';
    const token = createProxyAuthToken({ memberNo: matchedUser.member_no, role, userId: matchedUser.id, principalType: 'member' });

    return res.json({
      success: true,
      token,
      proxyToken: token,
      memberNo: matchedUser.member_no,
      role,
      id: matchedUser.id,
      email: matchedUser.email || member.email_add || '',
      mobileNo: matchedUser.mobile_no || member.tel1 || '',
      holdersName: member.holders_name || matchedUser.member_no,
      message: 'Authentication successful.',
    });
  } catch (error) {
    console.error('? Local authentication failed:', error.message);
    return res.status(500).json({ message: 'Unable to sign in right now. Please try again later.' });
  }
});

// ============================================
// LOCAL ENDPOINT: HEALTH CHECK
// ============================================
const adminSecurity = require('./lib/admin-security').createAdminSecurity({
  pool: dbPool, bcrypt, secret: PROXY_JWT_SECRET, sendMail: sendWithSmtpFallback,
  issueToken: createProxyAuthToken, normalizeMember: normalizeAuthMemberNo,
  normalizeRole: normalizePortalRole, hasPermission: hasPortalPermission,
});
app.post('/api/v1/admin/authenticate', adminSecurity.authenticate);
app.post('/api/v1/admin/authenticate/verify', adminSecurity.verifyLogin);
app.post('/api/v1/admin/password-reset/request', adminSecurity.requestReset);
app.post('/api/v1/admin/password-reset/confirm', adminSecurity.confirmReset);

app.post('/api/v1/admin/activate', async (req, res) => {
  const rawToken = String(req.body?.token || '').trim();
  const password = String(req.body?.password || '');
  if (!/^[a-f0-9]{64}$/i.test(rawToken)) return res.status(400).json({ message: 'This invitation link is invalid. Ask an administrator to send a new one.' });
  if (password.length < 12) return res.status(400).json({ message: 'Choose a password with at least 12 characters.' });

  const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
  const client = await dbPool.connect();
  try {
    await client.query('BEGIN');
    const inviteResult = await client.query(
      `SELECT i.id AS invitation_id, s.id AS staff_id, s.member_no
       FROM sacco_admin.staff_invitations i
       JOIN sacco_admin.staff_accounts s ON s.id = i.staff_id
       WHERE i.token_hash = $1 AND i.consumed_at IS NULL AND i.expires_at > now()
         AND s.status = 'invited'
       FOR UPDATE OF i, s`,
      [tokenHash]
    );
    if (inviteResult.rowCount !== 1) {
      await client.query('ROLLBACK');
      return res.status(400).json({ message: 'This invitation has expired or has already been used. Ask an administrator to send a new one.' });
    }

    const invite = inviteResult.rows[0];
    const passwordHash = await bcrypt.hash(password, 12);
    await client.query(
      `UPDATE sacco_admin.staff_accounts SET password_hash = $2, status = 'active', activated_at = now()
       WHERE id = $1::uuid`,
      [invite.staff_id, passwordHash]
    );
    await client.query('UPDATE sacco_admin.staff_invitations SET consumed_at = now() WHERE id = $1::uuid', [invite.invitation_id]);
    await client.query(
      `INSERT INTO sacco_admin.audit_log(actor_id, action, subject_member_no, details)
       VALUES ($1::uuid, 'staff.invitation.accepted', $2, '{}'::jsonb)`,
      [invite.staff_id, invite.member_no]
    );
    await client.query('COMMIT');
    return res.json({ success: true, message: 'Your staff password is set. You can now sign in to administration.' });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Staff invitation activation failed:', error.message);
    return res.status(503).json({ message: 'We could not activate this invitation right now. Please try again.' });
  } finally {
    client.release();
  }
});

app.get('/api/v1/admin/context', requireVerifiedProxyAuth, requireAdminPermission('admin:overview:read'), async (req, res) => {
  try {
    const result = await dbPool.query("SELECT name, role FROM sacco_admin.staff_accounts WHERE id = $1::uuid AND status = 'active' AND upper(trim(member_no)) = $2", [req.auth.staffId, req.auth.memberNo]);
    if (result.rowCount !== 1) return res.status(403).json({ message: 'This staff account is inactive or no longer assigned.' });
    const role = normalizePortalRole(result.rows[0].role);
    if (!hasPortalPermission(role, 'admin:overview:read')) return res.status(403).json({ message: 'Administration access is not available for this account.' });
    return res.json({ name: result.rows[0].name, role, permissions: ROLE_PERMISSIONS[role] || [] });
  } catch (error) {
    console.error('Unable to load administration context:', error.message);
    return res.status(503).json({ message: 'Administration access could not be verified.' });
  }
});
app.use('/api/v1/admin', require('./lib/admin-operations').createOperationsRouter({ pool: dbPool, authenticate: requireVerifiedProxyAuth, authorize: requireAdminPermission }));

app.get('/api/v1/admin/overview', requireVerifiedProxyAuth, requireAdminPermission('admin:overview:read'), async (req, res) => {
  try {
    const totals = await dbPool.query(
      `SELECT
         COUNT(DISTINCT NULLIF(upper(trim(r.acc_no)), ''))::int AS shareholder_accounts,
         COUNT(DISTINCT NULLIF(upper(trim(r.acc_no)), '')) FILTER (
           WHERE EXISTS (
             SELECT 1 FROM pb_users u
             WHERE upper(trim(u.member_no)) = upper(trim(r.acc_no))
           )
         )::int AS portal_accounts
       FROM pb_share_register r`
    );
    const statuses = await dbPool.query(
      `WITH latest_register AS (
         SELECT DISTINCT ON (upper(trim(acc_no))) acc_no, share_hold_status
         FROM pb_share_register
         WHERE NULLIF(trim(acc_no), '') IS NOT NULL
         ORDER BY upper(trim(acc_no)), id DESC NULLS LAST
       )
       SELECT COALESCE(NULLIF(trim(share_hold_status), ''), 'Not recorded') AS status,
              COUNT(*)::int AS accounts
       FROM latest_register
       GROUP BY 1
       ORDER BY accounts DESC, status ASC`
    );
    const row = totals.rows[0] || { shareholder_accounts: 0, portal_accounts: 0 };
    const shareholderAccounts = Number(row.shareholder_accounts || 0);
    const portalAccounts = Number(row.portal_accounts || 0);
    return res.json({
      asOf: new Date().toISOString(),
      totals: {
        shareholderAccounts,
        portalAccounts,
        notRegistered: Math.max(0, shareholderAccounts - portalAccounts),
        registrationRate: shareholderAccounts ? Math.round((portalAccounts / shareholderAccounts) * 1000) / 10 : 0,
      },
      accountStatuses: statuses.rows.map((item) => ({ status: item.status, accounts: Number(item.accounts || 0) })),
    });
  } catch (error) {
    console.error('Failed to load administration overview:', error.message);
    return res.status(500).json({ message: 'Unable to load the live administration overview right now.' });
  }
});

// Read-only SACCO administration views. All figures are calculated from the
// current share register and portal login table; no report values are seeded.
const ADMIN_REGISTER_CTE = `
  WITH register_rows AS (
    SELECT DISTINCT ON (upper(trim(acc_no)))
           acc_no, holders_name, share_hold_status, closed, email_add, tel1, tel2, date
    FROM pb_share_register
    WHERE NULLIF(trim(acc_no), '') IS NOT NULL
    ORDER BY upper(trim(acc_no)), id DESC NULLS LAST
  ), portal_rows AS (
    SELECT DISTINCT ON (upper(trim(member_no))) member_no, email, mobile_no, input_date
    FROM pb_users
    WHERE NULLIF(trim(member_no), '') IS NOT NULL
    ORDER BY upper(trim(member_no)), input_date DESC NULLS LAST, id DESC
  )`;

app.get('/api/v1/admin/members', requireVerifiedProxyAuth, requireAdminPermission('admin:members:read'), async (req, res) => {
  const search = String(req.query.search || '').trim().slice(0, 100);
  const page = Math.max(1, Math.min(10000, Number.parseInt(req.query.page, 10) || 1));
  const pageSize = Math.max(10, Math.min(100, Number.parseInt(req.query.pageSize, 10) || 25));
  const offset = (page - 1) * pageSize;
  try {
    const result = await dbPool.query(
      `${ADMIN_REGISTER_CTE}
       SELECT r.acc_no AS member_no,
              COALESCE(NULLIF(trim(r.holders_name), ''), 'Name not recorded') AS name,
              COALESCE(NULLIF(trim(r.share_hold_status), ''), 'Not recorded') AS register_status,
              r.closed,
              (u.member_no IS NOT NULL) AS portal_registered,
              COALESCE(NULLIF(trim(u.email), ''), NULLIF(trim(r.email_add), '')) AS email,
              COALESCE(NULLIF(trim(u.mobile_no), ''), NULLIF(trim(r.tel1), ''), NULLIF(trim(r.tel2), '')) AS mobile,
              r.date AS registered_on
       FROM register_rows r
       LEFT JOIN portal_rows u ON upper(trim(u.member_no)) = upper(trim(r.acc_no))
       WHERE ($1::text = '' OR r.acc_no ILIKE '%' || $1::text || '%' OR r.holders_name ILIKE '%' || $1::text || '%')
       ORDER BY r.closed NULLS FIRST, r.holders_name, r.acc_no
       LIMIT $2 OFFSET $3`,
      [search, pageSize, offset]
    );
    const count = await dbPool.query(
      `${ADMIN_REGISTER_CTE}
       SELECT count(*)::int AS total
       FROM register_rows r
       WHERE ($1::text = '' OR r.acc_no ILIKE '%' || $1::text || '%' OR r.holders_name ILIKE '%' || $1::text || '%')`,
      [search]
    );
    return res.json({ page, pageSize, total: Number(count.rows[0]?.total || 0), rows: result.rows });
  } catch (error) {
    console.error('Failed to load administration member directory:', error.message);
    return res.status(500).json({ message: 'Unable to load the current member register.' });
  }
});

app.use('/api/v1/admin/members', require('./lib/admin-member-routes').createMemberAdminRouter({ pool: dbPool, authenticate: requireVerifiedProxyAuth, authorize: requireAdminPermission, bcrypt, hasPermission: hasPortalPermission }));

app.get('/api/v1/admin/reports', requireVerifiedProxyAuth, requireAdminPermission('admin:members:read'), async (req, res) => {
  try {
    const result = await dbPool.query(
      `${ADMIN_REGISTER_CTE}
       SELECT count(*)::int AS total_accounts,
              count(*) FILTER (WHERE r.closed IS FALSE)::int AS open_accounts,
              count(*) FILTER (WHERE r.closed IS TRUE)::int AS closed_accounts,
              count(*) FILTER (WHERE r.closed IS NULL)::int AS status_unconfirmed,
              count(*) FILTER (WHERE r.closed IS FALSE AND u.member_no IS NOT NULL)::int AS open_registered,
              count(*) FILTER (WHERE r.closed IS FALSE AND u.member_no IS NULL)::int AS open_not_registered,
              count(*) FILTER (WHERE r.closed IS TRUE AND u.member_no IS NOT NULL)::int AS closed_registered,
              count(*) FILTER (WHERE r.closed IS TRUE AND u.member_no IS NULL)::int AS closed_not_registered,
              count(*) FILTER (WHERE r.closed IS NULL AND u.member_no IS NOT NULL)::int AS unconfirmed_registered,
              count(*) FILTER (WHERE r.closed IS NULL AND u.member_no IS NULL)::int AS unconfirmed_not_registered,
              count(*) FILTER (WHERE r.closed IS FALSE AND COALESCE(NULLIF(trim(u.email), ''), NULLIF(trim(r.email_add), '')) IS NULL)::int AS open_missing_email,
              count(*) FILTER (WHERE r.closed IS FALSE AND COALESCE(NULLIF(trim(u.mobile_no), ''), NULLIF(trim(r.tel1), ''), NULLIF(trim(r.tel2), '')) IS NULL)::int AS open_missing_mobile,
              count(*) FILTER (WHERE r.closed IS FALSE
                 AND COALESCE(NULLIF(trim(u.email), ''), NULLIF(trim(r.email_add), '')) IS NULL
                 AND COALESCE(NULLIF(trim(u.mobile_no), ''), NULLIF(trim(r.tel1), ''), NULLIF(trim(r.tel2), '')) IS NULL)::int AS open_missing_both
       FROM register_rows r
       LEFT JOIN portal_rows u ON upper(trim(u.member_no)) = upper(trim(r.acc_no))`
    );
    return res.json({ asOf: new Date().toISOString(), ...result.rows[0] });
  } catch (error) {
    console.error('Failed to load administration report:', error.message);
    return res.status(500).json({ message: 'Unable to prepare the current member report.' });
  }
});

app.get('/api/v1/admin/audit', requireVerifiedProxyAuth, requireAdminPermission('admin:audit:read'), async (req, res) => {
  const limit = Math.max(10, Math.min(200, Number.parseInt(req.query.limit, 10) || 50));
  const page = Math.max(1, Math.min(10000, Number.parseInt(req.query.page, 10) || 1));
  const offset = (page - 1) * limit;
  try {
    const result = await dbPool.query(
      `SELECT a.id, a.action, a.subject_member_no, a.details, a.created_at,
              COALESCE(s.name, 'System') AS actor_name, s.email AS actor_email
       FROM sacco_admin.audit_log a
       LEFT JOIN sacco_admin.staff_accounts s ON s.id = a.actor_id
       ORDER BY a.created_at DESC, a.id DESC
       LIMIT $1 OFFSET $2`,
      [limit + 1, offset]
    );
    return res.json({ asOf: new Date().toISOString(), page, hasMore: result.rows.length > limit, rows: result.rows.slice(0, limit) });
  } catch (error) {
    console.error('Failed to load administration audit history:', error.message);
    return res.status(500).json({ message: 'Unable to load the administration audit history.' });
  }
});

app.get('/api/v1/admin/staff', requireVerifiedProxyAuth, requireAdminPermission('admin:roles:manage'), async (req, res) => {
  try {
    const result = await dbPool.query(
      `SELECT s.id, s.member_no, s.name, s.email, s.role, s.status,
              s.created_at, s.activated_at, s.last_login_at,
              i.expires_at AS invitation_expires_at
       FROM sacco_admin.staff_accounts s
       LEFT JOIN LATERAL (
         SELECT expires_at FROM sacco_admin.staff_invitations
         WHERE staff_id = s.id ORDER BY created_at DESC LIMIT 1
       ) i ON true
       ORDER BY CASE s.status WHEN 'active' THEN 0 WHEN 'invited' THEN 1 ELSE 2 END,
                lower(s.name), s.member_no`
    );
    return res.json({ rows: result.rows });
  } catch (error) {
    console.error('Failed to load staff access list:', error.message);
    return res.status(500).json({ message: 'Unable to load the staff access list.' });
  }
});

app.post('/api/v1/admin/staff/invite', requireVerifiedProxyAuth, requireAdminPermission('admin:roles:manage'), async (req, res) => {
  const memberNo = normalizeAuthMemberNo(req.body?.memberNo);
  const requestedRole = normalizePortalRole(req.body?.role || 'ADMIN');
  if (!memberNo || !['ADMIN', 'SUPER_ADMIN'].includes(requestedRole)) {
    return res.status(400).json({ message: 'Choose a registered member and a supported staff role.' });
  }
  if (requestedRole === 'SUPER_ADMIN' && req.auth.role !== 'SUPER_ADMIN') {
    return res.status(403).json({ message: 'Only a super administrator can grant super administrator access.' });
  }

  const baseUrl = process.env.PORTAL_PUBLIC_URL || (process.env.NODE_ENV === 'production' ? '' : 'http://localhost:3000');
  if (!baseUrl) return res.status(503).json({ message: 'Set PORTAL_PUBLIC_URL before sending staff invitations.' });
  let activationUrl;
  try {
    const origin = new URL(baseUrl);
    if (process.env.NODE_ENV === 'production' && origin.protocol !== 'https:') throw new Error('HTTPS is required.');
    activationUrl = new URL('/admin/activate', origin);
  } catch {
    return res.status(503).json({ message: 'The staff invitation website address is not configured correctly.' });
  }

  const token = crypto.randomBytes(32).toString('hex');
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const client = await dbPool.connect();
  let staffId;
  let invitationId;
  let email;
  let name;
  try {
    await client.query('BEGIN');
    const member = await client.query(
      `SELECT u.member_no, lower(trim(u.email)) AS email,
              COALESCE(NULLIF(trim(r.holders_name), ''), upper(trim(u.member_no))) AS name
       FROM pb_users u
       LEFT JOIN LATERAL (
         SELECT holders_name FROM pb_share_register
         WHERE upper(trim(acc_no)) = upper(trim(u.member_no))
         ORDER BY id DESC NULLS LAST LIMIT 1
       ) r ON true
       WHERE upper(trim(u.member_no)) = $1 AND NULLIF(trim(u.email), '') IS NOT NULL
       FOR UPDATE OF u`,
      [memberNo]
    );
    if (member.rowCount !== 1) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: 'A unique portal member with a registered email could not be verified.' });
    }
    email = member.rows[0].email;
    name = member.rows[0].name;
    const duplicate = await client.query(
      `SELECT 1 FROM sacco_admin.staff_accounts
       WHERE upper(trim(member_no)) = upper(trim($1)) OR lower(trim(email)) = lower(trim($2)) LIMIT 1`,
      [member.rows[0].member_no, email]
    );
    if (duplicate.rowCount) {
      await client.query('ROLLBACK');
      return res.status(409).json({ message: 'A staff account already exists for this member or email address.' });
    }

    staffId = crypto.randomUUID();
    invitationId = crypto.randomUUID();
    await client.query(
      `INSERT INTO sacco_admin.staff_accounts(id, member_no, name, email, role, status)
       VALUES ($1::uuid, $2, $3, $4, $5, 'invited')`,
      [staffId, member.rows[0].member_no, name, email, requestedRole]
    );
    await client.query(
      `INSERT INTO sacco_admin.staff_invitations(id, staff_id, token_hash, expires_at)
       VALUES ($1::uuid, $2::uuid, $3, now() + interval '24 hours')`,
      [invitationId, staffId, tokenHash]
    );
    await client.query(
      `INSERT INTO sacco_admin.audit_log(actor_id, action, subject_member_no, details)
       VALUES ($1::uuid, 'staff.invitation.created', $2, jsonb_build_object('role', $3::text))`,
      [req.auth.staffId, member.rows[0].member_no, requestedRole]
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Could not create staff invitation:', error.message);
    return res.status(500).json({ message: 'The staff invitation could not be created.' });
  } finally {
    client.release();
  }

  activationUrl.hash = token;
  const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
  try {
    await sendWithSmtpFallback({
      to: email,
      subject: 'Your Metropolitan Hospital Sacco administrator invitation',
      text: `Hello ${name},\n\nYou have been invited to the Metropolitan Hospital Sacco administration portal. Open this secure link within 24 hours to choose your staff password:\n\n${activationUrl.href}\n\nThis staff password is separate from your member account password. If you were not expecting this invitation, ignore this message and contact the SACCO office.\n\nMetropolitan Hospital Sacco`,
      html: `<div style="font-family:Arial,sans-serif;color:#203443;line-height:1.6;max-width:600px"><h2 style="color:#123f59">Administrator invitation</h2><p>Hello ${escapeHtml(name)},</p><p>You have been invited to the Metropolitan Hospital Sacco administration portal. Use the secure link below within <strong>24 hours</strong> to choose your staff password.</p><p><a href="${escapeHtml(activationUrl.href)}" style="display:inline-block;background:#123f59;color:#fff;padding:12px 18px;border-radius:8px;text-decoration:none;font-weight:bold">Accept invitation</a></p><p>This staff password is separate from your member account password. If you were not expecting this invitation, ignore this message and contact the SACCO office.</p><p>Metropolitan Hospital Sacco</p></div>`,
    });
  } catch (error) {
    const cleanup = await dbPool.connect();
    try {
      await cleanup.query('BEGIN');
      await cleanup.query(`DELETE FROM sacco_admin.audit_log WHERE actor_id = $1::uuid AND subject_member_no = $2 AND action = 'staff.invitation.created'`, [req.auth.staffId, memberNo]);
      await cleanup.query('DELETE FROM sacco_admin.staff_invitations WHERE id = $1::uuid', [invitationId]);
      await cleanup.query("DELETE FROM sacco_admin.staff_accounts WHERE id = $1::uuid AND status = 'invited'", [staffId]);
      await cleanup.query('COMMIT');
    } catch (cleanupError) {
      await cleanup.query('ROLLBACK').catch(() => {});
      console.error('Could not clean up unsent staff invitation:', cleanupError.message);
    } finally { cleanup.release(); }
    console.error('Staff invitation email was not accepted:', error.message);
    return res.status(503).json({ message: 'The invitation could not be delivered. No staff account was activated.' });
  }
  return res.status(201).json({ success: true, message: `Invitation sent to ${email}. The link expires in 24 hours.` });
});

app.patch('/api/v1/admin/staff/:id', requireVerifiedProxyAuth, requireAdminPermission('admin:roles:manage'), async (req, res) => {
  const staffId = String(req.params.id || '');
  const role = normalizePortalRole(req.body?.role);
  const status = String(req.body?.status || '').trim().toLowerCase();
  if (!/^[0-9a-f-]{36}$/i.test(staffId) || !['ADMIN', 'SUPER_ADMIN'].includes(role) || !['active', 'suspended'].includes(status)) {
    return res.status(400).json({ message: 'Choose a valid staff role and active or suspended status.' });
  }
  if (role === 'SUPER_ADMIN' && req.auth.role !== 'SUPER_ADMIN') {
    return res.status(403).json({ message: 'Only a super administrator can grant super administrator access.' });
  }
  if (staffId === req.auth.staffId && (status !== 'active' || role !== req.auth.role)) {
    return res.status(400).json({ message: 'You cannot suspend or change your own staff role.' });
  }
  const client = await dbPool.connect();
  try {
    await client.query('BEGIN');
    const updated = await client.query(
      `UPDATE sacco_admin.staff_accounts SET role = $2, status = $3
       WHERE id = $1::uuid AND status <> 'invited'
         AND (role <> 'SUPER_ADMIN' OR $4::text = 'SUPER_ADMIN')
       RETURNING id, member_no, role, status`,
      [staffId, role, status, req.auth.role]
    );
    if (!updated.rowCount) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: 'The active staff account was not found.' });
    }
    await client.query(
      `INSERT INTO sacco_admin.audit_log(actor_id, action, subject_member_no, details)
       VALUES ($1::uuid, 'staff.access.updated', $2, jsonb_build_object('role', $3::text, 'status', $4::text))`,
      [req.auth.staffId, updated.rows[0].member_no, role, status]
    );
    await client.query('COMMIT');
    return res.json({ success: true, staff: updated.rows[0], message: 'Staff access updated.' });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Failed to update staff access:', error.message);
    return res.status(500).json({ message: 'Staff access could not be updated.' });
  } finally { client.release(); }
});

app.use('/api/v1/admin', (req, res) => res.status(404).json({ message: 'This administration feature is unavailable. Please ask your administrator to check the server update.' }));

app.get('/api/v1/test', (req, res) => {
  return res.json({
    success: true,
    message: 'Proxy server is running',
    database: 'connected',
  });
});

// ============================================
// LOCAL ENDPOINT: REPORT HEADER
// ============================================
app.get('/api/v1/header/:id', async (req, res) => {
  console.log(`\n?? [LOCAL] Fetching report header: ${req.params.id}`);

  try {
    const result = await dbPool.query(
      `SELECT header_name, company_logo, date, id
       FROM pb_header
       WHERE id = $1
       LIMIT 1`,
      [req.params.id]
    );

    const header = result.rows[0] || {};
    return res.json({
      id: header.id || Number(req.params.id),
      organisationName: header.header_name || 'METROPOLITAN HOSPITAL SACCO LTD',
      headerName: header.header_name || 'METROPOLITAN HOSPITAL SACCO LTD',
      companyLogo: header.company_logo || null,
      boxNo: 'P.O. Box 12345',
      postalCode: '00100',
      mainTelNo: '020-1234567',
      email: 'info@metro-sacco.com',
      date: header.date || null,
    });
  } catch (error) {
    console.error('Failed to fetch report header:', error.message);
    return res.status(500).json({ message: 'Unable to fetch report header right now.' });
  }
});

// ============================================
// LOCAL ENDPOINT: WITHDRAWABLE ACCOUNTS
// ============================================
app.get('/api/v1/withDrawable/:memberNo', async (req, res) => {
  const memberNo = normalizeAuthMemberNo(req.params.memberNo);
  console.log(`\n?? [LOCAL] Fetching withdrawable accounts for: ${memberNo}`);

  if (!memberNo) {
    return res.status(400).json({ message: 'Member number is required.' });
  }

  try {
    const result = await dbPool.query(
      `SELECT r.acc_no,
              r.holders_name,
              r.date AS reg_date,
              r.tel1,
              r.email_add,
              r.id_no,
              r.postal_address,
              COALESCE((
                SELECT SUM(COALESCE(p.credit, 0) - COALESCE(p.debit, 0))
                FROM ac_wdeposit_payable p
                WHERE p.account_no = r.acc_no
              ), 0) AS out_standing
       FROM pb_wdeposit_register r
       WHERE upper(trim(r.share_accno)) = $1
       ORDER BY r.date DESC NULLS LAST, r.id DESC`,
      [memberNo]
    );

    const data = result.rows.map((row) => ({
      accNo: row.acc_no,
      holdersName: row.holders_name,
      name: row.holders_name,
      regDate: row.reg_date,
      curDate: new Date().toISOString().slice(0, 10),
      outStanding: Number(row.out_standing || 0),
      tel1: row.tel1,
      emailAdd: row.email_add,
      idNo: row.id_no,
      postalAddress: row.postal_address,
    }));

    return res.json({ success: true, data });
  } catch (error) {
    console.error('Failed to fetch withdrawable accounts:', error.message);
    return res.status(500).json({ message: 'Unable to fetch withdrawable accounts right now.' });
  }
});

// ============================================
// LOCAL ENDPOINT: MEMBER PROFILE
// ============================================
app.get('/api/v1/member/:memberNo', async (req, res) => {
  const memberNo = normalizeAuthMemberNo(req.params.memberNo);
  console.log(`\n?? [LOCAL] Fetching member profile for: ${memberNo}`);

  if (!memberNo) {
    return res.status(400).json({ message: 'Member number is required.' });
  }

  try {
    const memberResult = await dbPool.query(
      `SELECT acc_no,
              holders_name,
              short_name,
              share_hold_status,
              nationality,
              resident,
              id_no,
              tel1,
              tel2,
              payroll_no,
              email_add,
              mem_category,
              postal_address,
              postal_code,
              street,
              avenue,
              locality,
              building_name,
              floor_no,
              gender,
              legal_stat,
              dob,
              bank_acc,
              bank_name,
              mode_ofpymt,
              date,
              nok1,
              nok1_pnoneno,
              relation1,
              nok2,
              nok2_pnoneno,
              relation2,
              nok3,
              nok3_pnoneno,
              relation3,
              loan_blacklisted,
              id
       FROM pb_share_register
       WHERE upper(trim(acc_no)) = $1
       ORDER BY id DESC NULLS LAST
       LIMIT 1`,
      [memberNo]
    );

    if (memberResult.rows.length === 0) {
      return res.status(404).json({ message: 'Member record not found.' });
    }

    const member = memberResult.rows[0];
    return res.json({
      ...member,
      accNo: member.acc_no,
      memberNo: member.acc_no,
      holdersName: member.holders_name,
      name: member.holders_name,
      idNo: member.id_no,
      idNumber: member.id_no,
      tel1: member.tel1,
      phone: member.tel1,
      emailAdd: member.email_add,
      email: member.email_add,
      postalAddress: member.postal_address,
      postalCode: member.postal_code,
      memberCategory: member.mem_category,
      joinDate: member.date,
      createdAt: member.date,
      kraPin: null,
    });
  } catch (error) {
    console.error('Failed to fetch local member profile:', error.message);
    return res.status(500).json({ message: 'Unable to fetch member profile right now.' });
  }
});

// ============================================
// LOCAL ENDPOINT: GUARANTOR LIST
// ============================================
app.get('/api/v1/guarantor/:memberNo', async (req, res) => {
  const memberNo = normalizeAuthMemberNo(req.params.memberNo);
  console.log(`\n?? [LOCAL] Fetching guarantor list for: ${memberNo}`);

  if (!memberNo) {
    return res.status(400).json({ message: 'Member number is required.' });
  }

  try {
    const result = await dbPool.query(
      `SELECT loan_no, date as cur_date, lpurpose as loan_purpose, member_name,
              loan_amount as lamount, amt_guaranteed, balance as outstanding, gtype as guarantor_type
       FROM guarantors_view
       WHERE upper(trim(mem_no)) = $1
       ORDER BY date DESC NULLS LAST`,
      [memberNo]
    );

    return res.json({
      success: true,
      data: result.rows.map((row) => ({
        curDate: row.cur_date,
        loanNo: row.loan_no,
        loanPurpose: row.loan_purpose,
        memberName: row.member_name,
        lamount: Number(row.lamount || 0),
        amountGuaranteed: Number(row.amt_guaranteed || 0),
        outstanding: Number(row.outstanding || 0),
        guarantorType: row.guarantor_type,
      })),
    });
  } catch (error) {
    console.error('Failed to fetch guarantor list:', error.message);
    return res.status(500).json({ message: 'Unable to fetch guarantor data right now.' });
  }
});

// ============================================
// LOCAL ENDPOINT: DASHBOARD BALANCE TOTALS
// ============================================
app.get('/api/v1/dividendPayable/sumTotal/:memberNo', async (req, res) => {
  const memberNo = normalizeAuthMemberNo(req.params.memberNo);
  console.log(`\n?? [LOCAL] Fetching dividend payable total for: ${memberNo}`);

  if (!memberNo) {
    return res.status(400).json({ message: 'Member number is required.' });
  }

  try {
    const result = await dbPool.query(
      `SELECT COALESCE(SUM(COALESCE(credit, 0) - COALESCE(debit, 0)), 0) AS balance
       FROM ac_dividends_payable
       WHERE upper(trim(account_no)) = $1`,
      [memberNo]
    );

    const sumTotal = Number(result.rows[0]?.balance || 0);
    return res.json({ success: true, sumTotal, total: sumTotal, balance: sumTotal });
  } catch (error) {
    console.error('Failed to fetch dividend payable total:', error.message);
    return res.status(500).json({ message: 'Unable to fetch dividend payable total right now.' });
  }
});

app.get('/api/v1/shareCapital/sumTotal/:memberNo', async (req, res) => {
  const memberNo = normalizeAuthMemberNo(req.params.memberNo);
  console.log(`\n?? [LOCAL] Fetching share capital total for: ${memberNo}`);

  if (!memberNo) {
    return res.status(400).json({ message: 'Member number is required.' });
  }

  try {
    const result = await dbPool.query(
      `SELECT COALESCE(SUM(REPLACE(credit, ',', '')::numeric), 0) AS balance
       FROM integration.shares_summ_view
       WHERE upper(trim(mem_no)) = $1
         AND deposit = 'Shares'`,
      [memberNo]
    );

    const sumTotal = Number(result.rows[0]?.balance || 0);
    return res.json({ success: true, sumTotal, total: sumTotal, balance: sumTotal });
  } catch (error) {
    console.error('Failed to fetch share capital total:', error.message);
    return res.status(500).json({ message: 'Unable to fetch share capital total right now.' });
  }
});

app.get('/api/v1/savings/sumTotal/:memberNo', async (req, res) => {
  const memberNo = normalizeAuthMemberNo(req.params.memberNo);
  console.log(`\n?? [LOCAL] Fetching savings total for: ${memberNo}`);

  if (!memberNo) {
    return res.status(400).json({ message: 'Member number is required.' });
  }

  try {
    const result = await dbPool.query(
      `WITH savings_entries AS (
         SELECT COALESCE(credit, 0) AS credit, COALESCE(debit, 0) AS debit
         FROM ac_shares_ledger
         WHERE upper(trim(account_no)) = $1
           AND transaction_type ILIKE 'sha%'
         UNION ALL
         SELECT COALESCE(credit, 0) AS credit, COALESCE(debit, 0) AS debit
         FROM ac_wdeposit_payable
         WHERE upper(trim(account_no)) = $1
           AND item ILIKE 'M-Pesa Savings Deposit%'
       )
       SELECT COALESCE(SUM(credit - debit), 0) AS balance
       FROM savings_entries`,
      [memberNo]
    );

    const sumTotal = Number(result.rows[0]?.balance || 0);
    return res.json({ success: true, sumTotal, total: sumTotal, balance: sumTotal });
  } catch (error) {
    console.error('Failed to fetch savings total:', error.message);
    return res.status(500).json({ message: 'Unable to fetch savings total right now.' });
  }
});

// ============================================
// LOCAL ENDPOINT: DIVIDEND STATEMENT
// ============================================
app.get('/api/v1/dividend/:memberNo', async (req, res) => {
  const memberNo = normalizeAuthMemberNo(req.params.memberNo);
  console.log(`\n?? [LOCAL] Fetching dividend statement for: ${memberNo}`);

  if (!memberNo) {
    return res.status(400).json({ message: 'Member number is required.' });
  }

  try {
    const result = await dbPool.query(
      `SELECT date,
              initcap(item) AS item,
              reference_no,
              debit,
              credit,
              SUM(COALESCE(credit, 0) - COALESCE(debit, 0))
                OVER (ORDER BY date ASC NULLS FIRST, id ASC ROWS UNBOUNDED PRECEDING) AS running_balance
       FROM ac_dividends_payable
       WHERE upper(trim(account_no)) = $1
       ORDER BY date ASC NULLS LAST, id ASC`,
      [memberNo]
    );

    const data = result.rows.map((row, index) => ({
      inputDate: row.date,
      narration: row.item || 'Dividend Payment',
      refNo: row.reference_no || `DIV${index + 1}`,
      dividend: Number(row.credit || 0),
      paid: Number(row.debit || 0),
      runningTotal: Number(row.running_balance || 0),
    }));

    return res.json({ success: true, data });
  } catch (error) {
    console.error('Failed to fetch dividend statement:', error.message);
    return res.status(500).json({ message: 'Unable to fetch dividend data right now.' });
  }
});

// ============================================
// LOCAL ENDPOINT: SHARE CAPITAL STATEMENT
// ============================================
app.get('/api/v1/shareCapital/:memberNo', async (req, res) => {
  const memberNo = normalizeAuthMemberNo(req.params.memberNo);
  console.log(`\n?? [LOCAL] Fetching share capital statement for: ${memberNo}`);

  if (!memberNo) {
    return res.status(400).json({ message: 'Member number is required.' });
  }

  try {
    const result = await dbPool.query(
      `SELECT date,
              initcap(item) AS item,
              reference_no,
              debit,
              credit,
              SUM(COALESCE(credit, 0) - COALESCE(debit, 0))
                OVER (ORDER BY date ASC NULLS FIRST, id ASC ROWS UNBOUNDED PRECEDING) AS running_balance
       FROM ac_shares_ledger
       WHERE upper(trim(account_no)) = $1
         AND transaction_type ILIKE 'sha%'
       ORDER BY date ASC NULLS LAST, id ASC`,
      [memberNo]
    );

    const data = result.rows.map((row, index) => ({
      date: row.date,
      item: row.item,
      narration: row.item,
      refNo: row.reference_no || `SH${index + 1}`,
      debit: Number(row.debit || 0),
      credit: Number(row.credit || 0),
      runningAmt: Number(row.running_balance || 0),
    }));

    return res.json({ success: true, data });
  } catch (error) {
    console.error('Failed to fetch share capital statement:', error.message);
    return res.status(500).json({ message: 'Unable to fetch share capital data right now.' });
  }
});

// ============================================
// LOCAL ENDPOINT: SAVINGS (WITHDRAWABLE DEPOSITS) STATEMENT
// ============================================
app.get('/api/v1/savings/:memberNo', async (req, res) => {
  const memberNo = normalizeAuthMemberNo(req.params.memberNo);
  console.log(`\n?? [LOCAL] Fetching savings statement for: ${memberNo}`);

  if (!memberNo) {
    return res.status(400).json({ message: 'Member number is required.' });
  }

  try {
    const result = await dbPool.query(
      `WITH savings_entries AS (
         SELECT date,
                item,
                reference_no,
                debit,
                credit,
                id::text AS sort_key,
                account_no
         FROM ac_shares_ledger
         WHERE upper(trim(account_no)) = $1
           AND transaction_type ILIKE 'sha%'
         UNION ALL
         SELECT date,
                item,
                reference_no,
                debit,
                credit,
                COALESCE(reference_no, receipt_no, '') AS sort_key,
                account_no
         FROM ac_wdeposit_payable
         WHERE upper(trim(account_no)) = $1
           AND item ILIKE 'M-Pesa Savings Deposit%'
       ),
       running_entries AS (
         SELECT date,
                initcap(item) AS item,
                reference_no,
                debit,
                credit,
                account_no,
                sort_key,
                SUM(COALESCE(credit, 0) - COALESCE(debit, 0))
                  OVER (ORDER BY date ASC NULLS FIRST, sort_key ASC ROWS UNBOUNDED PRECEDING) AS running_balance
         FROM savings_entries
       ),
       latest_entries AS (
         SELECT *
         FROM running_entries
         ORDER BY date DESC NULLS LAST, sort_key DESC
         LIMIT 10
       )
       SELECT *,
              (SELECT COALESCE(running_balance, 0)
               FROM running_entries
               ORDER BY date DESC NULLS LAST, sort_key DESC
               LIMIT 1) AS total_balance
       FROM latest_entries
       ORDER BY date DESC NULLS LAST, sort_key DESC`,
      [memberNo]
    );

    const data = result.rows.map((row, index) => ({
      inputDate: formatNairobiDate(row.date) || row.date,
      narration: row.item || 'Savings Transaction',
      refNo: row.reference_no || `SAV${index + 1}`,
      savings: Number(row.credit || 0) - Number(row.debit || 0),
      runningAmt: Number(row.running_balance || 0),
    }));

    const totalSavings = Number(result.rows[0]?.total_balance || 0);
    return res.json({ success: true, data, totalSavings, total: totalSavings, balance: totalSavings });
  } catch (error) {
    console.error('Failed to fetch savings statement:', error.message);
    return res.status(500).json({ message: 'Unable to fetch savings data right now.' });
  }
});

// ============================================
// LOCAL ENDPOINT: CHANGE PASSWORD
// ============================================
app.post('/api/v1/auth/change-password', async (req, res) => {
  const memberNo = normalizeAuthMemberNo(req.body?.memberNo);
  const otp = String(req.body?.otp || '').trim();
  const password = String(req.body?.newPassword || req.body?.password || '').trim();

  console.log(`\n?? [LOCAL] Changing password for: ${memberNo}`);

  if (!memberNo) return res.status(400).json({ message: 'Member number is required.' });
  if (!otp) return res.status(400).json({ message: 'OTP is required.' });
  if (password.length < 4) return res.status(400).json({ message: 'Password must be at least 4 characters long.' });

  try {
    const userResult = await dbPool.query(
      `SELECT id, member_no FROM pb_users WHERE upper(member_no) = $1 ORDER BY id DESC LIMIT 1`,
      [memberNo]
    );

    if (userResult.rows.length === 0) {
      return res.status(404).json({ message: 'Portal account not found for that member number. Please create an account first.' });
    }

    const otpCheck = await verifyLatestOtp({ memberNo, otp });
    if (!otpCheck.ok) {
      return res.status(otpCheck.status).json({ message: otpCheck.message });
    }

    const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
    await dbPool.query(
      `UPDATE pb_users
       SET password = $1,
           otp = $2
       WHERE id = $3`,
      [passwordHash, Number(otp), userResult.rows[0].id]
    );

    await markMemberOtpsUsed(memberNo);

    return res.json({
      success: true,
      message: 'Password changed successfully. You can now log in with your new password.',
    });
  } catch (error) {
    console.error('? Local password change failed:', error.message);
    return res.status(500).json({ message: 'Unable to change password right now. Please try again later.' });
  }
});

// ============================================
// LOCAL ENDPOINT: CREATE PORTAL ACCOUNT
// ============================================
app.post('/api/v1/auth/register', async (req, res) => {
  const memberNo = normalizeAuthMemberNo(req.body?.memberNo);
  const mobileNo = String(req.body?.mobileNo || req.body?.phoneNo || '').trim();
  const email = String(req.body?.email || '').trim();
  const otp = String(req.body?.otp || '').trim();
  const password = String(req.body?.password || req.body?.newPassword || '').trim();

  console.log(`\n?? [LOCAL] Creating portal account for: ${memberNo}`);

  if (!memberNo) return res.status(400).json({ message: 'Member number is required.' });
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ message: 'A valid email address is required.' });
  if (!mobileNo) return res.status(400).json({ message: 'Mobile number is required.' });
  if (!otp) return res.status(400).json({ message: 'OTP is required.' });
  if (password.length < 4) return res.status(400).json({ message: 'Password must be at least 4 characters long.' });

  try {
    const memberResult = await dbPool.query(
      `SELECT acc_no, tel1, email_add
       FROM pb_share_register
       WHERE upper(acc_no) = $1
       ORDER BY acc_no
       LIMIT 1`,
      [memberNo]
    );

    if (memberResult.rows.length === 0) {
      return res.status(404).json({ message: 'Member record not found for that member number.' });
    }

    if (!phoneMatches(mobileNo, memberResult.rows[0].tel1) || !emailMatches(email, memberResult.rows[0].email_add)) {
      return res.status(400).json({ message: 'Your details do not match the registered contacts. Please contact the SACCO office.' });
    }

    const otpCheck = await verifyLatestOtp({
      memberNo,
      otp,
      email,
      loggedInFlag: false,
    });
    if (!otpCheck.ok) {
      return res.status(otpCheck.status).json({ message: otpCheck.message });
    }

    const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
    const existingUser = await dbPool.query(
      `SELECT id FROM pb_users WHERE upper(member_no) = $1 ORDER BY id DESC LIMIT 1`,
      [memberNo]
    );

    if (existingUser.rows.length > 0) {
      await dbPool.query(
        `UPDATE pb_users
         SET email = $1,
             mobile_no = $2,
             otp = $3,
             password = $4,
             role = COALESCE(role, 'USER')
         WHERE id = $5`,
        [email, mobileNo, Number(otp), passwordHash, existingUser.rows[0].id]
      );
    } else {
      const client = await dbPool.connect();
      try {
        await client.query('BEGIN');
        await client.query('LOCK TABLE pb_users IN EXCLUSIVE MODE');
        const nextIdResult = await client.query(`SELECT COALESCE(MAX(id), 0) + 1 AS next_id FROM pb_users`);
        const nextId = nextIdResult.rows[0].next_id;

        await client.query(
          `INSERT INTO pb_users (id, email, member_no, mobile_no, otp, password, role, input_date)
           VALUES ($1, $2, $3, $4, $5, $6, 'USER', CURRENT_DATE)`,
          [nextId, email, memberNo, mobileNo, Number(otp), passwordHash]
        );
        await client.query('COMMIT');
      } catch (insertError) {
        await client.query('ROLLBACK');
        throw insertError;
      } finally {
        client.release();
      }
    }

    await markMemberOtpsUsed(memberNo);

    return res.status(201).json({
      success: true,
      message: 'Account created successfully. You can now log in.',
    });
  } catch (error) {
    console.error('? Local account registration failed:', error.message);
    return res.status(500).json({ message: 'Unable to create the account right now. Please try again later.' });
  }
});
// ============================================
// LOCAL ENDPOINT: REGISTER/SEND OTP
// ============================================
app.post('/api/v1/auth/registerOtp', async (req, res) => {
  const memberNo = normalizeAuthMemberNo(req.body?.memberNo);
  const requestedEmail = String(req.body?.email || '').trim();
  const requestedMobile = String(req.body?.mobileNo || req.body?.phoneNo || '').trim();
  const loggedInFlag = getOtpLoggedInFlag(req.body?.purpose);
  console.log(`\nðŸ“§ [LOCAL] Sending OTP for: ${memberNo}`);

  if (!memberNo) {
    return res.status(400).json({ message: 'Member number is required.' });
  }

  if (requestedEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(requestedEmail)) {
    return res.status(400).json({ message: 'Please enter a valid email address.' });
  }

  try {
    let memberResult;
    if (!loggedInFlag) {
      memberResult = await dbPool.query(
        `SELECT m.acc_no AS member_no, m.email_add AS email,
                COALESCE(NULLIF(m.holders_name, ''), m.acc_no) AS member_name, m.tel1
         FROM pb_share_register m
         WHERE upper(trim(m.acc_no)) = $1
         LIMIT 2`,
        [memberNo]
      );
      if (memberResult.rowCount !== 1 || !emailMatches(requestedEmail, memberResult.rows[0].email) || !phoneMatches(requestedMobile, memberResult.rows[0].tel1)) {
        return res.status(400).json({ message: 'Your details do not match the registered contacts. Please contact the SACCO office.' });
      }
    } else {
      if (requestedEmail || requestedMobile) return res.status(400).json({ message: 'Request a password reset using your member number only.' });
      memberResult = await dbPool.query(
        `SELECT u.member_no,
                COALESCE(NULLIF(m.email_add, ''), NULLIF(u.email, '')) AS email,
                COALESCE(NULLIF(m.holders_name, ''), u.member_no) AS member_name,
                m.tel1
         FROM pb_users u
         LEFT JOIN pb_share_register m ON m.acc_no = u.member_no
         WHERE u.member_no = $1`,
        [memberNo]
      );
    }

    if (memberResult.rows.length === 0) {
      return res.status(404).json({
        message: requestedEmail
          ? 'Member record not found for that member number.'
          : 'Portal account not found for that member number.',
      });
    }

    const member = memberResult.rows[0];
    const smsPhoneNumber = normalizePhoneNumber(member.tel1);
    if (!member.email) {
      return res.status(400).json({ message: 'No email address is registered for this member account.' });
    }

    const existingOtpResult = await dbPool.query(
      `SELECT id, pass_key, cdate
       FROM pb_sacco_passkey
       WHERE member_no = $1
         AND lower(coalesce(email, '')) = lower($2)
         AND COALESCE(logged_in, loged_in, true) = $3
         AND COALESCE(key_used, false) = false
         AND cdate >= NOW() - INTERVAL '10 minutes'
       ORDER BY cdate DESC NULLS LAST, id DESC
       LIMIT 1`,
      [memberNo, member.email, loggedInFlag]
    );

    let otpRecord = existingOtpResult.rows[0];
    const reusedExistingOtp = Boolean(otpRecord);

    if (!otpRecord) {
      await dbPool.query(
        `UPDATE pb_sacco_passkey
         SET key_used = true
         WHERE member_no = $1
           AND COALESCE(logged_in, loged_in, true) = $2
           AND key_used = false`,
        [memberNo, loggedInFlag]
      );

      const insertResult = await dbPool.query(
        `INSERT INTO pb_sacco_passkey (member_no, phone_no, email, logged_in, sms_sent, key_used)
         VALUES ($1, $2, $3, $4, false, false)
         RETURNING id, pass_key, cdate`,
        [memberNo, smsPhoneNumber || member.tel1 || null, member.email, loggedInFlag]
      );

      otpRecord = insertResult.rows[0];
    } else {
      await dbPool.query(
        `UPDATE pb_sacco_passkey
         SET phone_no = COALESCE($2, phone_no),
             sms_sent = false,
             key_used = false
         WHERE id = $1`,
        [otpRecord.id, smsPhoneNumber || null]
      );
      console.log(`   Re-sending existing active OTP ${otpRecord.id} for ${memberNo}`);
    }

    try {
      await sendOtpEmail({
        recipientEmail: member.email,
        recipientName: member.member_name,
        memberNo,
        otpCode: otpRecord.pass_key,
        purpose: req.body?.purpose,
      });
    } catch (emailError) {
      if (!reusedExistingOtp) {
        await dbPool.query(`UPDATE pb_sacco_passkey SET key_used = true WHERE id = $1`, [otpRecord.id]);
      }
      console.error('âŒ Failed to send OTP email:', emailError.message);
      return res.status(500).json({
        message: 'Failed to send OTP email. Please try again.',
      });
    }

    const smsEnabled = Boolean(smsPhoneNumber);
    const deliveryMessage = smsEnabled
      ? `OTP sent successfully. Please check your email or phone number for the code.`
      : `OTP sent successfully. Please check your email for the code.`;

    return res.status(201).json({
      memberNo,
      email: member.email,
      phoneNo: smsEnabled ? smsPhoneNumber : null,
      smsQueued: smsEnabled,
      message: deliveryMessage,
      sentAt: otpRecord.cdate,
    });
  } catch (error) {
    console.error('âŒ OTP email flow failed:', error.message);
    return res.status(500).json({
      message: 'Unable to send OTP right now. Please try again later.',
    });
  }
});

// ============================================
// LOCAL ENDPOINT: INSTANT LOAN APPLICATION
// ============================================
app.post('/api/v1/loan/apply', requireVerifiedProxyAuth, async (req, res) => {
  const {
    memberNo,
    memberName,
    loanAmount,
    periodMonths,
    payMode,
    wstation,
    exp,
    pincome,
  } = req.body || {};

  const INSTANT_LOAN_INTEREST_RATE = 4.5; // % flat, per month

  const amount = Number(loanAmount || 0);
  const period = Number(periodMonths || 0);
  // Interest/total/repayment are always derived server-side from amount and
  // period — client-submitted figures are never trusted, since a stale or
  // tampered value would otherwise be written straight to the ledger.
  const interest = INSTANT_LOAN_INTEREST_RATE;
  const calculation = Number.isFinite(amount) && amount > 0 && Number.isInteger(period) && period > 0
    ? calculateInstantLoanRepayment(amount, period, INSTANT_LOAN_INTEREST_RATE)
    : { totalInterest: 0, totalAmount: 0, monthlyRepayment: 0, roundingAdjustment: 0 };
  const totalInterest = calculation.totalInterest;
  const total = calculation.totalAmount;
  const effectiveCharge = Math.max(0, total - amount);
  const repayment = calculation.monthlyRepayment;
  const normalizedMemberNo = String(memberNo || '').trim();
  const rawPayMode = String(wstation || payMode || 'N/A').trim() || 'N/A';
  const paymentSplit = resolveInstantLoanPaymentSplit(rawPayMode, repayment, exp, pincome);
  const normalizedPayMode = paymentSplit.payMode;

  console.log(`\nðŸ“ [LOCAL] Registering instant loan in pb_saccoloan for: ${normalizedMemberNo}`);

  if (!normalizedMemberNo) {
    return res.status(400).json({ message: 'Member number is required.' });
  }
  if (normalizedMemberNo !== req.auth.memberNo) {
    return res.status(403).json({ success: false, message: 'You can only apply for an Instant Loan on your own account.' });
  }

  if (!amount || amount <= 0 || !Number.isInteger(period) || period < 1 || period > 6) {
    return res.status(400).json({ message: 'Enter a valid loan amount and a repayment period from 1 to 6 months.' });
  }

  if (amount < 1000) {
    return res.status(400).json({ message: 'The minimum instant loan amount is KES 1,000.' });
  }

  const b2cConfig = getB2CConfig();
  if (!b2cConfig.enabled) {
    return res.status(503).json({ success: false, message: 'Instant Loan disbursement is not configured. Please contact the Sacco office.', code: 'MPESA_B2C_NOT_CONFIGURED' });
  }

  const client = await dbPool.connect();

  try {
    await client.query('BEGIN');

    const memberResult = await client.query(
      `SELECT acc_no,
              holders_name,
              id_no,
              email_add,
              tel1,
              postal_address,
              postal_code,
              date AS member_since,
              COALESCE(loan_blacklisted, false) AS loan_blacklisted
       FROM pb_share_register
       WHERE acc_no = $1
       FOR UPDATE`,
      [normalizedMemberNo]
    );

    if (memberResult.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: 'Member record not found.' });
    }

    const member = memberResult.rows[0];
    const formatKES = (value) => Number(value || 0).toLocaleString('en-KE', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });

    const instantLoanCap = INSTANT_LOAN_MAX_AMOUNT;
    const minimumShareCapital = 10000;
    const sixMonthsAgo = new Date();
    sixMonthsAgo.setMonth(sixMonthsAgo.getMonth() - 6);

    const sharedFacility = calculateSharedInstantFacility(
      await getEmergencyAdvanceEligibility(client, normalizedMemberNo)
    );
    const availableInstantLimit = Math.min(instantLoanCap, sharedFacility.availableLimit);

    if (amount > availableInstantLimit) {
      await client.query('ROLLBACK');
      return res.status(400).json({
        message: `Your available Instant Loan limit is KES ${formatKES(availableInstantLimit)}. The combined Instant Loan and Emergency Advance limit is 30% of your savings, capped at KES ${formatKES(instantLoanCap)}, less any active or pending balance.`,
        code: 'INSTANT_FACILITY_LIMIT_EXCEEDED',
        eligibility: { ...sharedFacility, availableInstantLimit, requestedAmount: amount },
      });
    }

    if (!paymentSplit.valid) {
      await client.query('ROLLBACK');
      return res.status(400).json({
        message: paymentSplit.message,
        code: 'INVALID_INSTANT_LOAN_PAYMENT_SPLIT',
      });
    }

    if (member.loan_blacklisted) {
      await client.query('ROLLBACK');
      return res.status(403).json({
        message: 'Your account is currently not eligible for instant loans. Please contact the Sacco office for assistance.',
        code: 'LOAN_BLACKLISTED',
      });
    }

    if (!member.member_since || new Date(member.member_since) > sixMonthsAgo) {
      await client.query('ROLLBACK');
      return res.status(403).json({
        message: 'Instant loans are available to members who have been active for at least 6 months. Please contact the Sacco office if you need help.',
        code: 'MEMBERSHIP_TOO_NEW',
      });
    }

    const eligibilityResult = await client.query(
      `SELECT
         COALESCE((SELECT SUM(COALESCE(credit, 0) - COALESCE(debit, 0))
                   FROM ac_shares_ledger
                   WHERE account_no = $1), 0) AS shares_ledger_balance,
         COALESCE((SELECT SUM(COALESCE(credit, 0) - COALESCE(debit, 0))
                   FROM ac_shares_capital
                   WHERE account_no = $1), 0) AS share_capital,
         COALESCE((SELECT MAX(outstanding)
                   FROM (
                     SELECT SUM(COALESCE(d.balance, 0) - COALESCE(d.credit_bal, 0)) AS outstanding
                     FROM ac_debtors d
                     JOIN pb_saccoloan l ON l.mem_no = d.account_no AND l.loan_no = d.invoice_no
                     WHERE d.account_no = $1
                       AND upper(coalesce(l.lpurpose, d.item, '')) LIKE '%INSTANT LOAN%'
                     GROUP BY d.invoice_no
                     HAVING SUM(COALESCE(d.balance, 0) - COALESCE(d.credit_bal, 0)) > 0
                   ) unpaid_instant_loans), 0) AS active_instant_balance`,
      [normalizedMemberNo]
    );

    const eligibility = eligibilityResult.rows[0] || {};
    const sharesLedgerBalance = Number(eligibility.shares_ledger_balance || 0);
    const shareCapital = Number(eligibility.share_capital || 0);
    const activeInstantBalance = Number(eligibility.active_instant_balance || 0);
    const shareCapitalBasedLimit = sharesLedgerBalance * 3;

    if (shareCapital < minimumShareCapital) {
      await client.query('ROLLBACK');
      return res.status(403).json({
        message: `Instant loan applications require minimum share capital of KES ${formatKES(minimumShareCapital)}. Your current share capital is KES ${formatKES(shareCapital)}.`,
        code: 'INSUFFICIENT_SHARE_CAPITAL',
        eligibility: { shareCapital, requiredShareCapital: minimumShareCapital },
      });
    }

    if (activeInstantBalance > 0) {
      await client.query('ROLLBACK');
      return res.status(409).json({
        message: `You already have an unpaid instant loan balance of KES ${formatKES(activeInstantBalance)}. Please clear it before applying for another instant loan.`,
        code: 'EXISTING_INSTANT_LOAN_BALANCE',
        eligibility: { activeInstantBalance },
      });
    }

    if (sharesLedgerBalance < amount) {
      await client.query('ROLLBACK');
      return res.status(403).json({
        message: `Your share capital balance is KES ${formatKES(sharesLedgerBalance)}. To apply for this instant loan, your share capital should be at least KES ${formatKES(amount)}.`,
        code: 'INSUFFICIENT_SHARE_CAPITAL_BALANCE',
        eligibility: { sharesLedgerBalance, requestedAmount: amount },
      });
    }

    if (amount > shareCapitalBasedLimit) {
      await client.query('ROLLBACK');
      return res.status(403).json({
        message: `Based on your share capital of KES ${formatKES(sharesLedgerBalance)}, your maximum eligible loan is KES ${formatKES(shareCapitalBasedLimit)}. For higher amounts, please contact the Sacco office.`,
        code: 'SHARE_CAPITAL_MULTIPLE_EXCEEDED',
        eligibility: { sharesLedgerBalance, shareCapitalBasedLimit, requestedAmount: amount },
      });
    }

    const configuredTestPhone = process.env.MPESA_ENV !== 'production' ? process.env.MPESA_B2C_TEST_PHONE : '';
    const phoneNumber = normalizePhoneNumber(configuredTestPhone || member.tel1);
    if (!/^254\d{9}$/.test(phoneNumber)) {
      await client.query('ROLLBACK');
      return res.status(400).json({ success: false, message: 'A valid M-Pesa phone number is required for disbursement.' });
    }

    const existingPendingResult = await client.query(
      `SELECT loan_no
       FROM pb_saccoloan
       WHERE mem_no = $1
         AND COALESCE(processed, false) = false
         AND upper(coalesce(lpurpose, '')) = 'METRO SACCO INSTANT LOAN'
       ORDER BY id DESC
       LIMIT 1`,
      [normalizedMemberNo]
    );

    if (existingPendingResult.rows.length > 0) {
      await client.query('ROLLBACK');
      return res.status(409).json({
        message: `You already have a pending Instant Loan disbursement (${existingPendingResult.rows[0].loan_no}). Please wait for M-Pesa confirmation before applying again.`,
        loanNo: existingPendingResult.rows[0].loan_no,
      });
    }

    // pb_saccoloan has ON INSERT rules (loan_no and loan_noupdate) that assign
    // the real loan_no from the DB sequence and flip loan_update to true.
    // The portal inserts NULL for loan_no and reads the DB-assigned value back.
    const startDate = new Date();
    const endDate = new Date(startDate);
    endDate.setMonth(endDate.getMonth() + period);
    const applicantName = memberName || member.holders_name || normalizedMemberNo;

    const insertResult = await client.query(
      `INSERT INTO pb_saccoloan (
         mem_no,
         member_name,
         loan_no,
         postal_address,
         postal_code,
         email_address,
         id_no,
         lpurpose,
         pymt_terms,
         cdate,
         edate,
         amount,
         period,
         repayment,
         interest,
         premium,
         total,
         user_name,
         input_date,
         charge_int,
         processed,
         sms_sent,
         sms_processed,
         wstation,
         exp,
         pincome,
         appl_mode,
         security
       )
       VALUES (
         $1, $2, NULL, $3, $4, $5, $6,
         'METRO SACCO INSTANT LOAN', 'monthly', $7, $8, $9, $10, $11, $12, $11, $13,
         'centre', $7, true, false, false, false, $14, $15, $16, $17, 'Shares'
       )
       RETURNING id`,
      [
        normalizedMemberNo,
        applicantName,
        member.postal_address || null,
        member.postal_code || null,
        member.email_add || null,
        member.id_no || null,
        startDate,
        endDate,
        amount,
        period,
        repayment,
        interest,
        total,
        normalizedPayMode,
        paymentSplit.exp,
        paymentSplit.pincome,
        INSTANT_LOAN_APPLICATION_MODE,
      ]
    );

    const newLoanId = insertResult.rows[0].id;
    const finalLoanResult = await client.query(
      `SELECT loan_no FROM pb_saccoloan WHERE id = $1`,
      [newLoanId]
    );
    const loanNo = finalLoanResult.rows[0].loan_no;

    const requestConversationId = `${b2cConfig.shortcode}_${normalizedMemberNo}_${loanNo}_${Date.now()}`.replace(/[^A-Za-z0-9_-]/g, '_');
    const b2cResponse = await initiateB2CPayment({
      originatorConversationId: requestConversationId,
      phoneNo: phoneNumber,
      amount,
      remarks: `Instant Loan ${loanNo}`,
      occasion: normalizedMemberNo,
    });
    const originatorConversationId = b2cResponse.OriginatorConversationID || requestConversationId;
    const conversationId = b2cResponse.ConversationID || null;
    const responseCode = b2cResponse.ResponseCode ?? null;
    const responseDescription = b2cResponse.ResponseDescription || b2cResponse.ResponseMessage || null;

    await client.query(
      `INSERT INTO pb_mpesa_b2c_transactions (
         originator_conversation_id, conversation_id, loan_no, member_no, phone_no,
         amount, period_days, period_months, product_type, charge, total_repayable,
         status, response_code, response_desc, request_raw
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'instant_loan',$9,$10,$11,$12,$13,$14)`,
      [originatorConversationId, conversationId, loanNo, normalizedMemberNo, phoneNumber,
        amount, period * 30, period, effectiveCharge, total,
        String(responseCode) === '0' ? 'pending' : 'failed', responseCode, responseDescription, JSON.stringify(b2cResponse)]
    );

    if (String(responseCode) !== '0') {
      await client.query(
        `DELETE FROM pb_saccoloan WHERE id = $1 AND mem_no = $2 AND COALESCE(processed, false) = false`,
        [newLoanId, normalizedMemberNo]
      );
      await client.query('COMMIT');
      return res.status(502).json({ success: false, message: 'M-Pesa could not accept the Instant Loan disbursement request. No loan was issued. Please try later or contact the Sacco office.', code: 'B2C_REQUEST_REJECTED' });
    }

    await client.query('COMMIT');

    return res.status(202).json({
      success: true,
      loanNo,
      loanNumber: loanNo,
      originatorConversationId,
      conversationId,
      message: 'Instant Loan request accepted. M-Pesa disbursement confirmation is pending.',
      calculation: { principal: amount, charge: effectiveCharge, total, periodMonths: period, monthlyRepayment: repayment, roundingAdjustment: calculation.roundingAdjustment },
    });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('âŒ Failed to register instant loan locally:', error.message);
    return res.status(500).json({
      message: 'We could not register the loan application right now.',
      error: error.message,
    });
  } finally {
    client.release();
  }
});

// ============================================
// LOCAL ENDPOINT: EMERGENCY ADVANCE (B2C)
// ============================================
const EMERGENCY_ADVANCE_PURPOSE = 'METRO SACCO EMERGENCY ADVANCE';
const EMERGENCY_ADVANCE_MIN_AMOUNT = 1000;
const EMERGENCY_ADVANCE_MAX_AMOUNT = 20000;
const EMERGENCY_ADVANCE_MIN_CHARGE = 100;
const EMERGENCY_ADVANCE_LIMIT_SAVINGS_RATE = 10;
const EMERGENCY_ADVANCE_ALLOWED_DAYS = [7, 14, 21, 30];
const EMERGENCY_ADVANCE_MONTHLY_RATE = 10;
const EMERGENCY_ADVANCE_ACCOUNTING_USER = 'b2c_user';
const EMERGENCY_ADVANCE_DEBTOR_CODE = '20-23-131';
const EMERGENCY_ADVANCE_INTEREST_CODE = '80-00-006';
const MPESA_B2C_GL_CODE = '20-25-011';

function calculateEmergencyAdvance(amount, periodDays) {
  const principal = Math.round(Number(amount || 0));
  const days = Number(periodDays || EMERGENCY_ADVANCE_ALLOWED_DAYS[0]);
  const proratedCharge = Math.round(principal * (days / 30) * (EMERGENCY_ADVANCE_MONTHLY_RATE / 100));
  const charge = principal > 0 ? Math.max(proratedCharge, EMERGENCY_ADVANCE_MIN_CHARGE) : 0;
  const total = principal + charge;
  return { principal, charge, proratedCharge, minimumCharge: EMERGENCY_ADVANCE_MIN_CHARGE, total, periodDays: days };
}

function getEmergencyAdvanceMemberGroup(member) {
  if (/locum/i.test(String(member?.mem_category || ''))) return 'METROPOLITAN LOCUM STAFF';
  if (/external/i.test(String(member?.mem_category || ''))) return 'EXTERNAL MEMBERS';
  return 'METROPOLITAN STAFF';
}

async function getNextAccountingReference(client, prefix, sources) {
  const normalizedPrefix = String(prefix || '').toUpperCase().replace(/[^A-Z]/g, '');
  if (!normalizedPrefix) throw new Error('Invalid accounting reference prefix.');

  await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`accounting-ref-${normalizedPrefix}`]);

  const unionSql = sources.map(({ table, column }) => (
    `SELECT MAX((substring(${column} from '^${normalizedPrefix}([0-9]+)$'))::int) AS max_no
     FROM ${table}
     WHERE ${column} ~ '^${normalizedPrefix}[0-9]+$'`
  )).join('\nUNION ALL\n');

  const result = await client.query(`SELECT COALESCE(MAX(max_no), 0) + 1 AS next_no FROM (${unionSql}) refs`);
  return `${normalizedPrefix}${Number(result.rows[0].next_no || 1)}`;
}

async function getNextVoucherNo(client) {
  await client.query("SELECT pg_advisory_xact_lock(hashtext('accounting-ref-VCE'))");
  const result = await client.query(`
    SELECT 'VCE' || (COALESCE(MAX(max_no), 0) + 1) AS next_no
    FROM (
      SELECT MAX((substring(reference_no from '^VCE([0-9]+)$'))::int) AS max_no
      FROM ac_debtors WHERE reference_no ~ '^VCE[0-9]+$'
      UNION ALL
      SELECT MAX((substring(receipt_no from '^VCE([0-9]+)$'))::int)
      FROM ac_debtors WHERE receipt_no ~ '^VCE[0-9]+$'
      UNION ALL
      SELECT MAX((substring(voucher_no from '^VCE([0-9]+)$'))::int)
      FROM ac_cash_book WHERE voucher_no ~ '^VCE[0-9]+$'
      UNION ALL
      SELECT MAX((substring(transaction_no from '^VCE([0-9]+)$'))::int)
      FROM ac_cash_book WHERE transaction_no ~ '^VCE[0-9]+$'
      UNION ALL
      SELECT MAX((substring(reference_no from '^VC([0-9]+)$'))::int)
      FROM ac_debtors WHERE reference_no ~ '^VC[0-9]+$'
      UNION ALL
      SELECT MAX((substring(voucher_no from '^VC([0-9]+)$'))::int)
      FROM ac_cash_book WHERE voucher_no ~ '^VC[0-9]+$'
      UNION ALL
      SELECT MAX((substring(transaction_no from '^VC([0-9]+)$'))::int)
      FROM ac_cash_book WHERE transaction_no ~ '^VC[0-9]+$'
    ) refs
  `);
  return result.rows[0].next_no;
}

async function getNextLegacyVoucherNo(client) {
  return getNextAccountingReference(client, 'VC', [
    { table: 'ac_debtors', column: 'reference_no' },
    { table: 'ac_debtors', column: 'receipt_no' },
    { table: 'ac_cash_book', column: 'voucher_no' },
    { table: 'ac_cash_book', column: 'transaction_no' },
  ]);
}

async function getNextInterestReferenceNo(client) {
  return getNextAccountingReference(client, 'INT', [
    { table: 'ac_debtors', column: 'reference_no' },
    { table: 'ac_ledger', column: 'voucher_no' },
    { table: 'ac_ledger', column: 'receipt_no' },
    { table: 'ac_ledger', column: 'transaction_no' },
  ]);
}

function addDays(date, days) {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}

async function getEmergencyAdvanceEligibility(client, memberNo) {
  const result = await client.query(
    `SELECT
       COALESCE((SELECT SUM(COALESCE(credit, 0) - COALESCE(debit, 0))
                 FROM ac_shares_ledger
                 WHERE account_no = $1), 0) AS savings_balance,
       COALESCE((SELECT SUM(COALESCE(credit, 0) - COALESCE(debit, 0))
                 FROM ac_shares_capital
                 WHERE account_no = $1), 0) AS share_capital,
       COALESCE((SELECT MAX(outstanding)
                 FROM (
                   SELECT SUM(COALESCE(d.balance, 0) - COALESCE(d.credit_bal, 0)) AS outstanding
                   FROM ac_debtors d
                   JOIN pb_saccoloan l ON l.mem_no = d.account_no AND l.loan_no = d.invoice_no
                   WHERE d.account_no = $1
                     AND upper(coalesce(l.lpurpose, d.item, '')) = $2
                   GROUP BY d.invoice_no
                   HAVING SUM(COALESCE(d.balance, 0) - COALESCE(d.credit_bal, 0)) > 0
                 ) active_advances), 0) AS active_advance_balance,
       COALESCE((SELECT COUNT(*)
                 FROM pb_saccoloan
                 WHERE mem_no = $1
                   AND upper(coalesce(lpurpose, '')) = $2
                    AND COALESCE(processed, false) = false), 0) AS pending_advances,
       COALESCE((SELECT SUM(amount)
                 FROM pb_saccoloan
                 WHERE mem_no = $1
                   AND upper(coalesce(lpurpose, '')) = $2
                   AND COALESCE(processed, false) = false), 0) AS pending_advance_amount,
       COALESCE((SELECT SUM(outstanding)
                 FROM (
                   SELECT SUM(COALESCE(d.balance, 0) - COALESCE(d.credit_bal, 0)) AS outstanding
                   FROM ac_debtors d
                   JOIN pb_saccoloan l ON l.mem_no = d.account_no AND l.loan_no = d.invoice_no
                   WHERE d.account_no = $1
                     AND upper(coalesce(l.lpurpose, d.item, '')) = 'METRO SACCO INSTANT LOAN'
                   GROUP BY d.invoice_no
                   HAVING SUM(COALESCE(d.balance, 0) - COALESCE(d.credit_bal, 0)) > 0
                 ) active_instant), 0) AS active_instant_balance,
       COALESCE((SELECT SUM(amount)
                 FROM pb_saccoloan
                 WHERE mem_no = $1
                   AND upper(coalesce(lpurpose, '')) = 'METRO SACCO INSTANT LOAN'
                   AND COALESCE(processed, false) = false), 0) AS pending_instant_amount,
       COALESCE((SELECT COUNT(*)
                 FROM pb_saccoloan
                 WHERE mem_no = $1
                   AND upper(coalesce(lpurpose, '')) = 'METRO SACCO INSTANT LOAN'
                   AND COALESCE(processed, false) = false), 0) AS pending_instant_count`,
    [memberNo, EMERGENCY_ADVANCE_PURPOSE]
  );

  return result.rows[0] || {};
}

app.get('/api/v1/loan/eligibility', requireVerifiedProxyAuth, async (req, res) => {
  const memberNo = req.auth.memberNo;
  try {
    const rawEligibility = await getEmergencyAdvanceEligibility(dbPool, memberNo);
    const sharedFacility = calculateSharedInstantFacility(rawEligibility);
    const savingsBasedAdvanceLimit = Math.floor(sharedFacility.savingsBalance * (EMERGENCY_ADVANCE_LIMIT_SAVINGS_RATE / 100));
    const activeAdvanceBalance = Number(rawEligibility.active_advance_balance || 0);
    const pendingAdvanceCount = Number(rawEligibility.pending_advances || 0);
    const pendingInstantCount = Number(rawEligibility.pending_instant_count || 0);
    const activeInstantBalance = Number(rawEligibility.active_instant_balance || 0);
    const emergencyAdvanceLimit = activeAdvanceBalance > 0 || pendingAdvanceCount > 0
      ? 0
      : Math.min(EMERGENCY_ADVANCE_MAX_AMOUNT, savingsBasedAdvanceLimit, sharedFacility.availableLimit);
    const instantLoanLimit = activeInstantBalance > 0 || pendingInstantCount > 0
      ? 0
      : sharedFacility.availableLimit;
    return res.json({
      success: true,
      memberNo,
      savingsBalance: sharedFacility.savingsBalance,
      combinedLimit: sharedFacility.combinedLimit,
      combinedOutstanding: sharedFacility.combinedOutstanding,
      combinedPending: sharedFacility.combinedPending,
      availableCombinedLimit: sharedFacility.availableLimit,
      instantLoanLimit,
      emergencyAdvanceLimit,
      currency: 'KES',
    });
  } catch (error) {
    console.error(`Loan eligibility lookup failed for ${memberNo}:`, error.message);
    return res.status(500).json({ success: false, message: 'Unable to calculate your available loan amount right now.' });
  }
});

app.post('/api/v1/emergency-advance/quote', requireVerifiedProxyAuth, async (req, res) => {
  const memberNo = normalizeAuthMemberNo(req.body?.memberNo);
  const amount = Number(req.body?.amount || 0);
  const periodDays = Number(req.body?.periodDays || EMERGENCY_ADVANCE_ALLOWED_DAYS[0]);

  if (!memberNo || memberNo !== req.auth.memberNo) {
    return res.status(403).json({ success: false, message: 'You can only quote an advance for your own account.' });
  }
  if (!EMERGENCY_ADVANCE_ALLOWED_DAYS.includes(periodDays)) {
    return res.status(400).json({ success: false, message: 'Select a valid repayment period: 7, 14, 21, or 30 days.' });
  }
  if (!Number.isFinite(amount) || amount <= 0) {
    return res.status(400).json({ success: false, message: 'Enter a valid emergency advance amount.' });
  }
  if (amount < EMERGENCY_ADVANCE_MIN_AMOUNT) {
    return res.status(400).json({ success: false, message: `The minimum Emergency Advance amount is KES ${EMERGENCY_ADVANCE_MIN_AMOUNT.toLocaleString('en-KE')}.` });
  }
  if (amount > EMERGENCY_ADVANCE_MAX_AMOUNT) {
    return res.status(400).json({ success: false, message: `Emergency Advance is capped at KES ${EMERGENCY_ADVANCE_MAX_AMOUNT.toLocaleString('en-KE')}.` });
  }

  const eligibility = await getEmergencyAdvanceEligibility(dbPool, memberNo);
  const sharedFacility = calculateSharedInstantFacility(eligibility);
  const savingsBalance = sharedFacility.savingsBalance;
  const savingsBasedLimit = Math.max(0, Math.floor(savingsBalance * (EMERGENCY_ADVANCE_LIMIT_SAVINGS_RATE / 100)));
  const eligibleLimit = Math.min(EMERGENCY_ADVANCE_MAX_AMOUNT, savingsBasedLimit, sharedFacility.availableLimit);

  if (amount > eligibleLimit) {
    return res.status(403).json({
      success: false,
      message: `Your available Emergency Advance limit is KES ${eligibleLimit.toLocaleString('en-KE')}. The combined Instant Loan and Emergency Advance limit is KES ${sharedFacility.combinedLimit.toLocaleString('en-KE')}, based on 30% of savings, capped at KES ${INSTANT_LOAN_MAX_AMOUNT.toLocaleString('en-KE')}.`,
      eligibility: { ...sharedFacility, savingsBasedAdvanceLimit: Math.min(EMERGENCY_ADVANCE_MAX_AMOUNT, savingsBasedLimit), eligibleLimit },
    });
  }

  const calculation = calculateEmergencyAdvance(amount, periodDays);
  const startDate = new Date();
  const dueDate = addDays(startDate, periodDays);

  return res.json({
    success: true,
    product: EMERGENCY_ADVANCE_PURPOSE,
    allowedPeriods: EMERGENCY_ADVANCE_ALLOWED_DAYS,
    periodDays,
    monthlyRate: EMERGENCY_ADVANCE_MONTHLY_RATE,
    minimumAmount: EMERGENCY_ADVANCE_MIN_AMOUNT,
    minimumCharge: EMERGENCY_ADVANCE_MIN_CHARGE,
    eligibility: { ...sharedFacility, savingsBasedAdvanceLimit: Math.min(EMERGENCY_ADVANCE_MAX_AMOUNT, savingsBasedLimit), eligibleLimit },
    calculation,
    dueDate: dueDate.toISOString(),
    b2cConfigured: getB2CConfig().enabled,
  });
});

app.post('/api/v1/emergency-advance/apply', requireVerifiedProxyAuth, async (req, res) => {
  const memberNo = normalizeAuthMemberNo(req.body?.memberNo);
  const amount = Number(req.body?.amount || 0);
  const periodDays = Number(req.body?.periodDays || EMERGENCY_ADVANCE_ALLOWED_DAYS[0]);
  const b2cConfig = getB2CConfig();

  if (!memberNo || memberNo !== req.auth.memberNo) {
    return res.status(403).json({ success: false, message: 'You can only apply for an advance on your own account.' });
  }
  if (!EMERGENCY_ADVANCE_ALLOWED_DAYS.includes(periodDays)) {
    return res.status(400).json({ success: false, message: 'Select a valid repayment period: 7, 14, 21, or 30 days.' });
  }
  if (!Number.isFinite(amount) || amount <= 0) {
    return res.status(400).json({ success: false, message: 'Enter a valid emergency advance amount.' });
  }
  if (amount < EMERGENCY_ADVANCE_MIN_AMOUNT) {
    return res.status(400).json({ success: false, message: `The minimum Emergency Advance amount is KES ${EMERGENCY_ADVANCE_MIN_AMOUNT.toLocaleString('en-KE')}.` });
  }
  if (amount > EMERGENCY_ADVANCE_MAX_AMOUNT) {
    return res.status(400).json({ success: false, message: `Emergency Advance is capped at KES ${EMERGENCY_ADVANCE_MAX_AMOUNT.toLocaleString('en-KE')}.` });
  }
  if (!b2cConfig.enabled) {
    return res.status(503).json({
      success: false,
      message: 'Emergency Advance disbursement is not configured yet. Please set the M-Pesa B2C credentials before enabling this service.',
      code: 'MPESA_B2C_NOT_CONFIGURED',
    });
  }

  const client = await dbPool.connect();
  try {
    await client.query('BEGIN');

    const memberResult = await client.query(
      `SELECT acc_no, holders_name, id_no, email_add, tel1, postal_address, postal_code, mem_category,
              COALESCE(loan_blacklisted, false) AS loan_blacklisted
       FROM pb_share_register
       WHERE upper(trim(acc_no)) = $1
       FOR UPDATE`,
      [memberNo]
    );

    if (memberResult.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ success: false, message: 'Member record not found.' });
    }

    const member = memberResult.rows[0];
    const configuredTestPhone = process.env.MPESA_ENV !== 'production'
      ? process.env.MPESA_B2C_TEST_PHONE
      : '';
    const phoneNumber = normalizePhoneNumber(configuredTestPhone || member.tel1);
    if (!/^254\d{9}$/.test(phoneNumber)) {
      await client.query('ROLLBACK');
      return res.status(400).json({ success: false, message: 'A valid M-Pesa phone number is required for disbursement.' });
    }

    if (member.loan_blacklisted) {
      await client.query('ROLLBACK');
      return res.status(403).json({ success: false, message: 'Your account is currently not eligible for emergency advances.' });
    }

    const eligibility = await getEmergencyAdvanceEligibility(client, memberNo);
    const sharedFacility = calculateSharedInstantFacility(eligibility);
    const savingsBalance = sharedFacility.savingsBalance;
    const activeAdvanceBalance = Number(eligibility.active_advance_balance || 0);
    const pendingAdvances = Number(eligibility.pending_advances || 0);
    const savingsBasedLimit = Math.max(0, Math.floor(savingsBalance * (EMERGENCY_ADVANCE_LIMIT_SAVINGS_RATE / 100)));
    const eligibleLimit = Math.min(EMERGENCY_ADVANCE_MAX_AMOUNT, savingsBasedLimit, sharedFacility.availableLimit);

    if (activeAdvanceBalance > 0 || pendingAdvances > 0) {
      await client.query('ROLLBACK');
      return res.status(409).json({
        success: false,
        message: 'You already have an active or pending Emergency Advance. Please clear it before applying for another one.',
        eligibility: { ...sharedFacility, pendingAdvances },
      });
    }

    if (amount > eligibleLimit) {
      await client.query('ROLLBACK');
      return res.status(403).json({
        success: false,
        code: 'EMERGENCY_ADVANCE_LIMIT_EXCEEDED',
        message: `The amount entered is above your available Emergency Advance limit of KES ${eligibleLimit.toLocaleString('en-KE')}. Your combined Instant Loan and Emergency Advance limit is KES ${sharedFacility.combinedLimit.toLocaleString('en-KE')}, based on 30% of savings, capped at KES ${INSTANT_LOAN_MAX_AMOUNT.toLocaleString('en-KE')}.`,
        eligibility: { ...sharedFacility, savingsBasedAdvanceLimit: Math.min(EMERGENCY_ADVANCE_MAX_AMOUNT, savingsBasedLimit), eligibleLimit, requestedAmount: amount },
      });
    }

    const { principal, charge, total } = calculateEmergencyAdvance(amount, periodDays);
    const startDate = new Date();
    const dueDate = addDays(startDate, periodDays);

    const insertResult = await client.query(
      `INSERT INTO pb_saccoloan (
         mem_no, member_name, loan_no, postal_address, postal_code, email_address, id_no,
         lpurpose, pymt_terms, cdate, edate, amount, period, repayment, interest,
         premium, total, user_name, input_date, charge_int, processed, sms_sent,
         sms_processed, wstation, security
       )
       VALUES (
         $1, $2, NULL, $3, $4, $5, $6,
         $7, $16, $8, $9, $10, $11, $12, $13,
         $14, $15, 'centre', $8, true, false, false, false, 'M-Pesa B2C', 'Shares'
       )
       RETURNING id`,
      [
        memberNo,
        member.holders_name || memberNo,
        member.postal_address || null,
        member.postal_code || null,
        member.email_add || null,
        member.id_no || null,
        EMERGENCY_ADVANCE_PURPOSE,
        startDate,
        dueDate,
        principal,
        periodDays,
        total,
        EMERGENCY_ADVANCE_MONTHLY_RATE,
        charge,
        total,
        `${periodDays} days`,
      ]
    );

    const loanRow = await client.query('SELECT loan_no FROM pb_saccoloan WHERE id = $1', [insertResult.rows[0].id]);
    const loanNo = loanRow.rows[0]?.loan_no;
    if (!loanNo) {
      throw new Error('Emergency Advance loan number was not generated.');
    }

    const requestConversationId = `${b2cConfig.shortcode}_${memberNo}_${loanNo}_${Date.now()}`.replace(/[^A-Za-z0-9_-]/g, '_');
    const b2cResponse = await initiateB2CPayment({
      originatorConversationId: requestConversationId,
      phoneNo: phoneNumber,
      amount: principal,
      remarks: `Emergency Advance ${loanNo}`,
      occasion: memberNo,
    });

    const originatorConversationId = b2cResponse.OriginatorConversationID || requestConversationId;
    const conversationId = b2cResponse.ConversationID || null;
    const responseCode = b2cResponse.ResponseCode ?? null;
    const responseDescription = b2cResponse.ResponseDescription || b2cResponse.ResponseMessage || null;

    await client.query(
      `INSERT INTO pb_mpesa_b2c_transactions (
         originator_conversation_id, conversation_id, loan_no, member_no, phone_no,
         amount, period_days, charge, total_repayable, status, response_code, response_desc, request_raw
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
      [
        originatorConversationId,
        conversationId,
        loanNo,
        memberNo,
        phoneNumber,
        principal,
        periodDays,
        charge,
        total,
        String(responseCode) === '0' ? 'pending' : 'failed',
        responseCode,
        responseDescription,
        JSON.stringify(b2cResponse),
      ]
    );

    await client.query('COMMIT');

    return res.status(202).json({
      success: true,
      loanNo,
      originatorConversationId,
      conversationId,
      message: 'Emergency Advance request accepted. Disbursement confirmation is pending from M-Pesa.',
      calculation: { principal, charge, total, periodDays },
      b2c: b2cResponse,
    });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Emergency Advance application failed:', error.response?.data || error.message);
    return res.status(500).json({
      success: false,
      message: 'We could not process the Emergency Advance right now.',
    });
  } finally {
    client.release();
  }
});

function extractB2CResultParameters(parameters) {
  const map = {};
  (parameters || []).forEach((item) => {
    if (item?.Key) map[item.Key] = item.Value;
  });
  return map;
}

function getFriendlyB2CResultMessage(resultCode, resultDesc, productType = 'emergency_advance') {
  const productName = productType === 'instant_loan' ? 'Instant Loan' : 'Emergency Advance';
  if (resultCode === null || resultCode === undefined || resultCode === '') {
    return 'Payment confirmation is still pending. Please do not submit another request.';
  }
  const code = Number(resultCode);
  if (code === 0) return 'Disbursement completed successfully.';
  if (code === 2040) {
    return `M-Pesa could not disburse this ${productName} to the registered number using the current B2C setup. Please contact the Sacco office.`;
  }
  if (code === 8006) {
    return `M-Pesa could not disburse this ${productName} because the B2C security credential is locked. Please contact the Sacco office.`;
  }
  if (/insufficient/i.test(String(resultDesc || ''))) {
    return `M-Pesa could not disburse this ${productName} because the payout account has insufficient funds.`;
  }
  return `M-Pesa could not complete the ${productName} disbursement. Please try again later or contact the Sacco office.`;
}

async function postEmergencyAdvanceB2CResult(client, txn, resultCode, resultDesc, transactionId, resultRaw) {
  let receiptEmailTransactionId = null;
  const productType = txn.product_type || 'emergency_advance';
  const productPurpose = productType === 'instant_loan' ? 'METRO SACCO INSTANT LOAN' : EMERGENCY_ADVANCE_PURPOSE;
  const productName = productType === 'instant_loan' ? 'Instant Loan' : 'Emergency Advance';

  if (resultCode === 0) {
    const memberResult = await client.query(
      `SELECT holders_name, mem_category
       FROM pb_share_register
       WHERE acc_no = $1`,
      [txn.member_no]
    );
    const member = memberResult.rows[0] || {};
    const memberName = member.holders_name || txn.member_no;
    const memberGroup = getEmergencyAdvanceMemberGroup(member);
    const voucherNo = await getNextVoucherNo(client);
    const interestReferenceNo = await getNextInterestReferenceNo(client);
    const mpesaReference = String(transactionId || '').slice(0, 50) || null;
    const b2cAccountNo = process.env.MPESA_B2C_CASHBOOK_ACCOUNT_NO
      || process.env.MPESA_B2C_SHORTCODE
      || process.env.MPESA_SHORTCODE
      || '3011803';

    await client.query(
      `UPDATE pb_mpesa_b2c_transactions
       SET status = 'success',
           result_code = $2,
           result_desc = $3,
           transaction_id = $4,
           result_raw = $5,
           updated_at = now()
       WHERE id = $1
         AND ledger_posted = false`,
      [txn.id, resultCode, resultDesc, transactionId, resultRaw]
    );

    await client.query(
      `INSERT INTO ac_debtors (
         activity_code, dealer, item, payee, reason, account_no, receipt_no,
         cheque_no, journal_no, reference_no, transaction_type, debit, credit,
         date, invoice_no, description, approved, paid, user_name, cash_point,
         balance, credit_bal, trans_date
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7,
               $8, '', $7, 'Payments', $9, 0,
               now(), $10, 'DEBTORS LEDGER', true, false, $11, 'Cashier',
               $9, 0, now())`,
      [
        EMERGENCY_ADVANCE_DEBTOR_CODE,
        memberGroup,
        productPurpose,
        memberName,
        `${productName} loan`,
        txn.member_no,
        voucherNo,
        mpesaReference,
        txn.amount,
        txn.loan_no,
        EMERGENCY_ADVANCE_ACCOUNTING_USER,
      ]
    );

    if (Number(txn.charge || 0) > 0) {
      await client.query(
        `INSERT INTO ac_debtors (
           activity_code, dealer, item, payee, reason, account_no, receipt_no,
           cheque_no, journal_no, reference_no, transaction_type, debit, credit,
           date, invoice_no, description, approved, paid, user_name,
           balance, credit_bal, trans_date
         )
         VALUES ($1, $2, $3, $4, $5, $6, '',
                 $7, '12.00', $8, 'Interest', $9, 0,
                 now(), $10, 'Debtors', false, false, $11,
                 $8, 0, now())`,
        [
          EMERGENCY_ADVANCE_DEBTOR_CODE,
          memberGroup,
          productPurpose,
          memberName,
          `${productName} Interest`,
          txn.member_no,
          mpesaReference,
          voucherNo,
          txn.charge,
          txn.loan_no,
          EMERGENCY_ADVANCE_ACCOUNTING_USER,
        ]
      );

      await client.query(
        `INSERT INTO ac_ledger (
           activity_code, description, patient_no, dealer, reason, voucher_no,
           payee, gl_code, cheque_no, receipt_no, journal_no, service_type,
           transaction_type, debit, credit, date, transaction_no, closed,
           reconciled, withdrawn, user_name, billing_time
         )
         VALUES ($1, $2, $3, $4, 'Interest', $5,
                 $6, $7, $8, $5, $9, $2,
                 'Interest', 0, $10, now(), $5, false,
                 false, false, $11, now())`,
        [
          EMERGENCY_ADVANCE_INTEREST_CODE,
          productPurpose,
          txn.member_no,
          memberName,
          interestReferenceNo,
          memberGroup,
          EMERGENCY_ADVANCE_DEBTOR_CODE,
          mpesaReference,
          txn.loan_no,
          txn.charge,
          EMERGENCY_ADVANCE_ACCOUNTING_USER,
        ]
      );
    }

    await client.query(
      `INSERT INTO ac_cash_book (
         activity_code, description, dealer, payment_mode, voucher_no, payee,
         drawer, drawer_bank, gl_code, cheque_no, slip_no, receipt_no,
         journal_no, account_no, account_name, bank_name, transaction_type,
         debit, credit, date, transaction_no, closed, reconciled, banked,
         user_name, cash_point, shift_no, chq_date, approved, fm_approval
       )
       VALUES ($1, $2, $3, 'M-PESA', $4, $3,
               $5, '', $6, $7, '', '',
               $8, $9, 'M-Pesa B2C', 'MPESA B2C', 'Payment',
               0, $10, now(), $4, true, false, false,
               $11, 'Cashier', '', now(), false, false)`,
      [
        EMERGENCY_ADVANCE_DEBTOR_CODE,
        productPurpose,
        memberName,
        voucherNo,
        memberGroup,
        MPESA_B2C_GL_CODE,
        mpesaReference,
        txn.loan_no,
        b2cAccountNo,
        txn.amount,
        EMERGENCY_ADVANCE_ACCOUNTING_USER,
      ]
    );

    await client.query(
      `UPDATE pb_saccoloan
       SET processed = true, sms_processed = false
       WHERE loan_no = $1 AND mem_no = $2`,
      [txn.loan_no, txn.member_no]
    );

    await client.query(
      `UPDATE pb_mpesa_b2c_transactions
       SET ledger_posted = true,
           ledger_posted_at = now(),
           voucher_no = $2,
           interest_reference_no = $3,
           accounting_user = $4
       WHERE id = $1`,
      [txn.id, voucherNo, interestReferenceNo, EMERGENCY_ADVANCE_ACCOUNTING_USER]
    );
    receiptEmailTransactionId = txn.id;
  } else {
    await client.query(
      `UPDATE pb_mpesa_b2c_transactions
       SET status = 'failed',
           result_code = $2,
           result_desc = $3,
           transaction_id = $4,
           result_raw = $5,
           updated_at = now()
       WHERE id = $1
         AND ledger_posted = false`,
      [txn.id, resultCode, resultDesc, transactionId, resultRaw]
    );
    await client.query(
      `DELETE FROM pb_saccoloan l
       WHERE l.loan_no = $1
         AND l.mem_no = $2
         AND upper(coalesce(l.lpurpose, '')) = $3
         AND COALESCE(l.processed, false) = false
         AND NOT EXISTS (
           SELECT 1
           FROM ac_debtors d
           WHERE d.account_no = l.mem_no
             AND d.invoice_no = l.loan_no
         )`,
      [txn.loan_no, txn.member_no, productPurpose]
    );
  }

  return receiptEmailTransactionId;
}

async function reconcileB2CTransactionFromProviderLog(conversationId, memberNo) {
  const client = await dbPool.connect();
  let receiptEmailTransactionId = null;

  try {
    await client.query('BEGIN');
    const txnResult = await client.query(
      `SELECT id, originator_conversation_id, conversation_id, loan_no, member_no,
              amount, charge, total_repayable, status, ledger_posted, product_type
       FROM pb_mpesa_b2c_transactions
       WHERE (originator_conversation_id = $1 OR conversation_id = $1)
         AND member_no = $2
       ORDER BY id DESC
       LIMIT 1
       FOR UPDATE`,
      [conversationId, memberNo]
    );
    const txn = txnResult.rows[0];
    if (!txn || txn.status !== 'pending' || txn.ledger_posted) {
      await client.query('ROLLBACK');
      return false;
    }

    const providerResult = await client.query(
      `SELECT originator_conversationid, conversationid, result_code, result_desc,
              transactionid, transaction_receipt, transaction_amount,
              transaction_completed_date_time, receiver_party_public_name
       FROM mpesa_b2c_transactions
       WHERE originator_conversationid IN ($1, $2)
          OR conversationid IN ($1, $2)
       ORDER BY transaction_completed_date_time DESC NULLS LAST, conversationid DESC NULLS LAST
       LIMIT 1`,
      [txn.originator_conversation_id, txn.conversation_id]
    );
    const provider = providerResult.rows[0];
    if (!provider) {
      await client.query('ROLLBACK');
      return false;
    }

    const resultCode = Number(provider.result_code);
    const transactionId = provider.transaction_receipt || provider.transactionid || null;
    if (!Number.isInteger(resultCode) || (resultCode === 0 && !transactionId)) {
      await client.query('ROLLBACK');
      return false;
    }

    receiptEmailTransactionId = await postEmergencyAdvanceB2CResult(
      client,
      txn,
      resultCode,
      provider.result_desc || null,
      transactionId,
      JSON.stringify({ source: 'mpesa_b2c_transactions', ...provider })
    );

    await client.query('COMMIT');

    if (receiptEmailTransactionId) {
      setImmediate(() => {
        sendEmergencyAdvanceReceipt({ b2cTransactionId: receiptEmailTransactionId })
          .catch((err) => console.error('Failed to send Emergency Advance receipt email:', err.message));
      });
    }
    return true;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

app.get('/api/v1/mpesa/b2c/status/:conversationId', requireVerifiedProxyAuth, async (req, res) => {
  const conversationId = String(req.params.conversationId || '').trim();
  if (!conversationId) {
    return res.status(400).json({ success: false, message: 'Missing B2C transaction reference.' });
  }

  try {
    await reconcileB2CTransactionFromProviderLog(conversationId, req.auth.memberNo);

    const result = await dbPool.query(
      `SELECT loan_no, member_no, phone_no, amount, period_days, period_months, product_type, charge, total_repayable,
              status, result_code, result_desc, transaction_id, ledger_posted,
              ledger_posted_at, receipt_emailed, created_at, updated_at
       FROM pb_mpesa_b2c_transactions
       WHERE (originator_conversation_id = $1 OR conversation_id = $1)
         AND member_no = $2
       ORDER BY id DESC
       LIMIT 1`,
      [conversationId, req.auth.memberNo]
    );

    const txn = result.rows[0];
    if (!txn) {
      return res.status(404).json({ success: false, message: 'B2C transaction not found yet.' });
    }

    return res.json({
      success: true,
      loanNo: txn.loan_no,
      memberNo: txn.member_no,
      phoneNo: txn.phone_no,
      amount: Number(txn.amount || 0),
      productType: txn.product_type || 'emergency_advance',
      periodDays: Number(txn.period_days || 0),
      periodMonths: txn.period_months == null ? null : Number(txn.period_months),
      charge: Number(txn.charge || 0),
      totalRepayable: Number(txn.total_repayable || 0),
      status: txn.status,
      message: txn.status === 'timeout'
        ? 'Payment confirmation is delayed. Contact the Sacco office before making another request.'
        : getFriendlyB2CResultMessage(txn.result_code, txn.result_desc, txn.product_type || 'emergency_advance'),
      resultCode: txn.result_code,
      resultDesc: txn.result_desc,
      mpesaReceiptNo: txn.transaction_id,
      ledgerPosted: txn.ledger_posted,
      receiptEmailed: txn.receipt_emailed,
      transactionDate: txn.ledger_posted_at || txn.updated_at || txn.created_at,
    });
  } catch (error) {
    console.error('B2C status lookup failed:', error.message);
    return res.status(500).json({ success: false, message: 'Unable to check disbursement status right now.' });
  }
});

app.post('/api/v1/mpesa/b2c/result', async (req, res) => {
  const ackResponse = { ResultCode: 0, ResultDesc: 'Accepted' };
  const result = req.body?.Result;
  if (!result) return res.status(200).json(ackResponse);

  const originatorConversationId = result.OriginatorConversationID;
  const conversationId = result.ConversationID;
  const resultCode = Number(result.ResultCode);
  const params = extractB2CResultParameters(result.ResultParameters?.ResultParameter);
  const transactionId = params.TransactionReceipt || params.TransactionID || result.TransactionID || null;
  if (result.ResultCode === null || result.ResultCode === undefined || result.ResultCode === '' || !Number.isInteger(resultCode)
      || (!originatorConversationId && !conversationId) || (resultCode === 0 && !transactionId)) {
    return res.status(400).json({ ResultCode: 1, ResultDesc: 'Invalid payment result' });
  }

  let client;
  let receiptEmailTransactionId = null;
  try {
    client = await dbPool.connect();
    await client.query('BEGIN');

    const updateResult = await client.query(
      `UPDATE pb_mpesa_b2c_transactions
       SET status = $3,
           result_code = $4,
           result_desc = $5,
           transaction_id = $6,
           result_raw = $7,
           updated_at = now()
       WHERE (originator_conversation_id = $1 OR conversation_id = $2)
         AND ledger_posted = false
       RETURNING id, loan_no, member_no, amount, charge, total_repayable, product_type`,
      [
        originatorConversationId,
        conversationId,
        resultCode === 0 ? 'success' : 'failed',
        resultCode,
        result.ResultDesc || null,
        transactionId,
        JSON.stringify(req.body),
      ]
    );

    let txn = updateResult.rows[0];
    if (txn) {
      receiptEmailTransactionId = await postEmergencyAdvanceB2CResult(
        client, txn, resultCode, result.ResultDesc || null, transactionId, JSON.stringify(req.body)
      );
      txn = null; // The shared posting function handled both success and failure.
    }
    if (txn && resultCode === 0) {
      const memberResult = await client.query(
        `SELECT holders_name, mem_category
         FROM pb_share_register
         WHERE acc_no = $1`,
        [txn.member_no]
      );
      const member = memberResult.rows[0] || {};
      const memberName = member.holders_name || txn.member_no;
      const memberGroup = getEmergencyAdvanceMemberGroup(member);
      const voucherNo = await getNextVoucherNo(client);
      const interestReferenceNo = await getNextInterestReferenceNo(client);
      const mpesaReference = String(transactionId || '').slice(0, 50) || null;
      const b2cAccountNo = process.env.MPESA_B2C_CASHBOOK_ACCOUNT_NO
        || process.env.MPESA_B2C_SHORTCODE
        || process.env.MPESA_SHORTCODE
        || '3011803';

      await client.query(
        `INSERT INTO ac_debtors (
           activity_code, dealer, item, payee, reason, account_no, receipt_no,
           cheque_no, journal_no, reference_no, transaction_type, debit, credit,
           date, invoice_no, description, approved, paid, user_name, cash_point,
           balance, credit_bal, trans_date
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7,
                 $8, '', $7, 'Payments', $9, 0,
                 now(), $10, 'DEBTORS LEDGER', true, false, $11, 'Cashier',
                 $9, 0, now())`,
        [
          EMERGENCY_ADVANCE_DEBTOR_CODE,
          memberGroup,
          EMERGENCY_ADVANCE_PURPOSE,
          memberName,
          'Emergency Advance loan',
          txn.member_no,
          voucherNo,
          mpesaReference,
          txn.amount,
          txn.loan_no,
          EMERGENCY_ADVANCE_ACCOUNTING_USER,
        ]
      );

      if (Number(txn.charge || 0) > 0) {
        await client.query(
          `INSERT INTO ac_debtors (
             activity_code, dealer, item, payee, reason, account_no, receipt_no,
             cheque_no, journal_no, reference_no, transaction_type, debit, credit,
             date, invoice_no, description, approved, paid, user_name,
             balance, credit_bal, trans_date
           )
           VALUES ($1, $2, $3, $4, 'Instant Advance Interest', $5, '',
                   $6, '12.00', $7, 'Interest', $8, 0,
                   now(), $9, 'Debtors', false, false, $10,
                   $8, 0, now())`,
          [
            EMERGENCY_ADVANCE_DEBTOR_CODE,
            memberGroup,
            EMERGENCY_ADVANCE_PURPOSE,
            memberName,
            txn.member_no,
            mpesaReference,
            voucherNo,
            txn.charge,
            txn.loan_no,
            EMERGENCY_ADVANCE_ACCOUNTING_USER,
          ]
        );

        await client.query(
          `INSERT INTO ac_ledger (
             activity_code, description, patient_no, dealer, reason, voucher_no,
             payee, gl_code, cheque_no, receipt_no, journal_no, service_type,
             transaction_type, debit, credit, date, transaction_no, closed,
             reconciled, withdrawn, user_name, billing_time
           )
           VALUES ($1, $2, $3, $4, 'Interest', $5,
                   $6, $7, $8, $5, $9, $2,
                   'Interest', 0, $10, now(), $5, false,
                   false, false, $11, now())`,
          [
            EMERGENCY_ADVANCE_INTEREST_CODE,
            EMERGENCY_ADVANCE_PURPOSE,
            txn.member_no,
            memberName,
            interestReferenceNo,
            memberGroup,
            EMERGENCY_ADVANCE_DEBTOR_CODE,
            mpesaReference,
            txn.loan_no,
            txn.charge,
            EMERGENCY_ADVANCE_ACCOUNTING_USER,
          ]
        );
      }

      await client.query(
        `INSERT INTO ac_cash_book (
           activity_code, description, dealer, payment_mode, voucher_no, payee,
           drawer, drawer_bank, gl_code, cheque_no, slip_no, receipt_no,
           journal_no, account_no, account_name, bank_name, transaction_type,
           debit, credit, date, transaction_no, closed, reconciled, banked,
           user_name, cash_point, shift_no, chq_date, approved, fm_approval
         )
         VALUES ($1, $2, $3, 'M-PESA', $4, $3,
                 $5, '', $6, $7, '', '',
                 $8, $9, 'M-Pesa B2C', 'MPESA B2C', 'Payment',
                 0, $10, now(), $4, true, false, false,
                 $11, 'Cashier', '', now(), false, false)`,
        [
          EMERGENCY_ADVANCE_DEBTOR_CODE,
          EMERGENCY_ADVANCE_PURPOSE,
          memberName,
          voucherNo,
          memberGroup,
          MPESA_B2C_GL_CODE,
          mpesaReference,
          txn.loan_no,
          b2cAccountNo,
          txn.amount,
          EMERGENCY_ADVANCE_ACCOUNTING_USER,
        ]
      );

      await client.query(
        `UPDATE pb_saccoloan
         SET processed = true, sms_processed = false
         WHERE loan_no = $1 AND mem_no = $2`,
        [txn.loan_no, txn.member_no]
      );

      await client.query(
        `UPDATE pb_mpesa_b2c_transactions
         SET ledger_posted = true,
             ledger_posted_at = now(),
             voucher_no = $2,
             interest_reference_no = $3,
             accounting_user = $4
         WHERE id = $1`,
        [txn.id, voucherNo, interestReferenceNo, EMERGENCY_ADVANCE_ACCOUNTING_USER]
      );
      receiptEmailTransactionId = txn.id;
    } else if (txn && resultCode !== 0) {
      await client.query(
        `DELETE FROM pb_saccoloan l
         WHERE l.loan_no = $1
           AND l.mem_no = $2
           AND upper(coalesce(l.lpurpose, '')) = $3
           AND COALESCE(l.processed, false) = false
           AND NOT EXISTS (
             SELECT 1
             FROM ac_debtors d
             WHERE d.account_no = l.mem_no
               AND d.invoice_no = l.loan_no
           )`,
        [txn.loan_no, txn.member_no, EMERGENCY_ADVANCE_PURPOSE]
      );
    }

    await client.query('COMMIT');

    if (receiptEmailTransactionId) {
      setImmediate(() => {
        sendEmergencyAdvanceReceipt({ b2cTransactionId: receiptEmailTransactionId })
          .catch((err) => console.error('Failed to send Emergency Advance receipt email:', err.message));
      });
    }
  } catch (error) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    console.error('B2C result callback failed:', error.message);
    return res.status(503).json({ ResultCode: 1, ResultDesc: 'Callback processing unavailable' });
  } finally {
    if (client) client.release();
  }

  return res.status(200).json(ackResponse);
});

app.post('/api/v1/mpesa/b2c/timeout', async (req, res) => {
  const result = req.body?.Result || req.body;
  const originatorConversationId = result?.OriginatorConversationID || null;
  const conversationId = result?.ConversationID || null;
  const resultDesc = result?.ResultDesc || 'B2C request timed out before confirmation.';

  let client;
  try {
    client = await dbPool.connect();
    await client.query('BEGIN');
    await client.query(
      `UPDATE pb_mpesa_b2c_transactions
       SET status = 'timeout',
           result_desc = COALESCE($3, result_desc),
           result_raw = $4,
           updated_at = now()
       WHERE (originator_conversation_id = $1 OR conversation_id = $2)
         AND ledger_posted = false
         AND status = 'pending'
       RETURNING loan_no, member_no`,
      [
        originatorConversationId,
        conversationId,
        resultDesc,
        JSON.stringify(req.body),
      ]
    );

    await client.query('COMMIT');
  } catch (error) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    console.error('B2C timeout callback failed:', error.message);
    // Safaricom expects a 200 ACK even for timeout/retry cases. We still log the
    // issue and acknowledge the callback so the provider does not keep retrying.
    return res.status(200).json({ ResultCode: 0, ResultDesc: 'Accepted' });
  } finally {
    if (client) client.release();
  }

  return res.status(200).json({ ResultCode: 0, ResultDesc: 'Accepted' });
});

// ============================================
// LOCAL ENDPOINT: M-PESA STK PUSH (INITIATE PAYMENT)
// ============================================
const MPESA_MIN_AMOUNT = 1;
const LOAN_OUTSTANDING_TOLERANCE = 1;

app.post('/api/v1/mpesa/stkpush', requireVerifiedProxyAuth, async (req, res) => {
  const { memberNo, purpose, accountReference, amount, phoneNumber } = req.body || {};

  const normalizedMemberNo = normalizeAuthMemberNo(memberNo);
  const rawPurpose = String(purpose || '').trim().toLowerCase();
  const normalizedPurpose = rawPurpose === 'savings' ? 'withdrawable_deposit' : rawPurpose;
  const normalizedAccountRef = String(accountReference || '').trim();
  const numericAmount = Number(amount);

  console.log(`\n?? [LOCAL] M-Pesa STK push requested by ${req.auth.memberNo} for ${normalizedPurpose}`);

  if (req.auth.memberNo && normalizedMemberNo && req.auth.memberNo !== normalizedMemberNo) {
    return res.status(403).json({ message: 'You can only make payments on your own account.' });
  }

  if (!['withdrawable_deposit', 'member_deposit', 'loan_repayment'].includes(normalizedPurpose)) {
    return res.status(400).json({ message: 'Purpose must be "withdrawable_deposit", "member_deposit", or "loan_repayment".' });
  }

  if (!normalizedAccountRef) {
    return res.status(400).json({ message: 'Account reference is required.' });
  }

  if (!Number.isFinite(numericAmount) || numericAmount < MPESA_MIN_AMOUNT) {
    return res.status(400).json({ message: `Enter a valid amount of at least KES ${MPESA_MIN_AMOUNT}.` });
  }

  const normalizedPhone = normalizePhoneNumber(phoneNumber);
  if (!/^254\d{9}$/.test(normalizedPhone)) {
    return res.status(400).json({ message: 'Enter a valid M-Pesa phone number.' });
  }

  try {
    let transactionDesc;

    if (normalizedPurpose === 'withdrawable_deposit') {
      const accountResult = await dbPool.query(
        `SELECT r.acc_no
         FROM pb_wdeposit_register r
         WHERE r.acc_no = $1 AND upper(trim(r.share_accno)) = $2`,
        [normalizedAccountRef, req.auth.memberNo]
      );
      if (accountResult.rows.length === 0) {
        return res.status(404).json({ message: 'Savings account not found for this member.' });
      }
      transactionDesc = 'Withdrawable Deposit';
    } else if (normalizedPurpose === 'member_deposit') {
      if (normalizedAccountRef !== req.auth.memberNo) {
        return res.status(403).json({ message: 'Member savings deposits must use your member number as the reference.' });
      }
      const memberResult = await dbPool.query(
        `SELECT acc_no
         FROM pb_share_register
         WHERE upper(trim(acc_no)) = $1
         LIMIT 1`,
        [req.auth.memberNo]
      );
      if (memberResult.rows.length === 0) {
        return res.status(404).json({ message: 'Member account not found.' });
      }
      transactionDesc = 'Member Deposit';
    } else {
      const loanResult = await dbPool.query(
        `SELECT loan_no, mem_no,
                COALESCE((SELECT ROUND(SUM(COALESCE(d.balance, 0) - COALESCE(d.credit_bal, 0))::numeric, 2)
                          FROM ac_debtors d WHERE d.account_no = pb_saccoloan.mem_no AND d.invoice_no = pb_saccoloan.loan_no), 0) AS outstanding
         FROM pb_saccoloan
         WHERE loan_no = $1 AND mem_no = $2`,
        [normalizedAccountRef, req.auth.memberNo]
      );
      if (loanResult.rows.length === 0) {
        return res.status(404).json({ message: 'Loan not found for this member.' });
      }
      if (Number(loanResult.rows[0].outstanding) < LOAN_OUTSTANDING_TOLERANCE) {
        return res.status(400).json({ message: 'This loan has no outstanding balance.' });
      }
      transactionDesc = `Loan ${normalizedAccountRef}`;
    }

    const stkResponse = await initiateStkPush({
      phoneNo: normalizedPhone,
      amount: numericAmount,
      accountReference: normalizedAccountRef,
      transactionDesc,
    });

    if (String(stkResponse.ResponseCode) !== '0') {
      return res.status(502).json({
        message: stkResponse.ResponseDescription || 'Could not initiate M-Pesa payment. Please try again.',
      });
    }

    await dbPool.query(
      `INSERT INTO pb_mpesa_transactions
         (merchant_request_id, checkout_request_id, member_no, purpose, account_reference, phone_no, amount, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending')`,
      [
        stkResponse.MerchantRequestID,
        stkResponse.CheckoutRequestID,
        req.auth.memberNo,
        normalizedPurpose,
        normalizedAccountRef,
        normalizedPhone,
        numericAmount,
      ]
    );

    return res.status(202).json({
      success: true,
      checkoutRequestId: stkResponse.CheckoutRequestID,
      merchantRequestId: stkResponse.MerchantRequestID,
      customerMessage: stkResponse.CustomerMessage || 'Check your phone to complete the payment.',
    });
  } catch (error) {
    console.error('? M-Pesa STK push failed:', error.response?.data || error.message);
    return res.status(500).json({ message: 'Unable to start M-Pesa payment right now. Please try again.' });
  }
});

// ============================================
// LOCAL ENDPOINT: M-PESA CALLBACK
// ============================================
function extractMpesaCallbackMetadata(items) {
  const map = {};
  (items || []).forEach((item) => {
    if (item && item.Name) {
      map[item.Name] = item.Value;
    }
  });
  return map;
}

app.post('/api/v1/mpesa/callback', async (req, res) => {
  const ackResponse = { ResultCode: 0, ResultDesc: 'Accepted' };

  const callbackKeyFromQuery = req.query?.key ?? null;
  const callbackKeyFromHeader = req.headers?.['x-callback-key'] ?? req.headers?.['x-callback-secret'] ?? null;
  const suppliedCallbackKey = callbackKeyFromQuery || callbackKeyFromHeader;
  const shouldEnforceCallbackSecret = process.env.MPESA_ENV === 'production' && process.env.MPESA_CALLBACK_SECRET;
  if (shouldEnforceCallbackSecret && suppliedCallbackKey && suppliedCallbackKey !== process.env.MPESA_CALLBACK_SECRET) {
    console.warn('?? [MPESA CALLBACK] Rejected callback with invalid key');
    return res.status(403).json({ ResultCode: 1, ResultDesc: 'Invalid callback key' });
  }

  try {
    const callback = req.body?.Body?.stkCallback || req.body?.stkCallback || req.body;
    if (!callback || !callback.CheckoutRequestID) {
      console.warn('?? [MPESA CALLBACK] Malformed callback payload');
      return res.status(200).json(ackResponse);
    }

    const { MerchantRequestID, CheckoutRequestID, ResultCode, ResultDesc, CallbackMetadata } = callback;
    if (ResultCode === null || ResultCode === undefined || ResultCode === '' || !Number.isInteger(Number(ResultCode))) {
      return res.status(400).json({ ResultCode: 1, ResultDesc: 'Invalid payment result' });
    }

    if (Number(ResultCode) === 0) {
      const meta = extractMpesaCallbackMetadata(CallbackMetadata?.Item);
      const mpesaReceiptNo = meta.MpesaReceiptNumber || null;
      const paidAmount = Number(meta.Amount || 0);
      if (!mpesaReceiptNo || !Number.isFinite(paidAmount) || paidAmount <= 0) {
        return res.status(400).json({ ResultCode: 1, ResultDesc: 'Missing payment receipt or amount' });
      }

      const client = await dbPool.connect();
      try {
        await client.query('BEGIN');

        const txnResult = await client.query(
          `UPDATE pb_mpesa_transactions
           SET status = 'success',
               result_code = $2,
               result_desc = $3,
               mpesa_receipt_no = $4,
               tno = $1,
               receipt_no = CASE WHEN purpose IN ('loan_repayment', 'member_deposit', 'withdrawable_deposit', 'savings') THEN receipt_no ELSE $4 END,
               receipted = CASE WHEN purpose IN ('loan_repayment', 'member_deposit', 'withdrawable_deposit', 'savings') THEN receipted ELSE true END,
               transaction_date = now(),
               callback_raw = $5,
               updated_at = now()
           WHERE checkout_request_id = $1 AND ledger_posted = false
           RETURNING id, member_no, purpose, account_reference, amount`,
          [CheckoutRequestID, ResultCode, ResultDesc, mpesaReceiptNo, JSON.stringify(req.body)]
        );

        if (txnResult.rows.length > 0) {
          const txn = txnResult.rows[0];
          const expectedAmount = Number(txn.amount);
          const hasPaidAmount = Number.isFinite(paidAmount) && paidAmount > 0;
          if (hasPaidAmount && Math.round(paidAmount) !== Math.round(expectedAmount)) {
            await client.query(
              `UPDATE pb_mpesa_transactions
               SET status = 'failed',
                   result_desc = $2,
                   ledger_posted = false,
                   updated_at = now()
               WHERE id = $1`,
              [
                txn.id,
                `M-Pesa paid amount mismatch. Expected KES ${expectedAmount}, received KES ${paidAmount}.`,
              ]
            );
            await client.query('COMMIT');
            return res.status(200).json(ackResponse);
          }
          const postedAmount = paidAmount || Number(txn.amount);

          if (txn.purpose === 'withdrawable_deposit' || txn.purpose === 'savings') {
            // The database's rct_insert trigger generates the Sacco receipt (R…)
            // and posts the matching ledger row on the pending -> success update.
            // Preserve the M-Pesa reference separately in mpesa_receipt_no; do not
            // write directly to ac_wdeposit_payable or overwrite receipt_no here.
            await client.query(
              `UPDATE pb_mpesa_transactions
               SET receipted = true,
                   ledger_posted = true,
                   ledger_posted_at = now()
               WHERE id = $1`,
              [txn.id]
            );
          } else {
            await client.query(
              `UPDATE pb_mpesa_transactions
               SET receipted = true,
                   ledger_posted = true,
                   ledger_posted_at = now()
               WHERE id = $1`,
              [txn.id]
            );
          }
        } else {
          // Already updated by a prior callback delivery for this CheckoutRequestID — update audit fields only.
          const auditResult = await client.query(
            `UPDATE pb_mpesa_transactions
             SET callback_raw = $2, updated_at = now()
             WHERE checkout_request_id = $1`,
            [CheckoutRequestID, JSON.stringify(req.body)]
          );
          if (auditResult.rowCount === 0) {
            console.warn(`?? [MPESA CALLBACK] No transaction found for checkout ${CheckoutRequestID}`);
          }
        }

        await client.query('COMMIT');

        setImmediate(() => {
          sendPaymentReceipt({ checkoutRequestId: CheckoutRequestID }).catch((err) => {
            console.error('? Failed to send M-Pesa payment receipt:', err.message);
          });
        });
      } catch (txnError) {
        await client.query('ROLLBACK').catch(() => {});
        throw txnError;
      } finally {
        client.release();
      }
    } else {
      const status = Number(ResultCode) === 1032 ? 'cancelled' : 'failed';
      const updateResult = await dbPool.query(
        `UPDATE pb_mpesa_transactions
         SET status = $2, result_code = $3, result_desc = $4, callback_raw = $5, updated_at = now()
         WHERE checkout_request_id = $1
           AND ledger_posted = false`,
        [CheckoutRequestID, status, ResultCode, ResultDesc, JSON.stringify(req.body)]
      );
      if (updateResult.rowCount === 0) {
        console.warn(`?? [MPESA CALLBACK] No pending transaction updated for checkout ${CheckoutRequestID} (${status})`);
      }
    }

    return res.status(200).json(ackResponse);
  } catch (error) {
    console.error('? M-Pesa callback processing failed:', error.message);
    return res.status(503).json({ ResultCode: 1, ResultDesc: 'Callback processing unavailable' });
  }
});

function buildStkCallbackRaw(row) {
  return {
    source: 'mpesa_stk_call_back',
    id: row.id,
    foreign_id: row.foreign_id,
    transaction_date: row.transaction_date,
    result_code: row.result_code,
    result_desc: row.result_desc,
    mpesa_receipt_no: row.mpesa_receipt_no,
    customer_phone_number: row.customer_phone_number,
    amount: row.amount,
    merchant_request_id: row.merchant_request_id,
    checkout_request_id: row.checkout_request_id,
  };
}

async function reconcileMpesaTransactionFromStkLog(checkoutRequestId, memberNo) {
  const client = await dbPool.connect();
  let shouldSendReceipt = false;

  try {
    await client.query('BEGIN');

    const txnResult = await client.query(
      `SELECT id, member_no, purpose, account_reference, amount, status, ledger_posted
       FROM pb_mpesa_transactions
       WHERE checkout_request_id = $1
         AND member_no = $2
       FOR UPDATE`,
      [checkoutRequestId, memberNo]
    );

    if (txnResult.rows.length === 0) {
      await client.query('ROLLBACK');
      return false;
    }

    const txn = txnResult.rows[0];
    if (txn.status !== 'pending' || txn.ledger_posted) {
      await client.query('ROLLBACK');
      return false;
    }

    const callbackResult = await client.query(
      `SELECT id, foreign_id, transaction_date, result_code, result_desc,
              mpesa_receipt_no, customer_phone_number, amount, merchant_request_id,
              checkout_request_id
       FROM mpesa_stk_call_back
       WHERE checkout_request_id = $1
       ORDER BY id DESC
       LIMIT 1`,
      [checkoutRequestId]
    );

    if (callbackResult.rows.length === 0) {
      await client.query('ROLLBACK');
      return false;
    }

    const callback = callbackResult.rows[0];
    const resultCode = Number(callback.result_code);
    const resultDesc = callback.result_desc || '';
    const callbackRaw = JSON.stringify(buildStkCallbackRaw(callback));

    if (!Number.isInteger(resultCode)) {
      await client.query('ROLLBACK');
      return false;
    }

    if (resultCode === 0) {
      const mpesaReceiptNo = String(callback.mpesa_receipt_no || '').trim();
      const paidAmount = Number(callback.amount);
      const expectedAmount = Number(txn.amount);

      if (!mpesaReceiptNo || !Number.isFinite(paidAmount) || paidAmount <= 0) {
        await client.query('ROLLBACK');
        return false;
      }

      if (Math.round(paidAmount) !== Math.round(expectedAmount)) {
        await client.query(
          `UPDATE pb_mpesa_transactions
           SET status = 'failed',
               result_code = $2,
               result_desc = $3,
               callback_raw = $4,
               updated_at = now()
           WHERE id = $1`,
          [
            txn.id,
            resultCode,
            `M-Pesa paid amount mismatch. Expected KES ${expectedAmount}, received KES ${paidAmount}.`,
            callbackRaw,
          ]
        );
        await client.query('COMMIT');
        return true;
      }

      await client.query(
        `UPDATE pb_mpesa_transactions
         SET status = 'success',
             result_code = $2,
             result_desc = $3,
             mpesa_receipt_no = $4,
             tno = $7,
             receipt_no = CASE WHEN purpose IN ('loan_repayment', 'member_deposit', 'withdrawable_deposit', 'savings') THEN receipt_no ELSE $4 END,
             receipted = CASE WHEN purpose IN ('loan_repayment', 'member_deposit', 'withdrawable_deposit', 'savings') THEN receipted ELSE true END,
             transaction_date = COALESCE(to_timestamp(NULLIF($5, ''), 'YYYYMMDDHH24MISS')::timestamp, now()),
             callback_raw = $6,
             updated_at = now()
         WHERE id = $1`,
        [txn.id, resultCode, resultDesc, mpesaReceiptNo, callback.transaction_date, callbackRaw, checkoutRequestId]
      );

      if (txn.purpose === 'withdrawable_deposit' || txn.purpose === 'savings') {
        await client.query(
          `UPDATE pb_mpesa_transactions
           SET receipted = true,
               ledger_posted = true,
               ledger_posted_at = now()
           WHERE id = $1`,
          [txn.id]
        );
      } else {
        await client.query(
          `UPDATE pb_mpesa_transactions
           SET receipted = true,
               ledger_posted = true,
               ledger_posted_at = now()
           WHERE id = $1`,
          [txn.id]
        );
      }
      shouldSendReceipt = true;
    } else {
      const status = resultCode === 1032 ? 'cancelled' : 'failed';
      await client.query(
        `UPDATE pb_mpesa_transactions
         SET status = $2,
             result_code = $3,
             result_desc = $4,
             callback_raw = $5,
             updated_at = now()
         WHERE id = $1`,
        [txn.id, status, resultCode, resultDesc, callbackRaw]
      );
    }

    await client.query('COMMIT');

    if (shouldSendReceipt) {
      setImmediate(() => {
        sendPaymentReceipt({ checkoutRequestId }).catch((err) => {
          console.error('? Failed to send M-Pesa payment receipt:', err.message);
        });
      });
    }

    return true;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

// ============================================
// LOCAL ENDPOINT: M-PESA PAYMENT STATUS
// ============================================
app.get('/api/v1/mpesa/status/:checkoutRequestId', requireVerifiedProxyAuth, async (req, res) => {
  const { checkoutRequestId } = req.params;

  try {
    await reconcileMpesaTransactionFromStkLog(checkoutRequestId, req.auth.memberNo);

    const result = await dbPool.query(
      `SELECT status, result_desc, mpesa_receipt_no, receipt_no, amount, purpose, account_reference,
              transaction_date, member_no, receipt_emailed
       FROM pb_mpesa_transactions
       WHERE checkout_request_id = $1
         AND member_no = $2`,
      [checkoutRequestId, req.auth.memberNo]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ message: 'Payment request not found.' });
    }

    const txn = result.rows[0];

    return res.json({
      status: txn.status,
      resultDesc: txn.result_desc,
      receiptNo: txn.mpesa_receipt_no,
      saccoReceiptNo: txn.receipt_no && txn.receipt_no !== 'N/A' ? txn.receipt_no : null,
      amount: Number(txn.amount),
      purpose: txn.purpose,
      accountReference: txn.account_reference,
      transactionDate: txn.transaction_date,
      receiptEmailed: txn.receipt_emailed,
    });
  } catch (error) {
    console.error('? Failed to fetch M-Pesa status:', error.message);
    return res.status(500).json({ message: 'Unable to check payment status right now.' });
  }
});

// ============================================
// LOCAL ENDPOINT: INSTANT LOAN DRY RUN
// ============================================
app.post('/api/v1/loan/dry-run', async (req, res) => {
  const {
    memberNo,
    loanAmount,
    periodMonths,
    payMode,
    wstation,
    exp,
    pincome,
  } = req.body || {};

  const INSTANT_LOAN_INTEREST_RATE = 4.5;
  const amount = Number(loanAmount || 0);
  const period = Number(periodMonths || 0);
  const interest = INSTANT_LOAN_INTEREST_RATE;
  const calculation = Number.isFinite(amount) && amount > 0 && Number.isInteger(period) && period > 0
    ? calculateInstantLoanRepayment(amount, period, INSTANT_LOAN_INTEREST_RATE)
    : { totalInterest: 0, totalAmount: 0, monthlyRepayment: 0, roundingAdjustment: 0 };
  const totalInterest = calculation.totalInterest;
  const total = calculation.totalAmount;
  const repayment = calculation.monthlyRepayment;
  const normalizedMemberNo = String(memberNo || '').trim();
  const rawPayMode = String(wstation || payMode || 'N/A').trim() || 'N/A';
  const paymentSplit = resolveInstantLoanPaymentSplit(rawPayMode, repayment, exp, pincome);
  const normalizedPayMode = paymentSplit.payMode;

  console.log(`\n?? [LOCAL] Dry-running instant loan for: ${normalizedMemberNo}`);

  if (!normalizedMemberNo) {
    return res.status(400).json({ success: false, message: 'Member number is required.' });
  }

  if (!amount || amount <= 0 || !Number.isInteger(period) || period < 1 || period > 6) {
    return res.status(400).json({ success: false, message: 'Enter a valid loan amount and a repayment period from 1 to 6 months.' });
  }

  const formatKES = (value) => Number(value || 0).toLocaleString('en-KE', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

  const instantLoanCap = INSTANT_LOAN_MAX_AMOUNT;
  const minimumShareCapital = 10000;

  if (amount < 1000) {
    return res.status(400).json({ success: false, message: 'The minimum instant loan amount is KES 1,000.' });
  }

  if (!paymentSplit.valid) {
    return res.status(400).json({
      success: false,
      message: paymentSplit.message,
      code: 'INVALID_INSTANT_LOAN_PAYMENT_SPLIT',
    });
  }

  try {
    const memberResult = await dbPool.query(
      `SELECT acc_no,
              holders_name,
              date AS member_since,
              COALESCE(loan_blacklisted, false) AS loan_blacklisted
       FROM pb_share_register
       WHERE acc_no = $1`,
      [normalizedMemberNo]
    );

    if (memberResult.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Member record not found.' });
    }

    const member = memberResult.rows[0];
    const sharedFacility = calculateSharedInstantFacility(
      await getEmergencyAdvanceEligibility(dbPool, normalizedMemberNo)
    );
    const availableInstantLimit = Math.min(instantLoanCap, sharedFacility.availableLimit);
    if (amount > availableInstantLimit) {
      return res.status(400).json({
        success: false,
        message: `Your available Instant Loan limit is KES ${formatKES(availableInstantLimit)}. The combined Instant Loan and Emergency Advance limit is 30% of your savings, capped at KES ${formatKES(instantLoanCap)}, less any active or pending balance.`,
        code: 'INSTANT_FACILITY_LIMIT_EXCEEDED',
        eligibility: { ...sharedFacility, availableInstantLimit, requestedAmount: amount },
      });
    }

    const sixMonthsAgo = new Date();
    sixMonthsAgo.setMonth(sixMonthsAgo.getMonth() - 6);

    if (member.loan_blacklisted) {
      return res.status(403).json({
        success: false,
        message: 'Your account is currently not eligible for instant loans. Please contact the Sacco office for assistance.',
        code: 'LOAN_BLACKLISTED',
      });
    }

    if (!member.member_since || new Date(member.member_since) > sixMonthsAgo) {
      return res.status(403).json({
        success: false,
        message: 'Instant loans are available to members who have been active for at least 6 months. Please contact the Sacco office if you need help.',
        code: 'MEMBERSHIP_TOO_NEW',
      });
    }

    const eligibilityResult = await dbPool.query(
      `SELECT
         COALESCE((SELECT SUM(COALESCE(credit, 0) - COALESCE(debit, 0))
                   FROM ac_shares_ledger
                   WHERE account_no = $1), 0) AS shares_ledger_balance,
         COALESCE((SELECT SUM(COALESCE(credit, 0) - COALESCE(debit, 0))
                   FROM ac_shares_capital
                   WHERE account_no = $1), 0) AS share_capital,
         COALESCE((SELECT MAX(outstanding)
                   FROM (
                     SELECT SUM(COALESCE(d.balance, 0) - COALESCE(d.credit_bal, 0)) AS outstanding
                     FROM ac_debtors d
                     JOIN pb_saccoloan l ON l.mem_no = d.account_no AND l.loan_no = d.invoice_no
                     WHERE d.account_no = $1
                       AND upper(coalesce(l.lpurpose, d.item, '')) LIKE '%INSTANT LOAN%'
                     GROUP BY d.invoice_no
                     HAVING SUM(COALESCE(d.balance, 0) - COALESCE(d.credit_bal, 0)) > 0
                   ) unpaid_instant_loans), 0) AS active_instant_balance`,
      [normalizedMemberNo]
    );

    const eligibility = eligibilityResult.rows[0] || {};
    const sharesLedgerBalance = Number(eligibility.shares_ledger_balance || 0);
    const shareCapital = Number(eligibility.share_capital || 0);
    const activeInstantBalance = Number(eligibility.active_instant_balance || 0);
    const shareCapitalBasedLimit = sharesLedgerBalance * 3;

    if (shareCapital < minimumShareCapital) {
      return res.status(403).json({
        success: false,
        message: `Instant loan applications require minimum share capital of KES ${formatKES(minimumShareCapital)}. Your current share capital is KES ${formatKES(shareCapital)}.`,
        code: 'INSUFFICIENT_SHARE_CAPITAL',
        eligibility: { shareCapital, requiredShareCapital: minimumShareCapital },
      });
    }

    if (activeInstantBalance > 0) {
      return res.status(409).json({
        success: false,
        message: `You already have an unpaid instant loan balance of KES ${formatKES(activeInstantBalance)}. Please clear it before applying for another instant loan.`,
        code: 'EXISTING_INSTANT_LOAN_BALANCE',
        eligibility: { activeInstantBalance },
      });
    }

    if (sharesLedgerBalance < amount) {
      return res.status(403).json({
        success: false,
        message: `Your share capital balance is KES ${formatKES(sharesLedgerBalance)}. To apply for this instant loan, your share capital should be at least KES ${formatKES(amount)}.`,
        code: 'INSUFFICIENT_SHARE_CAPITAL_BALANCE',
        eligibility: { sharesLedgerBalance, requestedAmount: amount },
      });
    }

    if (amount > shareCapitalBasedLimit) {
      return res.status(403).json({
        success: false,
        message: `Based on your share capital of KES ${formatKES(sharesLedgerBalance)}, your maximum eligible loan is KES ${formatKES(shareCapitalBasedLimit)}. For higher amounts, please contact the Sacco office.`,
        code: 'SHARE_CAPITAL_MULTIPLE_EXCEEDED',
        eligibility: { sharesLedgerBalance, shareCapitalBasedLimit, requestedAmount: amount },
      });
    }

    const existingPendingResult = await dbPool.query(
      `SELECT loan_no
       FROM pb_saccoloan
       WHERE mem_no = $1
         AND COALESCE(processed, false) = false
         AND upper(coalesce(lpurpose, '')) = 'METRO SACCO INSTANT LOAN'
       ORDER BY id DESC
       LIMIT 1`,
      [normalizedMemberNo]
    );

    if (existingPendingResult.rows.length > 0) {
      return res.status(409).json({
        success: false,
        message: `You already have a pending instant loan application (${existingPendingResult.rows[0].loan_no}). Please wait for approval before applying again.`,
        code: 'EXISTING_PENDING_INSTANT_LOAN',
        loanNo: existingPendingResult.rows[0].loan_no,
      });
    }

    return res.json({
        success: true,
        dryRun: true,
      message: 'Instant loan dry run passed. No loan was created.',
      memberNo: normalizedMemberNo,
      memberName: member.holders_name,
      payMode: normalizedPayMode,
      applicationMode: INSTANT_LOAN_APPLICATION_MODE,
      paymentSplit: { exp: paymentSplit.exp, pincome: paymentSplit.pincome },
      calculation: {
        amount,
        periodMonths: period,
        monthlyInterestRate: interest,
        totalInterest,
        totalAmount: total,
        monthlyRepayment: repayment,
        roundingAdjustment: calculation.roundingAdjustment,
      },
      dbPreview: {
        interest,
        total,
        repayment,
      },
      eligibility: {
        shareCapital,
        sharesLedgerBalance,
        shareCapitalBasedLimit,
        activeInstantBalance,
        ...sharedFacility,
        availableInstantLimit,
      },
    });
  } catch (error) {
    console.error('Instant loan dry run failed:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Unable to dry-run instant loan right now.',
      error: error.message,
    });
  }
});

// ============================================
// LOCAL ENDPOINT: ACTIVE INSTANT LOANS
// ============================================
app.get('/api/v1/instant/:memberNo', async (req, res) => {
  const { memberNo } = req.params;
  console.log(`\nðŸ“˜ [LOCAL] Fetching active instant loans for: ${memberNo}`);

  try {
    const activeLoanResult = await dbPool.query(
      `SELECT loan_no AS "loanNo",
              upper(lpurpose) AS "loanPurpose",
              cdate AS "startDate",
              edate AS "endDate",
              period,
              interest,
              amount,
              repayment,
              total,
              COALESCE(NULLIF(wstation, ''), 'N/A') AS "payMode",
              ROUND(SUM(COALESCE(balance, 0) - COALESCE(credit_bal, 0))::numeric, 2) AS "outStanding",
              CASE
                WHEN ROUND(SUM(COALESCE(balance, 0) - COALESCE(credit_bal, 0))::numeric, 2) < 0 THEN 'Credit Balance'
                ELSE 'Active'
              END AS status
       FROM ac_debtors, pb_saccoloan
       WHERE mem_no = account_no
        AND invoice_no = loan_no
        AND account_no = $1
        GROUP BY loan_no, lpurpose, amount, cdate, edate, period, interest, repayment, total, wstation
       HAVING ABS(ROUND(SUM(COALESCE(balance, 0) - COALESCE(credit_bal, 0))::numeric, 2)) >= ${LOAN_OUTSTANDING_TOLERANCE}
       ORDER BY cdate`,
      [memberNo]
    );

    if (activeLoanResult.rows.length === 0) {
      return res.json({
        status: 404,
        message: 'Could not fetch data',
        data: null,
      });
    }

    return res.json({
      status: 200,
      message: 'OK',
      data: activeLoanResult.rows,
    });
  } catch (error) {
    console.error('âŒ Failed to fetch active instant loans:', error.message);
    return res.status(500).json({
      error: 'Failed to fetch active instant loans',
      message: error.message,
    });
  }
});

// ============================================
// LOCAL ENDPOINT: PENDING LOAN APPLICATIONS
// ============================================
app.get('/api/v1/loan-applications/:memberNo', async (req, res) => {
  const { memberNo } = req.params;
  console.log(`\nðŸ“‹ [LOCAL] Fetching pending loan applications for: ${memberNo}`);

  try {
    const pendingResult = await dbPool.query(
      `SELECT loan_no AS "loanNo",
              upper(lpurpose) AS "loanPurpose",
              cdate AS "startDate",
              edate AS "endDate",
              period,
              amount,
              total,
              repayment,
              interest,
              interest AS "interestRate",
              COALESCE(NULLIF(wstation, ''), 'N/A') AS "payMode",
              COALESCE(total, amount, 0) AS "outStanding",
              true AS "isPending",
              'Pending Approval' AS status
       FROM pb_saccoloan
       WHERE mem_no = $1
         AND COALESCE(processed, false) = false
       ORDER BY cdate DESC, id DESC`,
      [memberNo]
    );

    return res.json({
      success: true,
      data: pendingResult.rows,
    });
  } catch (error) {
    console.error('âŒ Failed to fetch pending loan applications:', error.message);
    return res.status(500).json({
      error: 'Failed to fetch pending loan applications',
      message: error.message,
    });
  }
});

// ============================================
// LOCAL ENDPOINT: LOAN STATEMENT PDF
// ============================================
app.post('/api/v1/loan-statement-direct', async (req, res) => {
  const {
    loanNo,
    memberNo,
    startDate,
    endDate,
    principalAmount,
    outstandingBalance,
    purpose: requestedPurpose,
    period: requestedPeriod,
    status: requestedStatus,
    isPending: requestedIsPending,
    payMode: requestedPayMode,
    interestRate: requestedInterestRate,
  } = req.body;
  console.log(`\nðŸ“„ [LOCAL] Generating PDF for Loan: ${loanNo}`);
  
  try {
    const headerResult = await dbPool.query("SELECT header_name FROM pb_header LIMIT 1");
    const organisationName = headerResult.rows[0]?.header_name || 'METROPOLITAN HOSPITAL SACCO LTD';
    
    let loanResult = await dbPool.query(
      `SELECT lpurpose as purpose, amount, cdate as start_date, edate as end_date, period, interest, wstation, repayment, total
       FROM pb_saccoloan WHERE loan_no = $1`,
      [loanNo]
    );

    let isPendingApplication = false;
    if (loanResult.rows.length === 0) {
      loanResult = await dbPool.query(
        `SELECT lpurpose as purpose,
                amount,
                cdate as start_date,
                edate as end_date,
                period,
                interest,
                wstation,
                repayment,
                total
         FROM pb_saccoloan1
         WHERE loan_no = $1`,
        [loanNo]
      );
      isPendingApplication = loanResult.rows.length > 0;
    }

    if (loanResult.rows.length === 0) {
      return res.status(404).json({ error: 'Loan not found' });
    }
    const loan = loanResult.rows[0];
    const normalizedStartDate = convertDateFormat(startDate) || loan.start_date;
    const requestedEndDate = convertDateFormat(endDate) || loan.end_date;
    const today = new Date().toISOString().slice(0, 10);
    // A loan's scheduled maturity date can be in the past while repayments keep
    // posting after it (overdue/extended loans), so never cut the transaction
    // window off earlier than today.
    const normalizedEndDate = requestedEndDate && requestedEndDate > today ? requestedEndDate : today;
    let currentOutstanding = parseFloat(outstandingBalance ?? loan.total ?? loan.amount ?? 0) || 0;
    if (!isPendingApplication) {
      const outstandingResult = await dbPool.query(
        `SELECT COALESCE(SUM(COALESCE(balance, 0) - COALESCE(credit_bal, 0)), 0) AS outstanding
         FROM ac_debtors
         WHERE account_no = $1 AND invoice_no = $2`,
        [memberNo, loanNo]
      );
      currentOutstanding = parseFloat(outstandingResult.rows[0]?.outstanding || 0);
    }
    currentOutstanding = Math.round(currentOutstanding * 100) / 100;
    if (Math.abs(currentOutstanding) < LOAN_OUTSTANDING_TOLERANCE) {
      currentOutstanding = 0;
    }

    const displayPrincipal = parseFloat(loan.amount ?? principalAmount ?? 0) || 0;
    const displayOutstanding = currentOutstanding;
    const displayPurpose = loan.purpose || requestedPurpose || 'N/A';
    const displayPeriod = loan.period ?? requestedPeriod ?? 0;
    const displayStatus = requestedStatus || (requestedIsPending || isPendingApplication ? 'Pending Approval' : 'Active');
    const displayPayMode = loan.wstation || requestedPayMode || 'N/A';
    const displayInterestRate = loan.interest ?? requestedInterestRate ?? 0;
    const displayMonthlyRepayment = Number(loan.repayment || 0);
    const displayTotalRepayable = Number(loan.total || 0);
    
    const memberResult = await dbPool.query(
      `SELECT holders_name, id_no, tel1, email_add, acc_no 
       FROM pb_share_register WHERE acc_no = $1`,
      [memberNo]
    );
    
    if (memberResult.rows.length === 0) {
      return res.status(404).json({ error: 'Member not found' });
    }
    const member = memberResult.rows[0];
    
    let openingBalance = 0;
    let transResult = { rows: [] };

    if (!isPendingApplication) {
      const openingResult = await dbPool.query(
        `SELECT COALESCE(SUM(balance - credit_bal), 0) as opening_balance
         FROM ac_debtors 
         WHERE account_no = $1 AND invoice_no = $2 AND date::date < $3::date`,
        [memberNo, loanNo, normalizedStartDate]
      );
      openingBalance = parseFloat(openingResult.rows[0]?.opening_balance || 0);

      transResult = await dbPool.query(
        `SELECT TO_CHAR(date, 'DD/MM/YYYY') as trans_date,
                initcap(item) as item, reference_no, receipt_no, cheque_no,
                COALESCE(balance, 0) as debit, COALESCE(credit_bal, 0) as credit
         FROM ac_debtors 
         WHERE account_no = $1 AND invoice_no = $2
           AND date::date BETWEEN $3::date AND $4::date
           AND (balance <> 0 OR credit_bal <> 0)
         ORDER BY date ASC`,
        [memberNo, loanNo, normalizedStartDate, normalizedEndDate]
      );
    }
    
    const doc = new PDFDocument({ margin: 50, size: 'A4' });
    const chunks = [];
    
    doc.on('data', chunk => chunks.push(chunk));
    doc.on('end', () => {
      const pdfBuffer = Buffer.concat(chunks);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename=loan-statement-${loanNo}.pdf`);
      res.send(pdfBuffer);
    });

    const pageLeft = 50;
    const pageRight = 550;
    const pageWidth = pageRight - pageLeft;
    const formatMoney = (value) => Number(value || 0).toLocaleString(undefined, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    const formatInterestDisplay = (value) => {
      if (value === undefined || value === null || value === '') return 'N/A';
      const numeric = Number(value);
      if (!Number.isFinite(numeric)) return String(value);
      return numeric > 100 ? `KES ${formatMoney(numeric)}` : `${numeric.toFixed(2)}% / month`;
    };

    const drawSectionTitle = (title) => {
      doc.moveDown(0.2);
      doc
        .font('Helvetica-Bold')
        .fontSize(10)
        .fillColor('#111827')
        .text(title, pageLeft, doc.y, {
          width: pageWidth,
          align: 'center',
        });
      doc.moveDown(0.35);
    };

    const drawReportFooter = () => {
      if (doc.y > 725) {
        doc.addPage();
      }

      doc.moveDown(0.7);
      doc
        .font('Helvetica')
        .fontSize(8)
        .fillColor('#374151')
        .text('This is a computer-generated statement.', pageLeft, doc.y, {
          width: pageWidth,
          align: 'center',
        });
      doc.moveDown(0.25);
      doc.text(`Generated on: ${new Date().toLocaleString()}`, pageLeft, doc.y, {
        width: pageWidth,
        align: 'center',
      });
      doc.fillColor('#000000');
    };

    const drawInfoTable = (title, rows) => {
      drawSectionTitle(title);
      let y = doc.y + 6;
      const rowHeight = 20;
      const columns = [
        { x: pageLeft, width: 78, type: 'label' },
        { x: pageLeft + 78, width: 172, type: 'value' },
        { x: pageLeft + 250, width: 78, type: 'label' },
        { x: pageLeft + 328, width: 172, type: 'value' },
      ];

      rows.forEach((row) => {
        columns.forEach((column, index) => {
          doc.rect(column.x, y, column.width, rowHeight).stroke();
          doc
            .font(column.type === 'label' ? 'Helvetica-Bold' : 'Helvetica')
            .fontSize(8)
            .text(row[index] || '', column.x + 4, y + 6, {
              width: column.width - 8,
              height: rowHeight - 6,
              ellipsis: true,
            });
        });
        y += rowHeight;
      });

      doc.y = y + 10;
    };

    const transactionColumns = [
      { key: 'date', label: 'Date', x: pageLeft, width: 52, align: 'left' },
      { key: 'description', label: 'Description', x: pageLeft + 52, width: 130, align: 'left' },
      { key: 'refNo', label: 'Ref No', x: pageLeft + 182, width: 58, align: 'left' },
      { key: 'receiptNo', label: 'Receipt No', x: pageLeft + 240, width: 58, align: 'left' },
      { key: 'debit', label: 'Debit (KES)', x: pageLeft + 298, width: 67, align: 'right' },
      { key: 'credit', label: 'Credit (KES)', x: pageLeft + 365, width: 67, align: 'right' },
      { key: 'balance', label: 'Running Amt (KES)', x: pageLeft + 432, width: 68, align: 'right' },
    ];

    const drawTransactionHeader = (y) => {
      doc.rect(pageLeft, y, pageWidth, 20).fillAndStroke('#f3f4f6', '#111827');
      transactionColumns.forEach((column) => {
        doc
          .fillColor('#111827')
          .font('Helvetica-Bold')
          .fontSize(7.5)
          .text(column.label, column.x + 4, y + 6, {
            width: column.width - 8,
            align: column.align,
          });
      });
      doc.fillColor('#000000');
      return y + 20;
    };

    const drawTransactionRow = (y, row, options = {}) => {
      const rowHeight = options.rowHeight || 18;
      doc.rect(pageLeft, y, pageWidth, rowHeight).stroke();

      transactionColumns.forEach((column) => {
        doc.moveTo(column.x, y).lineTo(column.x, y + rowHeight).stroke();
        doc
          .font(options.bold ? 'Helvetica-Bold' : 'Helvetica')
          .fontSize(7.5)
          .text(row[column.key] || '-', column.x + 4, y + 5, {
            width: column.width - 8,
            height: rowHeight - 5,
            align: column.align,
            ellipsis: true,
          });
      });
      doc.moveTo(pageRight, y).lineTo(pageRight, y + rowHeight).stroke();

      return y + rowHeight;
    };
    
    // Generate PDF
    doc.fontSize(16).font('Helvetica-Bold').text(organisationName, { align: 'center' });
    doc.moveDown();
    doc
      .fontSize(14)
      .font('Helvetica-Bold')
      .text(isPendingApplication ? 'LOAN APPLICATION SUMMARY' : 'LOAN STATEMENT', { align: 'center' });
    doc.moveDown();
    
    drawInfoTable('MEMBER INFORMATION', [
      ['Name', member.holders_name || 'N/A', 'Member No', member.acc_no || memberNo],
      ['ID No', member.id_no || 'N/A', 'Phone', member.tel1 || 'N/A'],
      ['Email', member.email_add || 'N/A', 'Print Date', new Date().toLocaleDateString('en-GB')],
    ]);

    const loanInfoRows = [
      ['Loan Number', loanNo, 'Purpose', displayPurpose],
      ['Principal', `KES ${formatMoney(displayPrincipal)}`, 'Outstanding', `KES ${formatMoney(displayOutstanding)}`],
      ['Monthly Repayment', displayMonthlyRepayment > 0 ? `KES ${formatMoney(displayMonthlyRepayment)}` : 'N/A', 'Total Repayable', `KES ${formatMoney(displayTotalRepayable)}`],
      ['Interest Rate', formatInterestDisplay(displayInterestRate), 'Period', `${displayPeriod || 0} months`],
      ['Pay Mode', displayPayMode, '', ''],
      ['Start Date', loan.start_date ? new Date(loan.start_date).toLocaleDateString('en-GB') : 'N/A', 'End Date', loan.end_date ? new Date(loan.end_date).toLocaleDateString('en-GB') : 'N/A'],
      ['Status', displayStatus, '', ''],
    ];
    drawInfoTable('LOAN INFORMATION', loanInfoRows);

    if (displayTotalRepayable > 0 && displayTotalRepayable < Math.max(displayPrincipal, displayOutstanding)) {
      doc
        .font('Helvetica')
        .fontSize(8)
        .fillColor('#92400e')
        .text(
          'Data note: Total Repayable is shown exactly as stored in the Sacco database and is lower than the principal/outstanding figure.',
          pageLeft,
          doc.y,
          { width: pageWidth, align: 'left' }
        );
      doc.fillColor('#000000');
      doc.moveDown(0.5);
    }

    if (isPendingApplication) {
      drawSectionTitle('APPLICATION STATUS');
      doc.moveDown(0.5);
      doc.font('Helvetica').fontSize(10);
      doc.text('This loan was created successfully and is still pending approval/posting.', pageLeft, doc.y, {
        width: pageWidth,
        align: 'center',
      });
      doc.text('A full transactional loan statement becomes available after the loan is posted to the live loan ledger.', pageLeft, doc.y, {
        width: pageWidth,
        align: 'center',
      });
    } else {
      drawSectionTitle('TRANSACTION HISTORY');

      let runningBalance = openingBalance;
      let totalDebit = 0, totalCredit = 0;
      let y = doc.y + 10;

      y = drawTransactionHeader(y);
      y = drawTransactionRow(y, {
        date: '-',
        description: 'OPENING BALANCE',
        refNo: '-',
        receiptNo: '-',
        debit: '-',
        credit: '-',
        balance: formatMoney(openingBalance),
      }, { bold: true });

      for (const row of transResult.rows) {
        const debit = parseFloat(row.debit) || 0;
        const credit = parseFloat(row.credit) || 0;
        runningBalance = runningBalance + debit - credit;
        totalDebit += debit;
        totalCredit += credit;

        if (y > 700) {
          doc.addPage();
          y = 50;
          y = drawTransactionHeader(y);
        }

        y = drawTransactionRow(y, {
          date: row.trans_date || '-',
          description: row.item || 'Transaction',
          refNo: row.reference_no || '-',
          receiptNo: row.cheque_no || row.receipt_no || '-',
          debit: debit > 0 ? formatMoney(debit) : '-',
          credit: credit > 0 ? formatMoney(credit) : '-',
          balance: formatMoney(runningBalance),
        });
      }

      if (y > 680) {
        doc.addPage();
        y = drawTransactionHeader(50);
      }
      y += 4;
      y = drawTransactionRow(y, {
        date: '',
        description: 'TOTALS',
        refNo: '',
        receiptNo: '',
        debit: formatMoney(totalDebit),
        credit: formatMoney(totalCredit),
        balance: formatMoney(runningBalance),
      }, { bold: true });
      y = drawTransactionRow(y, {
        date: '',
        description: 'CLOSING BALANCE',
        refNo: '',
        receiptNo: '',
        debit: '',
        credit: '',
        balance: formatMoney(runningBalance),
      }, { bold: true });
      doc.y = y + 10;
    }
    
    drawReportFooter();
    doc.end();
    
  } catch (error) {
    console.error('   âŒ Error:', error.message);
    res.status(500).json({ error: error.message });
  }
});

// ============================================
// LOCAL ENDPOINT: WITHDRAWABLE DEPOSIT STATEMENT PDF
// ============================================
app.post('/api/v1/withdrawable-statement-direct', async (req, res) => {
  const { accountNo, startDate, endDate } = req.body;
  console.log(`\nðŸ“„ [LOCAL] Generating Withdrawable Statement for: ${accountNo}`);
  
  try {
    const headerResult = await dbPool.query("SELECT header_name FROM pb_header LIMIT 1");
    const organisationName = headerResult.rows[0]?.header_name || 'METROPOLITAN HOSPITAL SACCO LTD';
    
    const accountResult = await dbPool.query(
      `SELECT holders_name, acc_no, tel1, postal_code, postal_address, id_no, email_add
       FROM pb_wdeposit_register WHERE acc_no = $1`,
      [accountNo]
    );
    
    if (accountResult.rows.length === 0) {
      return res.status(404).json({ error: 'Account not found' });
    }
    const account = accountResult.rows[0];
    
    const openingResult = await dbPool.query(
      `SELECT COALESCE(SUM(credit - debit), 0) as opening_balance
       FROM ac_wdeposit_payable 
       WHERE account_no = $1 AND date::date < $2::date`,
      [accountNo, startDate]
    );
    const openingBalance = parseFloat(openingResult.rows[0]?.opening_balance || 0);
    
    const transResult = await dbPool.query(
      `SELECT TO_CHAR(date, 'DD/MM/YYYY') as trans_date,
              initcap(item) as item, reference_no, receipt_no,
              COALESCE(debit, 0) as debit, COALESCE(credit, 0) as credit
       FROM ac_wdeposit_payable 
       WHERE account_no = $1 
         AND date::date BETWEEN $2::date AND $3::date
         AND (debit <> 0 OR credit <> 0)
       ORDER BY date ASC`,
      [accountNo, startDate, endDate]
    );
    
    const doc = new PDFDocument({ margin: 50, size: 'A4' });
    const chunks = [];
    
    doc.on('data', chunk => chunks.push(chunk));
    doc.on('end', () => {
      const pdfBuffer = Buffer.concat(chunks);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename=withdrawable-statement-${accountNo}.pdf`);
      res.send(pdfBuffer);
    });

    const pageLeft = 50;
    const pageRight = 550;
    const pageWidth = pageRight - pageLeft;
    const formatMoney = (value) => Number(value || 0).toLocaleString(undefined, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });

    const drawSectionTitle = (title) => {
      doc.moveDown(0.2);
      doc
        .font('Helvetica-Bold')
        .fontSize(10)
        .fillColor('#111827')
        .text(title, pageLeft, doc.y, {
          width: pageWidth,
          align: 'center',
        });
      doc.moveDown(0.35);
    };

    const drawInfoTable = (title, rows) => {
      drawSectionTitle(title);
      let y = doc.y + 6;
      const rowHeight = 20;
      const columns = [
        { x: pageLeft, width: 78, type: 'label' },
        { x: pageLeft + 78, width: 172, type: 'value' },
        { x: pageLeft + 250, width: 78, type: 'label' },
        { x: pageLeft + 328, width: 172, type: 'value' },
      ];

      rows.forEach((row) => {
        columns.forEach((column, index) => {
          doc.rect(column.x, y, column.width, rowHeight).stroke();
          doc
            .font(column.type === 'label' ? 'Helvetica-Bold' : 'Helvetica')
            .fontSize(8)
            .fillColor('#111827')
            .text(row[index] || '', column.x + 4, y + 6, {
              width: column.width - 8,
              height: rowHeight - 6,
              ellipsis: true,
            });
        });
        y += rowHeight;
      });

      doc.y = y + 10;
    };

    const transactionColumns = [
      { key: 'date', label: 'Date', x: pageLeft, width: 52, align: 'left' },
      { key: 'description', label: 'Narration', x: pageLeft + 52, width: 130, align: 'left' },
      { key: 'refNo', label: 'Ref No', x: pageLeft + 182, width: 58, align: 'left' },
      { key: 'receiptNo', label: 'Receipt No', x: pageLeft + 240, width: 58, align: 'left' },
      { key: 'debit', label: 'Withdrawn (KES)', x: pageLeft + 298, width: 67, align: 'right' },
      { key: 'credit', label: 'Deposited (KES)', x: pageLeft + 365, width: 67, align: 'right' },
      { key: 'balance', label: 'Running Amt (KES)', x: pageLeft + 432, width: 68, align: 'right' },
    ];

    const drawTransactionHeader = (y) => {
      doc.rect(pageLeft, y, pageWidth, 22).fillAndStroke('#f3f4f6', '#111827');
      transactionColumns.forEach((column) => {
        doc
          .fillColor('#111827')
          .font('Helvetica-Bold')
          .fontSize(7)
          .text(column.label, column.x + 4, y + 6, {
            width: column.width - 8,
            align: column.align,
          });
      });
      doc.fillColor('#000000');
      return y + 22;
    };

    const drawTransactionRow = (y, row, options = {}) => {
      const rowHeight = options.rowHeight || 18;
      doc.rect(pageLeft, y, pageWidth, rowHeight).stroke();

      transactionColumns.forEach((column) => {
        doc.moveTo(column.x, y).lineTo(column.x, y + rowHeight).stroke();
        doc
          .font(options.bold ? 'Helvetica-Bold' : 'Helvetica')
          .fontSize(7.5)
          .fillColor('#111827')
          .text(row[column.key] || '-', column.x + 4, y + 5, {
            width: column.width - 8,
            height: rowHeight - 5,
            align: column.align,
            ellipsis: true,
          });
      });
      doc.moveTo(pageRight, y).lineTo(pageRight, y + rowHeight).stroke();

      return y + rowHeight;
    };

    const drawReportFooter = () => {
      if (doc.y > 725) {
        doc.addPage();
      }

      doc.moveDown(0.7);
      doc
        .font('Helvetica')
        .fontSize(8)
        .fillColor('#374151')
        .text('This is a computer-generated statement.', pageLeft, doc.y, {
          width: pageWidth,
          align: 'center',
        });
      doc.moveDown(0.25);
      doc.text(`Generated on: ${new Date().toLocaleString()}`, pageLeft, doc.y, {
        width: pageWidth,
        align: 'center',
      });
      doc.fillColor('#000000');
    };
    
    doc.fontSize(16).font('Helvetica-Bold').text(organisationName, { align: 'center' });
    doc.moveDown();
    doc.fontSize(14).font('Helvetica-Bold').text('WITHDRAWABLE DEPOSITS STATEMENT', { align: 'center' });
    doc.moveDown();
    
    drawInfoTable('ACCOUNT INFORMATION', [
      ['Name', account.holders_name || 'N/A', 'Account No', account.acc_no || accountNo],
      ['ID No', account.id_no || 'N/A', 'Phone', account.tel1 || 'N/A'],
      ['Email', account.email_add || 'N/A', 'Print Date', new Date().toLocaleDateString('en-GB')],
    ]);

    drawInfoTable('STATEMENT PERIOD', [
      ['From', new Date(startDate).toLocaleDateString('en-GB'), 'To', new Date(endDate).toLocaleDateString('en-GB')],
    ]);

    drawSectionTitle('TRANSACTION HISTORY');
    
    let runningBalance = openingBalance;
    let totalDebit = 0, totalCredit = 0;
    let y = doc.y + 10;
    
    y = drawTransactionHeader(y);
    y = drawTransactionRow(y, {
      date: '-',
      description: 'BAL/BF',
      refNo: '-',
      receiptNo: '-',
      debit: '-',
      credit: '-',
      balance: formatMoney(openingBalance),
    }, { bold: true });
    
    for (const row of transResult.rows) {
      const debit = parseFloat(row.debit) || 0;
      const credit = parseFloat(row.credit) || 0;
      runningBalance = runningBalance + credit - debit;
      totalDebit += debit;
      totalCredit += credit;
      
      if (y > 700) {
        doc.addPage();
        y = 50;
        y = drawTransactionHeader(y);
      }
      
      y = drawTransactionRow(y, {
        date: row.trans_date || '-',
        description: row.item || 'Transaction',
        refNo: row.reference_no || '-',
        receiptNo: row.cheque_no || row.receipt_no || '-',
        debit: debit > 0 ? formatMoney(debit) : '-',
        credit: credit > 0 ? formatMoney(credit) : '-',
        balance: formatMoney(runningBalance),
      });
    }
    
    if (y > 680) {
      doc.addPage();
      y = drawTransactionHeader(50);
    }
    y += 4;
    y = drawTransactionRow(y, {
      date: '',
      description: 'TOTALS',
      refNo: '',
      receiptNo: '',
      debit: formatMoney(totalDebit),
      credit: formatMoney(totalCredit),
      balance: formatMoney(runningBalance),
    }, { bold: true });
    y = drawTransactionRow(y, {
      date: '',
      description: 'CLOSING BALANCE',
      refNo: '',
      receiptNo: '',
      debit: '',
      credit: '',
      balance: formatMoney(runningBalance),
    }, { bold: true });
    doc.y = y + 10;
    
    drawReportFooter();
    doc.end();
    
  } catch (error) {
    console.error('   âŒ Error:', error.message);
    res.status(500).json({ error: error.message });
  }
});

// ============================================
// Start the server
// ============================================
app.listen(port, '0.0.0.0', () => {
  console.log(`\n${'='.repeat(60)}`);
  console.log(`ðŸš€ PROXY SERVER RUNNING on port ${port}`);
  console.log(`${'='.repeat(60)}`);
  console.log(`ðŸ“ URL: http://localhost:${port}`);
  console.log(`\nðŸŒ± Spring Boot backend: ${SPRING_API_BASE}`);
  console.log(`ðŸ”„ Live remote server:  ${LIVE_API_BASE}`);
  console.log(`\nâœ… SPRING BOOT ENDPOINTS (â†’ localhost:8080):`);
  console.log(`\nðŸ“„ LOCAL ENDPOINTS (handled here):`);
  console.log(`   POST   /api/v1/auth/authenticate`);
  console.log(`   POST   /api/v1/auth/registerOtp`);
  console.log(`   POST   /api/v1/auth/change-password`);
  console.log(`   POST   /api/v1/auth/register`);
  console.log(`   POST   /api/v1/loan-statement-direct`);
  console.log(`   POST   /api/v1/withdrawable-statement-direct`);
  console.log(`\nðŸ§ª TEST ENDPOINT: http://localhost:${port}/api/v1/test`);
  console.log(`${'='.repeat(60)}\n`);
});



































