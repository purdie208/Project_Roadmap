# Roadmap

A personal, offline roadmap for Windows. Use it to jot down ideas and features for your projects and follow them from idea to done.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/board-dark.png">
  <img alt="Board view with cards grouped by status" src="docs/screenshots/board-light.png">
</picture>

## Screenshots

**Item editor:** status, priority, color, deadline and reminder, tags, notes, checklist and attached images.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/editor-dark.png">
  <img alt="Item editor panel" src="docs/screenshots/editor-light.png">
</picture>

**Calendar:** drag items to another day to change their deadline.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/calendar-dark.png">
  <img alt="Calendar view" src="docs/screenshots/calendar-light.png">
</picture>

**Upcoming:** deadlines across every project, grouped by when they're due.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/upcoming-dark.png">
  <img alt="Upcoming deadlines view" src="docs/screenshots/upcoming-light.png">
</picture>

## Run it

```powershell
npm install
npm start
```

If `npm install` blocks Electron's download step, run `node node_modules/electron/install.js` once.

## Build an installer

```powershell
npm run dist
```

This writes two files to `dist/`:
- `Roadmap-Setup-x.y.z.exe`: an installer with Start menu and desktop shortcuts. The "start at sign-in" setting only works in the installed app.
- `Roadmap-Portable-x.y.z.exe`: a portable single file.

## Release on GitHub

GitHub Actions builds both files and publishes the release for you (see `.github/workflows/release.yml`):

1. Change `"version"` in `package.json` (for example to `0.2.0`). Optionally write release notes in `docs/release-notes/v0.2.0.md`. Then commit and push.
2. Create a tag that matches with a `v` in front (`v0.2.0`) and push the tag.
3. After a few minutes the release appears under **Releases** with both `.exe` files. Its description is your notes file (if there is one), followed by GitHub's auto-generated list of changes.

If the tag and the `package.json` version don't match, the build stops with an error. To build without publishing a release, open **Actions → Build and release → Run workflow** and download the files from the run's **Artifacts**.

## Features

- **Categories → Projects → Items.** Work and Personal are created for you; add as many categories and projects as you like.
- **Color coding.** Categories and projects have colors. Items inherit their project's color unless you give them their own.
- **Board, List and Calendar views**, plus an **Upcoming** page that groups deadlines into overdue, today, tomorrow, the next 7 days and later.
- **Statuses:** Idea, Planned, In progress, On hold, Done. Drag cards between columns. Drag a card onto a project in the sidebar to move it there.
- **Deadlines and reminders.** Windows notifications fire before the deadline and again when it's due. Click a notification to open the item. When you close the window, Roadmap stays in the system tray so reminders keep working.
- **Images.** Paste a screenshot (Win+Shift+S, then Ctrl+V) to attach it to the open item. With no item open, pasting creates a new idea from the screenshot. You can also drop image files onto a card or into the editor.
- **Priorities, tags, checklists and notes** on every item. Search covers all of them.
- **Light and dark themes** that follow Windows by default. You can override this in Settings.
- **Sync between computers** through your Google Drive. Changes merge item by item, so nothing is lost if both PCs changed things while offline.
- **Backups.** Automatic daily backups to a personal Google Drive (the latest 30 are kept). You can also export and import a single backup file that includes your images.

## Set up Google sync

Sync and personal backups sign in through your own Google Cloud project. You only do this once, and it's free.

1. **Create a project.** Go to [console.cloud.google.com](https://console.cloud.google.com/), create a project named `Roadmap`, and select it.
2. **Turn on the Drive API.** Under **APIs & Services → Library**, search for **Google Drive API** and click **Enable**.
3. **Set up the consent screen.** Open **Google Auth Platform** (shown as "OAuth consent screen" in some consoles).
   - **Branding:** set the app name to `Roadmap` and use your email for support and developer contact. Don't upload a logo, because a logo triggers Google's review process.
   - **Audience:** choose **External**, then click **Publish app** so it's **In production**. External is what lets a personal Gmail account sign in for backups. "Testing" mode would sign you out every 7 days.
   - **Data access:** add the scopes `.../auth/drive.appdata` and `.../auth/drive.file`. Both are non-sensitive, so Google doesn't need to review the app.
4. **Create the client.** Under **Clients → Create client**, choose **Desktop app** and name it `Roadmap`. Copy the **Client ID** and **Client secret**.
5. **Give them to Roadmap.** Choose one:
   - Paste them in Roadmap under **Settings → Sync & backups → Connect** (once on each PC), or
   - Add them to this GitHub repo as Actions secrets named `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. Releases built after that have them built in, so you just click **Sign in**.
6. **Workspace admins:** if your organization restricts third-party apps, go to **admin.google.com → Security → Access and data control → API controls → Manage third-party app access** and mark the Roadmap client ID as **Trusted**.

Then, in **Settings**:
- **Sync between computers → Sign in with Google.** Use your work account on every PC.
- **Backups to personal Google Drive → Sign in with a personal account.** This is optional.

### How sync behaves
- Roadmap stores its data in a hidden app folder in your Google Drive. It can't see your other Drive files, and they can't see it.
- It syncs at startup, a few seconds after each change, when you switch back to the window, and every 3 minutes. On quit it pushes any unsynced changes.
- Offline edits sync when you reconnect. If both PCs changed different things, both changes are kept. If both changed the *same* item, the most recent edit wins.
- The first time a PC signs in: a fresh install simply takes the synced data. If the PC already has items, Roadmap asks whether to merge them or use the synced copy.
- Sign-in tokens are encrypted with Windows' own data protection and are stored only on that PC.
- To restore a personal backup, download it from the **Roadmap Backups** folder in Drive and use **Settings → Import backup** (`.json.gz` files work as-is).

## Keyboard

| Keys | Action |
| --- | --- |
| Ctrl+N | New item |
| Ctrl+F | Search |
| Ctrl+1 / 2 / 3 | Board / List / Calendar |
| Esc | Close editor, dialog or image viewer |
| ← / → | Previous / next image in the viewer |

## Data

Everything is stored locally in `%APPDATA%\Roadmap` (Settings → Open data folder):
- `roadmap.json`: your data. A copy is saved to `roadmap.backup.json` each time the app starts.
- `images\`: attached images.
- `accounts.json`: Google sign-ins (encrypted) and sync status.

## Project layout

```
src/main.js          Electron main process: window, tray, notifications, file I/O
src/store.js         JSON persistence and data normalization
src/merge.js         Merges two copies of the data (per item, newest change wins)
src/sync.js          Google Drive sync and personal backups
src/google.js        Google sign-in and Drive API calls
src/preload.js       Safe bridge between the UI and the main process
src/renderer/        UI (plain HTML/CSS/JS, no build step)
scripts/make-icon.js Regenerates assets/icon.png
```
