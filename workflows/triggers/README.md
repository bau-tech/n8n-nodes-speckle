# Speckle Trigger examples

Each file is a workflow that starts with the **Speckle Trigger** node.

1. In n8n, create a workflow and use **Import from File**.
2. Choose your Speckle API credential on every Speckle node.
3. Pick the project in the trigger, then activate the workflow.

Examples that end in a "Build ..." node only prepare data: connect your email, chat or database node after it. Examples that comment or update a model write to your project, so try them on a test project first. Activating several examples that comment on new versions gives each version several comments.

| Workflow | Events | What it does |
|---|---|---|
| [Ask for a version message](version-without-message.json) | `commit_create` | Comments on a new version whose message is shorter than 5 characters. |
| [Summarise new versions](version-summary.json) | `commit_create` | Comments the object count and source application on every new version. |
| [Warn about near-empty versions](near-empty-version.json) | `commit_create` | Comments when a new version holds fewer than 10 objects. Change the limit in the IF node. |
| [Check new model names](model-naming-check.json) | `branch_create` | Adds a rename note to the description of a model whose name does not start with arc-, str- or mep-. Change the pattern in the IF node. |
| [Report renamed models](model-renamed.json) | `branch_update` | Builds a message when a model is renamed. Other model edits are ignored. |
| [Audit deletions](deletion-audit.json) | `stream_delete`, `branch_delete`, `commit_delete` | Builds an audit record when a project, model or version is deleted. |
| [Notify about comments](comment-notification.json) | `comment_created`, `comment_replied`, `comment_archived` | Builds a notification for new, answered and archived comments. |
| [Track access requests and invitations](access-and-invites.json) | `stream_access_request_sent`, `stream_access_request_declined`, `stream_invite_sent`, `stream_permissions_invite_accepted`, `stream_invite_declined` | Builds a notification for access requests and project invitations. Direct role changes send no webhook on speckle-server 2.x releases tested. |
| [Report project setting changes](project-settings-changed.json) | `stream_update` | Lists which project fields changed, with old and new values. |
| [Report moved versions](version-moved.json) | `commit_move` | Looks up the target model and reports that a version was moved there. |
| [Log who receives versions](version-received-log.json) | `commit_receive` | Builds a log row each time someone loads a version into an application. |
| [Report edited version messages](version-message-edited.json) | `commit_update` | Reports when the message of an existing version is changed. |

The expressions read the webhook body from `$json.payload`. They follow the event data of speckle-server 2.x; other releases may differ.
