# In an editor

> `kubic acp`: Kubic as the agent of an editor, over the
> [Agent Client Protocol](https://agentclientprotocol.com).

An editor that speaks the protocol starts `kubic acp` itself and talks to it
over standard input and output. You write prompts in the editor, and Kubic's
answers, tool calls, changes and approval questions show up there. The agent is
the same one as in `kubic tui`: same models, tools, approvals, journal and
sessions, and no isolation.

```sh
kubic acp
kubic acp --model anthropic/claude-sonnet-4-5
```

| Flag | What it does |
| --- | --- |
| `--model <provider/id>` | The model of every session it opens |
| `--thinking <level>` | The thinking level of every session it opens |
| `--role <name>` | Run the sessions as this role |
| `--skill <path>`, `--no-skills` | Load a skill folder or file; load no skills at all |
| `--tools <names>`, `--no-tools` | Only these tools; no tools |
| `--dangerously-skip-approvals` | Run without approval questions |

## Projects

One process serves every project the editor opens. Each session loads the
config, trust, skills, roles and journal of its own folder; the folder the
process was started in is not used. When a project is not trusted or its config
is refused, the editor shows the reason (for an untrusted project: run
[`kubic trust`](trust.md) in it), and the other sessions go on.

## Earlier sessions

The editor lists the sessions of a folder, most recently used first, and can
open one again with its whole conversation, prompts, changes and answers
included. They are the same sessions as in the terminal: one you started in the
editor is in [`/resume`](tui.md) of `kubic tui`, and the other way round. A
session is open in one place at a time, so close it in one before you open it in
the other. It always opens in the folder it was started in.

## Approvals

A risky call asks in the editor, with the change or the command in the
question. The buttons say how long each answer lasts:

| Button | What it does |
|---|---|
| Allow once | Runs this call |
| Allow this command (or call) for this session | Runs it, and the same one again, without asking |
| Allow all edits in this turn | Shown for file changes; the next prompt asks again |
| Deny this command (or call) for this session | Refuses it, and the same one again |

Dismissing a question refuses that one call and remembers nothing. A question
nobody answers is denied after 10 minutes; `[approvals] maxPendingMs` sets
another time (see [configuration](configuration.md)).

## What it does not do

- **Unsaved changes.** Kubic reads and writes the files on disk. Save a file
  before you ask about it.
- **MCP servers of the editor.** Kubic accepts them, does not start them, and
  says so in the chat. It uses the ones in its own config.
- **Several folders in one session.** One session works in one folder.

Everything Kubic logs goes to standard error, which editors keep as the agent's
log. The process ends when the editor closes the connection (exit 0) or on a
signal, and stops the commands it started.

## See also

- [The terminal UI](tui.md): the same agent in a terminal.
- [Approvals](approvals.md): which calls ask, and why.
