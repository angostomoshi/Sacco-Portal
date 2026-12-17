'use strict';
const express = require('express');

function createOperationsRouter({ pool, authenticate, authorize }) {
  const router = express.Router();
  const read = (permission, source) => async (req, res) => {
    const page = Math.max(1, Math.min(10000, Number.parseInt(req.query.page, 10) || 1));
    const search = String(req.query.search || '').trim().slice(0, 100);
    const size = 25;
    const queries = {
      loans: `SELECT id, applicant_no AS member_no, applicant_names AS member_name, loan_type, loan_amount AS requested_amount, application_date, loan_status, approved, paid
        FROM loan_applications
        WHERE ($1::text = '' OR applicant_no ILIKE '%' || $1 || '%' OR applicant_names ILIKE '%' || $1 || '%' OR id::text = $1)
        ORDER BY application_date DESC NULLS LAST, id DESC LIMIT $2 OFFSET $3`,
      payments: `SELECT id, member_no, purpose, account_reference, amount, status, result_desc, mpesa_receipt_no, ledger_posted, created_at
        FROM pb_mpesa_transactions
        WHERE ($1::text = '' OR member_no ILIKE '%' || $1 || '%' OR account_reference ILIKE '%' || $1 || '%' OR mpesa_receipt_no ILIKE '%' || $1 || '%')
        ORDER BY created_at DESC NULLS LAST, id DESC LIMIT $2 OFFSET $3`,
      disbursements: `SELECT id, member_no, loan_no, amount, status, result_desc, transaction_id, ledger_posted, created_at
        FROM pb_mpesa_b2c_transactions
        WHERE ($1::text = '' OR member_no ILIKE '%' || $1 || '%' OR loan_no ILIKE '%' || $1 || '%' OR transaction_id ILIKE '%' || $1 || '%')
        ORDER BY created_at DESC NULLS LAST, id DESC LIMIT $2 OFFSET $3`,
    };
    try {
      const result = await pool.query(queries[source], [search, size + 1, (page - 1) * size]);
      return res.json({ rows: result.rows.slice(0, size), page, hasMore: result.rows.length > size, asOf: new Date().toISOString() });
    } catch (error) {
      console.error(`Unable to load admin ${source}:`, error.message);
      return res.status(503).json({ message: 'These records could not be loaded. Please try again or contact the office.' });
    }
  };
  router.get('/loans', authenticate, authorize('admin:loans:read'), read('admin:loans:read', 'loans'));
  router.get('/finance/payments', authenticate, authorize('admin:finance:read'), read('admin:finance:read', 'payments'));
  router.get('/finance/disbursements', authenticate, authorize('admin:finance:read'), read('admin:finance:read', 'disbursements'));
  router.get('/metrics/loans', authenticate, authorize('admin:loans:read'), async (req, res) => {
    try {
      const result = await pool.query(`SELECT count(*)::int AS total, count(*) FILTER (WHERE approved IS TRUE)::int AS approved, count(*) FILTER (WHERE approved IS NULL)::int AS approval_unrecorded FROM loan_applications`);
      return res.json(result.rows[0]);
    } catch (error) { console.error('Unable to load loan statistics:', error.message); return res.status(503).json({ message: 'Loan statistics are unavailable.' }); }
  });
  router.get('/metrics/finance', authenticate, authorize('admin:finance:read'), async (req, res) => {
    try {
      const result = await pool.query(`SELECT (SELECT count(*)::int FROM pb_mpesa_transactions) AS payments, (SELECT count(*)::int FROM pb_mpesa_transactions WHERE ledger_posted IS TRUE) AS payments_posted, (SELECT count(*)::int FROM pb_mpesa_b2c_transactions) AS disbursements, (SELECT count(*)::int FROM pb_mpesa_b2c_transactions WHERE ledger_posted IS TRUE) AS disbursements_posted`);
      return res.json(result.rows[0]);
    } catch (error) { console.error('Unable to load finance statistics:', error.message); return res.status(503).json({ message: 'Finance statistics are unavailable.' }); }
  });
  return router;
}
module.exports = { createOperationsRouter };
