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

/**
 * Runs one or more worker ticks in the background page with everything outside the worker
 * stubbed. Returns the outcomes, the connector calls made, and the prefs the worker wrote.
 *
 * @param {Object} s
 * @param {Object} [s.prefs] - Pref overrides
 * @param {Array} [s.queue] - Entries pdfQueue/next hands out, in order
 * @param {Object} [s.resolve] - What ProxyPDF._resolve returns
 * @param {Object} [s.download] - { status, body } for the PDF request
 * @param {Number} [s.nextStatus] - Make pdfQueue/next fail with this HTTP status
 * @param {Boolean} [s.offline]
 * @param {Number} [s.ticks] - How many ticks to run (default 1)
 */
async function run(s = {}) {
	return background(async function (s) {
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
		let queue = (s.queue || []).slice();
		let worker = Zotero.PDFQueueWorker;
		worker._consecutiveBlocks = 0;

		let stubs = [
			sinon.stub(Zotero.Prefs, 'get').callsFake(name => prefs[name]),
			sinon.stub(Zotero.Prefs, 'set').callsFake((name, value) => {
				prefs[name] = value;
				written[name] = value;
			}),
			sinon.stub(Zotero.Connector, 'checkIsOnline').resolves(!s.offline),
			sinon.stub(Zotero.Connector, 'callMethod').callsFake(async (options, data) => {
				let method = typeof options == 'string' ? options : options.method;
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
			sinon.stub(Zotero.ProxyPDF, '_resolve').callsFake(async () => s.resolve || null),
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
		try {
			let outcomes = [];
			for (let i = 0; i < (s.ticks || 1); i++) {
				outcomes.push(await worker.tick());
				// Let consecutive ticks through the minimum-interval check
				if (s.ticks > 1) prefs['proxyPDF.queue.lastRun'] = 0;
			}
			let hold = worker.getHold();
			return { outcomes, calls, written, hold };
		}
		finally {
			stubs.forEach(stub => stub.restore());
		}
	}, s);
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

	it('pauses on an expired sign-in without using up an attempt', async function () {
		let { outcomes, calls, written } = await run({
			queue: [ENTRY],
			resolve: { needsLogin: true, reason: 'Library proxy sign-in needed' },
		});
		assert.deepEqual(outcomes, ['sign-in needed for ABCD1234']);
		assert.deepEqual(calls[1], ['pdfQueue/fail', {
			itemKey: 'ABCD1234',
			reason: 'Library proxy sign-in needed',
			countAttempt: false,
		}]);
		assert.isAbove(written['proxyPDF.queue.pausedUntil'], Date.now() + 25 * 60e3);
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
});
