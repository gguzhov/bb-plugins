# Notch Bar for bb

Notch Bar puts a thin black strip around the camera notch of a MacBook and shows what your bb agents are doing, on top of any app:

- **Collapsed strip:** a small robot and a ring that fills as tasks are completed across all plans. The mascot moves while open plans have unfinished tasks and stays still when none remain.
- **Panel on hover:** the number of remaining tasks and projects in work, plus one row per thread that has a plan: project icon, the task in work and its time, and a track of coloured blocks, one per task. Filters All / Working / Paused. Click a row to see the tasks by queue with time and executor; the arrow or "Open thread" opens the thread in bb.
- **Messages at the notch:** when a thread finishes, fails or waits for your answer, the strip grows into a short message for a few seconds.
- **Project completion:** when all tracked plans for a project finish and its work stops, the banner shows the mascot, the completed/planned count, confetti and a selectable macOS sound.
- The strip hides when no thread has a plan.

Plans come from the Working Thread plugin (`task-queue`): the lead agent keeps a plan of queues and tickets there, and Notch Bar counts them.

It is a bb plugin (`genidev-touchbar`, TypeScript) with a native helper (Swift, AppKit and SwiftUI) that draws the strip. The plugin builds the summary; the app reads it from bb over HTTP on 127.0.0.1.

**The app's labels (panel, menu, messages) are in Russian for now.** The plugin, its CLI and this README are in English.

## Requirements

- bb 0.51 or later.
- macOS 13 or later on a MacBook with a camera notch. On a screen without a notch the strip shows as a pill at the top centre.
- Xcode Command Line Tools (`xcode-select --install`): the app is built from source on your Mac with `swiftc`.
- The Working Thread plugin (`task-queue`) for plans. Without it the strip stays hidden.
- Optional: the Project Icons plugin (`genidev-project-icons`) for thread and executor pictures. Without it rows show letter badges.

## Install and control

Install or enable the Notch Bar plugin in BB. On a Mac where BB runs in the logged-in desktop session, the plugin builds its Swift helper once (requires Xcode Command Line Tools) and runs it while the plugin is enabled. Toggle **Показывать Notch Bar** in the plugin's BB settings.

```sh
bb genidev-touchbar status [--json]
bb genidev-touchbar snapshot [--json]
bb plugin config genidev-touchbar set nativeEnabled false
```

The helper reads BB on localhost and uses your existing mascot frames in `~/Library/Application Support/bb-touchbar/mascot/`. It logs to `~/Library/Logs/bb-touchbar.log`.

## What is in the summary

Project, thread and plan titles, the current task and ticket titles, executor names from the plan, counts and times. No message text, prompts or file paths.

## Limits

- macOS only, and the app is built locally; there is no signed download.
- The app's interface is in Russian.
- Work time counts agent turns since the plan appeared; waiting for your answer is not counted.
- The strip covers the menu bar around the notch; a setting in its menu keeps it off menu bar icons.

## Development

```sh
npm run typecheck && npm test && npm run build
native/build.sh --helper "$PWD/native/build/bb-notch-bar"
native/build/bb-notch-bar --selftest
```

Architecture and design notes (in Russian): [ARCHITECTURE.md](ARCHITECTURE.md), [DESIGN.md](DESIGN.md), [features/notch-strip.md](features/notch-strip.md). Russian README: [README.ru.md](README.ru.md).
