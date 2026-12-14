# Security policy

CloudNotes handles sign-in, optional two-factor authentication and the login for your cloud storage, so security reports are taken seriously.

## Reporting a vulnerability

Please **do not open a public issue** for a security problem.

Use GitHub's private reporting instead: open the repository's **Security** tab and choose **Report a vulnerability**. Describe what you found, how to reproduce it, and what an attacker could do with it. Do not include real passwords, tokens or personal notes in the report.

You can expect an acknowledgement, and a follow-up once the report has been looked at. This is a small, volunteer-run project, so there is no guaranteed response time.

## Supported versions

Only the latest code on the `main` branch is supported. Fixes are not back-ported.

## Good practice when running your own copy

- Use a long, unique `MASTER_PASSWORD` and at least 32 random characters for `SESSION_SECRET`. Never commit them; `.env` and `.dev.vars` are git-ignored.
- Turn on two-factor authentication and, if you like, the App Lock PIN (Settings → Security).
- Use an **app password** for your WebDAV storage, not your main account password.
- Give Cloudflare API tokens only the permission they need (*Workers AI: Read* for the AI helpers, *Account Analytics: Read* for the usage card).
- Serve the app over HTTPS only.
- Keep your copy up to date.

How the app stores secrets and what it keeps on the server is described in [docs/FEATURES.md](docs/FEATURES.md) (section 21).
