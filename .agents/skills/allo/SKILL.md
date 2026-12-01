---
name: allo
description: Use the local Allo CLI when the user asks for Allo. For Jira via Allo, load allo-jira if available.
---

Use `allo discover` for operations and `allo describe operation <name>` for schemas. Call with `allo call <name> --input '<json>'`, pipe JSON on stdin, or use `--input-file <path>`. Check `ok` before reading `result`; on failure read `error.code` and `error.details`.

Allo defaults to the nearest `allo.json`. Use `--profile <name>` for a registered profile or `--profile <path>` for an explicit file (`./foo` forces a relative path). On `profile_not_found`, check `allo profile list` or use a known profile file. Register a profile you intend to reuse from other directories with `allo profile set <name> <path>`.
