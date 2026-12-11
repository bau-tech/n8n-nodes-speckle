/**
 * Fuzzy Matching Utilities
 * Implements Levenshtein distance for similarity scoring
 */

export interface Match {
    value: string;
    score: number;
}

/**
 * Calculate Levenshtein distance between two strings
 */
function levenshteinDistance(a: string, b: string): number {
    const matrix: number[][] = [];

    // Initialize matrix
    for (let i = 0; i <= b.length; i++) {
        matrix[i] = [i];
    }
    for (let j = 0; j <= a.length; j++) {
        matrix[0][j] = j;
    }

    // Fill matrix
    for (let i = 1; i <= b.length; i++) {
        for (let j = 1; j <= a.length; j++) {
            if (b.charAt(i - 1) === a.charAt(j - 1)) {
                matrix[i][j] = matrix[i - 1][j - 1];
            } else {
                matrix[i][j] = Math.min(
                    matrix[i - 1][j - 1] + 1, // substitution
                    matrix[i][j - 1] + 1,     // insertion
                    matrix[i - 1][j] + 1      // deletion
                );
            }
        }
    }

    return matrix[b.length][a.length];
}

/**
 * Calculate similarity score (0-1) between two strings
 * 1 = identical, 0 = completely different
 */
export function calculateSimilarity(a: string, b: string): number {
    const aLower = a.toLowerCase();
    const bLower = b.toLowerCase();

    // Exact match
    if (aLower === bLower) return 1.0;

    // Contains match (high score)
    if (aLower.includes(bLower) || bLower.includes(aLower)) {
        return 0.9;
    }

    // Levenshtein-based similarity
    const distance = levenshteinDistance(aLower, bLower);
    const maxLength = Math.max(a.length, b.length);
    
    if (maxLength === 0) return 1.0;
    
    return 1 - (distance / maxLength);
}

/**
 * Find best matches from a list of candidates
 * @param query - Search query
 * @param candidates - List of candidate strings
 * @param threshold - Minimum similarity score (0-1)
 * @returns Sorted array of matches (highest score first)
 */
export function findBestMatches(
    query: string,
    candidates: string[],
    threshold: number = 0.6
): Match[] {
    const matches: Match[] = [];

    for (const candidate of candidates) {
        const score = calculateSimilarity(query, candidate);
        if (score >= threshold) {
            matches.push({ value: candidate, score });
        }
    }

    // Sort by score descending
    matches.sort((a, b) => b.score - a.score);

    return matches;
}

/**
 * Get top N suggestions for a query
 */
export function getSuggestions(
    query: string,
    candidates: string[],
    topN: number = 3,
    threshold: number = 0.4
): string[] {
    const matches = findBestMatches(query, candidates, threshold);
    return matches.slice(0, topN).map(m => m.value);
}
