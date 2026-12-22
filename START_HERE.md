# Blob — START HERE (v0.2.0)

**Blob is a free, fully local AI buddy for Windows.** A built-in brain (no Ollama
or other programs needed), voice you can talk to, jokes you can enjoy — and
nothing ever leaves your PC.

> v0.2.0 replaces the separate Ollama requirement with an **embedded engine**
> (llama.cpp via node-llama-cpp). One button now makes Blob ready.

---

## What is inside this ZIP?

| Path | What it is |
|---|---|
| `START_HERE.md` | This file |
| `README.md` | Full developer docs |
| `STATUS.md` | Honest build + test results, incl. "NEEDS HUMAN CHECK" items |
| `source/` | Complete application source code |
| `windows-portable/` | The built Windows app — copy anywhere, run `Blob.exe` |
| `delivery/` | Build report, SHA256 checksums, a real screenshot |

---

## Quick start

### Path A — `windows-portable` folder (easiest)

1. Copy the `windows-portable` folder anywhere (USB stick is fine) and run
   **`Blob.exe`**. The dashboard opens.
2. Go to **Setup & Health** and press the big **"Get Blob ready"** button.
   - Downloads the built-in brain (~397 MB for the small model), then loads it
     automatically. Real progress, resume after interruption, integrity check.
   - Optional: download Ears (voice recognition) and Voice (speech) too.
3. Open **Chat** and say hi. Press 🎙 to talk; review the transcript before
   sending. Enable "Speak replies" in Settings → Voice to hear Blob talk.
4. The floating **companion notch** shows Blob's face on your desktop
   (default ON, configurable in Settings → Windows on screen).

### Path B — from source

```powershell
cd source
powershell -ExecutionPolicy Bypass -File scripts/setup.ps1
powershell -ExecutionPolicy Bypass -File scripts/dev.ps1      # run in dev
powershell -ExecutionPolicy Bypass -File scripts/build-windows.ps1  # build
```

---

## What's new in v0.2.0

- **Embedded brain**: chat works with zero extra installs (llama.cpp runs inside
  Blob, in its own sandboxed process). Ollama is now an *advanced* option only.
- **Setup is never lost**: a permanent Setup & Health page + a banner until the
  brain is ready. "Skip" can never lock you out. Re-run it anytime from Settings
  or the tray menu.
- **Dashboard-first**: a real window with Home / Chat / Setup & Health / Settings.
  Closing it goes to the tray. Display modes: Dashboard only, Dashboard + Notch
  (default), or Notch only.
- **Always-on-top is your choice**: separate toggles for the notch and the
  dashboard, both OFF by default. Notch can sit top-center/left/right/bottom.
- **Nicer personality**: Playful / Chill / Professional; the face laughs at
  jokes, gets sleepy if you leave it alone, and the UI is honest that this is a
  small local model.

---

## Using Blob day-to-day

- **Hotkey**: `Ctrl + Alt + Space` summons the notch (change it in Settings).
- **Tray icon**: Open / Chat / Setup & Health / Settings / Pause / Quit.
- **Chat**: type and press Enter; 🎙 = push-to-talk; Stop cancels a reply;
  Retry regenerates; Clear wipes the (memory-only) conversation.
- **Jokes**: with the Playful personality, ask it to tell a joke — Blob's face
  laughs with you.
- **Privacy**: Settings → Privacy (context sharing OFF by default; conversation
  memory OFF by default; delete buttons included).

## Honest notes

- The built-in model is **small** (0.6B or 1.7B parameters). It is great for
  chatting and quick questions, but it can be wrong and doesn't know recent
  events. Blob tells you this in the UI too.
- Voice output (Kokoro) is **English only** — no Tagalog voice exists yet.
  Filipino/Tagalog speech can be *understood* (Whisper) with varying quality.
- First-run model downloads need internet; after that Blob works offline.

## Troubleshooting

| Problem | Fix |
|---|---|
| Chat says "Blob has no brain yet" | Setup & Health → "Get Blob ready" |
| Download interrupted | Press the button again — it resumes where it stopped |
| "Not enough free disk space" | Free up ~500 MB (small model) or ~1.2 GB (bigger) |
| Replies are slow | Use the 0.6B model (Settings → AI); close heavy apps |
| Voice features won't load | Small-RAM machines stay text-only until memory frees up; Setup & Health shows what is loaded |
| Hotkey doesn't work | Another app owns it — change it in Settings → Global hotkey |
| Notch blocks clicks on something behind it | It shouldn't; if it does, move it (Settings → Notch position) |
