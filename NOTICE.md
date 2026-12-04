# Notice of modification

This repository is **Offprint**, a modified version of [Zotero Connector](https://github.com/zotero/zotero-connectors),
forked on 2026-12-02 from upstream commit `f09d949`. It is not affiliated with or endorsed by
the Corporation for Digital Scholarship. "Zotero" is a registered trademark of the Corporation
for Digital Scholarship.

It is licensed under the GNU Affero General Public License, version 3 or later, the same
licence as the original. See [COPYING](COPYING). The original copyright notices are unchanged.

## Changes

| Date | Change | Files |
|---|---|---|
| 2026-12-02 | Fetch a publisher PDF through the institutional proxy when the saved page offers none | `src/common/proxyPDF.js` (new), `src/common/itemSaver.js`, `src/common/messages.js`, `src/common/zotero.js`, `src/common/preferences/preferences.jsx`, `src/messages.json`, `gulpfile.js`, `test/tests/proxyPDFTest.mjs` (new) |
| 2026-12-02 | Work a queue of items needing PDFs, kept by the Zotero MCP plugin, with rate limits | `src/common/pdfQueueWorker.js` (new), `src/common/proxyPDF.js`, `src/common/zotero.js`, `src/browserExt/manifest.json`, `src/browserExt/manifest-v3.json` (adds the `alarms` permission), `gulpfile.js`, `test/tests/pdfQueueWorkerTest.mjs` (new) |
| 2026-12-02 | Menu items on the toolbar button and page: Go to Publisher with Proxy, Go to Publisher | `src/browserExt/background.js`, `src/common/proxyPDF.js`, `src/messages.json` |
| 2026-12-02 | Library status of the page's article (asked of Zotero on this computer), shown as a badge on a steady toolbar icon | `src/common/pagePanel.js`, `src/browserExt/background.js`, `src/common/messages.js`, `src/common/zotero.js`, `src/messages.json`, `gulpfile.js` |
| 2026-12-02 | A card on article pages: library and PDF state, Add to Library, Get PDF, Open PDF, Show in Library, a collection and tag picker, a settings gear, publisher links. A button click on an article already held opens the card instead of saving a second copy; a click on a tab left stale by an extension reload reloads it first | `src/common/pagePanel.js`, `src/common/pagePanel/*`, `src/common/inject/pagePanel_inject.js`, `src/browserExt/background.js`, `src/browserExt/manifest*.json`, `src/common/messages.js`, `src/messages.json`, `gulpfile.js` |
| 2026-12-03 | On a page with the card, a save is shown in the card and Zotero's save box stays away unless the save fails; the card then offers collections and tags. The card's tag box looks tags up in the library as they are typed. A click on the page outside the card collapses it. Ticking a collection, picking a tag or removing one takes effect at once, with no Apply button | `src/common/inject/progressWindow_inject.js`, `src/common/inject/pagePanel_inject.js`, `src/common/pagePanel.js`, `src/common/pagePanel/*`, `src/common/messages.js`, `src/messages.json` |
| 2026-12-03 | Settings page restyled to match the card: its font, white panel, grey rules and blue buttons. Layout unchanged | `src/common/preferences/preferences.css` |
| 2026-12-03 | Two sources of errors listed against the extension in chrome://extensions removed: a page script left behind by an extension reload or update now goes quiet instead of failing on every message, and the translator page's content security policy allows inline styles so parsing a page no longer reports each one (nothing a style could load is allowed) | `src/browserExt/messaging_inject.js`, `src/browserExt/translateHost/translateHost.html` |
| 2026-12-03 | The proxy PDF finder reads the PDF form of Ingenta Edify sites (Annual Reviews), which have no `citation_pdf_url` tag and no PDF link | `src/common/proxyPDF.js` |
| 2026-12-03 | NCBI hosts (PubMed, PubMed Central) are never sent through a proxy, even if one was associated with them earlier. The General settings pane gains a group for the card: show it, the steady toolbar icon, and clearing the sites where it was hidden | `src/common/proxy.js`, `src/common/preferences/preferences.html`, `src/common/preferences/preferences.jsx`, `src/messages.json` |
| 2026-12-03 | The proxy PDF finder knows Wolters Kluwer journals (journals.lww.com), whose file is at the article's own address under `/pdf/` | `src/common/proxyPDF.js` |
| 2026-12-03 | Renamed to **Offprint**, with its own icon (`icons/offprint.svg`): the extension's name, description, home page, settings titles, English strings that named the extension, the card's logo and the steady toolbar icon. "Zotero" still names the desktop app it saves to. Other languages' strings and the item-type toolbar icons (steady icon off) are Zotero's, unchanged | `src/browserExt/manifest*.json`, `src/messages.json`, `icons/*`, `src/common/images/offprint-*.png`, `build.sh`, `src/common/pagePanel.js`, `src/common/pagePanel/pagePanel.html`, `src/common/ui/ModalPrompt.jsx`, `src/common/api.js`, `src/common/preferences/*.html` |
| 2026-12-03 | A toolbar button update for a tab that has since closed is dropped quietly instead of being listed as an error ("No tab with id") | `src/browserExt/background.js` |
| 2026-12-03 | Version 1.0.0, Offprint's own numbering. Zotero Connector's version-gated migrations are compared with the Zotero Connector version a profile last ran, so they don't run again at every start | `build.sh`, `gulpfile.js`, `src/common/zotero.js` |
| 2026-12-03 | The card shows the top of the first page of a held article's PDF. The file comes from Zotero on this computer (the plugin's `pdfFile` endpoint) and is drawn in the card by a bundled copy of PDF.js (`pdfjs-dist`, Apache-2.0, with its plain-JavaScript JBIG2 and OpenJPEG decoders; licences are copied beside it in `lib/pdfjs`). Pictures are kept for the browser session. A setting turns it off | `src/common/pagePanel/thumbnail.js`, `src/common/pagePanel/pagePanel.*`, `src/common/pagePanel.js`, `src/common/messages.js`, `src/common/zotero.js`, `src/common/preferences/preferences.html`, `src/messages.json`, `build.sh`, `package.json` |
| 2026-12-03 | The remaining Zotero marks on the toolbar button are replaced: the item-type icons (steady icon off) carry Offprint's mark where Zotero's had the red Z, made at build time from Zotero's icons, which are unchanged in `icons/badged`; the plain and Zotero-not-running icons are Offprint's. The Google Docs message about a changed interface no longer sends people to the Zotero Forums | `scripts/offprint-toolbar-icons.py`, `icons/offprint-offline.svg`, `build.sh`, `src/browserExt/background.js`, `src/messages.json` |
| 2026-12-03 | Translated strings name the extension Offprint: `scripts/offprint-locales.py` rewrites Zotero's translations at build time (they are unchanged in the Zotero submodule). Grammar around the name is not adjusted | `scripts/offprint-locales.py`, `build.sh` |
| 2026-12-03 | No report goes to zotero.org. The Report Errors and debug output buttons copy the report to the clipboard, the setting for reporting broken site translators is removed, and any POST to zotero.org's report address is refused wherever it comes from. Whether to ask Zotero's server which Google Docs client to use still follows the old `reportTranslationFailure` preference | `src/common/http.js`, `src/common/errors_webkit.js`, `src/common/connector.js`, `src/common/preferences/preferences.*`, `src/messages.json` |
| 2026-12-03 | The proxy PDF finder follows Wolters Kluwer journals to their new home at www.ovid.com/jnls, where the file is at the article's address under `/pdf/` and needs the title part of the address | `src/common/proxyPDF.js` |
| 2026-12-03 | The card says when a PDF is waiting in the queue rather than being fetched: its place in the queue and, when nothing is being fetched, why (the daily limit, a pause, or fetching turned off) and when it starts again. A PDF asked for from the card goes ahead of the ones agents queued (the plugin orders the queue). The daily limit is a setting | `src/common/pagePanel.js`, `src/common/pagePanel/pagePanel.js`, `src/common/pdfQueueWorker.js`, `src/common/preferences/preferences.jsx`, `src/messages.json` |
| 2026-12-03 | The page scripts are not injected a second time into a frame that already holds them (the cause of "Identifier ... has already been declared" errors); `isIncognito` answers for a message that came from no tab; Zotero finding no open-access copy is logged, not reported as an error; a call about a tab that has since closed no longer surfaces as an uncaught "No tab with id" error; PDF.js warnings while drawing a first-page preview are not printed | `src/browserExt/background.js`, `src/common/pagePanel/thumbnail.js`, `src/common/itemSaver.js` |
| 2026-12-03 | Version 1.1.0: the queue's place and holds on the card, the daily-limit setting, and the error fixes of the same day | `build.sh`, `gulpfile.js` |
| 2026-12-04 | Toolbar button changes (icon, title, badge, enabled) read the browser's error, so a tab that closed in the meantime no longer lists "Unchecked runtime.lastError: No tab with id" | `src/browserExt/background.js`, `src/browserExt/saveWithoutProgressWindow.js`, `src/common/pagePanel.js` |

## Before distributing a build

The extension is named Offprint and uses its own icons. Still Zotero's, and to be dealt
with before a build goes to anyone else:

- Strings in languages other than English are Zotero's translations with the name
  replaced, so the grammar around "Offprint" can be off, and a few inflected forms of
  "Zotero Connector" remain.
- The General and Advanced settings still link to Zotero's documentation and forums in
  places.
- The item-type icons are Zotero's artwork with Offprint's mark added.

Anyone given a build must also be given this notice, the licence (`COPYING`) and the
source, as the AGPL requires.
