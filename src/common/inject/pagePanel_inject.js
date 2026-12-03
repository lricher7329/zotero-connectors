/*
	***** BEGIN LICENSE BLOCK *****

	Copyright © 2026 Lawrence Richer

	This file is part of a modified version of Zotero Connector. It was added
	on 2026-12-02 and is not part of Zotero.

	This program is free software: you can redistribute it and/or modify
	it under the terms of the GNU Affero General Public License as published by
	the Free Software Foundation, either version 3 of the License, or
	(at your option) any later version.

	This program is distributed in the hope that it will be useful,
	but WITHOUT ANY WARRANTY; without even the implied warranty of
	MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
	GNU Affero General Public License for more details.

	You should have received a copy of the GNU Affero General Public License
	along with this program.  If not, see <http://www.gnu.org/licenses/>.

	***** END LICENSE BLOCK *****

/**
 * Puts the card (pagePanel/pagePanel.html) on pages that are about one article.
 * The background decides whether there is anything to show (Zotero.PagePanel.getPanel).
 */
(function () {
	let isTopWindow = false;
	try {
		isTopWindow = window.top == window;
	}
	catch (e) {}
	if (!isTopWindow) return;

	const FRAME_WIDTH = 280;
	const RETRY_DELAY = 2500;
	let frame = null;
	let retryTimer = null;
	// Closed with the card's x: stays away on this page until the toolbar button asks for it
	let dismissed = false;
	let saveBoxShown = false;

	let creating = null;
	// Resolved once the card has drawn itself and can take messages
	let ready = null;
	let markReady = null;
	const READY_TIMEOUT = 3000;

	function create(force) {
		if (dismissed && !force) return Promise.resolve();
		if (!creating) {
			creating = _create(!!force).finally(() => {
				creating = null;
			});
		}
		return creating;
	}

	async function _create(force) {
		if (frame) return;
		let panel;
		try {
			await Zotero.initDeferred.promise;
			panel = await Zotero.PagePanel.getPanel({ fresh: true, force });
		}
		catch (e) {
			return;
		}
		if (!panel || !panel.show || frame) return;
		dismissed = false;
		clearTimeout(retryTimer);
		ready = new Promise((resolve) => {
			markReady = resolve;
		});
		frame = new Zotero.Frame(
			{
				src: Zotero.getExtensionURL('pagePanel/pagePanel.html'),
				id: 'zotero-page-panel-frame',
				title: 'Offprint',
			},
			{
				// The same corner as the save box, which takes its place while saving
				position: 'fixed',
				top: '15px',
				right: '8px',
				display: saveBoxShown ? 'none' : 'block',
				width: FRAME_WIDTH + 'px',
				height: '40px',
				border: 'none',
				zIndex: '2147483646',
				colorScheme: 'light',
				background: 'transparent',
			}
		);
	}

	Zotero.Messaging.addMessageListener('pagePanel.resize', function (args) {
		let height = Math.min(Math.max(parseInt(args && args[0]) || 0, 30), 560);
		if (frame && frame.frame) frame.frame.style.height = height + 'px';
		// The card reports its height each time it draws
		if (markReady) markReady();
	});
	Zotero.Messaging.addMessageListener('pagePanel.remove', function () {
		if (frame) frame.remove();
		frame = null;
		ready = null;
		markReady = null;
		dismissed = true;
		return true;
	});

	// Called by the save box (progressWindow_inject.js) as it shows and hides
	Zotero.PagePanelInject = {
		onSaveBox(shown) {
			saveBoxShown = shown;
			if (frame && frame.frame) frame.frame.style.display = shown ? 'none' : 'block';
			if (shown) return;
			// The save may have changed what the card should say, or made a card worth showing
			if (frame) Zotero.Messaging.sendToZoteroFrames('pagePanelFrame.refresh', []);
			else create();
		},

		/**
		 * Asked by the save box as a save starts: can the card show it instead? It can when the
		 * page has a card (it is made now if it was closed) and Zotero's plugin answers, since
		 * the plugin is what lets the card file the saved item. Otherwise the save box shows.
		 *
		 * @return {Promise<Boolean>}
		 */
		async takeSave() {
			try {
				if (!frame) await create(true);
				if (!frame || saveBoxShown) return false;
				let panel = await Zotero.PagePanel.getPanel({ fresh: true, force: true });
				let status = panel && panel.status;
				if (!status || status.online === false || status.plugin === false) return false;
				await Promise.race([ready, new Promise(resolve => setTimeout(resolve, READY_TIMEOUT))]);
				return !!frame;
			}
			catch (e) {
				return false;
			}
		},
	};

	// A click on the page outside the card collapses it. Clicks inside the card happen in its
	// own frame and never reach this window.
	window.addEventListener('mousedown', function (event) {
		if (frame && event.isTrusted) Zotero.Messaging.sendToZoteroFrames('pagePanelFrame.collapse', []);
	}, true);
	// The background asks for the card to be opened: a click on the toolbar button for an
	// article already in the library. Make the card now if the page didn't have one yet.
	Zotero.Messaging.addMessageListener('pagePanel.show', async function () {
		if (!frame) {
			await create(true);
			if (frame) await frame.init().catch(() => {});
		}
		return !!frame;
	});

	// Some sites add their citation tags after the first parse, so look again once the page
	// has loaded and a little after that
	function start() {
		create();
		let again = () => {
			if (!frame) retryTimer = setTimeout(() => create(), RETRY_DELAY);
			create();
		};
		if (document.readyState == 'complete') again();
		else window.addEventListener('load', () => again(), { once: true });
	}

	if (document.readyState == 'loading') {
		document.addEventListener('DOMContentLoaded', () => start(), { once: true });
	}
	else {
		start();
	}
})();
