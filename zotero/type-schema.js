// Builds the type data that zotero-utilities' cachedTypes.js works with (the same shape as its
// resource/zoteroTypeSchemaData.js) from a Zotero schema, so that item type, field and creator type
// lookups always match the schema in use. IDs are assigned in schema order and are only meaningful
// within the returned data.
const getTypeSchema = (schema, locale) => {
	const strings = schema.locales?.[locale] ?? schema.locales?.['en-US'] ?? {};
	const fieldIDs = new Map();
	const creatorTypeIDs = new Map();
	const baseMappedFields = new Set();
	const getID = (ids, name) => {
		if (!ids.has(name)) {
			ids.set(name, ids.size + 1);
		}
		return ids.get(name);
	};

	for (const { fields, creatorTypes } of schema.itemTypes) {
		for (const { field, baseField } of fields) {
			getID(fieldIDs, field);
			if (baseField) {
				getID(fieldIDs, baseField);
				baseMappedFields.add(field);
			}
		}
		for (const { creatorType } of creatorTypes) {
			getID(creatorTypeIDs, creatorType);
		}
	}

	const typeSchema = { itemTypes: {}, creatorTypes: {}, fields: {} };

	for (const [field, id] of fieldIDs) {
		typeSchema.fields[id] = [field, strings.fields?.[field] ?? field, !baseMappedFields.has(field)];
	}

	for (const [creatorType, id] of creatorTypeIDs) {
		typeSchema.creatorTypes[id] = [creatorType, strings.creatorTypes?.[creatorType] ?? creatorType];
	}

	schema.itemTypes.forEach(({ itemType, fields, creatorTypes }, index) => {
		const primaryFirst = [
			...creatorTypes.filter(({ primary }) => primary),
			...creatorTypes.filter(({ primary }) => !primary),
		];
		const baseFields = {};
		for (const { field, baseField } of fields) {
			if (baseField) {
				baseFields[fieldIDs.get(field)] = fieldIDs.get(baseField);
			}
		}
		typeSchema.itemTypes[index + 1] = [
			itemType,
			strings.itemTypes?.[itemType] ?? itemType,
			primaryFirst.map(({ creatorType }) => creatorTypeIDs.get(creatorType)),
			fields.map(({ field }) => fieldIDs.get(field)),
			baseFields,
		];
	});

	return typeSchema;
};

export { getTypeSchema };
