# Running CloudNotes on your own server (Docker)

The app is the same one that runs on Cloudflare: same screens, same features, same WebDAV storage for your notes. Only the hosting changes. The container runs the Worker's own code on Node, keeps its small settings database in a Docker volume, and talks to your WebDAV storage exactly as before.

| On Cloudflare | In Docker |
| --- | --- |
| Worker runtime | Node 24 inside the container |
| KV (sessions, settings, 2FA, saved storage logins) | one SQLite file (`cloudnotes.db`) in the `cloudnotes-data` volume |
| Static assets (`dist`, `_headers`) | served by the same container, same security headers |
| Workers AI binding | the same models through Cloudflare's web API (needs an account ID and an API token) |
| Cloudflare HTTPS | your nginx with a certificate |

## 1. Get the code and fill in the settings

```
git clone https://github.com/Telestosatt/cloudnotes.git
cd cloudnotes
cp .env.example .env
nano .env
```

Fill in `MASTER_PASSWORD`, `SESSION_SECRET` (`openssl rand -hex 32`) and `PUBLIC_URL` (for example `https://notes.example.com`). The AI lines are optional; without them the AI buttons say they are not set up, everything else works. Keep `.env` private.

## 2. Start it

```
docker compose up -d --build
docker compose ps          # should say "healthy" after a few seconds
curl http://127.0.0.1:8787/healthz     # ok
```

The container listens only on `127.0.0.1:8787` of the server, so nobody can reach it without going through nginx.

## 3. Put nginx and HTTPS in front

1. In your DNS add an `A` record for the new name (for example `notes`) pointing to the server. If the zone is on Cloudflare, set it to **DNS only** (grey cloud): with the orange cloud every visitor would reach nginx from a Cloudflare address and the sign-in lockout could not tell visitors apart.
2. Get a certificate for that name (for example with certbot, or the Let's Encrypt tool of your server panel if it has one; any certificate works).
3. Add a site file, for example `/etc/nginx/sites-available/cloudnotes-docker` (link it into `sites-enabled`), then `nginx -t && systemctl reload nginx`:

```
server {
    listen 80;
    server_name notes.example.com;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl http2;
    server_name notes.example.com;

    ssl_certificate     /etc/letsencrypt/live/notes.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/notes.example.com/privkey.pem;

    # big files are sent in parts of at most 50 MB, a single request up to 95 MB
    client_max_body_size 110m;
    # uploads go straight through to the storage; nothing is held back on disk
    proxy_request_buffering off;
    proxy_buffering off;
    proxy_read_timeout 300s;
    proxy_send_timeout 300s;

    location / {
        proxy_pass http://127.0.0.1:8787;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        # overwrite, never append: the app trusts this header from your nginx only
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

Change the names and certificate paths to yours. Do not publish port 8787 on the internet: the app believes `X-Forwarded-For` because the container is only reachable from nginx.

## 4. First start

Open `PUBLIC_URL`, sign in with `MASTER_PASSWORD`, add your WebDAV storage under **Settings → Cloud Storage**, and turn 2FA and App Lock on again if you use them. The Docker copy starts fresh: settings, saved storage logins and 2FA live in its own database, not in Cloudflare KV. Your notes are not affected, they stay in your cloud storage. Both copies can run side by side against the same storage; sign-ins, lockouts and settings are separate per copy.

If your WebDAV address is on the same server (for example rclone at `https://your-server.example.com/rclone`), use its public https address, as before.

## Updating and backups

```
git pull
docker compose up -d --build
```

Back up the volume if you want to keep settings and sessions: `docker run --rm -v cloudnotes_cloudnotes-data:/data -v "$PWD":/out alpine tar czf /out/cloudnotes-data.tgz -C /data .` (the volume name starts with the folder name; `docker volume ls` shows it). Losing it only means signing in again and re-adding your storage.

## Where your data lives, and what can delete it

CloudNotes keeps two kinds of things, in different places:

| What | Where |
|---|---|
| Your notes, pictures, recordings and other files | Your WebDAV cloud storage, never on this server |
| Settings, sign-in sessions, 2FA, App Lock, saved storage logins | One small database, `cloudnotes.db`, in `/data` inside the container |
| Cached notes and pictures, search index, folded headings | The browser of each device. There is no cache on the server, so there is nothing to mount for one |

If you lose the database you only sign in again, add your storage again under **Settings → Cloud Storage** and set up 2FA again. No note is affected.

By default `/data` is a Docker volume named `cloudnotes-data`, kept apart from the container. The container attaches to it each time it starts, so deleting or rebuilding the container does not touch it:

| What you do | The data |
|---|---|
| `docker compose down`, `docker rm cloudnotes` | Kept |
| `docker compose up -d --build` (update or rebuild) | Kept |
| `docker compose down -v` | **Deleted** (`-v` means "also remove volumes") |
| `docker volume rm <name>` | **Deleted** |
| `docker system prune --volumes` | **Deleted** if no container is using it at that moment |

`docker volume ls` shows the volume; its name starts with the name of the project folder (for example `cloudnotes_cloudnotes-data`).

### Keep the data in a folder of your own (optional)

Instead of a Docker volume you can keep the database in a plain folder anywhere on the server, which is easy to see, copy and back up. `docker-compose.yml` has a second line ready for it (commented out by default). A folder on the server is also not touched by any of the three commands marked **Deleted** above, because Docker only removes volumes it manages. It is still your own responsibility: deleting the folder by hand removes the data, and because it sits on the same disk it is not a backup. Keep a copy somewhere else too (the backup command in "Updating and backups" works for the volume).

1. Stop the app: `docker compose down`
2. Make the folder (use a path of your choice, here `/home/youruser/cloudnotes-data`; replace `youruser` with your own user name) and give it to the user the container runs as (uid 1000): `mkdir -p /home/youruser/cloudnotes-data && sudo chown 1000:1000 /home/youruser/cloudnotes-data`
3. Optional, to keep your current settings: copy them over from the volume: `docker run --rm -v cloudnotes_cloudnotes-data:/from -v /home/youruser/cloudnotes-data:/to alpine cp -a /from/. /to/` (use the volume name from `docker volume ls`). Skip this step to start fresh.
4. In `docker-compose.yml`, put a `#` in front of `- cloudnotes-data:/data`, and remove the `#` from the line `# - /home/youruser/cloudnotes-data:/data`, with your own folder before the colon. Only the part before the colon is yours to change; keep `:/data` exactly as it is, because that is the place the app reads inside the container.
5. Start it: `docker compose up -d`

To go back, do the same edit the other way round. The old volume is left untouched until you remove it yourself. If the app does not start and the log says it cannot write to `/data`, the folder's owner is wrong: repeat the `chown` in step 2.

## Locked out? (forgot the password or 2FA)

On Cloudflare you fix this by deleting keys in the KV dashboard. Here the same settings live in a small database in the volume, and the container has a `reset` command for it. It never touches your notes, and no restart is needed.

**The numbered menu.** Run it straight in your SSH terminal; you do not open a shell inside the container first (`docker exec` runs the command in the container for you):

```
sudo docker exec -it cloudnotes reset
```

What the parts mean:

- `cloudnotes` is the container name.
- `reset` is the command inside it.
- `-it` makes it interactive, so the menu can wait for your number.

It works from any folder on the server, because it goes by the container name (only `docker compose` commands need the project folder). When you finish, or press `q`, you are back at your normal SSH prompt.

```
CloudNotes reset  (your notes are never touched)
────────────────────────────────────────
  1) Turn 2FA off
  2) Forget the password I changed in the app
  3) Remove the App Lock PIN
  4) Clear "too many wrong passwords" blocks
  5) Sign out every device
  q) Quit

Type a number (1-5) or q: 1

Turn 2FA off: this will remove
  • totp
  • recovery_codes

Go ahead? [y/N] y

Removed from the settings database:
  ✓ totp
  ✓ recovery_codes
  – totp_pending  (was not set)

✔ 2FA removed. Sign in with your password alone, then turn 2FA on again in Settings → Security.
```

It shows what would be removed and asks before deleting; anything other than `y` changes nothing.

**Or in one line**, without the menu or the question (the same list of what went is printed):

```
sudo docker exec cloudnotes reset 2fa        # lost the authenticator and the recovery codes: 2FA off
sudo docker exec cloudnotes reset password   # forgot a password you changed in the app: MASTER_PASSWORD from .env works again
sudo docker exec cloudnotes reset applock    # forgot the App Lock PIN: PIN removed, set a new one in Settings
sudo docker exec cloudnotes reset lockout    # "too many wrong passwords" block, or the PIN cooldown
sudo docker exec cloudnotes reset sessions   # sign out every device
```

If you forgot `MASTER_PASSWORD` itself, edit it in `.env`, run `docker compose up -d` so the container picks it up, then `reset password`. To look around inside the container: `sudo docker exec -it cloudnotes /bin/bash` (the database is `/data/cloudnotes.db`).

## What differs from Cloudflare

- Size limits stay at the Cloudflare free-plan values by default (95 MB per request, 32 parts). `MEDIA_MAX_REQUEST_MB` and `MEDIA_MAX_PARTS` in `.env` raise them if your nginx allows it (`client_max_body_size`).
- The AI tools still use Cloudflare's free daily Workers AI allowance, through the API token. If you shut down the Worker, keep the Cloudflare account.
- Logs: `docker compose logs -f cloudnotes`.
