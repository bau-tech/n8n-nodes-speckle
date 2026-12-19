# n8n-nodes-speckle

**Your Speckle data, on autopilot.**

A native n8n integration for [Speckle](https://speckle.systems/) — the open-source data hub for AEC (Architecture, Engineering, Construction). Pull projects, models, and versions out of Speckle, and push versions, comments, properties, and files back in — both directions, one node, no scraper or API glue code.

[n8n](https://n8n.io/) is a [fair-code licensed](https://docs.n8n.io/reference/license/) workflow automation platform. This package exposes Speckle's GraphQL API as a node with 10 resources covering projects, models, versions, objects, comments, webhooks, and more, including BIM-specific helpers for IFC/Revit/Tekla metadata extraction and model analytics — plus a **Speckle Trigger** node that starts workflows on Speckle project events and a **Speckle Tool** node for AI Agents.

```
Speckle  ⇄  n8n workflow  ⇄  Anywhere
(reads)     (orchestration)   (Slack, email, spreadsheets,
(writes)                       databases, forms, 400+ apps)
```

## Why teams add this node

| | |
|---|---|
| **Automate** | **Retire the manual export.** Stop asking someone to open the viewer, export a schedule, and paste it into a spreadsheet. Let a new version trigger the whole reporting chain automatically. |
| **React** | **Respond the moment a model changes.** A dedicated trigger starts your workflow the instant a version lands, a comment is left, or a model updates — no polling, no webhook plumbing to babysit. |
| **Connect** | **Reach every tool your team already uses.** Speckle data becomes just another step in n8n — hand it to Slack, a database, a spreadsheet, an email, or any of the hundreds of apps n8n already speaks to. |
| **Understand** | **Speaks Revit, IFC, and Tekla — not just geometry.** Built for real BIM data, not generic 3D blobs: it reasons about categories, parameters, and element types the way your discipline already does. |
| **Two-way** | **It doesn't just watch Speckle — it acts on it.** Everything above runs in reverse just as easily: a form submission, a database update, or a schedule can create a new project or model, commit a new version, update an object's properties, drop in a comment, or import a file — straight from a workflow, with no direct API calls of your own. |

## Installation

### Prerequisites
- Node.js v18.17.0 or higher
- npm
- A Speckle account and a personal access token

### Install via npm

```bash
npm install n8n-nodes-speckle
```

Then follow n8n's guide for [installing community nodes](https://docs.n8n.io/integrations/community-nodes/installation/).

### Development / local install

```bash
git clone <this-repository-url>
cd n8n-nodes-speckle

npm install
npm run build

# Link into your n8n custom nodes directory
npm link
mkdir -p ~/.n8n/custom
cd ~/.n8n/custom
npm init -y
npm link n8n-nodes-speckle

n8n start
```

## Configuration

1. Get a Speckle Personal Access Token:
   - Go to your Speckle server (e.g. `https://app.speckle.systems`)
   - Profile Settings → Developer Settings → New Token
   - Grant the scopes you need (e.g. `streams:read`, `profile:read`; add `tokens:write` if you'll use the Token resource)

2. In n8n, create a new credential of type **Speckle**:
   - **Speckle Server URL**: `https://app.speckle.systems` (or your self-hosted URL)
   - **Personal Access Token**: paste your token

The credential authenticates against the server's `/graphql` endpoint and is verified with an `activeUser` test query on save.

## Resources & Operations

| Resource | Operations |
|---|---|
| **Project** | Create, Update, Delete, Get, Get Many, Get By Name, Search, Get Team, Invite User, Update Role, Remove User, Leave, Get Activity, Import File, Download File, List Blobs, Transfer To Server, Export/Import Transfer Payload |
| **Model** | Create, Update, Delete, Get, Get Many, Get By Name, Transfer To Server, Export/Import Transfer Payload |
| **Version** | Create, Update, Delete, Get, Get Many, Diff, Move To Model, Mark Received, Transfer To Server, Export/Import Transfer Payload |
| **Object** | Create, Get Many (summary / flattened / raw output), Filter Objects, Extract Element Table (IFC / Revit / Tekla), Generate Model Analytics, Fetch Graph, Validate IDS, Object Property Validation, Update Properties |
| **User** | Get Active User, Search |
| **Server** | Get |
| **Comment** | Create, Reply, Edit, Archive, Mark Viewed, Get Project Comments |
| **Webhook** | Create, Update, Delete, Get, Get Many, Test |
| **Token** | Create, Revoke |
| **Viewer** | Get Embed Link |

There is also a separate **Speckle Trigger** node (see below) for starting workflows on Speckle events, instead of polling with the Webhook resource.

### Highlights

- **Create Object from raw JSON** — push an arbitrary JSON payload as a new Speckle object (with an optional new version pointing at it), without needing a source file or an existing object to copy.
- **BIM data extraction** — pull flattened, chart-ready tables from object graphs for IFC, Revit, and Tekla models, including category/parameter filtering.
- **Model analytics** — generate element-count analytics (beams, floors, columns, walls, etc.) for a version.
- **Property validation & updates** — validate object properties (equals, greater/less than, has value, true/false) and write updates back as a new version.
- **Cross-server transfer** — copy or export/import projects, models, and versions (with full object graphs) between Speckle servers.
- **Viewer embedding** — get an embeddable link and `<iframe>` snippet for the Speckle 3D viewer.
- **Project / Model / Version pickers** — every Project, Model and Version field can be chosen from a searchable list, pasted as a Speckle URL, or given as an ID.
- **Debug logging** — an "Enable Debug Logging" toggle on the node logs GraphQL requests/responses (with the token masked) to the n8n console.
- **Return All pagination** — Project, Model, and Version "Get Many" operations have a "Return All" toggle that pages through the full cursor-based result set instead of capping at `Limit`.
- **Get By Name lookups** — find a Project or Model by its exact name, without needing to know its ID first.
- **Webhook Test** — send a synthetic test payload directly to a webhook's URL to verify connectivity/auth without waiting for a real Speckle event.

## Speckle Trigger

The **Speckle Trigger** node starts a workflow whenever a chosen event happens on a Speckle project (new version, new comment, branch changes, etc.). Unlike the Webhook resource on the main node (which requires you to manually create/delete the webhook and wire it to a generic n8n Webhook node), the trigger node manages the webhook's lifecycle automatically:

- **On activation**, it creates a Speckle webhook pointing at the workflow's production webhook URL.
- **On deactivation**, it deletes that webhook again.
- Each time the workflow runs, the raw Speckle webhook body is passed through as the trigger's output. Speckle wraps everything in `payload`, so expressions read `$json.payload.streamId`, `$json.payload.event.event_name` and `$json.payload.event.data`.

Setup:
1. Add a **Speckle Trigger** node.
2. Select the **Project** to watch and the **Events** that should fire the workflow (defaults to `Version Created`). Available events, grouped by resource:
   - **Project**: Updated, Deleted, Access Granted, Access Removed, Invite Sent, Invite Accepted, Invite Declined, Access Requested, Access Request Declined
   - **Model**: Created, Updated, Deleted
   - **Version**: Created, Updated, Received, Deleted, Moved
   - **Comment**: Created, Archived, Reply, Mention
3. Activate the workflow — the webhook is created automatically. Deactivating the workflow removes it again.

> The dropdown labels use Speckle's current Project/Model/Version terminology, but under the hood these map to the server's legacy `stream_*`/`branch_*`/`commit_*` webhook trigger strings — confirmed against a live self-hosted server (speckle-server 2.31.14) that webhook triggers were deliberately kept on the old naming for backward compatibility, even though the public API itself now uses Project/Model/Version.
>
> There's no event for "a brand-new project was created" — Speckle webhooks are always attached to one already-existing project, so nothing can be listening before a project exists. There's no server-wide webhook to work around this.

> The Automation and Workspace resources were removed — they depend on Speckle modules (Automate, Workspaces) that aren't enabled on every self-hosted server and returned server-side errors when tested against one. If your server has these modules enabled and you'd like them back, they can be re-added.

[workflows/triggers/](workflows/triggers/README.md) holds 12 ready-to-import examples.

> On speckle-server 2.x releases tested, **Project Access Granted** and **Project Access Removed** send no webhook, although the server accepts them as triggers.

## Speckle Tool (AI Agent)

The **Speckle Tool** node lets an n8n **AI Agent** work with Speckle. It has no regular input or output: add an AI Agent node and connect Speckle Tool to its **Tool** input. It uses the same **Speckle API** credential as the other nodes.

- The agent talks to it with natural language or JSON (`{ "method": "find_elements_by_type", "params": { "modelId": "Architecture", "typeFilter": "Wall" } }`), including batches (`{ "operations": [...] }`).
- Around 60 operations: projects, workspaces, models, versions, comments, model analysis (summaries, anomalies, changes, insights) and BIM element and property search. Every operation's parameters are listed in the tool description, and the `help` operation returns them on request.
- Built for BIM questions: `quantity_takeoff` (area, volume and length per category, level, family or type), `model_qa` (missing names, categories, levels, properties and duplicate IDs with a health score), `changes_by_category` (added, removed and modified elements per category between two versions) and `get_viewer_link` (a link to open the project, model or version in Speckle). The older `analyze_model_data`, `detect_anomalies`, `detect_changes` and `generate_insights` operations now run on the same real element data (data health, quantity outliers, plain-language findings), and loaded models are cached for a few minutes so follow-up analyses are fast. It can also report the `project_team`, the `project_activity` feed (versions per author and model over a number of days), and `resolve_comment` / `edit_comment` for issue triage.
- Optionally pick a default **Project / Model / Version** in the node; the agent uses them when a request doesn't name one.
- Safe by default: **Allow Write Operations** and **Allow Delete Operations** are off, deletes additionally need `params.confirm = true` from the agent, and writes never fall back to a guessed project: the agent must name it.
- Responses are size-capped so a single tool call cannot flood the model's context window.
- Set `SPECKLE_DEBUG=1` on the n8n process for debug logging.
- Example: `workflows/speckle-version-review-agent.json` runs the agent on every new version, summarizes what changed and the data health, and posts the summary as a comment. Import it, choose your credentials and pick the project in the trigger. (Adjust the chat model to the one you use.)

## Upgrading from 1.x

Version 2.0.0 changes operation and parameter names without a compatibility layer, so workflows built with 1.x need to be re-pointed by hand:

| 1.x | 2.0 |
|---|---|
| Object → Get Metadata, Get Many (old), Flatten, Traverse | Object → Get Many, Output: Summary |
| Object → Extract Metadata | Object → Get Many, Output: Flattened |
| Object → Get Parameters | Object → Get Many, Output: Raw (to inspect real property names) or Fetch Graph |
| Object → Query | Object → Filter Objects, Output: Match Summary |
| Object → Extract IFC / Revit / Tekla Element Table | Object → Extract Element Table, Source Application: IFC / Revit / Tekla |
| Selection → Get Selection | Use the Project / Model / Version pickers on any operation; Version → Get returns the version details |
| Viewer → Get HTML Viewer | Viewer → Get Embed Link (returns `url` and `iframe`) |
| Project/Model ID on Update and Delete, "Model ID" on Version → Create | The standard Project and Model pickers |

Project, Model and Version fields are now pickers. Plain IDs supplied by expressions still work.

## Example Usage

### List all projects
```
Manual Trigger → Speckle
  Resource: Project
  Operation: Get Many
```

### Extract a Revit element table
```
Manual Trigger → Speckle
  Resource: Object
  Operation: Extract Element Table
  Source Application: Revit
  Project / Model / Version: pick from the list, or paste a Speckle URL or ID
```

### React to a new model version (webhook)
See [workflows/triggers/version-summary.json](workflows/triggers/version-summary.json) for a ready-to-import workflow that comments on every new version using the Speckle Trigger. More examples are in [workflows/triggers/](workflows/triggers/README.md).

## Development

```bash
npm run build        # tsc + copy static assets (icons)
npm run watch         # tsc in watch mode
npm run lint          # type-check only (tsc --noEmit)
npm test              # run jest tests
npm run test:watch
npm run test:coverage
```

See [tests/](tests/) for the test suite, and [docs/](docs/) for deeper notes on the object-filtering implementation, plus a styled [landing page](docs/landing.html).

## Publishing

1. Update `package.json` (`name`, `author`, `repository`, `homepage`, `bugs`) with your own details.
2. `npm run build`
3. `npm link` and test the node inside a local n8n instance.
4. `npm publish`

## Resources

- [n8n Documentation](https://docs.n8n.io/)
- [n8n Community Nodes](https://docs.n8n.io/integrations/community-nodes/)
- [Speckle Documentation](https://speckle.guide/)
- [Speckle GraphQL API Explorer](https://app.speckle.systems/graphql)

## License

[MIT](LICENSE.md)
