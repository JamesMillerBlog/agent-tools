// @ts-check
import { createHash } from 'node:crypto'
import { APP_LOGIN } from './attest.js'
import { findMarkedComment } from './coderabbit-tag.js'
import { GitHubError } from './github.js'

/** Normalize bot login by stripping GitHub's REST "[bot]" suffix and lowercasing.
 * @param {string} login
 */
export function normalizeBotLogin(login) {
  return login.replace(/\[bot\]$/i, '').toLowerCase()
}

/** GraphQL omits "[bot]" on Bot logins; require __typename === "Bot" when present (or type === "Bot" on REST).
 * Never accept a bare login without "[bot]" when no Bot type discriminator is present.
 * @param {any} author @param {string} [appLogin]
 */
export function isAppAuthor(author, appLogin = APP_LOGIN) {
  if (typeof author?.login !== 'string') return false
  if (normalizeBotLogin(author.login) !== normalizeBotLogin(appLogin)) return false
  if (author.__typename !== undefined) return author.__typename === 'Bot'
  if (author.type !== undefined) return author.type === 'Bot'
  return author.login.toLowerCase() === appLogin.toLowerCase()
}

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
  return findMarkedComment(
    comments.filter((comment) => isAppAuthor(comment?.author)),
    marker,
    { body: `${body}\n\n${marker}` },
  )
}

/** Fixed mutation surface: no arbitrary GraphQL, reviews, edits, deletion or merge.
 * @param {ReturnType<import('./github.js').createGitHub>} api
 * @param {string} threadId @param {string} body
 */
export async function postReply(api, threadId, body) {
  const result = await api.request('POST', '/graphql', {
    query: `mutation($threadId:ID!,$body:String!) {
      addPullRequestReviewThreadReply(input:{pullRequestReviewThreadId:$threadId,body:$body}) {
        comment { id url author { __typename login } }
      }
    }`, variables: { threadId, body },
  })
  const comment = result?.data?.addPullRequestReviewThreadReply?.comment
  if (result?.errors?.length || typeof comment?.id !== 'string' || typeof comment?.url !== 'string' || !isAppAuthor(comment?.author)) {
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
