# Collections and environments

A collection holds named requests, and it can contain nested folders. Collections stay on this device.

## Save and open requests

- Select **Save as** to keep a request in a collection.
- Select **Collections** to browse your collections and reopen a request.
- Select **Save** to update a saved request after you edit it. Sending a request does not save it.

## Descriptions and examples

- **Requests:** Open the **Docs** tab to edit the request description.
- **Parameters, headers, and form fields:** Select **Description** below a row to describe it.
- **Collections and folders:** In **Collections**, select **Description** on a collection or folder.
- **Examples:** An example is a saved copy of a response. After you send a request, open the **Docs** tab, enter an example name, and select **Save response**.

You can save only complete text responses as examples. The example keeps the status, the headers without Set-Cookie, and the body.
Select **Save** to keep changes to request descriptions and examples in the collection.

## Environments

An environment (env) supplies values for variables, so one request can work with several servers. Write a variable as `{{name}}` in a request.

### Define variables

1. Select **Collections**.
2. Select **Environments** on a collection, folder, or saved request.
3. Add the variable names in the **Base** tab. Base holds names without values.
4. Create a fork, such as `local` or `staging`. A fork is a named set of values for the variables.
5. Enter the values in the fork.

### Choose an environment

Choose a fork in the request heading. The chosen env applies to the whole collection.
The list shows the fork names from every level: the collection, its folders, and its requests.

### How values are found

When you send a request, browsercurl replaces each `{{name}}` with a value from the chosen env. It checks the fork with that name at these levels, in order:

1. The request.
2. The folders that contain the request, from inner to outer.
3. The collection.

If a value is empty, browsercurl checks the next level. If no level has a value, browsercurl does not send the request.
Variables work only in requests that belong to a collection. In other requests, `{{name}}` is sent as text.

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

In **Collections**, select **Export** on a collection to create a Postman Collection v2.1 JSON file. The export includes supported authorization, disabled rows, form bodies, descriptions, saved examples, and every protocol setting.

- **Credentials:** The file contains the credentials saved in the requests. browsercurl asks you to confirm this before the export.
- **Examples:** Saved examples can contain sensitive data from responses. Check them before you share the file.
- **Files:** The file contains the names of uploaded files, but not their contents.
- **Environments:** The file contains only the base names at each level, with empty values. Forks and their values stay on this device.

To export collections automatically in Chrome or Edge, see [Automatic disk sync](user-guide.md#automatic-disk-sync).
