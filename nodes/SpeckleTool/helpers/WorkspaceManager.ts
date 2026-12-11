export class WorkspaceManager {
    constructor(private graphqlRequestFn: (query: string, variables?: any) => Promise<any>) {}

    async listWorkspaces(options: { limit?: number; cursor?: string | null } = {}) {
        const { limit = 25, cursor = null } = options;
        const query = `query ($limit: Int!, $cursor: String) {
      activeUser {
        workspaces(limit: $limit, cursor: $cursor) {
          totalCount
          cursor
          items {
            id name description slug createdAt updatedAt role
            team { items { id role } }
          }
        }
      }
    }`;

        const data = await this.graphqlRequestFn(query, { limit, cursor });
        const workspaces = data.activeUser.workspaces;

        return {
            items: workspaces.items.map((w: any) => ({ ...w, teamSize: w.team.items.length })),
            pagination: {
                totalCount: workspaces.totalCount,
                hasMore: workspaces.cursor !== null,
                nextCursor: workspaces.cursor,
            },
        };
    }

    async getWorkspace(workspaceId: string, options: { includeProjects?: boolean } = {}) {
        const { includeProjects = true } = options;
        // $projectLimit is only declared when it's actually referenced below — GraphQL
        // rejects a query that declares a variable it never uses in the selection set.
        const query = `query ($id: String!${includeProjects ? ', $filterWorkspaceId: ID!, $projectLimit: Int!' : ''}) {
      workspace(id: $id) {
        id name description slug createdAt updatedAt role
        team {
          totalCount
          items { id role user { id name } }
        }
      }
      ${
          includeProjects
              ? `activeUser {
        projects(limit: $projectLimit, filter: { workspaceId: $filterWorkspaceId }) {
          totalCount
          items { id name visibility updatedAt models { totalCount } versions { totalCount } }
        }
      }`
              : ''
      }
    }`;

        const data = await this.graphqlRequestFn(query, { id: workspaceId, filterWorkspaceId: workspaceId, projectLimit: 50 });
        const workspace = { ...data.workspace, teamSize: data.workspace.team.totalCount };
        if (includeProjects) workspace.projects = data.activeUser.projects;

        return { workspace };
    }

    async createWorkspace(input: { name: string; description?: string; logo?: string }) {
        const mutation = `mutation ($input: WorkspaceCreateInput!) {
      workspaceMutations { create(input: $input) { id name slug } }
    }`;
        const data = await this.graphqlRequestFn(mutation, { input });
        return { workspace: data.workspaceMutations.create };
    }

    async updateWorkspace(workspaceId: string, updates: any) {
        const mutation = `mutation ($input: WorkspaceUpdateInput!) {
      workspaceMutations { update(input: $input) { id name description } }
    }`;
        const input = { id: workspaceId, ...updates };
        const data = await this.graphqlRequestFn(mutation, { input });
        return { workspace: data.workspaceMutations.update };
    }

    async deleteWorkspace(workspaceId: string) {
        const mutation = `mutation ($workspaceId: String!) {
      workspaceMutations { delete(workspaceId: $workspaceId) }
    }`;
        const data = await this.graphqlRequestFn(mutation, { workspaceId });
        return { success: data.workspaceMutations.delete };
    }

    async listTeamMembers(workspaceId: string, options: { limit?: number } = {}) {
        const { limit = 50 } = options;
        const query = `query ($id: String!, $limit: Int!) {
      workspace(id: $id) {
        team(limit: $limit) {
          totalCount
          items { id role joinDate user { id name } }
        }
      }
    }`;
        const data = await this.graphqlRequestFn(query, { id: workspaceId, limit });
        return { items: data.workspace.team.items, totalCount: data.workspace.team.totalCount };
    }

    async inviteToWorkspace(
        workspaceId: string,
        invites: Array<{ email: string; role: string; serverRole?: string }>,
    ) {
        const mutation = `mutation ($workspaceId: String!, $input: [WorkspaceInviteCreateInput!]!) {
      workspaceMutations { invites { batchCreate(workspaceId: $workspaceId, input: $input) { id name } } }
    }`;
        // The current API identifies the workspace role by `roleId` (e.g. "workspace:member").
        const input = invites.map(({ email, role, serverRole }) => ({
            email,
            roleId: role,
            ...(serverRole && { serverRole: serverRole.toUpperCase() }),
        }));
        const data = await this.graphqlRequestFn(mutation, { workspaceId, input });
        return { workspace: data.workspaceMutations.invites.batchCreate };
    }

    async updateTeamMemberRole(workspaceId: string, userId: string, role: string) {
        const mutation = `mutation ($input: WorkspaceRoleUpdateInput!) {
      workspaceMutations { updateRole(input: $input) { id role } }
    }`;
        const data = await this.graphqlRequestFn(mutation, {
            input: { workspaceId, userId, role },
        });
        return { member: data.workspaceMutations.updateRole };
    }

    async removeTeamMember(workspaceId: string, userId: string) {
        // A null role removes the user from the workspace.
        const mutation = `mutation ($input: WorkspaceRoleUpdateInput!) {
      workspaceMutations { updateRole(input: $input) { id } }
    }`;
        const data = await this.graphqlRequestFn(mutation, { input: { workspaceId, userId, role: null } });
        return { success: !!data.workspaceMutations.updateRole };
    }

    async leaveWorkspace(workspaceId: string) {
        const mutation = `mutation ($id: ID!) {
      workspaceMutations { leave(id: $id) }
    }`;
        const data = await this.graphqlRequestFn(mutation, { id: workspaceId });
        return { success: data.workspaceMutations.leave };
    }

    async listWorkspaceProjects(
        workspaceId: string,
        options: { limit?: number; search?: string } = {},
    ) {
        const { limit = 50, search = null } = options;
        // $search is always referenced in the filter below (even when null) — GraphQL
        // rejects a query that declares a variable it never uses in the selection set,
        // which previously broke every call made without an explicit search term.
        const query = `query ($workspaceId: ID!, $limit: Int!, $search: String) {
      activeUser {
        projects(limit: $limit, filter: { workspaceId: $workspaceId, search: $search }) {
          totalCount
          items { id name description visibility updatedAt models { totalCount } versions { totalCount } }
        }
      }
    }`;
        const data = await this.graphqlRequestFn(query, {
            workspaceId,
            limit,
            search,
        });
        return {
            items: data.activeUser.projects.items,
            totalCount: data.activeUser.projects.totalCount,
        };
    }

    async moveProject(projectId: string, targetWorkspaceId: string) {
        const mutation = `mutation ($projectId: String!, $workspaceId: String!) {
      workspaceMutations { projects { moveToWorkspace(projectId: $projectId, workspaceId: $workspaceId) { id name } } }
    }`;
        const data = await this.graphqlRequestFn(mutation, {
            projectId,
            workspaceId: targetWorkspaceId,
        });
        return { project: data.workspaceMutations.projects.moveToWorkspace };
    }

    async getWorkspaceUsage(workspaceId: string) {
        const query = `query ($id: String!, $filterWorkspaceId: ID!) {
      workspace(id: $id) {
        id name
        team(limit: 0) { totalCount }
      }
      activeUser {
        projects(filter: { workspaceId: $filterWorkspaceId }, limit: 0) { totalCount }
      }
    }`;
        const data = await this.graphqlRequestFn(query, { id: workspaceId, filterWorkspaceId: workspaceId });
        return {
            usage: {
                team: { current: data.workspace.team.totalCount },
                projects: { current: data.activeUser.projects.totalCount },
            },
        };
    }

    async getWorkspaceActivity(workspaceId: string, options: { days?: number } = {}) {
        const { days = 30 } = options;
        // workspaceId filters on ProjectFilter are typed String elsewhere in this file
        // (getWorkspace, listWorkspaceProjects, getWorkspaceUsage) — ID! here was a mismatch.
        const query = `query ($workspaceId: ID!) {
      activeUser {
        projects(filter: { workspaceId: $workspaceId }, limit: 100) {
          items {
            id name updatedAt
            versions(limit: 100) {
              items { createdAt authorUser { id } }
            }
          }
        }
      }
    }`;
        const data = await this.graphqlRequestFn(query, { workspaceId });

        const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
        let activeProjects = 0,
            recentVersions = 0;
        const contributors = new Set();

        data.activeUser.projects.items.forEach((p: any) => {
            const recent = p.versions.items.filter(
                (v: any) => new Date(v.createdAt).getTime() > cutoff,
            );
            if (recent.length > 0) {
                activeProjects++;
                recentVersions += recent.length;
                recent.forEach((v: any) => v.authorUser?.id && contributors.add(v.authorUser.id));
            }
        });

        return {
            period: `Last ${days} days`,
            summary: {
                totalProjects: data.activeUser.projects.items.length,
                activeProjects,
                recentVersions,
                activeContributors: contributors.size,
            },
        };
    }

    async getUserWorkspacesOverview() {
        const query = `query {
      activeUser {
        workspaces { items { id name role team { totalCount } } }
        projects(limit: 0) { totalCount }
      }
    }`;
        const data = await this.graphqlRequestFn(query);
        return {
            totalWorkspaces: data.activeUser.workspaces.items.length,
            totalProjects: data.activeUser.projects.totalCount,
            workspaces: data.activeUser.workspaces.items,
        };
    }

    async searchAcrossWorkspaces(searchQuery: string, options: { limit?: number } = {}) {
        const { limit = 20 } = options;
        const query = `query ($search: String!, $limit: Int!) {
      activeUser {
        projects(limit: $limit, filter: { search: $search }) {
          items {
            id name description
            workspace { id name }
          }
        }
      }
    }`;
        const data = await this.graphqlRequestFn(query, { search: searchQuery, limit });
        return { query: searchQuery, results: data.activeUser.projects.items };
    }
}
