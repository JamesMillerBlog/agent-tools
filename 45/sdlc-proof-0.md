# S3.1 proof (JAM-358)
commit: 73feaff
vitest grant-s3: exit 0 (Tests 55 passed (55))
vitest full: exit 0 (Tests 600 passed (600))
package.json diff lines vs main: 0
valid o/r#7 @ aaaaaaa
CLI valid: exit 0
grant-verify: invalid: sha_mismatch: grant is not for the current head commit
CLI wrong head: exit 1
grant-verify: invalid: expired: grant has expired
CLI expired: exit 1
grant-verify: usage: need <credential.json> and <grant-line-or-file>
usage: grant-verify.mjs <credential.json> <grant-line-or-file> --repo R --pr N --head SHA [--now ISO]
CLI usage: exit 2
