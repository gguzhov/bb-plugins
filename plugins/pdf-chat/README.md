# PDF to chat

Read PDF files in bb, zoom, and send selected text to chat or copy it.

Links in a PDF are clickable. Web links open through bb's `useBbNavigate().openUrl`, so they follow this client's browser preference (the in-app Browser or the external one); internal links scroll to their page. Only `http:`, `https:` and `mailto:` links get a click target; annotation actions are never run.

While a PDF tab is visible, the viewer checks every 2 seconds whether the file changed on disk: a conditional GET with the loaded version's ETag and `Range: bytes=0-0` (304 means unchanged, 206 with a new ETag means changed; 404 or 409 is ignored). When it changed, a blue **Update PDF** button appears in the toolbar; clicking it reloads the document in place, keeping the zoom and the reading position. Nothing reloads automatically. bb rebuilds the tab when you switch chats, so the viewer remembers the page of each PDF for the session: it reopens where you left it, and shows **Updated** when the file changed meanwhile.
