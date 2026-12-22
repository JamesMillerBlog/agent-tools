# Gate dependencies (`sdlc:requires`) — RETIRED

> **Retired (JAM-350 follow-up):** The containment statement and `sdlc:requires` gate dependency mechanism are retired. The containment statement added no deterministic safety, so `proofs/containment.json`, `sdlc proof verify containment`, `<!-- sdlc:requires containment-proof -->`, `requires-recheck.yml`, `self-requires-recheck.yml`, and the `requires` gate check are being removed via the admin patch at [patches/retire-containment/agent-tools.patch](../patches/retire-containment/agent-tools.patch).
>
> See [patches/retire-containment/README.md](../patches/retire-containment/README.md) for apply steps, rollback instructions, and the full inventory of removed vs retained files.
>
> The registry in `src/lib/requires.js` contained only `containment-proof`; there were no other dependency kinds, so the entire `sdlc:requires` feature is retired.

---

## Historical reference (no longer active)

A PR previously could declare a dependency marker in its body:

```
<!-- sdlc:requires containment-proof -->
```

The gate (`sdlc ci gate`, the `sdlc / gate` check) added a `requires` check that failed while `proofs/containment.json` on `agent-tools` main was missing, invalid, had any failing layer, or had a digest mismatch with `image.lock`.

`recipes/mac-docker/containment-test.sh` is **not** part of this retirement: it remains an executed container smoke/regression test run by `.github/workflows/image.yml`.
