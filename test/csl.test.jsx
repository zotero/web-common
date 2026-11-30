import { test, expect } from '@playwright/experimental-ct-react';

import { CslFixture } from './fixtures/csl-fixture';
import mlaStyle from './fixtures/mla.xml';

const STYLES_BASE_URL = '/styles/';

const dependentStyle = `<?xml version="1.0" encoding="utf-8"?>
<style xmlns="http://purl.org/net/xbiblio/csl" version="1.0" default-locale="pl-PL">
  <info>
    <title>MLA Handbook 9th edition (Polish)</title>
    <id>http://www.zotero.org/styles/modern-language-association-polish</id>
    <link href="http://www.zotero.org/styles/modern-language-association-polish" rel="self"/>
    <link href="http://www.zotero.org/styles/modern-language-association" rel="independent-parent"/>
    <category citation-format="author"/>
    <updated>2024-01-01T00:00:00+00:00</updated>
  </info>
</style>`;

const styles = {
	'modern-language-association': mlaStyle,
	'modern-language-association-polish': dependentStyle,
};

const getResult = async component => {
	const result = component.getByTestId('result');
	await expect(result).toBeVisible();
	return JSON.parse(await result.textContent());
};

test.beforeEach(async ({ page }) => {
	await page.route(`**${STYLES_BASE_URL}*`, route => {
		const name = new URL(route.request().url()).pathname.split('/').pop();
		return name in styles ?
			route.fulfill({ status: 200, contentType: 'application/vnd.citationstyles.style+xml', body: styles[name] }) :
			route.fulfill({ status: 404, body: 'Not found' });
	});
});

test('dependent style keeps its own name, title and locale, and takes rendering properties from its parent', async ({ mount }) => {
	const component = await mount(<CslFixture styleName="modern-language-association-polish" baseUrl={ STYLES_BASE_URL } />);
	const { styleName, hasParentStyleXml, styleProps } = await getResult(component);

	expect(styleName).toBe('modern-language-association-polish');
	expect(hasParentStyleXml).toBe(true);
	expect(styleProps).toMatchObject({
		citationStyleName: 'modern-language-association-polish',
		parentStyleName: 'modern-language-association',
		defaultLocale: 'pl-PL',
		title: 'MLA Handbook 9th edition (Polish)',
		titleShort: null,
		styleHasBibliography: true,
		isSortedStyle: true,
	});
});

test('independent style is parsed from its own XML', async ({ mount }) => {
	const component = await mount(<CslFixture styleName="modern-language-association" baseUrl={ STYLES_BASE_URL } />);
	const { styleName, hasParentStyleXml, styleProps } = await getResult(component);

	expect(styleName).toBe('modern-language-association');
	expect(hasParentStyleXml).toBe(false);
	expect(styleProps).toMatchObject({
		citationStyleName: 'modern-language-association',
		parentStyleName: null,
		title: 'MLA Handbook 9th edition (in-text citations)',
		titleShort: 'Modern Language Association (in-text citations)',
		styleHasBibliography: true,
	});
});
