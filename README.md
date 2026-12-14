<p align="center"><img src="public/logo.png" alt="CloudNotes logo" width="96"></p>

# CloudNotes

[![CI](https://github.com/Telestosatt/cloudnotes/actions/workflows/ci.yml/badge.svg)](https://github.com/Telestosatt/cloudnotes/actions/workflows/ci.yml)
[![Licence: MIT](https://img.shields.io/badge/licence-MIT-blue.svg)](LICENSE)

A notes app you host yourself, on **Cloudflare Workers** or on **your own server with Docker**. Your notes are plain Markdown files stored in **your own cloud storage over WebDAV** (for example Koofr). The app handles sign-in, reads and writes the storage, shows the editor and offers a few optional AI tools.

<p align="center">
  <img src="docs/images/demo.gif" alt="Short demo: a new note with a checklist, a photo and a video is created and saved, then reopened, edited, ticked off and saved again" width="860"><br>
  <sub><b>A quick tour</b>: write a note with a checklist, attach a photo and a video, save. Reopen it, tick items off, save again. The files upload to your own cloud storage.</sub>
</p>

## Why this exists

**The problem with online note apps**

- **Big files cost money.** Free plans allow only a few megabytes per file, or cap the total. To attach more, you subscribe.
- **Your notes sit in their cloud.** You can't see how it is run, who can read it, or whether your writing trains an AI. Most don't encrypt your notes so that only you can read them.
- **Leaving is hard, and the rules change.** Exports never match, free plans shrink, prices go up, and if the company is sold or shuts down, your notes go with it.

**What I built instead**

- **A personal notebook for one person,** with a modern look.
- **Your notes stay in your own cloud storage** as plain files.
- **Large attachments, no subscription, no ads, no telemetry.**
- **AI is an optional extra.** It runs only when you ask, on only what you select.

**Who made it**

- **I'm not a developer.** The ideas, the screens and how each feature behaves are mine. Claude, Anthropic's AI, wrote the code from my instructions. [docs/FEATURES.md](docs/FEATURES.md) lists every feature in detail.

**How much you can trust it**

- **Tested a lot:** hundreds of automated tests and a real-browser check, plus several AI audit passes (not an outside security firm).
- **Sign-in locks after 5 wrong passwords or two-factor codes.** Your cloud storage login is stored encrypted.
- **Found a problem?** Report it privately, see [SECURITY.md](SECURITY.md).

## Screenshots on different devices

The same app on a desktop, a tablet and a phone, in the browser or installed as an app (PWA).

<p align="center">
  <img src="docs/images/desktop-dark.png" alt="CloudNotes on a desktop, dark theme"><br>
  <sub><b>Desktop or laptop</b>, in the browser (dark theme)</sub>
</p>

<table align="center">
  <tr>
    <td align="center" valign="bottom"><img src="docs/images/desktop-light.png" alt="CloudNotes on a desktop, light theme" width="420"><br><sub><b>Desktop or laptop</b>, in the browser<br>(light theme)</sub></td>
    <td align="center" valign="bottom"><img src="docs/images/tablet-note.png" alt="CloudNotes on a tablet" width="200"><br><sub><b>Tablet</b>, in the browser<br>or installed as an app (PWA)</sub></td>
    <td align="center" valign="bottom"><img src="docs/images/phone-note.png" alt="CloudNotes on a phone" width="124"><br><sub><b>Phone</b>, in the browser<br>or installed as an app (PWA)</sub></td>
  </tr>
</table>

<table align="center">
  <tr>
    <td align="center" valign="bottom"><img src="docs/images/tablet-landscape.png" alt="CloudNotes on a tablet, landscape" width="420"><br><sub><b>Tablet, landscape</b><br>folders, notes and editor side by side</sub></td>
    <td align="center" valign="bottom"><img src="docs/images/phone-landscape.png" alt="CloudNotes on a phone, landscape" width="420"><br><sub><b>Phone, landscape</b><br>note list and editor side by side</sub></td>
  </tr>
</table>

## The screen

- **Three panes on a wide screen:** folders on the left, the notes of the open folder in the middle, the open note on the right. On a phone, the panes become screens you move between.
- **A visual editor:** you format with buttons and a `/` menu instead of typing Markdown. Notes are saved as normal `.md` files, so any other editor can open them.
- **Three themes:** a dark one (default), a frosted dark one and a light one. The three dots at the top right switch between them.
- **Installable:** it installs like an app (PWA). Notes you already opened stay readable if the connection drops while the app is open. Starting the app with no connection at all shows a "Can't reach CloudNotes" screen, because signing in needs the server.

Screenshots of each main feature (search, AI tools, PDF export, Trash, settings and more) are in **[docs/FEATURES.md](docs/FEATURES.md)**.

## What you can do with it

- Visual editor (no Markdown to type), links between notes, bookmarks, tables, checklists, callouts, code blocks, collapsible sections, embedded videos
- Pictures, video, audio and big files attached to a note; voice recorder, Transcribe and Voice typing; an optional card that shows how much of the free daily AI allowance is used
- Tidy up / Summarize / Bullet points with Workers AI
- Fast search: find in a note, search all notes, note-list search, with filters and Match case / Whole words / Each word
- PDF export, Trash with Restore, App Lock (PIN), optional 2FA
- Opened notes stay readable if the connection drops; installs as an app (PWA); phone, tablet and desktop; three themes

## Get started

You need a **WebDAV account** for the notes (for example Koofr), and either a **free Cloudflare account** or **a server with Docker**. Pick one way:

- **[Cloudflare, in the browser, no terminal](docs/SETUP.md#way-1-cloudflare-workers-in-the-browser-no-terminal):** fork the repository, make a KV namespace, connect it in the Cloudflare dashboard.
- **[Cloudflare, with a terminal](docs/SETUP.md#way-2-cloudflare-workers-with-a-terminal):** a few Wrangler commands.
- **[Docker on your own server](docs/SETUP.md#way-3-docker-on-your-own-server):** `docker compose up`, with nginx and HTTPS in front.

On Cloudflare you get a free `workers.dev` address, and a domain of your own is optional. `wrangler.jsonc` ships with a placeholder KV ID (`REPLACE_WITH_YOUR_KV_NAMESPACE_ID`) that you replace with your own; the steps show where. Docker does not need it.

What to prepare first, a Cloudflare and Docker comparison, and every step: **[docs/SETUP.md](docs/SETUP.md)**.

## Privacy and security

- **Your notes stay in your storage.** The app does not keep a copy of them on the server. The browser keeps a cache of the notes you opened, so they still open if the connection drops.
- **What the app server keeps:** settings, sign-in sessions, the password hash, 2FA and App Lock data, and your WebDAV login (encrypted with a key derived from `SESSION_SECRET`). On Cloudflare this is KV; with Docker it is one SQLite file.
- **No telemetry and no ads.** The app contacts only your WebDAV storage, Cloudflare (for the optional AI helpers and the optional usage card) and video sites you chose to allow for embeds.
- **When you press an AI button,** the selected text or recording is sent to Cloudflare Workers AI for that request.
- Found a vulnerability? Please read [SECURITY.md](SECURITY.md).

## More documentation

- **[docs/FEATURES.md](docs/FEATURES.md):** every feature, its defaults, where to find it, every setting and shortcut.
- **[docs/SETUP.md](docs/SETUP.md):** setup on Cloudflare or Docker.
- **[docs/DOCKER.md](docs/DOCKER.md):** the Docker guide, with the nginx file, backups and recovery steps.
- **[docs/RCLONE.md](docs/RCLONE.md):** storage without WebDAV: put rclone in front of your cloud.
- **[CONTRIBUTING.md](CONTRIBUTING.md):** how to report a bug, and how to run it locally for your own changes.
- **[SECURITY.md](SECURITY.md):** how to report a security problem privately.

## Credits

- **Logo:** created with Google's Nano Banana (Gemini image generation) and adjusted by Claude.
- **Code:** written by Claude, Anthropic's AI, from my instructions.
- **Libraries, icons and fonts:** open-source software made by other people, such as TipTap (editor), Plyr (audio and video player), Prism (code colours) and six open fonts. Each keeps its own licence.
- **AI models and services:** the optional AI tools use models from Google, Meta, Mistral AI, IBM and OpenAI through Cloudflare Workers AI. CloudNotes is not affiliated with any of these companies. The full list, with licences and trademark notes, is in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

## About this project
CloudNotes is a personal project that I built for my own use. I share it so that others can benefit from it too. It is free to use, change and share under the MIT licence.

- **Bug reports are welcome.** Open an issue and pick the template. There is no promised response time, and not every report will be fixed.
- **Code contributions are not accepted.** Pull requests are switched off. If you want changes, fork the repository and make them in your own copy.
- **Security problems:** use the private "Report a vulnerability" button, not a public issue.

If CloudNotes is useful to you, please give the repository a star ⭐ at the top of this page. It is a free and easy way to say thanks, and it helps other people find the project.

## Licence

CloudNotes is free software under the **MIT licence**; the full text is in [LICENSE](LICENSE). The logo and the other files in this repository are under the same licence. You may use, copy, change, share and sell it, as long as the copyright notice and the licence text stay with it. It comes without any warranty.

Libraries, fonts and icons made by other people keep their own licences. See [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

Copyright (c) 2026 Telestosatt
