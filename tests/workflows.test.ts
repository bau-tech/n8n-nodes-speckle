import * as fs from 'fs';
import * as path from 'path';
import { Speckle } from '../nodes/Speckle/Speckle.node';
import { SpeckleTrigger } from '../nodes/Speckle/SpeckleTrigger.node';

const dir = path.join(__dirname, '..', 'workflows', 'triggers');
const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));

const speckleProperties = new Speckle().description.properties;
const events = (new SpeckleTrigger().description.properties.find((p) => p.name === 'events')!.options as Array<{ value: string }>).map((o) => o.value);

// One body with every field the examples read, shaped like speckle-server's webhook call
const sample = (eventName: string) => ({
	payload: {
		streamId: 'p1',
		activityMessage: 'Something happened',
		stream: { name: 'Demo' },
		user: { name: 'Ada' },
		server: { canonicalUrl: 'https://speckle.example.com' },
		event: {
			event_name: eventName,
			data: {
				commit: { versionId: 'v1', modelId: 'm1', branchName: 'arc-main', message: '' },
				branch: { id: 'm1', name: 'test', description: '' },
				old: { name: 'old', message: 'old' },
				new: { name: 'new', message: 'new' },
				newBranchId: 'm2',
				sourceApplication: 'Revit',
			},
		},
	},
});

const strings = (value: unknown): string[] =>
	typeof value === 'string' ? [value] : value && typeof value === 'object' ? Object.values(value).flatMap(strings) : [];

describe('trigger example workflows', () => {
	it('ships at least ten', () => {
		expect(files.length).toBeGreaterThanOrEqual(10);
	});

	it.each(files)('%s is consistent with the nodes', (file) => {
		const workflow = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
		const names = workflow.nodes.map((n: any) => n.name);
		const triggers = workflow.nodes.filter((n: any) => n.type === 'n8n-nodes-speckle.speckleTrigger');

		expect(triggers).toHaveLength(1);
		for (const event of triggers[0].parameters.events) expect(events).toContain(event);

		for (const [from, { main }] of Object.entries<any>(workflow.connections)) {
			expect(names).toContain(from);
			for (const link of main.flat()) expect(names).toContain(link.node);
		}

		for (const node of workflow.nodes) {
			expect(node.credentials).toBeUndefined();
			if (node.type !== 'n8n-nodes-speckle.speckle') continue;
			const { resource, operation, ...rest } = node.parameters;
			for (const name of Object.keys(rest)) {
				const shown = speckleProperties.some((p) => {
					const show = p.displayOptions?.show;
					return p.name === name && (!show?.resource || show.resource.includes(resource)) && (!show?.operation || show.operation.includes(operation));
				});
				expect({ name, shown }).toEqual({ name, shown: true });
			}
		}
	});

	it.each(files)('%s has expressions that evaluate', (file) => {
		const workflow = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
		const trigger = workflow.nodes.find((n: any) => n.type === 'n8n-nodes-speckle.speckleTrigger');

		for (const event of trigger.parameters.events) {
			const $json = { ...sample(event), name: 'arc-main', totalChildrenCount: 3, sourceApplication: 'Revit' };
			const $ = () => ({ item: { json: sample(event) } });
			const $now = { toISO: () => '2026-01-01T00:00:00Z' };

			for (const node of workflow.nodes) {
				if (node.parameters.jsCode) {
					const result = new Function('$input', node.parameters.jsCode)({ first: () => ({ json: sample(event) }) });
					expect(result[0].json.changes.length).toBeGreaterThan(0);
					continue;
				}
				for (const text of strings(node.parameters).filter((s) => s.startsWith('='))) {
					for (const [, body] of text.matchAll(/\{\{(.*?)\}\}/g)) {
						expect(new Function('$json', '$', '$now', `return (${body})`)($json, $, $now)).not.toBeUndefined();
					}
				}
			}
		}
	});
});
