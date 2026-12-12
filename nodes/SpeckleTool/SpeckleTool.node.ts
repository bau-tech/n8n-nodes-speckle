import {
    IExecuteFunctions,
    INodeType,
    INodeTypeDescription,
    ISupplyDataFunctions,
    INodeExecutionData,
    ILoadOptionsFunctions,
    INodePropertyOptions,
} from 'n8n-workflow';
import { DynamicStructuredTool } from '@langchain/core/tools';
import { z } from 'zod';
import { SpeckleToolClient } from './api/toolClient';
import { SpeckleCredentials } from '../Speckle/types';
import { ParsedIntent, ParserContext, SpeckleNLPProcessor } from './helpers/SpeckleNLPProcessor';
import { DELETE_OPERATIONS, OPERATION_SIGNATURES, WRITE_OPERATIONS, normalizeOperationName, suggestOperations } from './operations';

// Define all available operations
export const AVAILABLE_OPERATIONS = [
    { name: 'Server Info', value: 'server_info', description: 'Get Speckle server details (version, company, admin)' },
    // Projects
    { name: 'Find Project', value: 'find_project', description: 'Find a project by name (Auto-Detect Project ID)' },
    { name: 'List Projects', value: 'list_projects', description: 'List all accessible Speckle projects' },
    { name: 'Get Project', value: 'get_project', description: 'Get project details (models, versions, team)' },
    { name: 'Create Project', value: 'create_project', description: 'Create a new project' },
    { name: 'Update Project', value: 'update_project', description: 'Update project details (name/description/visibility)' },
    { name: 'Delete Project', value: 'delete_project', description: 'Delete a project permanently' },
    
    // Workspaces
    { name: 'List Workspaces', value: 'list_workspaces', description: 'List all workspaces' },
    { name: 'Get Workspace', value: 'get_workspace', description: 'Get workspace details' },
    { name: 'Create Workspace', value: 'create_workspace', description: 'Create new workspace' },
    { name: 'Workspace Team', value: 'list_workspace_members', description: 'List workspace team members' },
    { name: 'Workspace Projects', value: 'list_workspace_projects', description: 'List projects in workspace' },
    { name: 'Workspace Activity', value: 'get_workspace_activity', description: 'Get workspace activity metrics' },
    
    // Models & Versions
    { name: 'Find Model', value: 'find_model', description: 'Find a model by name (e.g. "NG20"). Searches globally across all projects.' },
    { name: 'List Models', value: 'list_models', description: 'List models in a project' },
    { name: 'Create Model', value: 'create_model', description: 'Create a new model' },
    { name: 'Update Model', value: 'update_model', description: 'Update model details (name/description)' },
    { name: 'List Versions', value: 'list_versions', description: 'List versions of a model' },
    { name: 'Get Version', value: 'get_version', description: 'Get version details' },
    { name: 'Update Version', value: 'update_version', description: 'Update version message' },
    { name: 'Delete Model', value: 'delete_model', description: 'Delete a model' },
    { name: 'Delete Version', value: 'delete_version', description: 'Delete a specific version' },
    { name: 'Compare Versions', value: 'compare_versions', description: 'Compare two versions and show differences' },
    { name: 'Compare Latest Versions', value: 'compare_latest_versions', description: 'Automatically compare the latest two versions of a model' },
    { name: 'Summarize Model', value: 'summarize_model', description: 'AI-ready model summary with latest version context and top element types' },
    
    // Automated Analysis & Insights (Phase 2)
    { name: 'Analyze Model Data', value: 'analyze_model_data', description: 'Comprehensive automated analysis with insights, anomalies, and recommendations' },
    { name: 'Detect Anomalies', value: 'detect_anomalies', description: 'Identify unusual geometry, property values, or data patterns' },
    { name: 'Detect Changes', value: 'detect_changes', description: 'Compare model versions and highlight significant changes' },
    { name: 'Generate Insights', value: 'generate_insights', description: 'Extract key insights and patterns from model data' },
    { name: 'Predictive Suggestions', value: 'predictive_suggestions', description: 'AI-powered recommendations for next analysis steps' },
    
    // Comments
    { name: 'Project Comments', value: 'project_comments', description: 'List comments for a project' },
    { name: 'Create Comment', value: 'create_comment', description: 'Create a comment (requires input object)' },
    { name: 'Reply Comment', value: 'reply_comment', description: 'Reply to a comment (requires input object)' },
    { name: 'Resolve Comment', value: 'resolve_comment', description: 'Mark a comment/issue resolved (or reopen it)' },
    { name: 'Edit Comment', value: 'edit_comment', description: 'Edit the text of a comment/issue' },
    { name: 'Project Team', value: 'project_team', description: 'Members, roles and pending invites of a project' },
    { name: 'Project Activity', value: 'project_activity', description: 'Recent versions across all models, with who and when' },
    
    // Geometry & Metadata
    { name: 'Analyze Contents', value: 'analyze_contents', description: 'Deep statistical analysis of model/object contents. Accepts modelId (e.g. "ng20") or objectId.' },
    { name: 'Get Model Content', value: 'get_model_content', description: 'Get simplified content list. Accepts Names OR IDs (e.g. Project: "Office", Model: "Arch")' },
    { name: 'Get Model Elements', value: 'get_model_elements', description: 'Get list of elements (e.g. Walls) from a model. GLOBAL SEARCH ENABLED.' },
    { name: 'Extract Properties', value: 'extract_properties', description: 'Extract grounded property values from typed objects (e.g. volume, level, area)' },
    { name: 'Find Elements by Type', value: 'find_elements_by_type', description: 'Find BIM elements like walls, rooms, doors, beams or columns' },
    { name: 'Find Elements by Property', value: 'find_elements_by_property', description: 'Find elements by a specific property value such as level, category or height' },
    { name: 'Detect BIM Properties', value: 'detect_common_bim_properties', description: 'Discover the most common available BIM properties before extracting them' },
    { name: 'Get Object Metadata', value: 'get_object_metadata', description: 'Get object metadata (fast, no geometry)' },
    { name: 'Get Object Summary', value: 'get_object_summary', description: 'Get geometry summary statistics' },
    { name: 'Get Object Tree', value: 'get_object_tree', description: 'Navigate object hierarchy' },

    // Quantities, quality and links
    { name: 'Get Viewer Link', value: 'get_viewer_link', description: 'Link to a project, model or version in the Speckle web viewer' },
    { name: 'Quantity Take-off', value: 'quantity_takeoff', description: 'Sum area, volume and length per category, level, family or type' },
    { name: 'Model QA', value: 'model_qa', description: 'Check a model for missing names, categories, levels, properties and duplicate IDs' },
    { name: 'Changes by Category', value: 'changes_by_category', description: 'Added, removed and modified elements per category between two versions' },
    { name: 'Help', value: 'help', description: 'Parameters of every operation' },

    
    // Templates & Analysis
    { name: 'Plan Query', value: 'plan_query', description: 'Turn a natural language request into a suggested Speckle operation plan' },
    { name: 'Project Dashboard', value: 'project_dashboard', description: 'Full project overview template' },
    { name: 'User Overview', value: 'user_overview', description: 'User profile and workspaces' },
    { name: 'Project Health', value: 'analyze_project_health', description: 'Analyze project activity' },
    { name: 'Model Evolution', value: 'get_model_evolution', description: 'Track model changes over time' },
];

function applyOperationSafety(operations: string[], allowWrites: boolean, allowDeletes: boolean): string[] {
    return operations.filter((operation) => {
        if (!allowDeletes && DELETE_OPERATIONS.has(operation)) return false;
        if (!allowWrites && WRITE_OPERATIONS.has(operation)) return false;
        return true;
    });
}

// Debug output is opt-in (SPECKLE_DEBUG=1), matching the Speckle node. Never writes files.
function logToDebug(message: string, data?: any) {
    if (process.env.SPECKLE_DEBUG !== '1') return;
    // eslint-disable-next-line no-console
    console.debug(`[Speckle Tool] ${message}`, data ?? '');
}


// Enhanced parsing with NLP capabilities
function parseInputString(
    input: string,
    enableNLP: boolean = true,
    parser: SpeckleNLPProcessor = new SpeckleNLPProcessor(),
    context: ParserContext = {},
): ParsedIntent | { method?: string, params?: any; confidence?: number; originalQuery?: string; missingParams?: string[]; suggestedNextStep?: string } {
    if (enableNLP) {
        const result = parser.parseQuery(input, context);

        if (result) {
            logToDebug('NLP Parse Result', {
                method: result.method,
                confidence: result.confidence,
                params: result.params
            });
            return result;
        }
    }

    // Fallback to basic parsing for edge cases or when NLP is disabled
    try {
        const cleanInput = input.replace(/```json\n?|\n?```/g, '').trim();
        if (cleanInput.startsWith('{')) {
            const parsed = JSON.parse(cleanInput);
            return { method: parsed.method, params: parsed.params || {}, confidence: 1, originalQuery: input };
        }
    } catch (e) {
        // ignore
    }

    // Basic keyword matching as final fallback
    const lower = input.toLowerCase();
    if (lower.includes('list') && lower.includes('project')) {
        return { method: 'list_projects', params: { limit: 20 }, confidence: 0.55, originalQuery: input };
    }

    return {};
}

// Use node dropdown values (Project/Model/Version) to fill in any params the caller
// left out. The AI/caller can still override these with explicit params, which is fine.
function injectDropdownContext(
    params: Record<string, any>,
    context: { projectId?: string; modelId?: string; versionId?: string },
): Record<string, any> {
    if (!params || typeof params !== 'object') return params;

    if (context.projectId && !params.projectId) {
        params.projectId = context.projectId;
    }
    if (context.modelId && !params.modelId) {
        params.modelId = context.modelId;
    }
    if (context.versionId && !params.versionId) {
        params.versionId = context.versionId;
    }

    return params;
}

// Rough token estimate (4 chars/token) used as a last-resort safety net so a single
// tool call can never hand an unbounded payload back into an LLM's context window.
const RESPONSE_TOKEN_BUDGET = 6000;

function estimateTokens(value: any): number {
    try {
        return Math.ceil(JSON.stringify(value).length / 4);
    } catch (e) {
        return 0;
    }
}

/**
 * If a result is too large, find the biggest array field (at the top level or one
 * level deep — covers shapes like `items`, `results`, `changes`, `matches`, `anomalies`)
 * and truncate it, rather than special-casing every operation's response shape.
 */
function enforceResponseBudget(data: any): { data: any; truncationNote?: string } {
    if (!data || typeof data !== 'object') return { data };
    if (estimateTokens(data) <= RESPONSE_TOKEN_BUDGET) return { data };

    let bestPath: string[] | null = null;
    let bestLength = 0;
    const consider = (path: string[], candidate: any) => {
        if (Array.isArray(candidate) && candidate.length > bestLength) {
            bestPath = path;
            bestLength = candidate.length;
        }
    };

    Object.entries(data).forEach(([key, value]) => {
        consider([key], value);
        if (value && typeof value === 'object' && !Array.isArray(value)) {
            Object.entries(value).forEach(([nestedKey, nestedValue]) => consider([key, nestedKey], nestedValue));
        }
    });

    if (!bestPath || bestLength < 10) return { data }; // nothing worth truncating

    const cloned = JSON.parse(JSON.stringify(data));
    let target: any = cloned;
    for (let i = 0; i < (bestPath as string[]).length - 1; i++) target = target[(bestPath as string[])[i]];
    const lastKey = (bestPath as string[])[(bestPath as string[]).length - 1];
    const original: any[] = target[lastKey];

    let keep = original.length;
    while (keep > 10 && estimateTokens(cloned) > RESPONSE_TOKEN_BUDGET) {
        keep = Math.floor(keep / 2);
        target[lastKey] = original.slice(0, keep);
    }

    return {
        data: cloned,
        truncationNote: `Response truncated: '${(bestPath as string[]).join('.')}' had ${original.length} items, showing ${keep} to fit the tool response budget.`,
    };
}

function buildSmartToolOutput(
    method: string,
    params: Record<string, any>,
    data: any,
    parseMeta?: Partial<ParsedIntent>,
) {
    const hasError = data && typeof data === 'object' && 'error' in data;
    const nestedData = data && typeof data === 'object' && 'data' in data ? data.data : data;
    const summary = hasError
        ? String(data.error)
        : typeof data?.summary === 'string'
            ? data.summary
            : Array.isArray(nestedData)
                ? `${method} returned ${nestedData.length} item${nestedData.length === 1 ? '' : 's'}.`
                : typeof data?.count === 'number'
                    ? `${method} returned ${data.count} result${data.count === 1 ? '' : 's'}.`
                    : `${method} completed.`;

    const { data: boundedData, truncationNote } = enforceResponseBudget(data);

    const resolved = Object.fromEntries(
        (['projectId', 'modelId', 'versionId', 'objectId'] as const)
            .filter((key) => params[key])
            .map((key) => [key, params[key]]),
    );

    // Only include fields that carry information: every token here is paid for on each tool call.
    return {
        ok: !hasError,
        operation: method,
        summary: truncationNote ? `${summary} ${truncationNote}` : summary,
        ...(parseMeta?.confidence !== undefined && parseMeta.confidence < 1 && { confidence: parseMeta.confidence }),
        ...(parseMeta?.missingParams?.length && { missingParams: parseMeta.missingParams }),
        ...(parseMeta?.alternatives?.length && { alternatives: parseMeta.alternatives }),
        ...(parseMeta?.suggestedNextStep && { suggestedNextStep: parseMeta.suggestedNextStep }),
        // On a failed call, show the expected parameters so the agent can correct itself.
        ...(hasError && method in OPERATION_SIGNATURES && { usage: `${method}(${OPERATION_SIGNATURES[method]})` }),
        ...(Array.isArray(data?.nextActions) && { nextActions: data.nextActions }),
        ...(Object.keys(resolved).length > 0 && { resolved }),
        data: boundedData,
    };
}

type ToolArgs = {
    method?: string;
    params?: Record<string, any>;
    operations?: Array<{ method: string; params?: Record<string, any> }>;
    input?: string;
};

async function createSpeckleTool(
    ctx: ISupplyDataFunctions,
    allowedOperations: string[],
    itemIndex: number,
    enableNLP: boolean = true,
): Promise<DynamicStructuredTool> {
    const node = ctx.getNode();
    logToDebug('createSpeckleTool called', { nodeName: node.name, allowedOps: allowedOperations });

    // Get context from node settings
    const contextProjectId = ctx.getNodeParameter('projectId', itemIndex, '') as string;
    const contextModelId = ctx.getNodeParameter('modelId', itemIndex, '') as string;
    const contextVersionId = ctx.getNodeParameter('versionId', itemIndex, '') as string;
    const dropdownContext = { projectId: contextProjectId, modelId: contextModelId, versionId: contextVersionId };
    const parser = new SpeckleNLPProcessor();
    const parserContext: ParserContext = {
        projectId: contextProjectId || undefined,
        modelId: contextModelId || undefined,
        versionId: contextVersionId || undefined,
    };

    // One client for the lifetime of the tool, so its object cache and remembered context
    // work across the agent's consecutive calls.
    const credentials = await ctx.getCredentials('speckleApi') as SpeckleCredentials;
    const client = new SpeckleToolClient(ctx, credentials);

    // 'help' is read-only and always available.
    const allowed = new Set([...allowedOperations, 'help']);
    const signatures = [...allowed]
        .filter((op) => op in OPERATION_SIGNATURES)
        .map((op) => `- ${op}(${OPERATION_SIGNATURES[op]})`)
        .join('\n');

    const description = `Interact with Speckle (AEC/BIM data platform).

CALL FORMATS:
- Single: { "method": "<operation>", "params": { ... } }
- Batch (independent queries in one call): { "operations": [{ "method": "...", "params": { ... } }, ...] }${enableNLP ? '\n- Natural language: { "input": "find all walls in the architecture model" }' : ''}

OPERATIONS (parameters; "?" = optional; call "help" for details):
${signatures}

RULES:
- Pass NAMES for projectId/modelId when you have them (e.g. "Office Tower", "Architecture"); they resolve automatically. Never ask the user for IDs.
- Reads without a project use the most recently updated one. Writes and deletes never guess: always name the project.
- Ground property requests: call detect_common_bim_properties before asking for fields like volume/area/level, and summarize_model before requesting details.
- For quantities use quantity_takeoff, for data quality model_qa, for what changed changes_by_category, and offer get_viewer_link so the user can open the model.
- delete_* operations need params.confirm = true; without it you get a preview of what would be deleted.

EXAMPLES:
- Walls of revit_v3: { "method": "find_elements_by_type", "params": { "modelId": "revit_v3", "typeFilter": "Wall" } }
- Quantities per level: { "method": "quantity_takeoff", "params": { "modelId": "Architecture", "groupBy": "level" } }
- Two at once: { "operations": [{ "method": "summarize_model", "params": { "modelId": "Architecture" } }, { "method": "model_qa", "params": { "modelId": "Architecture" } }] }

Current context (from node settings): Project=${contextProjectId || 'none'}, Model=${contextModelId || 'none'}, Version=${contextVersionId || 'none'}.`;

    const schema = z.object({
        method: z.string().optional().describe('Operation name (see OPERATIONS)'),
        params: z.record(z.any()).optional().describe('Parameters of the operation'),
        operations: z
            .array(z.object({ method: z.string(), params: z.record(z.any()).optional() }))
            .optional()
            .describe('Several independent operations to run in one call'),
        ...(enableNLP && { input: z.string().optional().describe('Natural-language request, used when method is not given') }),
    });

    const respond = (value: unknown) => JSON.stringify(value);

    return new DynamicStructuredTool({
        name: 'speckle',
        description,
        schema,
        func: async (args: ToolArgs) => {
            logToDebug('Tool invoked', args);
            try {
                // BATCH
                if (Array.isArray(args.operations) && args.operations.length > 0) {
                    const rejected: string[] = [];
                    const runnable = args.operations
                        .filter((op) => op && typeof op.method === 'string')
                        .map((op) => ({ method: normalizeOperationName(op.method), params: { ...(op.params || {}) } }))
                        .filter((op) => {
                            if (!allowed.has(op.method)) {
                                rejected.push(op.method);
                                return false;
                            }
                            return true;
                        });
                    runnable.forEach((op) => injectDropdownContext(op.params, dropdownContext));

                    const batch = await client.batchQuery(runnable);
                    const results = runnable.map((op, idx) => {
                        parser.updateContext(op.method, op.params, batch.results?.[idx]);
                        return buildSmartToolOutput(op.method, op.params, batch.results?.[idx]);
                    });

                    return respond({
                        ok: true,
                        batch: true,
                        count: results.length,
                        ...(rejected.length > 0 && { rejectedOperations: rejected, allowedOperations: [...allowed] }),
                        results,
                    });
                }

                // SINGLE: structured method, else natural language
                let method = args.method ? normalizeOperationName(args.method) : '';
                let params: Record<string, any> = args.params && typeof args.params === 'object' ? { ...args.params } : {};
                let parsed: Partial<ParsedIntent> | undefined;

                if (!method && typeof args.input === 'string' && args.input.trim()) {
                    const result = parseInputString(args.input, enableNLP, parser, parserContext);
                    if (result.method) {
                        method = normalizeOperationName(result.method);
                        params = result.params && typeof result.params === 'object' ? { ...result.params } : {};
                        parsed = result;
                    }
                }

                if (!method) {
                    return respond({
                        ok: false,
                        summary: 'No operation given.',
                        suggestedNextStep: 'Provide { "method": "...", "params": {} } (call "help" for the list) or { "operations": [...] }.',
                        allowedOperations: [...allowed],
                    });
                }

                if (!allowed.has(method)) {
                    const similar = suggestOperations(method, [...allowed]);
                    return respond({ ok: false, operation: method, summary: `Operation "${method}" is not allowed or does not exist.`, ...(similar.length > 0 && { didYouMean: similar }), allowedOperations: [...allowed] });
                }

                injectDropdownContext(params, dropdownContext);
                const result = await client.batchQuery([{ method, params }]);
                parser.updateContext(method, params, result);
                return respond(buildSmartToolOutput(method, params, result.results?.[0] || result, parsed));
            } catch (error) {
                const errorMsg = error instanceof Error ? error.message : String(error);
                logToDebug('Error executing Speckle operation', errorMsg);
                return respond({ ok: false, summary: `Error executing Speckle operation: ${errorMsg}` });
            }
        },
    });
}

export class SpeckleTool implements INodeType {
    description: INodeTypeDescription = {
        displayName: 'Speckle Tool',
        name: 'speckleTool',
        icon: 'file:speckle.svg',
        group: ['transform'],
        version: 1,
        description: 'AI Tool for Speckle operations. Processes text input and returns structured results.',
        defaults: {
            name: 'Speckle Tool',
        },
        // No usableAsTool: this node is already a tool (ai_tool output); the flag would add a duplicate "Speckle Tool Tool".
        codex: {
            categories: ['AI'],
            alias: ['speckle', 'bim', 'aec'],
            resources: {
                primaryDocumentation: [
                    {
                        url: 'https://docs.speckle.systems/developers/',
                    },
                ],
            },
        },
        inputs: [],
        outputs: [{ displayName: 'AI Tool', name: 'ai_tool', type: 'ai_tool' } as any],
        credentials: [
            {
                name: 'speckleApi',
                required: true,
            },
        ],
        properties: [
            {
                displayName: 'Enable All Operations',
                name: 'enableAllOperations',
                type: 'boolean',
                default: true,
                description: 'Whether to allow the AI to perform all available Speckle operations',
            },
            {
                displayName: 'Enable NLP Features',
                name: 'enableNLP',
                type: 'boolean',
                default: true,
                description: 'Enable enhanced natural language processing for better query understanding',
            },
            {
                displayName: 'Allow Write Operations',
                name: 'allowWriteOperations',
                type: 'boolean',
                default: false,
                description: 'Whether to allow the AI to create or update Speckle resources',
            },
            {
                displayName: 'Allow Delete Operations',
                name: 'allowDeleteOperations',
                type: 'boolean',
                default: false,
                description: 'Whether to allow the AI to delete Speckle resources',
            },
            {
                displayName: 'Allowed Operations',
                name: 'allowedOperations',
                type: 'multiOptions',
                default: [],
                description: 'Select which operations the AI can perform',
                displayOptions: {
                    show: {
                        enableAllOperations: [false],
                    },
                },
                options: AVAILABLE_OPERATIONS,
            },
            // Dynamic Dropdowns for Inputs
            {
                displayName: 'Project',
                name: 'projectId',
                type: 'options',
                typeOptions: {
                    loadOptionsMethod: 'getProjects',
                },
                default: '',
                description: 'Select a project to work with',
            },
            {
                displayName: 'Model',
                name: 'modelId',
                type: 'options',
                typeOptions: {
                    loadOptionsMethod: 'getModels',
                    loadOptionsDependsOn: ['projectId'],
                },
                default: '',
                description: 'Select a model from the project',
            },
            {
                displayName: 'Version',
                name: 'versionId',
                type: 'options',
                typeOptions: {
                    loadOptionsMethod: 'getVersions',
                    loadOptionsDependsOn: ['projectId', 'modelId'],
                },
                default: '',
                description: 'Select a specific version',
            },
        ],
    };

    methods = {
        loadOptions: {
            async getProjects(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
                const credentials = await this.getCredentials('speckleApi') as SpeckleCredentials;
                const client = new SpeckleToolClient(this, credentials);
                const projects = await client.listProjects(100);
                
                return projects.map((p: any) => ({
                    name: p.name,
                    value: p.id,
                }));
            },
            
            async getModels(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
                const projectId = this.getNodeParameter('projectId') as string;
                if (!projectId) return [];
                
                const credentials = await this.getCredentials('speckleApi') as SpeckleCredentials;
                const client = new SpeckleToolClient(this, credentials);
                const models = await client.listModels(projectId, 100);
                
                return models.map((m: any) => ({
                    name: m.name,
                    value: m.id,
                }));
            },
            
            async getVersions(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
                const projectId = this.getNodeParameter('projectId') as string;
                const modelId = this.getNodeParameter('modelId') as string;
                if (!projectId || !modelId) return [];
                
                const credentials = await this.getCredentials('speckleApi') as SpeckleCredentials;
                const client = new SpeckleToolClient(this, credentials);
                const versions = await client.getModelVersions(projectId, modelId, 50);
                
                return versions.map((v: any) => ({
                    name: `${v.message || 'Commit'} (${new Date(v.createdAt).toLocaleDateString()})`,
                    value: v.id,
                }));
            },
        },
    };

    async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
        logToDebug('EXECUTE METHOD CALLED', { 
             node: this.getNode().name,
             mode: this.getMode()
        });

        const items = this.getInputData();
        const returnData: INodeExecutionData[] = [];
        
        // Get Credentials
        const credentials = await this.getCredentials('speckleApi') as SpeckleCredentials;
        const client = new SpeckleToolClient(this, credentials);

        // Get allowed operations
        const enableAll = this.getNodeParameter('enableAllOperations', 0, true) as boolean;
        const enableNLP = this.getNodeParameter('enableNLP', 0, true) as boolean;
        const allowWrites = this.getNodeParameter('allowWriteOperations', 0, false) as boolean;
        const allowDeletes = this.getNodeParameter('allowDeleteOperations', 0, false) as boolean;
        let allowedOperations: string[] = [];
        if (enableAll) {
             allowedOperations = AVAILABLE_OPERATIONS.map(op => op.value);
        } else {
             allowedOperations = this.getNodeParameter('allowedOperations', 0, []) as string[];
        }
        allowedOperations = applyOperationSafety(allowedOperations, allowWrites, allowDeletes);

        // Get context from dropdowns
        const contextProjectId = this.getNodeParameter('projectId', 0, '') as string;
        const contextModelId = this.getNodeParameter('modelId', 0, '') as string;
        const contextVersionId = this.getNodeParameter('versionId', 0, '') as string;
        const parser = new SpeckleNLPProcessor();
        const parserContext: ParserContext = {
            projectId: contextProjectId || undefined,
            modelId: contextModelId || undefined,
            versionId: contextVersionId || undefined,
        };

        for (let i = 0; i < items.length; i++) {
            try {
                // Try to get "method" and "params" from input json
                const inputJson = items[i].json;
                let method = inputJson.method as string;
                let params = inputJson.params as any || {};
                let parsedMeta: Partial<ParsedIntent> | undefined;
                
                // Fallback: Check if "input" string is provided (LangChain style override)
                if (!method && typeof inputJson.input === 'string') {
                    const parsed = parseInputString(inputJson.input, enableNLP, parser, parserContext);
                    if (parsed.method) {
                        method = parsed.method;
                        params = parsed.params;
                        parsedMeta = parsed;
                    }
                }

                if (!method) {
                    // Try to infer from raw string input if it's just a query?
                    // But usually tool input is structured by Agent before calling node.
                    throw new Error('No "method" found in input. Input must generally be { method: "...", params: ... }');
                }

                method = normalizeOperationName(method);
                if (!allowedOperations.includes(method) && method !== 'help') {
                     throw new Error(`Operation "${method}" is not allowed.`);
                }

                injectDropdownContext(params, { projectId: contextProjectId, modelId: contextModelId, versionId: contextVersionId });

                logToDebug(`Executing via EXECUTE: ${method}`, params);
                const result = await client.batchQuery([{ method, params: params || {} }]);

                // Update NLP context with successful operation
                parser.updateContext(method, params, result);
                
                returnData.push({
                    json: buildSmartToolOutput(method, params, result.results?.[0] || result, parsedMeta)
                });

            } catch (error) {
                const errorMsg = error instanceof Error ? error.message : String(error);
                logToDebug('Error in execute', errorMsg);
                returnData.push({
                   json: { error: errorMsg } 
                });
            }
        }

        return [returnData];
    }

    async supplyData(this: ISupplyDataFunctions, itemIndex: number): Promise<{ response: DynamicStructuredTool }> {
        logToDebug('---------- SUPPLYDATA CALLED ----------', { itemIndex, nodeName: this.getNode().name });
        
        try {
            // Check if 'Enable All Operations' is on (default true)
            const enableAll = this.getNodeParameter('enableAllOperations', itemIndex, true) as boolean;
            let allowedOperations: string[] = [];

            if (enableAll) {
                allowedOperations = AVAILABLE_OPERATIONS.map(op => op.value);
            } else {
                allowedOperations = this.getNodeParameter('allowedOperations', itemIndex, []) as string[];
            }
            
            // Fallback default if nothing selected (and enableAll is off)
            if (!allowedOperations || allowedOperations.length === 0) {
                 allowedOperations = [];
            }
            
            
            // Get NLP setting
            const enableNLP = this.getNodeParameter('enableNLP', itemIndex, true) as boolean;
            const allowWrites = this.getNodeParameter('allowWriteOperations', itemIndex, false) as boolean;
            const allowDeletes = this.getNodeParameter('allowDeleteOperations', itemIndex, false) as boolean;
            allowedOperations = applyOperationSafety(allowedOperations, allowWrites, allowDeletes);
            
            const tool = await createSpeckleTool(this, allowedOperations, itemIndex, enableNLP);
            
            return { response: tool };
        } catch (error) {
            logToDebug('ERROR IN SUPPLYDATA', error);
            throw error;
        }
    }
}
