import load from 'load-script';
import { getStyleProperties } from './csl';
import { mapObject } from '../utils';

const isWasmSupported = typeof WebAssembly === 'object' && typeof WebAssembly.instantiate === 'function';
var Driver = null;

// Locale files are kept only in memory. On page reload, they will be re-fetched or retrieved from the browser cache.
var localeCache = {};

// Fetcher class is used to fetch locales for citeproc-rs
class Fetcher {
	constructor(path) {
		this.localesPath = path;
	}

	async fetchLocale(lang) {
		if (lang in localeCache) {
			return localeCache[lang];
		}
		const response = await fetch(`${this.localesPath}locales-${lang}.xml`);
		const locales = await response.text();
		localeCache[lang] = locales;
		return locales;
	}
}

// citeproc-js keeps only the first two subtags of a locale and uses `sr-RS` as the base locale for
// Serbian, but CSL locales for Serbian exist only with a script subtag (see zotero/zotero#5741)
const CITEPROC_JS_LOCALE_ALIASES = {
	'sr-CYRL': 'sr-Cyrl-RS',
	'sr-LATN': 'sr-Latn-RS',
	'sr-RS': 'sr-Cyrl-RS',
};

// retrieveLocaleSync is used by citeproc-js to synchronously fetch locales. This function needs to
// be bound with a correct value of localesPath before being passed to citeproc-js.
const retrieveLocaleSync = (localesPath, lang) => {
	lang = CITEPROC_JS_LOCALE_ALIASES[lang] ?? lang;
	const url = `${localesPath}locales-${lang}.xml`;
	if (lang in localeCache) {
		return localeCache[lang];
	}

	try {
		localeCache[lang] = syncRequestAsText(url);
		return localeCache[lang];
	} catch (e) { // eslint-disable-line no-unused-vars
		throw new Error(`Failed to load locales ${lang}`);
	}
};

const fixCitesCompatiblity = cites => {
	return cites.map(cluster => {
		if (cluster.mode === 'SuppressAuthor') {
			cluster['suppress-author'] = true;
		}
		delete cluster.mode;
		return cluster;
	});
}

const syncRequestAsText = url => {
	let xhr = new XMLHttpRequest();
	xhr.open('GET', url, false);
	xhr.send();
	if (xhr.readyState === xhr.DONE && xhr.status === 200) {
		return xhr.responseText;
	} else {
		return false;
	}
};

const toSubtags = locale => locale.toLowerCase().split('-');

// Among supported locales with the same language subtag, prefers an exact match, then the most
// script and region subtags in common, then, if none are in common, the language's primary dialect
// (as listed in `primary-dialects` of CSL's locales.json), then the canonical `xx-XX` locale, then
// alphabetical order. This matches Zotero desktop, e.g. `sr` resolves to `sr-Latn-RS` but `sr-RS`
// to `sr-Cyrl-RS`.
const pickBestLocale = (userLocales, supportedLocales, fallback = 'en-US', primaryDialects = {}) => {
	if (!Array.isArray(userLocales)) {
		userLocales = [userLocales];
	}

	for (const userLocale of userLocales) {
		const [language, ...subtags] = toSubtags(userLocale);
		const candidates = supportedLocales.filter(locale => toSubtags(locale)[0] === language);
		if (candidates.length === 0) {
			continue;
		}

		const exactMatch = candidates.find(locale => locale.toLowerCase() === userLocale.toLowerCase());
		if (exactMatch) {
			return exactMatch;
		}

		const countSharedSubtags = locale => toSubtags(locale).slice(1).filter(subtag => subtags.includes(subtag)).length;
		const mostShared = Math.max(...candidates.map(countSharedSubtags));
		const bestMatches = candidates.filter(locale => countSharedSubtags(locale) === mostShared).sort();
		const primaryDialect = mostShared === 0 ? primaryDialects[language] : null;
		return bestMatches.find(locale => locale === primaryDialect)
			?? bestMatches.find(locale => locale.toLowerCase() === `${language}-${language}`)
			?? bestMatches[0];
	}
	return fallback;
}

const ENTRY_TAG = /<!--citeproc-wrapper-entry:([^>]*)-->\n?$/;

const tagEntry = itemId => `<!--citeproc-wrapper-entry:${itemId === undefined ? '' : encodeURIComponent(itemId)}-->`;

const readEntryTag = entry => {
	const match = entry.match(ENTRY_TAG);
	return match ? decodeURIComponent(match[1]) : undefined;
};

const getEntryId = entryIds => Array.isArray(entryIds) ? entryIds[0] : entryIds;

// the rich text markup citeproc-js formats in titles, any other angle brackets are literal text
const RICH_TEXT_TAG = /<\/?(?:i|b|sc|sup|sub)>|<span\s+(?:class="no(?:case|decor)"|style="font-variant:\s*small-caps;?")[^>]*>|<\/span>/g;

const getClosingTag = openingTag => openingTag.startsWith('<span') ? '</span>' : openingTag.replace('<', '</');

// Removes rich text markup the way citeproc-js applies it: a closing tag pairs with the innermost
// opening tag it closes, and opening tags left inside that pair, like any tag without a pair, are
// literal text
const stripRichText = str => {
	const tags = [...str.matchAll(RICH_TEXT_TAG)];
	const openTags = [];
	const pairedTags = new Set();
	for (const tag of tags) {
		if (!tag[0].startsWith('</')) {
			openTags.push(tag);
			continue;
		}
		while (openTags.length && getClosingTag(openTags[openTags.length - 1][0]) !== tag[0]) {
			openTags.pop();
		}
		if (openTags.length) {
			pairedTags.add(openTags.pop()).add(tag);
		}
	}
	return tags.filter(tag => pairedTags.has(tag))
		.reduceRight((acc, tag) => acc.slice(0, tag.index) + acc.slice(tag.index + tag[0].length), str);
};

const escapeHTML = str => str.replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`);

const makeErrorEntry = title => `<span class="csl-error">${title ? escapeHTML(stripRichText(String(title))) : '<i>Untitled</i>'}</span>`;

const isEmptyItem = item => !!item && Object.keys(item).every(key => key === 'id' || key === 'type');

class CiteprocWrapper {
	constructor(isCiteprocJS, engine, opts) {
		this.isCiteprocJS = isCiteprocJS;
		this.opts = opts;
		if (isCiteprocJS) {
			this.CSL = engine;
			this.itemsStore = {};
			this.clustersStore = [];
			this.driver = this.createCiteprocJSDriver();
		} else {
			this.driver = engine;
		}
	}

	batchedUpdates() {
		if (this.isCiteprocJS) {
			let bibliographyData = this.driver.makeBibliography();
			let bibliography = null;

			if (bibliographyData) {
				if (!this.opts.skipErrorChecking) {
					bibliographyData[1] = this.resolveBibliographyItems(bibliographyData[0], bibliographyData[1]);
				}
				const [meta, items] = bibliographyData;
				const updatedEntries = meta.entry_ids.reduce((acc, id, index) => {
					acc[id] = items[index];
					return acc;
				}, {});

				bibliography = { entryIds: meta?.entry_ids, updatedEntries };
			}

			const clusters = this.driver.rebuildProcessorState(
				this.clustersStore.map(cluster => ({
					citationID: cluster.id,
					citationItems: fixCitesCompatiblity(cluster.cites)
				}))
			).map(cluster => ([cluster[0], cluster[2]]));

			return { bibliography, clusters };
		} else {
			const updates = this.driver.batchedUpdates();
			// if html output, wrap with csl-entry, until https://github.com/zotero/citeproc-rs/issues/90
			if (this.opts.format === 'html' && updates?.bibliography?.updatedEntries) {
				updates.bibliography.updatedEntries = mapObject(
					updates.bibliography.updatedEntries,
					(k, i) => ([k, `<div class="csl-entry">${i}</div>`])
				)
			}
			return updates;
		}
	}

	bibliographyMeta() {
		if (this.isCiteprocJS) {
			if (!this.nextMeta) {
				throw Error('bibliographyMeta() can only be called immediately after makeBibliography() when using citeprocJS');
			}
			const meta = this.nextMeta;
			delete this.nextMeta;
			return meta;
		} else {
			return this.driver.bibliographyMeta();
		}
	}

	builtCluster(id) {
		if (this.isCiteprocJS) {
			throw new Error('builtCluster() is not supported when using citeprocJS');
		} else {
			return this.driver.builtCluster(id);

		}
	}

	drain() {
		if (this.isCiteprocJS) {
			throw new Error('drain() is not supported when using citeprocJS');
		} else {
			return this.driver.drain();

		}
	}

	fetchLocales() {
		if (this.isCiteprocJS) {
			// CSL fetches locale on its own without being prompted
			return;
		} else {
			return this.driver.fetchLocales();

		}
	}

	free() {
		if (this.isCiteprocJS) {
			// CSL does not require explicit resource freeing
			return;
		} else {
			return this.driver.free();

		}
	}

	fullRender() {
		if (this.isCiteprocJS) {
			const allClusters = this.driver.rebuildProcessorState(
				this.clustersStore.map(cluster => ({
					citationID: cluster.id,
					citationItems: fixCitesCompatiblity(cluster.cites)
				}))
			).reduce((acc, cluster) => {
				acc[cluster[0]] = cluster[2];
				return acc;
			}, {});

			return { allClusters };
		} else {
			return this.driver.fullRender();
		}
	}

	includeUncited(uncited) {
		if (this.isCiteprocJS) {
			this.shouldIncludeUncidted = uncited;
		} else {
			return this.driver.includeUncited(uncited);
		}
	}

	initClusters(clusters) {
		if (this.isCiteprocJS) {
			this.clustersStore = clusters;
		} else {
			return this.driver.initClusters(clusters);
		}
	}

	insertCluster(cluster) {
		if (this.isCiteprocJS) {
			this.clustersStore.push(cluster);
		} else {
			return this.driver.insertCluster(cluster);
		}
	}

	insertReference(refr) {
		if (this.isCiteprocJS) {
			this.itemsStore[refr.id] = refr;
			this.driver.updateItems(Object.keys(this.itemsStore));
		} else {
			return this.driver.insertReference(refr);
		}
	}

	insertReferences(refs) {
		if (this.isCiteprocJS) {
			this.itemsStore = { ...this.itemsStore, ...Object.fromEntries(refs.map(item => ([item.id, item]))) };
			this.driver.updateItems(Object.keys(this.itemsStore));
		} else {
			return this.driver.insertReferences(refs);
		}
	}

	makeBibliography() {
		if (this.isCiteprocJS) {
			let [meta, items] = this.driver.makeBibliography();
			if (this.opts.skipErrorChecking) {
				this.nextMeta = CiteprocWrapper.metaCiteprocJStoRS(meta, this.opts.format);
				return items.map((value, index) => ({ id: getEntryId(meta.entry_ids[index]), value }));
			}
			items = this.resolveBibliographyItems(meta, items);
			this.nextMeta = CiteprocWrapper.metaCiteprocJStoRS(meta, this.opts.format);
			return meta.entry_ids.map((id, index) => ({ id: getEntryId(id), value: items[index] }));
		} else {
			const bibOutput = this.driver.makeBibliography();
			// if html output, wrap with csl-entry, until https://github.com/zotero/citeproc-rs/issues/90
			return this.opts.format === 'html' ?
				bibOutput.map(i => ({ ...i, value: `<div class="csl-entry">${i.value}</div>` })) :
				bibOutput;
		}
	}

	previewCitationCluster(cites, positions, format) {
		if (this.isCiteprocJS) {
			if (format === 'plain') {
				format = 'text';
			}
			// TODO: pre and post (2nd, 3rd args) from positions?
			return this.driver.previewCitationCluster({ citationItems: fixCitesCompatiblity(cites) }, [], [], format);
		} else {
			return this.driver.previewCitationCluster(cites, positions, format);
		}
	}

	randomClusterId() {
		if (this.isCiteprocJS) {
			throw new Error('randomClusterId() is not supported when using citeprocJS');
		} else {
			return this.driver.randomClusterId();
		}
	}

	removeCluster(cluster_id) {
		if (this.isCiteprocJS) {
			this.clustersStore = this.clustersStore.filter(c => c.id !== cluster_id);
		} else {
			return this.driver.removeCluster(cluster_id);
		}
	}

	removeReference(id) {
		if (this.isCiteprocJS) {
			delete this.itemsStore[id];
			this.driver.updateItems(Object.keys(this.itemsStore));
		} else {
			return this.driver.removeReference(id);
		}
	}

	resetReferences(refs) {
		if (this.isCiteprocJS) {
			this.itemsStore = Object.fromEntries(refs.map(item => ([item.id, item])));
			this.driver.updateItems([]); // workaround for #256
			this.driver.updateItems(Object.keys(this.itemsStore));
		} else {
			return this.driver.resetReferences(refs);

		}
	}

	setClusterOrder(positions) {
		if (this.isCiteprocJS) {
			// TODO: implement for citeproc JS
		} else {
			return this.driver.setClusterOrder(positions);

		}
	}

	setStyle(newStyleXml, newLocaleOverride = null) {
		if (this.isCiteprocJS) {
			// citeprocJS doesn't seem to be able to set style so we recreate the driver
			this.recreateEngine({ style: newStyleXml, localeOverride: newLocaleOverride });
		} else {
			if (newLocaleOverride !== this.opts.localeOverride) {
				// TODO
				throw new Error("CiteprocRS does not support changing locale override.")
			} else {
				return this.driver.setStyle(newStyleXml);
			}
		}
	}

	// not part of citeproc-rs api
	recreateEngine(newOpts) {
		if (this.isCiteprocJS) {
			this.opts = { ...this.opts, ...newOpts };
			this.driver = this.createCiteprocJSDriver();
		}
	}

	createCiteprocJSDriver() {
		const driver = new this.CSL.Engine({
			retrieveLocale: this.opts.retrieveLocale,
			// citeproc-js passes `system_id` to `embedBibliographyEntry`, see `makeTaggedBibliography`
			retrieveItem: itemId => this.itemsStore[itemId] && { ...this.itemsStore[itemId], system_id: itemId },
			uppercase_subtitles: getStyleProperties(this.opts.style)?.isUppercaseSubtitlesStyle,
		}, this.opts.style, this.opts.localeOverride || this.opts.lang, !!this.opts.localeOverride);
		driver.setOutputFormat(this.opts.format);
		driver.opt.development_extensions.wrap_url_and_doi = this.opts.formatOptions.linkAnchors;
		return driver;
	}

	// Returns `items` aligned with `meta.entry_ids`. citeproc-js leaves out entries that render
	// nothing, often without recording a bibliography error for them, so these, entries with a
	// recorded error and entries of empty items, which styles render as anything from nothing to
	// "n.d." or a bare number, are replaced with an error entry
	resolveBibliographyItems(meta, items) {
		const entryIds = meta.entry_ids.map(getEntryId);
		const failedIds = new Set(meta.bibliography_errors.map(({ itemID }) => itemID));
		const outputIndexes = entryIds.length === items.length ?
			entryIds.map((_, index) => index) :
			this.findOutputIndexes(entryIds, items.length);

		return entryIds.map((id, i) => {
			const index = outputIndexes[i];
			if (index === null || failedIds.has(id) || isEmptyItem(this.itemsStore[id])) {
				console.warn(`CiteprocJS bibliography has no printable entry for item ${id}`);
				return makeErrorEntry(this.itemsStore[id]?.title);
			}
			return items[index];
		});
	}

	// Matches each entry id to the index of its rendered entry, or `null` if citeproc-js left it out
	findOutputIndexes(entryIds, outputCount) {
		const tags = this.makeTaggedBibliography()[1].map(readEntryTag);
		if (tags.length !== outputCount) {
			throw new Error(`CiteprocJS tagged bibliography has ${tags.length} entries, expected ${outputCount}`);
		}
		const indexById = new Map(tags.map((id, index) => [id, index]));
		return entryIds.map(id => indexById.get(id) ?? null);
	}

	// Renders the bibliography as HTML, where citeproc-js appends the `embedBibliographyEntry`
	// output to each entry, so every entry is followed by a comment tag holding its item id
	makeTaggedBibliography() {
		const { mode } = this.driver.opt;
		this.driver.sys.embedBibliographyEntry = tagEntry;
		this.driver.setOutputFormat('html');
		try {
			return this.driver.makeBibliography();
		} finally {
			delete this.driver.sys.embedBibliographyEntry;
			this.driver.setOutputFormat(mode);
		}
	}
}

const getCSL = async (path) => {
	if ('CSL' in window) {
		return Promise.resolve(window.CSL);
	}

	return new Promise((resolve, reject) => {
		load(path, (err) => {
			if (err) {
				reject(err);
			} else {
				resolve(window.CSL);
			}
		});
	});
};

const getCiteprocRSLoader = async (path) => {
	// Loading citeproc-rs involves using dynamic module import (await import(...)) which will
	// trigger a syntax error while the code is being parsed in some older browsers even though zbib
	// would work perfectly fine in such browser with citeprocJS. For this reason we host this code
	// separately and load it here only in a scenario where citeproc-rs is to be used.
	if ('getCiteprocRS' in window) {
		return Promise.resolve(window.getCiteprocRS);
	}

	return new Promise((resolve, reject) => {
		load(path, { type: 'module' }, err => {
			if (err) {
				reject(err);
			} else {
				resolve(window.getCiteprocRS);
			}
		});
	});
}

CiteprocWrapper.new = async(style, {
	citeprocJSPath = '/static/js/citeproc.js',
	citeprocRSPath = '/static/js/citeproc-rs-loader.js',
	localesPath = '/static/locales/',
	DriverORCSL = null,
	format = 'html',
	formatOptions = { linkAnchors: true },
	lang = null,
	localeOverride = null,
	primaryDialects = {},
	skipErrorChecking = false,
	supportedLocales = ["en-US"],
	useCiteprocJS = null,
}) => {
	const userLocales = lang ? lang : window ? (window.navigator.languages || window.navigator.userLanguage || window.navigator.language) : null;
	lang = pickBestLocale(userLocales, supportedLocales, 'en-US', primaryDialects);
	useCiteprocJS = useCiteprocJS === null ? !isWasmSupported : useCiteprocJS;

	try {
		if (useCiteprocJS) {
			const CSL = DriverORCSL ?? await getCSL(citeprocJSPath);
			const retrieveLocale = retrieveLocaleSync.bind(null, localesPath);
			if (format === 'plain') {
				format = 'text';
			}
			return new CiteprocWrapper(true, CSL, { skipErrorChecking, style, format, lang, localeOverride, formatOptions, retrieveLocale });
		} else {
			if (!Driver) {
				if (DriverORCSL) {
					Driver = DriverORCSL;
				} else {
					const citeprocLoader = await getCiteprocRSLoader(citeprocRSPath);
					const { init, CreateDriver } = await citeprocLoader();
					Driver = CreateDriver;
					await init();
				}
			}
			const fetcher = new Fetcher(localesPath);
			const driver = new Driver({ localeOverride, format, formatOptions, style, fetcher });
			await driver.fetchLocales();
			return new CiteprocWrapper(false, driver, { skipErrorChecking, style, format, lang, localeOverride, formatOptions, Driver });
		}
	} catch (err) {
		console.error(err);
	}
}

CiteprocWrapper.metaCiteprocRStoJS = (bibliographyMeta, format = 'html') => ({
	bibstart: format === 'rtf' ? '{\\rtf ' + bibliographyMeta?.formatMeta?.markupPre : bibliographyMeta?.formatMeta?.markupPre,
	bibend: format === 'rtf' ? bibliographyMeta?.formatMeta?.markupPost + '}' : bibliographyMeta?.formatMeta?.markupPost,
	hangingindent: bibliographyMeta?.hangingIndent,
	maxoffset: bibliographyMeta?.maxOffset,
	entryspacing: bibliographyMeta?.entrySpacing,
	linespacing: bibliographyMeta?.lineSpacing,
	'second-field-align': bibliographyMeta?.secondFieldAlign
});

CiteprocWrapper.metaCiteprocJStoRS = (meta, format = 'html') => ({
	formatMeta: {
		markupPre: format === 'rtf' ? meta.bibstart.slice(6) : meta.bibstart,
		markupPost: format === 'rtf' ? meta.bibend.slice(0, -1) : meta.bibend,
	},
	hangingIndent: meta.hangingindent,
	maxOffset: meta.maxoffset,
	entrySpacing: meta.entryspacing,
	lineSpacing: meta.linespacing,
	secondFieldAlign: meta['second-field-align']
});

CiteprocWrapper.setLocaleCache = (lang, xml) => {
	localeCache[lang] = xml;
};

export { CiteprocWrapper, pickBestLocale }
