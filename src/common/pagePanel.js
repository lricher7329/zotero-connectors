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
		// The PDF queue is waiting for a library-proxy sign-in. Shown on every tab, in place
		// of the article's own badge, until the wait is over.
		signIn: { text: '!', color: '#c62828', string: 'proxySignIn_title' },
	};

	// Changed with each change to the card, so a report shows which build is running
	const BUILD = '2026-12-09 card-13';

	// The settings the card's gear offers, and the preferences behind them
	const SETTINGS = {
		autoPDF: 'proxyPDF.enabled',
		showCard: 'panel.enabled',
	};

	// First-page pictures are kept for the browser session, newest last
	const THUMBNAIL_LIMIT = 40;
	const THUMBNAIL_MAX_LENGTH = 400000;
	const THUMBNAIL_PREFIX = 'pagePanel.thumbnail.';
	const THUMBNAIL_ORDER = 'pagePanel.thumbnailOrder';
	const KEY_RE = /^[A-Z0-9]{8}$/;

	// tab ID -> { url, time, status }
	this._cache = new Map();
	// Used when the browser has no session storage
	this._thumbnails = new Map();

	/**
	 * @param {Object} [options]
	 * @param {Boolean} [options.fresh] - Ask Zotero again even if a recent answer is cached
	 * @param {Object} tab
	 * @return {Promise<Object>} { doi, pmid } with no more when the page names no article;
	 *     otherwise also { online, plugin } and, when both are true,
	 *     { inLibrary, itemKey, title, hasPDF, queueStatus, lastError } and, while the
	 *     PDF is queued, { queuePosition, queueWaiting, queueHold }: its place in the
	 *     queue and, if nothing is being fetched now, why (Zotero.PDFQueueWorker.getHoldInZotero)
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
		// A page read while it was still loading may not have had its citation tags yet
		if (status.doi || status.pmid || tab.status == 'complete') {
			this._cache.set(tab.id, { url, time: Date.now(), status });
		}
		return status;
	};

	/**
	 * Queue the PDF for an item, and start on it now if the queue's limits allow. The plugin
	 * puts a request made here ahead of the ones agents queued; the daily limit still applies.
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
			Zotero.Connector_Browser._action('setIcon', {
				tabId: tab.id,
				path: {
					16: 'images/toolbar/offprint@16.png',
					32: 'images/toolbar/offprint.png',
					48: 'images/toolbar/offprint@48.png',
				},
			});
		}
		let status = null;
		try {
			status = await this.getStatus(tab);
		}
		catch (e) {
			Zotero.debug(`PagePanel: Could not get the page's library status: ${e}`);
		}
		await this._setBadge(tab, status);
	};

	this._setBadge = async function (tab, status) {
		let badge = this._getBadge(status);
		try {
			await Zotero.Connector_Browser._action('setBadgeText', { tabId: tab.id, text: badge ? badge.text : '' });
			let title = await browser.action.getTitle({ tabId: tab.id });
			// A sign-in that has since happened leaves its words on the button's title
			let stale = ` (${Zotero.getString(BADGES.signIn.string)})`;
			if (badge != BADGES.signIn && title.includes(stale)) {
				title = title.replace(stale, '');
				await Zotero.Connector_Browser._action('setTitle', { tabId: tab.id, title });
			}
			if (badge) {
				await Zotero.Connector_Browser._action('setBadgeBackgroundColor', { tabId: tab.id, color: badge.color });
				let label = Zotero.getString(badge.string);
				if (!title.includes(label)) {
					await Zotero.Connector_Browser._action('setTitle', { tabId: tab.id, title: `${title} (${label})` });
				}
			}
		}
		catch (e) {
			// The tab closed while Zotero was answering
		}
	};

	/**
	 * Show, or take away, the sign that the PDF queue is waiting for a library-proxy sign-in:
	 * a badge on the toolbar button whichever tab is in front. It doesn't depend on the card
	 * being turned on.
	 */
	this.showSignInBadge = async function (on) {
		// For tabs that have no badge of their own
		await Zotero.Connector_Browser._action('setBadgeText', { text: on ? BADGES.signIn.text : '' });
		if (on) {
			await Zotero.Connector_Browser._action('setBadgeBackgroundColor', { color: BADGES.signIn.color });
		}
		// The tabs in front have a badge of their own, or an empty one, which hides that.
		// Other tabs are brought up to date when they come to the front.
		let tabs = [];
		try {
			tabs = await browser.tabs.query({ active: true });
		}
		catch (e) {}
		for (let tab of tabs) {
			let cached = this._cache.get(tab.id);
			let known = cached && cached.url == (tab.url || tab.pendingUrl || '');
			await this._setBadge(tab, known ? cached.status : null);
		}
	};

	/**
	 * What the card on the page needs to draw itself
	 *
	 * @return {Promise<Object>} { show, status, signInNeeded, hasProxy, collapsed }
	 */
	this.getPanel = async function (options, tab) {
		// A click on the toolbar button asks for the card even on a site where it is hidden
		let siteHidden = this._isHiddenSite(tab.url);
		if (!Zotero.Prefs.get('panel.enabled') || (siteHidden && !(options && options.force))) {
			return { show: false };
		}
		let status = await this.getStatus(options, tab);
		this._setBadge(tab, status);
		// The status may be a kept answer; what holds the queue is always asked afresh
		let hold = Zotero.PDFQueueWorker.getHold();
		if (status.queueStatus == 'queued') {
			status = Object.assign({}, status, { queueHold: Zotero.PDFQueueWorker.getHoldInZotero() });
		}
		return {
			show: !!(status.doi || status.pmid),
			status,
			// The queue is waiting for a library-proxy sign-in, whatever this page's article
			signInNeeded: !!(hold && hold.reason == 'signIn'),
			hasProxy: !!(Zotero.Prefs.get('proxyPDF.enabled') && Zotero.ProxyPDF._getLoginURL()),
			collapsed: !!Zotero.Prefs.get('panel.collapsed'),
			thumbnail: !!Zotero.Prefs.get('panel.thumbnail'),
			siteHidden,
			settings: {
				autoPDF: !!Zotero.Prefs.get(SETTINGS.autoPDF),
				showCard: !!Zotero.Prefs.get(SETTINGS.showCard),
			},
		};
	};

	/**
	 * Change one of the settings the card's gear offers
	 */
	this.setSetting = async function (name, value, tab) {
		if (!SETTINGS[name]) throw new Error(`PagePanel: Unknown setting ${name}`);
		Zotero.Prefs.set(SETTINGS[name], !!value);
		if (name == 'showCard' && !value && tab) {
			await this._setBadge(tab, null);
			return Zotero.Messaging.sendMessage('pagePanel.remove', null, tab, 0);
		}
	};

	/**
	 * A click on the toolbar button for an article that is already in the library opens the card,
	 * which says so and offers the choices, instead of saving a second copy straight away.
	 *
	 * @return {Promise<Boolean>} True if the card took the click
	 */
	this.acknowledge = async function (tab) {
		try {
			if (!Zotero.Prefs.get('panel.enabled')) return false;
			let status = await this.getStatus(tab);
			if (!status.inLibrary) return false;
			// The page says whether it has a card to open
			if (!(await Zotero.Messaging.sendMessage('pagePanel.show', null, tab, 0))) return false;
			await Zotero.Messaging.sendToZoteroFrames('pagePanelFrame.show', [], tab);
			return true;
		}
		catch (e) {
			Zotero.debug(`PagePanel: Could not open the card: ${e}`);
			return false;
		}
	};

	/**
	 * Save the page as a click on the toolbar button would, even if it is already in the library
	 */
	this.save = async function (tab) {
		this._cache.delete(tab.id);
		return Zotero.Connector_Browser.saveFromPanel(tab);
	};

	/**
	 * Have Zotero open a PDF in its reader ('pdf') or select an item in the library ('item')
	 *
	 * @return {Promise<Boolean>} False if Zotero couldn't be asked (an older plugin, or closed);
	 *     the card then falls back to a zotero:// link
	 */
	this.openInZotero = async function (what, itemKey) {
		try {
			let result = await Zotero.Connector.callMethod('openItem', { itemKey, what });
			return !!(result && result.opened);
		}
		catch (e) {
			Zotero.debug(`PagePanel: Could not open ${itemKey} in Zotero: ${e}`);
			return false;
		}
	};

	/**
	 * The picture of a PDF's first page, if the card has drawn it this browser session
	 *
	 * @param {String} pdfKey
	 * @return {Promise<String|null>} A JPEG data: URL
	 */
	this.getThumbnail = async function (pdfKey) {
		if (!KEY_RE.test(pdfKey)) return null;
		let store = this._thumbnailStore();
		if (!store) return this._thumbnails.get(pdfKey) || null;
		let name = THUMBNAIL_PREFIX + pdfKey;
		return (await store.get(name))[name] || null;
	};

	/**
	 * Keep a picture the card has drawn, so the PDF isn't read again for the next page view
	 *
	 * @param {String} pdfKey
	 * @param {String} dataURL - A JPEG data: URL
	 * @return {Promise<Boolean>} Whether it was kept
	 */
	this.setThumbnail = async function (pdfKey, dataURL) {
		if (!KEY_RE.test(pdfKey) || typeof dataURL != 'string'
				|| !dataURL.startsWith('data:image/jpeg;base64,')
				|| dataURL.length > THUMBNAIL_MAX_LENGTH) {
			return false;
		}
		let store = this._thumbnailStore();
		if (!store) {
			this._thumbnails.delete(pdfKey);
			this._thumbnails.set(pdfKey, dataURL);
			for (let key of this._thumbnails.keys()) {
				if (this._thumbnails.size <= THUMBNAIL_LIMIT) break;
				this._thumbnails.delete(key);
			}
			return true;
		}
		let order = (await store.get(THUMBNAIL_ORDER))[THUMBNAIL_ORDER] || [];
		order = order.filter(key => key != pdfKey).concat(pdfKey);
		let dropped = order.splice(0, Math.max(0, order.length - THUMBNAIL_LIMIT));
		if (dropped.length) await store.remove(dropped.map(key => THUMBNAIL_PREFIX + key));
		await store.set({ [THUMBNAIL_PREFIX + pdfKey]: dataURL, [THUMBNAIL_ORDER]: order });
		return true;
	};

	/**
	 * A PDF from the library, for the card to draw its first page. It comes from Zotero on
	 * this computer; nothing is asked of the publisher or the proxy.
	 *
	 * @param {String} pdfKey
	 * @return {Promise<String|null>} The file in base64, or null if Zotero has none to give
	 */
	this.getPDFFile = async function (pdfKey) {
		if (!KEY_RE.test(pdfKey)) return null;
		try {
			let result = await Zotero.Connector.callMethod('pdfFile', { pdfKey });
			return (result && typeof result.base64 == 'string') ? result.base64 : null;
		}
		catch (e) {
			// An older plugin, a file that isn't on this computer, or one too large to be worth it
			return null;
		}
	};

	this._thumbnailStore = function () {
		return (typeof browser != 'undefined' && browser.storage && browser.storage.session) || null;
	};

	/**
	 * The library's tags that match what was typed in the card's tag box. Empty when Zotero or
	 * its plugin can't answer: the tag can still be typed in full.
	 *
	 * @param {String} query
	 * @return {Promise<String[]>}
	 */
	this.tagSearch = async function (query) {
		if (typeof query != 'string' || !query.trim()) return [];
		try {
			let result = await Zotero.Connector.callMethod('tagSearch', { query: query.trim() });
			return Array.isArray(result && result.tags) ? result.tags : [];
		}
		catch (e) {
			return [];
		}
	};

	/**
	 * The collections and tags of an item in the library, and optionally a change to them
	 *
	 * @param {String} itemKey
	 * @param {Object} [change] - { collections: [keys], addTags: [names], removeTags: [names] }; collections is the
	 *     full set the item should be in afterwards
	 * @return {Promise<Object>} { collections: [{ key, name, level, member }], tags, canFile,
	 *     canTag }, or { error } with a reason
	 */
	this.filing = async function (itemKey, change) {
		let data = { itemKey };
		if (change && Array.isArray(change.collections)) data.collections = change.collections;
		if (change && Array.isArray(change.addTags)) data.addTags = change.addTags;
		if (change && Array.isArray(change.removeTags)) data.removeTags = change.removeTags;
		try {
			return await Zotero.Connector.callMethod('itemFiling', data);
		}
		catch (e) {
			// The refusal's body names the write scope that is off; it can arrive unparsed
			let body = e.value;
			if (typeof body == 'string') {
				try {
					body = JSON.parse(body);
				}
				catch (parseError) {
					body = null;
				}
			}
			let scope = body && body.scope;
			let error = e.status == 403 ? `scope_${scope || 'unknown'}`
				: e.status == 404 ? 'not_available'
				: e.status ? `HTTP ${e.status}` : 'zotero_offline';
			return { error };
		}
	};

	this.openPublisher = async function (viaProxy, tab) {
		return Zotero.ProxyPDF.openPublisherPage(tab, !!viaProxy);
	};

	this.setCollapsed = async function (collapsed) {
		Zotero.Prefs.set('panel.collapsed', !!collapsed);
	};

	/**
	 * Close the card on this page. It comes back on the next page, or when the toolbar button
	 * is clicked for an article already in the library.
	 */
	this.close = async function (tab) {
		return Zotero.Messaging.sendMessage('pagePanel.remove', null, tab, 0);
	};

	/**
	 * Stop, or go back to, showing the card on this page's site
	 */
	this.setSiteHidden = async function (hide, tab) {
		let host = this._getHost(tab.url);
		if (!host) return;
		let hidden = (Zotero.Prefs.get('panel.hiddenHosts') || []).filter(h => h != host);
		if (hide) hidden.push(host);
		Zotero.Prefs.set('panel.hiddenHosts', hidden);
		if (hide) return this.close(tab);
	};

	/**
	 * The card's page asks the page it sits in to give its frame this height
	 */
	this.resize = async function (height, tab) {
		return Zotero.Messaging.sendMessage('pagePanel.resize', [height], tab, 0);
	};

	this._getHost = function (url) {
		try {
			return new URL(url).hostname;
		}
		catch (e) {
			return null;
		}
	};

	this._isHiddenSite = function (url) {
		let host = this._getHost(url);
		return !host || (Zotero.Prefs.get('panel.hiddenHosts') || []).includes(host);
	};

	/**
	 * For troubleshooting, from the service worker's console:
	 *     await Zotero.PagePanel.diagnose()
	 * Says, for each tab in front, what the card was told and whether the page has one.
	 */
	this.diagnose = async function () {
		let report = {
			build: BUILD,
			enabled: Zotero.Prefs.get('panel.enabled'),
			hiddenSites: Zotero.Prefs.get('panel.hiddenHosts'),
			collapsed: Zotero.Prefs.get('panel.collapsed'),
			tabs: [],
		};
		for (let tab of await browser.tabs.query({ active: true })) {
			if (!/^https?:/i.test(tab.url || '')) continue;
			let entry = { host: this._getHost(tab.url), status: tab.status };
			try {
				entry.page = await this._readPage(tab);
				let panel = await this.getPanel({ fresh: true, force: true }, tab);
				entry.show = panel.show;
				entry.siteHidden = panel.siteHidden;
				let status = panel.status || {};
				entry.ids = { doi: status.doi, pmid: status.pmid };
				entry.zotero = {
					online: status.online, plugin: status.plugin,
					inLibrary: status.inLibrary, hasPDF: status.hasPDF,
				};
				entry.pageAnswers = await Promise.race([
					Zotero.Messaging.sendMessage('ping', null, tab, 0).then(r => !!r),
					Zotero.Promise.delay(2000).then(() => 'no answer'),
				]);
				entry.cardOnPage = await Promise.race([
					Zotero.Messaging.sendMessage('pagePanel.show', null, tab, 0),
					Zotero.Promise.delay(5000).then(() => 'no answer'),
				]);
			}
			catch (e) {
				entry.error = String(e);
			}
			report.tabs.push(entry);
		}
		return JSON.stringify(report, null, 1);
	};

	this.onTabRemoved = function (tabID) {
		this._cache.delete(tabID);
	};

	/**
	 * @return {Object|null} { text, color, string } for the toolbar badge, or null for none
	 */
	this._getBadge = function (status) {
		let hold = Zotero.PDFQueueWorker.getHold();
		if (hold && hold.reason == 'signIn') return BADGES.signIn;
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
			if (answer && answer.queueStatus == 'queued') {
				answer.queueHold = Zotero.PDFQueueWorker.getHoldInZotero();
			}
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
