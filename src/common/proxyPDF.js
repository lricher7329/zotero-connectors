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
 * Finds a publisher PDF for an item through the user's institutional proxy.
 *
 * Used when the page being saved (e.g., a PubMed record) doesn't offer a PDF itself. The item's
 * DOI is resolved to the publisher's landing page, the landing page is loaded through the proxy
 * with the user's existing proxy session, and the PDF URL is read from the page's
 * citation_pdf_url meta tag.
 *
 * Runs in the background context. Never handles credentials -- if the proxy session has expired,
 * the user is asked to sign in themselves.
 */
Zotero.ProxyPDF = new function () {
	const DOI_RESOLVER = "https://doi.org/";
	const REQUEST_TIMEOUT = 30000;
	const REASON_LOGIN = "Library proxy sign-in needed";
	// One notification at a time: a new one replaces the last
	const NOTIFICATION_ID = "proxy-sign-in";
	const SESSION_TIMEOUT = 15000;

	// Timings for reading the landing page in a background tab (properties so tests can shorten them)
	this._tabTimeout = 45000;
	this._tabPollInterval = 1000;
	// How long a fully loaded page gets to show the tag before we give up on it. Covers
	// bot-check interstitials that reload into the real page.
	this._tabSettleTime = 12000;

	/**
	 * @param {Object} item - Needs only `DOI` and/or `extra`
	 * @param {Object} [tab] - Tab the save was started from, for the sign-in notification
	 * @return {Promise<Object|null>} `{ url, referrer }` for a PDF reachable through the proxy;
	 *     `{ reason }` if none could be found, with `needsLogin: true` when the proxy session has
	 *     expired; or null if there was nothing to try (feature off, no DOI, no proxy configured)
	 */
	this.resolve = function (item, tab) {
		return this._resolve(item, () => this._notifyLogin(tab));
	};

	/**
	 * Whether a lookup is worth starting: the feature is on, the item has a DOI, and a proxy
	 * is configured. Lets the caller show progress only when something will happen.
	 *
	 * @param {Object} item - Needs only `DOI` and/or `extra`
	 * @return {Boolean}
	 */
	this.canResolve = function (item) {
		if (!Zotero.Prefs.get('proxyPDF.enabled') || !this._getDOI(item)) return false;
		return !!this._getLoginURL()
			|| !!(Zotero.Proxies.transparent && Zotero.Proxies.proxies && Zotero.Proxies.proxies.length);
	};

	/**
	 * @param {Object} item
	 * @param {Function} [onNeedsLogin] - Called when the proxy session has expired. Background
	 *     callers that shouldn't interrupt the user pass nothing.
	 */
	this._resolve = async function (item, onNeedsLogin) {
		try {
			if (!Zotero.Prefs.get('proxyPDF.enabled')) return null;

			let doi = this._getDOI(item);
			if (!doi) {
				Zotero.debug("ProxyPDF: Item has no DOI");
				return null;
			}

			let landingURL = await this._getLandingURL(doi);
			let proxiedLandingURL = this._toProxy(landingURL);
			if (!proxiedLandingURL) {
				Zotero.debug(`ProxyPDF: No proxy configured for ${landingURL}`);
				return null;
			}

			// Elsevier DOIs stop at a forwarding address that leads to either ScienceDirect or
			// the journal's own site. Libraries usually subscribe through ScienceDirect, so
			// try the article there first.
			// What each step found, for the failure reason
			let trail = [];
			let note = (label, r) => trail.push(`${label}: ${String((r && r.why) || 'no PDF link').slice(0, 110)}`);
			let scienceDirectURL = this._getScienceDirectURL(landingURL);
			if (scienceDirectURL) {
				let proxiedSDURL = this._toProxy(scienceDirectURL);
				if (!proxiedSDURL || proxiedSDURL == scienceDirectURL) {
					trail.push('sciencedirect via proxy: skipped');
				}
				else {
					let sd = await this._findPDFURL(proxiedSDURL);
					if (!sd.pdfURL) note('sciencedirect via proxy', sd);
					if (sd.needsLogin) {
						if (onNeedsLogin) onNeedsLogin();
						return { needsLogin: true, reason: REASON_LOGIN };
					}
					if (sd.pdfURL) {
						let proxiedPDFURL = this._toProxy(sd.pdfURL);
						if (proxiedPDFURL) {
							Zotero.debug(`ProxyPDF: Found ${proxiedPDFURL} on ScienceDirect`);
							return { url: proxiedPDFURL, referrer: sd.pageURL };
						}
					}
				}
			}

			let found = await this._findPDFURL(proxiedLandingURL);
			if (found.needsLogin) {
				Zotero.debug("ProxyPDF: Proxy session has expired");
				if (onNeedsLogin) onNeedsLogin();
				return { needsLogin: true, reason: REASON_LOGIN };
			}
			if (found.pdfURL) {
				let proxiedPDFURL = this._toProxy(found.pdfURL);
				if (!proxiedPDFURL) return null;
				Zotero.debug(`ProxyPDF: Found ${proxiedPDFURL}`);
				return { url: proxiedPDFURL, referrer: found.pageURL };
			}
			let hostOf = (url) => {
				try {
					return new URL(url).host;
				}
				catch (e) {
					return url;
				}
			};
			note(`${hostOf(landingURL)} via proxy`, found);
			if (found.notCovered && proxiedLandingURL != landingURL) {
				// The proxy answered with a page of its own rather than the publisher's, which
				// is what it does for a site the library hasn't set it up for. Load the page
				// without the proxy to see where the article really lives.
				Zotero.debug(`ProxyPDF: Proxy doesn't cover ${landingURL}; trying it directly`);
				let open = await this._findPDFURL(landingURL);
				let finalURL = open.pageURL;
				trail.push(`${hostOf(landingURL)} direct: ended at ${hostOf(finalURL || '?')}, `
					+ (open.pdfURL ? 'PDF link found' : String(open.why).slice(0, 80)));
				if (finalURL && !this._sameHost(finalURL, landingURL)) {
					// The DOI led to a forwarding address (e.g., linkinghub.elsevier.com) that
					// the proxy doesn't know, but it may well serve the site behind it
					let proxiedFinalURL = this._toProxy(finalURL);
					if (proxiedFinalURL && proxiedFinalURL != finalURL) {
						Zotero.debug(`ProxyPDF: Article is at ${finalURL}; trying that through the proxy`);
						let second = await this._findPDFURL(proxiedFinalURL);
						if (second.needsLogin) {
							if (onNeedsLogin) onNeedsLogin();
							return { needsLogin: true, reason: REASON_LOGIN };
						}
						if (second.pdfURL) {
							let proxiedPDFURL = this._toProxy(second.pdfURL);
							if (proxiedPDFURL) return { url: proxiedPDFURL, referrer: second.pageURL };
						}
						note(`${hostOf(finalURL)} via proxy`, second);
					}
				}
				// Open-access journals are often not set up in the proxy, and need none
				if (open.pdfURL) {
					Zotero.debug(`ProxyPDF: Found ${open.pdfURL} without the proxy`);
					return { url: open.pdfURL, referrer: open.pageURL, unproxied: true, trail: trail.join('; ') };
				}
			}
			let why = trail.length == 1 ? found.why : trail.join('; ');
			Zotero.debug(`ProxyPDF: No citation_pdf_url for ${doi}: ${trail.join('; ')}`);
			return { reason: why };
		}
		catch (e) {
			// Never let a failure here break the save -- the caller falls back to other resolvers
			Zotero.debug(`ProxyPDF: Failed to resolve PDF: ${e}`);
			return { reason: `Could not reach the publisher's page (${e.message || e})` };
		}
	};

	/**
	 * Load the landing page in a background tab, as the user's browser would, and read
	 * citation_pdf_url from it. The tab is closed afterwards.
	 *
	 * @param {String} url - Proxied landing page URL
	 * @return {Promise<Object|null>} `{ pdfURL, pageURL }`, `{ needsLogin: true }`, or null
	 */
	this._readLandingPageInTab = async function (url) {
		// Safari can't run a script in a tab it opened in the background
		if (Zotero.isSafari || typeof browser == 'undefined' || !browser.scripting) return null;

		let tab = await browser.tabs.create({ url, active: false });
		try {
			let deadline = Date.now() + this._tabTimeout;
			let loadedAt = null;
			let last = { status: '', url: '', title: '', scriptError: '', hasPassword: false };
			while (Date.now() < deadline) {
				await new Promise(resolve => setTimeout(resolve, this._tabPollInterval));
				let current = await browser.tabs.get(tab.id);
				last.status = current.status;
				last.url = current.url || last.url;
				let loaded = current.status == 'complete';

				// The tag is in the page's head, so it can be read while the rest of the page
				// (ads, trackers) is still loading -- in a background tab that can take minutes
				let page = null;
				if (/^https?:/.test(current.url || '')) {
					try {
						let results = await browser.scripting.executeScript({
							target: { tabId: tab.id },
							func: function () {
								let meta = document.querySelector('meta[name="citation_pdf_url" i]');
								let pdfURL = meta ? meta.getAttribute('content') : null;
								if (!pdfURL) {
									// Pages without the tag: ScienceDirect's "View PDF" link, then
									// the PDF link of Atypon sites (NEJM, Wiley, Taylor & Francis,
									// SAGE), which is /doi/pdf/<DOI> or a variant of it. Only a
									// link to this article's own DOI counts, not one to a cited
									// or related article.
									let link = document.querySelector('a[href*="/pdfft?"]');
									if (!link) {
										let m = location.pathname.match(/\/doi\/(?:full\/|abs\/|epdf\/)?(10\.\d{4,9}\/[^?#]+)/);
										let doi = m && decodeURIComponent(m[1]).toLowerCase();
										if (doi) {
											link = Array.from(document.querySelectorAll(
												'a[href*="/doi/pdf/"], a[href*="/doi/pdfdirect/"], a[href*="/doi/epdf/"], a[href*="/doi/reader/"]'
											)).find((a) => {
												let path = decodeURIComponent(new URL(a.href).pathname).toLowerCase();
												return path.endsWith('/' + doi);
											});
										}
									}
									if (link) {
										// The reader pages (epdf, and SAGE's reader) have the file
										// itself at pdf
										pdfURL = link.href.replace(/\/doi\/(?:epdf|reader)\//, '/doi/pdf/');
									}
									if (!pdfURL) {
										// Ingenta Edify sites (Annual Reviews, the Microbiology
										// Society): the PDF button is a form, not a link, and a
										// plain request to its address returns the file.
										// Supplements have the same form, so take the one whose
										// item is this page.
										let here = location.pathname.toLowerCase();
										let nodes = document.querySelectorAll(
											'form[action*="/deliver/fulltext/"], a[href*="/deliver/fulltext/"]'
										);
										for (let node of nodes) {
											try {
												let target = new URL(
													node.getAttribute('action') || node.getAttribute('href'), location.href
												);
												let item = (target.searchParams.get('itemId') || '').toLowerCase();
												if (/\.pdf$/i.test(target.pathname) && item == here) {
													pdfURL = target.href;
													break;
												}
											}
											catch (e) {}
										}
									}
									if (!pdfURL) {
										// Wolters Kluwer journals, at journals.lww.com or (since they moved to
										// Ovid) www.ovid.com/jnls: the article is at
										// /<journal>/fulltext/<DOI>~<title> (or /abstract/) and its file at
										// the same address under /pdf/. The page's PDF button is a script,
										// but its "Download PDF" link has that address. On Ovid the address
										// only gives the file with the ~<title> part, so the link's own
										// address is used when there is one.
										let m = location.pathname.match(/^((?:\/jnls)?\/[^/]+)\/(?:fulltext|abstract)(\/10\.\d{4,9}\/.+)$/i);
										if (m) {
											let expected = (m[1] + '/pdf' + m[2]).toLowerCase();
											let own = Array.from(document.querySelectorAll('a[href*="/pdf/10."]')).find((a) => {
												let path = new URL(a.href).pathname.toLowerCase();
												return path == expected || path.startsWith(expected + '~');
											});
											let isLWW = /(^|[.-])(journals[.-]lww|www[.-]ovid)[.-]com([.-]|$)/i.test(location.hostname);
											if (own) pdfURL = location.origin + new URL(own.href).pathname;
											else if (isLWW) pdfURL = location.origin + m[1] + '/pdf' + m[2];
										}
									}
								}
								return {
									pdfURL,
									pageURL: location.href,
									title: document.title,
									hasPassword: !!document.querySelector('input[type="password"]'),
									text: ((document.body && document.body.innerText) || '')
										.replace(/\s+/g, ' ').trim().slice(0, 120),
								};
							},
						});
						page = results && results[0] && results[0].result;
						if (page) {
							last.title = page.title || '';
							last.hasPassword = !!page.hasPassword;
							last.text = page.text || '';
							last.scriptError = '';
						}
					}
					catch (e) {
						// Page navigated away mid-check (e.g., a bot check redirecting); try again
						last.scriptError = e.message || String(e);
					}
				}
				if (page && page.pdfURL && !this._isLoginPage(current.url)) {
					return { pdfURL: page.pdfURL, pageURL: page.pageURL };
				}

				if (!loaded) {
					loadedAt = null;
					continue;
				}
				if (!loadedAt) loadedAt = Date.now();
				if (Date.now() - loadedAt > this._tabSettleTime) break;
			}
			Zotero.debug(`ProxyPDF: Background tab found no citation_pdf_url: ${JSON.stringify(last)}`);
			if (last.hasPassword && this._isSignInPage(url, last.url)) return { needsLogin: true };
			if (last.status == 'complete' && this._isLoginPage(last.url)) {
				// The proxy's own page without a sign-in form: it has a session but won't
				// serve this site
				// What the proxy said goes in the reason, since its pages differ by library
				let said = [last.title, last.text].filter(Boolean).join(' -- ');
				return {
					pdfURL: null, notCovered: true, finalURL: last.url,
					why: "Site not available through the library proxy" + (said ? ` (proxy said: ${said})` : ''),
				};
			}
			return { pdfURL: null, finalURL: last.url, why: this._describeTabFailure(last) };
		}
		finally {
			try {
				await browser.tabs.remove(tab.id);
			}
			catch (e) {}
		}
	};

	/**
	 * Some publishers advertise a reader page as the article's PDF. Return the address of the
	 * file itself where we know it, or the URL unchanged.
	 */
	this._toFileURL = function (pdfURL) {
		try {
			let url = new URL(pdfURL);
			// Wiley Online Library, directly or as a proxy-rewritten host: /doi/pdf/ and
			// /doi/epdf/ are reader pages, /doi/pdfdirect/ is the file
			if (/(^|[.-])onlinelibrary[.-]wiley[.-]com([.-]|$)/i.test(url.hostname)) {
				let path = url.pathname.replace(/^\/doi\/(?:pdf|epdf)\//, '/doi/pdfdirect/');
				if (path != url.pathname) {
					url.pathname = path;
					url.search = '?download=true';
					return url.href;
				}
			}
		}
		catch (e) {}
		return pdfURL;
	};

	/**
	 * Where to send the user to read an article on the publisher's site -- the manual route
	 * for when the PDF can't be fetched automatically
	 *
	 * @param {String|null} doi - The article's DOI, if the page gave one
	 * @param {String} pageURL - The page the user is on, used when there's no DOI
	 * @param {Boolean} viaProxy - Go through the library proxy
	 * @return {Promise<String|null>} The address to open, or null if there is nowhere to go
	 */
	this.getPublisherURL = async function (doi, pageURL, viaProxy) {
		let target = pageURL;
		doi = this._getDOI({ DOI: doi });
		if (doi) {
			let landingURL = await this._getLandingURL(doi);
			target = this._getScienceDirectURL(landingURL) || landingURL;
		}
		else if (!viaProxy) {
			// Without a DOI we only know the page the user is already on
			return null;
		}
		if (!/^https?:/.test(target || '')) return null;
		if (!viaProxy) return target;
		return this._toProxy(target) || null;
	};

	/**
	 * Read the article's DOI from a tab: the citation tags publishers and PubMed provide,
	 * then the first doi.org link on the page
	 *
	 * @return {Promise<String|null>}
	 */
	this.getDOIFromTab = async function (tab) {
		if (typeof browser == 'undefined' || !browser.scripting) return null;
		try {
			let results = await browser.scripting.executeScript({
				target: { tabId: tab.id },
				func: function () {
					for (let name of ['citation_doi', 'dc.identifier', 'DC.Identifier', 'prism.doi']) {
						let meta = document.querySelector(`meta[name="${name}" i]`);
						let content = meta && meta.getAttribute('content');
						if (content && /10\.\d{4,9}\//.test(content)) return content;
					}
					let link = document.querySelector('a[href*="doi.org/10."]');
					return link ? link.href : null;
				},
			});
			let found = results && results[0] && results[0].result;
			return found ? this._getDOI({ DOI: String(found).replace(/^doi:\s*/i, '') }) : null;
		}
		catch (e) {
			Zotero.debug(`ProxyPDF: Could not read a DOI from the tab: ${e}`);
			return null;
		}
	};

	/**
	 * Open the publisher's page for the article shown in a tab, in a new tab beside it
	 *
	 * @return {Promise<String|null>} The address opened, or null
	 */
	this.openPublisherPage = async function (tab, viaProxy) {
		let doi = await this.getDOIFromTab(tab);
		let url = await this.getPublisherURL(doi, tab.url, viaProxy);
		if (!url) {
			Zotero.debug("ProxyPDF: No publisher page to open for this tab");
			return null;
		}
		await browser.tabs.create({ url, index: tab.index + 1, openerTabId: tab.id });
		return url;
	};

	/**
	 * @return {String|null} The ScienceDirect page for an Elsevier forwarding address
	 *     (https://linkinghub.elsevier.com/retrieve/pii/S0022347611013321), or null
	 */
	this._getScienceDirectURL = function (url) {
		let m = /^https?:\/\/linkinghub\.elsevier\.com\/retrieve\/pii\/([A-Z0-9()-]+)/i.exec(url || '');
		if (!m) return null;
		return 'https://www.sciencedirect.com/science/article/pii/' + m[1].replace(/[()-]/g, '');
	};

	/**
	 * Find the PDF link on a landing page: first with a plain request, then in a background tab
	 *
	 * @return {Promise<Object>} { pdfURL, pageURL }, { needsLogin: true }, or
	 *     { why, [notCovered] } when no link was found
	 */
	this._findPDFURL = async function (url) {
		// First a plain request, which is quick and opens nothing
		Zotero.debug(`ProxyPDF: Loading ${url}`);
		let directOutcome;
		try {
			let xhr = await Zotero.HTTP.request("GET", url, {
				responseType: "text",
				timeout: REQUEST_TIMEOUT,
				successCodes: false,
			});
			let pageURL = xhr.responseURL || '';
			directOutcome = `HTTP ${xhr.status}`;
			if (this._isLoginPage(pageURL)) {
				directOutcome = 'proxy page';
			}
			else if (xhr.status >= 200 && xhr.status < 400) {
				let pdfURL = this._getPDFURLFromHTML(xhr.responseText || xhr.response, pageURL);
				if (pdfURL) return { pdfURL: this._toFileURL(pdfURL), pageURL };
			}
		}
		catch (e) {
			directOutcome = String(e);
		}
		// A scripted request often doesn't get the real page: publishers answer it with a
		// bot check (HTTP 403), and it may not carry the proxy session. A page load in a
		// background tab is what the user's browser would do, so it has the final say.
		Zotero.debug(`ProxyPDF: No citation_pdf_url from a direct request (${directOutcome}); trying a background tab`);
		let page = await this._readLandingPageInTab(url);
		if (page && page.needsLogin) return { needsLogin: true };
		if (page && page.pdfURL) {
			try {
				let pdfURL = new URL(page.pdfURL, page.pageURL).href;
				if (/^https?:/.test(pdfURL)) return { pdfURL: this._toFileURL(pdfURL), pageURL: page.pageURL };
			}
			catch (e) {}
		}
		return {
			why: (page && page.why) || "No PDF link found on the publisher's page",
			notCovered: !!(page && page.notCovered),
			// Where the browser ended up, which may be several page-level redirects on
			pageURL: (page && page.finalURL) || '',
		};
	};

	/**
	 * Whether a page with a password field is the library's sign-in, rather than a publisher
	 * page that merely has its own sign-in form in the header (as SAGE's do)
	 *
	 * @param {String} requestedURL - What the tab was opened at
	 * @param {String} finalURL - Where it ended up
	 */
	this._isSignInPage = function (requestedURL, finalURL) {
		// The proxy's own page
		if (this._isLoginPage(finalURL)) return true;
		let loginURL = this._getLoginURL();
		if (!loginURL) return false;
		// Only a request sent to the proxy's login link, or to its sign-in page with no
		// article address, can end at the library's sign-on
		let toSignInPage = requestedURL == this.getSignInURL();
		if (!toSignInPage && !requestedURL.startsWith(loginURL)) return false;
		// A publisher page served through the proxy: the session is fine
		if (this._isProxyHost(finalURL, loginURL)) return false;
		if (!toSignInPage) {
			// The proxy passed us on to the site itself, unproxied
			let target = requestedURL.slice(loginURL.length);
			try {
				target = /^https?%3A/i.test(target) ? decodeURIComponent(target) : target;
				if (this._sameHost(target, finalURL)) return false;
			}
			catch (e) {}
		}
		// Somewhere else with a password field: the single sign-on the proxy hands over to
		return true;
	};

	/**
	 * A short reason, for the progress window, for a background tab that gave no PDF link
	 */
	this._describeTabFailure = function (last) {
		let host = '';
		try {
			host = new URL(last.url).host;
		}
		catch (e) {}
		if (/just a moment|attention required|verify you are human|access denied/i.test(last.title)) {
			return `Bot check on ${host}`;
		}
		if (last.scriptError) return `Could not read ${host || 'page'}: ${last.scriptError}`;
		if (last.status != 'complete' && !last.title) return `Page did not load: ${host || 'no address'}`;
		return `No PDF link on ${host}`;
	};

	/**
	 * @return {String|null} A bare DOI from the item's DOI field or an Extra line
	 */
	this._getDOI = function (item) {
		let doi = item && item.DOI;
		if (!doi && item && typeof item.extra == 'string') {
			let m = item.extra.match(/^\s*DOI:\s*(\S+)\s*$/mi);
			if (m) doi = m[1];
		}
		if (typeof doi != 'string') return null;
		doi = doi.trim().replace(/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)/i, '');
		return /^10\.\d{4,9}\/\S+$/.test(doi) ? doi : null;
	};

	/**
	 * Follow the DOI to the publisher's landing page. If the publisher refuses the unproxied
	 * request, fall back to the DOI URL itself, which most proxies can resolve.
	 */
	this._getLandingURL = async function (doi) {
		let doiURL = DOI_RESOLVER + encodeURI(doi);
		try {
			let xhr = await Zotero.HTTP.request("GET", doiURL, {
				responseType: "text",
				timeout: REQUEST_TIMEOUT,
				successCodes: false,
			});
			if (xhr.responseURL && !xhr.responseURL.startsWith(DOI_RESOLVER)) {
				return xhr.responseURL;
			}
		}
		catch (e) {
			Zotero.debug(`ProxyPDF: Could not follow ${doiURL}: ${e}`);
		}
		return doiURL;
	};

	/**
	 * @return {String|false} The URL as reached through the proxy, or false if no proxy is
	 *     configured for it
	 */
	this._toProxy = function (url) {
		// Already proxied
		if (Zotero.Proxies.proxyToProper(url, true)) return url;
		let loginURL = this._getLoginURL();
		if (loginURL && this._isProxyHost(url, loginURL)) return url;

		// A proxy the connector already associates with this host
		let proxied = Zotero.Proxies.transparent && Zotero.Proxies.properToProxy(url, true);
		if (proxied) return proxied;

		// The proxy's login URL, which redirects to the proxied page when a session exists
		if (loginURL) {
			// EZproxy's "url=" takes the address as it is -- an encoded one isn't recognised,
			// and the proxy shows its menu instead. Its "qurl=" is the form that takes an
			// encoded address, as do other proxies' parameters.
			let asIs = /[?&]url=$/i.test(loginURL);
			return loginURL + (asIs ? url : encodeURIComponent(url));
		}
		return false;
	};

	/**
	 * @return {String} The configured login URL prefix (e.g.,
	 *     https://login.proxy.example.edu/login?url=), or an empty string
	 */
	this._getLoginURL = function () {
		let loginURL = (Zotero.Prefs.get('proxyPDF.loginURL') || '').trim();
		return /^https:\/\/[^/]+\/\S*$/.test(loginURL) ? loginURL : '';
	};

	/**
	 * True if the URL is on the proxy itself: its login host, or a rewritten publisher host
	 * under it (journal-example-org.login.proxy.example.edu or .proxy.example.edu)
	 */
	this._isProxyHost = function (url, loginURL) {
		try {
			let host = new URL(url).host;
			let loginHost = new URL(loginURL).host;
			return host == loginHost
				|| host.endsWith('.' + loginHost)
				|| host.endsWith('.' + loginHost.replace(/^login\./, ''));
		}
		catch (e) {
			return false;
		}
	};

	this._sameHost = function (url1, url2) {
		try {
			return new URL(url1).host == new URL(url2).host;
		}
		catch (e) {
			return false;
		}
	};

	/**
	 * True for the proxy's own pages (sign-in, menu, errors), as opposed to a publisher's page
	 * served through it
	 */
	this._isLoginPage = function (url) {
		let loginURL = this._getLoginURL();
		if (!loginURL) return false;
		try {
			let host = new URL(url).host;
			let loginHost = new URL(loginURL).host;
			// Some proxies serve their own pages from login.<proxy name>, even when the proxy
			// name itself starts with "login."
			return host == loginHost || host == 'login.' + loginHost;
		}
		catch (e) {
			return false;
		}
	};

	/**
	 * Read citation_pdf_url from page HTML, or failing that the PDF form of an Ingenta Edify site. Uses a regexp because the background context
	 * has no DOMParser in MV3.
	 *
	 * @param {String} html
	 * @param {String} baseURL - URL the page was loaded from, for relative URLs
	 * @return {String|null}
	 */
	this._getPDFURLFromHTML = function (html, baseURL) {
		if (typeof html != 'string') return null;
		for (let m of html.matchAll(/<meta\b[^>]*>/gi)) {
			let tag = m[0];
			let name = this._getAttribute(tag, 'name') || this._getAttribute(tag, 'property');
			if (!name || name.toLowerCase() != 'citation_pdf_url') continue;
			let content = this._getAttribute(tag, 'content');
			if (!content) continue;
			try {
				let url = new URL(this._decodeEntities(content.trim()), baseURL);
				if (url.protocol == 'https:' || url.protocol == 'http:') return url.href;
			}
			catch (e) {}
		}
		// Ingenta Edify sites (Annual Reviews, the Microbiology Society) have no such tag: the
		// PDF button is a form whose address returns the file. Supplements have the same form,
		// so only the one whose item is this page counts.
		let here;
		try {
			here = new URL(baseURL).pathname.toLowerCase();
		}
		catch (e) {
			return null;
		}
		for (let m of html.matchAll(/<(?:form|a)\b[^>]*>/gi)) {
			let target = this._getAttribute(m[0], 'action') || this._getAttribute(m[0], 'href');
			if (!target || !target.includes('/deliver/fulltext/')) continue;
			try {
				let url = new URL(this._decodeEntities(target.trim()), baseURL);
				let item = (url.searchParams.get('itemId') || '').toLowerCase();
				if (/^https?:$/.test(url.protocol) && /\.pdf$/i.test(url.pathname) && item == here) {
					return url.href;
				}
			}
			catch (e) {}
		}
		// Wolters Kluwer journals, at journals.lww.com or (since they moved to Ovid)
		// www.ovid.com/jnls: the file is at the article's own address with /pdf/ in place of
		// /fulltext/ or /abstract/. Taken from the page's "Download PDF" link, or built for
		// those two hosts (directly or as a proxy-rewritten host) when the link isn't there.
		// On Ovid the address only gives the file with its ~<title> part, which the link has
		// even when the page's own address doesn't.
		let page;
		try {
			page = new URL(baseURL);
		}
		catch (e) {
			return null;
		}
		let m = page.pathname.match(/^((?:\/jnls)?\/[^/]+)\/(?:fulltext|abstract)(\/10\.\d{4,9}\/.+)$/i);
		if (m) {
			let expected = (m[1] + '/pdf' + m[2]).toLowerCase();
			for (let tag of html.matchAll(/<a\b[^>]*>/gi)) {
				let href = this._getAttribute(tag[0], 'href');
				if (!href || !href.includes('/pdf/10.')) continue;
				try {
					let url = new URL(this._decodeEntities(href.trim()), baseURL);
					let path = url.pathname.toLowerCase();
					if (path == expected || path.startsWith(expected + '~')) {
						return page.origin + url.pathname;
					}
				}
				catch (e) {}
			}
			if (/(^|[.-])(journals[.-]lww|www[.-]ovid)[.-]com([.-]|$)/i.test(page.hostname)) {
				return page.origin + m[1] + '/pdf' + m[2];
			}
		}
		return null;
	};

	this._getAttribute = function (tag, attribute) {
		let m = tag.match(new RegExp(`\\s${attribute}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i'));
		if (!m) return null;
		return m[1] !== undefined ? m[1] : (m[2] !== undefined ? m[2] : m[3]);
	};

	this._decodeEntities = function (str) {
		return str.replace(/&amp;/gi, '&')
			.replace(/&#x2f;/gi, '/')
			.replace(/&#47;/g, '/')
			.replace(/&quot;/gi, '"')
			.replace(/&#39;/g, "'");
	};

	/**
	 * The proxy's own sign-in page. The user signs in there themselves: the connector never
	 * reads, fills in or submits the form.
	 *
	 * @return {String} e.g. https://login.proxy.example.edu/login, or '' if no proxy is set
	 */
	this.getSignInURL = function () {
		let loginURL = this._getLoginURL();
		return loginURL ? new URL(loginURL).origin + "/login" : '';
	};

	/**
	 * Open the proxy's sign-in page in a new tab, in front
	 *
	 * @param {Object} [tab] - The tab the request came from; the new one opens beside it
	 * @return {Promise<Boolean>} False if no proxy is set up
	 */
	this.openSignIn = async function (tab) {
		let url = this.getSignInURL();
		if (!url) return false;
		let props = { url, active: true };
		if (tab && typeof tab.id == 'number' && tab.id >= 0) {
			props.index = tab.index + 1;
			// Firefox doesn't support openerTabId
			if (!Zotero.isFirefox) props.openerTabId = tab.id;
		}
		let opened = await browser.tabs.create(props);
		if (!tab && browser.windows && opened && opened.windowId !== undefined) {
			// From a notification the browser may not be in front
			browser.windows.update(opened.windowId, { focused: true }).catch(() => {});
		}
		// The queue watches this tab to see the sign-in happen
		if (Zotero.PDFQueueWorker && opened) Zotero.PDFQueueWorker.onSignInOpened(opened);
		return true;
	};

	/**
	 * Whether the library proxy has a session for this browser, from one request to the proxy's
	 * own sign-in page. It opens no tab, goes to no publisher, and sends nothing but the
	 * cookies the browser already holds for the proxy.
	 *
	 * @return {Promise<String>} 'signedIn', 'signInNeeded', 'notConfigured' (the feature is
	 *     off or there is no login URL), or 'unknown' when the proxy can't be reached or its
	 *     answer can't be read
	 */
	this.checkSession = async function () {
		if (!Zotero.Prefs.get('proxyPDF.enabled')) return 'notConfigured';
		let url = this.getSignInURL();
		if (!url) return 'notConfigured';
		let state = 'unknown';
		try {
			let xhr = await Zotero.HTTP.request("GET", url, {
				responseType: "text",
				timeout: SESSION_TIMEOUT,
				successCodes: false,
			});
			state = this._getSessionState(url, xhr.responseURL || '', xhr.status, xhr.responseText || xhr.response);
		}
		catch (e) {
			Zotero.debug(`ProxyPDF: Could not ask the proxy about the session: ${e}`);
		}
		Zotero.debug(`ProxyPDF: Proxy session: ${state}`);
		return state;
	};

	/**
	 * Read the proxy's answer to a request for its sign-in page, with the tests the PDF
	 * finder uses for a page met on the way to an article
	 *
	 * @param {String} requestedURL - The sign-in page
	 * @param {String} finalURL - Where the request ended
	 * @param {Number} status
	 * @param {String} html
	 * @return {String} 'signedIn', 'signInNeeded' or 'unknown'
	 */
	this._getSessionState = function (requestedURL, finalURL, status, html) {
		let ok = status >= 200 && status < 400;
		if (this._isLoginPage(finalURL)) {
			if (typeof html != 'string') return 'unknown';
			// The proxy's sign-in form
			if (/<input\b[^>]*\btype\s*=\s*["']?password\b/i.test(html)) return 'signInNeeded';
			if (!ok) return 'unknown';
			// A page that sends the browser on, as some libraries' sign-in pages do to reach
			// their single sign-on, can't be followed from here
			if (/<meta\b[^>]*\bhttp-equiv\s*=\s*["']?refresh\b/i.test(html)) return 'unknown';
			// The proxy's own page without a sign-in form (its menu): it has a session
			return 'signedIn';
		}
		if (!ok) return 'unknown';
		// A page served through the proxy
		if (this._isProxyHost(finalURL, this._getLoginURL())) return 'signedIn';
		// Somewhere else: the sign-on the proxy hands over to. Its form may be drawn by a
		// script, so the address is what counts.
		return this._isSignInPage(requestedURL, finalURL) ? 'signInNeeded' : 'unknown';
	};

	/**
	 * For the card and the settings page: the state of the proxy session, asked of the proxy
	 * now, and whether the PDF queue is waiting for a sign-in. A session found live ends that
	 * wait.
	 *
	 * @return {Promise<Object>} { state, host, hold }: state as checkSession gives it, the
	 *     proxy's host name ('' if none is set), and hold as { since, until } or null
	 */
	this.getSignInStatus = async function () {
		let state = await this.checkSession();
		let worker = Zotero.PDFQueueWorker;
		if (state == 'signedIn') await worker.resume('check');
		let hold = worker.getHold();
		let host = '';
		try {
			host = new URL(this.getSignInURL()).host;
		}
		catch (e) {}
		return {
			state,
			host,
			hold: hold && hold.reason == 'signIn' ? { since: hold.since, until: hold.until } : null,
		};
	};

	/**
	 * Tell the user that queued PDFs are waiting for a proxy sign-in: a notification from the
	 * browser, which stays in the system's notification list if they are away, and the bar on
	 * the page in front. Both offer Sign In. Shown once per call; the queue decides when a new
	 * one is due (once for each time it comes to a stop).
	 */
	this.announceSignIn = async function () {
		let text = Zotero.getString('proxySignIn_queueWaiting');
		this._showSystemNotification(text);
		// Not awaited: it answers only when the bar is clicked
		this._notifyLogin(null, text);
	};

	/**
	 * Take the browser's notification down, once the sign-in has happened
	 */
	this.dismissSignInNotice = function () {
		try {
			if (this._hasNotifications()) chrome.notifications.clear(NOTIFICATION_ID, () => void chrome.runtime.lastError);
		}
		catch (e) {}
	};

	this._hasNotifications = function () {
		return typeof chrome != 'undefined' && !!chrome.notifications;
	};

	/**
	 * @return {Boolean} Whether the browser was asked to show it
	 */
	this._showSystemNotification = function (message) {
		if (!this._hasNotifications()) return false;
		let options = {
			type: 'basic',
			iconUrl: Zotero.getExtensionURL('Icon-128.png'),
			title: Zotero.getString('proxySignIn_title'),
			message,
		};
		// Firefox refuses a notification with either of these
		if (!Zotero.isFirefox) {
			options.buttons = [{ title: Zotero.getString('proxySignIn_signIn') }];
			options.requireInteraction = true;
		}
		try {
			chrome.notifications.create(NOTIFICATION_ID, options, () => void chrome.runtime.lastError);
			return true;
		}
		catch (e) {
			Zotero.debug(`ProxyPDF: Could not show a notification: ${e}`);
			return false;
		}
	};

	/**
	 * Must be called while the background script is first evaluated, so that a click on the
	 * notification wakes a stopped service worker (see Zotero.PDFQueueWorker.listen)
	 */
	this.listen = function () {
		if (!this._hasNotifications()) return;
		let onClicked = async (id) => {
			if (id != NOTIFICATION_ID) return;
			await Zotero.initDeferred.promise;
			this.dismissSignInNotice();
			try {
				await this.openSignIn();
			}
			catch (e) {
				Zotero.debug(`ProxyPDF: Could not open the sign-in page: ${e}`);
			}
		};
		chrome.notifications.onClicked.addListener(onClicked);
		if (chrome.notifications.onButtonClicked) {
			chrome.notifications.onButtonClicked.addListener(onClicked);
		}
	};

	/**
	 * Ask the user, on the page in front, to sign in to the proxy. The connector never sees
	 * their credentials.
	 *
	 * @param {Object} [tab] - The tab to show the bar in; the one in front if not given
	 * @param {String} [text]
	 */
	this._notifyLogin = async function (tab, text) {
		try {
			let response = await Zotero.Proxies.showNotification(
				Zotero.getString('proxySignIn_title'),
				text || Zotero.getString('proxySignIn_savePrompt'),
				[Zotero.getString('proxySignIn_signIn')],
				tab && tab.id
			);
			if (response == 0) await this.openSignIn(tab);
		}
		catch (e) {
			Zotero.debug(`ProxyPDF: Could not show sign-in notification: ${e}`);
		}
	};
};

Zotero.ProxyPDF.listen();
