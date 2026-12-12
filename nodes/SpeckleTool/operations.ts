/**
 * Operation metadata shared by the Speckle Tool node (tool definition, safety filter)
 * and its client (dispatcher). Keep in sync with the dispatcher's `switch`.
 */

/** Operations that create or modify Speckle data. */
export const WRITE_OPERATIONS = new Set([
    'create_project',
    'update_project',
    'create_workspace',
    'create_model',
    'update_model',
    'update_version',
    'create_comment',
    'reply_comment',
    'resolve_comment',
    'edit_comment',
]);

/** Operations that permanently delete Speckle data. */
export const DELETE_OPERATIONS = new Set(['delete_project', 'delete_model', 'delete_version']);

export const isMutatingOperation = (method: string): boolean =>
    WRITE_OPERATIONS.has(method) || DELETE_OPERATIONS.has(method);

const ALIASES: Record<string, string> = {
    get_server_info: 'server_info',
    summarise_model: 'summarize_model',
    find_elements: 'find_elements_by_type',
    get_elements_by_type: 'find_elements_by_type',
    get_elements_by_property: 'find_elements_by_property',
    compare_latest: 'compare_latest_versions',
    project_activity_summary: 'analyze_project_health',
    plan: 'plan_query',
    viewer_link: 'get_viewer_link',
    takeoff: 'quantity_takeoff',
    quantities: 'quantity_takeoff',
    qa: 'model_qa',
    model_quality: 'model_qa',
    changes: 'changes_by_category',
    team: 'project_team',
    activity: 'project_activity',
    resolve: 'resolve_comment',
};

/** Canonical operation name; resolves aliases and normalizes case/whitespace. */
export function normalizeOperationName(method: string): string {
    const normalized = (method || '').trim().toLowerCase();
    return ALIASES[normalized] || normalized;
}

/**
 * Compact parameter signature per operation ("?" = optional). Shown to the agent in the
 * tool description and returned by the `help` operation. projectId/modelId accept names or ids.
 */
export const OPERATION_SIGNATURES: Record<string, string> = {
    help: 'operation?',
    server_info: '',
    find_project: 'query',
    list_projects: 'limit?',
    get_project: 'projectId, modelLimit?',
    create_project: 'name, description?, visibility?',
    update_project: 'projectId, name?, description?, visibility?',
    delete_project: 'projectId, confirm',
    list_workspaces: 'limit?',
    get_workspace: 'workspaceId',
    create_workspace: 'name, description?',
    list_workspace_members: 'workspaceId, limit?',
    list_workspace_projects: 'workspaceId, limit?, search?',
    get_workspace_activity: 'workspaceId, days?',
    find_model: 'query, includeLatestVersion?',
    list_models: 'projectId, limit?',
    create_model: 'projectId, name',
    update_model: 'projectId, modelId, name?, description?',
    list_versions: 'projectId, modelId, limit?',
    get_version: 'projectId, versionId',
    update_version: 'projectId, modelId, versionId, message',
    delete_model: 'projectId, modelId, confirm',
    delete_version: 'projectId, modelId, versionId, confirm',
    compare_versions: 'projectId, modelId, versionId1, versionId2',
    compare_latest_versions: 'projectId, modelId',
    summarize_model: 'projectId?, modelId',
    analyze_model_data: 'projectId?, modelId, versionId?, typeFilter?, includeHistorical?, maxElements?',
    detect_anomalies: 'projectId?, modelId, versionId?, typeFilter?, maxElements?',
    detect_changes: 'projectId?, modelId, versionId?, previousVersionId?',
    generate_insights: 'projectId?, modelId, versionId?, typeFilter?, maxElements?',
    predictive_suggestions: 'recentOperations?, context?',
    project_comments: 'projectId, limit?',
    create_comment: 'input{projectId, text, resourceIdString?}',
    reply_comment: 'input{projectId, commentId, text}',
    resolve_comment: 'projectId, commentId, resolved? (default true)',
    edit_comment: 'projectId, commentId, text',
    project_team: 'projectId',
    project_activity: 'projectId, days?, limit?',
    analyze_contents: 'projectId?, modelId',
    get_model_content: 'projectId, modelId',
    get_model_elements: 'projectId?, modelId, typeFilter?, limit?',
    extract_properties: 'projectId?, modelId, typeFilter?, propertyPaths?, filters?, limit?',
    find_elements_by_type: 'projectId?, modelId, typeFilter, limit?',
    find_elements_by_property: 'projectId?, modelId, propertyPath, value, operator?, typeFilter?, limit?',
    detect_common_bim_properties: 'projectId?, modelId, typeFilter?',
    get_object_metadata: 'projectId, objectId',
    get_object_summary: 'projectId, objectId',
    get_object_tree: 'projectId, objectId, depth?',
    get_viewer_link: 'projectId, modelId?, versionId?',
    quantity_takeoff: 'projectId?, modelId, versionId?, typeFilter?, groupBy?(category|level|family|type), measures?(area|volume|length), maxElements?',
    model_qa: 'projectId?, modelId, versionId?, typeFilter?, maxElements?',
    changes_by_category: 'projectId?, modelId, versionId?, previousVersionId?, maxElements?',
    plan_query: 'query',
    project_dashboard: 'projectId',
    user_overview: '',
    analyze_project_health: 'projectId',
    get_model_evolution: 'projectId, modelId',
};

/** One-line-per-operation reference used by the tool description and the `help` operation. */
export function describeOperations(operations: string[], only?: string): Record<string, string> | { error: string } {
    if (only) {
        const name = normalizeOperationName(only);
        if (!(name in OPERATION_SIGNATURES)) return { error: `Unknown operation "${only}".` };
        return { [name]: `${name}(${OPERATION_SIGNATURES[name]})` };
    }
    return Object.fromEntries(
        operations.filter((op) => op in OPERATION_SIGNATURES).map((op) => [op, `${op}(${OPERATION_SIGNATURES[op]})`]),
    );
}

const editDistance = (a: string, b: string): number => {
    const row = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
        let previous = row[0];
        row[0] = i;
        for (let j = 1; j <= b.length; j++) {
            const current = row[j];
            row[j] = Math.min(row[j] + 1, row[j - 1] + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1));
            previous = current;
        }
    }
    return row[b.length];
};

/** Closest operation names to a mistyped or unknown one, for "did you mean" hints. */
export function suggestOperations(name: string, candidates: string[], max = 3): string[] {
    const needle = normalizeOperationName(name);
    if (!needle) return [];
    return candidates
        .map((candidate) => ({
            candidate,
            score: candidate.includes(needle) || needle.includes(candidate) ? 0 : editDistance(needle, candidate),
        }))
        .filter((entry) => entry.score <= Math.max(3, Math.floor(needle.length / 3)))
        .sort((a, b) => a.score - b.score || a.candidate.localeCompare(b.candidate))
        .slice(0, max)
        .map((entry) => entry.candidate);
}
