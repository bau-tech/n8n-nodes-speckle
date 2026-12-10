/**
 * Compatibility check against a live Speckle server's GraphQL schema.
 * Introspection needs no token. Set SPECKLE_URL for a self-hosted server.
 * Skipped (with a warning) when the server is unreachable.
 * Run: npm run test:compat
 */
import { buildClientSchema, getIntrospectionQuery, GraphQLSchema, parse, validate, TypeInfo, visit, visitWithTypeInfo, getNamedType } from 'graphql';
import { queries } from '../../nodes/Speckle/graphql/queries';
import { mutations } from '../../nodes/Speckle/graphql/mutations';

const url = (process.env.SPECKLE_URL || 'https://app.speckle.systems').replace(/\/$/, '');

let schema: GraphQLSchema | undefined;

beforeAll(async () => {
	try {
		const res = await fetch(`${url}/graphql`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ query: getIntrospectionQuery() }),
		});
		const json: any = await res.json();
		if (json?.data) schema = buildClientSchema(json.data);
		else console.warn(`[compat] introspection refused by ${url}: ${JSON.stringify(json?.errors?.[0]?.message)}`);
	} catch (e) {
		console.warn(`[compat] cannot reach ${url}: ${(e as Error).message}`);
	}
}, 60000);

const all = [...Object.entries(queries), ...Object.entries(mutations)] as [string, string][];

describe(`Speckle GraphQL compatibility (${url})`, () => {
	it.each(all)('%s is valid against the live schema', (name, doc) => {
		if (!schema) return;
		const errors = validate(schema, parse(doc));
		expect(errors.map((e) => `${name}: ${e.message}`)).toEqual([]);
	});

	it('reports deprecated fields in use (warning only)', () => {
		if (!schema) return;
		const used: string[] = [];
		for (const [name, doc] of all) {
			const typeInfo = new TypeInfo(schema);
			visit(parse(doc), visitWithTypeInfo(typeInfo, {
				Field() {
					const def = typeInfo.getFieldDef();
					const parent = typeInfo.getParentType();
					if (def?.deprecationReason !== undefined && def.deprecationReason !== null) {
						used.push(`${name}: ${getNamedType(parent)?.name}.${def.name} - ${def.deprecationReason}`);
					}
				},
			}));
		}
		if (used.length) console.warn(`[compat] deprecated fields in use:\n${used.join('\n')}`);
	});
});
