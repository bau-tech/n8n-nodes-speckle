export interface QueryTemplate {
    name: string;
    description: string;
    query: string;
    variables: Record<string, any>;
}

export class QueryTemplateSystem {
    private templates: Record<string, QueryTemplate>;
    private cache = new Map<string, { expiresAt: number; data: any }>();
    private readonly cacheTtlMs = 180_000;


    constructor(private graphqlRequestFn: (query: string, variables?: any) => Promise<any>) {
        this.templates = this.initializeTemplates();
    }

    private initializeTemplates(): Record<string, QueryTemplate> {
        return {
            user_overview: {
                name: 'user_overview',
                description: 'User profile + projects + workspaces in ONE query',
                query: `query UserOverview($projectLimit: Int!) {
          activeUser {
            id name email company verified createdAt
            projects(limit: $projectLimit) {
              totalCount
              items { id name updatedAt visibility models { totalCount } versions { totalCount } }
            }
            workspaces { items { id name role } }
          }
          serverInfo { name version }
        }`,
                variables: { projectLimit: 10 },
            },

            project_dashboard: {
                name: 'project_dashboard',
                description: 'Complete project: details + models + versions + team in ONE query',
                query: `query ProjectDashboard($projectId: String!, $modelLimit: Int!, $versionLimit: Int!) {
          project(id: $projectId) {
            id name description visibility createdAt updatedAt
            models(limit: $modelLimit) {
              totalCount
              items {
                id name updatedAt
                versions(limit: 1) { items { id message createdAt } }
              }
            }
            versions(limit: $versionLimit) {
              totalCount
              items { id message createdAt referencedObject model { name } authorUser { name } }
            }
            team { id role user { id name } }
            issues(input: { limit: 5 }) {
              totalCount
              items { id title status rawDescription createdAt author { user { name } } }
            }
          }
        }`,
                variables: { modelLimit: 10, versionLimit: 10 },
            },

            automation_status: {
                name: 'automation_status',
                description: 'All automations + recent runs',
                query: `query AutomationStatus($projectId: String!) {
          project(id: $projectId) {
            id name
            automations {
              items {
                id name enabled createdAt
                runs(limit: 10) {
                  totalCount
                  items {
                    id status createdAt
                    functionRuns { id status statusMessage elapsed }
                  }
                }
              }
            }
          }
        }`,
                variables: {},
            },

            analyze_project_health: {
                name: 'analyze_project_health',
                description: 'Analyze project activity and health metrics',
                query: `query AnalyzeProjectHealth($projectId: String!, $versionLimit: Int!) {
          project(id: $projectId) {
            id name description createdAt updatedAt
            models { totalCount }
            versions(limit: $versionLimit) {
              totalCount
              items {
                id message createdAt sourceApplication
                authorUser { id name }
              }
            }
            team { id role user { id name } }
            issues(input: { limit: 20 }) {
              totalCount
              items { id title status createdAt author { user { name } } }
            }
          }
        }`,
                variables: { versionLimit: 50 },
            },

            get_model_evolution: {
                name: 'get_model_evolution',
                description: 'Track model changes over time with version history',
                query: `query GetModelEvolution($projectId: String!, $modelId: String!, $versionLimit: Int!) {
          project(id: $projectId) {
            id name
            model(id: $modelId) {
              id name description createdAt updatedAt
              versions(limit: $versionLimit) {
                totalCount
                items {
                  id message createdAt referencedObject
                  totalChildrenCount sourceApplication
                  authorUser { id name }
                }
              }
            }
          }
        }`,
                variables: { versionLimit: 100 },
            },
        };

    }

    async executeTemplate(templateName: string, variables: Record<string, any> = {}): Promise<any> {
        const template = this.templates[templateName];
        if (!template) throw new Error(`Template not found: ${templateName}`);

        const finalVars = { ...template.variables, ...variables };
        const cacheKey = `${templateName}:${JSON.stringify(finalVars)}`;
        const cached = this.cache.get(cacheKey);
        if (cached && cached.expiresAt > Date.now()) {
            return cached.data;
        }

        const result = await this.graphqlRequestFn(template.query, finalVars);
        const actualTokens = Math.ceil(JSON.stringify(result).length / 4);

        const response = {
            ...result,
            _template: templateName,
            _actualTokens: actualTokens,
            _description: template.description,
        };

        this.cache.set(cacheKey, {
            data: response,
            expiresAt: Date.now() + this.cacheTtlMs,
        });

        return response;
    }

    listTemplates(): Array<{ name: string; description: string }> {
        return Object.values(this.templates).map((t) => ({
            name: t.name,
            description: t.description,
        }));
    }
}
