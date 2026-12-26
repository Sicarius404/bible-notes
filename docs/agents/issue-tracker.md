# Issue tracker

Track work in Orbit’s **Bible-Notes** project (`BIB`). Find it with `list_projects` and identify issues by their `BIB` keys.

- **Read issues** with `get_task` and find their children with `list_tasks` using `parent_task_id`.
- **Publish slices** as sub-issues of the spec using `parent_task_id`. Use native blocking relations when the current MCP connection exposes them. Otherwise, include a **Blocked by** section with links to the relevant Orbit issues.
- **Change statuses** using project status IDs from `list_task_statuses`. Read the task’s current version before sending `update_task`.
- **Apply labels** by resolving the project’s labels with `list_labels`. When updating a task, send the full `label_ids` list and preserve unrelated labels. If the client still exposes an older schema, refresh the MCP tool list before applying labels.
