/**
 * Next-step suggestions for the agent, based on which operations it has already run.
 * (The model analysis itself lives in ModelAnalytics.ts.)
 */
export interface PredictiveSuggestion {
    type: 'analysis' | 'query' | 'validation' | 'optimization';
    description: string;
    confidence: number;
    reasoning: string;
    suggestedAction: {
        method: string;
        params: Record<string, any>;
    };
}

type Context = { projectId?: string; modelId?: string; versionId?: string };

export class SpeckleDataAnalyzer {
    generateSuggestions(
        recentOperations: Array<{ method: string; params?: any; result?: any }>,
        currentContext: Context,
    ): PredictiveSuggestion[] {
        const used = new Set(recentOperations.map((op) => op.method));
        const params = { projectId: currentContext.projectId, modelId: currentContext.modelId };
        const suggestions: PredictiveSuggestion[] = [];

        const suggest = (
            when: boolean,
            method: string,
            type: PredictiveSuggestion['type'],
            description: string,
            reasoning: string,
            confidence: number,
            extra: Record<string, any> = {},
        ) => {
            if (when && !used.has(method)) {
                suggestions.push({ type, description, confidence, reasoning, suggestedAction: { method, params: { ...params, ...extra } } });
            }
        };

        const exploredModel = used.has('summarize_model') || used.has('get_model_content') || used.has('find_model');
        suggest(exploredModel, 'quantity_takeoff', 'analysis', 'Get area, volume and length totals per category or level',
            'After exploring a model, quantities are the most common follow-up', 0.8);
        suggest(exploredModel, 'model_qa', 'validation', 'Check the model for missing names, categories, levels and properties',
            'Data quality should be known before relying on quantities', 0.7);
        suggest(used.has('find_elements_by_type'), 'extract_properties', 'analysis', 'Extract quantitative properties from the discovered elements',
            'Element discovery is usually followed by property analysis', 0.7, { propertyPaths: ['area', 'volume', 'height'] });
        suggest(used.has('list_versions') || used.has('get_version'), 'changes_by_category', 'analysis', 'See what changed between the latest two versions, per category',
            'Version history suggests change tracking is of interest', 0.6);
        suggest(Boolean(currentContext.modelId), 'get_viewer_link', 'query', 'Give the user a link to open the model in Speckle',
            'A link lets the user inspect results in 3D', 0.4);

        return suggestions.sort((a, b) => b.confidence - a.confidence).slice(0, 3);
    }
}
