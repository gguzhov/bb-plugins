## What you get

When a message contains a wide Markdown table, bb can let it break out of the chat column. This plugin pins each table to the column width and gives it its own horizontal scrollbar, so the rest of the message stays put.

It has no settings, no pages and no commands. Install it and tables behave differently; uninstall it and bb's default returns.

## How it works

The plugin injects one small style block into the bb page while it is enabled. The rules apply to tables inside bb's Markdown preview: they cap the table wrapper at 100% of the column, clear the side margins used for the breakout, and set `overflow-x: auto` on the inner box. The style block is removed when the plugin is disabled or unloaded.

## Requirements

- bb desktop or web app; no account, network access or other plugin needed.
- The rules match the table wrappers used by bb 0.52 and earlier supported versions. Code blocks and other wide content keep bb's layout.
- Requires bb 0.49 or later. The table layout was verified in bb 0.52 at viewport widths of 375, 768 and 1280 pixels.
