/**
 * Opt-in read-only smoke test against a real server.
 * Requires SPECKLE_URL (optional) and SPECKLE_TOKEN; skipped otherwise.
 * Run: SPECKLE_TOKEN=... npm run test:compat
 */
import { queries } from '../../nodes/Speckle/graphql/queries';

const url = (process.env.SPECKLE_URL || 'https://app.speckle.systems').replace(/\/$/, '');
const token = process.env.SPECKLE_TOKEN;
const run = token ? describe : describe.skip;

async function gql(query: string, variables: Record<string, unknown>) {
	const res = await fetch(`${url}/graphql`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
		body: JSON.stringify({ query, variables }),
	});
	return res.json() as Promise<any>;
}

run('Speckle live read-only smoke test', () => {
	it('lists projects and models', async () => {
		const p = await gql(queries.listProjects, { limit: 5 });
		expect(p.errors).toBeUndefined();
		const project = p.data.activeUser.projects.items[0];
		if (!project) return console.warn('[compat] no projects on this account');
		const m = await gql(queries.getModels, { projectId: project.id, limit: 5 });
		expect(m.errors).toBeUndefined();
		const g = await gql(queries.getProject, { projectId: project.id, modelLimit: 5 });
		expect(g.errors).toBeUndefined();
	}, 60000);
});
