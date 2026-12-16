# A spent usage limit is remembered until its reset

Status: amends [ADR 0013](0013-gemini-runs-on-antigravity-cli-and-spent-limits-switch-provider.md): a provider with a recorded reset is skipped before any call, not tried and then switched.

When a provider fails with a confirmed usage limit that names its reset (Gemini's `Resets in 110h9m9s`), quill writes the absolute reset time to `~/.cache/quill/<provider>.reset`. Until then, a generation that would start with that provider goes straight to `FALLBACK_PROVIDER`, printing `<Provider> usage limit reached; switching to <Fallback> until <UTC>.`; with no usable fallback it fails at once, naming the reset time. Before this, every call paid a failed Gemini attempt of several seconds before switching (Liad, 2026-12-16, token efficiency spec C5).

## Consequences

- The record ends only by expiring or by deleting the file (`docs/troubleshooting.md`), since a skipped provider is never called and so can never succeed to clear it.
- A limit message without a reset time still switches once per run, as ADR 0013 says.
