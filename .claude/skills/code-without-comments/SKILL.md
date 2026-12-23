---
name: code-without-comments
description: House rule for Personal Web Hub — write code with no comments; make the code explain itself through names, types and structure, and put the "why" in ADRs, READMEs and commit messages. Use this skill whenever you write, edit, generate, scaffold or review any code or config in this repository (TypeScript, React, NestJS, SQL migrations, Rust/Tauri, Kotlin, Dockerfiles, compose/YAML, shell, CI workflows, tests), even when the task does not mention comments, and when reviewing a diff that adds comments.
---

# Code without comments

Personal Web Hub code carries no comments. The owner wants code that reads on its own: a comment is a second copy of the truth that nobody tests, and it drifts from the code it describes. When something needs explaining, change the code until it doesn't, and record the reasoning that code cannot hold in documentation that is meant for it.

## What this covers

Every hand-written file in the repo: source, tests, SQL migrations, Rust and Kotlin, Dockerfiles, `compose.yaml` and other YAML, GitHub Actions workflows, shell scripts, config files, `.env.example`. This includes line comments, block comments, JSDoc/TSDoc, Rust `///` and `//!` doc comments, `#` comments in YAML and shell, `--` in SQL, and commented-out code.

Not covered: files that tools generate and nobody edits by hand (lockfiles, generated OpenAPI or type outputs, `LICENSE`), and Markdown documentation.

## Instead of a comment

- **Name it.** A comment explaining what a value or block means becomes a well-named constant, variable, function or type: `const LOCKOUT_WINDOW_MINUTES = 15` instead of `15 // lockout window`.
- **Extract it.** A comment heading a block of code becomes a function whose name says what the block does.
- **Type it.** Constraints described in prose become types, zod schemas, branded types or enums, so the compiler enforces what the comment only promised.
- **Test it.** An edge case that "needs a note" becomes a test whose name states the behaviour.
- **Document the why where it belongs.** Design reasons go in `documentation/adr/`; how to run or configure something goes in the package's `README.md`; the reason for a specific change goes in the commit message. For config files (compose, Traefik, workflows, `.env.example`), explain variables and choices in the nearby README.
- **Delete dead code.** Never leave code commented out; git keeps history. A placeholder for future work is either real, working configuration or absent.

## Allowed exceptions

Only text that a tool reads and acts on, with no prose beyond the short reason after `--` that a directive takes:

- shebang lines (`#!/usr/bin/env node`);
- compiler and linter directives: `// @ts-expect-error -- <reason>` (`@typescript-eslint/ban-ts-comment` in `strictTypeChecked` requires a description of 10 or more characters), `// eslint-disable-next-line <rule> -- <short reason>` and `/* eslint-disable <rule> -- <short reason> */` (always give the reason), `// @ts-check`, `// prettier-ignore`, `/// <reference types="..." />`, `#[allow(...)]` attributes in Rust;
- markers required by a tool's syntax, such as `# syntax=docker/dockerfile:1`.

Attributes and annotations are code, not comments, and stay (for example Rust's `#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]`).

Keep directives rare: a lint suppression is usually a sign the code should change instead.

## When editing existing code or scaffolding

Generators (Tauri, NestJS CLI, Vite templates) emit explanatory comments. Remove them from files you keep, and move anything genuinely useful into a README or ADR. When you touch a file that already has comments, remove those in the code you change.

## When reviewing

Treat a new comment in a diff as a finding: name the file and line, and suggest the rename, extraction, type or document that replaces it.
