# Using rclone as the storage bridge

CloudNotes keeps your notes in your own cloud storage over **WebDAV**. If your cloud has no WebDAV of its own
(Drime, Google Drive, OneDrive, S3 and many others), **rclone** can sit in front of it and speak WebDAV for it:

```
CloudNotes (Cloudflare Worker)  →  https address  →  rclone serve webdav  →  your cloud
```

Why this matters: the Worker runs on Cloudflare's servers, so the WebDAV address you give it must be reachable
**from the internet**, over **https**, with a **domain name** (not an IP address, not `localhost`, not `192.168.x.x`).
A program on a machine behind a home router is not reachable until you add a tunnel (Option B).

> Keep passwords out of chat, screenshots and the repository. Use a long random password for the WebDAV user.

---

## Option A: a small server (VPS) with nginx (recommended for daily use)

Always on, fast links both ways, no size surprises. This was tested end to end with a cloud that has no WebDAV of its own,
including a 495 MB video uploaded and played back.

### 1. Install rclone and add your cloud

```
rclone config            # add a remote, for example "mycloud", and sign in as rclone asks
rclone lsd mycloud:      # check that it lists your folders
```

### 2. Serve a folder over WebDAV, on this machine only

```
rclone serve webdav mycloud:Files/Notes/CloudNotes \
  --addr 127.0.0.1:8080 \
  --baseurl /rclone \
  --user YOUR_USER --pass YOUR_LONG_PASSWORD \
  --vfs-cache-mode full \
  --cache-dir /var/cache/rclone-cloudnotes \
  --vfs-cache-max-size 5G
```

- `mycloud:Files/Notes/CloudNotes` is the folder in your cloud that becomes the vault. Create it first.
- `--addr 127.0.0.1:8080` keeps rclone private; only nginx on the same machine talks to it.
- `--baseurl /rclone` is the path part of the final address.
- `--vfs-cache-mode full` caches reads and writes in `--cache-dir`. Videos read in sections keep only the sections that were
  played. Cached data nobody touched for 1 hour (the default `--vfs-cache-max-age`) is removed, and the cache never grows past
  `--vfs-cache-max-size`.
- To keep the password off the command line, use a password file with `--htpasswd` instead of `--user/--pass`
  (see `rclone serve webdav --help` for your version).

### 3. Put https in front with nginx

Use a name that already has a certificate (for example a sub-domain of a domain you own). In its nginx config add:

```
location /rclone/ {
    proxy_pass http://127.0.0.1:8080;
    proxy_set_header Host $host;
    client_max_body_size 0;          # big uploads
    proxy_request_buffering off;     # stream uploads instead of storing them in nginx first
    proxy_read_timeout 3600s;
    proxy_send_timeout 3600s;
}
```

If the server's panel already puts its own login in front of every path, switch that login off for `/rclone/` only
(for example `auth_basic off;` in this location), otherwise CloudNotes cannot sign in. The WebDAV user and password are still
required by rclone itself.

Reload nginx and check `https://your-domain/rclone/` in a browser: it should ask for the user name and password.

### 4. Keep it running (systemd)

```
# /etc/systemd/system/rclone-cloudnotes.service   (contains the password: chmod 600)
[Unit]
Description=rclone WebDAV for CloudNotes
After=network-online.target

[Service]
ExecStart=/usr/bin/rclone serve webdav mycloud:Files/Notes/CloudNotes --addr 127.0.0.1:8080 --baseurl /rclone --user YOUR_USER --pass YOUR_LONG_PASSWORD --vfs-cache-mode full --cache-dir /var/cache/rclone-cloudnotes --vfs-cache-max-size 5G
Restart=on-failure
User=YOUR_LINUX_USER

[Install]
WantedBy=multi-user.target
```

```
sudo systemctl daemon-reload && sudo systemctl enable --now rclone-cloudnotes
```

---

## Option B: a Windows laptop or desktop with a Cloudflare Tunnel (testing, light use)

Good for trying things out. Not for daily use: the machine must stay on and awake, and your home upload speed is the limit.

### 1. Run rclone locally

```
rclone serve webdav mycloud:Files/Notes/CloudNotes --addr 127.0.0.1:8080 --user YOUR_USER --pass YOUR_LONG_PASSWORD --vfs-cache-mode full --cache-dir C:\rclone-cache --vfs-cache-max-size 5G
```

### 2. Give it an https address with `cloudflared`

- **Quick test (no account setup):** `cloudflared tunnel --url http://localhost:8080` prints an address like
  `https://something.trycloudflare.com`. It changes every time you start it and is meant for testing only.
- **Lasting address (your domain is on Cloudflare):** `cloudflared tunnel login`, `cloudflared tunnel create cloudnotes`,
  `cloudflared tunnel route dns cloudnotes dav.your-domain.com`, then a `config.yml` whose ingress sends
  `dav.your-domain.com` to `http://localhost:8080`, and install it as a service (`cloudflared service install`).

Stop the tunnel when you are done testing: anyone with the address and the password can reach that folder while it runs.

This was tested with a quick tunnel: a 284 MB video uploaded in parts and played back, including skipping to the middle.

---

## In CloudNotes

Settings → Cloud Storage → + New:

| Field | Value |
| --- | --- |
| WebDAV Url | `https://your-domain/rclone` (Option A) or the tunnel address (Option B). Must be `https://` with a domain. |
| User name / Password | The rclone WebDAV user and password |
| Notes Base Folder | `/` to use the whole served folder as the vault, or a sub-folder such as `/CloudNotes` |
| Display name of the top folder (optional) | What the top folder is called in the app. Display only; your cloud folder is not renamed. |

Press **Test Connection**, then **Save Profile**.

## Good to know

- **Big files:** uploads go in parts of 50 MB by default (Settings → Media), each part a separate request, so Cloudflare's
  100 MB request limit on the free plan is not reached. Parts are kept in a `_parts` folder inside the note's media folder.
- **"Saved" can come early:** with the full cache, a part is stored in rclone's cache first and sent to your cloud a little later.
  Keep rclone running (and the machine on) until its window or log shows no more transfers.
- **Each extra hop costs speed and adds something that can stop:** direct WebDAV is app → cloud; with rclone on a server it is
  app → server → cloud; with a laptop and tunnel it is app → tunnel → laptop → cloud.
- **A pause at a 50 MB mark** during an upload is normal: the bar waits until the part has been written to your storage.
- **"WebDAV Url must use https":** the address must start with `https://` and use a domain name.
- **Video not found in the cache folder:** the cache sits in a `vfs` folder inside `--cache-dir`, and big files are stored as
  numbered parts, so look for the part files, not one file with the video's name.
