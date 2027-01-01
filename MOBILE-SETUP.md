# QuoteDesk | Approved mobile numbers and passwords

Use this guide if your existing owner and products are already in Supabase. The QuoteDesk server checks its own accounts in Supabase PostgreSQL. No SMS provider, Supabase Auth phone settings or extra API keys are needed. There is no public signup. The owner must confirm each partner's number directly because a password does not prove control of a SIM.

## 1. Update the app on Windows

1. Save any open work. Stop the old server with Ctrl+C. Keep the original folder as a backup.
2. Extract the ZIP into a new folder. In Antigravity open the new QuoteDesk folder. Look for setup-mobile.cjs next to package.json.
3. Copy the working .env and supabase-ca.crt from your old QuoteDesk folder into this new folder. Keep the same SUPABASE_DB_URL and JWT_SECRET. Keep these files private. The app ignores old SMS provider settings. Remove any unused SUPABASE_SECRET_KEY, SUPABASE_PUBLISHABLE_KEY and MOBILE_AUTH_MODE lines from the new copy. Do not remove SUPABASE_DB_URL.
4. Open PowerShell in the new folder and use Node 24. Run each line separately. If you have never needed a custom CA certificate and do not have that file, omit the certificate line. Keep TLS verification enabled.

```powershell
npm.cmd ci
$env:NODE_EXTRA_CA_CERTS = "$PWD\supabase-ca.crt"
npm.cmd run setup:mobile
```

## 2. Link your existing owner

1. Check the project reference printed in the terminal against the existing Supabase project. Cancel with Ctrl+C if it differs.
2. Enter your original **QuoteDesk owner email** and **QuoteDesk app password**. The password is hidden as you type. The database password is a separate credential.
3. Enter your Indian mobile number twice. The wizard links that number to the same owner account, keeping its password and data. No SMS is sent. Running the wizard with a different number replaces the owner's previous number and ends their old sessions.
4. In the same terminal run the command below. On later starts, repeat the certificate line in a new PowerShell terminal when needed.

```powershell
npm.cmd start
```

Visit [the database check](http://localhost:3000/api/ready) and confirm that db is postgres. Open [QuoteDesk](http://localhost:3000) in a private window. Enter your mobile number and your original QuoteDesk password. Check both catalogues and quotation history. You only need the owner email for the local setup tool.

## 3. Approve each partner

1. In **Settings → Cloud Account & Synchronization → Mobile access**, enter the partner name and the number you have confirmed with them. A 10-digit Indian number and its +91 equivalent identify the same account.
2. Choose Alliance, Green Gallery or both. Both are initially checked. Editors can view, add, edit and delete quotations, clients and products in the assigned businesses. This includes changing prices. They cannot manage accounts or change shared company settings.
3. Confirm the number and select **Approve and issue password**. Copy the temporary password before closing. Give it privately to the intended partner. It is shown once and expires in 24 hours. An approved phone number by itself cannot open the app.
4. The partner signs in with that number and the temporary password. They must choose a new password of at least 15 characters before opening the workspace. On later visits, they use their mobile number and personal password.
5. Choose **Reset password** if the temporary password is lost or expired. **Disable** blocks further account access, including old sessions. **Enable** issues a fresh temporary password. None of these actions deletes past quotations. For a changed number, disable the old account first and approve the new one.

## 4. Check access before sharing

Use separate browser profiles for the owner and partner. Test creating a sample quotation and opening its PDF in the selected company. Verify an unapproved number cannot sign in. Disable the partner and check access again by refreshing. If you enable them again, share the new temporary password.

Localhost is only on your PC. For remote phones, deploy the updated Node server over HTTPS, with the same database, JWT secret, certificate trust, secure cookies and appropriate proxy settings. Share the hosted app URL. Stop any previous server that still permits the old login method. Keep backups and never distribute your database credentials.

## Technical details

- Migration 330 adds public.approved_mobiles with row-level security. It links approved numbers to the existing QuoteDesk users. It does not copy accounts from Supabase Auth, import SQLite data, or recreate your products. Earlier SMS enrolments, if any, do not grant access.
- The existing users table requires an internal email value. New partners receive a random non-deliverable internal identifier and never enter or receive email. QuoteDesk stores salted password hashes. The server checks active approval on each authenticated request.
- A previously loaded page may still display information until the next request or reload. Sign out on shared devices.
- Keep the original owner email and password safe. The terminal wizard requires them if your number changes.
