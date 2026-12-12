/**
 * Pure analysis helpers for the Speckle Tool node: quantity take-off, model QA and
 * version change summaries over a flat list of BIM elements (no network access).
 */
import { normalizeElementCategory } from '../../Speckle/metadataExtractor';

export type Measure = 'area' | 'volume' | 'length';
export type GroupBy = 'category' | 'level' | 'family' | 'type';

const MAX_NODES_PER_ELEMENT = 300;
const MAX_DEPTH = 5;
const SAMPLE_SIZE = 5;

const round = (value: number, digits = 3): number => {
    const factor = 10 ** digits;
    return Math.round(value * factor) / factor;
};

const asNumber = (value: unknown): number | undefined => {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value);
    if (value && typeof value === 'object' && 'value' in (value as Record<string, unknown>)) {
        return asNumber((value as Record<string, unknown>).value);
    }
    return undefined;
};

const asLabel = (value: unknown): string | undefined => {
    if (value == null) return undefined;
    if (typeof value === 'string') return value.trim() || undefined;
    if (typeof value === 'number') return String(value);
    if (typeof value === 'object') {
        const record = value as Record<string, unknown>;
        return asLabel(record.name) ?? asLabel(record.value);
    }
    return undefined;
};

/**
 * Finds a quantity on an element. Prefers an exact key (Area), then Net*, then Gross* variants,
 * searching top-level fields, `properties` and `parameters` (Revit, IFC and Tekla layouts).
 */
export function readMeasure(element: any, measure: Measure): number | undefined {
    const direct = asNumber(element?.[measure]) ?? asNumber(element?.[measure[0].toUpperCase() + measure.slice(1)]);
    if (direct !== undefined) return direct;

    let exact: number | undefined;
    let net: number | undefined;
    let gross: number | undefined;
    let visited = 0;

    const visit = (node: unknown, depth: number) => {
        if (!node || typeof node !== 'object' || depth > MAX_DEPTH || visited >= MAX_NODES_PER_ELEMENT) return;
        for (const [key, child] of Object.entries(node as Record<string, unknown>)) {
            if (++visited > MAX_NODES_PER_ELEMENT) return;
            const lower = key.toLowerCase();
            if (lower === measure) exact = exact ?? asNumber(child);
            else if (lower.endsWith(measure)) {
                if (lower.startsWith('net')) net = net ?? asNumber(child);
                else if (lower.startsWith('gross')) gross = gross ?? asNumber(child);
            }
            if (child && typeof child === 'object') visit(child, depth + 1);
        }
    };

    visit(element?.properties, 0);
    visit(element?.parameters, 0);
    return exact ?? net ?? gross;
}

const readName = (element: any): string | undefined =>
    asLabel(element?.name) ?? asLabel(element?.properties?.name) ?? asLabel(element?.properties?.Name) ?? asLabel(element?.parameters?.Name);

const readLevel = (element: any): string | undefined =>
    asLabel(element?.level) ?? asLabel(element?.properties?.level) ?? asLabel(element?.properties?.Level)
    ?? asLabel(element?.parameters?.Level) ?? asLabel(element?.parameters?.['Base Constraint']);

const readFamily = (element: any): string | undefined => asLabel(element?.family) ?? asLabel(element?.properties?.family);
const readType = (element: any): string | undefined => asLabel(element?.type) ?? asLabel(element?.properties?.type);

const hasRawClassification = (element: any): boolean =>
    [element?.category, element?.properties?.category, element?.properties?.ifcType, element?.family, element?.type, element?.profile]
        .some((value) => asLabel(value) !== undefined);

export function groupKey(element: any, groupBy: GroupBy, sourceApplication?: string): string {
    switch (groupBy) {
        case 'level':
            return readLevel(element) ?? 'No level';
        case 'family':
            return readFamily(element) ?? 'No family';
        case 'type':
            return readType(element) ?? 'No type';
        default:
            return normalizeElementCategory(element, sourceApplication);
    }
}

export interface TakeoffGroup {
    group: string;
    count: number;
    totals: Partial<Record<Measure, { sum: number; elementsWithValue: number }>>;
}

export interface TakeoffResult {
    groupBy: GroupBy;
    measures: Measure[];
    totalElements: number;
    groups: TakeoffGroup[];
    coverage: Partial<Record<Measure, { withValue: number; total: number }>>;
    modelUnits: string[];
    notes: string[];
}

export function quantityTakeoff(
    elements: any[],
    options: { groupBy?: GroupBy; measures?: Measure[]; sourceApplication?: string } = {},
): TakeoffResult {
    const groupBy = options.groupBy ?? 'category';
    const measures: Measure[] = options.measures?.length ? options.measures : ['area', 'volume', 'length'];
    const groups = new Map<string, TakeoffGroup>();
    const coverage: TakeoffResult['coverage'] = {};
    const units = new Set<string>();

    for (const measure of measures) coverage[measure] = { withValue: 0, total: elements.length };

    for (const element of elements) {
        const key = groupKey(element, groupBy, options.sourceApplication);
        let group = groups.get(key);
        if (!group) {
            group = { group: key, count: 0, totals: {} };
            groups.set(key, group);
        }
        group.count++;

        const unit = asLabel(element?.units);
        if (unit) units.add(unit);

        for (const measure of measures) {
            const value = readMeasure(element, measure);
            if (value === undefined) continue;
            const total = (group.totals[measure] ??= { sum: 0, elementsWithValue: 0 });
            total.sum += value;
            total.elementsWithValue++;
            coverage[measure]!.withValue++;
        }
    }

    const sorted = [...groups.values()]
        .map((g) => ({
            ...g,
            totals: Object.fromEntries(
                Object.entries(g.totals).map(([m, t]) => [m, { sum: round(t!.sum), elementsWithValue: t!.elementsWithValue }]),
            ) as TakeoffGroup['totals'],
        }))
        .sort((a, b) => b.count - a.count);

    const notes: string[] = [];
    for (const measure of measures) {
        const c = coverage[measure]!;
        if (c.withValue === 0) notes.push(`No element exposes a "${measure}" value; connectors may not publish it.`);
        else if (c.withValue < c.total) notes.push(`${measure}: ${c.withValue} of ${c.total} elements have a value, so totals are partial.`);
    }
    notes.push('Totals are in the model\'s own units (area = units², volume = units³).');

    return { groupBy, measures, totalElements: elements.length, groups: sorted, coverage, modelUnits: [...units], notes };
}

export interface QaCheck {
    check: string;
    description: string;
    count: number;
    percentage: number;
    sampleElementIds: string[];
}

export interface QaResult {
    totalElements: number;
    elementsWithIssues: number;
    healthScore: number;
    checks: QaCheck[];
    notes: string[];
}

export function modelQa(elements: any[]): QaResult {
    const total = elements.length;
    const issues: Record<string, string[]> = {
        missing_name: [],
        missing_category: [],
        missing_level: [],
        no_properties: [],
        duplicate_application_id: [],
    };
    const flagged = new Set<string>();
    const notes: string[] = [];

    const anyLevel = elements.some((el) => readLevel(el) !== undefined);
    if (!anyLevel) notes.push('No element has level information, so the level check was skipped.');

    const byApplicationId = new Map<string, Set<string>>();
    elements.forEach((el, index) => {
        const id = String(el?.id ?? `#${index}`);
        const flag = (check: string) => {
            issues[check].push(id);
            flagged.add(id);
        };

        if (!readName(el)) flag('missing_name');
        if (!hasRawClassification(el)) flag('missing_category');
        if (anyLevel && !readLevel(el)) flag('missing_level');

        const properties = el?.properties;
        const hasProperties = properties && typeof properties === 'object' && Object.keys(properties).length > 0;
        const hasParameters = el?.parameters && typeof el.parameters === 'object' && Object.keys(el.parameters).length > 0;
        if (!hasProperties && !hasParameters) flag('no_properties');

        if (el?.applicationId) {
            const ids = byApplicationId.get(el.applicationId) ?? new Set<string>();
            ids.add(id);
            byApplicationId.set(el.applicationId, ids);
        }
    });

    for (const ids of byApplicationId.values()) {
        if (ids.size > 1) for (const id of ids) {
            issues.duplicate_application_id.push(id);
            flagged.add(id);
        }
    }

    const descriptions: Record<string, string> = {
        missing_name: 'Elements without a name',
        missing_category: 'Elements with no category, family, type or IFC class',
        missing_level: 'Elements without a level while other elements have one',
        no_properties: 'Elements with no properties or parameters at all',
        duplicate_application_id: 'Different objects sharing the same applicationId',
    };

    const checks: QaCheck[] = Object.entries(issues).map(([check, ids]) => ({
        check,
        description: descriptions[check],
        count: ids.length,
        percentage: total ? round((ids.length / total) * 100, 1) : 0,
        sampleElementIds: ids.slice(0, SAMPLE_SIZE),
    }));

    return {
        totalElements: total,
        elementsWithIssues: flagged.size,
        healthScore: total ? Math.round(100 * (1 - flagged.size / total)) : 100,
        checks,
        notes,
    };
}

export interface CategoryChange {
    category: string;
    added: number;
    removed: number;
    modified: number;
}

export interface ChangesResult {
    totals: { added: number; removed: number; modified: number; unchanged: number };
    byCategory: CategoryChange[];
    impact: 'none' | 'low' | 'medium' | 'high';
    notes: string[];
}

const elementKey = (el: any): string | undefined => el?.applicationId || el?.id;

/**
 * Compares two element lists. Speckle object ids are content hashes, so an element whose
 * stable key (applicationId, else id) exists in both lists but with a different id was modified.
 */
export function changesByCategory(previous: any[], current: any[], sourceApplication?: string): ChangesResult {
    const prevByKey = new Map<string, any>();
    for (const el of previous) {
        const key = elementKey(el);
        if (key) prevByKey.set(key, el);
    }

    const rows = new Map<string, CategoryChange>();
    const row = (category: string) => {
        let r = rows.get(category);
        if (!r) {
            r = { category, added: 0, removed: 0, modified: 0 };
            rows.set(category, r);
        }
        return r;
    };

    let unchanged = 0;
    const seen = new Set<string>();
    for (const el of current) {
        const key = elementKey(el);
        if (!key) continue;
        seen.add(key);
        const before = prevByKey.get(key);
        const category = normalizeElementCategory(el, sourceApplication);
        if (!before) row(category).added++;
        else if (before.id !== el.id) row(category).modified++;
        else unchanged++;
    }
    for (const [key, el] of prevByKey) {
        if (!seen.has(key)) row(normalizeElementCategory(el, sourceApplication)).removed++;
    }

    const byCategory = [...rows.values()]
        .filter((r) => r.added + r.removed + r.modified > 0)
        .sort((a, b) => b.added + b.removed + b.modified - (a.added + a.removed + a.modified));
    const totals = byCategory.reduce(
        (acc, r) => ({ ...acc, added: acc.added + r.added, removed: acc.removed + r.removed, modified: acc.modified + r.modified }),
        { added: 0, removed: 0, modified: 0, unchanged },
    );

    const changed = totals.added + totals.removed + totals.modified;
    const base = Math.max(current.length, previous.length, 1);
    const ratio = changed / base;
    const impact = changed === 0 ? 'none' : ratio < 0.05 ? 'low' : ratio < 0.25 ? 'medium' : 'high';

    return {
        totals,
        byCategory,
        impact,
        notes: ['Elements without an applicationId are matched by object id, so edits to them appear as one removed and one added.'],
    };
}

/** Speckle web app link for a project, model or specific version. */
export function buildViewerLink(serverUrl: string, projectId: string, modelId?: string, versionId?: string): string {
    const base = serverUrl.replace(/\/+$/, '');
    if (!modelId) return `${base}/projects/${projectId}`;
    return `${base}/projects/${projectId}/models/${modelId}${versionId ? `@${versionId}` : ''}`;
}

export interface Anomaly {
    type: 'zero_quantity' | 'outlier';
    severity: 'low' | 'medium' | 'high';
    category: string;
    measure: Measure;
    description: string;
    count: number;
    sampleElementIds: string[];
}

const percentile = (sorted: number[], p: number): number => {
    const index = (sorted.length - 1) * p;
    const lower = Math.floor(index);
    const upper = Math.ceil(index);
    return sorted[lower] + (sorted[upper] - sorted[lower]) * (index - lower);
};

/**
 * Per-category quantity anomalies: zero/negative values among otherwise positive ones, and
 * values far outside the interquartile range (3 x IQR fences, at least 8 samples).
 */
export function detectQuantityAnomalies(elements: any[], sourceApplication?: string): Anomaly[] {
    const samples = new Map<string, Record<Measure, Array<{ id: string; value: number }>>>();
    elements.forEach((el, index) => {
        const category = normalizeElementCategory(el, sourceApplication);
        const bucket = samples.get(category) ?? { area: [], volume: [], length: [] };
        samples.set(category, bucket);
        for (const measure of ['area', 'volume', 'length'] as Measure[]) {
            const value = readMeasure(el, measure);
            if (value !== undefined) bucket[measure].push({ id: String(el?.id ?? `#${index}`), value });
        }
    });

    const anomalies: Anomaly[] = [];
    for (const [category, bucket] of samples) {
        for (const measure of ['area', 'volume', 'length'] as Measure[]) {
            const values = bucket[measure];
            if (values.length < 5) continue;

            const nonPositive = values.filter((v) => v.value <= 0);
            if (nonPositive.length > 0 && nonPositive.length < values.length) {
                anomalies.push({
                    type: 'zero_quantity',
                    severity: 'high',
                    category,
                    measure,
                    description: `${nonPositive.length} of ${values.length} ${category} have a zero or negative ${measure}`,
                    count: nonPositive.length,
                    sampleElementIds: nonPositive.slice(0, SAMPLE_SIZE).map((v) => v.id),
                });
            }

            const positive = values.filter((v) => v.value > 0);
            if (positive.length < 8) continue;
            const sorted = positive.map((v) => v.value).sort((a, b) => a - b);
            const q1 = percentile(sorted, 0.25);
            const q3 = percentile(sorted, 0.75);
            const iqr = q3 - q1;
            if (iqr === 0) continue;
            const low = q1 - 3 * iqr;
            const high = q3 + 3 * iqr;
            const outliers = positive.filter((v) => v.value < low || v.value > high);
            if (outliers.length > 0) {
                anomalies.push({
                    type: 'outlier',
                    severity: outliers.length / positive.length < 0.02 ? 'medium' : 'low',
                    category,
                    measure,
                    description: `${outliers.length} of ${positive.length} ${category} have an unusual ${measure} (typical ${round(q1)} to ${round(q3)})`,
                    count: outliers.length,
                    sampleElementIds: outliers.slice(0, SAMPLE_SIZE).map((v) => v.id),
                });
            }
        }
    }

    const rank = { high: 0, medium: 1, low: 2 };
    return anomalies.sort((a, b) => rank[a.severity] - rank[b.severity] || b.count - a.count);
}

/** Plain-language findings and follow-ups derived from take-off, QA and anomaly results. */
export function buildInsights(takeoff: TakeoffResult, qa: QaResult, anomalies: Anomaly[]): { insights: string[]; recommendations: string[] } {
    const insights: string[] = [];
    const recommendations: string[] = [];
    const total = takeoff.totalElements;

    if (total === 0) {
        return { insights: ['No BIM elements were found in this version.'], recommendations: ['Check that the model was published with its elements, not only geometry.'] };
    }

    const top = takeoff.groups.slice(0, 3).map((g) => `${g.group} (${Math.round((g.count / total) * 100)}%)`);
    insights.push(`${total} elements in ${takeoff.groups.length} categories; largest: ${top.join(', ')}.`);

    for (const measure of ['area', 'volume'] as Measure[]) {
        const withMeasure = takeoff.groups.filter((g) => (g.totals[measure]?.sum ?? 0) > 0);
        const sum = withMeasure.reduce((acc, g) => acc + (g.totals[measure]?.sum ?? 0), 0);
        if (sum > 0) {
            const biggest = [...withMeasure].sort((a, b) => (b.totals[measure]!.sum) - (a.totals[measure]!.sum))[0];
            insights.push(`${biggest.group} make up ${Math.round((biggest.totals[measure]!.sum / sum) * 100)}% of the total ${measure}.`);
        }
    }

    insights.push(`Data health score is ${qa.healthScore}/100 (${qa.elementsWithIssues} of ${total} elements have at least one issue).`);

    const worst = [...qa.checks].filter((c) => c.count > 0).sort((a, b) => b.count - a.count)[0];
    if (worst) {
        insights.push(`Most common issue: ${worst.description.toLowerCase()} (${worst.count}, ${worst.percentage}%).`);
        if (worst.percentage >= 5) recommendations.push(`Fix "${worst.check}" first: it affects ${worst.percentage}% of elements.`);
    }
    if (qa.checks.find((c) => c.check === 'duplicate_application_id')?.count) {
        recommendations.push('Resolve duplicate applicationIds before relying on version comparisons, which match elements by that id.');
    }
    for (const measure of takeoff.measures) {
        const c = takeoff.coverage[measure];
        if (c && c.withValue > 0 && c.withValue / c.total < 0.5) {
            recommendations.push(`Only ${c.withValue} of ${c.total} elements have a ${measure}; check the connector's export settings before using ${measure} totals.`);
        }
    }
    if (anomalies.length > 0) {
        insights.push(`${anomalies.length} quantity anomalies found, e.g. ${anomalies[0].description}.`);
        recommendations.push('Review the flagged elements in the viewer; zero quantities usually mean unplaced or broken elements.');
    } else {
        insights.push('No quantity anomalies detected.');
    }

    return { insights, recommendations };
}

/**
 * Keeps elements whose category matches a free-text filter such as "walls" or "Structural Columns".
 * Matches the normalized category (Walls, Floors, ...) and the raw category/family/type text.
 */
export function filterByCategory(elements: any[], filter: string | undefined, sourceApplication?: string): any[] {
    const needle = (filter ?? '').trim().toLowerCase();
    if (!needle) return elements;
    const stem = needle.replace(/(es|s)$/, '');
    const raw = (el: any) =>
        [el?.category, el?.properties?.category, el?.properties?.ifcType, el?.family, el?.type]
            .filter((value) => typeof value === 'string')
            .join(' ')
            .toLowerCase();
    return elements.filter(
        (el) => normalizeElementCategory(el, sourceApplication).toLowerCase().includes(stem) || raw(el).includes(stem),
    );
}
