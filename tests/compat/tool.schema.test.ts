/**
 * Compatibility check of every GraphQL document the Speckle Tool node can send,
 * validated against a live server's schema (introspection needs no token).
 * Set SPECKLE_URL for a self-hosted server; skipped (with a warning) when unreachable.
 * Run: npm run test:compat
 */
import { buildClientSchema, getIntrospectionQuery, getNamedType, GraphQLSchema, parse, TypeInfo, validate, visit, visitWithTypeInfo } from 'graphql';
import { queries as toolQueries, mutations as toolMutations } from '../../nodes/SpeckleTool/graphql/toolQueries';
import { QueryTemplateSystem } from '../../nodes/SpeckleTool/helpers/QueryTemplateSystem';
import { WorkspaceManager } from '../../nodes/SpeckleTool/helpers/WorkspaceManager';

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
		else console.warn(`[compat] introspection refused by ${url}`);
	} catch (e) {
		console.warn(`[compat] cannot reach ${url}: ${(e as Error).message}`);
	}
}, 60000);

/** Runs every WorkspaceManager method with a recorder instead of a network, collecting the documents it builds. */
async function recordWorkspaceDocuments(): Promise<[string, string][]> {
	const recorded: [string, string][] = [];
	let current = '';
	const manager = new WorkspaceManager(async (query: string) => {
		recorded.push([`${current}`, query]);
		throw new Error('recorded');
	});
	const calls: Record<string, () => Promise<unknown>> = {
		listWorkspaces: () => manager.listWorkspaces(),
		'getWorkspace(with projects)': () => manager.getWorkspace('w', { includeProjects: true }),
		'getWorkspace(no projects)': () => manager.getWorkspace('w', { includeProjects: false }),
		createWorkspace: () => manager.createWorkspace({ name: 'n' }),
		updateWorkspace: () => manager.updateWorkspace('w', { name: 'n' }),
		deleteWorkspace: () => manager.deleteWorkspace('w'),
		listTeamMembers: () => manager.listTeamMembers('w'),
		inviteToWorkspace: () => manager.inviteToWorkspace('w', [{ email: 'a@b.c', role: 'workspace:member' }]),
		updateTeamMemberRole: () => manager.updateTeamMemberRole('w', 'u', 'workspace:member'),
		removeTeamMember: () => manager.removeTeamMember('w', 'u'),
		leaveWorkspace: () => manager.leaveWorkspace('w'),
		listWorkspaceProjects: () => manager.listWorkspaceProjects('w'),
		moveProject: () => manager.moveProject('p', 'w'),
		getWorkspaceUsage: () => manager.getWorkspaceUsage('w'),
		getWorkspaceActivity: () => manager.getWorkspaceActivity('w'),
		getUserWorkspacesOverview: () => manager.getUserWorkspacesOverview(),
		searchAcrossWorkspaces: () => manager.searchAcrossWorkspaces('x'),
	};
	for (const [name, call] of Object.entries(calls)) {
		current = `WorkspaceManager.${name}`;
		await call().catch(() => undefined);
	}
	return recorded;
}

describe(`Speckle Tool GraphQL compatibility (${url})`, () => {
	const documents: [string, string][] = [
		...Object.entries(toolQueries).map(([n, d]) => [`toolQueries.${n}`, d] as [string, string]),
		...Object.entries(toolMutations).map(([n, d]) => [`toolMutations.${n}`, d] as [string, string]),
		...Object.entries((new QueryTemplateSystem(async () => ({})) as any).templates as Record<string, { query: string }>)
			.map(([n, t]) => [`template.${n}`, t.query] as [string, string]),
	];

	it.each(documents)('%s is valid against the live schema', (name, doc) => {
		if (!schema) return;
		expect(validate(schema, parse(doc)).map((e) => `${name}: ${e.message}`)).toEqual([]);
	});

	it('every WorkspaceManager document is valid against the live schema', async () => {
		const recorded = await recordWorkspaceDocuments();
		expect(recorded.length).toBeGreaterThan(10);
		if (!schema) return;
		const errors = recorded.flatMap(([name, doc]) => validate(schema!, parse(doc)).map((e) => `${name}: ${e.message}`));
		expect(errors).toEqual([]);
	});

	it('reports deprecated fields in use (warning only)', () => {
		if (!schema) return;
		const used: string[] = [];
		for (const [name, doc] of documents) {
			const typeInfo = new TypeInfo(schema);
			visit(parse(doc), visitWithTypeInfo(typeInfo, {
				Field() {
					const def = typeInfo.getFieldDef();
					if (def?.deprecationReason != null) {
						used.push(`${name}: ${getNamedType(typeInfo.getParentType())?.name}.${def.name} - ${def.deprecationReason}`);
					}
				},
			}));
		}
		if (used.length) console.warn(`[compat] deprecated fields in use by the tool:\n${used.join('\n')}`);
	});
});
