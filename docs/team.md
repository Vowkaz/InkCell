# InkCell for a team

In team mode, one computer runs InkCell and everyone comes in with their own account. You know which person or agent opened, exported or changed each workbook. Personal use does not need any of this.

What to know first:

- **Each person asks Claude with their own account,** and has their own conversation. They sign in on the page itself, administrators included. Claude Code keeps each sign-in in a folder of its own on that computer, so people should trust who controls it. Check Anthropic's terms before you use it for a company.
- **The files are not encrypted.** Whoever can read the folder of the workbooks can read everything, without InkCell. See [the computer](#the-computer).
- **Other computers need HTTPS.** Without it, InkCell refuses them, because passwords could be read on the way.

## Turn it on

On the computer that runs InkCell, open it at `localhost`, click **Turn on team mode** at the bottom of the page, and choose your name and password. You are the first administrator.

If there was a team before, sign in there as one of its administrators.

To go back to personal mode, an administrator opens **Team** on that same computer, clicks **Turn off team mode** and types the password again.

### With a command

It does the same, for a computer without a screen or when no administrator remembers the password. In the folder of the code, as the user that runs InkCell:

```sh
npm run team -- on Ana
```

It shows an invitation for Ana. There is no need to restart. If you chose the folder of the workbooks with `INKCELL_DATA`, or another `PORT`, put the same ones before the command.

| To | Run |
| --- | --- |
| See if it is on, and the accounts | `npm run team` |
| Make a new invitation, for someone who forgot the password | `npm run team -- invite Ana` |
| Go back to personal mode | `npm run team -- off` |

Turning it on or off signs everyone out and ends a shared link. **With it off, any program on the computer has full access again.** The accounts are kept.

## People and agents

Administrators have **Team** at the bottom of the page. There they add people and agents, make new invitations and keys, cancel access and read the log.

- **A person** gets a link, valid once and for 72 hours, and chooses a password.
- **An agent** gets a key, shown once. Give it to the agent with [agent.md](agent.md).
- **Cancelling access** works at once, on every device. The name stays in the history, and nobody else can take it.

## Share a workbook

Whoever manages a workbook clicks **Share**, creates its link and sends it. Nobody has to go to the computer that runs InkCell.

- **Whoever has the link** opens only that workbook, to read or to edit. Without an account, they create one with a name and a password, and are then part of the team: they can create workbooks, and open the ones shared with everyone on the team.
- **The link stays the same** until it is changed or removed. That does not send away who already came by it: change their access in the same place.
- **The log** says who created a link and who came by it. An administrator can cancel any account.

## Who opens what

Whoever creates a workbook manages it, and chooses in **Share** who else can read, edit or manage it.

- **Everyone on the team** covers people. Each agent needs its own access, and cannot manage a workbook.
- **Administrators** open every workbook, and only they delete one.
- **Workbooks from before** team mode are only for administrators, until someone gives access.

The log keeps sign-ins, failed attempts, openings, exports, renames, deletions and changes of access for one year. Reading the same workbook again within an hour is one line. It never has passwords, keys or what is in the cells. Changes to cells are in the history of each workbook.

## HTTPS

### With Tailscale

The simplest way, without a domain or an open port. Install [Tailscale](https://tailscale.com/download) on the computer that runs InkCell and on the others, turn on HTTPS certificates in its admin console, and run:

```sh
tailscale serve --bg 4680
```

It shows an address like `https://computer.your-net.ts.net`, which does not change when the IP does. Use that name in `INKCELL_ALLOWED_HOSTS`, with `INKCELL_PROXY=1`, as shown below. Someone outside your Tailscale network needs [this computer shared with them](https://tailscale.com/kb/1084/sharing).

### With a domain

Put a proxy on the same computer. InkCell stays closed to the network, and only the proxy reaches it. With [Caddy](https://caddyserver.com/docs/install), this is the whole `Caddyfile`:

```
sheets.example.com {
	reverse_proxy 127.0.0.1:4680
}
```

Then tell InkCell the name it is opened by, and that there is a proxy. With the service:

```sh
systemctl --user edit inkcell
```

```ini
[Service]
Environment=INKCELL_ALLOWED_HOSTS=sheets.example.com
Environment=INKCELL_PROXY=1
```

```sh
systemctl --user restart inkcell
```

- **Do not set `INKCELL_HOST`.** It would open the port to the network without the proxy.
- **`INKCELL_PROXY=1`** makes the limit of wrong passwords count by the address of each person. Without it, everyone shares one limit. Only set it with a proxy.
- **A name that only exists inside the company** cannot get a public certificate. Add `tls internal` to the block, and install Caddy's root certificate on the other computers.
- **Another proxy** has to keep the `Host` header and send `X-Forwarded-For` and `X-Forwarded-Proto`, replacing what came from outside. InkCell refuses requests that do not say `https` there. Turn off buffering, or live changes arrive late.

Make the invitations from the HTTPS address, because the link starts with the address you are using.

## The computer

A program that runs as the same system user as InkCell can read the database and change it, whatever its access is. **If agents run on that computer, give InkCell a user of its own.** On Linux:

```sh
sudo useradd --create-home --shell /bin/bash inkcell
sudo chmod 700 /home/inkcell
sudo loginctl enable-linger inkcell
sudo machinectl shell inkcell@
```

The last command opens a terminal as that user (`machinectl` is in the package `systemd-container` on some systems). There, install InkCell and sign in to Claude Code as the [README](../README.md#install) says. Agents run as other users, without `sudo`, and use the key.

## Backup

Everything is in one folder, of the user that runs InkCell: `~/.local/share/inkcell`, or the one in `INKCELL_DATA`. Copy it with the app stopped, or the copy may miss the last changes:

```sh
systemctl --user stop inkcell
cp -a ~/.local/share/inkcell ~/inkcell-backup-$(date +%F-%H%M%S)
systemctl --user start inkcell
```

To restore, keep the current folder until you have checked the result:

```sh
systemctl --user stop inkcell
mv ~/.local/share/inkcell ~/.local/share/inkcell-before-$(date +%F-%H%M%S)
cp -a ~/inkcell-backup-2026-01-31-180000 ~/.local/share/inkcell
systemctl --user start inkcell
```

- **A backup has every workbook, the accounts and the log.** Keep it as safe as the computer, and also somewhere else.
- **Restoring also brings back old access:** accounts, passwords and keys go back to how they were that day. Check **Team** afterwards, and cancel again whoever should not be there.
