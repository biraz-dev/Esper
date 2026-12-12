"""Assemble the offline editor with vectorized and portable Rust kernels."""
import base64
import json
from pathlib import Path
import subprocess
import os
import tempfile

root = Path(__file__).resolve().parent
geometry = (
    "surface-grab.js",
    "mesh-preview.js",
    "cage.js", "topology.js", "auto-bridge.js", "box-selection.js", "subdivision.js", "surface-cage.js",
    "surface-overlay.js", "control-cage-view.js", "project-file.js", "history-menu.js", "viewport.js", "orbit-render.js", "symmetry.js", "component-orientation.js", "component-gizmo.js", "proportional.js", "rotation-skin.js", "section-fit.js", "loop-slide.js", "inset-handle.js", "edge-slide.js", "stroke-extrude.js", "loop-cut-tool.js", "surface-export.js", "junction-blend.js", "relax.js", "inset-support.js",
)
html = (root / "template.html").read_text().replace("{{STYLE}}", (root / "styles.css").read_text())
html = html.replace("{{OPEN_HANDLE}}", (root / "examples" / "open-handle.esper").read_text())
html = html.replace("{{TWIN_HORNS}}", (root / "examples" / "twin-horns.esper").read_text())
for tag, extra in (("{{WASM}}", ["-C", "target-feature=+simd128"]), ("{{PORTABLE}}", [])):
    build = subprocess.run([
        "cargo", "rustc", "--locked", "--lib", "--release", "--features", "project",
        "--target", "wasm32-unknown-unknown", "--message-format=json-render-diagnostics",
        "--", "-C", "strip=symbols", *extra,
    ], cwd=root, check=True, stdout=subprocess.PIPE, text=True)
    artifacts = (json.loads(line) for line in build.stdout.splitlines())
    wasm, = (Path(file) for msg in artifacts if msg.get("reason") == "compiler-artifact"
             for file in msg["filenames"] if file.endswith(".wasm"))
    html = html.replace(tag, base64.b64encode(wasm.read_bytes()).decode())
html = html.replace("{{CAGE}}", "\n".join((root / name).read_text() for name in geometry))
html = html.replace("{{EDITOR}}", (root / "editor.js").read_text())
out = root / "index.html"
with tempfile.NamedTemporaryFile("w", dir=root, prefix=".preview-", delete=False) as staged:
    staged.write(html)
    path = Path(staged.name)
try:
    os.chmod(path, out.stat().st_mode & 0o777 if out.exists() else 0o644)
    path.replace(out)
finally:
    path.unlink(missing_ok=True)
