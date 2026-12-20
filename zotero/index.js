
import Utilities_Item from '../modules/zotero-utilities/utilities_item.js';
import Schema from '../modules/zotero-utilities/schema.js';
import CachedTypes from '../modules/zotero-utilities/cachedTypes.js';
import Utilities_Date from '../modules/zotero-utilities/date.js';
import Utilities from '../modules/zotero-utilities/utilities.js';
import dateFormats from '../modules/zotero-utilities/resource/dateFormats.json';

import { normalizeLocale } from '../utils/locale.js';
import { getTypeSchema } from './type-schema.js';

let Zotero = null;

const getZotero = () => {
	if (!Zotero) {
		throw new Error('Zotero shim is not configured. Call configureZoteroShim first.');
	}
	return Zotero;
}

const configureZoteroShim = (schema, intl) => {
	if (typeof schema === 'string') {
		schema = JSON.parse(schema);
	}
	const collatorOptions = { numeric: true, sensitivity: 'base' };
	let locale = normalizeLocale(intl.locale);
	let collator;
	try {
		collator = new Intl.Collator([locale], collatorOptions);
	} catch {
		locale = 'en-US';
		collator = new Intl.Collator([locale], collatorOptions);
	}

	Zotero = {
		debug: console.log,
		Date: Utilities_Date,
		Schema: { init: Schema.init },
		Utilities: {
			...Utilities,
			Item: Utilities_Item
		},
		...CachedTypes
	};

	window.Zotero = Zotero;

	Zotero.locale = locale;
	Zotero.getString = identifier => {
		switch (identifier) {
			case 'date.yesterday':
				return intl.formatMessage({ id: 'date.yesterday', defaultMessage: 'yesterday' });
			case 'date.today':
				return intl.formatMessage({ id: 'date.today', defaultMessage: 'today' });
			case 'date.tomorrow':
				return intl.formatMessage({ id: 'date.tomorrow', defaultMessage: 'tomorrow' });
			default:
				return identifier;
		}
	}
	Zotero.Schema.init(schema);
	Zotero.setTypeSchema(getTypeSchema(schema, locale));
	Zotero.Date.init(dateFormats);
	Zotero.localeCompare = collator.compare;
	return Zotero;
}

export { configureZoteroShim, getZotero };
