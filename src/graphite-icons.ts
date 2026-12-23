/** Original Esper Graphite icons. Generated from design-data.json. */
export const GLYPHS: Record<string, { master: string; small: string; label: string }> = {
  "sphere": {
    "master": "<circle cx=\"12\" cy=\"12\" r=\"8.5\"/><ellipse cx=\"12\" cy=\"12\" rx=\"3.5\" ry=\"8.5\"/><g data-detail=\"true\"><path d=\"M3.5 12h17\"/></g>",
    "small": "<circle cx=\"12\" cy=\"12\" r=\"8.5\"/><ellipse cx=\"12\" cy=\"12\" rx=\"3.5\" ry=\"8.5\"/>",
    "label": "Sphere"
  },
  "cube": {
    "master": "<path d=\"M12 2.75 21 7.75v9L12 21.25 3 16.75v-9ZM3 7.75l9 5 9-5M12 12.75v8.5\"/>",
    "small": "<path d=\"M12 2.75 21 7.75v9L12 21.25 3 16.75v-9ZM3 7.75l9 5 9-5M12 12.75v8.5\"/>",
    "label": "Cube"
  },
  "cylinder": {
    "master": "<ellipse cx=\"12\" cy=\"6\" rx=\"8\" ry=\"3\"/><path d=\"M4 6v12c0 4 16 4 16 0V6\"/><g data-detail=\"true\"><path d=\"M4 17c0 4 16 4 16 0\"/></g>",
    "small": "<ellipse cx=\"12\" cy=\"6\" rx=\"8\" ry=\"3\"/><path d=\"M4 6v12c0 4 16 4 16 0V6\"/>",
    "label": "Cylinder"
  },
  "cone": {
    "master": "<path d=\"M3.5 18 12 3l8.5 15\"/><ellipse cx=\"12\" cy=\"18\" rx=\"8.5\" ry=\"3\"/>",
    "small": "<path d=\"M3.5 18 12 3l8.5 15\"/><ellipse cx=\"12\" cy=\"18\" rx=\"8.5\" ry=\"3\"/>",
    "label": "Cone"
  },
  "torus": {
    "master": "<ellipse cx=\"12\" cy=\"12.5\" rx=\"9.5\" ry=\"6.5\"/><ellipse cx=\"12\" cy=\"11\" rx=\"4.5\" ry=\"2.5\"/><g data-detail=\"true\"><path d=\"M2.5 12.5c3 4.5 16 4.5 19 0\"/></g>",
    "small": "<ellipse cx=\"12\" cy=\"12.5\" rx=\"9.5\" ry=\"6.5\"/><ellipse cx=\"12\" cy=\"11\" rx=\"4.5\" ry=\"2.5\"/>",
    "label": "Torus"
  },
  "polygon": {
    "master": "<path d=\"m4 8 8-5 8 5-3 8H7ZM4 8v6l3 7h10l3-7V8M7 16v5m10-5v5\"/>",
    "small": "<path d=\"m4 8 8-5 8 5-3 8H7ZM4 8v6l3 7h10l3-7V8M7 16v5m10-5v5\"/>",
    "label": "Polygon"
  },
  "suzanne": {
    "master": "<path d=\"M6 8C1 3 1 14 6 13m12-5c5-5 5 6 0 5M6 7q6-7 12 0v7l-3 3v4H9v-4l-3-3Z\"/><path d=\"M8.5 10h1m5 0h1M10 17h4\"/>",
    "small": "<path d=\"M6 8C1 3 1 14 6 13m12-5c5-5 5 6 0 5M6 7q6-7 12 0v7l-3 3v4H9v-4l-3-3Z\"/><path d=\"M8.5 10h1m5 0h1M10 17h4\"/>",
    "label": "Suzanne"
  },
  "locator": {
    "master": "<path d=\"M12 3v18M3 12h18M6 18 18 6\"/><circle cx=\"12\" cy=\"12\" r=\"1.5\" fill=\"currentColor\" fill-opacity=\"1\"/>",
    "small": "<path d=\"M12 3v18M3 12h18M6 18 18 6\"/><circle cx=\"12\" cy=\"12\" r=\"1.5\" fill=\"currentColor\" fill-opacity=\"1\"/>",
    "label": "Locator"
  },
  "instance": {
    "master": "<rect x=\"3\" y=\"5\" width=\"7\" height=\"9\" rx=\"1\"/><rect x=\"14\" y=\"10\" width=\"7\" height=\"9\" rx=\"1\"/><path d=\"M10 9h4v6\"/>",
    "small": "<rect x=\"3\" y=\"5\" width=\"7\" height=\"9\" rx=\"1\"/><rect x=\"14\" y=\"10\" width=\"7\" height=\"9\" rx=\"1\"/><path d=\"M10 9h4v6\"/>",
    "label": "Linked instance"
  },
  "create": {
    "master": "<path d=\"M12 2.75 21 7.75v9L12 21.25 3 16.75v-9ZM3 7.75l9 5 9-5M12 12.75v8.5\"/><g transform=\"translate(5 5) scale(.7)\"><path d=\"M15 18h6M18 15v6\"/></g>",
    "small": "<path d=\"M12 2.75 21 7.75v9L12 21.25 3 16.75v-9ZM3 7.75l9 5 9-5M12 12.75v8.5\"/><g transform=\"translate(5 5) scale(.7)\"><path d=\"M15 18h6M18 15v6\"/></g>",
    "label": "Create objects"
  },
  "select": {
    "master": "<path d=\"m5 3 14 10-6 1 3.5 6-3 1.5-3.5-6-5 4Z\" fill=\"currentColor\" fill-opacity=\"0.16\"/>",
    "small": "<path d=\"m5 3 14 10-6 1 3.5 6-3 1.5-3.5-6-5 4Z\" fill=\"currentColor\" fill-opacity=\"0.16\"/>",
    "label": "Select"
  },
  "move": {
    "master": "<path d=\"M12 3v18M3 12h18M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3m12-6 3 3-3 3\"/>",
    "small": "<path d=\"M12 3v18M3 12h18M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3m12-6 3 3-3 3\"/>",
    "label": "Move"
  },
  "scale": {
    "master": "<rect x=\"3.5\" y=\"12.5\" width=\"8\" height=\"8\" rx=\"0\" fill=\"currentColor\" fill-opacity=\"0.16\"/><path d=\"M4 8V3h17v17h-5M11.5 12.5 21 3m-5 0h5v5\"/>",
    "small": "<rect x=\"3.5\" y=\"12.5\" width=\"8\" height=\"8\" rx=\"0\" fill=\"currentColor\" fill-opacity=\"0.16\"/><path d=\"M4 8V3h17v17h-5M11.5 12.5 21 3m-5 0h5v5\"/>",
    "label": "Scale"
  },
  "rotate": {
    "master": "<path d=\"M20 9a8 8 0 1 0 .2 6M20 3v6h-6\"/><circle cx=\"12\" cy=\"12\" r=\"1.2\" fill=\"currentColor\" fill-opacity=\"1\"/>",
    "small": "<path d=\"M20 9a8 8 0 1 0 .2 6M20 3v6h-6\"/><circle cx=\"12\" cy=\"12\" r=\"1.2\" fill=\"currentColor\" fill-opacity=\"1\"/>",
    "label": "Rotate"
  },
  "pivot": {
    "master": "<circle cx=\"12\" cy=\"12\" r=\"3\"/><path d=\"M12 2.5V7m0 10v4.5M2.5 12H7m10 0h4.5\"/><g data-detail=\"true\"><path d=\"m17.5 6.5 2-2\"/></g>",
    "small": "<circle cx=\"12\" cy=\"12\" r=\"3\"/><path d=\"M12 2.5V7m0 10v4.5M2.5 12H7m10 0h4.5\"/>",
    "label": "Edit pivot"
  },
  "pivot-center": {
    "master": "<path d=\"M3 8V3h5m8 0h5v5m0 8v5h-5M8 21H3v-5\"/><circle cx=\"12\" cy=\"12\" r=\"2.5\" fill=\"currentColor\" fill-opacity=\"1\"/><path d=\"M12 7v2m0 6v2M7 12h2m6 0h2\"/>",
    "small": "<path d=\"M3 8V3h5m8 0h5v5m0 8v5h-5M8 21H3v-5\"/><circle cx=\"12\" cy=\"12\" r=\"2.5\" fill=\"currentColor\" fill-opacity=\"1\"/><path d=\"M12 7v2m0 6v2M7 12h2m6 0h2\"/>",
    "label": "Center pivot"
  },
  "drop": {
    "master": "<path d=\"M12 3v12m-4-4 4 4 4-4M3 19h18M5 19v2m14-2v2\"/>",
    "small": "<path d=\"M12 3v12m-4-4 4 4 4-4M3 19h18M5 19v2m14-2v2\"/>",
    "label": "Drop to floor"
  },
  "copy": {
    "master": "<rect x=\"8\" y=\"8\" width=\"12\" height=\"13\" rx=\"1\"/><path d=\"M5 16H3V3h12v2\"/>",
    "small": "<rect x=\"8\" y=\"8\" width=\"12\" height=\"13\" rx=\"1\"/><path d=\"M5 16H3V3h12v2\"/>",
    "label": "Copy"
  },
  "paste": {
    "master": "<path d=\"M8 5H4v16h16V5h-4\"/><rect x=\"8\" y=\"3\" width=\"8\" height=\"4\" rx=\"1\"/><path d=\"M8 12h8m-8 4h5\"/>",
    "small": "<path d=\"M8 5H4v16h16V5h-4\"/><rect x=\"8\" y=\"3\" width=\"8\" height=\"4\" rx=\"1\"/><path d=\"M8 12h8m-8 4h5\"/>",
    "label": "Paste"
  },
  "delete": {
    "master": "<path d=\"M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M9 10v7m6-7v7\"/>",
    "small": "<path d=\"M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M9 10v7m6-7v7\"/>",
    "label": "Delete"
  },
  "rename": {
    "master": "<path d=\"M3 5h8M3 19h8M7 5v14M14 17l-1 4 4-1 5-5-3-3ZM17 14l3 3\"/>",
    "small": "<path d=\"M3 5h8M3 19h8M7 5v14M14 17l-1 4 4-1 5-5-3-3ZM17 14l3 3\"/>",
    "label": "Rename"
  },
  "undo": {
    "master": "<path d=\"M3 8h11a6.5 6.5 0 0 1 0 13h-3\"/><path d=\"m7 4-4 4 4 4\"/>",
    "small": "<path d=\"M3 8h11a6.5 6.5 0 0 1 0 13h-3\"/><path d=\"m7 4-4 4 4 4\"/>",
    "label": "Undo"
  },
  "redo": {
    "master": "<g transform=\"translate(24 0) scale(-1 1)\"><path d=\"M3 8h11a6.5 6.5 0 0 1 0 13h-3\"/><path d=\"m7 4-4 4 4 4\"/></g>",
    "small": "<g transform=\"translate(24 0) scale(-1 1)\"><path d=\"M3 8h11a6.5 6.5 0 0 1 0 13h-3\"/><path d=\"m7 4-4 4 4 4\"/></g>",
    "label": "Redo"
  },
  "parent": {
    "master": "<rect x=\"9\" y=\"3\" width=\"6\" height=\"5\" rx=\"1\"/><rect x=\"3\" y=\"16\" width=\"6\" height=\"5\" rx=\"1\"/><rect x=\"15\" y=\"16\" width=\"6\" height=\"5\" rx=\"1\"/><path d=\"M12 8v4M6 16v-4h12v4\"/>",
    "small": "<rect x=\"9\" y=\"3\" width=\"6\" height=\"5\" rx=\"1\"/><rect x=\"3\" y=\"16\" width=\"6\" height=\"5\" rx=\"1\"/><rect x=\"15\" y=\"16\" width=\"6\" height=\"5\" rx=\"1\"/><path d=\"M12 8v4M6 16v-4h12v4\"/>",
    "label": "Parent"
  },
  "unparent": {
    "master": "<rect x=\"9\" y=\"3\" width=\"6\" height=\"5\" rx=\"1\"/><rect x=\"3\" y=\"16\" width=\"6\" height=\"5\" rx=\"1\"/><rect x=\"15\" y=\"16\" width=\"6\" height=\"5\" rx=\"1\"/><path d=\"M12 8v2M6 16v-2m12 2v-2M9 12h6\" opacity=\"0.45\"/>",
    "small": "<rect x=\"9\" y=\"3\" width=\"6\" height=\"5\" rx=\"1\"/><rect x=\"3\" y=\"16\" width=\"6\" height=\"5\" rx=\"1\"/><rect x=\"15\" y=\"16\" width=\"6\" height=\"5\" rx=\"1\"/><path d=\"M12 8v2M6 16v-2m12 2v-2M9 12h6\" opacity=\"0.45\"/>",
    "label": "Unparent"
  },
  "group": {
    "master": "<path d=\"M3 8V3h5m8 0h5v5m0 8v5h-5M8 21H3v-5\"/><rect x=\"6\" y=\"7\" width=\"5\" height=\"6\" rx=\"0\" fill=\"currentColor\" fill-opacity=\"0.2\"/><rect x=\"13\" y=\"11\" width=\"5\" height=\"6\" rx=\"0\" fill=\"currentColor\" fill-opacity=\"0.2\"/>",
    "small": "<path d=\"M3 8V3h5m8 0h5v5m0 8v5h-5M8 21H3v-5\"/><rect x=\"6\" y=\"7\" width=\"5\" height=\"6\" rx=\"0\" fill=\"currentColor\" fill-opacity=\"0.2\"/><rect x=\"13\" y=\"11\" width=\"5\" height=\"6\" rx=\"0\" fill=\"currentColor\" fill-opacity=\"0.2\"/>",
    "label": "Group"
  },
  "ungroup": {
    "master": "<path d=\"M3 7V3h4m10 0h4v4M3 17v4h4m10 0h4v-4\" opacity=\"0.45\"/><rect x=\"4\" y=\"8\" width=\"6\" height=\"8\" rx=\"0\" fill=\"currentColor\" fill-opacity=\"0.2\"/><rect x=\"14\" y=\"8\" width=\"6\" height=\"8\" rx=\"0\" fill=\"currentColor\" fill-opacity=\"0.2\"/>",
    "small": "<path d=\"M3 7V3h4m10 0h4v4M3 17v4h4m10 0h4v-4\" opacity=\"0.45\"/><rect x=\"4\" y=\"8\" width=\"6\" height=\"8\" rx=\"0\" fill=\"currentColor\" fill-opacity=\"0.2\"/><rect x=\"14\" y=\"8\" width=\"6\" height=\"8\" rx=\"0\" fill=\"currentColor\" fill-opacity=\"0.2\"/>",
    "label": "Ungroup"
  },
  "select-all": {
    "master": "<path d=\"M3 8V3h5m8 0h5v5m0 8v5h-5M8 21H3v-5\"/><rect x=\"6\" y=\"6\" width=\"4\" height=\"4\" rx=\"0\" fill=\"currentColor\" fill-opacity=\"0.4\"/><rect x=\"14\" y=\"6\" width=\"4\" height=\"4\" rx=\"0\" fill=\"currentColor\" fill-opacity=\"0.4\"/><rect x=\"6\" y=\"14\" width=\"4\" height=\"4\" rx=\"0\" fill=\"currentColor\" fill-opacity=\"0.4\"/><rect x=\"14\" y=\"14\" width=\"4\" height=\"4\" rx=\"0\" fill=\"currentColor\" fill-opacity=\"0.4\"/>",
    "small": "<path d=\"M3 8V3h5m8 0h5v5m0 8v5h-5M8 21H3v-5\"/><rect x=\"6\" y=\"6\" width=\"4\" height=\"4\" rx=\"0\" fill=\"currentColor\" fill-opacity=\"0.4\"/><rect x=\"14\" y=\"6\" width=\"4\" height=\"4\" rx=\"0\" fill=\"currentColor\" fill-opacity=\"0.4\"/><rect x=\"6\" y=\"14\" width=\"4\" height=\"4\" rx=\"0\" fill=\"currentColor\" fill-opacity=\"0.4\"/><rect x=\"14\" y=\"14\" width=\"4\" height=\"4\" rx=\"0\" fill=\"currentColor\" fill-opacity=\"0.4\"/>",
    "label": "Select all"
  },
  "deselect": {
    "master": "<path d=\"M3 8V3h5m8 0h5v5m0 8v5h-5M8 21H3v-5\"/><path d=\"M9.5 9.5l5 5m0-5-5 5\"/>",
    "small": "<path d=\"M3 8V3h5m8 0h5v5m0 8v5h-5M8 21H3v-5\"/><path d=\"M9.5 9.5l5 5m0-5-5 5\"/>",
    "label": "Deselect"
  },
  "show": {
    "master": "<path d=\"M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6Z\"/><circle cx=\"12\" cy=\"12\" r=\"3\" fill=\"currentColor\" fill-opacity=\"1\"/>",
    "small": "<path d=\"M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6Z\"/><circle cx=\"12\" cy=\"12\" r=\"3\" fill=\"currentColor\" fill-opacity=\"1\"/>",
    "label": "Show selection"
  },
  "hide": {
    "master": "<path d=\"M3 3l18 18M7 6.8A12 12 0 0 1 12 6c6 0 9.5 6 9.5 6a15 15 0 0 1-3.5 3.8M14.5 17.7 12 18c-6 0-9.5-6-9.5-6a18 18 0 0 1 2.2-3\"/><path d=\"M10 10a3 3 0 0 0 4 4\"/>",
    "small": "<path d=\"M3 3l18 18M7 6.8A12 12 0 0 1 12 6c6 0 9.5 6 9.5 6a15 15 0 0 1-3.5 3.8M14.5 17.7 12 18c-6 0-9.5-6-9.5-6a18 18 0 0 1 2.2-3\"/><path d=\"M10 10a3 3 0 0 0 4 4\"/>",
    "label": "Hide selection"
  },
  "isolate": {
    "master": "<path d=\"M6 5H3v14h3m12-14h3v14h-3\"/><rect x=\"8\" y=\"8\" width=\"8\" height=\"8\" rx=\"1\" fill=\"currentColor\" fill-opacity=\"0.3\"/>",
    "small": "<path d=\"M6 5H3v14h3m12-14h3v14h-3\"/><rect x=\"8\" y=\"8\" width=\"8\" height=\"8\" rx=\"1\" fill=\"currentColor\" fill-opacity=\"0.3\"/>",
    "label": "Isolate selection"
  },
  "show-all": {
    "master": "<path d=\"M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6Z\"/><circle cx=\"8\" cy=\"12\" r=\"1.3\" fill=\"currentColor\" fill-opacity=\"1\"/><circle cx=\"12\" cy=\"12\" r=\"1.3\" fill=\"currentColor\" fill-opacity=\"1\"/><circle cx=\"16\" cy=\"12\" r=\"1.3\" fill=\"currentColor\" fill-opacity=\"1\"/>",
    "small": "<path d=\"M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6Z\"/><circle cx=\"8\" cy=\"12\" r=\"1.3\" fill=\"currentColor\" fill-opacity=\"1\"/><circle cx=\"12\" cy=\"12\" r=\"1.3\" fill=\"currentColor\" fill-opacity=\"1\"/><circle cx=\"16\" cy=\"12\" r=\"1.3\" fill=\"currentColor\" fill-opacity=\"1\"/>",
    "label": "Show all"
  },
  "marquee": {
    "master": "<path d=\"M3 8V3h5m3 0h3m3 0h4v5m0 3v3m0 3v4h-4m-3 0h-3m-3 0H3v-4m0-3v-3\"/><rect x=\"8\" y=\"8\" width=\"8\" height=\"8\" rx=\"0\" fill=\"currentColor\" fill-opacity=\"0.15\"/>",
    "small": "<path d=\"M3 8V3h5m3 0h3m3 0h4v5m0 3v3m0 3v4h-4m-3 0h-3m-3 0H3v-4m0-3v-3\"/><rect x=\"8\" y=\"8\" width=\"8\" height=\"8\" rx=\"0\" fill=\"currentColor\" fill-opacity=\"0.15\"/>",
    "label": "Box selection"
  },
  "lasso": {
    "master": "<path d=\"M6 17C-1 13 4 3 13 4s12 8 6 12c-4 3-13 4-13 1 0-3 5-1 3 2l-4 3\"/>",
    "small": "<path d=\"M6 17C-1 13 4 3 13 4s12 8 6 12c-4 3-13 4-13 1 0-3 5-1 3 2l-4 3\"/>",
    "label": "Lasso selection"
  },
  "paint-select": {
    "master": "<circle cx=\"8\" cy=\"15\" r=\"5\"/><path d=\"m10 13 8-10 3 3-9 9Z\"/><g data-detail=\"true\"><path d=\"M6 16h4\"/></g>",
    "small": "<circle cx=\"8\" cy=\"15\" r=\"5\"/><path d=\"m10 13 8-10 3 3-9 9Z\"/>",
    "label": "Paint selection"
  },
  "union": {
    "master": "<path d=\"M12 5.7a7 7 0 1 0 0 12.6 7 7 0 1 0 0-12.6Z\" fill=\"currentColor\" fill-opacity=\"0.2\"/>",
    "small": "<path d=\"M12 5.7a7 7 0 1 0 0 12.6 7 7 0 1 0 0-12.6Z\" fill=\"currentColor\" fill-opacity=\"0.2\"/>",
    "label": "Union"
  },
  "subtract": {
    "master": "<path d=\"M13.5 5.2a7 7 0 1 0 0 13.6 7 7 0 0 1 0-13.6Z\" fill=\"currentColor\" fill-opacity=\"0.2\"/><path d=\"M16 5.1a7 7 0 0 1 0 13.8\" opacity=\"0.4\"/>",
    "small": "<path d=\"M13.5 5.2a7 7 0 1 0 0 13.6 7 7 0 0 1 0-13.6Z\" fill=\"currentColor\" fill-opacity=\"0.2\"/><path d=\"M16 5.1a7 7 0 0 1 0 13.8\" opacity=\"0.4\"/>",
    "label": "Subtract"
  },
  "intersect": {
    "master": "<path d=\"M12 5.7a7 7 0 0 1 0 12.6 7 7 0 0 1 0-12.6Z\" fill=\"currentColor\" fill-opacity=\"0.5\"/><path d=\"M8.5 5a7 7 0 0 0 0 14m7-14a7 7 0 0 1 0 14\" opacity=\"0.35\"/>",
    "small": "<path d=\"M12 5.7a7 7 0 0 1 0 12.6 7 7 0 0 1 0-12.6Z\" fill=\"currentColor\" fill-opacity=\"0.5\"/><path d=\"M8.5 5a7 7 0 0 0 0 14m7-14a7 7 0 0 1 0 14\" opacity=\"0.35\"/>",
    "label": "Intersect"
  },
  "split": {
    "master": "<path d=\"M10 4a8 8 0 0 0 0 16ZM14 4a8 8 0 0 1 0 16Z\" fill=\"currentColor\" fill-opacity=\"0.18\"/>",
    "small": "<path d=\"M10 4a8 8 0 0 0 0 16ZM14 4a8 8 0 0 1 0 16Z\" fill=\"currentColor\" fill-opacity=\"0.18\"/>",
    "label": "Split into two"
  },
  "line-cut": {
    "master": "<path d=\"M4 5h10L4 15ZM20 9v10H10Z\" fill=\"currentColor\" fill-opacity=\"0.2\"/><path d=\"M3 21 21 3\"/>",
    "small": "<path d=\"M4 5h10L4 15ZM20 9v10H10Z\" fill=\"currentColor\" fill-opacity=\"0.2\"/><path d=\"M3 21 21 3\"/>",
    "label": "Line cut"
  },
  "shell": {
    "master": "<path d=\"M5 4h14l2 5v12H3V9ZM7 8l-1 2v8h12v-8l-1-2Z\" fill=\"currentColor\" fill-opacity=\"0.2\"/>",
    "small": "<path d=\"M5 4h14l2 5v12H3V9ZM7 8l-1 2v8h12v-8l-1-2Z\" fill=\"currentColor\" fill-opacity=\"0.2\"/>",
    "label": "Shell"
  },
  "panel-cut": {
    "master": "<path d=\"M7 10V3h10v7m0 6v5H7v-5\" opacity=\"0.65\"/><path d=\"m3 15 9-5 9 5-9 5Z\"/><path d=\"M12 6v4m0 10v2\"/>",
    "small": "<path d=\"M7 10V3h10v7m0 6v5H7v-5\" opacity=\"0.65\"/><path d=\"m3 15 9-5 9 5-9 5Z\"/><path d=\"M12 6v4m0 10v2\"/>",
    "label": "Panel cut"
  },
  "make-panels": {
    "master": "<path d=\"M3 3h18v6h-6a3 3 0 0 0-6 0H3ZM3 15h6a3 3 0 0 1 6 0h6v6H3Z\" fill=\"currentColor\" fill-opacity=\"0.15\"/>",
    "small": "<path d=\"M3 3h18v6h-6a3 3 0 0 0-6 0H3ZM3 15h6a3 3 0 0 1 6 0h6v6H3Z\" fill=\"currentColor\" fill-opacity=\"0.15\"/>",
    "label": "Make panels"
  },
  "joint-keys": {
    "master": "<path d=\"M3 6h6a3 3 0 0 0 6 0h6M3 18h6a3 3 0 0 1 6 0h6M3 3v6m18-6v6M3 15v6m18-6v6\"/>",
    "small": "<path d=\"M3 6h6a3 3 0 0 0 6 0h6M3 18h6a3 3 0 0 1 6 0h6M3 3v6m18-6v6M3 15v6m18-6v6\"/>",
    "label": "Registration keys"
  },
  "joint-butt": {
    "master": "<rect x=\"3\" y=\"3\" width=\"18\" height=\"7\" rx=\"0\" fill=\"currentColor\" fill-opacity=\"0.12\"/><rect x=\"3\" y=\"14\" width=\"18\" height=\"7\" rx=\"0\" fill=\"currentColor\" fill-opacity=\"0.12\"/>",
    "small": "<rect x=\"3\" y=\"3\" width=\"18\" height=\"7\" rx=\"0\" fill=\"currentColor\" fill-opacity=\"0.12\"/><rect x=\"3\" y=\"14\" width=\"18\" height=\"7\" rx=\"0\" fill=\"currentColor\" fill-opacity=\"0.12\"/>",
    "label": "Butt joint"
  },
  "contour": {
    "master": "<path d=\"M4 14C3 6 8 4 12 7c4-6 9-2 8 6-1 5-15 6-16 1ZM4 14v4c1 5 15 4 16-1v-4\"/>",
    "small": "<path d=\"M4 14C3 6 8 4 12 7c4-6 9-2 8 6-1 5-15 6-16 1ZM4 14v4c1 5 15 4 16-1v-4\"/>",
    "label": "Contour"
  },
  "cookie-cutter": {
    "master": "<path d=\"M3 13C2 5 8 3 12 7c5-6 10-1 9 6-1 7-17 8-18 0ZM6 13c0-4 3-5 6-2 3-4 6-3 6 2 0 3-12 4-12 0Z\" fill=\"currentColor\" fill-opacity=\"0.18\"/>",
    "small": "<path d=\"M3 13C2 5 8 3 12 7c5-6 10-1 9 6-1 7-17 8-18 0ZM6 13c0-4 3-5 6-2 3-4 6-3 6 2 0 3-12 4-12 0Z\" fill=\"currentColor\" fill-opacity=\"0.18\"/>",
    "label": "Cookie cutter"
  },
  "emboss": {
    "master": "<path d=\"M3 17h4c0-9 10-9 10 0h4v4H3Z\" fill=\"currentColor\" fill-opacity=\"0.18\"/><path d=\"M12 10V3m-3 3 3-3 3 3\"/>",
    "small": "<path d=\"M3 17h4c0-9 10-9 10 0h4v4H3Z\" fill=\"currentColor\" fill-opacity=\"0.18\"/><path d=\"M12 10V3m-3 3 3-3 3 3\"/>",
    "label": "Emboss / relief"
  },
  "deboss": {
    "master": "<path d=\"M3 14h4c0 6 10 6 10 0h4v7H3Z\" fill=\"currentColor\" fill-opacity=\"0.18\"/><path d=\"M12 3v8m-3-3 3 3 3-3\"/>",
    "small": "<path d=\"M3 14h4c0 6 10 6 10 0h4v7H3Z\" fill=\"currentColor\" fill-opacity=\"0.18\"/><path d=\"M12 3v8m-3-3 3 3 3-3\"/>",
    "label": "Deboss"
  },
  "mesh-master": {
    "master": "<path d=\"m12 3 9 5v9l-9 5-9-5V8ZM3 8l9 5 9-5M12 3v19M3 17l9-4 9 4\"/>",
    "small": "<path d=\"m12 3 9 5v9l-9 5-9-5V8ZM3 8l9 5 9-5M12 3v19M3 17l9-4 9 4\"/>",
    "label": "Mesh Master"
  },
  "repair": {
    "master": "<path d=\"m4 7 8-4 8 4v12H4ZM4 7l8 7 8-7M4 19l8-5 8 5\"/><path d=\"m10 8 4-2m-3 5 4-2\"/>",
    "small": "<path d=\"m4 7 8-4 8 4v12H4ZM4 7l8 7 8-7M4 19l8-5 8 5\"/><path d=\"m10 8 4-2m-3 5 4-2\"/>",
    "label": "Repair mesh"
  },
  "convert-sdf": {
    "master": "<path d=\"m3 7 4-3 4 3-1 8H3Z\" opacity=\"0.6\"/><path d=\"M10 12h5m-2-2 2 2-2 2\"/><path d=\"M17 6c6 0 6 14 0 14-3 0-3-4-2-7\" fill=\"currentColor\" fill-opacity=\"0.18\"/>",
    "small": "<path d=\"m3 7 4-3 4 3-1 8H3Z\" opacity=\"0.6\"/><path d=\"M10 12h5m-2-2 2 2-2 2\"/><path d=\"M17 6c6 0 6 14 0 14-3 0-3-4-2-7\" fill=\"currentColor\" fill-opacity=\"0.18\"/>",
    "label": "Convert to SDF"
  },
  "hollower": {
    "master": "<path d=\"M7 3h10v5c4 4 4 13-5 13S3 12 7 8ZM9 4v5c-3 4-2 9 3 9s6-5 3-9V4\"/><g data-detail=\"true\"><path d=\"M9 7h6\"/></g>",
    "small": "<path d=\"M7 3h10v5c4 4 4 13-5 13S3 12 7 8ZM9 4v5c-3 4-2 9 3 9s6-5 3-9V4\"/>",
    "label": "Hollower"
  },
  "bake": {
    "master": "<path d=\"m3 7 5-3 5 3-5 3Zm0 0v6l5 3 5-3V7M8 10v6\"/><path d=\"M14 16h6m-3-3 3 3-3 3M3 21h18\"/>",
    "small": "<path d=\"m3 7 5-3 5 3-5 3Zm0 0v6l5 3 5-3V7M8 10v6\"/><path d=\"M14 16h6m-3-3 3 3-3 3M3 21h18\"/>",
    "label": "Bake mesh"
  },
  "section": {
    "master": "<path d=\"M10 4a8 8 0 0 0 0 16ZM14 3v18\" fill=\"currentColor\" fill-opacity=\"0.15\"/><path d=\"m14 7 4-2m-4 7 6-3m-6 8 6-3m-6 7 4-2\" opacity=\"0.5\"/>",
    "small": "<path d=\"M10 4a8 8 0 0 0 0 16ZM14 3v18\" fill=\"currentColor\" fill-opacity=\"0.15\"/><path d=\"m14 7 4-2m-4 7 6-3m-6 8 6-3m-6 7 4-2\" opacity=\"0.5\"/>",
    "label": "Cutaway preview"
  },
  "thickness": {
    "master": "<path d=\"M3 4h18M3 10h18M3 21h18M3 15h18\" opacity=\"0.5\"/><path d=\"M12 7v11m-3-3 3 3 3-3M9 10l3-3 3 3\"/>",
    "small": "<path d=\"M3 4h18M3 10h18M3 21h18M3 15h18\" opacity=\"0.5\"/><path d=\"M12 7v11m-3-3 3 3 3-3M9 10l3-3 3 3\"/>",
    "label": "Wall thickness"
  },
  "lattice": {
    "master": "<path d=\"m4 6 13-3 4 15-15 3ZM4 6l2 15M10.5 4.5 13 19.5M17 3l4 15M5 13.5 19 10.5\"/><circle cx=\"4\" cy=\"6\" r=\"1.4\" fill=\"currentColor\" fill-opacity=\"1\"/><circle cx=\"17\" cy=\"3\" r=\"1.4\" fill=\"currentColor\" fill-opacity=\"1\"/><circle cx=\"21\" cy=\"18\" r=\"1.4\" fill=\"currentColor\" fill-opacity=\"1\"/><circle cx=\"6\" cy=\"21\" r=\"1.4\" fill=\"currentColor\" fill-opacity=\"1\"/>",
    "small": "<path d=\"m4 6 13-3 4 15-15 3ZM4 6l2 15M10.5 4.5 13 19.5M17 3l4 15M5 13.5 19 10.5\"/><circle cx=\"4\" cy=\"6\" r=\"1.4\" fill=\"currentColor\" fill-opacity=\"1\"/><circle cx=\"17\" cy=\"3\" r=\"1.4\" fill=\"currentColor\" fill-opacity=\"1\"/><circle cx=\"21\" cy=\"18\" r=\"1.4\" fill=\"currentColor\" fill-opacity=\"1\"/><circle cx=\"6\" cy=\"21\" r=\"1.4\" fill=\"currentColor\" fill-opacity=\"1\"/>",
    "label": "Lattice"
  },
  // Added in Esper for the Cage (docs/cage-in-esper.md), not in the hand-off's design-data.json: keep it when
  // this file is made again (scripts/cage-record.test.mjs looks for it).
  "cage": {
    "master": "<path d=\"M12 2.75 21 7.75v9L12 21.25 3 16.75v-9Z\" opacity=\"0.6\"/><ellipse cx=\"12\" cy=\"12\" rx=\"5.5\" ry=\"5\" fill=\"currentColor\" fill-opacity=\"0.18\"/><circle cx=\"12\" cy=\"2.75\" r=\"1.4\" fill=\"currentColor\" fill-opacity=\"1\"/><circle cx=\"21\" cy=\"7.75\" r=\"1.4\" fill=\"currentColor\" fill-opacity=\"1\"/><circle cx=\"21\" cy=\"16.75\" r=\"1.4\" fill=\"currentColor\" fill-opacity=\"1\"/><circle cx=\"12\" cy=\"21.25\" r=\"1.4\" fill=\"currentColor\" fill-opacity=\"1\"/><circle cx=\"3\" cy=\"16.75\" r=\"1.4\" fill=\"currentColor\" fill-opacity=\"1\"/><circle cx=\"3\" cy=\"7.75\" r=\"1.4\" fill=\"currentColor\" fill-opacity=\"1\"/>",
    "small": "<path d=\"M12 2.75 21 7.75v9L12 21.25 3 16.75v-9Z\" opacity=\"0.6\"/><ellipse cx=\"12\" cy=\"12\" rx=\"5.5\" ry=\"5\" fill=\"currentColor\" fill-opacity=\"0.18\"/><circle cx=\"12\" cy=\"2.75\" r=\"1.4\" fill=\"currentColor\" fill-opacity=\"1\"/><circle cx=\"21\" cy=\"7.75\" r=\"1.4\" fill=\"currentColor\" fill-opacity=\"1\"/><circle cx=\"21\" cy=\"16.75\" r=\"1.4\" fill=\"currentColor\" fill-opacity=\"1\"/><circle cx=\"12\" cy=\"21.25\" r=\"1.4\" fill=\"currentColor\" fill-opacity=\"1\"/><circle cx=\"3\" cy=\"16.75\" r=\"1.4\" fill=\"currentColor\" fill-opacity=\"1\"/><circle cx=\"3\" cy=\"7.75\" r=\"1.4\" fill=\"currentColor\" fill-opacity=\"1\"/>",
    "label": "Cage"
  },
  "field": {
    "master": "<circle cx=\"12\" cy=\"12\" r=\"9\" opacity=\"0.4\"/><circle cx=\"12\" cy=\"12\" r=\"5.5\" opacity=\"0.7\"/><circle cx=\"12\" cy=\"12\" r=\"2\" fill=\"currentColor\" fill-opacity=\"1\"/>",
    "small": "<circle cx=\"12\" cy=\"12\" r=\"9\" opacity=\"0.4\"/><circle cx=\"12\" cy=\"12\" r=\"5.5\" opacity=\"0.7\"/><circle cx=\"12\" cy=\"12\" r=\"2\" fill=\"currentColor\" fill-opacity=\"1\"/>",
    "label": "Spherical field"
  },
  "bezier": {
    "master": "<path d=\"M4 19C5 4 19 20 20 5\"/><path d=\"M4 19 6 8m14-3-2 11\" opacity=\"0.4\"/><rect x=\"2.5\" y=\"17.5\" width=\"3\" height=\"3\" rx=\"0\" fill=\"currentColor\" fill-opacity=\"0.8\"/><rect x=\"18.5\" y=\"3.5\" width=\"3\" height=\"3\" rx=\"0\" fill=\"currentColor\" fill-opacity=\"0.8\"/><g data-detail=\"true\"><circle cx=\"6\" cy=\"8\" r=\"1\"/><circle cx=\"18\" cy=\"16\" r=\"1\"/></g>",
    "small": "<path d=\"M4 19C5 4 19 20 20 5\"/><path d=\"M4 19 6 8m14-3-2 11\" opacity=\"0.4\"/><rect x=\"2.5\" y=\"17.5\" width=\"3\" height=\"3\" rx=\"0\" fill=\"currentColor\" fill-opacity=\"0.8\"/><rect x=\"18.5\" y=\"3.5\" width=\"3\" height=\"3\" rx=\"0\" fill=\"currentColor\" fill-opacity=\"0.8\"/>",
    "label": "Bézier curve"
  },
  "circle": {
    "master": "<circle cx=\"12\" cy=\"12\" r=\"8\"/><rect x=\"10.5\" y=\"2.5\" width=\"3\" height=\"3\" rx=\"0\" fill=\"currentColor\" fill-opacity=\"1\"/>",
    "small": "<circle cx=\"12\" cy=\"12\" r=\"8\"/><rect x=\"10.5\" y=\"2.5\" width=\"3\" height=\"3\" rx=\"0\" fill=\"currentColor\" fill-opacity=\"1\"/>",
    "label": "Circle path"
  },
  "symmetry": {
    "master": "<path d=\"M12 2v20\"/><path d=\"m8.5 6-6 6 6 6Zm7 0 6 6-6 6Z\" fill=\"currentColor\" fill-opacity=\"0.22\"/>",
    "small": "<path d=\"M12 2v20\"/><path d=\"m8.5 6-6 6 6 6Zm7 0 6 6-6 6Z\" fill=\"currentColor\" fill-opacity=\"0.22\"/>",
    "label": "Symmetry"
  },
  "radial": {
    "master": "<circle cx=\"12\" cy=\"4\" r=\"2\" fill=\"currentColor\" fill-opacity=\"1\"/><circle cx=\"19\" cy=\"8\" r=\"2\" fill=\"currentColor\" fill-opacity=\"1\"/><circle cx=\"19\" cy=\"16\" r=\"2\" fill=\"currentColor\" fill-opacity=\"1\"/><circle cx=\"12\" cy=\"20\" r=\"2\" fill=\"currentColor\" fill-opacity=\"1\"/><circle cx=\"5\" cy=\"16\" r=\"2\" fill=\"currentColor\" fill-opacity=\"1\"/><circle cx=\"5\" cy=\"8\" r=\"2\" fill=\"currentColor\" fill-opacity=\"1\"/><circle cx=\"12\" cy=\"12\" r=\"1\" opacity=\"0.45\"/>",
    "small": "<circle cx=\"12\" cy=\"4\" r=\"2\" fill=\"currentColor\" fill-opacity=\"1\"/><circle cx=\"19\" cy=\"8\" r=\"2\" fill=\"currentColor\" fill-opacity=\"1\"/><circle cx=\"19\" cy=\"16\" r=\"2\" fill=\"currentColor\" fill-opacity=\"1\"/><circle cx=\"12\" cy=\"20\" r=\"2\" fill=\"currentColor\" fill-opacity=\"1\"/><circle cx=\"5\" cy=\"16\" r=\"2\" fill=\"currentColor\" fill-opacity=\"1\"/><circle cx=\"5\" cy=\"8\" r=\"2\" fill=\"currentColor\" fill-opacity=\"1\"/><circle cx=\"12\" cy=\"12\" r=\"1\" opacity=\"0.45\"/>",
    "label": "Radial repeat"
  },
  "scatter": {
    "master": "<path d=\"M2 20q10-6 20 0\" opacity=\"0.45\"/><rect x=\"3\" y=\"12\" width=\"3\" height=\"3\" rx=\"0.3\" fill=\"currentColor\" fill-opacity=\"0.45\"/><rect x=\"10\" y=\"9\" width=\"3\" height=\"3\" rx=\"0.3\" fill=\"currentColor\" fill-opacity=\"0.45\"/><rect x=\"18\" y=\"12\" width=\"3\" height=\"3\" rx=\"0.3\" fill=\"currentColor\" fill-opacity=\"0.45\"/><rect x=\"6\" y=\"3\" width=\"3\" height=\"3\" rx=\"0.3\" fill=\"currentColor\" fill-opacity=\"0.45\"/><rect x=\"16\" y=\"2\" width=\"3\" height=\"3\" rx=\"0.3\" fill=\"currentColor\" fill-opacity=\"0.45\"/>",
    "small": "<path d=\"M2 20q10-6 20 0\" opacity=\"0.45\"/><rect x=\"3\" y=\"12\" width=\"3\" height=\"3\" rx=\"0.3\" fill=\"currentColor\" fill-opacity=\"0.45\"/><rect x=\"10\" y=\"9\" width=\"3\" height=\"3\" rx=\"0.3\" fill=\"currentColor\" fill-opacity=\"0.45\"/><rect x=\"18\" y=\"12\" width=\"3\" height=\"3\" rx=\"0.3\" fill=\"currentColor\" fill-opacity=\"0.45\"/><rect x=\"6\" y=\"3\" width=\"3\" height=\"3\" rx=\"0.3\" fill=\"currentColor\" fill-opacity=\"0.45\"/><rect x=\"16\" y=\"2\" width=\"3\" height=\"3\" rx=\"0.3\" fill=\"currentColor\" fill-opacity=\"0.45\"/>",
    "label": "Scatter"
  },
  "frame": {
    "master": "<path d=\"M3 8V3h5m8 0h5v5m0 8v5h-5M8 21H3v-5\"/><rect x=\"8\" y=\"8\" width=\"8\" height=\"8\" rx=\"0\" fill=\"currentColor\" fill-opacity=\"0.15\"/>",
    "small": "<path d=\"M3 8V3h5m8 0h5v5m0 8v5h-5M8 21H3v-5\"/><rect x=\"8\" y=\"8\" width=\"8\" height=\"8\" rx=\"0\" fill=\"currentColor\" fill-opacity=\"0.15\"/>",
    "label": "Frame selection"
  },
  "frame-all": {
    "master": "<path d=\"M3 8V3h5m8 0h5v5m0 8v5h-5M8 21H3v-5\"/><rect x=\"6\" y=\"7\" width=\"5\" height=\"5\" rx=\"0\" fill=\"currentColor\" fill-opacity=\"0.2\"/><rect x=\"13\" y=\"12\" width=\"5\" height=\"5\" rx=\"0\" fill=\"currentColor\" fill-opacity=\"0.2\"/>",
    "small": "<path d=\"M3 8V3h5m8 0h5v5m0 8v5h-5M8 21H3v-5\"/><rect x=\"6\" y=\"7\" width=\"5\" height=\"5\" rx=\"0\" fill=\"currentColor\" fill-opacity=\"0.2\"/><rect x=\"13\" y=\"12\" width=\"5\" height=\"5\" rx=\"0\" fill=\"currentColor\" fill-opacity=\"0.2\"/>",
    "label": "Frame all"
  },
  "perspective": {
    "master": "<path d=\"M3 4h18l-4 16H7ZM3 4l9 8 9-8M12 12v8\"/>",
    "small": "<path d=\"M3 4h18l-4 16H7ZM3 4l9 8 9-8M12 12v8\"/>",
    "label": "Perspective / isometric"
  },
  "wireframe": {
    "master": "<path d=\"M12 2.75 21 7.75v9L12 21.25 3 16.75v-9ZM3 7.75l9 5 9-5M12 12.75v8.5\"/><g data-detail=\"true\"><path d=\"M3 7.75 21 16.75M21 7.75 3 16.75\" opacity=\"0.6\"/></g>",
    "small": "<path d=\"M12 2.75 21 7.75v9L12 21.25 3 16.75v-9ZM3 7.75l9 5 9-5M12 12.75v8.5\"/>",
    "label": "Wireframe"
  },
  "grid": {
    "master": "<path d=\"m7 4-5 16m10-16v16m5-16 5 16M5.5 8h13M4 14h16M2 20h20\"/>",
    "small": "<path d=\"m7 4-5 16m10-16v16m5-16 5 16M5.5 8h13M4 14h16M2 20h20\"/>",
    "label": "Grid"
  },
  "ao": {
    "master": "<circle cx=\"12\" cy=\"9\" r=\"5\" fill=\"currentColor\" fill-opacity=\"0.2\"/><path d=\"M4 17q8 5 16 0M7 20q5 2 10 0\" opacity=\"0.55\"/>",
    "small": "<circle cx=\"12\" cy=\"9\" r=\"5\" fill=\"currentColor\" fill-opacity=\"0.2\"/><path d=\"M4 17q8 5 16 0M7 20q5 2 10 0\" opacity=\"0.55\"/>",
    "label": "Ambient occlusion"
  },
  "stats": {
    "master": "<path d=\"M3 3v18h18M7 17v-5m5 5V6m5 11V9\"/>",
    "small": "<path d=\"M3 3v18h18M7 17v-5m5 5V6m5 11V9\"/>",
    "label": "Scene statistics"
  },
  "draft-analysis": {
    "master": "<path d=\"m3 21 6-15h6l6 15M7 21l2-6\" fill=\"currentColor\" fill-opacity=\"0.12\"/><path d=\"M12 17V3m-3 3 3-3 3 3\"/>",
    "small": "<path d=\"m3 21 6-15h6l6 15M7 21l2-6\" fill=\"currentColor\" fill-opacity=\"0.12\"/><path d=\"M12 17V3m-3 3 3-3 3 3\"/>",
    "label": "Draft analysis"
  },
  "overhang": {
    "master": "<path d=\"M4 20V4h5l11 8-3 4-8-6v10Z\" fill=\"currentColor\" fill-opacity=\"0.15\"/><path d=\"M18 20v-2m-4 2v-4\" opacity=\"0.55\"/>",
    "small": "<path d=\"M4 20V4h5l11 8-3 4-8-6v10Z\" fill=\"currentColor\" fill-opacity=\"0.15\"/><path d=\"M18 20v-2m-4 2v-4\" opacity=\"0.55\"/>",
    "label": "Print overhang"
  },
  "reverse": {
    "master": "<path d=\"M7 3v18m-3-3 3 3 3-3M17 21V3m-3 3 3-3 3 3\"/>",
    "small": "<path d=\"M7 3v18m-3-3 3 3 3-3M17 21V3m-3 3 3-3 3 3\"/>",
    "label": "Reverse direction"
  },
  "view-front": {
    "master": "<g transform=\"translate(0 0) scale(.83)\"><path d=\"M12 2.75 21 7.75v9L12 21.25 3 16.75v-9ZM3 7.75l9 5 9-5M12 12.75v8.5\"/></g><g transform=\"scale(.83)\"><path d=\"M3 8l8 4.5V21L3 16.5Z\" fill=\"currentColor\" fill-opacity=\"0.24\"/></g><g transform=\"translate(18 16) scale(.75)\"><path d=\"M0 6V0h4M0 3h3\"/></g>",
    "small": "<g transform=\"translate(0 0) scale(.83)\"><path d=\"M12 2.75 21 7.75v9L12 21.25 3 16.75v-9ZM3 7.75l9 5 9-5M12 12.75v8.5\"/></g><g transform=\"scale(.83)\"><path d=\"M3 8l8 4.5V21L3 16.5Z\" fill=\"currentColor\" fill-opacity=\"0.24\"/></g><g transform=\"translate(18 16) scale(.75)\"><path d=\"M0 6V0h4M0 3h3\"/></g>",
    "label": "Front view"
  },
  "view-back": {
    "master": "<g transform=\"translate(0 0) scale(.83)\"><path d=\"M12 2.75 21 7.75v9L12 21.25 3 16.75v-9ZM3 7.75l9 5 9-5M12 12.75v8.5\"/></g><g transform=\"scale(.83)\"><path d=\"M11 3 19 7.5 11 12 3 7.5Z\" fill=\"currentColor\" fill-opacity=\"0.24\"/></g><g transform=\"translate(18 16) scale(.75)\"><path d=\"M0 0v6h2a1.5 1.5 0 0 0 0-3H0m0-3h2a1.5 1.5 0 0 1 0 3\"/></g>",
    "small": "<g transform=\"translate(0 0) scale(.83)\"><path d=\"M12 2.75 21 7.75v9L12 21.25 3 16.75v-9ZM3 7.75l9 5 9-5M12 12.75v8.5\"/></g><g transform=\"scale(.83)\"><path d=\"M11 3 19 7.5 11 12 3 7.5Z\" fill=\"currentColor\" fill-opacity=\"0.24\"/></g><g transform=\"translate(18 16) scale(.75)\"><path d=\"M0 0v6h2a1.5 1.5 0 0 0 0-3H0m0-3h2a1.5 1.5 0 0 1 0 3\"/></g>",
    "label": "Back view"
  },
  "view-left": {
    "master": "<g transform=\"translate(0 0) scale(.83)\"><path d=\"M12 2.75 21 7.75v9L12 21.25 3 16.75v-9ZM3 7.75l9 5 9-5M12 12.75v8.5\"/></g><g transform=\"scale(.83)\"><path d=\"M3 8l8 4.5V21L3 16.5Z\" fill=\"currentColor\" fill-opacity=\"0.24\"/></g><g transform=\"translate(18 16) scale(.75)\"><path d=\"M0 0v6h4\"/></g>",
    "small": "<g transform=\"translate(0 0) scale(.83)\"><path d=\"M12 2.75 21 7.75v9L12 21.25 3 16.75v-9ZM3 7.75l9 5 9-5M12 12.75v8.5\"/></g><g transform=\"scale(.83)\"><path d=\"M3 8l8 4.5V21L3 16.5Z\" fill=\"currentColor\" fill-opacity=\"0.24\"/></g><g transform=\"translate(18 16) scale(.75)\"><path d=\"M0 0v6h4\"/></g>",
    "label": "Left view"
  },
  "view-right": {
    "master": "<g transform=\"translate(0 0) scale(.83)\"><path d=\"M12 2.75 21 7.75v9L12 21.25 3 16.75v-9ZM3 7.75l9 5 9-5M12 12.75v8.5\"/></g><g transform=\"scale(.83)\"><path d=\"M11 12.5l8-4.5v9l-8 4Z\" fill=\"currentColor\" fill-opacity=\"0.24\"/></g><g transform=\"translate(18 16) scale(.75)\"><path d=\"M0 6V0h2a1.5 1.5 0 0 1 0 3H0m2 0 2 3\"/></g>",
    "small": "<g transform=\"translate(0 0) scale(.83)\"><path d=\"M12 2.75 21 7.75v9L12 21.25 3 16.75v-9ZM3 7.75l9 5 9-5M12 12.75v8.5\"/></g><g transform=\"scale(.83)\"><path d=\"M11 12.5l8-4.5v9l-8 4Z\" fill=\"currentColor\" fill-opacity=\"0.24\"/></g><g transform=\"translate(18 16) scale(.75)\"><path d=\"M0 6V0h2a1.5 1.5 0 0 1 0 3H0m2 0 2 3\"/></g>",
    "label": "Right view"
  },
  "view-top": {
    "master": "<g transform=\"translate(0 0) scale(.83)\"><path d=\"M12 2.75 21 7.75v9L12 21.25 3 16.75v-9ZM3 7.75l9 5 9-5M12 12.75v8.5\"/></g><g transform=\"scale(.83)\"><path d=\"M11 3 19 7.5 11 12 3 7.5Z\" fill=\"currentColor\" fill-opacity=\"0.24\"/></g><g transform=\"translate(18 16) scale(.75)\"><path d=\"M0 0h4M2 0v6\"/></g>",
    "small": "<g transform=\"translate(0 0) scale(.83)\"><path d=\"M12 2.75 21 7.75v9L12 21.25 3 16.75v-9ZM3 7.75l9 5 9-5M12 12.75v8.5\"/></g><g transform=\"scale(.83)\"><path d=\"M11 3 19 7.5 11 12 3 7.5Z\" fill=\"currentColor\" fill-opacity=\"0.24\"/></g><g transform=\"translate(18 16) scale(.75)\"><path d=\"M0 0h4M2 0v6\"/></g>",
    "label": "Top view"
  },
  "view-bottom": {
    "master": "<g transform=\"translate(0 0) scale(.83)\"><path d=\"M12 2.75 21 7.75v9L12 21.25 3 16.75v-9ZM3 7.75l9 5 9-5M12 12.75v8.5\"/></g><g transform=\"scale(.83)\"><path d=\"M3 16.5l8-4.5 8 4.5-8 4.5Z\" fill=\"currentColor\" fill-opacity=\"0.24\"/></g><g transform=\"translate(18 16) scale(.75)\"><path d=\"M0 0v6h1c4 0 4-6 0-6Z\"/></g>",
    "small": "<g transform=\"translate(0 0) scale(.83)\"><path d=\"M12 2.75 21 7.75v9L12 21.25 3 16.75v-9ZM3 7.75l9 5 9-5M12 12.75v8.5\"/></g><g transform=\"scale(.83)\"><path d=\"M3 16.5l8-4.5 8 4.5-8 4.5Z\" fill=\"currentColor\" fill-opacity=\"0.24\"/></g><g transform=\"translate(18 16) scale(.75)\"><path d=\"M0 0v6h1c4 0 4-6 0-6Z\"/></g>",
    "label": "Bottom view"
  },
  "workplane": {
    "master": "<path d=\"m3 15 9-5 9 5-9 5Z\"/><path d=\"M12 14V3m-3 3 3-3 3 3\"/>",
    "small": "<path d=\"m3 15 9-5 9 5-9 5Z\"/><path d=\"M12 14V3m-3 3 3-3 3 3\"/>",
    "label": "Set workplane"
  },
  "workplane-reset": {
    "master": "<path d=\"m3 15 9-5 9 5-9 5Z\"/><path d=\"M4 9V4h5M4 4c7-4 15 0 16 6\"/>",
    "small": "<path d=\"m3 15 9-5 9 5-9 5Z\"/><path d=\"M4 9V4h5M4 4c7-4 15 0 16 6\"/>",
    "label": "Reset workplane"
  },
  "snap-grid": {
    "master": "<path d=\"M4 3v11m6-11v11M2 6h12M2 12h12\" opacity=\"0.6\"/><path d=\"M14 7v8a3 3 0 0 0 6 0V7h-3v8m-3-5h3m0-3h3\"/>",
    "small": "<path d=\"M4 3v11m6-11v11M2 6h12M2 12h12\" opacity=\"0.6\"/><path d=\"M14 7v8a3 3 0 0 0 6 0V7h-3v8m-3-5h3m0-3h3\"/>",
    "label": "Grid snapping"
  },
  "snap-point": {
    "master": "<circle cx=\"6\" cy=\"6\" r=\"2\" fill=\"currentColor\" fill-opacity=\"1\"/><path d=\"M4 14h9V5m-3 3 3-3 3 3\"/><path d=\"M15 15v3a3 3 0 0 0 6 0v-6h-3v6\"/>",
    "small": "<circle cx=\"6\" cy=\"6\" r=\"2\" fill=\"currentColor\" fill-opacity=\"1\"/><path d=\"M4 14h9V5m-3 3 3-3 3 3\"/><path d=\"M15 15v3a3 3 0 0 0 6 0v-6h-3v6\"/>",
    "label": "Point snapping"
  },
  "snap-surface": {
    "master": "<path d=\"m3 13 8-4 7 4-8 4Z\" fill=\"currentColor\" fill-opacity=\"0.16\"/><path d=\"M7 4v7m-2-2 2 2 2-2M15 16v3a3 3 0 0 0 6 0v-7h-3v7\"/>",
    "small": "<path d=\"m3 13 8-4 7 4-8 4Z\" fill=\"currentColor\" fill-opacity=\"0.16\"/><path d=\"M7 4v7m-2-2 2 2 2-2M15 16v3a3 3 0 0 0 6 0v-7h-3v7\"/>",
    "label": "Surface snapping"
  },
  "snap-normal": {
    "master": "<path d=\"m3 15 9-5 9 5-9 5Z\"/><path d=\"M12 15V3m-3 3 3-3 3 3M12 13h3v3\"/>",
    "small": "<path d=\"m3 15 9-5 9 5-9 5Z\"/><path d=\"M12 15V3m-3 3 3-3 3 3M12 13h3v3\"/>",
    "label": "Align to normal"
  },
  "align-x-min": {
    "master": "<path d=\"M4 3v14\"/><rect x=\"7\" y=\"4\" width=\"11\" height=\"4\" rx=\"0\" fill=\"currentColor\" fill-opacity=\"0.15\"/><rect x=\"7\" y=\"11\" width=\"6\" height=\"4\" rx=\"0\" fill=\"currentColor\" fill-opacity=\"0.15\"/><g transform=\"translate(18 17) scale(.65)\"><path d=\"M0 0l4 6M4 0 0 6\"/></g>",
    "small": "<path d=\"M4 3v14\"/><rect x=\"7\" y=\"4\" width=\"11\" height=\"4\" rx=\"0\" fill=\"currentColor\" fill-opacity=\"0.15\"/><rect x=\"7\" y=\"11\" width=\"6\" height=\"4\" rx=\"0\" fill=\"currentColor\" fill-opacity=\"0.15\"/><g transform=\"translate(18 17) scale(.65)\"><path d=\"M0 0l4 6M4 0 0 6\"/></g>",
    "label": "Align min X"
  },
  "align-x-center": {
    "master": "<path d=\"M10 3v16\"/><rect x=\"4\" y=\"4\" width=\"12\" height=\"4\" rx=\"0\" fill=\"currentColor\" fill-opacity=\"0.15\"/><rect x=\"7\" y=\"12\" width=\"6\" height=\"4\" rx=\"0\" fill=\"currentColor\" fill-opacity=\"0.15\"/><g transform=\"translate(18 17) scale(.65)\"><path d=\"M0 0l4 6M4 0 0 6\"/></g>",
    "small": "<path d=\"M10 3v16\"/><rect x=\"4\" y=\"4\" width=\"12\" height=\"4\" rx=\"0\" fill=\"currentColor\" fill-opacity=\"0.15\"/><rect x=\"7\" y=\"12\" width=\"6\" height=\"4\" rx=\"0\" fill=\"currentColor\" fill-opacity=\"0.15\"/><g transform=\"translate(18 17) scale(.65)\"><path d=\"M0 0l4 6M4 0 0 6\"/></g>",
    "label": "Align center X"
  },
  "align-x-max": {
    "master": "<g transform=\"translate(21 21) rotate(180)\"><path d=\"M4 3v14\"/><rect x=\"7\" y=\"4\" width=\"11\" height=\"4\" rx=\"0\" fill=\"currentColor\" fill-opacity=\"0.15\"/><rect x=\"7\" y=\"11\" width=\"6\" height=\"4\" rx=\"0\" fill=\"currentColor\" fill-opacity=\"0.15\"/></g><g transform=\"translate(18 17) scale(.65)\"><path d=\"M0 0l4 6M4 0 0 6\"/></g>",
    "small": "<g transform=\"translate(21 21) rotate(180)\"><path d=\"M4 3v14\"/><rect x=\"7\" y=\"4\" width=\"11\" height=\"4\" rx=\"0\" fill=\"currentColor\" fill-opacity=\"0.15\"/><rect x=\"7\" y=\"11\" width=\"6\" height=\"4\" rx=\"0\" fill=\"currentColor\" fill-opacity=\"0.15\"/></g><g transform=\"translate(18 17) scale(.65)\"><path d=\"M0 0l4 6M4 0 0 6\"/></g>",
    "label": "Align max X"
  },
  "align-y-min": {
    "master": "<path d=\"M3 4h14\"/><rect x=\"4\" y=\"7\" width=\"4\" height=\"11\" rx=\"0\" fill=\"currentColor\" fill-opacity=\"0.15\"/><rect x=\"11\" y=\"7\" width=\"4\" height=\"6\" rx=\"0\" fill=\"currentColor\" fill-opacity=\"0.15\"/><g transform=\"translate(18 17) scale(.65)\"><path d=\"M0 0l2 3 2-3M2 3v3\"/></g>",
    "small": "<path d=\"M3 4h14\"/><rect x=\"4\" y=\"7\" width=\"4\" height=\"11\" rx=\"0\" fill=\"currentColor\" fill-opacity=\"0.15\"/><rect x=\"11\" y=\"7\" width=\"4\" height=\"6\" rx=\"0\" fill=\"currentColor\" fill-opacity=\"0.15\"/><g transform=\"translate(18 17) scale(.65)\"><path d=\"M0 0l2 3 2-3M2 3v3\"/></g>",
    "label": "Align min Y"
  },
  "align-y-center": {
    "master": "<path d=\"M3 10h16\"/><rect x=\"4\" y=\"4\" width=\"4\" height=\"12\" rx=\"0\" fill=\"currentColor\" fill-opacity=\"0.15\"/><rect x=\"12\" y=\"7\" width=\"4\" height=\"6\" rx=\"0\" fill=\"currentColor\" fill-opacity=\"0.15\"/><g transform=\"translate(18 17) scale(.65)\"><path d=\"M0 0l2 3 2-3M2 3v3\"/></g>",
    "small": "<path d=\"M3 10h16\"/><rect x=\"4\" y=\"4\" width=\"4\" height=\"12\" rx=\"0\" fill=\"currentColor\" fill-opacity=\"0.15\"/><rect x=\"12\" y=\"7\" width=\"4\" height=\"6\" rx=\"0\" fill=\"currentColor\" fill-opacity=\"0.15\"/><g transform=\"translate(18 17) scale(.65)\"><path d=\"M0 0l2 3 2-3M2 3v3\"/></g>",
    "label": "Align center Y"
  },
  "align-y-max": {
    "master": "<g transform=\"translate(21 21) rotate(180)\"><path d=\"M3 4h14\"/><rect x=\"4\" y=\"7\" width=\"4\" height=\"11\" rx=\"0\" fill=\"currentColor\" fill-opacity=\"0.15\"/><rect x=\"11\" y=\"7\" width=\"4\" height=\"6\" rx=\"0\" fill=\"currentColor\" fill-opacity=\"0.15\"/></g><g transform=\"translate(18 17) scale(.65)\"><path d=\"M0 0l2 3 2-3M2 3v3\"/></g>",
    "small": "<g transform=\"translate(21 21) rotate(180)\"><path d=\"M3 4h14\"/><rect x=\"4\" y=\"7\" width=\"4\" height=\"11\" rx=\"0\" fill=\"currentColor\" fill-opacity=\"0.15\"/><rect x=\"11\" y=\"7\" width=\"4\" height=\"6\" rx=\"0\" fill=\"currentColor\" fill-opacity=\"0.15\"/></g><g transform=\"translate(18 17) scale(.65)\"><path d=\"M0 0l2 3 2-3M2 3v3\"/></g>",
    "label": "Align max Y"
  },
  "align-z-min": {
    "master": "<path d=\"M3 14 14 3\"/><path d=\"m7 14 3-3 7 7-3 3Zm5-9 3-3 5 5-3 3Z\" fill=\"currentColor\" fill-opacity=\"0.15\"/><g transform=\"translate(18 17) scale(.65)\"><path d=\"M0 0h4L0 6h4\"/></g>",
    "small": "<path d=\"M3 14 14 3\"/><path d=\"m7 14 3-3 7 7-3 3Zm5-9 3-3 5 5-3 3Z\" fill=\"currentColor\" fill-opacity=\"0.15\"/><g transform=\"translate(18 17) scale(.65)\"><path d=\"M0 0h4L0 6h4\"/></g>",
    "label": "Align min Z"
  },
  "align-z-center": {
    "master": "<path d=\"M3 17 17 3\"/><path d=\"m4 9 5-5 10 10-5 5Zm0 0 10 10\" fill=\"currentColor\" fill-opacity=\"0.15\"/><g transform=\"translate(18 17) scale(.65)\"><path d=\"M0 0h4L0 6h4\"/></g>",
    "small": "<path d=\"M3 17 17 3\"/><path d=\"m4 9 5-5 10 10-5 5Zm0 0 10 10\" fill=\"currentColor\" fill-opacity=\"0.15\"/><g transform=\"translate(18 17) scale(.65)\"><path d=\"M0 0h4L0 6h4\"/></g>",
    "label": "Align center Z"
  },
  "align-z-max": {
    "master": "<g transform=\"translate(24 24) rotate(180)\"><path d=\"M3 14 14 3\"/><path d=\"m7 14 3-3 7 7-3 3Zm5-9 3-3 5 5-3 3Z\" fill=\"currentColor\" fill-opacity=\"0.15\"/></g><g transform=\"translate(18 17) scale(.65)\"><path d=\"M0 0h4L0 6h4\"/></g>",
    "small": "<g transform=\"translate(24 24) rotate(180)\"><path d=\"M3 14 14 3\"/><path d=\"m7 14 3-3 7 7-3 3Zm5-9 3-3 5 5-3 3Z\" fill=\"currentColor\" fill-opacity=\"0.15\"/></g><g transform=\"translate(18 17) scale(.65)\"><path d=\"M0 0h4L0 6h4\"/></g>",
    "label": "Align max Z"
  },
  "space-world": {
    "master": "<circle cx=\"12\" cy=\"12\" r=\"9\"/><ellipse cx=\"12\" cy=\"12\" rx=\"4\" ry=\"9\"/><path d=\"M3 12h18\"/>",
    "small": "<circle cx=\"12\" cy=\"12\" r=\"9\"/><ellipse cx=\"12\" cy=\"12\" rx=\"4\" ry=\"9\"/><path d=\"M3 12h18\"/>",
    "label": "World space"
  },
  "space-object": {
    "master": "<path d=\"M12 2.75 21 7.75v9L12 21.25 3 16.75v-9ZM3 7.75l9 5 9-5M12 12.75v8.5\"/><path d=\"M12 12.75V7m0 5.75 5 3m-5-3-5 3\"/>",
    "small": "<path d=\"M12 2.75 21 7.75v9L12 21.25 3 16.75v-9ZM3 7.75l9 5 9-5M12 12.75v8.5\"/><path d=\"M12 12.75V7m0 5.75 5 3m-5-3-5 3\"/>",
    "label": "Object space"
  },
  "proportional": {
    "master": "<path d=\"m8 15-2 2a3 3 0 0 1-4-4l5-5a3 3 0 0 1 4 0m2 1 2-2a3 3 0 0 1 4 4l-5 5a3 3 0 0 1-4 0M8 14l6-6\"/>",
    "small": "<path d=\"m8 15-2 2a3 3 0 0 1-4-4l5-5a3 3 0 0 1 4 0m2 1 2-2a3 3 0 0 1 4 4l-5 5a3 3 0 0 1-4 0M8 14l6-6\"/>",
    "label": "Proportional size"
  },
  "file": {
    "master": "<path d=\"M5 3h9l5 5v13H5ZM14 3v5h5\"/><g data-detail=\"true\"><path d=\"M8 12h8m-8 4h6\"/></g>",
    "small": "<path d=\"M5 3h9l5 5v13H5ZM14 3v5h5\"/>",
    "label": "Project actions"
  },
  "open": {
    "master": "<path d=\"M3 10V5h6l2 3h10M3 10h18l-3 10H3Z\" fill=\"currentColor\" fill-opacity=\"0.14\"/>",
    "small": "<path d=\"M3 10V5h6l2 3h10M3 10h18l-3 10H3Z\" fill=\"currentColor\" fill-opacity=\"0.14\"/>",
    "label": "Open project"
  },
  "save": {
    "master": "<path d=\"M4 3h13l4 4v14H3V3ZM7 3v6h9V3M7 21v-7h10v7\" fill=\"currentColor\" fill-opacity=\"0.1\"/>",
    "small": "<path d=\"M4 3h13l4 4v14H3V3ZM7 3v6h9V3M7 21v-7h10v7\" fill=\"currentColor\" fill-opacity=\"0.1\"/>",
    "label": "Save project"
  },
  "import": {
    "master": "<path d=\"M3 15v6h18v-6M12 3v12m-4-4 4 4 4-4\"/>",
    "small": "<path d=\"M3 15v6h18v-6M12 3v12m-4-4 4 4 4-4\"/>",
    "label": "Import mesh"
  },
  "export": {
    "master": "<path d=\"M3 15v6h18v-6M12 15V3m-4 4 4-4 4 4\"/>",
    "small": "<path d=\"M3 15v6h18v-6M12 15V3m-4 4 4-4 4 4\"/>",
    "label": "Export mesh"
  },
  "recovery": {
    "master": "<path d=\"M3 10a9 9 0 1 1 2 8M3 4v6h6M12 7v5l3 2\"/>",
    "small": "<path d=\"M3 10a9 9 0 1 1 2 8M3 4v6h6M12 7v5l3 2\"/>",
    "label": "Restore recovery"
  },
  "new-project": {
    "master": "<path d=\"M5 3h9l5 5v3M5 3v18h6M14 3v5h5\"/><path d=\"M14 17h6M17 14v6\"/>",
    "small": "<path d=\"M5 3h9l5 5v3M5 3v18h6M14 3v5h5\"/><path d=\"M14 17h6M17 14v6\"/>",
    "label": "New project"
  },
  "save-as": {
    "master": "<path d=\"M4 3h13l4 4v4M3 3v18h8M7 3v6h9V3\"/><path d=\"m13 17 6-6 3 3-6 6-4 1Z\"/>",
    "small": "<path d=\"M4 3h13l4 4v4M3 3v18h8M7 3v6h9V3\"/><path d=\"m13 17 6-6 3 3-6 6-4 1Z\"/>",
    "label": "Save as"
  },
  "resolution-up": {
    "master": "<rect x=\"3\" y=\"3\" width=\"12\" height=\"12\" rx=\"0\"/><path d=\"M7 3v12m4-12v12M3 7h12M3 11h12\" opacity=\"0.55\"/><path d=\"M15 18h6M18 15v6\"/>",
    "small": "<rect x=\"3\" y=\"3\" width=\"12\" height=\"12\" rx=\"0\"/><path d=\"M7 3v12m4-12v12M3 7h12M3 11h12\" opacity=\"0.55\"/><path d=\"M15 18h6M18 15v6\"/>",
    "label": "Increase resolution"
  },
  "resolution-down": {
    "master": "<rect x=\"3\" y=\"3\" width=\"12\" height=\"12\" rx=\"0\"/><path d=\"M9 3v12M3 9h12\" opacity=\"0.55\"/><path d=\"M15 18h6\"/>",
    "small": "<rect x=\"3\" y=\"3\" width=\"12\" height=\"12\" rx=\"0\"/><path d=\"M9 3v12M3 9h12\" opacity=\"0.55\"/><path d=\"M15 18h6\"/>",
    "label": "Decrease resolution"
  },
  "settings": {
    "master": "<path d=\"m9 3-.5 2-2 1-2-.5-2 3L4 10v3l-1.5 1.5 2 3 2-.5 2 1 .5 3h4l.5-3 2-1 2 .5 2-3L20 13v-3l1.5-1.5-2-3-2 .5-2-1L15 3Z\"/><circle cx=\"12\" cy=\"12\" r=\"3\"/>",
    "small": "<path d=\"m9 3-.5 2-2 1-2-.5-2 3L4 10v3l-1.5 1.5 2 3 2-.5 2 1 .5 3h4l.5-3 2-1 2 .5 2-3L20 13v-3l1.5-1.5-2-3-2 .5-2-1L15 3Z\"/><circle cx=\"12\" cy=\"12\" r=\"3\"/>",
    "label": "Settings"
  },
  "settings-reset": {
    "master": "<g transform=\"translate(0 0) scale(.75)\"><path d=\"m9 3-.5 2-2 1-2-.5-2 3L4 10v3l-1.5 1.5 2 3 2-.5 2 1 .5 3h4l.5-3 2-1 2 .5 2-3L20 13v-3l1.5-1.5-2-3-2 .5-2-1L15 3Z\"/><circle cx=\"12\" cy=\"12\" r=\"3\"/></g><path d=\"M13 17a4 4 0 1 0 4-4M13 12v5h5\"/>",
    "small": "<g transform=\"translate(0 0) scale(.75)\"><path d=\"m9 3-.5 2-2 1-2-.5-2 3L4 10v3l-1.5 1.5 2 3 2-.5 2 1 .5 3h4l.5-3 2-1 2 .5 2-3L20 13v-3l1.5-1.5-2-3-2 .5-2-1L15 3Z\"/><circle cx=\"12\" cy=\"12\" r=\"3\"/></g><path d=\"M13 17a4 4 0 1 0 4-4M13 12v5h5\"/>",
    "label": "Reset settings"
  },
  "panels": {
    "master": "<rect x=\"3\" y=\"4\" width=\"18\" height=\"16\" rx=\"1\"/><path d=\"M8 4v16M16 4v16M16 12h5\"/>",
    "small": "<rect x=\"3\" y=\"4\" width=\"18\" height=\"16\" rx=\"1\"/><path d=\"M8 4v16M16 4v16M16 12h5\"/>",
    "label": "Panels"
  },
  "outliner": {
    "master": "<path d=\"M5 3v15h4m-4-8h4\"/><rect x=\"10\" y=\"7\" width=\"10\" height=\"5\" rx=\"1\"/><rect x=\"10\" y=\"16\" width=\"10\" height=\"5\" rx=\"1\"/><circle cx=\"5\" cy=\"3\" r=\"1\" fill=\"currentColor\" fill-opacity=\"1\"/>",
    "small": "<path d=\"M5 3v15h4m-4-8h4\"/><rect x=\"10\" y=\"7\" width=\"10\" height=\"5\" rx=\"1\"/><rect x=\"10\" y=\"16\" width=\"10\" height=\"5\" rx=\"1\"/><circle cx=\"5\" cy=\"3\" r=\"1\" fill=\"currentColor\" fill-opacity=\"1\"/>",
    "label": "Outliner"
  },
  "inspector": {
    "master": "<path d=\"M3 6h18M3 12h18M3 18h18\"/><rect x=\"7\" y=\"4\" width=\"3\" height=\"4\" rx=\"1\" fill=\"currentColor\" fill-opacity=\"1\"/><rect x=\"14\" y=\"10\" width=\"3\" height=\"4\" rx=\"1\" fill=\"currentColor\" fill-opacity=\"1\"/><rect x=\"6\" y=\"16\" width=\"3\" height=\"4\" rx=\"1\" fill=\"currentColor\" fill-opacity=\"1\"/>",
    "small": "<path d=\"M3 6h18M3 12h18M3 18h18\"/><rect x=\"7\" y=\"4\" width=\"3\" height=\"4\" rx=\"1\" fill=\"currentColor\" fill-opacity=\"1\"/><rect x=\"14\" y=\"10\" width=\"3\" height=\"4\" rx=\"1\" fill=\"currentColor\" fill-opacity=\"1\"/><rect x=\"6\" y=\"16\" width=\"3\" height=\"4\" rx=\"1\" fill=\"currentColor\" fill-opacity=\"1\"/>",
    "label": "Inspector"
  },
  "panel-hide": {
    "master": "<rect x=\"3\" y=\"4\" width=\"18\" height=\"16\" rx=\"1\"/><path d=\"M15 4v16m-5-12-4 4 4 4\"/>",
    "small": "<rect x=\"3\" y=\"4\" width=\"18\" height=\"16\" rx=\"1\"/><path d=\"M15 4v16m-5-12-4 4 4 4\"/>",
    "label": "Hide panel"
  },
  "panel-show": {
    "master": "<rect x=\"3\" y=\"4\" width=\"18\" height=\"16\" rx=\"1\"/><path d=\"M8 4v16m5-12 4 4-4 4\"/>",
    "small": "<rect x=\"3\" y=\"4\" width=\"18\" height=\"16\" rx=\"1\"/><path d=\"M8 4v16m5-12 4 4-4 4\"/>",
    "label": "Show panel"
  },
  "workspace-reset": {
    "master": "<path d=\"M3 14V4h18v8M8 4v8\"/><path d=\"M13 17a4 4 0 1 0 4-4M13 12v5h5M3 20h6\"/>",
    "small": "<path d=\"M3 14V4h18v8M8 4v8\"/><path d=\"M13 17a4 4 0 1 0 4-4M13 12v5h5M3 20h6\"/>",
    "label": "Reset workspace"
  },
  "search": {
    "master": "<circle cx=\"10\" cy=\"10\" r=\"6.5\"/><path d=\"m15 15 6 6\"/>",
    "small": "<circle cx=\"10\" cy=\"10\" r=\"6.5\"/><path d=\"m15 15 6 6\"/>",
    "label": "Search commands"
  },
  "keyboard": {
    "master": "<rect x=\"2.5\" y=\"5\" width=\"19\" height=\"14\" rx=\"2\"/><path d=\"M6 9h1m4 0h1m4 0h1M6 13h1m4 0h1m4 0h1M7 16h10\"/>",
    "small": "<rect x=\"2.5\" y=\"5\" width=\"19\" height=\"14\" rx=\"2\"/><path d=\"M6 9h1m4 0h1m4 0h1M6 13h1m4 0h1m4 0h1M7 16h10\"/>",
    "label": "Hotkeys"
  },
  "marking-menu": {
    "master": "<circle cx=\"12\" cy=\"12\" r=\"3\"/><path d=\"M12 2v4m0 12v4M2 12h4m12 0h4M5 5l3 3m8 8 3 3M5 19l3-3m8-8 3-3\"/>",
    "small": "<circle cx=\"12\" cy=\"12\" r=\"3\"/><path d=\"M12 2v4m0 12v4M2 12h4m12 0h4M5 5l3 3m8 8 3 3M5 19l3-3m8-8 3-3\"/>",
    "label": "Marking menu"
  },
  "layout-edit": {
    "master": "<rect x=\"3\" y=\"3\" width=\"18\" height=\"18\" rx=\"1\"/><path d=\"M8 3v18M8 8h13M12 16l5-5 3 3-5 5-4 1Z\"/>",
    "small": "<rect x=\"3\" y=\"3\" width=\"18\" height=\"18\" rx=\"1\"/><path d=\"M8 3v18M8 8h13M12 16l5-5 3 3-5 5-4 1Z\"/>",
    "label": "Edit layout"
  },
  "interface-save": {
    "master": "<rect x=\"3\" y=\"3\" width=\"18\" height=\"9\" rx=\"1\"/><path d=\"M8 3v9M12 15v6m-3-3 3 3 3-3M3 18v3h3m12 0h3v-3\"/>",
    "small": "<rect x=\"3\" y=\"3\" width=\"18\" height=\"9\" rx=\"1\"/><path d=\"M8 3v9M12 15v6m-3-3 3 3 3-3M3 18v3h3m12 0h3v-3\"/>",
    "label": "Save interface"
  },
  "interface-open": {
    "master": "<rect x=\"3\" y=\"12\" width=\"18\" height=\"9\" rx=\"1\"/><path d=\"M8 12v9M12 3v6m-3-3 3 3 3-3\"/>",
    "small": "<rect x=\"3\" y=\"12\" width=\"18\" height=\"9\" rx=\"1\"/><path d=\"M8 12v9M12 3v6m-3-3 3 3 3-3\"/>",
    "label": "Load interface"
  },
  "palette": {
    "master": "<rect x=\"3\" y=\"4\" width=\"18\" height=\"16\" rx=\"2\"/><path d=\"M3 8h18\"/><rect x=\"6\" y=\"11\" width=\"4\" height=\"5\" rx=\"0\" fill=\"currentColor\" fill-opacity=\"0.3\"/><rect x=\"14\" y=\"11\" width=\"4\" height=\"5\" rx=\"0\" fill=\"currentColor\" fill-opacity=\"0.3\"/>",
    "small": "<rect x=\"3\" y=\"4\" width=\"18\" height=\"16\" rx=\"2\"/><path d=\"M3 8h18\"/><rect x=\"6\" y=\"11\" width=\"4\" height=\"5\" rx=\"0\" fill=\"currentColor\" fill-opacity=\"0.3\"/><rect x=\"14\" y=\"11\" width=\"4\" height=\"5\" rx=\"0\" fill=\"currentColor\" fill-opacity=\"0.3\"/>",
    "label": "Palette"
  },
  "palette-editor": {
    "master": "<rect x=\"3\" y=\"3\" width=\"18\" height=\"18\" rx=\"1\"/><path d=\"M8 3v18M11 8h7M11 12h5M11 16h3\"/><circle cx=\"5.5\" cy=\"8\" r=\"0.5\" fill=\"currentColor\" fill-opacity=\"1\"/><circle cx=\"5.5\" cy=\"12\" r=\"0.5\" fill=\"currentColor\" fill-opacity=\"1\"/><circle cx=\"5.5\" cy=\"16\" r=\"0.5\" fill=\"currentColor\" fill-opacity=\"1\"/>",
    "small": "<rect x=\"3\" y=\"3\" width=\"18\" height=\"18\" rx=\"1\"/><path d=\"M8 3v18M11 8h7M11 12h5M11 16h3\"/><circle cx=\"5.5\" cy=\"8\" r=\"0.5\" fill=\"currentColor\" fill-opacity=\"1\"/><circle cx=\"5.5\" cy=\"12\" r=\"0.5\" fill=\"currentColor\" fill-opacity=\"1\"/><circle cx=\"5.5\" cy=\"16\" r=\"0.5\" fill=\"currentColor\" fill-opacity=\"1\"/>",
    "label": "Palette editor"
  },
  "focus-mode": {
    "master": "<path d=\"M3 8V3h5m8 0h5v5m0 8v5h-5M8 21H3v-5\"/><path d=\"M8 3v5H3m13-5v5h5M3 16h5v5m8 0v-5h5\" opacity=\"0.4\"/>",
    "small": "<path d=\"M3 8V3h5m8 0h5v5m0 8v5h-5M8 21H3v-5\"/><path d=\"M8 3v5H3m13-5v5h5M3 16h5v5m8 0v-5h5\" opacity=\"0.4\"/>",
    "label": "Focus mode"
  },
  "help": {
    "master": "<circle cx=\"12\" cy=\"12\" r=\"9\"/><path d=\"M9 8a3 3 0 1 1 4 3c-1 .5-1 1.5-1 2\"/><circle cx=\"12\" cy=\"17\" r=\"0.7\" fill=\"currentColor\" fill-opacity=\"1\"/>",
    "small": "<circle cx=\"12\" cy=\"12\" r=\"9\"/><path d=\"M9 8a3 3 0 1 1 4 3c-1 .5-1 1.5-1 2\"/><circle cx=\"12\" cy=\"17\" r=\"0.7\" fill=\"currentColor\" fill-opacity=\"1\"/>",
    "label": "Help"
  },
  "material-white": {
    "master": "<circle cx=\"12\" cy=\"12\" r=\"9\" fill=\"currentColor\" fill-opacity=\"0.08\"/><path d=\"M7 17q5 4 10 0\" opacity=\"0.45\"/>",
    "small": "<circle cx=\"12\" cy=\"12\" r=\"9\" fill=\"currentColor\" fill-opacity=\"0.08\"/><path d=\"M7 17q5 4 10 0\" opacity=\"0.45\"/>",
    "label": "White"
  },
  "material-chrome": {
    "master": "<circle cx=\"12\" cy=\"12\" r=\"9\"/><path d=\"M6 6q11-1 0 12M18 6q-11 1 0 12\" fill=\"currentColor\" fill-opacity=\"0.3\"/>",
    "small": "<circle cx=\"12\" cy=\"12\" r=\"9\"/><path d=\"M6 6q11-1 0 12M18 6q-11 1 0 12\" fill=\"currentColor\" fill-opacity=\"0.3\"/>",
    "label": "Studio silver"
  },
  "material-gold": {
    "master": "<circle cx=\"12\" cy=\"12\" r=\"9\"/><path d=\"M5 11q7-8 14 0M6 16q6 3 12-1\" opacity=\"0.55\"/><g data-detail=\"true\"><path d=\"M8 7h8\" opacity=\"0.4\"/></g>",
    "small": "<circle cx=\"12\" cy=\"12\" r=\"9\"/><path d=\"M5 11q7-8 14 0M6 16q6 3 12-1\" opacity=\"0.55\"/>",
    "label": "Satin gold"
  },
  "material-red-clay": {
    "master": "<circle cx=\"12\" cy=\"12\" r=\"9\"/><path d=\"M5 15q7 4 14 0M8 8h.1m7 1h.1m-5 3h.1\" opacity=\"0.65\"/>",
    "small": "<circle cx=\"12\" cy=\"12\" r=\"9\"/><path d=\"M5 15q7 4 14 0M8 8h.1m7 1h.1m-5 3h.1\" opacity=\"0.65\"/>",
    "label": "Red clay"
  },
  "material-green-clay": {
    "master": "<circle cx=\"12\" cy=\"12\" r=\"9\"/><path d=\"M5 15q7 4 14 0M7 7l2 1m3-2 3 2m-6 3 3 1\" opacity=\"0.65\"/>",
    "small": "<circle cx=\"12\" cy=\"12\" r=\"9\"/><path d=\"M5 15q7 4 14 0M7 7l2 1m3-2 3 2m-6 3 3 1\" opacity=\"0.65\"/>",
    "label": "Green clay"
  },
  "material-normals": {
    "master": "<circle cx=\"12\" cy=\"12\" r=\"9\"/><path d=\"M12 12V3m0 9 8 4m-8-4-8 4\"/><path d=\"M12 3a9 9 0 0 1 8 13l-8-4Z\" fill=\"currentColor\" fill-opacity=\"0.25\"/>",
    "small": "<circle cx=\"12\" cy=\"12\" r=\"9\"/><path d=\"M12 12V3m0 9 8 4m-8-4-8 4\"/><path d=\"M12 3a9 9 0 0 1 8 13l-8-4Z\" fill=\"currentColor\" fill-opacity=\"0.25\"/>",
    "label": "Normals"
  },
  "material-silhouette": {
    "master": "<circle cx=\"12\" cy=\"12\" r=\"9\" fill=\"currentColor\" fill-opacity=\"0.85\"/>",
    "small": "<circle cx=\"12\" cy=\"12\" r=\"9\" fill=\"currentColor\" fill-opacity=\"0.85\"/>",
    "label": "Silhouette"
  },
  "close": {
    "master": "<path d=\"M5 5l14 14M19 5 5 19\"/>",
    "small": "<path d=\"M5 5l14 14M19 5 5 19\"/>",
    "label": "Close / cancel"
  },
  "confirm": {
    "master": "<path d=\"m4 12 5 5L20 6\"/>",
    "small": "<path d=\"m4 12 5 5L20 6\"/>",
    "label": "Apply / finish"
  },
  "add": {
    "master": "<path d=\"M12 4v16M4 12h16\"/>",
    "small": "<path d=\"M12 4v16M4 12h16\"/>",
    "label": "Add item"
  },
  "remove": {
    "master": "<path d=\"M4 12h16\"/>",
    "small": "<path d=\"M4 12h16\"/>",
    "label": "Remove item"
  },
  "up": {
    "master": "<path d=\"M12 20V4m-6 6 6-6 6 6\"/>",
    "small": "<path d=\"M12 20V4m-6 6 6-6 6 6\"/>",
    "label": "Move earlier"
  },
  "down": {
    "master": "<path d=\"M12 4v16m-6-6 6 6 6-6\"/>",
    "small": "<path d=\"M12 4v16m-6-6 6 6 6-6\"/>",
    "label": "Move later"
  },
  "chevron-left": {
    "master": "<path d=\"m15 5-7 7 7 7\"/>",
    "small": "<path d=\"m15 5-7 7 7 7\"/>",
    "label": "Reveal left"
  },
  "chevron-right": {
    "master": "<path d=\"m9 5 7 7-7 7\"/>",
    "small": "<path d=\"m9 5 7 7-7 7\"/>",
    "label": "Reveal right"
  },
  "chevron-up": {
    "master": "<path d=\"m5 15 7-7 7 7\"/>",
    "small": "<path d=\"m5 15 7-7 7 7\"/>",
    "label": "Reveal above"
  },
  "chevron-down": {
    "master": "<path d=\"m5 9 7 7 7-7\"/>",
    "small": "<path d=\"m5 9 7 7 7-7\"/>",
    "label": "Reveal below"
  },
  "pin": {
    "master": "<path d=\"M8 3h8l-1 6 4 4v2H5v-2l4-4ZM12 15v6\"/>",
    "small": "<path d=\"M8 3h8l-1 6 4 4v2H5v-2l4-4ZM12 15v6\"/>",
    "label": "Pin"
  },
  "unpin": {
    "master": "<path d=\"M8 3h8l-1 6 4 4v2h-5M5 13v2h4M12 18v3M3 3l18 18\"/>",
    "small": "<path d=\"M8 3h8l-1 6 4 4v2h-5M5 13v2h4M12 18v3M3 3l18 18\"/>",
    "label": "Unpin"
  },
  "dock": {
    "master": "<rect x=\"3\" y=\"3\" width=\"18\" height=\"18\" rx=\"1\"/><path d=\"M3 15h18M12 6v6m-3-3 3 3 3-3\"/>",
    "small": "<rect x=\"3\" y=\"3\" width=\"18\" height=\"18\" rx=\"1\"/><path d=\"M3 15h18M12 6v6m-3-3 3 3 3-3\"/>",
    "label": "Dock palette"
  },
  "float": {
    "master": "<path d=\"M10 3H3v18h18v-7M13 3h8v8M10 14 21 3\"/>",
    "small": "<path d=\"M10 3H3v18h18v-7M13 3h8v8M10 14 21 3\"/>",
    "label": "Float palette"
  },
  "more": {
    "master": "<circle cx=\"5\" cy=\"12\" r=\"1.5\" fill=\"currentColor\" fill-opacity=\"1\"/><circle cx=\"12\" cy=\"12\" r=\"1.5\" fill=\"currentColor\" fill-opacity=\"1\"/><circle cx=\"19\" cy=\"12\" r=\"1.5\" fill=\"currentColor\" fill-opacity=\"1\"/>",
    "small": "<circle cx=\"5\" cy=\"12\" r=\"1.5\" fill=\"currentColor\" fill-opacity=\"1\"/><circle cx=\"12\" cy=\"12\" r=\"1.5\" fill=\"currentColor\" fill-opacity=\"1\"/><circle cx=\"19\" cy=\"12\" r=\"1.5\" fill=\"currentColor\" fill-opacity=\"1\"/>",
    "label": "More tools"
  },
  "pick-source": {
    "master": "<rect x=\"3\" y=\"3\" width=\"12\" height=\"12\" rx=\"1\"/><path d=\"M10 10 20 16 16 17 14 20Z\" fill=\"currentColor\" fill-opacity=\"0.2\"/>",
    "small": "<rect x=\"3\" y=\"3\" width=\"12\" height=\"12\" rx=\"1\"/><path d=\"M10 10 20 16 16 17 14 20Z\" fill=\"currentColor\" fill-opacity=\"0.2\"/>",
    "label": "Pick source"
  },
  "unlink": {
    "master": "<path d=\"M9 5 7 3a3 3 0 0 0-4 4l4 4m8 8 2 2a3 3 0 0 0 4-4l-4-4M3 21 21 3\"/>",
    "small": "<path d=\"M9 5 7 3a3 3 0 0 0-4 4l4 4m8 8 2 2a3 3 0 0 0 4-4l-4-4M3 21 21 3\"/>",
    "label": "Clear linked source"
  },
  "warning": {
    "master": "<path d=\"M12 3 22 21H2Z\"/><path d=\"M12 9v5\"/><circle cx=\"12\" cy=\"18\" r=\"0.6\" fill=\"currentColor\" fill-opacity=\"1\"/>",
    "small": "<path d=\"M12 3 22 21H2Z\"/><path d=\"M12 9v5\"/><circle cx=\"12\" cy=\"18\" r=\"0.6\" fill=\"currentColor\" fill-opacity=\"1\"/>",
    "label": "Warning"
  },
  "lock": {
    "master": "<rect x=\"5\" y=\"10\" width=\"14\" height=\"11\" rx=\"1\"/><path d=\"M8 10V7a4 4 0 0 1 8 0v3\"/><circle cx=\"12\" cy=\"15\" r=\"1.2\" fill=\"currentColor\" fill-opacity=\"1\"/>",
    "small": "<rect x=\"5\" y=\"10\" width=\"14\" height=\"11\" rx=\"1\"/><path d=\"M8 10V7a4 4 0 0 1 8 0v3\"/><circle cx=\"12\" cy=\"15\" r=\"1.2\" fill=\"currentColor\" fill-opacity=\"1\"/>",
    "label": "Lock setup"
  },
  "unlock": {
    "master": "<rect x=\"5\" y=\"10\" width=\"14\" height=\"11\" rx=\"1\"/><path d=\"M8 10V7a4 4 0 0 1 8 0\"/><circle cx=\"12\" cy=\"15\" r=\"1.2\" fill=\"currentColor\" fill-opacity=\"1\"/>",
    "small": "<rect x=\"5\" y=\"10\" width=\"14\" height=\"11\" rx=\"1\"/><path d=\"M8 10V7a4 4 0 0 1 8 0\"/><circle cx=\"12\" cy=\"15\" r=\"1.2\" fill=\"currentColor\" fill-opacity=\"1\"/>",
    "label": "Unlock setup"
  },
  "generic-command": {
    "master": "<rect x=\"4\" y=\"4\" width=\"16\" height=\"16\" rx=\"2\"/><path d=\"m8 8 4 4-4 4M14 16h3\"/>",
    "small": "<rect x=\"4\" y=\"4\" width=\"16\" height=\"16\" rx=\"2\"/><path d=\"m8 8 4 4-4 4M14 16h3\"/>",
    "label": "Unknown command"
  },
  "bend": {
    "master": "<path d=\"M4 21V12A9 9 0 0 1 13 3h8v6h-8a3 3 0 0 0-3 3v9Z\" fill=\"currentColor\" fill-opacity=\"0.15\"/><g data-detail=\"true\"><path d=\"M4 16h6M13 3v6\"/></g>",
    "small": "<path d=\"M4 21V12A9 9 0 0 1 13 3h8v6h-8a3 3 0 0 0-3 3v9Z\" fill=\"currentColor\" fill-opacity=\"0.15\"/>",
    "label": "Bend"
  },
  "twist": {
    "master": "<path d=\"M6 3h12M6 21h12M6 3c0 8 12 10 12 18M18 3c0 8-12 10-12 18M6 8l12 8M6 16l12-8\" fill=\"currentColor\" fill-opacity=\"0.1\"/>",
    "small": "<path d=\"M6 3h12M6 21h12M6 3c0 8 12 10 12 18M18 3c0 8-12 10-12 18M6 8l12 8M6 16l12-8\" fill=\"currentColor\" fill-opacity=\"0.1\"/>",
    "label": "Twist"
  },
  "taper": {
    "master": "<path d=\"M8 3h8l5 18H3Z\" fill=\"currentColor\" fill-opacity=\"0.15\"/><g data-detail=\"true\"><path d=\"M6 12h12\"/></g>",
    "small": "<path d=\"M8 3h8l5 18H3Z\" fill=\"currentColor\" fill-opacity=\"0.15\"/>",
    "label": "Taper"
  },
  "spherify": {
    "master": "<path d=\"M4 7V3h4m8 0h4v4m0 10v4h-4M8 21H4v-4\" opacity=\"0.4\"/><circle cx=\"12\" cy=\"12\" r=\"7\" fill=\"currentColor\" fill-opacity=\"0.14\"/>",
    "small": "<path d=\"M4 7V3h4m8 0h4v4m0 10v4h-4M8 21H4v-4\" opacity=\"0.4\"/><circle cx=\"12\" cy=\"12\" r=\"7\" fill=\"currentColor\" fill-opacity=\"0.14\"/>",
    "label": "Spherify"
  },
  "shear": {
    "master": "<path d=\"M9 4h12l-6 16H3Z\" fill=\"currentColor\" fill-opacity=\"0.16\"/><g data-detail=\"true\"><path d=\"M6 12h12\"/></g>",
    "small": "<path d=\"M9 4h12l-6 16H3Z\" fill=\"currentColor\" fill-opacity=\"0.16\"/>",
    "label": "Shear"
  },
  "stretch": {
    "master": "<path d=\"M8 6q4 3 8 0v12q-4-3-8 0ZM12 2v4m-2-2 2-2 2 2M12 18v4m-2-2 2 2 2-2\" fill=\"currentColor\" fill-opacity=\"0.1\"/>",
    "small": "<path d=\"M8 6q4 3 8 0v12q-4-3-8 0ZM12 2v4m-2-2 2-2 2 2M12 18v4m-2-2 2 2 2-2\" fill=\"currentColor\" fill-opacity=\"0.1\"/>",
    "label": "Stretch"
  },
  "inflate": {
    "master": "<path d=\"M8 5c-6 0-6 14 0 14h8c6 0 6-14 0-14Z\" fill=\"currentColor\" fill-opacity=\"0.15\"/><path d=\"M7 12H2m2-2-2 2 2 2M17 12h5m-2-2 2 2-2 2\"/>",
    "small": "<path d=\"M8 5c-6 0-6 14 0 14h8c6 0 6-14 0-14Z\" fill=\"currentColor\" fill-opacity=\"0.15\"/><path d=\"M7 12H2m2-2-2 2 2 2M17 12h5m-2-2 2 2-2 2\"/>",
    "label": "Inflate"
  },
  "along-curve": {
    "master": "<path d=\"M3 21C3 10 14 18 14 8V3h6v5c0 16-11 5-11 13Z\" fill=\"currentColor\" fill-opacity=\"0.12\"/><g data-detail=\"true\"><path d=\"M14 8h6M7 14l2 6\"/></g>",
    "small": "<path d=\"M3 21C3 10 14 18 14 8V3h6v5c0 16-11 5-11 13Z\" fill=\"currentColor\" fill-opacity=\"0.12\"/>",
    "label": "Deform along curve"
  },
  "field-curve": {
    "master": "<path d=\"M3 21V3m0 18h18M4 19c9 0 7-14 16-14\"/><circle cx=\"4\" cy=\"19\" r=\"1.5\" fill=\"currentColor\" fill-opacity=\"1\"/><circle cx=\"20\" cy=\"5\" r=\"1.5\" fill=\"currentColor\" fill-opacity=\"1\"/>",
    "small": "<path d=\"M3 21V3m0 18h18M4 19c9 0 7-14 16-14\"/><circle cx=\"4\" cy=\"19\" r=\"1.5\" fill=\"currentColor\" fill-opacity=\"1\"/><circle cx=\"20\" cy=\"5\" r=\"1.5\" fill=\"currentColor\" fill-opacity=\"1\"/>",
    "label": "Field profile"
  },
  "reveal-lattice": {
    "master": "<path d=\"M3 3h18v18H3M9 3v18m6-18v18M3 9h18M3 15h18\" opacity=\"0.4\"/><path d=\"M12 8c-4 0-7 4-7 4s3 4 7 4 7-4 7-4-3-4-7-4Z\"/><circle cx=\"12\" cy=\"12\" r=\"1.5\" fill=\"currentColor\" fill-opacity=\"1\"/>",
    "small": "<path d=\"M3 3h18v18H3M9 3v18m6-18v18M3 9h18M3 15h18\" opacity=\"0.4\"/><path d=\"M12 8c-4 0-7 4-7 4s3 4 7 4 7-4 7-4-3-4-7-4Z\"/><circle cx=\"12\" cy=\"12\" r=\"1.5\" fill=\"currentColor\" fill-opacity=\"1\"/>",
    "label": "Reveal lattice"
  },
  "constrain-length": {
    "master": "<path d=\"M3 5v14m18-14v14M3 12h18m-5-3v6m-8-6v6\"/><g data-detail=\"true\"><path d=\"M6 6q6-5 12 0\" opacity=\"0.4\"/></g>",
    "small": "<path d=\"M3 5v14m18-14v14M3 12h18m-5-3v6m-8-6v6\"/>",
    "label": "Constrain length"
  }
};
export const COMMAND_ICONS: Readonly<Record<string, string>> = {
  "tool-select": "select",
  "tool-move": "move",
  "tool-scale": "scale",
  "tool-rotate": "rotate",
  "add-suzanne": "suzanne",
  "add-null": "locator",
  "add-lattice": "lattice",
  "add-symmetry": "symmetry",
  "add-radial": "radial",
  "add-instance": "instance",
  "add-scatter": "scatter",
  "add-field": "field",
  "add-curve": "bezier",
  "add-circle": "circle",
  "wireframe": "wireframe",
  "lens": "perspective",
  "ao": "ao",
  "grid": "grid",
  "hud": "stats",
  "set-workplane": "workplane",
  "reset-workplane": "workplane-reset",
  "drop-to-floor": "drop",
  "edit-pivot": "pivot",
  "center-pivot": "pivot-center",
  "snap-grid": "snap-grid",
  "snap-point": "snap-point",
  "snap-surface": "snap-surface",
  "snap-align": "snap-normal",
  "hide-selection": "hide",
  "show-selection": "show",
  "isolate-selection": "isolate",
  "show-all": "show-all",
  "screen-cut": "line-cut",
  "sdf-union": "union",
  "sdf-subtract": "subtract",
  "sdf-intersect": "intersect",
  "sdf-slice": "split",
  "sdf-resolution-up": "resolution-up",
  "sdf-resolution-down": "resolution-down",
  "import-stl": "import",
  "repair-mesh": "repair",
  "convert-volume": "convert-sdf",
  "export-stl": "export",
  "save-project": "save",
  "open-project": "open",
  "restore-project-recovery": "recovery",
  "reset-view": "frame-all",
  "analysis-toggle": "draft-analysis",
  "analysis-reverse": "reverse",
  "reset-settings": "settings-reset",
  "create-menu": "create",
  "project-menu": "file",
  "view-menu": "perspective",
  "panels-menu": "panels",
  "add-sdf-sphere": "sphere",
  "add-sdf-cube": "cube",
  "add-sdf-cone": "cone",
  "add-sdf-cylinder": "cylinder",
  "add-sdf-torus": "torus",
  "add-sdf-polygon": "polygon",
  "material-white": "material-white",
  "material-chrome": "material-chrome",
  "material-gold": "material-gold",
  "material-redClay": "material-red-clay",
  "material-greenClay": "material-green-clay",
  "material-normals": "material-normals",
  "material-silhouette": "material-silhouette",
  "view-front": "view-front",
  "view-back": "view-back",
  "view-left": "view-left",
  "view-right": "view-right",
  "view-top": "view-top",
  "view-bottom": "view-bottom",
  "align-x-min": "align-x-min",
  "align-x-center": "align-x-center",
  "align-x-max": "align-x-max",
  "align-y-min": "align-y-min",
  "align-y-center": "align-y-center",
  "align-y-max": "align-y-max",
  "align-z-min": "align-z-min",
  "align-z-center": "align-z-center",
  "align-z-max": "align-z-max",
  "undo": "undo",
  "redo": "redo",
  "select-all": "select-all",
  "deselect-all": "deselect",
  "rename-selection": "rename",
  "frame-selection": "frame",
  "frame-all": "frame-all",
  "copy-selection": "copy",
  "paste": "paste",
  "delete-selection": "delete",
  "emboss": "emboss",
  "mesh-master": "mesh-master",
  "hollower": "hollower",
  "contour": "contour",
  "parent-selection": "parent",
  "unparent-selection": "unparent",
  "group-selection": "group",
  "ungroup-selection": "ungroup",
  "shell-selection": "shell",
  "bake-sdf": "bake",
  "add-panel-cut": "panel-cut",
  "make-panels": "make-panels",
  "reset-workspace": "workspace-reset",
  "show-outliner": "outliner",
  "hide-outliner": "panel-hide",
  "show-inspector": "inspector",
  "hide-inspector": "panel-hide",
  "show-settings": "settings",
  "hide-settings": "panel-hide",
  "command-search": "search",
  "cheatsheet": "keyboard",
  "marking-menu": "marking-menu"
};
export const CONTEXT_ICONS: Readonly<Record<string, string>> = {
  "context.selection-click": "select",
  "context.selection-marquee": "marquee",
  "context.selection-lasso": "lasso",
  "context.selection-paint": "paint-select",
  "context.pick-source": "pick-source",
  "context.clear-source": "unlink",
  "context.shell": "shell",
  "context.panel": "panel-cut",
  "context.joint-keys": "joint-keys",
  "context.joint-butt": "joint-butt",
  "context.bake-mesh-master": "bake",
  "context.export-mesh-master": "export",
  "context.wire-mesh-master": "wireframe",
  "context.bake-hollower": "bake",
  "context.shell-hollower": "shell",
  "context.export-hollower": "export",
  "context.section-hollower": "section",
  "context.thickness-hollower": "thickness",
  "context.cookie-cutter": "cookie-cutter",
  "context.contour-create": "confirm",
  "context.relief-create": "confirm",
  "context.deboss": "deboss",
  "context.mirror-relief": "symmetry",
  "context.proportional": "proportional",
  "context.apply-channels": "confirm",
  "context.finish-tool": "confirm",
  "context.cancel-tool": "close",
  "context.edit-menu": "marking-menu",
  "context.edit-keys": "keyboard",
  "context.save-interface": "interface-save",
  "context.load-interface": "interface-open",
  "context.restore-interface": "workspace-reset",
  "context.layout-edit": "layout-edit",
  "context.align-objects": "align-x-center",
  "context.category-up": "up",
  "context.category-down": "down",
  "context.category-remove": "remove",
  "context.category-add": "add",
  "context.item-up": "up",
  "context.item-down": "down",
  "context.item-remove": "remove",
  "context.item-add": "add",
  "context.menu-default": "recovery",
  "context.keys-default": "recovery",
  "context.layout-pin": "pin",
  "context.layout-done": "confirm",
  "context.close-panel": "close",
  "context.overhang": "overhang",
  "context.draft": "draft-analysis"
};
export const LEGACY_ALIASES: Readonly<Record<string, string>> = {
  "lineCut": "line-cut",
  "frameAll": "frame-all",
  "front": "view-front",
  "top": "view-top",
  "right": "view-right",
  "lens": "perspective",
  "selectAll": "select-all",
  "toSDF": "convert-sdf",
  "meshMaster": "mesh-master",
  "hollow": "hollower",
  "null": "locator",
  "centerPivot": "pivot-center",
  "edit": "rename",
  "view": "show",
  "make": "create",
  "material": "material-white",
  "sphere": "sphere",
  "cube": "cube",
  "cylinder": "cylinder",
  "cone": "cone",
  "torus": "torus",
  "polygon": "polygon",
  "union": "union",
  "subtract": "subtract",
  "intersect": "intersect",
  "split": "split",
  "select": "select",
  "move": "move",
  "scale": "scale",
  "rotate": "rotate",
  "pivot": "pivot",
  "lattice": "lattice",
  "field": "field",
  "bezier": "bezier",
  "circle": "circle",
  "symmetry": "symmetry",
  "radial": "radial",
  "scatter": "scatter",
  "copy": "copy",
  "paste": "paste",
  "instance": "instance",
  "delete": "delete",
  "parent": "parent",
  "unparent": "unparent",
  "drop": "drop",
  "frame": "frame",
  "wireframe": "wireframe",
  "deselect": "deselect",
  "hide": "hide",
  "isolate": "isolate",
  "show": "show",
  "contour": "contour",
  "emboss": "emboss",
  "repair": "repair",
  "suzanne": "suzanne",
  "undo": "undo",
  "redo": "redo",
  "search": "search",
  "export": "export",
  "open": "open",
  "save": "save",
  "grid": "grid",
  "settings": "settings"
};
export function escapeAttribute(value: string): string {
  return value.replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
}
export function resolveIcon(name: string): string | undefined {
  if (Object.hasOwn(GLYPHS, name)) return name;
  return Object.hasOwn(LEGACY_ALIASES, name) ? LEGACY_ALIASES[name] : undefined;
}
export function iconBody(name: string, size = 24): string {
  const glyph = GLYPHS[resolveIcon(name) ?? 'generic-command'];
  const small = size <= 18;
  return `<g fill="none" stroke="currentColor" stroke-width="${small ? 1.875 : 1.5}" stroke-linecap="round" stroke-linejoin="round">${small ? glyph.small : glyph.master}</g>`;
}
export interface IconOptions { size?: number; label?: string; decorative?: boolean; }
/** Prefer decorative icons inside buttons with their own accessible labels. */
export function renderIcon(name: string, options: IconOptions = {}): string {
  const size = options.size ?? 20;
  if (!Number.isFinite(size) || size < 12 || size > 256) throw new RangeError('Icon size must be 12–256');
  const key = resolveIcon(name) ?? 'generic-command';
  const a11y = options.decorative === false
    ? `role="img" aria-label="${escapeAttribute(options.label ?? GLYPHS[key].label)}"`
    : 'aria-hidden="true"';
  return `<svg xmlns="http://www.w3.org/2000/svg" class="sj-icon" width="${size}" height="${size}" viewBox="0 0 24 24" focusable="false" ${a11y}>${iconBody(key,size)}</svg>`;
}
export function missingCommandIcons(ids: Iterable<string>): string[] {
  return Array.from(ids).filter(id => !Object.hasOwn(COMMAND_ICONS,id));
}
