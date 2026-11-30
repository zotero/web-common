import { useEffect, useState } from 'react';

import { fetchAndParseIndependentStyle } from '../../cite/csl';

export const CslFixture = ({ styleName, baseUrl }) => {
	const [result, setResult] = useState(null);
	const [error, setError] = useState(null);

	useEffect(() => {
		(async () => {
			try {
				const { styleName: resolvedName, styleXml, parentStyleXml, styleProps } =
					await fetchAndParseIndependentStyle(styleName, baseUrl);
				setResult({ styleName: resolvedName, hasStyleXml: !!styleXml, hasParentStyleXml: !!parentStyleXml, styleProps });
			} catch (e) {
				setError(e.message);
			}
		})();
	}, [baseUrl, styleName]);

	return (
		<div>
			{error !== null && <div data-testid="error">{error}</div>}
			{result !== null && <div data-testid="result">{JSON.stringify(result)}</div>}
		</div>
	);
};
