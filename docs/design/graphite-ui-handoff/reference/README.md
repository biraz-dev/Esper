# Graphite reference specimen

Open graphite-reference.html directly in a browser. No network or installation is required.

This is a UI implementation reference, not Esper or a new production prototype. It demonstrates color/density, icons, Studio/Focus, dock reveal, shared numeric display, palette positioning and an editor draft with Try/Apply/Cancel. The sculptural SVG and gnomon are illustrations. Modeling, native file dialogs, full help, expression parsing and actual gizmo/camera gestures are not implemented here. Command clicks announce their intended binding instead of pretending to modify geometry.

The specimen uses its own esper-handoff-reference-v1 storage key. It never reads or writes application preferences. It illustrates the approved palette editor structure; preserve the approved application's layout when integrating. The written contracts take precedence over any specimen simplification (including toolbar overflow, editor feature coverage and input validation).

Do not port the sample scene/state, limited number handling or demonstration menu callbacks into production. Use the icon renderer, canonical theme, command registry and shared controllers described in the handoff.
