import { SpeckleClient } from '../../../nodes/Speckle/api/client';

function makeClient(responses: Array<any | Error>) {
	const calls: string[] = [];
	const fns: any = {
		getNode: () => ({ name: 'Speckle' }),
		helpers: {
			requestWithAuthentication: jest.fn(async (_cred: string, opts: any) => {
				calls.push(opts.body.query);
				const next = responses.shift();
				if (next instanceof Error) throw next;
				return next;
			}),
		},
	};
	const client = new SpeckleClient(fns, { serverUrl: 'https://x.test', token: 't' } as any);
	return { client, calls };
}

const unsupported = { errors: [{ message: 'Cannot query field "issues" on type "ProjectMutations".' }] };

describe('makeGraphQLRequestWithFallback', () => {
	it('uses the current operation when supported', async () => {
		const { client, calls } = makeClient([{ data: { ok: 1 } }]);
		const r = await client.makeGraphQLRequestWithFallback('query NEW { a }', {}, 'query OLD { a }');
		expect(r).toEqual({ ok: 1 });
		expect(calls).toEqual(['query NEW { a }']);
	});

	it('falls back to the legacy operation on schema errors', async () => {
		const { client, calls } = makeClient([unsupported, { data: { legacy: true } }]);
		const r = await client.makeGraphQLRequestWithFallback('query NEW { a }', {}, 'query OLD { a }');
		expect(r).toEqual({ legacy: true });
		expect(calls).toEqual(['query NEW { a }', 'query OLD { a }']);
	});

	it('does not fall back on permission errors', async () => {
		const { client, calls } = makeClient([{ errors: [{ message: 'You do not have the required server role' }] }]);
		await expect(client.makeGraphQLRequestWithFallback('query NEW { a }', {}, 'query OLD { a }')).rejects.toThrow(/required server role/);
		expect(calls).toHaveLength(1);
	});
});
