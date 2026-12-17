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

import { background, Tab, getExtensionURL } from '../support/utils.mjs';

const ORIGIN = 'https://docs.example.edu';
const FOUND = { url: 'https://proxy.example.edu/a.pdf?x=1', referrer: 'https://proxy.example.edu/a' };
const REQUEST = {
	space: 'space-1', space_name: 'Library', claim: 'CLAIM1', item: 'ABCD2345',
	title: 'Paper', doi: '10.1000/example', attempts: 1,
};
const SIGNED_IN = {
	origin: ORIGIN,
	resource: `${ORIGIN}/.mcp`,
	tokenEndpoint: `${ORIGIN}/.auth/mcp/token`,
	revokeEndpoint: `${ORIGIN}/.auth/revoke`,
	clientID: 'app-1',
	accessToken: 'access-1',
	refreshToken: 'refresh-1',
};

/**
 * Runs steps in the background page against a Docs server that is stood in for here.
 *
 * @param {Object} s
 * @param {Object} [s.stored] - What an earlier sign-in left
 * @param {Object} [s.prefs]
 * @param {Array} [s.requests] - What `next` hands out, in order
 * @param {Object} [s.answers] - Answers by path, as [status, data], in place of the usual ones
 * @param {Array} [s.accepted] - The access tokens the server knows (default: access-1, access-2)
 * @param {Object} [s.resolve] - What ProxyPDF._resolve returns
 * @param {String} [s.body] - What the publisher sends
 * @param {Object} [s.back] - Changes to the answer the sign-in page comes back with; null if
 *     the user closes it
 * @param {Array} s.steps - ['tick'], ['signIn', address], ['signOut'], ['both'] (two calls at once)
 */
async function run(s) {
	return background(async function (s, ORIGIN, FOUND) {
		let docs = Zotero.PDFQueueDocs;
		let worker = Zotero.PDFQueueWorker;
		worker._consecutiveBlocks = 0;
		// A database of the test's own
		let name = docs._databaseName;
		docs._databaseName = 'pdfQueueDocsTest';
		await docs._update(() => s.stored || {});
		let settings = { url: browser.runtime.getURL('preferences/preferences.html') };
		let lost = s.lostRefreshes || 0;
		let prefs = Object.assign({
			'proxyPDF.enabled': true,
			'proxyPDF.queue.enabled': true,
			'proxyPDF.queue.destination': 'docs',
			'proxyPDF.queue.minIntervalSec': 60,
			'proxyPDF.queue.dailyMax': 50,
			'proxyPDF.queue.lastRun': 0,
			'proxyPDF.queue.pausedUntil': 0,
			'proxyPDF.queue.day': '',
			'proxyPDF.queue.dayCount': 0,
		}, s.prefs);
		let accepted = s.accepted || ['access-1', 'access-2'];
		let requests = (s.requests || []).slice();
		let sent = [];
		let opened = [];
		let debug = [];
		let refreshes = 0;
		let usual = {
			'/.well-known/oauth-authorization-server': [200, {
				registration_endpoint: `${ORIGIN}/.auth/register`,
				authorization_endpoint: `${ORIGIN}/.auth/mcp/authorize`,
				token_endpoint: `${ORIGIN}/.auth/mcp/token`,
				revocation_endpoint: `${ORIGIN}/.auth/revoke`,
			}],
			'/.well-known/oauth-protected-resource/.mcp': [200, { resource: `${ORIGIN}/.mcp` }],
			'/.auth/register': [201, { client_id: 'app-2' }],
			'/.auth/revoke': [200, null],
		};
		let fetchStub = async (url, options) => {
			let path = new URL(url).pathname;
			let body = options.body;
			if (body instanceof ArrayBuffer) body = new TextDecoder().decode(body);
			else if (typeof body == 'string' && body.startsWith('{')) body = JSON.parse(body);
			else if (typeof body == 'string') body = Object.fromEntries(new URLSearchParams(body));
			let headers = options.headers || {};
			sent.push({
				url, body, token: headers.Authorization,
				metadata: headers['X-Metadata'] && JSON.parse(headers['X-Metadata']),
				credentials: options.credentials, redirect: options.redirect,
			});
			let [status, data] = (s.answers && s.answers[path]) || usual[path] || [];
			if (!status && path == '/.auth/mcp/token') {
				refreshes++;
				if (lost-- > 0) throw new TypeError('Failed to fetch');
				await new Promise(resolve => setTimeout(resolve, 20));
				[status, data] = [200, { access_token: 'access-2', refresh_token: 'refresh-2' }];
			}
			if (path.startsWith('/.api/')) {
				if (!accepted.includes((headers.Authorization || '').replace('Bearer ', ''))) {
					[status, data] = [401, { error: 'unauthorized' }];
				}
				else if (!status) {
					status = 200;
					data = path.endsWith('/next') ? { request: requests.shift() || null } : {};
				}
			}
			return { status, text: async () => (data ? JSON.stringify(data) : '') };
		};
		let stubs = [
			sinon.stub(docs, '_fetch').callsFake(fetchStub),
			sinon.stub(docs, '_identity').returns({
				getRedirectURL: path => `https://offprint.chromiumapp.org/${path}`,
				launchWebAuthFlow: async ({ url, interactive }) => {
					opened.push({ url, interactive });
					if (s.back === null) throw new Error('The user did not approve access.');
					let state = new URL(url).searchParams.get('state');
					let back = new URLSearchParams(Object.assign({ code: 'code-1', state }, s.back));
					return `https://offprint.chromiumapp.org/docs?${back}`;
				},
			}),
			sinon.stub(Zotero, 'debug').callsFake(message => debug.push(String(message))),
			sinon.stub(Zotero.Prefs, 'get').callsFake(name => prefs[name]),
			sinon.stub(Zotero.Prefs, 'set').callsFake((name, value) => {
				prefs[name] = value;
			}),
			sinon.stub(Zotero.Connector, 'checkIsOnline').resolves(true),
			sinon.stub(Zotero.Connector, 'callMethod').callsFake(async (method) => {
				sent.push({ zotero: method });
				return {};
			}),
			sinon.stub(Zotero.ProxyPDF, '_resolve').callsFake(
				async () => (s.resolve === undefined ? FOUND : s.resolve)
			),
			sinon.stub(Zotero.ProxyPDF, 'announceSignIn').resolves(),
			sinon.stub(Zotero.ProxyPDF, 'dismissSignInNotice'),
			sinon.stub(Zotero.PagePanel, 'showSignInBadge').resolves(),
			sinon.stub(worker, '_downloadInTab').resolves({ problem: '' }),
			sinon.stub(Zotero.HTTP, 'request').callsFake(async () => ({
				status: 200,
				response: new TextEncoder().encode(s.body || '%PDF-1.7 test').buffer,
			})),
		];
		try {
			let results = [];
			for (let [what, arg] of s.steps) {
				if (what == 'tick') results.push(await worker.tick());
				else if (what == 'both') {
					results.push(await Promise.all([docs.hold(null), docs.next()]));
				}
				else if (what == 'signOut') results.push(await docs.signOut(settings));
				else results.push(await docs[what](arg, settings));
				prefs['proxyPDF.queue.lastRun'] = 0;
			}
			return {
				results, sent, opened, refreshes, debug: debug.join('\n'),
				stored: await docs._load(), status: await docs.getStatus(),
				paths: sent.map(one => one.zotero || new URL(one.url).pathname),
			};
		}
		finally {
			stubs.forEach(stub => stub.restore());
			docs._databaseName = name;
		}
	}, s, ORIGIN, FOUND);
}

const QUEUE = '/.api/refs/queue/';

describe('PDFQueueDocs', function () {
	describe('the queue', function () {
		it('fetches a PDF that Docs asks for and gives it to Docs, and asks nothing of Zotero', async function () {
			let { results, sent, paths } = await run({
				stored: SIGNED_IN, requests: [REQUEST], steps: [['tick'], ['tick']],
			});
			assert.deepEqual(results, ['attached PDF to ABCD2345', 'queue empty']);
			assert.deepEqual(paths, [QUEUE + 'next', QUEUE + 'attach', QUEUE + 'next']);
			assert.deepEqual(sent[1].metadata, { space: 'space-1', claim: 'CLAIM1', url: FOUND.url });
			assert.equal(sent[1].body, '%PDF-1.7 test');
			for (let { token, credentials, redirect } of sent) {
				assert.deepEqual([token, credentials, redirect], ['Bearer access-1', 'omit', 'error']);
			}
		});

		it('works Zotero\'s queue, and asks nothing of Docs, unless the settings choose Docs', async function () {
			let { paths } = await run({
				stored: SIGNED_IN, prefs: { 'proxyPDF.queue.destination': 'zotero' }, steps: [['tick']],
			});
			assert.deepEqual(paths, ['pdfQueue/next']);
		});

		it('is why a PDF queued in Zotero waits, as the card says', async function () {
			let hold = await background(() => {
				let stub = sinon.stub(Zotero.Prefs, 'get').callsFake(() => 'docs');
				try {
					return Zotero.PDFQueueWorker.getHoldInZotero();
				}
				finally {
					stub.restore();
				}
			});
			assert.deepEqual(hold, { reason: 'docs' });
		});

		it('does nothing before the sign-in to Docs', async function () {
			let { results, sent } = await run({ steps: [['tick']] });
			assert.deepEqual(results, ['not signed in to Docs']);
			assert.lengthOf(sent, 0);
		});

		it('keeps the same pace and daily limit', async function () {
			let today = new Date().toISOString().slice(0, 10);
			let { results, paths } = await run({
				stored: SIGNED_IN, requests: [REQUEST], steps: [['tick']],
				prefs: { 'proxyPDF.queue.day': today, 'proxyPDF.queue.dayCount': 50 },
			});
			assert.deepEqual(results, ['daily limit reached']);
			assert.deepEqual(paths, [QUEUE + 'hold']);
		});

		it('reports a failure with the claim, as an attempt', async function () {
			let { sent } = await run({
				stored: SIGNED_IN, requests: [REQUEST], resolve: { reason: 'No link' }, steps: [['tick']],
			});
			assert.deepEqual(sent[1].body, {
				space: 'space-1', claim: 'CLAIM1', reason: 'No link', retry: true, count: true,
			});
		});

		it('gives the attempt back and tells Docs what it waits for when the proxy wants a sign-in', async function () {
			let { results, sent, paths } = await run({
				stored: SIGNED_IN, requests: [REQUEST], steps: [['tick']],
				resolve: { needsLogin: true, reason: 'Library proxy sign-in needed' },
			});
			assert.deepEqual(results, ['sign-in needed for ABCD2345']);
			assert.deepEqual(paths, [QUEUE + 'next', QUEUE + 'fail', QUEUE + 'hold']);
			assert.isFalse(sent[1].body.count);
			assert.equal(sent[2].body.hold.reason, 'signIn');
		});

		it('does not report a file that Docs refused a second time', async function () {
			for (let status of [409, 422]) {
				let { results, paths } = await run({
					stored: SIGNED_IN, requests: [REQUEST], steps: [['tick']],
					answers: { [QUEUE + 'attach']: [status, { error: 'x', message: 'No' }] },
				});
				assert.deepEqual(results, ['PDF not taken for ABCD2345']);
				assert.deepEqual(paths, [QUEUE + 'next', QUEUE + 'attach']);
			}
		});

		it('shows why Docs lets it fetch nothing, until that is over', async function () {
			let answers = { [QUEUE + 'next']: [403, { error: 'no_library', message: 'Choose a space' }] };
			let { status } = await run({ stored: SIGNED_IN, answers, steps: [['tick']] });
			assert.deepEqual(status, { signedIn: true, origin: ORIGIN, problem: 'Choose a space' });
			let stored = Object.assign({ problem: 'Choose a space' }, SIGNED_IN);
			({ status } = await run({ stored, steps: [['tick']] }));
			assert.isNull(status.problem);
		});
	});

	describe('the sign-in', function () {
		it('is renewed when it runs out, once for calls made together', async function () {
			let { refreshes, sent, stored } = await run({
				stored: SIGNED_IN, accepted: ['access-2'], steps: [['both']],
			});
			assert.equal(refreshes, 1);
			let refresh = sent.find(one => one.body && one.body.grant_type);
			assert.deepEqual(refresh.body, {
				grant_type: 'refresh_token', refresh_token: 'refresh-1', client_id: 'app-1',
				resource: `${ORIGIN}/.mcp`,
			});
			assert.deepEqual([stored.accessToken, stored.refreshToken], ['access-2', 'refresh-2']);
		});

		it('is renewed though an answer is lost, and before a fetch it would run out in', async function () {
			let { results, refreshes, stored } = await run({
				stored: SIGNED_IN, accepted: ['access-2'], lostRefreshes: 2, steps: [['tick']],
			});
			assert.deepEqual([results[0], refreshes], ['queue empty', 3]);
			assert.equal(stored.refreshToken, 'refresh-2');
			let soon = Object.assign({ accessUntil: Date.now() + 60000 }, SIGNED_IN);
			let { sent } = await run({ stored: soon, steps: [['tick']] });
			assert.equal(sent.at(-1).token, 'Bearer access-2');
		});

		it('is out of reach of the preferences and of scripts in web pages', async function () {
			let found = await background(async () => {
				let docs = Zotero.PDFQueueDocs;
				let name = docs._databaseName;
				docs._databaseName = 'pdfQueueDocsTest';
				try {
					await docs._update(() => ({ refreshToken: 'refresh-secret' }));
					await Zotero.Prefs.init();
					let refused = [];
					for (let tab of [undefined, { url: 'https://example.com/preferences/' }]) {
						refused.push(await docs.signIn('https://docs.example.edu', tab).catch(e => e.message));
						refused.push(await docs.signOut(tab).catch(e => e.message));
					}
					return {
						refused,
						prefs: JSON.stringify(await Zotero.Prefs.getAll()),
						local: JSON.stringify(await browser.storage.local.get(null)),
						kept: (await docs._load()).refreshToken,
					};
				}
				finally {
					docs._databaseName = name;
				}
			});
			assert.notInclude(found.prefs + found.local, 'refresh-secret');
			assert.deepEqual(found.refused, Array(4).fill('Only the settings may do this'));
			assert.equal(found.kept, 'refresh-secret');
		});

		it('has ended when Docs says so, and not when Docs is out of order', async function () {
			let path = '/.auth/mcp/token';
			let { status } = await run({
				stored: SIGNED_IN, accepted: [], steps: [['tick']],
				answers: { [path]: [400, { error: 'invalid_grant' }] },
			});
			assert.isFalse(status.signedIn);
			assert.include(status.problem, 'Sign in again');
			({ status } = await run({
				stored: SIGNED_IN, accepted: [], steps: [['tick']], answers: { [path]: [503, null] },
			}));
			assert.isTrue(status.signedIn);
		});

		it('registers Offprint, sends the user to Docs and keeps the tokens to itself', async function () {
			let { results, opened, sent, stored, debug } = await run({
				stored: SIGNED_IN, steps: [['signIn', 'docs.example.edu/library/Some%20page']],
			});
			assert.deepEqual(results, [{ signedIn: true, origin: ORIGIN, problem: null }]);
			assert.isTrue(opened[0].interactive);
			let asked = Object.fromEntries(new URL(opened[0].url).searchParams);
			assert.include(asked, {
				client_id: 'app-2', scope: 'mcp', resource: `${ORIGIN}/.mcp`,
				redirect_uri: 'https://offprint.chromiumapp.org/docs', code_challenge_method: 'S256',
			});
			let exchange = sent.find(one => one.body && one.body.code).body;
			let challenge = await background(async (verifier) => {
				let digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
				return Zotero.PDFQueueDocs._base64URL(new Uint8Array(digest));
			}, exchange.code_verifier);
			assert.equal(asked.code_challenge, challenge);
			assert.deepEqual([stored.clientID, stored.refreshToken], ['app-2', 'refresh-2']);
			// The sign-in it replaces is ended
			assert.deepEqual(sent.at(-1).body, { token: 'refresh-1', client_id: 'app-1' });
			assert.notMatch(debug, /access-\d|refresh-\d/);
		});

		it('keeps the earlier one if the new one is not finished', async function () {
			for (let back of [null, { state: 'another' }, { code: '', error: 'access_denied' }]) {
				let { results, stored } = await run({
					stored: SIGNED_IN, back, steps: [['signIn', ORIGIN]],
				});
				assert.isString(results[0].problem);
				assert.deepEqual(stored, SIGNED_IN);
			}
		});

		it('goes only to the server the user named, over https', async function () {
			for (let address of ['http://docs.example.edu', 'ftp://docs.example.edu', 'nonsense address', '']) {
				let { results, sent } = await run({ steps: [['signIn', address]] });
				assert.include(results[0].problem, 'https://', address);
				assert.lengthOf(sent, 0);
			}
			let { results, opened } = await run({
				steps: [['signIn', ORIGIN]],
				answers: {
					'/.well-known/oauth-protected-resource/.mcp': [200, { resource: 'https://other.example/.mcp' }],
				},
			});
			assert.include(results[0].problem, 'https://other.example');
			assert.lengthOf(opened, 0);
		});

		it('is forgotten here and at Docs when the user signs out', async function () {
			let { stored, sent } = await run({ stored: SIGNED_IN, steps: [['signOut']] });
			assert.deepEqual(stored, { origin: ORIGIN });
			assert.deepEqual(sent[0].body, { token: 'refresh-1', client_id: 'app-1' });
		});
	});

	describe('the settings', function () {
		it('offer Docs, and show the sign-in once it is chosen', async function () {
			let tab = new Tab();
			await tab.init(getExtensionURL('preferences/preferences.html#proxies'));
			try {
				await tab.page.waitForSelector('#pdfQueue-destination');
				assert.equal(await tab.run(() => document.querySelector('#pdfQueue-destination').value), 'zotero');
				assert.isNull(await tab.page.$('#pdfQueue-docs'));
				await tab.page.select('#pdfQueue-destination', 'docs');
				await tab.page.waitForSelector('#pdfQueue-docs-signIn');
				let shown = await tab.run(() => ({
					state: document.querySelector('#pdfQueue-docs-state').textContent,
					disabled: document.querySelector('#pdfQueue-docs-signIn').disabled,
				}));
				assert.deepEqual(shown, { state: 'Not signed in to Docs.', disabled: true });
				let chosen = await background(() => Zotero.Prefs.get('proxyPDF.queue.destination'));
				assert.equal(chosen, 'docs');
			}
			finally {
				await background(() => Zotero.Prefs.clear('proxyPDF.queue.destination'));
				await tab.close();
			}
		});
	});
});
