export const queries = {
  // 1️⃣ Projects
  listProjects: `
    query($limit: Int!) {
      activeUser {
        projects(limit: $limit) {
          totalCount
          items {
            id
            name
            description
            createdAt
            updatedAt
            role
            models(limit: 10) {
              totalCount
              items {
                id
                name
                displayName
              }
            }
          }
        }
      }
    }
  `,

  getProject: `
    query($projectId: String!, $modelLimit: Int!) {
      project(id: $projectId) {
        id
        name
        description
        createdAt
        updatedAt
        role
        models(limit: $modelLimit) {
          totalCount
          items {
            id
            name
            description
            createdAt
            updatedAt
          }
        }
      }
    }
  `,

  createProject: `
    mutation CreateProject($input: ProjectCreateInput!) {
      projectMutations {
        create(input: $input) {
          id
          name
          description
          visibility
          createdAt
          updatedAt
          role
        }
      }
    }
  `,

  // 2️⃣ Models
  getModel: `
    query($projectId: String!, $modelId: String!) {
      project(id: $projectId) {
        model(id: $modelId) {
          id
          name
          description
          displayName
          createdAt
          updatedAt
          author { id name avatar }
          previewUrl
        }
      }
    }
  `,

  getModelWithVersions: `
    query($projectId: String!, $modelId: String!, $versionLimit: Int) {
      project(id: $projectId) {
        model(id: $modelId) {
          id
          name
          description
          displayName
          createdAt
          updatedAt
          author { id name avatar }
          previewUrl
          versions(limit: $versionLimit) {
            totalCount
            cursor
            items {
              id
              message
              createdAt
              referencedObject
              sourceApplication
              totalChildrenCount
              authorUser { id name avatar }
            }
          }
        }
      }
    }
  `,







  // 3️⃣ Versions
  getModelVersions: `
    query($projectId: String!, $modelId: String!, $limit: Int!) {
      project(id: $projectId) {
        model(id: $modelId) {
          versions(limit: $limit) {
            totalCount
            items {
              id
              message
              createdAt
              referencedObject
              sourceApplication
              authorUser { id name }
            }
          }
        }
      }
    }
  `,



  getVersionObjects: `
    query($streamId: String!, $versionId: String!) {
      stream(id: $streamId) {
        commit(id: $versionId) {
          id
          referencedObject
        }
      }
    }
  `,

  getVersionMetadata: `
    query($projectId: String!, $modelId: String!, $versionId: String!) {
      project(id: $projectId) {
        model(id: $modelId) {
          version(id: $versionId) {
            id
            message
            referencedObject
            createdAt
            totalChildrenCount
            sourceApplication
          }
        }
      }
    }
  `,

  // 4️⃣ Objects
  getObject: `
    query($streamId: String!, $objectId: String!) {
      stream(id: $streamId) {
        object(id: $objectId) {
          data
        }
      }
    }
  `,


  getFilteredObjectChildren: `
    query($streamId: String!, $objectId: String!, $query: [JSONObject!], $select: [String!]) {
      stream(id: $streamId) {
        object(id: $objectId) {
          totalChildrenCount
          children(query: $query, select: $select) {
            totalCount
            cursor
            objects {
              id
              data
            }
          }
        }
      }
    }
  `,



  // Generic query for model elements
  getModelElements: `
    query($projectId: String!, $modelId: String!, $versionId: String!) {
      project(id: $projectId) {
        model(id: $modelId) {
          version(id: $versionId) {
            id
            message
            referencedObject
          }
        }
      }
    }
  `,

  getElementDetails: `
    query GetElementDetails($projectId: String!, $modelId: String!, $versionId: String!) {
      project(id: $projectId) {
        id
        name
        model(id: $modelId) {
          id
          name
          version(id: $versionId) {
            id
            message
            referencedObject
            createdAt
            sourceApplication
            totalChildrenCount
          }
        }
      }
    }
  `,

  // 5️⃣ Users & Server
  activeUser: `
    query {
      activeUser {
        id
        name
        email
        company
        role
        avatar
      }
    }
  `,

  serverInfo: `
    query {
      serverInfo {
        name
        company
        version
        adminContact
        canonicalUrl
      }
    }
  `,

  // 6️⃣ Comments
};

export const mutations = {
  // Projects
  updateProject: `
    mutation UpdateProject($update: ProjectUpdateInput!) {
      projectMutations {
        update(update: $update) {
          id
          name
          description
          visibility
          updatedAt
          role
        }
      }
    }
  `,

  // Comments


  // Projects
  // NOTE: projectId/modelId/versionId are typed String! here, matching the same
  // fields' type on every query in this file (getProject, getModel, getModelVersions,
  // etc). These mutations previously declared them as ID!, which is a distinct
  // GraphQL scalar from String and caused "variable type mismatch" validation errors
  // against the real Speckle schema (e.g. reported failure deleting a project).
  deleteProject: `
    mutation DeleteProject($projectId: String!) {
      projectMutations {
        delete(id: $projectId)
      }
    }
  `,


  // Versions




};

/**
 * Helper function to traverse nested objects and collect elements
 */
