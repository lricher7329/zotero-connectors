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
 * What the on-page panel and the toolbar badge know about the article on a page: whether it is
 * in the Zotero library and whether it has its PDF.
 *
 * The answer comes from the page's own citation tags and from Zotero on this computer (the
 * Zotero MCP plugin's libraryStatus endpoint). Nothing is sent to the library proxy or to a
 * publisher just because a page was viewed.
 */
Zotero.PagePanel = new function () {
	const CACHE_TIME = 30000;
	const BADGES = {
		hasPDF: { text: '✓', color: '#2e7d32', string: 'pagePanel_inLibraryWithPDF' },
		noPDF: { text: '•', color: '#b26a00', string: 'pagePanel_inLibraryNoPDF' },
	};

	// tab ID -> { url, time, status }
	this._cache = new Map();

	/**
	 * @param {Object} [options]
	 * @param {Boolean} [options.fresh] - Ask Zotero again even if a recent answer is cached
	 * @param {Object} tab
	 * @return {Promise<Object>} { doi, pmid } with no more when the page names no article;
	 *     otherwise also { online, plugin } and, when both are true,
	 *     { inLibrary, itemKey, title, hasPDF, queueStatus, lastError }
	 */
	this.getStatus = async function (options, tab) {
		// Called from the background with just a tab
		if (options && options.id !== undefined && !tab) {
			tab = options;
			options = null;
		}
		let url = tab.url || tab.pendingUrl || '';
		let cached = this._cache.get(tab.id);
		if (cached && cached.url == url && !(options && options.fresh)
				&& Date.now() - cached.time < CACHE_TIME) {
			return cached.status;
		}
		let status = this._getIdentifiers(await this._readPage(tab), url);
		if (status.doi || status.pmid) {
			Object.assign(status, await this._askZotero(status));
		}
		this._cache.set(tab.id, { url, time: Date.now(), status });
		return status;
	};

	/**
	 * Queue the PDF for an item, and start on it now if the queue's limits allow
	 *
	 * @return {Promise<Object>} { outcome, reason } from the plugin, or { outcome: 'error', reason }
	 */
	this.requestPDF = async function (itemKey, tab) {
		let result;
		try {
			result = await Zotero.Connector.callMethod('pdfQueue/request', { itemKey });
		}
		catch (e) {
			let reason = e.status == 403 ? 'import_scope_disabled'
				: e.status == 404 ? 'plugin_missing'
				: e.status ? `HTTP ${e.status}` : 'zotero_offline';
			return { outcome: 'error', reason };
		}
		if (tab) this._cache.delete(tab.id);
		// Don't wait: a fetch can take a minute, and the panel polls for the result
		Zotero.PDFQueueWorker.tick();
		return result;
	};

	/**
	 * Show the library state of the tab's article on the toolbar button
	 */
	this.updateToolbar = async function (tab) {
		if (!Zotero.Prefs.get('panel.enabled')) return;
		if (Zotero.Prefs.get('panel.steadyIcon')) {
			browser.action.setIcon({
				tabId: tab.id,
				path: {
					16: 'images/toolbar/z@16.png',
					32: 'images/toolbar/z.png',
					48: 'images/toolbar/z@48.png',
				},
			});
		}
		let badge = null;
		try {
			badge = this._getBadge(await this.getStatus(tab));
		}
		catch (e) {
			Zotero.debug(`PagePanel: Could not get the page's library status: ${e}`);
		}
		try {
			await browser.action.setBadgeText({ tabId: tab.id, text: badge ? badge.text : '' });
			if (badge) {
				await browser.action.setBadgeBackgroundColor({ tabId: tab.id, color: badge.color });
				let title = await browser.action.getTitle({ tabId: tab.id });
				let label = Zotero.getString(badge.string);
				if (!title.includes(label)) {
					await browser.action.setTitle({ tabId: tab.id, title: `${title} (${label})` });
				}
			}
		}
		catch (e) {
			// The tab closed while Zotero was answering
		}
	};

	this.onTabRemoved = function (tabID) {
		this._cache.delete(tabID);
	};

	/**
	 * @return {Object|null} { text, color, string } for the toolbar badge, or null for none
	 */
	this._getBadge = function (status) {
		if (!status || !status.inLibrary) return null;
		return status.hasPDF ? BADGES.hasPDF : BADGES.noPDF;
	};

	/**
	 * The article a page is about. Only the page's own citation tags and address count: a DOI
	 * in a link could belong to a paper the page merely cites.
	 *
	 * @param {Object|null} page - { doi, pmid } as read from the page's meta tags
	 * @param {String} url - The page's address
	 * @return {Object} { doi, pmid }, either of which can be null
	 */
	this._getIdentifiers = function (page, url) {
		page = page || {};
		let doi = Zotero.ProxyPDF._getDOI({ DOI: String(page.doi || '') });
		let pmid = /^\d{1,9}$/.test(String(page.pmid || '').trim()) ? String(page.pmid).trim() : null;
		let parsed;
		try {
			parsed = new URL(url);
		}
		catch (e) {
			return { doi, pmid };
		}
		if (!doi) {
			// Atypon and similar: /doi/10.1056/NEJMoa0900854, /doi/full/10.1111/abc.123
			let m = /\/doi\/(?:(?:abs|full|pdf|epdf|pdfdirect|reader|book)\/)?(10\.\d{4,9}\/[^?#\s]+)/i
				.exec(decodeURIComponent(parsed.pathname));
			if (m) doi = Zotero.ProxyPDF._getDOI({ DOI: m[1] });
		}
		if (!pmid) {
			// PubMed, directly or through a proxy that rewrites the host name
			let m = /^pubmed[.-]ncbi[.-]nlm[.-]nih[.-]gov(?:\.|$)/i.test(parsed.hostname)
				&& /^\/(\d{1,9})\/?$/.exec(parsed.pathname);
			if (m) pmid = m[1];
		}
		return { doi, pmid };
	};

	/**
	 * @return {Promise<Object|null>} { doi, pmid } from the page's citation meta tags
	 */
	this._readPage = async function (tab) {
		if (typeof browser == 'undefined' || !browser.scripting) return null;
		if (!/^https?:/i.test(tab.url || tab.pendingUrl || '')) return null;
		try {
			let results = await browser.scripting.executeScript({
				target: { tabId: tab.id },
				func: function () {
					let read = function (names) {
						for (let name of names) {
							let meta = document.querySelector(`meta[name="${name}" i]`);
							let content = meta && meta.getAttribute('content');
							if (content) return content;
						}
						return null;
					};
					return {
						doi: read(['citation_doi', 'prism.doi', 'dc.identifier']),
						pmid: read(['citation_pmid']),
					};
				},
			});
			return (results && results[0] && results[0].result) || null;
		}
		catch (e) {
			Zotero.debug(`PagePanel: Could not read the page: ${e}`);
			return null;
		}
	};

	/**
	 * @return {Promise<Object>} { online, plugin } and, when both are true, the plugin's answer
	 */
	this._askZotero = async function (ids) {
		if (!(await Zotero.Connector.checkIsOnline())) return { online: false };
		let data = {};
		if (ids.doi) data.doi = ids.doi;
		if (ids.pmid) data.pmid = ids.pmid;
		try {
			let answer = await Zotero.Connector.callMethod('libraryStatus', data);
			return Object.assign({ online: true, plugin: true }, answer);
		}
		catch (e) {
			if (!e.status) return { online: false };
			// 404: Zotero is running without the plugin, or with an older one
			Zotero.debug(`PagePanel: libraryStatus failed with HTTP ${e.status}`);
			return { online: true, plugin: false };
		}
	};
};
