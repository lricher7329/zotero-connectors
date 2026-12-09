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

import { Tab, background, getExtensionURL, delay } from '../support/utils.mjs';

const LOGIN_URL = 'https://login.proxy.example.edu/login?url=';

// Runs ProxyPDF.resolve() in the background page with prefs set and HTTP stubbed.
// `responses` maps a URL prefix to { status, responseURL, html }. `tabPage` is what the
// background-tab reader returns (null if it finds nothing).
async function resolveWith({ item, prefs = {}, responses = {}, tabPage = null }) {
	return background(async function (item, prefs, responses, tabPage) {
		let requested = [];
		let tabsOpened = [];
		let tabStub = sinon.stub(Zotero.ProxyPDF, '_readLandingPageInTab').callsFake(async (url) => {
			tabsOpened.push(url);
			// Either one page for any URL, or a map of pages by URL
			if (tabPage && tabPage.byURL) return tabPage.byURL[url] || null;
			return tabPage;
		});
		let prefStub = sinon.stub(Zotero.Prefs, 'get').callsFake(function (name) {
			if (name in prefs) return prefs[name];
			return prefStub.wrappedMethod.apply(this, arguments);
		});
		let httpStub = sinon.stub(Zotero.HTTP, 'request').callsFake(async function (method, url) {
			requested.push(url);
			for (let [prefix, r] of Object.entries(responses)) {
				if (url.startsWith(prefix)) {
					if (r.error) throw new Error(r.error);
					return {
						status: r.status || 200,
						responseURL: r.responseURL || url,
						responseText: r.html || '',
						response: r.html || '',
					};
				}
			}
			throw new Error(`Unexpected request to ${url}`);
		});
		let notifyStub = sinon.stub(Zotero.ProxyPDF, '_notifyLogin');
		try {
			let result = await Zotero.ProxyPDF.resolve(item);
			return { result, requested, tabsOpened, notified: notifyStub.callCount };
		}
		finally {
			tabStub.restore();
			prefStub.restore();
			httpStub.restore();
			notifyStub.restore();
		}
	}, item, prefs, responses, tabPage);
}

describe('ProxyPDF', function () {
	describe('_getDOI', function () {
		it('reads the DOI field, an Extra line, and strips resolver prefixes', async function () {
			let results = await background(function () {
				return [
					Zotero.ProxyPDF._getDOI({ DOI: '10.2337/diacare.8.5.491' }),
					Zotero.ProxyPDF._getDOI({ DOI: 'https://doi.org/10.2337/diacare.8.5.491' }),
					Zotero.ProxyPDF._getDOI({ extra: 'PMID: 4053936\nDOI: 10.2337/diacare.8.5.491' }),
					Zotero.ProxyPDF._getDOI({ extra: 'PMID: 4053936' }),
					Zotero.ProxyPDF._getDOI({ DOI: 'not a doi' }),
					Zotero.ProxyPDF._getDOI({}),
				];
			});
			assert.deepEqual(results, [
				'10.2337/diacare.8.5.491',
				'10.2337/diacare.8.5.491',
				'10.2337/diacare.8.5.491',
				null,
				null,
				null,
			]);
		});
	});

	describe('canResolve', function () {
		it('is true only with the feature on, a DOI, and a proxy configured', async function () {
			let results = await background(function (loginURL) {
				let prefs = {};
				let stub = sinon.stub(Zotero.Prefs, 'get').callsFake(function (name) {
					if (name in prefs) return prefs[name];
					return stub.wrappedMethod.apply(this, arguments);
				});
				let saved = Zotero.Proxies.proxies;
				Zotero.Proxies.proxies = [];
				let check = (enabled, url, item) => {
					prefs = { 'proxyPDF.enabled': enabled, 'proxyPDF.loginURL': url };
					return Zotero.ProxyPDF.canResolve(item);
				};
				try {
					return [
						check(true, loginURL, { DOI: '10.1000/a' }),
						check(false, loginURL, { DOI: '10.1000/a' }),
						check(true, loginURL, { extra: 'PMID: 1' }),
						check(true, '', { DOI: '10.1000/a' }),
					];
				}
				finally {
					stub.restore();
					Zotero.Proxies.proxies = saved;
				}
			}, LOGIN_URL);
			assert.deepEqual(results, [true, false, false, false]);
		});
	});

	describe('_toProxy', function () {
		it('leaves URLs already on the proxy alone and sends others through the login URL', async function () {
			let results = await background(function (loginURL) {
				let stub = sinon.stub(Zotero.Prefs, 'get').callsFake(function (name) {
					if (name == 'proxyPDF.loginURL') return loginURL;
					return stub.wrappedMethod.apply(this, arguments);
				});
				try {
					return [
						Zotero.ProxyPDF._toProxy('https://journal-example-org.proxy.example.edu/a.pdf'),
						Zotero.ProxyPDF._toProxy('https://journal-example-org.login.proxy.example.edu/a.pdf'),
						Zotero.ProxyPDF._toProxy('https://login.proxy.example.edu/login?url=x'),
						Zotero.ProxyPDF._toProxy('https://journal.example.org/a.pdf'),
						Zotero.ProxyPDF._toProxy('https://notproxy.example.edu/a.pdf'),
					];
				}
				finally {
					stub.restore();
				}
			}, LOGIN_URL);
			assert.deepEqual(results, [
				'https://journal-example-org.proxy.example.edu/a.pdf',
				'https://journal-example-org.login.proxy.example.edu/a.pdf',
				'https://login.proxy.example.edu/login?url=x',
				LOGIN_URL + 'https://journal.example.org/a.pdf',
				LOGIN_URL + 'https://notproxy.example.edu/a.pdf',
			]);
		});
	});

	describe('_getPDFURLFromHTML', function () {
		it('reads citation_pdf_url regardless of attribute order or quoting', async function () {
			let results = await background(function () {
				let base = 'https://journal.example.org/content/8/5/491';
				return [
					Zotero.ProxyPDF._getPDFURLFromHTML(
						'<head><meta name="citation_title" content="T"><meta name="citation_pdf_url" content="https://journal.example.org/content/8/5/491.full.pdf"></head>', base),
					Zotero.ProxyPDF._getPDFURLFromHTML(
						"<meta content='/content/8/5/491.full.pdf' name='citation_pdf_url' />", base),
					Zotero.ProxyPDF._getPDFURLFromHTML(
						'<meta name="citation_pdf_url" content="https://journal.example.org/pdf?id=1&amp;download=true">', base),
					Zotero.ProxyPDF._getPDFURLFromHTML('<meta name="citation_title" content="T">', base),
					Zotero.ProxyPDF._getPDFURLFromHTML(
						'<meta name="citation_pdf_url" content="javascript:alert(1)">', base),
					Zotero.ProxyPDF._getPDFURLFromHTML(null, base),
				];
			});
			assert.deepEqual(results, [
				'https://journal.example.org/content/8/5/491.full.pdf',
				'https://journal.example.org/content/8/5/491.full.pdf',
				'https://journal.example.org/pdf?id=1&download=true',
				null,
				null,
				null,
			]);
		});
	});

	describe('_getPDFURLFromHTML for a PDF form', function () {
		it("takes the article's own PDF form on an Annual Reviews page, not a supplement's", async function () {
			let results = await background(function () {
				let host = 'https://www-annualreviews-org.login.ezproxy.example.edu';
				let page = host + '/content/journals/10.1146/annurev.clinpsy.3.022806.091415';
				let form = (file, item) => `<form method="POST" action="/deliver/fulltext/clinpsy/3/1/${file}.pdf`
					+ `?itemId=${encodeURIComponent(item)}&amp;mimeType=pdf" class="ft-download-content__form--pdf">`;
				let supplement = form('Supplement1', '/content/suppdata/10.1146/annurev.clinpsy.3.022806.091415-1');
				let article = form('annurev.clinpsy.3.022806.091415', '/content/journals/10.1146/annurev.clinpsy.3.022806.091415');
				return [
					Zotero.ProxyPDF._getPDFURLFromHTML(supplement + article, page),
					Zotero.ProxyPDF._getPDFURLFromHTML(supplement, page),
					// The same forms on some other page are not this page's article
					Zotero.ProxyPDF._getPDFURLFromHTML(supplement + article, host + '/content/journals/clinpsy/browse'),
				];
			});
			assert.deepEqual(results, [
				'https://www-annualreviews-org.login.ezproxy.example.edu/deliver/fulltext/clinpsy/3/1/'
					+ 'annurev.clinpsy.3.022806.091415.pdf?itemId=%2Fcontent%2Fjournals%2F10.1146%2Fannurev.clinpsy.3.022806.091415&mimeType=pdf',
				null,
				null,
			]);
		});
	});

	describe('_getPDFURLFromHTML for Wolters Kluwer', function () {
		it("gives the article's own address under /pdf/", async function () {
			let results = await background(function () {
				let path = '/greenjournal/fulltext/10.1097/aog.0000000000006432~effectiveness-of-ablation';
				let pdfPath = path.replace('/fulltext/', '/pdf/');
				let proxied = 'https://journals-lww-com.login.ezproxy.example.edu';
				let link = `<a href="https://journals.example.org${pdfPath}">Download PDF</a>`;
				let other = '<a href="/greenjournal/pdf/10.1097/aog.0000000000001111~another-paper">PDF</a>';
				return [
					// journals.lww.com through a proxy, with no link on the page
					Zotero.ProxyPDF._getPDFURLFromHTML('<p>No link</p>', proxied + path),
					Zotero.ProxyPDF._getPDFURLFromHTML('', proxied + path.replace('/fulltext/', '/abstract/')),
					// Another host with the same layout counts only with its own PDF link
					Zotero.ProxyPDF._getPDFURLFromHTML(link, 'https://journals.example.org' + path),
					Zotero.ProxyPDF._getPDFURLFromHTML(other, 'https://journals.example.org' + path),
					// Not an article page
					Zotero.ProxyPDF._getPDFURLFromHTML(other, proxied + '/greenjournal/toc/current'),
				];
			});
			let pdfPath = '/greenjournal/pdf/10.1097/aog.0000000000006432~effectiveness-of-ablation';
			assert.deepEqual(results, [
				'https://journals-lww-com.login.ezproxy.example.edu' + pdfPath,
				'https://journals-lww-com.login.ezproxy.example.edu' + pdfPath,
				'https://journals.example.org' + pdfPath,
				null,
				null,
			]);
		});

		it('follows the journals that moved to ovid.com', async function () {
			let results = await background(function () {
				let slug = '~the-revised-international-association-for-the-study-of-pain';
				let path = '/jnls/pain/fulltext/10.1097/j.pain.0000000000001939';
				let proxied = 'https://www-ovid-com.login.ezproxy.example.edu';
				let link = `<a href="${proxied}${path.replace('/fulltext/', '/pdf/')}${slug}">Download PDF</a>`;
				let other = '<a href="/jnls/pain/pdf/10.1097/j.pain.0000000000004077~another-paper">PDF</a>';
				return [
					// The page's own link, which has the title part the file needs
					Zotero.ProxyPDF._getPDFURLFromHTML(link, proxied + path + slug),
					// ...even when the page was reached without it
					Zotero.ProxyPDF._getPDFURLFromHTML(other + link, proxied + path),
					// No link (not signed in, or the page changed): built from the address
					Zotero.ProxyPDF._getPDFURLFromHTML(other, 'https://www.ovid.com' + path.replace('/fulltext/', '/abstract/') + slug),
					// Not an article page
					Zotero.ProxyPDF._getPDFURLFromHTML(other, proxied + '/jnls/pain/toc/current'),
					// Another site with /jnls/ in its addresses counts only with its own link
					Zotero.ProxyPDF._getPDFURLFromHTML(other, 'https://journals.example.org' + path + slug),
				];
			});
			let pdf = '/jnls/pain/pdf/10.1097/j.pain.0000000000001939~the-revised-international-association-for-the-study-of-pain';
			assert.deepEqual(results, [
				'https://www-ovid-com.login.ezproxy.example.edu' + pdf,
				'https://www-ovid-com.login.ezproxy.example.edu' + pdf,
				'https://www.ovid.com' + pdf,
				null,
				null,
			]);
		});
	});

	describe('resolve', function () {
		const item = { DOI: '10.2337/diacare.8.5.491' };
		const landing = 'https://journal.example.org/content/8/5/491';
		const proxiedLanding = LOGIN_URL + landing;
		const proxiedHost = 'https://journal-example-org.proxy.example.edu';

		it('returns null without requests when disabled', async function () {
			let { result, requested } = await resolveWith({
				item,
				prefs: { 'proxyPDF.enabled': false, 'proxyPDF.loginURL': LOGIN_URL },
			});
			assert.isNull(result);
			assert.lengthOf(requested, 0);
		});

		it('returns null without requests when the item has no DOI', async function () {
			let { result, requested } = await resolveWith({
				item: { extra: 'PMID: 4053936' },
				prefs: { 'proxyPDF.enabled': true, 'proxyPDF.loginURL': LOGIN_URL },
			});
			assert.isNull(result);
			assert.lengthOf(requested, 0);
		});

		it('returns null when no proxy is configured for the publisher', async function () {
			let { result, requested } = await resolveWith({
				item,
				prefs: { 'proxyPDF.enabled': true, 'proxyPDF.loginURL': '' },
				responses: { 'https://doi.org/': { responseURL: landing } },
			});
			assert.isNull(result);
			assert.deepEqual(requested, ['https://doi.org/10.2337/diacare.8.5.491']);
		});

		it('returns the proxied PDF URL from the proxied landing page', async function () {
			let { result, requested, notified } = await resolveWith({
				item,
				prefs: { 'proxyPDF.enabled': true, 'proxyPDF.loginURL': LOGIN_URL },
				responses: {
					'https://doi.org/': { responseURL: landing },
					[proxiedLanding]: {
						responseURL: proxiedHost + '/content/8/5/491',
						html: '<meta name="citation_pdf_url" content="https://journal.example.org/content/8/5/491.full.pdf">',
					},
				},
			});
			assert.deepEqual(result, {
				url: LOGIN_URL + 'https://journal.example.org/content/8/5/491.full.pdf',
				referrer: proxiedHost + '/content/8/5/491',
			});
			assert.deepEqual(requested, ['https://doi.org/10.2337/diacare.8.5.491', proxiedLanding]);
			assert.equal(notified, 0);
		});

		it('falls back to the DOI URL when the publisher cannot be reached directly', async function () {
			let proxiedDOI = LOGIN_URL + 'https://doi.org/10.2337/diacare.8.5.491';
			let { result } = await resolveWith({
				item,
				prefs: { 'proxyPDF.enabled': true, 'proxyPDF.loginURL': LOGIN_URL },
				responses: {
					'https://doi.org/': { error: 'blocked' },
					[proxiedDOI]: {
						responseURL: proxiedHost + '/content/8/5/491',
						html: '<meta name="citation_pdf_url" content="/content/8/5/491.full.pdf">',
					},
				},
			});
			// Already on the proxy, so used as it is
			assert.equal(result.url, proxiedHost + '/content/8/5/491.full.pdf');
		});

		it('reports an expired proxy session and asks the user to sign in', async function () {
			let { result, notified } = await resolveWith({
				item,
				prefs: { 'proxyPDF.enabled': true, 'proxyPDF.loginURL': LOGIN_URL },
				responses: {
					'https://doi.org/': { responseURL: landing },
					[proxiedLanding]: {
						responseURL: 'https://login.proxy.example.edu/login?qurl=' + encodeURIComponent(landing),
						html: '<form action="/login">',
					},
				},
				tabPage: { needsLogin: true },
			});
			assert.deepEqual(result, { needsLogin: true, reason: 'Library proxy sign-in needed' });
			assert.equal(notified, 1);
		});

		it('gives a reason when the landing page has no citation_pdf_url', async function () {
			let { result } = await resolveWith({
				item,
				prefs: { 'proxyPDF.enabled': true, 'proxyPDF.loginURL': LOGIN_URL },
				responses: {
					'https://doi.org/': { responseURL: landing },
					[proxiedLanding]: { responseURL: proxiedHost + '/content/8/5/491', html: '<html></html>' },
				},
			});
			assert.deepEqual(result, { reason: "No PDF link found on the publisher's page" });
		});

		it('does not open a tab when the direct request finds the PDF', async function () {
			let { tabsOpened } = await resolveWith({
				item,
				prefs: { 'proxyPDF.enabled': true, 'proxyPDF.loginURL': LOGIN_URL },
				responses: {
					'https://doi.org/': { responseURL: landing },
					[proxiedLanding]: {
						responseURL: proxiedHost + '/content/8/5/491',
						html: '<meta name="citation_pdf_url" content="/content/8/5/491.full.pdf">',
					},
				},
			});
			assert.lengthOf(tabsOpened, 0);
		});

		it('reads the page in a background tab when the publisher blocks the direct request', async function () {
			let { result, tabsOpened } = await resolveWith({
				item,
				prefs: { 'proxyPDF.enabled': true, 'proxyPDF.loginURL': LOGIN_URL },
				responses: {
					'https://doi.org/': { status: 403, responseURL: landing },
					[proxiedLanding]: {
						status: 403,
						responseURL: proxiedHost + '/content/8/5/491',
						html: '<title>Just a moment...</title>',
					},
				},
				tabPage: {
					pdfURL: '/care/article-pdf/8/5/491/1.pdf',
					pageURL: proxiedHost + '/care/article/8/5/491',
				},
			});
			assert.deepEqual(tabsOpened, [proxiedLanding]);
			assert.deepEqual(result, {
				url: proxiedHost + '/care/article-pdf/8/5/491/1.pdf',
				referrer: proxiedHost + '/care/article/8/5/491',
			});
		});

		it("trusts the background tab over a direct request that hit the proxy's login page", async function () {
			let { result, notified } = await resolveWith({
				item,
				prefs: { 'proxyPDF.enabled': true, 'proxyPDF.loginURL': LOGIN_URL },
				responses: {
					'https://doi.org/': { responseURL: landing },
					[proxiedLanding]: { responseURL: 'https://login.proxy.example.edu/login?qurl=x', html: '' },
				},
				tabPage: { pdfURL: proxiedHost + '/a.pdf', pageURL: proxiedHost + '/a' },
			});
			assert.deepEqual(result, { url: proxiedHost + '/a.pdf', referrer: proxiedHost + '/a' });
			assert.equal(notified, 0);
		});

		it("fetches directly when the proxy doesn't cover the site", async function () {
			let { result, notified } = await resolveWith({
				item,
				prefs: { 'proxyPDF.enabled': true, 'proxyPDF.loginURL': LOGIN_URL },
				responses: {
					'https://doi.org/': { responseURL: landing },
					[proxiedLanding]: { responseURL: 'https://login.proxy.example.edu/login?url=x', html: '' },
					[landing]: { responseURL: landing, html: '<meta name="citation_pdf_url" content="/open.pdf">' },
				},
				tabPage: { byURL: { [proxiedLanding]: { pdfURL: null, notCovered: true, why: 'x' } } },
			});
			assert.deepEqual(result, {
				url: new URL('/open.pdf', landing).href, referrer: landing, unproxied: true,
				trail: 'journal.example.org via proxy: x; journal.example.org direct: ended at journal.example.org, PDF link found',
			});
			assert.equal(notified, 0);
		});

		it("goes through the proxy to the site a forwarding address leads to", async function () {
			let article = 'https://www.publisher.example.com/article/S1';
			let proxiedArticle = LOGIN_URL + article;
			let { result } = await resolveWith({
				item,
				prefs: { 'proxyPDF.enabled': true, 'proxyPDF.loginURL': LOGIN_URL },
				responses: {
					'https://doi.org/': { responseURL: landing },
					[proxiedLanding]: { responseURL: 'https://login.proxy.example.edu/login?url=x', html: '' },
					[landing]: { responseURL: landing, html: '' },
					[proxiedArticle]: { status: 403, responseURL: proxiedHost + '/article/S1', html: '' },
				},
				tabPage: { byURL: {
					[proxiedLanding]: { pdfURL: null, notCovered: true, why: 'x' },
					[landing]: { pdfURL: null, finalURL: article, why: 'Bot check on www.publisher.example.com' },
					[proxiedArticle]: { pdfURL: '/article/S1.pdf', pageURL: proxiedHost + '/article/S1' },
				} },
			});
			assert.deepEqual(result, { url: proxiedHost + '/article/S1.pdf', referrer: proxiedHost + '/article/S1' });
		});

		it('tries ScienceDirect first for an Elsevier forwarding address', async function () {
			let forwarding = 'https://linkinghub.elsevier.com/retrieve/pii/S0022-3476(11)01332-1';
			let sd = 'https://www.sciencedirect.com/science/article/pii/S0022347611013321';
			let proxiedSD = LOGIN_URL + sd;
			let sdHost = 'https://www-sciencedirect-com.proxy.example.edu';
			let { result, requested } = await resolveWith({
				item,
				prefs: { 'proxyPDF.enabled': true, 'proxyPDF.loginURL': LOGIN_URL },
				responses: {
					'https://doi.org/': { responseURL: forwarding },
					[proxiedSD]: {
						responseURL: sdHost + '/science/article/pii/S0022347611013321',
						html: '<meta name="citation_pdf_url" content="' + sdHost + '/pdfft/main.pdf">',
					},
				},
			});
			assert.deepEqual(result, {
				url: sdHost + '/pdfft/main.pdf',
				referrer: sdHost + '/science/article/pii/S0022347611013321',
			});
			assert.notInclude(requested, LOGIN_URL + forwarding);
		});

		it("gives the proxy's reason when the site isn't covered and has no open PDF", async function () {
			let { result } = await resolveWith({
				item,
				prefs: { 'proxyPDF.enabled': true, 'proxyPDF.loginURL': LOGIN_URL },
				responses: {
					'https://doi.org/': { responseURL: landing },
					[proxiedLanding]: { responseURL: 'https://login.proxy.example.edu/login?url=x', html: '' },
					[landing]: { status: 403, responseURL: landing, html: '' },
				},
				tabPage: { byURL: {
					[proxiedLanding]: { pdfURL: null, notCovered: true, why: 'Site not available through the library proxy' },
				} },
			});
			assert.match(result.reason, /^journal\.example\.org via proxy: Site not available through the library proxy; journal\.example\.org direct: ended at /);
		});

		it('uses the background tab when the direct request fails outright', async function () {
			let { result } = await resolveWith({
				item,
				prefs: { 'proxyPDF.enabled': true, 'proxyPDF.loginURL': LOGIN_URL },
				responses: {
					'https://doi.org/': { responseURL: landing },
					[proxiedLanding]: { error: 'Failed to fetch' },
				},
				tabPage: { pdfURL: proxiedHost + '/a.pdf', pageURL: proxiedHost + '/a' },
			});
			assert.equal(result.url, proxiedHost + '/a.pdf');
		});

		it('reports an expired session found by the background tab', async function () {
			let { result, notified } = await resolveWith({
				item,
				prefs: { 'proxyPDF.enabled': true, 'proxyPDF.loginURL': LOGIN_URL },
				responses: {
					'https://doi.org/': { responseURL: landing },
					[proxiedLanding]: { status: 403, responseURL: proxiedHost + '/x', html: '' },
				},
				tabPage: { needsLogin: true },
			});
			assert.deepEqual(result, { needsLogin: true, reason: 'Library proxy sign-in needed' });
			assert.equal(notified, 1);
		});

		it("points Wiley's reader page at the file itself", async function () {
			let urls = await background(function () {
				return [
					'https://onlinelibrary.wiley.com/doi/pdf/10.1111/dmcn.14732',
					'https://onlinelibrary-wiley-com.proxy.example.edu/doi/epdf/10.1111/dmcn.14732',
					'https://onlinelibrary.wiley.com/doi/pdfdirect/10.1111/dmcn.14732?download=true',
					'https://www.nejm.org/doi/pdf/10.1056/NEJMoa0900854',
				].map(url => Zotero.ProxyPDF._toFileURL(url));
			});
			assert.deepEqual(urls, [
				'https://onlinelibrary.wiley.com/doi/pdfdirect/10.1111/dmcn.14732?download=true',
				'https://onlinelibrary-wiley-com.proxy.example.edu/doi/pdfdirect/10.1111/dmcn.14732?download=true',
				'https://onlinelibrary.wiley.com/doi/pdfdirect/10.1111/dmcn.14732?download=true',
				'https://www.nejm.org/doi/pdf/10.1056/NEJMoa0900854',
			]);
		});

		it("gives the publisher's page for a DOI, with and without the proxy", async function () {
			let urls = await background(async function (loginURL) {
				let prefStub = sinon.stub(Zotero.Prefs, 'get').callsFake(function (name) {
					if (name == 'proxyPDF.loginURL') return loginURL;
					return prefStub.wrappedMethod.apply(this, arguments);
				});
				let landingStub = sinon.stub(Zotero.ProxyPDF, '_getLandingURL').callsFake(async (doi) => {
					return doi.startsWith('10.1016/')
						? 'https://linkinghub.elsevier.com/retrieve/pii/S0022347611013321'
						: 'https://journal.example.org/a';
				});
				try {
					let p = Zotero.ProxyPDF;
					return [
						await p.getPublisherURL('10.1000/a', 'https://pubmed.example/1', true),
						await p.getPublisherURL('10.1000/a', 'https://pubmed.example/1', false),
						// Elsevier goes to ScienceDirect rather than the forwarding address
						await p.getPublisherURL('10.1016/j.jpeds.2011.12.047', 'https://pubmed.example/1', true),
						// No DOI: the page itself through the proxy, or nowhere
						await p.getPublisherURL(null, 'https://journal.example.org/b', true),
						await p.getPublisherURL(null, 'https://journal.example.org/b', false),
						await p.getPublisherURL(null, 'chrome://extensions', true),
					];
				}
				finally {
					prefStub.restore();
					landingStub.restore();
				}
			}, LOGIN_URL);
			assert.deepEqual(urls, [
				LOGIN_URL + 'https://journal.example.org/a',
				'https://journal.example.org/a',
				LOGIN_URL + 'https://www.sciencedirect.com/science/article/pii/S0022347611013321',
				LOGIN_URL + 'https://journal.example.org/b',
				null,
				null,
			]);
		});

		it('encodes the address for a qurl= login URL', async function () {
			let qurl = 'https://login.proxy.example.edu/login?qurl=';
			let { result, requested } = await resolveWith({
				item,
				prefs: { 'proxyPDF.enabled': true, 'proxyPDF.loginURL': qurl },
				responses: {
					'https://doi.org/': { responseURL: landing },
					[qurl + encodeURIComponent(landing)]: {
						responseURL: proxiedHost + '/a',
						html: '<meta name="citation_pdf_url" content="/a.pdf">',
					},
				},
			});
			assert.equal(result.url, proxiedHost + '/a.pdf');
			assert.include(requested, qurl + encodeURIComponent(landing));
		});

		it('rejects a login URL that is not https', async function () {
			let { result } = await resolveWith({
				item,
				prefs: { 'proxyPDF.enabled': true, 'proxyPDF.loginURL': 'http://login.proxy.example.edu/login?url=' },
				responses: { 'https://doi.org/': { responseURL: landing } },
			});
			assert.isNull(result);
		});
	});

	describe('_readLandingPageInTab', function () {
		// Runs the tab reader with the browser's tab and scripting APIs stubbed.
		// `states` is what each successive poll sees: { status, url, pdfURL }.
		async function readWith(states) {
			return background(async function (states) {
				let saved = {
					timeout: Zotero.ProxyPDF._tabTimeout,
					poll: Zotero.ProxyPDF._tabPollInterval,
					settle: Zotero.ProxyPDF._tabSettleTime,
				};
				Object.assign(Zotero.ProxyPDF, { _tabTimeout: 2000, _tabPollInterval: 10, _tabSettleTime: 60 });
				let poll = 0;
				let state = () => states[Math.min(poll, states.length - 1)];
				let created = [], removed = [];
				let prefStub = sinon.stub(Zotero.Prefs, 'get').callsFake(function (name) {
					if (name == 'proxyPDF.loginURL') return 'https://login.proxy.example.edu/login?url=';
					return prefStub.wrappedMethod.apply(this, arguments);
				});
				let stubs = [
					prefStub,
					sinon.stub(browser.tabs, 'create').callsFake(async (options) => {
						created.push(options);
						return { id: 99 };
					}),
					sinon.stub(browser.tabs, 'get').callsFake(async () => {
						let s = state();
						// A tab that is still loading moves on by itself
						if (s.status != 'complete') poll++;
						return { id: 99, status: s.status, url: s.url };
					}),
					sinon.stub(browser.tabs, 'remove').callsFake(async (id) => {
						removed.push(id);
					}),
					sinon.stub(browser.scripting, 'executeScript').callsFake(async () => {
						let s = state();
						poll++;
						return [{ result: { pdfURL: s.pdfURL || null, pageURL: s.url, hasPassword: !!s.hasPassword } }];
					}),
				];
				try {
					let result = await Zotero.ProxyPDF._readLandingPageInTab('https://login.proxy.example.edu/login?url=x');
					return { result, created, removed };
				}
				finally {
					stubs.forEach(stub => stub.restore());
					Object.assign(Zotero.ProxyPDF, {
						_tabTimeout: saved.timeout, _tabPollInterval: saved.poll, _tabSettleTime: saved.settle,
					});
				}
			}, states);
		}

		const page = 'https://journal-example-org.proxy.example.edu/article';

		it('opens an inactive tab, reads the tag once a bot check clears, and closes the tab', async function () {
			let { result, created, removed } = await readWith([
				{ status: 'loading', url: page },
				{ status: 'complete', url: page },
				{ status: 'complete', url: page, pdfURL: '/article.pdf' },
			]);
			assert.deepEqual(result, { pdfURL: '/article.pdf', pageURL: page });
			assert.deepEqual(created, [{ url: 'https://login.proxy.example.edu/login?url=x', active: false }]);
			assert.deepEqual(removed, [99]);
		});

		it('gives up on a loaded page that never shows the tag, and closes the tab', async function () {
			let { result, removed } = await readWith([{ status: 'complete', url: page }]);
			assert.deepEqual(result, {
				pdfURL: null, finalURL: page, why: 'No PDF link on journal-example-org.proxy.example.edu',
			});
			assert.deepEqual(removed, [99]);
		});

		it('reads the tag while the page is still loading', async function () {
			let { result } = await readWith([{ status: 'loading', url: page, pdfURL: '/article.pdf' }]);
			assert.deepEqual(result, { pdfURL: '/article.pdf', pageURL: page });
		});

		it('reports the proxy login page, and closes the tab', async function () {
			let { result, removed } = await readWith([
				{ status: 'complete', url: 'https://login.proxy.example.edu/login?qurl=x', hasPassword: true },
			]);
			assert.deepEqual(result, { needsLogin: true });
			assert.deepEqual(removed, [99]);
		});

		it('reports a sign-in form on a single sign-on host', async function () {
			let { result } = await readWith([
				{ status: 'complete', url: 'https://sso.example.edu/idp/login', hasPassword: true },
			]);
			assert.deepEqual(result, { needsLogin: true });
		});

		it("doesn't take a publisher page's own sign-in form for the library's", async function () {
			let { result } = await readWith([
				{ status: 'complete', url: page, hasPassword: true },
			]);
			assert.equal(result.why, 'No PDF link on journal-example-org.proxy.example.edu');
			assert.notProperty(result, 'needsLogin');
		});

		it("reports the proxy's own page without a sign-in form as a site it doesn't cover", async function () {
			let { result } = await readWith([
				{ status: 'complete', url: 'https://login.login.proxy.example.edu/login?url=x' },
			]);
			assert.deepEqual(result, {
				pdfURL: null, notCovered: true, finalURL: 'https://login.login.proxy.example.edu/login?url=x',
				why: 'Site not available through the library proxy',
			});
		});
	});

	describe('library proxy sign-in', function () {
		const SIGN_IN_URL = 'https://login.proxy.example.edu/login';
		const FORM = '<html><form action="/login" method="post"><input name="user">'
			+ '<input name="pass" type="password"></form></html>';
		const MENU = '<html><h1>Database Menu</h1><a href="/logout">Log out</a></html>';

		/**
		 * Asks the proxy about its session, with the proxy's answer stubbed.
		 *
		 * @param {Object|null} answer - { status, responseURL, html }, { error }, or null if
		 *     no request is expected
		 * @param {Object} [prefs]
		 */
		async function check(answer, prefs = {}) {
			return background(async function (answer, prefs, LOGIN_URL) {
				prefs = Object.assign({ 'proxyPDF.enabled': true, 'proxyPDF.loginURL': LOGIN_URL }, prefs);
				let requested = [];
				let prefStub = sinon.stub(Zotero.Prefs, 'get').callsFake(function (name) {
					if (name in prefs) return prefs[name];
					return prefStub.wrappedMethod.apply(this, arguments);
				});
				let stubs = [
					prefStub,
					sinon.stub(Zotero.HTTP, 'request').callsFake(async function (method, url) {
						requested.push(`${method} ${url}`);
						if (!answer) throw new Error(`Unexpected request to ${url}`);
						if (answer.error) throw new Error(answer.error);
						return {
							status: answer.status === undefined ? 200 : answer.status,
							responseURL: answer.responseURL || url,
							responseText: answer.html || '',
							response: answer.html || '',
						};
					}),
					sinon.stub(browser.tabs, 'create').callsFake(async () => {
						throw new Error('No tab should be opened to ask about the session');
					}),
				];
				try {
					return { state: await Zotero.ProxyPDF.checkSession(), requested };
				}
				finally {
					stubs.forEach(stub => stub.restore());
				}
			}, answer, prefs, LOGIN_URL);
		}

		it("asks with one request to the proxy's own sign-in page, and no tab", async function () {
			let { state, requested } = await check({ html: FORM });
			assert.equal(state, 'signInNeeded');
			assert.deepEqual(requested, [`GET ${SIGN_IN_URL}`]);
		});

		it("takes the proxy's sign-in form for a sign-in that is needed", async function () {
			assert.equal((await check({ html: FORM })).state, 'signInNeeded');
			// Some proxies serve their own pages from login.<proxy name>
			assert.equal((await check({
				responseURL: 'https://login.login.proxy.example.edu/login', html: FORM,
			})).state, 'signInNeeded');
			// A form sent with an error status is still a form
			assert.equal((await check({ status: 401, html: FORM })).state, 'signInNeeded');
		});

		it("takes a hand-over to the library's sign-on for a sign-in that is needed", async function () {
			// With its form in the page, as the University of Alberta's is, or drawn by a script
			for (let html of [FORM, '<html><div id="app"></div><script src="app.js"></script></html>']) {
				let { state } = await check({ responseURL: 'https://sso.example.edu/authen?url=', html });
				assert.equal(state, 'signInNeeded');
			}
		});

		it("takes the proxy's own page without a form, or a page served through the proxy, for a live session", async function () {
			assert.equal((await check({ responseURL: 'https://login.proxy.example.edu/menu', html: MENU })).state, 'signedIn');
			assert.equal((await check({
				responseURL: 'https://journal-example-org.login.proxy.example.edu/', html: '<html>Journal</html>',
			})).state, 'signedIn');
		});

		it("can't tell from a page that sends the browser on, an error, or no answer", async function () {
			let refresh = '<html><meta http-equiv="refresh" content="0; url=/login?auth=shibboleth"></html>';
			assert.equal((await check({ html: refresh })).state, 'unknown');
			assert.equal((await check({ status: 500, html: 'Internal error' })).state, 'unknown');
			assert.equal((await check({ status: 0, html: 'Failed to fetch' })).state, 'unknown');
			assert.equal((await check({ error: 'timeout' })).state, 'unknown');
			assert.equal((await check({ status: 404, responseURL: 'https://sso.example.edu/', html: 'Not found' })).state, 'unknown');
		});

		it('says so, without a request, when no proxy is set up or the feature is off', async function () {
			for (let prefs of [
				{ 'proxyPDF.loginURL': '' },
				{ 'proxyPDF.loginURL': 'http://login.proxy.example.edu/login?url=' },
				{ 'proxyPDF.enabled': false },
			]) {
				let { state, requested } = await check(null, prefs);
				assert.equal(state, 'notConfigured', JSON.stringify(prefs));
				assert.lengthOf(requested, 0);
			}
		});

		/**
		 * Runs a step of the sign-in with the browser and the queue stubbed
		 */
		async function signInWith(s, fn) {
			return background(async function (s, fn, LOGIN_URL) {
				let created = [], notifications = [], cleared = [], bars = [], watched = [];
				let prefStub = sinon.stub(Zotero.Prefs, 'get').callsFake(function (name) {
					if (name == 'proxyPDF.loginURL') return s.loginURL === undefined ? LOGIN_URL : s.loginURL;
					if (name == 'proxyPDF.enabled') return true;
					return prefStub.wrappedMethod.apply(this, arguments);
				});
				let stubs = [
					prefStub,
					sinon.stub(browser.tabs, 'create').callsFake(async (options) => {
						created.push(options);
						return { id: 41, windowId: 1 };
					}),
					sinon.stub(browser.windows, 'update').resolves(),
					sinon.stub(chrome.notifications, 'create').callsFake((id, options) => {
						notifications.push({ id, title: options.title, message: options.message,
							buttons: (options.buttons || []).map(b => b.title) });
					}),
					sinon.stub(chrome.notifications, 'clear').callsFake(id => cleared.push(id)),
					sinon.stub(Zotero.Proxies, 'showNotification').callsFake(async (title, text, buttons, tabID) => {
						bars.push({ text, buttons, tabID });
						// 0 is a click on the bar's first button
						return s.barAnswer;
					}),
					sinon.stub(Zotero.PDFQueueWorker, 'onSignInOpened').callsFake(tab => watched.push(tab.id)),
					sinon.stub(Zotero.PDFQueueWorker, 'resume').callsFake(async () => !!s.hold),
					sinon.stub(Zotero.PDFQueueWorker, 'getHold').callsFake(() => s.hold || null),
					sinon.stub(Zotero.ProxyPDF, 'checkSession').callsFake(async () => s.session || 'signInNeeded'),
				];
				try {
					let result = await eval(`(${fn})`)();
					// The bar's answer is acted on after the call returns
					await new Promise(resolve => setTimeout(resolve, 20));
					return {
						result, created, notifications, cleared, bars, watched,
						resumed: Zotero.PDFQueueWorker.resume.args.map(a => a[0]),
					};
				}
				finally {
					stubs.forEach(stub => stub.restore());
				}
			}, s, fn.toString(), LOGIN_URL);
		}

		it("opens the proxy's own sign-in page in a tab in front, and has the queue watch it", async function () {
			let { result, created, watched } = await signInWith({}, () => Zotero.ProxyPDF.openSignIn({ id: 7, index: 2 }));
			assert.isTrue(result);
			assert.deepEqual(created, [{ url: SIGN_IN_URL, active: true, index: 3, openerTabId: 7 }]);
			assert.deepEqual(watched, [41]);

			// From a notification there is no tab to open it beside
			({ created } = await signInWith({}, () => Zotero.ProxyPDF.openSignIn()));
			assert.deepEqual(created, [{ url: SIGN_IN_URL, active: true }]);
		});

		it('opens nothing when no proxy is set up', async function () {
			let { result, created } = await signInWith({ loginURL: '' }, () => Zotero.ProxyPDF.openSignIn());
			assert.isFalse(result);
			assert.lengthOf(created, 0);
		});

		it('announces a waiting queue with one notification and the bar on the page, each with Sign In', async function () {
			let { notifications, bars, created } = await signInWith({}, () => Zotero.ProxyPDF.announceSignIn());
			assert.deepEqual(notifications, [{
				id: 'proxy-sign-in',
				title: 'Library proxy sign-in needed',
				message: 'PDFs in the queue are waiting for you to sign in to your library proxy.',
				buttons: ['Sign In'],
			}]);
			assert.lengthOf(bars, 1);
			assert.deepEqual(bars[0].buttons, ['Sign In']);
			assert.equal(bars[0].text, notifications[0].message);
			// Nothing opens until the user asks
			assert.lengthOf(created, 0);
		});

		it('opens the sign-in page when Sign In is clicked on the bar', async function () {
			let { created } = await signInWith({ barAnswer: 0 }, () => Zotero.ProxyPDF.announceSignIn());
			assert.deepEqual(created, [{ url: SIGN_IN_URL, active: true }]);
		});

		it('takes the notification down', async function () {
			let { cleared } = await signInWith({}, () => Zotero.ProxyPDF.dismissSignInNotice());
			assert.deepEqual(cleared, ['proxy-sign-in']);
		});

		it('tells the card and the settings the state, and whether the queue is waiting', async function () {
			let hold = { reason: 'signIn', since: 1000, until: 2000 };
			let { result, resumed } = await signInWith({ hold }, () => Zotero.ProxyPDF.getSignInStatus());
			assert.deepEqual(result, {
				state: 'signInNeeded', host: 'login.proxy.example.edu', hold: { since: 1000, until: 2000 },
			});
			assert.deepEqual(resumed, []);

			// A pause for another reason is not a wait for a sign-in
			({ result } = await signInWith(
				{ hold: { reason: 'paused', until: 2000 } }, () => Zotero.ProxyPDF.getSignInStatus()
			));
			assert.isNull(result.hold);
		});

		it('has the queue carry on when the session is found live', async function () {
			let { result, resumed } = await signInWith({ session: 'signedIn' }, () => Zotero.ProxyPDF.getSignInStatus());
			assert.equal(result.state, 'signedIn');
			assert.deepEqual(resumed, ['check']);
		});

		it('asks on the page being saved when a save meets an expired session', async function () {
			let { bars, notifications } = await signInWith({}, () => Zotero.ProxyPDF._notifyLogin({ id: 7, index: 2 }));
			assert.deepEqual(bars, [{
				text: 'Sign in to your library proxy to let Offprint download PDFs.', buttons: ['Sign In'], tabID: 7,
			}]);
			// The browser's notification is for the queue, which has no page of its own
			assert.lengthOf(notifications, 0);
		});
	});

	describe('Preferences', function () {
		var tab = new Tab();

		before(async function () {
			await tab.init(getExtensionURL('preferences/preferences.html'));
			await delay(300);
		});

		after(async function () {
			await background(() => {
				Zotero.Prefs.clear('proxyPDF.loginURL');
				Zotero.Prefs.clear('proxyPDF.enabled');
			});
			await tab.close();
		});

		it('renders the Proxies pane with the proxy PDF settings', async function () {
			let pane = await tab.run(function () {
				return {
					proxySettings: !!document.querySelector('input[name="transparent"]'),
					enabled: document.querySelector('#proxyPDF-enabled')?.checked,
					loginURL: document.querySelector('#proxyPDF-loginURL')?.value,
				};
			});
			assert.deepEqual(pane, { proxySettings: true, enabled: true, loginURL: '' });
		});

		it('says no proxy is set up, and offers no sign-in, without a login URL', async function () {
			let row = await tab.run(function () {
				let state = document.querySelector('#proxyPDF-signIn-state');
				return {
					state: state?.dataset.state,
					text: state?.textContent,
					signIn: document.querySelector('#proxyPDF-signIn-button')?.disabled,
					check: document.querySelector('#proxyPDF-signIn-check')?.disabled,
				};
			});
			assert.deepEqual(row, { state: 'notConfigured', text: 'Library proxy: not set up', signIn: true, check: true });
		});

		it('shows the session and a waiting queue, and opens the sign-in page on a click', async function () {
			let since = new Date(2026, 11, 9, 10, 42).getTime();
			await background(function (since) {
				sinon.stub(Zotero.ProxyPDF, 'getSignInStatus').resolves({
					state: 'signInNeeded', host: 'login.proxy.example.edu', hold: { since, until: since + 1800000 },
				});
				sinon.stub(Zotero.ProxyPDF, 'openSignIn').resolves(true);
			}, since);
			try {
				// Coming back to the settings tab asks again
				await tab.run(() => { document.dispatchEvent(new Event('visibilitychange')); });
				await delay(200);
				let row = await tab.run(function () {
					let button = document.querySelector('#proxyPDF-signIn-button');
					let seen = {
						state: document.querySelector('#proxyPDF-signIn-state').textContent,
						hold: document.querySelector('#proxyPDF-signIn-hold')?.textContent,
						label: button.value,
						disabled: button.disabled,
					};
					button.click();
					return seen;
				});
				await delay(100);
				assert.equal(row.state, 'Library proxy: sign-in needed');
				assert.match(row.hold, /^The PDF queue has been waiting for this sign-in since 10:42/);
				assert.equal(row.label, 'Sign In to Library Proxy');
				assert.isFalse(row.disabled);
				assert.equal(await background(() => Zotero.ProxyPDF.openSignIn.callCount), 1);
			}
			finally {
				await background(function () {
					Zotero.ProxyPDF.getSignInStatus.restore();
					Zotero.ProxyPDF.openSignIn.restore();
				});
			}
		});

		it('saves the login URL so the background can use it', async function () {
			const loginURL = 'https://login.proxy.example.edu/login?url=';
			await tab.run(function (loginURL) {
				let input = document.querySelector('#proxyPDF-loginURL');
				let setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
				setter.call(input, loginURL);
				input.dispatchEvent(new Event('input', { bubbles: true }));
			}, loginURL);
			await delay(100);
			let stored = await background(() => Zotero.Prefs.get('proxyPDF.loginURL'));
			assert.equal(stored, loginURL);
		});
	});

	describe('ItemSaver integration', function () {
		var tab = new Tab();

		before(async function () {
			await tab.init(getExtensionURL('test/data/journalArticle-single.html'));
		});

		after(async function () {
			await tab.close();
		});

		// Runs _saveAttachmentsToZotero for an item with no attachments and records the calls
		async function saveWith(proxyResult, saveFails = false, { canResolve = true, resolvers = true } = {}) {
			return tab.run(async function (proxyResult, saveFails, canResolve, resolvers) {
				let calls = [];
				let progress = [];
				sinon.stub(Zotero.Connector, 'getPref').resolves(true);
				sinon.stub(Zotero.ProxyPDF, 'canResolve').resolves(canResolve);
				sinon.stub(Zotero.ProxyPDF, 'resolve').callsFake(async (item) => {
					calls.push(['ProxyPDF.resolve', item.DOI]);
					return proxyResult;
				});
				sinon.stub(Zotero.ItemSaver, 'saveAttachmentToZotero').callsFake(async (attachment) => {
					calls.push(['saveAttachmentToZotero', attachment.url, attachment.parentItem]);
					if (saveFails) throw new Error('download failed');
				});
				sinon.stub(Zotero.Connector, 'callMethod').callsFake(async (method) => {
					calls.push(['callMethod', method]);
					return method == 'hasAttachmentResolvers' ? resolvers : 'Open Access PDF';
				});
				try {
					let itemSaver = new Zotero.ItemSaver({ sessionID: 'test-session' });
					let item = { id: 'item1', DOI: '10.2337/diacare.8.5.491', attachments: [] };
					itemSaver._items = [item];
					await itemSaver._saveAttachmentsToZotero((attachment, status, error) => {
						progress.push(error ? [attachment.title, status, String(error)] : [attachment.title, status]);
					});
					return { calls, progress, attachments: item.attachments.length };
				}
				finally {
					Zotero.Connector.getPref.restore();
					Zotero.ProxyPDF.canResolve.restore();
					Zotero.ProxyPDF.resolve.restore();
					Zotero.ItemSaver.saveAttachmentToZotero.restore();
					Zotero.Connector.callMethod.restore();
				}
			}, proxyResult, saveFails, canResolve, resolvers);
		}

		it('attaches the proxied PDF and skips the open-access resolver', async function () {
			let { calls, progress, attachments } = await saveWith({
				url: 'https://proxy.example.edu/a.pdf',
				referrer: 'https://proxy.example.edu/a',
			});
			assert.deepEqual(calls, [
				['ProxyPDF.resolve', '10.2337/diacare.8.5.491'],
				['saveAttachmentToZotero', 'https://proxy.example.edu/a.pdf', 'item1'],
			]);
			assert.deepEqual(progress, [['Full Text PDF', 0], ['Full Text PDF', 100]]);
			assert.equal(attachments, 1);
		});

		it('behaves as upstream, with no progress line, when there is nothing to try', async function () {
			let { calls, progress, attachments } = await saveWith(null, false, { canResolve: false });
			assert.deepEqual(calls, [
				['callMethod', 'hasAttachmentResolvers'],
				['callMethod', 'saveAttachmentFromResolver'],
			]);
			assert.deepEqual(progress, [['Open Access PDF', 100]]);
			assert.equal(attachments, 1);
		});

		it('shows the line while looking, then the reason when nothing is found anywhere', async function () {
			let { progress } = await saveWith(
				{ reason: "No PDF link found on the publisher's page" }, false, { resolvers: false }
			);
			assert.deepEqual(progress, [
				['Full Text PDF', 0],
				["Full Text PDF (No PDF link found on the publisher's page)", false,
					"No PDF link found on the publisher's page"],
			]);
		});

		it('falls back to the open-access resolver when the proxied download fails', async function () {
			let { calls, progress, attachments } = await saveWith({
				url: 'https://proxy.example.edu/a.pdf',
				referrer: 'https://proxy.example.edu/a',
			}, true);
			assert.deepEqual(calls.map(c => c[1] || c[0]).slice(-2),
				['hasAttachmentResolvers', 'saveAttachmentFromResolver']);
			// One progress line, reused by the resolver, ending in success
			assert.equal(attachments, 1);
			assert.deepEqual(progress[progress.length - 1], ['Open Access PDF', 100]);
		});
	});
});
