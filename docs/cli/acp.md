# In an editor

> `kubic acp`: Kubic as the agent of an editor, over the
> [Agent Client Protocol](https://agentclientprotocol.com).

An editor that speaks the protocol starts `kubic acp` itself and talks to it
over standard input and output. You write prompts in the editor, and Kubic's
answers, tool calls, changes and approval questions show up there. The agent is
the same one as in `kubic tui`: same models, tools, approvals, journal and
sessions, and no isolation.

## Set it up in Zed

1. Install Kubic and give it a model once, in a terminal:

   ```sh
   npm install -g kubic
   kubic setup
   ```

2. In Zed, open the Agent Settings, go to **External Agents**, click `Add Agent`
   and choose `Add Custom Agent`. Zed opens your settings file. Make the entry
   this one:

   ```json
   {
     "agent_servers": {
       "Kubic": {
         "type": "custom",
         "command": "kubic",
         "args": ["acp"],
         "env": {}
       }
     }
   }
   ```

3. Open the agent panel and start a new Kubic thread.

If Zed does not find `kubic`, give its full path as `command`; `which kubic`
prints it. Any other editor that speaks the protocol works the same way: its
agent command is `kubic acp`.

**Keys.** An editor started from the dock or a menu may not have the variables
your shell exports. A key that `kubic setup` or
[`kubic keys set`](models.md#kubic-keys-setlistremove) put in the system
keychain works either way. Without the keychain, or with a cloud account, put the
variables in `env` in the settings above:

```json
"env": { "AWS_PROFILE": "work", "AWS_REGION": "eu-north-1" }
```

**No key yet.** An editor that can open a terminal for its agent offers `Set up
Kubic`: it runs `kubic acp --setup`, which is [`kubic setup`](models.md#kubic-setup),
and connects again. Any other editor shows what to run. A key you add is used by
the next session you open.

## Flags

Put these after `acp` in the editor's `args`:

| Flag | What it does |
| --- | --- |
| `--model <provider/id>` | The model of every new session |
| `--thinking <level>` | The thinking level of every new session |
| `--role <name>` | Run the sessions as this role |
| `--skill <path>`, `--no-skills` | Load a skill folder or file; load no skills at all |
| `--tools <names>`, `--no-tools` | Only these tools; no tools |
| `--dangerously-skip-approvals` | Run without approval questions |
| `--setup` | Run `kubic setup` in this terminal and exit, for the editor's sign-in |

## Projects

One process serves every project the editor opens. Each session loads the
config, trust, skills, roles and journal of its own folder; the folder the
process was started in is not used. When a project is not trusted or its config
is refused, the editor shows the reason (for an untrusted project: run
[`kubic trust`](trust.md) in it), and the other sessions go on.

## Model and thinking

The editor shows a menu for the model and one for the thinking level. A new
session starts with the ones in its project's config, or with the flags above.
What you pick stays with the session, also when you open it again; only a model
your organization or a role fixes comes back. A session whose model is gone from
the catalog goes on with the configured one and says so. A pick during an answer counts
from the model's next request. The model menu lists the models whose provider
has a key, without those your policy, role or escalation ladder rules out.

## Commands

Type these at the start of a prompt; the editor lists them after `/`.

| Command | What it does |
|---|---|
| `/compact [focus]` | Sums up the conversation so far to free context |
| `/skill:<name> [instructions]` | Runs a [skill](skills.md) |

Any other text that starts with `/` is a prompt, so you can begin one with a
path.

## Files and images

A file you mention or attach is named in the prompt, and its text goes along
when the editor sends it: up to 50,000 characters a file, and the model reads
the rest with its own tools. Images (PNG, JPEG, WebP or GIF, up to 5 MB) need a
model that takes them; another one refuses the prompt and says so.

## Commands and their output

A command shows as a card with what it printed. Zed draws it as a terminal, with
the exit code of a command that failed; other editors get the output as text. The
output arrives when the command ends. A long one is cut in the middle, and the
session keeps the whole of it.

## Context and cost

The editor shows how much of the model's context the session fills, and what the
session has cost so far. The cost is the one
[`kubic cost`](analysis.md) prints, and is left out for a model without a price.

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

## Team rules

What your organization sets holds in the editor as it does in the terminal:

- [allowed models and tools](enterprise.md), and the project's own policy;
- the [spend caps](enterprise.md#spend-caps): `max_run_cost_usd` counts each
  session from when it was opened;
- the [bash sandbox](enterprise.md#the-bash-sandbox) and the
  [network proxy](enterprise.md#the-egress-proxy);
- the [audit ledger](enterprise.md#a-tamper-evident-ledger) of the project, and
  [telemetry](enterprise.md#opentelemetry), sent after each turn.

## What it does not do

- **Unsaved changes.** Kubic's tools read and write the files on disk. Save a
  file before you ask for a change in it. Only the text of a file you attach
  comes from the editor, unsaved changes included.
- **MCP servers of the editor.** Kubic accepts them, does not start them, and
  says so in the chat. It uses the ones in its own config.
- **Several folders in one session.** One session works in one folder.

Everything Kubic logs goes to standard error, which editors keep as the agent's
log. The process ends when the editor closes the connection (exit 0) or on a
signal, and stops the commands it started.

## See also

- [The terminal UI](tui.md): the same agent in a terminal.
- [Approvals](approvals.md): which calls ask, and why.
