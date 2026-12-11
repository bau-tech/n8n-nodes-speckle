export interface ParsedIntent {
    method: string;
    params: Record<string, any>;
    confidence: number;
    originalQuery: string;
    alternatives?: Array<{ method: string; confidence: number }>;
    missingParams?: string[];
    suggestedNextStep?: string;
}

export interface IntentPattern {
    intent: string;
    patterns: RegExp[];
    paramExtractors?: Record<string, RegExp>;
    defaultParams?: Record<string, any>;
    synonyms?: Record<string, string[]>;
}

export interface ParserContext {
    projectId?: string;
    modelId?: string;
    versionId?: string;
}

export class SpeckleNLPProcessor {
    private readonly intentPatterns: IntentPattern[] = [
        {
            intent: 'plan_query',
            patterns: [
                /\b(plan|strategy|workflow)\b.*\b(query|analysis|analyze|speckle)\b/i,
                /\b(how|what)\b.*\b(should|would)\b.*\b(analyze|query|inspect)\b/i,
            ],
        },
        {
            intent: 'find_project',
            patterns: [
                /\b(find|search|get|open|locate)\b.*\b(project|projects?|stream|streams?)\b/i,
                /\b(project|stream)\b.*\b(named|called)\b/i,
            ],
        },
        {
            intent: 'find_model',
            patterns: [
                /\b(find|search|get|open|locate)\b.*\b(model|models?)\b/i,
                /\b(model)\b.*\b(named|called)\b/i,
            ],
        },
        {
            intent: 'find_elements_by_type',
            patterns: [
                /\b(find|get|show|list)\b.*\b(walls?|doors?|windows?|rooms?|spaces?|beams?|columns?|floors?|slabs?|partitions?|ceilings?|roofs?)\b/i,
                /\b(all|every)\b.*\b(walls?|doors?|windows?|rooms?|spaces?|beams?|columns?|floors?|slabs?|partitions?|ceilings?|roofs?)\b/i,
            ],
            paramExtractors: {
                typeFilter: /\b(walls?|doors?|windows?|rooms?|spaces?|beams?|columns?|floors?|slabs?|partitions?|ceilings?|roofs?)\b/i,
            },
            synonyms: {
                wall: ['wall', 'walls', 'partition', 'partitions', 'interior wall', 'exterior wall'],
                door: ['door', 'doors', 'entrance', 'entry'],
                window: ['window', 'windows', 'glazing', 'opening'],
                room: ['room', 'rooms', 'space', 'spaces', 'area', 'areas'],
                beam: ['beam', 'beams', 'girder', 'girders'],
                column: ['column', 'columns', 'pillar', 'pillars', 'post', 'posts'],
                slab: ['slab', 'slabs', 'floor', 'floors', 'ceiling', 'ceilings'],
                roof: ['roof', 'roofs', 'roofing'],
            },
        },
        {
            intent: 'find_elements_by_property',
            patterns: [
                /\b(find|get|show)\b.*\b(where|with)\b.*\b(volume|area|level|category|family|height|width|length)\b/i,
                /\b(elements?|objects?)\b.*\b(where|with)\b.*\b(volume|area|level|category|family|height|width|length)\b/i,
            ],
            paramExtractors: {
                propertyPath: /\b(volume|area|level|category|family|height|width|length)\b/i,
            },
            synonyms: {
                volume: ['volume', 'volumes', 'capacity', 'size'],
                area: ['area', 'areas', 'surface area', 'square footage'],
                level: ['level', 'levels', 'floor level', 'elevation', 'height'],
                category: ['category', 'categories', 'type', 'classification'],
                family: ['family', 'families', 'family type', 'component type'],
                height: ['height', 'heights', 'tall', 'elevation'],
                width: ['width', 'widths', 'breadth'],
                length: ['length', 'lengths', 'long', 'depth'],
            },
        },
        {
            intent: 'extract_properties',
            patterns: [
                /\b(extract|get|retrieve)\b.*\b(volume|area|level|category|family|height|width|length)\b/i,
                /\b(properties?|attributes?|data)\b.*\b(volume|area|level|category|family|height|width|length)\b/i,
            ],
            paramExtractors: {
                propertyPaths: /\b(volume|area|level|category|family|height|width|length)\b/gi,
            },
        },
        {
            intent: 'summarize_model',
            patterns: [
                /\b(summarize|summarise|overview|summary)\b.*\b(model|models)\b/i,
                /\b(what's in|contents of|describe)\b.*\b(model|models)\b/i,
                /\b(model|models)\b.*\b(summary|overview)\b/i,
            ],
        },
        {
            intent: 'compare_latest_versions',
            patterns: [
                /\b(compare|diff|difference)\b.*\b(latest|recent|newest)\b.*\b(version|versions|commit|commits)\b/i,
                /\b(compare|diff)\b.*\b(version|versions)\b.*\b(latest|recent)\b/i,
            ],
        },
        {
            intent: 'list_projects',
            patterns: [
                /\b(list|show|get)\b.*\b(all|my)?\b.*\b(project|projects|streams?)\b/i,
                /\b(project|projects|streams?)\b.*\b(list|overview)\b/i,
            ],
            defaultParams: { limit: 20 },
        },
        {
            intent: 'get_model_content',
            patterns: [
                /\b(content|contents|elements?|objects?)\b.*\b(model|models)\b/i,
                /\b(model|models)\b.*\b(content|contents|elements?|objects?)\b/i,
            ],
        },
        {
            intent: 'analyze_contents',
            patterns: [
                /\b(analyze|analyse|statistics?|stats?)\b.*\b(content|contents|model|models)\b/i,
                /\b(content|contents|model|models)\b.*\b(analyze|analyse|statistics?|stats?)\b/i,
            ],
        },
        {
            intent: 'detect_common_bim_properties',
            patterns: [
                /\b(detect|find|discover)\b.*\b(properties?|attributes?|fields?)\b/i,
                /\b(available|common)\b.*\b(properties?|attributes?|fields?)\b/i,
                /\b(what)\b.*\b(properties?|attributes?|fields?)\b.*\b(available|exist)\b/i,
            ],
        },
        {
            intent: 'analyze_model_data',
            patterns: [
                /\b(analyze|analyse)\b.*\b(model|data)\b/i,
                /\b(comprehensive|full|complete)\b.*\b(analysis|analyse)\b/i,
                /\b(insights?|anomalies?|recommendations?)\b.*\b(model|data)\b/i,
            ],
        },
        {
            intent: 'detect_anomalies',
            patterns: [
                /\b(detect|find|identify)\b.*\b(anomalies?|outliers?|issues?|problems?)\b/i,
                /\b(anomalies?|outliers?|issues?)\b.*\b(detection|analysis)\b/i,
                /\b(check|validate)\b.*\b(data|model)\b.*\b(quality|integrity)\b/i,
            ],
        },
        {
            intent: 'detect_changes',
            patterns: [
                /\b(detect|find|identify)\b.*\b(changes?|differences?|modifications?)\b/i,
                /\b(compare|diff)\b.*\b(versions?|models?)\b.*\b(changes?|differences?)\b/i,
                /\b(what|which)\b.*\b(changed?|different)\b/i,
            ],
        },
        {
            intent: 'generate_insights',
            patterns: [
                /\b(generate|extract|create)\b.*\b(insights?|patterns?|knowledge)\b/i,
                /\b(insights?|patterns?)\b.*\b(from|about)\b.*\b(model|data)\b/i,
                /\b(what)\b.*\b(can|do)\b.*\b(learn|discover)\b.*\b(model|data)\b/i,
            ],
        },
        {
            intent: 'predictive_suggestions',
            patterns: [
                /\b(predictive|suggest|recommend)\b.*\b(next|steps?|actions?)\b/i,
                /\b(what|which)\b.*\b(should|can)\b.*\b(do|analyze)\b.*\b(next)\b/i,
                /\b(suggestions?|recommendations?)\b.*\b(analysis|workflow)\b/i,
            ],
        },
    ];

    private readonly contextMemory: Map<string, any> = new Map();

    /**
     * Parse natural language input into structured Speckle operations
     */
    parseQuery(input: string, context: ParserContext = {}): ParsedIntent | null {
        const cleanInput = input.replace(/```json\n?|\n?```/g, '').trim();

        // First try JSON parsing
        try {
            if (cleanInput.startsWith('{')) {
                const parsed = JSON.parse(cleanInput);
                if (parsed.method) {
                    return {
                        method: parsed.method,
                        params: parsed.params || {},
                        confidence: 1.0,
                        originalQuery: input,
                        missingParams: this.getMissingParams(parsed.method, parsed.params || {}),
                    };
                }
            }
        } catch (e) {
            // Continue with NLP parsing
        }

        // NLP-based intent classification
        const lowerInput = cleanInput.toLowerCase();
        const matches: Array<{ pattern: IntentPattern; score: number }> = [];

        for (const pattern of this.intentPatterns) {
            let maxScore = 0;

            for (const regex of pattern.patterns) {
                const match = regex.test(lowerInput);
                if (match) {
                    // Calculate confidence based on pattern specificity
                    const score = this.calculatePatternScore(regex, lowerInput);
                    maxScore = Math.max(maxScore, score);
                }
            }

            if (maxScore > 0) {
                matches.push({ pattern, score: maxScore });
            }
        }

        if (matches.length === 0) {
            return null;
        }

        // Sort by score and pick the best match
        matches.sort((a, b) => b.score - a.score);
        const bestMatch = matches[0];

        const alternatives = matches.slice(1, 4).map((match) => ({
            method: match.pattern.intent,
            confidence: match.score,
        }));

        const params = {
            ...this.extractParameters(bestMatch.pattern, cleanInput),
            ...this.extractEntities(cleanInput, bestMatch.pattern.intent),
        };

        const contextualParams = this.applyContext(params, context);
        const missingParams = this.getMissingParams(bestMatch.pattern.intent, contextualParams);

        return {
            method: bestMatch.pattern.intent,
            params: { ...bestMatch.pattern.defaultParams, ...contextualParams },
            confidence: bestMatch.score,
            originalQuery: input,
            alternatives,
            missingParams,
            suggestedNextStep: this.getSuggestedNextStep(bestMatch.pattern.intent, missingParams),
        };
    }

    /**
     * Calculate pattern matching score based on specificity and keyword matches
     */
    private calculatePatternScore(_regex: RegExp, input: string): number {
        let score = 0.5; // Base score for regex match

        // Boost score for exact word matches
        const keywords = ['find', 'get', 'show', 'list', 'extract', 'analyze', 'compare', 'summarize'];
        for (const keyword of keywords) {
            if (input.includes(keyword)) {
                score += 0.1;
            }
        }

        // Boost for BIM element types
        const bimTypes = ['wall', 'door', 'window', 'room', 'beam', 'column', 'slab', 'floor'];
        for (const type of bimTypes) {
            if (input.includes(type)) {
                score += 0.15;
            }
        }

        // Boost for properties
        const properties = ['volume', 'area', 'level', 'height', 'width', 'length'];
        for (const prop of properties) {
            if (input.includes(prop)) {
                score += 0.1;
            }
        }

        return Math.min(score, 1.0);
    }

    /**
     * Extract parameters from input using pattern extractors
     */
    private extractParameters(pattern: IntentPattern, input: string): Record<string, any> {
        const params: Record<string, any> = {};

        if (!pattern.paramExtractors) {
            return params;
        }

        for (const [paramName, regex] of Object.entries(pattern.paramExtractors)) {
            const match = input.match(regex);
            if (match) {
                let value = match[1] || match[0];

                value = this.toCanonicalTerm(value, pattern.synonyms);

                if (paramName === 'propertyPaths') {
                    // Handle multiple properties
                    params[paramName] = Array.from(new Set(
                        input.match(regex)?.map(m => m.toLowerCase()) || []
                    ));
                } else {
                    params[paramName] = value;
                }
            }
        }

        return params;
    }

    private extractEntities(input: string, method: string): Record<string, any> {
        const params: Record<string, any> = {};
        const cleaned = input.trim();

        const modelMatch = cleaned.match(/\b(?:in|from|for|of)\s+(?:the\s+)?["']?([^"']+?)["']?\s+(?:model|models?)\b/i)
            || cleaned.match(/\b(?:model|models?)\s+["']?([^"']+?)["']?(?:$|\s)/i);
        if (modelMatch?.[1]) {
            params.modelName = this.cleanEntityValue(modelMatch[1]);
            params.modelId = params.modelName;
        }

        const projectMatch = cleaned.match(/\b(?:in|from|for|of)\s+(?:the\s+)?["']?([^"']+?)["']?\s+(?:project|projects?|stream|streams?)\b/i)
            || cleaned.match(/\b(?:project|stream)\s+["']?([^"']+?)["']?(?:$|\s)/i);
        if (projectMatch?.[1]) {
            params.projectName = this.cleanEntityValue(projectMatch[1]);
            params.projectId = params.projectName;
        }

        const numericFilter = cleaned.match(/\b(volume|area|height|width|length)\s*(>=|<=|>|<|=|over|above|under|below|less than|greater than)\s*([0-9]+(?:\.[0-9]+)?)/i);
        if (numericFilter) {
            const operatorMap: Record<string, string> = {
                '>': 'gt',
                '>=': 'gt',
                over: 'gt',
                above: 'gt',
                'greater than': 'gt',
                '<': 'lt',
                '<=': 'lt',
                under: 'lt',
                below: 'lt',
                'less than': 'lt',
                '=': 'eq',
            };
            params.propertyPath = numericFilter[1].toLowerCase();
            params.value = Number(numericFilter[3]);
            params.operator = operatorMap[numericFilter[2].toLowerCase()] || 'eq';
            params.filters = [{ propertyPath: params.propertyPath, operator: params.operator, value: params.value }];
        }

        if (method === 'find_model' && !params.query) {
            params.query = params.modelName || this.cleanEntityValue(cleaned.replace(/\b(find|get|show|list|model|models?)\b/gi, ' '));
        }

        if (method === 'find_project' && !params.query) {
            params.query = params.projectName || this.cleanEntityValue(cleaned.replace(/\b(find|get|show|list|project|projects?|stream|streams?)\b/gi, ' '));
        }

        if (method === 'plan_query' && !params.query) {
            params.query = cleaned;
        }

        return Object.fromEntries(Object.entries(params).filter(([, value]) => value !== ''));
    }

    private cleanEntityValue(value: string): string {
        return value
            .replace(/\b(all|every|latest|recent|newest|the|a|an)\b/gi, ' ')
            .replace(/[?.!,]+$/g, '')
            .replace(/\s+/g, ' ')
            .trim();
    }

    private toCanonicalTerm(value: string, synonyms?: Record<string, string[]>): string {
        const normalized = value.toLowerCase().replace(/s$/, '');
        if (!synonyms) return normalized;

        for (const [canonical, aliases] of Object.entries(synonyms)) {
            if (canonical === normalized || aliases.some((alias) => alias.toLowerCase().replace(/s$/, '') === normalized)) {
                return canonical;
            }
        }

        return normalized;
    }

    /**
     * Apply context from previous queries
     */
    private applyContext(params: Record<string, any>, context: ParserContext = {}): Record<string, any> {
        const contextualParams = { ...params };

        if (!contextualParams.modelId && context.modelId) {
            contextualParams.modelId = context.modelId;
        }

        if (!contextualParams.projectId && context.projectId) {
            contextualParams.projectId = context.projectId;
        }

        if (!contextualParams.versionId && context.versionId) {
            contextualParams.versionId = context.versionId;
        }

        // If no model specified but we have context, use it
        if (!contextualParams.modelId && this.contextMemory.has('lastModelId')) {
            contextualParams.modelId = this.contextMemory.get('lastModelId');
        }

        // If no project specified but we have context, use it
        if (!contextualParams.projectId && this.contextMemory.has('lastProjectId')) {
            contextualParams.projectId = this.contextMemory.get('lastProjectId');
        }

        return contextualParams;
    }

    private getMissingParams(method: string, params: Record<string, any>): string[] {
        const requirements: Record<string, string[]> = {
            plan_query: ['query'],
            find_project: ['query'],
            find_model: ['query'],
            summarize_model: ['modelId'],
            compare_latest_versions: ['modelId'],
            analyze_contents: ['modelId'],
            get_model_content: ['modelId'],
            find_elements_by_type: ['typeFilter', 'modelId'],
            extract_properties: ['modelId'],
            find_elements_by_property: ['propertyPath', 'value', 'modelId'],
            detect_common_bim_properties: ['modelId'],
            analyze_model_data: ['modelId'],
            detect_anomalies: ['modelId'],
            detect_changes: ['modelId'],
            generate_insights: ['modelId'],
        };

        return (requirements[method] || []).filter((key) => !params[key] && !(key === 'query' && (params.modelId || params.modelName || params.projectId || params.projectName)));
    }

    private getSuggestedNextStep(method: string, missingParams: string[]): string | undefined {
        if (missingParams.length > 0) {
            return `Provide ${missingParams.join(', ')} or select project/model context in the node settings.`;
        }

        switch (method) {
            case 'summarize_model':
                return 'After summarizing, detect available BIM properties or compare latest versions.';
            case 'find_elements_by_type':
                return 'After finding elements, extract properties such as area, volume, level, or category.';
            case 'detect_common_bim_properties':
                return 'Use extract_properties with one or more discovered property names.';
            default:
                return undefined;
        }
    }

    /**
     * Update context memory with successful query results
     */
    updateContext(method: string, params: Record<string, any>, _result: any): void {
        if (params.modelId) {
            this.contextMemory.set('lastModelId', params.modelId);
        }
        if (params.projectId) {
            this.contextMemory.set('lastProjectId', params.projectId);
        }

        // Store recent successful operations for context
        const recentOps = this.contextMemory.get('recentOperations') || [];
        recentOps.unshift({ method, params, timestamp: Date.now() });
        if (recentOps.length > 5) {
            recentOps.pop();
        }
        this.contextMemory.set('recentOperations', recentOps);
    }

    /**
     * Expand query with synonyms and related terms
     */
    expandQuery(input: string): string[] {
        const expansions: string[] = [input];
        const lowerInput = input.toLowerCase();

        // Apply BIM type synonyms
        for (const [canonical, synonyms] of Object.entries(this.intentPatterns[0].synonyms || {})) {
            for (const synonym of synonyms) {
                if (lowerInput.includes(synonym) && !lowerInput.includes(canonical)) {
                    expansions.push(input.replace(new RegExp(synonym, 'gi'), canonical));
                }
            }
        }

        // Apply property synonyms
        for (const [canonical, synonyms] of Object.entries(this.intentPatterns[1].synonyms || {})) {
            for (const synonym of synonyms) {
                if (lowerInput.includes(synonym) && !lowerInput.includes(canonical)) {
                    expansions.push(input.replace(new RegExp(synonym, 'gi'), canonical));
                }
            }
        }

        return [...new Set(expansions)]; // Remove duplicates
    }

    /**
     * Get suggestions for follow-up queries based on context
     */
    getSuggestions(): string[] {
        const suggestions: string[] = [];
        const recentOps = this.contextMemory.get('recentOperations') || [];

        if (recentOps.length > 0) {
            const lastOp = recentOps[0];

            switch (lastOp.method) {
                case 'list_projects':
                    suggestions.push('Get details of a specific project');
                    suggestions.push('List models in a project');
                    break;
                case 'summarize_model':
                    suggestions.push('Extract properties from elements');
                    suggestions.push('Find specific element types');
                    suggestions.push('Compare with latest version');
                    break;
                case 'find_elements_by_type':
                    suggestions.push('Extract properties from these elements');
                    suggestions.push('Analyze their geometry');
                    break;
            }
        }

        return suggestions;
    }
}
