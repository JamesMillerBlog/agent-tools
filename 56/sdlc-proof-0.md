# Proof: deterministic merge-pr and completed-only grant-valid (JAM-358)

full suite: exit 0
Test Files  31 passed (31)
Tests  880 passed (880)

targeted (merge-pr, mergefix-grant-valid): exit 0
Test Files  2 passed (2)
Tests  25 passed (25)

apply-check patches/mergefix/grant-valid-completed-only.patch on current main: exit 0
apply-check patches/mergefix/blog.grant-valid-completed-only.patch on fresh clone of blog main: exit 0
protected-paths match for new files (grep, 1 = no match): exit 1
GraphQL query validated read-only against the live schema on a merged PR (fields resolve): exit 0
