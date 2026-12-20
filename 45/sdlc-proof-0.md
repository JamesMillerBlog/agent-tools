# S3.1b proof (JAM-358, grant v2 batch)
commit: 16a575b
vitest grant-s3: exit 0 (Tests 88 passed (88))
vitest full: exit 0 (Tests 633 passed (633))
package.json diff lines vs main: 0
valid JamesMillerBlog/agent-tools#7 @ aaaaaaa (batch of 3)
CLI entry 7 valid: exit 0
valid JamesMillerBlog/agent-tools#9 @ bbbbbbb (batch of 3)
CLI entry 9 valid: exit 0
valid JamesMillerBlog/blog#3 @ ccccccc (batch of 3)
CLI blog entry valid: exit 0
grant-verify: invalid: sha_mismatch: grant is not for the current head commit
CLI entry 7 head moved: exit 1
grant-verify: invalid: pr_mismatch: pull request is not in the grant
CLI PR not listed: exit 1
grant-verify: invalid: expired: grant has expired
CLI expired: exit 1
grant-verify: usage: need <credential.json> and <grant-line-or-file>
usage: grant-verify.mjs <credential.json> <grant-line-or-file> --repo R --pr N --head SHA [--now ISO]
CLI usage: exit 2
