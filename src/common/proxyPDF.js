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

	/**
	 * @param {Object} item - Needs only `DOI` and/or `extra`
	 * @param {Object} [tab] - Tab the save was started from, for the sign-in notification
	 * @return {Promise<Object|null>} `{ url, referrer }` for a PDF reachable through the proxy,
	 *     `{ needsLogin: true }` if the proxy session has expired, or null if the feature is off
	 *     or no PDF could be found
	 */
	this.resolve = function (item, tab) {
		return this._resolve(item, () => this._notifyLogin(tab));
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

			Zotero.debug(`ProxyPDF: Loading ${proxiedLandingURL}`);
			let xhr = await Zotero.HTTP.request("GET", proxiedLandingURL, {
				responseType: "text",
				timeout: REQUEST_TIMEOUT,
				successCodes: false,
			});
			let pageURL = xhr.responseURL || proxiedLandingURL;
			if (this._isLoginPage(pageURL)) {
				Zotero.debug("ProxyPDF: Proxy session has expired");
				if (onNeedsLogin) onNeedsLogin();
				return { needsLogin: true };
			}
			if (xhr.status < 200 || xhr.status >= 400) {
				Zotero.debug(`ProxyPDF: Landing page returned HTTP ${xhr.status}`);
				return null;
			}

			let pdfURL = this._getPDFURLFromHTML(xhr.responseText || xhr.response, pageURL);
			if (!pdfURL) {
				Zotero.debug("ProxyPDF: Landing page has no citation_pdf_url");
				return null;
			}
			let proxiedPDFURL = this._toProxy(pdfURL);
			if (!proxiedPDFURL) return null;
			Zotero.debug(`ProxyPDF: Found ${proxiedPDFURL}`);
			return { url: proxiedPDFURL, referrer: pageURL };
		}
		catch (e) {
			// Never let a failure here break the save -- the caller falls back to other resolvers
			Zotero.debug(`ProxyPDF: Failed to resolve PDF: ${e}`);
			return null;
		}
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
		if (loginURL && this._sameHost(url, loginURL)) return url;

		// A proxy the connector already associates with this host
		let proxied = Zotero.Proxies.transparent && Zotero.Proxies.properToProxy(url, true);
		if (proxied) return proxied;

		// The proxy's login URL, which redirects to the proxied page when a session exists
		if (loginURL) return loginURL + encodeURIComponent(url);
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

	this._sameHost = function (url1, url2) {
		try {
			return new URL(url1).host == new URL(url2).host;
		}
		catch (e) {
			return false;
		}
	};

	/**
	 * The proxy sends the browser back to its own login host when there's no session
	 */
	this._isLoginPage = function (url) {
		let loginURL = this._getLoginURL();
		return !!loginURL && this._sameHost(url, loginURL);
	};

	/**
	 * Read citation_pdf_url from page HTML. Uses a regexp because the background context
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
	 * Ask the user to sign in to the proxy. The connector never sees their credentials.
	 */
	this._notifyLogin = async function (tab) {
		try {
			let response = await Zotero.Proxies.showNotification(
				"Library proxy",
				"Sign in to your library proxy to let the connector download PDFs.",
				["Sign In"],
				tab && tab.id
			);
			if (response == 0) {
				let loginHost = new URL(this._getLoginURL()).origin;
				Zotero.Connector_Browser.openTab(loginHost + "/login", tab);
			}
		}
		catch (e) {
			Zotero.debug(`ProxyPDF: Could not show sign-in notification: ${e}`);
		}
	};
};
