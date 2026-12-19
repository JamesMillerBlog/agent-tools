# Workflows

`test.yml` runs Vitest for every pull request, without a paths filter.
If workflow-scope permission blocks its push, complete text is in the skeleton PR.

Future files are documented rather than installed as invalid or misleading YAML:

- `gate.yml`: T7 reusable workflow, one `gate` job.
- `self-gate.yml`: T7 dogfood caller.
- `image.yml`: T6 multi-architecture image build and GHCR push.

Private repository visibility does not permit public blog workflow reuse.
