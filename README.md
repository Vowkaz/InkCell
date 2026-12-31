# InkCell

A spreadsheet that runs on your computer and is edited by Claude. You ask, Claude makes the change, and the cells that changed turn yellow. If you don't like it, undo it.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/img/app-dark.png">
  <img src="docs/img/app-light.png" alt="A sheet with prices. After the request “Add a total for each item, and a total at the end”, the new column and the new row are yellow, and the chat says that 14 cells changed.">
</picture>

It uses the Claude subscription you already have, through [Claude Code](https://claude.com/claude-code). There is no API key.

[Project page](https://vowkaz.github.io/InkCell/)

## Install

You need git, Node 22 or later, and Claude Code installed. If it is signed out, InkCell shows a button to sign in with your Claude account.

```sh
curl -fsSL https://raw.githubusercontent.com/Vowkaz/InkCell/main/install.sh | sh
```

Then open http://localhost:4680 and ask for something.

The code goes to `~/inkcell`. On Linux with systemd, InkCell also starts right away and every time you sign in. On other systems, the installer ends by showing the command that starts it.

**To update**, run the same command again. **To choose the folder or the port**, put them before `sh`:

```sh
curl -fsSL https://raw.githubusercontent.com/Vowkaz/InkCell/main/install.sh | INKCELL_DIR=~/apps/inkcell PORT=5000 sh
```

## What it does

- **Changes by request:** formulas, formatting, new tabs, clean-up. You can also just ask a question about the data.
- **Editing by hand:** type, paste, clear, and resize columns and rows.
- **Tables:** sort and filter from the header. A filter only hides rows; they stay in the file and still count in formulas.
- **Quick totals:** select cells to see their sum, average, count, minimum and maximum.
- **Charts:** the charts of an `.xlsx` show on the sheet, follow the data and go back to the exported file as Excel charts. Ask Claude for new ones or for changes, and move, resize or delete them by hand.
- **PDFs:** turn up to 20 at a time into a new workbook, or into new rows of one you have. When it builds a new workbook, you also get a list of what to check.
- **Web search:** off until you turn on **Web** for a request. You see the questions and the sources.
- **Several people at once:** see who has the workbook open, where they are and who changed what. A button makes a link to invite them.
- **Undo:** every change goes into the history, yours or Claude's. It keeps the last 200 versions.
- **Files:** opens and exports `.xlsx` and `.csv`. Images, macros and merged cells are not kept.

The interface speaks English, Portuguese, Chinese, Russian and Japanese, has light and dark themes, and fits a phone.

## How a request works

1. Claude reads your request and the workbook, and writes a script.
2. The app runs the script on a copy, in an isolated interpreter with no files, network or shell.
3. Claude checks the result. If something is wrong, it corrects the script and tries again, up to 4 times.
4. If it is right, your workbook changes. If not, it stays as it was.

The Claude that reads your workbook has no tools: it can only answer with text. Web searches and PDFs go to separate Claudes that never see the workbook.

## Your data

- Workbooks are stored on your computer, in `~/.local/share/inkcell`.
- What Claude needs to read for a request, including PDFs, is sent to Anthropic through your account. InkCell keeps no copy of the PDFs.
- **Edits by hand are sent too.** Up to a minute after the content of a workbook changes, by hand, by an agent or by a request, its name and up to about 12,000 characters of it go to Claude Haiku, through the account of whoever made the last change. Haiku writes or checks a short description of what the workbook is for, which only agents get. This uses a little of the plan. In team mode, changes by agents wait for the next change by a person.
- With **Web** on, the search questions also leave your computer, and they can mention what is in your cells.
- Claude Code keeps its own local record of the conversations, including the values read from PDFs, but not the PDFs themselves.

**There is no sign-in**, unless you turn on [team mode](docs/team.md). Unless you share it, the app only answers your own computer, but any program running on it can read, change and delete your workbooks.

## Manage the service

On Linux with systemd:

| To | Run |
| --- | --- |
| See if it is on | `systemctl --user status inkcell` |
| Start, stop or restart it | `systemctl --user start inkcell` (or `stop`, `restart`) |
| Read its log | `journalctl --user -u inkcell -f` |
| Start it with the computer, before you sign in | `loginctl enable-linger` |
| Stop it from starting on its own | `systemctl --user disable --now inkcell` |

## Use it with an AI agent

An agent that runs commands on the same computer can create and edit workbooks. Give it [docs/agent.md](docs/agent.md), which has the routes and the rules. Several agents can work at once: each one gives its name, which shows in the history and next to the cells it changes. The name is only a label: any program on the computer has full access and could use another name. In [team mode](docs/team.md), each agent has a key instead.

## Edit with other people

Click **Share** at the bottom of the page, on the computer that runs InkCell, and send the link or show the QR code. There is nothing to configure. Each person picks a name, and you see each other's selection and changes live.

- **Who has the link** sees and edits all your workbooks, and the history of changes. They cannot delete a workbook or use your Claude account.
- **To ask Claude,** each person signs in with their own Claude account, on the page itself, and has their own conversation. Nothing to install. Their sign-in is kept by Claude Code on this computer, apart from yours, and is erased when they sign out, when you make a new link or when you stop sharing. Whoever controls this computer could reach it, so they should trust you.
- **It stays on, with the same link,** until you click **Stop sharing**, even if InkCell or the computer restarts. While InkCell is closed, nobody can get in. If the address of your computer changes, copy the link again. **New link** cuts off everyone who used the old one.
- **If two people edit the same cell,** the last edit stays and the other one is in the history. Undoing other people's changes asks first.
- **If the link does not open,** allow the port it shows (4681, one above the port of the app) in the firewall of this computer.

### Over the internet

The link works on your own network, and the connection is not encrypted. For someone elsewhere, use [Tailscale](https://tailscale.com/download), which encrypts it and needs no open port on your router:

1. Install Tailscale on this computer and sign in.
2. The other person does the same, and you [share this computer with them](https://tailscale.com/kb/1084/sharing) in the Tailscale admin console.
3. Open **Share** and choose **Anywhere, with Tailscale**.

## For a company, or a server

In team mode, each person has an account and each agent a key, anyone can share a workbook by link without going to the computer that runs InkCell, every workbook has its own access, and a log says who opened or exported what. It takes one command on the computer that runs InkCell, and HTTPS for the others. See [docs/team.md](docs/team.md).

## Use it from your phone

**With a link:** use **Share**, above, and scan the QR code. To ask Claude from the phone too, use one of the ways below.

**With a USB cable (Android):** the app stays closed to the network. Run `adb reverse tcp:4680 tcp:4680` and open http://localhost:4680 on the phone.

**Over your network, with full access:** stop the service, go to the folder of the code and run this with your computer's address:

```sh
INKCELL_HOST=0.0.0.0 INKCELL_ALLOWED_HOSTS=192.168.0.10 npm start
```

The connection is not encrypted, and anyone who reaches the port can use your workbooks and your Claude plan. Blocking other people, with a firewall, a VPN or a proxy with a password, is up to you.

## Settings

| Variable | What it changes | Default |
| --- | --- | --- |
| `PORT` | Port of the app. Sharing uses the next one | `4680` |
| `INKCELL_DATA` | Folder of the workbooks | `~/.local/share/inkcell` |
| `INKCELL_CLAUDE_BIN` | The `claude` command to run | `claude` |
| `INKCELL_HOST` | Address the server listens on | `127.0.0.1` |
| `INKCELL_ALLOWED_HOSTS` | Other names or addresses you open it by, separated by commas | none |
| `INKCELL_PROXY` | `1` when a proxy on this computer sends the requests, as in [team mode](docs/team.md#https) | none |

## Development

```sh
git clone https://github.com/Vowkaz/InkCell.git
cd InkCell
npm install
npm run dev
```

Stop the service first, because both use the same port. `Ctrl+C` stops `npm run dev`.

- `npm test` and `npm run typecheck`: run both before sending a change. They do not use your Claude plan.
- `npm run probe`: checks that your real `claude` can edit a sheet. It uses a little of your plan.
- `npx tsx scripts/tokens.ts`: updates the colours of the app and of the project page after a change in `design-system/project/tokens.json`.

The project page is `docs/index.html`, published by GitHub Pages. It is written in Portuguese there; the other four languages are in `docs/texts.js`, so a change to a text goes in both.

## License

[GPL-3.0](LICENSE), because the formulas use HyperFormula 3.5.0, which is GPLv3. Keep that version pinned: from 4.0 on it is proprietary.
