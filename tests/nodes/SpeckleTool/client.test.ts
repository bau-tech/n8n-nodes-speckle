import { SpeckleToolClient } from '../../../nodes/SpeckleTool/api/toolClient';

type Call = { query: string; variables: any };

/** Fake n8n execution context whose authenticated request returns `respond(call)`. */
function makeClient(respond: (call: Call, index: number) => any) {
	const calls: Call[] = [];
	const ctx: any = {
		getNode: () => ({ name: 'Speckle Tool', type: 'speckleTool', typeVersion: 1, position: [0, 0], parameters: {} }),
		helpers: {
			requestWithAuthentication: jest.fn(async (credentialName: string, options: any) => {
				expect(credentialName).toBe('speckleApi');
				const call = { query: options.body.query, variables: options.body.variables };
				calls.push(call);
				return respond(call, calls.length - 1);
			}),
		},
	};
	const client = new SpeckleToolClient(ctx, { serverUrl: 'https://speckle.example/', token: 't' });
	return { client, calls, ctx };
}

describe('SpeckleToolClient uses the shared Speckle transport and current API', () => {
	it('authenticates through the shared speckleApi credential against /graphql', async () => {
		const { client, ctx } = makeClient(() => ({ data: { serverInfo: { name: 'x' } } }));
		await client.makeGraphQLRequest('query { serverInfo { name } }');
		const options = ctx.helpers.requestWithAuthentication.mock.calls[0][1];
		expect(options.url).toBe('https://speckle.example/graphql');
	});

	it('deletes a version by id within the project', async () => {
		const { client, calls } = makeClient(() => ({ data: { versionMutations: { delete: true } } }));
		await expect(client.deleteVersion('p1', 'm1', 'v1')).resolves.toBe(true);
		expect(calls[0].variables).toEqual({ projectId: 'p1', versionIds: ['v1'] });
		expect(calls[0].query).toContain('versionMutations');
	});

	it('updates and deletes models with the current input shape', async () => {
		const { client, calls } = makeClient((c) => ({
			data: c.query.includes('update') ? { modelMutations: { update: { id: 'm1' } } } : { modelMutations: { delete: true } },
		}));
		await client.updateModel('p1', 'm1', 'New name', 'desc');
		expect(calls[0].variables).toEqual({ projectId: 'p1', id: 'm1', name: 'New name', description: 'desc' });
		await client.deleteModel('p1', 'm1');
		expect(calls[1].variables).toEqual({ projectId: 'p1', id: 'm1' });
	});

	it('lists comments through the Issues API', async () => {
		const { client, calls } = makeClient(() => ({ data: { project: { issues: { items: [{ id: 'i1' }] } } } }));
		await expect(client.getProjectComments('p1', 5)).resolves.toEqual([{ id: 'i1' }]);
		expect(calls[0].query).toContain('issues(input');
	});

	it('creates and replies to comments through the Issues API', async () => {
		const { client, calls } = makeClient((c) => ({
			data: c.query.includes('createReply')
				? { projectMutations: { issues: { createReply: { id: 'r1' } } } }
				: { projectMutations: { issues: { createIssue: { id: 'i1' } } } },
		}));
		await expect(client.createComment({ projectId: 'p1', text: 'Hello\nworld', resourceIdString: 'm1' })).resolves.toEqual({ id: 'i1' });
		expect(calls[0].variables).toMatchObject({ projectId: 'p1', title: 'Hello', resourceIdString: 'm1' });
		expect(calls[0].variables.description.type).toBe('doc');

		await expect(client.replyToComment({ projectId: 'p1', commentId: 'i1', text: 'thanks' })).resolves.toEqual({ id: 'r1' });
		expect(calls[1].variables).toMatchObject({ projectId: 'p1', issueId: 'i1' });
	});

	it('falls back to legacy comments on servers without the Issues API', async () => {
		const { client, calls } = makeClient((_c, index) =>
			index === 0
				? { errors: [{ message: 'Cannot query field "issues" on type "Project".' }] }
				: { data: { project: { issues: { items: [{ id: 'legacy' }] } } } },
		);
		await expect(client.getProjectComments('p1', 5)).resolves.toEqual([{ id: 'legacy' }]);
		expect(calls[1].query).toContain('commentThreads');
	});

	it('rejects incomplete comment input with a clear message', async () => {
		const { client } = makeClient(() => ({ data: {} }));
		await expect(client.createComment({ projectId: 'p1' })).rejects.toThrow(/create_comment requires/);
		await expect(client.replyToComment({ projectId: 'p1', text: 'x' })).rejects.toThrow(/reply_comment requires/);
	});
});
