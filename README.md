<div align="center">

<img src="ui/public/icon.svg" alt="" width="72" height="72">

# MailHive

**One mailbox for all your domains, for your whole team, in your own Cloudflare account.**<br>
Works on every device, with notifications and no app to install.

[![Version](https://img.shields.io/github/v/tag/leeminkhoi/MailHive?label=version)](CHANGELOG.md)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Runs on Cloudflare Workers](https://img.shields.io/badge/runs%20on-Cloudflare%20Workers-f38020.svg)
![TypeScript](https://img.shields.io/badge/TypeScript-3178c6.svg)

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/leeminkhoi/MailHive)

[Website](https://leeminkhoi.github.io/MailHive/) · [Features](#features) · [Set up](#set-up) · [Settings](#settings) · [Update](#update) · [Problems](#problems) · [Development](#development)

</div>

![A mail open beside the inbox](docs/mail.png)

## What is MailHive?

MailHive is a mail app you run yourself, for people who own more than one domain. Mail to any address of any of your domains lands in one inbox, and you answer it from the address it was sent to.

It is a single Cloudflare Worker with a web app. Cloudflare Email Routing hands it the mail, your own database and storage keep it, and Cloudflare Email Sending sends the answers. There is no server to look after, and no company between you and your mail other than Cloudflare.

### Why it exists

A handful of shops, projects or clients soon means a handful of domains, each with its `hello@`, `support@` and `orders@`. The usual ways out each cost something:

| | What you get | What is missing |
| --- | --- | --- |
| **A mailbox for every domain** | Proper mail | You pay per mailbox and look in many places |
| **Forwarding it all to one personal mailbox** | One place, free | Answers come from the wrong address, and a team would have to share a login |
| **A mail server of your own** | Full control | You keep it running, patched and off the blocklists |
| **MailHive** | One inbox, the right sender for each domain, a login for each person | See [what it is not](#what-it-is-not) |

### What makes it different

- **Every device.** Windows, Mac, Linux, iPhone, iPad and Android: anything with an up-to-date browser. One address, one login, a layout for each screen size
- **Notifications without an app.** The browser tells you about new mail, even when the page is closed (on a computer, as long as the browser is running). Nothing to download and no app store; an iPhone or iPad only needs the page [on its home screen](#problems)
- **Light.** The inbox is about 250 KB on the first visit and is served from the Cloudflare location near you. The editor loads when you start to write
- **Yours.** The code, the database and the mail are all in your own Cloudflare account

### Who it is for

- **Owners of several shops or sites** who want every customer question in one place
- **Small teams** where one person sees everything and another only their domains or labels
- **Agencies and makers** with many domains that get little mail each

### What it is not

- Not an IMAP or POP server: mail is read in the web app, not in Outlook or Apple Mail
- Not a newsletter tool: it is for answering people, one mail at a time
- Not an archive unless you make it one: mail is deleted after 30 days until you [raise that number](#settings)
- Not free of charge: it needs the Workers Paid plan of Cloudflare, and what you use beyond that plan is billed by Cloudflare

## Features

**Reading and answering**
- One inbox for every domain, or only the ones you pick
- Conversations, search, drafts, attachments, reply, reply all and forward
- A name, an address and a signature for each domain
- Translation that changes only the words and keeps the layout of the mail

**Keeping order**
- Categories without AI: customers, orders, payments, updates, promotions. Correct one mail and the sender is remembered
- Labels, and rules that label, star, archive or delete. Filters copied from Gmail can be pasted in
- "Filter mails like this": a rule, or a clean-up, made from the mail you are reading

**Working together**
- Each user sees everything, some domains or some labels, and may or may not send
- Admins add users; nobody can sign up by themselves

**Everywhere**
- Light and dark, English and Vietnamese, keyboard shortcuts
- Notifications of new mail on computers, phones and tablets, turned on per device
- Opens from the home screen of a phone like any other app

<table>
	<tr>
		<td width="50%"><img src="docs/dark.png" alt="The inbox in the dark theme"></td>
		<td width="50%"><img src="docs/rules.png" alt="Making a rule, with the mails it fits"></td>
	</tr>
	<tr>
		<td align="center">Dark theme</td>
		<td align="center">A rule shows what it fits before you save it</td>
	</tr>
	<tr>
		<td align="center"><img src="docs/phone-list.png" alt="The inbox on a phone" width="260"></td>
		<td align="center"><img src="docs/phone-mail.png" alt="A mail on a phone" width="260"></td>
	</tr>
	<tr>
		<td align="center">On a phone</td>
		<td align="center">Mails fit the screen</td>
	</tr>
</table>

## How it works

```mermaid
flowchart LR
	sender([Sender]) --> routing[Email Routing] --> worker[Worker]
	worker -->|raw message| r2[(R2)]
	worker --> queue[Queue] -->|read, sort, apply rules| d1[(D1)]
	worker -.->|optional copy| other([Another mailbox])
	team([Your team]) <--> app[Web app] <--> d1
	app -->|answers| sending[Email Sending] --> sender
```

The raw message is stored before anything else is done with it. If it cannot be stored or forwarded, the sender's server is asked to try again later.

## Set up

### What you need

- A Cloudflare account with the Workers Paid plan
- At least one domain on Cloudflare, with [Email Routing](https://developers.cloudflare.com/email-routing/) turned on

> [!NOTE]
> Turning on Email Routing changes the MX records of a domain. Mail then no longer goes to the mailbox the domain had before.

### 1. Make an API token

In Cloudflare, open [My Profile → API Tokens](https://dash.cloudflare.com/profile/api-tokens) and create a custom token for the domains you want to use:

| Permission | Level | What for |
| --- | --- | --- |
| Zone | Read | List your domains |
| Zone Settings | Read | See whether Email Routing is on |
| Email Routing Rules | Edit | Send the mail of a domain here |
| Email Sending | Edit | Let a domain send |
| DNS | Edit | Add the records that sending needs |

### 2. Deploy

**With the button**

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/leeminkhoi/MailHive)

Cloudflare copies this repository to your GitHub or GitLab account, asks for the three values below, makes the database, the storage and the queues, and deploys. Make the copy private if you plan to write your own addresses in its settings.

| Asked for | What to enter |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | The token of step 1 |
| `ADMIN_EMAIL` | The address you want to log in with |
| `ADMIN_PASSWORD` | A password of at least 10 characters |

**Or from your computer**, with [Node.js](https://nodejs.org) 24 or newer:

```sh
git clone https://github.com/leeminkhoi/MailHive.git
cd MailHive
npm install
npx wrangler login
npm run build
npm run deploy
npx wrangler secret put CLOUDFLARE_API_TOKEN
npx wrangler secret put ADMIN_EMAIL
npx wrangler secret put ADMIN_PASSWORD
```

`npm run deploy` makes the database, the storage and the queues the first time. Always deploy with it: `wrangler deploy` alone leaves out a name the app needs.

### 3. Log in

Open the address that ends in `workers.dev`, shown at the end of the deployment, and log in with `ADMIN_EMAIL` and `ADMIN_PASSWORD`. That first login makes the admin. From then on the two values do nothing, so you can delete them; change your password in the app.

### 4. Bring in your domains

![The list of domains](docs/domains.png)

Log in and open **Settings → Domains**. For each domain, press **Set up** to receive its mail here and to turn sending on. Until you do, nothing about your domains changes, and a domain can be given back the way it was.

Then send a mail to any address of the domain. It should be in the inbox within seconds.

### 5. Use an address of your own

In `wrangler.jsonc`, take the `//` away before `routes`, put in an address such as `mail.your-domain.com`, set `APP_URL` to the same with `https://` in front, and deploy again.

## Settings

All in `vars` of `wrangler.jsonc`. After a change, run `npm run build` and `npm run deploy`; if you used the button, push the change to your copy instead.

| Name | What it does |
| --- | --- |
| `APP_NAME` | The name shown everywhere in the app |
| `APP_URL` | The address of the app |
| `LANGUAGE` | `en` or `vi`, until a user picks another |
| `RETENTION_DAYS` | How many days mail is kept |
| `CLOUDFLARE_WRITES` | `on`, or `off` to change nothing at Cloudflare |
| `DEFAULT_FORWARD` | New domains also forward their mail to this address, which must be verified in Email Routing. Empty: they do not |
| `SECTION_NAME`, `SECTION_WORKER` | [A second section](#a-second-section). Empty: none |

> [!WARNING]
> Mail older than `RETENTION_DAYS` is deleted for good every day, whatever folder it is in. The example keeps 30 days. Raise the number before you rely on the app as an archive.

### Translation

Mails are translated by Workers AI, billed to your Cloudflare account. To use OpenAI, Gemini, Claude, DeepSeek, OpenRouter or any address that speaks the OpenAI format instead, enter a key in **Settings → API**. The text of a mail is sent to that AI only when somebody presses Translate.

### Telling the app about a new domain

New domains in your account are found within about 10 minutes. A script that has just set one up can have it read at once, with a key from **Settings → API**:

```sh
curl -X POST https://mail.example.com/api/hook/domain \
  -H "Authorization: Bearer <key>" \
  -H "Content-Type: application/json" \
  -d '{"domain":"example.com"}'
```

Such a key cannot read or send mail.

### A second section

If another Worker of yours already receives mail and stores each raw message in R2 under `raw/`, that mail can be shown here too, in a section with its own labels and rules. The other Worker is not changed and its files are only read.

1. Set `SECTION_NAME` to what the section is called and `SECTION_WORKER` to the name of that Worker.
2. Add its bucket to `r2_buckets` with the binding `DASH_MAIL`. The file has the line.
3. Send word of its new files to the queue:

   ```sh
   npx wrangler r2 bucket notification create <bucket> --event-type object-create --prefix raw/ --queue mailhive
   ```

In the code and in addresses this section is called `dash`.

## Update

On your computer:

```sh
git pull --rebase --autostash
npm install
npm run build
npm run deploy
```

If you used the button, your copy is a repository of its own. In a clone of it, take over the new files and keep your settings:

```sh
git remote add upstream https://github.com/leeminkhoi/MailHive.git   # only the first time
git fetch upstream
git checkout upstream/main -- .
git checkout HEAD -- wrangler.jsonc
git commit -m "Update MailHive"
git push
```

Compare your `wrangler.jsonc` with the new one now and then, for settings that were added.

### Versions

The version you run is at the bottom of **Settings → General**; what each one brought is in [CHANGELOG.md](CHANGELOG.md). In `1.2.3`:

| Number | Goes up when |
| --- | --- |
| `1` | You have to do something by hand to update; the changelog says what |
| `2` | There is something new. Changes to the database are made by `npm run deploy` |
| `3` | Something was repaired |

While the first number is `0`, any version may ask for work by hand.

To stay on one version instead of the newest, use its tag, such as `v0.1.0`, in place of `upstream/main` above, or `git checkout v0.1.0` in a clone.

## Problems

<details>
<summary><b>No mail comes in</b></summary>

In **Settings → Domains**, the domain must show the name of your app. If it says that Email Routing is off, turn it on in Cloudflare first. Addresses with a routing rule of their own in Cloudflare do not follow the catch-all, so their mail goes where that rule says.
</details>

<details>
<summary><b>A domain cannot send</b></summary>

Open the domain in **Settings → Domains** and turn sending on. It adds the DNS records that are missing and never changes those you have; if one is in the way, it is named there and you decide.
</details>

<details>
<summary><b>The page Domains shows an error from Cloudflare</b></summary>

The API token is wrong or lacks a permission of step 1. Store a new one with `npx wrangler secret put CLOUDFLARE_API_TOKEN`. An AI key entered in the app has to be entered again after that, because it is encrypted with the token.
</details>

<details>
<summary><b>No notifications on an iPhone or iPad</b></summary>

Open the app in Safari, tap Share, then Add to Home Screen. Open it from there and turn notifications on in **Settings → General**.
</details>

<details>
<summary><b>The first login is refused</b></summary>

`ADMIN_EMAIL` and `ADMIN_PASSWORD` must both be set, the password with at least 10 characters, and there must be no user yet. Set them again with `npx wrangler secret put`.
</details>

<details>
<summary><b>I forgot the password of the only admin</b></summary>

In a clone, write `.env.setup` with `ADMIN_EMAIL=…` and `ADMIN_PASSWORD=…`, then run `node scripts/create-admin.mjs --remote`. It needs Node.js 24 or newer.
</details>

<details>
<summary><b>Setting up a domain says "Deployed without its name"</b></summary>

The app was deployed with `wrangler deploy`. Run `npm run deploy` instead.
</details>

<details>
<summary><b>I want other names for the database, the bucket or the queues</b></summary>

Change them in `wrangler.jsonc` before the first deployment. The name of the second queue must still end in `-dlq`.
</details>

## Security

- Passwords are stored as scrypt hashes, sessions and API keys only as SHA-256 hashes, and login tries are limited.
- What a user may see is checked on the server for every request.
- HTML mails are shown in a sandboxed frame where scripts cannot run.
- Keep `.env.setup` and `.dev.vars` to yourself; Git ignores both. `wrangler.jsonc` holds no secrets, but it does hold your addresses.

## Development

Put this in `.dev.vars`, so that a local run never changes your real domains:

```ini
CLOUDFLARE_API_TOKEN=your-token
CLOUDFLARE_WRITES=off
```

```sh
npx wrangler d1 migrations apply mailhive --local
node scripts/create-admin.mjs   # an admin for the local database
npm run dev                     # http://localhost:8787
npm test
npm run typecheck
```

With `npm run dev` running, this puts a mail in the local inbox:

```sh
curl -X POST "http://localhost:8787/cdn-cgi/handler/email?from=ann@example.com&to=hello@example.com" \
  --data-binary $'From: Ann <ann@example.com>\r\nTo: hello@example.com\r\nSubject: Hello\r\nMessage-ID: <1@example.com>\r\n\r\nIs this on?'
```

| Folder | What is in it |
| --- | --- |
| `src/` | The Worker: receiving, API, rules, sending ([Hono](https://hono.dev)) |
| `ui/` | The web app ([React](https://react.dev), [Vite](https://vite.dev)) |
| `migrations/` | The database. Add a new file; never change one that has been applied |
| `test/` | Tests, run inside the Workers runtime |

To release a version, write what changed under "Unreleased" in `CHANGELOG.md`, commit, then:

```sh
npm version minor     # or patch, or major: runs the checks, dates the changelog, commits and tags
git push --follow-tags
```

GitHub runs the checks again and publishes the release with the text of the changelog.

Texts are written in Vietnamese in the code and have their English in `ui/en.ts`; the type check fails if one is missing.

## License

[MIT](LICENSE)
