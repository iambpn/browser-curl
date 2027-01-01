# Collections and environments

A collection holds named requests, and it can contain nested folders. Collections stay on this device.

## Save and open requests

- Select **Save as** to keep a request in a collection.
- Select **Collections** to browse your collections and reopen a request.
- Select **Save** to update a saved request after you edit it. Sending a request does not save it.
- Select **+** on a collection or folder to start a new request there. The request stays unsaved until you select **Save**.

## Organize collections

- **Expand and collapse:** The list starts collapsed. Select a collection or folder to open it, or use the **Expand all** and **Collapse all** icons.
- **Search:** Enter part of a name or URL in the search field. Press **Escape** to clear the search.
- **Add folders:** Select the folder icon on a collection or folder.
- **More actions:** Select **⋯** on a row to rename it, delete it, or open its environments. Collections and folders also have **Description**. Collections also have **Export**.

## Descriptions and examples

- **Requests:** Select the document icon at the right end of the tabs to open the **Docs** tab. There you can edit the request description.
- **Parameters, headers, and form fields:** Enter the text in the **Description** column. The field grows to show the full text while you edit it.
- **Collections and folders:** In **Collections**, select **⋯ → Description** on a collection or folder.
- **Examples:** An example is a saved copy of a response. After you send a request, open the **Docs** tab, enter an example name, and select **Save response**. To delete an example, select its trash can icon.

You can save only complete text responses as examples. The example keeps the status, the headers without Set-Cookie, and the body.
Select **Save** to keep changes to request descriptions and examples in the collection.

## Environments

An environment (env) supplies values for variables, so one request can work with several servers. Write a variable as `{{name}}` in a request.

### Define variables

1. Select **Collections**.
2. Select **⋯ → Environments** on a collection, folder, or saved request.
3. Add the variable names in the **Base** tab. Base holds names without values.
4. Create a fork, such as `local` or `staging`. A fork is a named set of values for the variables.
5. Enter the values in the fork.

The Environments screen repeats the main rules under **How environments work**.

### Manage names and forks

- **Add a name for every fork:** Add it in **Base**. Every fork at that level gets the name with an empty value.
- **Add a name for one fork:** Open the fork and use the last row of its table.
- **Remove a name from Base:** The forks keep their values for it. In each fork, the name becomes a variable of that fork only.
- **Rename a name in Base:** Every fork gets the new name with an empty value. The old name and its value stay in the fork.
- **Copy a fork:** Open the fork and select the fork icon. The copy has the same variables and values.
- **Rename a fork:** Double-click its tab. Use the same fork name at each level, because browsercurl finds values by the fork name.
- **Delete a fork:** Open the fork and select the delete icon two times. This also deletes its values.

Variable names are case-sensitive, so `{{Token}}` and `{{token}}` are different.
You can use variables in the URL, parameters, headers, body, and authorization fields. Disabled rows are skipped.

### Choose an environment

Choose a fork in the request heading. The chosen env applies to the whole collection.
The list shows the fork names from every level: the collection, its folders, and its requests.

### How values are found

When you send a request, browsercurl replaces each `{{name}}` with a value from the chosen env. It checks the fork with that name at these levels, in order:

1. The request.
2. The folders that contain the request, from inner to outer.
3. The collection.

If a value is empty, browsercurl checks the next level. If no level has a value, browsercurl does not send the request. The error names the missing variables.
Variables work only in requests that belong to a collection. In other requests, `{{name}}` is sent as text.

For example, the `staging` fork has these values:

| Level | `baseUrl` | `token` |
| --- | --- | --- |
| Collection | `https://staging.example.com` | `team-token` |
| Folder **Admin** | empty | `admin-token` |

With `staging` chosen, a request in **Admin** uses `https://staging.example.com` and `admin-token`. A request outside **Admin** uses `team-token`.

browsercurl replaces each reference one time. If a value contains `{{other}}`, that text stays as it is.

### Where values are stored

Values stay on this device as plain text. A Postman export and automatic disk sync write only the names from Base, without values.

## Import from Postman

In **Collections**, select **Import** and choose a Postman Collection v2.0 or v2.1 JSON file.
The import keeps supported authorization, disabled rows, form bodies, descriptions, saved examples, and protocol settings. It copies collection and folder authorization into the requests.
For file uploads, the import keeps only the file names. Select the files again before you send the request.

Import warnings list these dropped parts:

- Scripts
- Unsupported body or authorization types, such as GraphQL and OAuth 2.0

The import also drops other fields that it does not recognize. Path variables such as `:id` lose their value without a warning. See [Postman import limitations](limitations.md#postman-import).

Requests inherit the protocol settings (`protocolProfileBehavior`) of their folders and collection. The warnings also list settings that browsercurl keeps for export but cannot apply. See [Request settings](user-guide.md#request-settings).

Variables on a collection, folder, or request become base names at that level. Enabled variables with a value also go into a fork named `imported`.
If the import creates an `imported` fork, the collection uses it. Otherwise, the collection uses **No env**.

## Export to Postman

In **Collections**, select **⋯ → Export** on a collection to create a Postman Collection v2.1 JSON file. The export includes supported authorization, disabled rows, form bodies, descriptions, saved examples, and every protocol setting.

- **Credentials:** The file contains the credentials saved in the requests. browsercurl asks you to confirm this before the export.
- **Examples:** Saved examples can contain sensitive data from responses. Check them before you share the file.
- **Files:** The file contains the names of uploaded files, but not their contents.
- **Environments:** The file contains only the base names at each level, with empty values. Forks and their values stay on this device.

To export collections automatically in Chrome or Edge, see [Automatic disk sync](user-guide.md#automatic-disk-sync).
