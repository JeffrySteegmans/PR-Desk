# PR Desk

A local proof of concept that lists active pull requests for selected repositories in one Azure DevOps Services project.

## Connect

Use an organization-approved Azure DevOps personal access token (PAT) scoped to the intended organization with **Code (read)** permission. Choose the shortest practical lifetime. See Microsoft's [PAT documentation](https://learn.microsoft.com/en-us/azure/devops/organizations/accounts/use-personal-access-tokens-to-authenticate?view=azure-devops).

1. Open [http://localhost:4177](http://localhost:4177).
2. Enter your Azure DevOps organization **name** (not its URL), project name and PAT directly into the app. Do not share the token in chat.
3. Select **Connect**. The app verifies access to the project's repositories, then you can choose which repositories to display.

Selected repositories appear at the top of the list. Search filters repository names as you type without changing your selection. Use **Reload repositories** to update the repository list while retaining your selection. To connect to another organization or project, disconnect and enter the new details.

Open **Settings** and select **Enable notifications** and allow notifications in your browser to receive desktop alerts for new PRs and PRs that become highlighted. Checks run on the five-minute automatic refresh for all selected repositories, regardless of the current view or filters. The first check establishes a baseline; existing PRs do not generate alerts. Manual refreshes update that baseline without sending notifications. Notifications work only while the page is open, and your browser or operating system may delay or suppress them. Use **Disable notifications** in Settings to turn them off; if permission is blocked, change it in your browser's site settings.

Published pull requests appear above drafts. Discussed, non-draft PRs with no pending, active or unknown threads and at least one resolved, closed, won't-fix or by-design thread are marked **Possibly approvable** and pinned first. Your published PRs with active discussions are marked with the active-thread count and pinned just below them. Choose oldest or newest first within each priority group; the browser remembers your choice. The author filter shows all PRs, those you created, or those created by others. PRs without an author ID are excluded from author-specific filters. Select **Active discussions only** to show PRs with active discussion threads. If a count cannot be loaded, the PR is excluded and a warning is shown; use **Refresh** to retry. Each PR shows discussion-thread counts by status. A thread counts once, regardless of replies; deleted threads, deleted comments and system-only activity are excluded. Statuses with no threads are omitted except Active. Pull requests and counts refresh automatically every five minutes while the page is open and repositories are selected. The ring beside the auto-refresh label shows the time remaining, and pauses when no repositories are selected. **Refresh** also reloads them on demand without resetting the automatic schedule. Browser scheduling may delay refreshes in background tabs.

The app saves the connection, including the PAT, in `.local\connection.dat` encrypted with Windows Data Protection for the current Windows user on this computer. Other processes running as that user can access it; protect your Windows account and don't share the file. The PAT is not stored in browser local storage. Browser password managers may offer to save it; avoid doing so unless your organization's policy permits it. Disconnect (in Settings) deletes the saved connection. The app restores it on restart; if the PAT expires or access is revoked, reconnect with a valid token.

The organization, project and repository selections are also saved in browser local storage. Repository selections are specific to the browser and project, and persist across refreshes and server restarts in that browser.

Use **Dark mode** in the top bar to switch themes.

Select **Build queue** in the top bar (or open `/builds`) to see queued and running Azure DevOps builds for the connected project, oldest first. It refreshes every minute. This page needs the PAT to also have **Build (read)** permission. The app follows your system theme until you choose a preference, which is remembered in the browser.

### Tablet / kiosk page

`/tablet` is a read-only, big-text dashboard of your own active PRs across the whole project (no repository selection needed), with active-thread counts, approvals and age. It refreshes every minute (tap the countdown ring to refresh immediately) and keeps showing the last data if a refresh fails. It uses the connection saved by the main app, so connect once on the host computer first.

To show it on another device, give the server your PC's LAN address (give the PC a fixed IP or DHCP reservation) and allow inbound TCP 4177 on the private network only:

```powershell
$env:PRDESK_TABLET_HOST = '192.168.1.20:4177'
npm start
```

Use **Show user stories** to switch between pull requests and every user story in the current sprint of the project's default team, one line each: ID, title (shortened with an ellipsis if needed), original estimate and assignee. Use the **Areas** button to pick one or more area paths (including their sub-areas); the choice is remembered. This needs the PAT to also have **Work Items (read)** permission. Tap a user story to open it in Azure DevOps on the host PC, just like a PR.

Tap a PR on the tablet to open it on the host PC: in the default browser, or in your installed Chrome web app if you enter its app ID under **Settings → Chrome app** (find it at `chrome://apps`; `PRDESK_CHROME_PROFILE` selects a non-default Chrome profile). Only PRs currently shown on the tablet can be opened, and only from the tablet address. Then open `http://192.168.1.20:4177/tablet` in the tablet's kiosk browser. Requests using that address can only reach the tablet page and its read-only data; the rest of the app stays on `localhost`. There is no login, so anyone on the same network can see your PR titles. Use only a trusted network. Without the variable the server stays on `localhost`.

#### Android tablet over USB (adb)

If Wi-Fi isn't an option (for example on a corporate network), connect an Android tablet over USB and forward the port with `adb reverse tcp:4177 tcp:4177`, then open `http://localhost:4177/tablet` on the tablet. The rule is lost whenever the USB connection resets (laptop sleep, dock hub power saving, screen lock).

To prevent resets:

- In **Device Manager → Universal Serial Bus controllers**, open each **Generic SuperSpeed USB Hub**, **Generic USB Hub** and **USB Root Hub (USB 3.0)** and, on **Power Management**, untick **Allow the computer to turn off this device to save power**. Also try the dock's own entry, and update the dock firmware (for example with Lenovo Commercial Vantage).
- Set sleep to **Never** when plugged in, and lock with Win+L instead of turning the screen off.
- On the tablet, enable **Developer options → Stay awake** and set USB configuration to **File transfer**.

To restore the rule automatically, leave `scripts\adb-keepalive.ps1` running. It uses `adb` from your PATH and port 4177 by default; pass `-Adb` and `-Port` to override:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\adb-keepalive.ps1 -Adb C:\Tools\adb\adb.exe
```

To start it at login, put a shortcut to that command (with the full script path) in the folder opened by `shell:startup`.

This app no longer uses Azure CLI. Any previously created Azure CLI cache remains separately in the local `.azure` folder.

## Run

Requires Node.js 20 or newer. From this folder:

```powershell
npm start
```

This is a single-user local development proof of concept. It is not intended for deployment or exposure to a network.

## Tests

```powershell
npm test
```
