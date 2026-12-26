# Remove an app

On Forgeron Cloud, the owner of an Organization removes an app:

```bash
stackforge org remove acme.crm
```

This first says what goes: how much data the app holds, and which apps call it. Add
`--confirm acme.crm` to go on. The app's address then closes, nothing of it runs any more, and no new
backup has it. Its data waits 30 days, then is erased for good.

| Command | What it does |
| ------- | ------------ |
| `stackforge org removed` | Lists the removed apps, and until when each can be put back |
| `stackforge org put-back acme.crm` | Puts it back, with its data, its access, its settings and its secrets |
| `stackforge org remove acme.crm --keep-days 90` | Keeps its data 90 days from its removal, 0 to 365; works on an app already removed |
| `stackforge org remove acme.crm --keep-days 0` | Erases it now |

An app that others call through a bridge needs `--force`. Its address stays taken while it waits, and
installing it again is refused: put it back, or erase it, first.

## Backups

Backups made before still hold the app, until they are 30 days old. Restoring one does not bring it
back: Forgeron Cloud keeps a register of what was erased, and leaves it out. An app that was removed
but still waits stays as it is, whatever you restore.

## On your own server

The same, with `host`: `stackforge host remove notes`, `host removed`, `host put-back notes`. The app
leaves at once, without `--confirm`, except to erase it now: `--keep-days 0 --confirm notes`.

- [Machines](machines.md) lose their access and the [webhooks](webhooks.md) sent stop: give them again
  after `put-back`.
- An app removed by a version of Stackforge that had no delay waits until you erase it yourself.
- Your backups keep an erased app until they go. `days` in `[backup]` sets how long, for the
  backups the server keeps; the copies you made elsewhere, and the `before-restore-…` folders, are
  yours to delete.
