import { useEffect, useState } from 'react';
import CSL from 'citeproc';

import { CiteprocWrapper } from '../../cite/citeproc-wrapper';
import mlaStyle from './mla.xml';
import localeEnUS from './locales-en-us.xml';
import localeSrCyrlRS from './locales-sr-cyrl-rs.xml';
import localeSrLatnRS from './locales-sr-latn-rs.xml';

window.CSL = CSL;

// Pre-seed locale cache so citeproc-js doesn't need sync XHR
// (sync XHR interception via page.route() is unreliable in WebKit)
CiteprocWrapper.setLocaleCache('en-US', localeEnUS);
CiteprocWrapper.setLocaleCache('sr-Cyrl-RS', localeSrCyrlRS);
CiteprocWrapper.setLocaleCache('sr-Latn-RS', localeSrLatnRS);

const getBibliography = (wrapper, method) => {
	if (method === 'batchedUpdates') {
		const { entryIds, updatedEntries } = wrapper.batchedUpdates().bibliography;
		return entryIds.map(entryId => ({
			id: Array.isArray(entryId) ? entryId[0] : entryId,
			value: updatedEntries[entryId]
		}));
	}
	return wrapper.makeBibliography();
};

const DEFAULT_SUPPORTED_LOCALES = ['en-US'];
const NO_PRIMARY_DIALECTS = {};

export const CiteprocWrapperFixture = ({ style = mlaStyle, format = 'html', skipErrorChecking = false,
	items = [], mockBibliography = null, mockTaggedBibliography = null, method = 'makeBibliography',
	calls = 1, lang = null, supportedLocales = DEFAULT_SUPPORTED_LOCALES, primaryDialects = NO_PRIMARY_DIALECTS }) => {
	const [result, setResult] = useState(null);
	const [pickedLang, setPickedLang] = useState(null);
	const [error, setError] = useState(null);

	useEffect(() => {
		(async () => {
			try {
				const wrapper = await CiteprocWrapper.new(style, {
					DriverORCSL: CSL,
					skipErrorChecking,
					useCiteprocJS: true,
					format,
					lang,
					localesPath: '/locales/',
					primaryDialects,
					supportedLocales,
				});
				setPickedLang(wrapper.opts.lang);
				wrapper.insertReferences(items);
				if (mockBibliography) {
					wrapper.driver.makeBibliography = () => wrapper.driver.sys.embedBibliographyEntry ?
						(mockTaggedBibliography ?? mockBibliography) : mockBibliography;
				}
				let bib;
				for (let i = 0; i < calls; i++) {
					bib = getBibliography(wrapper, method);
				}
				setResult(bib);
			} catch (e) {
				setError(e.message);
			}
		})();
	}, [calls, format, items, lang, method, mockBibliography, mockTaggedBibliography, primaryDialects, skipErrorChecking, style, supportedLocales]);

	return (
		<div>
			{error !== null && <div data-testid="error">{error}</div>}
			{result !== null && <div data-testid="result" data-count={result.length} data-lang={pickedLang}>{JSON.stringify(result)}</div>}
			{error === null && result === null && <div data-testid="loading">Loading...</div>}
		</div>
	);
};
