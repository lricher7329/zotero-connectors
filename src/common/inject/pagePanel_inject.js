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

	let creating = null;

	function create() {
		if (!creating) {
			creating = _create().finally(() => {
				creating = null;
			});
		}
		return creating;
	}

	async function _create() {
		if (frame) return;
		let panel;
		try {
			await Zotero.initDeferred.promise;
			panel = await Zotero.PagePanel.getPanel({ fresh: true });
		}
		catch (e) {
			return;
		}
		if (!panel || !panel.show || frame) return;
		clearTimeout(retryTimer);
		frame = new Zotero.Frame(
			{
				src: Zotero.getExtensionURL('pagePanel/pagePanel.html'),
				id: 'zotero-page-panel-frame',
				title: 'Zotero',
			},
			{
				position: 'fixed',
				bottom: '16px',
				right: '16px',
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
	});
	Zotero.Messaging.addMessageListener('pagePanel.remove', function () {
		if (frame) frame.remove();
		frame = null;
		return true;
	});
	// The background asks for the card to be opened: a click on the toolbar button for an
	// article already in the library. Make the card now if the page didn't have one yet.
	Zotero.Messaging.addMessageListener('pagePanel.show', async function () {
		if (!frame) {
			await create();
			if (frame) await frame.init().catch(() => {});
		}
		return !!frame;
	});

	// Some sites add their citation tags after the first parse, so look again once the page
	// has loaded and a little after that
	function start() {
		create();
		let again = () => {
			if (!frame) retryTimer = setTimeout(create, RETRY_DELAY);
			create();
		};
		if (document.readyState == 'complete') again();
		else window.addEventListener('load', again, { once: true });
	}

	if (document.readyState == 'loading') {
		document.addEventListener('DOMContentLoaded', start, { once: true });
	}
	else {
		start();
	}
})();
