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
*/

/**
 * Works the PDF queue kept by the Zotero MCP plugin.
 *
 * Items in Zotero that need a PDF are queued by the plugin. This worker takes one at a time,
 * finds the publisher's PDF through the institutional proxy (Zotero.ProxyPDF), downloads it with
 * the browser's proxy session, and posts it back to Zotero.
 *
 * It is deliberately slow. Library proxies and publishers treat rapid, repeated downloads as
 * abuse, so there is a minimum gap between downloads, a daily cap, and a pause after repeated
 * refusals or an expired sign-in. The limits are preferences; raise them with care.
 */
Zotero.PDFQueueWorker = new function () {
	const ALARM_NAME = 'pdfQueueWorker';
	const ALARM_PERIOD_MINUTES = 1;
	const DOWNLOAD_TIMEOUT = 60000;
	// After an expired sign-in or repeated refusals, don't try again for this long
	const LOGIN_PAUSE = 30 * 60e3;
	const BLOCKED_PAUSE = 12 * 3600e3;
	const MAX_CONSECUTIVE_BLOCKS = 3;

	this._running = false;
	this._consecutiveBlocks = 0;

	this.init = function () {
		// Safari's background page can't send the proxy session's cookies
		if (Zotero.isSafari) return;
		if (this._hasAlarms()) {
			// Creating an alarm that already exists would restart its timer every time the
			// service worker wakes
			chrome.alarms.get(ALARM_NAME, (alarm) => {
				if (!alarm) chrome.alarms.create(ALARM_NAME, { periodInMinutes: ALARM_PERIOD_MINUTES });
			});
		}
		else {
			setInterval(() => this.tick(), ALARM_PERIOD_MINUTES * 60e3);
		}
	};

	this._hasAlarms = function () {
		return typeof chrome != 'undefined' && !!chrome.alarms;
	};

	/**
	 * Must be called while the background script is first evaluated. The alarm is what wakes
	 * a stopped MV3 service worker, and the browser only delivers that event to listeners
	 * registered before the script's first turn ends -- not to one added after Zotero.init()'s
	 * awaits.
	 */
	this.listen = function () {
		if (!this._hasAlarms()) return;
		// Installing, updating or reloading the extension lifts a pause, so a fix for whatever
		// caused it can be tried at once
		if (chrome.runtime && chrome.runtime.onInstalled) {
			chrome.runtime.onInstalled.addListener(async () => {
				await Zotero.initDeferred.promise;
				Zotero.Prefs.set('proxyPDF.queue.pausedUntil', 0);
			});
		}
		chrome.alarms.onAlarm.addListener(async (alarm) => {
			if (alarm.name != ALARM_NAME) return;
			await Zotero.initDeferred.promise;
			if (Zotero.isSafari) return;
			this.tick();
		});
	};

	/**
	 * Process at most one queue entry, if the limits allow it
	 *
	 * @return {Promise<String>} What happened, for logging and tests
	 */
	this.tick = async function () {
		if (this._running) return 'busy';
		this._running = true;
		try {
			let outcome = await this._tick();
			Zotero.debug(`PDFQueueWorker: ${outcome}`);
			return outcome;
		}
		catch (e) {
			Zotero.debug(`PDFQueueWorker: Unexpected error: ${e}`);
			return 'error';
		}
		finally {
			this._running = false;
		}
	};

	this._tick = async function () {
		if (!Zotero.Prefs.get('proxyPDF.enabled') || !Zotero.Prefs.get('proxyPDF.queue.enabled')) {
			return 'disabled';
		}
		let now = Date.now();
		if (now < Zotero.Prefs.get('proxyPDF.queue.pausedUntil')) return 'paused';
		let minInterval = Math.max(Zotero.Prefs.get('proxyPDF.queue.minIntervalSec'), 10) * 1000;
		if (now - Zotero.Prefs.get('proxyPDF.queue.lastRun') < minInterval) return 'waiting';
		if (this._getDayCount() >= Zotero.Prefs.get('proxyPDF.queue.dailyMax')) return 'daily limit reached';
		if (!(await Zotero.Connector.checkIsOnline())) return 'zotero offline';

		let entry;
		try {
			let response = await Zotero.Connector.callMethod('pdfQueue/next', {});
			entry = response && response.entry;
		}
		catch (e) {
			// Plugin not installed or disabled. Asking again next minute costs one local
			// request, and the queue starts working as soon as the plugin is there.
			if (e.status == 404) {
				return 'queue not available in Zotero';
			}
			throw e;
		}
		if (!entry) return 'queue empty';

		// Counts against the limits whether or not it succeeds -- the proxy and publisher
		// see the requests either way
		Zotero.Prefs.set('proxyPDF.queue.lastRun', now);
		this._incrementDayCount();
		return this._process(entry);
	};

	/**
	 * Why nothing will be fetched right now, for the card to tell the reader
	 *
	 * @return {Object|null} { reason: 'off' | 'paused' | 'dailyLimit', until, max }, or null
	 *     when the next tick is free to fetch. `until` is when fetching can start again.
	 */
	this.getHold = function () {
		if (Zotero.Prefs.get('proxyPDF.enabled') === false
				|| Zotero.Prefs.get('proxyPDF.queue.enabled') === false) {
			return { reason: 'off' };
		}
		let now = Date.now();
		let pausedUntil = Zotero.Prefs.get('proxyPDF.queue.pausedUntil');
		if (now < pausedUntil) return { reason: 'paused', until: pausedUntil };
		let max = Zotero.Prefs.get('proxyPDF.queue.dailyMax');
		if (this._getDayCount() >= max) {
			// The count is kept by UTC day: see _today()
			let midnight = new Date(now);
			midnight.setUTCHours(24, 0, 0, 0);
			return { reason: 'dailyLimit', until: midnight.getTime(), max };
		}
		return null;
	};

	this._process = async function (entry) {
		let result = await Zotero.ProxyPDF._resolve({ DOI: entry.DOI }, null);
		if (result && result.needsLogin) {
			// Says nothing about this item, so it doesn't use up one of its attempts
			await this._fail(entry, result.reason, { countAttempt: false });
			this._pause(LOGIN_PAUSE);
			return `sign-in needed for ${entry.itemKey}`;
		}
		if (!result || !result.url) {
			await this._fail(entry, (result && result.reason) || 'No PDF found on the publisher page');
			return `no PDF found for ${entry.itemKey}`;
		}

		let host = '';
		try {
			host = new URL(result.url).host;
		}
		catch (e) {}
		let xhr = await Zotero.HTTP.request("GET", result.url, {
			responseType: "arraybuffer",
			timeout: DOWNLOAD_TIMEOUT,
			successCodes: false,
			referrer: result.referrer,
		});
		let pdf = xhr.response;
		let problem = this._getDownloadProblem(xhr);
		// A refusal only suggests we're being blocked when it comes through the proxy.
		// Without the proxy it is just a paywall.
		let refused = (xhr.status == 403 || xhr.status == 429) && !result.unproxied;
		if (problem) {
			// A request from the background script may lack the cookies the page has, and
			// some publishers only hand over the PDF after a script check. Ask again from a
			// tab on the article's page, the way a save from that page does.
			Zotero.debug(`PDFQueueWorker: Direct download failed (${problem}); trying from a background tab`);
			let fromTab = await this._downloadInTab(result);
			if (fromTab.pdf) {
				pdf = fromTab.pdf;
				problem = null;
			}
			else {
				problem = `${problem} from ${host}` + (fromTab.problem ? `; from a tab: ${fromTab.problem}` : '');
				if (result.unproxied) {
					// The trail goes first: Zotero keeps only the start of a long reason
					problem = `No PDF through the library proxy [${result.trail || ''}], and not open access `
						+ `(${problem.slice(0, 60)})`;
				}
			}
		}
		if (problem) {
			if (refused) {
				this._consecutiveBlocks++;
				if (this._consecutiveBlocks >= MAX_CONSECUTIVE_BLOCKS) {
					this._consecutiveBlocks = 0;
					this._pause(BLOCKED_PAUSE);
				}
			}
			await this._fail(entry, problem);
			return `download failed for ${entry.itemKey}: ${problem}`;
		}
		this._consecutiveBlocks = 0;

		await Zotero.Connector.callMethod({
			method: 'pdfQueue/attach',
			headers: {
				"Content-Type": "application/pdf",
				"X-Metadata": JSON.stringify({ itemKey: entry.itemKey, url: result.url }),
			},
			timeout: DOWNLOAD_TIMEOUT,
		}, pdf);
		return `attached PDF to ${entry.itemKey}`;
	};

	this._tabLoadTimeout = 30000;

	/**
	 * Download the PDF with the connector's own attachment code, from a background tab opened
	 * on the page the link was found on. That code sends the cookies a background request
	 * misses and, for the publishers upstream lists, loads the PDF in a hidden frame to get
	 * past a script check. It never opens a visible window here.
	 *
	 * @return {Promise<Object>} { pdf: ArrayBuffer } or { problem: String }
	 */
	this._downloadInTab = async function (result) {
		if (typeof browser == 'undefined' || !browser.scripting || !result.referrer) {
			return { problem: 'not possible in this browser' };
		}
		let tab = await browser.tabs.create({ url: result.referrer, active: false });
		try {
			let deadline = Date.now() + this._tabLoadTimeout;
			while (Date.now() < deadline) {
				await new Promise(resolve => setTimeout(resolve, 1000));
				tab = await browser.tabs.get(tab.id);
				if (tab.status == 'complete') break;
			}
			let attachment = { url: result.url, referrer: result.referrer, mimeType: 'application/pdf' };
			let buffer;
			try {
				buffer = await Zotero.ItemSaver._fetchAttachment(attachment, tab, false);
			}
			catch (e) {
				const BYPASS_TYPE = Zotero.BotBypass.BYPASS_TYPE;
				if (Zotero.BotBypass.canBotBypass(result.url) != BYPASS_TYPE.FRAME_OR_WINDOW) throw e;
				try {
					attachment.url = await Zotero.BotBypass.passJSDetectionViaHiddenIframe(result.url, tab);
				}
				catch (e2) {
					// A hidden frame in a background tab is often too slow or is refused.
					// Upstream opens a visible window at this point; a background tab of its
					// own does the same job without interrupting the user. If the publisher
					// wants a person (a CAPTCHA), this times out and the entry fails.
					Zotero.debug(`PDFQueueWorker: Hidden frame failed (${e2.message}); trying a monitor tab`);
					attachment.url = await this._passCheckInMonitorTab(result.url);
				}
				buffer = await Zotero.ItemSaver._fetchAttachment(attachment, tab, false);
			}
			let problem = this._getDownloadProblem({ status: 200, response: buffer });
			return problem ? { problem } : { pdf: buffer };
		}
		catch (e) {
			return { problem: (e && e.message) || String(e) };
		}
		finally {
			try {
				await browser.tabs.remove(tab.id);
			}
			catch (e) {}
		}
	};

	this._monitorTimeout = 30000;

	/**
	 * Load the PDF address as a page of its own in a background tab and wait for the browser
	 * to be handed the real file address
	 *
	 * @return {Promise<String>} The address the PDF is finally served from
	 */
	this._passCheckInMonitorTab = async function (url) {
		let monitorURL = Zotero.getExtensionURL("browserAttachmentMonitor/browserAttachmentMonitor.html");
		let monitorTab = await browser.tabs.create({ url: monitorURL, active: false });
		try {
			return await Zotero.BrowserAttachmentMonitor.waitForAttachment(monitorTab.id, url, this._monitorTimeout);
		}
		catch (e) {
			let ended = '';
			try {
				ended = new URL((await browser.tabs.get(monitorTab.id)).url).host;
			}
			catch (e2) {}
			throw new Error(`publisher's check not passed in a background tab (${e.message}; tab ended at ${ended || 'unknown'})`);
		}
		finally {
			try {
				await browser.tabs.remove(monitorTab.id);
			}
			catch (e) {}
		}
	};

	/**
	 * @return {String|null} Why the response isn't a usable PDF, or null if it is
	 */
	this._getDownloadProblem = function (xhr) {
		if (xhr.status < 200 || xhr.status >= 400) return `HTTP ${xhr.status}`;
		let bytes = xhr.response && new Uint8Array(xhr.response, 0, Math.min(5, xhr.response.byteLength));
		// %PDF-
		let isPDF = bytes && bytes.length == 5
			&& bytes[0] == 0x25 && bytes[1] == 0x50 && bytes[2] == 0x44 && bytes[3] == 0x46 && bytes[4] == 0x2d;
		return isPDF ? null : 'Publisher did not return a PDF';
	};

	this._fail = async function (entry, reason, options = {}) {
		try {
			await Zotero.Connector.callMethod('pdfQueue/fail', Object.assign({
				itemKey: entry.itemKey,
				reason,
			}, options));
		}
		catch (e) {
			Zotero.debug(`PDFQueueWorker: Could not report failure for ${entry.itemKey}: ${e}`);
		}
	};

	this._pause = function (ms) {
		Zotero.Prefs.set('proxyPDF.queue.pausedUntil', Date.now() + ms);
	};

	this._today = function () {
		return new Date().toISOString().slice(0, 10);
	};

	this._getDayCount = function () {
		return Zotero.Prefs.get('proxyPDF.queue.day') == this._today()
			? Zotero.Prefs.get('proxyPDF.queue.dayCount')
			: 0;
	};

	this._incrementDayCount = function () {
		let count = this._getDayCount() + 1;
		Zotero.Prefs.set('proxyPDF.queue.day', this._today());
		Zotero.Prefs.set('proxyPDF.queue.dayCount', count);
	};
};

Zotero.PDFQueueWorker.listen();
