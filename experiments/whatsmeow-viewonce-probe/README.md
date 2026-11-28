# Whatsmeow once-view probe

This is a **separate, minimal diagnostic companion**, not a replacement for Nexus-WA and not a production bot.

Nexus-WA uses Baileys, a Node.js implementation of the WhatsApp multi-device protocol. This probe uses [whatsmeow](https://github.com/tulir/whatsmeow), an independent Go implementation of the same protocol. It exists to answer one narrow question using only test media sent between accounts you control:

> Does WhatsApp supply a usable once-view media envelope to a newly paired whatsmeow companion?

It does **not** download, forward, save, display, retry, or request once-view media. It records only safe availability metadata:

- `unavailable_from_server` — WhatsApp supplied no ciphertext/content to the companion.
- `payload_missing_media_metadata` — a once-view envelope arrived but lacks a media key or direct path.
- `usable_payload_received` — a once-view envelope included both a media key and direct path.

The last result means only that the server supplied a usable payload to that companion. It does not automatically mean Nexus is defective: companion registration/profile and WhatsApp server fanout can differ.

## Requirements

- A Linux Kerit host with **Go 1.26+** and a working C compiler (`gcc`) for the SQLite driver.
- A separate, freshly linked WhatsApp companion slot. Do not reuse or copy Nexus-WA's `data/auth` directory, database, QR image, session, or backup.
- Two accounts that you control for the test: one sends a new once-view item; the account paired to this probe receives it.

This dependency is pinned to whatsmeow commit `c386243a72ba` (7 October 2026) so the test does not float with later protocol changes.

## Build on Kerit

Upload this entire folder to a new directory outside the Nexus checkout, for example `~/nexus-whatsmeow-viewonce-probe`.

```sh
cd ~/nexus-whatsmeow-viewonce-probe
go version
# Generates go.sum on the local test host and fetches the pinned dependencies.
go mod tidy
CGO_ENABLED=1 go build -trimpath -o nexus-whatsmeow-once-probe .
./nexus-whatsmeow-once-probe
```

Do not run it as root. Do not run it under Nexus's supervisor or in Nexus's working directory.

On first start, it writes a fresh QR PNG locally to:

```text
~/.nexus-whatsmeow-once-probe/linking-qr.png
```

The file is atomically replaced when WhatsApp refreshes it, restricted to mode `0600`, expires with that QR, and is removed after successful linking, timeout, or clean shutdown. Open it only through Kerit's private local file viewer. Never paste a pairing code, QR image, session ID, database, or QR contents into chat, a web page, a ticket, or a log.

## Controlled test

1. Keep Nexus-WA unchanged and connected. This lets the same test message reach both companions.
2. Start this probe and scan its local QR through WhatsApp's normal **Linked devices → Link a device** flow.
3. From a second account you control, send one brand-new once-view image to the paired account.
4. Do not open, reply to, quote, forward, or manually re-request that message. Wait for the probe to write its local result.
5. Repeat with a short video and voice note, each as a new once-view item.
6. Stop the probe with `Ctrl-C`.

The latest safe result is stored locally at:

```text
~/.nexus-whatsmeow-once-probe/latest-observation.json
```

It intentionally contains no phone number, JID, message ID, media key, URL, direct path, QR data, or message content.

## Interpret the result

| Probe result | Nexus result | Conclusion |
| --- | --- | --- |
| `unavailable_from_server` or no usable payload | Nexus unavailable marker | Strong cross-library evidence that WhatsApp withheld the payload from Web-class companions. |
| `usable_payload_received` | Nexus unavailable marker | Do not call Nexus broken yet. Preserve the safe result and compare companion profile/registration before changing Nexus. |
| `usable_payload_received` | Nexus usable payload | Server supplied content to both; investigate only normal handling differences. |

## Cleanup

Stop the process, then unlink the probe companion in WhatsApp's Linked devices settings. If the test is complete, remove only this probe's own private directory:

```sh
rm -rf ~/.nexus-whatsmeow-once-probe
```

That directory is separate from Nexus-WA. Do not delete or alter any Nexus session, database, backup archive, or the pre-test source backup.
