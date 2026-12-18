## What you get

- A PDF viewer for `.pdf` files in workspaces, host folders and thread storage. It shows up in the file tab's "Open with" menu as "PDF to chat".
- Select text in the document and a small bar with **Add to chat** and **Copy** appears at the end of the selection. The bar and the boxes below stay inside the PDF pane, also when the right panel is narrow.
- **Copy** puts the selected text on the clipboard as clean lines and shows "Copied" on the button; the selection stays.
- **Add to chat** opens a small box with the quoted text, the page number and an optional prompt (up to 4000 characters), and a **Send to chat** button.
- Press Enter to send, Shift+Enter for a new line, Escape to close the box without sending.
- The message goes out in this form: the file path, `Page N`, the selected text as a quote, then your prompt. If the assistant is still replying, the message is queued and sent after the current reply.
- Whatever you had typed in the composer is put back after the quote is sent, so a half-written message is not sent along with it.

## Reading and zoom

- Zoom from 25% to 500%: trackpad pinch, Cmd/Ctrl + mouse wheel, or Cmd/Ctrl with `+`, `-` and `0`. The toolbar has `-`, `+` and a Fit button for fit-to-width.
- Pages are drawn only when they are near the visible area, and PDF parsing runs in a web worker, so long documents do not freeze bb.
- The last three opened PDFs (up to 96 MB in total) are kept in memory and revalidated on reopen, so switching back is quick.
- Links in the PDF are clickable. A web link opens the way your bb is set to open links: in the in-app Browser or in your regular browser. A table-of-contents link scrolls to its page. Hover a link to see where it leads.
- Only web and mail links open; links that would run scripts or launch files are ignored.

## Files and errors

- When the PDF changes on disk while its tab is open (for example, an agent rebuilt it), a blue **Update PDF** button appears in the toolbar within about 2 seconds. Clicking it loads the new version and keeps your zoom and page; the old version stays on screen until the new one is ready. After that the toolbar says **Updated**. Leave the chat and come back: the PDF opens on the same page, with **Updated** in the toolbar if it changed meanwhile. The open document never reloads by itself. The check runs only while the tab is visible and asks bb for one byte, so it never downloads the file. A deleted or half-written file does not show the button; if the new version cannot be opened, the old one stays with the button and the reason.
- Show in Finder reveals the file on disk. If a PDF fails to load, the tab shows the reason with Retry and Open in default app.
- Clear messages for a damaged file, a password-protected PDF, a response that is not a PDF, and files over 200 MB.

## Requirements

- bb 0.49 or newer.
- The file must be on the machine bb runs on. Remote-only files cannot be revealed in Finder.
- The interface text is English only.
- The plugin has no settings.

## First step

Open any PDF as a file tab, select a sentence and click **Add to chat** or **Copy**. If another opener is chosen for PDF files, pick "PDF to chat" in the tab's "Open with" menu or under Settings, Files.
