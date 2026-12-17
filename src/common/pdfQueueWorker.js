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
 * Works the PDF queue kept by the Zotero MCP plugin or, if the settings say so, by Docs.
 *
 * Items in Zotero that need a PDF are queued by the plugin. This worker takes one at a time,
 * finds the publisher's PDF through the institutional proxy (Zotero.ProxyPDF), downloads it with
 * the browser's proxy session, and posts it back to Zotero. Docs keeps a queue of the same kind
 * for its reference libraries (Zotero.PDFQueueDocs; added 2026-12-17). One of the two is worked.
 *
 * It is deliberately slow. Library proxies and publishers treat rapid, repeated downloads as
 * abuse, so there is a minimum gap between downloads, a daily cap, and a pause after repeated
 * refusals. The limits are preferences; raise them with care.
 *
 * An expired proxy sign-in is a step of its own (changed 2026-12-09). The queue stops, says so
 * once (a notification, and a badge on the toolbar button that stays), and starts again as
 * soon as it sees the session is back: see _holdForSignIn. The user signs in on the library's
 * own page; nothing here reads or fills in that page.
 */
Zotero.PDFQueueWorker = new function () {
	const ALARM_NAME = 'pdfQueueWorker';
	const ALARM_PERIOD_MINUTES = 1;
	const DOWNLOAD_TIMEOUT = 60000;
	// After repeated refusals, don't try again for this long
	const BLOCKED_PAUSE = 12 * 3600e3;
	const MAX_CONSECUTIVE_BLOCKS = 3;

	// The wait for a proxy sign-in: { since, retries, retryAt, checkedAt } and, once lifted,
	// { lifted, liftedBy }. A preference, so it outlives a stopped service worker.
	const SIGN_IN_PREF = 'proxyPDF.queue.signIn';
	// While waiting, one article is still tried after these gaps (the last one repeats), in
	// case every other sign of a sign-in was missed. Each try opens a background tab, so they
	// thin out. Before 2026-12-09 this was every 30 minutes.
	const SIGN_IN_RETRY = [30 * 60e3, 60 * 60e3, 120 * 60e3];
	// How often the proxy is asked whether the session is back (one request, no tab): this
	// often during the first hour of a wait, then less
	const SIGN_IN_CHECK = 5 * 60e3;
	const SIGN_IN_CHECK_LATER = 30 * 60e3;
	const SIGN_IN_FIRST_HOUR = 60 * 60e3;
	// A sign-in found missing again this soon after the wait was lifted is the same wait,
	// lifted by mistake. It is not announced a second time.
	const SIGN_IN_SAME_HOLD = 10 * 60e3;
	// While something holds the queue, Zotero is told again this often
	const HOLD_REPORT_INTERVAL = 5 * 60e3;

	this._running = false;
	this._consecutiveBlocks = 0;

	/**
	 * The queue in Zotero. Zotero.PDFQueueDocs has the same members.
	 */
	this._zotero = {
		offlineOutcome: 'zotero offline',
		isOnline: () => Zotero.Connector.checkIsOnline(),
		next: async () => {
			let response = await Zotero.Connector.callMethod('pdfQueue/next', {});
			return response && response.entry;
		},
		attach: async (entry, url, pdf) => {
			await Zotero.Connector.callMethod({
				method: 'pdfQueue/attach',
				headers: {
					"Content-Type": "application/pdf",
					"X-Metadata": JSON.stringify({ itemKey: entry.itemKey, url }),
				},
				timeout: DOWNLOAD_TIMEOUT,
			}, pdf);
			return true;
		},
		fail: (entry, reason, options) => Zotero.Connector.callMethod('pdfQueue/fail', Object.assign({
			itemKey: entry.itemKey,
			reason,
		}, options)),
		hold: hold => Zotero.Connector.callMethod('pdfQueue/hold', { hold }),
	};

	this._usesDocs = function () {
		return Zotero.Prefs.get('proxyPDF.queue.destination') == 'docs';
	};

	this._getQueue = function () {
		return this._usesDocs() ? Zotero.PDFQueueDocs : this._zotero;
	};

	this.init = function () {
		// Safari's background page can't send the proxy session's cookies
		if (Zotero.isSafari) return;
		// The badge doesn't outlive a browser restart; the wait does
		if (this._getSignInHold()) this._showSignIn(true);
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
				Zotero.Prefs.set('proxyPDF.queue.pausedSince', 0);
				if (this._getSignIn()) {
					Zotero.Prefs.set(SIGN_IN_PREF, null);
					this._showSignIn(false);
				}
			});
		}
		// A page loaded through the proxy, or the sign-in tab coming to rest, is how a sign-in
		// is noticed at once
		if (chrome.tabs && chrome.tabs.onUpdated) {
			chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
				if (changeInfo.status != 'complete') return;
				await Zotero.initDeferred.promise;
				if (Zotero.isSafari) return;
				try {
					await this.onTabLoaded(tab);
				}
				catch (e) {
					Zotero.debug(`PDFQueueWorker: Could not check a loaded tab: ${e}`);
				}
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
			await this._reportHold().catch(e => Zotero.debug(`PDFQueueWorker: ${e}`));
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
		let signIn = this._getSignIn();
		if (signIn && signIn.lifted && now - signIn.lifted > SIGN_IN_SAME_HOLD) {
			// Lifted long enough ago to be over
			Zotero.Prefs.set(SIGN_IN_PREF, null);
			signIn = null;
		}
		if (signIn && !signIn.lifted) {
			if (await this._checkSignIn(signIn, now)) {
				// The session is back: carry on
			}
			else if (now < signIn.retryAt) {
				return 'waiting for sign-in';
			}
			// Otherwise it is time to try one article anyway
		}
		if (now < Zotero.Prefs.get('proxyPDF.queue.pausedUntil')) return 'paused';
		let minInterval = Math.max(Zotero.Prefs.get('proxyPDF.queue.minIntervalSec'), 10) * 1000;
		if (now - Zotero.Prefs.get('proxyPDF.queue.lastRun') < minInterval) return 'waiting';
		if (this._getDayCount() >= Zotero.Prefs.get('proxyPDF.queue.dailyMax')) return 'daily limit reached';
		// The same one throughout, though the setting may change during a download
		let queue = this._getQueue();
		if (!(await queue.isOnline())) return queue.offlineOutcome;

		let entry;
		try {
			entry = await queue.next();
		}
		catch (e) {
			// Plugin not installed or disabled. Asking again next minute costs one local
			// request, and the queue starts working as soon as the plugin is there.
			if (e.status == 404 && queue === this._zotero) {
				return 'queue not available in Zotero';
			}
			throw e;
		}
		if (!entry) {
			// Nothing is waiting, so nothing is waiting for a sign-in
			if (this._getSignInHold()) {
				Zotero.Prefs.set(SIGN_IN_PREF, null);
				this._showSignIn(false);
			}
			return 'queue empty';
		}

		// Counts against the limits whether or not it succeeds -- the proxy and publisher
		// see the requests either way
		Zotero.Prefs.set('proxyPDF.queue.lastRun', now);
		this._incrementDayCount();
		return this._process(entry, queue);
	};

	/**
	 * Why nothing will be fetched right now, for the card to tell the reader and for Zotero to
	 * tell an agent
	 *
	 * @return {Object|null} { reason, since, until, max }, or null when the next tick is free
	 *     to fetch. The reason is one of:
	 *     - 'off': fetching is turned off in the settings
	 *     - 'signIn': the library proxy wants a sign-in. It lasts until the session is seen to
	 *       be back, not until a time; `until` is when one article is next tried regardless.
	 *     - 'paused': publishers refused several downloads in a row. `until` is when fetching
	 *       starts again.
	 *     - 'dailyLimit': the day's cap (`max`) is reached. `until` is the next UTC midnight.
	 *     `since` is when a 'signIn' or 'paused' hold began.
	 */
	this.getHold = function () {
		if (Zotero.Prefs.get('proxyPDF.enabled') === false
				|| Zotero.Prefs.get('proxyPDF.queue.enabled') === false) {
			return { reason: 'off' };
		}
		let now = Date.now();
		let signIn = this._getSignInHold();
		if (signIn) return { reason: 'signIn', since: signIn.since, until: signIn.retryAt };
		let pausedUntil = Zotero.Prefs.get('proxyPDF.queue.pausedUntil');
		if (now < pausedUntil) {
			let hold = { reason: 'paused', until: pausedUntil };
			let since = Zotero.Prefs.get('proxyPDF.queue.pausedSince');
			if (since) hold.since = since;
			return hold;
		}
		let max = Zotero.Prefs.get('proxyPDF.queue.dailyMax');
		if (this._getDayCount() >= max) {
			// The count is kept by UTC day: see _today()
			let midnight = new Date(now);
			midnight.setUTCHours(24, 0, 0, 0);
			return { reason: 'dailyLimit', until: midnight.getTime(), max };
		}
		return null;
	};

	/**
	 * Why nothing queued in Zotero will be fetched right now, for the card
	 *
	 * @return {Object|null} As getHold, or { reason: 'docs' } while the queue in Docs is worked
	 *     instead. Added 2026-12-17.
	 */
	this.getHoldInZotero = function () {
		return this._usesDocs() ? { reason: 'docs' } : this.getHold();
	};

	this._process = async function (entry, queue) {
		let result = await Zotero.ProxyPDF._resolve({ DOI: entry.DOI }, null);
		if (result && result.needsLogin) {
			// Says nothing about this item, so it doesn't use up one of its attempts
			await this._fail(queue, entry, result.reason, { countAttempt: false });
			this._holdForSignIn();
			return `sign-in needed for ${entry.itemKey}`;
		}
		this._passedSignIn(result);
		if (!result || !result.url) {
			await this._fail(queue, entry, (result && result.reason) || 'No PDF found on the publisher page');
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
			await this._fail(queue, entry, problem);
			return `download failed for ${entry.itemKey}: ${problem}`;
		}
		this._consecutiveBlocks = 0;

		if (!(await queue.attach(entry, result.url, pdf))) {
			return `PDF not taken for ${entry.itemKey}`;
		}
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

	this._fail = async function (queue, entry, reason, options = {}) {
		try {
			await queue.fail(entry, reason, options);
		}
		catch (e) {
			Zotero.debug(`PDFQueueWorker: Could not report failure for ${entry.itemKey}: ${e}`);
		}
	};

	this._pause = function (ms) {
		let now = Date.now();
		Zotero.Prefs.set('proxyPDF.queue.pausedSince', now);
		Zotero.Prefs.set('proxyPDF.queue.pausedUntil', now + ms);
	};

	/**
	 * @return {Object|null} What is known about a wait for a sign-in, in force or lifted in
	 *     the last few minutes
	 */
	this._getSignIn = function () {
		let signIn = Zotero.Prefs.get(SIGN_IN_PREF);
		return (signIn && typeof signIn == 'object') ? Object.assign({}, signIn) : null;
	};

	/**
	 * @return {Object|null} The wait for a sign-in, if one is in force
	 */
	this._getSignInHold = function () {
		let signIn = this._getSignIn();
		return (signIn && !signIn.lifted) ? signIn : null;
	};

	/**
	 * The proxy asked for a sign-in: stop fetching until the session is seen to be back.
	 *
	 * The user is told once for each wait: a notification, the bar on the page in front, and a
	 * badge on the toolbar button that stays until the wait ends. A wait that is already in
	 * force (this was one of its occasional tries), or that was lifted a few minutes ago and
	 * turns out not to be over, is carried on without telling them again.
	 *
	 * @return {Boolean} Whether this began a new wait
	 */
	this._holdForSignIn = function () {
		let now = Date.now();
		let signIn = this._getSignIn();
		let isNew = !signIn || (!!signIn.lifted && now - signIn.lifted > SIGN_IN_SAME_HOLD);
		if (isNew) {
			signIn = { since: now, retries: 0 };
		}
		else {
			// The proxy's answer that lifted it was wrong, so it isn't asked again this wait
			if (signIn.lifted && signIn.liftedBy == 'probe') signIn.probeWrong = true;
			signIn.retries = (signIn.retries || 0) + 1;
			delete signIn.lifted;
			delete signIn.liftedBy;
		}
		signIn.retryAt = now + SIGN_IN_RETRY[Math.min(signIn.retries, SIGN_IN_RETRY.length - 1)];
		signIn.checkedAt = now;
		Zotero.Prefs.set(SIGN_IN_PREF, signIn);
		this._showSignIn(true);
		if (isNew) Zotero.ProxyPDF.announceSignIn();
		return isNew;
	};

	/**
	 * An article got past the point where the proxy would have asked for a sign-in
	 */
	this._passedSignIn = function (result) {
		let signIn = this._getSignIn();
		if (!signIn) return;
		if (result && result.url && !result.unproxied) {
			// A PDF link found through the proxy: no doubt about the session
			Zotero.Prefs.set(SIGN_IN_PREF, null);
			if (!signIn.lifted) this._showSignIn(false);
		}
		else {
			this._liftSignIn('attempt');
		}
	};

	/**
	 * While waiting for a sign-in, ask the proxy now and then whether the session is back
	 *
	 * @return {Promise<Boolean>} True if it is, and the wait has been lifted
	 */
	this._checkSignIn = async function (signIn, now) {
		if (signIn.probeWrong) return false;
		let gap = now - signIn.since < SIGN_IN_FIRST_HOUR ? SIGN_IN_CHECK : SIGN_IN_CHECK_LATER;
		if (now - (signIn.checkedAt || 0) < gap) return false;
		signIn.checkedAt = now;
		Zotero.Prefs.set(SIGN_IN_PREF, signIn);
		if ((await Zotero.ProxyPDF.checkSession()) != 'signedIn') return false;
		return this._liftSignIn('probe');
	};

	/**
	 * @param {String} by - What showed the session to be back: 'tab' (a page loaded through
	 *     the proxy), 'probe' (the proxy's answer to a background request), 'check' (the same,
	 *     asked for from the card or the settings), or 'attempt' (an article got through)
	 * @return {Boolean} False if no wait was in force
	 */
	this._liftSignIn = function (by) {
		let signIn = this._getSignInHold();
		if (!signIn) return false;
		// Kept for a few minutes, in case it turns out not to be over: see _holdForSignIn
		signIn.lifted = Date.now();
		signIn.liftedBy = by;
		Zotero.Prefs.set(SIGN_IN_PREF, signIn);
		Zotero.debug(`PDFQueueWorker: Sign-in seen (${by}); fetching again`);
		this._showSignIn(false);
		return true;
	};

	/**
	 * End a wait for a sign-in and get on with the queue. Does nothing if none is in force.
	 *
	 * @param {String} by - See _liftSignIn
	 * @return {Promise<Boolean>} Whether a wait was ended
	 */
	this.resume = async function (by) {
		if (!this._liftSignIn(by)) return false;
		// Neither is awaited: a fetch can take a minute
		this._reportHold().catch(e => Zotero.debug(`PDFQueueWorker: ${e}`));
		this.tick();
		return true;
	};

	/**
	 * A tab has finished loading. While the queue waits for a sign-in, a publisher's page
	 * served through the proxy shows the session is back, and the proxy's own page, or
	 * anything in the tab opened for the sign-in, is a reason to ask the proxy. Only the
	 * tab's address is looked at.
	 */
	this.onTabLoaded = async function (tab) {
		let signIn = this._getSignInHold();
		if (!signIn || !tab || !/^https?:/i.test(tab.url || '')) return;
		let loginURL = Zotero.ProxyPDF._getLoginURL();
		if (!loginURL) return;
		let onProxy = Zotero.ProxyPDF._isProxyHost(tab.url, loginURL);
		if (onProxy && !Zotero.ProxyPDF._isLoginPage(tab.url)) {
			await this.resume('tab');
			return;
		}
		if ((!onProxy && tab.id !== signIn.tabId) || signIn.probeWrong) return;
		if ((await Zotero.ProxyPDF.checkSession()) == 'signedIn') await this.resume('probe');
	};

	/**
	 * The sign-in page was opened in this tab, from the notification, the card, the toolbar
	 * button's menu or the settings
	 */
	this.onSignInOpened = function (tab) {
		let signIn = this._getSignInHold();
		if (!signIn || !tab || typeof tab.id != 'number') return;
		signIn.tabId = tab.id;
		Zotero.Prefs.set(SIGN_IN_PREF, signIn);
	};

	/**
	 * Show or clear the signs of a wait for a sign-in: the toolbar badge, and the browser's
	 * notification once it is over
	 */
	this._showSignIn = function (on) {
		try {
			if (!on) Zotero.ProxyPDF.dismissSignInNotice();
			if (Zotero.PagePanel) {
				Zotero.PagePanel.showSignInBadge(on).catch(e => Zotero.debug(`PDFQueueWorker: ${e}`));
			}
		}
		catch (e) {
			Zotero.debug(`PDFQueueWorker: Could not update the sign-in badge: ${e}`);
		}
	};

	/**
	 * Tell Zotero (the MCP plugin) or Docs what is holding the queue, so that an agent asking about
	 * its requests can say what the user has to do. Sent when the hold changes, and every few
	 * minutes while one lasts, which is how the plugin tells a hold from a closed browser.
	 * A plugin without the endpoint is simply not told.
	 */
	this._reportHold = async function () {
		let hold = this.getHold();
		let key = hold ? [hold.reason, hold.since || '', hold.until || ''].join(':') : '';
		// Docs has not been told what Zotero was
		if (key && this._usesDocs()) key = `docs:${key}`;
		let last = Zotero.Prefs.get('proxyPDF.queue.holdReported') || {};
		let now = Date.now();
		// With fetching turned off nothing runs, so that is said once and not repeated
		let again = !!key && hold.reason != 'off' && now - last.time >= HOLD_REPORT_INTERVAL;
		if (key == (last.key || '') && !again) return;
		try {
			await this._getQueue().hold(hold);
		}
		catch (e) {
			// Docs has not heard of it: tell it at the next tick
			if (this._usesDocs()) return;
			// Zotero closed: tell it at the next tick. An older plugin (404): at the next change.
			if (!e.status && hold && hold.reason != 'off') return;
			Zotero.debug(`PDFQueueWorker: Could not report the hold (HTTP ${e.status || 0})`);
		}
		Zotero.Prefs.set('proxyPDF.queue.holdReported', { key, time: now });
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
