/*
	***** BEGIN LICENSE BLOCK *****

	Copyright © 2026 Lawrence Richer

	This file is part of a modified version of Zotero Connector. It was added
	on 2026-12-03 and is not part of Zotero.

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

/**
 * The card shown on article pages: whether the article is in the library, whether it has its
 * PDF, and what can be done about it. All it knows comes from Zotero.PagePanel in the
 * background.
 */

/**
 * Draws the first page of a PDF as a small picture for the card, with the copy of PDF.js in
 * lib/pdfjs. PDF.js is loaded only when a picture has to be drawn.
 */
Zotero.PagePanelThumbnail = new function () {
	// Twice the width it is shown at, for sharp text on a dense display
	const WIDTH = 480;
	// The page is drawn larger than that, since its margins are cut off afterwards
	const DRAW_WIDTH = 640;
	// Lighter than this counts as blank paper
	const BLANK = 235;
	const TIMEOUT = 20000;
	let pdfjs = null;

	this._load = async function () {
		if (!pdfjs) {
			pdfjs = await import('../lib/pdfjs/pdf.min.mjs');
			pdfjs.GlobalWorkerOptions.workerSrc = browser.runtime.getURL('lib/pdfjs/pdf.worker.min.mjs');
		}
		return pdfjs;
	};

	this._decode = function (base64) {
		let binary = atob(base64);
		let bytes = new Uint8Array(binary.length);
		for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
		return bytes;
	};

	/**
	 * Cut the blank margins off the top and sides of a drawn page, so that the card's small
	 * window onto it starts at the first line of print
	 *
	 * @param {HTMLCanvasElement} canvas
	 * @return {HTMLCanvasElement} A canvas WIDTH wide
	 */
	this._trim = function (canvas) {
		let { width, height } = canvas;
		let pixels = canvas.getContext('2d').getImageData(0, 0, width, height).data;
		let top = height, left = width, right = -1;
		for (let y = 0; y < height; y++) {
			for (let x = 0; x < width; x++) {
				let i = (y * width + x) * 4;
				if (pixels[i] < BLANK || pixels[i + 1] < BLANK || pixels[i + 2] < BLANK) {
					if (y < top) top = y;
					if (x < left) left = x;
					if (x > right) right = x;
				}
			}
		}
		// A blank page, or one printed almost edge to edge, is kept as it is
		if (right < 0) {
			top = 0;
			left = 0;
			right = width - 1;
		}
		let pad = Math.round(width * 0.02);
		left = Math.max(0, left - pad);
		right = Math.min(width - 1, right + pad);
		top = Math.max(0, top - pad);
		let cutWidth = right - left + 1;
		let cutHeight = height - top;
		let out = document.createElement('canvas');
		out.width = WIDTH;
		out.height = Math.round(cutHeight * WIDTH / cutWidth);
		let context = out.getContext('2d');
		context.fillStyle = '#fff';
		context.fillRect(0, 0, out.width, out.height);
		context.imageSmoothingQuality = 'high';
		context.drawImage(canvas, left, top, cutWidth, cutHeight, 0, 0, out.width, out.height);
		return out;
	};

	/**
	 * @param {String} base64 - The PDF file
	 * @return {Promise<String>} A JPEG data: URL of the first page
	 */
	this.render = async function (base64) {
		let lib = await this._load();
		let task = lib.getDocument({
			data: this._decode(base64),
			// The extension's content security policy has no WebAssembly; PDF.js has plain
			// JavaScript image decoders for that case
			useWasm: false,
			wasmUrl: browser.runtime.getURL('lib/pdfjs/wasm/'),
			isEvalSupported: false,
			// PDF.js warns about each thing it does the slow way, such as a PostScript function
			// run without WebAssembly. The browser lists those against the extension as
			// warnings. A PDF that cannot be drawn still rejects.
			verbosity: lib.VerbosityLevel.ERRORS,
			enableXfa: false,
			stopAtErrors: false,
		});
		let timer;
		let timeout = new Promise((resolve, reject) => {
			timer = setTimeout(() => reject(new Error('Drawing the PDF took too long')), TIMEOUT);
		});
		try {
			return await Promise.race([timeout, (async () => {
				let doc = await task.promise;
				let page = await doc.getPage(1);
				let base = page.getViewport({ scale: 1 });
				let viewport = page.getViewport({ scale: DRAW_WIDTH / base.width });
				let canvas = document.createElement('canvas');
				canvas.width = Math.round(viewport.width);
				canvas.height = Math.round(viewport.height);
				await page.render({ canvas, canvasContext: canvas.getContext('2d'), viewport }).promise;
				return this._trim(canvas).toDataURL('image/jpeg', 0.8);
			})()]);
		}
		finally {
			clearTimeout(timer);
			task.destroy().catch(() => {});
		}
	};
};
