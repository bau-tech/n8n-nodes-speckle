export interface AnalysisResult {
    summary: string;
    insights: string[];
    anomalies: Anomaly[];
    recommendations: string[];
    confidence: number;
    stats: { totalElements: number; elementTypeCount: number };
}

export interface Anomaly {
    type: 'geometry' | 'property' | 'relationship' | 'pattern';
    severity: 'low' | 'medium' | 'high' | 'critical';
    description: string;
    location?: string;
    value?: any;
    expectedValue?: any;
}

export interface ChangeDetectionResult {
    changes: Change[];
    summary: string;
    impact: 'low' | 'medium' | 'high';
    recommendations: string[];
}

export interface Change {
    type: 'added' | 'removed' | 'modified' | 'moved';
    elementType: string;
    elementId?: string;
    description: string;
    severity: 'low' | 'medium' | 'high';
    location?: string;
}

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

export class SpeckleDataAnalyzer {
    private readonly statisticalThresholds = {
        outlierMultiplier: 2.5, // Standard deviation multiplier for outlier detection
        anomalyThreshold: 0.05, // 5% of data considered anomalous
        changeThreshold: 0.1, // 10% change triggers detection
    };

    /**
     * Perform comprehensive automated analysis of Speckle model data
     */
    async analyzeModelData(
        modelData: any,
        _modelMetadata: any,
        historicalData?: any[]
    ): Promise<AnalysisResult> {
        const insights: string[] = [];
        const anomalies: Anomaly[] = [];
        const recommendations: string[] = [];

        try {
            // Basic model statistics
            const stats = this.calculateModelStatistics(modelData);
            insights.push(`Model contains ${stats.totalElements} elements across ${stats.elementTypes.size} types`);

            // Geometry analysis
            const geometryAnalysis = this.analyzeGeometry(modelData);
            insights.push(...geometryAnalysis.insights);
            anomalies.push(...geometryAnalysis.anomalies);

            // Property analysis
            const propertyAnalysis = this.analyzeProperties(modelData);
            insights.push(...propertyAnalysis.insights);
            anomalies.push(...propertyAnalysis.anomalies);

            // Relationship analysis
            const relationshipAnalysis = this.analyzeRelationships(modelData);
            insights.push(...relationshipAnalysis.insights);
            anomalies.push(...relationshipAnalysis.anomalies);

            // Pattern recognition
            const patternAnalysis = this.analyzePatterns(modelData, historicalData);
            insights.push(...patternAnalysis.insights);
            anomalies.push(...patternAnalysis.anomalies);

            // Generate recommendations
            recommendations.push(...this.generateRecommendations(insights, anomalies, modelData));

            // Calculate overall confidence
            const confidence = this.calculateAnalysisConfidence(insights, anomalies);

            return {
                summary: this.generateSummary(insights, anomalies),
                insights,
                anomalies,
                recommendations,
                confidence,
                stats: { totalElements: stats.totalElements, elementTypeCount: stats.elementTypes.size },
            };
        } catch (error) {
            console.error('Error in automated analysis:', error);
            return {
                summary: 'Analysis failed due to data processing error',
                insights: [],
                anomalies: [],
                recommendations: ['Retry analysis with different data format'],
                confidence: 0,
                stats: { totalElements: 0, elementTypeCount: 0 },
            };
        }
    }

    /**
     * Detect changes between model versions
     */
    async detectChanges(
        currentModelData: any,
        previousModelData: any,
        options: { includeGeometry?: boolean; includeProperties?: boolean } = {}
    ): Promise<ChangeDetectionResult> {
        const changes: Change[] = [];

        try {
            // Compare element counts
            const currentElements = this.extractElements(currentModelData);
            const previousElements = this.extractElements(previousModelData);

            // Index by id for O(1) lookups instead of O(N*M) nested scans
            const currentById = new Map<string, any>(currentElements.map(el => [el.id, el]));
            const previousById = new Map<string, any>(previousElements.map(el => [el.id, el]));

            // Detect added/removed elements
            const addedElements = currentElements.filter(el => !previousById.has(el.id));
            const removedElements = previousElements.filter(el => !currentById.has(el.id));

            addedElements.forEach(el => {
                changes.push({
                    type: 'added',
                    elementType: this.getElementType(el) || 'Unknown',
                    elementId: el.id,
                    description: `Added ${this.getElementType(el) || 'element'} ${el.name || el.id}`,
                    severity: 'medium',
                });
            });

            removedElements.forEach(el => {
                changes.push({
                    type: 'removed',
                    elementType: this.getElementType(el) || 'Unknown',
                    elementId: el.id,
                    description: `Removed ${this.getElementType(el) || 'element'} ${el.name || el.id}`,
                    severity: 'high',
                });
            });

            // Detect modified elements
            if (options.includeProperties !== false) {
                const modifiedElements = this.detectModifiedElements(currentElements, previousById);
                changes.push(...modifiedElements);
            }

            // Geometry changes
            if (options.includeGeometry !== false) {
                const geometryChanges = this.detectGeometryChanges(currentElements, previousById);
                changes.push(...geometryChanges);
            }

            const summary = this.generateChangeSummary(changes);
            const impact = this.assessChangeImpact(changes);
            const recommendations = this.generateChangeRecommendations(changes, impact);

            return {
                changes,
                summary,
                impact,
                recommendations,
            };
        } catch (error) {
            console.error('Error in change detection:', error);
            return {
                changes: [],
                summary: 'Change detection failed',
                impact: 'low',
                recommendations: ['Manual comparison recommended'],
            };
        }
    }

    /**
     * Generate predictive suggestions based on data patterns
     */
    generateSuggestions(
        recentOperations: Array<{ method: string; params: any; result: any }>,
        currentContext: { projectId?: string; modelId?: string; versionId?: string }
    ): PredictiveSuggestion[] {
        const suggestions: PredictiveSuggestion[] = [];

        try {
            // Analyze operation patterns
            const operationCounts = this.countOperations(recentOperations);

            // Suggest based on common workflows
            if ((operationCounts.get('summarize_model') || 0) > 0 && (operationCounts.get('find_elements_by_type') || 0) === 0) {
                suggestions.push({
                    type: 'analysis',
                    description: 'Explore specific element types found in the model',
                    confidence: 0.8,
                    reasoning: 'Models are often analyzed by examining specific BIM element categories',
                    suggestedAction: {
                        method: 'find_elements_by_type',
                        params: { modelId: currentContext.modelId },
                    },
                });
            }

            // Suggest property analysis after element discovery
            if ((operationCounts.get('find_elements_by_type') || 0) > 0 && (operationCounts.get('extract_properties') || 0) === 0) {
                suggestions.push({
                    type: 'analysis',
                    description: 'Extract quantitative properties from discovered elements',
                    confidence: 0.7,
                    reasoning: 'Element discovery is often followed by property analysis',
                    suggestedAction: {
                        method: 'extract_properties',
                        params: { modelId: currentContext.modelId, propertyPaths: ['area', 'volume', 'height'] },
                    },
                });
            }

            // Suggest validation checks
            if ((operationCounts.get('get_model_content') || 0) > 0 && !recentOperations.some(op => op.method.includes('analyze'))) {
                suggestions.push({
                    type: 'validation',
                    description: 'Run automated analysis to check for data quality issues',
                    confidence: 0.6,
                    reasoning: 'Content exploration should be followed by quality validation',
                    suggestedAction: {
                        method: 'analyze_contents',
                        params: { modelId: currentContext.modelId },
                    },
                });
            }

            // Suggest version comparison if multiple versions exist
            if (currentContext.versionId && (operationCounts.get('list_versions') || 0) > 0) {
                suggestions.push({
                    type: 'analysis',
                    description: 'Compare current version with previous versions',
                    confidence: 0.5,
                    reasoning: 'Version history suggests change tracking may be valuable',
                    suggestedAction: {
                        method: 'compare_latest_versions',
                        params: { modelId: currentContext.modelId },
                    },
                });
            }

            return suggestions.slice(0, 3); // Limit to top 3 suggestions
        } catch (error) {
            console.error('Error generating suggestions:', error);
            return [];
        }
    }

    // Private helper methods

    private calculateModelStatistics(data: any): { totalElements: number; elementTypes: Set<string> } {
        // Implementation for calculating basic statistics
        const elements = this.extractElements(data);
        const elementTypes = new Set(
            elements.map(el => this.getElementType(el)).filter((type): type is string => Boolean(type))
        );

        return {
            totalElements: elements.length,
            elementTypes,
        };
    }

    private analyzeGeometry(data: any): { insights: string[]; anomalies: Anomaly[] } {
        const insights: string[] = [];
        const anomalies: Anomaly[] = [];

        try {
            const elements = this.extractElements(data);
            const geometries = elements.filter(el => el.geometry || el.vertices);

            if (geometries.length > 0) {
                insights.push(`Found ${geometries.length} geometric elements`);

                // Check for degenerate geometry
                const degenerateCount = geometries.filter(el => this.isDegenerateGeometry(el)).length;
                if (degenerateCount > 0) {
                    anomalies.push({
                        type: 'geometry',
                        severity: 'high',
                        description: `${degenerateCount} elements have degenerate geometry`,
                    });
                }
            }
        } catch (error) {
            console.error('Geometry analysis error:', error);
        }

        return { insights, anomalies };
    }

    private analyzeProperties(data: any): { insights: string[]; anomalies: Anomaly[] } {
        const insights: string[] = [];
        const anomalies: Anomaly[] = [];

        try {
            const elements = this.extractElements(data);
            const numericProperties = this.extractNumericProperties(elements);

            // Analyze property distributions
            for (const [propName, values] of Object.entries(numericProperties)) {
                const stats = this.calculateStatistics(values as number[]);
                insights.push(`${propName}: avg=${stats.mean.toFixed(2)}, range=[${stats.min.toFixed(2)}, ${stats.max.toFixed(2)}]`);

                // Detect outliers
                const outliers = this.detectOutliers(values as number[], stats);
                if (outliers.length > 0) {
                    anomalies.push({
                        type: 'property',
                        severity: 'medium',
                        description: `Found ${outliers.length} outliers in ${propName} values`,
                        value: outliers,
                    });
                }
            }
        } catch (error) {
            console.error('Property analysis error:', error);
        }

        return { insights, anomalies };
    }

    private analyzeRelationships(_data: any): { insights: string[]; anomalies: Anomaly[] } {
        const insights: string[] = [];
        const anomalies: Anomaly[] = [];

        // Implementation for relationship analysis
        // This would analyze parent-child relationships, references, etc.

        return { insights, anomalies };
    }

    private analyzePatterns(_data: any, historicalData?: any[]): { insights: string[]; anomalies: Anomaly[] } {
        const insights: string[] = [];
        const anomalies: Anomaly[] = [];

        if (historicalData && historicalData.length > 0) {
            insights.push(`Comparing with ${historicalData.length} historical versions`);

            // Trend analysis could be implemented here
        }

        return { insights, anomalies };
    }

    private generateRecommendations(insights: string[], anomalies: Anomaly[], _data: any): string[] {
        const recommendations: string[] = [];

        if (anomalies.length > 0) {
            recommendations.push('Review and fix identified anomalies before proceeding');
        }

        if (insights.some((i: string) => i.includes('area') || i.includes('volume'))) {
            recommendations.push('Consider spatial analysis for optimization opportunities');
        }

        if (insights.some((i: string) => i.includes('version') || i.includes('commit'))) {
            recommendations.push('Set up automated version comparisons for change tracking');
        }

        return recommendations;
    }

    private calculateAnalysisConfidence(insights: string[], anomalies: Anomaly[]): number {
        const baseConfidence = 0.8;
        const insightBonus = Math.min(insights.length * 0.05, 0.15);
        const anomalyPenalty = anomalies.length * 0.02;

        return Math.max(0, Math.min(1, baseConfidence + insightBonus - anomalyPenalty));
    }

    private generateSummary(insights: string[], anomalies: Anomaly[]): string {
        const totalElements = insights.length;
        const totalAnomalies = anomalies.length;

        let summary = `Analysis complete: ${totalElements} insights generated`;

        if (totalAnomalies > 0) {
            const criticalCount = anomalies.filter(a => a.severity === 'critical').length;
            const highCount = anomalies.filter(a => a.severity === 'high').length;

            summary += `, ${totalAnomalies} anomalies detected`;
            if (criticalCount > 0 || highCount > 0) {
                summary += ` (${criticalCount} critical, ${highCount} high priority)`;
            }
        } else {
            summary += ', no anomalies detected';
        }

        return summary;
    }

    // Utility methods
    private extractElements(data: any): any[] {
        // Extract elements from Speckle data structure
        if (Array.isArray(data)) return data;
        if (data.elements) return data.elements;
        if (data['@elements']) return data['@elements'];
        if (data.objects) return data.objects;
        if (data.children) return data.children;

        return [data]; // Single object
    }

    private getElementType(element: any): string | undefined {
        return element?.type || element?.speckle_type || element?.speckleType;
    }

    private isDegenerateGeometry(element: any): boolean {
        // Check for degenerate geometry (zero area, zero volume, etc.)
        const geometry = element.geometry || element;
        if (!geometry) return false;

        // Simple checks - could be enhanced with proper geometric validation
        if (geometry.area === 0 || geometry.volume === 0) return true;
        if (geometry.vertices && geometry.vertices.length < 3) return true;

        return false;
    }

    private extractNumericProperties(elements: any[]): Record<string, number[]> {
        const properties: Record<string, number[]> = {};

        elements.forEach(element => {
            if (element.parameters) {
                Object.entries(element.parameters).forEach(([key, value]) => {
                    if (typeof value === 'number') {
                        if (!properties[key]) properties[key] = [];
                        properties[key].push(value);
                    }
                });
            }
        });

        return properties;
    }

    private calculateStatistics(values: number[]): { mean: number; std: number; min: number; max: number } {
        const mean = values.reduce((a, b) => a + b, 0) / values.length;
        const variance = values.reduce((a, b) => a + Math.pow(b - mean, 2), 0) / values.length;
        const std = Math.sqrt(variance);
        const min = Math.min(...values);
        const max = Math.max(...values);

        return { mean, std, min, max };
    }

    private detectOutliers(values: number[], stats: any): number[] {
        const threshold = stats.std * this.statisticalThresholds.outlierMultiplier;
        return values.filter(v => Math.abs(v - stats.mean) > threshold);
    }

    private detectModifiedElements(current: any[], previousById: Map<string, any>): Change[] {
        const changes: Change[] = [];

        current.forEach(curr => {
            const prev = previousById.get(curr.id);
            if (prev) {
                // Compare properties
                const propChanges = this.compareProperties(curr, prev);
                if (propChanges.length > 0) {
                    changes.push({
                        type: 'modified',
                        elementType: this.getElementType(curr) || 'Unknown',
                        elementId: curr.id,
                        description: `Modified ${propChanges.join(', ')}`,
                        severity: 'low',
                    });
                }
            }
        });

        return changes;
    }

    private compareProperties(obj1: any, obj2: any): string[] {
        const changes: string[] = [];

        // Compare parameters
        if (obj1.parameters && obj2.parameters) {
            Object.keys(obj1.parameters).forEach(key => {
                if (obj1.parameters[key] !== obj2.parameters[key]) {
                    changes.push(`${key}: ${obj2.parameters[key]} → ${obj1.parameters[key]}`);
                }
            });
        }

        return changes;
    }

    private getGeometryFingerprint(node: any): { vertexCount?: number; faceCount?: number; centroid?: [number, number, number]; volume?: number; area?: number } | null {
        if (!node || typeof node !== 'object') return null;

        const fingerprint: { vertexCount?: number; faceCount?: number; centroid?: [number, number, number]; volume?: number; area?: number } = {};
        let hasAny = false;

        if (Array.isArray(node.vertices) && node.vertices.length >= 3) {
            const vertices = node.vertices;
            const vertexCount = Math.floor(vertices.length / 3);
            fingerprint.vertexCount = vertexCount;

            let sumX = 0, sumY = 0, sumZ = 0;
            for (let i = 0; i + 2 < vertices.length; i += 3) {
                sumX += vertices[i];
                sumY += vertices[i + 1];
                sumZ += vertices[i + 2];
            }
            fingerprint.centroid = [sumX / vertexCount, sumY / vertexCount, sumZ / vertexCount];
            hasAny = true;
        }
        if (Array.isArray(node.faces)) {
            fingerprint.faceCount = node.faces.length;
            hasAny = true;
        }
        if (typeof node.volume === 'number') {
            fingerprint.volume = node.volume;
            hasAny = true;
        }
        if (typeof node.area === 'number') {
            fingerprint.area = node.area;
            hasAny = true;
        }

        return hasAny ? fingerprint : null;
    }

    /**
     * Compare matched elements' geometry (centroid position, vertex/face counts,
     * volume) between versions. Elements without comparable geometry on either side
     * are skipped — added/removed elements are already reported by the caller.
     */
    private detectGeometryChanges(currentElements: any[], previousById: Map<string, any>): Change[] {
        const changes: Change[] = [];
        const CENTROID_MOVE_THRESHOLD = 0.01; // model units; smaller shifts are treated as noise
        const VOLUME_CHANGE_RATIO_THRESHOLD = 0.05; // 5% volume delta

        currentElements.forEach((curr) => {
            const prev = previousById.get(curr.id);
            if (!prev) return;

            const currFp = this.getGeometryFingerprint(curr);
            const prevFp = this.getGeometryFingerprint(prev);
            if (!currFp || !prevFp) return;

            const elementType = this.getElementType(curr) || 'Unknown';

            if (currFp.centroid && prevFp.centroid) {
                const dx = currFp.centroid[0] - prevFp.centroid[0];
                const dy = currFp.centroid[1] - prevFp.centroid[1];
                const dz = currFp.centroid[2] - prevFp.centroid[2];
                const shift = Math.sqrt(dx * dx + dy * dy + dz * dz);

                if (shift > CENTROID_MOVE_THRESHOLD) {
                    changes.push({
                        type: 'moved',
                        elementType,
                        elementId: curr.id,
                        description: `${elementType} ${curr.name || curr.id} moved (shift=${shift.toFixed(3)})`,
                        severity: shift > 1 ? 'high' : 'medium',
                        location: `centroid delta: (${dx.toFixed(2)}, ${dy.toFixed(2)}, ${dz.toFixed(2)})`,
                    });
                    return; // don't also report this element as "modified" below
                }
            }

            const shapeChanged =
                (currFp.vertexCount !== undefined && prevFp.vertexCount !== undefined && currFp.vertexCount !== prevFp.vertexCount)
                || (currFp.faceCount !== undefined && prevFp.faceCount !== undefined && currFp.faceCount !== prevFp.faceCount);

            const volumeChangedSignificantly =
                typeof currFp.volume === 'number' && typeof prevFp.volume === 'number' && prevFp.volume !== 0
                && Math.abs(currFp.volume - prevFp.volume) / Math.abs(prevFp.volume) > VOLUME_CHANGE_RATIO_THRESHOLD;

            if (shapeChanged || volumeChangedSignificantly) {
                const details: string[] = [];
                if (shapeChanged) details.push(`vertices ${prevFp.vertexCount ?? '?'} -> ${currFp.vertexCount ?? '?'}`);
                if (volumeChangedSignificantly) details.push(`volume ${prevFp.volume?.toFixed(2)} -> ${currFp.volume?.toFixed(2)}`);

                changes.push({
                    type: 'modified',
                    elementType,
                    elementId: curr.id,
                    description: `${elementType} ${curr.name || curr.id} geometry changed (${details.join(', ')})`,
                    severity: 'medium',
                });
            }
        });

        return changes;
    }

    private generateChangeSummary(changes: Change[]): string {
        const added = changes.filter(c => c.type === 'added').length;
        const removed = changes.filter(c => c.type === 'removed').length;
        const modified = changes.filter(c => c.type === 'modified').length;
        const moved = changes.filter(c => c.type === 'moved').length;

        return `Changes detected: ${added} added, ${removed} removed, ${modified} modified, ${moved} moved`;
    }

    private assessChangeImpact(changes: Change[]): 'low' | 'medium' | 'high' {
        const highSeverity = changes.filter(c => c.severity === 'high').length;
        const totalChanges = changes.length;

        if (highSeverity > totalChanges * 0.5) return 'high';
        if (highSeverity > 0 || totalChanges > 10) return 'medium';
        return 'low';
    }

    private generateChangeRecommendations(changes: Change[], impact: string): string[] {
        const recommendations: string[] = [];

        if (impact === 'high') {
            recommendations.push('High impact changes detected - consider impact analysis');
        }

        if (changes.some(c => c.type === 'removed')) {
            recommendations.push('Review removed elements for dependencies');
        }

        if (changes.some(c => c.elementType.toLowerCase().includes('structural'))) {
            recommendations.push('Structural changes detected - engineering review recommended');
        }

        return recommendations;
    }

    private countOperations(operations: Array<{ method: string }>): Map<string, number> {
        const counts = new Map<string, number>();

        operations.forEach(op => {
            counts.set(op.method, (counts.get(op.method) || 0) + 1);
        });

        return counts;
    }
}