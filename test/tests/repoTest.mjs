/*
	***** BEGIN LICENSE BLOCK *****
	
	Copyright © 2017 Center for History and New Media
					George Mason University, Fairfax, Virginia, USA
					http://zotero.org
	
	This file is part of Zotero.
	
	Zotero is free software: you can redistribute it and/or modify
	it under the terms of the GNU Affero General Public License as published by
	the Free Software Foundation, either version 3 of the License, or
	(at your option) any later version.
	
	Zotero is distributed in the hope that it will be useful,
	but WITHOUT ANY WARRANTY; without even the implied warranty of
	MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
	GNU Affero General Public License for more details.

	You should have received a copy of the GNU Affero General Public License
	along with Zotero.  If not, see <http://www.gnu.org/licenses/>.
	
	***** END LICENSE BLOCK *****
*/

import { background } from '../support/utils.mjs';

describe('Repo', function() {
	it("asks for translators by the Zotero Connector's version, not Offprint's", async function () {
		let { version, urls } = await background(async function() {
			let stubs = [
				sinon.stub(Zotero.HTTP, 'request').rejects(new Error('offline')),
				sinon.stub(Zotero.Connector, 'callMethod').rejects(new Error('Zotero is closed')),
				sinon.stub(Zotero.Translators, 'getWithoutCode').resolves({ label: 'Example' }),
			];
			let calls = Zotero.HTTP.request;
			try {
				await Zotero.Repo.getTranslatorMetadataFromServer(true).catch(() => {});
				await Zotero.Repo.getTranslatorCode('abc').catch(() => {});
				return { version: Zotero.version, urls: calls.args.map(args => args[1]) };
			}
			finally {
				stubs.forEach(stub => stub.restore());
			}
		});
		urls = urls.filter(url => url.startsWith('https://repo.zotero.org/repo/'));
		assert.lengthOf(urls, 2);
		for (let url of urls) {
			let asked = new URL(url).searchParams.get('version');
			assert.match(asked, /^5\.0\.\d+$/);
			assert.notEqual(asked, version);
		}
	});
});
