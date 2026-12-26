# Keep the note library available offline

BIB-1 makes the full note library available offline for Bible Notes, Sermons, Small Groups, and Revelations. The app starts preparing the library after sign-in and indicates when it is ready. Once ready, users can open, edit, and create notes in those areas while disconnected. Users can also open and edit already-imported Legacy Sermons offline. Legacy Sermon imports, Reading Plans, and deleting notes require a connection. [BIB-1 in Orbit](https://orbit.zonit.co.za/tasks/01a1ed9c-cc50-719f-8939-ca60b63a85eb?workspace=01a1e9e8-077e-713f-b242-0776f3d08126)

Library downloads and refreshes use **Wi-Fi and mobile data** by default. In **Wi-Fi only** mode, automatic transfers run while the browser reports Wi-Fi. If the browser cannot identify the connection type, the app waits for the user to select **Download now** and prompts them to connect to Wi-Fi first.

Changes submitted with Save sync automatically over any connection when the server is reachable. Sermons also queue a save automatically after five seconds of inactivity when the entry has a date and meaningful content. For other note types, repeated saves of the same note while offline sync the latest explicitly saved version. If the user saves version A and then types version B, B stays a local draft until the user saves it.

When a queued save conflicts with a server edit, preserve both versions and ask the user which to keep. If another device deleted the note, offer **Save as a new note** or **Keep deletion**.

If an account’s session expires while the device is offline, the user can continue using its local library and must sign in again before syncing. Signing out hides that account’s local library, drafts, and queued saves. They become available again when the same account signs in.
