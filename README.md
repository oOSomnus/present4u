# Present4U: auto-presenter for reveal.js

A Chrome extension that presents any [reveal.js](https://revealjs.com) deck for you. It reads each slide's speaker notes aloud, in whatever language they're written in, and then moves to the next slide. Speech comes from either Chrome's built-in voices or **Kokoro-82M**, a natural-sounding neural voice model that runs locally on your computer. Kokoro sends nothing online and has no per-use cost.

- **Auto mode**: reads the notes, steps through fragments, waits, then goes to the next slide, until the end of the deck (or it loops).
- **Manual mode**: turn off *auto-advance* and move through the deck yourself with the arrow keys, clicks or the panel. Each slide you land on is read aloud.
- **Adjustable**: speed, pitch, volume, tone presets (Calm, Neutral, Energetic, Deep), pause between slides, time spent on slides without notes, fragment handling, looping, and a preferred voice for each language.
- **Multi-language**: detects the language of each slide's notes and picks a matching voice. You can also set the language per slide.
- **Kokoro language packs**: install only the languages and voices you need: English (US/UK), Spanish, French, Italian, Brazilian Portuguese, Hindi, Japanese and Mandarin. Any other language falls back to the Chrome voice automatically.
- **Audio cache**: Kokoro audio is generated once and kept, up to a size limit you set (oldest-used audio is deleted first). Changing the speed never regenerates audio. The next slide is prepared in the background, and one button generates a whole deck in advance, with its own progress window. A finished deck is saved as one file you can import back later.
- Captions for the current sentence, a floating control panel, keyboard shortcuts and a toolbar badge.

## Install

```bash
npm install          # fetches kokoro-js, espeak-ng, pinyin-pro, kuromoji
npm run build        # bundles them into extension/vendor/ (Chrome extensions must ship their own code)
```

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and pick the `extension/` folder.
3. To use it on local decks (`file://…`), open the extension's **Details** page and turn on **Allow access to file URLs**.

Open any reveal.js page. The panel appears in the bottom-left corner. Press ▶.

> Chrome only allows its built-in voices after you have interacted with the page once. If you start narration from a keyboard shortcut before clicking anything, a red banner asks for one click. Kokoro audio doesn't have this restriction.

## Kokoro voices

Open the settings page: the ⚙ button on the panel, or *Manage Kokoro languages & voices* in the popup.

1. **Model**: *Standard* (92 MB, recommended) or *High quality* (326 MB, best with a GPU). It is downloaded once and shared by all languages.
2. **Languages**: open a language, tick the voices you want (about 0.5 MB each) and click *Download*. Japanese also downloads a 20 MB dictionary, needed to read kanji.
3. Installing the first language switches the engine to Kokoro. You can switch back at any time in the panel, popup or settings.

During a presentation, each slide is routed by its language. A slide in an installed Kokoro language is read by Kokoro. Any other slide, such as Korean or German, or a language you haven't installed, is read by the Chrome voice. If Kokoro fails on a slide, the rest of that slide is read by the Chrome voice and the panel shows a notice.

**Speed.** With the *High quality* model, Kokoro runs on your GPU (WebGPU) when one is available, and otherwise on the CPU. The *Standard* model always runs on the CPU, because the 8-bit model produces garbled speech on WebGPU. On a CPU it can be slower than real time. A spinner reading "Preparing Kokoro audio…" appears while a sentence is being generated. To keep that short:

- **CPU threads** (settings page): *Automatic* uses up to 4 threads (fewer on small machines). More threads rarely help: on a 12-core test machine, going from 4 to 8 or 10 threads changed nothing, while 1 thread was a third slower. Lower it if you want to keep cores free.
- The first sentence of each slide is cut at a natural break (a comma, or before "and", "because", …) when it is long, so speech starts sooner. The next four sentences are generated while the current one plays.
- **GPU**: the settings page says whether Chrome found a usable GPU. Chrome running inside WSL (WSLg) or a virtual machine usually has none; Chrome on the Windows side does.
- Before presenting on a slow machine, use **Generate audio for this deck** in the popup (see [Deck audio](#deck-audio) below). After that, every slide plays instantly from the cache. The popup suggests this when recent generation was slower than real time.

The settings page shows the measured generation speed for your current settings.

**Tone with Kokoro.** Speed and the tone presets work as usual. Pitch has no effect on Kokoro voices (the slider is greyed out), so choose a different voice instead.

## Deck audio

**Generate audio for this deck** (toolbar popup) opens a small window for that deck. It shows how many sentences are already cached and how long the rest will take. Press *Generate* and the window shows progress live: overall progress, speed and time left, the sentence being generated, and a row per slide.

- Generation runs in the extension's background engine. Closing the popup or the window doesn't stop it; open the window again from the popup to see where it is.
- **Saving.** Choose a folder once (*Choose folder…*). Every finished deck is then saved there automatically as one file, `<deck title> - <id>.p4uaudio`. Chrome sometimes asks you to confirm access to the folder again; the window then shows a one-click *Save to "…"* button.
- **Restoring.** The file holds every sentence's audio together with its text, voice and language. If the cache has been cleared, or you're on another computer, the window offers *Restore from saved file* before generating. *Import audio file…* (in the window or on the settings page) loads a file from anywhere. Audio made by an older version of the phoneme conversion is skipped on import and generated again.
- The file is meant for importing back into Present4U, not for playing on its own.
- A deck larger than the cache limit can lose its first sentences before the file is written; the window warns you when a deck is close to the limit.

## Try the demo

```bash
cd demo && python3 -m http.server 8000
# open http://localhost:8000/index.html   (global Reveal: full API mode)
# open http://localhost:8000/module.html  (ES-module deck: compatibility mode)
```

## Controls

| Where | What |
|---|---|
| Floating panel | prev / play-pause / stop / next, *Read this slide*, speed, pitch, tone, pause, engine, language, voice, auto-advance, captions, loop. Drag it by its header; **–** minimises it; ⚙ opens settings. |
| Toolbar popup | Engine, deck pre-generation, volume, "no notes" time, fragment mode, fragment step gap, panel position, a voice tester, and reset. |
| Settings page | Kokoro model and language packs, GPU/CPU choice, audio-cache limit and statistics, and all narration settings. |
| Shortcuts | `Alt+Shift+P` start/stop · `Alt+Shift+Space` pause/resume · `Alt+Shift+R` read current slide · `Alt+Shift+A` toggle auto-advance. Change them at `chrome://extensions/shortcuts`. |

While narration is on, any slide change you make (arrow keys, clicks, the overview, the panel) interrupts the current reading and starts reading the new slide.

## Writing notes

Present4U reads standard reveal.js speaker notes:

```html
<section>
  <h2>Hello</h2>
  <aside class="notes">These notes are read aloud.</aside>
</section>

<section data-notes="Notes given as an attribute work too."></section>
```

Markdown decks work too: `Note:` blocks become `<aside class="notes">`.

Optional extras:

| Syntax | Effect |
|---|---|
| `[pause 2]`, `[pause 500ms]`, `[pause]` inside notes | Silent pause of 2 s, 500 ms, or 1 s by default |
| `<aside class="notes" lang="es-ES">` | Language of these notes |
| `<section data-ap-lang="ja-JP">` | Language for this slide (overrides detection) |
| `<section data-ap-rate="1.3" data-ap-pitch="0.8">` | Speed and pitch for this slide |
| `<section data-ap-pause="3">` | Seconds to wait after this slide (overrides the global pause) |
| `<section data-ap-skip>` | Don't read this slide; move straight on |

How the language is chosen for each slide: `data-ap-lang`, then the notes' `lang` attribute, then the *Language* setting if it is fixed, then automatic detection, then `<html lang>`.

## How it works

```
extension/
  background.js            service worker: shortcuts, badge, injection, relay to the engine
  content/bridge.js        isolated-world script: finds .reveal, storage, language detection, engine relay
  content/core/            settings, text chunking, language/voice matching, reveal adapters,
                           Chrome speech wrapper, router (Kokoro vs Chrome), presenter state machine
  content/ui/panel.js      floating panel + captions (closed Shadow DOM)
  offscreen/               hidden extension page: runs the engine, queues jobs, caches and plays audio
  kokoro/engine.worker.js  model loading + synthesis (WebGPU or WebAssembly)
  kokoro/g2p/              text → phonemes per language (see below)
  kokoro/catalog.js        downloadable packs; kokoro/packs.js installer; kokoro/cache.js audio cache
  kokoro/bundle.js         .p4uaudio deck audio files; kokoro/folder.js the chosen save folder
  deck/                    deck audio window: whole-deck generation progress, save, restore
  options/                 settings page (language packs, model, cache)
  popup/                   quick settings + remote control
  vendor/                  generated by `npm run build`
```

**Language packs.** Chrome extensions can't download code, so the JavaScript and WebAssembly parts ship inside the extension. Only data is downloaded: model weights and voices from Hugging Face, and the Japanese dictionary from jsDelivr. Downloaded files are stored under their original URLs, which is where the Kokoro library looks first, so it never downloads anything on its own.

**Turning text into phonemes.** Kokoro reads phonemes, not text. Each language needs its own conversion step, ported from [misaki](https://github.com/hexgrad/misaki), Kokoro's official converter:

| Language | How |
|---|---|
| English | kokoro-js' built-in English pipeline |
| es, fr, it, pt-BR, hi | espeak-ng (WebAssembly) with misaki's post-processing. Matches misaki exactly. |
| Chinese | pinyin-pro + Chrome's word segmentation + misaki's pinyin→IPA tables. Matches misaki at about 99.5%. English words inside Chinese notes use kokoro-js' English phonemizer (see below). |
| Japanese | kuromoji readings + misaki's kana→IPA table and spacing rules. Matches misaki at about 98.8%; the differences are alternative dictionary readings such as 私 わたし/わたくし. |

**English inside Chinese notes.** misaki's converter for the v1.0 Chinese voices passes non-Chinese text through unchanged, so an English word such as "Python" reached the model as raw letters and was read as if they were phonetic symbols. Present4U phonemizes those words with the same English converter the English voices use. They are now pronounced as English words, though a Chinese voice still gives them a slight Chinese accent: those voices were trained almost entirely on Chinese speech.

## Tests

```bash
npm test                                         # unit + G2P golden tests (Node ≥ 20)
CHROME=/path/to/chromium npm run test:e2e        # Chrome-voice flow in headless Chromium
CHROME=/path/to/chromium npm run test:e2e:kokoro # Kokoro: install packs, routing, cache, fallback
```

- The browser tests drive the real extension over the DevTools protocol, with Chrome's `speechSynthesis` stubbed.
- They need Chromium or Chrome for Testing, because branded Chrome 137 and later ignores `--load-extension`.
- The Kokoro test downloads the model once (92 MB) into `node_modules/.cache/present4u-e2e/` and serves it from a local mirror.
- `scripts/make-g2p-fixtures.py` regenerates the golden phoneme files from misaki.

## Licences

Kokoro-82M weights, kokoro-js, transformers.js and kuromoji are Apache-2.0; pinyin-pro and misaki's tables are MIT. **espeak-ng is GPL-3.0.** It is bundled for Spanish, French, Italian, Portuguese and Hindi, so distributing the built extension carries GPL obligations.
