# Cupel deploy checklist (do this last)

Work through the steps in order and finish each before starting the next. Never paste secrets into chat or commit them. They go only into Netlify's environment variables.

## Before you start

- A Netlify account on a **credit-based plan**. Netlify Database is not available on the free plan.
- A GitHub account. Functions and database migrations only run with a Git-connected (or command-line) deploy. Drag-and-drop publishes the static pages only.
- A PayPal Business account with access to the developer dashboard.

## Steps

1. **Put the code in a private GitHub repository.** Push this whole folder, including `netlify/database/migrations/`. Do not push `dist/` archives or any `.env` file.
2. **Create the Netlify project from that repository.** Netlify reads `netlify.toml`: the build command is `python3 build.py`, it publishes `dist/netlify`, and functions come from `netlify/functions`.
3. **Check that the database was created.** `@netlify/database` in `package.json` triggers provisioning. If the project's **Database** page shows nothing after the first deploy, create the database there. The deploy log should show the four migrations applied.
4. **Enable Identity.** Under Project configuration, Identity: enable it, keep email confirmation on, and choose open or invite-only registration. The default email templates link to the site root, and the site forwards those links to the portal.
5. **Set the environment variables** (names are in `.env.example`):
   - `CUPEL_ADMIN_EMAILS`: the email you will sign up with as the first administrator. The first address here is also locked as the
     Lead of Cupel on its first sign-in (every role, for good; no assessments), unless `CUPEL_LEAD_EMAIL` names another address.
   - `CONTACT_EMAIL`: the public contact address.
   - `PAYPAL_ENV`: set to `sandbox` for now.
   - `PAYPAL_CLIENT_ID`, `PAYPAL_CLIENT_SECRET`: from a sandbox REST app (step 6).
   - `PAYPAL_WEBHOOK_ID`: from step 7.
6. **Create a PayPal REST app in sandbox.** Copy the client id and secret into the variables above.
7. **Add the PayPal webhook.** URL: `https://<your-site>/api/paypal/webhook`. Events: `PAYMENT.CAPTURE.COMPLETED` and `PAYMENT.CAPTURE.REFUNDED`. Copy the webhook id into `PAYPAL_WEBHOOK_ID`, then redeploy.
8. **Run the live checks:**
   - `https://<your-site>/api/health` returns `ok: true`.
   - `https://<your-site>/api/health/db` returns `db: ok` and 12 domains. If it says the database user cannot switch roles, add a migration that grants `anon, authenticated, service_role` to the user named in the Netlify Database settings, then redeploy.
   - Sign up at `/app` with the admin email, open the confirmation email, and check that the Admin tab appears.
   - Create a test client organisation, issue a $1 invoice, and pay it with a PayPal sandbox buyer. The invoice turns Paid, and the webhook shows as delivered in the PayPal dashboard.
   - Open `/verify/CP-0000000000` and check that it says no passport has that code.
9. **Go live with PayPal.** Create the live REST app and a live webhook, set `PAYPAL_ENV=live` with the live id, secret and webhook id, then redeploy.
10. **Tidy the outside world.**
    - Hosted deposit button: turn off "collect shipping address" and set the return URL to `<site>/?paid=1`. That page only says thank you; payments are confirmed against PayPal.
    - Replace the SkillGrid email drafts with Cupel versions that link to the live site.
    - Make the old public SkillGrid artifact private.

## 2.8: DeepSeek and email (after the release is live)

11. **DeepSeek.** In Netlify, Environment variables, add `DEEPSEEK_API_KEY` (scope: Functions) with the key from platform.deepseek.com, then
    redeploy. In the workspace, Admin, AI: DeepSeek shows "connected"; press "Test the connection" (both models answer). The four switches
    are there; Task Check on DeepSeek stays off unless you want it. Client work never goes to DeepSeek.
12. **Email from Cupel.** Create a Resend account (resend.com), add the domain `getcupel.com`, and add the DNS records Resend shows (SPF,
    DKIM, and the return path) where the domain's DNS is managed. When Resend shows the domain as verified, create an API key with
    sending access and add to Netlify (scope: Functions): `RESEND_API_KEY`, `CUPEL_MAIL_FROM` (for example `Cupel <hello@getcupel.com>`)
    and `CUPEL_MAIL_REPLY_TO` (where replies should reach you). Redeploy. In Admin, Email desk: "Send" appears beside each person; send
    one to yourself first, then switch on automatic nudges.

## If something fails

- **Build fails on Python:** the Netlify build image includes Python 3. If it is missing, set the build command to install it, or run `python3 build.py` locally and commit `dist/netlify`.
- **Function cannot find `pg`:** `netlify.toml` lists `pg` as an external module, so check that `npm install` ran in the build log.
- **Every API call returns 503 "database is not configured":** the database is not attached to this deploy context.
