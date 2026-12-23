# Sheets

A spreadsheet app that runs on your computer and is edited by Claude. You select cells and ask; Claude makes the change, the changed cells turn yellow, and you can undo it.

## Install

You need git, Node 22 or later and [Claude Code](https://claude.com/claude-code), installed and signed in.

```sh
curl -fsSL https://raw.githubusercontent.com/Vowkaz/sheets/main/install.sh | sh
```

It downloads the code to `~/sheets`, builds it and, on Linux with systemd, starts it as a service of your user. Then open http://localhost:4680. Run the same command again to update. Without systemd it only installs, and says how to start it.

To choose the folder or the port, put them before `sh`: `curl ... | SHEETS_DIR=~/apps/sheets PORT=5000 sh`.

### The service

The service starts when you sign in. To start it with the computer, before you sign in, also run `loginctl enable-linger`.

| To | Run |
| --- | --- |
| See if it is on | `systemctl --user status sheets` |
| Start, stop or restart it | `systemctl --user start sheets` (or `stop`, `restart`) |
| Read its log | `journalctl --user -u sheets -f` |
| Turn this off for good | `systemctl --user disable --now sheets` |

### Run it by hand

In a copy of the code, with the service stopped, because both use the same port:

```sh
npm install
npm run dev
```

It runs while that terminal is open. Ctrl+C stops it.

## Use it from an AI agent

An agent that runs commands on this computer can create and edit workbooks. Give it [docs/agent.md](docs/agent.md), which has the routes and the rules. There is no sign-in, so any agent or program running here can also delete workbooks.

## How it works

- **Step 1, write:** Claude gets your request and the workbook, and answers with a script.
- **Step 2, check:** the app runs the script on a copy and shows Claude the result. If it is wrong, Claude corrects the script and it runs again from the original, up to 4 times.
- You see "Done." and what changed, including totals that were recalculated in other cells and tabs. The script is there to open if you want it.
- Turn on **Web** below the message box to let a request look up facts such as rates and indexes. The questions go to a separate Claude that can only search and never gets the workbook. You see the questions, the links, and a note when sources disagree or a value was not found. Values do not update on their own.
- Requests run your own `claude` command with your own login. The app holds no API key and removes `ANTHROPIC_*` variables from that process.
- The Claude that reads the workbook has no tools, and your hooks and plugins are off. Scripts run in an isolated interpreter (QuickJS) that only reaches the workbook: no files, network or shell.
- A request is saved whole or not at all. If it fails or you stop it, the workbook stays as it was.
- For a quick fix by hand, select a cell and type, or double-click it to edit what is there. You can also paste cells from another spreadsheet, and Delete empties the selection. Drag the border of a column letter or row number to resize it; with several whole columns or rows selected, all of them change. Each of these can be undone.
- **Table** turns the selection, or the list around the selected cell, into a table: the header stays in view, and each column gets a menu to sort and filter. Lists that Claude creates start as tables. Hidden rows stay in the file and still count in formulas. A tab can hold several tables. Rows and columns typed or pasted right next to a table join it, and sorting leaves section titles and totals in place.
- Select two or more cells to see their sum, average, count, minimum and maximum below the sheet. Rows hidden by a filter are left out. Click a value to copy it.
- **PDFs:** open or drop up to 20 PDFs and say what you want, such as grouping bank statements for a tax return. Each PDF is read by a separate Claude with no tools, then a workbook is built with the file and page of every value, and a list of what to check. If one cannot be read, you decide whether to go on without it. To put them into a workbook you already have, use the PDF button below the message box, or drop them on the sheet: new rows follow the columns that are there, and existing values are not replaced. Web search is off for these requests.
- Files: `.xlsx` and `.csv`, in and out. Images, charts, macros and merged cells are not kept.

## Language and theme

The interface speaks English, Brazilian Portuguese, Chinese, Russian and Japanese, and starts in the language of your browser. The puns are different in each one, and we apologise for all of them. The theme follows your device until you pick one. Numbers and dates in cells follow your browser, not this choice.

## Your data

Workbooks are stored in `~/.local/share/sheets`, outside this folder. By default the server only answers this computer. The model runs at Anthropic, so the cells Claude reads for a request are sent there. PDFs you open are sent there too; Sheets keeps no copy of them. With Web on, the search questions Claude writes also leave this computer, and they can mention what is in your cells. Claude Code also keeps its own local record of the conversations.

`PORT` and `SHEETS_DATA` change the port and the data folder.

## Use it from your phone

The app fits a phone screen, but the server is closed to the network until you open it:

```sh
SHEETS_HOST=0.0.0.0 SHEETS_ALLOWED_HOSTS=192.168.0.10 npm run dev
```

`SHEETS_ALLOWED_HOSTS` lists the names or addresses you will type in the phone's browser, separated by commas. Here, that is this computer's address on your network.

**There is no sign-in, and the connection is not encrypted.** Anyone who reaches the port can read, change and delete your workbooks, and use your Claude plan. Blocking other people, with a firewall, a VPN or a proxy with a password, is up to you.

On Android you can also use a USB cable and leave the server closed: run `adb reverse tcp:4680 tcp:4680` and open http://localhost:4680 on the phone.

## Development

- `npm test` and `npm run typecheck`
- `npm run probe` checks that your `claude` can edit a sheet (uses a little of your plan)
- `design-system/project` holds the colours, type and components. After changing `tokens.json`, run `npx tsx scripts/tokens.ts`.

## License

GPL-3.0, because formulas use HyperFormula 3.5.0, which is GPLv3. Keep that version pinned: 4.x is proprietary.
