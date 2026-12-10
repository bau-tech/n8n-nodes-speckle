/**
 * Legacy (deprecated) GraphQL operations, used only as a fallback when the
 * server rejects the current ones (older self-hosted Speckle servers).
 * Responses are aliased to match the shape of the current operations where possible.
 */
export const legacyQueries = {
  userSearch: `
    query($query: String!, $limit: Int = 10) {
      userSearch(query: $query, limit: $limit) {
        items {
          id
          name
          avatar
        }
      }
    }
  `,

  projectComments: `
    query($projectId: String!, $limit: Int!) {
      project(id: $projectId) {
        id
        name
        issues: commentThreads(limit: $limit) {
          totalCount
          items {
            id
            description: text { doc }
            rawDescription: rawText
            createdAt
            updatedAt
            archived
            author { id name avatar }
            replies {
              totalCount
              items {
                id
                description: text { doc }
                rawDescription: rawText
                createdAt
                archived
                author { id name avatar }
              }
            }
          }
        }
      }
    }
  `,
};

export const legacyMutations = {
  commentCreate: `
    mutation($projectId: String!, $content: JSONObject!, $resourceIdString: String!) {
      commentMutations {
        create(input: {
          projectId: $projectId,
          content: { doc: $content },
          resourceIdString: $resourceIdString
        }) {
          id
          rawText
          authorId
          createdAt
        }
      }
    }
  `,

  commentReply: `
    mutation($projectId: String!, $threadId: String!, $content: JSONObject!) {
      commentMutations {
        reply(input: {
          projectId: $projectId,
          threadId: $threadId,
          content: { doc: $content }
        }) {
          id
          rawText
          authorId
          createdAt
        }
      }
    }
  `,

  commentArchive: `
    mutation($projectId: String!, $commentId: String!, $archived: Boolean!) {
      commentMutations {
        archive(input: { projectId: $projectId, commentId: $commentId, archived: $archived })
      }
    }
  `,

  commentEdit: `
    mutation($projectId: String!, $commentId: String!, $content: JSONObject!) {
      commentMutations {
        edit(input: {
          projectId: $projectId,
          commentId: $commentId,
          content: { doc: $content }
        }) {
          id
          rawText
          authorId
          updatedAt
        }
      }
    }
  `,

  commentMarkViewed: `
    mutation($projectId: String!, $commentId: String!) {
      commentMutations {
        markViewed(input: { projectId: $projectId, commentId: $commentId })
      }
    }
  `,

  startFileImport: `
    mutation($projectId: String!, $modelId: String!, $fileId: String!, $etag: String!) {
      fileUploadMutations {
        startFileImport(input: { projectId: $projectId, modelId: $modelId, fileId: $fileId, etag: $etag }) {
          id
          fileName
          convertedStatus
          convertedMessage
          uploadComplete
        }
      }
    }
  `,
};
