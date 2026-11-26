# Local QR re-link

Use this runbook only when you intentionally want to re-link the existing WhatsApp account by scanning a QR. It keeps the QR as a short-lived PNG on the Kerit host; it does not print QR data or request a phone-number pairing code.

This is the normal **Web** companion flow. It does not select the experimental Android/Business companion profile.

## What the application does

`npm run qr` starts the bot in observe mode with a scan-only override:

- ignores `WA_PAIRING_NUMBER` for that process, so no pairing code is requested or logged;
- writes the current QR image to `~/nexus-wa-linking-qr.png` for the user running the process;
- creates/replaces the image atomically with mode `0600` whenever WhatsApp refreshes the QR;
- deletes it after about 70 seconds, after a successful link, or when the process stops; and
- suppresses Telegram QR forwarding for this scan-only invocation.

The QR image is a short-lived login credential. Do not copy it into chat, logs, shell output, tickets, or a remote clipboard.

## Kerit procedure

Run these commands as the same unprivileged account that owns the Kerit checkout. Substitute the actual checkout location only if it is not `~/WABot`.

1. Stop Kerit's normal Nexus service using its existing supervisor command. Do not run a second Nexus process while the service is still connected.
2. Update only the checked-out source, then install its locked dependencies:

   ```sh
   cd ~/WABot
   git pull --ff-only
   npm ci --omit=optional --omit=dev
   ```

3. Preserve the *active* session directory by moving it aside, rather than deleting it. The default is `data/auth`; if `WA_SESSION_DIR` is set in Kerit's `.env`, use that directory instead. Leave the existing database in place so the normal startup does not restore the prior session from a remote vault. Do not alter any existing backup archives.

   ```sh
   stamp=$(date -u +%Y%m%dT%H%M%SZ)
   mv -- data/auth "data/auth.relink-${stamp}"
   install -d -m 700 data/auth
   ```

4. Start the local-only QR flow:

   ```sh
   npm run qr
   ```

   The current image is `~/nexus-wa-linking-qr.png`. Open that file locally on Kerit (or view it through Kerit's existing private console/file viewer), then scan it in WhatsApp: **Settings → Linked devices → Link a device**. Do not render it with a terminal command that prints its contents and do not transmit the image elsewhere.

5. Keep that process running until it reports that it connected. The image is removed automatically on connection. Stop it cleanly, then start Kerit's usual supervisor again.

If the QR expires before scanning, wait for the file to be refreshed and open it again. If linking is abandoned, stop the process; the image is removed. The saved pre-link session directory remains available only as a rollback artifact and should be protected like other credentials.

## Verification

After the normal service is started again, verify that the QR file is absent without displaying its contents:

```sh
test ! -e ~/nexus-wa-linking-qr.png && echo 'local QR removed'
```

A standard Web re-link refreshes the companion session. It does not guarantee that WhatsApp will deliver server-withheld view-once media to the companion.
