# People

The directory of the company, time off, documents, arrivals and departures. A base app: every
Organization can start from it.

| Module      | What it holds                                                                            |
| ----------- | ---------------------------------------------------------------------------------------- |
| `directory` | People, teams, managers, and the changes planned for a day                               |
| `timeoff`   | Requests, the calendar, the days left, the rules, what payroll needs                     |
| `documents` | What everyone reads and who read it; the papers of each person                           |
| `journeys`  | Arrivals and departures: a checklist, and who does each step                             |
| `news`      | What the company tells everyone                                                          |

## Who sees what

The rights are on the tables ([docs/rights.md](../../docs/rights.md)), so a page, an action or an
assistant that forgets to filter shows nothing more:

- A colleague sees who is away, never why. The kind shows to the person, the managers above them and
  HR. That it is a sick leave, only the person and HR.
- A request without an answer shows to the person, the managers above and HR.
- Contract, work time and departure: the person, the managers above and HR.
- Papers and certificates: the person and HR. They are never offered to an assistant (MCP).

Salary, bank account and social security number are not kept here.

## Work on it

```sh
cd catalog/people
stackforge dev
bunx vitest run
```

Accounts are opened and closed in Administration. HR links each person to their account here.
