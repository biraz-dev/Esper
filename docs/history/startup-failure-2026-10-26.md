# Renderer startup failure

Branch: a working branch. Local only.

## Reproduction and diagnosis

The parent's cloud browser reported WebGL disabled and a Three.js renderer
construction exception. This is not evidence of a geometry regression.
Locally, the actual Three.js constructor reproduces that exception with a canvas
whose `getContext('webgl2')` returns null. No browser security settings changed.

Construction precedes canvas insertion, scene/model creation, workers, editor
listeners and project recovery. The footer's previous `1 object` was static
template text, not a count of an initialized scene. Header controls appeared
enabled even though their handlers had not been installed.

## Retained fix

A constructor-only boundary reports an accessible viewport notice, disables form
controls, clears transform instructions and shows `Scene unavailable`. Technical
details stay in the console; the notice suggests a WebGL 2-capable browser and
reload. Initial template count is now `Scene loading…`; successful initialization
still supplies the real count. The successful renderer is returned unchanged.

No scene/recovery state is created or cleared by this boundary. There is no
automatic retry or second call to main: browser reload provides a fresh lifecycle.
The failed constructor's unattached canvas has no application owner; there is no
successfully constructed renderer to dispose. This deliberately does not claim
cleanup of later partial initialization failures or runtime context loss.

## Verification and limits

Three focused Node regressions cover the real constructor's unavailable-context
path, arbitrary constructor errors and unchanged successful factory results.
Independent read-only review reran all three and found no blocker.
Final aggregate checks: 521 Node tests and 30 Rust tests passed; production and
standalone builds (including TypeScript), native CPU volume tests, Rust formatting
and Clippy with warnings denied passed. Browser test syntax and diff checks passed.
The existing startup watchdog only replaces the initial loading text, so it
cannot overwrite this failure message.

An additional browser integration test injects context failure and checks the
actual main path, inactive controls, absent canvas and zero observed IndexedDB
opens, Storage.setItem calls and workers before its assertion. Syntax checked;
execution is unrun under the existing sandbox restriction. This is not evidence
of real-device rendering, accessibility announcements, browser recovery or
interactive modeling performance. No new launch or security workaround was used.

Runtime work on successful startup is one synchronous factory call and null
check; no new buffers, caches, storage writes or per-frame work. Failure-only UI
adds one paragraph and traverses existing controls. No performance claim.

Private version 6, GitHub branches, a pull request and public production remain unchanged.
