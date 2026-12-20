# CP2 live refusal proof (agent-tools, ruleset 30002657)
Run: 2026-12-20T07:59:31Z, inside sdlc recipe container (app token, no host creds).
Throwaway PR: https://github.com/JamesMillerBlog/agent-tools/pull/36 (docs-only, head b8ab21c408d17739872c502e5f1e5a91ca543432, no grant).
Preflight (--check-only): pass, exit 0 (after sdlc / gate went green; earlier attempts exit 1 "sdlc / gate not green; NO MERGE CALL").
Merge attempt (--attempt-refused-merge):
```
{"preflight":"pass","repo":"JamesMillerBlog/agent-tools","pr":36,"sha":"b8ab21c408d17739872c502e5f1e5a91ca543432","grant":"absent","rulesetId":30002657,"mode":"--attempt-refused-merge"}
HTTP 405
{"message":"Repository rule violations found\n\nRequired status check \"sdlc / grant-valid\" is expected.\n\n","documentation_url":"https://docs.github.com/rest/pulls/pulls#merge-a-pull-request","status":"405"}
Live refusal proven; merged=false; exit=0
exit=0
```
Result: HTTP 405 "Required status check \"sdlc / grant-valid\" is expected." Script exit 0, merged=false.
Cleanup: PR 36 closed (not merged), branch deleted; see close output in report.

## Cleanup
```
close HTTP 200
branch delete HTTP 204
state closed merged false
```
