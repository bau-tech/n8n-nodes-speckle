import { buildViewerLink, changesByCategory, modelQa, quantityTakeoff, readMeasure } from '../../../nodes/SpeckleTool/helpers/ModelAnalytics';
import { OPERATION_SIGNATURES, describeOperations, isMutatingOperation, normalizeOperationName } from '../../../nodes/SpeckleTool/operations';
import { AVAILABLE_OPERATIONS } from '../../../nodes/SpeckleTool/SpeckleTool.node';

const wall = (id: string, extra: any = {}) => ({ id, applicationId: `app-${id}`, category: 'Walls', name: `Wall ${id}`, level: 'L1', properties: { Area: 10, Volume: 2 }, units: 'm', ...extra });

describe('readMeasure', () => {
	it('reads top-level, properties and parameters layouts', () => {
		expect(readMeasure({ area: 5 }, 'area')).toBe(5);
		expect(readMeasure({ properties: { Area: '7.5' } }, 'area')).toBe(7.5);
		expect(readMeasure({ parameters: { Volume: { name: 'Volume', value: 3 } } }, 'volume')).toBe(3);
		expect(readMeasure({ properties: { Qto: { Deep: { Length: 12 } } } }, 'length')).toBe(12);
	});
	it('prefers exact over net over gross and ignores non-numeric values', () => {
		expect(readMeasure({ properties: { GrossVolume: 9, NetVolume: 8 } }, 'volume')).toBe(8);
		expect(readMeasure({ properties: { GrossVolume: 9, Volume: 7, NetVolume: 8 } }, 'volume')).toBe(7);
		expect(readMeasure({ properties: { Area: 'n/a' } }, 'area')).toBeUndefined();
	});
});

describe('quantityTakeoff', () => {
	it('sums per group and reports coverage', () => {
		const result = quantityTakeoff(
			[wall('1'), wall('2'), { id: '3', category: 'Doors', name: 'D', properties: {} }],
			{ groupBy: 'category', measures: ['area'] },
		);
		const walls = result.groups.find((g) => g.group === 'Walls')!;
		expect(walls.count).toBe(2);
		expect(walls.totals.area).toEqual({ sum: 20, elementsWithValue: 2 });
		expect(result.coverage.area).toEqual({ withValue: 2, total: 3 });
		expect(result.notes.join(' ')).toMatch(/partial/);
		expect(result.modelUnits).toEqual(['m']);
	});
	it('groups by level with a fallback bucket', () => {
		const result = quantityTakeoff([wall('1'), wall('2', { level: { name: 'L2' } }), wall('3', { level: undefined, properties: {} })], { groupBy: 'level' });
		expect(result.groups.map((g) => g.group).sort()).toEqual(['L1', 'L2', 'No level']);
	});
	it('says so when nothing exposes the measure', () => {
		const result = quantityTakeoff([{ id: '1', category: 'Walls' }], { measures: ['volume'] });
		expect(result.notes[0]).toMatch(/No element exposes a "volume"/);
	});
});

describe('modelQa', () => {
	it('flags missing name/category/level/properties and duplicate applicationIds', () => {
		const result = modelQa([
			wall('1'),
			{ id: '2', applicationId: 'dup' },
			{ id: '3', applicationId: 'dup', name: 'x', category: 'Doors', properties: { a: 1 }, level: 'L1' },
		]);
		const count = (check: string) => result.checks.find((c) => c.check === check)!.count;
		expect(count('missing_name')).toBe(1);
		expect(count('missing_category')).toBe(1);
		expect(count('missing_level')).toBe(1);
		expect(count('no_properties')).toBe(1);
		expect(count('duplicate_application_id')).toBe(2);
		expect(result.elementsWithIssues).toBe(2);
		expect(result.healthScore).toBe(33);
	});
	it('skips the level check when no element has a level', () => {
		const result = modelQa([{ id: '1', name: 'a', category: 'Walls', properties: { a: 1 } }]);
		expect(result.checks.find((c) => c.check === 'missing_level')!.count).toBe(0);
		expect(result.notes[0]).toMatch(/level check was skipped/);
		expect(result.healthScore).toBe(100);
	});
});

describe('changesByCategory', () => {
	it('classifies added, removed and modified per category', () => {
		const before = [wall('a'), wall('b'), { id: 'd1', applicationId: 'door', category: 'Doors' }];
		const after = [
			wall('a'), // unchanged
			{ ...wall('b'), id: 'b2' }, // modified: same applicationId, new content hash
			wall('c'), // added
			// door removed
		];
		const result = changesByCategory(before, after);
		expect(result.totals).toEqual({ added: 1, removed: 1, modified: 1, unchanged: 1 });
		const walls = result.byCategory.find((r) => r.category === 'Walls')!;
		expect(walls).toMatchObject({ added: 1, modified: 1, removed: 0 });
		expect(result.byCategory.find((r) => r.category === 'Doors')).toMatchObject({ removed: 1 });
		expect(result.impact).toBe('high');
	});
	it('reports no impact for identical versions', () => {
		expect(changesByCategory([wall('a')], [wall('a')]).impact).toBe('none');
	});
});

describe('buildViewerLink', () => {
	it('builds project, model and version links', () => {
		expect(buildViewerLink('https://s.example/', 'p')).toBe('https://s.example/projects/p');
		expect(buildViewerLink('https://s.example', 'p', 'm')).toBe('https://s.example/projects/p/models/m');
		expect(buildViewerLink('https://s.example', 'p', 'm', 'v')).toBe('https://s.example/projects/p/models/m@v');
	});
});

describe('operations metadata', () => {
	it('resolves aliases', () => {
		expect(normalizeOperationName(' Find_Elements ')).toBe('find_elements_by_type');
		expect(normalizeOperationName('takeoff')).toBe('quantity_takeoff');
		expect(normalizeOperationName('list_projects')).toBe('list_projects');
	});
	it('classifies mutating operations', () => {
		expect(isMutatingOperation('create_model')).toBe(true);
		expect(isMutatingOperation('delete_version')).toBe(true);
		expect(isMutatingOperation('list_models')).toBe(false);
	});
	it('documents every operation offered in the node', () => {
		const missing = AVAILABLE_OPERATIONS.map((op) => op.value).filter((value) => !(value in OPERATION_SIGNATURES));
		expect(missing).toEqual([]);
	});
	it('describes a single operation or reports an unknown one', () => {
		expect(describeOperations([], 'takeoff')).toEqual({ quantity_takeoff: expect.stringContaining('quantity_takeoff(') });
		expect(describeOperations([], 'nope')).toHaveProperty('error');
	});
});

import { buildInsights, detectQuantityAnomalies } from '../../../nodes/SpeckleTool/helpers/ModelAnalytics';

describe('detectQuantityAnomalies', () => {
	const walls = (areas: number[]) => areas.map((area, i) => wall(String(i), { properties: { Area: area } }));

	it('flags zero quantities among positive ones', () => {
		const anomalies = detectQuantityAnomalies(walls([10, 11, 12, 10, 0]));
		expect(anomalies).toEqual([expect.objectContaining({ type: 'zero_quantity', severity: 'high', measure: 'area', count: 1, sampleElementIds: ['4'] })]);
	});
	it('flags values far outside the interquartile range', () => {
		const anomalies = detectQuantityAnomalies(walls([10, 11, 12, 10, 11, 12, 10, 11, 12, 500]));
		expect(anomalies).toEqual([expect.objectContaining({ type: 'outlier', measure: 'area', count: 1, sampleElementIds: ['9'] })]);
	});
	it('ignores small or uniform groups', () => {
		expect(detectQuantityAnomalies(walls([10, 500, 12]))).toEqual([]);
		expect(detectQuantityAnomalies(walls([10, 10, 10, 10, 10, 10, 10, 10, 10]))).toEqual([]);
	});
});

describe('buildInsights', () => {
	it('summarizes categories, health and recommendations', () => {
		const elements = [wall('1'), wall('2'), { id: '3', applicationId: 'x', category: 'Doors' }];
		const takeoff = quantityTakeoff(elements, { measures: ['area'] });
		const { insights, recommendations } = buildInsights(takeoff, modelQa(elements), []);
		expect(insights[0]).toMatch(/3 elements in 2 categories; largest: Walls \(67%\)/);
		expect(insights.join(' ')).toMatch(/Walls make up 100% of the total area/);
		expect(insights.join(' ')).toMatch(/health score/);
		expect(recommendations.length).toBeGreaterThan(0);
	});
	it('handles an empty version', () => {
		const { insights } = buildInsights(quantityTakeoff([]), modelQa([]), []);
		expect(insights).toEqual(['No BIM elements were found in this version.']);
	});
});

import { SpeckleDataAnalyzer } from '../../../nodes/SpeckleTool/helpers/SpeckleDataAnalyzer';

describe('next-step suggestions', () => {
	const analyzer = new SpeckleDataAnalyzer();
	it('suggests quantities and QA after exploring a model, never repeating what was done', () => {
		const suggestions = analyzer.generateSuggestions([{ method: 'summarize_model' }, { method: 'model_qa' }], { projectId: 'p', modelId: 'm' });
		const methods = suggestions.map((s) => s.suggestedAction.method);
		expect(methods).toContain('quantity_takeoff');
		expect(methods).not.toContain('model_qa');
		expect(suggestions[0].suggestedAction.params).toMatchObject({ projectId: 'p', modelId: 'm' });
	});
	it('returns at most three suggestions', () => {
		expect(analyzer.generateSuggestions([{ method: 'summarize_model' }, { method: 'list_versions' }, { method: 'find_elements_by_type' }], { modelId: 'm' }).length).toBeLessThanOrEqual(3);
	});
});

import { filterByCategory } from '../../../nodes/SpeckleTool/helpers/ModelAnalytics';
import { suggestOperations } from '../../../nodes/SpeckleTool/operations';

describe('filterByCategory', () => {
	const elements = [wall('1'), { id: '2', category: 'Doors' }, { id: '3', category: 'Structural Columns' }, { id: '4', properties: { ifcType: 'IfcWall' } }];
	it('matches plural and singular category words', () => {
		expect(filterByCategory(elements, 'walls').map((e) => e.id)).toEqual(['1', '4']);
		expect(filterByCategory(elements, 'Door').map((e) => e.id)).toEqual(['2']);
		expect(filterByCategory(elements, 'columns').map((e) => e.id)).toEqual(['3']);
	});
	it('returns everything for an empty filter', () => {
		expect(filterByCategory(elements, '  ')).toHaveLength(4);
	});
});

describe('suggestOperations', () => {
	const all = Object.keys(OPERATION_SIGNATURES);
	it('finds close names for typos and partial names', () => {
		expect(suggestOperations('quantity_takeof', all)[0]).toBe('quantity_takeoff');
		expect(suggestOperations('summarize', all)).toContain('summarize_model');
		expect(suggestOperations('list_project', all)).toContain('list_projects');
	});
	it('suggests nothing for unrelated input', () => {
		expect(suggestOperations('zzzzzzzzzzzz', all)).toEqual([]);
	});
});
