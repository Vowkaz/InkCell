# Sheets

A spreadsheet app that runs on your computer and is edited by Claude. You select cells and ask; Claude makes the change, the changed cells turn yellow, and you can undo it.

## Run it

You need Node 22 or later and [Claude Code](https://claude.com/claude-code), installed and signed in.

```sh
npm install
npm run dev
```

Open http://localhost:4680.

## How it works

- **Step 1, write:** Claude gets your request and the workbook, and answers with a script.
- **Step 2, check:** the app runs the script on a copy and shows Claude the result. If it is wrong, Claude corrects the script and it runs again from the original, up to 4 times.
- You see "Done." and what changed. The script is there to open if you want it.
- Requests run your own `claude` command with your own login. The app holds no API key and removes `ANTHROPIC_*` variables from that process.
- Claude has no tools, and your hooks and plugins are off. Scripts run in an isolated interpreter (QuickJS) that only reaches the workbook: no files, network or shell.
- A request is saved whole or not at all. If it fails or you stop it, the workbook stays as it was.
- Double-click a cell for a quick fix by hand.
- Files: `.xlsx` and `.csv`, in and out. Images, charts, macros and merged cells are not kept.

## Your data

Workbooks are stored in `~/.local/share/sheets`, outside this folder. By default the server only answers this computer. The model runs at Anthropic, so the cells Claude reads for a request are sent there. Claude Code also keeps its own local record of the conversations.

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
