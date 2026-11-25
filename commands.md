# Nexus-WA command quick reference

This is the compact reference for the **57-command** Nexus-WA build. Commands use the `.` prefix shown below. In observe mode, replies are limited to the configured owner; commands that could send a message remain subject to the outbound safety controls.

**Access:** **Owner** means the sender must match an identity in `OWNER_JIDS`; WhatsApp PN/LID alternates carried with a message are accepted. **Anyone** means the command is not owner-only. Public `.ai` replies are built into live mode; fixed safeguards are described below.

> For complete examples, guided flows, scheduling grammar, privacy limitations, and troubleshooting, see [`docs/COMMANDS.md`](docs/COMMANDS.md).

## All commands

| Command | Aliases | Access | Purpose |
|---|---|---|---|
| `.agenda` | — | Owner | View pending sends or decide missed jobs |
| `.ai` | `.gpt` | Anyone in live mode | Ask AI or analyse one replied-to text/image; the linked main account may use `.ai <n>` context; controller has `-check-` and blocklist controls |
| `.aiprovider` | `.aiorder` | Owner | Show or set AI provider priority (1 = tried first, the rest are fallbacks) |
| `.antidelete` | `.ad`, `.deleted`, `.deletes` | Owner | Toggle deletion capture/alerts and review history |
| `.archive` | `.media` | Owner | List locally archived media |
| `.ask` | — | Owner | Ask about explicitly selected direct-chat history |
| `.audioxray` | `.ameta` | Owner | Inspect voice/audio codec, duration, and tags |
| `.audit` | `.log` | Owner | Review bot actions |
| `.backup` | `.export` | Owner | Create an encrypted local backup or list backups |
| `.blocked` | `.blockcheck` | Owner | Review suspected blocks (never certain) |
| `.calc` | `.calculate` | Anyone | Solve safe arithmetic locally; AI handles algebra/word equations and `--process` |
| `.clean` | `.stripmeta` | Owner | Return a metadata-clean JPEG/PNG/WebP document |
| `.contact` | `.contacts` | Owner | Save, list, rename, or remove persistent contact labels used in alerts |
| `.digest` | `.summary`, `.briefing` | Owner | Summarize recent activity |
| `.docxray` | `.docmeta`, `.pdfxray` | Owner | Inspect PDF/Office metadata, links, and macro markers |
| `.draft` | `.reply` | Owner | Draft a reply; never sends it |
| `.edits` | `.edited` | Owner | Review edited messages |
| `.env` | — | Owner | Change approved AI settings/owners; secret entry stays private |
| `.file` | `.filexray` | Owner | Compare a file name/type against its binary signature |
| `.fingerprint` | `.hash` | Owner | Hash media and compare local visual/exact fingerprints |
| `.forget` | `.reset` | Owner | Clear this chat’s in-memory AI history |
| `.forward` | `.fwd` | Owner | Show a cached message in the current chat |
| `.groups` | `.grouplog` | Owner | Review recent group membership changes |
| `.health` | `.info`, `.runtime` | Owner | Runtime health: mode, uptime, sessions, queue, anti-delete |
| `.help` | `.h`, `.commands`, `.menu` | Anyone | Show available commands |
| `.imagine` | `.image`, `.img`, `.draw` | Anyone in live mode | Generate a fresh image from a text prompt (Cloudflare Workers AI) |
| `.intro` | — | Owner | Send the Nexus introduction in the current chat |
| `.jobs` | `.schedules` | Owner | List, edit, or cancel schedules |
| `.md` | `.metadata`, `.xray` | Owner | Reveal embedded media metadata; add `full` for a text attachment |
| `.note` | `.n` | Owner | Save/list/delete notes |
| `.panic` | `.stop`, `.halt` | Owner | Halt or resume all outbound messages |
| `.ping` | `.p`, `.latency` | Anyone | Show estimated response time and concise runtime state |
| `.presence` | `.lastseen`, `.online` | Owner | Review recorded presence |
| `.qr` | `.decodeqr` | Owner | Decode QR from a replied image/sticker |
| `.receive` | `.recieve` | Owner | Inspect cached inbound messages in the current owner chat |
| `.remind` | `.reminder` | Owner | Schedule a recipient-specific reminder |
| `.restart` | `.reboot` | Owner | Restart the Termux bot, or show the safe Kerit panel restart path |
| `.save` | `.asfile`, `.download` | Anyone | Return replied media as a downloadable document |
| `.schedule` | `.sched` | Owner | Schedule a WhatsApp message |
| `.search` | `.find`, `.q` | Owner | Search the local message cache |
| `.sessions` | `.numbers`, `.linked`, `.accounts` | Owner | List linked numbers/sessions |
| `.status` | `.statuses` | Owner | List statuses received while online; type a number to send one here |
| `.sticker` | `.s`, `.stick` | Anyone | Convert an attached image to a sticker |
| `.summarize` | `.summarise`, `.tldr` | Owner | Summarize cached messages in the current chat |
| `.timeline` | `.when` | Owner | Show embedded capture/creation/modification dates |
| `.todo` | `.task` | Owner | Save/list/complete tasks; optionally set a personal reminder |
| `.transcribe` | `.stt` | Owner | Transcribe captioned audio or audio you reply to |
| `.translate` | `.tr` | Anyone | Translate supplied text or the last cached message |
| `.trigger` | `.triggers` | Owner | Configure keyword auto-replies (off by default) |
| `.update` | `.upgrade` | Owner | Check GitHub and safely fast-forward a Termux or Kerit source deployment |
| `.vault` | `.backup-remote` | Owner | Check/test/push the configured remote vault |
| `.videoxray` | `.vmeta` | Owner | Inspect video tracks, codec, and tags |
| `.viewonce` | `.vo` | Owner | Control or review view-once capture |
| `.vision` | `.describe`, `.ocr`, `.visual` | Owner | Describe/OCR a captioned or replied image |
| `.watch` | `.watchers` | Owner | Show/toggle passive watchers |
| `.webhook` | `.hooks` | Owner | Add/list/remove outbound webhooks |
| `.where` | `.gps`, `.geotag` | Owner | Link GPS embedded in a replied image |

## Common usage reminders

- Use **`.vision`**, `.describe`, `.ocr`, or **`.visual`** with an image caption or by replying to one normal image with the command. Vision uses the configured Groq-first route, with OpenRouter only as its fallback; Gemini is not used.
- Use **`.sticker`** as the caption of an attached image; it is not a text-only command. The FFmpeg conversion now uses a portable transparent padding color.
- Reply to ordinary media with `.save` to receive an unchanged, downloadable document; it works especially well for WhatsApp voice notes. View-once media is intentionally excluded.
- Owner-only `.md`, `.where`, `.file`, `.docxray`, `.videoxray`, `.audioxray`, `.qr`, `.fingerprint`, `.timeline`, and `.clean` process only the replied file locally—no AI/upload is involved. They enforce a 25 MB input limit; QR/fingerprint scans also reject images above 16 million pixels before decoding. GPS or camera details appear only if the shared file still contains them.
- **`.status`** lists statuses. Use **`.health`** for bot/runtime health.
- In live mode, public `.ai` works in DMs/groups without `PUBLIC_AI_*` or `SELF_AI_COMMANDS` settings. It sends only the question, or exactly one quoted text/caption/image when invoked as a reply; public users cannot request cached history.
- Use `.imagine <prompt>` (aliases `.image`, `.img`, `.draw`) to make one fresh image. It requires the controller to set `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` privately; it sends only the prompt to Cloudflare Workers AI and does not archive the generated image locally. Public use is limited to 3 images/sender/day and 30 images/day; the AI blocklist also applies.
- The linked main account may use `.ai <question>` and `.ai <n> <question>` in any direct chat/group. Normal outgoing text remains ignored; replayed commands are deduplicated. The spare controller can use `.ai -blist- <number>` / `.ai -wlist- <number>` from any owner chat to manage the persistent AI blocklist.
- `.calc <equation>` evaluates safe arithmetic locally. Algebra, word equations, and `.calc <equation> --process` use the configured AI; replies show `🧮 Equation Solved Using Calc`, the equation, and a bold answer.
- Owner-only `.intro` sends the fixed Nexus introduction into the chat where it is invoked; a configured linked owner may use it in any chat.
- On Kerit, set `ALLOW_LIVE_WITHOUT_TELEGRAM=true` only with the spare controller number in `OWNER_JIDS`. Set `NEXUS_HOST=kerit` only for a Git checkout; after `.update`, use the panel **Restart** button.
- Use `.help` for the clean sorted menu, or `.help <category>` for detailed syntax. The current `commands.md` reference is attached as a document reply to the menu.
- Any identity configured in `OWNER_JIDS` can run owner commands from its own WhatsApp chat; the bot does not require the linked account’s self/You chat.
- Do not put secrets, pairing codes, API keys, session files, or raw logs into a chat command.
