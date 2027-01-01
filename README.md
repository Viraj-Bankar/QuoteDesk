# QuoteDesk | Render pilot

**Already using the mobile password release?** Follow [DEPLOY-RENDER.md](DEPLOY-RENDER.md). The Blueprint connects to the configured London Supabase workspace. Skip all first-time database and mobile setup commands for Render.

## Approved mobile login for local use

**Already have your owner and products on Supabase?** Follow [MOBILE-SETUP.md](MOBILE-SETUP.md). Keep the existing private server settings. Skip the first-time database wizard below.

## New installations only

This package keeps the frontend, both quotation formats, and the database migrations from your updated project. The new setup wizard connects the Node.js backend to a dedicated Supabase project. Run it locally in an interactive terminal. There is no need to paste SQL or credentials into an AI chat.

## 1. Open the project

Extract the ZIP to a new folder. In Antigravity, open the QuoteDesk folder containing package.json. Use Node.js 24, and run these commands in the terminal. On Windows, use npm.cmd if PowerShell blocks npm.ps1.

```powershell
npm.cmd ci
npm.cmd run setup:supabase
```

In the Supabase dashboard, select your QuoteDesk project and click **Connect**. Choose **Session pooler** and **URI**. Copy the PostgreSQL string on port 5432 with the password placeholder unchanged. The project web URL and the API keys have different purposes. See [Supabase connection methods](https://supabase.com/docs/guides/database/connecting-to-postgres).

## 2. Complete the prompts

1. Paste the Session pooler URI into the terminal. Input is hidden. Press Enter.
2. Type the project's database password and press Enter. Enter it as written, including special characters. The wizard encodes it.
3. Check the printed project reference against the identifier after /project/ in the dashboard address. Enter the matching reference to confirm. Pressing Enter without the reference cancels before setup writes anything.
4. Wait for both imports to finish. A new project should show 54 Alliance products and 247 Green Gallery products (226 plants and 21 others).
5. Supply an owner email you control and choose a separate 14–128 character QuoteDesk password. Enter the password twice. This initial owner can manage both businesses. If you skip the email prompt, run setup again to finish. Use the owner email for the setup wizard only. The app accepts approved mobile numbers and passwords.

The wizard creates a private .env in the project root if it is absent. It stores the encoded database connection URI and a new signing secret. Keep it private and out of Git, ZIPs, frontend files and screenshots. No app password is written to .env. Existing environment settings take precedence. Setup leaves an existing .env intact.

The starter catalogue is imported from the bundled JSON. The wizard does not move existing SQLite customers, quotes, rate changes or accounts. Preserve your original folder and any later business records. Do not upload local database or environment files.

## 3. Verify and run

```powershell
npm.cmd run check:supabase
npm.cmd run setup:mobile
npm.cmd start
```

The first command checks the database without changing records. The second links the owner number. The third starts the server. Keep the terminal open. Go to http://localhost:3000/api/ready and look for {"ok":true,"db":"postgres"}. Then visit http://localhost:3000 and sign in with your approved mobile number and QuoteDesk app password. If the result says sqlite, stop before entering business data and check the active folder and environment settings.

In Supabase Table Editor, check public.records filtered by kind = products. The app stores product fields inside data. On a fresh project expect 301 active records. The wizard uses the app's own public.schema_migrations table for versions 300, 310 and 330. The dashboard migration activity card may not reflect these SQL executions.

Confirm saving with a temporary catalogue entry. Save a new rate, refresh, sign out, sign back in, and check the same entry. Delete only the temporary entry. For a separate rate history check, create a test quotation before a price change and confirm its price stays unchanged.

## Recovery and limits

- If connection fails, verify the project is active and the dashboard Session pooler URI is correct. Keep TLS verification enabled. Report only the redacted error code.
- If interrupted, rerun setup in the same directory. It checks the database before applying any pending work. Do not delete or reset tables.
- If the owner already exists, setup does not replace it. Public account setup stays disabled.
- The included tests explicitly clear cloud database settings before running against isolated SQLite files.
- The web server is local to this computer. Configure [approved mobile login](MOBILE-SETUP.md), HTTPS hosting and backups before shared business use.
