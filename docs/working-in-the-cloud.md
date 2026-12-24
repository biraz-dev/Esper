# Working on Esper in a cloud session

Sessions often run in a cloud container rather than on the user's machine. These are the quirks that have cost time before. `CLAUDE.md` covers the rest.

## What the container cannot do

- **It cannot open the live site.** The container's network blocks `biraz.dev` and `*.github.io`, so it cannot fetch pages from the live site. Check a deploy through the Actions run (`pages.yml`) instead, and ask the user to look on their machine.
- **There is no GPU.** Browser tests run in software WebGL (SwiftShader), which is far slower than the user's integrated graphics and draws a little differently. Use it to check correctness and for relative timings only. The user's Stats are the real numbers.
- **Disk is a fixed allowance.** If writes fail, delete build output, old test results and scratch copies before anything else.

## Running the app and the tests

- **The test server serves the site at `/esper/`** (lower case), from `dist/`: `ESPER_TEST_PORT=4490 node scripts/browser/server.mjs`, then open `http://127.0.0.1:4490/esper/`. A plain `/` gives "not found". Specs use `page.goto('./')`.
- **Use the pre-installed browser:** `PLAYWRIGHT_CHROMIUM_EXECUTABLE=/opt/pw-browsers/chromium`, and pass `--trace off`. Never install another Playwright browser. Scripts that `require('playwright')` must run from inside the repository, where it is installed.
- **The whole browser suite** is `npm run ci:browser`: three shards on ports 4611 to 4613, about an hour on 4 cores. Each shard writes `test-results/shard-N.log`; read those for progress.
- **One run at a time.** Give a separate test run its own `ESPER_TEST_PORT`. If a run is killed, stop its server too (`pkill -f scripts/browser/server.mjs`). A killed `( a; b; c )` shell group still runs its next command.
- **Never rebuild `dist` while tests read it**, and do not edit a spec while its suite runs.
- **Scratch specs** (`scripts/browser/zz-*.spec.mjs`) are ignored by git but still run in the suite, so delete them when done.
- A wait in the foreground (`sleep`) is blocked. Run long jobs in the background and wait for them to finish.

## CI and deploys

- **A documentation-only PR skips the test workflow** (`test.yml` ignores `docs/**` and `*.md`). It shows no checks and is mergeable at once.
- **The deploy skips the tests when the files match an already tested PR head.** A PR merged while its branch held `main` deploys in about two minutes. Anything else (a branch that was behind `main`, a push straight to `main`) runs the whole suite again first, which takes about 45 to 60 minutes.
- **Deploys queue, they never cancel** (`concurrency: pages`, `cancel-in-progress: false`). A deploy shown as "pending" is usually waiting behind another.
- **A push to a branch cancels that branch's runs in progress.**
- **Job logs cannot be read until the job ends**: fetching them returns "not found" while it runs.
- **Merging** with the GitHub tools needs the full 40-character head SHA.
- After a merge, restart the session's branch from `main` (`git fetch origin main && git checkout -B <branch> origin/main`, then push with `--force-with-lease`).

## Claude in GitHub, paid from the owner's API key

Two workflows use the `CLAUDE_CODE_OAUTH_TOKEN` repository secret: a token for the owner's Claude subscription, made with `claude setup-token` on their own computer (valid for a year), so the review and the coder count against the subscription's usage limits rather than API credit. When it expires, the owner makes a new one and replaces the secret.

- **`claude-review.yml`:** Fable 5.2 reviews every pull request that changes more than documentation, with comments on the changed lines. Its first step, "Check the API key", prints why the API refuses the key when it does (an invalid key, a key not scoped to a workspace, no credits): read that step's log before anything else.
- **When the review fails**, its step "Say why the review failed" prints the last thing Claude said (an API error, a limit), cut short; nothing else of the run is shown. The review can also be run by hand on any pull request, merged ones too: dispatch `claude-review.yml` on `main` with the pull request's number as `pr` (Actions, "Claude review", Run workflow). That tries it again without a push, which would start the pull request's tests again.
  - It failed this way on its first real run (a pull request-11-17): the key check passed, then the review stopped half a second after starting, before reading anything, and the log of that day could not say why.
  - Run by hand on a pull request (2026-11-18) it gave the reason: **"Credit balance is too low."** The key check's small call is accepted all the same, so "the key works" in that step does not mean there is credit for a review. The owner adds credit in the Claude Console (Billing, for the organisation the key belongs to); nothing in the repository changes.
  - The Console then showed credit, a monthly limit far off and the key in the right organisation, and a run by hand on a pull request (2026-11-18, 19:56 UTC) still ended the same way. Run here against a stand-in for the API, Claude Code gives exactly this message for the API's answer "400 invalid_request_error: Your credit balance is too low to access the Anthropic API", and its request differs from the key check's small call: API version 2023-06-01, a reply allowance of 128,000 tokens, streaming, thinking and a list of beta features. The workflow's last step, **"Find what the API refuses"**, runs after a failed review and tries each of those differences with the small question, printing the API's error and request ID for each one refused.
  - The owner bought credit on 2026-11-19, and a pull request's review failed the same way. Its last step gave the cause: the plain call, the older API version and the large streamed reply allowance are all accepted; **any call carrying the list of beta features Claude Code sends by default is refused with the "credit balance" message.** So it is not credit. The review step now sets `CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS`, which leaves three basic beta features (seen against a stand-in), and the last step tries each beta feature on its own to name the one refused.
  - **The cause, named** (hand run on a pull request-11-19 15:44 UTC): each beta feature tried alone, nine are accepted and `claude-code-20250219` is refused with the "credit balance" message. That is the marker of a Claude Code request, which Claude Code cannot leave out. So the key works for plain API calls and is refused for Claude Code; nothing in the workflow can change that. For Anthropic's support (the run's log has the request IDs), or use the subscription token below.
  - **Its model has a usage limit of its own.** On 24 December (pull request #14) the review ended before it began, with "You've hit your Fable limit · resets Dec 26, 8am (UTC)": both workflows name Fable 5.2, whatever model the session runs on. A fresh helper in the session read the change in its place; once the limit is over, the review can be run by hand.
- **Paying for the review from the subscription instead** (an option the owner may take when their own computer is set up): there, `claude setup-token` prints a token that lasts a year; it goes into the repository's Actions secrets as `CLAUDE_CODE_OAUTH_TOKEN` (never into a chat), and the action's input `anthropic_api_key` is replaced by `claude_code_oauth_token: ${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}`. Runs then count against the plan's usage, not API credits. (From the Claude Code documentation, GitHub Actions and Authentication pages, read 2026-11-18.)
- **`claude.yml`:** Fable 5.2 writes code when the owner asks in a comment that contains the at-sign followed by `claude`, on an issue or a pull request. It works on a branch and never merges.
- **Both stand down on a pull request that changes their own workflow file.** The action runs only when the file matches the one on `main`; the check shows green with a "workflow validation" warning in its log. They work again from the next pull request.
- **Comments posted from a cloud session appear as the owner's.** So never write that trigger phrase in a comment, a review or an issue unless the owner asked for the coder to be started: it would start it, and spend their credits.

## Other repositories

- `biraz-dev/biraz-dev.github.io` is the front page that owns `biraz.dev`. Change it only when asked, through a PR.
- Jig and The Arena are not Esper's. Do not add their builds or pages to this repository.
