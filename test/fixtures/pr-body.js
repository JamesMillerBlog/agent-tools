// Shared real-text PR body pieces for gate and `sdlc pr open` tests.
export const SUMMARY = 'Adds a body-section check so the gate rejects empty PR text.'
export const VERIFICATION = 'Ran `npm test`, exit 0, all files passed.'
export const RISKS = 'None: test fixture text only'
/** Flags for `sdlc pr open`. */
export const sectionArgs = ['--summary', SUMMARY, '--verification', VERIFICATION, '--risks', RISKS]
/** Valid sections only, no managed marker. */
export const goodSections = `## Summary\n\n${SUMMARY}\n\n## Verification\n\n${VERIFICATION}\n\n## Risks and follow-up\n\n${RISKS}\n`
/** A passing gate body: managed block plus real sections. */
export const goodBody = `<!-- sdlc:pr v1 -->\n### SDLC\n\nTicket: JAM-355\n<!-- /sdlc:pr -->\n\n${goodSections}`
