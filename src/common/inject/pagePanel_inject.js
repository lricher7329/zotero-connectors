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
	let frame = null;

	async function create() {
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
		let height = Math.min(Math.max(parseInt(args && args[0]) || 0, 30), 400);
		if (frame && frame.frame) frame.frame.style.height = height + 'px';
	});
	Zotero.Messaging.addMessageListener('pagePanel.remove', function () {
		if (frame) frame.remove();
		frame = null;
		return true;
	});
	// The background asks whether there is a card to open
	Zotero.Messaging.addMessageListener('pagePanel.show', function () {
		return !!frame;
	});

	if (document.readyState == 'loading') {
		document.addEventListener('DOMContentLoaded', create, { once: true });
	}
	else {
		create();
	}
})();
