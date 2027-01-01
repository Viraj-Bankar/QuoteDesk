# QuoteDesk on Render

Use this guide for the existing Alliance and Green Gallery database with mobile sign-in. The ZIP is source code for one Node.js web service. It is not an APK. There is no new Supabase project, database migration, catalogue import, owner registration or SMS setup in the hosted deployment.

## 1. Prepare the existing database

1. Save any pending edits on the current local server. Have the owner export the business data and keep the export in private storage. Check your Supabase backup or take a separate database backup that includes users and settings. Do not rely on a JSON export alone for recovery.
2. Stop the old local server after saving. The previous ZIP included private .env settings. Treat its credentials as exposed. Reset the database password in your existing Supabase project under Database Settings. Keep the new password in a password manager. Update any other services that use that database login. Render will generate a fresh app signing secret automatically.
3. Keep the original PC copy and private configuration outside this repository. If you need that local server again, update its SUPABASE_DB_URL with the URL-encoded new password, replace its JWT_SECRET with an independent random secret and restart it privately. Do not put the old .env, a database export or passwords in Git, screenshots, chat, or an APK.
4. Your partners keep their existing mobile numbers and personal passwords. This deployment expects the London Session pooler for the existing QuoteDesk project. Only the non-secret host and project reference are in server/render.js. The additional public Supabase root CA is in server/supabase-root.pem. No private certificate key is included.

## 2. Put the clean project in a private GitHub repository

1. Extract the new ZIP separately. Open the folder containing render.yaml and package.json. Do not copy your previous .env or node_modules into it.
2. At [GitHub](https://github.com/new) create a **private** repository, for example quotedesk-render. A separate repo keeps the old development setup unchanged. For the upload flow you can initialize with a README.
3. Choose **Add file → Upload files**. Upload the extracted folder's contents, including the server, public, supabase and tests directories. Commit to the default branch. Upload the files themselves, not the ZIP. If GitHub asks about replacing the starter README, use the project README.
4. Confirm that render.yaml, package.json and package-lock.json are visible at the top level. Check that server/supabase-root.pem and tests/render.test.js are present. Verify that no .env, local database, exported client data or node_modules was uploaded. The .env.example file contains example names only. Keep the repository private because the app contains business templates and catalogue data.

## 3. Create the Render service

1. In the [Render dashboard](https://dashboard.render.com/) select **New → Blueprint**. Authorize access to the specific private repository. Click **Connect** next to it.
2. Choose the branch containing render.yaml. Leave the Blueprint path as render.yaml. Name the Blueprint quotedesk-pilot. Review the single web service. The proposed service name is quotedesk-agency. If necessary, change the name in render.yaml to a unique name and commit again.
3. When prompted for SUPABASE_DB_PASSWORD, enter **only the new raw database password**. Do not add quotes, URL encoding, a connection string, the owner password or a .env file. The startup code handles special characters. Render generates JWT_SECRET for you.
4. Confirm the plan says **Free** and no paid resources are selected. Select **Deploy Blueprint**. The first deploy builds the Node service and starts it. Check the service's Events and Logs until it is Live.
5. Keep the project's private values in the Render environment. Never paste them into the build or start command.

The Blueprint uses Node 24 in Frankfurt, close to the London database. It uses the port assigned by Render, HTTPS cookies, a five-connection pool, verified database TLS and the /api/ready health check. The build skips native SQLite install scripts because this service uses PostgreSQL only. It runs syntax checks and four deployment tests with synthetic data. The complete local suite uses SQLite and requires a normal npm ci outside Render.

The service does not run schema changes or insert default catalogue records on Render. It checks migration versions 300, 310 and 330, the existing catalogue markers and a mobile-linked owner. The web service performs normal session and audit maintenance. The app accesses the same business records as your current project. Any quotes or price changes saved through the pilot are real.

## 4. Verify the live service

- Copy the exact HTTPS URL from Render. Append /api/ready to it. The expected result is {"ok":true,"db":"postgres"}.
- Open the base URL in a private window. Verify that it shows the mobile sign-in form and an unapproved number cannot sign in. Anyone can reach the sign-in page. The business workspace requires an approved account.
- Sign in as owner and confirm that both businesses, the latest rates and past quotations are present. Your historical edits and deletions mean live counts may differ from the original 301 products.
- Turn off the local server. On a second phone using mobile data, sign in with a partner account. Verify its assigned companies. With an agreed test record, check that the partner's saved quotation appears for the owner after refresh. Do not adjust real customer records for the test.
- Check Print / Save PDF with both company formats. The existing WhatsApp action composes a text summary. Direct PDF attachment and a signed Android APK remain separate work.
- The hosted Settings page offers the owner a per-company JSON download of saved quotes, clients, products and settings. It omits user accounts, authentication data and audit history. Bulk restore is blocked on Render to avoid accidental replacement. Test recovery on a separate database before relying on it.
- On the free plan the service sleeps after 15 idle minutes. Allow about a minute on a cold start and reload if necessary. Use an always-on instance for daily business if delays are unacceptable. This package does not purchase a plan.

## 5. Troubleshooting and updates

- If Render cannot find the Blueprint, check the repository root and default branch.
- For a password failure, edit SUPABASE_DB_PASSWORD in the service environment and redeploy. Check that the project is active and its Session pooler still matches the server configuration. Never disable TLS checks.
- For an owner or schema warning, confirm the selected Supabase project and your original local owner login before changing anything. Do not reset the database or rerun onboarding blindly.
- Automatic code deploys are off. After reviewing a code update, use **Manual Deploy → Deploy latest commit** on the service. Keep the same URL and signing secret. A code rollback does not reverse database edits.
- If a release does not work, suspend it, preserve existing data, and investigate privately. Share only redacted error messages when asking for assistance.

[Blueprint guide](https://render.com/docs/infrastructure-as-code) · [Free plan behaviour](https://render.com/docs/free) · [Supabase connection methods](https://supabase.com/docs/guides/database/connecting-to-postgres)
