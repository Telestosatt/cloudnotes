# CloudNotes: features and how they behave

A reference for every feature of CloudNotes: what it does, its defaults, where to find it and what it does not do. If something here and the app disagree, the app is right. Fix this file.

**How to read an entry.** Each feature says what it does, then where you find it and what it starts as (defaults), then the details that are easy to forget. "Device" means saved only in this browser; "synced" means saved on the server with your other settings and follows you to every device.

**Contents**

1. [The app in one page](#1-the-app-in-one-page)
2. [Sign-in, sessions and App Lock](#2-sign-in-sessions-and-app-lock)
3. [Storage: where your notes live](#3-storage-where-your-notes-live)
4. [Notes, folders and IDs](#4-notes-folders-and-ids)
5. [Saving, locking and unsaved changes](#5-saving-locking-and-unsaved-changes)
6. [The editor](#6-the-editor)
7. [Links, backlinks and bookmarks](#7-links-backlinks-and-bookmarks)
8. [Attachments, pictures and players](#8-attachments-pictures-and-players)
9. [Voice recorder, Transcribe and Voice typing](#9-voice-recorder-transcribe-and-voice-typing)
10. [AI tools: Tidy up, Summarize, Bullet points](#10-ai-tools-tidy-up-summarize-bullet-points)
11. [Search](#11-search)
12. [The note list and the folder pane](#12-the-note-list-and-the-folder-pane)
13. [Reading (Display mode) and Focus mode](#13-reading-display-mode-and-focus-mode)
14. [PDF export](#14-pdf-export)
15. [Trash](#15-trash)
16. [Offline, cache and PWA](#16-offline-cache-and-pwa)
17. [Phone, tablet and touch](#17-phone-tablet-and-touch)
18. [Themes, hints, tour and small helpers](#18-themes-hints-tour-and-small-helpers)
19. [Command palette and shortcuts](#19-command-palette-and-shortcuts)
20. [Settings: every tab](#20-settings-every-tab)
21. [Setup, configuration and where everything is stored](#21-setup-configuration-and-where-everything-is-stored)
22. [Limits: what you can change and what is fixed](#22-limits-what-you-can-change-and-what-is-fixed)

---

## 1. The app in one page

CloudNotes is a notes app that runs as a Cloudflare Worker or as a Docker container on your own server (the same code and the same screens; see `docs/DOCKER.md`). The notes themselves are plain Markdown files kept in **your own cloud storage over WebDAV** (for example Koofr). The Worker only signs you in, talks to the storage, serves the app and runs a few AI helpers. Nothing is kept in a database of ours except small things in Cloudflare KV (or, with Docker, one SQLite file): settings, the App Lock PIN record, sign-in state.

![CloudNotes on a desktop: folders, note list and the open note](images/desktop-dark.png)


- **Three panes** on a wide screen: folders, note list, the open note. On a phone the panes become screens you move between.
- **A note is a bundle**: one Markdown file plus its pictures and recordings, in a folder named after the note. Files you can open in any other editor.
- **Themes**: Obsidian Slate (dark, default), Midnight Glass (dark, frosted), Daylight Paper (light).
- **Works as an installable app (PWA)** and keeps the notes you opened, so they still open if the connection drops while the app is open. Starting the app with no connection shows "Can't reach CloudNotes" (signing in needs the server).
- **Never loses text**: every exit path (switching notes, logging out, closing the tab) asks first when something is unsaved.

---

## 2. Sign-in, sessions and App Lock

### Sign-in
- One password (the `MASTER_PASSWORD` you set up; `SESSION_SECRET` signs the session cookie and encrypts stored secrets).
- **Wrong passwords are limited**: 5 failures lock sign-in for 15 minutes.
- **2FA (authenticator code)** can be turned on in Settings → Security. When on, sign-in also asks for the code, and recovery codes exist. If `SESSION_SECRET` is ever changed, stored 2FA data cannot be decrypted; the error message says which two KV keys to delete.
- The login screen shows the CloudNotes logo.

### Session length
- Sliding window, **7 days by default**, set in Settings → Security (1 to 90 days). Each use refreshes it, but never beyond a **hard cap of 90 days from login**.
- Changing it needs the password again.

### App Lock (PIN screen)
A lock screen over everything, for when you step away. **Off by default.** Turn it on in Settings → Security (needs the password and a PIN of 4 to 8 digits).
- **What the lock screen shows**: no note titles. Only counts (unsaved notes, uploads running), live work (Uploading / Syncing / failed) and the cloud status.
- **Lock now**: `Alt+L` (also works when a dialog is open) or the command palette. Does nothing while App Lock is off.
- **Auto-lock** (both **off by default**): after being idle (1 / 2 / 5 / 10 / 15 minutes) and/or after the tab has been hidden (1 / 2 / 5 / 10 / 15 / 30 minutes). Uploads and saves running do **not** delay auto-lock.
- **A reload does not unlock it.** The locked state is kept on the server for that session, so F5 is no way around it. A slow server answer can never unlock the screen by accident.
- **Wrong PIN limit**: 3 to 10 attempts (default **5**). After that a **cooldown** with a live countdown blocks the input: 30 s, **1 min (default)**, 5, 15 or 30 min, fixed each time or **"Doubles each time (up to 24 hours)"** (off by default). Changing the limits needs the current PIN.
- **Forgot PIN** unlocks in place with the app password (plus the 2FA code when 2FA is on) and sets a new PIN.
- The PIN hash, limits and failure counter live only in KV, never in the synced settings and never on the WebDAV storage.
- **Closing the tab** still asks about unsaved work while the lock screen is up.

---

## 3. Storage: where your notes live

- **Cloud Storage tab** in Settings: the WebDAV address, user name and password (an app password is best) and the **Notes Base Folder**, plus an optional **Display name of the top folder** (up to 40 characters; the grey placeholder is the name used when it is empty: the last part of the base folder, or "Notes"). The display name only changes what the app shows (folder tree, search, note cards, Move, command palette); it never renames the storage folder and is not part of any path or cache key. The credentials are encrypted before they are stored in KV. Switching the storage asks first when something is unsaved.
- **Profiles**: **Active Profile** at the top (a drop-down to switch the profile in use), then a **Connections** box with one row per profile: its name, address, user and folder, an *active* tag on the one in use, and its own **Edit** and **Delete**, plus **+ New**. **+ New** and **Edit** open the form right under the list and scroll it into view; below come the **Note IDs** prefix and the **Bookmark IDs** prefix.
- **Editing a profile** changes only what is safe to change: the **name**, the **password** (for example when an app password expires) and the **display name of the top folder**. The address, user name and folder are shown with a dashed outline and cannot be changed (the server refuses it too); for another place, add a new profile. **Why:** everything the app keeps for a profile belongs to that exact place: the ID counters and prefixes, the trash, the list of recently opened notes and the saved copies on your devices. If the same profile could be pointed at another folder or account, those would be mixed with the notes found there (two places can both hold a note with the same ID), and the app could end up overwriting or hiding notes. A separate profile per place keeps each one clean. The name, the password (an app password can expire) and the display name of the top folder do not point anywhere, so they stay editable. Editing any profile, active or not, never changes which one is active. While the form is open, the result of **Test Connection** or **Save Profile** appears right under its buttons, so you do not have to scroll up to see it.
- **Storage contract**: everything goes through a small set of operations (list, read, write, make folder, move, delete, ranges). WebDAV is the one adapter today; the notes code does not know about WebDAV. This keeps another cloud possible later.
- **Layout inside the Notes Base Folder** (visible to you in the cloud):
  - folders you made (plain folders);
  - each note: `NT-1001_My title.note/` containing `NT-1001.md` and a `media/` folder for attachments;
  - `_Trash/` for deleted items;
  - `.cloudnotes.json`: the ID counters and prefixes.
- **Reserved names**: a folder cannot be called `_Trash`, cannot start or end with a dot, cannot end in `.note`, and cannot contain `\ / : * ? " < > |`. Max 100 characters (a title: 200). `_parts` is reserved inside `media/` (see big files).
- **Names with `#`** are listed even when the server does not encode them.
- **Speed-ups** (and their limits): creating a note is fast; opening or saving a note does not list the folder first; a picture request carries the note's folder name so the server skips one listing (it falls back when the folder was renamed). A save never waits for the link index.
- **Sync status popup** (behind the cloud chip in the top bar): connected, unsaved, offline. Its **Cloud Storage settings** button (and the "Open Cloud Storage settings" button when nothing is connected) opens Settings directly on the Cloud Storage tab; the "This text is too long" bar of the AI tools has an **Open Settings** button that opens the AI Tools tab; every other way into Settings opens the usual first tab.

---

## 4. Notes, folders and IDs

### Note IDs
- Every saved note gets a permanent ID like **NT-1001** (prefix and counter live in `.cloudnotes.json`). It never changes, even when the title does. The ID is used for links, for the file name inside the bundle (`NT-1001.md`, never renamed) and for search.
- **A new note is a draft**: it exists only in the open editor until the first Save. Nothing is written to the cloud and no ID is used. If you have typed anything (title or body) and then switch to another note, log out or close the tab, **you get a warning first and the draft is never thrown away silently**. Only a draft you never typed in (you pressed New Note and changed your mind) can be left without a prompt.
- **Bookmark IDs** use their own prefix (**BM-** by default, configurable) and counter. See section 7.

### The note file
- The Markdown file starts with a small header: `id, title, created, updated, starred, folder` and optional `titleAlign`. Unknown header lines are kept.
- Everything the editor does is saved as Markdown/HTML that other readers tolerate: highlights, underline spans, tables, task lists (`[x]`), callouts, links, bookmark anchors. Script and style markup in a note is shown as text and never runs.

### Title
- The title is its own line above the text, with a permanent line under it (the line stays even when PDF details are off). It can be aligned left/centre/right per note (toolbar button; saved with the note and counts as an edit).
- Enter in the title moves into the note. Editing only the title is an edit.

### Folders
- Create, rename, move, delete. **Deleting a folder moves it to the Trash** (with everything in it).
- Folder names are checked (see section 3). Moving and Trash are blocked while the open note has unsaved edits.
- **Move** a note to another folder from the toolbar; **New Note** from a collection (Favorites, Recently saved, All notes…) first asks which folder, and creates nothing until Save. Cancelling the picker creates nothing; the top folder works too.

### Star (Favorites)
- A star on the note. **Starring while reading saves just the star, without unlocking the note.** Starred notes from every folder appear under Favorites.

### Note templates
- A **new, empty note** offers template chips: **Blank, Meeting, Daily note, Checklist**. A template sets the title and the body. `{date}` in a title becomes today's date (local).
- Manage them in **Settings → Templates**: add, **duplicate** (opens a copy named “… (copy)” in the editor; it is only added when you save it), edit (in the note editor itself, no Markdown needed), reorder, delete, switch the whole feature off, reset to the starting four.

### Note size
- The header shows a note's size: text plus its media files. It is kept in the note's data and counted again only when files change. **Older notes offer "Show size" once**; after that the size updates with saves. A new note shows no size until it is saved. Large sizes show in GB.

---

## 5. Saving, locking and unsaved changes

- **Display mode / Edit mode**: every saved note **opens locked in Display mode** (setting **Open notes in: Display / Edit**, default Display). Unlocking is per session and writes nothing. The toggle is the **Display / Edit button** or `Ctrl+Shift+L`.
- **Opening a note never marks it modified**, even an old one that the editor reformats. Formatting, typing, shortcuts, title edits mark it modified; undoing back to the saved text makes it clean again.
- **Save**: the Save button or `Ctrl+S`. Pressing Ctrl+S right after typing still saves everything you typed, even in a large note.
- **Discard** is enabled only when something is unsaved and restores the saved version. On a new note that has not been saved yet it closes the note; if you typed something it asks first, an empty one closes without asking. Trash is disabled for a new note.
- **Autosave** (Settings → Editor): off by default; 30 s / 1 / 2 / 5 min. Saves an edited **saved** note after the pause, never a new draft.
- **A failed save keeps the text** and the edited state; saving again retries. Server errors show in a notice, not by losing text.
- **In Display mode the editor ignores everything that changes the note**: typing, shortcuts, toolbar, slash menu (the Bookmark button is greyed out too). Links still work for jumping around: `#bookmark` and `note:` links, chips (a click) and global-search results. The lock **cannot be re-applied over unsaved edits**.
- **Guards on every exit path** (each names the note and can be cancelled): switching to another note, logout, switching cloud storage, closing the tab (the browser's own prompt, only when there are unsaved edits, and also under the App Lock screen, and while a save or upload is running), opening Settings (warns). Switching folders or views keeps the open note and its edits. Nothing is discarded.
- **Notices** (success and errors) sit in the top bar, never block clicks and dismiss themselves. On a narrow portrait phone they sit under the top bar with a solid base and a centred ✕ so they never cover its buttons.
- **Undo toast**: Trash shows an Undo toast that restores the note.
- **A new voice recording or attachment** is uploaded by Save (after the `.note` folder exists), never earlier.

---

## 6. The editor

A visual (TipTap / ProseMirror) editor that reads and writes Markdown. You never see the Markdown.

![A note with a heading, callout, checklist, table and code block](images/rich-note.png)


### Formatting

![Highlight colours](images/highlight-colours.png)
*The small arrow beside Hl opens the colours.*

- Bold, italic, underline, strike (`Ctrl+B / I / U`), **Highlight**, Undo/Redo (`Ctrl+Z / Y`, curved-arrow icons).
- **Highlight colours**: Maroon (the default), Brown, Rose, Green, Yellow (blue and orange are left to the search colours). The **Hl button shows the colour it will use**; the small **arrow ▾ beside it** opens a row of colour dots plus **none**. Picking a colour **applies it to the selected words at once** (a different colour replaces the old one; none removes it) and becomes the colour of the Hl button, **remembered on this device** (key `cn-hl-color`, no expiry; it is not synced between devices). With words selected, **Hl** highlights them (pressed on already highlighted words it removes the highlight). With nothing selected, Hl **waits for the next words you select** and highlights them once; **double-click Hl** keeps it on for several selections (like the Format Painter), and you can change the colour from the arrow meanwhile; Esc or pressing Hl again lets go. `Ctrl+Shift+H` does what the Hl button does. The floating bar over selected text (mouse screens) has the same Hl and arrow. Clear formatting removes any colour; the Format Painter carries it. Saved in the note as `<mark style="background:#…">text</mark>` for every colour (other Markdown apps show the colour too); `==text==` is not a highlight any more (it stays plain text); a `<mark>` without a colour is read as yellow. The tints are tuned per theme and stay readable (at least 4.5:1) on all three; printing and PDF use the light-paper tints.
- **Settings are grouped by topic into 17 tabs.** Settings opens on the Appearance tab. Each tab has its own *Reset … to defaults*, and the Settings search box looks through every tab at once.
  - **Looks and layout**
    - **Layout**: pane widths, Page width, Focus mode width, hide the note list or the folders pane, and the note list (sort order, density, text preview, note IDs).
    - **Opening Notes**: open saved notes in Display or Edit mode, remember folds, Reading width, going back to where you were.
    - **Editor**: font, text size, line spacing, spell check, depth of sections inside sections, toolbar layout, autosave, picture captions.
    - **Appearance**: status bar, Backlinks panel, reading progress line, time left, Softer text.
    - **Media**: biggest file stored as one piece, size of one part, pictures in notes, voice recording quality, keep a copy while recording, biggest note.
  - **Tools and content**
    - **Embedded**: the sites that may be shown inside a note.
    - **AI Tools**: the model and the longest text for Tidy up and Summarize, longest take for Voice typing, and the usage card.
    - **Shortcuts**: every keyboard shortcut, changeable.
    - **Templates**: the templates offered for a new note.
    - **Storage**: how much space is used, the biggest folders and the biggest notes.
  - **Search, cache and output**
    - **Search**: the default state of the Case, Whole and Each toggles.
    - **Index and Cache**: the Recently opened and Recently saved lists, how long opened and saved notes are kept in the browser, and the size limit of that saved copy (notes and pictures).
    - **PDF Export**: the look of the exported page.
    - **Trash**: ask before moving a note to the Trash, and Empty Trash after a number of days.
  - **Account and app**
    - **Cloud Storage**: the connection to your WebDAV storage.
    - **Security**: password, two-factor sign-in (2FA), session length, App Lock.
    - **PWA**: installing CloudNotes as an app, and a **This app** box with the app's web address (with a Copy button) and whether it runs as the **Installed app** or in a **Browser tab**.
    - **Logs**: a list of what the app did in this browser, with the time of each step. Off until you turn it on.
- **Look of the dark themes (Obsidian and Midnight)**: the header, folders pane and note list are a step darker than the note pane, so the note stands out without getting brighter; the muted grey text (hints, labels, toolbar words) is lighter and readable (at least 4.5:1); Obsidian's accent is a lighter indigo for links and ticks, and solid buttons use a deeper indigo with white text. In the formatting toolbar **each group of tools is one soft box with thin dividers between the tools**; the little colour arrow beside Hl sits tight against it. **Settings → Appearance → Softer text** (off by default, kept on the server like all settings) makes note text a little dimmer in the dark themes for less eye strain; headings stay bright. How wide the writing area is is **Settings → Layout → Page width**.
- **Headings** with the toolbar; **Bulleted / Numbered lists** have their own toolbar buttons and show active.
- **Code in the toolbar**: the **`</>`** button (after Strikethrough) turns the selected words into inline code and shows active while the caret is in it; the **`{ } Code block`** button (after Callout) turns the paragraph into a code block, or back into text. Both are off in Display mode. The `/` menu still has Code block, and the floating bar still has inline code. The **`❙ Quote`** button (after Code block) turns the paragraph into a quote and back; it shows active while the caret is in a quote. The insert buttons are in **two groups** (lists, Checklist and Table; then Callout, Code block, Quote and Section) so that every button fits a narrow phone.
- **Font family**: Carlito (default), Tinos, Handlee, JetBrains Mono, Kalam, Patrick Hand, and the device's own font. Bundled with the app and **loaded only when used**. The base font is not written into the note; a different font on selected text is saved as a span.
- **Font size**: presets including 8 and 10 px and **Custom (6–96 px)**: a number box opens next to the drop-down; type the size and press Enter. On a narrow screen the box moves to a second line. Settings has the base size (14 to 22).
- **Remembered choices**: font choices made at an empty selection apply to what you type next. A line spacing chosen in an empty paragraph carries to the next paragraphs after Enter.
- **Line spacing**: Single 1.0, Compact 1.25, Normal 1.5, Relaxed 1.8, **Custom (0.5–5)**, per paragraph (Word-like) and a default in Settings.
- **Paragraph alignment**: left, centre, right or justified, for the paragraph at the caret or the selected paragraphs.
- **Title alignment**: the note's title can be left, centre or right. It is saved with that note.
- **Clear formatting** removes bold, italic, underline, strike, highlight (any colour) and fonts but **keeps links**. **Format Painter** copies the look at the caret and paints the next selection once; double-click keeps it for several paintings; Esc or the button lets go. It carries italic, highlight, font size too, replaces the look under it, and works with a selection made by handles or keyboard (also on touch).

### Quick typing

![The slash menu in the editor](images/slash-menu.png)

- **Input rules**: `# ` heading, `- ` list, `[ ] ` checklist, `1. ` numbered list, `> ` quote, `**bold**`.
- **Slash menu** (`/`): table, callout, checklist, heading, divider, code block, section and more. Not offered inside code blocks or mid-word. One Callout entry (not four). The `>>>` note-link picker is not in the slash menu (typing `>>>` opens it).
- **Toolbar `/` and `>>>` buttons** type the trigger and open the menu.
- **Enter in a list continues it.** A note always keeps an empty line at the end so you can type below a chip, table, callout or picture.
- Pasting Markdown pastes formatted content. **Lists copied from Word** (bulleted or numbered, with nesting) paste as real lists.
- If the server cannot be reached the page says "Can't reach the server. Check your connection. Your text stays on this page and saves when it is back." A note over the limit says it is too large (for example "limit 10 MB of text") at any size. The limit is **Settings → Media → Note → Biggest note (text only)**: 5 / 10 (default) / 20 MB or your own number from 1 to 25 MB; the ⓘ shows roughly how many words and pages each limit holds (6 characters a word, 500 words a page), and above 10 MB a hint says saving may fail on Cloudflare's free plan. Pictures and files are not counted. The Worker reads the setting only for saves over 1 million characters.

### Checklists
- Tick boxes in the editor; saved as `[x]`. Works in Firefox too (the click does not depend on the browser's native toggle). **Checklist tools**: progress, tick all, untick all, remove ticked.

### Tables
- Toolbar and slash. Tab moves between cells and adds a row at the end; Shift+Enter does not break a cell. Table tools in their own row: add/delete rows and columns, delete table.

### Callouts
- A coloured box with a type and optional title. Contextual tools change the type, set the title or remove the box.

### Collapsible sections
- A titled box that folds away (not a heading). **Nest up to a limit** (Settings → Editor → default 5; 1–10).
- Folding is for **looking only** (not a modification); fold state is remembered per device. A section ending in a table gets a typing line below that is not saved (a picture is part of a line, so the caret can go after it). "Section" with the caret in text adds an empty section after that line, or replaces an empty line, and the title survives a round trip. The slash menu inserts one section (*Collapsible section*). **Close all sections / Open all sections** exist only as command-palette commands (`Ctrl/Cmd+K` or Quick Actions, type "sections"); there is no button for them. The TOC's collapse/expand-all buttons are separate: they fold *headings*, not sections.

### Code blocks
- Title row with **name, type, line count and Copy**; fold to one row (remembered per device).
- **Type is a dropdown** (all coloured types + Others): ABAP, SQL, JS/TS, JSON, Python, Bash, CSS, HTML. Unknown types are kept, Others removes the type. Syntax colours load **only when a note has such a block**. The type and name live in the fence line, so other Markdown readers still show the code. A fold opens when something inside is found by Find.

### Folding headings (view only)
- Arrows on headings fold what is under them; a "N blocks hidden" tag (blank lines are not counted). **TOC** has Collapse/Expand all. Remembered per note in this browser (setting *Remember folds*), separately for each cloud storage, because every storage numbers its notes from NT-1001 and two storages can have a note with the same ID; folding is **not** a modification. A fold opens when the caret or Find goes into it.

### Table of contents

![The table of contents popover](images/toc.png)

- Opens with the TOC button or its shortcut (none set by default). Follows the headings live, **marks the current section**, jumps to a heading on click. The title with its icon buttons is fixed; only the heading list scrolls.

### Floating selection bar

![The floating bar over selected text](images/floating-bar.png)
*The floating bar appears above the selected words.*

- Over selected text, while you work in the note: format, link (keeping bold), clear formatting but keep the link, bookmark the selection. **Offered once per selection**; anything else you use dismisses it; a new selection or the bar itself keeps it. It stays steady while a checklist box is ticked or the layout shifts.

### Embeds
- A **video player embedded in the note** (YouTube by default). Only sites on your allowed list play; others say "not whitelisted". Adding a site in Settings → Embedded makes the page's security rules include it (a reload is asked for). Width and height are chosen per embed and saved; captions of your own. "Open in new tab" on a video embed opens the normal video page (YouTube refuses the bare player with *Error 153*). In a **PDF** an embed is one plain line, "▶ caption", in line with the text, and its link opens that same normal video page.

### Status bar
The thin bar at the bottom of the editor shows details about the open note in three places.

- **Left**: word count, character count and estimated reading time (for example `68 words • 379 chars • ~1 min read`).
- **Centre**: the size of the current selection (for example `11 words, 62 chars selected`). It stays empty while nothing is selected.
- **Right**: the dates the note was created and last updated. A note that is not saved yet shows `New note • ID assigned on first Save` instead.
- **Hide it**: Settings → Editor → "Show the status bar". It is on by default.
- **Small screens**: see section 17 (Phone, tablet and touch) for what the bar shows on a phone or a tablet held upright.

![Status bar with counts on the left and dates on the right](images/statusbar.png)

![Status bar while text is selected: the selection size appears in the centre](images/statusbar-selection.png)

![Status bar of a new note that is not saved yet](images/statusbar-new.png)

### Other
- **Spellcheck** on/off (default on). **Writing width**: Narrow / Standard / Wide / Full (default Standard).
- **Toolbar**: wraps into several lines (default) or one scrollable line (Settings → Editor). **Tooltips** use the app's own look. Link, Bookmark, Attach, Record, Embed, Tidy up / Summarize and Voice typing are in the toolbar. Attach, Record and Embed sit in one group; Tidy up / Summarize and Voice typing (the two that need Cloudflare AI) sit in the next.

---

## 7. Links, backlinks and bookmarks

### Links between notes

![Note links shown as chips, with a preview card](images/links-chips.png)
*Two note links as chips; pointing at one shows its preview card.*

- Type `>>>` and pick a note: a **chip** showing the note's current title (the link is saved as the note's ID, so renaming never breaks it). The picker never offers the note being edited. A complete `>>>NT-1001` followed by a space becomes a chip. **In Display mode a click opens the linked note. In Edit mode a click only selects the chip, and Ctrl+click (Cmd+click on a Mac) opens the note.**
- **Missing notes** are flagged (the same short wording everywhere). **"Links from this note"** lists what it links to; **Backlinks** panel (default open, a Layout setting) lists notes that link here. **Copy link** button on a note.
- **Link hover previews**: hovering a chip or Link-tool link shows a small preview card.

### Internal hyperlinks

![Internal hyperlinks inside a note](images/links-internal.png)
*Links inside the workspace look like ordinary links; pointing at one shows the note it leads to.*

- Ordinary Markdown links inside the workspace: `note:NT-1001`, `note:NT-1001#BM-1000` and `#BM-1000` (a bookmark in the same note). Work in Display mode too.

### The Link tool

![The Link picker](images/link-tool.png)
*The Link picker has tabs for a web address, a bookmark in this note, a bookmark in another note and a note.*

- Toolbar **Link**: starts from the selected words; inside a link it edits or removes it. Unsafe URLs are refused. **Link picker** has tabs: **Web, This note** (bookmarks), **Notes** (other notes), **Other notes** (one search over every other note's bookmarks). It stays on screen in short windows, long names are cut sensibly with details on hover. The floating bar opens it on the link's tab; double-click adds.

### Bookmarks

![The Bookmark Manager](images/bookmarks.png)
*The Bookmark button opens the list of bookmarks in the note and a field for a new one.*

- A zero-width **point marker** in the text (never a range, so it never tangles with bold or headings). Saved as `<a id="BM-1000" data-bm-label="Introduction"></a>`: invisible everywhere else.
- Two things: a **permanent ID** and an **editable label**. **Renaming changes only the label**; links by ID keep working. IDs come from the server (prefix configurable, default **BM-**).
- **Bookmark Manager** (popover under the toolbar's Bookmark button): list, rename inline (pencil/check), delete (**asks first**), Go to (closes the popover). **Edit mode only**: in Display mode the Bookmark button is greyed out. In Display mode you reach a bookmark through a `#bookmark` / `note:…#BM-…` link or through global search, which opens the note at the bookmark.
- **Back button**: after following a link inside a note or to another note, Back returns to where you were (a navigation stack).

---

## 8. Attachments, pictures and players

- **Add** with the Attach button (file picker), **drag and drop**, or **paste** (a pasted screenshot is attached; pasted text is not). A locked note takes nothing. Empty and oversized files are refused with a clear message.
- **One slim row per attachment**: caption, file type and size, and a **⋯ menu** (details, Open, Download). The caption click is the main action (viewer or new tab).
- **Removing** any attachment (✕ on its row) asks first and deletes the file from the cloud only when you Save (see the voice recorder section for the exact wording). A file never saved is removed without a question.
- **Caption becomes the file name** at the first upload (extension kept, not doubled; clashes get (2); an empty caption keeps the original name). **After the first upload attempt the name is fixed**, so a retry uses the same name. Editing a caption later never renames or re-uploads the file.
- **Pictures sit in a line of text, like characters** (they are not blocks): pictures attached or pasted together share a line when they fit; **Enter** starts a new line (the next picture goes there); **Backspace** at the start of a line joins it to the line above; Backspace/Delete next to a picture removes it, and you can type beside it. A picture that is **already saved in the cloud asks first** (the same question as its ✕ button) when Backspace, Delete, Cut or typing over a selection would remove it; a picture never saved goes without a question, and nothing is deleted from the cloud until you Save. **The same guard covers saved voice notes, videos and files** (a block file is first selected by the key; the next Backspace/Delete asks; several at once get one question. Next to one, Backspace at the start of the line under it, or Delete at the end of the line above it, selects it first; an empty line next to it is just removed). Pasting or dropping over a selection is **deliberately not asked about** (choosing a selection and pasting over it is a deliberate act; these guards are only for slips like a stray Backspace). It leaves two cases to other guards, so nobody is asked twice: a voice note being transcribed (the Transcribe guard asks) and a file in a running Save (refused, see Upload progress). A video, recording or document is still a block of its own. In the note file a row is `![A](media/a.png) ![B](media/b.png)` on one line (one space between pictures); an old picture alone on a line reads the same way. Search, Find, rename-on-save, the viewer's Previous/Next and the PDF follow the same rule (in the PDF the pictures keep their line).
- **Resizing a picture** (Edit mode, mouse): select it and drag a **corner** handle; it keeps its proportions. The **side** handles stretch it: left / right changes only the width, top / bottom only the height (the picture can look stretched, on purpose). The width is a whole % of the line (10–100) and a stretch is a % of its own proportion (25–400); they are saved in the note as `![A](media/a.png "width=40%")` or `"width=40% stretch=130%"`. The picture stays selected after a drag, so it can be adjusted again; Ctrl+Z undoes a drag; **Reset** returns the picture to its own size and shape. Narrow pictures share a line; the PDF uses the same widths. The file in the cloud is never changed. On a touch screen (Edit mode) the picture's corner row has a **Size** button that shows one big handle on the bottom-right corner; drag it with a finger (a tap on the picture opens the viewer).
- **Crop before Save** (mouse): a picture that is still "Not uploaded yet" has a **Crop** button on its corner. It opens a dialog with a frame to drag (handles on the corners and edges, drag inside to move, "Whole picture" to start over, Enter / **Crop** applies, Esc cancels). The picture is cut in the browser, so only the cut file is ever uploaded; **Ctrl+Z / Ctrl+Y** undo and redo the cut (the original stays in the browser until Save). A saved picture has no Crop button: files in /media are never changed, only deleted. The result keeps the picture's type (PNG, JPEG, WebP; a GIF becomes a PNG). On a phone or tablet that has no mouse there is no Crop button (crop in the gallery first); it is shown on a desktop browser, also in a narrow window.
- **Pictures**: a one-line pill (hover for a preview) or full pictures. The setting is Settings → Media → *Pictures in notes*: Chip / Card (default; the setting is called *Full picture* in the app). In **Display mode** (and on a touch screen) a click opens the **viewer** with Previous/Next; in **Edit mode with a mouse** a click *selects* the picture (corner handles appear) and a double click opens the viewer; Esc or ✕ closes; name bottom-left, pager bottom-centre, Download bottom-right (and right-click). Pictures appear **at their own size** (sharp, not stretched); a click fits a big one. A picture has **Copy** and **✕** (on its corner, shown on hover; always shown on a touch screen) and no ⋯ menu, file size or type label; only the caption is shown under it. **The caption's text sits under the picture** (left / centre / right of the picture's own width): Settings → Editor → *Picture captions*, **Center** by default; the PDF follows it. **Caption bar** (mouse only, Edit mode): select some of a caption's text (double / triple click, drag, Shift+arrows) and a small bar appears above it with Bold, Italic, Underline, Strikethrough and Left / Centre / Right for the **whole caption** (not single words); *Reset* returns to the default look. It is saved in the picture's title in the .md file, e.g. `![A](media/a.png "width=40% caption=center,bold")`; the PDF follows it. **On a touch screen** (Edit mode; the main pointer is a finger) the picture's corner row also has **Size** and **Aa**: *Size* shows one big handle on the picture's bottom-right corner (drag with a finger; a % shows; *Done* hides it), *Aa* shows the same caption bar without selecting any text (so the phone's own copy/paste menu stays out of the way; tap Aa again or anywhere else to close it). In the viewer a big picture opens **fitted to the screen on a touch screen** (a tap shows its real size, another tap fits it again); with a mouse it still opens at its real size and a click fits it. A mouse never sees these two buttons, and Crop stays mouse-only (crop in the phone's gallery first). Copy says "Copied ✓" or "Could not copy" on the button.
- **Videos and recordings** open in a large in-app **player overlay** (Esc or ✕ closes). **Plyr** players for audio and video with our **speed** control: quick picks (1×, 1.25×, 1.5×, 1.75×, 2×), − / + by 0.1, tap the number to type your own (0.25–4). **The speed is remembered on this device only** (this browser's local storage, key `cn-media-speed`; it is not synced, so your phone and your computer each keep their own). The pop-up stays on screen in short videos and at the note's end. A recording without a stored length is probed once so the seek bar works from the first play. Fullscreen video fills the screen. If a player fails, the browser's native player is the fallback.
- **Large files**: uploads are streamed through the server, so a big file never has to fit in memory. A file bigger than the limit for one piece is **split into parts** and joined again when it is opened or downloaded.
  - **What is split**: a file over **95 MB** by default (setting *Biggest file stored as one piece*: 25 / 50 / 75 / 95 MB or your own number). The parts are stored visibly in `media/_parts/<file name>/`, 50 MB each by default (setting *Size of one part*: 5 / 10 / 25 / 50 / 90 MB or your own). The note still shows one file. Download and playback join the parts and support Range requests, so a video can be skipped through.
  - **Setting *Big files***: **Ask** (default), always split, or skip such files.
  - **Why 95 MB and 32 parts**: these are the limits of the Cloudflare Workers free plan (one request carries up to 100 MB, and a Worker may make 50 calls to your cloud storage per request). The largest file is the part size times 32 parts: 5 MB parts give 160 MB, 25 MB give 800 MB, 50 MB give 1.6 GB, 90 MB give 2.8 GB. The info buttons in Settings → Media explain this.
  - **Docker or your own server**: the same default limits apply, but they can be raised. Set `MEDIA_MAX_REQUEST_MB` (largest single request) and `MEDIA_MAX_PARTS` (most parts per file) in `.env`, and make sure the web server in front allows it (with nginx, `client_max_body_size` must be at least as big as the request limit; the example in [DOCKER.md](DOCKER.md) uses 110m). The app reads the limits from the server, so *Type your own* in the settings then accepts bigger numbers. On Cloudflare a bigger number is not used and the app says so. Files that are already split keep the part size they were saved with.
- **Upload progress**: stage 1 shows percent, MB, speed, time left; stage 2 says **Syncing to the active storage**; then Saved. A **keep-the-tab-open** reminder shows. A **failed upload removes the panel and keeps the note unsaved**; Save tries again. **Cancel** (on the card while the browser is still sending; it asks "Stop this upload?" first) stops the upload (the card turns to "Stopping …" with no buttons while the parts already sent are removed from the storage), and ends that Save: the text is not saved yet (a new note is, as it was already created), files that finished stay uploaded and are not sent again, and the rest stay attached as "Not uploaded yet" for the next Save. While a Save is uploading, the files in that Save cannot be removed from the note: the ✕ is greyed out, and Backspace, Delete, cut, typing or pasting over them, or deleting the section around them are refused with a notice (a file attached after pressing Save is not in it, and captions can still be edited); Cancel frees them. A selection that reaches such a file is refused as a whole, without first asking about the saved files in it.
- **Browser cache for pictures**: shown pictures are saved in the browser (size limit 300 MB by default, custom up to 999999 MB).
- **Security (technical note, nothing to do)**: the app has a list of rules telling the browser what the page may load. A recording you have just made is held at a temporary `blob:` address and the microphone is needed to make it, so the rules allow both. When you open a video or recording in its own browser tab, the app does not add a "sandbox" restriction there, because the browser's built-in full-page player refuses to play sandboxed media.

---

## 9. Voice recorder, Transcribe and Voice typing

### Voice recorder

![The recorder panel before recording: microphone, quality and Start recording](images/voice-recorder-ready.png)

![The recorder while recording: level meter, Pause, Stop and Cancel](images/voice-recorder-recording.png)

- **Record** button in the toolbar (Edit mode; unavailable while read-only). **Ready** state shows the microphones and quality choices (your choice there is for this recording only); live level meter; **Pause / Resume** (the time stops); **Review** before adding; name it, then it is saved into the note. Cancel and Discard ask first for anything longer than a few seconds; Record again starts over.
- **Quality** (default in Settings → Media): *Voice – compact* (24 kbps), *Voice – standard* (48), *Meeting / lecture* (64), *Music / high quality* (128 stereo, no filters), *Raw / best* (192 stereo).
- **Shortcut** (none by default): starts at once with the default microphone and quality, then pauses/resumes.
- **Nothing is lost when the tab closes while recording**: with *Keep a copy while recording* (a setting, **off by default**) a copy is kept, the next visit offers it and it can be added. A failed upload keeps the recording; Save tries again. A recording waiting for review is not lost by opening another note (it asks first).
- **Removing** an attachment (a recording, video, picture or other file; all work the same) **asks first**, naming it ("Remove this recording / video / picture / file …?"). The file is removed from the note at once but **deleted from your cloud storage only when you Save**; until then you can still Discard. A file you added but never saved is removed without a question, because nothing is in the cloud yet. The question comes from **every way of deleting**: the Backspace and Delete keys, cut, typing over it, and the delete that a **phone keyboard** sends without a key press.
- **Microphone errors**: a refused microphone is explained; Firefox's OverconstrainedError is read by name and falls back to the default microphone, then plain audio; unknown errors show their name and message.

### Transcribe (Workers AI Whisper)
- A **Transcribe** button in the voice note's player row. **The language is asked every time** (Auto-detect plus English, Hindi, Telugu, Tamil, Kannada, Malayalam, Marathi, Bengali, Gujarati, Punjabi and more).
- Runs as a **background job**: you can leave for another note. A notice names the note and ID when ready; "Add to note" opens the voice note, switches to Edit mode, saves the current note first, and inserts the text. If it finishes while you read in Display mode, nothing changes until you press Add to note.
- Long audio is **cut at quiet moments** and sent in pieces; the text is joined into paragraphs.
- The result is a **Transcript section** under the voice note (saved as `[!TRANSCRIPT]`, one per voice note; a new one replaces the old). Buttons: **Copy, Transcribe again, Remove** (asks; Undo brings it back). The Transcript header also has **Tidy up, Summarize, Bullets**. Hidden editing in Display mode.
- Removing a voice note that is being transcribed asks first (Cancel keeps both, OK stops the job). A failure shows its message with **Try again**.
- Uses the **free daily allowance** of Cloudflare Workers AI (about 3.5 hours of audio). On Cloudflare Workers nothing needs to be set up; the Docker version needs the Cloudflare account ID and API token in `.env` (see [DOCKER.md](DOCKER.md)).

### Voice typing (speak, words are typed at the cursor)

![The Voice typing bar while listening, with Cancel, Pause and Done](images/voice-typing.png)

- Button + shortcut (none by default). A bar shows the level and a dot marks the caret place. **Pause / Resume** like the recorder (the clock and the cap pause too); **Done** types the words **where the caret was**, with correct spaces (none before punctuation or at a line edge), as one undo step; selected text is replaced (Undo brings it back). **Cancel** sends nothing. A take that is too short is ignored. Saves **no audio file**; marks the note modified; remembers the language (on this device only, key `cn-transcribe-lang`; the same language is used for Transcribe).
- **Longest take** (Settings → AI Tools): list plus your own number from 1 to 30 minutes; it stops and sends by itself at the limit, with a warning before.
- **While it is working** (listening, or sending to the AI): if you keep editing this note, for example typing above the spot, the place where the words will land moves with the text, so they still arrive where the caret was; if you moved the caret yourself the caret is left alone. If you go to **another note** meanwhile, the words are **not** typed into that note (they would land in the wrong place); you can copy the text instead. A failure keeps the recording; Try again sends it. Off in Display mode. Microphone refusal is explained.

---

## 10. AI tools: Tidy up, Summarize, Bullet points

![The preview card of Tidy up, with the changes marked](images/ai-tools.png)


- **Where**: toolbar menu (shorter label on phones) and the Transcript header. Runs on **Workers AI**: a free daily allowance of **10,000 "neurons"**, shared with Voice typing and Transcribe.
- **What is sent**: the selected text; **with nothing selected it asks first** (nothing is sent) whether to use the whole note. Text that is *visibly highlighted* counts as selected even if the editor holds an empty selection. Lists are sent with their markers and return as real lists (bullets and numbers). Over your limit, nothing is sent and it says so.
- **Preview card** (the note is unchanged until you act): tabs **Result / Changes / Original**, with coloured word differences, **Hide text**, shows which model wrote it. Buttons: **Replace**, **Insert below**, **Copy**, ✕. Switching to another kind of result for the same text is instant if already done. **One undo** brings back a Replace. Cancel while it works sends nothing in.
- **Replace** is refused if the text was edited meanwhile (Insert below still works) or if pictures/tables are in the place; bold is reported. **Insert below** goes after the block the text ends in. Another note or Display mode closes the card. A failure keeps the note; **Try again** works.
- **Transcript sections**: the work covers the text inside; Replace swaps whole paragraphs without leaving an empty one; Bullets end with a full stop where needed.
- **Models** (Settings → AI Tools, with measured costs): **Gemma 4 (default)**, Llama 3.1 8B, Mistral Small 3.1, Granite 4.0 micro. The list shows what one run costs on average for a note of about 300 words (the costs were measured on a 287-word sample, as Tidy up, Summarize and Bullet points together, divided by 3), and the info panel splits it per mode (an estimate). When no text is selected, the question before a run shows an estimate of the neurons the whole note will use. With text selected the run starts straight away and no estimate is shown first (the cost of a run is small; the usage card in Settings → AI Tools shows what was used). A detailed info panel lists models tested and removed. Other models get room to think and are asked not to; an empty answer says why. `REWRITE_MODEL` can set the model on the server.
- **Longest text**: 3,000 words by default (500–20,000, list + your own number, with the cost and a warning when very long). Long text is sent in pieces of ~1,200 words, cut at paragraph ends.
- Prompts: Summarize is short, keeps open questions open, does not copy; Tidy up is firm about keeping meaning; Bullets covers the whole text.

### AI usage today (the card at the top of Settings → AI Tools)

![The AI usage card in Settings](images/settings-ai.png)

Shows how much of today's free 10,000 neurons is used, read from Cloudflare's own figures, so you do not have to open the Cloudflare dashboard. It is **display-only**: one Refresh button and nothing else to tap.
- **Needs a one-time setup** (without it the card shows the setup steps, and nothing else in the app changes): a Cloudflare API token with only **Account Analytics: Read**, stored as the secret `CF_ANALYTICS_TOKEN`, and your account ID as `CF_ACCOUNT_ID`. The token is read-only and never leaves the Worker; the browser only receives the numbers.
- **What it shows**: a ring with the neurons left, "N of 10,000 used", the time until the allowance resets (**00:00 UTC**), one bar split into *Speech to text*, *Tidy up, Summarize, Bullet points* and *Other AI use* (by model, so it also counts anything else on the account), the last 7 UTC days as small bars with a dashed line at 10,000, and two plain lines: about how many more **words** of Tidy up (for the model you chose) and how many more **minutes** of speech to text. Those two lines are estimates, like the costs shown elsewhere.
- **A chip on the tab**: "AI 34%" next to *AI Tools*. It turns **amber from 80%**, and reads "AI 100%+" over the allowance.
- **Over 10,000** (which means a paid plan): the ring fills, the total used is shown, and the remaining count and the "more words / minutes" lines are not shown.
- **When Cloudflare is asked**: only when needed. Opening Settings or the tab every half minute shows the stored answer; the Worker goes to Cloudflare when nothing is stored yet, the UTC day changed, the app made an AI call (Transcribe, Voice typing, Tidy up, Summarize, Bullet points) since the last answer, or an answer taken right after a call needs a second look (Cloudflare's figures lag about a minute; the card says "Updating…"). **Refresh always asks Cloudflare** (a second press within 5 seconds reuses the answer). Use of the same Cloudflare account by other apps shows up on the next ask.
- **Errors** are written out (for example a token without the right permission) and the older figures from today stay on screen.
- **A day's details**: point at a bar of the last 7 days (mouse) to see that day's card above it: the date, how much of the free 10,000 was used, the **split by feature** and the **model**: its name sits next to the group (on a narrow screen under it) when one model did the work, and one indented line per model with its own neurons when several did (names as in the model list, Whisper for speech). A **click or tap keeps it open** (click the same day again, click elsewhere or press Esc to close; the arrow keys move between days). On a phone or a narrow window the card opens **under the bars** instead of floating over them, and the whole column is the tap target. A day without AI use says "No AI use". The details come from the same Cloudflare answer as the card (no extra request); a snapshot saved by an older version is replaced once, and a day it cannot split shows only its total.

---

## 11. Search

All of this works the same on desktop, phone and PWA.

### The search index
- A **browser index** (IndexedDB) of every note: title, ID, bookmarks, picture captions and text, plus sizes. Built lazily and **updated by reading only changed notes** (Settings → Index and Cache → Update now). Global search status shows "Searching everywhere: N notes and M bookmarks indexed".

### Search toggles (the same three everywhere)
| Toggle | Icon | What it does |
|---|---|---|
| **Match case** | Aa | Capitals matter. Off: capitals are ignored. |
| **Whole words** | ab with a bracket under | "account" no longer matches "accounting". Works with or without Each word. |
| **Each word** | a b in two boxes | The words may be anywhere in the note, in any order, instead of side by side. |

- **A typed phrase is searched as one exact phrase by default** (spaces match any whitespace, even across bold or italic text; **never across two paragraphs** in the note). All three toggles are **off by default**. There is no "match diacritics" option.
- **Tooltips** name each toggle on desktop; on touch the name **flashes for 1.5 seconds** when tapped. The "on" state is light blue.
- **Reset moments**: the global search closes; the note-list search box is emptied; the find bar closes. **Settings → Search → Search options**: *Reset after each search* (default) or *Remember on this device*. The choice is synced; the toggle values are device-only (cleared at logout).
- **Opening a note from a search** starts its find bar with the same toggles, so the highlights match what you searched.
- **Fallback**: when an exact phrase finds nothing but notes contain all the words, it says "No notes with this exact phrase (…on). N notes contain all the words. **Show them**".

### Find in this note

![Find in this note, with the current match in orange](images/find-in-note.png)

- `Alt+Shift+F` (configurable) or the toolbar button. A **floating box** over the note (no layout shift, one line that scrolls sideways, grows for many words) with the match count, **up/down** arrows (Enter / Shift+Enter), the three toggles and close; Esc closes and clears. Attachment captions are counted, highlighted and reachable, in document order. A fold opens when Find goes into it.
- **Colours**: matches **blue with an outline**, the current match **orange**; **yellow is reserved** for the Highlight you apply yourself.
- On a narrow portrait phone the bar takes a second row and the toggles show their names.

### Global search ("Search all notes")

![Global search with its filters and three toggles](images/global-search.png)

- `Alt+K` or its button. A dialog over everything: finds notes in every folder **and bookmarks**, shows folder path, badges and a bold excerpt; Enter opens a note (at the first match), Esc closes. A note opened from it jumps to the first match. Back returns.
- **Filters** (chips): **Where** (All folders / the current folder *"In 'Projects' and below"* = that folder **and all its subfolders**), **Found in** (Everything, Title, ID, Bookmarks, Captions, Text), **Has files**, **Changed** (Any time, Last day, Last 7 days, Last 30 days, Last year, or **Custom**: a number of days / weeks / months / years; a month counts as 30 days and a year as 365), **Bigger than** (sizes + **Custom** number with KB/MB), **★ Starred**, and **Clear filters**.
- **Recent searches** are listed with a Clear button. The ranking text is shown whole; the box is frosted in Midnight Glass.
- Toggles sit in the search row on wide screens and first in the chip row on a portrait phone. The same gap sits between the box and the chips as between the chip rows.

### Note-list search (the box above the list)
- Searches the folder you are in **and its subfolders** over title, ID, picture captions and body. The same toggles and filters, shown under the box only while text is typed (see section 12). The "no results, N notes contain all the words" fallback also applies here. Works in every collection (Favorites, Recently saved, All notes…).

### Command palette search and Settings search

![The command palette](images/palette.png)

- The command palette searches actions and jumps to notes (section 19). **Settings search** lists the matching settings from every tab at once. Each result shows its tab and the value it has now. Click one to open its tab, with that setting marked for a moment; a **Back to results** button returns to the list with the search text kept. Esc clears the search.

---

## 12. The note list and the folder pane

### Folder pane

![The folders menu](images/folder-menu.png)
*The hamburger button opens the menu: Folders, Favorites, Recently opened, Recently saved, All notes, Global Search, Quick Actions, Trash and Settings.*

![The folder details card](images/folder-hover-card.png)
*Resting the mouse on a folder shows its path, total size, the notes in the folder, each sub-folder with its notes and size, and the number of notes in all.*

- A **hamburger button** opens the flyout: Folders, Favorites, Recently opened, Recently saved, All notes, Trash, Settings and **Quick Actions** (opens the command palette; made for phone and PWA without a keyboard; *Reload the app* is a command there). The title shows what is selected. Outside Folders the tree is **auto-collapsed**; picking Folders again brings it back without touching your manual preference. The pane can be folded to a thin strip (remembered).
- Header: Refresh button, collapse button, search button.

### Collections
- **Favorites** (starred, every folder, with a count), **Recently saved** (newest first), **Recently opened** (in the order you opened, survives a reload, keeps the **10 newest** even if older than the day limit; the window is **14 days** by default), **All notes** (every note, A–Z with the folder shown).

### The list

![The note hover card](images/note-hover-card.png)
*Resting the mouse on a note card shows its folder, ID, size, dates and length.*

- The hover card shows the **ID** as a pill next to the size.
- The small browser tip with the full note name no longer shows on a note card: the hover card already shows the full name.

![The Note info panel](images/note-info.png)
*The (i) button next to a note's size opens the Note info panel: ID with a Copy button, length, size, dates, links to other notes and links from other notes.*

- **Cloud copy row (Check for changes)**: the Note info panel ends its dates with a **Cloud copy** row. It shows when this device last compared the note with the cloud (*Checked 12 min ago*, *Not checked yet*) and has a small **Check** button, styled like **Copy**. The same action is in the command palette (**Check for changes**) and in Quick Actions. Opening, saving and reloading a note also count as a check.

  What **Check** follows:
  - **The cloud's copy wins.** A newer note, and any picture whose size or time differs, is loaded at once. A picture replaced directly in your storage is found too, on every device.
  - **Only Display mode, and not while saving.** In Edit mode, or during a Save, the button is off and says why, so Check can never replace text you are typing.
  - **Only what changed is downloaded.** Pictures are compared by size and time; videos, audio, PDFs and other attachments follow the note's saved time, so a file replaced outside the app shows up after the note is saved once.
  - **Nothing is lost when the cloud is unreachable.** The note stays as it is (*You are offline*, *Cloud not reachable*).
  - Replacing a picture inside the app with another of the same file name counts as a change: saving moves the note's "last changed" time even when the text is identical.

  The row shows the result and goes back to *Checked …* after a few seconds: *Up to date · just now* when nothing is new, *Updated just now* when the note itself is newer, and *Picture updated* (or *3 pictures updated*) when the note is the same but saved pictures were replaced outside the app and loaded again.

![The Cloud copy row of the Note info panel in seven situations](images/note-info-check-for-changes.png)
*The Cloud copy row: normal, checking, a newer version loaded, already up to date, a picture replaced outside the app, a newer version with text you typed (kept), and offline.*

- Each **card**: title (two lines max, **full title on hover**), ID, date, folder and a snippet (can be hidden; plain text with markup removed). **Density**: Comfortable / Compact. Cards **keep their height** and the list scrolls when there are many; a long unbroken word does not stretch the pane.
- **Hover card** with details and a **Note info panel** (IDs, dates, sizes, path).
- **Header**: the selected name as a heading, the **note count**, the **folder size** (total of the folder and subfolders; hover card with details: the folder's name first (with a folder icon, long names wrap), then its full path, then the sizes and notes; click to count old notes), the collapse chevron. The whole list can be **folded** to a thin strip (remembered; a Layout setting too).
- **Folder sizes** come from the search index, so no storage call is needed.
- **Size bars use one colour pattern everywhere**: Settings → Storage, a folder's hover card and the Note info panel: **text = the theme's accent colour, files = amber**, with a Text / Files legend or rows under the bar.
- **Sort**: setting **Sort by** (Title, Last updated, Created, Size) and **Order** (A→Z / Z→A, newest / oldest first, largest / smallest first). **Largest first** is the "normal" order for Size.

### Quick sort button
- A button **right of the search box** in **All notes**, in a **folder** and in **Favorites**. **Recently saved** and **Recently opened** have none: they are ordered by time on purpose.
- The **icon shows what the list is sorted by**: a note with a bold title bar = Title, clock = Last updated, calendar = Created, stack = Size. The **arrow** is the direction (↓ the usual order, ↑ turned around). Hover it for the full words.
- It opens a menu with **Sort by** (four items, ✓ on the current) and **Order** (two items with the right wording), and **↺ Back to the Settings order** shown only when the screen differs from Settings.
- It changes the order **for this visit only** (all three lists share it) and never touches Settings. It closes on a tap outside or Esc.
- While you **search in a folder**, results are shown **best match first**, and the menu says so at the top. In All notes and Favorites the search keeps your order.

### The search area

![The Filters pill opened](images/search-filters.png)
*The Filters pill opened under the search box, with the three toggles on its right.*

- A **full-width search box**. While text is typed, **one row appears under it**: a **Filters** pill on the left (shows "Filters · N on" when N filters differ from default, counting *Where* too) and the **three toggles** on the right (pills, same look as the Filters button).
- The **Filters popup** opens anchored directly under the button at the full pane width, above the cards, and **stays open until you tap outside, press Esc, or tap the button again** (Esc closes the popup first and does not clear the search). It disappears when the box is emptied. The same layout on web UI and phone.
- This frees about 135 px above the list on a phone.
- **Look**: the note list's toggles and buttons are rounded pills; global search keeps squared boxes with rounded corners; the find bar's toggles look like its arrow and close buttons. (Each place matches the controls next to it.)

### Quick note creation
- **New Note** button (`+ New Note`); from a collection it asks for a folder first. The command palette has *New note…* and *New folder…* (they open the same dialogs).

---

## 13. Reading (Display mode) and Focus mode

- **Display mode** is the default view of a saved note (the formatting toolbar starts folded; the **Format** button opens it, and the tools can be used after you switch to Edit).
- **Reading width** (Settings → Opening Notes): *Same as editing* (default) / Narrow / Standard / Wide; applies **only in Display mode**.
- **Reading progress**: a thin line and a "**N min left**" label, each with its own switch (both on by default); shows **Finished** at the end.
- **Pick up where you left off**: when you return after being away (setting **1 / 5 / 10 / 30 min (default) / 1 h / 3 h / 1 day or custom**), a bar offers **Go there** or Dismiss. Modes: Ask (default) / Always go there / Off. Remembered in this browser only.
- **Focus mode**: `Ctrl+\` toggles, Esc leaves; hides everything but the note. A wider page than normal (own width setting, default Wide).
- **Table of contents**, **folded headings** and **sections** work in Display mode (view only).

---

## 14. PDF export

![The Export as PDF window](images/pdf-export.png)


- A **PDF button** opens a window **asking what to include** (everything off by default): ID, folder path, created, updated, exported date, file ID in the file name, page numbers. Applies to that export only. Settings → **PDF Export** holds the defaults; *Ask me each time* off exports at once.
- **Clean A4** through the print dialog: title, pictures in full, other files by name, the editor's own styles (fonts, sizes, spacing, cell alignment), **own page numbers** (printed in the page margin). The line under the title stays even with no details. **File name** is `ID_Title`.
- **Printing in Android** (a switch in the PDF window and in Settings → PDF Export, **off by default**): the Android print window has no switch to hide the browser's date and site address, which a browser prints only inside a page margin. With the switch on, the page margin is 0 and the paper margins are made inside the page (a table whose empty top and bottom rows repeat on every page), so the file has no date or address. The cost: **no page numbers in this mode**. With it off, the layout is exactly the normal one above.
- **Page numbers** have an info button (in Settings and in the window) explaining the Firefox print setting.

---

## 15. Trash

![The Trash view with Restore and Delete forever](images/trash.png)


- Deleting a note or folder moves it to `_Trash/` (names may get a time stamp if taken). **Trash asks first** (setting *Ask before moving to Trash*, default on); an **Undo toast** restores right away.
- **Trash view**: a tree of deleted items; a deleted note shows its text with only **Restore** and **Delete forever**; a deleted folder expands to its notes (readable), and Restore on the folder brings everything back. **Restore** returns an item to its original folder. **Delete forever** and **Empty trash** ask first. Leaving the Trash returns to the normal views.
- **Empty Trash in … days** (Settings → Trash; default **30 days**, Never, 7–365 days, or Custom to type any whole number of days (for example 3 or 4)): when the app is opened, the server deletes for good the notes and folders that have been in the Trash longer than that. The number of days is read from the saved settings on the server. Items without a recorded trashing date are never removed this way.

---

## 16. Offline, cache and PWA

- **Opened notes cache** (IndexedDB): a note opened before shows **at once** from the saved copy, then updates if the cloud copy changed; edits typed during the check are **never overwritten** (a notice offers Reload). If the cloud cannot be reached the saved copy still opens with a notice. Defaults: **opened notes kept 14 days, saved notes 7 days**. **Clear full cache** and **Clear image cache** (pictures only) in Settings.
- **PWA**: web app manifest, theme colour that follows the app theme, **Install app** button (also a palette command), icons (including maskable). The **service worker keeps the app files**, so the page itself loads without a connection; because signing in needs the server, an app started offline shows "Can't reach CloudNotes" with a Try again button. Notes opened earlier in the session stay available if the connection drops later. A new version offers **Reload**.
- **Pull-down does not reload the app.** **Reload the app** is a command in Quick Actions. **A reload comes back to the list and folder that were open** (a folder that is gone falls back to the top folder). This is remembered separately for each cloud storage.
- On a phone the app is mostly used as a PWA.

---

## 17. Phone, tablet and touch

<p>
  <img src="images/phone-list.png" alt="The note list on a phone" width="32%">
  <img src="images/phone-note.png" alt="A note on a phone" width="32%">
</p>


- **Compact portrait** is `max-width 680 px and portrait`. Touch screens (`pointer: coarse`) get **bigger tap targets (2.6 rem for toggles)**, **hold shows the hover hint**, tap opens, and no zoom-in on inputs.
- **Toolbar**: the formatting tools fold behind the **Format** button (a text-size icon, with the word "Format" where there is room; icon only on a phone), in Display mode and in Edit mode. Toolbar pop-ups become a **bottom sheet**. On a phone the tools start folded, the choice is for the note you are on only, and they fold away when the AI card opens.
- **Formatting toolbar, big screens**: the **Format** button (between Find and TOC) folds and opens the toolbar and lights up while it is open. **Display mode starts folded** (nothing to format there) and **Edit mode starts open**. Each mode remembers its last choice on this device and keeps it for every note, also after a reload; clearing the app's data on that device brings the defaults back. The table tools row still appears while the cursor is in a table.
- **Real visible height**, notch safe areas, and phones held sideways are handled. No main screen scrolls sideways at phone or tablet sizes.
- **Status bar**: phone portrait shows counts only (or the selection size while words are selected, no dates); a **tablet held in portrait** gets the same; landscape and desktop keep the full bar.
- **Notices** sit under the top bar on a narrow portrait screen; on desktop one row, on phones the buttons go under the text.

---

## 18. Themes, hints, tour and small helpers

<p>
  <img src="images/desktop-light.png" alt="Daylight Paper theme" width="48%">
  <img src="images/midnight-theme.png" alt="Midnight Glass theme" width="48%">
</p>


- **Themes**: Obsidian Slate, Midnight Glass (own shades for panes, subtle teal undertone, frosted dialogs), Daylight Paper. Every visual change is checked in all three, on desktop and phone.
- **Hover hints** use the app's own tooltip after a short wait (replace the browser's; also on disabled-button wrappers).
- **First-run tour**: shown once, steps with a spotlight; Esc or Skip ends it; replay from the command palette (*Take the tour*).
- **Empty states, loading skeletons, Undo toasts and a shortcuts sheet** (`?`).
- **Sidebar widths**, **list width** (Narrow/Standard/Wide), **density** are Layout settings. The **hamburger** button has its own accent chip. The top bar has Discard, the status pill, Save (the pill separates the buttons); Logout is a power icon with soft-red hover.
- **Logo**: flat indigo tile in the header; square icons for the tab and phone.
- **Settings reset**: each tab resets only its own settings ("Reset all to defaults" at the bottom of every tab except Cloud Storage and Security).

---

## 19. Command palette and shortcuts

### Command palette
`Ctrl/Cmd+K` (or Quick Actions). Type to run: New note…, New folder…, Install app, Search all notes, Find in this note, Switch Display/Edit, Voice typing, Insert collapsible section, Close/Open all sections, Check for changes, Table of contents, Focus mode, Show Favorites / Recently saved / Recently opened / All notes / Trash, Lock now, Reload the app, Take the tour, switch theme (also **Theme: Next**), **or a note title to jump to it**. Shortcuts are shown beside each command.

### Default shortcuts (all configurable in Settings → Shortcuts)
| Action | Default |
|---|---|
| Save note | Ctrl/Cmd+S |
| Focus mode | Ctrl/Cmd+\ |
| Switch Display / Edit | Ctrl/Cmd+Shift+L |
| Search all notes | Alt+K |
| Find in this note | Alt+Shift+F |
| Lock now (App Lock) | Alt+L |
| Open Settings | Ctrl/Cmd+Shift+S |
| Command palette | Ctrl/Cmd+K |
| Next theme (Obsidian → Midnight → Daylight → round again) | Shift+T |
| New note, Table of contents, Voice recorder, Voice typing | *(none by default)* |

- A shortcut needs **Ctrl/Cmd, Alt or Shift** (any mix; a plain key on its own is never allowed). A shortcut with **only Shift** (for example Shift+T) runs **only when you are not typing in a text field**: in Display mode, or with the focus on the list, so it never gets in the way of capitals and symbols in your notes. Function keys may stand alone. **Two actions never share a key**; keys the editor or browser already use (Ctrl+Z/Y/B/I/U/C/V/X/A/F/P/R/W/T/N/Q …) are **reserved**, and so is **Shift+/**, the built-in **`?`** key that opens the shortcuts sheet whenever you are not typing in a field (in Edit mode a `?` is just typed). Changing a shortcut makes the old key stop working. "Mod" = Ctrl on Windows/Linux, Cmd on a Mac.
- Editor keys: Ctrl+B/I/U, Ctrl+Shift+H (highlight), Ctrl+Z/Y.

---

## 20. Settings: every tab

![All the tabs of the Settings window](images/settings-tabs.png)

Settings has 18 tabs, shown in the order below. The search box at the top looks through every tab at once, and each tab has its own *Reset … to defaults*.

All settings are **synced** (stored on the server, so they follow you to every device) unless marked *device*. A damaged or unknown value falls back to its default **field by field**; settings made before they lived on the server are uploaded once.

### This device only
- Most tabs (Layout, Opening Notes, Editor, Appearance, Media, AI Tools, Shortcuts, Search, Index and Cache, PDF Export) have a switch at the top: **Changes apply to: All devices / This device only**.
- **All devices** (the default) saves the change on the server, so every device gets it. **This device only** saves it in this browser only and never sends it to the server. On this device it wins over the shared value.
- A setting that has its own value on this device is marked **This device only** with a **Use shared** link. In the All devices view it is marked **This device keeps its own**. *Reset … to defaults* in the This device only view clears this tab's device values.
- The bar with the switch stays fixed at the top of the window while a tab scrolls. The switch itself goes back to *All devices* when the page is reloaded.
- Device values stay until the browser's site data is cleared. They survive logging out.
- Embedded, Templates, Trash, Storage, Cloud Storage, Security and PWA have no switch: they are always shared. Logs has no switch either: it belongs to this browser alone.

### Layout
| Setting | Choices | Default |
|---|---|---|
| Folders pane width | Narrow, Standard, Wide | Standard |
| Note list width | Narrow, Standard, Wide | Standard |
| Page width (the writing area) | Compact, Comfortable, Wide, Full width | Comfortable |
| Focus mode width (when only the note is shown) | Compact, Comfortable, Wide, Full width | Wide |
| Hide the note list | On / Off (folds it into a thin strip) | Off |
| Hide the folders pane | On / Off (folds it into a thin strip) | Off |
| Sort notes by | Title, Last updated, Created, Size | Title |
| Order | A to Z or Z to A (for Size: largest first or smallest first; for dates: newest or oldest first) | A to Z |
| Note list density | Comfortable, Compact | Comfortable |
| Show a text preview on note cards | On / Off | On |
| Show note IDs on note cards | On / Off | On |

### Opening Notes
| Setting | Choices | Default |
|---|---|---|
| Open saved notes in | Display mode (read-only), Edit mode | Display mode |
| Remember folded headings and closed sections | On / Off (kept in this browser only) | On |
| Reading width (Display mode only) | Same as Page width, Narrow, Comfortable, Wide | Same as Page width |
| When I open a note I was in before | Ask me (a bar with a *Go there* button), Always go there, Off | Ask me |
| Only offer it if I was away for more than | A number of minutes, hours or days | 30 minutes |

### Editor
| Setting | Choices | Default |
|---|---|---|
| Text font | Carlito, Tinos, Handlee, JetBrains Mono, Kalam, Patrick Hand, the device's own font | Carlito |
| Text size | 12, 13, 14, 15, 16, 17, 18, 20, 22 px, or Custom (any whole number from 6 to 96 px) | 16 px |
| Line spacing | Single (1.0), Compact (1.25), Normal (1.5), Relaxed (1.8), Custom | Normal (1.5) |
| Spell checking | On / Off (the browser's spell checker) | On |
| Sections inside sections | 1 to 10 levels | 5 levels |
| Formatting toolbar | Multiple lines (wrap), Single line (scrollable) | Multiple lines |
| Autosave | Off, after 30 seconds, 1, 2 or 5 minutes | Off |
| Picture captions | Left, Center, Right | Center |

### Appearance
| Setting | Choices | Default |
|---|---|---|
| Show the status bar (word count, selection size and dates) | On / Off | On |
| Open the Backlinks panel by default | On / Off | On |
| Reading progress line (Display mode, long notes) | On / Off | On |
| Reading time left (Display mode, long notes) | On / Off | On |
| Softer text (Obsidian and Midnight themes) | On / Off | Off |

### Media
| Setting | Choices | Default |
|---|---|---|
| Biggest file stored as one piece | 25, 50, 75, 95 MB or your own number | 95 MB |
| Pictures in notes | One-line chip, Full picture | Full picture |
| Voice recording quality | Voice – compact, Voice – standard, Meeting / lecture, Music / high quality, Raw / best | Voice – standard |
| Keep a copy while recording | On / Off (a recording that was not stopped is offered back) | Off |
| Files over the limit above | Ask me each time, Always split into parts, Never accept them | Ask me each time |
| Size of one part | 5, 10, 25, 50, 90 MB or your own number | 50 MB |
| Biggest note (text only) | 1 to 25 MB; pictures and files are not counted | 10 MB |

See section 8 for what the limits mean.

### Embedded
| Setting | Choices | Default |
|---|---|---|
| Allowed sites for embeds | A list. Add `vimeo.com`, a full link or `*.host`; unusable entries are refused; removing a site takes effect after a reload | `youtube.com` |

### AI Tools
| Setting | Choices | Default |
|---|---|---|
| Tidy up and Summarize: AI model | A list of models, with the estimated cost of each | Gemma 4 |
| Tidy up and Summarize: longest text | 500 to 20,000 words | 3,000 words |
| Voice typing: longest take | 1 to 30 minutes | 5 minutes |

The tab also shows the *AI usage today* card (needs `CF_ANALYTICS_TOKEN` and `CF_ACCOUNT_ID`, see section 10).

### Shortcuts
Every keyboard shortcut can be changed here, and the fixed editor keys are listed. See section 19.

### Templates
| Setting | Choices | Default |
|---|---|---|
| Offer templates on a new note | On / Off (the *Start with* chips; your templates are kept) | On |
| Your templates | Add, edit, duplicate, reorder and delete templates; *Reset Templates to defaults* | Blank, Meeting, Daily note, Checklist |

### Storage
No settings. It shows how much space the notes use (text and files), the biggest folders and the biggest notes, and has **Count uncounted notes**.

### Search
| Setting | Choices | Default |
|---|---|---|
| Case, Whole and Each toggles | Reset after each search, Remember on this device | Reset after each search |

### Index and Cache
| Setting | Choices | Default |
|---|---|---|
| Recently opened / saved lists | A number of days (the 10 newest notes always stay) | 14 days |
| Keep notes I opened for | A number of days, counted from the last time you opened the note | 14 days |
| Keep notes I saved for | A number of days, counted from the last time the note was saved | 7 days |
| Size limit of the saved copies (notes and pictures) | A number of MB; the oldest notes go first | 300 MB |
| Largest picture to keep | 1 to 100 MB (a picture over this is shown from the cloud each time and not saved; never more than half of the size limit above; the ⓘ shows the real value for your size limit) | 25 MB |

The tab also shows the search index status with **Update now**, and has **Clear full cache** and **Clear image cache**.

### PDF Export
| Setting | Choices | Default |
|---|---|---|
| Ask me each time (show the export window) | On / Off | On |
| Note ID under the title | On / Off | Off |
| Folder full path under the title | On / Off | Off |
| Created time under the title | On / Off | Off |
| Last updated time under the title | On / Off | Off |
| Export time under the title | On / Off | Off |
| Start the file name with the note ID | On / Off | Off |
| Page numbers (Chrome and Edge; Firefox needs its own setting, explained in the app) | On / Off | On |
| Printing in Android | On / Off | Off |

### Trash
| Setting | Choices | Default |
|---|---|---|
| Ask before moving a note to the Trash | On / Off | On |
| Empty Trash in | A number of days (1 to 3650) | 30 days |

### Cloud Storage
| Setting | Choices | Default |
|---|---|---|
| Active profile | Your WebDAV profiles: add, delete and test; edit the name, password and display name of the top folder (the address, user and Notes Base Folder are fixed once a profile exists; see section 3) | The profile you added first |
| Note IDs | The prefix of new note IDs | `NT-` |
| Bookmark IDs | The prefix of new bookmark IDs | `BM-` |

### Security

![The Security tab in Settings](images/settings-security.png)

| Setting | Choices | Default |
|---|---|---|
| Change App Password | The current password and a new one; other sessions end | The `MASTER_PASSWORD` |
| Two-Factor Authentication (TOTP) | Set up an authenticator app; 8 one-time recovery codes are shown once | Off |
| Session length | 1 to 90 days (asks for the app password) | 7 days |
| App Lock | A PIN of 4 to 8 digits, and the idle time after which it locks (section 2) | Off |

### PWA
A button to install CloudNotes as an app, and a note on what to do when the browser does not offer it (see section 16). No settings.

### Logs
A list of what the app did in this browser, to find out what happened when something goes wrong (for example a save that fails).

![The Logs tab: Record a log, the level, and a log with a failed save in red](images/settings-logs.png)

- **Off by default.** Turn on **Record a log** when you need it. While it is off nothing is recorded and it costs nothing.
- It stays on until you **log out**: logging out turns it off and empties the list. Reloading the page keeps the lines. Closing the browser tab (or the installed app) empties the list but leaves logging on.
- Every line has the **time** (to the millisecond), the **level**, where it came from (**app**, **server** or **cloud**) and the details, for example `PUT /api/notes/NT-1001 → 200 · 340 ms`. The oldest line is at the top and the newest at the bottom, as in **Copy all**. The list follows the newest line while you are at the bottom, and stays where it is when you scroll up.
- The **Show** list picks a level, and the hint under it says what that level lists. You see the chosen level and everything more serious: **Error** (failed saves, requests with no answer, failed cloud requests, an error in the page itself), **Warning** (a slow answer, a refused request, the network going away), **Info** (a note opened, saved, created, moved or trashed, folders, uploads, cloud storage changes, settings saved, the page opening) and **Debug** (everything else: every request to the server with how long the server itself spent on it, pictures and files the page loads and whether they came from the browser's own cache, copies saved in this browser, the page being hidden).
- On **Debug** the server also reports its own requests to your cloud storage (for example `PUT Notes/.cloudnotes.json → 201 · 340 ms`), each at the time it began, so you can see which step of a save or upload was slow or failed. A cloud request that gets no answer always says which request it was, in the error message itself, even with logging off.
- **How to read a line.** Each line is: time · level · place · what happened, and under it (in grey) the details.

  | Place | What it is | Example |
  |---|---|---|
  | **app** | CloudNotes in your browser: what the page itself did or noticed. | An error in the page, the network going away, a copy saved in this browser, a call that got no answer at all. |
  | **server** | The CloudNotes server (the Cloudflare Worker, or the Docker app). It answers what the page asks. | `Note saved`, with `PUT /api/notes/NT-1001 → 200 · 340 ms` underneath. |
  | **cloud** | Your WebDAV cloud storage (Koofr, FileJump…). The server talks to it, and a cloud line is one request it made. | `PUT NT-1001_Test.note/NT-1001.md`, with `→ 201 · 237 ms` underneath. |

  In the details: the first word is what was asked (**GET** read, **PUT** write, **PROPFIND** list a folder, **MKCOL** create a folder, **DELETE**, **MOVE**); the number after the arrow is the answer (**200, 201, 204, 207** all mean it worked; **404** not found, which is normal for a file that does not exist yet; **409** conflict; **other 4xx** refused; **5xx** failed; **no answer** means nothing came back, and the reason is in brackets); then the time in **ms** (1000 ms is one second). A Debug line can end with where the server spent its time, for example `server 120 ms: cloud 101 ms in 1 call, kv 5 ms in 2 calls`: of the whole wait, the server itself worked 120 ms, 101 ms of that waiting for your cloud, and `kv` is the server's own small store (settings, sign-in). The rest of the wait is the way to the server and back.
- **Copy all** copies the shown lines as text (to send to someone, for example). **Clear** empties the list but leaves logging on.
- The log is kept in this browser only (in the tab's session storage) and never sent anywhere. It holds names of notes, folders and files and the paths of cloud requests, never the text of a note, a password or a sign-in.

### Device-only values (not synced)
Values you set under *This device only* (`cn-device-settings`), search toggle values (`cn-search-opts`), fold state, player speed, the resume point, tour seen, theme, cache contents, the in-progress recording copy.

---

## 21. Setup, configuration and where everything is stored

### Setup
There are three ways; the README has each one step by step.

#### Way 1: in the browser, no terminal (Cloudflare)

1. **Copy the repository to your own GitHub account.** Open the repository page and press **Fork**. Cloudflare will build from your copy.
2. **Create the storage for settings.** In the Cloudflare dashboard open **Storage & databases → Workers KV**, press **Create a KV namespace** and give it any name (for example `cloudnotes`). Copy its **ID** from the list and keep it handy.
3. **Put the ID into your copy.** In your fork on GitHub open `wrangler.jsonc`, press the pencil (edit) button, replace the placeholder `id` value (`REPLACE_WITH_YOUR_KV_NAMESPACE_ID`) **in both places** (`kv_namespaces` and `previews`) with your ID, and commit the change. A domain is optional; step 6 shows how to add one.
4. **Create the Worker from your copy.** In the dashboard open **Compute → Workers & Pages**, press **Create application → From Git repository**, connect GitHub, and pick your fork. Keep the name `cloudnotes` (it has to match `name` in `wrangler.jsonc`). The build runs `npm run build` by itself through `wrangler.jsonc`, and the deploy command is `npx wrangler deploy`. Cloudflare builds and deploys the app, and does it again on every push to the production branch (shown under Settings → Builds; normally `main`).
5. **Add the two secrets.** Open the new Worker, then its **Settings** tab. Under **Runtime variables and secrets** press **Add variable** and add `MASTER_PASSWORD` (the password you will sign in with) and `SESSION_SECRET` (32 or more random letters and digits; a password manager's generator is a good way to make it), both with the type **Secret**. Save and deploy.
6. **Find your address.** Open the Worker's **Domains** tab. It lists the free `workers.dev` address, which looks like `https://cloudnotes.<your-subdomain>.workers.dev` (Cloudflare gives your account that subdomain the first time you open Workers & Pages). A new `workers.dev` address can take a minute or two to answer the first time. If you also want your own domain (optional), press **Add Domain** under *Custom Domains and Routes* and pick a hostname on a domain in your Cloudflare account. This is done in the dashboard only; nothing needs to change in `wrangler.jsonc`.
7. **Open your address,** sign in with `MASTER_PASSWORD`, and add your WebDAV storage under **Settings → Cloud Storage**.

The Workers AI binding `AI` is already declared in `wrangler.jsonc`, so Transcribe, Voice typing and Tidy up need nothing more. After the first deploy, the Worker's **Settings → Bindings** lists `CLOUDNOTES_KV` and `AI` (both come from `wrangler.jsonc`). The menu names in the Cloudflare dashboard change from time to time; look for the same words if one has moved.

#### Way 2: with a terminal (Cloudflare)

`npm install`, `npx wrangler kv namespace create CLOUDNOTES_KV`, put the ID into `wrangler.jsonc`, `npx wrangler deploy`, then `npx wrangler secret put MASTER_PASSWORD` and `npx wrangler secret put SESSION_SECRET`. For local development the secrets go in `.dev.vars` (git-ignored). Never commit secrets.

#### Way 3: Docker on your own server

See `docs/DOCKER.md`.

#### What Ways 1 and 2 have in common

Both Cloudflare ways declare the bindings in `wrangler.jsonc`: the KV namespace `CLOUDNOTES_KV` and the Workers AI binding `AI`. The `previews` block repeats them, because preview builds do not inherit bindings and a preview shares the same KV, so it sees the real notes and settings. Optional settings and variables are in the tables below.

The page itself is sent by the Worker (so the sites allowed for embeds can be added to its security rules); all other files are served as static assets with the fixed rules in `public/_headers`. A test keeps the two sets of rules in step.

### Code layout
`src/client` (the app), `src/server` (the Worker: sign-in, App Lock, TOTP, the notes in small modules (names, frontmatter, ids, folders, notes, media, links, trash) and the storage adapter), `src/shared` (code used by both sides: search, settings, links, bookmarks, AI limits…), `tests`, `public` (icons, manifest, service worker, security headers).

### Development checks
```
npm run typecheck                        # client, Worker and Docker configs
node scripts/run-tests.mjs               # unit and app tests
npx vite build
node scripts/run-browser-check.mjs       # real-browser check, about 10 minutes
```

### Variables and bindings (Cloudflare)
| Name | Kind | Purpose | Where it lives |
|---|---|---|---|
| `CLOUDNOTES_KV` | KV binding | Settings, sessions, password hash, 2FA, App Lock, WebDAV profiles (below). The namespace ID in `wrangler.jsonc` is an identifier, not a secret: it is useless without access to your Cloudflare account. | `wrangler.jsonc` |
| `AI` | Workers AI binding | Transcribe (Whisper), Voice typing, Tidy up / Summarize / Bullet points. Optional: without it those buttons say they are not set up. | `wrangler.jsonc` |
| `ASSETS` | Static assets binding | Serves the built app from `dist`. | `wrangler.jsonc` |
| `MASTER_PASSWORD` | **Secret** | The app password on first run. Once you change the password in the app, a hash is stored in KV (`auth_password`) and **only that password works**; `MASTER_PASSWORD` is used again only while that key does not exist (see "Locked out?" below). | Cloudflare secret (`.dev.vars` locally) |
| `SESSION_SECRET` | **Secret** (32+ chars) | Signs the session cookie and is the base for the keys that encrypt the WebDAV credentials and the 2FA data. **Changing it makes stored WebDAV profiles and 2FA data unreadable** (the error message names the KV keys to delete). | Cloudflare secret |
| `CF_ANALYTICS_TOKEN` | **Secret**, optional | A Cloudflare API token with only the permission *Account → Account Analytics → Read*. Used for the *AI usage today* card. Without it the card shows the setup steps. | Cloudflare secret (`npx wrangler secret put CF_ANALYTICS_TOKEN`) |
| `CF_ACCOUNT_ID` | Secret (recommended) or variable, optional | Your Cloudflare account ID (32 letters and digits, shown on the Workers & Pages overview page). Not sensitive by itself; it is only useful together with the token. Saving it as a **secret** is the easiest choice, because a plain variable that is set only in the dashboard can be removed by the next deploy from the config file, while secrets stay. | Cloudflare secret (`npx wrangler secret put CF_ACCOUNT_ID`), or `vars` in `wrangler.jsonc` |
| `MEDIA_MAX_REQUEST_MB` | Plain variable, optional | Largest single upload request in MB. Default 95 (the Workers free-plan limit). | `wrangler.jsonc` `vars` or the dashboard |
| `MEDIA_MAX_PARTS` | Plain variable, optional | Most parts of one split file. Default 32 (the free plan allows 50 storage calls per request). | same |
| `REWRITE_MODEL` | Plain variable, optional | Overrides the Workers AI text model used for Tidy up / Summarize. | same |

### Finding out why it feels slow
Every signed-in API answer carries a `Server-Timing` header, for example `kv;dur=12;desc="3 calls", storage;dur=840;desc="5 calls", total;dur=910` (in the browser's Network tab: click a request, then **Timings**). It says how long the Worker spent waiting for KV (settings, sessions), for your cloud storage (until its first bytes arrive), and in all. It holds durations and call counts only: no names, paths or content. `kv` and `storage` add up every call, so with calls running together they can be more than `total`.

### What is kept in KV (`CLOUDNOTES_KV`)
| Key | Holds | Notes |
|---|---|---|
| `settings` | Your synced settings (`{version, settings}`) | Validated field by field when read |
| `recent_opened` | The list of recently opened notes | Shared by all your devices |
| `auth_password` | Hash of the app password (salted) | Set when you change the password in the app |
| `session:<id>` | One signed-in session (created, expiry, sliding window, locked flag) | Expires by itself |
| `session_days` | Session length in days (1–90) | |
| `fail:<ip>` | Failed sign-in counter for an address | 5 failures lock it for 15 minutes |
| `totp`, `totp_pending`, `recovery_codes` | 2FA secret (encrypted), a half-finished setup, hashed one-time recovery codes | |
| `applock_pin`, `applock_cfg`, `applock_state` | App Lock PIN hash, limits, failure counter and cooldown | Never in the synced settings, never on the cloud storage |
| `ai_usage`, `ai_last_call` | The last answer for the AI usage card, and when the app last used Workers AI (so the card knows when its figures may be old) | Safe to delete; they are rebuilt |
| `webdav_profiles` | Your cloud storage profiles and which is active | **Encrypted** with a key derived from `SESSION_SECRET` |

### Locked out? How to get back in
Everything below is done in **your own Cloudflare account**, so only you can do it. To delete a KV key: Cloudflare dashboard → Storage & databases → KV → your namespace → View → delete the key; or `npx wrangler kv key delete <key> --binding CLOUDNOTES_KV --remote`. Deleting a key never touches your notes (those are in your cloud storage).

| Situation | What to do |
|---|---|
| **Forgot the app password** (you had changed it in Settings → Security) | Delete the KV key **`auth_password`**. The app then accepts the **`MASTER_PASSWORD`** secret again. Sign in with it and set a new password (12–256 characters) in Settings → Security. |
| **Forgot `MASTER_PASSWORD` too** | Set a new one: `npx wrangler secret put MASTER_PASSWORD` (or Cloudflare dashboard → your Worker → Settings → Variables and Secrets), and delete `auth_password` as above. |
| **Lost the authenticator and the recovery codes** (2FA on) | Delete the KV keys **`totp`** and **`recovery_codes`**. 2FA is then off and the password alone signs you in; turn 2FA on again in Settings → Security and save the new recovery codes. A recovery code works once, in place of the 6-digit code. |
| **Forgot the App Lock PIN** | On the lock screen use **Forgot PIN**: it asks for the app password (and the 2FA code when 2FA is on), unlocks in place and lets you set a new PIN. If you cannot sign in at all, fix sign-in first as above. |
| **PIN attempts used up (cooldown)** | Wait for the countdown, or delete the KV key **`applock_state`** to clear the failure counter. |
| **Sign-in blocked after 5 wrong passwords** | It frees itself after 15 minutes. To clear it at once, delete the KV key **`fail:<your address>`**. |
| **Sign out every device** | Change the password in Settings → Security (all other sessions end), or delete the `session:*` keys. |
| **`SESSION_SECRET` lost or changed** | Everything signed with it stops working: you are signed out, and the encrypted data cannot be read. Delete **`webdav_profiles`** (then add your cloud storage again), **`totp`** and **`recovery_codes`** (2FA is reset); the App Lock PIN record becomes unreadable and is treated as not set, so set a new PIN if you use App Lock. Your settings, notes and passwords are unaffected, because the password hash does not depend on it. |
| **Everything unreadable / start fresh** | Delete all keys in the KV namespace, set the two secrets again and sign in with `MASTER_PASSWORD`. Your notes stay safe in your cloud storage; add the storage again under Cloud Storage and they appear. |

Tip: keep `MASTER_PASSWORD` and `SESSION_SECRET` in your password manager: they are the keys to recovery, and Cloudflare does not show secret values again after they are saved.

### What is kept in your cloud storage (inside the Notes Base Folder)
Your notes and their `media/` files, `_Trash/`, and three small files described below: `.cloudnotes.json`, `.cloudnotes.bookmarks.json` and `.cloudnotes-links.json`. Nothing else; no settings, no secrets.

### The three small files
They are plain JSON files kept next to the notes, so the data stays portable. The app maintains them. They are edited by hand only in the cases described below; the file must stay valid JSON, and no note should be saved while it is edited.

| File | Holds | Notes |
|---|---|---|
| `.cloudnotes.json` | `idPrefix` (default `NT-`) and `nextNumber` | `nextNumber` is the number the **next new note will get**; it is not a number already used. With `"nextNumber": 1021` the next note is `NT-1021` and the last number handed out is 1020. A failed save can skip a number. A new workspace starts at one more than the highest number found, with a floor of 1000, so the first note is `NT-1001`. |
| `.cloudnotes.bookmarks.json` | `idPrefix` (default `BM-`) and `nextNumber` | Works the same way for bookmarks. The first bookmark is `BM-1000`. |
| `.cloudnotes-links.json` | The backlinks index: for each note ID, the IDs of the notes it links to | Feeds the Backlinks panel and "Links from this note". It holds IDs only. A note's entry is updated whenever that note is saved, and a rescan adds notes that are missing. Entries of deleted notes can remain and do no harm. Entries are not meant to be edited by hand; to rebuild the index, delete the file and save the notes concerned again. |

### Resetting the note counter
Used when test notes have been removed and numbering should start again.
1. Delete the unwanted notes and empty `_Trash/`. A deleted note keeps its ID until it is removed from the trash.
2. Find the highest ID still in use: folders named like `NT-1005_Title.note`, in every folder and in `_Trash/`.
3. Set `nextNumber` in `.cloudnotes.json` to that number plus 1 (1001 when no notes are left).

`nextNumber` must never be set to a number an existing note already has. The app does not check this: two notes would share an ID, and links such as `>>>NT-1001` would point to the wrong note. The file is read each time a note is created, so no restart is needed.

### Changing a note's ID by hand
A note's ID is taken from the name of its folder, and the other places have to agree with it. Three things change, all to the same new ID (a letter prefix, a dash and digits, not used by any other note, including one in the trash):
1. The folder name: `NT-1001_My title.note` becomes `NT-2000_My title.note`.
2. The file inside it: `NT-1001.md` becomes `NT-2000.md`. A file that does not match its folder does not open.
3. The `id:` line in the header of that file. It is kept for consistency and is not used to find the note.

Afterwards:
- Links to the old ID (`>>>NT-1001`, `note:NT-1001`, `note:NT-1001#BM-1000`) point nowhere and have to be edited in the notes that contain them.
- `nextNumber` has to be raised above the new number if the new number is higher.
- Each device keeps cached copies and a search index by ID: signing out and in, or clearing the cache in Settings → Index and Cache, makes them forget the old ID.
- The `media` folder moves with the note and needs no change.

A copy of the note folder should be made first. A note that many others link to is better left with its ID.

### What is kept in the browser (this device only)
Cookie `__Host-cn_session` (HttpOnly, Secure, SameSite=Lax) holds the signed session id.

| Key (localStorage) | Holds |
|---|---|
| `cn-settings` | A local copy of the settings, used before the server answers |
| `cn-theme` | The chosen theme |
| `cn-tour` | The first-run tour has been seen |
| `cn-last-place` | The view and folder to come back to after a reload |
| `cn-note-memory` | Per note: folded headings, closed sections and code blocks, where you were reading and when you left (trimmed by age and size; wiped on sign-out) |
| `cn-recent-searches` | The last 8 searches typed here |
| `cn-search-opts` | The Match case / Whole words / Each word toggles (when "remember" is chosen) |
| `cn-media-speed` | The player speed |
| `cn-transcribe-lang` | The language chosen for Transcribe and Voice typing |
| `cn-rec-mic` | The microphone chosen last |
| `cn-transcripts-ready` | Finished transcriptions waiting for their notice |
| `cn-no-sw` | Developer switch: do not register the service worker |

| Store | Holds |
|---|---|
| IndexedDB `cloudnotes-cache` | Opened and saved notes, and shown pictures (saved copy; size limit in Settings) |
| IndexedDB `cloudnotes-index` | The search index |
| IndexedDB `cloudnotes-rec` | A copy of a recording in progress (when "Keep a copy while recording" is on) |
| Cache Storage `cn-shell-<build>`, `cn-files-<build>` | The app files kept by the service worker |

Signing out wipes what belongs to your notes in this browser: the search index, note memory, recent searches, search toggles, and the saved note and picture copies.

---

## 22. Limits: what you can change and what is fixed

Some limits are Settings you can change (part A). The rest are built into the app (part B) and are listed here so nothing is a surprise. A few limits come from outside the app (part C).

### A. Limits you can change in Settings
A number you type is checked: a value outside the range is refused and the old value stays. Ranges are inclusive.

| Where | Setting | Allowed | Default |
|---|---|---|---|
| Media | Biggest note (text only) | 1 to 25 MB (about 4.2 million words at 25 MB; pictures and files are not counted) | 10 MB |
| Media | Biggest file stored as one piece | 25, 50, 75, 95 MB or your own number; never more than the server accepts in one request (95 MB on Cloudflare) | 95 MB |
| Media | Size of one part (bigger files are split) | 5, 10, 25, 50, 90 MB or your own number; never bigger than the one-piece limit | 50 MB |
| Media | Largest file overall | Part size times 32 parts (50 MB parts give 1.6 GB); a server of your own can raise the 32 | 1.6 GB |
| AI Tools | Tidy up and Summarize: longest text | 500 to 20,000 words | 3,000 words |
| AI Tools | Voice typing: longest take | 1 to 30 minutes | 5 minutes |
| Index and Cache | Recently opened / saved lists | 1 to 365 days (the 10 newest notes always stay) | 14 days |
| Index and Cache | Keep notes I opened for | 1 to 365 days | 14 days |
| Index and Cache | Keep notes I saved for | 1 to 365 days | 7 days |
| Index and Cache | Size limit of the saved copies | 1 to 999,999 MB | 300 MB |
| Index and Cache | Largest picture to keep | 1 to 100 MB, and never more than half of the size limit | 25 MB |
| Trash | Empty Trash in | 1 to 3650 days | 30 days |
| Security | Session length | 1 to 90 days | 7 days |
| Security | App Lock PIN | 4 to 8 digits | none |
| Security | App Lock: wrong tries before the wait | 3 to 10 | 5 |
| Security | App Lock: wait after too many tries | 30 s, 1, 5, 15 or 30 min; it can grow each time | 1 min |
| Security | App Lock: lock after idle | 1, 2, 5, 10, 15 minutes or Off | Off |
| Security | App Lock: lock after the tab was hidden | 1, 2, 5, 10, 15, 30 minutes or Off | Off |
| Opening Notes | Save by itself after | Off, 30 s, 1, 2 or 5 min without typing | Off |
| Embedded | Allowed sites for embeds | up to 50 sites | `youtube.com` |
| Embedded | A box's height / width (set on the embed) | height 150 to 2000 px, width 200 to 3000 px (or the preset sizes) | Medium |
| Templates | Your templates | up to 20, each up to 20,000 characters | 4 |
| Editor | Text size | 12, 13, 14, 15, 16, 17, 18, 20, 22 px, or Custom: a whole number from 6 to 96 px | 16 px |
| Editor | Folding sections: nest up to | 1 to 10 levels | 5 |
| Cloud Storage | Note ID prefix (NT) | 1 to 10 letters or digits, starting with a letter, then "-" (at most 11 characters, for example NT-) | NT- |
| Cloud Storage | Bookmark ID prefix (BM) | The same rule as the note prefix | BM- |
| Cloud Storage | Connection name | up to 60 characters | none |
| Cloud Storage | Connection user name | up to 256 characters, no ":" | none |
| Cloud Storage | Connection password | up to 512 characters | none |
| Cloud Storage | Display name of the top folder | up to 40 characters, one line, no "/" or "\" | the folder's own name |
| Cloud Storage | Notes Base Folder path | up to 20 levels deep, each name up to 255 characters, no control characters | Notes |
| Security | New app password | 12 to 256 characters | none |

### B. Limits built into the app (cannot be changed)

**Pictures and the cache**
- A picture is saved in this browser only if it is within *Largest picture to keep* and within half of the size limit. Audio, video, PDFs and other files are never saved there.
- The browser keeps a media file for 1 hour by its address. The address carries the note's saved time, so a replaced file is not served from that copy after the note was saved.
- The app remembers which headings you folded and which sections you closed for the last 300 notes (this browser only).

**Notes and names**
- A note title is at most 200 characters, a folder name at most 100, and a file name is cut at about 80.
- A template title is at most 120 characters and a template name at most 40.
- A file name for a picture, audio or file is at most 120 characters; a longer one is cut to about 110 before it is stored.
- A bookmark name is at most 80 characters, a callout title at most 80, an embed caption at most 200, a recording's name at most 120.
- The text of a link is at most 200 characters and its web address at most 2,000.
- Note numbers start at 1001 and only go up; the number is never reused, even after a note is deleted.
- When the search index or the link index is brought up to date, one request covers at most 20 folders or 12 notes; the app sends bigger jobs in several requests by itself.
- A save removes at most 500 deleted files at once.

**Search and lists**
- Only the first 1,000,000 characters of a note go into the search index. A longer note is marked as cut, and text after that point cannot be found by search.
- The search index reads 12 notes at a time and checks the 20 oldest saved records again at every update.
- Search everywhere shows the first 50 results.
- The note chooser in the Link tool lists 100 notes (type to narrow the rest), and the quick suggestions while typing a link show 8.
- Recent searches keep 8 entries. Recently opened / saved keeps 30 entries.
- The folder list reads the details of the first 40 notes of a folder in one request; this keeps a request under the free plan's limit for calls to your storage.

**Editor**
- A code block longer than 30,000 characters is not colour-coded, so typing stays fast.
- In a very long note the Markdown is produced 300 ms after you stop typing, not on every key.
- Comparing two versions stops at about 6 million comparisons, which only matters for two huge notes.
- Playback speed goes from 0.25 to 4 times.

**Voice and AI**
- A recording to transcribe can be at most 60 minutes. It is cut into pieces of about 50 seconds (each at most 4 MB) at the quietest moments.
- Workers AI has a free allowance of 10,000 neurons a day, and Whisper about 214 minutes a day; both are shared by the AI features (section 10).
- Tidy up sends the text to the model in pieces of about 1,200 words.
- A text sent to Tidy up, Summarize or Bullet points can be at most 1,000,000 characters on the way in; the word limit in Settings → AI Tools applies as well.

**Sign-in**
- Five wrong passwords lock sign-in for 15 minutes. A changed password must be 12 to 256 characters. A sign-in code step (two-factor challenge) is valid for 5 minutes.
- The password box at sign-in accepts up to 1,024 characters (a longer one is refused at once). A sign-in is never longer than 90 days in total, whatever the Session length setting says.
- The App Lock wait after too many wrong PINs can grow each time, but never beyond 24 hours.

### C. Limits that come from outside the app
- **Cloudflare free plan**: one request carries up to about 100 MB (the app uses 95), and a Worker makes at most 50 calls to your storage per request. These are why the defaults above are what they are.
- **Your cloud storage** (WebDAV): file times are reported to the second, so two replacements of the same file within one second can look the same. Some servers limit file size or path length.
- **Your browser**: the saved copies use the browser's own storage, which the browser can clear when the device is short of space.
