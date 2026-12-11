# ProMapper

Turn messy voice notes, meetings, and game nights into clean topic maps and
action lists.

Record live, paste a transcript, or drop in an audio file. No account required
to start, and everything saves locally by default.

**[Try it live at promapper.app](https://promapper.app)**

![ProMapper live topic map and transcript workspace](docs/screenshots/hero-desktop.png)

## What it does

- **Talk or drop audio:** Capture live voice sessions, paste messy notes, or
  upload audio recordings.
- **Living topic map:** Organizes rambling conversations into clean summaries,
  speaker threads, action checklists, and an interactive node board.
- **Share & export:** Export clean notes, Markdown, slides, or high-res PNG
  snapshots straight from the board.

## Run it locally

```bash
git clone https://github.com/pibulus/promapper.git
cd promapper
deno task start
```

Copy `.env.example` to `.env` if you want to connect your own transcription and
map keys locally.

## Deep dive

- Built with Deno and Fresh. Additional specs and screenshots live in
  [`docs/`](./docs/).

## License

[MIT](LICENSE). Built by [Pablo](https://madebypablo.app) in Melbourne and
Bangkok.
