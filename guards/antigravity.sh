#!/bin/sh
# Native Antigravity hooks fail open on nonzero exit or invalid JSON.
# Catch a missing Node binary/module and translate it into a policy denial.
if output=$("$1" "$2" antigravity); then
  printf '%s\n' "$output"
else
  printf '%s\n' '{"decision":"deny","reason":"SDLC host guard failed; restore guard before running tools"}'
fi
exit 0
