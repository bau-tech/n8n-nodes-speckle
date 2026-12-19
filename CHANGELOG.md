# Changelog

## 2.3.0

### Added
- 12 example workflows for the Speckle Trigger in `workflows/triggers/`.
- The `workflows/` folder is now part of the npm package.

### Removed
- The outdated workflows/speckle-new-model-webhook.json example, which listened for an event Speckle does not send.

### Fixed
- README: the trigger output is wrapped in `payload`.

## 2.2.0

### Added
- **Speckle Tool** node (AI Agent tool, `ai_tool` output), folded into this package. It shares the `speckleApi` credential with the Speckle node; the separate `n8n-nodes-speckle-tool` package is no longer needed.
- About 57 operations for agents: projects, models, versions, objects, comments, workspaces, plus BIM analysis:
  `quantity_takeoff`, `model_qa`, `changes_by_category`, `get_viewer_link`, `project_team`, `project_activity`, `resolve_comment`, `edit_comment`.
- `typeFilter` on take-off, QA and insight operations (for example `walls`, `structural columns`).
- `list_projects`, `list_models` and `list_versions` return `totalCount` and `hasMore`.
- Self-correcting errors for agents: "did you mean" suggestions for unknown operations and a usage hint on failed calls.
- Operation reference in `docs/AVAILABLE_FUNCTIONS.md` and a sample workflow, `workflows/speckle-version-review-agent.json`.

### Changed
- The Speckle Tool uses the current Speckle API (Issues API for comments, current model/version mutations, workspace fixes) with legacy fallbacks.
- Insight operations (`analyze_model_data`, `detect_anomalies`, `detect_changes`, `generate_insights`) now analyze real, paged element data instead of only the root object.
- Safety: write and delete operations are hidden unless enabled in the node; mutating operations never use remembered context or an auto-picked project; deletes require `confirm: true`.
- The main Speckle node no longer creates a duplicate auto-generated tool variant.
- Debug logging is opt-in (`SPECKLE_DEBUG=1`); file logging was removed.

### Notes
- New dependencies: `@langchain/core`, `zod`.
- The node type id of the tool is `n8n-nodes-speckle.speckleTool`; workflows built with the old `n8n-speckle-tool` package must be re-pointed.
- Verified with mocked responses and schema checks only; not yet exercised against a live Speckle server.
