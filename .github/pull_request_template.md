Closes #
<!-- Stacked? "Stacked on #<parent>" — base this PR on the parent's branch. -->

## What changed

## Acceptance criteria
- [ ] (copy from the issue and tick)

## Test plan
- [ ] Unit tests
- [ ] UI: `check-ui` screenshots at ~1200px and 375px attached

## Changelog
<!-- One plain-language line for players (what they'll see), or "none". The release step collects these. -->

## Checklist
- [ ] `node js/tests.js && node js/play-tests.js` passes locally
- [ ] No `?v=N` bump and no changelog edits (the release step does those)
- [ ] Docs/ADR updated if behaviour or architecture changed
- [ ] New dependencies recorded (there are no package managers: third-party code is vendored unchanged into `js/vendor/` with its licence, recorded in `AGENTS.md`, and needs an ADR)

<!-- Merge gates: CI green on head · review:approved · "Reviewed at <sha>" matches head. -->
