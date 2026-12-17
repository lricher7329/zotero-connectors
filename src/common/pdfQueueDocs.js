/*
	***** BEGIN LICENSE BLOCK *****

	Copyright © 2026 Lawrence Richer

	This file is part of a modified version of Zotero Connector. It was added
	on 2026-12-17 and is not part of Zotero.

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
 * Docs as the place the PDF queue is kept, instead of Zotero: the requests for PDFs of the
 * reference libraries on a Docs server (docs-platform, `/.api/refs/queue/*`).
 *
 * Zotero.PDFQueueWorker asks this for the next article and gives it the PDF, as it does with
 * Zotero; the pace, the daily limit and the pauses are the worker's and the same for both.
 *
 * Offprint signs in to Docs as an app does (OAuth, with a registration of its own and PKCE), on
 * Docs' own page, where the user chooses the spaces it may use. It never sees their password. The
 * tokens are kept in a database of the extension's own. Its local storage would not do: Offprint
 * reads all of that as preferences and sends them to the pages it runs on.
 */
Zotero.PDFQueueDocs = new function () {
	const STORE = 'signIn';
	const QUEUE_PATH = '/.api/refs/queue/';
	const TIMEOUT = 15000;
	const UPLOAD_TIMEOUT = 120000;
	// Docs takes a refresh token a second time only within 30 seconds. An answer that got lost
	// has to be asked for again in that time, or the sign-in ends.
	const REFRESH_TIMEOUT = 8000;
	const REFRESH_TRIES = 3;
	// Renewed ahead of a fetch if it would run out during one
	const RENEW_BEFORE = 10 * 60000;
	// A longer address is left out: it goes in a header
	const MAX_URL = 2000;

	this.offlineOutcome = 'not signed in to Docs';

	// One refresh at a time. Each gives a new refresh token and ends the old one.
	this._refreshing = null;

	class DocsError extends Error {
		constructor(message, status) {
			super(message);
			this.status = status || 0;
		}
	}

	// Separate, so that tests can stand in for the browser and the network
	this._databaseName = 'pdfQueueDocs';
	this._identity = () => browser.identity;
	this._fetch = (url, options) => fetch(url, options);

	/**
	 * @return {Promise<Object>} { origin, resource, tokenEndpoint, revokeEndpoint, clientID,
	 *     accessToken, accessUntil, refreshToken, problem }, or {} before the first sign-in
	 */
	this._load = function () {
		return this._update(() => undefined);
	};

	/**
	 * Read what is kept and change it as one step, so that no change undoes another
	 *
	 * @param {Function} change - Given what is kept; returns what to keep instead, or undefined
	 *     to leave it. Not async.
	 * @return {Promise<Object>} What is kept now
	 */
	this._update = async function (change) {
		let database = await new Promise((resolve, reject) => {
			let opening = indexedDB.open(this._databaseName, 1);
			opening.onupgradeneeded = () => opening.result.createObjectStore(STORE);
			opening.onsuccess = () => resolve(opening.result);
			opening.onerror = () => reject(opening.error);
		});
		try {
			return await new Promise((resolve, reject) => {
				let transaction = database.transaction(STORE, 'readwrite');
				let store = transaction.objectStore(STORE);
				let kept = {};
				let reading = store.get(STORE);
				reading.onsuccess = () => {
					kept = reading.result || {};
					let next = change(kept);
					if (next === undefined) return;
					kept = next;
					store.put(next, STORE);
				};
				transaction.oncomplete = () => resolve(kept);
				transaction.onabort = () => reject(transaction.error);
			});
		}
		finally {
			database.close();
		}
	};

	/**
	 * @param {String} address - The address of Docs, or of a page in it
	 * @return {String|null} Its origin. Only https, except on this computer, since the tokens
	 *     go there.
	 */
	this._getOrigin = function (address) {
		address = String(address || '').trim();
		if (address && !/^[a-z][a-z0-9+.-]*:\/\//i.test(address)) address = 'https://' + address;
		try {
			let url = new URL(address);
			// Chrome takes a name with a space in it
			if (!/^[a-z0-9.-]+$/i.test(url.hostname)) return null;
			let local = ['localhost', '127.0.0.1'].includes(url.hostname);
			if (url.protocol == 'https:' || (local && url.protocol == 'http:')) return url.origin;
		}
		catch (e) {}
		return null;
	};

	/**
	 * Send a request to Docs. Cookies are never sent: what Offprint may do is what its own
	 * sign-in allows, not what the user's browser session does.
	 */
	this._send = async function (url, options = {}, timeout = TIMEOUT) {
		let controller = new AbortController();
		let timer = setTimeout(() => controller.abort(), timeout);
		// Chrome may otherwise stop the extension's background during a long upload
		Zotero.Connector_Browser.setKeepServiceWorkerAlive(true);
		try {
			let response = await this._fetch(url, Object.assign({
				credentials: 'omit',
				redirect: 'error',
				cache: 'no-store',
				signal: controller.signal,
			}, options));
			let text = await response.text();
			let data = null;
			try {
				data = JSON.parse(text);
			}
			catch (e) {}
			return { status: response.status, data };
		}
		catch (e) {
			throw new DocsError('Docs did not answer');
		}
		finally {
			clearTimeout(timer);
			Zotero.Connector_Browser.setKeepServiceWorkerAlive(false);
		}
	};

	this._sendForm = function (url, fields, timeout) {
		return this._send(url, {
			method: 'POST',
			headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams(fields).toString(),
		}, timeout);
	};

	this._getExpiry = function (tokens) {
		return tokens.expires_in ? Date.now() + tokens.expires_in * 1000 : null;
	};

	/**
	 * The settings page alone may sign in and out. Messages also come from the scripts Offprint
	 * runs in web pages, which must not choose where PDFs go.
	 */
	this._checkSender = function (tab) {
		let url = (tab && tab.url) || '';
		if (!url.startsWith(browser.runtime.getURL('preferences/'))) {
			throw new Error('Only the settings may do this');
		}
	};

	this._base64URL = function (bytes) {
		return btoa(String.fromCharCode(...bytes))
			.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
	};

	this._random = function () {
		return this._base64URL(crypto.getRandomValues(new Uint8Array(32)));
	};

	/**
	 * What the server at `origin` says about signing in. Every address must be its own: the
	 * user named this server, and nothing is sent to another on its word.
	 */
	this._discover = async function (origin) {
		let server = await this._send(origin + '/.well-known/oauth-authorization-server');
		let resource = await this._send(origin + '/.well-known/oauth-protected-resource/.mcp');
		if (server.status != 200 || resource.status != 200 || !server.data || !resource.data) {
			throw new DocsError('No Docs server that lets apps in was found at this address');
		}
		let found = {
			registration: server.data.registration_endpoint,
			authorization: server.data.authorization_endpoint,
			token: server.data.token_endpoint,
			revocation: server.data.revocation_endpoint,
			resource: resource.data.resource,
		};
		for (let url of Object.values(found)) {
			let theirs = null;
			try {
				theirs = new URL(url).origin;
			}
			catch (e) {}
			if (theirs != origin) {
				throw new DocsError(theirs
					? `This server is called ${theirs}. Enter that address.`
					: 'The server did not say how to sign in');
			}
		}
		return found;
	};

	/**
	 * Sign in to the Docs server at `address`, on its own page
	 *
	 * @return {Promise<Object>} As getStatus, with `problem` if it did not work. An earlier
	 *     sign-in is kept until a new one succeeds.
	 */
	this.signIn = async function (address, tab) {
		this._checkSender(tab);
		try {
			await this._signIn(address);
		}
		catch (e) {
			Zotero.debug(`PDFQueueDocs: Sign-in failed: ${e.message}`);
			return Object.assign(await this.getStatus(), { problem: e.message });
		}
		return this.getStatus();
	};

	this._signIn = async function (address) {
		let origin = this._getOrigin(address);
		if (!origin) throw new DocsError('Enter the address of Docs, starting with https://');
		let identity = this._identity();
		if (!identity || !identity.launchWebAuthFlow) {
			throw new DocsError('This browser cannot sign in to Docs');
		}
		let endpoints = await this._discover(origin);

		// Registered anew each time: the address to come back to depends on the extension's
		// ID, which changes with the folder it is loaded from
		let redirectURI = identity.getRedirectURL('docs');
		let registered = await this._send(endpoints.registration, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				client_name: 'Offprint',
				redirect_uris: [redirectURI],
				token_endpoint_auth_method: 'none',
				grant_types: ['authorization_code', 'refresh_token'],
				response_types: ['code'],
			}),
		});
		let clientID = registered.data && registered.data.client_id;
		if (registered.status != 201 || !clientID) {
			throw new DocsError('Docs did not accept Offprint as an app');
		}

		let verifier = this._random();
		let state = this._random();
		let digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
		let url = new URL(endpoints.authorization);
		url.search = new URLSearchParams({
			response_type: 'code',
			client_id: clientID,
			redirect_uri: redirectURI,
			state,
			scope: 'mcp',
			resource: endpoints.resource,
			code_challenge: this._base64URL(new Uint8Array(digest)),
			code_challenge_method: 'S256',
		}).toString();
		let returned;
		try {
			returned = await identity.launchWebAuthFlow({ url: url.href, interactive: true });
		}
		catch (e) {}
		if (!returned) throw new DocsError('The sign-in was not finished');
		let answer = new URL(returned).searchParams;
		if (answer.get('state') !== state) throw new DocsError('The sign-in was not finished');
		if (!answer.get('code')) throw new DocsError('Docs did not allow the sign-in');

		let tokens = await this._sendForm(endpoints.token, {
			grant_type: 'authorization_code',
			code: answer.get('code'),
			code_verifier: verifier,
			redirect_uri: redirectURI,
			client_id: clientID,
			resource: endpoints.resource,
		});
		if (tokens.status != 200 || !tokens.data || !tokens.data.refresh_token) {
			throw new DocsError('Docs did not finish the sign-in');
		}
		let before;
		await this._update(kept => {
			before = kept;
			return {
				origin,
				resource: endpoints.resource,
				tokenEndpoint: endpoints.token,
				revokeEndpoint: endpoints.revocation,
				clientID,
				accessToken: tokens.data.access_token,
				accessUntil: this._getExpiry(tokens.data),
				refreshToken: tokens.data.refresh_token,
			};
		});
		await this._revoke(before);
	};

	this._revoke = async function (state) {
		if (!state.refreshToken) return;
		try {
			await this._sendForm(state.revokeEndpoint, {
				token: state.refreshToken,
				client_id: state.clientID,
			});
		}
		catch (e) {
			Zotero.debug(`PDFQueueDocs: Could not end the sign-in at Docs: ${e.message}`);
		}
	};

	/**
	 * Forget the sign-in, here and at Docs
	 */
	this.signOut = async function (tab) {
		this._checkSender(tab);
		let before;
		await this._update(kept => {
			before = kept;
			return { origin: kept.origin };
		});
		await this._revoke(before);
		return this.getStatus();
	};

	/**
	 * @return {Promise<Object>} { signedIn, origin, problem }, for the settings. Never a token.
	 */
	this.getStatus = async function () {
		let { origin, refreshToken, problem } = await this._load();
		return { signedIn: !!refreshToken, origin: origin || '', problem: problem || null };
	};

	/**
	 * A new access token, in place of `stale`
	 */
	this._refresh = function (stale) {
		if (!this._refreshing) {
			this._refreshing = this._doRefresh(stale).finally(() => {
				this._refreshing = null;
			});
		}
		return this._refreshing;
	};

	this._doRefresh = async function (stale) {
		let state = await this._load();
		if (!state.refreshToken) throw new DocsError('Not signed in to Docs', 401);
		// Refreshed by someone else since
		if (state.accessToken != stale) return state.accessToken;
		let answer;
		for (let tries = 1; !answer; tries++) {
			try {
				answer = await this._sendForm(state.tokenEndpoint, {
					grant_type: 'refresh_token',
					refresh_token: state.refreshToken,
					client_id: state.clientID,
					resource: state.resource,
				}, REFRESH_TIMEOUT);
			}
			catch (e) {
				if (tries == REFRESH_TRIES) throw e;
			}
		}
		let { status, data } = answer;
		let isRenewed = status == 200 && data && data.access_token;
		let isOver = data && ['invalid_grant', 'invalid_client'].includes(data.error);
		let isSame = false;
		await this._update(kept => {
			// Not if the user signed out, or in again, in the meantime
			isSame = kept.refreshToken == state.refreshToken;
			if (!isSame) return undefined;
			if (isRenewed) {
				return Object.assign({}, kept, {
					accessToken: data.access_token,
					accessUntil: this._getExpiry(data),
					refreshToken: data.refresh_token || kept.refreshToken,
				});
			}
			if (isOver) {
				return { origin: kept.origin, problem: 'The sign-in to Docs has ended. Sign in again.' };
			}
			return undefined;
		});
		if (!isSame) throw new DocsError('The sign-in to Docs changed', 401);
		if (isRenewed) return data.access_token;
		throw new DocsError('Docs did not renew the sign-in', status);
	};

	/**
	 * Call one of the queue's addresses, renewing the sign-in if it has run out
	 *
	 * @return {Promise<Object>} { status, data }; a 401 is thrown
	 */
	this._call = async function (name, headers, body, timeout) {
		let { origin, accessToken } = await this._load();
		if (!accessToken) throw new DocsError('Not signed in to Docs', 401);
		let send = token => this._send(origin + QUEUE_PATH + name, {
			method: 'POST',
			headers: Object.assign({ Authorization: `Bearer ${token}` }, headers),
			body,
		}, timeout);
		let response = await send(accessToken);
		if (response.status == 401) response = await send(await this._refresh(accessToken));
		if (response.status == 401) throw new DocsError('Docs does not let apps in now', 401);
		return response;
	};

	this._post = function (name, data) {
		return this._call(name, { 'Content-Type': 'application/json' }, JSON.stringify(data));
	};

	this._check = function ({ status, data }) {
		if (status == 200) return;
		throw new DocsError((data && data.message) || `Docs answered HTTP ${status}`, status);
	};

	this._setProblem = async function (problem) {
		await this._update(kept => {
			if ((kept.problem || null) == problem || !kept.refreshToken) return undefined;
			return Object.assign({}, kept, { problem });
		});
	};

	// What the worker uses: see its _zotero for the same four calls

	this.isOnline = async function () {
		return !!(await this._load()).refreshToken;
	};

	this.next = async function () {
		let { accessToken, accessUntil } = await this._load();
		if (accessUntil && accessUntil - Date.now() < RENEW_BEFORE) await this._refresh(accessToken);
		let response = await this._post('next', {});
		// Such as a sign-in that covers no library. The settings show it.
		let problem = null;
		if (response.status == 403 && response.data) problem = String(response.data.message);
		if (response.status == 404) problem = 'This Docs server keeps no queue of PDFs.';
		await this._setProblem(problem);
		this._check(response);
		let request = response.data && response.data.request;
		return request && {
			itemKey: request.item,
			DOI: request.doi,
			title: request.title,
			attempts: request.attempts,
			space: request.space,
			claim: request.claim,
		};
	};

	/**
	 * @return {Promise<Boolean>} False if Docs did not take the file. It has noted why.
	 */
	this.attach = async function (entry, url, pdf) {
		let metadata = { space: entry.space, claim: entry.claim };
		// As an address the file could be fetched from, so in ASCII, which a header needs
		try {
			let { href } = new URL(url);
			if (href.length <= MAX_URL) metadata.url = href;
		}
		catch (e) {}
		let response = await this._call('attach', {
			'Content-Type': 'application/pdf',
			'X-Metadata': JSON.stringify(metadata),
		}, pdf, UPLOAD_TIMEOUT);
		// The claim has passed to another browser, or the file is not a PDF after all
		if (response.status == 409 || response.status == 422) return false;
		this._check(response);
		return true;
	};

	this.fail = async function (entry, reason, options = {}) {
		this._check(await this._post('fail', {
			space: entry.space,
			claim: entry.claim,
			reason,
			retry: options.retry !== false,
			count: options.countAttempt !== false,
		}));
	};

	this.hold = async function (hold) {
		this._check(await this._post('hold', { hold }));
	};
};
