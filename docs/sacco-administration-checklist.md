# SACCO administration implementation checklist

Status reflects repository implementation, not production deployment or office acceptance.

- [x] Separate staff sign-in, invitation, email OTP and password recovery implemented; live email delivery still requires a controlled test.
- [x] Server-side staff permissions and filtered navigation implemented for existing administrative pages.
- [x] Register search, CSV export, populated register contact and address editing, account status editing, and transactional audit implemented; real record changes require office validation. Register contact edits affect verification and do not synchronise portal profile contacts.
- [x] Role-restricted live loan and portal M-Pesa activity cards implemented; database queries verified in read-only mode.
- [x] Read-only member registration report with CSV download and paginated audit history implemented.
- [x] Read-only loan application, portal payment and disbursement pages implemented; read-only query checks against the SACCO database passed. Office acceptance is pending.
- [ ] Loan administration: confirm application states, guarantor workflow, officer permissions, office approvals and whether/how changes are written by the core system.
- [ ] Finance administration: confirm reconciliation ownership, payment status meanings, exception handling and accounting workflow before providing financial actions.
- [ ] Communications: establish SACCO-specific email and SMS senders, member consent, audience filters, delivery confirmation, queues and controlled testing before enabling campaigns.
- [ ] Support: agree on member contact channels, case ownership, data retention, response notifications and reporting; implement and test end-to-end.
- [ ] Reports: reconcile definitions against the register and core accounting system, then add agreed filters and exports.
- [ ] Validate permissions for every staff role, desktop/mobile usability, accessibility, and user acceptance with the office.
- [ ] Apply and verify required migrations in the target environment, test email delivery and deploy with rollback procedures. Production build is user-run.

Source tables currently used for operations: `loan_applications`, `pb_mpesa_transactions`, and `pb_mpesa_b2c_transactions`. Portal payment status is distinct from ledger posting; these pages do not claim to reconcile the entire SACCO ledger.

The existing `pb_complaints` table contains a code, department, description, author and dates but no clear member link or workflow status. Its ownership and meaning must be confirmed before presenting it as a member-support case system.
