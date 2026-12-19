# Live simulation interface policy

When the user selects **Simulate live**, immediately dismiss the simulation dialog. The right sidebar is the authoritative visible place for preparation, uploads, loading progress, playback status, completion, stop, and errors. The sidebar status must remain visible and accessible while the user views or navigates Sigma. Do not reopen the dialog to show an error or require it to remain open during playback. The sidebar Stop control must remain usable while a session is active.

Apply this policy to future changes to the live simulation workflow. Preserve it with regression tests. Dialogs may be used for configuration before starting a simulation, but starting must not obscure the 3D scene.

Live playback is an experimental, finite browser-side plan on a compatible loaded rig, not a rendered video or full Blender simulation. Models, constraints, physics, material behavior, and scene positioning are not automatically equivalent to Blender; report loading and rig compatibility failures honestly in the sidebar.

Use **Map** and **Maps** in all user-facing labels, instructions, statuses, validation messages, and server error descriptions, including ZIP uploads and snapshots. Translate server error prose for display without changing filenames, paths, API or storage keys, IDs, or code identifiers. Internal contracts and diagnostics retain their existing terminology.