# Money manage

Offline-first expense ledger. Static PWA, encrypted on device, no server. All parsing is deterministic.

## Run
```
npm ci
npm run dev        # add ?testdb to the URL for a separate database + synthetic data button
npm run prepush    # gate, tests, build, gate, dependency audit
```

## Publish (first time)
1. Use a custom domain or a GitHub account that hosts only this app. Pages sites under one account share storage.
2. Set a noreply commit identity so your email stays out of history:
   `git config user.name <handle>` and `git config user.email <id>+<handle>@users.noreply.github.com`
3. `git init -b main`, then `npm run hooks` (enables the pre-push gate).
4. Put personal words the gate must block in `.gate-denylist.local` (one per line, gitignored).
5. Repository Settings -> Pages -> Source: GitHub Actions. For a custom domain, set it there too.

Choose the final URL before entering real data: a new origin starts empty (move with backup/restore).

## Move from the old app
Old app: Settings -> Backup JSON. New app: Settings -> Import old app Backup JSON. Compare the monthly totals shown.

## Tasker / MacroDroid file drop
Trigger on SMS from your bank senders only (or bank/UPI app notifications). Append one line to `inbox.jsonl`:
```
{"v":1,"src":"sms","sender":"<sender>","ts":<epoch seconds>,"body":"<message>"}
```
`body` must be JSON-escaped (quotes, backslashes, newlines). Use `"src":"notif"` for notifications.
Import -> Import inbox.jsonl. Re-importing is safe. The file is plain text: delete it after import.

## Local packs (bank templates and dictionary)
Manage -> Import pack. Never commit these.
```
{ "version": 1, "id": "my-banks",
  "templates": [{ "id": "bank-debit", "version": 1, "institution": "<bank>", "senderKeys": ["<header>"],
    "direction": "debit", "pattern": "regex with (?<amt>...) and optional last4, party, vpa, ref, date, bal",
    "tests": [{ "input": "<redacted sample>", "expect": { "amt": "1.00" } }] }],
  "dictionary": [{ "match": "<word in merchant or UPI id>", "category": "Food" }] }
```
Patterns run on normalised text (`Rs`/`₹` become `INR `, whitespace collapsed).

## Security limits
- Encryption protects data at rest. While unlocked, a malicious extension or a compromised deploy can read everything.
- Lost passphrase and recovery key means lost data. Keep backups off the phone.
- Unlock cooldown slows casual guessing only; a copied database is protected by the passphrase and Argon2id.
- CSP is a `<meta>` tag (Pages allows no headers), so `frame-ancestors` is unavailable.

## Dependencies
Pinned, registry-only. `npm run audit:deps` runs npm audit plus OSV (`osv-scanner` if installed, else the OSV API).
High/Critical blocks. Record accepted Low/Moderate findings here with a review note.

## Test on a phone over Wi-Fi

1. `powershell -ExecutionPolicy Bypass -File scripts/lan-cert.ps1 -Ip <PC Wi-Fi IPv4>`
2. Allow TCP 8443 and 8080 (private network, local subnet) in Windows Firewall.
3. `npm run lan`, then install the printed `ca.crt` on the phone and open the app URL. `?demo` loads fake data with a one-tap wipe.
4. Afterwards remove the certificate from the phone and delete the firewall rule.
