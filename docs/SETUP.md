# Set up CloudNotes

This page shows how to get CloudNotes running: what you need first, how Cloudflare and Docker compare, and three step-by-step ways to set it up. Every feature of the finished app is described in [FEATURES.md](FEATURES.md).

## Before you start

You need:

1. **Somewhere to keep the notes: a WebDAV account.** WebDAV is a standard way for apps to read and write files in cloud storage. You enter its address, user name and password in the app after the first sign-in. [Koofr](https://koofr.eu) is the provider this app was built and tested with (create an *app password* for it and use `https://app.koofr.net/dav/Koofr` as the address). Nextcloud has also been tested and works. Other standard WebDAV servers (ownCloud, many NAS boxes) should work but have not been tested. If your cloud has no WebDAV, see [docs/RCLONE.md](RCLONE.md).
2. **A place to run the app:** a free Cloudflare account (a domain name is optional; the app gets a free `workers.dev` address), or a server with Docker and a domain name (see "Choose how to run it" below).
3. **A password** for the app, and a long random text for `SESSION_SECRET` (make one with `openssl rand -hex 32`).

AI helpers (Transcribe, Tidy up, Summarize) are optional and need a Cloudflare account either way; without it those buttons just say they are not set up.

## Choose how to run it

| | Cloudflare Workers | Docker on your own server |
|---|---|---|
| What you need | A free Cloudflare account. A domain is optional: the app gets a free `workers.dev` address | A server with Docker and a domain name; nginx (or another proxy) with HTTPS in front |
| Where settings, sessions and 2FA are kept | Cloudflare KV | One small SQLite file in a Docker volume or a folder you choose |
| Limits | The Cloudflare free plan's: daily request and KV write caps, 95 MB per upload request (large files are split into parts) | None from a cloud plan; upload size is set in `.env` and nginx |
| Upkeep | None | You update the server, Docker, nginx and certificates, and back up the settings file |
| AI helpers (Transcribe, Tidy up, Summarize) | Workers AI binding, free daily allowance | The same Workers AI allowance, through a Cloudflare account ID and API token in `.env` |

Your notes and files live in your own cloud storage in both cases, so you can move from one to the other without moving notes.

There are three ways to set it up. Ways 1 and 2 both run on Cloudflare Workers, so pick one of them; Way 3 uses your own server.

## Way 1: Cloudflare Workers, in the browser (no terminal)
You need a free Cloudflare account and a free GitHub account.

1. **Copy the repository to your own GitHub account.** Open the repository page and press **Fork**. Cloudflare will build from your copy.
2. **Create the storage for settings.** In the Cloudflare dashboard open **Storage & databases → Workers KV**, press **Create a KV namespace** and give it any name (for example `cloudnotes`). Copy its **ID** from the list and keep it handy.
3. **Put the ID into your copy.** In your fork on GitHub open `wrangler.jsonc`, press the pencil (edit) button, replace the placeholder `id` value (`REPLACE_WITH_YOUR_KV_NAMESPACE_ID`) **in both places** (`kv_namespaces` and `previews`) with your ID, and commit the change. A domain is optional; step 6 shows how to add one.
4. **Create the Worker from your copy.** In the dashboard open **Compute → Workers & Pages**, press **Create application → From Git repository**, connect GitHub, and pick your fork. Keep the name `cloudnotes` (it has to match `name` in `wrangler.jsonc`). The build runs `npm run build` by itself through `wrangler.jsonc`, and the deploy command is `npx wrangler deploy`. Cloudflare builds and deploys the app, and does it again on every push to the production branch (shown under Settings → Builds; normally `main`).
5. **Add the two secrets.** Open the new Worker, then its **Settings** tab. Under **Runtime variables and secrets** press **Add variable** and add `MASTER_PASSWORD` (the password you will sign in with) and `SESSION_SECRET` (32 or more random letters and digits; a password manager's generator is a good way to make it), both with the type **Secret**. Save and deploy.
6. **Find your address.** Open the Worker's **Domains** tab. It lists the free `workers.dev` address, which looks like `https://cloudnotes.<your-subdomain>.workers.dev` (Cloudflare gives your account that subdomain the first time you open Workers & Pages). A new `workers.dev` address can take a minute or two to answer the first time. If you also want your own domain (optional), press **Add Domain** under *Custom Domains and Routes* and pick a hostname on a domain in your Cloudflare account. This is done in the dashboard only; nothing needs to change in `wrangler.jsonc`.
7. **Open your address,** sign in with `MASTER_PASSWORD`, and add your WebDAV storage under **Settings → Cloud Storage**.

The `workers.dev` address is public: anyone who knows it can see the sign-in page. The notes stay behind your password (and two-factor sign-in, if you turn it on), and repeated wrong tries lock sign-in.

The Workers AI binding `AI` is already declared in `wrangler.jsonc`, so Transcribe, Voice typing and Tidy up need nothing more. After the first deploy, the Worker's **Settings → Bindings** lists `CLOUDNOTES_KV` and `AI` (both come from `wrangler.jsonc`). The menu names in the Cloudflare dashboard change from time to time; look for the same words if one has moved.

## Way 2: Cloudflare Workers, with a terminal
You need [Node.js](https://nodejs.org) 22 or newer and a free Cloudflare account. All commands run in the project folder.

1. **Get the code and install it:**
   ```
   git clone https://github.com/Telestosatt/cloudnotes.git
   cd cloudnotes
   npm install
   npx wrangler login
   ```
2. **Create the storage for settings** (a Cloudflare KV namespace):
   ```
   npx wrangler kv namespace create CLOUDNOTES_KV
   ```
   The command prints an `id`. Open `wrangler.jsonc` and replace the placeholder `id` value (`REPLACE_WITH_YOUR_KV_NAMESPACE_ID`) **in both places** (`kv_namespaces` and `previews`) with yours.
3. **The address.** Nothing to do for a free `workers.dev` address: it is switched on in `wrangler.jsonc`, and the deploy in step 4 prints it (`https://cloudnotes.<your-subdomain>.workers.dev`). If your account has no `workers.dev` subdomain yet, Wrangler asks you to choose one. A domain of your own is optional: after the deploy, open the Worker's **Domains** tab in the dashboard and press **Add Domain**. Alternatively, uncomment the `routes` line in `wrangler.jsonc` and put in a hostname on a domain that is in your Cloudflare account, for example `notes.example.com`.
4. **Deploy:**
   ```
   npx wrangler deploy
   ```
5. **Set the two secrets** (you are asked to type each value; the second is the random text from "Before you start"):
   ```
   npx wrangler secret put MASTER_PASSWORD
   npx wrangler secret put SESSION_SECRET
   ```
6. **Open your address,** sign in with `MASTER_PASSWORD`, and add your WebDAV storage under **Settings → Cloud Storage**. Change the app password under **Settings → Security**.

Prefer clicking? Way 1 above does the same without a terminal.

Details, variables and recovery steps: section 21 of **[docs/FEATURES.md](FEATURES.md)**.

## Way 3: Docker on your own server
```
git clone https://github.com/Telestosatt/cloudnotes.git
cd cloudnotes
cp .env.example .env      # fill in MASTER_PASSWORD, SESSION_SECRET and PUBLIC_URL
docker compose up -d --build
```
Then put nginx with HTTPS in front. The full guide, with the nginx file, backups, a forgotten password or 2FA, and the AI keys, is **[docs/DOCKER.md](DOCKER.md)**.
