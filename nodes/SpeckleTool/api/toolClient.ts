import { IExecuteFunctions, ILoadOptionsFunctions, ISupplyDataFunctions } from 'n8n-workflow';
import { z } from 'zod';

import { SpeckleError } from '../../Speckle/utils/errors';
import { SpeckleCredentials, SpeckleContextMemory } from '../../Speckle/types';
import { SpeckleClient } from '../../Speckle/api/client';
import { queries as coreQueries } from '../../Speckle/graphql/queries';
import { mutations as coreMutations } from '../../Speckle/graphql/mutations';
import { legacyQueries, legacyMutations } from '../../Speckle/graphql/legacy';
import { buildTipTapDoc, issueTitle } from '../../Speckle/utils/tiptap';
import { queries, mutations } from '../graphql/toolQueries';
import { isRealBIMElement } from '../../Speckle/metadataExtractor';
import { OPERATION_SIGNATURES, describeOperations, isMutatingOperation, normalizeOperationName } from '../operations';
import { GroupBy, Measure, buildViewerLink, changesByCategory, modelQa, quantityTakeoff } from '../helpers/ModelAnalytics';
import { QueryTemplateSystem } from '../helpers/QueryTemplateSystem';
import { WorkspaceManager } from '../helpers/WorkspaceManager';
import { AdvancedHelpers } from '../helpers/AdvancedHelpers';
import { SpeckleDataAnalyzer } from '../helpers/SpeckleDataAnalyzer';

export class SpeckleToolClient {
  private readonly debug: boolean;
  /** Shared transport: same credential, endpoint, auth and compatibility retries as the Speckle node. */
  private readonly transport: SpeckleClient;
  private readonly contextMemory: SpeckleContextMemory = {};
  private readonly responseCache = new Map<string, { expiresAt: number; data: any }>();
  // 3 minutes: long enough to cover a multi-step agent analysis session on the same
  // model (summarize -> analyze_contents -> extract_properties -> ...) without
  // re-fetching the same (often large) object repeatedly, short enough that stale
  // data isn't served across genuinely separate conversations.
  private readonly cacheTtlMs = 180_000;
  private readonly bimTypeSynonyms: Record<string, string[]> = {
    wall: ['wall', 'walls', 'basic wall'],
    room: ['room', 'rooms', 'space', 'spaces'],
    door: ['door', 'doors'],
    window: ['window', 'windows'],
    beam: ['beam', 'beams'],
    column: ['column', 'columns'],
    slab: ['slab', 'slabs', 'floor', 'floors'],
  };
  private readonly propertySynonyms: Record<string, string[]> = {
    level: ['level', 'baselevel', 'parameters.level'],
    volume: ['volume', 'parameters.volume'],
    area: ['area', 'parameters.area'],
    height: ['height', 'parameters.height'],
    width: ['width', 'parameters.width'],
    length: ['length', 'parameters.length'],
    category: ['category', 'parameters.category'],
    family: ['family', 'parameters.family'],
    name: ['name'],
  };
  // Raw geometry/display fields that must never be surfaced through metadata-oriented
  // operations (extract_properties, detect_common_bim_properties, etc). Returning these
  // would embed full vertex/face arrays in a tool response meant for an LLM's context window.
  private readonly rawGeometryFieldNames = new Set([
    'vertices', 'faces', 'points', 'colors', 'textureCoordinates',
    'displayValue', 'mesh', 'brep', 'curve', '__closure',
  ]);

  private isRawGeometryPath(path: string): boolean {
    const lastSegment = path.split('.').pop()?.toLowerCase() || '';
    return this.rawGeometryFieldNames.has(lastSegment);
  }

  // Community (self-hosted) Speckle servers do not implement Workspaces — it's a feature
  // of Speckle's official cloud-hosted server (and Enterprise self-hosted deployments) only.
  private readonly workspaceOperationNames = new Set([
    'list_workspaces', 'get_workspace', 'create_workspace',
    'list_workspace_members', 'list_workspace_projects', 'get_workspace_activity',
  ]);
  private workspacesSupportedCache: boolean | null = null;

  /**
   * Detect (once per client instance, via introspection) whether this server's schema
   * exposes Workspaces at all, so workspace_* operations fail with a clear, actionable
   * message instead of a raw "Cannot query field 'workspace'" GraphQL error.
   */
  private async checkWorkspacesSupported(): Promise<boolean> {
    if (this.workspacesSupportedCache !== null) return this.workspacesSupportedCache;

    try {
      const data = await this.makeGraphQLRequest('query { __type(name: "Query") { fields { name } } }');
      const fields: string[] = (data?.__type?.fields || []).map((f: any) => f.name);
      this.workspacesSupportedCache = fields.includes('workspace');
    } catch (e) {
      // If introspection itself fails, don't block the call on our own guess —
      // let the real request proceed and surface whatever error the server gives.
      return true;
    }

    return this.workspacesSupportedCache;
  }

  /**
   * If the top two fuzzy matches are close in similarity, the "best" pick is really a
   * guess — flag it so the caller (agent) can confirm with the user instead of silently
   * acting on a possibly-wrong project/model.
   */
  private buildAmbiguityInfo(
    matches: Array<{ similarityScore: number; [key: string]: any }>,
    nameKey: string,
    gapThreshold: number = 0.1,
  ): { ambiguous: boolean; ambiguityWarning?: string } {
    if (matches.length < 2) return { ambiguous: false };

    const [top, runnerUp] = matches;
    const gap = top.similarityScore - runnerUp.similarityScore;
    if (gap >= gapThreshold) return { ambiguous: false };

    return {
      ambiguous: true,
      ambiguityWarning: `Top matches are close in similarity (${top[nameKey]}: ${top.similarityScore.toFixed(2)} vs ${runnerUp[nameKey]}: ${runnerUp.similarityScore.toFixed(2)}) — confirm with the user which one is intended before proceeding.`,
    };
  }

  // Helpers
  public queryTemplates: QueryTemplateSystem;
  public workspaceManager: WorkspaceManager;
  public advancedHelpers: AdvancedHelpers;
  public dataAnalyzer: SpeckleDataAnalyzer;

  // Smart Helpers
  private isValidSpeckleId(id: string): boolean {
    const trimmed = id?.trim();

    // Modern Speckle IDs are not limited to a fixed 10-char format. Accept common
    // short ids, slugs and UUIDs, while still rejecting obvious free-text names.
    if (!trimmed || trimmed.includes(' ') || trimmed.length < 8 || trimmed.length > 64) {
      return false;
    }

    return /^[a-z0-9_-]+$/i.test(trimmed)
      || /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(trimmed);
  }

  private getServerBaseUrl(): string {
    return this.credentials.serverUrl.replace(/\/+$/, '');
  }

  private getCachedValue<T>(key: string): T | undefined {
    const cached = this.responseCache.get(key);
    if (!cached) return undefined;

    if (cached.expiresAt < Date.now()) {
      this.responseCache.delete(key);
      return undefined;
    }

    return cached.data as T;
  }

  private setCachedValue(key: string, data: any, ttlMs: number = this.cacheTtlMs): void {
    this.responseCache.set(key, {
      data,
      expiresAt: Date.now() + ttlMs,
    });
  }

  private invalidateCache(prefixes: string[] = []): void {
    if (prefixes.length === 0) {
      this.responseCache.clear();
      return;
    }

    for (const key of Array.from(this.responseCache.keys())) {
      if (prefixes.some((prefix) => key.startsWith(prefix))) {
        this.responseCache.delete(key);
      }
    }
  }

  private applyContextMemory(params: Record<string, any> = {}): Record<string, any> {
    const merged = { ...params };

    (['workspaceId', 'projectId', 'modelId', 'versionId', 'objectId'] as const).forEach((key) => {
      if (!merged[key] && this.contextMemory[key]) {
        merged[key] = this.contextMemory[key];
      }
    });

    return merged;
  }

  private updateContextMemory(params: Record<string, any> = {}): void {
    (['workspaceId', 'projectId', 'modelId', 'versionId', 'objectId'] as const).forEach((key) => {
      if (typeof params[key] === 'string' && params[key]) {
        this.contextMemory[key] = params[key];
      }
    });
  }

  public getContextSnapshot(): SpeckleContextMemory {
    return { ...this.contextMemory };
  }

  private normalizeTypeFilter(typeFilter: string): string {
    const normalized = (typeFilter || '').trim().toLowerCase();
    if (!normalized) return normalized;

    const matchedEntry = Object.entries(this.bimTypeSynonyms).find(([, aliases]) =>
      aliases.some((alias) => alias === normalized || normalized.includes(alias)),
    );

    return matchedEntry?.[0] || normalized;
  }

  private expandPropertyPaths(
    propertyPaths: string[] = [],
    availableProperties: string[] = [],
  ): { resolvedPaths: string[]; unresolvedPaths: string[] } {
    const available = new Set(availableProperties);
    const resolved = new Set<string>();
    const unresolved: string[] = [];

    for (const originalPath of propertyPaths) {
      if (!originalPath) continue;
      if (available.size === 0) {
        resolved.add(originalPath);
        continue;
      }

      const normalizedPath = originalPath.toLowerCase();
      const synonymEntry = Object.entries(this.propertySynonyms).find(([key, aliases]) =>
        key === normalizedPath || aliases.includes(normalizedPath),
      );

      const candidates = synonymEntry ? [synonymEntry[0], ...synonymEntry[1]] : [originalPath];
      let matched = false;

      for (const candidate of candidates) {
        for (const availablePath of available) {
          const lowerAvailable = availablePath.toLowerCase();
          const lowerCandidate = candidate.toLowerCase();
          const isMatch = lowerAvailable === lowerCandidate
            || lowerAvailable.endsWith(`.${lowerCandidate}`)
            || lowerAvailable.includes(lowerCandidate);

          if (isMatch) {
            resolved.add(availablePath);
            matched = true;
          }
        }
      }

      if (!matched) {
        unresolved.push(originalPath);
      }
    }

    return { resolvedPaths: Array.from(resolved), unresolvedPaths: unresolved };
  }

  private validateOperationInput(method: string, params: Record<string, any> = {}): Record<string, any> {
    const sharedIds = {
      workspaceId: z.string().min(1).optional(),
      projectId: z.string().min(1).optional(),
      modelId: z.string().min(1).optional(),
      versionId: z.string().min(1).optional(),
      objectId: z.string().min(1).optional(),
    };

    const filterSchema = z.object({
      propertyPath: z.string().min(1),
      operator: z.enum(['eq', 'gt', 'lt', 'contains']).default('eq'),
      value: z.any(),
    });

    const schemas: Record<string, z.ZodTypeAny> = {
      find_project: z.object({ query: z.string().min(1), limit: z.number().int().positive().optional() }).passthrough(),
      plan_query: z.object({ query: z.string().min(1) }).passthrough(),
      find_model: z.object({ query: z.string().optional(), modelId: z.string().optional(), modelName: z.string().optional(), includeLatestVersion: z.boolean().optional() }).passthrough(),
      summarize_model: z.object({ ...sharedIds }).passthrough(),
      compare_latest_versions: z.object({ ...sharedIds }).passthrough(),
      analyze_contents: z.object({ ...sharedIds }).passthrough(),
      get_model_content: z.object({ ...sharedIds }).passthrough(),
      get_model_elements: z.object({
        ...sharedIds,
        typeFilter: z.string().optional(),
        limit: z.number().int().positive().max(500).optional(),
      }).passthrough(),
      extract_properties: z.object({
        ...sharedIds,
        typeFilter: z.string().optional(),
        propertyPaths: z.array(z.string()).optional(),
        filters: z.array(filterSchema).optional(),
        limit: z.number().int().positive().max(500).optional(),
      }).passthrough(),
      find_elements_by_type: z.object({
        ...sharedIds,
        typeFilter: z.string().min(1),
        limit: z.number().int().positive().max(500).optional(),
      }).passthrough(),
      find_elements_by_property: z.object({
        ...sharedIds,
        propertyPath: z.string().min(1),
        value: z.any(),
        operator: z.enum(['eq', 'gt', 'lt', 'contains']).optional(),
        typeFilter: z.string().optional(),
        limit: z.number().int().positive().max(500).optional(),
      }).passthrough(),
      detect_common_bim_properties: z.object({ ...sharedIds, typeFilter: z.string().optional() }).passthrough(),
    };

    const schema = schemas[method];
    return schema ? (schema.parse(params) as Record<string, any>) : params;
  }

  constructor(
    private readonly executeFunctions: IExecuteFunctions | ILoadOptionsFunctions | ISupplyDataFunctions,
    private readonly credentials: SpeckleCredentials,
    debug?: boolean,
  ) {
    // Allow explicit per-node toggle, fall back to env var
    this.debug = debug === true || process.env.SPECKLE_DEBUG === '1';
    this.transport = new SpeckleClient(executeFunctions as IExecuteFunctions, credentials, this.debug);

    // Initialize helpers with bound methods
    this.queryTemplates = new QueryTemplateSystem(this.makeGraphQLRequest.bind(this));
    this.workspaceManager = new WorkspaceManager(this.makeGraphQLRequest.bind(this));
    this.advancedHelpers = new AdvancedHelpers();
    this.dataAnalyzer = new SpeckleDataAnalyzer();
  }

  async fetchObject(projectId: string, objectId: string): Promise<any> {
    const cacheKey = `object:${projectId}:${objectId}`;
    const cachedObject = this.getCachedValue<any>(cacheKey);
    if (cachedObject) {
      return cachedObject;
    }

    if (this.debug) {
      // eslint-disable-next-line no-console
      console.debug('[Speckle] Fetch object (REST first, GraphQL fallback)', { projectId, objectId });
    }

    const restUris = [
      `${this.getServerBaseUrl()}/objects/${projectId}/${objectId}/single`,
      `${this.getServerBaseUrl()}/objects/${projectId}/${objectId}`,
    ];

    for (const uri of restUris) {
      try {
        const response = await this.executeFunctions.helpers.request.call(this.executeFunctions, {
          method: 'GET',
          uri,
          headers: {
            'Accept': 'application/json',
            'Authorization': `Bearer ${this.credentials.token}`,
          },
          json: true,
        });

        if (Array.isArray(response)) {
          const matchedObject = response.find((item: any) => item?.id === objectId) || response[0];
          if (matchedObject) {
            this.setCachedValue(cacheKey, matchedObject);
            return matchedObject;
          }
        }

        if (response && typeof response === 'object') {
          this.setCachedValue(cacheKey, response);
          return response;
        }
      } catch (error) {
        if (this.debug) {
          // eslint-disable-next-line no-console
          console.warn('[Speckle] REST object fetch failed, falling back', {
            uri,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    }

    const data = await this.makeGraphQLRequest(queries.getObject, { streamId: projectId, objectId });

    if (!data?.stream?.object?.data) {
      throw this.createError(
        `Object not found or empty. Project: ${projectId}, Object: ${objectId}`
      );
    }

    this.setCachedValue(cacheKey, data.stream.object.data);
    return data.stream.object.data;
  }

  async fetchDeepObjects(projectId: string, objectId: string, limit: number): Promise<any[]> {
    if (this.debug) {
      // eslint-disable-next-line no-console
      console.debug('[Speckle] Fetch Deep Objects (REST first, recursive GraphQL fallback)', { projectId, objectId, limit });
    }

    try {
      const response = await this.executeFunctions.helpers.request.call(this.executeFunctions, {
        method: 'GET',
        uri: `${this.getServerBaseUrl()}/objects/${projectId}/${objectId}`,
        headers: {
          'Accept': 'application/json',
          'Authorization': `Bearer ${this.credentials.token}`,
        },
        json: true,
      });

      if (Array.isArray(response) && response.length > 0) {
        return response.slice(0, Math.max(limit, 1));
      }

      if (response && typeof response === 'object') {
        return [response].slice(0, Math.max(limit, 1));
      }
    } catch (error) {
      if (this.debug) {
        // eslint-disable-next-line no-console
        console.warn('[Speckle] REST deep object fetch failed, using GraphQL fallback', {
          projectId,
          objectId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    const streamId = projectId;

    // Store unique objects by ID to avoid duplicates
    const fetchedObjects = new Map<string, any>();
    // Queue of IDs to fetch
    const idsToFetch = new Set<string>([objectId]);
    // Track visited IDs to prevent loops
    const visitedIds = new Set<string>();

    // Helper to extract reference IDs from an object/array
    const extractRefs = (obj: any): string[] => {
      const refs: string[] = [];
      const traverse = (node: any) => {
        if (!node || typeof node !== 'object') return;

        // Check for Reference
        if ((node.speckle_type === 'reference' || node.speckleType === 'reference') && node.referencedId) {
          refs.push(node.referencedId);
          // Don't recurse into reference itself (it has no children usually)
          return;
        }

        // Recurse
        if (Array.isArray(node)) {
          node.forEach(traverse);
        } else {
          Object.values(node).forEach(traverse);
        }
      };
      traverse(obj);
      return refs;
    };

    while (idsToFetch.size > 0 && fetchedObjects.size < (limit + 1)) { // +1 for root
      // 1. Prepare batch
      // Take up to 50 IDs to fetch
      const batchIds = Array.from(idsToFetch).slice(0, 50);
      // Remove them from queue
      batchIds.forEach(id => {
        idsToFetch.delete(id);
        visitedIds.add(id);
      });

      // 2. Build dynamic query
      const queryParts = batchIds.map((id: string, idx: number) => `
            o${idx}: object(id: "${id}") { data }
        `).join('\n');

      const batchQuery = `
            query {
                stream(id: "${streamId}") {
                    ${queryParts}
                }
            }
        `;

      try {
        const batchResp = await this.makeGraphQLRequest(batchQuery);
        if (batchResp?.stream) {
          Object.values(batchResp.stream).forEach((obj: any) => {
            if (obj?.data) {
              // Speckle sometimes returns 'data' as string or object
              // Use helper or simple check? The type implies it's parsed JSON usually?
              // Assuming it's the object.
              const data = obj.data;

              // Using 'id' from data if available, or we might lose mapping.
              // However, we just need the list of objects.
              if (data.id) {
                fetchedObjects.set(data.id, data);

                // 3. Extract new references from this object
                // Only if we haven't hit limit
                if (fetchedObjects.size < (limit + 1)) {
                  const newRefs = extractRefs(data);
                  newRefs.forEach(refId => {
                    if (!visitedIds.has(refId) && !fetchedObjects.has(refId)) {
                      idsToFetch.add(refId);
                    }
                  });
                }
              }
            }
          });
        }
      } catch (e) {
        // Log error but continue (fail soft)
        if (this.debug) console.warn('[SpeckleMcp] Batch fetch failed', e);
        // If fetching root fails, we throw. 
        if (!fetchedObjects.has(objectId) && batchIds.includes(objectId)) {
          throw this.createError(`Failed to fetch root object: ${objectId}`);
        }
      }
    }

    return Array.from(fetchedObjects.values());
  }

  async getVersion(projectId: string, versionId: string): Promise<any> {
    if (this.debug) {
      // eslint-disable-next-line no-console
      console.debug('[Speckle] Fetch version via GraphQL', { projectId, versionId });
    }
    
    // We construct the query manually here for now as discussed
    const query = `query ProjectVersion($projectId: String!, $versionId: String!) {
        project(id: $projectId) {
            version(id: $versionId) {
                id
                message
                authorUser { id name avatar }
                createdAt
                sourceApplication
                referencedObject
            }
        }
    }`;
    const data = await this.makeGraphQLRequest(query, { projectId, versionId });
    return data?.project?.version;
  }

  async getModel(projectId: string, modelId: string): Promise<any> {
    const resp = await this.makeGraphQLRequest(queries.getModel, { projectId, modelId });
    return resp?.project?.model;
  }

  async inviteMember(projectId: string, email: string, role: string): Promise<any> {
    const resp = await this.makeGraphQLRequest(coreMutations.projectInvite, { projectId, email, role });
    return resp?.projectMutations?.invites?.create;
  }

  async createModel(projectId: string, name: string): Promise<any> {
    if (this.debug) {
      // eslint-disable-next-line no-console
      console.debug('[Speckle] Create Model', { projectId, name });
    }
    const resp = await this.makeGraphQLRequest(coreMutations.modelCreate, { projectId, name });
    this.invalidateCache(['project:', 'projects:', 'analysis:']);
    return resp?.modelMutations?.create;
  }



  async deleteVersion(projectId: string, modelId: string, versionId: string): Promise<boolean> {
    // modelId is accepted for API symmetry; the current API deletes versions by id within a project.
    void modelId;
    const resp = await this.makeGraphQLRequest(coreMutations.versionDelete, { projectId, versionIds: [versionId] });
    this.invalidateCache(['project:', 'projects:', 'analysis:', 'object:']);
    return !!resp?.versionMutations?.delete;
  }

  async createProject(name: string, description?: string, visibility?: string): Promise<any> {
    if (this.debug) {
      // eslint-disable-next-line no-console
      console.debug('[Speckle] Create Project', { name, description, visibility });
    }
    const input = { name, description, visibility };
    const resp = await this.makeGraphQLRequest(queries.createProject, { input });
    this.invalidateCache(['project:', 'projects:', 'analysis:', 'object:']);
    return resp?.projectMutations?.create;
  }

  async deleteProject(projectId: string): Promise<boolean> {
    const resp = await this.makeGraphQLRequest(mutations.deleteProject, { projectId });
    this.invalidateCache(['project:', 'projects:', 'analysis:', 'object:']);
    return resp?.projectMutations?.delete;
  }

  async updateProject(projectId: string, updates: { name?: string; description?: string; visibility?: string }): Promise<any> {
    const update = { id: projectId, ...updates };
    const resp = await this.makeGraphQLRequest(mutations.updateProject, { update });
    this.invalidateCache(['project:', 'projects:', 'analysis:', 'object:']);
    return resp?.projectMutations?.update;
  }

  async listProjectsWithMeta(limit: number = 100): Promise<{ items: any[]; totalCount: number }> {
    if (this.debug) {
      console.debug('[SpeckleTool] listProjects called with limit:', limit);
    }
    const resp = await this.makeGraphQLRequest(queries.listProjects, { limit });
    const rawItems = resp?.activeUser?.projects?.items || [];

    // SMART ENHANCEMENT: Pre-calculate detailed stats for the AI
    // efficiently without extra API calls (data is already there)
    const items = rawItems.map((p: any) => ({
      ...p,
      _smartWait: `Project '${p.name}' has ${p.models?.totalCount || 0} models. Use find_model to search within it.`
    }));
    const totalCount = resp?.activeUser?.projects?.totalCount ?? items.length;

    return { items, totalCount };
  }

  async listProjects(limit: number = 100): Promise<any[]> {
    const { items } = await this.listProjectsWithMeta(limit);
    return items;
  }

  async getProject(projectId: string, modelLimit: number = 20): Promise<any> {
    const resp = await this.makeGraphQLRequest(queries.getProject, { projectId, modelLimit });
    return resp?.project;
  }

  async searchProjects(query: string, limit: number): Promise<any[]> {
    // 1. Fetch recent projects for browsing
    const projects = await this.listProjects(limit);

    // 2. Filter by name/description
    const filtered = projects.filter((p: any) =>
      p.name.toLowerCase().includes(query.toLowerCase()) ||
      (p.description && p.description.toLowerCase().includes(query.toLowerCase()))
    );

    // 3. If query might be an ID (and not already found), try to fetch it directly
    // Speckle IDs are typically 10 chars.
    if (query && query.length >= 3 && !filtered.find((p: any) => p.id === query)) {
      try {
        const directProject = await this.getProject(query);
        if (directProject) {
          filtered.unshift(directProject);
        }
      } catch (e) {
        // Ignore specific fetch error (likely not an ID)
      }
    }

    return filtered;
  }

  /**
   * Universal Smart Resolution:
   * Resolves Project/Model/Version inputs which might be Names OR IDs into strict IDs.
   * hierarchy: Project -> Model -> Version
   */
  async resolveContext(projectInput?: string, modelInput?: string, versionInput?: string): Promise<{ projectId?: string, modelId?: string, versionId?: string }> {
      const result: { projectId?: string, modelId?: string, versionId?: string } = {};

      // 1. Resolve Project
      if (projectInput) {
          if (this.isValidSpeckleId(projectInput)) {
              result.projectId = projectInput;
          } else {
              // It's a name, find the project
              const search = await this.findProject(projectInput);
              if (!search.matches || search.matches.length === 0) {
                  const errorMsg = search.suggestions && search.suggestions.length > 0
                      ? `Project '${projectInput}' not found. Did you mean: ${search.suggestions.join(', ')}?`
                      : `Project '${projectInput}' not found. Please check the project name or use list_projects to see available projects.`;
                  throw new Error(errorMsg);
              }
              // Best match
              result.projectId = search.matches[0].projectId;
              this.log(`Resolved project '${projectInput}' -> ${search.matches[0].projectName} (score: ${search.matches[0].similarityScore})`);
          }
      } else if (modelInput && !this.isValidSpeckleId(modelInput)) {
          // PROJECT MISSING but Model Name provided?
          // Try GLOBAL Model Search to infer Project ID
          try {
             this.log(`Attempting Global Model Resolution for: ${modelInput}`);
             
             // Only search if it looks like a name (not ID)
             const modelSearch = await this.findModel(modelInput);
             
             if (modelSearch.matches && modelSearch.matches.length > 0) {
                 const best = modelSearch.matches[0];
                 this.log(`Resolved '${modelInput}' Global Match -> Project: ${best.projectName} (${best.projectId})`);
                 
                 result.projectId = best.projectId;
                 result.modelId = best.modelId;
             } else {
                 this.log(`Global Resolution failed for '${modelInput}' - No matches found`);
                 // Throw explicit error to tell user/agent WHY it failed
                 throw new Error(`Model '${modelInput}' could not be found in any of the latest 100 projects.`);
             }
          } catch (e) {
             const errMsg = e instanceof Error ? e.message : String(e);
             this.log(`Global Resolution Error for '${modelInput}'`, errMsg);
             throw e; // Propagate the specific error
          }
      }

      // 2. Resolve Model (needs projectId)
      if (modelInput && result.projectId && !result.modelId) {
          if (this.isValidSpeckleId(modelInput)) {
              result.modelId = modelInput;
          } else {
              // It's a name, find in project
              // We'll use listModels and fuzzy match
              const { calculateSimilarity } = await import('../utils/fuzzy');
              const models = await this.listModels(result.projectId, 100);
              
              let bestMatch: any = null;
              let bestScore = 0;

              for (const m of models) {
                  const score = calculateSimilarity(modelInput, m.name);
                  if (score > bestScore) {
                      bestScore = score;
                      bestMatch = m;
                  }
              }

              if (!bestMatch || bestScore < 0.4) {
                 throw new Error(`Model '${modelInput}' not found in project ID ${result.projectId}.`);
              }
              result.modelId = bestMatch.id;
          }
      }



      // 3. Resolve Version (needs projectId and modelId)
      // Versions are unique IDs, usually not "named" in the sense of user input besides "latest" or specific ID.
      // But if we wanted to support "Commit 123", we could. For now, strict ID or "latest" (handled elsewhere) is mostly what exists.
      // But let's assume versionInput is likely an ID.
      if (versionInput) {
          result.versionId = versionInput;
      }

      return result;
  }

  async getServerInfo(): Promise<any> {
    const resp = await this.makeGraphQLRequest(queries.serverInfo);
    return resp?.serverInfo;
  }

  private log(message: string, data?: any) {
    if (this.debug) {
      console.debug(`[SpeckleTool] ${message}`, data ? JSON.stringify(data) : '');
    }
  }

  /**
   * Intelligent Discovery: Find a model by name across recent projects.
   */
  async findModel(query: string, includeLatestVersion: boolean = false): Promise<any> {
    try {
      // SMART RESOLUTION 1: If it looks like an ID, try direct fetch first
      if (this.isValidSpeckleId(query)) {
          // Problem: We need projectId to fetch a model directly.
          // Since we don't have it, we have to search projects for this model ID.
          // However, if the user provided an ID, it's highly likely to be a model ID.
      }

      // Import fuzzy matching
      const { calculateSimilarity, getSuggestions } = await import('../utils/fuzzy');
      
      // 1. Fetch recent projects (limit 100 to ensure global reach)
      // Note: listProjects already includes nested models (limit 10 per project)
      const projects = await this.listProjects(100);
      
      // Debug log
      this.log(`Global Model Search for '${query}' across ${projects.length} projects`);

      const matches: any[] = [];
      const allModelNames: string[] = [];

      // 2. Iterate and match with fuzzy scoring
      for (const p of projects) {
          if (!p.models || !p.models.items) continue;
          
          for (const m of p.models.items) {
              allModelNames.push(m.name);
              
              const score = calculateSimilarity(query, m.name) || 
                            (m.displayName ? calculateSimilarity(query, m.displayName) : 0);
              
              if (score >= 0.6) { // 60% similarity threshold
                  this.log(`Found match: ${m.name} in ${p.name} (Score: ${score})`);
                  const match: any = {
                      projectId: p.id,
                      projectName: p.name,
                      modelId: m.id,
                      modelName: m.name,
                      displayName: m.displayName,
                      similarityScore: score
                  };
                  
                  // Optionally fetch latest version
                  if (includeLatestVersion) {
                      try {
                          const latestVersion = await this.getLatestVersion(p.id, m.id);
                          if (latestVersion) {
                              match.latestVersionId = latestVersion.id;
                              match.latestVersionMessage = latestVersion.message;
                              match.latestVersionCreatedAt = latestVersion.createdAt;
                          }
                      } catch (e) {
                          // Ignore version fetch errors
                      }
                  }
                  
                  matches.push(match);
              }
          }
      }

      // Sort by similarity score descending
      matches.sort((a, b) => b.similarityScore - a.similarityScore);

      // If no matches, provide suggestions
      const suggestions = matches.length === 0 ? getSuggestions(query, allModelNames, 3, 0.4) : [];
      
      if (matches.length === 0) {
           this.log(`No matches found for '${query}'. Suggestions:`, suggestions);
      }

      const ambiguity = this.buildAmbiguityInfo(matches, 'modelName');

      return {
          query,
          foundCount: matches.length,
          matches,
          ambiguous: ambiguity.ambiguous,
          ...(ambiguity.ambiguityWarning && { ambiguityWarning: ambiguity.ambiguityWarning }),
          ...(suggestions.length > 0 && {
              suggestions,
              message: `No exact matches found. Did you mean: ${suggestions.join(', ')}?`
          })
      };
    } catch (error) {
      this.log('Error in findModel', error);
      return {
          query,
          foundCount: 0,
          matches: [],
          error: `Failed to search models: ${error instanceof Error ? error.message : String(error)}`
      };
    }
  }

  /**
   * Get the latest version of a model
   */
  async getLatestVersion(projectId: string, modelId: string): Promise<any> {
    const versions = await this.getModelVersions(projectId, modelId, 1);
    return versions.length > 0 ? versions[0] : null;
  }

  /**
   * Intelligent Discovery: Find a project by name.
   */
  async findProject(query: string): Promise<any> {
    try {
      // SMART RESOLUTION 1: If it looks like an ID, try direct fetch first
      if (this.isValidSpeckleId(query)) {
          try {
              const directProject = await this.getProject(query);
              if (directProject) {
                  return {
                      query,
                      foundCount: 1,
                      matches: [{
                          projectId: directProject.id,
                          projectName: directProject.name,
                          description: directProject.description,
                          similarityScore: 1.0,
                          matchType: 'DIRECT_ID'
                      }]
                  };
              }
          } catch (e) {
              // Not found, fall back to search
          }
      }

      // Import fuzzy matching
      const { calculateSimilarity, getSuggestions } = await import('../utils/fuzzy');
      
      // Fetch recent projects (increased limit for better coverage)
      const projects = await this.listProjects(100);
      
      const matches: any[] = [];
      const allProjectNames: string[] = [];

      for (const p of projects) {
          allProjectNames.push(p.name);
          
          const score = calculateSimilarity(query, p.name) || 
                        (p.description ? calculateSimilarity(query, p.description) : 0);
          
          if (score >= 0.3) { // 30% similarity threshold (lower for short names like 'n8n')
              const match = {
                  projectId: p.id,
                  projectName: p.name,
                  description: p.description,
                  similarityScore: score
              };
              
              matches.push(match);
          }
      }

      // Sort by similarity score descending
      matches.sort((a, b) => b.similarityScore - a.similarityScore);

      // If no matches, provide suggestions
      const suggestions = matches.length === 0 ? getSuggestions(query, allProjectNames, 3, 0.4) : [];
      const ambiguity = this.buildAmbiguityInfo(matches, 'projectName');

      return {
          query,
          foundCount: matches.length,
          matches,
          ambiguous: ambiguity.ambiguous,
          ...(ambiguity.ambiguityWarning && { ambiguityWarning: ambiguity.ambiguityWarning }),
          ...(suggestions.length > 0 && {
              suggestions,
              message: `No exact matches found. Did you mean: ${suggestions.join(', ')}?`
          })
      };
    } catch (error) {
      return {
          query,
          foundCount: 0,
          matches: [],
          error: `Failed to search projects: ${error instanceof Error ? error.message : String(error)}`
      };
    }
  }

  async getModelVersions(projectId: string, modelId: string, limit: number = 20): Promise<any[]> {
    const resp = await this.makeGraphQLRequest(queries.getModelVersions, { projectId, modelId, limit });
    const versions = resp?.project?.model?.versions?.items || [];
    
    return versions;
  }

  /**
   * Compare two versions and return differences.
   */
  async compareVersions(projectId: string, _modelId: string, versionId1: string, versionId2: string): Promise<any> {
    const [v1, v2] = await Promise.all([
      this.getVersion(projectId, versionId1),
      this.getVersion(projectId, versionId2),
    ]);

    if (!v1 || !v2) {
      return {
        error: 'One or both versions not found',
        versionId1,
        versionId2,
        confidence: 'low',
      };
    }

    const timeDifferenceMs = new Date(v2.createdAt).getTime() - new Date(v1.createdAt).getTime();
    const diff: any = {
      versionId1,
      versionId2,
      version1: {
        id: v1.id,
        message: v1.message,
        createdAt: v1.createdAt,
        author: v1.authorUser?.name,
      },
      version2: {
        id: v2.id,
        message: v2.message,
        createdAt: v2.createdAt,
        author: v2.authorUser?.name,
      },
      changes: {
        messageChanged: v1.message !== v2.message,
        timeDifferenceMs,
        differentAuthors: v1.authorUser?.id !== v2.authorUser?.id,
      },
      confidence: 'medium',
    };

    try {
      const [obj1, obj2] = await Promise.all([
        this.getObjectMetadata(projectId, v1.referencedObject),
        this.getObjectMetadata(projectId, v2.referencedObject),
      ]);

      diff.objectComparison = {
        version1ChildCount: obj1.childCount || 0,
        version2ChildCount: obj2.childCount || 0,
        childCountDelta: (obj2.childCount || 0) - (obj1.childCount || 0),
      };
      diff.confidence = 'high';
    } catch (e) {
      // Metadata-only diff still useful
    }

    diff.summary = `Compared version ${versionId1} with ${versionId2}. The newer version is ${Math.round(timeDifferenceMs / 3600000)} hours later.`;
    diff.keyFindings = [
      diff.changes.messageChanged ? 'Version message changed.' : 'Version message stayed the same.',
      diff.changes.differentAuthors ? 'Different authors contributed to these versions.' : 'Both versions were authored by the same user.',
      diff.objectComparison
        ? `Child count delta: ${diff.objectComparison.childCountDelta}.`
        : 'Object-level delta was not available.',
    ];
    diff.nextActions = [
      'Use summarize_model for a higher-level model overview.',
      'Use extract_properties to inspect changed element properties.',
    ];

    return diff;
  }

  /**
   * Analyze the contents of a version/object to ground later LLM queries.
   */
  async analyzeContents(projectId: string, objectId: string): Promise<any> {
    const cacheKey = `analysis:${projectId}:${objectId}`;
    const cachedAnalysis = this.getCachedValue<any>(cacheKey);
    if (cachedAnalysis) {
      return cachedAnalysis;
    }

    const obj = await this.fetchObject(projectId, objectId);
    const typeCounts: Record<string, number> = {};
    const propertyMap: Record<string, Set<string>> = {};

    const analyze = (node: any) => {
      if (!node || typeof node !== 'object') return;

      const rawType = node.speckle_type || node.speckleType || 'Unknown';
      const simpleType = rawType.split('.').pop() || rawType;
      typeCounts[simpleType] = (typeCounts[simpleType] || 0) + 1;

      if (!propertyMap[simpleType]) propertyMap[simpleType] = new Set();
      Object.keys(node).forEach((key) => {
        if (key !== 'speckle_type' && key !== 'id' && key !== 'applicationId' && !key.startsWith('@') && !this.isRawGeometryPath(key)) {
          propertyMap[simpleType].add(key);
        }
        if (key === 'parameters' && node.parameters && typeof node.parameters === 'object') {
          Object.keys(node.parameters).forEach((pKey) => {
            if (!this.isRawGeometryPath(pKey)) propertyMap[simpleType].add(`parameters.${pKey}`);
          });
        }
      });

      if (node['@elements'] && Array.isArray(node['@elements'])) {
        node['@elements'].forEach(analyze);
      } else if (node.elements && Array.isArray(node.elements)) {
        node.elements.forEach(analyze);
      } else if (node.displayValue && Array.isArray(node.displayValue)) {
        node.displayValue.forEach(analyze);
      }
    };

    analyze(obj);

    const structure: any = {};
    for (const [type, props] of Object.entries(propertyMap)) {
      structure[type] = {
        count: typeCounts[type],
        availableProperties: Array.from(props).slice(0, 100),
      };
    }

    const commonTypes = Object.entries(structure)
      .map(([type, stats]: [string, any]) => ({ type, count: stats.count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 10);

    const allAvailableProperties = Array.from(
      new Set(commonTypes.flatMap((entry) => structure[entry.type]?.availableProperties || [])),
    ).slice(0, 25);

    const result = {
      objectId,
      summary: `Found ${Object.keys(structure).length} unique object types. Top type: ${commonTypes[0]?.type || 'Unknown'}.`,
      structure,
      commonTypes,
      availableTypeCount: Object.keys(structure).length,
      suggestedTypes: commonTypes.map((entry) => entry.type),
      suggestedProperties: allAvailableProperties,
      nextActions: [
        'Use find_elements_by_type to list typed BIM elements.',
        'Use extract_properties with one of the discovered property names.',
      ],
      confidence: 'high',
    };

    this.setCachedValue(cacheKey, result);
    return result;
  }

  private buildServerSideQueryFilters(
    normalizedTypeFilter: string,
    matchedTypes: string[],
    filters: Array<{ propertyPath: string; operator: string; value: any }> = [],
  ): Array<{ field: string; operator: string; value: any }> {
    const serverFilters = filters.map((filter) => ({
      field: filter.propertyPath,
      value: filter.value,
      operator: filter.operator === 'eq'
        ? '='
        : filter.operator === 'gt'
          ? '>'
          : filter.operator === 'lt'
            ? '<'
            : 'contains',
    }));

    if (normalizedTypeFilter && normalizedTypeFilter !== 'base') {
      serverFilters.unshift({
        field: 'speckle_type',
        operator: 'contains',
        value: matchedTypes[0] || normalizedTypeFilter,
      });
    }

    return serverFilters;
  }

  private async fetchFilteredObjectChildren(
    projectId: string,
    objectId: string,
    selectFields: string[],
    queryFilters: Array<{ field: string; operator: string; value: any }> = [],
  ): Promise<any[] | null> {
    const cacheKey = `children:${projectId}:${objectId}:${JSON.stringify(selectFields)}:${JSON.stringify(queryFilters)}`;
    const cachedChildren = this.getCachedValue<any[]>(cacheKey);
    if (cachedChildren) {
      return cachedChildren;
    }

    const attempts = [
      { query: queryFilters.length > 0 ? queryFilters : undefined, select: selectFields },
      { query: undefined, select: selectFields },
    ];

    for (let index = 0; index < attempts.length; index++) {
      const attempt = attempts[index];
      if (index === 1 && queryFilters.length === 0) break;

      try {
        const response = await this.makeGraphQLRequest(queries.getFilteredObjectChildren, {
          streamId: projectId,
          objectId,
          query: attempt.query,
          select: attempt.select,
        });

        const objects = response?.stream?.object?.children?.objects || [];
        this.setCachedValue(cacheKey, objects);
        return objects;
      } catch (error) {
        if (this.debug) {
          // eslint-disable-next-line no-console
          console.warn('[Speckle] Server-side filtered extraction failed, trying fallback', {
            projectId,
            objectId,
            queryFilters: attempt.query,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    }

    return null;
  }

  /**
   * Extract specific values from objects of a certain type using grounded property discovery.
   * Prefers server-side GraphQL filtering with fallback to local traversal.
   */
  async extractProperties(
    projectId: string,
    objectId: string,
    typeFilter: string,
    propertyPaths: string[] = [],
    filters?: Array<{ propertyPath: string; operator: string; value: any }>,
    limit: number = 100,
  ): Promise<any> {
    const groundedAnalysis = await this.analyzeContents(projectId, objectId);
    const normalizedTypeFilter = this.normalizeTypeFilter(typeFilter);
    const lowerTypeFilter = normalizedTypeFilter.toLowerCase();

    const availableTypes = Object.keys(groundedAnalysis.structure || {});
    const matchedTypes = availableTypes.filter((type) => {
      const lowerType = type.toLowerCase();
      return lowerType.includes(lowerTypeFilter) || lowerTypeFilter.includes(lowerType);
    });

    const availableProperties = Array.from(new Set(
      matchedTypes.flatMap((type) => groundedAnalysis.structure?.[type]?.availableProperties || []),
    ));

    const requestedPropertyPaths = propertyPaths.length > 0
      ? propertyPaths
      : ['name', 'level', 'category', 'family', 'volume', 'area'];
    const blockedGeometryPaths = requestedPropertyPaths.filter((path) => this.isRawGeometryPath(path));
    const defaultPropertyPaths = requestedPropertyPaths.filter((path) => !this.isRawGeometryPath(path));

    const { resolvedPaths, unresolvedPaths } = this.expandPropertyPaths(defaultPropertyPaths, availableProperties);
    const finalPropertyPaths = (resolvedPaths.length > 0 ? resolvedPaths : defaultPropertyPaths)
      .filter((path) => !this.isRawGeometryPath(path));
    const normalizedFilters = (filters || [])
      .filter((filter) => !this.isRawGeometryPath(filter.propertyPath))
      .map((filter) => ({
        ...filter,
        propertyPath: this.expandPropertyPaths([filter.propertyPath], availableProperties).resolvedPaths[0] || filter.propertyPath,
      }));

    if (matchedTypes.length === 0) {
      return {
        summary: `No object types matched '${typeFilter}'.`,
        count: 0,
        items: [],
        availableTypes: groundedAnalysis.suggestedTypes,
        nextActions: ['Use analyze_contents to inspect the actual object types in the model.'],
        confidence: 'low',
      };
    }

    const resolvePath = (node: any, path: string) => {
      const parts = path.split('.');
      let val = node;
      for (const part of parts) {
        if (val && typeof val === 'object' && part in val) {
          val = val[part];
        } else {
          return undefined;
        }
      }
      return val;
    };

    const matchesNode = (node: any) => {
      const rawType = String(node?.speckle_type || node?.speckleType || '').toLowerCase();
      const simpleType = rawType.split('.').pop() || rawType;
      const matchesType = rawType.includes(lowerTypeFilter) || simpleType.includes(lowerTypeFilter);
      if (!matchesType) return false;

      for (const filter of normalizedFilters) {
        const val = resolvePath(node, filter.propertyPath);
        if (filter.operator === 'eq' && val != filter.value) return false;
        if (filter.operator === 'gt' && !(Number(val) > Number(filter.value))) return false;
        if (filter.operator === 'lt' && !(Number(val) < Number(filter.value))) return false;
        if (filter.operator === 'contains' && !String(val).toLowerCase().includes(String(filter.value).toLowerCase())) return false;
      }

      return true;
    };

    const projectSelectFields = Array.from(new Set([
      'speckle_type',
      'type',
      ...finalPropertyPaths,
      ...normalizedFilters.map((filter) => filter.propertyPath),
    ]));
    const serverQueryFilters = this.buildServerSideQueryFilters(normalizedTypeFilter, matchedTypes, normalizedFilters);

    const serverObjects = await this.fetchFilteredObjectChildren(
      projectId,
      objectId,
      projectSelectFields,
      serverQueryFilters,
    );

    const mapNodeToResult = (node: any) => {
      const extracted: any = { id: node.id, _type: node.speckle_type || node.speckleType };
      let hasData = false;

      finalPropertyPaths.forEach((path) => {
        if (this.isRawGeometryPath(path)) return; // defense-in-depth; should already be filtered out
        const val = resolvePath(node, path);
        if (val !== undefined) {
          extracted[path] = val;
          hasData = true;
        }
      });

      return hasData ? extracted : null;
    };

    let results: any[] = [];
    let extractionMode: 'server-side' | 'local-fallback' = 'server-side';

    if (serverObjects !== null) {
      results = serverObjects
        .map((entry: any) => ({ id: entry.id, ...(entry.data || {}) }))
        .filter(matchesNode)
        .map(mapNodeToResult)
        .filter((item: any) => item !== null)
        .slice(0, limit);
    }

    if (serverObjects === null || (results.length === 0 && normalizedFilters.length === 0)) {
      extractionMode = 'local-fallback';
      const obj = await this.fetchObject(projectId, objectId);
      const localResults: any[] = [];

      const traverse = (node: any) => {
        if (!node || typeof node !== 'object' || localResults.length >= limit) return;

        if (matchesNode(node)) {
          const mapped = mapNodeToResult(node);
          if (mapped) localResults.push(mapped);
        }

        if (node['@elements'] && Array.isArray(node['@elements'])) {
          node['@elements'].forEach(traverse);
        } else if (node.elements && Array.isArray(node.elements)) {
          node.elements.forEach(traverse);
        } else if (node.displayValue && Array.isArray(node.displayValue)) {
          node.displayValue.forEach(traverse);
        }
      };

      traverse(obj);
      results = localResults;
    }

    const blockedNote = blockedGeometryPaths.length > 0
      ? ` Blocked raw geometry field(s) [${blockedGeometryPaths.join(', ')}] — this operation returns metadata only.`
      : '';

    return {
      summary: (results.length > 0
        ? `Found ${results.length} '${normalizedTypeFilter}' elements with grounded properties using ${extractionMode === 'server-side' ? 'server-side filtering' : 'local fallback'}.`
        : `No '${normalizedTypeFilter}' elements matched the requested property filters.`) + blockedNote,
      query: {
        requestedTypeFilter: typeFilter,
        resolvedTypeFilter: normalizedTypeFilter,
        propertyPaths: defaultPropertyPaths,
        resolvedPropertyPaths: finalPropertyPaths,
        filters: normalizedFilters,
        mode: extractionMode,
      },
      availableProperties: availableProperties.slice(0, 25),
      unresolvedPropertyPaths: unresolvedPaths,
      blockedGeometryPaths: blockedGeometryPaths.length > 0 ? blockedGeometryPaths : undefined,
      count: results.length,
      items: results,
      nextActions: [
        'Use detect_common_bim_properties to discover additional fields.',
        'Use compare_latest_versions to inspect model changes over time.',
        ...(blockedGeometryPaths.length > 0
          ? ['Use get_object_summary for aggregate geometry stats (vertex/face counts, bounding box) instead of raw geometry.']
          : []),
      ],
      confidence: extractionMode === 'server-side' && unresolvedPaths.length === 0 ? 'high' : 'medium',
    };
  }

  async summarizeModel(projectQuery: string, modelQuery: string): Promise<any> {
    const resolved = await this.resolveContext(projectQuery, modelQuery);
    if (!resolved.projectId || !resolved.modelId) {
      throw this.createError('Could not resolve the model context for summarize_model.');
    }

    const [project, model, latest] = await Promise.all([
      this.getProject(resolved.projectId, 20),
      this.getModel(resolved.projectId, resolved.modelId),
      this.getLatestVersion(resolved.projectId, resolved.modelId),
    ]);

    const analysis = latest?.referencedObject
      ? await this.analyzeContents(resolved.projectId, latest.referencedObject)
      : null;

    return {
      projectId: resolved.projectId,
      modelId: resolved.modelId,
      projectName: project?.name,
      modelName: model?.name,
      latestVersion: latest
        ? {
            id: latest.id,
            message: latest.message,
            createdAt: latest.createdAt,
            sourceApplication: latest.sourceApplication,
          }
        : null,
      topTypes: analysis?.commonTypes || [],
      summary: `Model '${model?.name || resolved.modelId}' in project '${project?.name || resolved.projectId}' has ${analysis?.availableTypeCount || 0} discovered object types.`,
      nextActions: [
        'Use find_elements_by_type to inspect a specific category such as walls or rooms.',
        'Use compare_latest_versions to understand what changed most recently.',
      ],
      confidence: latest ? 'high' : 'medium',
    };
  }

  async compareLatestVersions(projectId: string, modelId: string): Promise<any> {
    const versions = await this.getModelVersions(projectId, modelId, 2);
    if (versions.length < 2) {
      return {
        summary: 'At least two versions are required to compare latest changes.',
        count: versions.length,
        confidence: 'low',
      };
    }

    const comparison = await this.compareVersions(projectId, modelId, versions[1].id, versions[0].id);
    return {
      ...comparison,
      comparedVersionIds: [versions[1].id, versions[0].id],
      summary: `Compared the previous version (${versions[1].id}) with the latest version (${versions[0].id}).`,
    };
  }

  async findElementsByType(projectId: string, objectId: string, typeFilter: string, limit: number = 50): Promise<any> {
    return this.extractProperties(
      projectId,
      objectId,
      typeFilter,
      ['name', 'level', 'category', 'family', 'volume', 'area'],
      undefined,
      limit,
    );
  }

  async findElementsByProperty(
    projectId: string,
    objectId: string,
    propertyPath: string,
    value: any,
    operator: string = 'eq',
    typeFilter: string = 'base',
    limit: number = 50,
  ): Promise<any> {
    return this.extractProperties(
      projectId,
      objectId,
      typeFilter,
      ['name', propertyPath, 'category', 'level'],
      [{ propertyPath, operator, value }],
      limit,
    );
  }

  async detectCommonBimProperties(projectId: string, objectId: string, typeFilter?: string): Promise<any> {
    const analysis = await this.analyzeContents(projectId, objectId);
    const filteredEntries = Object.entries(analysis.structure || {}).filter(([type]) => {
      if (!typeFilter) return true;
      const lowerType = type.toLowerCase();
      const lowerFilter = this.normalizeTypeFilter(typeFilter).toLowerCase();
      return lowerType.includes(lowerFilter) || lowerFilter.includes(lowerType);
    });

    const rankedProperties = Array.from(new Set(
      filteredEntries.flatMap(([, stats]: [string, any]) => stats.availableProperties || []),
    )).slice(0, 30);

    return {
      summary: `Detected ${rankedProperties.length} common BIM properties${typeFilter ? ` for '${typeFilter}'` : ''}.`,
      typeFilter: typeFilter || null,
      properties: rankedProperties,
      basedOnTypes: filteredEntries.map(([type]) => type),
      nextActions: ['Use extract_properties with one or more of these property names.'],
      confidence: rankedProperties.length > 0 ? 'high' : 'low',
    };
  }

  /**
   * High-level summary of a model's content (latest version).
   * Smartly resolves Project/Model names to IDs if needed.
   */
  async getModelContent(projectQuery: string, modelQuery: string): Promise<string[]> {
      let projectId = projectQuery;
      let modelId = modelQuery;
      let projectName = projectQuery;

      if (!this.isValidSpeckleId(projectId)) {
          const projectSearch = await this.findProject(projectId);
          if (!projectSearch.matches || projectSearch.matches.length === 0) {
              throw this.createError(`Project '${projectId}' not found.`);
          }
          projectId = projectSearch.matches[0].projectId;
          projectName = projectSearch.matches[0].projectName;
      }

      if (!this.isValidSpeckleId(modelId)) {
          const { calculateSimilarity } = await import('../utils/fuzzy');
          const models = await this.listModels(projectId, 100);
          let bestMatch: any = null;
          let bestScore = 0;

          for (const m of models) {
               const score = calculateSimilarity(modelQuery, m.name);
               if (score > bestScore) {
                   bestScore = score;
                   bestMatch = m;
               }
          }

          if (!bestMatch || bestScore < 0.4) {
               throw this.createError(`Model '${modelQuery}' not found in project '${projectName}'.`);
          }
          
          modelId = bestMatch.id;
      }

      const latest = await this.getLatestVersion(projectId, modelId);
      if (!latest) {
          throw new Error(`Model '${modelQuery}' (ID: ${modelId}) has no versions.`);
      }

      const analysis = await this.analyzeContents(projectId, latest.referencedObject);

      return Object.entries(analysis.structure)
          .map(([type, stats]: [string, any]) => ({ type, count: stats.count }))
          .sort((a, b) => b.count - a.count)
          .map((item, index) => `${index + 1}. ${item.type}: ${item.count}`);
  }

  async deleteModel(projectId: string, modelId: string): Promise<boolean> {
    const resp = await this.makeGraphQLRequest(coreMutations.modelDelete, { projectId, id: modelId });
    this.invalidateCache(['project:', 'projects:', 'analysis:', 'object:']);
    return resp?.modelMutations?.delete;
  }



  async updateModel(projectId: string, modelId: string, name?: string, description?: string): Promise<any> {
    const resp = await this.makeGraphQLRequest(coreMutations.modelUpdate, { projectId, id: modelId, name, description });
    this.invalidateCache(['project:', 'projects:', 'analysis:', 'object:']);
    return resp?.modelMutations?.update;
  }

  async updateVersion(projectId: string, modelId: string, versionId: string, message: string): Promise<any> {
    void modelId; // versions are addressed by id within a project
    const resp = await this.makeGraphQLRequest(coreMutations.versionUpdate, { projectId, versionId, message });
    this.invalidateCache(['project:', 'projects:', 'analysis:', 'object:']);
    return resp?.versionMutations?.update;
  }

  // Comments (backed by Speckle Issues; legacy comment threads are used only on older servers)
  async getProjectComments(projectId: string, limit: number): Promise<any[]> {
    const resp = await this.makeGraphQLRequestWithFallback(
      coreQueries.projectComments,
      { projectId, limit },
      legacyQueries.projectComments,
    );
    return resp?.project?.issues?.items || [];
  }

  async resolveComment(projectId: string, commentId: string, resolved: boolean = true): Promise<any> {
    const resp = await this.makeGraphQLRequestWithFallback(
      coreMutations.commentSetStatus,
      { projectId, issueId: commentId, status: resolved ? 'resolved' : 'open' },
      legacyMutations.commentArchive,
      { projectId, commentId, archived: resolved },
    );
    const updated = resp?.projectMutations?.issues?.updateIssue;
    return { success: resp?.projectMutations ? !!updated : !!resp?.commentMutations?.archive, commentId, resolved, status: updated?.status };
  }

  async editComment(projectId: string, commentId: string, text: string): Promise<any> {
    const resp = await this.makeGraphQLRequestWithFallback(
      coreMutations.commentEdit,
      { projectId, issueId: commentId, description: buildTipTapDoc(text) },
      legacyMutations.commentEdit,
      { projectId, commentId, content: buildTipTapDoc(text) },
    );
    return resp?.projectMutations?.issues?.updateIssue ?? resp?.commentMutations?.edit;
  }

  async getProjectTeam(projectId: string): Promise<any> {
    const resp = await this.makeGraphQLRequest(coreQueries.getProjectTeam, { projectId });
    const project = resp?.project;
    if (!project) throw this.createError(`Project ${projectId} not found.`);
    const members = (project.team || []).map((m: any) => ({
      userId: m.user?.id ?? m.id,
      name: m.user?.name,
      company: m.user?.company || undefined,
      role: m.role,
    }));
    const pendingInvites = (project.invitedTeam || []).map((i: any) => ({ inviteId: i.inviteId, invitee: i.user?.name ?? i.title }));
    return { project: project.name, yourRole: project.role, memberCount: members.length, members, pendingInvites };
  }

  async getProjectActivity(projectId: string, days?: number, limit?: number): Promise<any> {
    const take = Math.min(Math.max(Math.floor(Number(limit)) || 50, 1), 200);
    const resp = await this.makeGraphQLRequest(coreQueries.projectActivity, { projectId, limit: take });
    const all = resp?.project?.versions?.items || [];
    const windowDays = Number(days);
    const cutoff = Number.isFinite(windowDays) && windowDays > 0 ? Date.now() - windowDays * 86_400_000 : 0;
    const versions = all.filter((v: any) => new Date(v.createdAt).getTime() >= cutoff);

    const count = (key: (v: any) => string | undefined) => {
      const tally = new Map<string, number>();
      for (const v of versions) {
        const k = key(v) || 'Unknown';
        tally.set(k, (tally.get(k) ?? 0) + 1);
      }
      return [...tally.entries()].map(([name, versionsCount]) => ({ name, versions: versionsCount })).sort((a, b) => b.versions - a.versions);
    };

    return {
      totalVersions: resp?.project?.versions?.totalCount ?? all.length,
      returned: versions.length,
      ...(cutoff > 0 && { sinceDays: windowDays }),
      byAuthor: count((v) => v.authorUser?.name),
      byModel: count((v) => v.model?.name),
      recent: versions.slice(0, 15).map((v: any) => ({
        versionId: v.id,
        model: v.model?.name,
        author: v.authorUser?.name,
        message: v.message || undefined,
        createdAt: v.createdAt,
        sourceApplication: v.sourceApplication || undefined,
      })),
    };
  }

  async createComment(input: { projectId?: string; text?: string; resourceIdString?: string }): Promise<any> {
    const { projectId, text, resourceIdString } = input || {};
    if (!projectId || !text) throw this.createError('create_comment requires params.input = { projectId, text, resourceIdString? }');
    const resp = await this.makeGraphQLRequestWithFallback(
      coreMutations.commentCreate,
      { projectId, title: issueTitle(text), description: buildTipTapDoc(text), resourceIdString: resourceIdString || null },
      legacyMutations.commentCreate,
      { projectId, content: buildTipTapDoc(text), resourceIdString },
    );
    return resp?.projectMutations?.issues?.createIssue ?? resp?.commentMutations?.create;
  }

  async replyToComment(input: { projectId?: string; commentId?: string; text?: string }): Promise<any> {
    const { projectId, commentId, text } = input || {};
    if (!projectId || !commentId || !text) throw this.createError('reply_comment requires params.input = { projectId, commentId, text }');
    const resp = await this.makeGraphQLRequestWithFallback(
      coreMutations.commentReply,
      { projectId, issueId: commentId, description: buildTipTapDoc(text) },
      legacyMutations.commentReply,
      { projectId, threadId: commentId, content: buildTipTapDoc(text) },
    );
    return resp?.projectMutations?.issues?.createReply ?? resp?.commentMutations?.reply;
  }

  async makeGraphQLRequest(query: string, variables?: any): Promise<any> {
    // A single blip (timeout, connection reset, upstream 5xx) shouldn't fail a whole agent turn.
    // GraphQL business errors (validation, auth, ...) are not retried: they would fail identically.
    const maxAttempts = 2;
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.transport.makeGraphQLRequest(query, variables);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const transient = /econnreset|etimedout|eai_again|enotfound|\btimeout\b|socket hang up|\b502\b|\b503\b|\b504\b/i.test(message);
        if (!transient || attempt >= maxAttempts) throw error;
        await new Promise((resolve) => setTimeout(resolve, 300 * attempt));
      }
    }
  }

  /** Runs the current operation, falling back to the legacy one on servers whose schema lacks it. */
  private makeGraphQLRequestWithFallback(query: string, variables: any, legacyQuery: string, legacyVariables: any = variables): Promise<any> {
    return this.transport.makeGraphQLRequestWithFallback(query, variables, legacyQuery, legacyVariables);
  }

  /**
   * Safe wrapper to throw NodeOperationError if possible, or standard Error otherwise.
   * This is necessary because ILoadOptionsFunctions might not expose getNode().
   */
  private createError(message: string, details?: any): Error {
    const ef = this.executeFunctions as any;
    if (typeof ef.getNode === 'function') {
      try {
        const node = ef.getNode();
        return new SpeckleError(node, message, details);
      } catch (e) {
        // failed to get node
      }
    }
    return new Error(`${message} ${details ? JSON.stringify(details) : ''}`);
  }
  async createCommit(projectId: string, objectId: string, message?: string, modelName: string = 'main'): Promise<string> {
    // Ensure the model exists, then create a version on it.
    const project = await this.getProject(projectId);
    const models = project.models?.items || [];
    let model = models.find((m: any) => m.name === modelName);
    if (!model) model = await this.createModel(projectId, modelName);

    const resp = await this.makeGraphQLRequest(coreMutations.versionCreate, {
      projectId,
      modelId: model.id,
      objectId,
      message: message || 'Created via n8n',
    });
    this.invalidateCache(['project:', 'projects:', 'analysis:', 'object:']);
    return resp?.versionMutations?.create?.id;
  }

  async globalSearch(query: string, limit: number): Promise<any[]> {
    // Search Projects
    const projects = await this.searchProjects(query, limit);
    const results = projects.map(p => ({
      type: 'project',
      id: p.id,
      name: p.name,
      description: p.description,
      url: `${this.credentials.serverUrl}/projects/${p.id}`,
      score: 1 // basic scoring
    }));

    // Search Models (requires project context, but we can search across all user projects if we want to be thorough)
    // For now, let's limit scope to "search projects" as primary, but if the user wants "global"
    // we might need to iterate valid projects? That's too expensive.
    // Speckle API doesn't have a global "search everything" endpoint yet.
    // So "globalSearch" will primarily be "Search Projects" + "Search Models in those Projects" (if reasonable number).
    
    // Heuristic: If we found specific projects, maybe search inside them?
    // Optimization: Just return projects for now, as that's the entry point. 
    // BUT we can check if the query looks like a Model ID or Version ID.
    // It's already handled in searchProjects for Project IDs.
    
    // Let's refine: "Global Search" for this Agent means finding the right entry point.
    // If we only find projects, that's fine. 
    // But we can also add a "hint" to the AI.
    
    return results;
  }
  // === GEOMETRY AWARE METHODS ===

  private hasGeometry(obj: any): boolean {
    const geoFields = ['vertices', 'faces', 'points', 'mesh', 'brep', 'curve', 'displayValue'];
    return geoFields.some(f => obj[f] && (Array.isArray(obj[f]) ? obj[f].length > 0 : true));
  }

  private analyzeGeometry(obj: any): any {
    const summary: any = { 
      type: obj.speckle_type,
      hasGeometry: this.hasGeometry(obj)
    };
    
    if (obj.vertices) summary.vertexCount = Math.floor(obj.vertices.length / 3);
    if (obj.faces) summary.faceCount = Math.floor(obj.faces.length / 4);
    if (obj.points) summary.pointCount = obj.points.length;
    if (obj.bbox) summary.boundingBox = obj.bbox;
    if (obj.area) summary.area = obj.area;
    if (obj.volume) summary.volume = obj.volume;
    if (obj.length) summary.length = obj.length;
    
    return summary;
  }

  private getSimpleProperties(obj: any): Record<string, any> {
    const props: Record<string, any> = {};
    const ignoreKeys = ['id', 'speckle_type', 'applicationId', 'vertices', 'faces', 
                        'points', '__closure', '@elements', 'units', 'totalChildrenCount'];
    
    for (const [key, value] of Object.entries(obj)) {
      if (!ignoreKeys.includes(key) && !key.startsWith('_') && !key.startsWith('@')) {
        if (typeof value !== 'object' || value === null) {
          props[key] = value;
        }
      }
    }
    
    return props;
  }

  async getObjectMetadata(projectId: string, objectId: string): Promise<any> {
    const obj = await this.fetchObject(projectId, objectId);
    const metadata = {
      id: obj.id,
      speckle_type: obj.speckle_type,
      applicationId: obj.applicationId,
      units: obj.units,
      totalChildrenCount: obj.totalChildrenCount,
      
      // Reference info only
      childIds: obj['@elements']?.slice(0, 5) || [],
      childCount: obj['@elements']?.length || 0,
      
      // Size info
      hasGeometry: this.hasGeometry(obj),
      estimatedSizeBytes: JSON.stringify(obj).length,
      
      // Custom properties (non-geometry)
      properties: this.getSimpleProperties(obj)
    };

    return metadata;
  }

  async getObjectSummary(projectId: string, objectId: string): Promise<any> {
    const metadata = await this.getObjectMetadata(projectId, objectId);
    const obj = await this.fetchObject(projectId, objectId);
    
    return {
      ...metadata,
      geometrySummary: this.analyzeGeometry(obj)
    };
  }

  async getObjectFull(projectId: string, objectId: string, maxSizeKB: number = 100): Promise<any> {
    const obj = await this.fetchObject(projectId, objectId);
    const sizeBytes = JSON.stringify(obj).length;
    const sizeKB = Math.round(sizeBytes / 1024);
    
    if (sizeKB > maxSizeKB) {
      return {
        error: 'Object too large',
        sizeKB,
        maxAllowedKB: maxSizeKB,
        suggestion: `Use get_object_metadata or get_object_summary instead. Or increase maxSizeKB (current: ${maxSizeKB})`
      };
    }

    return {
      object: obj,
      _warning: `Full geometry loaded. Size: ${sizeKB}KB. Consider using get_object_metadata for metadata-only.`,
      _sizeKB: sizeKB
    };
  }

  async getObjectTree(projectId: string, objectId: string, depth: number = 1): Promise<any> {
    if (depth > 3) depth = 3; // Safety limit
    
    const root = await this.getObjectMetadata(projectId, objectId);
    
    if (depth > 0 && root.childIds?.length > 0) {
      const childLimit = Math.min(root.childIds.length, 10);
      const children = await Promise.all(
        root.childIds.slice(0, childLimit).map(async (cId: string | any) => {
            const realId = (cId as any).referencedId || (cId as any).id || (typeof cId === 'string' ? cId : null);
            if (!realId) return { error: "Invalid child reference" };

            const child = await this.getObjectMetadata(projectId, realId);
            
            if (depth > 1 && child.childIds?.length > 0) {
              const subTree = await this.getObjectTree(projectId, realId, depth - 1);
              child.children = subTree.tree.children;
            }
            return child;
        })
      );
      
      root.children = children;
      root._note = childLimit < root.childCount ? 
        `Showing ${childLimit} of ${root.childCount} children` : null;
    }
    
    return { tree: root };
  }

  // === HELPERS FOR TOOL MAPPING ===
  async listModels(projectId: string, limit: number = 20): Promise<any[]> {
    const project = await this.getProject(projectId, limit);
    return project?.models?.items || [];
  }

  async listVersions(projectId: string, modelId: string, limit: number = 20): Promise<any[]> {
    return this.getModelVersions(projectId, modelId, limit);
  }

  async getObject(projectId: string, objectId: string): Promise<any> {
      return this.fetchObject(projectId, objectId);
  }

  // Phase 2: Automated Data Analysis & Insights

  /**
   * Flatten a Speckle object tree into a list of element nodes, following the
   * same `@elements`/`elements`/`displayValue` traversal used by analyzeContents.
   */
  private flattenObjectTree(rootObject: any, limit: number = 1000): any[] {
    const elements: any[] = [];

    const visit = (node: any) => {
      if (!node || typeof node !== 'object' || elements.length >= limit) return;
      elements.push(node);

      if (node['@elements'] && Array.isArray(node['@elements'])) {
        node['@elements'].forEach(visit);
      } else if (node.elements && Array.isArray(node.elements)) {
        node.elements.forEach(visit);
      } else if (node.displayValue && Array.isArray(node.displayValue)) {
        node.displayValue.forEach(visit);
      }
    };
    visit(rootObject);

    return elements;
  }

  /**
   * Fetch the latest version's real object tree and flatten it into a list of
   * element nodes (not the human-readable summary strings from getModelContent).
   * The analyzers need actual `speckle_type`/`parameters`/`geometry` data to work.
   */
  private async fetchModelElementsForAnalysis(projectId: string, modelId: string, limit: number = 1000): Promise<any[]> {
    const latest = await this.getLatestVersion(projectId, modelId);
    if (!latest) throw new Error(`No versions found for model ${modelId}`);

    const rootObject = await this.fetchObject(projectId, latest.referencedObject);
    return this.flattenObjectTree(rootObject, limit);
  }

  async analyzeModelData(projectId: string, modelId: string, includeHistorical: boolean = false): Promise<any> {
    try {
      // Get real model elements and metadata
      const modelElements = await this.fetchModelElementsForAnalysis(projectId, modelId);
      const modelInfo = await this.getModel(projectId, modelId);

      // Get historical data if requested
      let historicalData: any[] = [];
      if (includeHistorical) {
        const versions = await this.getModelVersions(projectId, modelId, 5);
        historicalData = await Promise.all(
          versions.slice(0, 3).map(async (version: any) => {
            try {
              return await this.getVersion(projectId, version.id);
            } catch (e) {
              return null;
            }
          })
        ).then(results => results.filter(r => r !== null));
      }

      // Perform automated analysis
      const analysis = await this.dataAnalyzer.analyzeModelData(
        modelElements,
        modelInfo,
        historicalData
      );

      return {
        modelId,
        projectId,
        analysis,
        metadata: {
          analyzedAt: new Date().toISOString(),
          includeHistorical,
          historicalVersions: historicalData.length,
          elementsAnalyzed: modelElements.length,
        },
      };
    } catch (error) {
      throw this.createError(`Failed to analyze model data: ${error}`);
    }
  }

  async detectAnomalies(projectId: string, modelId: string): Promise<any> {
    try {
      // Get real model elements and metadata for anomaly detection
      const modelElements = await this.fetchModelElementsForAnalysis(projectId, modelId);
      const modelInfo = await this.getModel(projectId, modelId);

      // Focus analysis on anomalies
      const analysis = await this.dataAnalyzer.analyzeModelData(modelElements, modelInfo);

      return {
        modelId,
        projectId,
        anomalies: analysis.anomalies,
        anomalyCount: analysis.anomalies.length,
        severityBreakdown: {
          critical: analysis.anomalies.filter(a => a.severity === 'critical').length,
          high: analysis.anomalies.filter(a => a.severity === 'high').length,
          medium: analysis.anomalies.filter(a => a.severity === 'medium').length,
          low: analysis.anomalies.filter(a => a.severity === 'low').length,
        },
        recommendations: analysis.recommendations,
      };
    } catch (error) {
      throw this.createError(`Failed to detect anomalies: ${error}`);
    }
  }

  async detectChanges(projectId: string, modelId: string, previousVersionId?: string): Promise<any> {
    try {
      // Get current version
      const currentVersion = await this.getLatestVersion(projectId, modelId);
      if (!currentVersion) {
        throw new Error('No versions found for model');
      }

      // Get previous version (either specified or second latest)
      let previousVersion: any;
      if (previousVersionId) {
        previousVersion = await this.getVersion(projectId, previousVersionId);
      } else {
        const versions = await this.getModelVersions(projectId, modelId, 2);
        if (versions.length >= 2) {
          previousVersion = await this.getVersion(projectId, versions[1].id);
        }
      }

      if (!previousVersion) {
        return {
          error: 'No previous version available for comparison',
          currentVersion: currentVersion.id,
        };
      }

      // Fetch and flatten the real object trees for both versions so the
      // analyzer compares actual elements, not just version metadata.
      const [currentElements, previousElements] = await Promise.all([
        this.fetchObject(projectId, currentVersion.referencedObject).then((root) => this.flattenObjectTree(root)),
        this.fetchObject(projectId, previousVersion.referencedObject).then((root) => this.flattenObjectTree(root)),
      ]);

      // Perform change detection
      const changeAnalysis = await this.dataAnalyzer.detectChanges(
        currentElements,
        previousElements,
        { includeGeometry: true, includeProperties: true }
      );

      return {
        modelId,
        projectId,
        currentVersion: currentVersion.id,
        previousVersion: previousVersion.id,
        changes: changeAnalysis,
      };
    } catch (error) {
      throw this.createError(`Failed to detect changes: ${error}`);
    }
  }

  async generateInsights(projectId: string, modelId: string): Promise<any> {
    try {
      // Get real model elements and metadata for insight generation
      const modelElements = await this.fetchModelElementsForAnalysis(projectId, modelId);
      const modelInfo = await this.getModel(projectId, modelId);

      // Generate insights
      const analysis = await this.dataAnalyzer.analyzeModelData(modelElements, modelInfo);

      return {
        modelId,
        projectId,
        insights: analysis.insights,
        keyMetrics: {
          totalElements: analysis.stats.totalElements,
          elementTypes: analysis.stats.elementTypeCount,
          anomaliesDetected: analysis.anomalies.length,
        },
        patterns: analysis.insights.filter(i => i.includes('pattern') || i.includes('trend')),
        recommendations: analysis.recommendations,
      };
    } catch (error) {
      throw this.createError(`Failed to generate insights: ${error}`);
    }
  }

  async getPredictiveSuggestions(recentOperations?: any[], context?: any): Promise<any> {
    try {
      // Use NLP processor context if available, otherwise use provided data
      const operations = recentOperations || [];
      const currentContext = context || {};

      // Generate predictive suggestions
      const suggestions = this.dataAnalyzer.generateSuggestions(operations, currentContext);

      return {
        suggestions,
        count: suggestions.length,
        basedOn: {
          recentOperations: operations.length,
          contextProvided: Object.keys(currentContext).length > 0,
        },
      };
    } catch (error) {
      throw this.createError(`Failed to generate predictive suggestions: ${error}`);
    }
  }

  planQuery(query: string, context: SpeckleContextMemory = {}): any {
    const lower = query.toLowerCase();
    const plan: Array<{ method: string; params: Record<string, any>; reason: string }> = [];
    const baseParams: Record<string, any> = {};

    if (context.projectId) baseParams.projectId = context.projectId;
    if (context.modelId) baseParams.modelId = context.modelId;
    if (context.versionId) baseParams.versionId = context.versionId;

    if (!baseParams.modelId && /\bmodel\b/.test(lower)) {
      plan.push({
        method: 'find_model',
        params: { query },
        reason: 'Resolve the requested model name before running model-specific analysis.',
      });
    }

    if (/\b(compare|diff|changed?|changes?|version)\b/.test(lower)) {
      plan.push({
        method: 'compare_latest_versions',
        params: { ...baseParams },
        reason: 'The request asks about model changes or version differences.',
      });
    }

    if (/\b(properties?|fields?|parameters?|volume|area|level|height|width|length)\b/.test(lower)) {
      plan.push({
        method: 'detect_common_bim_properties',
        params: { ...baseParams },
        reason: 'Discover available BIM property paths before extracting values.',
      });
    }

    const elementType = lower.match(/\b(walls?|doors?|windows?|rooms?|spaces?|beams?|columns?|floors?|slabs?|roofs?)\b/)?.[1];
    if (elementType) {
      plan.push({
        method: 'find_elements_by_type',
        params: { ...baseParams, typeFilter: elementType.replace(/s$/, '') },
        reason: 'The request mentions a specific BIM element type.',
      });
    }

    if (/\b(analy[sz]e|insights?|issues?|quality|summary|summari[sz]e)\b/.test(lower) || plan.length === 0) {
      plan.unshift({
        method: baseParams.modelId ? 'summarize_model' : 'list_projects',
        params: { ...baseParams },
        reason: baseParams.modelId
          ? 'Start with a model summary to ground follow-up analysis.'
          : 'No model context is available yet, so start by listing accessible projects.',
      });
    }

    return {
      summary: `Created a ${plan.length}-step Speckle plan for the request.`,
      query,
      plan,
      nextActions: ['Run the first plan step, then pass its resolved project/model context into the following steps.'],
      context,
    };
  }

  // ---- Analysis operations -------------------------------------------------------------

  getViewerLink(projectId: string, modelId?: string, versionId?: string) {
    return {
      url: buildViewerLink(this.credentials.serverUrl, projectId, modelId, versionId),
      scope: versionId ? 'version' : modelId ? 'model (latest version)' : 'project',
    };
  }

  /** Resolves the version (explicit, or the model's latest) whose root object holds the elements. */
  private async resolveVersion(projectId: string, modelId?: string, versionId?: string): Promise<any> {
    if (versionId) {
      const version = await this.getVersion(projectId, versionId);
      if (!version) throw this.createError(`Version ${versionId} not found.`);
      return version;
    }
    if (!modelId) throw this.createError('Missing required parameter: modelId (or versionId).');
    const latest = await this.getLatestVersion(projectId, modelId);
    if (!latest) throw this.createError(`No versions found for model ${modelId}.`);
    return latest;
  }

  /** Pages through a version's elements (no geometry) and keeps the real BIM elements. */
  private async collectElements(projectId: string, rootObjectId: string, maxElements: number): Promise<{ elements: any[]; truncated: boolean }> {
    const elements: any[] = [];
    let cursor: string | null = null;
    let truncated = false;
    do {
      const page: { objects: any[]; cursor: string | null } = await this.transport.getObjectMetadata(projectId, rootObjectId, 500, cursor);
      cursor = page.cursor;
      const objects = page.objects ?? [];
      for (let i = 0; i < objects.length; i++) {
        if (!isRealBIMElement(objects[i])) continue;
        if (elements.length >= maxElements) {
          truncated = true; // more elements exist than we are allowed to read
          break;
        }
        elements.push(objects[i]);
      }
      if (truncated) break;
    } while (cursor);
    return { elements, truncated };
  }

  private elementLimit(value: unknown): number {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), 20000) : 5000;
  }

  private async quantityTakeoffOperation(params: Record<string, any>): Promise<any> {
    if (!params.projectId) return { error: 'Missing required parameter: projectId' };
    const version = await this.resolveVersion(params.projectId, params.modelId, params.versionId);
    const { elements, truncated } = await this.collectElements(params.projectId, version.referencedObject, this.elementLimit(params.maxElements));
    const result = quantityTakeoff(elements, {
      groupBy: params.groupBy as GroupBy | undefined,
      measures: Array.isArray(params.measures) ? (params.measures as Measure[]) : undefined,
      sourceApplication: version.sourceApplication,
    });
    return { versionId: version.id, sourceApplication: version.sourceApplication, partial: truncated, ...result };
  }

  private async modelQaOperation(params: Record<string, any>): Promise<any> {
    if (!params.projectId) return { error: 'Missing required parameter: projectId' };
    const version = await this.resolveVersion(params.projectId, params.modelId, params.versionId);
    const { elements, truncated } = await this.collectElements(params.projectId, version.referencedObject, this.elementLimit(params.maxElements));
    return { versionId: version.id, sourceApplication: version.sourceApplication, partial: truncated, ...modelQa(elements) };
  }

  private async changesByCategoryOperation(params: Record<string, any>): Promise<any> {
    if (!params.projectId || (!params.modelId && !params.versionId)) return { error: 'Missing required parameters: projectId and modelId' };
    const current = await this.resolveVersion(params.projectId, params.modelId, params.versionId);

    let previous: any;
    if (params.previousVersionId) {
      previous = await this.getVersion(params.projectId, params.previousVersionId);
    } else if (params.modelId) {
      const versions = await this.getModelVersions(params.projectId, params.modelId, 50);
      const index = versions.findIndex((v: any) => v.id === current.id);
      previous = index >= 0 ? versions[index + 1] : versions[1];
    }
    if (!previous) return { error: 'There is no earlier version to compare against.' };

    const limit = this.elementLimit(params.maxElements);
    const [before, after] = await Promise.all([
      this.collectElements(params.projectId, previous.referencedObject, limit),
      this.collectElements(params.projectId, current.referencedObject, limit),
    ]);
    return {
      from: { versionId: previous.id, message: previous.message, createdAt: previous.createdAt },
      to: { versionId: current.id, message: current.message, createdAt: current.createdAt },
      partial: before.truncated || after.truncated,
      ...changesByCategory(before.elements, after.elements, current.sourceApplication),
    };
  }

  async batchQuery(operations: Array<{method: string, params: any}>): Promise<any> {
    const results = await Promise.all(
      operations.map(async (op) => {
        try {
          const method = normalizeOperationName(op.method);
          // Writes and deletes must name their target explicitly: never fill it in from earlier
          // calls or by guessing a project.
          const mutating = isMutatingOperation(method);
          let params = mutating ? { ...(op.params || {}) } : this.applyContextMemory(op.params || {});
          params = this.validateOperationInput(method, params);

          if (!params.projectId && params.modelId) {
            try {
              this.log(`Auto-discovering project for model: ${params.modelId}`);
              const resolved = await this.resolveContext(undefined, params.modelId);
              if (resolved.projectId) params.projectId = resolved.projectId;
              if (resolved.modelId) params.modelId = resolved.modelId;
            } catch (e) {
              // Continue and let method-specific handling surface a helpful message
            }
          }

          const needsProject = [
            'get_project', 'list_models', 'list_versions', 'get_version', 'create_model',
            'update_model', 'delete_model', 'update_version', 'delete_version',
            'compare_versions', 'compare_latest_versions', 'project_comments',
            'analyze_contents', 'get_model_content', 'get_model_elements', 'extract_properties',
            'find_elements_by_type', 'find_elements_by_property', 'summarize_model',
            'detect_common_bim_properties', 'project_dashboard', 'analyze_project_health',
            'get_viewer_link', 'quantity_takeoff', 'model_qa', 'changes_by_category',
            'project_team', 'project_activity',
          ];

          if (!mutating && needsProject.includes(method) && !params.projectId && !params.query) {
            const recentProjects = await this.listProjects(5);
            if (recentProjects.length > 0) {
              params.projectId = recentProjects[0].id;
            }
          }

          if (params.projectId || params.modelId) {
            const resolved = await this.resolveContext(params.projectId, params.modelId, params.versionId);
            if (resolved.projectId) params.projectId = resolved.projectId;
            if (resolved.modelId) params.modelId = resolved.modelId;
            if (resolved.versionId) params.versionId = resolved.versionId;
          }

          const ensureObjectIdFromModel = async () => {
            if (!params.objectId && params.projectId && params.modelId) {
              const latest = await this.getLatestVersion(params.projectId, params.modelId);
              if (!latest) throw new Error(`No versions found for model ${params.modelId}`);
              params.objectId = latest.referencedObject;
              params.versionId = params.versionId || latest.id;
            }
          };

          this.updateContextMemory(params);

          if (this.workspaceOperationNames.has(method) && !(await this.checkWorkspacesSupported())) {
            return {
              error: 'This Speckle server does not support Workspaces.',
              reason: "Workspaces are a feature of Speckle's official cloud-hosted server (and Enterprise self-hosted deployments) — community self-hosted servers do not implement this part of the API.",
              suggestion: 'Use list_projects, get_project, or project_dashboard instead — those work on every Speckle server.',
              serverUrl: this.getServerBaseUrl(),
            };
          }

          switch (method) {
            case 'help':
              return { operations: describeOperations(Object.keys(OPERATION_SIGNATURES), params.operation), note: 'projectId/modelId accept names or ids; "?" marks optional parameters.' };
            case 'project_team':
              if (!params.projectId) return { error: 'Missing required parameter: projectId' };
              return await this.getProjectTeam(params.projectId);
            case 'project_activity':
              if (!params.projectId) return { error: 'Missing required parameter: projectId' };
              return await this.getProjectActivity(params.projectId, params.days, params.limit);
            case 'resolve_comment':
              if (!params.projectId || !params.commentId) return { error: 'Missing required parameters: projectId and commentId' };
              return await this.resolveComment(params.projectId, params.commentId, params.resolved !== false);
            case 'edit_comment':
              if (!params.projectId || !params.commentId || !params.text) return { error: 'Missing required parameters: projectId, commentId and text' };
              return await this.editComment(params.projectId, params.commentId, params.text);
            case 'get_viewer_link':
              if (!params.projectId) return { error: 'Missing required parameter: projectId' };
              return this.getViewerLink(params.projectId, params.modelId, params.versionId);
            case 'quantity_takeoff':
              return await this.quantityTakeoffOperation(params);
            case 'model_qa':
              return await this.modelQaOperation(params);
            case 'changes_by_category':
              return await this.changesByCategoryOperation(params);
            case 'plan_query':
              return this.planQuery(params.query, this.getContextSnapshot());
            case 'find_project':
              if (!params.query) throw new Error('Missing required parameter: query');
              return await this.findProject(params.query);
            case 'list_projects': {
              const { items, totalCount } = await this.listProjectsWithMeta(params.limit || 100);
              return {
                items,
                count: items.length,
                totalCount,
                hasMore: totalCount > items.length,
              };
            }
            case 'get_project':
              if (!params.projectId) return { error: 'Could not auto-discover project. Please specify a project name or use list_projects first.' };
              return await this.getProject(params.projectId, params.modelLimit);
            case 'create_project':
              if (!params.name) throw new Error('Missing required parameter: name');
              return await this.createProject(params.name, params.description, params.visibility);
            case 'update_project':
              if (!params.projectId) return { error: 'Could not auto-discover project. Please specify a project name.' };
              return await this.updateProject(params.projectId, { name: params.name, description: params.description, visibility: params.visibility });
            case 'delete_project': {
              if (!params.projectId) return { error: 'Could not auto-discover project. Please specify a project name.' };
              if (!params.confirm) {
                const project = await this.getProject(params.projectId).catch(() => null);
                return {
                  requiresConfirmation: true,
                  action: 'delete_project',
                  target: { projectId: params.projectId, projectName: project?.name },
                  warning: `This will permanently delete project "${project?.name || params.projectId}" and all its models/versions. Re-call with params.confirm = true to proceed.`,
                };
              }
              return await this.deleteProject(params.projectId);
            }
            case 'server_info':
              return await this.getServerInfo();

            case 'find_model': {
              const modelQuery = params.query || params.modelId || params.modelName;
              if (!modelQuery) return { error: 'Missing required parameter: query (or modelId/modelName)' };
              return await this.findModel(modelQuery, params.includeLatestVersion || false);
            }
            case 'list_models':
              if (!params.projectId) return { error: 'Could not auto-discover project. Please specify a project name.' };
              return await this.listModels(params.projectId, params.limit || 20);
            case 'list_versions':
              if (!params.projectId || !params.modelId) return { error: 'Could not auto-discover project/model. Please specify a model name.' };
              return await this.listVersions(params.projectId, params.modelId, params.limit || 20);
            case 'get_version':
              if (!params.projectId || !params.versionId) return { error: 'Missing required parameters: projectId and versionId' };
              return await this.getVersion(params.projectId, params.versionId);
            case 'create_model':
              if (!params.projectId || !params.name) return { error: 'Missing required parameters: projectId and name' };
              return await this.createModel(params.projectId, params.name);
            case 'update_model':
              if (!params.projectId || !params.modelId) return { error: 'Missing required parameters: projectId and modelId' };
              return await this.updateModel(params.projectId, params.modelId, params.name, params.description);
            case 'update_version':
              if (!params.projectId || !params.modelId || !params.versionId || !params.message) {
                return { error: 'Missing required parameters: projectId, modelId, versionId, and message' };
              }
              return await this.updateVersion(params.projectId, params.modelId, params.versionId, params.message);
            case 'delete_model': {
              if (!params.projectId || !params.modelId) return { error: 'Missing required parameters: projectId and modelId' };
              if (!params.confirm) {
                const model = await this.getModel(params.projectId, params.modelId).catch(() => null);
                return {
                  requiresConfirmation: true,
                  action: 'delete_model',
                  target: { projectId: params.projectId, modelId: params.modelId, modelName: model?.name },
                  warning: `This will permanently delete model "${model?.name || params.modelId}" and all its versions. Re-call with params.confirm = true to proceed.`,
                };
              }
              return await this.deleteModel(params.projectId, params.modelId);
            }
            case 'delete_version': {
              if (!params.projectId || !params.modelId || !params.versionId) {
                return { error: 'Missing required parameters: projectId, modelId and versionId' };
              }
              if (!params.confirm) {
                return {
                  requiresConfirmation: true,
                  action: 'delete_version',
                  target: { projectId: params.projectId, modelId: params.modelId, versionId: params.versionId },
                  warning: 'This will permanently delete this version. Re-call with params.confirm = true to proceed.',
                };
              }
              return await this.deleteVersion(params.projectId, params.modelId, params.versionId);
            }
            case 'compare_versions':
              if (!params.projectId || !params.modelId || !params.versionId1 || !params.versionId2) {
                return { error: 'Missing required parameters: projectId, modelId, versionId1 and versionId2' };
              }
              return await this.compareVersions(params.projectId, params.modelId, params.versionId1, params.versionId2);
            case 'compare_latest_versions':
              if (!params.projectId || !params.modelId) return { error: 'Missing required parameters: projectId and modelId' };
              return await this.compareLatestVersions(params.projectId, params.modelId);
            case 'summarize_model': {
              const projectRef = params.projectId || params.projectName || params.query;
              const modelRef = params.modelId || params.modelName || params.query;
              if (!modelRef) return { error: 'Missing required model reference for summarize_model' };
              return await this.summarizeModel(projectRef, modelRef);
            }

            case 'project_comments':
              return await this.getProjectComments(params.projectId, params.limit || 20);
            case 'create_comment':
              return await this.createComment(params.input);
            case 'reply_comment':
              return await this.replyToComment(params.input);

            case 'analyze_contents':
              if (!params.projectId) throw new Error('Missing required parameter: projectId');
              await ensureObjectIdFromModel();
              if (!params.objectId) throw new Error('Missing required parameter: objectId');
              return await this.analyzeContents(params.projectId, params.objectId);
            case 'get_object_metadata':
              if (!params.projectId || !params.objectId) return { error: 'Missing required parameters: projectId and objectId' };
              return await this.getObjectMetadata(params.projectId, params.objectId);
            case 'get_object_summary':
              if (!params.projectId || !params.objectId) return { error: 'Missing required parameters: projectId and objectId' };
              return await this.getObjectSummary(params.projectId, params.objectId);
            case 'get_object_tree':
              if (!params.projectId || !params.objectId) return { error: 'Missing required parameters: projectId and objectId' };
              return await this.getObjectTree(params.projectId, params.objectId, params.depth || 1);
            case 'find_elements_by_type':
              if (!params.projectId) throw new Error('Missing parameter: projectId (or Project Name)');
              await ensureObjectIdFromModel();
              if (!params.objectId) throw new Error('Missing parameter: objectId (or Model Name)');
              if (!params.typeFilter) throw new Error('Missing parameter: typeFilter');
              return await this.findElementsByType(params.projectId, params.objectId, params.typeFilter, params.limit || 50);
            case 'get_model_elements':
              if (!params.projectId) throw new Error('Missing parameter: projectId (or Project Name)');
              await ensureObjectIdFromModel();
              if (!params.objectId) throw new Error('Missing parameter: objectId (or Model Name)');
              return params.typeFilter
                ? await this.findElementsByType(params.projectId, params.objectId, params.typeFilter, params.limit || 50)
                : await this.analyzeContents(params.projectId, params.objectId);
            case 'extract_properties':
              if (!params.projectId) throw new Error('Missing parameter: projectId (or Project Name)');
              await ensureObjectIdFromModel();
              if (!params.objectId) throw new Error('Missing parameter: objectId (or Model Name)');
              return await this.extractProperties(
                params.projectId,
                params.objectId,
                params.typeFilter || 'base',
                params.propertyPaths || ['id', 'speckle_type'],
                params.filters,
                params.limit || 100,
              );
            case 'find_elements_by_property':
              if (!params.projectId) throw new Error('Missing parameter: projectId (or Project Name)');
              await ensureObjectIdFromModel();
              if (!params.objectId) throw new Error('Missing parameter: objectId (or Model Name)');
              return await this.findElementsByProperty(
                params.projectId,
                params.objectId,
                params.propertyPath,
                params.value,
                params.operator || 'eq',
                params.typeFilter || 'base',
                params.limit || 50,
              );
            case 'get_model_content':
              if (!params.projectId || !params.modelId) throw new Error('Missing parameter: projectId and modelId');
              return await this.getModelContent(params.projectId, params.modelId);
            case 'detect_common_bim_properties':
              if (!params.projectId) throw new Error('Missing parameter: projectId');
              await ensureObjectIdFromModel();
              if (!params.objectId) throw new Error('Missing parameter: objectId');
              return await this.detectCommonBimProperties(params.projectId, params.objectId, params.typeFilter);
            case 'extract_object_properties':
              if (params.typeFilter && params.propertyPaths) {
                return await this.extractProperties(params.projectId, params.objectId, params.typeFilter, params.propertyPaths, params.filters, params.limit || 100);
              }
              return await this.getObjectMetadata(params.projectId, params.objectId);

            case 'list_workspaces':
              return await this.workspaceManager.listWorkspaces(params);
            case 'get_workspace':
              if (!params.workspaceId) return { error: 'Missing required parameter: workspaceId' };
              return await this.workspaceManager.getWorkspace(params.workspaceId, params);
            case 'create_workspace':
              if (!params.name) return { error: 'Missing required parameter: name' };
              return await this.workspaceManager.createWorkspace(params as { name: string; description?: string; logo?: string });
            case 'list_workspace_members':
              if (!params.workspaceId) return { error: 'Missing required parameter: workspaceId' };
              return await this.workspaceManager.listTeamMembers(params.workspaceId, params);
            case 'list_workspace_projects':
              if (!params.workspaceId) return { error: 'Missing required parameter: workspaceId' };
              return await this.workspaceManager.listWorkspaceProjects(params.workspaceId, params);
            case 'get_workspace_activity':
              if (!params.workspaceId) return { error: 'Missing required parameter: workspaceId' };
              return await this.workspaceManager.getWorkspaceActivity(params.workspaceId, params);

            case 'project_dashboard':
            case 'user_overview':
            case 'analyze_project_health':
            case 'get_model_evolution':
              return await this.queryTemplates.executeTemplate(method, params);

            // Automated Analysis & Insights (Phase 2)
            case 'analyze_model_data':
              if (!params.projectId || !params.modelId) return { error: 'Could not auto-discover project/model. Please specify a model name.' };
              return await this.analyzeModelData(params.projectId, params.modelId, params.includeHistorical);
            case 'detect_anomalies':
              if (!params.projectId || !params.modelId) return { error: 'Could not auto-discover project/model. Please specify a model name.' };
              return await this.detectAnomalies(params.projectId, params.modelId);
            case 'detect_changes':
              if (!params.projectId || !params.modelId) return { error: 'Could not auto-discover project/model. Please specify a model name.' };
              return await this.detectChanges(params.projectId, params.modelId, params.previousVersionId);
            case 'generate_insights':
              if (!params.projectId || !params.modelId) return { error: 'Could not auto-discover project/model. Please specify a model name.' };
              return await this.generateInsights(params.projectId, params.modelId);
            case 'predictive_suggestions':
              return await this.getPredictiveSuggestions(params.recentOperations, params.context);
          }

          return { error: `Unknown operation "${method}". Call help for the list of operations.` };
        } catch (e) {
          return { error: e instanceof Error ? e.message : String(e) };
        }
      }),
    );

    return { results, count: results.length, context: { ...this.contextMemory } };
  }
}
