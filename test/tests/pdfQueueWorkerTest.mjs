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

import { background } from '../support/utils.mjs';

const ENTRY = { itemKey: 'ABCD1234', DOI: '10.1000/example', title: 'Paper' };
const LOGIN_URL = 'https://login.proxy.example.edu/login?url=';
const NEEDS_LOGIN = { needsLogin: true, reason: 'Library proxy sign-in needed' };
const MINUTE = 60e3;

/**
 * Runs one or more worker ticks in the background page with everything outside the worker
 * stubbed. Returns the outcomes, the connector calls made, and the prefs the worker wrote.
 *
 * @param {Object} s
 * @param {Object} [s.prefs] - Pref overrides
 * @param {Array} [s.queue] - Entries pdfQueue/next hands out, in order
 * @param {Object} [s.resolve] - What ProxyPDF._resolve returns
 * @param {String} [s.session] - What the proxy says about its session when asked
 *     (ProxyPDF.checkSession); 'signInNeeded' if not given
 * @param {Object} [s.download] - { status, body } for the PDF request
 * @param {Number} [s.nextStatus] - Make pdfQueue/next fail with this HTTP status
 * @param {Number} [s.holdStatus] - Make pdfQueue/hold fail with this HTTP status (0: Zotero closed)
 * @param {Boolean} [s.offline]
 * @param {Number} [s.ticks] - How many ticks to run (default 1)
 * @param {Array} [s.steps] - Instead of `ticks`, what happens in order:
 *     ['tick'], ['resolve', result], ['session', state], ['queue', entries],
 *     ['later', { field: ms }] (move times kept for the sign-in wait into the past),
 *     ['reportedAgo', ms] (as if Zotero was last told that long ago),
 *     ['tab', { id, url }] (a tab finishes loading), ['opened', { id }] (the sign-in page was
 *     opened in a tab), ['check'] (the card or the settings ask about the session)
 * @return {Object} { outcomes, calls, written, hold, reports, announced, badge, probes, signIn }:
 *     `outcomes` is one per tick, including a tick the worker started itself; `reports` is
 *     what Zotero was told is holding the queue; `badge` is each change to the toolbar badge.
 */
async function run(s = {}) {
	return background(async function (s, LOGIN_URL) {
		let prefs = Object.assign({
			'proxyPDF.enabled': true,
			'proxyPDF.queue.enabled': true,
			'proxyPDF.queue.minIntervalSec': 60,
			'proxyPDF.queue.dailyMax': 50,
			'proxyPDF.queue.lastRun': 0,
			'proxyPDF.queue.pausedUntil': 0,
			'proxyPDF.queue.day': '',
			'proxyPDF.queue.dayCount': 0,
		}, s.prefs || {});
		let written = {};
		let calls = [];
		let reports = [];
		let badge = [];
		let queue = (s.queue || []).slice();
		let resolve = s.resolve || null;
		let session = s.session || 'signInNeeded';
		let worker = Zotero.PDFQueueWorker;
		worker._consecutiveBlocks = 0;
		const SIGN_IN = 'proxyPDF.queue.signIn';

		let stubs = [
			sinon.stub(Zotero.Prefs, 'get').callsFake(name => prefs[name]),
			sinon.stub(Zotero.Prefs, 'set').callsFake((name, value) => {
				prefs[name] = value;
				written[name] = value;
			}),
			sinon.stub(Zotero.Connector, 'checkIsOnline').resolves(!s.offline),
			sinon.stub(Zotero.Connector, 'callMethod').callsFake(async (options, data) => {
				let method = typeof options == 'string' ? options : options.method;
				if (method == 'pdfQueue/hold') {
					if (s.holdStatus !== undefined) {
						throw new Zotero.Connector.CommunicationError('failed', s.holdStatus);
					}
					reports.push(data.hold && data.hold.reason);
					return { ok: true };
				}
				if (method == 'pdfQueue/next') {
					calls.push([method]);
					if (s.nextStatus) {
						throw new Zotero.Connector.CommunicationError('failed', s.nextStatus);
					}
					return { entry: queue.shift() || null };
				}
				if (method == 'pdfQueue/attach') {
					calls.push([method, JSON.parse(options.headers['X-Metadata']), data.byteLength]);
					return { status: 'done' };
				}
				calls.push([method, data]);
				return { status: 'queued' };
			}),
			sinon.stub(Zotero.ProxyPDF, '_resolve').callsFake(async () => resolve),
			sinon.stub(Zotero.ProxyPDF, '_getLoginURL').returns(LOGIN_URL),
			sinon.stub(Zotero.ProxyPDF, 'checkSession').callsFake(async () => session),
			sinon.stub(Zotero.ProxyPDF, 'announceSignIn').resolves(),
			sinon.stub(Zotero.ProxyPDF, 'dismissSignInNotice'),
			sinon.stub(Zotero.PagePanel, 'showSignInBadge').callsFake(async (on) => {
				badge.push(on);
			}),
			sinon.stub(worker, '_downloadInTab').callsFake(async () => {
				calls.push(['tab']);
				if (s.tabBody) return { pdf: new TextEncoder().encode(s.tabBody).buffer };
				return { problem: s.tabProblem || '' };
			}),
			sinon.stub(Zotero.HTTP, 'request').callsFake(async () => {
				let download = s.download || { status: 200, body: '%PDF-1.7 test' };
				return {
					status: download.status,
					response: new TextEncoder().encode(download.body || '').buffer,
				};
			}),
		];
		// Every tick, including one the worker starts itself when a sign-in is seen
		let ticks = sinon.spy(worker, 'tick');
		let settle = async () => {
			await Promise.all(ticks.returnValues);
			// Let consecutive ticks through the minimum-interval check
			prefs['proxyPDF.queue.lastRun'] = 0;
		};
		try {
			let steps = s.steps || Array.from({ length: s.ticks || 1 }, () => ['tick']);
			for (let [what, arg] of steps) {
				if (what == 'tick') await worker.tick();
				else if (what == 'resolve') resolve = arg;
				else if (what == 'session') session = arg;
				else if (what == 'queue') queue = arg.slice();
				else if (what == 'later') {
					let signIn = Object.assign({}, prefs[SIGN_IN]);
					for (let field in arg) signIn[field] -= arg[field];
					prefs[SIGN_IN] = signIn;
				}
				else if (what == 'reportedAgo') {
					prefs['proxyPDF.queue.holdReported'] = Object.assign(
						{}, prefs['proxyPDF.queue.holdReported'], { time: Date.now() - arg }
					);
				}
				else if (what == 'tab') await worker.onTabLoaded(arg);
				else if (what == 'opened') worker.onSignInOpened(arg);
				else if (what == 'check') await Zotero.ProxyPDF.getSignInStatus();
				else throw new Error(`Unknown step ${what}`);
				if (s.steps || s.ticks > 1) await settle();
			}
			let outcomes = await Promise.all(ticks.returnValues);
			let hold = worker.getHold();
			return {
				outcomes, calls, written, hold, reports, badge,
				announced: Zotero.ProxyPDF.announceSignIn.callCount,
				dismissed: Zotero.ProxyPDF.dismissSignInNotice.callCount,
				probes: Zotero.ProxyPDF.checkSession.callCount,
				signIn: prefs[SIGN_IN] || null,
			};
		}
		finally {
			ticks.restore();
			stubs.forEach(stub => stub.restore());
		}
	}, s, LOGIN_URL);
}

const FOUND = { url: 'https://proxy.example.edu/a.pdf', referrer: 'https://proxy.example.edu/a' };

describe('PDFQueueWorker', function () {
	it('does nothing when the feature or the queue is switched off', async function () {
		for (let pref of ['proxyPDF.enabled', 'proxyPDF.queue.enabled']) {
			let { outcomes, calls } = await run({ prefs: { [pref]: false }, queue: [ENTRY] });
			assert.deepEqual(outcomes, ['disabled']);
			assert.lengthOf(calls, 0);
		}
	});

	it('does not ask for work while paused, too soon after the last run, or over the daily cap', async function () {
		let today = new Date().toISOString().slice(0, 10);
		let cases = [
			[{ 'proxyPDF.queue.pausedUntil': Date.now() + 60000 }, 'paused'],
			[{ 'proxyPDF.queue.lastRun': Date.now() - 5000 }, 'waiting'],
			[{ 'proxyPDF.queue.day': today, 'proxyPDF.queue.dayCount': 50 }, 'daily limit reached'],
		];
		for (let [prefs, expected] of cases) {
			let { outcomes, calls } = await run({ prefs, queue: [ENTRY] });
			assert.deepEqual(outcomes, [expected]);
			assert.lengthOf(calls, 0);
		}
	});

	it('says why it is holding, and until when', async function () {
		let today = new Date().toISOString().slice(0, 10);
		let pausedUntil = Date.now() + 60000;
		let { hold } = await run({ prefs: { 'proxyPDF.queue.pausedUntil': pausedUntil } });
		assert.deepEqual(hold, { reason: 'paused', until: pausedUntil });

		({ hold } = await run({ prefs: { 'proxyPDF.queue.day': today, 'proxyPDF.queue.dayCount': 50 } }));
		assert.equal(hold.reason, 'dailyLimit');
		assert.equal(hold.max, 50);
		// The next midnight UTC
		assert.equal(new Date(hold.until).toISOString().slice(11), '00:00:00.000Z');
		assert.isAbove(hold.until, Date.now());
		assert.isAtMost(hold.until - Date.now(), 24 * 3600e3);

		({ hold } = await run({ prefs: { 'proxyPDF.queue.enabled': false } }));
		assert.deepEqual(hold, { reason: 'off' });

		({ hold } = await run());
		assert.isNull(hold);
	});

	it("starts a new day's count from zero", async function () {
		let { outcomes, written } = await run({
			prefs: { 'proxyPDF.queue.day': '2020-01-01', 'proxyPDF.queue.dayCount': 50 },
			queue: [ENTRY],
			resolve: FOUND,
		});
		assert.deepEqual(outcomes, ['attached PDF to ABCD1234']);
		assert.equal(written['proxyPDF.queue.dayCount'], 1);
	});

	it('does not ask for work when Zotero is not running', async function () {
		let { outcomes, calls } = await run({ offline: true, queue: [ENTRY] });
		assert.deepEqual(outcomes, ['zotero offline']);
		assert.lengthOf(calls, 0);
	});

	it('keeps checking, without pausing, when Zotero has no queue (plugin not installed)', async function () {
		let { outcomes, written } = await run({ nextStatus: 404 });
		assert.deepEqual(outcomes, ['queue not available in Zotero']);
		assert.deepEqual(written, {});
	});

	it('leaves the limits untouched when the queue is empty', async function () {
		let { outcomes, written } = await run({ queue: [] });
		assert.deepEqual(outcomes, ['queue empty']);
		assert.deepEqual(written, {});
	});

	it('downloads the PDF and posts it to Zotero', async function () {
		let { outcomes, calls, written } = await run({ queue: [ENTRY], resolve: FOUND });
		assert.deepEqual(outcomes, ['attached PDF to ABCD1234']);
		assert.deepEqual(calls, [
			['pdfQueue/next'],
			['pdfQueue/attach', { itemKey: 'ABCD1234', url: FOUND.url }, 13],
		]);
		assert.equal(written['proxyPDF.queue.dayCount'], 1);
		assert.isAbove(written['proxyPDF.queue.lastRun'], 0);
	});

	it('processes one entry per tick', async function () {
		let { calls } = await run({ queue: [ENTRY, { ...ENTRY, itemKey: 'EFGH5678' }], resolve: FOUND });
		assert.lengthOf(calls.filter(c => c[0] == 'pdfQueue/attach'), 1);
	});

	it('reports a missing PDF link as a failed attempt', async function () {
		let { outcomes, calls } = await run({ queue: [ENTRY], resolve: null });
		assert.deepEqual(outcomes, ['no PDF found for ABCD1234']);
		assert.deepEqual(calls[1], ['pdfQueue/fail', {
			itemKey: 'ABCD1234',
			reason: 'No PDF found on the publisher page',
		}]);
	});

	it('stops on an expired sign-in without using up an attempt', async function () {
		let { outcomes, calls, written } = await run({ queue: [ENTRY], resolve: NEEDS_LOGIN });
		assert.deepEqual(outcomes, ['sign-in needed for ABCD1234']);
		assert.deepEqual(calls[1], ['pdfQueue/fail', {
			itemKey: 'ABCD1234',
			reason: 'Library proxy sign-in needed',
			countAttempt: false,
		}]);
		// A wait of its own, not the pause a publisher's refusal brings
		assert.notProperty(written, 'proxyPDF.queue.pausedUntil');
		assert.isAbove(written['proxyPDF.queue.signIn'].retryAt, Date.now() + 25 * MINUTE);
	});

	it('refuses a download that is not a PDF', async function () {
		let { outcomes, calls } = await run({
			queue: [ENTRY],
			resolve: FOUND,
			download: { status: 200, body: '<html>Please sign in</html>' },
		});
		assert.deepEqual(outcomes, ['download failed for ABCD1234: Publisher did not return a PDF from proxy.example.edu']);
		assert.lengthOf(calls.filter(c => c[0] == 'pdfQueue/attach'), 0);
		assert.equal(calls.find(c => c[0] == 'pdfQueue/fail')[1].reason,
			'Publisher did not return a PDF from proxy.example.edu');
	});

	it('downloads from a background tab when the direct request is refused', async function () {
		let { outcomes, calls, written } = await run({
			queue: [ENTRY],
			resolve: FOUND,
			download: { status: 403 },
			tabBody: '%PDF-1.7 from tab',
		});
		assert.deepEqual(outcomes, ['attached PDF to ABCD1234']);
		assert.equal(calls.find(c => c[0] == 'pdfQueue/attach')[2], 17);
		assert.notProperty(written, 'proxyPDF.queue.pausedUntil');
	});

	it("gives both reasons when the tab can't get the PDF either", async function () {
		let { outcomes } = await run({
			queue: [ENTRY],
			resolve: FOUND,
			download: { status: 403 },
			tabProblem: 'Attachment download failed with HTTP status 403',
		});
		assert.deepEqual(outcomes, ['download failed for ABCD1234: HTTP 403 from proxy.example.edu; '
			+ 'from a tab: Attachment download failed with HTTP status 403']);
	});

	it('stops for the day after three refusals in a row', async function () {
		let entries = ['AAAA0001', 'AAAA0002', 'AAAA0003'].map(itemKey => ({ ...ENTRY, itemKey }));
		let { outcomes, written } = await run({
			queue: entries,
			resolve: FOUND,
			download: { status: 403 },
			ticks: 4,
		});
		assert.deepEqual(outcomes.slice(0, 3), entries.map(e => `download failed for ${e.itemKey}: HTTP 403 from proxy.example.edu`));
		assert.equal(outcomes[3], 'paused');
		assert.isAbove(written['proxyPDF.queue.pausedUntil'], Date.now() + 11 * 3600e3);
	});

	it('does not count a paywall met without the proxy as a refusal', async function () {
		let entries = ['AAAA0001', 'AAAA0002', 'AAAA0003'].map(itemKey => ({ ...ENTRY, itemKey }));
		let { outcomes, written } = await run({
			queue: entries,
			resolve: { ...FOUND, unproxied: true },
			download: { status: 403 },
			ticks: 3,
		});
		assert.include(outcomes[0], 'No PDF through the library proxy [], and not open access');
		assert.notProperty(written, 'proxyPDF.queue.pausedUntil');
	});

	it('does not pause after a single refusal', async function () {
		let { written } = await run({ queue: [ENTRY], resolve: FOUND, download: { status: 403 } });
		assert.notProperty(written, 'proxyPDF.queue.pausedUntil');
	});

	describe('waiting for a library proxy sign-in', function () {
		const OTHER = { ...ENTRY, itemKey: 'EFGH5678' };
		const THIRD = { ...ENTRY, itemKey: 'IJKL9012' };
		// A publisher's page served through the proxy, the proxy's own page, and the library's
		// sign-on, which is on neither
		const PROXIED_PAGE = 'https://journal-example-org.login.proxy.example.edu/article';
		const PROXY_MENU = 'https://login.proxy.example.edu/menu';
		const SIGN_ON = 'https://sso.example.edu/login';
		// The queue stopped at its first entry
		const STOPPED = [['tick']];

		it('is a hold of its own, with when it began', async function () {
			let before = Date.now();
			let { hold, badge } = await run({ queue: [ENTRY], resolve: NEEDS_LOGIN });
			assert.equal(hold.reason, 'signIn');
			assert.isAtLeast(hold.since, before);
			assert.isAtMost(hold.since, Date.now());
			// When one article is next tried regardless: half an hour on
			assert.closeTo(hold.until - hold.since, 30 * MINUTE, 1000);
			assert.deepEqual(badge, [true]);
		});

		it('tells the user once, not at every tick', async function () {
			let { outcomes, calls, announced, badge } = await run({
				queue: [ENTRY, OTHER], resolve: NEEDS_LOGIN, ticks: 4,
			});
			assert.deepEqual(outcomes, [
				'sign-in needed for ABCD1234',
				'waiting for sign-in', 'waiting for sign-in', 'waiting for sign-in',
			]);
			assert.equal(announced, 1);
			assert.deepEqual(badge, [true]);
			// Nothing more was asked of Zotero or tried
			assert.lengthOf(calls.filter(c => c[0] == 'pdfQueue/next'), 1);
		});

		it('asks the proxy every five minutes, and carries on as soon as the session is back', async function () {
			let { outcomes, probes, hold, badge, dismissed, announced } = await run({
				queue: [ENTRY, OTHER],
				resolve: NEEDS_LOGIN,
				steps: [
					...STOPPED,
					// Too soon to ask
					['tick'],
					['later', { checkedAt: 6 * MINUTE }],
					// Asked, and still signed out
					['tick'],
					// Not asked again until five more minutes have passed
					['tick'],
					['later', { checkedAt: 6 * MINUTE }],
					['session', 'signedIn'],
					['resolve', FOUND],
					['tick'],
				],
			});
			assert.deepEqual(outcomes, [
				'sign-in needed for ABCD1234',
				'waiting for sign-in', 'waiting for sign-in', 'waiting for sign-in',
				'attached PDF to EFGH5678',
			]);
			assert.equal(probes, 2);
			assert.isNull(hold);
			assert.deepEqual(badge, [true, false]);
			assert.equal(dismissed, 1);
			assert.equal(announced, 1);
		});

		it('asks the proxy less often once an hour has passed', async function () {
			let { probes } = await run({
				queue: [ENTRY],
				resolve: NEEDS_LOGIN,
				steps: [
					...STOPPED,
					['later', { since: 61 * MINUTE, checkedAt: 6 * MINUTE }],
					['tick'],
					['later', { checkedAt: 25 * MINUTE }],
					['tick'],
				],
			});
			assert.equal(probes, 1);
		});

		it('carries on at once when a page loads through the proxy', async function () {
			let { outcomes, probes, hold, badge } = await run({
				queue: [ENTRY, OTHER],
				resolve: NEEDS_LOGIN,
				steps: [
					...STOPPED,
					['resolve', FOUND],
					['tab', { id: 3, url: PROXIED_PAGE }],
				],
			});
			// The second tick is the worker's own
			assert.deepEqual(outcomes, ['sign-in needed for ABCD1234', 'attached PDF to EFGH5678']);
			// The page is proof enough: the proxy wasn't asked
			assert.equal(probes, 0);
			assert.isNull(hold);
			assert.deepEqual(badge, [true, false]);
		});

		it("asks the proxy when a tab comes to rest on the proxy's own page or in the sign-in tab", async function () {
			let { outcomes, probes, hold } = await run({
				queue: [ENTRY, OTHER],
				resolve: NEEDS_LOGIN,
				steps: [
					...STOPPED,
					['opened', { id: 5 }],
					// Some other tab at the library's sign-on says nothing
					['tab', { id: 6, url: SIGN_ON }],
					// The sign-in tab does, wherever it is: here the form is still showing
					['tab', { id: 5, url: SIGN_ON }],
					// Signed in, and back at the proxy's menu
					['session', 'signedIn'],
					['resolve', FOUND],
					['tab', { id: 5, url: PROXY_MENU }],
				],
			});
			assert.equal(probes, 2);
			assert.deepEqual(outcomes, ['sign-in needed for ABCD1234', 'attached PDF to EFGH5678']);
			assert.isNull(hold);
		});

		it('pays no attention to tabs when it is not waiting for a sign-in', async function () {
			let { outcomes, probes } = await run({
				session: 'signedIn',
				steps: [['tab', { id: 3, url: PROXIED_PAGE }], ['tab', { id: 3, url: PROXY_MENU }]],
			});
			assert.deepEqual(outcomes, []);
			assert.equal(probes, 0);
		});

		it('carries on when the card or the settings find the session live', async function () {
			let { outcomes, hold } = await run({
				queue: [ENTRY, OTHER],
				resolve: NEEDS_LOGIN,
				steps: [...STOPPED, ['check'], ['session', 'signedIn'], ['resolve', FOUND], ['check']],
			});
			assert.deepEqual(outcomes, ['sign-in needed for ABCD1234', 'attached PDF to EFGH5678']);
			assert.isNull(hold);
		});

		it('still tries one article after half an hour, then less often, without telling the user again', async function () {
			let { outcomes, announced, signIn, hold, probes } = await run({
				queue: [ENTRY, OTHER, THIRD],
				resolve: NEEDS_LOGIN,
				steps: [
					...STOPPED,
					['later', { retryAt: 31 * MINUTE }], ['tick'],
					['later', { retryAt: 61 * MINUTE }], ['tick'],
				],
			});
			assert.deepEqual(outcomes, [
				'sign-in needed for ABCD1234', 'sign-in needed for EFGH5678', 'sign-in needed for IJKL9012',
			]);
			assert.equal(announced, 1);
			assert.equal(signIn.retries, 2);
			// Half an hour, an hour, then every two hours
			assert.closeTo(hold.until - Date.now(), 120 * MINUTE, 5000);
			assert.equal(probes, 0);
		});

		it('takes up a wait that was lifted by mistake, without a second announcement', async function () {
			let { outcomes, announced, signIn, hold, probes, badge } = await run({
				queue: [ENTRY, OTHER, THIRD],
				resolve: NEEDS_LOGIN,
				// The proxy says the session is back when it isn't
				session: 'signedIn',
				steps: [
					...STOPPED,
					['later', { checkedAt: 6 * MINUTE }],
					['tick'],
					// The proxy isn't believed a second time
					['later', { checkedAt: 6 * MINUTE }],
					['tick'],
					['tab', { id: 3, url: PROXY_MENU }],
				],
			});
			assert.deepEqual(outcomes, [
				'sign-in needed for ABCD1234', 'sign-in needed for EFGH5678', 'waiting for sign-in',
			]);
			assert.equal(announced, 1);
			assert.equal(probes, 1);
			assert.isTrue(signIn.probeWrong);
			assert.equal(hold.reason, 'signIn');
			assert.equal(hold.since, signIn.since);
			assert.deepEqual(badge, [true, false, true]);
		});

		it('announces a new stop once the last one is over', async function () {
			let { outcomes, announced, hold } = await run({
				queue: [ENTRY, OTHER, THIRD],
				resolve: NEEDS_LOGIN,
				steps: [
					...STOPPED,
					['resolve', FOUND],
					['tab', { id: 3, url: PROXIED_PAGE }],
					// Hours later the session has expired again
					['resolve', NEEDS_LOGIN],
					['tick'],
				],
			});
			assert.deepEqual(outcomes, [
				'sign-in needed for ABCD1234', 'attached PDF to EFGH5678', 'sign-in needed for IJKL9012',
			]);
			assert.equal(announced, 2);
			assert.equal(hold.reason, 'signIn');
		});

		it('stops waiting when nothing is left in the queue', async function () {
			let { outcomes, hold, badge, announced } = await run({
				queue: [ENTRY],
				resolve: NEEDS_LOGIN,
				steps: [...STOPPED, ['later', { retryAt: 31 * MINUTE }], ['tick']],
			});
			assert.deepEqual(outcomes, ['sign-in needed for ABCD1234', 'queue empty']);
			assert.isNull(hold);
			assert.deepEqual(badge, [true, false]);
			assert.equal(announced, 1);
		});

		it("leaves the pause after a publisher's refusals alone", async function () {
			let pausedUntil = Date.now() + 11 * 60 * MINUTE;
			let pausedSince = Date.now() - 60 * MINUTE;
			let { outcomes, hold, written, probes, announced, badge } = await run({
				prefs: { 'proxyPDF.queue.pausedUntil': pausedUntil, 'proxyPDF.queue.pausedSince': pausedSince },
				queue: [ENTRY],
				resolve: FOUND,
				session: 'signedIn',
				steps: [
					['tick'],
					// Signing in, a page through the proxy, a check from the settings: none lifts it
					['tab', { id: 3, url: PROXIED_PAGE }],
					['tab', { id: 3, url: PROXY_MENU }],
					['check'],
					['tick'],
				],
			});
			assert.deepEqual(outcomes, ['paused', 'paused']);
			assert.deepEqual(hold, { reason: 'paused', until: pausedUntil, since: pausedSince });
			assert.notProperty(written, 'proxyPDF.queue.pausedUntil');
			assert.notProperty(written, 'proxyPDF.queue.signIn');
			// Only the settings' own question reached the proxy
			assert.equal(probes, 1);
			assert.equal(announced, 0);
			assert.deepEqual(badge, []);
		});

		it('still stops for the day after three refusals, saying when the pause began', async function () {
			let entries = ['AAAA0001', 'AAAA0002', 'AAAA0003'].map(itemKey => ({ ...ENTRY, itemKey }));
			let before = Date.now();
			let { hold, announced } = await run({
				queue: entries, resolve: FOUND, download: { status: 403 }, ticks: 3,
			});
			assert.equal(hold.reason, 'paused');
			assert.isAtLeast(hold.since, before);
			assert.closeTo(hold.until - hold.since, 12 * 60 * MINUTE, 1000);
			assert.equal(announced, 0);
		});
	});

	describe('telling Zotero what holds the queue', function () {
		it('says so when a hold begins, again every five minutes, and when it ends', async function () {
			let { reports } = await run({
				queue: [ENTRY, { ...ENTRY, itemKey: 'EFGH5678' }],
				resolve: NEEDS_LOGIN,
				steps: [
					['tick'],
					['tick'],
					['tick'],
					['reportedAgo', 6 * MINUTE],
					['tick'],
					['resolve', FOUND],
					['tab', { id: 3, url: 'https://journal-example-org.login.proxy.example.edu/article' }],
				],
			});
			assert.deepEqual(reports, ['signIn', 'signIn', null]);
		});

		it('says nothing while nothing holds it', async function () {
			let { reports, written } = await run({ queue: [ENTRY], resolve: FOUND, ticks: 2 });
			assert.deepEqual(reports, []);
			assert.notProperty(written, 'proxyPDF.queue.holdReported');
		});

		it('reports the other holds too', async function () {
			let today = new Date().toISOString().slice(0, 10);
			let { reports } = await run({ prefs: { 'proxyPDF.queue.day': today, 'proxyPDF.queue.dayCount': 50 } });
			assert.deepEqual(reports, ['dailyLimit']);
			({ reports } = await run({ prefs: { 'proxyPDF.queue.pausedUntil': Date.now() + MINUTE } }));
			assert.deepEqual(reports, ['paused']);
			({ reports } = await run({ prefs: { 'proxyPDF.queue.enabled': false }, ticks: 2 }));
			assert.deepEqual(reports, ['off']);
		});

		it('tries again at the next tick while Zotero is closed, and does not ask an older plugin again', async function () {
			let { written, outcomes } = await run({ queue: [ENTRY], resolve: NEEDS_LOGIN, holdStatus: 0 });
			assert.deepEqual(outcomes, ['sign-in needed for ABCD1234']);
			assert.notProperty(written, 'proxyPDF.queue.holdReported');

			({ written, outcomes } = await run({ queue: [ENTRY], resolve: NEEDS_LOGIN, holdStatus: 404 }));
			assert.deepEqual(outcomes, ['sign-in needed for ABCD1234']);
			assert.match(written['proxyPDF.queue.holdReported'].key, /^signIn:/);
		});
	});
});
