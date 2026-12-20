# Proof: attestation cert renewal in refresh-token (JAM-355 item 76)

| Check | Command | Exit |
|---|---|---|
| Full suite | `npx vitest run` | 0 (38 files, 1080 passed, 1 skipped) |
| New and touched tests | `npx vitest run test/attest.test.js test/recipe.test.js test/computer.test.js` | 0 (83 passed) |
| Live, throwaway container | `sdlc recipe create mac-docker` (unique instance) | 0 |
| Live explicit refresh | `sdlc recipe refresh-token <throwaway>` | 0; cert nbf 1797805994 -> 1797806003, exp 1797849194 -> 1797849203, same key, attestation.renewed true, cert and key mode 600 owner agent |
| Live restart then refresh | `docker restart` then `sdlc recipe refresh-token` | 0; cert and key present afterwards, new window |
| Cleanup | `sdlc recipe destroy mac-docker` | 0; 0 containers remain |

Tests cover: expiry boundaries (remaining == margin no renew, margin-1s renew, 0 expired, not yet valid), forced renewal,
tmpfs-cleared key regeneration, failed write keeps old cert, no CA key, explicit refresh-token exit 1 on renewal
failure with token already written, computer `refresh` order and failure behaviour, gate accepts renewed cert and rejects
expired / other CA / other key / replayed old proof past its window (throwaway keys only).
sdlc-computer and other live containers were not touched.
