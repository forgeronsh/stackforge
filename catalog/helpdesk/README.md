# Helpdesk

The shared inbox of the catalog: customers write, their requests become tickets, the team answers in
time. Install it from the Marketplace, or run it here:

```sh
stackforge dev -C catalog/helpdesk
```

- **Queue**: tickets sorted by the time left to reply, by view (mine, unassigned, all) and by inbox.
- **Conversation**: replies leave by mail, notes stay in the team, side chats go to someone else.
  Every change has an Undo; a reply can be called back for ten seconds, or set for later.
- **Reply times** follow the type of the customer and the opening hours of the desk.
- **Rules** run when a ticket opens, when a customer writes or stays silent, when a reply is due.
- **Tasks**: a ticket becomes an issue, through the bridge `file-issue`.

Customers go on writing to the address they know. Forward its mails to the address shown in
Settings, Inboxes: each new one opens a ticket, and an answer goes back to its ticket or its side chat.
What is said by phone is written down with "Add the customer's answer".

## Modules

| Module      | Holds                                                           |
| ----------- | --------------------------------------------------------------- |
| `desk`      | Inboxes, labels, saved replies, rules, reply times              |
| `customers` | The companies and the people who write                          |
| `tickets`   | Tickets, their conversations, what each person read, reports    |
