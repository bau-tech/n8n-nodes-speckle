import { SpeckleTool } from '../../../nodes/SpeckleTool/SpeckleTool.node';

type Call = { query: string; variables: any };

/** Fake n8n supply-data context; `respond` answers each GraphQL request. */
function makeContext(respond: (call: Call) => any, params: Record<string, any> = {}) {
	const calls: Call[] = [];
	const getCredentials = jest.fn(async () => ({ serverUrl: 'https://speckle.example', token: 't' }));
	const ctx: any = {
		getNode: () => ({ name: 'Speckle Tool', type: 'speckleTool', typeVersion: 1, position: [0, 0], parameters: {} }),
		getNodeParameter: (name: string, _i: number, fallback: any) => (name in params ? params[name] : fallback),
		getCredentials,
		helpers: {
			requestWithAuthentication: jest.fn(async (_cred: string, options: any) => {
				const call = { query: options.body.query, variables: options.body.variables };
				calls.push(call);
				return respond(call);
			}),
		},
	};
	return { ctx, calls, getCredentials };
}

const callTool = async (tool: any, args: any) => JSON.parse(await tool.func(args));
const supply = async (ctx: any) => (await new SpeckleTool().supplyData.call(ctx, 0)).response as any;

describe('Speckle Tool (agent-facing behaviour)', () => {
	it('exposes a structured tool listing operations with their parameters', async () => {
		const { ctx } = makeContext(() => ({ data: {} }));
		const tool = await supply(ctx);
		expect(tool.name).toBe('speckle');
		expect(tool.description).toContain('- quantity_takeoff(');
		expect(tool.description).toContain('- get_viewer_link(');
		expect(Object.keys(tool.schema.shape)).toEqual(expect.arrayContaining(['method', 'params', 'operations', 'input']));
	});

	it('hides write and delete operations by default but always offers help', async () => {
		const { ctx } = makeContext(() => ({ data: {} }));
		const tool = await supply(ctx);
		expect(tool.description).not.toContain('- create_model(');
		expect(tool.description).not.toContain('- delete_project(');
		expect(tool.description).toContain('- help(');
		const refused = await callTool(tool, { method: 'create_model', params: { projectId: 'p', name: 'x' } });
		expect(refused).toMatchObject({ ok: false, summary: expect.stringContaining('not allowed') });
	});

	it('accepts aliases and answers help without any network call', async () => {
		const { ctx, calls } = makeContext(() => ({ data: {} }));
		const tool = await supply(ctx);
		const help = await callTool(tool, { method: 'help', params: { operation: 'takeoff' } });
		expect(help.ok).toBe(true);
		expect(help.data.operations.quantity_takeoff).toContain('groupBy');
		expect(calls).toHaveLength(0);
	});

	it('creates one client per tool: credentials are read once across calls', async () => {
		const { ctx, getCredentials } = makeContext(() => ({ data: {} }));
		const tool = await supply(ctx);
		await callTool(tool, { method: 'help' });
		await callTool(tool, { method: 'help' });
		expect(getCredentials).toHaveBeenCalledTimes(1);
	});

	it('never guesses a project for a write', async () => {
		const { ctx, calls } = makeContext(() => ({ data: { activeUser: { projects: { items: [{ id: 'recent', name: 'Recent' }] } } } }), {
			allowWriteOperations: true,
		});
		const tool = await supply(ctx);
		const result = await callTool(tool, { method: 'create_model', params: { name: 'New' } });
		expect(result.ok).toBe(false);
		expect(calls.some((c) => c.query.includes('modelMutations'))).toBe(false);
		expect(calls.some((c) => c.query.includes('activeUser'))).toBe(false);
	});

	it('returns compact output without padding fields', async () => {
		const { ctx } = makeContext(() => ({ data: { serverInfo: { name: 'S', version: '3' } } }));
		const tool = await supply(ctx);
		const out = await tool.func({ method: 'server_info' });
		expect(out).not.toContain('\n');
		const parsed = JSON.parse(out);
		expect(parsed).not.toHaveProperty('nextActions');
		expect(parsed).not.toHaveProperty('alternatives');
		expect(parsed).not.toHaveProperty('context');
	});

	it('builds a viewer link from the credential server URL', async () => {
		const { ctx } = makeContext(() => ({ data: {} }));
		const tool = await supply(ctx);
		const out = await callTool(tool, { method: 'viewer_link', params: { projectId: 'project1234', modelId: 'model12345', versionId: 'version123' } });
		expect(out.data.url).toBe('https://speckle.example/projects/project1234/models/model12345@version123');
	});

	it('runs quantity_takeoff over the version elements', async () => {
		const respond = (call: Call) => {
			if (call.query.includes('version(id')) {
				return { data: { project: { version: { id: 'version999', referencedObject: 'root', sourceApplication: 'Revit' } } } };
			}
			if (call.query.includes('children(')) {
				return {
					data: {
						project: {
							object: {
								children: {
									totalCount: 2,
									cursor: null,
									objects: [
										{ data: { id: 'a', category: 'Walls', properties: { Area: 4 } } },
										{ data: { id: 'b', category: 'Walls', properties: { Area: 6 } } },
									],
								},
							},
						},
					},
				};
			}
			return { data: {} };
		};
		const { ctx } = makeContext(respond);
		const tool = await supply(ctx);
		const out = await callTool(tool, { method: 'quantity_takeoff', params: { projectId: 'project1234', versionId: 'version999', measures: ['area'] } });
		expect(out.ok).toBe(true);
		expect(out.data.groups[0]).toMatchObject({ group: 'Walls', count: 2, totals: { area: { sum: 10 } } });
		expect(out.data.partial).toBe(false);
	});

	describe('team, activity and comment management', () => {
		const PROJECT = 'project1234';

		it('summarizes the project team', async () => {
			const { ctx } = makeContext(() => ({
				data: {
					project: {
						id: PROJECT, name: 'Tower', role: 'stream:owner',
						team: [{ id: 'u1', role: 'stream:owner', user: { id: 'u1', name: 'Ada', company: 'ACME' } }, { id: 'u2', role: 'stream:reviewer', user: { id: 'u2', name: 'Bob', company: null } }],
						invitedTeam: [{ id: 'i1', title: 'carol@example.com', inviteId: 'inv1', user: null }],
					},
				},
			}));
			const tool = await supply(ctx);
			const out = await callTool(tool, { method: 'team', params: { projectId: PROJECT } });
			expect(out.data).toMatchObject({ project: 'Tower', memberCount: 2, members: [{ name: 'Ada', role: 'stream:owner' }, { name: 'Bob' }], pendingInvites: [{ invitee: 'carol@example.com' }] });
		});

		it('aggregates project activity and honours the day window', async () => {
			const now = Date.now();
			const iso = (daysAgo: number) => new Date(now - daysAgo * 86_400_000).toISOString();
			const { ctx } = makeContext(() => ({
				data: {
					project: {
						versions: {
							totalCount: 3,
							items: [
								{ id: 'v1', createdAt: iso(1), authorUser: { name: 'Ada' }, model: { name: 'Arch' }, message: 'walls' },
								{ id: 'v2', createdAt: iso(2), authorUser: { name: 'Ada' }, model: { name: 'Struct' } },
								{ id: 'v3', createdAt: iso(40), authorUser: { name: 'Bob' }, model: { name: 'Arch' } },
							],
						},
					},
				},
			}));
			const tool = await supply(ctx);
			const out = await callTool(tool, { method: 'project_activity', params: { projectId: PROJECT, days: 7 } });
			expect(out.data).toMatchObject({ totalVersions: 3, returned: 2, sinceDays: 7, byAuthor: [{ name: 'Ada', versions: 2 }] });
			expect(out.data.recent).toHaveLength(2);
		});

		it('only offers comment edit/resolve when writes are enabled', async () => {
			const { ctx } = makeContext(() => ({ data: {} }));
			const tool = await supply(ctx);
			expect(tool.description).not.toContain('- resolve_comment(');
			const refused = await callTool(tool, { method: 'resolve_comment', params: { projectId: PROJECT, commentId: 'issue1' } });
			expect(refused.ok).toBe(false);
		});

		it('resolves and edits comments through the Issues API when writes are enabled', async () => {
			const { ctx, calls } = makeContext((call) => ({
				data: { projectMutations: { issues: { updateIssue: { id: 'issue1', status: call.variables.status ?? 'open' } } } },
			}), { allowWriteOperations: true });
			const tool = await supply(ctx);

			const resolved = await callTool(tool, { method: 'resolve_comment', params: { projectId: PROJECT, commentId: 'issue1' } });
			expect(resolved.data).toMatchObject({ success: true, resolved: true, status: 'resolved' });
			expect(calls[0].variables).toMatchObject({ projectId: PROJECT, issueId: 'issue1', status: 'resolved' });

			const reopened = await callTool(tool, { method: 'resolve_comment', params: { projectId: PROJECT, commentId: 'issue1', resolved: false } });
			expect(reopened.data).toMatchObject({ resolved: false });
			expect(calls[1].variables.status).toBe('open');

			await callTool(tool, { method: 'edit_comment', params: { projectId: PROJECT, commentId: 'issue1', text: 'Fixed in v3' } });
			expect(calls[2].variables.description.content[0].content[0].text).toBe('Fixed in v3');
		});

		it('does not remember a project for comment writes', async () => {
			const { ctx, calls } = makeContext(() => ({ data: { project: { versions: { totalCount: 0, items: [] } } } }), { allowWriteOperations: true });
			const tool = await supply(ctx);
			await callTool(tool, { method: 'project_activity', params: { projectId: PROJECT } }); // a read remembers the project
			const result = await callTool(tool, { method: 'resolve_comment', params: { commentId: 'issue1' } });
			expect(result.ok).toBe(false);
			expect(calls.some((c) => c.query.includes('updateIssue'))).toBe(false);
		});
	});

	describe('analysis operations run on real element pages', () => {
		const PROJECT = 'project1234';
		const versionAnswer = (call: Call) => {
			if (call.query.includes('version(id')) {
				return { data: { project: { version: { id: call.variables.versionId, referencedObject: `root-${call.variables.versionId}`, sourceApplication: 'Revit', message: 'm', createdAt: '2026-01-01T00:00:00Z' } } } };
			}
			return undefined;
		};
		const page = (objects: any[]) => ({ data: { project: { object: { children: { totalCount: objects.length, cursor: null, objects: objects.map((data) => ({ data })) } } } } });
		const el = (id: string, extra: any = {}) => ({ id, applicationId: `a-${id}`, category: 'Walls', name: id, level: 'L1', properties: { Area: 10 }, ...extra });

		it('analyze_model_data returns insights, health and anomalies', async () => {
			const { ctx } = makeContext((call) => versionAnswer(call) ?? page([el('1'), el('2'), el('3', { properties: { Area: 0 } }), el('4'), el('5'), el('6')]));
			const tool = await supply(ctx);
			const out = await callTool(tool, { method: 'analyze_model_data', params: { projectId: PROJECT, versionId: 'version111' } });
			expect(out.ok).toBe(true);
			expect(out.data.elementsAnalyzed).toBe(6);
			expect(out.data.insights[0]).toMatch(/6 elements/);
			expect(out.data.anomalies[0]).toMatchObject({ type: 'zero_quantity' });
			expect(out.data.dataHealth.healthScore).toBeGreaterThan(0);
		});

		it('loads the model elements once for several analyses (cache)', async () => {
			const { ctx, calls } = makeContext((call) => versionAnswer(call) ?? page([el('1'), el('2')]));
			const tool = await supply(ctx);
			const args = { projectId: PROJECT, versionId: 'version111' };
			await callTool(tool, { method: 'quantity_takeoff', params: args });
			await callTool(tool, { method: 'model_qa', params: args });
			await callTool(tool, { method: 'detect_anomalies', params: args });
			expect(calls.filter((c) => c.query.includes('children(')).length).toBe(1);
		});

		it('detect_changes compares against the previous version', async () => {
			const respond = (call: Call) => {
				const v = versionAnswer(call);
				if (v) return v;
				if (call.query.includes('versions(limit')) {
					return { data: { project: { model: { versions: { items: [{ id: 'version222', referencedObject: 'root-version222' }, { id: 'version111', referencedObject: 'root-version111' }] } } } } };
				}
				return page(call.query.includes('children(') && JSON.stringify(call.variables).includes('root-version222') ? [el('1'), el('2'), el('9')] : [el('1'), el('2', { id: 'old2' })]);
			};
			const { ctx } = makeContext(respond);
			const tool = await supply(ctx);
			const out = await callTool(tool, { method: 'detect_changes', params: { projectId: PROJECT, versionId: 'version222', previousVersionId: 'version111' } });
			expect(out.data.totals).toMatchObject({ added: 1, modified: 1, removed: 0 });
		});
	});

	describe('agent self-correction and filtering', () => {
		it('lists close operation names when the method is wrong', async () => {
			const { ctx } = makeContext(() => ({ data: {} }));
			const tool = await supply(ctx);
			const out = await callTool(tool, { method: 'quantity_takeof', params: {} });
			expect(out.ok).toBe(false);
			expect(out.didYouMean).toContain('quantity_takeoff');
		});

		it('shows the expected parameters when a call fails', async () => {
			const { ctx } = makeContext(() => ({ data: {} }));
			const tool = await supply(ctx);
			const out = await callTool(tool, { method: 'get_viewer_link', params: {} });
			expect(out.ok).toBe(false);
			expect(out.usage).toBe('get_viewer_link(projectId, modelId?, versionId?)');
		});

		it('restricts quantity_takeoff to a category with typeFilter', async () => {
			const respond = (call: Call) => {
				if (call.query.includes('version(id')) return { data: { project: { version: { id: 'version999', referencedObject: 'root', sourceApplication: 'Revit' } } } };
				return { data: { project: { object: { children: { totalCount: 3, cursor: null, objects: [
					{ data: { id: 'a', category: 'Walls', properties: { Area: 4 } } },
					{ data: { id: 'b', category: 'Doors', properties: { Area: 2 } } },
					{ data: { id: 'c', category: 'Walls', properties: { Area: 6 } } },
				] } } } } };
			};
			const { ctx } = makeContext(respond);
			const tool = await supply(ctx);
			const out = await callTool(tool, { method: 'quantity_takeoff', params: { projectId: 'project1234', versionId: 'version999', typeFilter: 'walls', measures: ['area'] } });
			expect(out.data.filter).toEqual({ typeFilter: 'walls', matched: 2, of: 3 });
			expect(out.data.groups).toHaveLength(1);
			expect(out.data.groups[0].totals.area.sum).toBe(10);
		});
	});
});
