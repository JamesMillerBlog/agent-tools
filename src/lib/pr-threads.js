// @ts-check
import { createHash } from 'node:crypto'
import { APP_LOGIN } from './attest.js'
import { findMarkedComment } from './coderabbit-tag.js'
import { GitHubError } from './github.js'

/** Hidden retry key scoped to canonical thread and exact UTF-8 body, never caller IDs.
 * @param {string} thread @param {string} body
 */
export function replyMarker(thread, body) {
  const hash = createHash('sha256').update(body, 'utf8').digest('hex')
  return `<!-- sdlc:review-reply v1 ${thread} ${hash} -->`
}

/** Only our app's identical body and marker counts; copied markers cannot suppress replies.
 * @param {any[]} comments @param {string} body @param {string} marker
 */
export function existingReply(comments, body, marker) {
  return findMarkedComment(comments, marker, { author: APP_LOGIN, body: `${body}\n\n${marker}` })
}

/** Fixed mutation surface: no arbitrary GraphQL, reviews, edits, deletion or merge.
 * @param {ReturnType<import('./github.js').createGitHub>} api
 * @param {string} threadId @param {string} body
 */
export async function postReply(api, threadId, body) {
  const result = await api.request('POST', '/graphql', {
    query: `mutation($threadId:ID!,$body:String!) {
      addPullRequestReviewThreadReply(input:{pullRequestReviewThreadId:$threadId,body:$body}) {
        comment { id url author { login } }
      }
    }`, variables: { threadId, body },
  })
  const comment = result?.data?.addPullRequestReviewThreadReply?.comment
  if (result?.errors?.length || typeof comment?.id !== 'string' || typeof comment?.url !== 'string' || comment?.author?.login !== APP_LOGIN) {
    throw new GitHubError('GitHub did not confirm an app-authored review reply')
  }
  return comment
}

/** @param {ReturnType<import('./github.js').createGitHub>} api @param {string} threadId */
export async function resolveThread(api, threadId) {
  const result = await api.request('POST', '/graphql', {
    query: `mutation($threadId:ID!) { resolveReviewThread(input:{threadId:$threadId}) { thread { id isResolved } } }`,
    variables: { threadId },
  })
  const thread = result?.data?.resolveReviewThread?.thread
  if (result?.errors?.length || thread?.id !== threadId || thread?.isResolved !== true) {
    throw new GitHubError('GitHub did not confirm resolved review thread')
  }
  return thread
}
